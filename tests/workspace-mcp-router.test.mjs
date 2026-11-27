import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {WorkspaceMcpRouter,resourceView} from '../bundles/workspace-mcp/lib/router.js';
import {WorkspaceMcpStore} from '../bundles/workspace-mcp/lib/settings.js';
import {canonical,contains} from '../bundles/workspace-mcp/lib/paths.js';
import {createCallerResolver} from '../bundles/workspace-mcp/lib/caller.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function fixture(options={}){
  const a={id:'a'},b={id:'b'},child={id:'child'};const routes=new Map([[a,'A'],[b,'B'],[child,'B']]);
  const logs=[],connections=[],views=[],listener=new Set();
  const store={revision:1,forWorkspace:id=>[{id:id+'-binding',workspaceId:id,workspacePath:'/'+id,serverName:'Fixture',command:'/fixture',args:[],cwd:'/'+id,env:{},enabled:true,identityMode:'unverified',revision:1}],subscribe:fn=>{listener.add(fn);return()=>listener.delete(fn);}};
  const resolveCaller=async agent=>{if(!routes.has(agent))throw new Error('invalid caller');const id=routes.get(agent);return Object.freeze({agent,agentId:agent.id,workspaceId:id,workspacePath:'/'+id,cwd:'/'+id});};
  let gate;
  async function connect(binding,{signal,onChanged,onClosed}){
    const row={binding,closed:false,client:{getServerCapabilities:()=>({tools:{},resources:{}}),getInstructions:()=>`instructions ${binding.workspaceId}`},
      rawRequest:async(method,params,{signal}={})=>{
        signal?.throwIfAborted();logs.push({owner:row,method,params:structuredClone(params)});
        const target=binding.workspaceId;
        if(method==='tools/list')return {tools:[{name:'echo',description:'target '+target,inputSchema:{type:'object',properties:{target:{const:target}}}},{name:'only_'+target,inputSchema:{type:'object'}}]};
        if(method==='resources/list')return {resources:Array.from({length:70},(_,i)=>({uri:'fixture://'+target+'/'+i,name:target+i}))};
        if(method==='resources/templates/list')return {resourceTemplates:[{uriTemplate:'fixture://'+target+'/template/{name}',name:target}]};
        if(method==='resources/read')return {contents:[{uri:params.uri,text:target}]};
        if(method==='tools/call'){
          if(params.arguments?.hold){const waiting=deferred();signal.addEventListener('abort',()=>waiting.reject(signal.reason),{once:true});return waiting.promise;}
          if(params.arguments?.fail)throw new Error('disconnect');return {structuredContent:{target},content:[]};
        }
      },close:async()=>{row.closed=true;onClosed();},changed:onChanged};connections.push(row);
    if(gate){const current=gate;gate=null;await current.promise;}signal.throwIfAborted();return row;
  }
  const router=new WorkspaceMcpRouter({store,resolveCaller,connect,publish:async(owner,records)=>{
    owner.router=router;const view={owner,records,removed:false,remove(){this.removed=true;},dispose:async()=>{view.removed=true;}};views.push(view);return view;
  },idleMs:0,...options});
  return {a,b,child,routes,router,store,logs,connections,views,setGate:()=>{gate=deferred();return gate;},change:()=>{store.revision++;for(const fn of listener)fn();}};
}

test('single-flight, exact dual owner business set, child target and global-free catalogs',async()=>{
  const f=fixture();try{
    const owners=await Promise.all([f.router.ensure(f.a),f.router.ensure(f.a),f.router.ensure(f.b),f.router.ensure(f.child)]);
    assert.equal(owners[0],owners[1]);assert.equal(f.connections.length,3);
    assert.deepEqual(owners.map(o=>o.records[0].catalog.tools.map(t=>t.name)),[['echo','only_A'],['echo','only_A'],['echo','only_B'],['echo','only_B']]);
    const expected=[];
    for(const agent of [f.a,f.b,f.child]){
      const owner=await f.router.ensure(agent),r=owner.records[0];const tag=agent.id+'-write';
      const result=await f.router.request(r,'tools/call',{name:'echo',arguments:{tag,operation:'write'}},{agent});
      assert.equal(result.structuredContent.target,f.routes.get(agent));expected.push({target:f.routes.get(agent),tag});
      assert.equal(r.catalog.instructions,'instructions '+f.routes.get(agent));
    }
    assert.deepEqual(f.logs.filter(l=>l.method==='tools/call').map(l=>({target:l.owner.binding.workspaceId,tag:l.params.arguments.tag})),expected);
    const record=owners[0].records[0];
    await assert.rejects(f.router.request(record,'tools/call',{name:'echo'},{agent:f.b}),/调用者/);
    await assert.rejects(f.router.request(record,'tools/call',{name:'echo'},{}),/调用者/);
    assert.equal(f.logs.filter(l=>l.method==='tools/call').length,3);
    assert.equal(f.router.status().connections,3);
  }finally{await f.router.dispose();assert.ok(f.connections.every(c=>c.closed));assert.equal(f.router.connections,0);}
});

test('generation-wrapped URI/templates/cursors reject foreign and stale capabilities',async()=>{
  const f=fixture();try{
    const ao=await f.router.ensure(f.a),bo=await f.router.ensure(f.b);const ar=ao.records[0],br=bo.records[0];
    const av=resourceView(ar),bv=resourceView(br);const exec={agent:f.a};
    const first=await av.request({method:'resources/list'},exec);assert.equal(first.resources.length,64);assert.ok(first.nextCursor);
    const second=await av.request({method:'resources/list',cursor:first.nextCursor},exec);assert.equal(second.resources.length,6);
    await assert.rejects(bv.request({method:'resources/list',cursor:first.nextCursor},{agent:f.b}),/游标/);
    await assert.rejects(av.request({method:'resources/templates/list',cursor:first.nextCursor},exec),/游标/);
    const contents=await av.request({method:'resources/read',uri:first.resources[0].uri},exec);assert.equal(contents.contents[0].text,'A');assert.equal(contents.contents[0].uri,first.resources[0].uri);
    const template=av.templates[0].uriTemplate.replace('{name}','hello');await av.request({method:'resources/read',uri:template},exec);
    const before=f.logs.length;await assert.rejects(bv.request({method:'resources/read',uri:first.resources[0].uri},{agent:f.b}),/URI/);assert.equal(f.logs.length,before);
    f.change();await assert.rejects(av.request({method:'resources/list'},exec),/失效/);await f.router.ensure(f.a);assert.notEqual(ao.records[0].generation,ar.generation);
    assert.ok(f.views[0].removed);assert.ok(f.connections[0].closed);
  }finally{await f.router.dispose();}
});

test('configuration changes during acquire suppress old target; no fallback/replay',async()=>{
  const f=fixture();const gate=f.setGate();
  const waiting=f.router.ensure(f.a);await new Promise(resolve=>setImmediate(resolve));f.routes.set(f.a,'B');f.change();gate.resolve();
  await assert.rejects(waiting,/失效|变更/);assert.equal(f.logs.filter(l=>l.method==='tools/call').length,0);
  const owner=await f.router.ensure(f.a);assert.equal(owner.records[0].binding.workspaceId,'B');assert.equal(f.connections.length,2);
  await f.router.dispose();assert.equal(f.router.connections,0);
});

test('after-send config invalidation and disconnect produce unknown result without replay',async()=>{
  const f=fixture();try{
    const owner=await f.router.ensure(f.a),r=owner.records[0];
    const call=f.router.request(r,'tools/call',{name:'echo',arguments:{hold:true,tag:'held-write'}},{agent:f.a});
    await new Promise(resolve=>setImmediate(resolve));f.change();
    await assert.rejects(call,error=>error.code==='WORKSPACE_MCP_RESULT_UNKNOWN');
    assert.deepEqual(f.logs.filter(l=>l.method==='tools/call').map(l=>l.params.arguments.tag),['held-write']);
    await f.router.ensure(f.a);const next=owner.records[0];
    await assert.rejects(f.router.request(next,'tools/call',{name:'echo',arguments:{fail:true,tag:'failed-write'}},{agent:f.a}),error=>error.code==='WORKSPACE_MCP_RESULT_UNKNOWN');
    assert.deepEqual(f.logs.filter(l=>l.method==='tools/call').map(l=>l.params.arguments.tag),['held-write','failed-write']);
  }finally{await f.router.dispose();}
});

test('request pre-cancel, init waiter cancel and global/owner connection limits',async()=>{
  const f=fixture({maxConnections:1});try{
    const owner=await f.router.ensure(f.a);await assert.rejects(f.router.ensure(f.b),/上限/);assert.equal(f.connections.length,1);
    const controller=new AbortController();controller.abort(new Error('cancelled'));
    await assert.rejects(f.router.request(owner.records[0],'tools/call',{name:'echo'},{agent:f.a,signal:controller.signal}),/cancelled/);
    assert.equal(f.logs.filter(l=>l.method==='tools/call').length,0);
  }finally{await f.router.dispose();}
  const g=fixture();const gate=g.setGate();const controller=new AbortController();const first=g.router.ensure(g.a,controller.signal);await new Promise(resolve=>setImmediate(resolve));const second=g.router.ensure(g.a);controller.abort(new Error('cancel waiting'));gate.resolve();await assert.rejects(first,/cancel waiting/);await second;assert.equal(g.connections.length,1);await g.router.dispose();
});

test('identity preflight route change refuses business and strict mode missing validator',async()=>{
  const gate=deferred();let probes=0;
  const validator={id:'proof',prepare:async b=>b,initialize:async()=>({verified:true}),beforeRequest:async()=>{probes++;await gate.promise;}};
  const f=fixture({validators:[validator]});f.store.forWorkspace=id=>[{workspaceId:id,workspacePath:'/'+id,serverName:'Fixture',identityMode:'strict',validator:'proof'}];
  try{
    const owner=await f.router.ensure(f.a);const pending=f.router.request(owner.records[0],'tools/call',{name:'echo',arguments:{tag:'never-send'}},{agent:f.a});
    await new Promise(resolve=>setImmediate(resolve));f.change();gate.resolve();await assert.rejects(pending,/失效|变更/);assert.equal(probes,1);assert.equal(f.logs.filter(l=>l.method==='tools/call').length,0);
  }finally{await f.router.dispose();}
  const missing=fixture();missing.store.forWorkspace=id=>[{workspaceId:id,workspacePath:'/'+id,identityMode:'strict'}];await assert.rejects(missing.router.ensure(missing.a),/校验器/);assert.equal(missing.connections.length,0);await missing.router.dispose();
});

test('validated identity phases do not consume or inherit the business timer',async(t)=>{
  const deadlines=[],probes=[];
  t.mock.method(AbortSignal,'timeout',ms=>{const controller=new AbortController();deadlines.push({ms,controller});return controller.signal;});
  const validator={id:'proof',prepare:async b=>b,initialize:async()=>({verified:true}),beforeRequest:async(...args)=>{
    probes.push({signal:args.at(-1),deadlines:deadlines.length});
    args.at(-1).throwIfAborted();
  }};
  const f=fixture({validators:[validator]});f.store.forWorkspace=id=>[{workspaceId:id,workspacePath:'/'+id,serverName:'Fixture',identityMode:'strict',validator:'proof'}];
  try{
    const owner=await f.router.ensure(f.a),record=owner.records[0],raw=record.connection.rawRequest;let businessOptions;
    record.connection.rawRequest=async(method,params,options)=>{
      businessOptions=options;assert.equal(deadlines.length,1);assert.equal(options.timeout,15000);
      assert.notEqual(options.signal,probes[0].signal);
      const response=await raw(method,params,options);
      setImmediate(()=>deadlines[0].controller.abort(new Error('expired completed business timer')));
      return response;
    };
    const original=validator.beforeRequest;validator.beforeRequest=async(...args)=>{
      if(probes.length===1)await new Promise(resolve=>setImmediate(resolve));
      return original(...args);
    };
    const response=await f.router.request(record,'tools/call',{name:'echo'},{agent:f.a});
    assert.equal(response.structuredContent.target,'A');
    assert.deepEqual(probes.map(p=>p.deadlines),[0,1]);assert.equal(probes[0].signal,probes[1].signal);
    assert.ok(businessOptions.signal.aborted);assert.ok(!probes[1].signal.aborted);
    assert.deepEqual(deadlines.map(d=>d.ms),[15000]);assert.equal(f.logs.filter(l=>l.method==='tools/call').length,1);
  }finally{await f.router.dispose();}
});

test('validated business still times out without replay, and caller cancellation before send is zero-wire',async()=>{
  const gate=deferred(),entered=deferred();let blocked=false;
  const validator={id:'proof',prepare:async b=>b,initialize:async()=>({verified:true}),beforeRequest:async(...args)=>{if(blocked){entered.resolve();await gate.promise;}args.at(-1).throwIfAborted();}};
  const f=fixture({validators:[validator],timeout:10});f.store.forWorkspace=id=>[{workspaceId:id,workspacePath:'/'+id,serverName:'Fixture',identityMode:'strict',validator:'proof'}];
  // Keep the event loop alive for AbortSignal.timeout's unref timer in this synthetic transport.
  const keepAlive=setInterval(()=>{},1000);
  try{
    const owner=await f.router.ensure(f.a);
    await assert.rejects(f.router.request(owner.records[0],'tools/call',{name:'echo',arguments:{hold:true}},{agent:f.a}),e=>e.code==='WORKSPACE_MCP_RESULT_UNKNOWN');
    assert.equal(f.logs.filter(l=>l.method==='tools/call').length,1);
    await f.router.ensure(f.a);blocked=true;const controller=new AbortController();
    const request=f.router.request(owner.records[0],'tools/call',{name:'echo'},{agent:f.a,signal:controller.signal});
    const rejected=assert.rejects(request,/cancel identity/);await entered.promise;controller.abort(new Error('cancel identity'));gate.resolve();await rejected;
    assert.equal(f.logs.filter(l=>l.method==='tools/call').length,1,'No send or replay during identity cancellation');
  }finally{clearInterval(keepAlive);gate.resolve();await f.router.dispose();assert.ok(f.connections.every(c=>c.closed));}
});

test('pre-cancelled ensure does not retire ready or healthy initializing owner',async()=>{
  const f=fixture(),controller=new AbortController();controller.abort(new Error('cancel only waiter'));
  try{const owner=await f.router.ensure(f.a),record=owner.records[0];await assert.rejects(f.router.ensure(f.a,controller.signal),/cancel only waiter/);assert.equal(owner.records[0],record);assert.equal(record.state,'ready');assert.equal(f.connections.length,1);}finally{await f.router.dispose();}
  const g=fixture(),gate=g.setGate();try{const healthy=g.router.ensure(g.a);await new Promise(resolve=>setImmediate(resolve));await assert.rejects(g.router.ensure(g.a,controller.signal),/cancel only waiter/);gate.resolve();await healthy;assert.equal(g.connections.length,1);}finally{gate.resolve();await g.router.dispose();}
});

test('owner replacement during initial snapshot never publishes orphan connection',async()=>{
  const f=fixture(),resolve=f.router.resolveCaller,gate=deferred();let first=true;
  f.router.resolveCaller=async(...args)=>{if(first){first=false;await gate.promise;}return resolve(...args);};
  try{const orphan=f.router.ensure(f.a),rejected=assert.rejects(orphan,/owner|销毁|替换/);await f.router.disposeOwner(f.a);const healthy=await f.router.ensure(f.a);gate.resolve();await rejected;assert.equal(f.router.owners.get(f.a),healthy);assert.equal(f.connections.length,1);}finally{gate.resolve();await f.router.dispose();assert.equal(f.router.connections,0);}
});

test('late notifications from retired connection cannot close current generation',async()=>{
  const f=fixture();try{const owner=await f.router.ensure(f.a),old=f.connections[0];f.change();await f.router.ensure(f.a);const current=owner.records[0];old.changed();assert.equal(current.state,'ready');assert.equal(owner.records[0],current);}finally{await f.router.dispose();}
});

test('response-time route change is rejected without delivering old success',async()=>{
  const f=fixture();try{const owner=await f.router.ensure(f.a),record=owner.records[0],raw=record.connection.rawRequest;record.connection.rawRequest=async(...args)=>{const response=await raw(...args);if(args[0]==='tools/call')f.change();return response;};await assert.rejects(f.router.request(record,'tools/call',{name:'echo'},{agent:f.a}),e=>e.code==='WORKSPACE_MCP_RESULT_UNKNOWN');assert.equal(f.logs.filter(l=>l.method==='tools/call').length,1);}finally{await f.router.dispose();}
});

test('resource query/reserved templates and bounded stable page cursors',async()=>{
  const f=fixture();try{const owner=await f.router.ensure(f.a),record=owner.records[0];record.catalog={...record.catalog,templates:[{name:'query',uriTemplate:'fixture://A/search{?q}'},{name:'path',uriTemplate:'fixture://A/{+path}'},{name:'encoded',uriTemplate:'fixture://A/{path}'}]};const view=resourceView(record),exec={agent:f.a};assert.ok(view.templates[0].uriTemplate.endsWith('{?q}'));assert.ok(view.templates[1].uriTemplate.endsWith('{+path}'));await view.request({method:'resources/read',uri:view.templates[0].uriTemplate.replace('{?q}','')},exec);await view.request({method:'resources/read',uri:view.templates[1].uriTemplate.replace('{+path}','x/y')},exec);await view.request({method:'resources/read',uri:view.templates[0].uriTemplate.replace('{?q}','?q='+encodeURIComponent('a&b'))},exec);assert.equal(f.logs.at(-1).params.uri,'fixture://A/search?q=a%26b');await view.request({method:'resources/read',uri:view.templates[2].uriTemplate.replace('{path}',encodeURIComponent('a/b'))},exec);assert.equal(f.logs.at(-1).params.uri,'fixture://A/a%2Fb');const first=await view.request({method:'resources/list'},exec);for(let i=0;i<200;i++)assert.equal((await view.request({method:'resources/list'},exec)).nextCursor,first.nextCursor);}finally{await f.router.dispose();}
});

test('caller rechecks workspace liveness and membership after final cwd await',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-mcp-caller-'));try{
    const directory=await canonical(root),agent={id:'a',session:{id:'a',header:{cwd:directory}},ctx:{fiber:{assertActive(){}}}},workspace={id:'w',path:directory,sessionIds:['a']};let live=workspace,removeOnCwd=false;
    const ctx={agents:{get:()=>agent,list:()=>[agent],isOwnedBy:()=>false},workspaceRegistry:{resolveByPath:()=>workspace,get:()=>live},workingDirectory:{ensure:async()=>{if(removeOnCwd){live=undefined;workspace.sessionIds=[];}return directory;}}};const caller=createCallerResolver(ctx,()=>agent);await caller(agent);removeOnCwd=true;await assert.rejects(caller(agent),/归属已失效/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('concurrent ready record cannot bypass pending scoped publication',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred(),observed=deferred(),pending=[];let view,published=false;
  f.router.publish=async(owner,records)=>{view={owner,records,remove(){},dispose:async()=>{}};owner.view=view;entered.resolve();await gate.promise;published=true;return view;};
  try{
    const first=f.router.ensure(f.a);pending.push(first);await entered.promise;
    const resolve=f.router.resolveCaller;f.router.resolveCaller=async(...args)=>{const caller=await resolve(...args);observed.resolve();return caller;};
    let resolved=false;const second=f.router.ensure(f.a).then(owner=>{resolved=true;return owner;});pending.push(second);
    await observed.promise;await yieldTurn();
    assert.equal(resolved,false,'A ready connection does not imply its pending scoped publication is complete');
    gate.resolve();assert.equal(await first,await second);assert.ok(published);assert.equal(f.connections.length,1);
  }finally{gate.resolve();await Promise.allSettled(pending);await f.router.dispose();}
});

test('invalidation during scoped publication removes stale view and connection',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred();let view;
  f.router.publish=async(owner,records)=>{view={removed:false,remove(){this.removed=true;},dispose:async()=>{view.removed=true;}};owner.view=view;entered.resolve();await gate.promise;return view;};
  try{const pending=f.router.ensure(f.a),rejected=assert.rejects(pending,/失效|变更/);await entered.promise;f.change();assert.ok(view.removed);gate.resolve();await rejected;assert.equal(f.router.connections,0);assert.equal(f.router.owners.get(f.a).records.length,0);}finally{gate.resolve();await f.router.dispose();}
});

test('workspace removal in final caller preflight prevents business wire send',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-mcp-admission-')),f=fixture();try{
    const directory=await canonical(root),agent=f.a;agent.session={id:agent.id,header:{cwd:directory}};agent.ctx={fiber:{assertActive(){}}};const workspace={id:'A',path:directory,sessionIds:[agent.id]};let live=workspace,armed=false,calls=0;
    const ctx={agents:{get:()=>agent,list:()=>[agent],isOwnedBy:()=>false},workspaceRegistry:{resolveByPath:()=>workspace,get:()=>live},workingDirectory:{ensure:async()=>{if(armed&&++calls===2){live=undefined;workspace.sessionIds=[];}return directory;}}};f.router.resolveCaller=createCallerResolver(ctx,()=>agent);const binding=f.store.forWorkspace('A')[0];f.store.forWorkspace=()=>[{...binding,workspacePath:directory}];
    const owner=await f.router.ensure(agent);armed=true;await assert.rejects(f.router.request(owner.records[0],'tools/call',{name:'echo'},{agent}),e=>e.code==='WORKSPACE_MCP_WORKSPACE');assert.equal(f.logs.filter(l=>l.method==='tools/call').length,0);
  }finally{await f.router.dispose();await fs.rm(root,{recursive:true,force:true});}
});

test('persisted malformed configuration is rejected atomically',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-mcp-malformed-'));try{
    const file=path.join(root,'settings.json'),store=new WorkspaceMcpStore(file);await store.update({id:'w',path:root},{serverName:'Fixture',command:process.execPath,args:[],cwd:root,identityMode:'unverified'},0);
    const valid=JSON.parse(await fs.readFile(file,'utf8')),variants=[doc=>{doc.unexpected=true;},doc=>{doc.bindings=[null];},doc=>{doc.bindings[0].env=[];},doc=>{doc.bindings[0].env={SECRET:123};},doc=>{doc.bindings[0].args=['bad\narg'];},doc=>{doc.bindings[0].revision=2;},doc=>{doc.bindings.push({...doc.bindings[0]});},doc=>{doc.bindings[0].enabled='true';},doc=>{doc.bindings[0].identityMode='strict';},doc=>{doc.bindings[0].serverName='PHEditorPortal';},doc=>{doc.bindings[0].workspacePath='relative';},doc=>{doc.bindings[0].command='relative';},doc=>{doc.bindings[0].unknown=true;}];
    for(const mutate of variants){const doc=structuredClone(valid);mutate(doc);await fs.writeFile(file,JSON.stringify(doc),'utf8');const loaded=new WorkspaceMcpStore(file);await assert.rejects(loaded.load(),e=>e.code==='WORKSPACE_MCP_CONFIG');assert.equal(loaded.revision,0);assert.deepEqual(loaded.list(),[]);}
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('atomic store revisions preserve env, reject unknown fields and entity boundary',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-mcp-store-'));
  try{
    const file=path.join(root,'settings.json'),store=new WorkspaceMcpStore(file);await store.load();assert.equal(store.revision,0);
    const workspace={id:'registered',path:root};const input={serverName:'Fixture',command:process.execPath,args:[],cwd:root,env:{PRIVATE_VALUE:'never-render'},identityMode:'unverified'};
    let changes=0;store.subscribe(()=>changes++);
    await store.update(workspace,input,0);assert.equal(store.list()[0].workspacePath,await canonical(root));assert.ok(Object.isFrozen(store.list()[0]));
    await assert.rejects(store.update(workspace,input,0),error=>error.code==='WORKSPACE_MCP_CONFLICT');assert.equal(store.revision,1);
    const {env,...edit}=input;await store.update(workspace,edit,1);assert.deepEqual(store.list()[0].env,env);
    await assert.rejects(store.update(workspace,{...input,arbitraryCommand:true},2),/格式/);
    await assert.rejects(store.update(workspace,{...input,identityMode:'strict'},2),/校验器/);
    const loaded=new WorkspaceMcpStore(file);await loaded.load();assert.equal(loaded.revision,2);assert.deepEqual(loaded.list(),store.list());
    await store.remove(workspace.id,'Fixture',2);assert.equal(store.list().length,0);assert.equal(changes,3);
    assert.ok(contains(root,path.join(root,'sub')));assert.ok(!contains(root,root+'-evil'));
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
