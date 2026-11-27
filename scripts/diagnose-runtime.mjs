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
const packageNames = bundles.map(bundle => bundle.name);
const selectionArg=process.argv.find(arg=>arg.startsWith('--source-packages='));
const sourcePackageNames=selectionArg?selectionArg.slice('--source-packages='.length).split(','):packageNames;
if(!sourcePackageNames.length || new Set(sourcePackageNames).size!==sourcePackageNames.length || sourcePackageNames.some(name=>!packageNames.includes(name)))
  throw new Error('--source-packages must name a non-empty subset of the Oolong bundle catalog');
const sourcePackages=sourcePackageNames.map(name=>name.slice('@local/dsh-'.length));
const selectedArg=process.argv.find(arg=>arg.startsWith('--selected-packages='));
// An installed diagnostic observes the actual profile, not tomorrow's catalog.
// Explicit selections and source snapshots still require every requested layer.
const checkedPackages=selectedArg?selectedArg.slice('--selected-packages='.length).split(','):source?sourcePackageNames:[];
if((selectedArg&&!checkedPackages.length)||new Set(checkedPackages).size!==checkedPackages.length||checkedPackages.some(name=>!packageNames.includes(name)))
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
    for (const name of ['package.json','cordis.patch.yml','cordis.yml','workspace-mcp.settings.json']) {
      const from = path.join(profileDir,name);
      if (fs.existsSync(from)) fs.copyFileSync(from,path.join(dir,name));
    }
    fs.writeFileSync(path.join(dir,'cordis.yml'),'[]\n','utf8');
    const nodes = path.join(dir,'node_modules');
    fs.mkdirSync(nodes,{recursive:true});
    // Copy resolved package entries, not pnpm's hidden backing store. A stale
    // dangling symlink not referenced by the manifest is not an active plugin.
    // Required packages still fail closed; nothing in the live profile changes.
    const liveManifest=JSON.parse(fs.readFileSync(path.join(profileDir,'package.json'),'utf8'));
    const requiredPackages=new Set([...Object.keys(liveManifest.dependencies??{}),...(liveManifest.dsh?.profile?.bundles??[])]);
    const copyEntry=(from,to,name)=>{
      if(source&&sourcePackageNames.includes(name))return;
      if(!fs.existsSync(from)){
        if(requiredPackages.has(name))throw new Error('Required profile dependency is missing: '+name);
        if(!fs.lstatSync(from).isSymbolicLink())throw new Error('Unreadable profile package entry: '+name);
        console.log('SNAPSHOT_IGNORED_UNREFERENCED_DANGLING_LINK',name);return;
      }
      fs.cpSync(from,to,{recursive:true,dereference:true});
    };
    const liveNodes=path.join(profileDir,'node_modules');
    if(fs.existsSync(liveNodes))for(const entry of fs.readdirSync(liveNodes,{withFileTypes:true})){
      if(entry.name.startsWith('.'))continue;
      const from=path.join(liveNodes,entry.name),to=path.join(nodes,entry.name);
      if(entry.name.startsWith('@')&&entry.isDirectory()){
        fs.mkdirSync(to,{recursive:true});
        for(const name of fs.readdirSync(from))copyEntry(path.join(from,name),path.join(to,name),entry.name+'/'+name);
      }else copyEntry(from,to,entry.name);
    }
    if (source) {
      // Oolong source packages are COPIES, not source symlinks: resolution
      // scope differs for linked roots and would not reproduce installations.
      fs.mkdirSync(path.join(nodes,'@local'),{recursive:true});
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
    }
    profile = boot.loadProfileDirectory('dsh',dir,anchor);
  }
  console.log('RUNTIME_CHECK',JSON.stringify({runtime:JSON.parse(fs.readFileSync(anchor,'utf8')).version,node:process.version,
    mode:source?'source-snapshot':'installed-snapshot',layers:profile.layers.map(l=>({name:l.packageName,patches:l.patches.length})),skippedBundles:profile.skippedBundles}));
  assert.deepEqual(profile.skippedBundles,[],'The actual profile loader skipped bundles');
  for (const name of checkedPackages) assert.ok(profile.layers.some(l=>l.packageName===name),`Missing bundle layer: ${name}`);
  const activePackages=new Set(profile.layers.map(layer=>layer.packageName));
  const hasSearch=activePackages.has('@local/dsh-search-index');
  const hasUePreset=activePackages.has('@local/dsh-oolong-preset');
  const hasWorkspaceMcp=activePackages.has('@local/dsh-workspace-mcp');
  console.log('BUNDLE_CHECK_PLAN',JSON.stringify({required:checkedPackages,actual:packageNames.filter(name=>activePackages.has(name)),search:hasSearch,uePreset:hasUePreset,workspaceMcp:hasWorkspaceMcp}));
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
    const {createScope} = await import(moduleUrl('dsh-scope'));
    const key = {};
    let indexKey=key;
    const indexedScopes=[];
    if(hasUePreset){
      const ue = roster.find(p=>p.id==='ue');
      assert.ok(ue,'The UE preset was not registered');
      assert.ok(!ue.broken,`UE preset activation failed: ${ue.broken}`);
      agentScope = createScope(ctx,key);
      await ctx.agentPresets.mount(agentScope.ctx,'ue');
      const schemas = ctx.tools.schemas(key);
      const names = schemas.map(t=>t.name);
      for (const name of requiredTools) assert.ok(names.includes(name),`UE tool missing: ${name}`);
      for (const name of forbiddenTools) assert.ok(!names.includes(name),`Removed UE tool still present: ${name}`);
      console.log('UE_TOOL_CHECK',JSON.stringify({names,count:names.length,bytes:Buffer.byteLength(JSON.stringify(schemas)),
        note:'Network listener and Desktop-owned Office injection are not mounted in this isolated diagnostic.'}));
      if(hasSearch)indexedScopes.push(['ue',key]);
    }
    if(hasSearch){
    const standard=roster.find(p=>p.id==='standard');
    assert.ok(standard&&!standard.broken,`Standard preset activation failed: ${standard?.broken}`);
    const transform=ctx.get('oolongPresetTransform');
    assert.ok(transform?.status.applied,`Standard index opt-in did not apply: ${transform?.status.reason}`);
    const standardKey={};standardScope=createScope(ctx,standardKey);
    if(!hasUePreset)indexKey=standardKey;
    await ctx.agentPresets.mount(standardScope.ctx,'standard');
    const standardNames=ctx.tools.schemas(standardKey).map(t=>t.name);
    for(const name of ['glob','grep','search_index','log_evidence','workflow','subagent_fork'])assert.ok(standardNames.includes(name),`Standard tool missing: ${name}`);
    if(agentScope)assert.equal(agentScope.ctx.get('searchIndex').states,standardScope.ctx.get('searchIndex').states,'Presets did not share Host index state');
    const standardDocument=await ctx.agentPresets.readDocument('standard');
    assert.ok(standardDocument.content.includes('@deepseek-ai/dsh-tool-schedule'),'Standard declaration lost scheduling plugin');
    indexedScopes.push(['standard',standardKey]);
    for(const [preset,scope] of indexedScopes) {
      const section=ctx.systemPrompt.layers.merge(scope,layer=>layer.sections).get('oolong:efficient-execution');
      assert.ok(section,`Efficiency guidance missing from actual ${preset} scope`);
      const text=section.text({scope});
      assert.ok(text.includes('log_evidence')&&text.includes('todo_write'),`Efficiency guidance incomplete for ${preset}`);
      for(const rule of [
        'class/struct/enum in an unknown file, use symbol_query action=find first',
        'disambiguate same-name targets by qname/file',
        'Read the returned file:line before analysis or edits',
        'Read a known file directly; use grep for function bodies, call sites, strings, logs',
        'On disabled/not-ready, explain and fall back to glob/grep',
        "never start symbol_index action=build without the user's request",
        'negative evidence only for the indexed directories, not the whole project',
        'stale/updating snapshots can locate candidates, but verify current source',
        'do not wait for an update or run a status check before every task',
      ])assert.ok(text.includes(rule),`Symbol retrieval rule missing for ${preset}: ${rule}`);
      assert.ok(text.length<=3600,`Symbol retrieval prompt exceeded budget for ${preset}`);
      const scopedSchemas=ctx.tools.schemas(scope);
      const symbol=scopedSchemas.find(tool=>tool.name==='symbol_query');
      const grep=scopedSchemas.find(tool=>tool.name==='grep');
      assert.match(symbol?.description??'',/class\/struct\/enum location in unknown files and structural relationships/);
      assert.match(symbol.description,/before project-wide grep/);
      assert.match(symbol.description,/build only on user request/);
      assert.match(symbol.description,/no match applies only to indexed directories/);
      assert.match(grep?.description??'',/Use for function bodies, call sites, strings, logs and index fallbacks/);
      assert.match(grep.description,/use symbol_query first when available; read known files directly/);
      console.log('EFFICIENCY_PROMPT_CHECK',JSON.stringify({preset,chars:text.length,section:section.name}));
      console.log('SYMBOL_RETRIEVAL_RULES_CHECK',JSON.stringify({preset,scopedPrompt:true,wireDescriptions:true,hardGate:false}));
    }
    assert.equal(ctx.tools.get('log_evidence'),undefined,'Log evidence unexpectedly registered as a global tool');
    assert.equal(ctx.tools.get('symbol_query'),undefined,'Symbol query unexpectedly registered as a global tool');
    const hostEfficiency=ctx.systemPrompt.layers.merge(undefined,layer=>layer.sections).get('oolong:efficient-execution');
    assert.ok(!hostEfficiency||hostEfficiency.text({scope:undefined})==='','Symbol retrieval guidance leaked into bare Host');
    console.log('STANDARD_TOOL_CHECK',JSON.stringify({names:standardNames,integration:transform.status,scheduleDeclarationRetained:true,
      note:'Schedule tools await the Web session controller omitted in this isolated diagnostic.'}));
    assert.ok(ctx.get('searchIndexSettings'),'Settings Host API not activated');
    const view=await ctx.searchIndexSettings.read({});
    assert.ok(Array.isArray(view.knownWorkspaces)&&view.integration.standard.applied,'Settings API did not reflect standard integration');
    console.log('SETTINGS_API_CHECK',JSON.stringify({workspace:view.workspace,knownWorkspaces:view.knownWorkspaces,integration:view.integration}));
    assert.ok(ctx.get('searchIndexAnalyticsStore'),'Analytics Host observer not activated');
    assert.ok(ctx.get('searchIndexAnalytics'),'Analytics Host API not activated');
    const stats=await ctx.searchIndexAnalyticsStore.read('diagnostic-stats',200);
    assert.equal(stats.version,1);assert.equal(stats.sessionId,'diagnostic-stats');assert.equal(stats.retainedRecords,0);
    console.log('ANALYTICS_API_CHECK',JSON.stringify({sessionId:stats.sessionId,retainedRecords:stats.retainedRecords,collectionStartedAt:stats.collectionStartedAt}));
    const graph=ctx.clientModules.graph();
    if(process.argv.includes('--list-clients'))console.log('CLIENT_IDS',JSON.stringify(graph.entries.map(e=>e.id)));
    const client=graph.entries.find(e=>e.id==='@local/dsh-search-index');
    assert.ok(client,'Settings browser bundle was not published in the actual client module graph');
    const bundle=await ctx.clientModules.fetchBundle(new Request(new URL(client.url,'http://127.0.0.1/')));
    assert.equal(bundle.status,200,'Settings browser combo could not be served');
    const clientText=await bundle.text();
    assert.ok(clientText.includes('settings.section')&&clientText.includes('searchIndexSettings'),'Settings bundle body missing expected page/API');
    assert.ok(clientText.includes('conversation.view')&&clientText.includes('searchIndexAnalytics'),'Conversation statistics bundle missing expected tab/API');
    assert.ok(client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'),'Conversation tab provider not declared in client graph');
    console.log('SETTINGS_CLIENT_GRAPH_CHECK',JSON.stringify({id:client.id,rev:client.rev,bytes:Buffer.byteLength(clientText),inject:client.inject}));
    }
    if(hasWorkspaceMcp){
      const store=ctx.get('workspaceMcpStore');
      const router=ctx.get('workspaceMcpRouter');
      const settings=ctx.get('workspaceMcpSettings');
      assert.ok(store,'Workspace MCP configuration store not activated');
      assert.ok(router,'Workspace MCP router not activated');
      assert.ok(settings,'Workspace MCP owner settings API not activated');
      assert.equal(store.file,path.join(await fs.promises.realpath(profile.dir),'workspace-mcp.settings.json'),'Store did not use the canonical private profile snapshot');
      // Owner RPC reads are observational: no Agent, prompt assembly, ensure(),
      // transport creation, server discovery or business call is performed.
      const peer={principal:{kind:'owner'},signal:new AbortController().signal};
      const gateway=ctx.get('typertGateway');
      assert.ok(gateway,'Actual profile did not activate the Typert RPC gateway');
      const rpc=caller=>gateway.invokeRpc('workspaceMcpSettings/read',{args:{request:{}}},new AbortController().signal,caller);
      const read=await rpc(peer);
      assert.equal(read.ok,true,`Workspace MCP owner RPC failed: ${JSON.stringify(read.error)}`);
      const view=read.value;
      assert.equal(view.revision,store.revision);
      assert.equal(view.bindings.length,store.list().length);
      assert.ok(Array.isArray(view.workspaces),'Workspace MCP settings did not return the actual workspace registry');
      assert.ok(view.bindings.every(binding=>!Object.hasOwn(binding,'env')),'Workspace MCP owner view exposed environment values');
      for(const principal of [undefined,{kind:'member'}]){
        const denied=ctx.extend({invocation:{peer:{principal},authority:'local',requestId:'workspace-mcp-denied',namespace:'workspaceMcpSettings',method:'read'}});
        await assert.rejects(()=>denied.workspaceMcpSettings.read({}),error=>error.code==='gateway/forbidden','Owner-only settings accepted a missing/non-owner principal');
        // The full profile's remoteAccess policy may reject a synthetic peer
        // before service dispatch; only require no value, not its outer code.
        const deniedRpc=await rpc({principal,signal:peer.signal});
        assert.equal(deniedRpc.ok,false,'Owner-only RPC accepted a missing/non-owner principal');
        assert.equal(deniedRpc.value,undefined,'Rejected RPC returned configuration data');
      }
      const status=router.status();
      assert.equal(status.state,'dormant','Diagnostic unexpectedly activated a workspace MCP transport');
      assert.equal(status.connections,0,'Diagnostic opened a workspace MCP connection');
      assert.equal(status.pending,0,'Diagnostic left pending workspace MCP activation');
      assert.deepEqual(status.owners,[],'Diagnostic published an owned workspace MCP generation');
      assert.equal(router.owners.size,0,'Diagnostic unexpectedly created a router owner');
      assert.equal(router.requests,0,'Diagnostic sent a workspace MCP request');
      assert.equal(ctx.agents.list().length,0,'Diagnostic unexpectedly created a live Agent');
      assert.equal(fs.existsSync(store.file),fs.existsSync(path.join(profileDir,'workspace-mcp.settings.json')),'Observational settings read created a configuration file');
      console.log('WORKSPACE_MCP_API_CHECK',JSON.stringify({store:true,router:true,settings:true,rpc:true,revision:view.revision,bindings:view.bindings.length,ownerOnly:true,environmentRedacted:true,privateProfile:true}));
      console.log('WORKSPACE_MCP_DORMANT_CHECK',JSON.stringify({state:status.state,connections:status.connections,pending:status.pending,owners:status.owners.length,requests:router.requests,agents:ctx.agents.list().length,
        note:'No router ensure or stdio acquisition was invoked; this is activation/dormancy evidence, not live target isolation.'}));
      const graph=ctx.clientModules.graph();
      const client=graph.entries.find(entry=>entry.id==='@local/dsh-workspace-mcp');
      assert.ok(client,'Workspace MCP browser settings bundle not published in the actual client graph');
      const bundle=await ctx.clientModules.fetchBundle(new Request(new URL(client.url,'http://127.0.0.1/')));
      assert.equal(bundle.status,200,'Workspace MCP browser combo could not be served');
      const clientText=await bundle.text();
      assert.ok(clientText.includes('settings.section')&&clientText.includes('workspaceMcpSettings'),'Workspace MCP browser combo missing settings section/API');
      for(const dependency of ['@deepseek-ai/dsh-client-ui-settings','@deepseek-ai/dsh-api-remotes'])assert.ok(client.inject.includes(dependency),`Workspace MCP client dependency missing: ${dependency}`);
      console.log('WORKSPACE_MCP_CLIENT_GRAPH_CHECK',JSON.stringify({id:client.id,rev:client.rev,bytes:Buffer.byteLength(clientText),inject:client.inject}));
    }else{
      assert.equal(ctx.get('workspaceMcpStore'),undefined,'Workspace MCP store activated without an actual bundle layer');
      assert.equal(ctx.get('workspaceMcpRouter'),undefined,'Workspace MCP router activated without an actual bundle layer');
      assert.equal(ctx.get('workspaceMcpSettings'),undefined,'Workspace MCP settings API activated without an actual bundle layer');
      assert.ok(!ctx.clientModules.graph().entries.some(entry=>entry.id==='@local/dsh-workspace-mcp'),'Workspace MCP client published without an actual bundle layer');
      console.log('WORKSPACE_MCP_CHECK_SKIPPED',JSON.stringify({reason:'bundle-not-in-actual-profile'}));
    }
    if (process.argv.includes('--check-index')) {
      assert.ok(hasSearch,'--check-index requires search-index in the actual profile');
      // Only index caches under the disposable home are written. Project and
      // engine directories are enumerated but never changed.
      const previousDirectory=process.cwd();
      const workspace='D:\\ProjectH';
      const engine='D:\\EngineSource\\Engine';
      try {
        process.chdir(workspace);
        const exec={signal:new AbortController().signal};
        const glob=ctx.tools.get('glob',indexKey);
        const manager=ctx.tools.get('search_index',indexKey);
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
  console.log(activate?'PASS: actual Electron loader and conditional bundle activation checks':'PASS: actual Electron bundle parsing only; activation not requested');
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
