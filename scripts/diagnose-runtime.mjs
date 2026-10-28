// Actual Desktop runtime probe. Run with the installed Electron executable in
// ELECTRON_RUN_AS_NODE=1 mode and --expose-internals. This does not start a Web
// server, call a model, or mutate the live profile. All activations and writes
// take place in a private temporary DSH home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL, fileURLToPath} from 'node:url';

const [runtime, profileDir] = process.argv.slice(2);
const activate = process.argv.includes('--activate');
const source = process.argv.includes('--source');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundles = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/bundles.json'), 'utf8'));
const packages = bundles.map(bundle => bundle.path.split('/').at(-1));
const packageNames = bundles.map(bundle => bundle.name);
const selectionArg=process.argv.find(arg=>arg.startsWith('--source-packages='));
const sourcePackageNames=selectionArg?selectionArg.slice('--source-packages='.length).split(','):packageNames;
if(!sourcePackageNames.length || new Set(sourcePackageNames).size!==sourcePackageNames.length || sourcePackageNames.some(name=>!packageNames.includes(name)))
  throw new Error('--source-packages must name a non-empty subset of the Oolong bundle catalog');
const sourcePackages=sourcePackageNames.map(name=>name.slice('@local/dsh-'.length));
const selectedArg=process.argv.find(arg=>arg.startsWith('--selected-packages='));
const checkedPackages=selectedArg?selectedArg.slice('--selected-packages='.length).split(','):packageNames;
if(!checkedPackages.length||new Set(checkedPackages).size!==checkedPackages.length||checkedPackages.some(name=>!packageNames.includes(name)))
  throw new Error('--selected-packages must name a non-empty subset of the Oolong bundle catalog');
const requiredTools = ['glob','grep','search_index','log_evidence','ue_export_asset','wait_agents','exit_plan_mode'];
const forbiddenTools = ['workflow','schedule_create','schedule_update','schedule_delete','schedule_list','subagent_fork'];
let home;
let ctx;
let agentScope;
let standardScope;
const originalHome = process.env.DSH_HOME;
const originalTelemetry = process.env.DSH_TELEMETRY_DISABLED;
const moduleUrl = name=>pathToFileURL(path.join(runtime,'node_modules','@deepseek-ai',name,'lib','index.js')).href;

try {
  if (!runtime || !profileDir) throw new Error('Usage: diagnose-runtime.mjs <runtimeDir> <profileDir> [--activate] [--source]');
  const anchor = path.join(runtime,'node_modules','@deepseek-ai','dsh','package.json');
  const boot = await import(moduleUrl('dsh-app-boot'));
  const live = boot.loadProfileDirectory('dsh',profileDir,anchor);
  let profile = live;
  if (activate) {
    home = fs.mkdtempSync(path.join(os.tmpdir(),'oolong-runtime-check-'));
    process.env.DSH_HOME = home;
    process.env.DSH_TELEMETRY_DISABLED = '1';
    const dir = path.join(home,'profiles','diagnostic');
    fs.mkdirSync(dir,{recursive:true});
    // Copy exact configuration bytes. Do not serialise the user's JSON/YAML.
    for (const name of ['package.json','cordis.patch.yml','cordis.yml']) {
      const from = path.join(profileDir,name);
      if (fs.existsSync(from)) fs.copyFileSync(from,path.join(dir,name));
    }
    fs.writeFileSync(path.join(dir,'cordis.yml'),'[]\n','utf8');
    const nodes = path.join(dir,'node_modules');
    if (source) {
      fs.mkdirSync(nodes,{recursive:true});
      // Keep other profile dependencies available. The three Oolong packages
      // are COPIES, not source symlinks: module-resolution scope differs for
      // linked source roots and would not reproduce snapshot installations.
      const liveNodes = path.join(profileDir,'node_modules');
      if (fs.existsSync(liveNodes)) {
        for (const entry of fs.readdirSync(liveNodes,{withFileTypes:true})) {
          if (entry.name.startsWith('.') || entry.name === '@local') continue;
          fs.cpSync(path.join(liveNodes,entry.name),path.join(nodes,entry.name),{recursive:true,dereference:true});
        }
        fs.mkdirSync(path.join(nodes,'@local'),{recursive:true});
        const locals = path.join(liveNodes,'@local');
        if (fs.existsSync(locals)) for (const name of fs.readdirSync(locals)) {
          if (sourcePackages.some(p=>name===`dsh-${p}`)) continue;
          fs.cpSync(path.join(locals,name),path.join(nodes,'@local',name),{recursive:true,dereference:true});
        }
      }
      for (const name of sourcePackages) fs.cpSync(path.join(repo,'bundles',name),path.join(nodes,'@local',`dsh-${name}`),{
        recursive:true,filter:src=>!src.split(path.sep).includes('node_modules'),
      });
      const manifestPath = path.join(dir,'package.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
      manifest.dependencies ??= {};
      manifest.dsh ??= {}; manifest.dsh.profile ??= {};
      manifest.dsh.profile.bundles ??= [];
      for (const name of sourcePackageNames) {
        manifest.dependencies[name] = `file:${path.join(nodes,name)}`;
        if (!manifest.dsh.profile.bundles.includes(name)) manifest.dsh.profile.bundles.push(name);
      }
      fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n','utf8');
    } else fs.cpSync(path.join(profileDir,'node_modules'),nodes,{recursive:true,dereference:true});
    profile = boot.loadProfileDirectory('dsh',dir,anchor);
  }
  console.log('RUNTIME_CHECK',JSON.stringify({runtime:JSON.parse(fs.readFileSync(anchor,'utf8')).version,node:process.version,
    mode:source?'source-snapshot':'installed-snapshot',layers:profile.layers.map(l=>({name:l.packageName,patches:l.patches.length})),skippedBundles:profile.skippedBundles}));
  assert.deepEqual(profile.skippedBundles,[],'The actual profile loader skipped bundles');
  for (const name of checkedPackages) assert.ok(profile.layers.some(l=>l.packageName===name),`Missing bundle layer: ${name}`);
  if (activate) {
    const dir = profile.dir;
    const context = {name:'diagnostic',dir,patchPath:profile.patchPath,installAnchor:anchor,
      startedBundles:profile.layers.map(l=>l.packageName),cwd:repo,home,overlays:[],telemetryDisabledEnv:'1'};
    const resolution = await boot.createRuntimeResolution({installAnchor:anchor,profile,home});
    const cmdline = await import(moduleUrl('dsh-cmdline'));
    // --help prevents Web startup binding. Disable only the network-required
    // rows so the startup audit doesn't require a listener. These are expected
    // pending consumers, not evidence that a normal Desktop boot is broken.
    const nonNetwork = ['webserver','web-runtime','connection','desktop-product-telemetry','product-analytics','otel','session-telemetry-otel'];
    const patches = [...boot.readProfilePatches('dsh',context,profile),...nonNetwork.map(id=>({id,disabled:true}))];
    ctx = await boot.boot('dsh',path.join(dir,'cordis.yml'),patches,async(host)=>{
      host.provide('profileContext',context);
      const {DSH_LAUNCH_ENVIRONMENT_KEY} = await import(moduleUrl('dsh-launch-environment'));
      host.provide(DSH_LAUNCH_ENVIRONMENT_KEY,boot.loadLayeredEnv('dsh'));
      await host.plugin(boot.PluginPackages,{resolution});
      cmdline.provideCmdline(host,{args:['--help'],exit:()=>{},ready:{onReady:()=>()=>{}}});
    });
    const roster = await ctx.agentPresets.list();
    console.log('ACTUAL_ROSTER',JSON.stringify(roster));
    const ue = roster.find(p=>p.id==='ue');
    assert.ok(ue,'The UE preset was not registered');
    assert.ok(!ue.broken,`UE preset activation failed: ${ue.broken}`);
    const {createScope} = await import(moduleUrl('dsh-scope'));
    const key = {};
    agentScope = createScope(ctx,key);
    await ctx.agentPresets.mount(agentScope.ctx,'ue');
    const schemas = ctx.tools.wireSchemas(key).schemas;
    const names = schemas.map(t=>t.name);
    for (const name of requiredTools) assert.ok(names.includes(name),`UE tool missing: ${name}`);
    for (const name of forbiddenTools) assert.ok(!names.includes(name),`Removed UE tool still present: ${name}`);
    console.log('UE_TOOL_CHECK',JSON.stringify({names,count:names.length,bytes:Buffer.byteLength(JSON.stringify(schemas)),
      note:'Network listener and Desktop-owned Office injection are not mounted in this isolated diagnostic.'}));
    const standard=roster.find(p=>p.id==='standard');
    assert.ok(standard&&!standard.broken,`Standard preset activation failed: ${standard?.broken}`);
    const transform=ctx.get('oolongPresetTransform');
    assert.ok(transform?.status.applied,`Standard index opt-in did not apply: ${transform?.status.reason}`);
    const standardKey={};standardScope=createScope(ctx,standardKey);
    await ctx.agentPresets.mount(standardScope.ctx,'standard');
    const standardNames=ctx.tools.wireSchemas(standardKey).schemas.map(t=>t.name);
    for(const name of ['glob','grep','search_index','log_evidence','workflow','subagent_fork'])assert.ok(standardNames.includes(name),`Standard tool missing: ${name}`);
    assert.equal(agentScope.ctx.get('searchIndex').states,standardScope.ctx.get('searchIndex').states,'Presets did not share Host index state');
    const standardDocument=await ctx.agentPresets.readDocument('standard');
    assert.ok(standardDocument.content.includes('@deepseek-ai/dsh-tool-schedule'),'Standard declaration lost scheduling plugin');
    for(const [preset,scope] of [['ue',key],['standard',standardKey]]) {
      const section=ctx.systemPrompt.layers.merge(scope,layer=>layer.sections).get('oolong:efficient-execution');
      assert.ok(section,`Efficiency guidance missing from actual ${preset} scope`);
      const text=section.text({scope});
      assert.ok(text.includes('log_evidence')&&text.includes('todo_write'),`Efficiency guidance incomplete for ${preset}`);
      console.log('EFFICIENCY_PROMPT_CHECK',JSON.stringify({preset,chars:text.length,section:section.name}));
    }
    assert.equal(ctx.tools.get('log_evidence'),undefined,'Log evidence unexpectedly registered as a global tool');
    console.log('STANDARD_TOOL_CHECK',JSON.stringify({names:standardNames,integration:transform.status,scheduleDeclarationRetained:true,
      note:'Schedule tools await the Web session controller omitted in this isolated diagnostic.'}));
    assert.ok(ctx.get('searchIndexSettings'),'Settings Host API not activated');
    const view=await ctx.searchIndexSettings.read({});
    assert.ok(Array.isArray(view.knownWorkspaces)&&view.integration.standard.applied,'Settings API did not reflect standard integration');
    console.log('SETTINGS_API_CHECK',JSON.stringify({workspace:view.workspace,knownWorkspaces:view.knownWorkspaces,integration:view.integration}));
    const graph=ctx.clientModules.graph();
    if(process.argv.includes('--list-clients'))console.log('CLIENT_IDS',JSON.stringify(graph.entries.map(e=>e.id)));
    const client=graph.entries.find(e=>e.id==='@local/dsh-search-index');
    assert.ok(client,'Settings browser bundle was not published in the actual client module graph');
    const bundle=await ctx.clientModules.fetchBundle({method:'GET',url:new URL(client.url,'http://127.0.0.1/')});
    assert.equal(bundle.status,200,'Settings browser combo could not be served');
    const clientText=await bundle.text();
    assert.ok(clientText.includes('settings.section')&&clientText.includes('searchIndexSettings'),'Settings bundle body missing expected page/API');
    console.log('SETTINGS_CLIENT_GRAPH_CHECK',JSON.stringify({id:client.id,rev:client.rev,bytes:Buffer.byteLength(clientText),inject:client.inject}));
    if (checkedPackages.includes('@local/dsh-beautiful-talk') || profile.layers.some(layer=>layer.packageName==='@local/dsh-beautiful-talk')) {
    const beautiful = graph.entries.find(entry => entry.id === '@local/dsh-beautiful-talk');
    assert.ok(beautiful, 'Beautiful Talk Client missing from actual module graph');
    const beautifulResponse = await ctx.clientModules.fetchBundle({method:'GET',url:new URL(beautiful.url,'http://127.0.0.1/')});
    assert.equal(beautifulResponse.status,200,'Beautiful Talk artifact could not be served');
    const beautifulText = await beautifulResponse.text();
    assert.ok(beautifulText.includes('assistant-step') && beautifulText.includes('renderMermaidSVG') && beautifulText.includes('oolong-talk-callout'), 'Beautiful Talk artifact missing the inline renderer');
    console.log('BEAUTIFUL_TALK_CLIENT_GRAPH_CHECK', JSON.stringify({id:beautiful.id,rev:beautiful.rev,bytes:Buffer.byteLength(beautifulText),inject:beautiful.inject}));
    }
    if (process.argv.includes('--check-index')) {
      // Only index caches under the disposable home are written. Project and
      // engine directories are enumerated but never changed.
      const previousDirectory=process.cwd();
      const workspace='D:\\ProjectH';
      const engine='D:\\EngineSource\\Engine';
      try {
        process.chdir(workspace);
        const exec={signal:new AbortController().signal};
        const glob=ctx.tools.get('glob',key);
        const manager=ctx.tools.get('search_index',key);
        const roots=ctx.searchIndex.rootsFor(workspace);
        assert.ok(roots.includes('D:/EngineSource/Engine'),'ProjectH engine root is not configured');
        // Reproduce the user's existing workspace-only cache, then restore the
        // requested engine policy without manual invalidation. A disk-cache
        // configuration mismatch must trigger an automatic rebuild.
        const policy=ctx.searchIndex.workspaces;
        ctx.searchIndex.workspaces=[];
        await ctx.searchIndex.rebuildNow(workspace);
        ctx.searchIndex.workspaces=policy;
        ctx.searchIndex.states.clear();
        console.log('INDEX_STATUS_BEFORE',JSON.stringify(await manager.execute({action:'status'},exec)));
        for (const pattern of ['**/PHLog.h','**/Build.version','**/GameplayEffect.cpp']) {
          const start=Date.now();
          const result=await glob.execute({pattern},exec);
          assert.ok(result.paths.length>0,`Default indexed search missed ${pattern}`);
          console.log('INDEX_QUERY',JSON.stringify({pattern,paths:result.paths,ms:Date.now()-start}));
        }
        const scoped=await glob.execute({pattern:'**/Build.version',path:workspace},exec);
        assert.equal(scoped.paths.length,0,'Explicit workspace query leaked engine matches');
        const build=await glob.execute({pattern:'Build.version',path:engine+'\\Build'},exec);
        assert.equal(build.paths.length,1,'Explicit engine Build query failed');
        const live=await glob.execute({pattern:'**/Build.version',source:'scan'},exec);
        assert.deepEqual(live.paths,build.paths,'Live default scan and indexed engine lookup differ');
        console.log('INDEX_EXPLICIT_SCOPES',JSON.stringify({workspace:scoped.paths,engineBuild:build.paths}));
        console.log('INDEX_STATUS_AFTER',JSON.stringify(await manager.execute({action:'status'},exec)));
      } finally {process.chdir(previousDirectory);}
    }
  }
  console.log(activate?'PASS: actual Electron loader, UE registry activation and scoped tool catalog':'PASS: actual Electron bundle parsing only; activation not requested');
} catch (error) {
  console.error('FAIL:',error.stack ?? String(error));
  process.exitCode = 1;
} finally {
  try { await standardScope?.dispose(); } catch(e) {console.error('standard scope cleanup failed',String(e));process.exitCode=1;}
  try { await agentScope?.dispose(); } catch (e) {console.error('scope cleanup failed',String(e));process.exitCode=1;}
  try {
    await ctx?.fiber.dispose();
    // Cordis raw dispose can return before a shared asynchronous teardown;
    // drain inertia before deleting the disposable profile it still owns.
    while(ctx?.fiber.inertia!==undefined)await ctx.fiber.inertia;
  } catch (e) {console.error('runtime cleanup failed',String(e));process.exitCode=1;}
  if (originalHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=originalHome;
  if (originalTelemetry === undefined) delete process.env.DSH_TELEMETRY_DISABLED; else process.env.DSH_TELEMETRY_DISABLED=originalTelemetry;
  if (home) await fs.promises.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
