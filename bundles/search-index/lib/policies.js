import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {domainDir} from './store.js';
import {rootKey,normalizeRoot} from './root-policy.js';

const INVALID_BASENAME=/[\/\\*?{}\[\]!\x00-\x1f]/;
export function validatePolicy(policy){
  if(!policy||!Array.isArray(policy.extraRoots)||!Array.isArray(policy.excludes)||!Number.isInteger(policy.ttlMs))throw new Error('Invalid index policy');
  if(policy.extraRoots.length>32||policy.excludes.length>64||policy.ttlMs<1000||policy.ttlMs>86400000)throw new Error('Index policy limits exceeded (TTL 1 second–24 hours)');
  const roots=[];
  for(const root of policy.extraRoots){
    if(typeof root!=='string'||root.length>4096||!isAbsolute(root)||/[\x00-\x1f]/.test(root))throw new Error('Extra roots must be absolute directory paths');
    const normalized=normalizeRoot(root.trim());if(!roots.some(r=>rootKey(r)===rootKey(normalized)))roots.push(normalized);
  }
  const excludes=[];
  for(const name of policy.excludes){if(typeof name!=='string'||!name.trim()||name.length>128||['.','..'].includes(name.trim())||INVALID_BASENAME.test(name))throw new Error('Excludes must be directory basenames, not paths or globs');if(!excludes.includes(name.trim()))excludes.push(name.trim());}
  return {extraRoots:roots,excludes,ttlMs:policy.ttlMs};
}

/** Small, versioned settings document; optimistic revision guards stale pages. */
export class IndexPolicies {
  entries=new Map();
  tail=Promise.resolve();
  constructor(file){this.file=file;}
  async load(){
    let doc;try{doc=JSON.parse(await readFile(this.file,'utf8'));}catch(e){if(e.code==='ENOENT')return;throw new Error('Index settings could not be read: '+e.message);}
    if(doc.version!==1||!Array.isArray(doc.workspaces))throw new Error('Unsupported index settings format');
    for(const entry of doc.workspaces){if(typeof entry.workspace!=='string'||!isAbsolute(entry.workspace)||!Number.isInteger(entry.revision)||entry.revision<1)throw new Error('Invalid saved workspace policy');
      this.entries.set(rootKey(entry.workspace),{workspace:normalizeRoot(entry.workspace),revision:entry.revision,policy:validatePolicy(entry.policy)});}
  }
  get(workspace){return this.entries.get(rootKey(workspace));}
  list(){return [...this.entries.values()].map(e=>e.workspace);}
  update(workspace,policy,expectedRevision){
    const operation=this.tail.catch(()=>{}).then(async()=>{
      const key=rootKey(workspace),existing=this.entries.get(key);
      if((existing?.revision??0)!==expectedRevision){const e=new Error('Settings changed in another window. Refresh before saving.');e.code='INDEX_SETTINGS_CONFLICT';throw e;}
      const next={workspace:normalizeRoot(workspace),revision:expectedRevision+1,policy:validatePolicy(policy)};
      const entries=new Map(this.entries);entries.set(key,next);
      const text=JSON.stringify({version:1,workspaces:[...entries.values()]},null,2)+'\n';
      await mkdir(join(this.file,'..'),{recursive:true});
      const temporary=this.file+'.'+randomUUID()+'.tmp';
      try{await writeFile(temporary,text,{encoding:'utf8',flag:'wx'});await rename(temporary,this.file);}
      finally{await rm(temporary,{force:true});}
      this.entries=entries;
      return next;
    });this.tail=operation;return operation;
  }
}
export const name='search-index-policies';
export async function apply(ctx){
  const policies=new IndexPolicies(join(domainDir(),'settings.json'));
  await policies.load();
  ctx.provide('searchIndexPolicies',policies);
  ctx.effect(()=>async()=>{await policies.tail.catch(()=>{});});
}
