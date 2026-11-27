import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {buildClientText, sourcePath, stylePath, outputPath, root} from '../scripts/build-workspace-mcp-client.mjs';

const source = fs.readFileSync(sourcePath, 'utf8'), css = fs.readFileSync(stylePath, 'utf8');
const bundle = buildClientText(source, css);
const apiSource = fs.readFileSync(path.join(root, 'bundles/workspace-mcp/lib/settings-api.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const fakeReact = {
  createElement(type, props, ...children) { return {type, props: {...props, children}}; },
  useSyncExternalStore(_subscribe, snapshot) { return snapshot(); }, useId() { return 'workspace-mcp-test'; }, useEffect() {}
};
class Schema {
  constructor(validate) { this.validate = validate; }
  parse(value) { this.validate(value); return value; }
  safeParse(value) { try { return {success: true, data: this.parse(value)}; } catch (error) { return {success: false, error}; } }
  constrain(check) { const base = this; return new Schema(value => {base.parse(value); assert.ok(check(value));}); }
  min(n) { return this.constrain(value => (typeof value === 'number' ? value : value.length) >= n); }
  max(n) { return this.constrain(value => (typeof value === 'number' ? value : value.length) <= n); }
  int() { return this.constrain(Number.isInteger); }
  regex(pattern) { return this.constrain(value => pattern.test(value)); }
  refine(check) { return this.constrain(check); }
  optional() { const base = this; return new Schema(value => {if (value !== undefined) base.parse(value);}); }
}
const z = {
  string: () => new Schema(value => assert.equal(typeof value, 'string')),
  number: () => new Schema(value => assert.ok(typeof value === 'number' && Number.isFinite(value))),
  boolean: () => new Schema(value => assert.equal(typeof value, 'boolean')),
  array: item => new Schema(value => {assert.ok(Array.isArray(value)); value.forEach(entry => item.parse(entry));}),
  enum: values => new Schema(value => assert.ok(values.includes(value))),
  literal: expected => new Schema(value => assert.equal(value, expected)),
  record: (key, item) => new Schema(value => {assert.ok(value && typeof value === 'object' && !Array.isArray(value)); for (const [k, v] of Object.entries(value)) {key.parse(k); item.parse(v);}}),
  strictObject: shape => new Schema(value => {assert.ok(value && typeof value === 'object' && !Array.isArray(value)); for (const key of Object.keys(value)) assert.ok(Object.hasOwn(shape, key)); for (const [key, schema] of Object.entries(shape)) schema.parse(value[key]);}),
  json: () => new Schema(value => assert.notEqual(JSON.stringify(value), undefined))
};
function load(extra = {}) {
  let registration;
  vm.runInNewContext(bundle, {...extra, window: {confirm: () => true, __ModuleLoader__: {load: value => {registration = value;}}}}, {filename: 'workspace-mcp/client.js'});
  assert.equal(registration.id, '@local/dsh-workspace-mcp');
  return registration.factory(name => {assert.ok(['react', 'zod'].includes(name)); return name === 'react' ? fakeReact : {z};});
}
const client = load();
const workspace = {id: 'workspace-a', title: 'Project A', path: 'D:/Projects/A'};
const binding = {id: 'binding-a', workspaceId: workspace.id, workspacePath: workspace.path, serverName: 'PHEditorPortal', command: 'D:/Tools/phep.exe',
  cwd: workspace.path, args: ['--stdio'], projectFile: 'D:/Projects/A/Game.uproject', identityMode: 'strict', validator: 'phep', enabled: true, revision: 1, hasEnvironment: true};
function view(changes = {}) { return {revision: 1, workspaces: [workspace], bindings: [binding], status: {state: 'dormant', connections: 0, pending: 0, owners: [], lastError: null}, ...changes}; }
const ok = value => ({ok: true, value});
function deferred() { let resolve, reject; const promise = new Promise((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject}; }
function controller(remote) { return new client.WorkspaceMcpController(remote, {confirm: () => true}); }
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return {...node, props: {...node.props, children: node.props.children.map(expand)}};
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node?.props ? text(node.props.children) : '';
}
function elements(node, predicate, result = []) {
  if (Array.isArray(node)) node.forEach(child => elements(child, predicate, result));
  else if (node?.props) {if (predicate(node)) result.push(node); elements(node.props.children, predicate, result);}
  return result;
}
function loadApi() {
  class RemoteError extends Error {constructor(code, message) {super(message); this.code = code;}}
  class TypertRemoteService {constructor(ctx) {this.ctx = ctx;}}
  const markers = [];
  const context = {z, isAbsolute: path.isAbsolute, RemoteError, TypertRemoteService, Remote: (_method, metadata) => markers.push(metadata.name)};
  const body = apiSource.replace(/^import .*;\r?\n/gm, '').replace(/export default WorkspaceMcpSettings;/, '').replace(/export (class|function) /g, '$1 ') + '\nthis.api = {WorkspaceMcpSettings, descriptors};';
  vm.runInNewContext(body, context, {filename: 'workspace-mcp/settings-api.js'});
  return {...context.api, markers};
}

if (process.argv.includes('--runtime-child')) {
  await runRuntime(process.argv[process.argv.indexOf('--runtime-child') + 1]);
} else {
  test('native builder artifact parses and is reproducible without bundler dependencies', () => {
    assert.equal(fs.readFileSync(outputPath, 'utf8'), bundle);
    assert.deepEqual(plain(client.inject), ['slots', 'locale', 'typert', 'remote']);
    assert.match(bundle, /window\.__ModuleLoader__\.load\(/);
    assert.match(bundle, /return module\.exports/);
    assert.ok(!/^\s*(?:import|export)\s/m.test(source));
    assert.ok(!/^ +$/m.test(bundle));
    assert.match(css, /\.dsh-workspace-mcp \*/);
    assert.match(css, /@media \(max-width: 640px\)/);
    assert.throws(() => buildClientText('import React from "react";', ''), /factory body/);
    assert.throws(() => buildClientText('const invalid = ;', ''), SyntaxError);
    assert.doesNotMatch(source, /connect\(|spawn\(|setInterval\(|fetch\(/, 'Settings are observational and cannot initiate connections');
  });

  test('awaits actual $mount seam before declared remote scope and settings.section registration', async () => {
    const mounted = deferred(), events = [], pages = [], cleanups = [], tags = [];
    const module = load({document: {querySelector: () => tags[0], createElement: () => ({dataset: {}, remove() {tags.pop();}}), head: {appendChild: tag => tags.push(tag)}}});
    const remote = {read: async () => ok(view())};
    let unmounted = false;
    const ctx = {
      locale: {bind: () => key => module.locales.zh[key], register: () => () => {}},
      effect: fn => {const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup);},
      remote: {$mount: async spec => {events.push('mount'); assert.equal(spec.package, '@local/dsh-workspace-mcp/settings'); await mounted.promise; ctx.remote.workspaceMcpSettings = remote; events.push('mounted'); return () => {unmounted = true;};}},
      inject: (deps, callback) => {assert.deepEqual(plain(deps), ['remote.workspaceMcpSettings']); assert.equal(ctx.remote.workspaceMcpSettings, remote); events.push('inject'); callback(ctx);},
      slots: {inject: (name, callback) => {assert.equal(name, 'settings.section'); callback();}, register: (options, component) => {pages.push({options, component}); return () => {};}}
    };
    const applying = module.apply(ctx);
    assert.equal(pages.length, 0);
    mounted.resolve();
    const cleanup = await applying;
    assert.deepEqual(events, ['mount', 'mounted', 'inject']);
    assert.equal(pages.length, 1);
    assert.equal(pages[0].options.id, 'workspace-mcp'); assert.equal(pages[0].options.order, 35);
    assert.equal(pages[0].options.label(), '工作区 MCP'); assert.equal(pages[0].component, module.WorkspaceMcpPage);
    assert.equal(tags[0].dataset.pluginCss, '@local/dsh-workspace-mcp/settings.css'); assert.equal(tags[0].textContent, css);
    const instance = pages[0].options.inject().controller;
    assert.equal(instance.remote, remote); assert.equal(instance.state.view, null, 'mount alone does not read or connect');
    await cleanup(); cleanups.reverse().forEach(fn => fn());
    assert.equal(unmounted, true); assert.equal(instance.disposed, true); assert.equal(tags.length, 0);
  });

  test('strict host/client descriptors reject unknown fields and expose only read/save/removeBinding', () => {
    const host = loadApi().descriptors();
    for (const descriptors of [client.descriptors, host]) {
      assert.deepEqual(plain(descriptors.map(d => d.method)), ['read', 'save', 'removeBinding']);
      for (const d of descriptors) {
        assert.equal(d.namespace, 'workspaceMcpSettings'); assert.equal(d.service, 'workspaceMcpSettings');
        assert.equal(d.id, `@local/dsh-workspace-mcp/settings#workspaceMcpSettings/${d.method}`);
        assert.equal(d.parameters[0].wire, 'request'); assert.equal(d.parameters[0].codec.mode, 'strict');
        assert.equal(d.result.mode, 'strict'); assert.equal(d.result.create().safeParse(view()).success, true);
        assert.equal(d.cancellation, undefined, 'No abortable mutations');
      }
      const read = descriptors[0].parameters[0].codec.create(), save = descriptors[1].parameters[0].codec.create();
      assert.equal(read.safeParse({}).success, true); assert.equal(read.safeParse({workspacePath: workspace.path}).success, false);
      const request = {workspaceId: workspace.id, expectedRevision: 1, binding: client.validateDraft(client.draftOf(binding), [workspace]).binding};
      assert.equal(save.safeParse(request).success, true);
      assert.equal(save.safeParse({...request, workspacePath: workspace.path}).success, false);
      for (const bad of [{command: 'relative'}, {cwd: 'relative'}, {identityMode: 'maybe'}, {validator: 'other'}, {enabled: 'true'}, {args: Array(65).fill('a')}, {serverName: 'bad name'}, {unknown: true}]) {
        assert.equal(save.safeParse({...request, binding: {...request.binding, ...bad}}).success, false, JSON.stringify(bad));
      }
      assert.equal(save.safeParse({...request, binding: {...request.binding, env: {OWNER_CONFIGURED: 'allowed only through owner API'}}}).success, true);
    }
  });

  test('all host methods strictly reject missing and non-owner principals before store access', async () => {
    const {WorkspaceMcpSettings, markers} = loadApi();
    assert.deepEqual(plain(WorkspaceMcpSettings.inject), ['typert', 'workspaceRegistry', 'workspaceMcpStore', 'workspaceMcpRouter']);
    for (const principal of [undefined, null, {}, {kind: 'member'}, {kind: 'agent'}, {kind: 'Owner'}]) {
      const api = new WorkspaceMcpSettings({typert: {register() {}}, invocation: {peer: {principal}}});
      for (const method of ['read', 'save', 'removeBinding']) await assert.rejects(api[method]({}), error => error.code === 'gateway/forbidden');
    }
    assert.ok(markers.includes('read') && markers.includes('save') && markers.includes('removeBinding'));
  });

  test('host uses registry entity, awaits store commit, redacts env and fixed error text', async () => {
    const {WorkspaceMcpSettings} = loadApi(), commit = deferred();
    let revision = 1, records = [Object.freeze({...binding, env: Object.freeze({TOKEN: 'TOP_SECRET'})})], updates = 0;
    const status = view().status;
    const ctx = {invocation: {peer: {principal: {kind: 'owner'}}}, typert: {register() {}},
      workspaceRegistry: {list: () => [Object.freeze({...workspace, sessionIds: ['private']})], get: id => id === workspace.id ? workspace : undefined},
      workspaceMcpRouter: {status: () => status},
      workspaceMcpStore: {get revision() {return revision;}, list: () => records, update: async (entity, input, expected) => {assert.equal(entity, workspace); assert.equal(expected, 1); assert.equal(input.env, undefined); updates++; await commit.promise; revision++; records = [{...records[0], ...input, revision}];},
        remove: async (id, name, expected) => {assert.equal(id, workspace.id); assert.equal(name, binding.serverName); assert.equal(expected, 2); revision++; records = [];}}
    };
    const api = new WorkspaceMcpSettings(ctx);
    const read = await api.read({}); assert.equal(read.revision, 1); assert.equal(read.bindings[0].env, undefined); assert.equal(read.bindings[0].hasEnvironment, true);
    assert.deepEqual(plain(read.workspaces), [workspace]); assert.equal(JSON.stringify(read).includes('TOP_SECRET'), false);
    let settled = false;
    const input = client.validateDraft(client.draftOf(binding), [workspace]).binding;
    const saving = api.save({workspaceId: workspace.id, expectedRevision: 1, binding: input}).then(result => {settled = true; return result;});
    await Promise.resolve(); await Promise.resolve(); assert.equal(updates, 1); assert.equal(settled, false);
    commit.resolve(); assert.equal((await saving).revision, 2);
    assert.equal((await api.removeBinding({workspaceId: workspace.id, serverName: binding.serverName, expectedRevision: 2})).bindings.length, 0);
    await assert.rejects(api.save({workspaceId: 'unknown', expectedRevision: 3, binding: input}), e => e.code === 'gateway/bad-request');
    ctx.workspaceMcpStore.update = async () => {throw Object.assign(new Error('TOP_SECRET D:/secret-command'), {code: 'WORKSPACE_MCP_CONFLICT'});};
    await assert.rejects(api.save({workspaceId: workspace.id, expectedRevision: 1, binding: input}), e => e.code === 'workspace-mcp/conflict' && !e.message.includes('TOP_SECRET'));
    ctx.workspaceMcpStore.update = async () => {throw new Error('TOP_SECRET D:/secret-command');};
    await assert.rejects(api.save({workspaceId: workspace.id, expectedRevision: 3, binding: input}), e => e.code === 'gateway/bad-request' && !/TOP_SECRET|secret-command/.test(e.message));
  });

  test('new draft is registry-only, strict/PHEP by default, and JSON arguments are narrowly validated', async () => {
    const instance = controller({read: async () => ok(view({bindings: []}))});
    await instance.refresh(); assert.equal(instance.state.draft.identityMode, 'strict'); assert.equal(instance.state.draft.validator, 'phep');
    assert.equal(instance.state.draft.cwd, workspace.path);
    instance.edit('workspaceId', 'unknown'); assert.equal(instance.state.draft.workspaceId, workspace.id);
    const draft = {...instance.state.draft, serverName: 'generic', command: 'D:/Tools/mcp.exe'};
    assert.equal(client.validateDraft(draft, [workspace]).error, undefined);
    for (const args of ['{}', 'null', '[1]', '{"command":"evil"}', 'not JSON', JSON.stringify(Array(65).fill('a'))]) assert.equal(client.validateDraft({...draft, args}, [workspace]).error, 'error.args');
    assert.equal(client.validateDraft({...draft, workspaceId: 'unknown'}, [workspace]).error, 'error.workspace');
    assert.equal(client.validateDraft({...draft, identityMode: 'strict', validator: ''}, [workspace]).error, 'error.binding');
    assert.equal(client.validateDraft({...draft, serverName: 'PHEditorPortal', identityMode: 'unverified'}, [workspace]).error, 'error.binding');
    assert.equal(client.validateDraft({...draft, identityMode: 'unverified', validator: ''}, [workspace]).error, undefined);
    const envDraft = client.draftOf({...binding, env: {TOKEN: 'TOP_SECRET'}}); assert.equal(JSON.stringify(envDraft).includes('TOP_SECRET'), false);
  });

  test('editing existing binding preserves env via omission and saves with captured atomic revision', async () => {
    const saving = deferred(), requests = [];
    const instance = controller({read: async () => ok(view({bindings: [{...binding, env: {TOKEN: 'TOP_SECRET'}}]})), save: async request => {requests.push(request); return saving.promise;}});
    await instance.refresh(); await instance.select(binding.id);
    assert.equal(JSON.stringify(instance.state).includes('TOP_SECRET'), false);
    instance.edit('serverName', 'renamed'); instance.edit('workspaceId', 'other'); assert.equal(instance.state.draft.serverName, binding.serverName);
    instance.edit('args', '["--stdio", "--verbose"]');
    const operation = instance.save(); assert.equal(await instance.save(), false); assert.equal(requests.length, 1);
    assert.equal(requests[0].expectedRevision, 1); assert.equal(requests[0].workspaceId, workspace.id); assert.equal(Object.hasOwn(requests[0].binding, 'env'), false);
    saving.resolve(ok(view({revision: 2, bindings: [{...binding, args: ['--stdio', '--verbose'], revision: 2}]})));
    assert.equal(await operation, true); assert.equal(instance.state.expectedRevision, 2); assert.equal(instance.state.dirty, false); assert.equal(instance.state.notice, 'saved');
  });

  test('conflicts do not retry or silently adopt newer revision; refresh preserves draft until explicit reload', async () => {
    let reads = 0, saves = 0;
    const instance = controller({read: async () => ok(view({revision: ++reads})), save: async () => {saves++; return {ok: false, error: {code: 'workspace-mcp/conflict', message: 'TOP_SECRET'}};}});
    await instance.refresh(); await instance.select(binding.id); instance.edit('args', '["my-draft"]');
    assert.equal(await instance.save(), false); assert.equal(saves, 1); assert.equal(instance.state.error, 'error.conflict'); assert.equal(instance.state.expectedRevision, 1);
    await instance.refresh(); assert.equal(instance.state.view.revision, 2); assert.equal(instance.state.expectedRevision, 1); assert.equal(instance.state.draft.args, '["my-draft"]');
    await instance.reload(); assert.equal(instance.state.expectedRevision, 2); assert.equal(instance.state.dirty, false); assert.deepEqual(JSON.parse(instance.state.draft.args), binding.args);
    assert.equal(JSON.stringify(instance.state).includes('TOP_SECRET'), false);
  });

  test('explicit reload can recover a dirty selection removed by another window', async () => {
    let reads = 0;
    const instance = controller({read: async () => ok(view(++reads === 1 ? {} : {revision: 2, bindings: []}))});
    await instance.refresh(); await instance.select(binding.id); instance.edit('args', '["dirty"]');
    await instance.refresh(); assert.equal(instance.state.selectedId, binding.id); assert.equal(instance.state.dirty, true);
    assert.equal(await instance.reload(), true); assert.equal(instance.state.selectedId, ''); assert.equal(instance.state.expectedRevision, 2);
    assert.equal(instance.state.dirty, false);
  });

  test('remove uses selected key/revision, then refreshes view without autoconnection', async () => {
    const requests = [];
    const instance = controller({read: async () => ok(view()), removeBinding: async request => {requests.push(request); return ok(view({revision: 2, bindings: []}));}});
    await instance.refresh(); await instance.select(binding.id);
    assert.equal(await instance.remove(), true); assert.deepEqual(plain(requests[0]), {workspaceId: workspace.id, serverName: binding.serverName, expectedRevision: 1});
    assert.equal(instance.state.selectedId, ''); assert.equal(instance.state.view.status.state, 'dormant'); assert.equal(instance.state.notice, 'removed');
  });

  test('rendered form has registry select, separate fields, identity/status safety and no secrets editor', async () => {
    const instance = controller({read: async () => ok(view({status: {...view().status, state: 'active', owners: [
      {agentId: 'a', workspaceId: workspace.id, serverName: binding.serverName, generation: 1, state: 'ready', identity: 'verified'},
      {agentId: 'foreign', workspaceId: 'elsewhere', serverName: binding.serverName, generation: 1, state: 'ready', identity: 'unverified'}
    ]}}))});
    await instance.refresh(); await instance.select(binding.id);
    const t = key => client.locales.zh[key], tree = expand(client.WorkspaceMcpPage({t, controller: instance})), content = text(tree);
    assert.match(content, /连接成功不等于安全授权/); assert.match(content, /连接就绪 · 已验证/); assert.match(content, /值不会读取或显示/);
    assert.match(content, /保存配置不需要重启/);
    assert.equal(elements(tree, element => element.type === 'textarea').length, 1);
    assert.equal(elements(tree, element => element.type === 'input' && /workspaceId/.test(element.props.id || '')).length, 0);
    assert.equal(elements(tree, element => ['input', 'textarea'].includes(element.type) && /env|token|password/i.test(element.props.id || '')).length, 0);
    assert.equal(elements(tree, element => element.type === 'select' && /workspaceId/.test(element.props.id)).length, 1);
    assert.equal(elements(tree, element => element.type === 'input' && element.props.type === 'file').length, 0);
    instance.dispose(); assert.equal(await instance.refresh(), false);
  });

  test('global historical error does not label a selected ready owner unavailable or leak raw errors', async () => {
    let lastError = 'WORKSPACE_MCP_ERROR: TOKEN=TOP_SECRET D:/private/command';
    const instance = controller({read: async () => ok(view({status: {...view().status, state: 'active', lastError, owners: [
      {agentId: 'selected', workspaceId: workspace.id, serverName: binding.serverName, generation: 'selected-generation', state: 'ready', identity: 'verified'},
      {agentId: 'foreign', workspaceId: 'elsewhere', serverName: binding.serverName, generation: 'foreign-generation', state: 'initializing', identity: 'unverified'}
    ]}}))});
    try {
      await instance.refresh(); await instance.select(binding.id);
      for (const locale of ['zh', 'en']) {
        const messages = client.locales[locale], tree = expand(client.WorkspaceMcpPage({t: key => messages[key], controller: instance})), content = text(tree);
        assert.ok(content.includes(messages.routeErrorHistory));
        assert.ok(content.includes(`${messages.ready} · ${messages.verified}`));
        assert.ok(!content.includes(messages.initializing), 'Foreign owner is not shown as the selected configuration');
        assert.ok(!content.includes(lastError), 'Do not expose raw global exceptions or secrets');
        assert.equal(elements(tree, element => element.type === 'p' && text(element) === messages.unavailable).length, 0);
        assert.equal(elements(tree, element => element.type === 'p' && text(element) === messages.routeErrorHistory && element.props.className === 'dsh-workspace-mcp-muted').length, 1);
      }
      lastError = null; await instance.refresh();
      const content = text(expand(client.WorkspaceMcpPage({t: key => client.locales.zh[key], controller: instance})));
      assert.ok(!content.includes(client.locales.zh.routeErrorHistory));
      assert.ok(content.includes('连接就绪 · 已验证'));
    } finally { instance.dispose(); }
  });

  const electron = process.env.OOLONG_TEST_ELECTRON || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
  test('actual runtime owner RPC and ClientRemoteService mount/read/save/removeBinding', {skip: !fs.existsSync(electron), timeout: 60000}, () => {
    const runtime = process.env.OOLONG_TEST_RUNTIME || path.join(path.dirname(electron), 'resources', 'app.asar', 'dsh');
    const result = spawnSync(electron, ['--expose-internals', fileURLToPath(import.meta.url), '--runtime-child', runtime],
      {cwd: root, env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, encoding: 'utf8', timeout: 55000, maxBuffer: 2 * 1024 * 1024});
    assert.ifError(result.error); assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
    assert.match(result.stdout, /PASS actual workspace MCP owner RPC and ClientRemoteService/);
  });
}

async function runRuntime(runtime) {
  const {registerHooks} = await import('node:module');
  const hooks = registerHooks({resolve(specifier, context, next) {
    if (specifier.startsWith('@deepseek-ai/') || specifier === 'zod') return next(specifier, {...context, parentURL: pathToFileURL(path.join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')).href});
    return next(specifier, context);
  }});
  const fsp = await import('node:fs/promises'), os = await import('node:os');
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-mcp-api-'));
  let ctx, browser, instance;
  try {
    const {Context} = await import('@deepseek-ai/cordis');
    const {default: Subprocess} = await import('@deepseek-ai/dsh-subprocess-local');
    const {default: Typert} = await import('@deepseek-ai/dsh-typert-registry');
    const {remoteMethods} = await import('@deepseek-ai/dsh-typert-protocol');
    const {TypertGatewayService} = await import('@deepseek-ai/dsh-api-gateway');
    const {z: realZod} = await import('zod');
    const {default: Api} = await import(pathToFileURL(path.join(root, 'bundles/workspace-mcp/lib/settings-api.js')).href);
    const {WorkspaceMcpStore} = await import(pathToFileURL(path.join(root, 'bundles/workspace-mcp/lib/settings.js')).href);
    const wsPath = path.join(home, 'workspace'); await fsp.mkdir(wsPath);
    const entity = {id: 'runtime-workspace', title: 'Runtime fixture', path: wsPath};
    const store = new WorkspaceMcpStore(path.join(home, 'settings.json'));
    const status = {state: 'dormant', connections: 0, pending: 0, owners: [], lastError: null};
    ctx = new Context(); await ctx.plugin(Subprocess); await ctx.plugin(Typert);
    ctx.provide('workspaceRegistry', {list: () => [entity], get: id => id === entity.id ? entity : undefined});
    ctx.provide('workspaceMcpStore', store); ctx.provide('workspaceMcpRouter', {status: () => status});
    await ctx.plugin(Api);
    ctx.provide('remoteAccess', {decide: () => ({kind: 'allow'})}); await ctx.plugin(TypertGatewayService, {});
    const peer = {principal: {kind: 'owner'}, signal: new AbortController().signal};
    const rpc = (method, request, caller = peer) => ctx.typertGateway.invokeRpc('workspaceMcpSettings/' + method, {args: {request}}, new AbortController().signal, caller);
    assert.deepEqual(remoteMethods(ctx.workspaceMcpSettings).map(m => m.method).sort(), ['read', 'removeBinding', 'save']);
    for (const principal of [undefined, null, {kind: 'member'}, {kind: 'agent'}]) {
      const scoped = ctx.extend({invocation: {peer: {principal}}}).get('workspaceMcpSettings');
      for (const method of ['read', 'save', 'removeBinding']) await assert.rejects(scoped[method]({}), error => error.code === 'gateway/forbidden');
    }
    assert.equal((await rpc('read', {}, {principal: {kind: 'member'}, signal: peer.signal})).error.code, 'gateway/forbidden');
    assert.equal((await rpc('read', {})).ok, true);
    const config = {serverName: 'test-server', command: process.execPath, cwd: wsPath, args: [], identityMode: 'unverified', env: {TOKEN: 'RUNTIME_TOP_SECRET'}};
    const saved = await rpc('save', {workspaceId: entity.id, expectedRevision: 0, binding: config});
    assert.equal(saved.ok, true, JSON.stringify(saved.error)); assert.equal(saved.value.revision, 1);
    assert.equal(saved.value.bindings[0].hasEnvironment, true); assert.equal(saved.value.bindings[0].env, undefined);
    assert.equal(JSON.stringify(saved.value).includes('RUNTIME_TOP_SECRET'), false);
    assert.equal((await rpc('save', {workspaceId: entity.id, expectedRevision: 0, binding: config})).error.code, 'workspace-mcp/conflict');
    assert.equal((await rpc('save', {workspaceId: 'foreign', expectedRevision: 1, binding: config})).error.code, 'gateway/bad-request');
    await ctx.typert.local.get('workspaceMcpSettings/read').result.create().parseAsync(saved.value);
    browser = new Context(); await browser.plugin(Typert);
    browser.provide('connection', {interactions: 'none', rpc: {open() {}, call: async (_prefix, endpoint, payload, signal) => ctx.typertGateway.invokeRpc(endpoint, JSON.parse(JSON.stringify(payload)), signal, peer)}});
    await browser.plugin(await import('@deepseek-ai/dsh-api-gateway/client'));
    const dictionaries = {}, pages = [];
    browser.provide('locale', {bind: ns => key => dictionaries[ns]?.zh?.[key] || key, register: (ns, values) => {dictionaries[ns] = values; return () => {};}});
    browser.provide('slots', {inject: (_name, callback) => callback(), register: (options, component) => {pages.push({options, component}); return () => {};}});
    let exports;
    vm.runInNewContext(bundle, {window: {__ModuleLoader__: {load: registration => {exports = registration.factory(name => name === 'react' ? fakeReact : name === 'zod' ? {z: realZod} : assert.fail('Unexpected dependency'));}}}});
    await browser.plugin(exports);
    assert.ok(browser.get('remote.workspaceMcpSettings')); assert.equal(pages.length, 1); assert.equal(pages[0].options.id, 'workspace-mcp');
    instance = pages[0].options.inject().controller; instance.confirm = () => true;
    assert.equal(await instance.refresh(), true); await instance.select(saved.value.bindings[0].id); instance.edit('args', '["--fixture"]');
    assert.equal(await instance.save(), true); assert.equal(store.revision, 2); assert.equal(store.list()[0].env.TOKEN, 'RUNTIME_TOP_SECRET');
    assert.equal(JSON.stringify(instance.state).includes('RUNTIME_TOP_SECRET'), false);
    assert.equal(status.state, 'dormant'); assert.equal(status.connections, 0);
    const persisted = new WorkspaceMcpStore(store.file); await persisted.load(); assert.equal(persisted.revision, 2);
    assert.equal(await instance.remove(), true); assert.equal(store.revision, 3); assert.equal(store.list().length, 0);
    console.log('PASS actual workspace MCP owner RPC and ClientRemoteService: descriptors, strict default denial, registry entity, persistence, conflict, env omission, dormant read/save/removeBinding');
  } finally {
    instance?.dispose(); await browser?.fiber.dispose(); await ctx?.fiber.dispose(); hooks.deregister();
    // This exact path was created by mkdtemp above and is only this test's fixture directory.
    assert.ok(path.isAbsolute(home) && path.basename(home).startsWith('dsh-workspace-mcp-api-'));
    await fsp.rm(home, {recursive: true, force: true});
  }
}
