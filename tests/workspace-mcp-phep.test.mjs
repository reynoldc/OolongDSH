import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, realpath, rm, symlink, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPhepValidator } from '../bundles/workspace-mcp/lib/phep.js';

let temp, root, other, project, foreign, bat, otherBat;
const fake = fileURLToPath(new URL('./fixtures/workspace-mcp/fake-phep.mjs', import.meta.url));
const digest = value => createHash('sha1').update(path.resolve(value).replaceAll('\\', '/').toLowerCase(), 'utf8').digest('hex');
const schemaHash = 'd746974fa9afd5e9';
const schema = { type: 'object', properties: {}, required: [], additionalProperties: false };
const wrap = result => ({ isError: false, structuredContent: { ok: true, result } });
const errorCode = /^(WORKSPACE_MCP_IDENTITY_)/;
const expectFailure = (promise, code) => assert.rejects(promise, error => {
  assert.ok(error instanceof Error);
  assert.match(error.code, errorCode);
  if (code) assert.equal(error.code, `WORKSPACE_MCP_IDENTITY_${code}`);
  assert.ok(!error.message.includes(other), 'Foreign root must not leak in errors');
  assert.ok(!error.message.includes('fixture-secret'), 'Environment/transport secrets must not leak');
  return true;
});
function binding(overrides = {}) {
  return { workspacePath: root, serverName: 'PHEditorPortal', command: bat, args: [], cwd: root,
    env: {}, identityMode: 'strict', validator: 'phep', ...overrides };
}
function goodPing(overrides = {}) {
  return { server: 'PHEditorPortal', protocol_version: 'v1', bridge_identity_version: 1, project_file: project,
    project_id: digest(project), editor_pid: 1234, instance_id: '0123456789abcdef0123456789abcdef', ...overrides };
}
function responses() {
  return [wrap({ items: [{ name: 'bridge_ping', domain: 'editor', gateway: 'editor_tools', schema_hash: schemaHash }], count: 1, total: 1, next_cursor: null }),
    wrap({ name: 'bridge_ping', toolset: 'editor', gateway: 'editor_tools', input_schema: schema, output_schema: null,
      annotations: { readOnlyHint: true, destructiveHint: false }, schema_hash: schemaHash }), wrap(goodPing())];
}
function connection(transform = response => response) {
  const calls = [];
  return { calls, async rawRequest(method, params, options) {
    const index = calls.length;
    calls.push({ method, params: structuredClone(params), options });
    return transform(structuredClone(responses()[index % 3]), index, calls);
  } };
}
const controlSet = [
  { method: 'tools/call', params: { name: 'list_tools', arguments: { domain: 'editor', query: 'bridge_ping', limit: 50 } } },
  { method: 'tools/call', params: { name: 'describe_tool', arguments: { tool_name: 'bridge_ping' } } },
  { method: 'tools/call', params: { name: 'editor_tools', arguments: { op: 'bridge_ping', params: {} } } },
];
const received = conn => conn.calls.map(({ method, params }) => ({ method, params }));
before(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'oolong-phep-unit-'));
  root = path.join(temp, 'Synthetic Alpha'); other = path.join(temp, 'Synthetic Beta');
  for (const directory of [root, other]) await mkdir(path.join(directory, 'Plugins', 'PHEditorPortal', 'Tools'), { recursive: true });
  project = path.join(root, 'Synthetic.uproject'); foreign = path.join(other, 'Synthetic.uproject');
  bat = path.join(root, 'Plugins', 'PHEditorPortal', 'Tools', 'StartPHEditorPortalMCP.bat');
  otherBat = path.join(other, 'Plugins', 'PHEditorPortal', 'Tools', 'StartPHEditorPortalMCP.bat');
  for (const file of [project, foreign]) await writeFile(file, '{}\n', 'utf8');
  for (const file of [bat, otherBat]) await writeFile(file, '@echo off\nrem Fixture only: never executed\n', 'utf8');
  root = await realpath(root); other = await realpath(other); project = await realpath(project); foreign = await realpath(foreign); bat = await realpath(bat); otherBat = await realpath(otherBat);
});
after(async () => {
  // Only remove the exact, independently created synthetic temp root.
  assert.ok(path.isAbsolute(temp) && path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith('oolong-phep-unit-'));
  await rm(temp, { recursive: true, force: true });
});

test('prepare resolves canonical unique root project and freezes the transport contract', async () => {
  const validator = createPhepValidator();
  assert.equal(validator.id, 'phep');
  const original = binding();
  const prepared = await validator.prepare(original);
  assert.notEqual(prepared, original);
  assert.equal(prepared.workspacePath, root); assert.equal(prepared.cwd, root);
  assert.equal(prepared.command, bat); assert.equal(prepared.projectFile, project);
  assert.equal(prepared.phepProjectId, digest(project));
  assert.ok(Object.isFrozen(prepared)); assert.ok(Object.isFrozen(prepared.env)); assert.ok(Object.isFrozen(prepared.args));
  assert.equal(prepared.env.PH_EDITOR_PORTAL_PROJECT_FILE, project);
  assert.equal(prepared.env.PH_EDITOR_PORTAL_PLUGIN_ROOT, path.join(root, 'Plugins', 'PHEditorPortal'));
  assert.equal(prepared.env.PHEP_PLUGIN_ROOT, prepared.env.PH_EDITOR_PORTAL_PLUGIN_ROOT);
  assert.equal(prepared.env.PHEP_GATEWAY, path.join(root, 'Plugins', 'PHEditorPortal', 'Intermediate', 'MCPGateway', 'Runtime', 'phep_mcp_gateway.exe'));
  assert.equal(prepared.env.PH_EDITOR_PORTAL_MODE, 'gateway'); assert.equal(prepared.env.PH_EDITOR_PORTAL_MCP_LAUNCH, '1');
  assert.deepEqual(original.env, {}); assert.deepEqual(original.args, []);
});

test('prepare requires exactly one root project unless explicit in-workspace project was approved', async () => {
  const validator = createPhepValidator();
  const nested = path.join(root, 'nested'); await mkdir(nested);
  const explicit = path.join(nested, 'Selected.uproject'); await writeFile(explicit, '{}', 'utf8');
  const duplicate = path.join(root, 'Extra.uproject'); await writeFile(duplicate, '{}', 'utf8');
  await expectFailure(validator.prepare(binding()), 'PROJECT_AMBIGUOUS');
  assert.equal((await validator.prepare(binding({ projectFile: 'nested/Selected.uproject' }))).projectFile, await realpath(explicit));
  assert.equal(path.resolve(duplicate), path.join(root, 'Extra.uproject')); await rm(duplicate);
  const empty = path.join(temp, 'Empty'); await mkdir(path.join(empty, 'Plugins', 'PHEditorPortal', 'Tools'), { recursive: true });
  const emptyBat = path.join(empty, 'Plugins', 'PHEditorPortal', 'Tools', 'StartPHEditorPortalMCP.bat'); await writeFile(emptyBat, '', 'utf8');
  await expectFailure(validator.prepare(binding({ workspacePath: empty, cwd: empty, command: emptyBat })), 'PROJECT_AMBIGUOUS');
});

for (const [name, overrides, code] of [
  ['foreign project', () => ({ projectFile: foreign }), 'PROJECT_MISMATCH'],
  ['wrong BAT', () => ({ command: otherBat }), 'BAT_MISMATCH'],
  ['foreign cwd', () => ({ cwd: other }), 'CONFIG'],
  ['cross-project args', () => ({ args: ['serve', '--project-file', foreign] }), 'CONFIG'],
  ['duplicate target args', () => ({ args: ['--project-file', project, '--project-file', project] }), 'CONFIG'],
  ['any args in first version', () => ({ args: ['serve'] }), 'CONFIG'],
  ['loose mode', () => ({ identityMode: 'optional' }), 'CONFIG'],
  ['wrong validator', () => ({ validator: 'generic' }), 'CONFIG'],
  ['relative workspace', () => ({ workspacePath: '.' }), 'CONFIG'],
  ['missing path', () => ({ projectFile: path.join(root, 'Missing.uproject') }), 'PATH'],
  ['non-string workspace', () => ({ workspacePath: 5 }), 'CONFIG'],
  ['non-string BAT', () => ({ command: {} }), 'CONFIG'],
  ['non-string cwd', () => ({ cwd: false }), 'CONFIG'],
  ['non-project extension', () => ({ projectFile: bat }), 'PROJECT_MISMATCH'],
]) test(`prepare rejects ${name} without foreign details`, async () => expectFailure(createPhepValidator().prepare(binding(overrides())), code));

test('canonical root alias is allowed; foreign project junction cannot escape workspace', async t => {
  const alias = path.join(temp, 'Alpha Alias');
  try { await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'ENOTSUP'].includes(error.code)) { t.skip('Host cannot create synthetic symlink'); return; } throw error; }
  const aliasedBat = path.join(alias, 'Plugins', 'PHEditorPortal', 'Tools', 'StartPHEditorPortalMCP.bat');
  assert.equal((await createPhepValidator().prepare(binding({ workspacePath: alias, cwd: alias, command: aliasedBat }))).workspacePath, root);
  const escape = path.join(root, 'Foreign Junction'); await symlink(other, escape, process.platform === 'win32' ? 'junction' : 'dir');
  await expectFailure(createPhepValidator().prepare(binding({ projectFile: path.join(escape, 'Synthetic.uproject') })), 'PROJECT_MISMATCH');
});

test('environment uses SDK default whitelist, scrubs inherited targets and rejects explicit conflicts', async () => {
  const inherited = { PH_EDITOR_PORTAL_PROJECT_FILE: foreign, PH_EDITOR_PROJECT_FILE: foreign, PH_EDITOR_PORTAL_PORT: '37291', PH_EDITOR_PORTAL_STATE_ROOT: other,
    PH_EDITOR_ENGINE_DIR: other, PHEP_GATEWAY: otherBat, PYTHONPATH: other, DOTNET_STARTUP_HOOKS: other, OOLONG_TEST_SECRET: 'fixture-secret' };
  const previous = Object.fromEntries(Object.keys(inherited).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, inherited);
    const prepared = await createPhepValidator().prepare(binding({ env: { SAFE_FIXTURE: 'yes', PH_EDITOR_PROJECT_FILE: project, ph_editor_portal_mode: 'gateway' } }));
    assert.equal(prepared.env.SAFE_FIXTURE, 'yes');
    for (const key of Object.keys(inherited)) {
      if (key === 'PH_EDITOR_PORTAL_PROJECT_FILE') assert.equal(prepared.env[key], project);
      else if (key === 'PHEP_GATEWAY') assert.notEqual(prepared.env[key], otherBat);
      else assert.equal(prepared.env[key], undefined, `Inherited ${key} must not reach transport`);
    }
    for (const env of [
      { PH_EDITOR_PORTAL_PROJECT_FILE: foreign }, { PH_EDITOR_PROJECT_FILE: foreign }, { PH_EDITOR_PORTAL_PLUGIN_ROOT: other },
      { PH_EDITOR_PORTAL_MODE: 'python' }, { PH_EDITOR_PORTAL_MCP_LAUNCH: '0' }, { PHEP_GATEWAY: otherBat },
      { PH_EDITOR_PORTAL_PORT: '37291' }, { PH_EDITOR_PORTAL_PORT_FILE: other }, { PH_EDITOR_PORTAL_STATE_ROOT: other },
      { PH_EDITOR_ENGINE_DIR: other }, { PYTHONPATH: 'fixture-secret' }, { DOTNET_STARTUP_HOOKS: 'fixture-secret' },
      { SAFE: 'yes', safe: 'no' }, { SAFE: 1 },
    ]) await expectFailure(createPhepValidator().prepare(binding({ env })), 'ENV_CONFLICT');
  } finally { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

test('initialize and each business/meta request use exactly public discovery, describe and gateway ping', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), conn = connection(), controller = new AbortController();
  const identity = await validator.initialize(conn, prepared, controller.signal);
  assert.ok(Object.isFrozen(identity)); assert.equal(identity.instanceId, goodPing().instance_id);
  assert.equal(identity.projectFile, project); assert.equal(identity.projectId, digest(project));
  assert.deepEqual(received(conn), controlSet);
  const requests = [
    ['tools/call', { name: 'editor_tools', arguments: { op: 'system_stats', params: {} } }],
    ['tools/call', { name: 'list_tools', arguments: { domain: 'editor' } }],
    ['tools/call', { name: 'describe_tool', arguments: { tool_name: 'system_stats' } }],
    ['tools/call', { name: 'playbooks', arguments: { action: 'search', domain: 'editor' } }],
    ['tools/list', {}], ['resources/list', {}], ['resources/templates/list', {}],
    ['resources/read', { uri: 'unreal://tool-surface' }], ['prompts/list', {}], ['prompts/get', { name: 'fixture' }],
  ];
  for (const [method, params] of requests) assert.equal(await validator.beforeRequest(conn, prepared, method, params, identity, controller.signal), identity);
  assert.deepEqual(received(conn), Array.from({ length: 11 }, () => controlSet).flat());
  assert.equal(conn.calls.length, 33);
  assert.ok(conn.calls.every(call => call.options.signal === controller.signal));
  assert.deepEqual(conn.calls.map(call => call.options.timeout), Array.from({ length: 11 }, () => [15000, 15000, 90000]).flat(), 'Only guarded bridge identity control receives the discovery+HTTP budget');
  assert.ok(conn.calls.every(call => call.params.name !== 'bridge_ping'), 'No naked ping and no business dispatch by validator');
});

test('extended identity budget still cancels during ping and never grants a usable proof', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), controller = new AbortController();
  let calls = 0;
  const conn = { async rawRequest(method, params, options) {
    const index = calls++;
    assert.equal(options.signal, controller.signal);
    assert.equal(options.timeout, index === 2 ? 90000 : 15000);
    if (index === 2) {
      controller.abort();
      throw new Error('fixture-secret cancelled transport');
    }
    return structuredClone(responses()[index]);
  } };
  await expectFailure(validator.initialize(conn, prepared, controller.signal), 'CANCELLED');
  assert.equal(calls, 3);
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, {}, undefined), 'CONNECTION');
  assert.equal(calls, 3, 'Cancellation must not retry or initialize a replacement');
});

for (const [name, changes] of [
  ['wrongProject', () => ({ project_file: foreign, project_id: digest(foreign) })],
  ['missing project', () => ({ project_file: undefined })],
  ['wrong server', () => ({ server: 'ForeignServer' })],
  ['wrong protocol version', () => ({ protocol_version: 'v2' })],
  ['unguarded', () => ({ bridge_identity_version: 0, instance_id: undefined })],
  ['bad identity version type', () => ({ bridge_identity_version: '1' })],
  ['missing instance', () => ({ instance_id: undefined })],
  ['non-hex instance', () => ({ instance_id: 'z'.repeat(32) })],
  ['zero PID', () => ({ editor_pid: 0 })],
  ['string PID', () => ({ editor_pid: '1234' })],
  ['boolean PID', () => ({ editor_pid: true })],
  ['bad digest', () => ({ project_id: '0'.repeat(40) })],
  ['relative project', () => ({ project_file: 'Synthetic.uproject' })],
]) test(`initialize refuses ${name} with complete 3-request evidence`, async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding());
  const conn = connection((response, index) => { if (index === 2) response.structuredContent.result = goodPing(changes()); return response; });
  await expectFailure(validator.initialize(conn, prepared)); assert.deepEqual(received(conn), controlSet);
});

test('offline and transport error never use fallback or expose raw error data', async () => {
  for (const offline of ['envelope', 'isError', 'transport']) {
    const validator = createPhepValidator(), prepared = await validator.prepare(binding());
    const conn = connection((response, index) => {
      if (index !== 2) return response;
      if (offline === 'transport') throw new Error(`fixture-secret ${other}`);
      if (offline === 'isError') return { ...response, isError: true };
      return { isError: false, structuredContent: { ok: false, error: { message: `fixture-secret ${other}` } } };
    });
    await expectFailure(validator.initialize(conn, prepared), 'UNAVAILABLE'); assert.deepEqual(received(conn), controlSet);
    await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, {}, undefined), 'CONNECTION');
    assert.equal(conn.calls.length, 3);
  }
});

test('strict MCP parsing prefers structured envelope and permits only single bounded valid JSON text fallback', async () => {
  const good = createPhepValidator(), prepared = await good.prepare(binding());
  const textConn = connection(response => ({ content: [{ type: 'text', text: JSON.stringify(response.structuredContent) }] }));
  await good.initialize(textConn, prepared); assert.deepEqual(received(textConn), controlSet);
  const invalid = [
    response => ({ ...response, structuredContent: null, content: [{ type: 'text', text: JSON.stringify(response.structuredContent) }] }),
    () => ({ structuredContent: { ok: 'true', result: {} } }),
    () => ({ structuredContent: { ok: true } }),
    () => ({ structuredContent: { ok: true, result: [] } }),
    () => ({ content: [] }), () => ({ content: [{ type: 'text', text: '{bad' }] }),
    response => ({ content: [{ type: 'text', text: JSON.stringify(response.structuredContent) }, { type: 'text', text: '{}' }] }),
    () => ({ content: [{ type: 'text', text: ' '.repeat(65537) }] }),
    () => ({ isError: 'false', structuredContent: { ok: true, result: {} } }),
  ];
  for (const change of invalid) {
    const validator = createPhepValidator(), local = await validator.prepare(binding()), conn = connection(change);
    await expectFailure(validator.initialize(conn, local), 'PROTOCOL'); assert.deepEqual(received(conn), controlSet.slice(0, 1));
  }
});

test('missing/ambiguous/untrusted routes or schemas stop before an unsafe ping', async () => {
  const failures = [
    [0, response => { response.structuredContent.result.items = []; response.structuredContent.result.count = 0; response.structuredContent.result.total = 0; }],
    [0, response => { response.structuredContent.result.items[0].gateway = 'scripting_tools'; }],
    [0, response => { const result = response.structuredContent.result; result.items.push({ ...result.items[0] }); result.count = result.total = 2; }],
    [0, response => { response.structuredContent.result.next_cursor = '50'; }],
    [1, response => { response.structuredContent.result.gateway = 'scripting_tools'; }],
    [1, response => { response.structuredContent.result.input_schema.properties.project_file = { type: 'string' }; }],
    [1, response => { response.structuredContent.result.annotations.readOnlyHint = false; }],
    [1, response => { response.structuredContent.result.schema_hash = '0'.repeat(16); }],
    [1, response => { delete response.structuredContent.result.input_schema; }],
  ];
  for (const [step, change] of failures) {
    const validator = createPhepValidator(), prepared = await validator.prepare(binding());
    const conn = connection((response, index) => { if (index === step) change(response); return response; });
    await expectFailure(validator.initialize(conn, prepared), 'ROUTE'); assert.deepEqual(received(conn), controlSet.slice(0, step + 1));
  }
});

test('beforeRequest rejects instance, PID and catalog drift and revokes connection proof', async () => {
  for (const mode of ['instance', 'pid', 'schema']) {
    const validator = createPhepValidator(), prepared = await validator.prepare(binding());
    const conn = connection((response, index) => {
      if (mode === 'schema' && [3, 4].includes(index)) response.structuredContent.result[index === 3 ? 'items' : 'schema_hash'] = index === 3 ? [{ name: 'bridge_ping', domain: 'editor', gateway: 'editor_tools', schema_hash: '0'.repeat(16) }] : '0'.repeat(16);
      if (index === 5 && mode === 'instance') response.structuredContent.result.instance_id = 'f'.repeat(32);
      if (index === 5 && mode === 'pid') response.structuredContent.result.editor_pid++;
      return response;
    });
    const identity = await validator.initialize(conn, prepared);
    await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, identity), 'INSTANCE_CHANGED');
    assert.deepEqual(received(conn), [...controlSet, ...controlSet]);
    await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, identity), 'CONNECTION'); assert.equal(conn.calls.length, 6);
  }
});

test('cannot borrow another connection, binding or validator proof; cancellation sends nothing', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), conn = connection();
  const identity = await validator.initialize(conn, prepared);
  const stranger = connection();
  await expectFailure(validator.beforeRequest(stranger, prepared, 'tools/list', {}, identity), 'CONNECTION'); assert.equal(stranger.calls.length, 0);
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, { ...identity }), 'CONNECTION');
  const freshBinding = await validator.prepare(binding());
  await expectFailure(validator.beforeRequest(conn, freshBinding, 'tools/list', {}, identity), 'CONNECTION');
  await expectFailure(createPhepValidator().initialize(conn, prepared), 'CONFIG');
  const controller = new AbortController(); controller.abort();
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/list', {}, identity, controller.signal), 'CANCELLED');
  assert.equal(conn.calls.length, 3);
});

test('recursive gateway targets and read-only meta targets reject cross-project overrides with zero extra requests', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), conn = connection();
  const identity = await validator.initialize(conn, prepared);
  const targets = [
    { project_file: foreign }, { projectFile: foreign }, { project_file_path: foreign }, { target_project_path: foreign },
    { project: foreign }, { project_root: other }, { workspacePath: other },
    { nested: [{ project_file: foreign }] }, { project_id: digest(foreign) }, { instance_id: 'f'.repeat(32) },
    { editor_pid: 5 }, { plugin_root: path.join(other, 'Plugins', 'PHEditorPortal') }, { port: 37291 },
    { engine_root: other }, { port_file: foreign }, { state_root: other }, { env: { PH_EDITOR_PROJECT_FILE: foreign } },
    { file_path: path.join(other, 'output.txt') }, { file_path: '/Game/not-a-virtual-file.txt' }, { uri: pathToFileURL(foreign).href },
    { file_path: `${root}-Sibling/output.txt` }, { project_file: null },
  ];
  for (const target of targets) {
    for (const name of ['scripting_tools', 'list_tools']) {
      const args = name === 'scripting_tools' ? { op: 'exec_python_command', params: target } : target;
      await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name, arguments: args }, identity), 'TARGET');
      assert.equal(conn.calls.length, 3);
    }
  }
  await expectFailure(validator.beforeRequest(conn, prepared, 'resources/read', { uri: pathToFileURL(foreign).href }, identity), 'TARGET');
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name: 'bridge_ping', arguments: {} }, identity), 'ROUTE');
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name: 'scripting_tools', arguments: { op: 'exec_python_command', params: [] } }, identity), 'REQUEST');
  assert.equal(conn.calls.length, 3);
});

test('safe same-project targets and absent output descendants pass; scripts remain opaque, not sandboxed', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), conn = connection();
  const identity = await validator.initialize(conn, prepared);
  const params = { project_file: project, project_id: identity.projectId, instance_id: identity.instanceId, editor_pid: identity.editorPid,
    nested: [{ workspace_path: root, plugin_root: path.join(root, 'Plugins', 'PHEditorPortal'), file_path: path.join(root, 'Saved', 'absent', 'output.json'), asset_path: '/Game/Characters/Hero' }],
    command_text: `print(${JSON.stringify(other)})`, script: `open(${JSON.stringify(foreign)})` };
  await validator.beforeRequest(conn, prepared, 'tools/call', { name: 'scripting_tools', arguments: { op: 'exec_python_command', params } }, identity);
  assert.deepEqual(received(conn), [...controlSet, ...controlSet]);
});

test('existing ancestor junction escapes and cyclic/deep params are refused', async () => {
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), conn = connection(), identity = await validator.initialize(conn, prepared);
  const escape = path.join(root, 'Foreign Junction');
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name: 'editor_tools', arguments: { op: 'system_stats', params: { file_path: path.join(escape, 'absent-output.txt') } } }, identity), 'TARGET');
  const cyclic = {}; cyclic.self = cyclic;
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name: 'list_tools', arguments: cyclic }, identity), 'TARGET');
  let deep = {}; for (let index = 0; index < 40; index++) deep = { nested: deep };
  await expectFailure(validator.beforeRequest(conn, prepared, 'tools/call', { name: 'list_tools', arguments: deep }, identity), 'TARGET');
  assert.equal(conn.calls.length, 3);
});

for (const mode of ['good', 'wrong', 'missing', 'offline', 'unguarded']) test(`builtin stdio fake ${mode}: exact full JSONRPC request set, public-only surface and validator result`, async () => {
  const logfile = path.join(temp, `fake-${mode}.jsonl`);
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'unit', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ...controlSet.map((request, index) => ({ jsonrpc: '2.0', id: index + 3, ...request })),
    { jsonrpc: '2.0', id: 6, method: 'resources/list', params: {} },
    { jsonrpc: '2.0', id: 7, method: 'resources/templates/list', params: {} },
    { jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'unreal://tool-surface' } },
    { jsonrpc: '2.0', id: 9, method: 'prompts/list', params: {} },
    { jsonrpc: '2.0', id: 10, method: 'server/discover', params: {} },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bridge_ping', arguments: {} } },
  ];
  const child = spawnSync(process.execPath, [fake, '--project-file', project, '--mode', mode, '--log', logfile], {
    cwd: root, input: messages.map(message => JSON.stringify(message)).join('\n') + '\n', encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
  });
  assert.ifError(child.error); assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(reply => reply.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(replies[0].result.serverInfo.name, 'fake-phep');
  assert.deepEqual(replies[1].result.tools.map(tool => tool.name), ['list_tools', 'describe_tool', 'editor_tools', 'playbooks']);
  assert.equal(replies[9].error.code, -32601); assert.equal(replies[10].error.code, -32601);
  const logs = (await readFile(logfile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(logs.map(row => row.seq), logs.map((_row, index) => index + 1));
  assert.equal(logs[0].event, 'start'); assert.equal(logs.at(-1).event, 'exit');
  assert.deepEqual(logs.filter(row => row.event === 'request').map(({ id, method, params }) => ({ id, method, params })), messages.map(message => ({ id: message.id ?? null, method: message.method, params: message.params })));
  assert.equal(logs.at(-1).requests, messages.length); assert.equal(logs.at(-1).pingCount, 1);
  assert.equal(logs.filter(row => row.event === 'response').length, 11);
  const validator = createPhepValidator(), prepared = await validator.prepare(binding()), wire = replies.slice(2, 5).map(reply => reply.result), calls = [];
  const conn = { async rawRequest(method, params) { calls.push({ method, params }); return wire[calls.length - 1]; } };
  if (mode === 'good') assert.equal((await validator.initialize(conn, prepared)).projectId, digest(project));
  else await expectFailure(validator.initialize(conn, prepared));
  assert.deepEqual(calls, controlSet);
});
