// Real desktop ToolRuntime + Typert gateway. Isolated temp metadata and scans;
// no installed file changes, no HTTP server, no historical Session log replay.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd(),packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-analytics-runtime-'));const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier==='zod')return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx;
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {ToolRuntime,defineTool}=await import('@deepseek-ai/dsh-tools');
  const load=file=>import(pathToFileURL(path.join(packageRoot,'lib',file)).href);
  const {default:Index}=await load('service.js'),policies=await load('policies.js'),{default:Analytics}=await load('analytics.js'),{default:Api}=await load('analytics-api.js');
  const {applyGlobTool}=await load('glob.js'),{applyGrepTool}=await load('grep.js'),{markSearch}=await load('analytics-evidence.js'),{AnalyticsStore}=await load('analytics-core.js');
  const {default:Subprocess}=await import('@deepseek-ai/dsh-subprocess-local');const {default:Typert}=await import('@deepseek-ai/dsh-typert-registry');const {TypertGatewayService}=await import('@deepseek-ai/dsh-api-gateway');
  const workspace=path.join(home,'workspace'),engine=path.join(home,'engine'),outside=path.join(home,'outside'),second=path.join(home,'second');
  for(const [directory,files] of [[workspace,['Source/A.h','Source/B.cpp','Saved/hidden.h']],[engine,['Engine.h']],[outside,['Other.h']],[second,['Second.h']]]){
    for(const file of files){const target=path.join(directory,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,'needle\n');}
  }
  ctx=new Context();ctx.provide('systemPrompt',{section(){},getSectionOrder:()=>1,tools(){}});
  ctx.provide('workingDirectory',{get:session=>session.cwd,ensure:async agent=>agent.session.cwd});
  await ctx.plugin(ToolRuntime);await ctx.plugin(Subprocess);await ctx.plugin(policies);await ctx.plugin(Index,{extraRoots:[engine],ttlMs:100000,excludes:['Saved']});
  await ctx.plugin(Analytics);await ctx.plugin(Typert);await ctx.plugin(Api);
  ctx.provide('remoteAccess',{decide:()=>({kind:'allow'})});await ctx.plugin(TypertGatewayService,{});
  const caps={maxResults:100,maxMatches:250,maxLineBytes:2000,excludes:['Saved'],binaryExtensions:[],timeoutMs:30000,graceMs:3000,rawOutputMaxBytes:1024*1024};
  let disposeCustomGlob;
  const registerTool=ctx.tools.register.bind(ctx.tools);
  ctx.tools.register=definition=>{const dispose=registerTool(definition);if(definition.name==='glob')disposeCustomGlob=dispose;return dispose;};
  await applyGlobTool(ctx,caps);await applyGrepTool(ctx,caps);ctx.tools.register=registerTool;
  const agent=(id,cwd)=>({id,session:{id,cwd,header:{id,cwd}},ctx});
  const one=agent('one',workspace),two=agent('two',second);
  const calls=new Map();let counter=0;
  async function invoke(name,args,owner=one,signal=new AbortController().signal){const callId='call-'+(++counter);const result=await ctx.tools.execute({name,arguments:args,callId,agent:owner,signal});calls.set(callId,{name,args,result});return {callId,result};}
  const ownerPeer={principal:{kind:'owner'},signal:new AbortController().signal};
  const rpc=(request,peer=ownerPeer,signal=new AbortController().signal)=>ctx.typertGateway.invokeRpc('searchIndexAnalytics/read',{args:{request}},signal,peer);
  async function read(id='one'){const result=await rpc({sessionId:id});assert.equal(result.ok,true,JSON.stringify(result));return result.data??result.value;}
  const cold=await read('old-session');assert.equal(cold.retainedRecords,0);assert.ok(cold.collectionStartedAt,'old sessions are not presented as historically empty');
  const indexed=await invoke('glob',{pattern:'*.h'});assert.equal(indexed.result.isError,false);
  const zero=await invoke('glob',{pattern:'never-found-*.h'});assert.equal(zero.result.isError,false);
  const forced=await invoke('glob',{pattern:'*.h',source:'scan'});assert.equal(forced.result.isError,false);
  const external=await invoke('glob',{pattern:'*.h',path:outside});assert.equal(external.result.isError,false);
  const excluded=await invoke('glob',{pattern:'*.h',path:path.join(workspace,'Saved')});assert.equal(excluded.result.isError,false);
  const file=await invoke('glob',{pattern:'*.h',path:path.join(workspace,'Source','A.h')});assert.equal(file.result.isError,false);
  const unsupported=await invoke('glob',{pattern:'{A,{B,C}}.h'});assert.equal(unsupported.result.isError,false);
  const grep=await invoke('grep',{pattern:'needle',path:'Source'});assert.equal(grep.result.isError,false);
  const grepFile=await invoke('grep',{pattern:'needle',path:'Source/A.h'});assert.equal(grepFile.result.isError,false);
  const invalid=await invoke('glob',{pattern:'[abc.h'});assert.equal(invalid.result.isError,true);
  const abort=new AbortController();abort.abort();const cancelled=await invoke('glob',{pattern:'*.h'},one,abort.signal);assert.equal(cancelled.result.isError,true);
  const afterBody=new AbortController();
  const stopAfterBody=ctx.on('tools/execute',async(exec,next)=>{const result=await next();if(exec.arguments.pattern==='cancel-after-body-*.h')afterBody.abort();return result;});
  const startedCancelled=await invoke('glob',{pattern:'cancel-after-body-*.h'},one,afterBody.signal);stopAfterBody();assert.equal(startedCancelled.result.error.info.code,'ABORTED');
  // Real runtime receives structured data in tools/result, not model prose.
  // Register small access bodies to prove persistence excludes file contents.
  for(const name of ['read','edit','write','log_evidence'])ctx.tools.register(defineTool({name,description:'fixture '+name,parameters:{file_path:{type:'string',required:true},new_string:{type:'string'}},output:{schema:{type:'string'},render:value=>value},execute:()=> 'PRIVATE FILE CONTENT'}));
  const opened=await invoke('read',{file_path:'Source/A.h'});await invoke('edit',{file_path:'Saved/log.txt',new_string:'SECRET REPLACEMENT'});await invoke('write',{file_path:path.join(outside,'write.txt'),new_string:'SECRET WRITTEN'});await invoke('log_evidence',{file_path:'Saved/log.txt'});
  const parallel=await Promise.all([invoke('glob',{pattern:'*.h'},one),invoke('glob',{pattern:'*.h'},two)]);assert.ok(parallel.every(value=>!value.result.isError));
  // Official glob registration deliberately returns fake source prose/value:
  // this must still remain unknown because it has no branch evidence.
  disposeCustomGlob();
  const officialPackage=await import('@deepseek-ai/dsh-tool-fs-search');let disposeRealOfficial;
  ctx.tools.register=definition=>{const dispose=registerTool(definition);if(definition.name==='glob')disposeRealOfficial=dispose;return dispose;};
  officialPackage.applyGlobTool(ctx,{...caps,stderrMaxBytes:65536,maxMetaBytes:65536});ctx.tools.register=registerTool;
  const realOfficial=await invoke('glob',{pattern:'*.h'});assert.equal(realOfficial.result.isError,false);disposeRealOfficial();
  const disposeOfficial=ctx.tools.register(defineTool({name:'glob',description:'official fixture glob',parameters:{pattern:{type:'string',required:true}},output:{schema:{type:'object',properties:{source:{type:'string'},total:{type:'number'}},additionalProperties:false},render:()=> 'index hit'},execute:()=>({source:'index',total:2})}));
  const official=await invoke('glob',{pattern:'*.h'});disposeOfficial();assert.equal(official.result.isError,false);
  // Repeat observer delivery is safe, even though exec is frozen by runtime.
  let last;const disposeObserver=ctx.on('tools/result',(exec,result)=>{last={exec,result};});await invoke('read',{file_path:'Source/B.cpp'});disposeObserver();
  const beforeRepeat=(await read()).retainedRecords;await ctx.searchIndexAnalyticsStore.record(last.exec,last.result);assert.equal((await read()).retainedRecords,beforeRepeat);
  const first=await read();const row=id=>first.records.find(record=>record.callId===id);
  assert.equal(row(indexed.callId).source,'index');assert.equal(row(zero.callId).source,'index');assert.equal(row(zero.callId).total,0);
  // Real service timing split: both halves are measured on a successful index
  // glob, and no other branch borrows them.
  for(const call of [indexed,zero]){const timing=row(call.callId);
    assert.ok(Number.isFinite(timing.indexWaitMs)&&timing.indexWaitMs>=0);assert.ok(Number.isFinite(timing.indexMatchMs)&&timing.indexMatchMs>=0);
    assert.equal(typeof timing.indexRebuilt,'boolean');}
  assert.equal(row(indexed.callId).indexRebuilt,true,'the first indexed glob builds the snapshot');
  assert.equal(row(zero.callId).indexRebuilt,false,'a warm snapshot is not reported as a rebuild');
  for(const call of [forced,external,excluded,file,grep,grepFile,opened,realOfficial,official,invalid,cancelled])
    assert.equal(row(call.callId).indexWaitMs,undefined,`${call.callId} must not report index timing`);
  assert.ok(first.summary.indexTimedCalls>=2);assert.ok(first.summary.indexMatchMs>=0);
  assert.equal(first.summary.indexRebuiltCalls>=1,true);assert.ok(first.summary.indexMatchMaxMs>=0);
  assert.equal(row(forced.callId).reason,'forced-scan');assert.equal(row(external.callId).coverage[0].kind,'outside-roots');assert.equal(row(excluded.callId).coverage[0].kind,'excluded-directory');
  assert.equal(row(file.callId).reason,'file-scope');assert.deepEqual(row(file.callId).directories,[path.join(workspace,'Source').replaceAll('\\','/')]);assert.equal(row(file.callId).source,'scan');
  assert.equal(row(unsupported.callId).reason,'unsupported-pattern');assert.equal(row(grep.callId).source,'live');assert.equal(row(invalid.callId).status,'error');assert.equal(row(cancelled.callId).status,'cancelled');assert.equal(row(cancelled.callId).durationMs,null);
  assert.deepEqual(row(grepFile.callId).directories,[path.join(workspace,'Source').replaceAll('\\','/')]);assert.equal(row(grepFile.callId).reason,'content-search');
  assert.equal(row(realOfficial.callId).source,'unknown');assert.equal(row(realOfficial.callId).total,null);assert.equal(row(official.callId).source,'unknown');assert.equal(row(official.callId).total,null);assert.equal(row(opened.callId).source,'live');
  assert.equal(row(startedCancelled.callId).status,'cancelled');assert.equal(row(startedCancelled.callId).total,null);assert.equal(row(startedCancelled.callId).source,'index');assert.ok(row(startedCancelled.callId).durationMs>=0);
  assert.equal(first.outsideDirectoriesTruncated,false);assert.equal(first.outsideDirectories.length,1,'only successful outside-roots fallback glob contributes');
  assert.deepEqual(first.outsideDirectories[0],{workspace:workspace.replaceAll('\\','/'),path:outside.replaceAll('\\','/'),calls:1,durationMs:row(external.callId).durationMs,timedCalls:1,lastAt:row(external.callId).at,revision:0,status:'available'});
  assert.ok(first.summary.indexCalls>=2);assert.ok(first.summary.zeroResultCalls>=1);assert.equal(first.summary.unknownCalls>=1,true);
  assert.equal((await read('two')).retainedRecords,1);assert.ok(first.records.every(record=>record.sessionId==='one'));
  assert.ok(first.records.filter(record=>record.durationMs!==null).every(record=>Number.isFinite(record.durationMs)&&record.durationMs>=0));
  assert.equal((await rpc({sessionId:'one'}, {principal:{kind:'member'},signal:new AbortController().signal})).error.code,'gateway/forbidden');
  await assert.rejects(ctx.searchIndexAnalytics.read({sessionId:'one'}),error=>error.code==='gateway/forbidden','principal-free direct call must not leak');
  assert.equal((await rpc({sessionId:'../escape'})).ok,false);assert.equal((await rpc({sessionId:'one',limit:201})).ok,false);assert.equal((await rpc({sessionId:'one',unexpected:true})).ok,false);
  const limited=await rpc({sessionId:'one',limit:2});assert.equal((limited.data??limited.value).records.length,2);assert.equal((limited.data??limited.value).summary.accessCalls,first.summary.accessCalls);
  await ctx.searchIndexAnalyticsStore.store.save();const text=await fs.readFile(ctx.searchIndexAnalyticsStore.store.file,'utf8');assert.ok(!text.includes('PRIVATE FILE CONTENT'));assert.ok(!text.includes('SECRET'));
  const persisted=new AnalyticsStore(ctx.searchIndexAnalyticsStore.store.file);await persisted.load();assert.equal(persisted.read('one').retainedRecords,first.retainedRecords);
  console.log('ANALYTICS_RUNTIME_PASS actual ToolRuntime evidence: index/zero/forced/external/excluded/file/unsupported, grep live, official unknown, errors/cancellation, parallel session isolation, monotonic duration, owner gateway and bounded persisted metadata');
}finally{await ctx?.fiber.dispose();hooks.deregister();if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;assert.equal(path.dirname(home),path.resolve(os.tmpdir()));assert.ok(path.basename(home).startsWith('oolong-analytics-runtime-'));await fs.rm(home,{recursive:true,force:true});}
