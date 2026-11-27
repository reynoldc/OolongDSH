/**
 * Builds or refreshes one symbol database. Synchronous by design: it runs inside
 * a worker thread (see worker.js) so the Host thread never blocks, and it polls
 * a shared control word for cancellation between files.
 *
 * Each pass is ONE write transaction: concurrent readers (WAL) see either the
 * old snapshot or the new one, never a half-updated database. Cancelling rolls
 * the transaction back.
 *
 * @module @local/dsh-search-index/symbols/indexer
 */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {SCHEMA_VERSION, createSchema, openDatabase, readMetaTable} from './schema.js';
import {discoverSources} from './discover.js';
import {scopeSignature} from './scope.js';
import {getProvider} from './providers/index.js';

/** Identity of everything that changes extraction output; a change forces a full re-parse. */
export function configSignature(providerId, options, parserVersion) {
  const provider = getProvider(providerId);
  return createHash('sha1').update(JSON.stringify({
    schema: SCHEMA_VERSION, provider: providerId, providerVersion: provider?.version, parserVersion,
    callMacros: [...(options.callMacros ?? [])].sort(), identMacros: [...(options.identMacros ?? [])].sort(),
  })).digest('hex');
}

const sha1 = buffer => createHash('sha1').update(buffer).digest('hex');

function decode(buffer) {
  let text = buffer.toString('utf8');
  const encodingIssue = text.includes('\uFFFD');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return {text, encodingIssue};
}

/**
 * @param {object} job
 * @param {string} job.workspace
 * @param {string} job.dbFile
 * @param {string} job.providerId
 * @param {{sourceDirs:string[],excludes:string[],callMacros:string[],identMacros:string[]}} job.options
 * @param {string} job.signature
 * @param {string} job.parserVersion
 * @param {(parser: any, text: string, opts: object) => any} job.extract - injected so tests can run without wasm.
 * @param {any} job.parser
 * @param {(progress: object) => void} [job.onProgress]
 * @param {() => boolean} [job.isCancelled]
 * @returns {{status: 'committed'|'cancelled', stats: object}}
 */
export function runIndex(job) {
  const provider = getProvider(job.providerId);
  if (!provider) throw new Error(`Unknown symbol project type: ${job.providerId}`);
  const started = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  const cancelled = () => job.isCancelled?.() === true;
  const stats = {discovered: 0, parsed: 0, unchanged: 0, removed: 0, skipped: 0, failed: 0, withErrors: 0, symbols: 0, missingDirs: [], encodingIssues: 0};
  const db = openDatabase(job.dbFile);
  try {
    // Initialization can throw too; the handle must still be closed.
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    createSchema(db);
    const meta = readMetaTable(db);
    const sameConfig = meta.signature === job.signature;
    let found;
    job.onProgress?.({phase: 'discover', done: 0, total: 0, symbols: 0, parsed: 0, elapsedMs: elapsed()});
    if (cancelled()) return {status: 'cancelled', stats};
    try { found = discoverSources(job.workspace, provider, job.options, {isCancelled: cancelled}); }
    catch (error) { if (cancelled()) return {status: 'cancelled', stats}; throw error; }
    if (cancelled()) return {status: 'cancelled', stats};
    stats.discovered = found.files.length + found.skipped.length;
    stats.missingDirs = found.missingDirs;
    const known = new Map(db.prepare('SELECT id, path, size, mtime_ms, hash, status, reason FROM files').all().map(row => [row.path, row]));
    const preprocess = provider.createPreprocess(job.options);

    const insertFile = db.prepare('INSERT INTO files(path,size,mtime_ms,hash,status,reason,error_count,error_lines,encoding_issue,parsed_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    const updateFileStat = db.prepare('UPDATE files SET size=?, mtime_ms=? WHERE id=?');
    const deleteFile = db.prepare('DELETE FROM files WHERE id=?');
    const insertSymbol = db.prepare('INSERT INTO symbols(file_id,kind,name,qname,namespace,parent,line,end_line,is_template,has_body_marker,condition) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const insertBase = db.prepare('INSERT INTO bases(symbol_id,raw,name,qualifier,access,is_virtual,line) VALUES (?,?,?,?,?,?,?)');
    const insertMember = db.prepare('INSERT INTO members(symbol_id,kind,name,signature,param_count,is_virtual,is_override,is_final,is_static,is_const,is_pure,has_body,line,condition) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const insertTag = db.prepare('INSERT INTO macro_tags(symbol_id,member_id,kind,args,keys,line) VALUES (?,?,?,?,?,?)');

    const writeTags = (symbolId, memberId, tags) => {
      for (const tag of tags) insertTag.run(symbolId, memberId, tag.kind, tag.args, ` ${tag.keys.join(' ')} `, tag.line);
    };

    db.exec('BEGIN IMMEDIATE');
    let done = 0;
    const total = found.files.length;
    const reportEvery = Math.max(1, Math.floor(total / 200));
    const live = new Set();
    const progress = (phase) => job.onProgress?.({phase, done, total, symbols: stats.symbols, parsed: stats.parsed, elapsedMs: elapsed()});
    progress('parse');

    // Skipped files are recorded so coverage reports are honest.
    for (const item of found.skipped) {
      if (cancelled()) { db.exec('ROLLBACK'); return {status: 'cancelled', stats}; }
      live.add(item.path);
      const previous = known.get(item.path);
      if (previous && previous.status === 'skipped' && previous.reason === item.reason && previous.size === item.size) {
        updateFileStat.run(item.size, item.mtimeMs, previous.id);
        continue;
      }
      if (previous) deleteFile.run(previous.id);
      insertFile.run(item.path, item.size, item.mtimeMs, '', 'skipped', item.reason, 0, '', 0, Date.now());
      stats.skipped++;
    }

    for (const item of found.files) {
      if (cancelled()) { db.exec('ROLLBACK'); return {status: 'cancelled', stats}; }
      live.add(item.path);
      const previous = known.get(item.path);
      // Report completed files, not the file that is about to be parsed.
      if (done > 0 && done % reportEvery === 0) progress('parse');
      done++;
      if (sameConfig && previous && previous.status === 'ok' && previous.size === item.size && previous.mtime_ms === item.mtimeMs) { stats.unchanged++; continue; }
      let buffer;
      try { buffer = readFileSync(item.abs); } catch (error) {
        if (previous) deleteFile.run(previous.id);
        insertFile.run(item.path, item.size, item.mtimeMs, '', 'failed', `read: ${error.code ?? error.message}`.slice(0, 120), 0, '', 0, Date.now());
        stats.failed++;
        continue;
      }
      const hash = sha1(buffer);
      if (sameConfig && previous && previous.status === 'ok' && previous.hash === hash) {
        updateFileStat.run(item.size, item.mtimeMs, previous.id); // touched but identical: no re-parse
        stats.unchanged++;
        continue;
      }
      const {text, encodingIssue} = decode(buffer);
      let result;
      try { result = job.extract(job.parser, text, {preprocess}); } catch (error) {
        if (previous) deleteFile.run(previous.id);
        insertFile.run(item.path, item.size, item.mtimeMs, hash, 'failed', `parse: ${String(error.message ?? error)}`.slice(0, 120), 0, '', encodingIssue ? 1 : 0, Date.now());
        stats.failed++;
        continue;
      }
      if (previous) deleteFile.run(previous.id); // cascades to symbols, bases, members, tags
      // `hasError` also covers MISSING nodes, which have no ERROR node of their own; one definition of "has parse errors".
      const errorCount = result.diagnostics.hasError ? Math.max(1, result.diagnostics.errorCount) : 0;
      const {lastInsertRowid: fileId} = insertFile.run(item.path, item.size, item.mtimeMs, hash, 'ok', '', errorCount,
        result.diagnostics.errorLines.join(','), encodingIssue ? 1 : 0, Date.now());
      if (result.diagnostics.hasError) stats.withErrors++;
      if (encodingIssue) stats.encodingIssues++;
      for (const symbol of result.symbols) {
        const {lastInsertRowid: symbolId} = insertSymbol.run(fileId, symbol.kind, symbol.name, symbol.qname, symbol.namespace, symbol.parent,
          symbol.line, symbol.endLine, symbol.isTemplate ? 1 : 0, symbol.hasBodyMarker ? 1 : 0, symbol.condition);
        stats.symbols++;
        for (const base of symbol.bases) insertBase.run(symbolId, base.raw, base.name, base.qualifier, base.access, base.virtual ? 1 : 0, base.line);
        writeTags(symbolId, null, symbol.tags);
        for (const member of symbol.members) {
          const {lastInsertRowid: memberId} = insertMember.run(symbolId, member.kind, member.name, member.signature, member.paramCount ?? -1,
            member.isVirtual ? 1 : 0, member.isOverride ? 1 : 0, member.isFinal ? 1 : 0, member.isStatic ? 1 : 0, member.isConst ? 1 : 0,
            member.isPure ? 1 : 0, member.hasBody ? 1 : 0, member.line, member.condition);
          writeTags(symbolId, memberId, member.tags);
        }
      }
      stats.parsed++;
    }

    for (const [path, row] of known) {
      if (cancelled()) { db.exec('ROLLBACK'); return {status: 'cancelled', stats}; }
      if (!live.has(path)) { deleteFile.run(row.id); stats.removed++; }
    }
    done = total;
    progress('commit');

    const totals = db.prepare("SELECT (SELECT COUNT(*) FROM files WHERE status='ok') ok, (SELECT COUNT(*) FROM files WHERE status='skipped') skipped, (SELECT COUNT(*) FROM files WHERE status='failed') failed, (SELECT COUNT(*) FROM files WHERE status='ok' AND error_count>0) withErrors, (SELECT COUNT(*) FROM symbols) symbols, (SELECT COUNT(*) FROM files WHERE encoding_issue=1) encodingIssues").get();
    const set = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)');
    set.run('signature', job.signature);
    set.run('scope_signature', scopeSignature(job.providerId, job.options));
    set.run('provider', job.providerId);
    set.run('provider_version', String(provider.version));
    set.run('parser_version', job.parserVersion);
    set.run('workspace', job.workspace);
    set.run('source_dirs', JSON.stringify(found.dirs));
    set.run('missing_dirs', JSON.stringify(found.missingDirs));
    set.run('built_at', new Date().toISOString());
    set.run('totals', JSON.stringify(totals));
    // Snapshot timing is sampled just before publication, excludes COMMIT/checkpoint
    // and matches the returned stats. Host progress measures the full shared build.
    stats.ms = elapsed();
    set.run('last_pass', JSON.stringify(stats));
    if (cancelled()) { db.exec('ROLLBACK'); return {status: 'cancelled', stats}; }
    db.exec('COMMIT');
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    stats.totals = totals;
    return {status: 'committed', stats};
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* no open transaction */ }
    throw error;
  } finally {
    stats.ms ??= elapsed(); // cancelled discovery/parse passes have a duration too
    db.close();
  }
}
