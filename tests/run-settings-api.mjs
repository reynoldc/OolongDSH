import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd();
const packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-settings-api-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier==='zod')return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx;
let client;
const controllers=[];
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {default:Subprocess}=await import('@deepseek-ai/dsh-subprocess-local');
  const {default:Typert}=await import('@deepseek-ai/dsh-typert-registry');
  const {remoteMethods}=await import('@deepseek-ai/dsh-typert-protocol');
  const load=file=>import(pathToFileURL(path.join(packageRoot,'lib',file)).href);
  const policies=await load('policies.js'),{default:Index}=await load('service.js'),{default:Api}=await load('settings-api.js');
  const {default:Analytics}=await load('analytics.js'),{default:AnalyticsApi}=await load('analytics-api.js');
  const workspace=path.join(home,'workspace'),engine=path.join(home,'engine'),other=path.join(home,'other');
  await fs.mkdir(workspace);await fs.mkdir(engine);await fs.mkdir(other);
  await fs.writeFile(path.join(workspace,'A.h'),'hello\n');await fs.writeFile(path.join(engine,'Engine.h'),'hello\n');
  ctx=new Context();ctx.provide('profileContext',{cwd:workspace});
  await ctx.plugin(Subprocess);await ctx.plugin(Typert);await ctx.plugin(policies);await ctx.plugin(Index,{extraRoots:[],ttlMs:300000,excludes:['Saved']});
  await ctx.plugin((await import(pathToFileURL(path.join(packageRoot,'lib/symbols/plugin.js')).href)).default);await ctx.plugin(Api);
  ctx.provide('workingDirectory',{get:()=>workspace,ensure:async()=>workspace});
  await ctx.plugin(Analytics);await ctx.plugin(AnalyticsApi);
  const {TypertGatewayService}=await import('@deepseek-ai/dsh-api-gateway');
  ctx.provide('remoteAccess',{decide:()=>({kind:'allow'})});
  await ctx.plugin(TypertGatewayService,{});
  const peer={principal:{kind:'owner'},signal:new AbortController().signal};
  const rpc=(method,request,caller=peer)=>ctx.typertGateway.invokeRpc('searchIndexSettings/'+method,{args:{request}},new AbortController().signal,caller);
  assert.equal((await rpc('read',{})).ok,true);
  assert.equal((await rpc('read',{workspace:'relative'})).ok,false);
  assert.equal((await rpc('read',{}, {principal:{kind:'member'},signal:new AbortController().signal})).error.code,'gateway/forbidden');
  const api=ctx.searchIndexSettings;
  const before=await api.read({});assert.equal(before.workspace.replaceAll('\\','/'),workspace.replaceAll('\\','/'));
  assert.equal(before.revision,0);assert.equal(before.indexed,false);
  const policy={extraRoots:[engine],excludes:['Saved','.git'],ttlMs:10000};
  const saved=await api.save({workspace,expectedRevision:0,policy});assert.equal(saved.revision,1);assert.equal(saved.roots.length,2);
  assert.deepEqual(ctx.searchIndex.policyFor(other).extraRoots,[],'workspace override leaked elsewhere');
  await assert.rejects(api.save({workspace,expectedRevision:0,policy}),error=>error.code==='index-settings/conflict');
  assert.equal(ctx.typert.local.get('searchIndexSettings/save').parameters[0].codec.create().safeParse({workspace,policy,expectedRevision:0,extra:true}).success,false);
  const rebuilt=await api.rebuild({workspace},new AbortController().signal);assert.equal(rebuilt.indexed,true);assert.equal(rebuilt.indexedRoots.length,2);
  assert.equal((await ctx.searchIndex.query(workspace,'Engine.h')).total,1);
  const replacement=await api.save({workspace,expectedRevision:1,policy:{...policy,extraRoots:[]}});assert.equal(replacement.configurationMatches,false);
  assert.equal((await ctx.searchIndex.query(workspace,'Engine.h')).total,0);
  assert.equal((await api.read({workspace})).configurationMatches,true);
  const reopened=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await reopened.load();assert.equal(reopened.get(workspace).revision,2);
  const unauthorized=ctx.extend({invocation:{peer:{principal:{kind:'member'}}}}).get('searchIndexSettings');
  await assert.rejects(unauthorized.read({workspace}),error=>error.code==='gateway/forbidden');
  await assert.rejects(api.read({workspace:'relative/path'}),error=>error.code==='gateway/bad-request');
  const markers=remoteMethods(api).map(m=>m.method).sort();assert.deepEqual(markers,['addRoot','cancel','clear','read','rebuild','save','symbolBuild','symbolCancel','symbolClear']);
  // Source-symbol policy: off by default, provider-gated, isolated per workspace, rejected when malformed.
  const baseline=await api.read({workspace});
  assert.deepEqual(baseline.policy.symbols,{enabled:false,autoUpdate:false,provider:'',sourceDirs:[],callMacros:[],identMacros:[]});
  assert.deepEqual(baseline.symbolProviders.map(p=>p.id),['unreal','cpp']);
  assert.equal(baseline.suggestedProvider,null);
  await fs.writeFile(path.join(workspace,'Game.uproject'),'{}');
  assert.equal((await api.read({workspace})).suggestedProvider,'unreal','detection only suggests');
  assert.equal((await api.read({workspace})).policy.symbols.enabled,false,'suggestion must not enable anything');
  const withSymbols={...replacement.policy,symbols:{enabled:true,provider:'unreal',sourceDirs:['Source','./Plugins/'],callMacros:['J3_INIT_VALUE'],identMacros:[]}};
  const symbolSaved=await api.save({workspace,expectedRevision:replacement.revision,policy:withSymbols});
  assert.deepEqual(symbolSaved.policy.symbols,{enabled:true,autoUpdate:false,provider:'unreal',sourceDirs:['Source','Plugins'],callMacros:['J3_INIT_VALUE'],identMacros:[]});
  assert.equal((await api.read({workspace:other})).policy.symbols.enabled,false,'symbol policy leaked to another workspace');
  await assert.rejects(api.save({workspace,expectedRevision:symbolSaved.revision,policy:{...withSymbols,symbols:{...withSymbols.symbols,provider:'godot'}}}),error=>error.code==='gateway/bad-request');
  await assert.rejects(api.save({workspace,expectedRevision:symbolSaved.revision,policy:{...withSymbols,symbols:{...withSymbols.symbols,sourceDirs:['../escape']}}}),error=>error.code==='gateway/bad-request');
  await assert.rejects(api.save({workspace,expectedRevision:symbolSaved.revision,policy:{...withSymbols,symbols:{...withSymbols.symbols,provider:''}}}),error=>error.code==='gateway/bad-request');
  const persisted=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await persisted.load();
  assert.equal(persisted.get(workspace).policy.symbols.provider,'unreal','symbol policy must persist');
  assert.equal(persisted.get(workspace).revision,symbolSaved.revision);
  // Build/cancel/clear through the real gateway: view carries status; nothing builds by itself.
  assert.equal(symbolSaved.symbolStatus.state,'not-ready','saving settings must not start a build');
  assert.equal(symbolSaved.symbolStatus.startedAt,null);assert.equal(symbolSaved.symbolStatus.progress,null);
  await fs.mkdir(path.join(workspace,'Source'),{recursive:true});await fs.writeFile(path.join(workspace,'Source/Hero.h'),'class AHero : public AActor {};');
  const firstBuild=ctx.symbolIndex.build(workspace);
  const live=await api.symbolStatus(workspace);
  assert.equal(live.building,true);assert.ok(Number.isInteger(live.startedAt));
  assert.equal(live.progress.phase,'discover');assert.ok(live.progress.elapsedMs>=0);
  const firstResult=await firstBuild;
  const firstView=(await rpc('read',{workspace})).value.symbolStatus;
  assert.equal(firstView.startedAt,null);assert.equal(firstView.progress,null);
  assert.deepEqual(firstView.snapshot.lastPass,{ms:firstResult.stats.ms,parsed:1,unchanged:0,removed:0});
  const rpcBuild=await rpc('symbolBuild',{workspace});assert.equal(rpcBuild.ok,true,JSON.stringify(rpcBuild.error));
  assert.equal(rpcBuild.value.symbolStatus.state,'ready');assert.equal(rpcBuild.value.symbolStatus.snapshot.symbols,1);
  assert.deepEqual([rpcBuild.value.symbolStatus.snapshot.lastPass.parsed,rpcBuild.value.symbolStatus.snapshot.lastPass.unchanged,rpcBuild.value.symbolStatus.snapshot.lastPass.removed],[0,1,0]);
  assert.ok(Number.isInteger(rpcBuild.value.symbolStatus.snapshot.lastPass.ms));
  assert.ok(rpcBuild.value.symbolStatus.sizeBytes>0);
  await fs.rm(path.join(workspace,'Source/Hero.h'));
  const removedBuild=await rpc('symbolBuild',{workspace});assert.equal(removedBuild.ok,true);
  assert.equal(removedBuild.value.symbolStatus.snapshot.lastPass.removed,1);
  console.log('PASS symbol status projection: startedAt/live elapsedMs, completed lastPass ms/parsed/unchanged/removed through real gateway');
  assert.equal((await rpc('symbolBuild',{workspace:other})).ok,false,'a workspace with the index off cannot be built');
  assert.equal((await rpc('symbolBuild',{workspace},{principal:{kind:'member'},signal:new AbortController().signal})).error.code,'gateway/forbidden');
  assert.equal((await rpc('symbolCancel',{workspace})).value.symbolStatus.building,false);
  const symbolCleared=await rpc('symbolClear',{workspace});assert.equal(symbolCleared.value.symbolStatus.state,'not-ready');
  assert.equal(symbolCleared.value.indexed,rpcBuild.value.indexed,'clearing the symbol index must not touch the path index');
  const cleared=await api.clear({workspace});assert.equal(cleared.indexed,false);
  await ctx.typert.local.get('searchIndexSettings/read').result.create().parseAsync(await api.read({workspace}));
  // Strict RPC accepts optional boolean and normalizes legacy omission.
  // Reconciliation happens after persistence, without performing a first build.
  const autoBaseline=(await rpc('read',{workspace})).value;
  const autoPolicy={...autoBaseline.policy,symbols:{...autoBaseline.policy.symbols,autoUpdate:true}};
  for(const autoUpdate of ['true',1,null]){
    const bad=await rpc('save',{workspace,expectedRevision:autoBaseline.revision,policy:{...autoPolicy,symbols:{...autoPolicy.symbols,autoUpdate}}});
    assert.equal(bad.ok,false,'strict gateway must reject nonboolean autoUpdate');
    assert.equal(ctx.searchIndexPolicies.get(workspace).revision,autoBaseline.revision);
  }
  const autoOn=await rpc('save',{workspace,expectedRevision:autoBaseline.revision,policy:autoPolicy});
  assert.equal(autoOn.ok,true,JSON.stringify(autoOn.error));assert.equal(autoOn.value.policy.symbols.autoUpdate,true);
  assert.deepEqual(autoOn.value.symbolStatus.autoUpdate,{enabled:true,state:'waiting-first-build',lastCheckedAt:null,nextUpdateAt:null,lastError:null,pauseReason:null});
  const autoDisk=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await autoDisk.load();
  assert.equal(autoDisk.get(workspace).policy.symbols.autoUpdate,true);
  const legacySymbols={...autoPolicy.symbols};delete legacySymbols.autoUpdate;
  const autoOff=await rpc('save',{workspace,expectedRevision:autoOn.value.revision,policy:{...autoPolicy,symbols:legacySymbols}});
  assert.equal(autoOff.ok,true);assert.equal(autoOff.value.policy.symbols.autoUpdate,false);
  assert.equal(autoOff.value.symbolStatus.autoUpdate.state,'off');assert.equal(autoOff.value.symbolStatus.autoUpdate.enabled,false);
  console.log('PASS strict gateway auto update: optional/legacy false, true persistence, nonboolean rejection, immediate reconciliation, no first build');
  // Exercise the actual ClientRemoteService, not a fake namespace: plain
  // typert.remotes.register cannot create a remote service; $mount must do it.
  client=new Context();await client.plugin(Typert);
  client.provide('connection',{interactions:'none',rpc:{open(){},call:async(_prefix,endpoint,payload,signal)=>ctx.typertGateway.invokeRpc(endpoint,JSON.parse(JSON.stringify(payload)),signal,peer)}});
  const ClientGateway=await import('@deepseek-ai/dsh-api-gateway/client');await client.plugin(ClientGateway);
  const localeDictionaries={};client.provide('locale',{bind:ns=>key=>localeDictionaries[ns]?.zh?.[key]??key,
    register:(ns,dictionaries)=>{localeDictionaries[ns]=dictionaries;return ()=>{};}});
  const pages=[];client.provide('slots',{inject:(_name,callback)=>callback(),register:(options,component)=>{pages.push({options,component});return ()=>{};}});
  const {z}=await import('zod');
  let clientExports;
  const sandbox={window:{__ModuleLoader__:{load:registration=>{clientExports=registration.factory(specifier=>{
    if(specifier==='zod')return {z};if(specifier==='react')return {createElement(){}};throw new Error('unexpected client require '+specifier);});}}},
    AbortController,setInterval,clearInterval,setTimeout,clearTimeout,console};
  vm.runInNewContext(await fs.readFile(path.join(packageRoot,'lib/client.js'),'utf8'),sandbox);
  await client.plugin(clientExports);
  assert.ok(client.get('remote.searchIndexSettings'),'actual Client Remote namespace was not mounted');
  assert.equal(pages.length,2);assert.equal(pages[0].options.name,'settings.section');assert.equal(pages[0].options.id,'search-index');
  assert.equal(pages[1].options.name,'conversation.view');assert.equal(pages[1].options.id,'search-index');
  assert.ok(client.get('remote.searchIndexAnalytics'),'actual Analytics Client Remote namespace was not mounted');
  const statsReply=await client.get('remote.searchIndexAnalytics').read({sessionId:'settings-fixture',limit:200},new AbortController().signal);
  assert.equal(statsReply.ok,true,'client-to-gateway statistics read failed');
  assert.equal(statsReply.value.sessionId,'settings-fixture');
  assert.equal(statsReply.value.retainedRecords,0);
  const memberReply=await ctx.typertGateway.invokeRpc('searchIndexAnalytics/read',{args:{request:{sessionId:'settings-fixture'}}},new AbortController().signal,{principal:{kind:'member'},signal:new AbortController().signal});
  assert.equal(memberReply.error.code,'gateway/forbidden');
  // Registration and root-level namespace reads do not prove the captured
  // Cordis context may read every service in the conversation inject factory.
  // Exercise the exact native renderer seam before constructing the page.
  const sessionProps=pages[1].options.inject();
  assert.equal(typeof sessionProps.analyticsRemote?.read,'function');
  assert.equal(typeof sessionProps.settingsRemote?.read,'function');
  assert.equal(typeof sessionProps.settingsRemote?.addRoot,'function');
  const injectedStats=await sessionProps.analyticsRemote.read({sessionId:'settings-fixture',limit:200},new AbortController().signal);
  assert.equal(injectedStats.ok,true,'conversation injected analytics namespace must read through real gateway');
  assert.equal(clientExports.validSessionView(injectedStats.value,'settings-fixture'),true,'real empty session with optional analytics fields must validate');
  assert.equal(injectedStats.value.retainedRecords,0);
  assert.equal((await sessionProps.settingsRemote.read({workspace})).ok,true,'conversation injected settings namespace must read through real gateway');
  const sessionController=new clientExports.SessionSearchController(sessionProps.analyticsRemote,{sessionId:'settings-fixture',settingsRemote:sessionProps.settingsRemote,pollMs:0});
  controllers.push(sessionController);
  let stopSessionWait;let sessionTimeout;
  try{
    const loaded=new Promise((resolve,reject)=>{
      sessionTimeout=setTimeout(()=>reject(new Error('conversation controller initial load did not settle')),5000);
      stopSessionWait=sessionController.subscribe(()=>{if(!sessionController.state.busy)resolve();});
    });
    sessionController.activate();await loaded;
    assert.equal(sessionController.state.error,null,'initial conversation controller fetch must not produce a validation or RPC error');
    assert.equal(sessionController.state.view?.sessionId,'settings-fixture');
    assert.equal(sessionController.state.view?.retainedRecords,0);
    assert.equal(clientExports.validSessionView(sessionController.state.view,'settings-fixture'),true);
  }finally{clearTimeout(sessionTimeout);stopSessionWait?.();sessionController.dispose();}
  console.log('PASS actual conversation props: Cordis declared analytics/settings dependencies, both real namespace reads, initial controller fetch and optional-field validation');
  const controller=pages[0].options.inject().controller;controllers.push(controller);
  await controller.refresh();assert.ok(controller.getSnapshot().view,'client-to-gateway read failed');
  controller.edit('ttlSeconds','15');assert.equal(await controller.save(),true,'client save failed');
  assert.equal((await api.read({workspace})).policy.ttlMs,15000);
  controller.edit('ttlSeconds','unfinished');
  assert.equal(await controller.edit('symbolsEnabled',false),true,'source toggle must autosave through real gateway');
  assert.equal((await api.read({workspace})).policy.symbols.enabled,false);
  assert.equal((await api.read({workspace})).policy.ttlMs,15000,'source autosave must not submit unfinished path draft');
  assert.equal(await controller.edit('symbolsEnabled',true),true);
  assert.equal(controller.state.view.symbolStatus.state,'not-ready','autosave never builds');
  controller.edit('symbolsDirs','Source');
  assert.equal(await controller.saveSymbols(),true,'source text flush failed');
  const sourceReload=await api.read({workspace});
  assert.deepEqual(sourceReload.policy.symbols.sourceDirs,['Source']);
  assert.equal(controller.state.draft.ttlSeconds,'unfinished');
  const persistedAfterClient=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await persistedAfterClient.load();
  assert.deepEqual(persistedAfterClient.get(workspace).policy.symbols.sourceDirs,['Source']);
  assert.equal(persistedAfterClient.get(workspace).policy.symbols.enabled,true);
  controller.edit('ttlSeconds','15');
  console.log('PASS actual client source autosave: toggle/text, disk persistence, no build, untouched path draft through real Typert gateway');
  console.log('PASS actual client namespace: $mount, settings.section registration, client controller read/save through real Typert gateway');
  console.log('PASS settings API: save/read/rebuild/clear, optimistic revision, persisted policy, workspace isolation, owner restriction, codecs and Remote markers');
}finally{for(const controller of controllers)controller.dispose();await client?.fiber.dispose();await ctx?.fiber.dispose();hooks.deregister();if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;await fs.rm(home,{recursive:true,force:true});}
