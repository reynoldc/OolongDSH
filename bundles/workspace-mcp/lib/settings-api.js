import {TypertRemoteService,Remote,RemoteError} from '@deepseek-ai/dsh-typert-protocol';
import {z} from 'zod';
import {isAbsolute} from 'node:path';

const Absolute=z.string().min(1).max(4096).refine(value=>isAbsolute(value)&&!/[\x00-\x1f\x7f]/.test(value),'An absolute path is required.');
const WorkspaceId=z.string().min(1).max(256);
const ServerName=z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const Revision=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Binding=z.strictObject({serverName:ServerName,command:Absolute,args:z.array(z.string().max(4096)).max(64),cwd:Absolute,
  env:z.record(z.string(),z.string()).optional(),enabled:z.boolean().optional(),identityMode:z.enum(['strict','unverified']),
  validator:z.literal('phep').optional(),projectFile:Absolute.optional()});
const specs={read:z.strictObject({}),save:z.strictObject({workspaceId:WorkspaceId,expectedRevision:Revision,binding:Binding}),
  removeBinding:z.strictObject({workspaceId:WorkspaceId,serverName:ServerName,expectedRevision:Revision})};
const PACKAGE='@local/dsh-workspace-mcp/settings';

export function descriptors(){return Object.entries(specs).map(([method,schema])=>({
  id:`${PACKAGE}#workspaceMcpSettings/${method}`,namespace:'workspaceMcpSettings',service:'workspaceMcpSettings',method,
  invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',typeSymbol:`${PACKAGE}#${method}Request`,create:()=>schema}}],
  result:{mode:'strict',typeSymbol:`${PACKAGE}#View`,create:()=>z.json()},
}));}

export class WorkspaceMcpSettings extends TypertRemoteService {
  static inject=['typert','workspaceRegistry','workspaceMcpStore','workspaceMcpRouter'];
  constructor(ctx){
    super(ctx,'workspaceMcpSettings');
    for(const method of Object.keys(specs))Remote(this[method],{kind:'method',name:method,private:false,static:false,addInitializer:initialize=>initialize.call(this)});
    ctx.typert.register({package:PACKAGE,face:'host',model:{},schemas:[],invocations:descriptors()});
  }
  request(method,input){
    // No principal-free local invocation exception: every settings operation is owner-only.
    if(this.ctx.invocation?.peer?.principal?.kind!=='owner')throw new RemoteError('gateway/forbidden','Workspace MCP settings are available only to the deployment owner.');
    const parsed=specs[method].safeParse(input);
    if(!parsed.success)throw new RemoteError('gateway/bad-request','Invalid workspace MCP settings request.');
    return parsed.data;
  }
  failure(error){
    if(error?.code==='WORKSPACE_MCP_CONFLICT')return new RemoteError('workspace-mcp/conflict','Settings changed in another window. Refresh and reload the configuration before retrying.');
    // Do not echo commands, arguments, environment variables, filesystem exceptions or Zod inputs.
    return new RemoteError('gateway/bad-request','Workspace MCP settings could not be read or saved. Check the selected workspace and configuration paths.');
  }
  async view(){
    const workspaces=(await this.ctx.workspaceRegistry.list()).map(workspace=>({id:workspace.id,title:workspace.title??workspace.id,path:workspace.path}));
    const store=this.ctx.workspaceMcpStore;
    const revision=store.revision;
    const bindings=store.list().map(binding=>{
      const {env,...config}=binding;
      return {...config,hasEnvironment:!!env&&Object.keys(env).length>0};
    });
    // Status is observational only. No agent service, spawn, connection or catalog request.
    return {revision,workspaces,bindings,status:await this.ctx.workspaceMcpRouter.status()};
  }
  async read(input){
    this.request('read',input);
    try{return await this.view();}catch(error){throw this.failure(error);}
  }
  async save(input){
    const request=this.request('save',input);
    try{
      const workspace=await this.ctx.workspaceRegistry.get(request.workspaceId);
      if(!workspace||workspace.id!==request.workspaceId)throw new Error('Unknown workspace.');
      // The store independently canonicalizes and validates every local path.
      // Omitted env intentionally preserves the previous record; the GUI never edits secrets.
      await this.ctx.workspaceMcpStore.update(workspace,request.binding,request.expectedRevision);
      return await this.view();
    }catch(error){throw this.failure(error);}
  }
  // `remove` is reserved by ClientRemoteService's namespace lifecycle. Keep the
  // delete operation on a mountable RPC name instead of bypassing the gateway.
  async removeBinding(input){
    const request=this.request('removeBinding',input);
    try{
      await this.ctx.workspaceMcpStore.remove(request.workspaceId,request.serverName,request.expectedRevision);
      return await this.view();
    }catch(error){throw this.failure(error);}
  }
}
export default WorkspaceMcpSettings;
