import {TypertRemoteService,Remote,RemoteError} from '@deepseek-ai/dsh-typert-protocol';
import {z} from 'zod';
import {isAbsolute,resolve} from 'node:path';
import {stat} from 'node:fs/promises';
import {normalizeRoot,rootKey} from './root-policy.js';
import {validatePolicy,DEFAULT_SYMBOLS} from './policies.js';
import {listProviders,detectProvider} from './symbols/providers/index.js';
import {outsideDirectoryStatus} from './outside-directories.js';

const Workspace=z.string().min(1).max(4096).refine(value=>isAbsolute(value)&&!/[\x00-\x1f]/.test(value),'Workspace must be an absolute directory path');
const ReadRequest=z.strictObject({workspace:Workspace.optional()});
const ActionRequest=z.strictObject({workspace:Workspace});
const Symbols=z.strictObject({enabled:z.boolean(),autoUpdate:z.boolean().optional(),provider:z.string().max(40),sourceDirs:z.array(z.string().max(260)).max(32),callMacros:z.array(z.string().max(64)).max(64),identMacros:z.array(z.string().max(64)).max(64)});
const Policy=z.strictObject({extraRoots:z.array(z.string()).max(32),excludes:z.array(z.string()).max(64),ttlMs:z.number().int().min(1000).max(86400000),symbols:Symbols.optional()});
const SaveRequest=z.strictObject({workspace:Workspace,expectedRevision:z.number().int().min(0),policy:Policy});
const AddRootRequest=z.strictObject({workspace:Workspace,path:Workspace,expectedRevision:z.number().int().min(0)});
const PACKAGE='@local/dsh-search-index/settings';
const specs={read:ReadRequest,save:SaveRequest,addRoot:AddRootRequest,rebuild:ActionRequest,clear:ActionRequest,cancel:ActionRequest,
  symbolBuild:ActionRequest,symbolCancel:ActionRequest,symbolClear:ActionRequest};

export function descriptors(){return Object.entries(specs).map(([method,schema])=>({
  id:`${PACKAGE}#searchIndexSettings/${method}`,namespace:'searchIndexSettings',service:'searchIndexSettings',method,
  invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',typeSymbol:`${PACKAGE}#${method}Request`,create:()=>schema}}],
  result:{mode:'strict',typeSymbol:`${PACKAGE}#View`,create:()=>z.json()},
  ...(method==='rebuild'||method==='symbolBuild'?{cancellation:{parameter:'signal'}}:{}),
}));}

export class SearchIndexSettings extends TypertRemoteService {
  static inject=['searchIndex','searchIndexPolicies','typert'];
  constructor(ctx){
    super(ctx,'searchIndexSettings');
    for(const method of Object.keys(specs))Remote(this[method],{kind:'method',name:method,private:false,static:false,addInitializer:initialize=>initialize.call(this)});
    ctx.typert.register({package:PACKAGE,face:'host',model:{},schemas:[],invocations:descriptors()});
  }
  assertOwner(){
    const principal=this.ctx.invocation?.peer?.principal;
    if(principal && principal.kind!=='owner')throw new RemoteError('gateway/forbidden','Index settings are available only to the deployment owner.');
  }
  request(method,input){
    this.assertOwner();
    const parsed=specs[method].safeParse(input);
    if(!parsed.success)throw new RemoteError('gateway/bad-request','Invalid index settings request.',{issues:parsed.error.issues});
    return parsed.data;
  }
  defaultWorkspace(){return normalizeRoot(resolve(this.ctx.get('profileContext')?.cwd??process.cwd()));}
  knownWorkspaces(){
    const svc=this.ctx.searchIndex;
    const values=[this.defaultWorkspace(),...svc.workspaces.map(entry=>entry.path),...svc.states.values()].map(value=>typeof value==='string'?value:value.workspace);
    values.push(...this.ctx.searchIndexPolicies.list());
    const seen=new Set();return values.map(normalizeRoot).filter(value=>{const key=rootKey(value);if(seen.has(key))return false;seen.add(key);return true;});
  }
  /** Null when the symbol service is not loaded in this Host (older patch): the page then hides the controls. */
  async symbolStatus(workspace){
    const service=this.ctx.get('symbolIndex');
    if(!service)return null;
    const s=await service.status(workspace);
    return {state:s.state,building:s.building,autoUpdate:s.autoUpdate,progress:s.progress,startedAt:s.startedAt,lastError:s.lastError,provider:s.provider,
      snapshot:s.snapshot?{builtAt:s.snapshot.builtAt,files:s.snapshot.files,symbols:s.snapshot.symbols,skippedFiles:s.snapshot.skippedFiles,
        failedFiles:s.snapshot.failedFiles,filesWithParseErrors:s.snapshot.filesWithParseErrors,missingDirs:s.snapshot.missingDirs,
        sourceDirs:s.snapshot.sourceDirs,configChanged:s.snapshot.configChanged,
        lastPass:s.snapshot.lastPass?{ms:s.snapshot.lastPass.ms,parsed:s.snapshot.lastPass.parsed,
          unchanged:s.snapshot.lastPass.unchanged,removed:s.snapshot.lastPass.removed}:null}:null,
      sizeBytes:await service.sizeBytes(workspace)};
  }
  symbolService(){
    const service=this.ctx.get('symbolIndex');
    if(!service)throw new RemoteError('symbol-index/unavailable','The source symbol index is not loaded in this Host. Update the search-index bundle and restart.');
    return service;
  }
  async view(workspace){
    const svc=this.ctx.searchIndex;
    const status=await svc.stat(workspace);
    const roots=status.roots;
    const missing=[];
    for(const root of roots){try{if(!(await stat(root)).isDirectory())missing.push(root);}catch(error){if(['ENOENT','ENOTDIR'].includes(error.code))missing.push(root);else throw error;}}
    const entry=this.ctx.searchIndexPolicies.get(workspace);
    const meta=status.meta;
    const transform=this.ctx.get('oolongPresetTransform');
    const ue=this.ctx.get('agentPresets')?.inspectCompositions().some(c=>c.id==='ue'&&c.modules.some(m=>m.moduleName==='@local/dsh-search-index'))??false;
    return {workspace:status.workspace,knownWorkspaces:this.knownWorkspaces(),revision:entry?.revision??0,
      policy:{...svc.policyFor(workspace),symbols:{...DEFAULT_SYMBOLS,...svc.policyFor(workspace).symbols}},
      symbolProviders:listProviders(),suggestedProvider:await detectProvider(workspace)??null,symbolStatus:await this.symbolStatus(workspace),roots,indexedRoots:meta?.roots??[],missingRoots:missing,
      indexed:status.indexed,building:status.building,stale:status.stale,configurationMatches:status.configurationMatches,
      meta:meta?{fileCount:meta.fileCount,bytes:meta.bytes,builtAt:meta.builtAt,buildMs:meta.buildMs}:null,
      writable:true,integration:{standard:transform?.status??{applied:false,reason:'Standard index integration is not loaded.'},ue}};
  }
  async read(input){const request=this.request('read',input);return this.view(request.workspace??this.defaultWorkspace());}
  async save(input){
    const request=this.request('save',input);
    let policy;try{policy=validatePolicy(request.policy);}catch(error){throw new RemoteError('gateway/bad-request',error.message);}
    try{await this.ctx.searchIndexPolicies.update(request.workspace,policy,request.expectedRevision);}
    catch(error){if(error.code==='INDEX_SETTINGS_CONFLICT')throw new RemoteError('index-settings/conflict',error.message);throw error;}
    this.ctx.searchIndex.invalidate(request.workspace);
    await this.ctx.get('symbolIndex')?.reconcilePolicy(request.workspace);
    return this.view(request.workspace);
  }
  async addRoot(input){
    // Unlike legacy settings calls, the new mutating endpoint is never allowed
    // for a principal-free direct invocation, even with permissive gateway grants.
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner')throw new RemoteError('gateway/forbidden','Adding index roots is available only to the deployment owner.');
    const request=this.request('addRoot',input),workspace=normalizeRoot(request.workspace),path=normalizeRoot(request.path);
    for(const [field,target] of [['workspace',workspace],['path',path]]){
      let info;
      try{info=await stat(target);}catch(error){
        const suffix=error.code==='ENOENT'?'not-found':error.code==='ENOTDIR'?'not-directory':['EACCES','EPERM'].includes(error.code)?'permission-denied':'stat-failed';
        throw new RemoteError('index-settings/'+suffix,'Cannot access '+field+' directory: '+target,{field,path:target,cause:error.code??'UNKNOWN'});
      }
      if(!info.isDirectory())throw new RemoteError('index-settings/not-directory',field+' must be a directory: '+target,{field,path:target});
    }
    // Read the complete effective policy AFTER filesystem awaits, then commit
    // through the existing serialized revision guard. A conflict never retries
    // with a new revision or overwrites another window's settings.
    const index=this.ctx.searchIndex,policies=this.ctx.searchIndexPolicies;
    const revision=policies.get(workspace)?.revision??0;
    if(revision!==request.expectedRevision)throw new RemoteError('index-settings/conflict','Settings changed in another window. Refresh before adding a root.');
    const policy=index.policyFor(workspace),status=outsideDirectoryStatus({workspace,path,roots:index.rootsFor(workspace),excludes:index.excludesFor(workspace),extraRoots:policy.extraRoots});
    const building=()=>!!index.states.get(rootKey(workspace))?.building;
    if(status==='covered')return {workspace,path,added:false,revision,building:building()};
    if(status!=='available')throw new RemoteError('index-settings/'+status,status==='excluded'?'This directory is excluded by the current policy.':status==='root-limit'?'At most 32 extra index roots are allowed.':'Volume/filesystem roots cannot be added as extra index roots.');
    let next;
    try{next=await policies.update(workspace,{...policy,extraRoots:[...policy.extraRoots,path]},request.expectedRevision);}
    catch(error){
      if(error.code==='INDEX_SETTINGS_CONFLICT')throw new RemoteError('index-settings/conflict',error.message);
      throw new RemoteError('index-settings/save-failed','Index root settings could not be saved.',{cause:error.code??'UNKNOWN'});
    }
    // Invalidate only the path index; no stat view, automatic build, or symbol
    // state transition. The next indexed query / manual rebuild applies it.
    index.invalidate(workspace);
    return {workspace,path,added:true,revision:next.revision,building:building()};
  }
  async rebuild(input,signal){const request=this.request('rebuild',input);await this.ctx.searchIndex.rebuildNow(request.workspace,signal);return this.view(request.workspace);}
  async clear(input){const request=this.request('clear',input);await this.ctx.searchIndex.clear(request.workspace);return this.view(request.workspace);}
  async cancel(input){const request=this.request('cancel',input);await this.ctx.searchIndex.cancelBuild(request.workspace);return this.view(request.workspace);}
  async symbolBuild(input,signal){
    const request=this.request('symbolBuild',input),service=this.symbolService();
    try{await service.build(request.workspace,signal);}
    catch(error){
      if(error.code==='symbol-index/disabled')throw new RemoteError('symbol-index/disabled',error.message);
      // A failed pass is shown in the view (lastError); only an aborted call propagates.
      if(signal?.aborted)throw error;
    }
    return this.view(request.workspace);
  }
  async symbolCancel(input){const request=this.request('symbolCancel',input);await this.symbolService().cancel(request.workspace);return this.view(request.workspace);}
  async symbolClear(input){const request=this.request('symbolClear',input);await this.symbolService().clear(request.workspace);return this.view(request.workspace);}
}
export default SearchIndexSettings;
