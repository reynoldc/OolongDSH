import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {domainDir} from './store.js';
import {rootKey,normalizeRoot} from './root-policy.js';
import {PROVIDER_IDS} from './symbols/providers/index.js';

export const DEFAULT_SYMBOLS=Object.freeze({enabled:false,autoUpdate:false,provider:'',sourceDirs:[],callMacros:[],identMacros:[]});
const MACRO_NAME=/^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Source directories are workspace-relative, forward-slash, with no traversal. */
function relativeDir(value){
  if(typeof value!=='string')throw new Error('Source directories must be strings');
  const text=value.trim().replace(/\\/g,'/').replace(/^\.\//,'').replace(/\/+$/,'');
  if(!text||text.length>260||/[\x00-\x1f*?{}\[\]!]/.test(text)||isAbsolute(text)||/^[A-Za-z]:/.test(text)||text.split('/').some(part=>part===''||part==='..'||part==='.'))
    throw new Error('Source directories must be workspace-relative paths without .. or globs: '+String(value).slice(0,80));
  return text;
}
function unique(list,map){const seen=new Set(),out=[];for(const item of list){const value=map(item);if(!seen.has(value)){seen.add(value);out.push(value);}}return out;}
/** Optional source-symbol index settings. Disabled unless a project type is chosen. */
export function validateSymbols(symbols){
  if(symbols===undefined||symbols===null)return {...DEFAULT_SYMBOLS};
  if(typeof symbols!=='object'||Array.isArray(symbols))throw new Error('Invalid symbol index policy');
  const {enabled,autoUpdate=false,provider,sourceDirs=[],callMacros=[],identMacros=[]}=symbols;
  if(typeof enabled!=='boolean')throw new Error('symbols.enabled must be a boolean');
  if(typeof autoUpdate!=='boolean')throw new Error('symbols.autoUpdate must be a boolean');
  if(!Array.isArray(sourceDirs)||!Array.isArray(callMacros)||!Array.isArray(identMacros))throw new Error('Invalid symbol index policy lists');
  if(sourceDirs.length>32||callMacros.length>64||identMacros.length>64)throw new Error('Symbol index policy limits exceeded');
  if(typeof provider!=='string'||(provider!==''&&!PROVIDER_IDS.includes(provider)))throw new Error('Unknown symbol project type: '+String(provider).slice(0,40));
  if(enabled&&!provider)throw new Error('Choose a project type before enabling the source symbol index');
  const macros=list=>unique(list,name=>{if(typeof name!=='string'||!MACRO_NAME.test(name.trim()))throw new Error('Macro names must be C identifiers');return name.trim();});
  return {enabled,autoUpdate,provider,sourceDirs:unique(sourceDirs,relativeDir),callMacros:macros(callMacros),identMacros:macros(identMacros)};
}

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
  // `symbols` is optional so settings saved before the feature existed stay valid and unchanged.
  const result={extraRoots:roots,excludes,ttlMs:policy.ttlMs};
  if(policy.symbols!==undefined)result.symbols=validateSymbols(policy.symbols);
  return result;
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
