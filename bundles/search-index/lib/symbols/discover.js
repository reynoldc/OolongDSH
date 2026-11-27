/**
 * Source file discovery for the symbol index.
 *
 * Only configured source directories are walked (never the whole workspace and
 * never engine roots). Skipped files are returned with a reason so coverage is
 * reportable, not silently smaller than it looks.
 *
 * @module @local/dsh-search-index/symbols/discover
 */
import {readdirSync, lstatSync} from 'node:fs';
import {join, extname} from 'node:path';

const toPosix = value => value.replace(/\\/g, '/');

/**
 * @param {string} workspace - absolute workspace root.
 * @param {object} provider - project type (see providers/index.js).
 * @param {{sourceDirs: string[], excludes: string[]}} options
 * @param {{isCancelled?: () => boolean}} [hooks]
 * @returns {{files: Array<{path:string,abs:string,size:number,mtimeMs:number}>, skipped: Array<{path:string,size:number,mtimeMs:number,reason:string}>, missingDirs: string[], dirs: string[]}}
 */
export function discoverSources(workspace, provider, options, hooks = {}) {
  const dirs = options.sourceDirs.length ? options.sourceDirs : provider.defaultSourceDirs;
  const excluded = new Set([...provider.excludeDirs, ...options.excludes].map(name => name.toLowerCase()));
  const extensions = new Set(provider.extensions);
  const files = [], skipped = [], missingDirs = [], seen = new Set();

  const walk = (abs, rel) => {
    if (hooks.isCancelled?.()) throw new Error('cancelled');
    const directoryStat = lstatSync(abs);
    if (directoryStat.isSymbolicLink()) throw new Error('Symbol source directory is a symbolic link: ' + abs);
    if (!directoryStat.isDirectory()) throw new Error('Symbol source directory disappeared: ' + abs);
    let entries;
    // Any failed/incomplete traversal aborts the pass: it is not evidence of deletion.
    entries = readdirSync(abs, {withFileTypes: true});
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue; // never follow links: cycles and escapes from the workspace
      const childAbs = join(abs, entry.name), childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name.toLowerCase())) walk(childAbs, childRel);
        continue;
      }
      if (!entry.isFile() || !extensions.has(extname(entry.name).toLowerCase())) continue;
      if (seen.has(childRel.toLowerCase())) continue;
      seen.add(childRel.toLowerCase());
      let stat;
      stat = lstatSync(childAbs);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const item = {path: childRel, abs: childAbs, size: stat.size, mtimeMs: stat.mtimeMs};
      const pattern = provider.excludeFiles.find(re => re.test(entry.name));
      if (pattern) skipped.push({...item, reason: 'excluded-pattern'});
      else if (stat.size > provider.maxFileBytes) skipped.push({...item, reason: 'too-large'});
      else files.push(item);
    }
  };

  const workspaceStat = lstatSync(workspace);
  if (workspaceStat.isSymbolicLink()) throw new Error('Symbol source workspace is a symbolic link: ' + workspace);
  for (const dir of dirs) {
    const parts = toPosix(dir).split('/');
    // Check every configured-root component, not just children returned by readdir.
    // A root or ancestor junction must never expand the configured source scope.
    let abs = workspace, missing = false;
    for (const part of parts) {
      if (!part || part === '..' || part === '.' || part.includes(':')) throw new Error('Unsafe source directory: ' + dir);
      if (excluded.has(part.toLowerCase())) { missing = true; break; }
      abs = join(abs, part);
      let stat;
      try { stat = lstatSync(abs); } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
        missing = true; break;
      }
      if (stat.isSymbolicLink()) throw new Error('Symbol source directory is a symbolic link: ' + abs);
      if (!stat.isDirectory()) { missing = true; break; }
    }
    if (missing) { missingDirs.push(dir); continue; }
    walk(abs, toPosix(dir));
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {files, skipped, missingDirs, dirs: [...dirs]};
}
