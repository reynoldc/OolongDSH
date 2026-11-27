import {createHash} from 'node:crypto';
import {discoverSources} from './discover.js';
import {getProvider} from './providers/index.js';
import {openDatabase, readMetaTable} from './schema.js';
import {scopeSignature} from './scope.js';

/** Worker-only metadata check: no content reads, parser, or extraction imports. */
export function checkSources(job) {
  const db = openDatabase(job.dbFile, {readonly: true});
  try {
    const meta = readMetaTable(db);
    if (!meta.built_at) return {snapshot: false, changed: false};
    const found = discoverSources(job.workspace, getProvider(job.providerId), job.options);
    const current = [...found.files, ...found.skipped].map(item => [item.path, item.size, item.mtimeMs]).sort((a, b) => a[0].localeCompare(b[0]));
    const known = db.prepare('SELECT path, size, mtime_ms FROM files ORDER BY path').all();
    const scope = scopeSignature(job.providerId, job.options);
    const fingerprint = createHash('sha1').update(JSON.stringify([job.signature, scope, current, [...found.missingDirs].sort()])).digest('hex');
    const rows = new Map(known.map(row => [row.path, row]));
    const changed = meta.signature !== job.signature || meta.scope_signature !== scope ||
      JSON.stringify([...JSON.parse(meta.missing_dirs ?? '[]')].sort()) !== JSON.stringify([...found.missingDirs].sort()) ||
      current.length !== known.length || current.some(([path, size, mtime]) => {
        const row = rows.get(path); return !row || row.size !== size || row.mtime_ms !== mtime;
      });
    return {snapshot: true, changed, fingerprint};
  } finally { db.close(); }
}
