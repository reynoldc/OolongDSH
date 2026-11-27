/**
 * Syntax-level symbol extraction for C++ sources. Language layer only: it knows
 * nothing about Unreal. Project-specific macro handling is injected through
 * options.preprocess by a project provider (see ../providers).
 *
 * Output is a *candidate* index: declarations seen by Tree-sitter after UE
 * macro masking. It does not preprocess, instantiate templates or resolve
 * names. Every record carries a line so it can be re-read in the source.
 *
 * @module @local/dsh-search-index/symbols/cpp/extract
 */
import {lineOf, specifierKeys} from './util.js';

const TYPE_NODES = new Set(['class_specifier', 'struct_specifier']);
const MAX_SIGNATURE = 300;
const MAX_DEPTH = 120;

const collapse = text => text.replace(/\s+/g, ' ').trim();

/** `TBase<T>` -> `TBase`, `Foo::TBar<int>` -> `TBar`, qualifier kept separately. */
export function normalizeTypeName(raw) {
  let text = collapse(raw).replace(/\b(?:typename|class|struct|enum)\s+/g, '');
  // Strip template argument lists (balanced, innermost first).
  for (let guard = 0; guard < 8 && text.includes('<'); guard++) text = text.replace(/<[^<>]*>/g, '');
  text = text.replace(/\s*::\s*/g, '::').replace(/^::/, '');
  const index = text.lastIndexOf('::');
  return {name: index < 0 ? text : text.slice(index + 2), qualifier: index < 0 ? '' : text.slice(0, index), text};
}

function declaratorName(node) {
  // Walk through pointer/reference/function wrappers to the identifier.
  let current = node;
  for (let depth = 0; current && depth < 12; depth++) {
    switch (current.type) {
      case 'identifier': case 'field_identifier': case 'type_identifier':
      case 'destructor_name': case 'operator_name': case 'qualified_identifier': case 'operator_cast':
        return current;
      default: break;
    }
    current = current.childForFieldName('declarator') ?? current.namedChildren.find(c => /declarator|identifier/.test(c.type));
  }
  return undefined;
}

function findFunctionDeclarator(node) {
  let current = node?.childForFieldName?.('declarator');
  for (let depth = 0; current && depth < 8; depth++) {
    if (current.type === 'function_declarator') return current;
    current = current.childForFieldName('declarator');
  }
  return undefined;
}

/**
 * @param {import('web-tree-sitter').Parser} parser - parser with the C++ language set.
 * @param {string} source - decoded file text.
 * @param {{preprocess?: (text:string)=>{masked:string,tags:object[]}}} [options]
 * @returns {{symbols: object[], diagnostics: {errorCount: number, errorLines: number[], hasError: boolean}, tagCount: number}}
 */
export function extractSymbols(parser, source, options = {}) {
  // A provider supplies preprocess (e.g. Unreal macro masking). Plain C++ is parsed as-is.
  const {masked, tags} = options.preprocess ? options.preprocess(source) : {masked: source, tags: []};
  const tree = parser.parse(masked);
  if (!tree) throw new Error('Parser returned no tree');
  try {
    const newlines = [];
    for (let k = masked.indexOf('\n'); k >= 0; k = masked.indexOf('\n', k + 1)) newlines.push(k);
    const symbols = [];
    const errorLines = [];
    let errorCount = 0;
    let tagCursor = 0;
    const usedTags = new Set();

    /** Reflection tags immediately before `index`, separated only by blanks/comments. */
    const tagsBefore = index => {
      // tags are sorted by start; find last tag ending <= index.
      let lo = 0, hi = tags.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (tags[mid].end <= index) lo = mid + 1; else hi = mid; }
      const found = [];
      let boundary = index;
      for (let k = lo - 1; k >= 0; k--) {
        const tag = tags[k];
        const gap = masked.slice(tag.end, boundary).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
        if (gap.trim() !== '') break;
        if (tag.bodyMarker) break;
        found.unshift(tag);
        boundary = tag.start;
      }
      return found;
    };
    const tagRecords = list => list.map(tag => {
      usedTags.add(tag);
      return {kind: tag.kind, args: tag.args, keys: specifierKeys(tag.args), line: lineOf(newlines, tag.start)};
    });

    const conditionStack = [];
    const condition = () => (conditionStack.length ? conditionStack.join(' && ').slice(0, 200) : '');

    const makeType = (node, scope, templated) => {
      const nameNode = node.childForFieldName('name');
      if (!nameNode) return undefined;
      const type = normalizeTypeName(nameNode.text);
      if (!type.name) return undefined;
      const body = node.childForFieldName('body');
      const bases = [];
      for (const child of node.namedChildren) {
        if (child.type !== 'base_class_clause') continue;
        let access = node.type === 'struct_specifier' ? 'public' : 'private';
        let virtual = false;
        for (const part of child.children) {
          if (part.type === 'access_specifier') access = part.text;
          else if (part.type === 'virtual' || part.text === 'virtual') virtual = true;
          else if (['type_identifier', 'qualified_identifier', 'template_type', 'identifier'].includes(part.type)) {
            const base = normalizeTypeName(part.text);
            if (base.name) bases.push({raw: collapse(part.text).slice(0, 200), name: base.name, qualifier: base.qualifier, access, virtual, line: part.startPosition.row + 1});
            access = node.type === 'struct_specifier' ? 'public' : 'private';
            virtual = false;
          }
        }
      }
      const qname = [...scope.ns, ...scope.types, ...(type.qualifier ? [type.qualifier] : []), type.name].join('::');
      const symbol = {
        kind: node.type === 'struct_specifier' ? 'struct' : 'class',
        name: type.name, qname, namespace: scope.ns.join('::'), parent: scope.types.join('::'),
        line: node.startPosition.row + 1, endLine: node.endPosition.row + 1,
        isDefinition: !!body, isTemplate: templated, condition: condition(),
        bases, members: [], tags: tagRecords(tagsBefore(templated ? scope.templateStart ?? node.startIndex : node.startIndex)),
        hasBodyMarker: false,
      };
      return {symbol, body};
    };

    const makeMember = (node, owner) => {
      const fn = findFunctionDeclarator(node);
      const declarator = node.childForFieldName('declarator');
      const memberTags = tagRecords(tagsBefore(node.startIndex));
      if (fn) {
        const nameNode = declaratorName(fn);
        if (!nameNode) return;
        const text = node.type === 'function_definition' ? masked.slice(node.startIndex, node.childForFieldName('body')?.startIndex ?? node.endIndex) : node.text;
        const signature = collapse(text).replace(/;$/, '').slice(0, MAX_SIGNATURE);
        const specifiers = [];
        const collect = n => { for (const c of n.children) { if (c.type === 'virtual_specifier') specifiers.push(c.text); } };
        collect(fn);
        const flags = node.children.map(c => c.text);
        const params = fn.childForFieldName('parameters');
        let paramCount = -1;
        if (params) {
          const list = params.namedChildren.filter(c => /parameter_declaration$|variadic_parameter/.test(c.type));
          paramCount = list.length === 1 && list[0].text.trim() === 'void' ? 0 : list.length;
        }
        owner.members.push({
          kind: 'method', name: collapse(nameNode.text), signature, paramCount,
          isVirtual: flags.includes('virtual'), isOverride: specifiers.includes('override'), isFinal: specifiers.includes('final'),
          isStatic: flags.includes('static'), isConst: fn.children.some(c => c.type === 'type_qualifier' && c.text === 'const'),
          isPure: /=\s*0\s*;?\s*$/.test(signature), hasBody: node.type === 'function_definition',
          line: node.startPosition.row + 1, condition: condition(), tags: memberTags,
        });
        return;
      }
      // Fields are stored only when they carry a reflection tag (UPROPERTY).
      if (memberTags.length && declarator) {
        const nameNode = declaratorName(declarator);
        if (nameNode) owner.members.push({
          kind: 'property', name: collapse(nameNode.text), signature: collapse(node.text).replace(/;$/, '').slice(0, MAX_SIGNATURE),
          isVirtual: false, isOverride: false, isFinal: false, isStatic: false, isConst: false, isPure: false, hasBody: false,
          line: node.startPosition.row + 1, condition: condition(), tags: memberTags,
        });
      }
    };

    const visitBody = (body, owner, scope, depth) => {
      for (const child of body.namedChildren) {
        switch (child.type) {
          case 'field_declaration': case 'function_definition': case 'declaration':
            makeMember(child, owner);
            visit(child, scope, depth + 1); // inline nested types
            break;
          case 'template_declaration': {
            const inner = child.namedChildren.find(c => ['field_declaration', 'function_definition', 'declaration'].includes(c.type));
            if (inner) makeMember(inner, owner);
            visit(child, scope, depth + 1);
            break;
          }
          case 'preproc_if': case 'preproc_ifdef': case 'preproc_else': case 'preproc_elif': case 'ERROR':
            visitMembersInConditional(child, owner, scope, depth + 1);
            break;
          default:
            visit(child, scope, depth + 1);
        }
      }
    };
    const conditionText = node => {
      const field = node.childForFieldName('condition') ?? node.childForFieldName('name');
      return field ? collapse(field.text).slice(0, 120) : '';
    };
    const visitMembersInConditional = (node, owner, scope, depth) => {
      if (depth > MAX_DEPTH) return;
      if (node.type === 'ERROR') { errorCount++; errorLines.push(node.startPosition.row + 1); }
      const label = node.type === 'preproc_ifdef' ? (node.firstChild?.text === '#ifndef' ? '!' : '') + conditionText(node) : node.type === 'preproc_else' ? 'else' : conditionText(node);
      const pushed = node.type.startsWith('preproc') && label;
      if (pushed) conditionStack.push(label);
      try {
        for (const child of node.namedChildren) {
          if (['field_declaration', 'function_definition', 'declaration'].includes(child.type)) { makeMember(child, owner); visit(child, scope, depth + 1); }
          else if (child.type.startsWith('preproc_') || child.type === 'ERROR') visitMembersInConditional(child, owner, scope, depth + 1);
          else visit(child, scope, depth + 1);
        }
      } finally { if (pushed) conditionStack.pop(); }
    };

    function visit(node, scope, depth = 0, templated = false) {
      if (depth > MAX_DEPTH) return;
      switch (node.type) {
        case 'ERROR':
          errorCount++; errorLines.push(node.startPosition.row + 1);
          for (const child of node.namedChildren) visit(child, scope, depth + 1);
          return;
        case 'namespace_definition': {
          const nameNode = node.childForFieldName('name');
          const parts = nameNode ? collapse(nameNode.text).split('::').filter(Boolean) : [];
          const body = node.childForFieldName('body');
          if (body) visit(body, {...scope, ns: [...scope.ns, ...parts]}, depth + 1);
          return;
        }
        case 'template_declaration':
          for (const child of node.namedChildren) {
            if (child.type === 'template_parameter_list') continue;
            visit(child, {...scope, templateStart: node.startIndex}, depth + 1, true);
          }
          return;
        case 'class_specifier': case 'struct_specifier': {
          const made = makeType(node, scope, templated);
          if (!made) { for (const child of node.namedChildren) visit(child, scope, depth + 1); return; }
          if (made.body) {
            symbols.push(made.symbol);
            const inner = {ns: scope.ns, types: [...scope.types, made.symbol.name]};
            visitBody(made.body, made.symbol, inner, depth + 1);
            for (const tag of tags) if (tag.bodyMarker && tag.start >= made.body.startIndex && tag.end <= made.body.endIndex) { made.symbol.hasBodyMarker = true; break; }
          }
          return;
        }
        case 'enum_specifier': {
          const nameNode = node.childForFieldName('name');
          const body = node.childForFieldName('body');
          if (nameNode && body) {
            const type = normalizeTypeName(nameNode.text);
            symbols.push({
              kind: 'enum', name: type.name, qname: [...scope.ns, ...scope.types, type.name].join('::'), namespace: scope.ns.join('::'),
              parent: scope.types.join('::'), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1,
              isDefinition: true, isTemplate: false, condition: condition(), bases: [], members: [],
              tags: tagRecords(tagsBefore(node.startIndex)), hasBodyMarker: false,
            });
          }
          return;
        }
        case 'preproc_if': case 'preproc_ifdef': case 'preproc_elif': case 'preproc_else': {
          const label = node.type === 'preproc_ifdef' ? (node.firstChild?.text === '#ifndef' ? '!' : '') + conditionText(node) : node.type === 'preproc_else' ? 'else' : conditionText(node);
          if (label) conditionStack.push(label);
          try { for (const child of node.namedChildren) visit(child, scope, depth + 1, templated); }
          finally { if (label) conditionStack.pop(); }
          return;
        }
        case 'function_definition': case 'compound_statement': case 'lambda_expression':
          return; // bodies are not indexed
        default:
          for (const child of node.namedChildren) visit(child, scope, depth + 1, templated);
      }
    }

    visit(tree.rootNode, {ns: [], types: []});
    return {
      symbols,
      diagnostics: {errorCount, errorLines: errorLines.slice(0, 20), hasError: tree.rootNode.hasError},
      masked,
      tagCount: tags.length,
    };
  } finally {
    tree.delete();
  }
}


