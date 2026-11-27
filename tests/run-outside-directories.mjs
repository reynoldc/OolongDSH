// Real Cordis/Typert backend only. No server, Desktop GUI, installation, or rebuild.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd(),packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
assert.ok(runtime,'The actual runtime dependency root is required');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-outside-backend-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier==='zod')return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx,legacy;
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {default:Typert}=await import('@deepseek-ai/dsh-typert-registry');
  const {default:Subprocess}=await import('@deepseek-ai/dsh-subprocess-local');
  const {TypertGatewayService}=await import('@deepseek-ai/dsh-api-gateway');
  const {remoteMethods}=await import('@deepseek-ai/dsh-typert-protocol');
  const load=file=>import(pathToFileURL(path.join(packageRoot,'lib',file)).href);
  const policies=await load('policies.js'),{default:Index}=await load('service.js'),{default:Api}=await load('settings-api.js'),{default:AnalyticsApi}=await load('analytics-api.js');
  const {AnalyticsStore,makeRecord}=await load('analytics-core.js'),{normalizeRoot,rootKey}=await load('root-policy.js');
  const workspace=path.join(home,'workspace'),other=path.join(home,'other-workspace'),engine=path.join(home,'engine'),outside=path.join(home,'outside'),extra=path.join(home,'extra'),raceA=path.join(home,'race-a'),raceB=path.join(home,'race-b');
  for(const directory of [workspace,other,engine,outside,extra,raceA,raceB,path.join(outside,'Child'),path.join(workspace,'Saved','Nested'),path.join(home,'Saved','External'),path.join(workspace,'Source')])await fs.mkdir(directory,{recursive:true});
  const file=path.join(home,'not-directory');await fs.writeFile(file,'fixture','utf8');
  ctx=new Context();ctx.provide('profileContext',{cwd:workspace});
  await ctx.plugin(Subprocess);await ctx.plugin(Typert);await ctx.plugin(policies);await ctx.plugin(Index,{extraRoots:[engine],excludes:['Saved','.git'],ttlMs:12345});await ctx.plugin(Api);
  const store=new AnalyticsStore(path.join(home,'analytics.json'),{},()=>2000);
  ctx.provide('searchIndexAnalyticsStore',{read:(sessionId,limit)=>store.read(sessionId,limit)});await ctx.plugin(AnalyticsApi);
  ctx.provide('remoteAccess',{decide:()=>({kind:'allow'})});await ctx.plugin(TypertGatewayService,{});
  const owner={principal:{kind:'owner'},signal:new AbortController().signal};
  const member={principal:{kind:'member'},signal:new AbortController().signal};
  const rpc=(method,request,peer=owner)=>ctx.typertGateway.invokeRpc(method,{args:{request}},new AbortController().signal,peer);
  const api=ctx.extend({invocation:{peer:owner}}).get('searchIndexSettings');
  const forbidden=error=>error.code==='gateway/forbidden';
  const code=value=>error=>error.code===value;
  const markers=remoteMethods(api).map(method=>method.method);assert.ok(markers.includes('addRoot'));
  const descriptor=ctx.typert.local.get('searchIndexSettings/addRoot');assert.ok(descriptor);
  const codec=descriptor.parameters[0].codec.create();
  for(const invalid of [{workspace,path:outside},{workspace:'relative',path:outside,expectedRevision:0},{workspace,path:'relative',expectedRevision:0},{workspace,path:outside,expectedRevision:-1},{workspace,path:outside,expectedRevision:0.5},{workspace,path:outside,expectedRevision:0,unknown:true}])assert.equal(codec.safeParse(invalid).success,false);
  await assert.rejects(ctx.searchIndexSettings.addRoot({workspace,path:outside,expectedRevision:0}),forbidden);
  assert.equal((await rpc('searchIndexSettings/addRoot',{workspace,path:outside,expectedRevision:0},member)).error.code,'gateway/forbidden');
  // The installed gateway rejects a Peer without its required principal before
  // reaching the service (gateway/internal in this runtime); direct service
  // invocation above separately proves the new method's forbidden guard.
  assert.equal((await rpc('searchIndexSettings/addRoot',{workspace,path:outside,expectedRevision:0},{signal:new AbortController().signal})).ok,false);
  assert.equal((await rpc('searchIndexSettings/addRoot',{workspace,path:'relative',expectedRevision:0})).error.code,'gateway/input-invalid');
  await assert.rejects(api.addRoot({workspace,path:'relative',expectedRevision:0}),code('gateway/bad-request'));
  console.log('PASS strict addRoot descriptor, owner/member/missing principal and malformed inputs through actual gateway');

  let counter=0;
  function addRecord(scope=workspace,directory=outside){
    store.add(makeRecord({name:'glob',callId:'call-'+(++counter),arguments:{path:directory,pattern:'*.h'},agent:{session:{id:'retained'}}},{isError:false},{workspace:scope,roots:[scope,engine],excludes:['Saved'],durationMs:7,at:1000},{source:'scan',reason:'outside-roots',total:0}));
  }
  for(let i=0;i<220;i++)addRecord();addRecord(other,outside);
  const history=JSON.stringify(store.document());
  const stats=async()=>{const result=await rpc('searchIndexAnalytics/read',{sessionId:'retained',limit:1});assert.equal(result.ok,true,JSON.stringify(result));return result.value;};
  // Any attempt to stat/build/read a snapshot while enriching this read fails.
  const methods=['stat','ensure','query','rebuild','rebuildNow'];
  const originalMethods=new Map(methods.map(name=>[name,ctx.searchIndex[name]]));
  for(const name of methods)ctx.searchIndex[name]=()=>assert.fail('Unexpected index I/O: '+name);
  const originalStat=fs.stat;
  fs.stat=()=>assert.fail('Analytics read must not stat any target');syncBuiltinESMExports();
  let first;
  try{first=await stats();}finally{fs.stat=originalStat;syncBuiltinESMExports();}
  assert.equal(first.records.length,1);assert.equal(first.outsideDirectories.length,2);assert.equal(first.outsideDirectories[0].calls,220);
  assert.deepEqual(first.outsideDirectories[0],{workspace:normalizeRoot(workspace),path:normalizeRoot(outside),calls:220,durationMs:1540,timedCalls:220,lastAt:1000,revision:0,status:'available'});
  assert.equal(first.outsideDirectoriesTruncated,false);
  const addReply=await rpc('searchIndexSettings/addRoot',{workspace,path:outside,expectedRevision:0});assert.equal(addReply.ok,true,JSON.stringify(addReply));
  assert.deepEqual(addReply.value,{workspace:normalizeRoot(workspace),path:normalizeRoot(outside),added:true,revision:1,building:false});
  assert.equal(ctx.searchIndex.states.get(rootKey(workspace)).dirty,true);
  assert.equal(ctx.searchIndex.states.get(rootKey(workspace)).building,undefined);
  const effective=ctx.searchIndexPolicies.get(workspace).policy;
  assert.deepEqual(effective,{extraRoots:[normalizeRoot(engine),normalizeRoot(outside)],excludes:['Saved','.git'],ttlMs:12345});
  assert.deepEqual(ctx.searchIndex.policyFor(other).extraRoots,[normalizeRoot(engine)],'workspace defaults must stay isolated');
  const after=await stats();assert.equal(after.outsideDirectories[0].status,'covered');assert.equal(after.outsideDirectories[0].revision,1);
  assert.equal(after.outsideDirectories[1].status,'available');assert.equal(after.outsideDirectories[1].revision,0);
  assert.equal(JSON.stringify(store.document()),history,'current status must never rewrite historical record coverage');
  assert.equal(after.records[0].coverage[0].kind,'outside-roots');
  const disk=await fs.readFile(ctx.searchIndexPolicies.file,'utf8');
  assert.equal(path.dirname(ctx.searchIndexPolicies.file),path.join(home,'storages','search-index'));
  const child=await api.addRoot({workspace,path:path.join(outside,'Child'),expectedRevision:1});assert.equal(child.added,false);assert.equal(child.revision,1);
  const duplicate=await api.addRoot({workspace:workspace+path.sep,path:outside+path.sep,expectedRevision:1});assert.equal(duplicate.added,false);
  if(process.platform==='win32')assert.equal((await api.addRoot({workspace:workspace.toUpperCase(),path:outside.toUpperCase(),expectedRevision:1})).added,false);
  assert.equal(await fs.readFile(ctx.searchIndexPolicies.file,'utf8'),disk,'covered paths cannot rewrite any settings');
  await assert.rejects(api.addRoot({workspace,path:outside,expectedRevision:0}),code('index-settings/conflict'),'even covered paths conservatively reject stale revisions');
  for(const [name,method] of originalMethods)ctx.searchIndex[name]=method;
  console.log('PASS retained-window ranking, workspace isolation, dynamic revision/status, no read I/O/build, atomic default-policy append and covered idempotency');

  const symbols={enabled:true,autoUpdate:true,provider:'unreal',sourceDirs:['Source'],callMacros:['J3_INIT_VALUE'],identMacros:['TEST_API']};
  await ctx.searchIndexPolicies.update(workspace,{...effective,symbols},1);
  const symbolSentinel={state:'ready',revision:6};ctx.provide('symbolIndex',{sentinel:symbolSentinel,status:()=>assert.fail('addRoot cannot read symbols'),build:()=>assert.fail('addRoot cannot build symbols')});
  const withSymbols=await api.addRoot({workspace,path:extra,expectedRevision:2});assert.equal(withSymbols.revision,3);
  assert.deepEqual(ctx.searchIndexPolicies.get(workspace).policy.symbols,symbols);assert.deepEqual(symbolSentinel,{state:'ready',revision:6});
  assert.deepEqual(ctx.searchIndexPolicies.get(workspace).policy.extraRoots,[normalizeRoot(engine),normalizeRoot(outside),normalizeRoot(extra)]);
  const reopened=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await reopened.load();assert.deepEqual(reopened.get(workspace),ctx.searchIndexPolicies.get(workspace));
  const buildingState=ctx.searchIndex.state(workspace);buildingState.building=Promise.resolve();
  try{assert.equal((await api.addRoot({workspace,path:outside,expectedRevision:3})).building,true);}finally{delete buildingState.building;}
  const races=await Promise.allSettled([api.addRoot({workspace,path:raceA,expectedRevision:3}),api.addRoot({workspace,path:raceB,expectedRevision:3})]);
  assert.equal(races.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(races.find(result=>result.status==='rejected').reason.code,'index-settings/conflict');
  assert.equal(ctx.searchIndexPolicies.get(workspace).revision,4);
  assert.equal(ctx.searchIndexPolicies.get(workspace).policy.extraRoots.length,4);
  assert.deepEqual(ctx.searchIndexPolicies.get(workspace).policy.symbols,symbols);
  console.log('PASS persisted ttl/excludes/symbols/existing roots, building projection, path-only invalidation and revision race without retry');

  const revision=4;
  for(const [request,expected] of [[{workspace:path.join(home,'missing'),path:outside},'not-found'],[{workspace:file,path:outside},'not-directory'],[{workspace,path:path.join(home,'missing')},'not-found'],[{workspace,path:file},'not-directory'],[{workspace,path:path.join(file,'child')},process.platform==='win32'?'not-found':'not-directory']])await assert.rejects(api.addRoot({...request,expectedRevision:revision}),code('index-settings/'+expected));
  for(const cause of ['EACCES','EPERM','EIO','ENOTDIR']){
    fs.stat=async target=>{if(rootKey(target)===rootKey(extra))throw Object.assign(new Error('injected '+cause),{code:cause});return originalStat(target);};syncBuiltinESMExports();
    try{await assert.rejects(api.addRoot({workspace,path:extra,expectedRevision:revision}),code('index-settings/'+(cause==='EIO'?'stat-failed':cause==='ENOTDIR'?'not-directory':'permission-denied')));}finally{fs.stat=originalStat;syncBuiltinESMExports();}
  }
  await assert.rejects(api.addRoot({workspace,path:path.parse(workspace).root,expectedRevision:revision}),code('index-settings/broad-root'));
  await assert.rejects(api.addRoot({workspace,path:path.join(workspace,'Saved','Nested'),expectedRevision:revision}),code('index-settings/excluded'));
  await assert.rejects(api.addRoot({workspace,path:path.join(home,'Saved','External'),expectedRevision:revision}),code('index-settings/excluded'));
  const current=ctx.searchIndexPolicies.get(workspace);
  await ctx.searchIndexPolicies.update(workspace,{...current.policy,extraRoots:[...current.policy.extraRoots,normalizeRoot(path.join(workspace,'Saved','Nested'))]},revision);
  await assert.rejects(api.addRoot({workspace,path:path.join(workspace,'Saved','Nested'),expectedRevision:5}),code('index-settings/excluded'),'already configured nested roots cannot bypass pruning');
  const row=store.read('retained').outsideDirectories[0];
  await ctx.searchIndexPolicies.update(workspace,{...current.policy,excludes:[...current.policy.excludes,'outside']},5);
  assert.equal((await stats()).outsideDirectories.find(item=>item.workspace===row.workspace).status,'excluded');
  // A legacy policy may redundantly list its workspace as an extra root. The
  // API must use effective policy slots, not deduplicated rootsFor().slice(1),
  // so it agrees with addRoot's policy capacity guard.
  const roots=[normalizeRoot(workspace),...Array.from({length:31},(_,i)=>normalizeRoot(path.join(home,'limit-'+i)))];
  await ctx.searchIndexPolicies.update(workspace,{...current.policy,extraRoots:roots},6);
  assert.equal((await stats()).outsideDirectories.find(item=>item.workspace===row.workspace).status,'root-limit');
  await assert.rejects(api.addRoot({workspace,path:outside,expectedRevision:7}),code('index-settings/root-limit'));
  assert.equal(ctx.searchIndexPolicies.get(workspace).revision,7);
  const persisted=await fs.readFile(ctx.searchIndexPolicies.file,'utf8');
  const originalUpdate=ctx.searchIndexPolicies.update;
  ctx.searchIndexPolicies.update=async()=>{throw Object.assign(new Error('disk denied'),{code:'EACCES'});};
  await originalUpdate.call(ctx.searchIndexPolicies,workspace,{...current.policy,extraRoots:[]},7);
  try{await assert.rejects(api.addRoot({workspace,path:outside,expectedRevision:8}),code('index-settings/save-failed'));}finally{ctx.searchIndexPolicies.update=originalUpdate;}
  assert.equal(ctx.searchIndexPolicies.get(workspace).revision,8);
  assert.notEqual(await fs.readFile(ctx.searchIndexPolicies.file,'utf8'),persisted);
  const emptyReply=await rpc('searchIndexAnalytics/read',{sessionId:'empty'});assert.deepEqual(emptyReply.value.outsideDirectories,[]);assert.equal(emptyReply.value.outsideDirectoriesTruncated,false);
  console.log('PASS explicit missing/non-directory/permission/I/O/save errors, excluded ancestors/nested roots, broad roots and 32-extra-root limit');

  legacy=new Context();await legacy.plugin(Typert);
  const legacyView={version:1,sessionId:'legacy',retainedRecords:500,records:[],summary:{}};
  legacy.provide('searchIndexAnalyticsStore',{read:()=>legacyView});await legacy.plugin(AnalyticsApi);
  const legacyApi=legacy.extend({invocation:{peer:owner}}).get('searchIndexAnalytics');
  assert.deepEqual(await legacyApi.read({sessionId:'legacy'}),legacyView,'old fixtures cannot be made to depend on new services or paginated ranking');
  legacy.searchIndexAnalyticsStore.read=()=>({...legacyView,outsideDirectories:[]});
  assert.deepEqual(await legacyApi.read({sessionId:'legacy'}),legacyView,'half-present optional fields are not published');
  await assert.rejects(legacy.searchIndexAnalytics.read({sessionId:'legacy'}),forbidden);
  console.log('PASS optional paired fields and legacy injected-store compatibility');
  console.log('OUTSIDE_BACKEND_PASS actual Cordis/Typert addRoot and retained-window analytics');
}finally{
  await legacy?.fiber.dispose();await ctx?.fiber.dispose();hooks.deregister();
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
  assert.equal(path.dirname(home),path.resolve(os.tmpdir()));assert.ok(path.basename(home).startsWith('oolong-outside-backend-'));await fs.rm(home,{recursive:true,force:true});
}
