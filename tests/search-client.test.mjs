import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildClientText, sourcePath, stylePath} from '../scripts/build-search-client.mjs';

const source = fs.readFileSync(sourcePath, 'utf8');
const css = fs.readFileSync(stylePath, 'utf8');
const bundle = buildClientText(source, css);
const plain = value => JSON.parse(JSON.stringify(value));
const fakeReact = {
  createElement(type, props, ...children) { return {type, props: {...props, children}}; },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
  useId() { return 'test-index'; },
  useMemo(factory) { return factory(); },
  useEffect() {}
};
// A local schema stand-in for unit tests only; parent integration tests use actual Gateway and Zod.
class SchemaStub {
  constructor(validate) { this.validate = validate; }
  parse(value) { this.validate(value); return value; }
  safeParse(value) { try { return {success:true,data:this.parse(value)}; } catch (error) { return {success:false,error}; } }
  constrain(test) { const base=this; return new SchemaStub(value=>{base.parse(value); assert.ok(test(value),'schema constraint');}); }
  min(n) { return this.constrain(value=>(typeof value==='number'?value:value.length)>=n); }
  max(n) { return this.constrain(value=>(typeof value==='number'?value:value.length)<=n); }
  int() { return this.constrain(Number.isInteger); }
  optional() { const base=this; return new SchemaStub(value=>{if(value!==undefined)base.parse(value);}); }
}
const fakeZod = {z:{
  string:()=>new SchemaStub(value=>assert.equal(typeof value,'string')),
  number:()=>new SchemaStub(value=>assert.ok(typeof value==='number'&&Number.isFinite(value))),
  boolean:()=>new SchemaStub(value=>assert.equal(typeof value,'boolean')),
  array:item=>new SchemaStub(value=>{assert.ok(Array.isArray(value));value.forEach(entry=>item.parse(entry));}),
  strictObject:shape=>new SchemaStub(value=>{assert.ok(value&&typeof value==='object'&&!Array.isArray(value));for(const key of Object.keys(value))assert.ok(Object.hasOwn(shape,key),'unknown field');for(const [key,schema]of Object.entries(shape))schema.parse(value[key]);}),
  json:()=>new SchemaStub(value=>{assert.notEqual(JSON.stringify(value),undefined);})
}};
function load(extra = {}) {
  let registration;
  const context = {AbortController, setInterval, clearInterval, setTimeout, clearTimeout, Date, ...extra,
    window: {__ModuleLoader__: {load(value) { registration = value; }}}};
  vm.runInNewContext(bundle, context, {filename: 'search-index/client.js'});
  assert.equal(registration.id, '@local/dsh-search-index');
  const exports = registration.factory(name => {
    assert.ok(['react','zod'].includes(name), 'Only native React and declared external Zod dependencies');
    return name==='react'?fakeReact:fakeZod;
  });
  return exports;
}
const client = load();
function view(workspace = 'D:/ProjectA', changes = {}) {
  return {workspace, knownWorkspaces: ['D:/ProjectA', 'D:/ProjectB'], revision: 3,
    policy: {extraRoots: ['D:/Shared'], excludes: ['node_modules'], ttlMs: 60000},
    roots: [workspace, 'D:/Shared'], indexedRoots: [workspace], missingRoots: ['D:/Shared'],
    indexed: true, building: false, stale: false, configurationMatches: false, writable: true,
    meta: {fileCount: 42, bytes: 1536, builtAt: '2026-10-27T12:00:00Z', buildMs: 150}, ...changes};
}
function sessionRecord(changes = {}) {
  return {id:'record-1',callId:'call-1',rootCallId:'call-1',sessionId:'session-a',tool:'glob',at:1760000000000,
    workspace:'D:/ProjectA',scopePaths:['D:/ProjectA'],directories:['D:/ProjectA'],source:'index',reason:null,total:0,status:'success',durationMs:12,
    coverage:[{path:'D:/ProjectA',kind:'indexed-root'}],pattern:'**/*.ts',...changes};
}
function sessionView(sessionId = 'session-a', changes = {}) {
  return {version:1,sessionId,collectionStartedAt:1760000000000,windowStartedAt:1760000000000,updatedAt:1760000000000,
    retainedRecords:1,droppedRecords:0,truncated:false,persistenceError:null,limit:200,
    summary:{accessCalls:1,searchCalls:1,globCalls:1,grepCalls:0,indexCalls:1,scanCalls:0,liveCalls:0,unknownCalls:0,indexResultCalls:0,
      zeroResultCalls:1,failedCalls:0,cancelledCalls:0,outsideRootCalls:0,excludedDirectoryCalls:0,toolDurationMs:12,searchDurationMs:12,timedCalls:1,indexRate:1},
    directories:[{path:'D:/ProjectA',calls:1,searchCalls:1,outsideRootCalls:0,excludedDirectoryCalls:0,durationMs:12,lastAt:1760000000000}],
    records:[sessionRecord({sessionId})],...changes};
}
function symbolRecord(changes = {}) {
  return sessionRecord({tool:'symbol_query',pattern:undefined,source:'symbols',action:'derived',symbol:'AHero',
    symbolState:'ready',symbolProvider:'unreal',snapshotBuiltAt:'2026-11-11T06:00:00Z',
    scopePaths:['D:/ProjectA/Source'],directories:['D:/ProjectA/Source'],coverage:[{path:'D:/ProjectA/Source',kind:'indexed-root'}],...changes});
}
function symbolView(changes = {}) {
  return sessionView('session-a',{symbolsCollectionStartedAt:1760000005000,summary:{...sessionView().summary,
    symbolQueryCalls:5,symbolIndexCalls:2,symbolsCalls:3,symbolsResultCalls:2,symbolsZeroResultCalls:1,
    symbolFailedCalls:1,symbolCancelledCalls:1,symbolDurationMs:35,symbolTimedCalls:4},
    records:[symbolRecord(),symbolRecord({id:'positive',total:3}),symbolRecord({id:'manage',tool:'symbol_index',action:'status',source:'live',total:null})],...changes});
}
function outsideRow(changes = {}) {
  return {workspace:'D:/ProjectA',path:'D:/Library',calls:8,durationMs:42,timedCalls:7,lastAt:1760000006000,revision:3,status:'available',...changes};
}
function outsideView(rows = [outsideRow()], changes = {}) { return sessionView('session-a', {outsideDirectories:rows,outsideDirectoriesTruncated:false,...changes}); }
const INDEX_TIMING = {indexTimedCalls:0,indexWaitMs:0,indexMatchMs:0,indexRebuiltCalls:0,indexMatchMaxMs:0};
function indexTimingView(changes = {}, recordChanges = {}) {
  return sessionView('session-a', {summary:{...sessionView().summary,...INDEX_TIMING,
    indexCalls:3,indexTimedCalls:3,indexWaitMs:906,indexMatchMs:15,indexRebuiltCalls:1,indexMatchMaxMs:8,indexResultCalls:2,...changes},
    records:[sessionRecord({indexWaitMs:4,indexMatchMs:6,indexRebuilt:false}),...(recordChanges.records??[])],...recordChanges});
}
const ok = value => ({ok: true, value});
function deferred() { let resolve, reject; const promise = new Promise((a,b) => {resolve=a; reject=b;}); return {promise, resolve, reject}; }
function controller(remote, options = {}) { return new client.SearchIndexController(remote, {pollMs: 0, ...options}); }
function waitForState(controller, predicate) {
  if (predicate(controller.state)) return Promise.resolve();
  return new Promise((resolve,reject) => {
    const off=controller.subscribe(()=>{if(predicate(controller.state)){off();resolve();}else if(controller.state.error){off();reject(new Error(controller.state.error.key));}});
  });
}

function expand(element) {
  if (element === null || element === undefined || typeof element !== 'object') return element;
  if (Array.isArray(element)) return element.map(expand);
  if (typeof element.type === 'function') return expand(element.type(element.props));
  return {...element, props: {...element.props, children: element.props.children.map(expand)}};
}
function text(element) {
  if (element === null || element === undefined || element === false) return '';
  if (typeof element === 'string' || typeof element === 'number') return String(element);
  if (Array.isArray(element)) return element.map(text).join(' ');
  return text(element.props.children);
}
function elements(element, predicate, result = []) {
  if (Array.isArray(element)) element.forEach(child => elements(child, predicate, result));
  else if (element && typeof element === 'object' && element.props) {
    if (predicate(element)) result.push(element);
    elements(element.props.children, predicate, result);
  }
  return result;
}

test('builder parses factory body, exports native client contract and embeds scoped styles', () => {
  assert.ok(!/^\s*(?:import|export)\s/m.test(source));
  assert.match(bundle, /window\.__ModuleLoader__\.load\(/);
  assert.match(bundle, /return module\.exports/);
  assert.deepEqual(plain(client.inject), ['slots', 'locale', 'typert', 'remote']);
  assert.equal(typeof client.apply, 'function');
  assert.equal(typeof client.SearchIndexController, 'function');
  assert.match(bundle, /data-plugin-css/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /\.dsh-search-index\s*\{\s*box-sizing:\s*border-box;/, 'session root width includes padding to avoid viewport overflow');
  assert.ok(!/^ +$/m.test(bundle), 'generated blank lines must not introduce trailing whitespace');
  assert.throws(() => buildClientText('import React from "react";', ''), /factory body/);
});

test('apply awaits Gateway $mount installing strict descriptors AND namespace before settings injection', async () => {
  const order = [], registered = [], cleanups = [], dictionaries = [];
  const mounting = deferred();
  let instance, unmounts = 0;
  const tags = [];
  const document = {
    querySelector() { return tags[0] || null; },
    createElement() { return {dataset: {}, remove() { tags.splice(tags.indexOf(this), 1); }}; },
    head: {appendChild(tag) { tags.push(tag); }}
  };
  const api = load({document});
  const ctx = {
    effect(callback, name) { order.push(name); const off = callback(); if (typeof off === 'function') cleanups.push(off); },
    locale: {bind(ns) { assert.equal(ns, 'settings.searchIndex'); return key => api.locales.zh[key]; }, register(ns, values) { dictionaries.push({ns, values}); return () => {}; }},
    typert: {remotes: {register() { assert.fail('Direct Typert registration does not install a remote namespace. Use Gateway $mount.'); }}},
    remote: {$mount:async spec => {
      order.push('mount-started');
      // Match the real Gateway's requireStrictInputs guard; source-JSON is not accepted.
      for(const descriptor of spec.descriptors)for(const parameter of descriptor.parameters)assert.equal(parameter.codec.mode,'strict');
      await mounting.promise;
      registered.push(spec);
      if (spec.package.endsWith('/settings')) ctx.remote.searchIndexSettings = {read:async()=>ok(view())};
       else ctx.remote.searchIndexAnalytics = {read:async()=>ok(sessionView())};
      order.push('namespace-mounted');
      return async()=>{unmounts++;delete ctx.remote[spec.package.endsWith('/settings')?'searchIndexSettings':'searchIndexAnalytics'];};
    }},
    slots: {
      inject(name, callback) { assert.ok(['settings.section','conversation.view'].includes(name)); callback(); },
      register(options, page) {
        assert.equal(options.id, 'search-index'); assert.equal(options.label(), '搜索索引');
        if(options.name==='settings.section') { assert.equal(options.order,25); assert.equal(page,api.IndexPage); instance=options.inject().controller; }
        else { assert.equal(options.name,'conversation.view'); assert.equal(options.order,30); assert.equal(page,api.SessionSearchPage);
          const props=options.inject('session-b'); assert.equal(props.analyticsRemote,ctx.remote.searchIndexAnalytics);
          assert.equal(props.settingsRemote,ctx.remote.searchIndexSettings);
           assert.equal(Object.hasOwn(props,'sessionId'),false,'Official session scope supplies sessionId; never shadow it'); }
        return () => {};
      }
    },
    inject(dependencies, callback) { order.push('remote-injected');
      const namespace=dependencies[0]; assert.ok(['remote.searchIndexSettings','remote.searchIndexAnalytics'].includes(namespace));
      assert.deepEqual(plain(dependencies),namespace.endsWith('Settings')?['remote.searchIndexSettings']:['remote.searchIndexAnalytics','remote.searchIndexSettings'],
        'Conversation slot must declare both captured remote dependencies; sibling injections do not grant access');
      assert.equal(registered.length,namespace.endsWith('Settings')?1:2);
      const permitted=new Set(dependencies.map(name=>name.slice('remote.'.length)));
      const remote=new Proxy(ctx.remote,{get(target,key){assert.ok(permitted.has(key),'Remote namespace must be explicitly injected');return target[key];}});
      for(const name of permitted)assert.ok(ctx.remote[name],'Namespace must exist before injection');
      callback({...ctx,remote}); }
  };
  const applying = api.apply(ctx);
  assert.equal(instance,undefined);
  assert.equal(ctx.remote.searchIndexSettings,undefined);
  assert.equal(order.includes('remote-injected'),false);
  mounting.resolve();
  const disposeMount = await applying;
  assert.ok(order.indexOf('namespace-mounted') < order.indexOf('remote-injected'));
  assert.equal(registered[0].package, '@local/dsh-search-index/settings');
  assert.equal(dictionaries.length, 1);
  assert.equal(tags.length, 1);
  assert.equal(tags[0].dataset.pluginCss, '@local/dsh-search-index/settings.css');
  assert.equal(tags[0].textContent, css);
  for (const d of registered[0].descriptors) {
    assert.equal(d.namespace, 'searchIndexSettings'); assert.equal(d.service, 'searchIndexSettings');
    assert.equal(d.id, `@local/dsh-search-index/settings#searchIndexSettings/${d.method}`);
    assert.deepEqual(plain(d.invocation), {kind: 'direct'});
    assert.equal(d.parameters.length,1);
    const parameter = d.parameters[0];
    assert.equal(parameter.name,'request');assert.equal(parameter.wire,'request');assert.equal(parameter.source,'json');
    assert.equal(parameter.codec.mode,'strict');
    assert.equal(parameter.codec.typeSymbol,`@local/dsh-search-index/settings#${d.method}Request`);
    assert.equal(typeof parameter.codec.create,'function');
    assert.equal(d.result.mode,'strict');assert.equal(d.result.typeSymbol,'@local/dsh-search-index/settings#View');
    assert.equal(d.result.create().safeParse(view()).success,true);
    assert.equal(Boolean(d.cancellation), ['rebuild', 'symbolBuild'].includes(d.method));
    if (d.cancellation) assert.equal(d.cancellation.parameter, 'signal');
  }
  assert.equal(registered[1].package,'@local/dsh-search-index/analytics');
   assert.equal(registered[1].descriptors[0].cancellation.parameter,'signal');
   await disposeMount();assert.equal(unmounts,2);assert.equal(ctx.remote.searchIndexSettings,undefined);assert.equal(ctx.remote.searchIndexAnalytics,undefined);
  cleanups.reverse().forEach(off => off());
  assert.equal(tags.length, 0);
  assert.equal(instance.disposed, true);
});

test('strict descriptor schemas cover optional read, required actions, optimistic save and host policy limits', () => {
  const schema = method=>client.descriptors.find(d=>d.method===method).parameters[0].codec.create();
  assert.equal(schema('read').safeParse({}).success,true);
  assert.equal(schema('read').safeParse({workspace:'D:/ProjectA'}).success,true);
  assert.equal(schema('read').safeParse({workspace:42}).success,false);
  assert.equal(schema('read').safeParse({unknown:true}).success,false);
  assert.deepEqual(plain(client.descriptors.map(d=>d.method)),['read','save','rebuild','clear','cancel','symbolBuild','symbolCancel','symbolClear','addRoot']);
  for(const method of ['clear','cancel','rebuild','symbolBuild','symbolCancel','symbolClear']){
    assert.equal(schema(method).safeParse({workspace:'D:/ProjectA'}).success,true);
    assert.equal(schema(method).safeParse({}).success,false);
    assert.equal(schema(method).safeParse({workspace:'D:/ProjectA',unexpected:true}).success,false);
  }
  const request={workspace:'D:/ProjectA',expectedRevision:3,policy:{extraRoots:['D:/Shared'],excludes:['node_modules'],ttlMs:1000}};
  assert.equal(schema('save').safeParse(request).success,true);
  for(const expectedRevision of [-1,1.5])assert.equal(schema('save').safeParse({...request,expectedRevision}).success,false);
  for(const ttlMs of [999,86400001,1000.5])assert.equal(schema('save').safeParse({...request,policy:{...request.policy,ttlMs}}).success,false);
  assert.equal(schema('save').safeParse({...request,policy:{...request.policy,extraRoots:Array(33).fill('D:/Shared')}}).success,false);
  assert.equal(schema('save').safeParse({...request,policy:{...request.policy,excludes:Array(65).fill('cache')}}).success,false);
  assert.equal(schema('save').safeParse({...request,policy:{...request.policy,unexpected:true}}).success,false);
});

test('Chinese and English dictionaries cover identical keys and page labels', async () => {
  assert.deepEqual(Object.keys(client.locales.en).sort(), Object.keys(client.locales.zh).sort());
  const c = controller({read: async () => ok(view())});
  await c.refresh();
  for (const language of ['en', 'zh']) {
    const t = key => { assert.ok(client.locales[language][key], key); return client.locales[language][key]; };
    const page = expand(client.IndexPage({t, controller: c}));
    const content = text(page);
    for (const key of ['title','workspacePath','extraRoots','excludes','ttl','configuredRoots','actualRoots','missingRoots','fileCount','bytes','updatedAt']) assert.ok(content.includes(t(key)), key);
    assert.ok(content.includes('D:/ProjectA'));
    assert.ok(content.includes('1.5 KiB'));
    const labels = elements(page, e => e.type === 'label');
    const inputs = elements(page, e => ['input','textarea','select'].includes(e.type));
    for (const input of inputs) assert.ok(labels.some(label => label.props.htmlFor === input.props.id));
    assert.equal(elements(page, e => e.type === 'button').filter(e => e.props.disabled === false).length > 0, true);
  }
  c.dispose();
});

test('initial read uses host cwd request {}, preserves editable absolute path on refresh', async () => {
  const requests = [];
  const c = controller({read: async request => { requests.push(plain(request)); return ok(view()); }});
  await c.refresh();
  assert.deepEqual(requests[0], {});
  assert.equal(c.state.workspace, 'D:/ProjectA');
  assert.deepEqual(plain(c.state.knownWorkspaces), ['D:/ProjectA','D:/ProjectB']);
  c.editWorkspacePath('D:/CustomProject');
  await c.refresh();
  assert.equal(c.state.pathInput, 'D:/CustomProject');
  assert.deepEqual(requests[1], {workspace:'D:/ProjectA'});
  c.dispose();
});

test('source symbol settings: off by default, provider required, legacy saves unchanged', async () => {
  const providers = [{id: 'unreal', label: 'Unreal Engine project', language: 'cpp', defaultSourceDirs: ['Source', 'Plugins'], extensions: ['.h']},
    {id: 'cpp', label: 'Generic C++ project', language: 'cpp', defaultSourceDirs: ['src'], extensions: ['.h']}];
  const saves = [];
  const c = controller({read: async () => ok(view('D:/ProjectA', {symbolProviders: providers, suggestedProvider: 'unreal',
    policy: {extraRoots: ['D:/Shared'], excludes: ['node_modules'], ttlMs: 60000, symbols: {enabled: false, provider: '', sourceDirs: [], callMacros: [], identMacros: []}}})),
  save: async request => {saves.push(plain(request)); return ok(view('D:/ProjectA', {revision: 4, symbolProviders: providers, policy: request.policy}));}});
  await c.refresh();
  assert.equal(c.state.draft.symbolsEnabled, false);
  assert.equal(c.state.dirty, false);
  // Untouched symbol settings are not added to a saved policy.
  c.edit('ttlSeconds', '30');
  assert.equal('symbols' in client.validateDraft(c.state.draft).policy, false);
  // Enabling without a project type is refused before any request.
  c.edit('symbolsEnabled', true);
  assert.equal(await c.save(), false);
  assert.equal(c.state.error.key, 'error.symbolsProvider'); assert.equal(saves.length, 0);
  await c.edit('symbolsProvider', 'unreal');
  assert.equal(saves.length, 1, 'selecting the project type automatically persists the enabled source index');
  assert.equal(saves[0].policy.ttlMs, 60000, 'source autosave must not submit unsaved path settings');
  assert.equal(c.state.draft.ttlSeconds, '30');
  c.edit('symbolsDirs', 'Source\n./Plugins/\n../escape');
  assert.equal(client.validateDraft(c.state.draft).error, 'error.symbolsDirs');
  for (const dir of ['/abs', 'C:/x', 'a/*', 'a/../b']) assert.equal(client.validateDraft({...c.state.draft, symbolsDirs: dir}).error, 'error.symbolsDirs', dir);
  c.edit('symbolsDirs', 'Source\nPlugins');
  c.edit('symbolsCallMacros', 'J3_INIT_VALUE\n1BAD');
  assert.equal(client.validateDraft(c.state.draft).error, 'error.symbolsMacros');
  c.edit('symbolsCallMacros', 'J3_INIT_VALUE');
  assert.equal(await c.saveSymbols(), true);
  assert.deepEqual(saves[1].policy.symbols, {enabled: true, provider: 'unreal', sourceDirs: ['Source', 'Plugins'], callMacros: ['J3_INIT_VALUE'], identMacros: []});
  assert.equal(c.state.dirty, true, 'path draft still awaits its own explicit save');
  assert.equal(await c.save(), true);
  assert.equal(c.state.dirty, false);
  // The page offers the project type list and the one-click suggestion.
  const page = expand(client.IndexPage({t: key => client.locales.en[key] || key, controller: controller({read: async () => ok(view('D:/ProjectA', {symbolProviders: providers, suggestedProvider: 'unreal'}))})}));
  assert.ok(text(page).includes('Source symbol index'));
  c.dispose();
});

test('source index build/cancel/clear: manual only, guarded, and shown with status', async () => {
  const providers = [{id: 'unreal', label: 'Unreal Engine project', language: 'cpp', defaultSourceDirs: ['Source'], extensions: ['.h']}];
  const on = {enabled: true, provider: 'unreal', sourceDirs: [], callMacros: [], identMacros: []};
  const status = (changes = {}) => ({state: 'ready', building: false, progress: null, lastError: null, provider: 'unreal', sizeBytes: 4096,
    snapshot: {builtAt: '2026-11-11T02:00:00Z', files: 10, symbols: 25, skippedFiles: 2, failedFiles: 0, filesWithParseErrors: 1, missingDirs: ['Plugins'], sourceDirs: ['Source'], configChanged: false}, ...changes});
  const calls = [];
  const remote = {read: async () => ok(view('D:/ProjectA', {symbolProviders: providers, policy: {extraRoots: [], excludes: [], ttlMs: 60000, symbols: on}, symbolStatus: status()})),
    symbolBuild: async request => { calls.push(['build', plain(request)]); return ok(view('D:/ProjectA', {symbolProviders: providers, policy: {extraRoots: [], excludes: [], ttlMs: 60000, symbols: on}, symbolStatus: status({state: 'ready'})})); },
    symbolCancel: async () => { calls.push(['cancel']); return ok(view('D:/ProjectA', {symbolProviders: providers, policy: {extraRoots: [], excludes: [], ttlMs: 60000, symbols: on}, symbolStatus: status()})); },
    symbolClear: async () => { calls.push(['clear']); return ok(view('D:/ProjectA', {symbolProviders: providers, policy: {extraRoots: [], excludes: [], ttlMs: 60000, symbols: on}, symbolStatus: status({state: 'not-ready', snapshot: null})})); }};
  const c = controller(remote, {confirm: async () => true});
  await c.refresh();
  assert.equal(calls.length, 0, 'reading status never builds');
  const page = text(expand(client.IndexPage({t: key => client.locales.en[key] || key, controller: c})));
  assert.ok(page.includes('Ready') && page.includes('Plugins'), 'status and missing directories are shown');
  // An invalid pending edit blocks building: no invalid policy is sent.
  c.edit('symbolsDirs', '../escape');
  assert.equal(await c.symbolBuild(), false); assert.equal(calls.length, 0);
  c.edit('symbolsDirs', '');
  assert.equal(await c.symbolBuild(), true);
  assert.deepEqual(calls[0], ['build', {workspace: 'D:/ProjectA'}]);
  assert.equal(await c.symbolClear(), true);
  assert.equal(calls[1][0], 'clear');
  // Disabled in saved settings: no build.
  const off = controller({read: async () => ok(view('D:/ProjectA', {symbolProviders: providers, symbolStatus: status({state: 'disabled', snapshot: null})})),
    symbolBuild: async () => { throw new Error('Must not build'); }});
  await off.refresh();
  assert.equal(await off.symbolBuild(), false);
  // Read-only viewers cannot act.
  const ro = controller({read: async () => ok(view('D:/ProjectA', {writable: false, symbolProviders: providers, policy: {extraRoots: [], excludes: [], ttlMs: 60000, symbols: on}, symbolStatus: status()})),
    symbolBuild: async () => { throw new Error('Must not build'); }, symbolClear: async () => { throw new Error('Must not clear'); }});
  await ro.refresh();
  assert.equal(await ro.symbolBuild(), false); assert.equal(await ro.symbolClear(), false);
  // An older Host without the service sends no symbolStatus: no controls, no crash.
  const old = controller({read: async () => ok(view('D:/ProjectA', {symbolProviders: providers}))});
  await old.refresh();
  assert.equal(await old.symbolBuild(), false);
  assert.ok(!text(expand(client.IndexPage({t: key => client.locales.en[key] || key, controller: old}))).includes('Build source index'));
  for (const x of [c, off, ro, old]) x.dispose();
});

test('automatic source updates are opt-in, strict, and immediately saved without unfinished path drafts', async () => {
  const schema = client.descriptors.find(d => d.method === 'save').parameters[0].codec.create();
  const calls = [];
  const c = controller({read: async () => ok(sourceView()), save: async request => {
    calls.push(plain(request)); return ok(sourceView({revision: 3 + calls.length, policy: request.policy}));
  }});
  await c.refresh();
  assert.equal(c.state.draft.symbolsAutoUpdate, false, 'legacy policy defaults off');
  c.edit('excludes', 'unfinished/path'); c.edit('ttlSeconds', 'invalid');
  assert.equal(await c.edit('symbolsAutoUpdate', true), true);
  assert.equal(calls.length, 1, 'checkbox bypasses text debounce');
  assert.equal(calls[0].policy.symbols.autoUpdate, true);
  assert.equal(calls[0].policy.ttlMs, 60000); assert.deepEqual(calls[0].policy.excludes, []);
  assert.equal(c.state.draft.ttlSeconds, 'invalid'); assert.equal(c.state.draft.excludes, 'unfinished/path');
  assert.equal(schema.safeParse(calls[0]).success, true);
  for (const autoUpdate of ['true', 1, null]) {
    assert.equal(schema.safeParse({...calls[0], policy: {...calls[0].policy, symbols: {...calls[0].policy.symbols, autoUpdate}}}).success, false);
    assert.equal(client.validateDraft({...c.state.baseDraft, symbolsAutoUpdate: autoUpdate}).error, 'error.symbolsAutoUpdate');
  }
  assert.equal(await c.edit('symbolsAutoUpdate', false), true);
  assert.equal(calls.length, 2); assert.equal(calls[1].policy.symbols.autoUpdate ?? false, false);
  assert.equal(c.state.draft.symbolsAutoUpdate, false); assert.equal(c.state.dirty, true);
  c.dispose();
});

test('automatic opt-out during an in-flight opt-in is persisted with the next revision', async () => {
  const first = deferred(), calls = [];
  const c = controller({read: async () => ok(sourceView()), save: request => {
    calls.push(plain(request));
    return calls.length === 1 ? first.promise : Promise.resolve(ok(sourceView({revision: 5, policy: request.policy})));
  }});
  await c.refresh(); c.edit('extraRoots', 'D:/UnfinishedDraft');
  const on = c.edit('symbolsAutoUpdate', true);
  const off = c.edit('symbolsAutoUpdate', false);
  assert.equal(calls.length, 1); assert.equal(c.state.draft.symbolsAutoUpdate, false);
  first.resolve(ok(sourceView({revision: 4, policy: calls[0].policy})));
  await Promise.all([on, off]);
  assert.equal(calls.length, 2); assert.deepEqual(calls.map(call => call.expectedRevision), [3, 4]);
  assert.equal(calls[1].policy.symbols.autoUpdate ?? false, false);
  assert.equal(c.state.expectedRevision, 5); assert.equal(c.symbolsDirty(), false);
  assert.equal(c.state.draft.extraRoots, 'D:/UnfinishedDraft'); c.dispose();
});

test('automatic update toggle reflects saved opt-in, source-off and legacy Host capability', async () => {
  const c = controller({read: async () => ok(sourceView())}); await c.refresh();
  const autoUpdate = {enabled: true, state: 'waiting-first-build', lastCheckedAt: null, nextUpdateAt: null, lastError: null, pauseReason: null};
  for (const language of ['zh', 'en']) {
    const t = key => client.locales[language][key] || key;
    let page = expand(client.IndexPage({t, controller: c}));
    let toggle = elements(page, e => e.type === 'input' && e.props.id?.endsWith('sym-auto-update'))[0];
    assert.equal(toggle.props.disabled, true); assert.ok(text(page).includes(t('symbolsAutoUnavailable')));
    c.accept(sourceView({policy: {...sourceView().policy, symbols: {...sourceView().policy.symbols, autoUpdate: true}},
      symbolStatus: {...sourceView().symbolStatus, autoUpdate}}), true, 'read');
    page = expand(client.IndexPage({t, controller: c}));
    toggle = elements(page, e => e.type === 'input' && e.props.id?.endsWith('sym-auto-update'))[0];
    assert.equal(toggle.props.checked, true); assert.equal(toggle.props.disabled, false);
    assert.ok(text(page).includes(t('symbolsAutoState.waiting-first-build'))); assert.ok(text(page).includes(t('symbolsAutoUpdateHint')));
    assert.ok(toggle.props['aria-describedby']);
    c.accept(sourceView({policy: {...sourceView().policy, symbols: {...sourceView().policy.symbols, enabled: false, autoUpdate: true}},
      symbolStatus: {...sourceView().symbolStatus, state: 'disabled', autoUpdate: {...autoUpdate, state: 'off'}}}), true, 'read');
    page = expand(client.IndexPage({t, controller: c}));
    toggle = elements(page, e => e.type === 'input' && e.props.id?.endsWith('sym-auto-update'))[0];
    assert.equal(toggle.props.disabled, true); assert.equal(toggle.props.checked, true, 'source off retains user preference');
    c.accept(sourceView(), true, 'read');
  }
  c.dispose();
});

test('background checking and queued updates can be cancelled without starting a manual build', async () => {
  let cancelled = 0;
  const c = controller({read: async () => ok(sourceView()), symbolCancel: async () => {
    cancelled++; return ok(sourceView());
  }}); await c.refresh();
  for (const state of ['checking', 'scheduled', 'updating']) {
    c.accept(sourceView({symbolStatus: {...sourceView().symbolStatus,
      autoUpdate: {enabled: true, state, lastCheckedAt: 1760000000000, nextUpdateAt: 1760000002000, lastError: null, pauseReason: null}}}), true, 'poll');
    const page = expand(client.IndexPage({t: key => client.locales.zh[key] || key, controller: c}));
    const cancel = elements(page, e => e.type === 'button' && text(e) === client.locales.zh.symbolsCancel)[0];
    assert.equal(cancel.props.disabled, false);
    assert.equal(await c.symbolCancel(), true);
  }
  assert.equal(cancelled, 3); assert.equal(await c.symbolCancel(), false); c.dispose();
});

test('background status presents errors and pause recovery without duplicate alerts', async () => {
  const c = controller({read: async () => ok(sourceView())}); await c.refresh();
  for (const language of ['zh', 'en']) {
    const t = key => client.locales[language][key] || key;
    c.accept(sourceView({symbolStatus: {...sourceView().symbolStatus, lastError: 'Synthetic worker failure',
      autoUpdate: {enabled: true, state: 'paused', lastCheckedAt: 1760000000000, nextUpdateAt: null, lastError: 'Synthetic worker failure', pauseReason: 'failed'}}}), true, 'poll');
    let page = expand(client.IndexPage({t, controller: c}));
    assert.ok(text(page).includes(t('symbolsAutoPaused'))); assert.ok(text(page).includes(t('symbolsAutoPause.failed')));
    assert.equal(elements(page, e => e.props.role === 'alert' && text(e).includes('Synthetic worker failure')).length, 1);
    c.accept(sourceView({symbolStatus: {...sourceView().symbolStatus,
      autoUpdate: {enabled: true, state: 'idle', lastCheckedAt: 1760000000000, nextUpdateAt: null, lastError: 'Synthetic check failure', pauseReason: null}}}), true, 'poll');
    page = expand(client.IndexPage({t, controller: c}));
    assert.ok(text(page).includes(t('symbolsAutoError'))); assert.ok(text(page).includes('Synthetic check failure'));
  }
  c.dispose();
});

function sourceView(changes = {}) {
  return view('D:/ProjectA', {policy: {extraRoots: ['D:/Shared'], excludes: [], ttlMs: 60000,
    symbols: {enabled: true, provider: 'unreal', sourceDirs: [], callMacros: [], identMacros: []}},
    symbolProviders: [{id: 'unreal', label: 'Unreal Engine project', language: 'cpp', defaultSourceDirs: ['Source']}],
    symbolStatus: {state: 'not-ready', building: false, progress: null, snapshot: null, lastError: null}, ...changes});
}

test('source autosave is debounced, preserves concurrent edits and revisions, and build waits for persistence', async () => {
  const first = deferred(), saves = [], builds = [];
  let timer, cleared = 0;
  const c = controller({read: async () => ok(sourceView()),
    save: async request => {saves.push(plain(request)); return saves.length === 1 ? first.promise : ok(sourceView({revision: 5, policy: request.policy}));},
    symbolBuild: async request => {builds.push(plain(request));return ok(sourceView({revision: 5, policy: saves.at(-1).policy}));}},
    {setTimeout: callback => {timer = callback; return 7;}, clearTimeout: id => {assert.equal(id, 7);cleared++;}});
  await c.refresh();
  c.edit('ttlSeconds', 'invalid unfinished path draft');
  c.edit('symbolsDirs', 'Source');
  assert.equal(saves.length, 0);
  timer();
  assert.equal(saves.length, 1);
  assert.equal(c.state.symbolSaving, true);
  c.edit('symbolsDirs', 'Source\nPlugins');
  const build = c.symbolBuild();
  assert.equal(builds.length, 0, 'first build click waits for in-flight autosave');
  first.resolve(ok(sourceView({revision: 4, policy: saves[0].policy})));
  assert.equal(await build, true);
  assert.equal(saves.length, 2);
  assert.deepEqual(saves.map(s => s.expectedRevision), [3, 4]);
  assert.deepEqual(saves[1].policy.symbols.sourceDirs, ['Source', 'Plugins']);
  assert.equal(saves[1].policy.ttlMs, 60000);
  assert.equal(c.state.draft.ttlSeconds, 'invalid unfinished path draft');
  assert.equal(c.state.expectedRevision, 5);
  assert.equal(c.symbolsDirty(), false);
  assert.equal(c.state.dirty, true);
  assert.equal(c.state.symbolSaving, false);
  assert.equal(builds.length, 1);
  assert.ok(cleared > 0);
  await c.dispose();
});

test('source autosave handles errors without losing edits, does not overwrite on polling, and never builds', async () => {
  const saves = [], poll = deferred();
  let rejectSave = true;
  const c = controller({read: async () => ok(sourceView()), save: async request => {
    saves.push(plain(request));
    return rejectSave ? {ok: false, error: 'settings changed in another window'} : ok(sourceView({revision: 4, policy: request.policy}));
  }});
  await c.refresh();
  c.edit('symbolsDirs', '../invalid');
  assert.equal(await c.saveSymbols(), false);assert.equal(saves.length, 0);
  c.edit('symbolsDirs', 'Source');
  assert.equal(await c.saveSymbols(), false);
  assert.equal(c.state.error.key, 'error.remote');
  assert.equal(c.state.draft.symbolsDirs, 'Source');assert.equal(c.state.expectedRevision, 3);
  await c.poll();
  assert.equal(c.state.draft.symbolsDirs, 'Source');assert.equal(c.state.expectedRevision, 3);
  c.remote.read = () => poll.promise;
  const staleRead = c.poll();
  rejectSave = false;
  assert.equal(await c.saveSymbols(), true);
  poll.resolve(ok(sourceView()));await staleRead;
  assert.equal(c.state.expectedRevision, 4);assert.equal(c.state.view.revision, 4);
  assert.equal(c.state.error, null);assert.equal(c.symbolsDirty(), false);
  await c.dispose();
});

test('source autosave flushes on tab cleanup/disposal and workspace switch, without leaking edits to another workspace', async () => {
  const pending = deferred(), saves = [];
  const c = controller({read: async request => ok(sourceView({workspace: request.workspace || 'D:/ProjectA'})),
    save: async request => {saves.push(plain(request));return pending.promise;}});
  await c.refresh();c.edit('symbolsDirs', 'Source');
  const switching = c.selectWorkspace('D:/ProjectB');
  assert.equal(c.state.workspace, 'D:/ProjectA');
  pending.resolve(ok(sourceView({revision: 4, policy: saves[0].policy})));
  assert.equal(await switching, true);
  assert.equal(c.state.workspace, 'D:/ProjectB');assert.equal(c.state.draft.symbolsDirs, '');
  assert.equal(saves[0].workspace, 'D:/ProjectA');
  await c.dispose();
  for (const cleanup of ['deactivate', 'dispose']) {
    const save = deferred(), sent = [];
    const d = controller({read: async () => ok(sourceView()), save: request => {sent.push(plain(request));return save.promise;}});
    await d.refresh();d.edit('symbolsDirs', 'Source');
    const retiring = d[cleanup]();
    assert.equal(sent.length, 1, `${cleanup} flushes the pending valid text field`);
    save.resolve(ok(sourceView({revision: 4, policy: sent[0].policy})));await retiring;
    assert.equal(d.state.view.revision, 4);assert.equal(d.symbolsDirty(), false);
    if (cleanup === 'deactivate') await d.dispose();
    assert.equal(d.disposed, true);
  }
});

test('source build polls independently, ignores late responses, shows live metrics and keeps cancel outside disabled fieldsets', async () => {
  const build = deferred(), read = deferred();let ticks, reads = 0, signal;
  const c = controller({read: () => {reads++;return reads === 1 ? Promise.resolve(ok(sourceView())) : read.promise;},
    symbolBuild: (_request, s) => {signal = s;return build.promise;},
    symbolCancel: async () => ok(sourceView())},
    {pollMs: 1000, setInterval: callback => {ticks = callback;return 1;}, clearInterval: () => {}});
  const cleanup = c.activate();await waitForState(c, state => state.view && !state.busy);
  const running = c.symbolBuild();await Promise.resolve();
  assert.equal(c.state.busy, 'symbolBuild');
  let page = expand(client.IndexPage({t: key => client.locales.en[key] || key, controller: c}));
  assert.ok(text(page).includes('First build running'), 'optimistic build status before first polling reply');
  const cancel = elements(page, element => element.type === 'button' && text(element).includes('Cancel parsing'))[0];
  assert.equal(cancel.props.disabled, false);
  const disabledFieldsets = elements(page, element => element.type === 'fieldset' && element.props.disabled);
  assert.ok(disabledFieldsets.length > 0);
  assert.ok(disabledFieldsets.every(fieldset => !elements(fieldset, element => element === cancel).length), 'cancel is not effectively disabled by an ancestor');
  const polling = ticks();
  await ticks();assert.equal(reads, 2, 'no overlapping polls during a pending read');
  read.resolve(ok(sourceView({symbolStatus: {state: 'building', building: true, startedAt: Date.now() - 100000,
    progress: {phase: 'parse', done: 3, total: 10, parsed: 3, symbols: 8, elapsedMs: 1234}, snapshot: null, lastError: null}})));
  await polling;
  assert.equal(c.state.busy, 'symbolBuild');
  page = expand(client.IndexPage({t: key => client.locales.en[key] || key, controller: c}));
  assert.ok(text(page).includes('1.2 s'), 'live duration uses host monotonic elapsed rather than client clock');
  assert.ok(text(page).includes('Parsing source files'));
  c.remote.read = () => Promise.resolve(ok(sourceView()));
  assert.equal(await c.symbolCancel(), true);assert.equal(signal.aborted, true);
  build.resolve(ok(sourceView({symbolStatus: {state: 'ready', building: false, snapshot: null}})));await running;
  assert.equal(c.state.view.symbolStatus.state, 'not-ready');
  assert.equal(c.state.busy, null);
  await cleanup();await c.dispose();
});

test('checkbox is scoped to fixed width and bilingual source fields flush on blur without requiring Save', async () => {
  assert.match(css, /input:not\(\[type="checkbox"\]\)/);
  assert.match(css, /input\[type="checkbox"\][^{]*\{[^}]*width: 16px/);
  const c = controller({read: async () => ok(sourceView())});await c.refresh();
  const page = expand(client.IndexPage({t: key => client.locales.zh[key] || key, controller: c}));
  assert.ok(text(page).includes('UE 项目'));assert.ok(text(page).includes('无需点击保存按钮'));
  assert.ok(!text(page).includes('请先保存配置'));
  const checkbox = elements(page, e => e.type === 'input' && e.props.type === 'checkbox')[0];
  assert.equal(checkbox.props.checked, true);
  for (const suffix of ['sym-dirs', 'sym-call', 'sym-ident']) {
    const field = elements(page, e => e.type === 'textarea' && e.props.id.endsWith(suffix))[0];
    assert.equal(typeof field.props.onBlur, 'function');
  }
  await c.dispose();
});

test('policy validates host limits, absolute roots, directory basenames and TTL milliseconds', () => {
  const draft = {extraRoots:'D:/Shared\nD:/Shared\n /opt/shared ', excludes:'node_modules\n.git', ttlSeconds:'1.001'};
  assert.deepEqual(plain(client.validateDraft(draft)), {policy:{extraRoots:['D:/Shared','/opt/shared'], excludes:['node_modules','.git'], ttlMs:1001}});
  for (const path of ['D:/Project', 'D:\\Project', '/home/project', '\\\\server\\share\\dir', '//server/share/dir']) assert.equal(client.isAbsolutePath(path), true, path);
  for (const path of ['relative', 'D:relative', 'D:/bad\u0000root']) assert.equal(client.isAbsolutePath(path), false, path);
  assert.equal(client.validateDraft({...draft, extraRoots:'relative'}).error, 'error.roots');
  assert.equal(client.validateDraft({...draft, extraRoots:Array.from({length:33}, (_,i)=>`D:/Root${i}`).join('\n')}).error, 'error.roots');
  for (const excludes of ['src/cache', 'cache*', '[cache]', '..', 'cache!', 'cache\\dir']) assert.equal(client.validateDraft({...draft, excludes}).error, 'error.excludes', excludes);
  assert.equal(client.validateDraft({...draft, excludes:Array.from({length:65}, (_,i)=>`dir${i}`).join('\n')}).error, 'error.excludes');
  for (const ttlSeconds of ['0','86401','NaN','Infinity','','1e3','1.0001','-1']) assert.equal(client.validateDraft({...draft, ttlSeconds}).error, 'error.ttl', ttlSeconds);
  assert.equal(client.validateDraft({...draft, ttlSeconds:'86400'}).policy.ttlMs, 86400000);
});

test('status polling preserves unsaved draft AND original optimistic revision', async () => {
  let current = view();
  const saves = [];
  const c = controller({read: async () => ok(current), save: async request => {saves.push(plain(request)); return ok(view('D:/ProjectA', {revision:5, policy:request.policy}));}});
  await c.refresh();
  c.edit('extraRoots', 'D:/UserDraft');
  current = view('D:/ProjectA', {revision:4, policy:{extraRoots:['D:/OtherWriter'], excludes:[], ttlMs:9000}, meta:{fileCount:99,bytes:10,builtAt:0,buildMs:5}});
  await c.refresh(true);
  assert.equal(c.state.draft.extraRoots, 'D:/UserDraft');
  assert.equal(c.state.expectedRevision, 3);
  assert.equal(c.state.view.meta.fileCount, 99);
  assert.equal(c.state.dirty, true);
  assert.equal(await c.save(), true);
  assert.deepEqual(saves[0], {workspace:'D:/ProjectA', expectedRevision:3, policy:{extraRoots:['D:/UserDraft'], excludes:['node_modules'], ttlMs:60000}});
  assert.equal(c.state.dirty, false);
  assert.equal(c.state.expectedRevision, 5);
  assert.equal(c.state.notice, 'saved');
  c.dispose();
});

test('save validates explicitly and retains drafts after host revision/owner rejection', async () => {
  let calls = 0;
  const c = controller({read: async () => ok(view()), save: async () => {calls++; return {ok:false,error:{message:'Revision conflict'}};}});
  await c.refresh();
  c.edit('ttlSeconds','0');
  assert.equal(await c.save(), false);
  assert.equal(c.state.error.key, 'error.ttl'); assert.equal(calls, 0);
  c.edit('ttlSeconds','30');
  assert.equal(await c.save(), false);
  assert.equal(c.state.error.detail, 'Revision conflict'); assert.equal(c.state.dirty, true); assert.equal(c.state.draft.ttlSeconds,'30');
  c.dispose();
});

test('workspace dropdown and custom paths confirm discard; rejected discard preserves all edits', async () => {
  let approved = false;
  const requests = [], prompts = [];
  const c = controller({read: async request => {requests.push(plain(request)); return ok(view(request.workspace || 'D:/ProjectA'));}}, {confirm: message => {prompts.push(message); return approved;}});
  await c.refresh(); c.edit('excludes','MyDraft');
  assert.equal(await c.selectWorkspace('D:/ProjectB'), false);
  assert.equal(c.state.workspace,'D:/ProjectA'); assert.equal(c.state.draft.excludes,'MyDraft');
  approved = true;
  assert.equal(await c.selectWorkspace('D:/ProjectB'), true);
  assert.equal(c.state.workspace,'D:/ProjectB'); assert.equal(c.state.dirty,false);
  assert.equal(prompts.length,2);
  c.editWorkspacePath('D:/Custom');
  assert.equal(await c.selectWorkspace(c.state.pathInput), true);
  assert.equal(c.state.workspace,'D:/Custom');
  assert.ok(c.state.knownWorkspaces.includes('D:/Custom'));
  assert.deepEqual(requests.map(request => request.workspace), [undefined,'D:/ProjectB','D:/Custom']);
  c.dispose();
});

test('late reads cannot overwrite a newly selected workspace', async () => {
  const old = deferred();
  const c = controller({read: request => request.workspace === 'D:/ProjectB' ? Promise.resolve(ok(view('D:/ProjectB'))) : old.promise});
  const initial = c.refresh();
  assert.equal(await c.selectWorkspace('D:/ProjectB'), true);
  old.resolve(ok(view('D:/ProjectA'))); await initial;
  assert.equal(c.state.workspace, 'D:/ProjectB'); assert.equal(c.state.busy,null);
  c.dispose();
});

test('reads/saves/builds reject duplicates; cancel stays available during build and uses one request object', async () => {
  const build = deferred(), save = deferred(), read = deferred();
  let reads = 0, saves = 0, builds = 0, cancels = 0, signal;
  const c = controller({
    read() {reads++; return read.promise;},
    save() {saves++; return save.promise;},
    rebuild(request, givenSignal) {builds++; assert.deepEqual(plain(request),{workspace:'D:/ProjectA'}); signal=givenSignal; return build.promise;},
    cancel(...args) {cancels++; assert.equal(args.length,1); assert.deepEqual(plain(args[0]),{workspace:'D:/ProjectA'}); return Promise.resolve(ok(view('D:/ProjectA',{building:false})));}
  });
  const firstRead = c.refresh(); assert.equal(await c.refresh(),false); assert.equal(reads,1);
  read.resolve(ok(view())); await firstRead;
  c.edit('ttlSeconds','30'); const firstSave = c.save(); assert.equal(await c.save(),false); assert.equal(saves,1);
  assert.equal(await c.selectWorkspace('D:/ProjectB'),false);
  save.resolve(ok(view('D:/ProjectA',{revision:4,policy:{extraRoots:['D:/Shared'],excludes:['node_modules'],ttlMs:30000}}))); await firstSave;
  const firstBuild = c.rebuild(); assert.equal(await c.rebuild(),false); assert.equal(builds,1); assert.ok(signal instanceof AbortSignal);
  assert.equal(await c.refresh(),false);
  assert.equal(await c.cancel(),true); assert.equal(cancels,1); assert.equal(signal.aborted,true);
  build.resolve(ok(view('D:/ProjectA',{building:true,meta:{fileCount:999}}))); await firstBuild;
  assert.equal(c.state.view.building,false); assert.equal(c.state.view.meta.fileCount,42); assert.equal(c.state.busy,null);
  c.dispose();
});

test('clear confirms, dirty/read-only/building guards do not mutate projects, no automatic rebuild or clear', async () => {
  let clears = 0, rebuilds = 0, approved = false;
  const c = controller({read:async()=>ok(view()), clear:async request=>{clears++; assert.deepEqual(plain(request),{workspace:'D:/ProjectA'}); return ok(view('D:/ProjectA',{indexed:false,meta:null,indexedRoots:[]}));}, rebuild:async()=>{rebuilds++;return ok(view());}}, {confirm:()=>approved});
  await c.refresh(); assert.equal(clears,0); assert.equal(rebuilds,0);
  assert.equal(await c.clear(),false); assert.equal(clears,0);
  c.edit('excludes','cache'); approved=true;
  assert.equal(await c.clear(),false); assert.equal(await c.rebuild(),false);
  c.edit('excludes','node_modules');
  assert.equal(await c.clear(),true); assert.equal(clears,1);
  const readonly = controller({read:async()=>ok(view('D:/ProjectA',{writable:false})), save:async()=>{throw new Error('Must not call');}, rebuild:async()=>{throw new Error('Must not call');}, clear:async()=>{throw new Error('Must not call');}});
  await readonly.refresh(); readonly.edit('ttlSeconds','30'); assert.equal(readonly.state.dirty,false);
  assert.equal(await readonly.save(),false); assert.equal(await readonly.rebuild(),false); assert.equal(await readonly.clear(),false);
  c.dispose(); readonly.dispose();
});

test('effect cleanup aborts build requests, removes poll timers and ignores responses after deactivation/disposal', async () => {
  const pending = deferred(), build = deferred();
  let ticks, clears = 0, signal;
  const c = controller({read:()=>pending.promise, rebuild:(_request, s)=>{signal=s;return build.promise;}},
    {pollMs:5000,setInterval:callback=>{ticks=callback;return 123;},clearInterval:id=>{assert.equal(id,123);clears++;}});
  const cleanup = c.activate(); assert.equal(typeof ticks,'function'); cleanup();
  pending.resolve(ok(view())); await pending.promise; await Promise.resolve();
  assert.equal(c.state.view,null); assert.equal(c.state.busy,null); assert.equal(clears,1);
  c.accept(view(),true,'read'); const running=c.rebuild(); c.dispose(); assert.equal(signal.aborted,true);
  build.resolve(ok(view('D:/ProjectB'))); await running;
  assert.equal(c.state.workspace,'D:/ProjectA'); assert.equal(c.state.busy,null);
});

test('page mount and cleanup bind browser-native timer receivers to Window', async () => {
  // Unlike Node timers, Web-IDL timers reject being called with a controller as
  // `this`. Create the brand-checked functions INSIDE the page realm, so this
  // regression exercises the same receiver rule as Electron's actual browser.
  let registration;
  const page = vm.createContext({AbortController,Date,window:{__ModuleLoader__:{load:value=>{registration=value;}}}});
  vm.runInContext(`
    globalThis.timerCalls = [];
    globalThis.saveTimerCalls = [];
    globalThis.setTimeout = function(callback, ms) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      saveTimerCalls.push(['set', ms]); return 456;
    };
    globalThis.clearTimeout = function(id) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      saveTimerCalls.push(['clear', id]);
    };
    globalThis.setInterval = function(callback, ms) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      timerCalls.push(['set', ms]); return 123;
    };
    globalThis.clearInterval = function(id) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      timerCalls.push(['clear', id]);
    };
  `,page);
  vm.runInContext(bundle,page);
  const api=registration.factory(name=>name==='react'?fakeReact:fakeZod);
  const c=new api.SearchIndexController({read:async()=>ok(view())});
  let off;
  const loaded=new Promise((resolve,reject)=>{
    off=c.subscribe(()=>{if(c.state.view)resolve();else if(c.state.error)reject(new Error(c.state.error.detail||c.state.error.key));});
  });
  const cleanup=c.activate();
  await loaded;off();
  assert.equal(c.state.view.workspace,'D:/ProjectA');
  cleanup();c.dispose();
  assert.deepEqual(plain(page.timerCalls),[['set',1000],['clear',123]]);
  c.clearSaveTimer(c.setSaveTimer(() => {}, 500));
  assert.deepEqual(plain(page.saveTimerCalls),[['set',500],['clear',456]]);
   const analytics=new api.SessionSearchController({read:async()=>ok(sessionView())},{sessionId:'session-a'});
   const statsLoaded=waitForState(analytics,state=>state.view!==null&&!state.busy);
   const statsCleanup=analytics.activate();await statsLoaded;statsCleanup();analytics.dispose();
   assert.deepEqual(plain(page.timerCalls),[['set',1000],['clear',123],['set',5000],['clear',123]]);
});

test('analytics descriptor uses exact direct cancellable Gateway contract with bounded strict inputs', () => {
  const [descriptor]=client.analyticsDescriptors;
  assert.equal(descriptor.namespace,'searchIndexAnalytics');assert.equal(descriptor.service,'searchIndexAnalytics');
  assert.equal(descriptor.id,'@local/dsh-search-index/analytics#searchIndexAnalytics/read');
  assert.deepEqual(plain(descriptor.invocation),{kind:'direct'});
  assert.equal(descriptor.cancellation.parameter,'signal');
  const parameter=descriptor.parameters[0];
  assert.equal(parameter.name,'request');assert.equal(parameter.wire,'request');assert.equal(parameter.source,'json');
  assert.equal(parameter.codec.mode,'strict');assert.equal(parameter.codec.typeSymbol,'@local/dsh-search-index/analytics#ReadRequest');
  const schema=parameter.codec.create();
  for(const value of [{sessionId:'session-a'},{sessionId:'session-a',limit:1},{sessionId:'session-a',limit:200}]) assert.equal(schema.safeParse(value).success,true);
  for(const value of [{},{sessionId:''},{sessionId:'x'.repeat(257)},{sessionId:'a',limit:0},{sessionId:'a',limit:201},{sessionId:'a',limit:1.5},{sessionId:'a',extra:true}]) assert.equal(schema.safeParse(value).success,false);
  assert.equal(descriptor.result.mode,'strict');assert.equal(descriptor.result.typeSymbol,'@local/dsh-search-index/analytics#View');
});

test('analytics loads only on activation, polls without overlaps and aborts when hidden', async () => {
  const requests=[],pending=deferred();let tick,clears=0;
  const c=new client.SessionSearchController({read(request,signal){requests.push({request:plain(request),signal});return pending.promise;}},
    {sessionId:'session-a',pollMs:5000,setInterval:callback=>{tick=callback;return 7;},clearInterval:id=>{assert.equal(id,7);clears++;}});
  assert.equal(await c.refresh(),false);assert.equal(requests.length,0);
  const off=c.activate();assert.equal(requests.length,1);tick();assert.equal(requests.length,1);
  assert.deepEqual(requests[0].request,{sessionId:'session-a',limit:200});assert.ok(requests[0].signal instanceof AbortSignal);
  off();assert.equal(requests[0].signal.aborted,true);assert.equal(c.active,false);assert.equal(c.state.busy,false);assert.equal(clears,1);
  pending.resolve(ok(sessionView()));await pending.promise;await Promise.resolve();assert.equal(c.state.view,null);
  tick();assert.equal(requests.length,1);c.dispose();
});

test('browser visibility pauses requests and reactivation is safe under React strict effect replay', async () => {
  const handlers=new Set(),pending=deferred(),signals=[];let clears=0;
  const page={visibilityState:'hidden',addEventListener(name,fn){assert.equal(name,'visibilitychange');handlers.add(fn);},removeEventListener(name,fn){assert.equal(name,'visibilitychange');handlers.delete(fn);}};
  const c=new client.SessionSearchController({read(_request,signal){signals.push(signal);return pending.promise;}},
    {sessionId:'session-a',setInterval:()=>9,clearInterval:()=>{clears++;}});
  const cleanup=client.bindSessionVisibility(c,page);assert.equal(signals.length,0);assert.equal(handlers.size,1);
  page.visibilityState='visible';for(const fn of handlers)fn();assert.equal(signals.length,1);assert.equal(c.active,true);
  for(const fn of handlers)fn();assert.equal(signals.length,1,'Repeated visible events do not duplicate polling');
  page.visibilityState='hidden';for(const fn of handlers)fn();assert.equal(signals[0].aborted,true);assert.equal(clears,1);
  cleanup();assert.equal(handlers.size,0);
  page.visibilityState='visible';const replay=client.bindSessionVisibility(c,page);assert.equal(c.disposed,false);assert.equal(signals.length,2);
  replay();assert.equal(signals[1].aborted,true);assert.equal(handlers.size,0);pending.resolve(ok(sessionView()));await pending.promise;await Promise.resolve();assert.equal(c.state.view,null);c.dispose();
});

test('session switch aborts previous identity, clears filters and rejects late or mismatched results', async () => {
  const old=deferred(),next=deferred(),signals=[];
  const c=new client.SessionSearchController({read(request,signal){signals.push(signal);return request.sessionId==='session-a'?old.promise:next.promise;}},{sessionId:'session-a',pollMs:0});
  c.activate();c.filter('source','scan');c.setSession('session-b');assert.equal(signals[0].aborted,true);assert.equal(c.state.view,null);
  assert.deepEqual(plain(c.state.filters),{source:'all',coverage:'all',text:''});
  const loaded=waitForState(c,state=>state.view?.sessionId==='session-b'&&!state.busy);
  next.resolve(ok(sessionView('session-b')));await loaded;assert.equal(c.state.view.sessionId,'session-b');
  old.resolve(ok(sessionView('session-a')));await old.promise;await Promise.resolve();assert.equal(c.state.view.sessionId,'session-b');
  c.remote.read=async()=>ok(sessionView('session-a'));assert.equal(await c.refresh(),false);assert.equal(c.state.error.key,'session.invalid');assert.equal(c.state.view.sessionId,'session-b');c.dispose();
});

test('analytics response validation rejects corrupt values, cross-session records and unbounded detail', () => {
  assert.equal(client.validSessionView(sessionView(),'session-a'),true);
  const invalid=[null,{},sessionView('other'),sessionView('session-a',{records:[sessionRecord({sessionId:'other'})]}),
    sessionView('session-a',{records:[sessionRecord({source:'cache'})]}),sessionView('session-a',{records:[sessionRecord({durationMs:-1})]}),
    sessionView('session-a',{records:[sessionRecord({status:'success',total:-1})]}),sessionView('session-a',{records:[sessionRecord({coverage:[{path:'x',kind:'guess'}]})]}),
    sessionView('session-a',{records:Array(201).fill(sessionRecord())}),sessionView('session-a',{summary:{...sessionView().summary,indexRate:1.2}}),
    sessionView('session-a',{summary:{...sessionView().summary,indexCalls:NaN}}),sessionView('session-a',{records:[sessionRecord({scopePaths:['x'.repeat(4097)]})]})];
  for(const value of invalid)assert.equal(client.validSessionView(value,'session-a'),false);
});

test('source telemetry validation accepts legacy hosts and validates new bounded symbol fields', () => {
  assert.equal(client.validSessionView(sessionView(),'session-a'),true);
  assert.equal(client.validSessionView(symbolView(),'session-a'),true);
  for (const changes of [{symbol:'x'.repeat(257)},{kind:'x'.repeat(65)},{namespace:'x'.repeat(257)},
    {tag:'x'.repeat(257)},{method:'x'.repeat(257)},{action:'drop'},{symbolState:'unknown'},
    {symbolProvider:'x'.repeat(41)},{snapshotBuiltAt:'x'.repeat(65)},{tool:'glob'}]) {
    assert.equal(client.validSessionView(symbolView({records:[symbolRecord(changes)]}),'session-a'),false,JSON.stringify(changes));
  }
  for (const changes of [{symbolQueryCalls:-1},{symbolDurationMs:NaN},{symbolTimedCalls:undefined}]) {
    assert.equal(client.validSessionView(symbolView({summary:{...symbolView().summary,...changes}}),'session-a'),false);
  }
  assert.equal(client.validSessionView(symbolView({symbolsCollectionStartedAt:null}),'session-a'),false);
});

test('source metrics use retained summary, preserve path rate, show bilingual selectors and legacy hint', () => {
  const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
  c.state={...c.state,view:symbolView()};
  for (const lang of ['zh','en']) {
    const t=key=>client.locales[lang][key],page=expand(client.SessionSearchContent({t,controller:c})),content=text(page);
    const panel=elements(page,e=>e.props.className?.includes('dsh-search-index-symbol-summary'))[0];
    assert.ok(text(panel).includes(t('session.symbolSummary')));assert.ok(text(panel).includes(t('session.symbolHint')));
    const values=elements(panel,e=>e.type==='dd').map(text);assert.deepEqual(values,['5','3','35 ms','2']);
    assert.ok(text(panel).includes(`${t('session.symbolZero')} 1`));assert.ok(content.includes('AHero'));
    assert.ok(content.includes(t('session.action.derived')));assert.ok(content.includes(t('session.action.status')));
    assert.ok(content.includes(t('symbolsState.ready')));assert.ok(content.includes('unreal'));
    assert.ok(content.includes('100%'),'source counts never change path-index rate');
    assert.doesNotMatch(content,/undefined|NaN|Infinity/);
  }
  const t=key=>client.locales.en[key];c.filter('source','symbols');
  const filtered=expand(client.SessionSearchContent({t,controller:c}));
  assert.deepEqual(elements(elements(filtered,e=>e.props.className?.includes('dsh-search-index-symbol-summary'))[0],e=>e.type==='dd').map(text),['5','3','35 ms','2']);
  c.resetFilters();c.state={...c.state,view:sessionView()};
  const legacy=expand(client.SessionSearchContent({t,controller:c}));
  const panel=elements(legacy,e=>e.props.className?.includes('dsh-search-index-symbol-summary'))[0];
  assert.ok(text(panel).includes(t('session.symbolLegacy')));assert.equal(elements(panel,e=>e.type==='dd').length,0);c.dispose();
});

test('symbol queries are filterable by source/action/selectors and charted without invented file reads', () => {
  const records=[symbolRecord({id:'zero'}),symbolRecord({id:'positive',method:'Tick',tag:'UCLASS',namespace:'Game',total:2}),
    symbolRecord({id:'failed',source:'unknown',status:'error',reason:'symbol-index/disabled',symbolState:'disabled',durationMs:null}),
    symbolRecord({id:'manage',tool:'symbol_index',action:'build',source:'live',durationMs:1000,total:null})];
  const v=symbolView({records}),c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});c.state={...c.state,view:v};
  c.filter('source','symbols');let selected=client.selectSessionRows(v,c.state.filters);assert.equal(selected.records.length,2);
  assert.equal(selected.directories[0].searchCalls,2);assert.equal(selected.directories[0].calls,2);
  for (const needle of ['Tick','UCLASS','Game','derived','AHero']) {
    c.filter('text',needle);assert.ok(client.selectSessionRows(v,c.state.filters).records.length>0,needle);
  }
  const charts=plain(client.buildSessionCharts(records));assert.equal(charts.totalCalls,4);
  assert.equal(charts.sources.find(row=>row.key==='symbols').calls,2);assert.equal(charts.sources.find(row=>row.key==='access').durationMs,1000);
  assert.equal(charts.sources.reduce((sum,row)=>sum+row.calls,0),4);assert.equal(charts.directories.length,1);
  assert.equal(charts.directories[0].path,'D:/ProjectA/Source');
  c.resetFilters();const t=key=>client.locales.zh[key];const page=expand(client.SessionSearchContent({t,controller:c}));
  assert.ok(text(page).includes(t('session.reason.symbol-index/disabled')));
  const slice=elements(page,e=>e.type==='circle'&&e.props.stroke==='#ec4899');assert.equal(slice.length,1);
  assert.match(css,/\.dsh-search-index-tone-symbols\s*\{[^}]*#ec4899/);c.dispose();
});

test('symbol no-timing summary never invents measured zero and new zero window remains explicit', () => {
  const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0}),t=key=>client.locales.en[key];
  c.state={...c.state,view:symbolView({summary:{...symbolView().summary,symbolDurationMs:0,symbolTimedCalls:0}})};
  let page=expand(client.SessionSearchContent({t,controller:c}));let panel=elements(page,e=>e.props.className?.includes('dsh-search-index-symbol-summary'))[0];
  assert.equal(elements(panel,e=>e.type==='dd').map(text)[2],t('session.durationUnknown'));
  c.state={...c.state,view:symbolView({records:[],summary:{...symbolView().summary,symbolQueryCalls:0,symbolIndexCalls:0,symbolsCalls:0,symbolsResultCalls:0,symbolsZeroResultCalls:0,symbolFailedCalls:0,symbolCancelledCalls:0,symbolDurationMs:0,symbolTimedCalls:0}})};
  page=expand(client.SessionSearchContent({t,controller:c}));panel=elements(page,e=>e.props.className?.includes('dsh-search-index-symbol-summary'))[0];
  assert.deepEqual(elements(panel,e=>e.type==='dd').map(text),['0','0','0 ms','0']);assert.ok(text(panel).includes(t('session.symbolHint')));c.dispose();
});

test('filters retain execution evidence, aggregate only explicit scopes and do not mutate full-window totals', () => {
  const records=[sessionRecord(),sessionRecord({id:'grep',tool:'grep',source:'live',total:4,pattern:'Needle'}),
    sessionRecord({id:'outside',source:'scan',reason:'outside-roots',scopePaths:['D:/Other'],directories:['D:/Other'],coverage:[{path:'D:/Other',kind:'outside-roots'}]}),
    sessionRecord({id:'read',tool:'read',source:'live',pattern:undefined,scopePaths:['D:/Other/file.txt'],directories:['D:/Other'],coverage:[{path:'D:/Other/file.txt',kind:'outside-roots'}]}),
    sessionRecord({id:'excluded',source:'scan',scopePaths:['D:/ProjectA/cache'],directories:['D:/ProjectA/cache'],coverage:[{path:'D:/ProjectA/cache',kind:'excluded-directory'}]}),
    sessionRecord({id:'unknown',source:'unknown'})];
  const v=sessionView('session-a',{records,retainedRecords:500});const original=JSON.stringify(v);
  let rows=client.selectSessionRows(v,{source:'index',coverage:'all',text:''});assert.equal(rows.records.length,1);assert.equal(rows.records[0].total,0);assert.equal(rows.records[0].source,'index');
  rows=client.selectSessionRows(v,{source:'all',coverage:'external',text:''});assert.equal(rows.records.length,3);
  const directory=rows.directories.find(row=>row.path==='D:/Other');assert.equal(directory.calls,2);assert.equal(directory.searchCalls,1);assert.equal(directory.outsideRootCalls,2);
  rows=client.selectSessionRows(v,{source:'live',coverage:'all',text:'needle'});assert.equal(rows.records.length,1);assert.equal(rows.records[0].tool,'grep');
  rows=client.selectSessionRows(v,{source:'unknown',coverage:'all',text:''});assert.equal(rows.records.length,1);assert.equal(rows.records[0].source,'unknown');
  assert.equal(JSON.stringify(v),original,'Filtering must not rewrite summary or historical classifications');
  assert.equal(client.selectSessionRows(v,{source:'all',coverage:'all',text:'[literal regex]'}).records.length,0,'Text is literal, not regex');
});

test('filtered file-scope glob retains outside/excluded coverage on its explicit parent directory', () => {
  const v=sessionView('session-a',{records:[sessionRecord({tool:'glob',source:'scan',reason:'file-scope',scopePaths:['D:/Other/one.txt'],directories:['D:/Other'],coverage:[{path:'D:/Other/one.txt',kind:'outside-roots'}]}),
    sessionRecord({id:'excluded-file',tool:'glob',source:'scan',reason:'file-scope',scopePaths:['D:/ProjectA/cache/two.txt'],directories:['D:/ProjectA/cache'],coverage:[{path:'D:/ProjectA/cache/two.txt',kind:'excluded-directory'}]})]});
  const rows=client.selectSessionRows(v,{source:'scan',coverage:'external',text:''});assert.equal(rows.directories.length,2);
  assert.equal(rows.directories.find(row=>row.path==='D:/Other').outsideRootCalls,1);
  assert.equal(rows.directories.find(row=>row.path==='D:/ProjectA/cache').excludedDirectoryCalls,1);
  const fileGrep=sessionView('session-a',{records:[sessionRecord({tool:'grep',source:'live',reason:'content-search',scopePaths:['D:/Other/one.txt'],directories:['D:/Other'],coverage:[{path:'D:/Other/one.txt',kind:'outside-roots'}]})]});
  const grepRows=client.selectSessionRows(fileGrep,{source:'live',coverage:'external',text:''});assert.equal(grepRows.directories[0].outsideRootCalls,1);
  const t=key=>client.locales.zh[key],c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});c.state={...c.state,view:v};
  const content=text(expand(client.SessionSearchContent({t,controller:c})));assert.ok(content.includes(t('session.reason.file-scope')));c.dispose();
});

test('analytics filtering and directory display have explicit upper bounds', () => {
  const directories=Array.from({length:100},(_,i)=>({path:`D:/Dir${i}`,calls:i,searchCalls:i,outsideRootCalls:0,excludedDirectoryCalls:0,durationMs:i,lastAt:0}));
  const rows=client.selectSessionRows(sessionView('session-a',{directories}),{source:'all',coverage:'all',text:''});assert.equal(rows.directories.length,50);assert.equal(rows.directoryTruncated,true);assert.equal(rows.directories[0].calls,99);
  const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});c.filter('text','a'.repeat(999));assert.equal(c.state.filters.text.length,256);
  c.filter('source','unsupported');assert.equal(c.state.filters.source,'all');c.filter('coverage','unsupported');assert.equal(c.state.filters.coverage,'all');
  c.resetFilters();assert.equal(c.state.filters.text,'');c.dispose();
});

test('statistics page translates all fields, renders index zero-result distinctly and identifies live access', () => {
  const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
  c.state={...c.state,view:sessionView('session-a',{retainedRecords:400,truncated:true,persistenceError:'disk unavailable',records:[sessionRecord(),
    sessionRecord({id:'grep',tool:'grep',source:'live',total:2}),sessionRecord({id:'read',tool:'read',source:'live',pattern:undefined,total:null}),
    sessionRecord({id:'failed',source:'index',status:'error',total:null}),sessionRecord({id:'cancel',source:'scan',status:'cancelled',total:null}),sessionRecord({id:'unknown',source:'unknown',durationMs:null})]})};
  for(const language of ['en','zh']){
    const t=key=>{assert.ok(client.locales[language][key],key);return client.locales[language][key];};
    const page=expand(client.SessionSearchContent({t,controller:c}));const content=text(page);
    for(const key of ['session.summary','session.directories','session.queries','session.filters','session.index','session.grep','session.access','session.unknown','session.truncated','session.history','session.timing','session.evidence','session.durationUnknown','session.filterHint','session.persistence'])assert.ok(content.includes(t(key)),key);
    assert.ok(content.includes('100%'));assert.ok(content.includes(`1 / 1 ${t('session.knownPaths')}`));assert.ok(content.includes(`${t('session.results')}: 0`));assert.ok(content.includes(t('session.failures')));assert.ok(content.includes(t('session.cancelled')));
    const inputs=elements(page,e=>['input','select'].includes(e.type)),labels=elements(page,e=>e.type==='label');
    for(const input of inputs)assert.ok(labels.some(label=>label.props.htmlFor===input.props.id));
    assert.equal(elements(page,e=>e.type==='th').every(th=>th.props.scope==='col'),true);
    assert.equal(elements(page,e=>e.props.role==='region').length,2);
  }
  c.dispose();
});

test('statistics empty and no-match states do not claim uncollected history had no searches', () => {
  const t=key=>client.locales.en[key];const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
  const empty=sessionView('session-a',{retainedRecords:0,windowStartedAt:null,updatedAt:null,records:[],directories:[]});
  c.state={...c.state,view:empty};let content=text(expand(client.SessionSearchContent({t,controller:c})));
  assert.ok(content.includes(t('session.empty')));assert.ok(content.includes(t('session.history')));
  c.state={...c.state,view:sessionView()};c.filter('text','no match');content=text(expand(client.SessionSearchContent({t,controller:c})));
  assert.ok(content.includes(t('session.noMatches')));assert.ok(content.includes(t('session.partial')));c.dispose();
});

test('source charts exactly partition loaded calls, include failures and preserve unknown timing', () => {
  const records=[sessionRecord(),sessionRecord({source:'index',status:'error',durationMs:8}),sessionRecord({source:'scan',status:'cancelled',durationMs:0}),
    sessionRecord({tool:'grep',source:'live',durationMs:25}),sessionRecord({tool:'read',source:'live',durationMs:15}),
    sessionRecord({tool:'edit',source:'live',durationMs:null}),sessionRecord({tool:'log_evidence',source:'live',durationMs:5}),sessionRecord({source:'unknown',durationMs:null})];
  const original=JSON.stringify(records),data=plain(client.buildSessionCharts(records));
  assert.equal(data.totalCalls,8);assert.equal(data.timedCalls,6);assert.equal(data.totalDurationMs,65);
  assert.deepEqual(data.sources.map(({key,calls,timedCalls,durationMs})=>({key,calls,timedCalls,durationMs})),[
    {key:'index',calls:2,timedCalls:2,durationMs:20},{key:'symbols',calls:0,timedCalls:0,durationMs:0},{key:'scan',calls:1,timedCalls:1,durationMs:0},
    {key:'grep',calls:1,timedCalls:1,durationMs:25},{key:'access',calls:3,timedCalls:2,durationMs:20},{key:'unknown',calls:1,timedCalls:0,durationMs:0}]);
  assert.equal(data.sources.reduce((sum,item)=>sum+item.calls,0),records.length);
  assert.equal(new Set(data.sources.map(item=>item.color)).size,6);assert.equal(JSON.stringify(records),original);
});

test('directory chart is bounded, deduplicates each explicit scope and never invents candidate-file visits', () => {
  const records=Array.from({length:9},(_,i)=>sessionRecord({directories:[`D:/Root/${i}`],durationMs:null}));
  records.push(sessionRecord({directories:['D:/Root/1','d:/root/1','D:/Other'],scopePaths:['D:/Root/1','D:/Other'],durationMs:20}));
  const data=plain(client.buildSessionCharts(records));assert.equal(data.directories.length,6);
  assert.equal(data.directories[0].path,'D:/Root/1');assert.equal(data.directories[0].calls,2);
  assert.equal(data.directories[0].timedCalls,1);assert.equal(data.directories[0].durationMs,20);
  assert.ok(data.directories.some(row=>row.path==='D:/Other'));assert.equal(data.totalCalls,10);
  assert.deepEqual(plain(client.buildSessionCharts(records)),data);
});

test('dashboard has consistent accessible source colors and filter-local charts independent of retained totals', () => {
  const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
  c.state={...c.state,view:sessionView('session-a',{retainedRecords:500,summary:{...sessionView().summary,accessCalls:500},records:[sessionRecord(),sessionRecord({source:'scan'}),sessionRecord({tool:'read',source:'live'})]})};
  const t=key=>client.locales.en[key];let page=expand(client.SessionSearchContent({t,controller:c}));
  assert.equal(elements(page,e=>e.props.className?.includes('dsh-search-index-kpi ')).length,4);
  assert.equal(elements(page,e=>e.props.role==='img').length,2);
  assert.equal(elements(page,e=>e.type==='circle'&&e.props.pathLength===100).length,3);
  assert.ok(text(page).includes(t('session.chartScope')));assert.ok(text(page).includes('500'));
  assert.equal(elements(page,e=>e.props.className==='dsh-search-index-source-legend')[0].props['aria-label'],t('session.legend'));
  c.filter('source','scan');page=expand(client.SessionSearchContent({t,controller:c}));
  const slices=elements(page,e=>e.type==='circle'&&e.props.pathLength===100);
  assert.equal(slices.length,1);assert.equal(slices[0].props.stroke,'#f59e0b');assert.equal(slices[0].props.strokeDasharray,'100 0');
  assert.equal(c.state.view.summary.accessCalls,500);assert.ok(text(page).includes(t('session.partial')));
  assert.equal(elements(page,e=>e.props.role==='img')[0].props['aria-label'].includes('Live path scan: 1 calls'),true);
  c.dispose();
});

test('chart empty, all-unknown and measured-zero timings do not show NaN, fabricated rates or unknown as measured time', () => {
  const t=key=>client.locales.en[key];const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
  for(const records of [[],[sessionRecord({durationMs:null})],[sessionRecord({durationMs:0})]]) {
    c.state={...c.state,view:sessionView('session-a',{records})};
    const page=expand(client.SessionSearchContent({t,controller:c}));const content=text(page);
    assert.doesNotMatch(content,/NaN|Infinity/);
    for(const el of elements(page,e=>e.props.style))assert.doesNotMatch(JSON.stringify(el.props.style),/NaN|Infinity/);
    if(!records.length){assert.equal(elements(page,e=>e.props.role==='img').length,0);assert.ok(content.includes(t('session.chartEmpty')));}
    else {
      const time=elements(page,e=>e.props.className==='dsh-search-index-time-bars')[0];
      assert.equal(time.props['aria-label'].includes(`Path index: ${records[0].durationMs===null?t('session.durationUnknown'):'0 ms'}`),true);
      assert.equal(elements(page,e=>e.props.className==='dsh-search-index-directory-bars')[0]!==undefined,true);
    }
  }
  c.dispose();
});

test('analytics invalid and transport errors recover on refresh without destroying last valid statistics', async () => {
  const pending=deferred();const c=new client.SessionSearchController({read:()=>pending.promise},{sessionId:'session-a',pollMs:0});
  const loaded=waitForState(c,state=>state.view!==null&&!state.busy);
  c.activate();pending.resolve(ok(sessionView()));await loaded;
  c.remote.read=async()=>ok({});assert.equal(await c.refresh(),false);assert.equal(c.state.error.key,'session.invalid');assert.ok(c.state.view);
  c.remote.read=async()=>{throw new Error('Owner only');};assert.equal(await c.refresh(),false);assert.equal(c.state.error.detail,'Owner only');assert.equal(c.state.busy,false);
  c.remote.read=async()=>ok(sessionView());assert.equal(await c.refresh(),true);assert.equal(c.state.error,null);c.dispose();
});

test('analytics HTTP 404 explains unloaded host, pauses polling and recovers on manual refresh', async () => {
  const detail='client api: searchIndexAnalytics/read failed: transport failure for /api/searchIndexAnalytics/read: HTTP 404';
  let tick, calls=0;
  const c=new client.SessionSearchController({read:async()=>{calls++;return ok(sessionView());}},
    {sessionId:'session-a',setInterval:callback=>{tick=callback;return 5;},clearInterval:()=>{}});
  const loaded=waitForState(c,state=>state.view!==null&&!state.busy);c.activate();await loaded;
  c.remote.read=async()=>{calls++;throw new Error(detail);};
  assert.equal(await c.refresh(),false);assert.equal(c.state.error.key,'session.unavailable');assert.equal(c.state.error.detail,detail);assert.ok(c.state.view);
  const count=calls;tick();assert.equal(calls,count,'Missing endpoint must not be polled repeatedly');
  for(const language of ['en','zh']){
    const t=key=>client.locales[language][key];const content=text(expand(client.SessionSearchContent({t,controller:c})));
    assert.ok(content.includes(t('session.unavailable')));assert.ok(content.includes(t('session.restartHint')));assert.ok(content.includes(detail));
  }
  c.remote.read=async()=>({ok:false,error:{message:detail}});assert.equal(await c.refresh(),false);assert.equal(c.state.error.key,'session.unavailable');
  for(const message of ['transport failure for /api/searchIndexSettings/read: HTTP 404','transport failure for /api/searchIndexAnalytics/read: HTTP 401','transport failure for /api/searchIndexAnalytics/read: HTTP 500','gateway/forbidden']){
    c.remote.read=async()=>{throw new Error(message);};assert.equal(await c.refresh(),false);assert.equal(c.state.error.key,'session.error');assert.equal(c.state.error.detail,message);
  }
  c.remote.read=async()=>{calls++;return ok(sessionView());};assert.equal(await c.refresh(),true);assert.equal(c.state.error,null);
  const before=calls;const polled=waitForState(c,state=>!state.busy);tick();await polled;assert.equal(calls,before+1);c.dispose();
});

test('malformed responses and thrown transport errors are visible without crashing', async () => {
  const c = controller({read: async () => ok({workspace:'D:/Bad'})});
  assert.equal(await c.refresh(),false); assert.equal(c.state.error.key,'error.response');
  c.remote.read=async()=>{throw new Error('Owner only');};
  assert.equal(await c.refresh(),false); assert.equal(c.state.error.detail,'Owner only'); assert.equal(c.state.busy,null);
  c.dispose();
});

test('index timing panel separates snapshot wait from match and never claims legacy zeros', () => {
  for (const language of ['zh','en']) {
    const t=key=>client.locales[language][key], c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0});
    c.state={...c.state,view:indexTimingView()};
    const page=expand(client.SessionSearchContent({t,controller:c})),content=text(page);
    const panel=elements(page,e=>e.props.className?.includes('dsh-search-index-index-summary'))[0];
    assert.ok(text(panel).includes(t('session.indexSummary')));
    // 15 ms over 3 timed queries and 906 ms over 3 timed queries.
    assert.deepEqual(elements(panel,e=>e.type==='dd').map(text),['5 ms','302 ms','66.7%','8 ms']);
    assert.ok(text(panel).includes(`${t('session.indexTimed')} 3`));assert.ok(text(panel).includes(`${t('session.indexRebuilt')} 1`));
    assert.ok(text(panel).includes(t('session.indexHint')));
    // The detail row exposes the same split for that individual call.
    assert.ok(content.includes(`${t('session.indexMatchShort')}: 6 ms`));
    assert.ok(content.includes(`${t('session.indexWaitShort')}: 4 ms`));
    assert.doesNotMatch(content,/undefined|NaN|Infinity/);
    // A host that only reports index counts keeps the old dashboard and says why.
    c.state={...c.state,view:sessionView()};
    const legacy=expand(client.SessionSearchContent({t,controller:c}));
    const legacyPanel=elements(legacy,e=>e.props.className?.includes('dsh-search-index-index-summary'))[0];
    assert.ok(text(legacyPanel).includes(t('session.indexLegacy')));
    assert.equal(elements(legacyPanel,e=>e.type==='dd').length,0,'absent timing is not rendered as measured zero');
    // No index calls at all: no empty efficiency panel.
    c.state={...c.state,view:sessionView('session-a',{summary:{...sessionView().summary,indexCalls:0}})};
    assert.equal(elements(expand(client.SessionSearchContent({t,controller:c})),e=>e.props.className?.includes('dsh-search-index-index-summary')).length,0);
    c.dispose();
  }
});

test('index timing validation rejects partial headers, impossible counts and non-index records', () => {
  assert.equal(client.validSessionView(indexTimingView(),'session-a'),true);
  assert.equal(client.validSessionView(sessionView(),'session-a'),true,'legacy host without the group remains valid');
  const invalid=[indexTimingView({indexTimedCalls:undefined}),indexTimingView({indexMatchMaxMs:undefined}),indexTimingView({indexTimedCalls:-1}),
    indexTimingView({indexWaitMs:1.5}),indexTimingView({indexTimedCalls:4},{}),
    indexTimingView({},{records:[sessionRecord({tool:'grep',source:'live',indexWaitMs:1,indexMatchMs:1,indexRebuilt:false})]}),
    indexTimingView({},{records:[sessionRecord({indexWaitMs:1})]}),
    indexTimingView({},{records:[sessionRecord({indexWaitMs:1,indexMatchMs:1})]}),
    indexTimingView({},{records:[sessionRecord({status:'error',indexWaitMs:1,indexMatchMs:1,indexRebuilt:false})]})];
  for(const value of invalid) assert.equal(client.validSessionView(value,'session-a'),false);
});

test('outside-directory recommendations validate bounds, identities, status, timing and old Host absence', () => {
  assert.equal(client.validSessionView(sessionView(),'session-a'),true);
  assert.equal(client.validSessionView(outsideView(),'session-a'),true);
  assert.equal(client.validSessionView(outsideView([outsideRow({durationMs:null,timedCalls:0})]),'session-a'),true);
  const invalid = [outsideView([outsideRow({workspace:'relative'})]),outsideView([outsideRow({path:'D:/Bad\nPath'})]),
    outsideView([outsideRow({calls:0})]),outsideView([outsideRow({timedCalls:9})]),outsideView([outsideRow({durationMs:0,timedCalls:0})]),
    outsideView([outsideRow({durationMs:null})]),outsideView([outsideRow({revision:-1})]),outsideView([outsideRow({status:'unknown'})]),
    outsideView([outsideRow(),outsideRow()]),outsideView(Array.from({length:51},(_,i)=>outsideRow({path:`D:/Path${i}`}))),
    outsideView([],{outsideDirectoriesTruncated:undefined}),sessionView('session-a',{outsideDirectoriesTruncated:false})];
  for (const view of invalid) assert.equal(client.validSessionView(view,'session-a'),false,JSON.stringify(view.outsideDirectories));
});

test('addRoot uses strict native input schema, no save payload and no abortable-write descriptor', () => {
  const descriptor=client.descriptors.find(row=>row.method==='addRoot'),schema=descriptor.parameters[0].codec.create();
  assert.equal(schema.safeParse({workspace:'D:/ProjectA',path:'D:/Library',expectedRevision:3}).success,true);
  for(const input of [{workspace:'D:/ProjectA',path:'D:/Library'}, {workspace:'D:/ProjectA',path:'D:/Library',expectedRevision:-1},
    {workspace:'D:/ProjectA',path:'D:/Library',expectedRevision:3,policy:{}}]) assert.equal(schema.safeParse(input).success,false);
  assert.equal(descriptor.cancellation,undefined);
});

test('ranking is bilingual, independent of detail filters and distinguishes current configuration states', () => {
  const rows=['available','covered','excluded','root-limit','broad-root'].map((status,i)=>outsideRow({path:`D:/Library${i}`,status,calls:8-i}));
  for(const language of ['zh','en']) {
    const c=new client.SessionSearchController({}, {sessionId:'session-a',pollMs:0,settingsRemote:{addRoot:async()=>{}}});
    c.active=true;c.update({view:outsideView(rows)});c.filter('text','no-matching-request');
    const t=key=>client.locales[language][key],content=expand(client.SessionSearchContent({t,controller:c}));
    const rendered=text(content);assert.ok(rendered.includes(t('session.outsideRanking')));
    assert.ok(rendered.includes('D:/Library0'));assert.ok(rendered.includes(t('session.outsideConfigHint')));
    for(const status of ['covered','excluded','root-limit','broad-root']) assert.ok(rendered.includes(t(`session.outsideStatus.${status}`)));
    const buttons=elements(content,item=>item.type==='button'&&item.props['aria-label']?.startsWith(t('session.outsideAdd')));
    assert.equal(buttons.length,1);assert.equal(buttons[0].props.disabled,false);
    c.sortOutside('durationMs');assert.equal(c.state.outsideSort,'durationMs');c.sortOutside('bogus');assert.equal(c.state.outsideSort,'durationMs');
    c.update({view:sessionView()});assert.ok(text(expand(client.SessionSearchContent({t,controller:c}))).includes(t('session.outsideMissing')));
    c.dispose();
  }
});

test('one-click append submits exact workspace, path and revision once, updates status and reloads', async () => {
  const row=outsideRow(),write=deferred(),calls=[];let reads=0;
  const c=new client.SessionSearchController({read:async()=>{reads++;return ok(outsideView([reads>1?outsideRow({status:'covered',revision:4}):row]));}},
    {sessionId:'session-a',pollMs:0,settingsRemote:{addRoot:async(...args)=>{calls.push(args);return write.promise;}}});
  c.activate();await waitForState(c,state=>!state.busy);
  const adding=c.addRoot(row);assert.equal(c.state.adding,row);assert.equal(await c.addRoot(row),false);
  assert.equal(await c.refresh(),false,'Polling cannot race a configuration write');
  assert.deepEqual(plain(calls),[[{workspace:row.workspace,path:row.path,expectedRevision:3}]]);
  write.resolve(ok({workspace:row.workspace,path:row.path,added:true,revision:4,building:true}));
  assert.equal(await adding,true);assert.equal(reads,2);assert.equal(c.state.adding,null);
  assert.equal(c.state.view.outsideDirectories[0].status,'covered');assert.equal(c.state.addNotice.building,true);
  assert.equal(await c.addRoot(row),false,'Do not resubmit an old row');c.dispose();
});

test('revision conflicts, permission failures, missing endpoint and malformed write results remain visible', async () => {
  const row=outsideRow();const c=new client.SessionSearchController({read:async()=>ok(outsideView([row]))},
    {sessionId:'session-a',pollMs:0,settingsRemote:{addRoot:async()=>({ok:false,error:{code:'index-settings/conflict',message:'Stale revision'}})}});
  c.activate();await waitForState(c,state=>!state.busy);
  assert.equal(await c.addRoot(row),false);assert.equal(c.state.addError.key,'session.outsideConflict');assert.equal(c.state.addNotice,null);
  c.settingsRemote.addRoot=async()=>({ok:false,error:{code:'gateway/forbidden',message:'Owner only'}});
  await c.addRoot(row);assert.equal(c.state.addError.key,'session.outsideForbidden');
  c.settingsRemote.addRoot=async()=>{throw new Error('transport failure for /api/searchIndexSettings/addRoot: HTTP 404');};
  await c.addRoot(row);assert.equal(c.state.addError.key,'session.outsideAddUnavailable');
  c.settingsRemote.addRoot=async()=>ok({workspace:'D:/Other',path:row.path,added:true,revision:4,building:false});
  await c.addRoot(row);assert.equal(c.state.addError.key,'session.outsideAddError');assert.equal(c.state.addNotice,null);c.dispose();
});

test('hide/reactivate and session switching do not duplicate or misattribute an in-flight append', async () => {
  const row=outsideRow(),write=deferred();let writes=0;
  const c=new client.SessionSearchController({read:async({sessionId})=>ok(sessionId==='session-a'?outsideView([row]):sessionView(sessionId))},
    {sessionId:'session-a',pollMs:0,settingsRemote:{addRoot:async()=>{writes++;return write.promise;}}});
  c.activate();await waitForState(c,state=>!state.busy);const adding=c.addRoot(row);
  c.deactivate();c.activate();assert.equal(await c.addRoot(row),false);
  c.setSession('session-b');assert.equal(c.state.view,null);
  write.resolve(ok({workspace:row.workspace,path:row.path,added:true,revision:4,building:false}));
  assert.equal(await adding,false);assert.equal(writes,1);assert.equal(c.state.view.sessionId,'session-b');
  assert.equal(c.state.addNotice,null);assert.equal(c.state.adding,null);c.dispose();
});
