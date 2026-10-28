import {resolve} from 'node:path';
import {toPosix} from './pattern.js';

export function normalizeRoot(directory) {
  const root=toPosix(resolve(directory));
  return root.endsWith('/') && root.length>1 && !/^[A-Za-z]:\/$/.test(root) ? root.replace(/\/+$/,'') : root;
}

export function rootKey(directory) {
  const normalized=normalizeRoot(directory);
  return process.platform==='win32' ? normalized.toLowerCase() : normalized;
}

/** Per-workspace extra roots must not leak into unrelated workspaces. */
export function configuredRoots(workspace, sharedExtras=[], workspaces=[]) {
  const root=normalizeRoot(workspace);
  const entry=workspaces.find(entry=>rootKey(entry.path)===rootKey(root));
  const values=[root,...sharedExtras,...(entry?.extraRoots??[])];
  const seen=new Set();
  return values.map(normalizeRoot).filter(value=>{
    const key=rootKey(value);
    if(seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A roots/excludes change requires a rebuild before returning results. */
export function configurationMatches(meta, roots, excludes) {
  if(!meta) return false;
  const requested=meta.requestedRoots??meta.roots;
  if(!Array.isArray(requested)||!Array.isArray(meta.excludes)) return false;
  return JSON.stringify(requested.map(rootKey))===JSON.stringify(roots.map(rootKey)) &&
    JSON.stringify(meta.excludes)===JSON.stringify([...excludes]);
}

/** Omitting path means all configured roots; an explicit path scopes results. */
export function queryScope(path, workdir) {
  return path===undefined ? undefined : normalizeRoot(resolve(workdir,path));
}
