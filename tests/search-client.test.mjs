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
  array:item=>new SchemaStub(value=>{assert.ok(Array.isArray(value));value.forEach(entry=>item.parse(entry));}),
  strictObject:shape=>new SchemaStub(value=>{assert.ok(value&&typeof value==='object'&&!Array.isArray(value));for(const key of Object.keys(value))assert.ok(Object.hasOwn(shape,key),'unknown field');for(const [key,schema]of Object.entries(shape))schema.parse(value[key]);}),
  json:()=>new SchemaStub(value=>{assert.notEqual(JSON.stringify(value),undefined);})
}};
function load(extra = {}) {
  let registration;
  const context = {AbortController, setInterval, clearInterval, Date, ...extra,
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
const ok = value => ({ok: true, value});
function deferred() { let resolve, reject; const promise = new Promise((a,b) => {resolve=a; reject=b;}); return {promise, resolve, reject}; }
function controller(remote, options = {}) { return new client.SearchIndexController(remote, {pollMs: 0, ...options}); }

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
      ctx.remote.searchIndexSettings = {read:async()=>ok(view())};
      order.push('namespace-mounted');
      return async()=>{unmounts++;delete ctx.remote.searchIndexSettings;};
    }},
    slots: {
      inject(name, callback) { assert.equal(name, 'settings.section'); callback(); },
      register(options, page) { assert.equal(options.name, 'settings.section'); assert.equal(options.id, 'search-index'); assert.equal(options.order, 25); assert.equal(options.label(), '搜索索引'); assert.equal(page, api.IndexPage); instance = options.inject().controller; return () => {}; }
    },
    inject(dependencies, callback) { order.push('remote-injected'); assert.deepEqual(plain(dependencies), ['remote.searchIndexSettings']); assert.equal(registered.length, 1); assert.ok(ctx.remote.searchIndexSettings,'Namespace must exist before injection'); callback(ctx); }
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
    assert.equal(Boolean(d.cancellation), d.method === 'rebuild');
    if (d.cancellation) assert.equal(d.cancellation.parameter, 'signal');
  }
  await disposeMount();assert.equal(unmounts,1);assert.equal(ctx.remote.searchIndexSettings,undefined);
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
  for(const method of ['clear','cancel','rebuild']){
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
  assert.deepEqual(plain(page.timerCalls),[['set',5000],['clear',123]]);
});

test('malformed responses and thrown transport errors are visible without crashing', async () => {
  const c = controller({read: async () => ok({workspace:'D:/Bad'})});
  assert.equal(await c.refresh(),false); assert.equal(c.state.error.key,'error.response');
  c.remote.read=async()=>{throw new Error('Owner only');};
  assert.equal(await c.refresh(),false); assert.equal(c.state.error.detail,'Owner only'); assert.equal(c.state.busy,null);
  c.dispose();
});
