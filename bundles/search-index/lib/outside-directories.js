import {isAbsolute,parse} from 'node:path';
import {normalizeRoot,rootKey} from './root-policy.js';
import {isInsideRoot} from './pattern.js';

export const OUTSIDE_DIRECTORY_LIMIT=50;
export const EXTRA_ROOT_LIMIT=32;
const nameKey=value=>process.platform==='win32'?value.toLowerCase():value;
const safePath=value=>typeof value==='string'&&value.length>0&&value.length<=4096&&isAbsolute(value)&&!/[\x00-\x1f]/.test(value);

/** Evidence only: a directory must be an actual outside-roots scope of a successful fallback glob. */
export function outsideDirectoryScopes(record){
  if(record?.tool!=='glob'||record.status!=='success'||record.source!=='scan'||record.reason!=='outside-roots')return [];
  const scopes=new Set((record.scopePaths??[]).filter(safePath).map(rootKey));
  const outside=new Set((record.coverage??[]).filter(item=>item?.kind==='outside-roots'&&safePath(item.path)).map(item=>rootKey(item.path)));
  const seen=new Set();
  return (record.directories??[]).filter(safePath).map(normalizeRoot).filter(path=>{
    const key=rootKey(path);if(!scopes.has(key)||!outside.has(key)||seen.has(key))return false;seen.add(key);return true;
  });
}

/** Aggregate the entire retained session window, not its paginated record projection. */
export function aggregateOutsideDirectories(records){
  const entries=new Map();
  for(const record of records){
    if(!safePath(record.workspace))continue;
    const workspace=normalizeRoot(record.workspace);
    for(const path of outsideDirectoryScopes(record)){
      const key=JSON.stringify([rootKey(workspace),rootKey(path)]);
      let entry=entries.get(key);
      if(!entry){entry={workspace,path,calls:0,durationMs:null,timedCalls:0,lastAt:0};entries.set(key,entry);}
      entry.calls++;entry.lastAt=Math.max(entry.lastAt,record.at);
      // Full tool-observer elapsed time per corresponding scope, never divided
      // across roots or described as exclusive filesystem scan time.
      if(Number.isFinite(record.durationMs)&&record.durationMs>=0){entry.durationMs=(entry.durationMs??0)+record.durationMs;entry.timedCalls++;}
    }
  }
  const sorted=[...entries.values()].sort((a,b)=>b.calls-a.calls||(b.durationMs??-1)-(a.durationMs??-1)||b.lastAt-a.lastAt||a.workspace.localeCompare(b.workspace)||a.path.localeCompare(b.path));
  return {outsideDirectories:sorted.slice(0,OUTSIDE_DIRECTORY_LIMIT),outsideDirectoriesTruncated:sorted.length>OUTSIDE_DIRECTORY_LIMIT};
}

export function isBroadRoot(path){
  const normalized=normalizeRoot(path);
  return rootKey(normalized)===rootKey(parse(normalized).root);
}

/** Pure, conservative exclusion check: nested extra roots cannot reset pruning. */
export function isExcludedDirectory(workspace,path,roots,excludes){
  const target=normalizeRoot(path),workspaceRoot=normalizeRoot(workspace);
  const names=new Set(excludes.map(nameKey));
  const hasExcluded=parts=>parts.filter(Boolean).some(part=>names.has(nameKey(part)));
  // Outside the workspace, adding any descendant of an excluded basename would
  // actively bypass pruning, even if another extra root already covers it.
  if(!isInsideRoot(target,workspaceRoot)&&hasExcluded(target.slice(parse(target).root.length).split(/[\\/]+/)))return true;
  // Check ALL containing roots, not just the deepest one: a root added beneath
  // workspace/Saved must not turn Saved/Child into an eligible directory.
  return roots.map(normalizeRoot).filter(root=>isInsideRoot(target,root)).some(root=>hasExcluded(target.slice(root.length).split(/[\\/]+/)));
}

/** Current policy only; never mutate historical record.coverage or stat/build targets. */
export function outsideDirectoryStatus({workspace,path,roots,excludes,extraRoots=roots.slice(1)}){
  const target=normalizeRoot(path);
  if(isBroadRoot(target))return 'broad-root';
  if(isExcludedDirectory(workspace,target,roots,excludes))return 'excluded';
  if(roots.some(root=>isInsideRoot(target,normalizeRoot(root))))return 'covered';
  if(new Set(extraRoots.map(rootKey)).size>=EXTRA_ROOT_LIMIT)return 'root-limit';
  return 'available';
}
