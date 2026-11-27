/**
 * Unreal Engine macro masking (project provider unreal).
 *
 * Tree-sitter C++ cannot parse Unreal's reflection macros (`UCLASS(...)`,
 * `MYGAME_API`, `GENERATED_BODY()`, `UMETA(...)`) and recovers badly: whole
 * class bodies become ERROR nodes. This lexer blanks exactly those tokens with
 * spaces and records them as tags. It preserves string length (UTF-16 units),
 * newlines and CR, so every parser position and line number maps 1:1 to the
 * original text. It never touches comments or string literals.
 *
 * It is a lexical pass, not a preprocessor: tags describe declared intent only.
 *
 * @module @local/dsh-search-index/symbols/providers/unreal-mask
 */

/** Macros written as `NAME(...)` that decorate the next declaration. */import {lineOf} from '../cpp/util.js';

export const REFLECTION_MACROS = new Set([
  'UCLASS', 'USTRUCT', 'UINTERFACE', 'UENUM', 'UFUNCTION', 'UPROPERTY', 'UDELEGATE', 'UMETA', 'UPARAM',
]);
/** Function-like macros blanked without being recorded as tags. */
const CALL_NOISE = new Set(['UE_DEPRECATED', 'DEPRECATED', 'UE_DEPRECATED_FORGAME', 'UE_STATIC_DEPRECATE', 'PRAGMA_DISABLE_DEPRECATION_WARNINGS_']);
/** Plain identifiers that are decorations on a declaration. */
const IDENT_NOISE = new Set([
  'FORCEINLINE', 'FORCENOINLINE', 'FORCEINLINE_DEBUGGABLE', 'FORCEINLINE_STATS', 'FORCEINLINE_ATTRIBUTE', 'UE_FORCEINLINE_HINT',
  'UE_NODISCARD', 'UE_LIFETIMEBOUND', 'UE_NOINLINE', 'VARARGS', 'CDECL', 'STDCALL', 'FASTCALL', 'ABSTRACT_API',
  'MS_ALIGN', 'GCC_ALIGN', 'PRAGMA_POP',
]);
/** Statement macros that omit the trailing semicolon (delegates, log categories, ...). */
const STATEMENT_CALL = /^(?:DECLARE_(?:DYNAMIC_|MULTICAST_|DELEGATE|EVENT|LOG_CATEGORY|STATS|CYCLE|DWORD|FLOAT|MEMORY|SCOPE|TS_)\w*|DEFINE_LOG_CATEGORY\w*|DEFINE_ACTORDESC_TYPE|UE_DECLARE_\w+|UE_DEFINE_\w+|SLATE_BEGIN_ARGS|SLATE_END_ARGS|SLATE_\w+|DECLARE_DERIVED_EVENT|DECLARE_FUNCTION|UENUM_CONVERT_IMPL|DEFINE_\w+|IMPLEMENT_\w+|ENUM_CLASS_FLAGS|FRIEND_\w+)$/;
const GENERATED = /^GENERATED_(?:UCLASS_|USTRUCT_|IINTERFACE_|UINTERFACE_)?BODY(?:_LEGACY)?$/;
const API_MACRO = /^[A-Z][A-Z0-9]*_API$/;
const MAX_ARGS = 600;

const isIdStart = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isIdPart = c => isIdStart(c) || (c >= 48 && c <= 57);

/**
 * @param {string} text - decoded source.
 * @returns {{masked: string, tags: Array<{kind:string,args:string,start:number,end:number,line:number}>}}
 */
export function maskSource(text, options = {}) {
  const extraCalls = new Set(options.callMacros ?? []);
  const extraIdents = new Set(options.identMacros ?? []);
  const n = text.length;
  const out = text.split('');
  const tags = [];
  const blank = (a, b) => { for (let i = a; i < b; i++) { const c = out[i]; if (c !== '\n' && c !== '\r') out[i] = ' '; } };
  /** Skip whitespace and comments; returns index of the next significant char. */
  const skipTrivia = from => {
    let i = from;
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
      else if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; }
      else if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; }
      else break;
    }
    return i;
  };
  /** Returns the index after the matching `)`, or -1 when unbalanced. */
  const matchParen = open => {
    let depth = 0, i = open;
    while (i < n) {
      const c = text[i];
      if (c === '"') { i++; while (i < n && text[i] !== '"') { if (text[i] === '\\') i++; i++; } }
      else if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
      else if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 1; }
      else if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) return i + 1; }
      i++;
    }
    return -1;
  };
  const lineAt = index => lineOf(newlines, index);
  const newlines = [];
  for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) newlines.push(k);

  let i = 0;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === 47 /* / */ && text.charCodeAt(i + 1) === 47) { while (i < n && text.charCodeAt(i) !== 10) i++; continue; }
    if (code === 47 && text.charCodeAt(i + 1) === 42) { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (code === 34 /* " */) {
      // Raw string R"delim( ... )delim"
      if (text.charCodeAt(i - 1) === 82 && !isIdPart(text.charCodeAt(i - 2) || 0)) {
        const p = text.indexOf('(', i);
        if (p > 0 && p - i <= 17) { const e = text.indexOf(')' + text.slice(i + 1, p) + '"', p); i = e < 0 ? n : e + (p - i) + 1; continue; }
      }
      i++;
      while (i < n && text.charCodeAt(i) !== 34 && text.charCodeAt(i) !== 10) { if (text.charCodeAt(i) === 92) i++; i++; }
      i++;
      continue;
    }
    if (code === 39 /* ' */) {
      const prev = text.charCodeAt(i - 1);
      if (!(prev >= 48 && prev <= 57) && !isIdStart(prev)) { // not a digit separator / u8'x' prefix
        i++;
        while (i < n && text.charCodeAt(i) !== 39 && text.charCodeAt(i) !== 10) { if (text.charCodeAt(i) === 92) i++; i++; }
      }
      i++;
      continue;
    }
    if (!isIdStart(code)) { i++; continue; }
    const start = i;
    while (i < n && isIdPart(text.charCodeAt(i))) i++;
    const ident = text.slice(start, i);
    // Skip member access (`.UCLASS`, `->X`) and scoped names: only bare identifiers are macros.
    const before = text.charCodeAt(start - 1);
    if (before === 46 || (before === 62 && text.charCodeAt(start - 2) === 45) || (before === 58 && text.charCodeAt(start - 2) === 58)) continue;

    const reflection = REFLECTION_MACROS.has(ident), generated = GENERATED.test(ident);
    const statement = !reflection && !generated && STATEMENT_CALL.test(ident);
    const extraCall = extraCalls.has(ident);
    if (reflection || generated || statement || extraCall || CALL_NOISE.has(ident)) {
      const open = skipTrivia(i);
      let end = i, args = '';
      if (text[open] === '(') {
        const close = matchParen(open);
        if (close < 0) continue; // unbalanced: leave untouched, parser reports it
        end = close;
        args = text.slice(open + 1, close - 1);
      } else if (reflection || statement) continue;
      if (reflection || generated) {
        tags.push({
          kind: generated ? 'GENERATED_BODY' : ident,
          bodyMarker: generated,
          args: args.replace(/\s+/g, ' ').trim().slice(0, MAX_ARGS),
          start, end, line: lineAt(start),
        });
      }
      if (statement) { const after = skipTrivia(end); if (text[after] === ';') end = after + 1; }
      blank(start, end);
      i = end;
      continue;
    }
    if (IDENT_NOISE.has(ident) || extraIdents.has(ident) || API_MACRO.test(ident)) blank(start, i);
  }
  return { masked: out.join(''), tags };
}



