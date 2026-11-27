import {randomUUID} from 'node:crypto';
import {checkSignal,fail} from './paths.js';
import {discover,createSdkConnection} from './connection.js';

/** Generic owner-scoped state machine; PHEP is supplied as an independent validator. */
export class WorkspaceMcpRouter {
  owners=new Map();pendingClosures=new Set();connections=0;requests=0;disposed=false;lastError=null;
  constructor({store,resolveCaller,connect=createSdkConnection,validators=[],publish=async()=>({remove(){},dispose:async()=>{}}),maxConnections=16,maxRequests=64,maxOwnerRequests=8,idleMs=60000,timeout=15000}){
    Object.assign(this,{store,resolveCaller,connect,publish,maxConnections,maxRequests,maxOwnerRequests,idleMs,timeout});
    this.validators=new Map(validators.map(v=>[v.id,v]));
    this.unsubscribe=store.subscribe(()=>this.invalidateAll('CONFIG_CHANGED'));
  }
  owner(agent){if(this.disposed)throw fail('DISPOSED','工作区 MCP 已卸载。');let owner=this.owners.get(agent);if(!owner){owner={agent,epoch:0,records:[],active:0,view:null,pending:null,closing:null};this.owners.set(agent,owner);}return owner;}
  async snapshot(agent,signal){const snapshot=await this.resolveCaller(agent,signal);checkSignal(signal);return Object.freeze({...snapshot,revision:this.store.revision});}
  async assert(owner,snapshot,signal){checkSignal(signal);if(this.disposed||this.owners.get(owner.agent)!==owner||owner.epoch!==snapshot.epoch||this.store.revision!==snapshot.revision)throw fail('ROUTE_CHANGED','MCP 路由已变更；请求不会改发或重放。');const current=await this.snapshot(owner.agent,signal);if(current.workspaceId!==snapshot.workspaceId||current.workspacePath!==snapshot.workspacePath)throw fail('ROUTE_CHANGED','MCP 稳定工作区已变更。');checkSignal(signal);if(owner.epoch!==snapshot.epoch||this.store.revision!==snapshot.revision)throw fail('ROUTE_CHANGED','MCP 路由已变更。');}
  async ensure(agent,signal){
    const owner=this.owner(agent);let base;
    try{base=await this.snapshot(agent,signal);}catch(error){if(!signal?.aborted&&this.owners.get(agent)===owner)this.invalidate(owner,'CALLER_INVALID');throw error;}
    if(this.disposed||this.owners.get(agent)!==owner)throw fail('ROUTE_CHANGED','MCP owner 已销毁或替换。');
    if(owner.signature!==base.workspaceId+'@'+base.revision){this.invalidate(owner,'ROUTE_CHANGED');owner.signature=base.workspaceId+'@'+base.revision;}
    const bindings=this.store.forWorkspace(base.workspaceId);
    if(!bindings.length){await owner.closing;return owner;}
    const snapshot=Object.freeze({...base,epoch:owner.epoch});
    if(!owner.pending&&owner.records.length&&owner.records.every(r=>r.state==='ready')){await this.assert(owner,snapshot,signal);return owner;}
    if(!owner.pending){
      const control=new AbortController();owner.initControl=control;
      const operation=(async()=>{
        await owner.closing;await this.assert(owner,snapshot,control.signal);
        const created=[];
        try{
          for(const binding of bindings){
            if(binding.workspacePath!==snapshot.workspacePath)throw fail('PATH_CHANGED','绑定的工作区实体已变更。');
            if(this.connections>=this.maxConnections)throw fail('LIMIT','MCP 连接达到上限；不借用其他会话连接。');
            const validator=binding.validator?this.validators.get(binding.validator):undefined;
            if(binding.identityMode==='strict'&&!validator)throw fail('IDENTITY','严格模式没有可用身份校验器。');
            const prepared=validator?await validator.prepare(binding):binding;
            await this.assert(owner,snapshot,control.signal);
            const record={binding:prepared,owner,snapshot,validator,generation:randomUUID(),state:'initializing',control:new AbortController(),inFlight:new Set(),catalog:null,connection:null,identity:null};
            created.push(record);this.connections++;
            record.connection=await this.connect(prepared,{signal:AbortSignal.any([control.signal,record.control.signal]),timeout:this.timeout,onChanged:()=>{if(this.owners.get(owner.agent)===owner&&owner.epoch===snapshot.epoch&&['initializing','ready'].includes(record.state))this.invalidate(owner,'CATALOG_CHANGED');},onClosed:()=>{if(this.owners.get(owner.agent)===owner&&owner.epoch===snapshot.epoch&&record.state==='ready')this.invalidate(owner,'DISCONNECTED');}});
            await this.assert(owner,snapshot,control.signal);
            record.identity=validator?await validator.initialize(record.connection,prepared,control.signal):null;
            record.catalog=await discover(record.connection,{signal:control.signal,timeout:this.timeout});
            await this.assert(owner,snapshot,control.signal);record.state='ready';
          }
          await this.assert(owner,snapshot,control.signal);
          owner.records=created;
          const view=await this.publish(owner,created);owner.view=view;
          await this.assert(owner,snapshot,control.signal);this.touch(owner);return owner;
        }catch(error){this.lastError=error.code??'WORKSPACE_MCP_UNAVAILABLE';owner.view?.remove();await owner.view?.dispose();owner.view=null;owner.records=[];await Promise.allSettled(created.map(r=>this.closeRecord(r)));throw error;}
      })();
      owner.pending=operation;operation.finally(()=>{if(owner.pending===operation)owner.pending=null;}).catch(()=>{});
    }
    // Caller cancellation does not cancel an unrelated concurrent waiter. Route invalidation does.
    const wait=owner.pending;if(!signal){await wait;}else await new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason??fail('CANCELLED','请求已取消。'));signal.addEventListener('abort',abort,{once:true});
      wait.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));if(signal.aborted)abort();
    });
    await this.assert(owner,snapshot,signal);return owner;
  }
  touch(owner){clearTimeout(owner.timer);if(!this.idleMs||owner.active)return;owner.timer=setTimeout(()=>this.invalidate(owner,'IDLE'),this.idleMs);owner.timer.unref?.();}
  invalidate(owner,reason){
    owner.epoch++;clearTimeout(owner.timer);owner.initControl?.abort(fail(reason,'MCP 旧 generation 已失效。'));
    const records=owner.records;owner.records=[];const view=owner.view;owner.view=null;view?.remove();
    for(const record of records){record.state='closing';record.control.abort(fail(reason,'MCP 旧 generation 已失效。'));}
    const previous=owner.closing;
    const close=(async()=>{await previous;await view?.dispose();await Promise.allSettled(records.map(r=>this.closeRecord(r)));})();
    owner.closing=close;this.trackClose(close);return close;
  }
  trackClose(operation){this.pendingClosures.add(operation);operation.finally(()=>this.pendingClosures.delete(operation)).catch(()=>{});}
  async closeRecord(record){if(record.closePromise)return record.closePromise;record.state='closing';record.control.abort(fail('CLOSED','MCP 连接已关闭。'));record.closePromise=(async()=>{await Promise.allSettled([...record.inFlight]);try{await record.connection?.close();}finally{record.state='closed';this.connections--;}})();return record.closePromise;}
  invalidateAll(reason){for(const owner of this.owners.values())this.invalidate(owner,reason);}
  async disposeOwner(agent){const owner=this.owners.get(agent);if(!owner)return;const pending=owner.pending;this.invalidate(owner,'OWNER_DISPOSED');this.owners.delete(agent);await Promise.allSettled([pending,owner.closing]);}
  async dispose(){if(this.disposed)return;this.disposed=true;this.unsubscribe();await Promise.all([...this.owners.keys()].map(agent=>this.disposeOwner(agent)));await Promise.allSettled([...this.pendingClosures]);}
  status(){return {state:this.disposed?'disposed':this.connections?'active':'dormant',connections:this.connections,pending:[...this.owners.values()].filter(o=>o.pending).length,owners:[...this.owners.values()].flatMap(o=>o.records.map(r=>({agentId:o.agent.id,workspaceId:r.snapshot.workspaceId,serverName:r.binding.serverName,generation:r.generation,state:r.state,identity:r.identity?'verified':'unverified',inFlight:r.inFlight.size}))),lastError:this.lastError};}
  async request(record,method,params,exec){
    if(exec?.agent!==record.owner.agent)throw fail('CALLER','MCP 回调不属于该调用者。');
    if(record.state!=='ready')throw fail('STALE','MCP 工具或资源 generation 已失效。');
    if(this.requests>=this.maxRequests||record.owner.active>=this.maxOwnerRequests)throw fail('LIMIT','MCP 并发请求达到上限。');
    // Validated control probes have their own bounded budgets; do not truncate them with the business deadline.
    const control=AbortSignal.any([record.control.signal,...exec.signal?[exec.signal]:[],...record.validator?[]:[AbortSignal.timeout(this.timeout)]]);
    this.requests++;record.owner.active++;clearTimeout(record.owner.timer);
    let issued=false;
    const operation=(async()=>{
      await this.assert(record.owner,record.snapshot,control);
      if(record.validator)await record.validator.beforeRequest(record.connection,record.binding,method,params,record.identity,control);
      await this.assert(record.owner,record.snapshot,control);
      checkSignal(control);if(record.state!=='ready'||record.connection.closed)throw fail('STALE','MCP 连接已失效。');
      // Last synchronous admission and pinned send: never reacquire inside a request.
      const businessControl=record.validator?AbortSignal.any([control,AbortSignal.timeout(this.timeout)]):control;
       issued=true;const result=await record.connection.rawRequest(method,params,{signal:businessControl,timeout:this.timeout});
       await this.assert(record.owner,record.snapshot,businessControl);
       if(record.validator)await record.validator.beforeRequest(record.connection,record.binding,method,params,record.identity,control);
       await this.assert(record.owner,record.snapshot,control);
       return result;
    })();record.inFlight.add(operation);
    try{return await operation;}catch(error){
      if(issued&&method==='tools/call'){this.invalidate(record.owner,'REQUEST_FAILED');throw fail('RESULT_UNKNOWN','MCP 请求已发送，但结果未确认；目标保持原 generation，不自动重放。');}
      if(record.validator)this.invalidate(record.owner,'IDENTITY_FAILED');throw error;
    }finally{record.inFlight.delete(operation);this.requests--;record.owner.active--;this.touch(record.owner);}
  }
}

const encode=value=>encodeURIComponent(value);
const escapeRegex=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function templatePattern(value){
  return '^'+value.split(/(\{[^{}]+\})/).map(part=>{
    if(!part.startsWith('{'))return escapeRegex(part);
    const expression=part.slice(1,-1),operator=/^[+#./;?&]/.test(expression)?expression[0]:'';
    const variables=operator?expression.slice(1):expression;
    if(!/^(?:[A-Za-z0-9_.%]+(?::[1-9][0-9]{0,3}|\*)?)(?:,[A-Za-z0-9_.%]+(?::[1-9][0-9]{0,3}|\*)?)*$/.test(variables))throw fail('CATALOG','资源模板表达式无效。');
    if(['#','.','/',';','?','&'].includes(operator))return '(?:'+escapeRegex(operator)+'[^\\s{}]*)?';
    return '[^\\s{}]*';
  }).join('')+'$';
}
export function resourceView(record){
  const prefix='workspace-mcp://'+record.generation+'/';
  const wrap=value=>prefix+encode(value);
  const resources=record.catalog.resources.map(r=>({...r,uri:wrap(r.uri)}));
  // Template expansions already contain RFC6570 percent encoding: retain their bytes, never double-decode.
  const templates=record.catalog.templates.map((t,index)=>({...t,uriTemplate:prefix+'template/'+index+'/'+t.uriTemplate}));
  const patterns=record.catalog.templates.map(t=>new RegExp(templatePattern(t.uriTemplate)));
  const cursors=new Map(),pageTokens=new Map();
  const allowed=uri=>uri.length<=16384&&(record.catalog.resources.some(r=>r.uri===uri)||patterns.some(pattern=>pattern.test(uri)));
  return {resources,templates,async request(request,exec){
    if(exec?.agent!==record.owner.agent||record.state!=='ready')throw fail('STALE','资源调用者或 generation 已失效。');
    await record.owner.router.assert(record.owner,record.snapshot,exec.signal);
    if(request.method==='resources/read'){
      if(typeof request.uri!=='string'||!request.uri.startsWith(prefix))throw fail('STALE','资源 URI 不属于当前 generation。');
      let uri;const suffix=request.uri.slice(prefix.length),template=/^template\/(0|[1-9][0-9]*)\/(.*)$/s.exec(suffix);
      if(template){const pattern=patterns[Number(template[1])];uri=template[2];if(!pattern||!pattern.test(uri))throw fail('RESOURCE','资源模板与当前目录不匹配。');}
      else try{uri=decodeURIComponent(suffix);}catch{throw fail('RESOURCE','资源 URI 无效。');}
      if(!allowed(uri))throw fail('RESOURCE','资源未出现在当前授权目录中。');
      const result=await record.owner.router.request(record,'resources/read',{uri},exec);
      return {...result,contents:result.contents?.map(c=>({...c,uri:wrap(c.uri)}))};
    }
    const key=request.method==='resources/list'?'resources':request.method==='resources/templates/list'?'resourceTemplates':null;if(!key)throw fail('RESOURCE','资源操作不支持。');
    const items=key==='resources'?resources:templates;let offset=0;
    if(request.cursor!==undefined){const cursor=cursors.get(request.cursor);if(!cursor||cursor.key!==key)throw fail('STALE','资源游标不属于当前 generation。');offset=cursor.offset;}
    const next=offset+64;let nextCursor;
    if(next<items.length){const page=key+':'+next;nextCursor=pageTokens.get(page);if(!nextCursor){if(cursors.size>=64)throw fail('LIMIT','资源游标达到上限。');nextCursor=randomUUID();pageTokens.set(page,nextCursor);cursors.set(nextCursor,{key,offset:next});}}
    return {[key]:items.slice(offset,next),...nextCursor?{nextCursor}:{}};
  }};
}

export const name='workspace-mcp-router';
export const inject=['workspaceMcpStore','workspaceRegistry','agents','workingDirectory','tools','mcpResources','systemPrompt'];
export async function apply(ctx,config={}){
  const {createScope,scopeOf}=await import('@deepseek-ai/dsh-scope');
  const {createMcpToolDefinition}=await import('@deepseek-ai/dsh-mcp-client');
  const {createCallerResolver}=await import('./caller.js');
  const {createPhepValidator}=await import('./phep.js');
  const lifecycles=new Map();
  const router=new WorkspaceMcpRouter({store:ctx.workspaceMcpStore,resolveCaller:createCallerResolver(ctx,scopeOf),validators:[createPhepValidator()],...config,
    publish:async(owner,records)=>{
      owner.router=router;const owned=createScope(ctx,owner.agent);const disposers=[];let removed=false;
      const remove=()=>{if(removed)return;removed=true;for(const disposer of disposers.reverse())disposer();};
      try{
        // Refuse a visible legacy namespace, including inherited global/preset tools/resources.
        const globalSchemas=ctx.tools.wireSchemas(owner.agent).schemas;
        for(const r of records)if(globalSchemas.some(t=>t.name.startsWith('mcp__'+r.binding.serverName+'__'))||ctx.mcpResources.layers.merge(owner.agent,l=>l.servers).has(r.binding.serverName))throw fail('LEGACY_CONFLICT','同名全局 MCP 贡献仍存在；请先完成定向迁移。');
        const view={remove,dispose:async()=>{remove();await owned.dispose();}};owner.view=view;
        const fiber=owned.ctx.plugin({inject:['tools','mcpResources','systemPrompt'],apply(inner){
          if(removed||router.disposed||!router.owners.has(owner.agent)||records.some(r=>r.state!=='ready'||owner.epoch!==r.snapshot.epoch||router.store.revision!==r.snapshot.revision))throw fail('ROUTE_CHANGED','目录发布前 MCP 路由已失效。');
          for(const record of records){
            for(const tool of record.catalog.tools)disposers.push(inner.tools.register(createMcpToolDefinition(inner,{serverName:record.binding.serverName,rawName:tool.name,name:'mcp__'+record.binding.serverName+'__'+tool.name,description:tool.description??'',inputSchema:tool.inputSchema,annotations:tool.annotations,call:(arguments_,exec)=>router.request(record,'tools/call',{name:tool.name,arguments:arguments_},exec)})));
            const provider=resourceView(record);disposers.push(inner.mcpResources.register(record.binding.serverName,provider));
            disposers.push(inner.systemPrompt.section({name:'mcp-server:'+record.binding.serverName,order:inner.systemPrompt.getSectionOrder('MCP_SERVERS'),interpolate:false,text:record.catalog.instructions+(record.identity?'\n工作区 MCP：远端身份已验证，业务前重新核验同一实例。':'\n工作区 MCP：配置已选择，目标身份未验证；连接成功不等于工程身份可信。')}));
          }
        }},{});await fiber.await();if(fiber.state!==2)throw fail('SCOPE','MCP 调用 scope 依赖不可用。');
        return view;
      }catch(error){remove();await owned.dispose();throw error;}
    }});
  ctx.provide('workspaceMcpRouter',router);
  function own(agent){if(lifecycles.has(agent))return;const dispose=agent.ctx.effect(()=>async()=>{await router.disposeOwner(agent);lifecycles.delete(agent);});lifecycles.set(agent,dispose);}
  ctx.on('agent/created',({agent})=>own(agent));for(const agent of ctx.agents.list())own(agent);
  const recollected=Symbol('workspace-mcp-recollected'),publications=new WeakMap();
  // Observe the synchronous provider snapshot, not a later middleware entry. An
  // upstream await may let pending publication finish between those boundaries.
  const publication=agent=>{const owner=router.owners.get(agent);return {owner,epoch:owner?.epoch,revision:router.store.revision,view:owner?.view??null,pending:Boolean(owner?.pending)};};
  ctx.systemPrompt.tools(context=>{
    publications.set(context,publication(context.agent));
    return {schemas:[]};
  });
  const forward=async(context,next,token=publications.get(context))=>{
    const verify=()=>{
      checkSignal(context.signal);const owner=router.owners.get(context.agent);
      if(router.disposed||!token||token.revision!==router.store.revision||token.view!==(owner?.view??null)||
        (token.owner&&(token.owner!==owner||token.epoch!==owner?.epoch)))throw fail('ROUTE_CHANGED','MCP 工具目录已撤销；本轮组装不会改发或重采。');
    };
    verify();const assembly=await next();verify();return assembly;
  };
  ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
    if(!context.agent)return next();
    if(context[recollected]===router)return forward(context,next);
    own(context.agent);const before=publications.get(context);
    try{await router.ensure(context.agent,context.signal);}catch(error){router.lastError=error.code??'WORKSPACE_MCP_UNAVAILABLE';}
    checkSignal(context.signal);
    if(before?.pending||before?.view!==(router.owners.get(context.agent)?.view??null)){
      // Host has already detached this assembly's providers before entering the waterfall.
      // Recollect only a changed publication with the SAME caller/scope/signal; never append
      // raw schemas or bypass Host visibility, knownNames, ordering or native/PTC presentation.
      // The guard skips acquisition and only the inner pass runs downstream middleware.
      // Providers/upstream middleware may run twice; ready/no-binding reads do not recollect.
      return ctx.systemPrompt.assemble({...context,[recollected]:router});
    }
    return forward(context,next,publication(context.agent));
  },{prepend:true});
  ctx.effect(()=>async()=>{await router.dispose();for(const dispose of lifecycles.values())await dispose();lifecycles.clear();});
}
