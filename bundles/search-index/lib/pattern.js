/**
 * The supported subset of ripgrep's case-sensitive `--glob` language.
 *
 * Basename globs match at any depth; globs containing `/` are scope-relative.
 * Only an entire `**` path segment is recursive. Ordinary stars and question
 * marks do not cross separators. ripgrep matches UTF-8 bytes, not JS characters.
 * Common, non-nested braces and simple ASCII character classes are supported. Syntax
 * that cannot be reproduced safely throws ERR_GLOB_SCAN_REQUIRED, never an
 * apparently successful empty result. The caller must delegate it to rg.
 *
 * Windows *path identity* is case-insensitive, independently of glob matching.
 * @module search-index/pattern
 */

/** Normalize filesystem separators (not glob escapes). */
export function toPosix(value) {
  return value.replace(/\\/g, '/');
}

function scanRequired(glob, detail) {
  const error = new Error(`Glob ${JSON.stringify(glob)} requires a ripgrep scan: ${detail}`);
  error.code = 'ERR_GLOB_SCAN_REQUIRED';
  return error;
}

function escapeSource(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function bytes(text) {
  return Buffer.from(text, 'utf8').toString('latin1');
}

/** RegExp interface with rg's byte-oriented wildcard semantics, including ?. */
class GlobRegExp extends RegExp {
  exec(value) {
    const text = String(value);
    return super.exec(/[^\x00-\x7f]/.test(text) ? bytes(text) : text);
  }
}

/** Parse a class, treating its contents as syntax, never as a prefilter token. */
function characterClass(pattern, start) {
  let index = start + 1;
  let negated = false;
  if (pattern[index] === '!' || pattern[index] === '^') {
    negated = true;
    index += 1;
  }
  const members = [];
  // A closing bracket is literal when it is the first member: []], [!]].
  if (pattern[index] === ']') members.push(pattern[index++]);
  while (index < pattern.length && pattern[index] !== ']') {
    if (pattern[index] === '[' && pattern[index + 1] === ':') {
      throw scanRequired(pattern, 'POSIX-style character classes are delegated to rg');
    }
    if (pattern.charCodeAt(index) > 0x7f || pattern[index] === '\\') {
      throw scanRequired(pattern, 'non-ASCII or escaped character classes are delegated to rg');
    }
    members.push(pattern[index++]);
  }
  if (index === pattern.length || members.length === 0) {
    throw scanRequired(pattern, 'unclosed or empty character class');
  }
  const alternatives = [];
  for (let member = 0; member < members.length; member += 1) {
    const first = members[member];
    if (member + 2 < members.length && members[member + 1] === '-') {
      if (member + 4 < members.length && members[member + 3] === '-') {
        throw scanRequired(pattern, 'chained character ranges are delegated to rg');
      }
      const last = members[member + 2];
      if (first.charCodeAt(0) > last.charCodeAt(0)) {
        throw scanRequired(pattern, `invalid character range ${first}-${last}`);
      }
      alternatives.push(`${classByte(first)}-${classByte(last)}`);
      member += 2;
    } else {
      alternatives.push(classByte(first));
    }
  }
  return { source: `[${negated ? '^' : ''}${alternatives.join('')}]`, end: index + 1 };
}

function classByte(char) {
  return `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
}

/** Compile once and extract only literal runs required outside alternatives. */
function compile(glob) {
  if (typeof glob !== 'string' || glob.length === 0 || /[\0\r\n]/.test(glob)) {
    throw scanRequired(glob, 'empty patterns and NUL/newline syntax are unsupported');
  }
  if (glob.startsWith('!')) {
    throw scanRequired(glob, 'exclusion globs require rg directory-pruning semantics');
  }
  if (glob.includes('\\')) {
    throw scanRequired(glob, 'backslash glob escaping is delegated to rg; use / for separators');
  }
  // A leading slash means root-anchored, not an absolute filesystem path.
  const anchored = glob.includes('/');
  const pattern = glob.startsWith('/') ? glob.slice(1) : glob;
  let index = 0;
  let best = '';
  let run = '';
  const flush = () => {
    if (run.length > best.length) best = run;
    run = '';
  };

  function sequence(inBrace = false) {
    let out = '';
    while (index < pattern.length) {
      const char = pattern[index];
      if (inBrace && (char === ',' || char === '}')) break;
      if (char === '}') throw scanRequired(glob, 'unopened alternate group');
      if (char === '{') {
        if (inBrace) throw scanRequired(glob, 'nested brace alternatives are delegated to rg');
        flush();
        index += 1;
        const branches = [];
        while (true) {
          branches.push(sequence(true));
          if (index === pattern.length) throw scanRequired(glob, 'unclosed alternate group');
          if (pattern[index++] === '}') break;
        }
        // globset drops empty branches, except an entirely empty group.
        const nonempty = branches.filter((branch) => branch.length > 0);
        out += nonempty.length === 0 ? '' : `(?:${nonempty.join('|')})`;
        continue;
      }
      if (char === '[') {
        if (!inBrace) flush();
        const parsed = characterClass(pattern, index);
        out += parsed.source;
        index = parsed.end;
        continue;
      }
      if (char === '*') {
        if (!inBrace) flush();
        const start = index;
        while (pattern[index] === '*') index += 1;
        const count = index - start;
        if (inBrace && count > 1) {
          throw scanRequired(glob, 'double stars inside brace alternatives are delegated to rg');
        }
        const segmentStart = start === 0 || pattern[start - 1] === '/';
        const segmentEnd = index === pattern.length || pattern[index] === '/';
        if (count === 2 && segmentStart && segmentEnd) {
          if (pattern[index] === '/') {
            out += '(?:[^/]+/)*';
            index += 1;
          } else {
            out += '.*';
          }
        } else {
          out += '[^/]*';
        }
        continue;
      }
      if (char === '?') {
        if (!inBrace) flush();
        out += '[^/]';
        index += 1;
        continue;
      }
      if (char === '/') {
        if (!inBrace) flush();
        out += '/';
        index += 1;
        continue;
      }
      const literal = String.fromCodePoint(pattern.codePointAt(index));
      out += escapeSource(bytes(literal));
      if (!inBrace) run += literal;
      index += literal.length;
    }
    return out;
  }

  const source = sequence();
  flush();
  return { source: `^(?:${anchored ? '' : '(?:[^/]+/)*'}${source})$`, literal: best };
}

/** Return an anchored, case-sensitive RegExp accepting normalized paths. */
export function globToRegExp(glob) {
  return new GlobRegExp(compile(glob).source);
}

/**
 * Longest mandatory literal run outside braces/classes, never spanning a slash.
 * Unsupported syntax returns no token: prefiltering must remain a safe superset.
 */
export function literalToken(glob) {
  try {
    return compile(glob).literal;
  } catch (error) {
    if (error?.code === 'ERR_GLOB_SCAN_REQUIRED') return '';
    throw error;
  }
}

export function globMatcher(glob) {
  return globToRegExp(glob);
}

/** Absolute fallback would incorrectly allow patterns outside the query scope. */
export function testPath(matcher, absolute, relative) {
  return matcher.test(relative);
}

/** Workspace root first, then extra roots in declared order, then path order. */
export function rankRows(rows) {
  return [...rows].sort((left, right) => {
    if (left.root !== right.root) return left.root - right.root;
    return left.absolute < right.absolute ? -1 : left.absolute > right.absolute ? 1 : 0;
  });
}

/** Normalize a root while preserving / and Windows drive roots such as D:/. */
export function normalizeRoot(value) {
  const normalized = toPosix(value);
  if (/^[a-z]:\/+$/i.test(normalized)) return `${normalized.slice(0, 2)}/`;
  return normalized.replace(/\/+$/, '') || (normalized.startsWith('/') ? '/' : '');
}

/** Case-insensitive Windows path identity, not case-insensitive glob matching. */
export function pathKey(value) {
  const normalized = toPosix(value);
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase()
    : normalized;
}

export function isInsideRoot(absolute, root) {
  const candidate = pathKey(absolute);
  const base = pathKey(normalizeRoot(root));
  return candidate === base || candidate.startsWith(base.endsWith('/') ? base : `${base}/`);
}

/** First containing root wins, including when another root is nested inside it. */
export function splitRoot(absolute, roots) {
  const normalized = toPosix(absolute);
  for (let index = 0; index < roots.length; index += 1) {
    const root = normalizeRoot(roots[index]);
    if (isInsideRoot(normalized, root)) {
      return { root: index, relative: normalized.slice(root.length).replace(/^\/+/, '') };
    }
  }
  return undefined;
}
