// Run under Desktop Electron Node. All files/caches are under a temporary home.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
const runtime=process.argv[2];
const repo=process.cwd();
const packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-index-stage2-'));
const oldHome=process.env.DSH_HOME;
process.env.DSH_HOME=home;
const url=relative=>pathToFileURL(path.join(runtime,'node_modules',relative)).href;
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('@deepseek-ai/'))return next(specifier,{...context,parentURL:url('@deepseek-ai/dsh/package.json')});
  return next(specifier,context);
}});
let root;
let pass=0;
async function check(name,fn){await fn();pass++;console.log('PASS',name);}
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const Service=(await import(pathToFileURL(path.join(packageRoot,'lib/service.js')).href)).default;
  const store=await import(pathToFileURL(path.join(packageRoot,'lib/store.js')).href);
  const {applyGlobTool}=await import(pathToFileURL(path.join(packageRoot,'lib/glob.js')).href);
  const {applyGrepTool}=await import(pathToFileURL(path.join(packageRoot,'lib/grep.js')).href);
  const {SubprocessLocal}=await import('@deepseek-ai/dsh-subprocess-local');
  // Use the real Cordis service and real managed subprocess; only tool/prompt
  // registries and session workdir identity are fixture adapters.
  const subprocessModule=await import('@deepseek-ai/dsh-subprocess-local');
  root=new Context();
  const workspace=path.join(home,'fixture-project');
  const engine=path.join(home,'fixture-engine');
  for(const file of ['Source/A.h','Source/B.cpp','Binaries/generated.h','Binaries/Saved/deep.h','Content/a.uasset','Content/b.umap']){
    const target=path.join(workspace,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,'needle '+file+'\n');
  }
  await fs.mkdir(path.join(engine,'Build'),{recursive:true});await fs.writeFile(path.join(engine,'Build/Build.version'),'needle\n');
  const saved=[];
  root.provide('systemPrompt',{section(){},getSectionOrder:()=>1,tools(){}});
  const {ToolRuntime}=await import('@deepseek-ai/dsh-tools');
  await root.plugin(ToolRuntime);
  // DSH 0.2.2-rc.5 moved execution behind a selected executor; the runtime alone
  // refuses to dispatch tools. Mount the shipped native executor.
  await root.plugin(await import('@deepseek-ai/dsh-tool-executor-native'));
  const tools=root.tools;
  root.provide('workingDirectory',{ensure:async()=>workspace,get:()=>workspace});
  const {LocalSpillStore}=await import('@deepseek-ai/dsh-spill-local');
  await root.plugin(LocalSpillStore,{root:path.join(home,'spill'),cleanupPeriodDays:0});
  const originalSave=root.spillStore.saveText;
  root.spillStore.saveText=async function(data){const reference=await originalSave.call(this,data);saved.push({...data,reference});return reference;};
  await root.plugin(subprocessModule.default);
  const policies=await import(pathToFileURL(path.join(packageRoot,'lib/policies.js')).href);
  await root.plugin(policies);
  await root.plugin(Service,{ttlMs:100000,extraRoots:[engine],excludes:['Binaries','Saved']});
  const svc=root.searchIndex;
  assert.ok(svc&&root.subprocess,'real service dependencies missing');
  const caps={maxResults:2,maxMatches:2,maxLineBytes:10,excludes:['Binaries','Saved'],binaryExtensions:store.DEFAULT_EXCLUDE_EXTENSIONS,
    timeoutMs:180000,graceMs:3000,rawOutputMaxBytes:1024*1024};
  await applyGlobTool(root,caps);await applyGrepTool(root,caps);
  const exec={signal:new AbortController().signal,name:'glob',callId:'fixture',agent:{session:{header:{id:'fixture',cwd:workspace}}}};
  const glob=args=>tools.get('glob').execute(args,exec);
  const grep=args=>tools.get('grep').execute(args,{...exec,name:'grep'});
  await check('cold build + extra root + exclude parity',async()=>{
    const found=await glob({pattern:'**/Build.version'});assert.equal(found.total,1);
    const indexed=await glob({pattern:'**/*.h'}),scan=await glob({pattern:'**/*.h',source:'scan'});
    assert.deepEqual(scan.paths,indexed.paths);assert.equal(indexed.total,1);
  });
  await check('new/delete/rename after observed tool mutation',async()=>{
    await fs.writeFile(path.join(workspace,'Source/New.h'),'needle\n');
    root.emit('tools/result',{...exec,name:'write'},{isError:false});
    assert.equal((await glob({pattern:'New.h'})).total,1);
    await fs.rename(path.join(workspace,'Source/New.h'),path.join(workspace,'Source/Renamed.h'));
    root.emit('tools/result',{...exec,name:'pwsh'},{isError:false});
    assert.equal((await glob({pattern:'New.h'})).total,0);assert.equal((await glob({pattern:'Renamed.h'})).total,1);
    await fs.unlink(path.join(workspace,'Source/Renamed.h'));svc.invalidate(workspace);
    assert.equal((await glob({pattern:'Renamed.h'})).total,0);
  });
  await check('TTL refresh external mutation before reply',async()=>{
    await fs.writeFile(path.join(workspace,'Source/External.h'),'needle\n');
    svc.ttlMs=1;await delay(10);
    assert.equal((await glob({pattern:'External.h'})).total,1);
    svc.ttlMs=100000;
  });
  await check('concurrent queries coalesce rebuild',async()=>{
    let count=0;const seam=svc.ctx.subprocess;const original=seam.spawn;
    seam.spawn=function(...args){count++;return original.apply(this,args);};
    try{svc.invalidate(workspace);await Promise.all(Array.from({length:12},()=>glob({pattern:'A.h'})));assert.equal(count,1);}
    finally{seam.spawn=original;}
  });
  await check('explicit excluded subtree opens itself but not nested Saved',async()=>{
    const found=await glob({pattern:'**/*.h',path:'Binaries'});assert.equal(found.total,1);
    const text=await grep({pattern:'needle',path:'Binaries',include:'*.h'});assert.equal(text.total,1);
  });
  await check('explicit file path works',async()=>{assert.equal((await glob({pattern:'*.h',path:'Source/A.h'})).total,1);});
  await check('unsupported valid grammar falls back; invalid grammar reports error',async()=>{
    const found=await glob({pattern:'!*.cpp'});assert.equal(found.source,'scan');assert.ok(found.total>0);
    await assert.rejects(glob({pattern:'[abc'}));
  });
  await check('brace/wildcard explicit binary extension override',async()=>{
    assert.equal((await grep({pattern:'needle',path:'Content',include:'*.{uasset,umap}'})).total,2);
    assert.equal((await grep({pattern:'needle',path:'Content',include:'*.uass?t'})).total,1);
    assert.equal((await grep({pattern:'needle',path:'Content',include:'*'})).total,0);
  });
  await check('glob cap stores complete result',async()=>{
    const found=await glob({pattern:'**/*'});assert.equal(found.paths.length,2);assert.ok(found.total>2);assert.ok(found.recovery.includes('Full result stored'));
    assert.ok(saved.at(-1).content.split('\n').length===found.total);
    assert.equal(await fs.readFile(saved.at(-1).reference.locator,'utf8'),saved.at(-1).content);
  });
  await check('grep line-only truncation stores complete raw line',async()=>{
    await fs.writeFile(path.join(workspace,'Source/Long.txt'),'needle '+ '长'.repeat(40)+'\n');
    const found=await grep({pattern:'needle',path:'Source/Long.txt'});assert.equal(found.total,1);assert.ok(found.recovery.includes('Full result stored'));assert.ok(saved.at(-1).content.includes('长'.repeat(40)));
  });
  await check('real tool runtime validates capped output and observes mutation events',async()=>{
    const call=async(name,args)=>root.tools.execute({...exec,name,arguments:args});
    const found=await call('glob',{pattern:'**/*'});assert.equal(found.isError,false);assert.ok(found.content[0].text.includes('Full result stored'));
    const text=await call('grep',{pattern:'needle',path:'Source/Long.txt'});assert.equal(text.isError,false);assert.ok(text.content[0].text.includes('line truncated'));
    root.tools.register({name:'write',parameters:{type:'object',properties:{}},output:{schema:{type:'object',properties:{}},render:()=>[{type:'text',text:'changed'}]},
      execute:async()=>{await fs.writeFile(path.join(workspace,'Source/RuntimeMutation.h'),'needle\n');return {};}});
    assert.equal((await call('write',{})).isError,false);
    assert.equal((await glob({pattern:'RuntimeMutation.h'})).total,1);
  });
  await check('pre-aborted caller rejects promptly',async()=>{
    const aborted=new AbortController();aborted.abort(new Error('fixture cancellation'));
    await assert.rejects(svc.query(workspace,'A.h',{signal:aborted.signal}),/fixture cancellation/);
  });
  await check('clear removes snapshots and next query rebuilds',async()=>{
    await svc.clear(workspace);assert.equal(await store.readMeta(workspace),undefined);
    assert.equal((await glob({pattern:'A.h'})).total,1);
  });
  // Storage-level failure/timeout/atomicity test uses a tiny synthetic command
  // only in this temp home; no real index or project files are involved.
  const fake=path.join(home,'fake-rg.cjs');
  await fs.writeFile(fake,`process.stdout.write(${JSON.stringify(path.join(workspace,'Source/A.h')+'\n')}); setTimeout(()=>process.exit(2),100);`);
  const before=await store.readSnapshot(workspace);
  const badSeam={spawn(opts){return root.subprocess.spawn({...opts,argv:[process.execPath,fake],cwd:home});}};
  await check('failed rebuild preserves last committed snapshot',async()=>{
    await assert.rejects(store.buildIndex({workspace,roots:[workspace],excludes:[],binary:process.execPath,subprocess:badSeam,timeoutMs:1000}));
    assert.deepEqual(await store.readSnapshot(workspace),before);
  });
  await fs.writeFile(fake,`process.stdout.write(${JSON.stringify(path.join(workspace,'Source/A.h')+'\n')});setTimeout(()=>{},60000);`);
  await check('timeout terminates child and cleans temporary files',async()=>{
    const started=Date.now();await assert.rejects(store.buildIndex({workspace,roots:[workspace],excludes:[],binary:process.execPath,subprocess:badSeam,timeoutMs:100}));
    assert.ok(Date.now()-started<5000);assert.deepEqual(await store.readSnapshot(workspace),before);
    const names=await fs.readdir(store.domainDir());assert.ok(!names.some(n=>n.endsWith('.tmp')));
  });
  await check('one caller cancellation does not poison other shared waiters',async()=>{
    await fs.writeFile(fake,`setTimeout(()=>{process.stdout.write(${JSON.stringify(path.join(workspace,'Source/A.h')+'\n')});},200);`);
    const seam=svc.ctx.subprocess,original=seam.spawn;
    seam.spawn=function(opts){return original.call(this,{...opts,argv:[process.execPath,fake]});};
    try{
      svc.invalidate(workspace);
      const stop=new AbortController();
      const abandoned=svc.query(workspace,'A.h',{signal:stop.signal});
      const waiting=svc.query(workspace,'A.h');
      setTimeout(()=>stop.abort(new Error('caller stopped')),20);
      await assert.rejects(abandoned,/caller stopped/);
      assert.equal((await waiting).total,1);
    }finally{seam.spawn=original;svc.invalidate(workspace);}
  });
  await check('clear during build cannot resurrect a just-cleared index',async()=>{
    await fs.writeFile(fake,'setTimeout(()=>{},60000);');
    const seam=svc.ctx.subprocess,original=seam.spawn;
    seam.spawn=function(opts){return original.call(this,{...opts,argv:[process.execPath,fake]});};
    try{
      svc.invalidate(workspace);
      const waiting=svc.query(workspace,'A.h');
      const rejection=assert.rejects(waiting);
      await delay(30);await svc.clear(workspace);await rejection;
      assert.equal(await store.readMeta(workspace),undefined);
    }finally{seam.spawn=original;}
  });
  await check('readers only see complete generations while concurrent commits occur',async()=>{
    await glob({pattern:'A.h'});
    const jobs=Array.from({length:4},()=>store.buildIndex({workspace,roots:[workspace,engine],excludes:['Binaries','Saved'],subprocess:root.subprocess}));
    for(let i=0;i<20;i++){
      const snapshot=await store.readSnapshot(workspace);assert.ok(snapshot);assert.equal(snapshot.buffer.length,snapshot.meta.bytes);await delay(10);
    }
    await Promise.all(jobs);
    const names=await fs.readdir(store.domainDir());assert.ok(names.filter(n=>n.endsWith('.paths')).length<=2,'old generations leak disk indefinitely');
  });
  await check('corrupt legacy cache is rebuilt instead of answering partial data',async()=>{
    const metadata=await store.readMeta(workspace);
    await fs.writeFile(store.snapshotPath(workspace,metadata),'partial');
    assert.equal((await glob({pattern:'A.h'})).total,1);
  });
  await check('mutation during build forces another generation before reply',async()=>{
    await fs.writeFile(fake,`setTimeout(()=>process.stdout.write(${JSON.stringify(path.join(workspace,'Source/A.h')+'\n')}),80);`);
    const seam=svc.ctx.subprocess,original=seam.spawn;let count=0;
    seam.spawn=function(opts){count++;return original.call(this,{...opts,argv:[process.execPath,fake]});};
    try{svc.invalidate(workspace);const waiting=svc.query(workspace,'A.h');await delay(20);svc.invalidate(workspace);
      assert.equal((await waiting).total,1);assert.equal(count,2);
    }finally{seam.spawn=original;svc.invalidate(workspace);}
  });
  await check('oversized build aborts without publishing partial snapshot',async()=>{
    const previous=await store.readSnapshot(workspace);
    await fs.writeFile(fake,"process.stdout.write('X'.repeat(10000));");
    await assert.rejects(store.buildIndex({workspace,roots:[workspace],excludes:[],binary:process.execPath,subprocess:badSeam,maxBytes:100,timeoutMs:2000}),/exceeded/);
    assert.deepEqual(await store.readSnapshot(workspace),previous);
    assert.ok(!(await fs.readdir(store.domainDir())).some(n=>n.endsWith('.tmp')));
  });
  await check('missing workspace is never silently replaced by extra roots',async()=>{
    await assert.rejects(store.buildIndex({workspace:path.join(home,'missing'),roots:[path.join(home,'missing'),engine],excludes:[],subprocess:root.subprocess}),/Workspace root/);
  });
  await check('spill failure preserves a bounded successful query with an honest hint',async()=>{
    const save=root.spillStore.saveText;root.spillStore.saveText=async()=>{throw new Error('fixture spill failure');};
    try{const result=await glob({pattern:'**/*',source:'scan'});assert.equal(result.paths.length,2);assert.ok(result.total>2);assert.ok(result.recovery.includes('could not be saved'));}
    finally{root.spillStore.saveText=save;}
  });
  await check('service disposal cancels its active managed rebuild',async()=>{
    await fs.writeFile(fake,'setTimeout(()=>{},60000);');
    const seam=svc.ctx.subprocess,original=seam.spawn;
    seam.spawn=function(opts){return original.call(this,{...opts,argv:[process.execPath,fake]});};
    svc.invalidate(workspace);
    const waiting=svc.query(workspace,'A.h');const rejection=assert.rejects(waiting);
    await delay(30);await root.fiber.dispose();await rejection;
    seam.spawn=original;root=undefined;
  });
  console.log('STAGE2_PASS',pass);
}finally{
  await root?.fiber.dispose();hooks.deregister();
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
  await fs.rm(home,{recursive:true,force:true});
}
