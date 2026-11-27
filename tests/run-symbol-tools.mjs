// Run under Desktop Electron Node: real Cordis, real ToolRuntime, real worker thread.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
const runtime = process.argv[2];
const packageRoot = process.argv[3] ?? path.join(process.cwd(), 'bundles/search-index');
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'oolong-symbol-tools-'));
process.env.DSH_HOME = home;
const url = relative => pathToFileURL(path.join(runtime, 'node_modules', relative)).href;
registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return next(specifier, {...context, parentURL: url('@deepseek-ai/dsh/package.json')});
  return next(specifier, context);
}});
let root, pass = 0;
const check = async (name, fn) => { try { await fn(); } catch (e) { console.log('FAIL', name, e?.stack ?? e); throw e; } pass++; console.log('PASS', name); };
try {
  const {Context} = await import('@deepseek-ai/cordis');
  const load = file => import(pathToFileURL(path.join(packageRoot, 'lib', file)).href);
  const policies = await load('policies.js');
  const {default: Index} = await load('service.js');
  const {default: Analytics} = await load('analytics.js');
  const {AnalyticsStore} = await load('analytics-core.js');
  const {default: Symbols} = await import(pathToFileURL(path.join(packageRoot, 'lib/symbols/plugin.js')).href);
  const toolsEntry = await load('index.js');
  const workspace = path.join(home, 'proj');
  const write = async (rel, body) => { const abs = path.join(workspace, rel); await fs.mkdir(path.dirname(abs), {recursive: true}); await fs.writeFile(abs, body); };
  await write('Source/Base.h', 'UCLASS()\nclass GAME_API ABase : public UObject {\n  GENERATED_BODY()\npublic:\n  UFUNCTION() virtual void Tick(float Dt);\n};');
  await write('Source/Hero.h', 'UCLASS(Blueprintable)\nclass GAME_API AHero : public ABase {\n  GENERATED_BODY()\npublic:\n  virtual void Tick(float Dt) override;\n};\nnamespace A { class FThing {}; }\nnamespace B { class FThing {}; }');
  root = new Context();
  const {ToolRuntime,defineTool} = await import('@deepseek-ai/dsh-tools');
  await root.plugin(ToolRuntime);
  root.provide('systemPrompt', {section() {}, getSectionOrder: () => 1, tools() {}});
  root.provide('workingDirectory', {ensure: async agent => agent?.session?.cwd??workspace, get: session => session?.cwd??workspace});
  const subprocessModule = await import('@deepseek-ai/dsh-subprocess-local');
  await root.plugin(subprocessModule.default);
  await root.plugin(policies);
  await root.plugin(Index, {ttlMs: 100000, excludes: ['Saved']});
  await root.plugin(Symbols);
  await root.plugin(Analytics);
  // Registering the tool half exactly as the preset row would.
  let disposeSymbolQuery;
  const registerTool=root.tools.register.bind(root.tools);
  root.tools.register=definition=>{const dispose=registerTool(definition);if(definition.name==='symbol_query')disposeSymbolQuery=dispose;return dispose;};
  root.provide('fs', {resolve: async p => p, stat: async () => undefined, streamText: async () => []});
  await root.plugin({apply: toolsEntry.apply, inject: toolsEntry.inject, name: 'tool-fs-search'}, {glob: true, grep: false, management: true});
  root.tools.register=registerTool;
  const owner={id:'observed',session:{id:'observed',cwd:workspace,header:{id:'observed',cwd:workspace}},ctx:root};
  const isolated={...owner,id:'isolated',session:{...owner.session,id:'isolated',header:{...owner.session.header,id:'isolated'}}};
  let callCounter=0;
  const invoke=async(name,args,agent=owner,signal=new AbortController().signal)=>{
    const callId='observed-'+(++callCounter);
    const result=await root.tools.execute({name,arguments:args,callId,agent,signal});
    await root.searchIndexAnalyticsStore.ready;
    const view=await root.searchIndexAnalyticsStore.read(agent.session.id);
    return {result,row:view.records.find(row=>row.callId===callId),view};
  };
  const normalized=value=>value.replaceAll('\\','/');
  const names = root.tools.list ? root.tools.list().map(t => t.name) : null;
  const query = args => root.tools.get('symbol_query').execute(args, exec);
  const manage = args => root.tools.get('symbol_index').execute(args, exec);
  const exec = {signal: new AbortController().signal, name: 'symbol_query', callId: 't', agent: {session: {header: {id: 's', cwd: workspace}}}};
  const codeOf = async p => { try { await p; } catch (e) { return e.code; } return 'none'; };

  await check('both tools register through the real ToolRuntime', async () => {
    assert.ok(root.tools.get('symbol_query'), 'symbol_query missing');
    assert.ok(root.tools.get('symbol_index'), 'symbol_index missing');
    assert.ok(root.tools.get('search_index'), 'path index management tool must be unaffected');
    const description=root.tools.get('symbol_query').description;
    assert.match(description,/class\/struct\/enum location in unknown files and structural relationships/);
    assert.match(description,/before project-wide grep/);
    assert.match(description,/Read returned file:line in the source before analysis or edits/);
    assert.match(description,/function bodies, call sites, strings, logs or content outside index coverage/);
    assert.match(description,/On `disabled`\/`not-ready`, explain and fall back to glob\/grep; build only on user request/);
    assert.match(description,/no match applies only to indexed directories/);
    assert.match(description,/`stale`\/`updating` results can locate candidates but require current-source verification/);
  });

  await check('disabled index answers with a clear error, never an empty list', async () => {
    assert.equal(await codeOf(query({action: 'find', symbol: 'AHero'})), 'symbol-index/disabled');
    assert.equal((await manage({action: 'status'})).state, 'disabled');
    assert.match((await manage({action: 'status'})).text, /Settings > Search index/);
    const disabled=await invoke('symbol_query',{action:'find',symbol:'AHero'});
    assert.equal(disabled.result.isError,true);assert.equal(disabled.row.source,'unknown');assert.equal(disabled.row.symbolState,'disabled');assert.equal(disabled.row.reason,'symbol-index/disabled');
    assert.equal(disabled.row.total,null);assert.equal(disabled.row.coverage[0].kind,'unknown');assert.deepEqual(disabled.row.scopePaths,[normalized(workspace)]);
    const status=await invoke('symbol_index',{action:'status'});assert.equal(status.row.source,'live');assert.equal(status.row.action,'status');assert.equal(status.row.symbolState,'disabled');
    assert.equal(status.view.summary.symbolIndexCalls,1);assert.equal(status.view.summary.symbolQueryCalls,1);assert.equal(status.view.summary.searchCalls,1);assert.equal(status.view.summary.symbolsCalls,0);
  });

  await check('enabled but unbuilt: not-ready; build is manual and then queries work', async () => {
    await root.searchIndexPolicies.update(workspace, {extraRoots: [], excludes: ['Saved'], ttlMs: 100000,
      symbols: {enabled: true, provider: 'unreal', sourceDirs: [], callMacros: [], identMacros: []}}, 0);
    assert.equal(await codeOf(query({action: 'find', symbol: 'AHero'})), 'symbol-index/not-ready');
    const unbuilt=await invoke('symbol_query',{action:'find',symbol:'AHero'});assert.equal(unbuilt.row.source,'unknown');assert.equal(unbuilt.row.symbolState,'not-ready');assert.equal(unbuilt.row.reason,'symbol-index/not-ready');assert.equal(unbuilt.row.coverage[0].kind,'unknown');
    const built = await manage({action: 'build'});
    assert.equal(built.state, 'ready'); assert.match(built.text, /2 parsed/);
    const found = await query({action: 'find', symbol: 'AHero'});
    assert.equal(found.total, 1); assert.match(found.text, /AHero \[class\] Source\/Hero\.h:2/);
  });

  await check('derived / bases / methods / overrides / tag filter return evidence', async () => {
    const derived = await query({action: 'derived', symbol: 'ABase', depth: 3});
    assert.match(derived.text, /L1 AHero/);
    const bases = await query({action: 'bases', symbol: 'AHero'});
    assert.match(bases.text, /ABase \(public\) -> resolved/);
    assert.match((await query({action: 'bases', symbol: 'ABase'})).text, /UObject .*external/);
    const overrides = await query({action: 'overrides', symbol: 'ABase', method: 'Tick'});
    assert.match(overrides.text, /HIGH AHero Source\/Hero\.h:5/); assert.match(overrides.text, /explicit-override/);
    assert.match(overrides.text, /does not prove/);
    assert.match((await query({action: 'find', tag: 'UCLASS:Blueprintable'})).text, /AHero/);
    assert.match((await query({action: 'methods', symbol: 'ABase', tag: 'UFUNCTION'})).text, /Tick/);
  });

  await check('same-name symbols return candidates to choose from; unknown names are scoped negatives', async () => {
    const ambiguous = await query({action: 'derived', symbol: 'FThing'});
    assert.equal(ambiguous.candidates.length, 2); assert.match(ambiguous.text, /Repeat the call with a qualified name or file/);
    const missing = await query({action: 'derived', symbol: 'ANope'});
    assert.match(missing.text, /negative result for the indexed directories only/);
  });

  await check('analytics observes actual snapshot totals, negative and ambiguous queries without polluting the path-index rate',async()=>{
    const indexed=await invoke('glob',{pattern:'*.h'});assert.equal(indexed.result.isError,false);assert.equal(indexed.row.source,'index');
    const scan=await invoke('glob',{pattern:'*.h',source:'scan'});assert.equal(scan.result.isError,false);assert.equal(scan.row.source,'scan');
    const baseline=scan.view.summary;
    const observed=[];
    for(const args of [{action:'find',symbol:'AHero',kind:'class'},{action:'bases',symbol:'AHero',file:'Source/Hero.h'},
      {action:'methods',symbol:'ABase',method:'Tick',tag:'UFUNCTION'}, {action:'derived',symbol:'ABase'},
      {action:'overrides',symbol:'ABase',method:'Tick'},{action:'interfaces',symbol:'ABase'},
      {action:'derived',symbol:'ANope'}, {action:'find',namespace:'NoSuchNamespace'}, {action:'derived',symbol:'FThing'}]){
      const call=await invoke('symbol_query',args);observed.push(call);assert.equal(call.result.isError,false,JSON.stringify(call.result));
      assert.equal(call.row.source,'symbols');assert.equal(call.row.action,args.action);assert.equal(call.row.symbolState,'ready');assert.equal(call.row.symbolProvider,'unreal');assert.ok(call.row.snapshotBuiltAt);
      assert.deepEqual(call.row.scopePaths,[normalized(path.join(workspace,'Source'))]);assert.equal(call.row.coverage[0].kind,'indexed-root');assert.equal(call.row.file,undefined);
      assert.equal(call.row.total,call.result.value.total,'analytics follows the action result total, never rendered text');
    }
    assert.equal(observed[0].row.total,1);assert.equal(observed[1].row.total,1,'bases without total uses its actual rows');assert.equal(observed[2].row.total,1);
    assert.equal(observed[6].row.total,0);assert.equal(observed[7].row.total,0);assert.equal(observed[8].row.total,2);assert.equal(observed[8].row.candidates,undefined);
    const managed=await invoke('symbol_index',{action:'status'});assert.equal(managed.row.source,'live');assert.equal(managed.row.coverage[0].kind,'unknown');
    assert.equal(managed.view.summary.indexCalls,baseline.indexCalls);assert.equal(managed.view.summary.indexRate,baseline.indexRate);assert.equal(managed.view.summary.indexRate,.5);
    assert.equal(managed.view.summary.symbolQueryCalls,11);assert.equal(managed.view.summary.symbolsCalls,9);assert.equal(managed.view.summary.symbolsZeroResultCalls,2);assert.equal(managed.view.summary.symbolsResultCalls,7);
    assert.equal(managed.view.summary.symbolIndexCalls,2);assert.equal(managed.view.summary.searchCalls,13);assert.equal(managed.view.summary.symbolFailedCalls,2);
    assert.equal(managed.view.summary.symbolTimedCalls,11);assert.ok(managed.view.summary.symbolDurationMs>=0);
  });

  await check('analytics keeps failure/cancellation intent separate from successful symbols usage',async()=>{
    const baseline=(await root.searchIndexAnalyticsStore.read(owner.session.id)).summary;
    const invalid=await invoke('symbol_query',{action:'overrides',symbol:'ABase'});assert.equal(invalid.result.isError,true);assert.equal(invalid.row.status,'error');assert.equal(invalid.row.source,'symbols');assert.equal(invalid.row.total,null);
    const controller=new AbortController();controller.abort();
    const before=await invoke('symbol_query',{action:'find',symbol:'AHero'},owner,controller.signal);assert.equal(before.row.status,'cancelled');assert.equal(before.row.source,'unknown');assert.equal(before.row.durationMs,null);assert.equal(before.row.coverage[0].kind,'unknown');
    const after=new AbortController();
    const stop=root.on('tools/execute',async(execution,next)=>{const result=await next();if(execution.name==='symbol_query'&&execution.arguments.symbol==='AHero')after.abort();return result;});
    const late=await invoke('symbol_query',{action:'find',symbol:'AHero'},owner,after.signal);stop();
    assert.equal(late.result.error.info.code,'ABORTED');assert.equal(late.row.status,'cancelled');assert.equal(late.row.source,'symbols');assert.equal(late.row.total,null);assert.ok(late.row.durationMs>=0);
    assert.equal(late.view.summary.symbolsCalls,baseline.symbolsCalls);assert.equal(late.view.summary.symbolFailedCalls,baseline.symbolFailedCalls+1);assert.equal(late.view.summary.symbolCancelledCalls,2);
    assert.equal(late.view.summary.symbolTimedCalls,baseline.symbolTimedCalls+2);assert.equal(late.view.summary.symbolQueryCalls,baseline.symbolQueryCalls+3);
    const rejected=await invoke('symbol_query',{action:'nope',symbol:'AHero'});assert.equal(rejected.result.isError,true);assert.equal(rejected.row.source,'unknown');assert.equal(rejected.row.action,undefined,'invalid schema action must not poison the frontend view');
  });

  await check('invalid arguments fail loudly rather than returning partial data', async () => {
    await assert.rejects(query({action: 'nope'}), /"action" must be one of/, 'the runtime schema rejects unknown actions before execute');
    await assert.rejects(query({action: 'find'}), /find needs/);
    await assert.rejects(query({action: 'overrides', symbol: 'ABase'}), /needs `method`/);
    await assert.rejects(query({action: 'derived'}), /needs a symbol/);
  });

  await check('edits mark the snapshot stale and the answer says so', async () => {
    await write('Source/Late.h', 'class ALate : public ABase {};');
    root.symbolIndex.markChanged(workspace);
    const stale = await query({action: 'find', symbol: 'ABase'});
    assert.equal(stale.state, 'stale'); assert.match(stale.text, /may be outdated/);
    const observed=await invoke('symbol_query',{action:'find',symbol:'ABase'});assert.equal(observed.row.symbolState,'stale');assert.equal(observed.row.source,'symbols');
    assert.equal((await query({action: 'find', symbol: 'ALate'})).total, 0, 'the stale snapshot does not include the new file');
    await manage({action: 'build'});
    assert.equal((await query({action: 'find', symbol: 'ALate'})).total, 1);
  });

  await check('output is bounded: large result sets are paged and say they are partial', async () => {
    await write('Source/Kids.h', Array.from({length: 300}, (_, i) => `class AKid${i} : public ABase {};`).join('\n'));
    await manage({action: 'build'});
    const page = await query({action: 'derived', symbol: 'ABase', limit: 5000});
    assert.equal(page.truncated, true);
    assert.ok(Buffer.byteLength(page.text) < 16 * 1024, 'inline text stays within the byte budget');
    assert.match(page.text, /not the complete set/);
    assert.ok(page.total > 200);
    const observed=await invoke('symbol_query',{action:'derived',symbol:'ABase',limit:5000});assert.equal(observed.row.total,observed.result.value.total);assert.ok(observed.row.total>200,'truncated analytics retains the result total, not displayed rows');
  });

  await check('analytics scope comes from executed snapshot directories, excludes missing roots and ignores changed current settings',async()=>{
    await write('Other/Other.h','class AOther {};');await write('NotDirectory','not a directory');
    const current=root.searchIndexPolicies.get(workspace);
    await root.searchIndexPolicies.update(workspace,{...current.policy,symbols:{...current.policy.symbols,sourceDirs:['Source','Other','Missing','NotDirectory']}},current.revision);
    // Exercise a stale snapshot while current policy differs. Merely writing
    // sourceDirs is not part of the extraction signature; notify explicitly.
    root.symbolIndex.markChanged(workspace);
    const old=await invoke('symbol_query',{action:'find',symbol:'ABase'});assert.equal(old.row.symbolState,'stale');assert.deepEqual(old.row.scopePaths,[normalized(path.join(workspace,'Source'))],'current sourceDirs must not rewrite old coverage');
    const built=await invoke('symbol_index',{action:'build'});assert.equal(built.result.isError,false);assert.equal(built.row.source,'live');assert.equal(built.row.action,'build');
    const currentQuery=await invoke('symbol_query',{action:'methods',symbol:'ABase',file:'Source/Base.h'});
    assert.deepEqual(currentQuery.row.scopePaths,[normalized(path.join(workspace,'Source')),normalized(path.join(workspace,'Other'))]);assert.equal(currentQuery.row.file,undefined);
    assert.ok(currentQuery.row.coverage.every(item=>item.kind==='indexed-root'));
    assert.equal(currentQuery.view.summary.indexRate,.5,'source build/query do not change path-index numerator or denominator');
  });

  await check('caller cancellation stops the wait but not the shared build', async () => {
    for (let i = 0; i < 250; i++) await write(`Source/Gen/F${i}.h`, `class AGen${i} : public ABase {}; `.repeat(20));
    root.symbolIndex.markChanged(workspace);
    const controller = new AbortController();
    const running = root.tools.get('symbol_index').execute({action: 'build'}, {...exec, signal: controller.signal}).catch(e => e);
    await new Promise(r => setTimeout(r, 40));
    controller.abort(new Error('caller left'));
    assert.match(String((await running).message), /caller left/);
    assert.equal((await manage({action: 'status'})).state === 'ready' || (await manage({action: 'status'})).state === 'updating' || (await manage({action: 'status'})).state === 'stale', true);
    const joined = await root.symbolIndex.build(workspace);
    assert.equal(joined.status, 'committed');
  });

  await check('clear and cancel behave; cancel with nothing running is a no-op', async () => {
    assert.match((await manage({action: 'cancel'})).text, /No build is running/);
    assert.match((await manage({action: 'clear'})).text, /Source files were not touched/);
    assert.equal((await manage({action: 'status'})).state, 'not-ready');
    assert.ok((await fs.stat(path.join(workspace, 'Source/Hero.h'))).isFile(), 'clear must not touch sources');
  });
  await check('analytics persistence isolates sessions and keeps unknown tool results unknown without saving source or candidates',async()=>{
    // Rebuild fixture after clear so the parallel calls execute real snapshots.
    const built=await invoke('symbol_index',{action:'build'});assert.equal(built.result.isError,false);
    const parallel=await Promise.all([invoke('symbol_query',{action:'find',symbol:'AHero'}),invoke('symbol_query',{action:'find',symbol:'ANope'},isolated)]);
    assert.ok(parallel.every(call=>call.result.isError===false));assert.equal(parallel[1].view.retainedRecords,1);assert.equal(parallel[1].row.source,'symbols');assert.equal(parallel[1].row.total,0);
    disposeSymbolQuery();
    const disposeFake=root.tools.register(defineTool({name:'symbol_query',description:'unobserved official query fixture',parameters:{action:{type:'string',required:true},symbol:{type:'string'}},
      output:{schema:{type:'object',properties:{state:{type:'string'},source:{type:'string'},total:{type:'number'},text:{type:'string'},candidates:{type:'array',items:{type:'string'}}},additionalProperties:false},render:(_args,value)=>[{type:'text',text:value.text}]},
      execute:()=>({state:'ready',source:'symbols',total:99,text:'PRIVATE SOURCE BODY',candidates:['SECRET CANDIDATE FILE']})}));
    const unknown=await invoke('symbol_query',{action:'find',symbol:'AHero'});disposeFake();assert.equal(unknown.result.isError,false);assert.equal(unknown.row.source,'unknown');assert.equal(unknown.row.total,null);assert.equal(unknown.row.symbolState,undefined);
    assert.deepEqual(unknown.row.scopePaths,[normalized(workspace)]);assert.equal(unknown.row.coverage[0].kind,'unknown');
    await root.searchIndexAnalyticsStore.store.save();const file=root.searchIndexAnalyticsStore.store.file;const text=await fs.readFile(file,'utf8');
    assert.ok(!text.includes('PRIVATE SOURCE BODY'));assert.ok(!text.includes('SECRET CANDIDATE FILE'));assert.ok(!text.includes('virtual void Tick'));
    const restored=new AnalyticsStore(file);await restored.load();const own=restored.read(owner.session.id),other=restored.read(isolated.session.id);
    assert.equal(own.symbolsCollectionStartedAt,unknown.view.symbolsCollectionStartedAt);assert.ok(own.records.every(row=>row.sessionId===owner.session.id));assert.equal(other.retainedRecords,1);assert.equal(other.summary.symbolsZeroResultCalls,1);
    assert.equal(own.records.find(row=>row.callId===parallel[0].row.callId).source,'symbols','persisted symbols source cannot turn live');assert.equal(own.summary.indexRate,.5);
    assert.equal(restored.read('old-session').summary.symbolQueryCalls,0);assert.equal(restored.read('old-session').retainedRecords,0);
  });
  console.log('SYMBOL_TOOLS_PASS', pass);
} finally {
  try { await root?.fiber.dispose(); } catch { /* ignore */ }
  await fs.rm(home, {recursive: true, force: true});
}
