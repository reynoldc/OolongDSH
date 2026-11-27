/**
 * Bounded read-only queries over one symbol database.
 *
 * Resolution rule (the important one): a base clause stores only what was
 * written (`Foo::Bar` -> qualifier `Foo`, name `Bar`). At query time it binds to
 * a symbol only when exactly one candidate matches; zero matches is
 * `external`, several is `ambiguous`. Nothing is ever guessed.
 *
 * @module @local/dsh-search-index/symbols/query
 */
import {openDatabase, readMetaTable} from './schema.js';

export const LIMITS = Object.freeze({defaultLimit: 50, maxLimit: 200, maxDepth: 6, maxBytes: 12 * 1024, maxCandidates: 20});

const clampInt = (value, fallback, min, max) => {
  const n = Number.isInteger(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};
const flag = value => value === 1;

function symbolRow(row) {
  return {
    id: row.id, kind: row.kind, qname: row.qname, name: row.name, namespace: row.namespace || undefined,
    file: row.path, line: row.line, endLine: row.end_line,
    ...(row.is_template ? {template: true} : {}), ...(row.condition ? {condition: row.condition} : {}),
    ...(row.error_count ? {fileHasParseErrors: true} : {}),
  };
}
const SYMBOL_SELECT = 's.id, s.kind, s.name, s.qname, s.namespace, s.line, s.end_line, s.is_template, s.condition, f.path, f.error_count';

/** Read-only handle; open once per query batch and close in `finally`. */
export class SymbolQuery {
  constructor(file) { this.db = openDatabase(file, {readonly: true}); this.meta = readMetaTable(this.db); }
  close() { this.db.close(); }

  coverage() {
    const totals = JSON.parse(this.meta.totals ?? '{}');
    const missingDirs = JSON.parse(this.meta.missing_dirs ?? '[]');
    return {
      provider: this.meta.provider, builtAt: this.meta.built_at, sourceDirs: JSON.parse(this.meta.source_dirs ?? '[]'), missingDirs,
      files: totals.ok ?? 0, skippedFiles: totals.skipped ?? 0, failedFiles: totals.failed ?? 0, filesWithParseErrors: totals.withErrors ?? 0, symbols: totals.symbols ?? 0,
    };
  }

  /** Symbols by short name or qualified name. Several rows = ambiguous; the caller decides. */
  find({name, kind, namespace, tag, limit, offset}) {
    const cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit), skip = clampInt(offset, 0, 0, 1_000_000);
    const where = [], args = [];
    if (name) {
      if (name.includes('::')) { where.push('(s.qname = ? OR s.qname LIKE ?)'); args.push(name, `%::${name}`); }
      else { where.push('s.name = ?'); args.push(name); }
    }
    if (kind) { where.push('s.kind = ?'); args.push(kind); }
    if (namespace) { where.push('(s.namespace = ? OR s.namespace LIKE ?)'); args.push(namespace, `${namespace}::%`); }
    if (tag) {
      const [macro, key] = String(tag).split(':');
      where.push('EXISTS (SELECT 1 FROM macro_tags t WHERE t.symbol_id = s.id AND t.member_id IS NULL AND t.kind = ?' + (key ? ' AND t.keys LIKE ?' : '') + ')');
      args.push(macro.toUpperCase()); if (key) args.push(`% ${key} %`);
    }
    if (!where.length) throw new Error('find needs at least one of: name, kind, namespace, tag');
    const sql = `FROM symbols s JOIN files f ON f.id = s.file_id WHERE ${where.join(' AND ')}`;
    const total = this.db.prepare(`SELECT COUNT(*) c ${sql}`).get(...args).c;
    // Definitions first: a forward declaration is not the place to read a class.
    const rows = this.db.prepare(`SELECT ${SYMBOL_SELECT} ${sql} ORDER BY s.name, s.qname, f.path LIMIT ? OFFSET ?`).all(...args, cap, skip);
    return {total, rows: rows.map(symbolRow), truncated: skip + rows.length < total};
  }

  symbolById(id) {
    const row = this.db.prepare(`SELECT ${SYMBOL_SELECT} FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.id = ?`).get(id);
    return row ? symbolRow(row) : undefined;
  }

  tagsOf(symbolId) {
    return this.db.prepare('SELECT kind, args, line FROM macro_tags WHERE symbol_id = ? AND member_id IS NULL ORDER BY line').all(symbolId)
      .map(t => ({kind: t.kind, args: t.args || undefined, line: t.line}));
  }

  /** Resolve a stored base clause. Returns {state, candidates}. */
  resolveBase(base) {
    const name = base.name;
    let rows;
    if (base.qualifier) {
      const q = base.qualifier.replace(/^::/, '');
      rows = this.db.prepare(`SELECT ${SYMBOL_SELECT} FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.name = ? AND (s.qname = ? OR s.qname LIKE ?)`)
        .all(name, `${q}::${name}`, `%::${q}::${name}`);
    } else {
      rows = this.db.prepare(`SELECT ${SYMBOL_SELECT} FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.name = ?`).all(name);
    }
    // A declaration without a body never defines the type; ignore duplicates of the same qname.
    const byQname = new Map();
    for (const row of rows) if (!byQname.has(row.qname + '@' + row.path)) byQname.set(row.qname + '@' + row.path, row);
    const unique = [...byQname.values()];
    if (unique.length === 0) return {state: 'external', candidates: []};
    if (unique.length === 1) return {state: 'resolved', candidates: [symbolRow(unique[0])]};
    return {state: 'ambiguous', candidates: unique.slice(0, LIMITS.maxCandidates).map(symbolRow)};
  }

  basesOf(symbolId) {
    return this.db.prepare('SELECT raw, name, qualifier, access, is_virtual, line FROM bases WHERE symbol_id = ? ORDER BY id').all(symbolId)
      .map(b => ({raw: b.raw, name: b.name, qualifier: b.qualifier || undefined, access: b.access || undefined, virtual: flag(b.is_virtual) || undefined, line: b.line}));
  }

  /** Direct parents with resolution state. */
  bases(symbolId, {depth = 1, limit} = {}) {
    const maxDepth = clampInt(depth, 1, 1, LIMITS.maxDepth), cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit);
    const out = [], visited = new Set([symbolId]);
    let frontier = [symbolId], truncated = false;
    for (let level = 1; level <= maxDepth && frontier.length; level++) {
      const next = [];
      for (const id of frontier) {
        for (const base of this.basesOf(id)) {
          const resolved = this.resolveBase(base);
          const entry = {level, from: id, base: base.raw, access: base.access, state: resolved.state, candidates: resolved.candidates};
          if (out.length >= cap) { truncated = true; break; }
          out.push(entry);
          if (resolved.state === 'resolved') {
            const target = resolved.candidates[0];
            if (!visited.has(target.id)) { visited.add(target.id); next.push(target.id); }
          }
        }
      }
      frontier = next;
    }
    return {rows: out, truncated, depthLimit: maxDepth};
  }

  /** Reverse lookup: every symbol whose base clause names `target`. Honest about indirect matches. */
  derived(targetId, {depth = 1, limit, offset} = {}) {
    const target = this.symbolById(targetId);
    if (!target) throw new Error(`Unknown symbol id ${targetId}`);
    const maxDepth = clampInt(depth, 1, 1, LIMITS.maxDepth), cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit), skip = clampInt(offset, 0, 0, 1_000_000);
    const byName = this.db.prepare(`SELECT b.raw, b.name AS base_name, b.qualifier AS base_qualifier, b.access, b.line AS base_line, ${SYMBOL_SELECT}
      FROM bases b JOIN symbols s ON s.id = b.symbol_id JOIN files f ON f.id = s.file_id WHERE b.name = ?`);
    const all = [], visited = new Set([targetId]);
    let frontier = [target], ambiguousCount = 0;
    for (let level = 1; level <= maxDepth && frontier.length; level++) {
      const next = [];
      for (const parent of frontier) {
        for (const row of byName.all(parent.name)) {
          if (visited.has(row.id)) continue;
          const resolved = this.resolveBase({name: row.base_name, qualifier: row.base_qualifier});
          // Only count a hit when the clause really points at this parent.
          const points = resolved.state === 'resolved' ? resolved.candidates[0].id === parent.id
            : resolved.state === 'ambiguous' ? resolved.candidates.some(c => c.id === parent.id) : false;
          if (!points) continue;
          const certainty = resolved.state === 'resolved' ? 'resolved' : 'ambiguous';
          if (certainty === 'ambiguous') ambiguousCount++;
          visited.add(row.id);
          all.push({...symbolRow(row), level, via: parent.qname, base: row.raw, access: row.access || undefined, certainty});
          next.push(symbolRow(row));
        }
      }
      frontier = next;
    }
    all.sort((a, b) => a.level - b.level || a.qname.localeCompare(b.qname));
    return {target, total: all.length, rows: all.slice(skip, skip + cap), truncated: skip + cap < all.length, ambiguousCount, depthLimit: maxDepth};
  }

  methods(symbolId, {name, limit, offset, tag} = {}) {
    const cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit), skip = clampInt(offset, 0, 0, 1_000_000);
    const where = ['m.symbol_id = ?'], args = [symbolId];
    if (name) { where.push('m.name = ?'); args.push(name); }
    if (tag) {
      const [macro, key] = String(tag).split(':');
      where.push('EXISTS (SELECT 1 FROM macro_tags t WHERE t.member_id = m.id AND t.kind = ?' + (key ? ' AND t.keys LIKE ?' : '') + ')');
      args.push(macro.toUpperCase()); if (key) args.push(`% ${key} %`);
    }
    const sql = `FROM members m WHERE ${where.join(' AND ')}`;
    const total = this.db.prepare(`SELECT COUNT(*) c ${sql}`).get(...args).c;
    const rows = this.db.prepare(`SELECT m.* ${sql} ORDER BY m.line LIMIT ? OFFSET ?`).all(...args, cap, skip);
    const tags = this.db.prepare('SELECT kind, args, keys FROM macro_tags WHERE member_id = ?');
    return {total, truncated: skip + rows.length < total, rows: rows.map(m => ({
      kind: m.kind, name: m.name, signature: m.signature, line: m.line, params: m.param_count >= 0 ? m.param_count : undefined,
      ...(m.is_virtual ? {virtual: true} : {}), ...(m.is_override ? {override: true} : {}), ...(m.is_final ? {final: true} : {}),
      ...(m.is_pure ? {pure: true} : {}), ...(m.is_static ? {static: true} : {}), ...(m.is_const ? {const: true} : {}),
      ...(m.condition ? {condition: m.condition} : {}),
      tags: tags.all(m.id).map(t => ({kind: t.kind, args: t.args || undefined})),
    }))};
  }

  /**
   * Candidate overrides of `methodName` in classes derived from `symbolId`.
   * Evidence is by name + parameter count + virtual/override markers only: a
   * missing `override` is not proof of absence, and overloads with the same
   * arity cannot be told apart syntactically. Each row says why it matched.
   */
  overrides(symbolId, {methodName, limit, depth = LIMITS.maxDepth} = {}) {
    if (!methodName) throw new Error('overrides needs a method name');
    const cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit);
    const declared = this.methods(symbolId, {name: methodName, limit: 50}).rows;
    const reference = declared.find(m => m.virtual || m.override) ?? declared[0];
    const family = new Set([methodName, `${methodName}_Implementation`, `${methodName}_Validate`]);
    const descendants = this.derived(symbolId, {depth, limit: LIMITS.maxLimit * 5}).rows;
    const select = this.db.prepare('SELECT * FROM members WHERE symbol_id = ? AND name = ?');
    const out = [];
    for (const child of descendants) {
      for (const name of family) {
        for (const m of select.all(child.id, name)) {
          const arityMatch = reference?.params === undefined || m.param_count < 0 || m.param_count === reference.params;
          if (!arityMatch) continue;
          const evidence = [];
          if (m.is_override) evidence.push('explicit-override');
          if (m.is_virtual) evidence.push('virtual');
          if (name !== methodName) evidence.push(name.endsWith('_Implementation') ? 'ue-implementation-suffix' : 'ue-validate-suffix');
          if (!m.is_override && !m.is_virtual && name === methodName) evidence.push('same-name-only');
          out.push({class: child.qname, classId: child.id, file: child.file, line: m.line, name: m.name, signature: m.signature,
            confidence: m.is_override ? 'high' : evidence.includes('ue-implementation-suffix') ? 'medium' : 'low', evidence, certainty: child.certainty,
            ...(m.condition ? {condition: m.condition} : {}), hasBody: flag(m.has_body) || undefined});
        }
      }
    }
    const rank = {high: 0, medium: 1, low: 2};
    out.sort((a, b) => rank[a.confidence] - rank[b.confidence] || a.class.localeCompare(b.class));
    return {declaredIn: reference ? {signature: reference.signature, line: reference.line} : undefined, total: out.length, rows: out.slice(0, cap), truncated: out.length > cap,
      note: 'Syntactic candidates only: matched by name, parameter count and virtual/override markers. A missing override keyword does not prove there is no override.'};
  }

  /** Classes carrying UINTERFACE, plus classes that list an I-interface among their bases. */
  interfaces(symbolId, {limit} = {}) {
    const cap = clampInt(limit, LIMITS.defaultLimit, 1, LIMITS.maxLimit);
    const target = this.symbolById(symbolId);
    if (!target) throw new Error(`Unknown symbol id ${symbolId}`);
    const isUObject = this.tagsOf(symbolId).some(t => t.kind === 'UINTERFACE');
    // `UFoo` (UINTERFACE) pairs with `IFoo`: pair by shared stem AND evidence, not by prefix alone.
    const stem = target.name.replace(/^[UI](?=[A-Z])/, '');
    const pairName = `${isUObject ? 'I' : 'U'}${stem}`;
    const pair = this.find({name: pairName, limit: 5}).rows;
    const pairEvidence = pair.map(p => ({...p, confirmedUinterface: isUObject ? true : this.tagsOf(p.id).some(t => t.kind === 'UINTERFACE')}));
    const implementers = this.derived(isUObject && pair[0] ? pair[0].id : symbolId, {depth: 1, limit: cap});
    return {target, uinterface: isUObject || pairEvidence.some(p => p.confirmedUinterface), pair: pairEvidence, implementers: implementers.rows,
      total: implementers.total, truncated: implementers.truncated,
      note: 'The U/I pairing is a naming-convention candidate; it is marked confirmed only when the U-side carries UINTERFACE.'};
  }
}

/** Trim a result to the inline byte budget, dropping tail rows and saying so. */
export function boundOutput(payload, maxBytes = LIMITS.maxBytes) {
  let text = JSON.stringify(payload);
  if (Buffer.byteLength(text) <= maxBytes || !Array.isArray(payload.rows)) return {payload, bytes: Buffer.byteLength(text), trimmed: 0};
  const rows = [...payload.rows];
  let trimmed = 0;
  while (rows.length > 1 && Buffer.byteLength(JSON.stringify({...payload, rows})) > maxBytes) { rows.pop(); trimmed++; }
  return {payload: {...payload, rows, truncated: true, outputTrimmed: trimmed}, bytes: Buffer.byteLength(JSON.stringify({...payload, rows})), trimmed};
}
