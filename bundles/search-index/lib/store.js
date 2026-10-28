/** Transactional path snapshots. Metadata is the atomic commit pointer. */
import {createHash,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,readdir,writeFile,rename,rm,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join,resolve,basename} from 'node:path';
import {toPosix,isInsideRoot} from './pattern.js';
import {rootKey} from './root-policy.js';
import {serialize} from './async.js';
import {capturePaths} from './build-process.js';

export const DEFAULT_TTL_MS=300000;
export const DEFAULT_EXCLUDES=Object.freeze(['__ExternalActors__','__ExternalObjects__','GeneratedSoundBanks','Intermediate','DerivedDataCache','Saved','Binaries','.git']);
export const DEFAULT_EXCLUDE_EXTENSIONS=Object.freeze(['.uasset','.umap','.ubulk','.uexp','.pak']);
export function domainDir(){return join(resolve((process.env.DSH_HOME??'').trim()||join(homedir(),'.dsh')),'storages','search-index');}
export function workspaceKey(workspace){return rootKey(workspace);}
export function workspaceHash(workspace){return createHash('sha256').update(workspaceKey(workspace)).digest('hex').slice(0,16);}
export function indexFiles(workspace){const stem=join(domainDir(),workspaceHash(workspace));return {stem,paths:stem+'.paths',meta:stem+'.meta.json'};}

export async function readMeta(workspace){
  try{return JSON.parse(await readFile(indexFiles(workspace).meta,'utf8'));}
  catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return undefined;throw e;}
}
export function snapshotPath(workspace,meta){
  const files=indexFiles(workspace);
  if(!meta?.pathsFile)return files.paths; // legacy .paths file
  if(basename(meta.pathsFile)!==meta.pathsFile || !meta.pathsFile.startsWith(workspaceHash(workspace)+'.') || !meta.pathsFile.endsWith('.paths'))
    throw new Error('Invalid index snapshot filename');
  return join(dirname(files.meta),meta.pathsFile);
}
export async function readSnapshot(workspace){
  // A concurrent commit may retire the filename between pointer read and open.
  // Retry from the current pointer; never mix an old meta with new bytes.
  for(let attempt=0;attempt<3;attempt++) {
    const meta=await readMeta(workspace);
    if(!meta)return undefined;
    try{
      const buffer=await readFile(snapshotPath(workspace,meta));
      if(buffer.length!==meta.bytes)return undefined;
      return {meta,buffer};
    }catch(e){if(e.code!=='ENOENT')throw e;}
  }
  return undefined;
}

export async function resolveRipgrep(){
  const override=(process.env.DSH_RIPGREP_PATH??'').trim();
  if(override){if(!existsSync(override))throw new Error('DSH_RIPGREP_PATH does not exist');return override;}
  // The installation resolver is authoritative. Do not silently mask a broken
  // installed binary by importing an unrelated npx/cache copy.
  const shipped=await import('@deepseek-ai/dsh-tool-fs-search');
  const binary=await shipped.resolveRgPath();
  if(!existsSync(binary))throw new Error('Packaged ripgrep binary not found');
  return binary;
}

export function buildArgv(roots,excludes,filters=[]){
  const args=['--files','--no-config','--no-ignore','--hidden',...filters];
  for(const name of excludes){
    if(!name||/[\/\\*?{}\[\]!]/.test(name))throw new Error('Invalid excluded directory basename: '+name);
    args.push(`--glob=!**/${name}/**`,`--glob=!**/${name}`);
  }
  return [...args,'--',...roots];
}

/** Explicitly selecting a pruned subtree opens that subtree, not other roots. */
export function scanExcludes(target,excludes){
  const key=value=>process.platform==='win32'?value.toLowerCase():value;
  const segments=toPosix(target).split('/').map(key);
  return excludes.filter(name=>!segments.includes(key(name)));
}

async function buildUnlocked(options){
  const {workspace,roots,excludes,signal,subprocess,binary:given,timeoutMs=180000,maxBytes}=options;
  signal?.throwIfAborted();
  const files=indexFiles(workspace);
  await mkdir(dirname(files.meta),{recursive:true});
  const usable=[],missingRoots=[],seen=new Set();
  for(const root of roots){
    signal?.throwIfAborted();
    if(seen.has(rootKey(root)))continue;
    seen.add(rootKey(root));
    try{const info=await stat(root);if(info.isDirectory())usable.push(root);else missingRoots.push(root);}
    catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')missingRoots.push(root);else throw e;}
  }
  if(!usable.length)throw new Error('None of the index roots exists');
  // Main workspace is never silently omitted while extras exist.
  if(!usable.some(root=>rootKey(root)===rootKey(workspace)))throw new Error('Workspace root is unavailable');
  const binary=given??await resolveRipgrep();
  signal?.throwIfAborted();
  const prior=await readMeta(workspace);
  const token=randomUUID();
  const snapshot=files.stem+'.'+token+'.paths';
  const temporary=snapshot+'.tmp';
  const metaTmp=files.meta+'.'+token+'.tmp';
  const started=Date.now();
  const budget=AbortSignal.timeout(timeoutMs);
  const combined=signal?AbortSignal.any([signal,budget]):budget;
  let committed=false;
  try{
    const inventoryRoots=usable.filter(root=>!usable.some(other=>rootKey(root)!==rootKey(other)&&isInsideRoot(toPosix(root),toPosix(other))));
    const {rows}=await capturePaths({binary,argv:buildArgv(inventoryRoots,excludes),cwd:workspace,file:temporary,signal:combined,subprocess,maxBytes});
    combined.throwIfAborted();
    const info=await stat(temporary);
    const meta={workspace:toPosix(workspace),roots:usable.map(toPosix),requestedRoots:roots.map(toPosix),missingRoots:missingRoots.map(toPosix),
      excludes:[...excludes],builtAt:new Date().toISOString(),buildMs:Date.now()-started,fileCount:rows,bytes:info.size,pathsFile:basename(snapshot)};
    await rename(temporary,snapshot);
    await writeFile(metaTmp,JSON.stringify(meta,null,2)+'\n',{encoding:'utf8',flag:'wx'});
    combined.throwIfAborted();
    // The old data file is immutable and remains readable until readers have
    // released it. Publishing a single metadata pointer cannot pair old roots
    // with partial/new bytes, even across independent readers.
    await rename(metaTmp,files.meta);
    committed=true;
    // Keep current + previous generation. readSnapshot retries a retired-file
    // race, so older names can be removed without returning mismatched data.
    const keep=new Set([meta.pathsFile,prior?.pathsFile]);
    for(const name of await readdir(dirname(files.meta))) {
      if(name.startsWith(workspaceHash(workspace)+'.') && name.endsWith('.paths') && !keep.has(name))
        await rm(join(dirname(files.meta),name),{force:true}).catch(()=>{});
    }
    return {meta,missingRoots,paths:snapshot};
  }finally{
    await rm(temporary,{force:true});await rm(metaTmp,{force:true});
    if(!committed)await rm(snapshot,{force:true});
  }
}
export function buildIndex(options){return serialize(indexFiles(options.workspace).stem,()=>buildUnlocked(options),options.signal);}

/** Keep committed generations until explicit clear; never remove an active reader's file. */
export function removeIndex(workspace){return serialize(indexFiles(workspace).stem,async()=>{
  const files=indexFiles(workspace),dir=dirname(files.meta),prefix=workspaceHash(workspace)+'.';
  let names;try{names=await readdir(dir);}catch(e){if(e.code==='ENOENT')return;throw e;}
  await rm(files.meta,{force:true});
  for(const name of names)if(name.startsWith(prefix)&&(name.endsWith('.paths')||name.endsWith('.tmp')))await rm(join(dir,name),{force:true});
});}
export function isStale(meta,ttlMs){const built=Date.parse(meta?.builtAt);return !Number.isFinite(built)||Date.now()-built>ttlMs;}
export async function directoryMtime(directory){try{return (await stat(directory)).mtimeMs;}catch{return undefined;}}
