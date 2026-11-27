// Production modules mounted on installed Desktop services; private profile, no LLM/network/live UE.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
const runtime=process.argv[2],repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.ok(runtime&&path.isAbsolute(runtime));
const temporaryRoot=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(temporaryRoot,'oolong-workspace-production-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const anchor=pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier.startsWith('@modelcontextprotocol/')||specifier==='zod')return next(specifier,{...context,parentURL:anchor});return next(specifier,context);}});
const handles=[],connections=[],checks=[],executions=[],logs={};let ctx,router,llmCalls=0,number=0;
const check=(name,detail)=>checks.push({name,detail});
const local=file=>import(pathToFileURL(path.join(repo,'bundles/workspace-mcp/lib',file)).href);
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {Loader}=await import('@deepseek-ai/cordis-plugin-loader');
  const {scopeOf}=await import('@deepseek-ai/dsh-scope');
  const {ToolRuntime,defineTool}=await import('@deepseek-ai/dsh-tools');
  const {assembleContextFor}=await import('@deepseek-ai/dsh-agent');
  const mount=async(plugin,config={},context=ctx)=>{const fiber=context.plugin(plugin,config);await fiber.await();assert.equal(fiber.state,2,`Unavailable production probe dependency: ${plugin.name}`);return fiber;};
  ctx=new Context().extend({baseUrl:repo});ctx.provide('profileContext',{name:'production-probe',dir:home,cwd:repo,installAnchor:fileURLToPath(anchor),home,startedBundles:[]});
  ctx.provide('llm',new Proxy({},{get(_o,key){if(key==='then')return undefined;return()=>{llmCalls++;throw new Error('Unexpected LLM');};}}));
  await mount(Loader,{baseUrl:repo});
  await mount((await import('@deepseek-ai/dsh-system-prompt')).default,{includeHarnessIdentity:false,includeRuntimeContext:false});
  for(const name of ['dsh-session-projection','dsh-session','dsh-agent'])await mount((await import('@deepseek-ai/'+name)).default);
  await mount(ToolRuntime,{mode:'native'});
  // Only presentation is under test: no PTC program or model may execute.
  const {PtcRuntime}=await import('@deepseek-ai/dsh-ptc-runtime');
  await mount(class PresentationRuntime extends PtcRuntime{language='typescript';run(){throw new Error('Unexpected PTC program');}});
  await mount((await import('@deepseek-ai/dsh-mcp-resources')).default);
  await mount((await import('@deepseek-ai/dsh-fs-local')).default);
  await mount((await import('@deepseek-ai/dsh-working-directory')).default,{defaultDirectory:repo});
  await mount((await import('@deepseek-ai/dsh-agent-loop')).default,{agents:[],maxParallelToolCalls:10});
  await mount((await import('@deepseek-ai/dsh-agent-preset-registry')).default,{default:'fixture'});
  await ctx.agentPresets.register({id:'fixture',name:'Production fixture',plugins:[]});
  await ctx.agentPresets.register({id:'blank',plugins:[]});
  // Real Storage/DomainFacility/WorkspaceRegistry; only the storage medium is in-memory.
  await mount((await import('@deepseek-ai/dsh-storage')).default);
  const {DomainFacility}=await import('@deepseek-ai/dsh-storage-domain');
  ctx.storage.backend.register('memory',{kv:{async open(){return {async loadAll(){return {tables:{},global:null};},async putRecord(){},async deleteRecord(){},async setGlobal(){},async close(){}};}}});
  const domain=new DomainFacility(ctx,{backend:'memory'});ctx.provide('storageDomain',domain);
  ctx.provide('sessionPersistence',{list:async()=>[],create:async()=>({append:async()=>{},close:async()=>{}})});
  await mount((await import('@deepseek-ai/dsh-workspace')).default);
  const workspaces={};for(const target of ['A','B','C']){const directory=path.join(home,target);await fs.mkdir(directory);workspaces[target]=await ctx.workspaceRegistry.create(directory,target);logs[target]=path.join(home,target+'.jsonl');}
  await fs.mkdir(path.join(workspaces.A.path,'sub'));
  await mount(await local('settings.js'));
  const {createSdkConnection}=await local('connection.js');
  const routerFiber=await mount(await local('router.js'),{idleMs:0,timeout:8000,connect:async(binding,options)=>{const connection=await createSdkConnection(binding,options);connections.push(connection);return connection;}});
  router=ctx.workspaceMcpRouter;
  assert.equal(router.status().state,'dormant');assert.equal(connections.length,0);
  const create=async(id,target,parent,account=true)=>{const handle=await ctx.agents.create({sessionId:id,meta:{cwd:workspaces[target].path,agentPreset:'fixture'},parentAgent:parent,setup:async(agentCtx)=>{await ctx.agentPresets.mount(agentCtx,'fixture');}});handles.push(handle);if(account)await workspaces[target].attachSession(id);assert.equal(scopeOf(handle.agent.ctx),handle.agent);return handle.agent;};
  const a=await create('production-a','A'),b=await create('production-b','B'),child=await create('production-child','B',a,false),c=await create('production-c','C');
  assert.ok(!workspaces.B.sessionIds.includes(child.id));assert.ok(ctx.agents.isOwnedBy(child.id,a));
  const complete=c.ctx.systemPrompt.section({name:'production:complete',text:'Exact complete prompt',complete:true,order:0});
  const required=c.ctx.systemPrompt.context({name:'production:required',text:'Required fact',required:true,order:0});
  const optional=c.ctx.systemPrompt.context({name:'production:optional',text:'Suppressed fact',order:1});
  let dormantVisits=0;const removeDormant=ctx.on('system-prompt/assemble',async(_assembly,_context,next)=>{dormantVisits++;return next();},{prepend:true});
  const dormant=await ctx.systemPrompt.assemble(assembleContextFor(c));removeDormant();assert.equal(dormantVisits,1);assert.deepEqual(dormant.sections,[{name:'production:complete',text:'Exact complete prompt'}]);assert.deepEqual(dormant.contexts.map(c=>c.name),['production:required','working-directory:current']);assert.equal(connections.length,0);assert.ok(!dormant.tools.some(t=>t.name.startsWith('mcp__WorkspaceFixture__')));
  const binding=target=>({serverName:'WorkspaceFixture',command:process.execPath,args:[path.join(repo,'tests/fixtures/workspace-mcp/fake-server.mjs'),'--target',target,'--log',logs[target]],cwd:workspaces[target].path,env:{ELECTRON_RUN_AS_NODE:'1'},identityMode:'unverified',enabled:true});
  await ctx.workspaceMcpStore.update(workspaces.A,binding('A'),0);
  await ctx.workspaceMcpStore.update(workspaces.B,binding('B'),1);
  // Cold model entry must publish into this first assembly, not require a second turn or a manual ensure.
  const downstream=new Map();
  ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
    if(context.probe){downstream.set(context.probe,(downstream.get(context.probe)??0)+1);assert.equal(context.agent,context.scope);assert.equal(context.signal,controls.get(context.probe)?.signal);}
    const assembly=await next();return {...assembly,variables:{...assembly.variables,productionWaterfall:true}};
  });
  const controls=new Map(['a','a-waiter','b','child'].map(id=>[id,new AbortController()]));
  let firstA;
  // Hold an upstream hook until publication completes: comparison must use the
  // provider-time snapshot, not the now-ready view observed on middleware entry.
  ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{if(context.probe==='a-waiter')await firstA;return next();},{prepend:true});
  const context=(agent,probe)=>({...assembleContextFor(agent,controls.get(probe).signal),probe});
  firstA=ctx.systemPrompt.assemble(context(a,'a'));
  const firstAssemblies=await Promise.all([firstA,ctx.systemPrompt.assemble(context(a,'a-waiter')),ctx.systemPrompt.assemble(context(b,'b')),ctx.systemPrompt.assemble(context(child,'child'))]);
  assert.deepEqual([...downstream.values()],[1,1,1,1]);
  for(const assembly of firstAssemblies)assert.equal(assembly.variables.productionWaterfall,true);
  assert.deepEqual(firstAssemblies[1].tools,firstAssemblies[0].tools,'An upstream await must not preserve an empty provider snapshot');
  assert.equal(connections.length,3);assert.equal(new Set(connections.map(c=>c.pid)).size,3);
  check('production-single-flight-and-child',{connections:3,childRegistryMembership:false,childRuntimeOwnership:true});
  const publicName=raw=>'mcp__WorkspaceFixture__'+raw;
  const assemblies={};
  for(const [agent,target] of [[a,'A'],[b,'B'],[child,'B']]){
    const assembly=firstAssemblies[[a,a,b,child].indexOf(agent)];
    const tools=assembly.tools.filter(t=>t.name.startsWith('mcp__WorkspaceFixture__'));
    assert.deepEqual(tools.map(t=>t.name).sort(),[publicName('workspace_echo'),publicName('target_only_'+target)].sort());
    assert.ok(tools.every(t=>t.parameters.properties.target.const===target));
    const instructions=assembly.sections.find(s=>s.name==='mcp-server:WorkspaceFixture')?.text;
    assert.match(instructions,new RegExp('target '+target));assert.match(instructions,/身份未验证/);
    assert.ok(!instructions.includes('target '+(target==='A'?'B':'A')));
    assert.notEqual(tools[0].parameters,router.owners.get(agent).records[0].catalog.tools.find(t=>publicName(t.name)===tools[0].name).inputSchema);
    const request=agent.buildRequest({provider:'fixture',model:'no-network'},undefined,assembly.tools,{turn:0,step:0},true,new AbortController().signal);
    assert.ok(Object.isFrozen(request));assert.ok(Object.isFrozen(request.tools));
    assert.deepEqual(request.tools.filter(t=>t.name.startsWith('mcp__WorkspaceFixture__')),tools);
    assemblies[agent.id]={tools,instructions};
  }
  check('production-first-request-assembly',{coldEntry:true,upstreamAwaitRace:true,downstreamOnce:true,detachedSchemas:true,frozenRequestTools:true,noBindingNoSpawn:true});
  const stableBefore=connections.length,stable=await ctx.systemPrompt.assemble(assembleContextFor(a));assert.equal(connections.length,stableBefore);assert.deepEqual(stable.tools,firstAssemblies[0].tools);
  const cancelled=new AbortController();cancelled.abort(new Error('cancelled assembly'));
  await assert.rejects(ctx.systemPrompt.assemble(assembleContextFor(a,cancelled.signal)),/cancelled assembly/);
  assert.equal(connections.length,stableBefore);assert.ok(ctx.tools.get(publicName('workspace_echo'),a));
  const global=await ctx.systemPrompt.assemble();assert.ok(!global.tools.some(t=>t.name.startsWith('mcp__WorkspaceFixture__')));assert.ok(!global.sections.some(s=>s.name==='mcp-server:WorkspaceFixture'));
  check('production-model-catalog-isolation',{assemblies:Object.keys(assemblies),globalAbsent:true});
  const invoke=async(agent,name,args,signal=new AbortController().signal)=>{const result=await ctx.tools.execute({agent,name,arguments:args,callId:'production-'+(++number),signal});executions.push({agent:agent.id,name,args,isError:result.isError});return result;};
  const ok=result=>{assert.equal(result.isError,false,JSON.stringify(result));return result.value;};
  const bad=result=>{assert.equal(result.isError,true,JSON.stringify(result));return result;};
  for(const [agent,target] of [[a,'A'],[b,'B'],[child,'B']])assert.equal(ok(await invoke(agent,publicName('workspace_echo'),{target,tag:agent.id+'-read'})).structuredContent.target,target);
  const captured=ctx.tools.get(publicName('workspace_echo'),a),recordA=router.owners.get(a).records[0];
  await assert.rejects(captured.execute({operation:'write',tag:'forged'}, {agent:b,signal:new AbortController().signal}),e=>e.code==='WORKSPACE_MCP_CALLER');
  await assert.rejects(captured.execute({tag:'absent'}, {signal:new AbortController().signal}),e=>e.code==='WORKSPACE_MCP_CALLER');
  bad(await invoke(a,publicName('target_only_B'),{tag:'foreign-name'}));
  // Generic MCP does not sandbox argument semantics; the fixture rejects its foreign target.
  bad(await invoke(a,publicName('workspace_echo'),{target:'B',tag:'foreign-schema'}));
  await router.ensure(a);
  const pre=new AbortController();pre.abort();bad(await invoke(a,publicName('workspace_echo'),{tag:'pre-cancel'},pre.signal));
  check('production-callback-and-schema-guards',{foreignAbsentAndPreCancelledRejected:true});
  const resourcesA=ok(await invoke(a,'list_mcp_resources',{server:'WorkspaceFixture'}));
  const resourcesB=ok(await invoke(b,'list_mcp_resources',{server:'WorkspaceFixture'}));
  const templates=ok(await invoke(a,'list_mcp_resource_templates',{server:'WorkspaceFixture'}));
  assert.equal(resourcesA.resources.length,2);assert.equal(templates.resourceTemplates.length,2);
  const uri=resourcesA.resources[0].uri;
  assert.match(uri,new RegExp('^workspace-mcp://'+router.owners.get(a).records[0].generation+'/'));
  assert.equal(JSON.parse(ok(await invoke(a,'read_mcp_resource',{server:'WorkspaceFixture',uri})).contents[0].text).target,'A');
  bad(await invoke(b,'read_mcp_resource',{server:'WorkspaceFixture',uri}));
  assert.notEqual(uri,resourcesB.resources[0].uri);
  const expanded=templates.resourceTemplates[0].uriTemplate.replace(/\{[^{}]+\}/g,'probe');
  assert.equal(JSON.parse(ok(await invoke(a,'read_mcp_resource',{server:'WorkspaceFixture',uri:expanded})).contents[0].text).target,'A');
  check('production-resource-generation',{wrapped:true,foreignRejected:true,templateExpansion:true});
  const beforeCwd=connections.length;
  await ctx.workingDirectory.set(a,path.join(workspaces.A.path,'sub'),new AbortController().signal);await router.ensure(a);assert.equal(connections.length,beforeCwd);
  await ctx.workingDirectory.set(a,workspaces.B.path,new AbortController().signal);
  bad(await invoke(a,publicName('workspace_echo'),{tag:'outside-cwd',operation:'write'}));
  await assert.rejects(router.ensure(a),e=>e.code==='WORKSPACE_MCP_OUTSIDE_WORKSPACE');
  const outside=await ctx.systemPrompt.assemble(assembleContextFor(a));assert.ok(!outside.tools.some(t=>t.name.startsWith('mcp__WorkspaceFixture__')));assert.ok(!outside.sections.some(s=>s.name==='mcp-server:WorkspaceFixture'));
  await ctx.workingDirectory.set(a,workspaces.A.path,new AbortController().signal);await router.ensure(a);
  assert.equal(connections.length,beforeCwd+1);await assert.rejects(captured.execute({tag:'retired'}, {agent:a,signal:new AbortController().signal}),e=>e.code==='WORKSPACE_MCP_STALE');
  bad(await invoke(a,'read_mcp_resource',{server:'WorkspaceFixture',uri}));
  check('production-cwd-no-rebind',{subdirectorySameConnection:true,outsideRejected:true,retiredCallbacksRejected:true});
  const now=router.owners.get(a).records[0];
  const holding=invoke(a,publicName('workspace_echo'),{tag:'config-cancel',operation:'hold',delayMs:5000});
  for(let n=0;n<100;n++){let text='';try{text=await fs.readFile(logs.A,'utf8');}catch{}if(text.includes('config-cancel')&&text.includes('"operation":"hold"'))break;await delay(10);if(n===99)throw new Error('Hold never dispatched');}
  await ctx.workspaceMcpStore.update(workspaces.A,binding('A'),2);
  assert.equal(ctx.tools.get(publicName('workspace_echo'),a),undefined);
  assert.equal(now.state,'closing');bad(await holding);
  const refreshed=await Promise.all([a,b,child].map(agent=>ctx.systemPrompt.assemble(assembleContextFor(agent))));assert.equal(connections.length,beforeCwd+4);
  for(const assembly of refreshed)assert.equal(assembly.tools.filter(t=>t.name.startsWith('mcp__WorkspaceFixture__')).length,2);
  assert.equal(ok(await invoke(a,publicName('workspace_echo'),{tag:'a-write',operation:'write'})).structuredContent.writeCount,1);
  assert.equal(ok(await invoke(b,publicName('workspace_echo'),{tag:'b-write',operation:'write'})).structuredContent.writeCount,1);
  bad(await invoke(a,publicName('workspace_echo'),{tag:'a-tool-error',operation:'fail'}));
  check('production-config-invalidation-no-replay',{synchronousCatalogRemoval:true,oldRequestCancelled:true});
  // A globally visible same namespace blocks publication, even after connection/discovery.
  await router.disposeOwner(c);
  const removeLegacy=ctx.tools.register(defineTool({name:publicName('legacy'),description:'legacy',parameters:{},output:{schema:{type:'json'},render:()=>[]},execute:()=>({})}));
  await ctx.workspaceMcpStore.update(workspaces.C,{...binding('A'),cwd:workspaces.C.path},3);
  const failed=await ctx.systemPrompt.assemble(assembleContextFor(c));assert.equal(router.lastError,'WORKSPACE_MCP_LEGACY_CONFLICT');
  assert.ok(!failed.tools.some(t=>t.name===publicName('workspace_echo')));assert.equal(router.owners.get(c).records.length,0);
  removeLegacy();
  // A second upstream await runs after recollection has detached the new view.
  // Cancellation/revocation at this boundary must reject, not return old schemas.
  for(const phase of ['guarded','downstream'])for(const kind of ['cancel','revoke','config']){
    await router.disposeOwner(c);if(phase==='downstream')await ctx.systemPrompt.assemble(assembleContextFor(c));
    const initialConnections=connections.length,probe=phase+'-'+kind,control=new AbortController();controls.set(probe,control);
    let visits=0,enter,release;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
    const removeHook=ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{if(context.probe===probe&&++visits===(phase==='guarded'?2:1)){enter();await gate;}return next();},{prepend:phase==='guarded'});
    const attempt=ctx.systemPrompt.assemble({...assembleContextFor(c,control.signal),probe});attempt.catch(()=>{});
    try{await entered;if(kind==='cancel')control.abort(new Error('guarded cancellation'));else if(kind==='revoke')await router.disposeOwner(c);else await ctx.workspaceMcpStore.update(workspaces.C,{...binding('A'),cwd:workspaces.C.path},ctx.workspaceMcpStore.revision);release();
      await assert.rejects(attempt,kind==='cancel'?/guarded cancellation/:e=>e.code==='WORKSPACE_MCP_ROUTE_CHANGED');
      assert.equal(visits,phase==='guarded'?2:1);assert.equal(downstream.get(probe)??0,phase==='guarded'?0:1);
      assert.equal(connections.length,initialConnections+(phase==='guarded'?1:0),'Revoked assemblies never replay acquisition');
    }finally{release();await attempt.catch(()=>{});removeHook();}
  }
  check('production-assembly-final-gates',{guardedCancellation:true,guardedOwnerRevocation:true,guardedConfigRevocation:true,downstreamCancellation:true,downstreamOwnerRevocation:true,downstreamConfigRevocation:true,noReplay:true,coldNoBindingSinglePass:true});
  const present=c.ctx.tools.presentAs('ptc');
  const collapsed=await ctx.systemPrompt.assemble(assembleContextFor(c));
  assert.deepEqual(collapsed.tools.map(t=>t.name),['run_code']);assert.ok(c.ctx.tools.get(publicName('workspace_echo'),c));
  assert.deepEqual(collapsed.sections,[{name:'production:complete',text:'Exact complete prompt'}]);assert.deepEqual(collapsed.contexts.map(c=>c.name),['production:required','working-directory:current']);
  const request=c.buildRequest({provider:'fixture',model:'no-network'},undefined,collapsed.tools,{turn:0,step:0},true,new AbortController().signal);assert.deepEqual(request.tools.map(t=>t.name),['run_code']);
  await present();await complete();await required();await optional();
  check('production-presentation-and-failure',{coldPublishPtcCollapsed:true,completePromptRetained:true,requiredContextRetained:true,suppressedContextAbsent:true,coldFailureDrained:true});
  await ctx.agentPresets.select(a,'blank');
  check('production-legacy-conflict',{failedPublishDrained:true});
  // Exact Agent lifetime owns all records, and router module unload drains its owner effects.
  for(const handle of handles)await handle.dispose();await routerFiber.dispose();assert.equal(router.connections,0);assert.equal(router.owners.size,0);
  await domain.closeAll();await ctx.fiber.dispose();ctx=undefined;
  assert.equal(llmCalls,0);
  const evidence=[];
  for(const target of ['A','B']){const rows=(await fs.readFile(logs[target],'utf8')).trim().split('\n').map(JSON.parse);const groups=[...new Set(rows.map(r=>r.pid))];
    for(const pid of groups){const group=rows.filter(r=>r.pid===pid);assert.deepEqual(group.map(r=>r.seq),group.map((_r,i)=>i+1));assert.equal(group[0].event,'start');assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH','Fixture child remains alive');const isMain=connections.some(c=>c.pid===pid);if(isMain){assert.equal(group.at(-1).event,'exit');assert.equal(group.at(-1).pendingCount,0);}else assert.ok(group.filter(r=>r.event==='request').every(r=>r.method==='server/discover'));}
    evidence.push({target,rows,processes:groups.map(pid=>({pid,exited:true,main:connections.some(c=>c.pid===pid)}))});
  }
  const calls=evidence.flatMap(l=>l.rows.filter(r=>r.event==='call').map(r=>({target:l.target,tag:r.params.arguments.tag})));
  const expected=executions.filter(e=>e.name===publicName('workspace_echo')&&!['pre-cancel','outside-cwd'].includes(e.args.tag));
  assert.deepEqual(calls.map(c=>c.tag).sort(),expected.map(e=>e.args.tag).sort());
  const writes=evidence.flatMap(l=>l.rows.filter(r=>r.event==='dispatch'&&r.operation==='write').map(r=>l.target+':'+l.rows.find(c=>c.pid===r.pid&&c.id===r.id&&c.event==='call').params.arguments.tag));
  assert.deepEqual(writes.sort(),['A:a-write','B:b-write']);
  check('production-full-pid-wire-write-proof',{wireCalls:calls.length,writes,allPidsExited:true});
  const hashes={};for(const file of ['router.js','caller.js','connection.js','settings.js','phep.js'])hashes[file]=createHash('sha256').update(await fs.readFile(path.join(repo,'bundles/workspace-mcp/lib',file))).digest('hex');
  console.log('WORKSPACE_MCP_PRODUCTION_REPORT '+JSON.stringify({status:'pass',electron:process.versions.electron,node:process.versions.node,llmCalls,checks,hashes,assemblies,executions,evidence,connections:connections.length,limits:['Real WorkspaceRegistry with in-memory storage medium, not active persistence','No live PHEP or active profile migration/install','Browser visual verification pending']}));
  console.log('WORKSPACE_MCP_PRODUCTION_PASS');
}finally{
  for(const handle of handles)await handle.dispose();await router?.dispose();for(const connection of connections)await connection.close();await ctx?.fiber.dispose();hooks.deregister();
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
  assert.equal(path.dirname(home),temporaryRoot);assert.ok(path.basename(home).startsWith('oolong-workspace-production-'));assert.equal(await fs.realpath(home),home);await fs.rm(home,{recursive:true,force:true});
}
