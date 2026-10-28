import {TypertRemoteService,Remote,RemoteError} from '@deepseek-ai/dsh-typert-protocol';
import {z} from 'zod';
import {isAbsolute,resolve} from 'node:path';
import {stat} from 'node:fs/promises';
import {normalizeRoot,rootKey} from './root-policy.js';
import {validatePolicy} from './policies.js';

const Workspace=z.string().min(1).max(4096).refine(value=>isAbsolute(value)&&!/[\x00-\x1f]/.test(value),'Workspace must be an absolute directory path');
const ReadRequest=z.strictObject({workspace:Workspace.optional()});
const ActionRequest=z.strictObject({workspace:Workspace});
const Policy=z.strictObject({extraRoots:z.array(z.string()).max(32),excludes:z.array(z.string()).max(64),ttlMs:z.number().int().min(1000).max(86400000)});
const SaveRequest=z.strictObject({workspace:Workspace,expectedRevision:z.number().int().min(0),policy:Policy});
const PACKAGE='@local/dsh-search-index/settings';
const specs={read:ReadRequest,save:SaveRequest,rebuild:ActionRequest,clear:ActionRequest,cancel:ActionRequest};

export function descriptors(){return Object.entries(specs).map(([method,schema])=>({
  id:`${PACKAGE}#searchIndexSettings/${method}`,namespace:'searchIndexSettings',service:'searchIndexSettings',method,
  invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',typeSymbol:`${PACKAGE}#${method}Request`,create:()=>schema}}],
  result:{mode:'strict',typeSymbol:`${PACKAGE}#View`,create:()=>z.json()},
  ...(method==='rebuild'?{cancellation:{parameter:'signal'}}:{}),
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
      policy:svc.policyFor(workspace),roots,indexedRoots:meta?.roots??[],missingRoots:missing,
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
    return this.view(request.workspace);
  }
  async rebuild(input,signal){const request=this.request('rebuild',input);await this.ctx.searchIndex.rebuildNow(request.workspace,signal);return this.view(request.workspace);}
  async clear(input){const request=this.request('clear',input);await this.ctx.searchIndex.clear(request.workspace);return this.view(request.workspace);}
  async cancel(input){const request=this.request('cancel',input);await this.ctx.searchIndex.cancelBuild(request.workspace);return this.view(request.workspace);}
}
export default SearchIndexSettings;
