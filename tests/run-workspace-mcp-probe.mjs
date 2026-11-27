// Stage A only: installed Desktop services and actual Agents; private DSH_HOME.
// No Loader profile boot, network listener, live MCP endpoint, or LLM request.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const runtime = process.argv[2];
assert.ok(runtime && path.isAbsolute(runtime), 'Supply installed Desktop runtime directory');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = await fs.realpath(os.tmpdir());
const home = await fs.mkdtemp(path.join(temporaryRoot, 'oolong-workspace-mcp-'));
const originalHome = process.env.DSH_HOME;
process.env.DSH_HOME = home;
const anchor = pathToFileURL(path.join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/') || specifier.startsWith('@modelcontextprotocol/'))
    return next(specifier, { ...context, parentURL: anchor });
  return next(specifier, context);
} });
let ctx;
const handles = [];
const connections = [];
const attachments = new Map();
const checks = [];
const executions = [];
let callNumber = 0;
let llmCalls = 0;
const check = (name, detail) => checks.push({ name, detail });

try {
  const { Context } = await import('@deepseek-ai/cordis');
  const { createScope, scopeOf } = await import('@deepseek-ai/dsh-scope');
  const { Loader } = await import('@deepseek-ai/cordis-plugin-loader');
  const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt');
  const { ToolRuntime, defineTool } = await import('@deepseek-ai/dsh-tools');
  const { default: Sessions } = await import('@deepseek-ai/dsh-session');
  const { default: Projections } = await import('@deepseek-ai/dsh-session-projection');
  const { default: Agents, assembleContextFor } = await import('@deepseek-ai/dsh-agent');
  const { default: AgentLoop } = await import('@deepseek-ai/dsh-agent-loop');
  const { default: Presets } = await import('@deepseek-ai/dsh-agent-preset-registry');
  const { default: LocalFs } = await import('@deepseek-ai/dsh-fs-local');
  const { default: WorkingDirectory } = await import('@deepseek-ai/dsh-working-directory');
  const { default: Resources } = await import('@deepseek-ai/dsh-mcp-resources');
  const { createMcpToolDefinition } = await import('@deepseek-ai/dsh-mcp-client');
  const { Client } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  assert.equal(typeof createMcpToolDefinition, 'function');
  const workspaces = {};
  for (const target of ['A', 'B']) {
    const directory = path.join(home, target);
    await fs.mkdir(directory);
    workspaces[target] = await fs.realpath(directory);
  }
  ctx = new Context();
  // Dependency presence only: a turn/model request is a hard failure.
  ctx.provide('llm', new Proxy({}, { get(_object, key) {
    if (key === 'then') return undefined;
    return () => { llmCalls++; throw new Error(`Unexpected LLM operation: ${String(key)}`); };
  } }));
  async function mount(context, plugin, config = {}) {
    const fiber = context.plugin(plugin, config);
    await fiber.await();
    assert.equal(fiber.state, 2, 'Fixture plugin dependencies unavailable');
    return fiber;
  }
  await mount(ctx, Loader, { baseUrl: repo });
  await mount(ctx, SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
  await mount(ctx, Projections);
  await mount(ctx, Sessions);
  await mount(ctx, Agents);
  await mount(ctx, ToolRuntime, { mode: 'native' });
  await mount(ctx, Resources);
  await mount(ctx, LocalFs);
  await mount(ctx, WorkingDirectory, { defaultDirectory: repo });
  await mount(ctx, AgentLoop, { agents: [], maxParallelToolCalls: 10 });
  await mount(ctx, Presets, { default: 'fixture' });
  const unregisterFixture = await ctx.agentPresets.register({ id: 'fixture', name: 'Workspace fixture', plugins: [] });
  const unregisterBlank = await ctx.agentPresets.register({ id: 'blank', plugins: [] });
  const shared = await ctx.agentPresets.acquireScope('fixture');
  const sharedScope = createScope(ctx, shared.key);
  let removeSentinel;
  await mount(sharedScope.ctx, { inject: ['tools'], apply(inner) {
    removeSentinel = inner.tools.register(defineTool({
      name: 'fixture_preset_sentinel', description: 'Neutral shared generation marker',
      parameters: {}, output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute: () => ({ shared: true }),
    }));
  } });
  const binding = new Map(); // Explicit fixture owner binding, NOT production Workspace registry.
  const server = 'WorkspaceFixture';
  const publicName = raw => `mcp__${server}__${raw}`;
  async function catalog(client, method, key) {
    const items = [], cursors = [];
    let cursor;
    do {
      const wireMethod = { listTools: 'tools/list', listResources: 'resources/list', listResourceTemplates: 'resources/templates/list' }[method];
      const page = await client.request({ method: wireMethod, params: cursor === undefined ? {} : { cursor } });
      items.push(...page[key]);
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        assert.ok(!cursors.includes(cursor), 'Repeated cursor');
        cursors.push(cursor);
      }
      assert.ok(cursors.length <= 5, 'Unbounded discovery');
    } while (cursor !== undefined);
    return { items, cursors };
  }
  async function connect(owner, target) {
    const id = `${owner.id}-${connections.length + 1}`;
    const log = path.join(home, `${id}.jsonl`);
    const gate = path.join(home, `${id}.gate`);
    const client = new Client({ name: 'oolong-stage-a', version: '0.0.1' }, {
      capabilities: {}, versionNegotiation: { mode: 'auto' },
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(repo, 'tests/fixtures/workspace-mcp/fake-server.mjs'), '--target', target, '--log', log, '--gate-file', gate],
      cwd: workspaces[target], env: { ELECTRON_RUN_AS_NODE: '1' }, stderr: 'inherit',
    });
    const connection = { id, owner, target, log, gate, client, transport, closed: false };
    connections.push(connection);
    client.onclose = () => { connection.closed = true; };
    await client.connect(transport);
    connection.pid = transport.pid;
    connection.tools = await catalog(client, 'listTools', 'tools');
    connection.resources = await catalog(client, 'listResources', 'resources');
    connection.templates = await catalog(client, 'listResourceTemplates', 'resourceTemplates');
    assert.deepEqual(connection.tools.items.map(t => t.name), ['workspace_echo', `target_only_${target}`]);
    assert.equal(connection.resources.items.length, 2);
    assert.equal(connection.templates.items.length, 2);
    for (const type of ['tools', 'resources', 'templates']) assert.equal(connection[type].cursors.length, 1);
    // SDK 2.2 aggregates no-cursor calls, unlike the explicit per-page request path above.
    for (const [method, type, key] of [['listTools', 'tools', 'tools'], ['listResources', 'resources', 'resources'], ['listResourceTemplates', 'templates', 'resourceTemplates']]) {
      const aggregate = await client[method]();
      assert.deepEqual(aggregate[key], connection[type].items);
      assert.equal(aggregate.nextCursor, undefined);
    }
    return connection;
  }
  async function attach(agent) {
    assert.ok(!attachments.has(agent), 'Double attachment');
    const target = binding.get(agent);
    assert.ok(target, 'No explicit owner binding');
    assert.equal(await fs.realpath(agent.session.header.cwd), workspaces[target]);
    const connection = await connect(agent, target);
    const disposers = [];
    const inFlight = new Set();
    const controls = new Set();
    let disposed = false;
    let closing;
    function assertOwner(exec) {
      if (disposed || connection.closed) throw new Error('Fixture connection closed');
      if (exec.agent !== agent || binding.get(exec.agent) !== target) throw new Error('Fixture owner mismatch');
    }
    function request(exec, action) {
      assertOwner(exec);
      const control = new AbortController();
      const relay = () => control.abort(exec.signal.reason);
      if (exec.signal.aborted) relay(); else exec.signal.addEventListener('abort', relay, { once: true });
      controls.add(control);
      const pending = (async () => {
        control.signal.throwIfAborted();
        return action({ signal: control.signal, timeout: 8000 });
      })().finally(() => {
        exec.signal.removeEventListener('abort', relay);
        controls.delete(control);
        inFlight.delete(pending);
      });
      inFlight.add(pending);
      return pending;
    }
    const close = () => closing ??= (async () => {
      disposed = true;
      for (const remove of disposers.reverse()) await remove();
      for (const control of controls) control.abort(new Error('Fixture owner unloaded'));
      await Promise.allSettled([...inFlight]);
      await connection.client.close();
      assert.equal(connection.closed, true, 'SDK close notification not observed');
      if (attachments.get(agent)?.connection === connection) attachments.delete(agent);
    })();
    // Register teardown before publication. Also retain the exact owner disposer for simulated unload.
    const removeOwnerEffect = agent.ctx.effect(() => close, `fixture.connection(${connection.id})`);
    let registrationFiber;
    try {
      registrationFiber = await mount(agent.ctx, { inject: ['tools', 'mcpResources', 'systemPrompt'], apply(inner) {
      for (const definition of connection.tools.items) {
        disposers.push(inner.tools.register(createMcpToolDefinition(inner, {
          name: publicName(definition.name), rawName: definition.name,
          description: definition.description, inputSchema: definition.inputSchema,
          call: (args, exec) => request(exec, options => connection.client.callTool({ name: definition.name, arguments: args }, options)),
        })));
      }
      connection.resourceProvider = { request: (resource, exec) => request(exec, options => {
        switch (resource.method) {
          case 'resources/list':
          case 'resources/templates/list': return connection.client.request({ method: resource.method, params: resource.cursor === undefined ? {} : { cursor: resource.cursor } }, options);
          case 'resources/read': return connection.client.readResource({ uri: resource.uri }, options);
          default: throw new Error('Unknown resource method');
        }
      }) };
      disposers.push(inner.mcpResources.register(server, connection.resourceProvider));
      disposers.push(inner.systemPrompt.section({
        name: `mcp-server:${server}`, order: 100, interpolate: false,
        text: connection.client.getInstructions(),
      }));
      } });
      const attached = { connection, close, dispose: async () => {
        await removeOwnerEffect();
        await registrationFiber.dispose();
      } };
      attachments.set(agent, attached);
      return attached;
    } catch (error) { await removeOwnerEffect(); throw error; }
  }
  async function create(id, target, parent) {
    const handle = await ctx.agents.create({
      sessionId: id, meta: { cwd: workspaces[target], agentPreset: 'fixture' }, parentAgent: parent,
      setup: async (agentCtx, agent) => {
        assert.equal(scopeOf(agentCtx), agent);
        binding.set(agent, target);
        if (parent) ctx.agentPresets.composeFrom(agentCtx, parent.ctx);
        else await ctx.agentPresets.mount(agentCtx, 'fixture');
      },
    });
    handles.push(handle);
    return handle.agent;
  }
  const a = await create('stage-a', 'A');
  const b = await create('stage-b', 'B');
  const child = await create('stage-child', 'B', a);
  assert.equal(a.constructor.name, 'ReactLoopAgent');
  assert.equal(b.constructor.name, 'ReactLoopAgent');
  assert.notEqual(a, b);
  for (const agent of [a, b, child]) {
    assert.equal(scopeOf(agent.ctx), agent);
    assert.ok(ctx.tools.get('fixture_preset_sentinel', agent));
    assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'fixture');
  }
  assert.deepEqual(new Set(ctx.agents.list()), new Set([a, b, child]));
  await attach(a);
  await attach(b);
  assert.equal(ctx.tools.get(publicName('workspace_echo'), child), undefined, 'Child must not inherit parent Agent overlay');
  await attach(child);
  check('real-agents-shared-generation', { class: a.constructor.name, independentScopes: true, childOverlayInherited: false });
  const aDefinition = ctx.tools.get(publicName('workspace_echo'), a);
  const aProvider = attachments.get(a).connection.resourceProvider;
  for (const principal of [b, undefined]) {
    const exec = { agent: principal, signal: new AbortController().signal };
    await assert.rejects(aDefinition.execute({ tag: 'forged-owner-write', operation: 'write' }, exec), /Fixture owner mismatch/);
    await assert.rejects(async () => aProvider.request({ method: 'resources/read', uri: 'fixture://identity' }, exec), /Fixture owner mismatch/);
  }
  check('captured-callback-owner-guard', { foreignAndAbsentPrincipalRejected: true, toolsAndResources: true });

  async function assemble(agent) { return ctx.systemPrompt.assemble(assembleContextFor(agent)); }
  const assemblies = {};
  for (const agent of [a, b, child]) {
    const target = binding.get(agent), foreign = target === 'A' ? 'B' : 'A';
    const assembly = await assemble(agent);
    const tools = assembly.tools.filter(t => t.name.startsWith(`mcp__${server}__`));
    assert.deepEqual(tools.map(t => t.name).sort(), [publicName('workspace_echo'), publicName(`target_only_${target}`)].sort());
    for (const tool of tools) {
      assert.match(tool.description, new RegExp(`target ${target}`));
      assert.equal(tool.parameters.properties.target.const, target);
      assert.ok(!JSON.stringify(tool).includes(`target ${foreign}`));
      assert.ok(!JSON.stringify(tool).includes(`target_only_${foreign}`));
    }
    const instructions = assembly.sections.find(s => s.name === `mcp-server:${server}`).text;
    assert.match(instructions, new RegExp(`target ${target}`));
    assert.ok(!instructions.includes(`target ${foreign}`));
    assemblies[agent.id] = { tools, instructions, contexts: assembly.contexts };
  }
  const globalAssembly = await ctx.systemPrompt.assemble();
  assert.ok(!globalAssembly.tools.some(t => t.name.startsWith(`mcp__${server}__`) || t.name === 'list_mcp_resources'));
  assert.ok(!globalAssembly.sections.some(s => s.name === `mcp-server:${server}`));
  check('full-model-catalog-isolation', { agents: Object.keys(assemblies), globalMcpAbsent: true });

  async function invoke(agent, name, args, signal = new AbortController().signal) {
    const callId = `probe-${++callNumber}`;
    const result = await ctx.tools.execute({ name, arguments: args, callId, agent, signal });
    executions.push({ callId, agent: agent.id, target: binding.get(agent), name, args, isError: result.isError, result });
    return result;
  }
  const ok = result => { assert.equal(result.isError, false, JSON.stringify(result)); return result.value; };
  const fail = result => { assert.equal(result.isError, true, JSON.stringify(result)); return result; };
  await Promise.all([a, b, child].map(async agent => {
    const target = binding.get(agent);
    for (const raw of ['workspace_echo', `target_only_${target}`]) {
      const value = ok(await invoke(agent, publicName(raw), { tag: `${agent.id}-normal-${raw}`, target }));
      assert.equal(value.structuredContent.target, target);
      assert.equal(value.structuredContent.name, raw);
    }
  }));
  for (const agent of [a, b, child]) {
    const target = binding.get(agent), foreign = target === 'A' ? 'B' : 'A';
    const pages = {};
    for (const [name, key] of [['list_mcp_resources', 'resources'], ['list_mcp_resource_templates', 'resourceTemplates']]) {
      const first = ok(await invoke(agent, name, { server }));
      const second = ok(await invoke(agent, name, { server, cursor: first.nextCursor }));
      pages[key] = [...first[key], ...second[key]];
      assert.equal(pages[key].length, 2);
      assert.deepEqual(pages[key], attachments.get(agent).connection[key === 'resources' ? 'resources' : 'templates'].items);
      assert.ok(JSON.stringify(pages[key]).includes(`target ${target}`));
      assert.ok(!JSON.stringify(pages[key]).includes(`target ${foreign}`));
      assert.ok(!JSON.stringify(pages[key]).includes(`fixture://${foreign}/`));
    }
    for (const uri of ['fixture://identity', 'fixture://identity/probe', `fixture://${target}/info`, `fixture://${target}/items/probe`]) {
      const value = ok(await invoke(agent, 'read_mcp_resource', { server, uri }));
      assert.equal(JSON.parse(value.contents[0].text).target, target);
    }
    fail(await invoke(agent, 'read_mcp_resource', { server, uri: `fixture://${foreign}/info` }));
    const otherConnection = attachments.get(target === 'A' ? b : a).connection;
    fail(await invoke(agent, 'list_mcp_resources', { server, cursor: otherConnection.resources.cursors[0] }));
    fail(await invoke(agent, 'list_mcp_resource_templates', { server, cursor: otherConnection.templates.cursors[0] }));
    fail(await invoke(agent, publicName(`target_only_${foreign}`), { tag: `${agent.id}-foreign-name` }));
    fail(await invoke(agent, publicName('workspace_echo'), { tag: `${agent.id}-foreign-arg`, target: foreign, operation: 'write' }));
    fail(await invoke(agent, 'list_mcp_resources', { server: 'MissingServer' }));
  }
  check('resources-cursors-and-foreign-rejection', { completePages: true, sharedUrisResolveCaller: true, foreignNamesAndArgumentsNoDispatch: true });
  fail(await invoke(a, publicName('workspace_echo'), { tag: 'a-tool-error', operation: 'fail' }));
  ok(await invoke(a, publicName('workspace_echo'), { tag: 'a-write', operation: 'write' }));
  ok(await invoke(b, publicName('workspace_echo'), { tag: 'b-write', operation: 'write' }));
  const preCancelled = new AbortController();
  preCancelled.abort(new Error('cancel before dispatch'));
  fail(await invoke(a, publicName('workspace_echo'), { tag: 'a-pre-cancel-write', operation: 'write' }, preCancelled.signal));

  async function rows(connection) {
    try { return (await fs.readFile(connection.log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async function waitFor(connection, predicate) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = (await rows(connection)).find(predicate);
      if (result) return result;
      await delay(10);
    }
    throw new Error(`Fixture evidence deadline: ${connection.id}`);
  }
  const ca = attachments.get(a).connection;
  const held = invoke(a, publicName('workspace_echo'), { tag: 'a-gate-hold', operation: 'hold' });
  await waitFor(ca, row => row.event === 'dispatch' && row.status === 'dispatched' && row.operation === 'hold');
  await fs.writeFile(ca.gate, 'release\n', 'utf8');
  assert.equal(ok(await held).structuredContent.releasedBy, 'gate');
  // This is the exact file created above, verified before deletion.
  assert.equal(path.dirname(await fs.realpath(ca.gate)), home);
  await fs.unlink(ca.gate);
  const cancel = new AbortController();
  const cancelled = invoke(a, publicName('workspace_echo'), { tag: 'a-cancel-hold', operation: 'hold' }, cancel.signal);
  await waitFor(ca, row => row.event === 'call' && row.params.arguments.tag === 'a-cancel-hold');
  cancel.abort(new Error('cancel active call'));
  fail(await cancelled);
  await waitFor(ca, row => row.event === 'cancel');
  check('errors-and-cancellation', { preCancelledWriteNotSent: true, sdkCancelNotification: true, isErrorRecorded: true });

  // Current cwd can change without changing the explicit routing binding.
  await ctx.workingDirectory.set(a, workspaces.B);
  assert.equal(ctx.workingDirectory.get(a.session), workspaces.B);
  assert.equal(a.session.header.cwd, workspaces.A);
  const cwdValue = ok(await invoke(a, publicName('workspace_echo'), { tag: 'a-after-cwd-change' }));
  assert.equal(cwdValue.structuredContent.target, 'A');
  check('cwd-is-not-authorization', { originalHeader: 'A', currentDirectory: 'B', dispatchTarget: 'A' });

  // Preset selection rebinds the generation, not Agent-local MCP overlays.
  assert.equal(await ctx.agentPresets.select(a, 'blank'), 'blank');
  assert.equal(ctx.tools.get('fixture_preset_sentinel', a), undefined);
  assert.ok(ctx.tools.get('fixture_preset_sentinel', b));
  assert.ok(ctx.tools.get('fixture_preset_sentinel', child));
  assert.ok(ctx.tools.get(publicName('workspace_echo'), a), 'Agent overlay must be explicitly retired on plugin/preset switch');
  await ctx.agentPresets.select(a, 'fixture');
  check('preset-switch-overlay-gate', { sharedLayerRebound: true, agentOverlayNeedsExplicitOwnerDisposer: true });

  // Plugin unload analogue: exact disposers, cancel/drain/close, then enumerate and reattach live Agents.
  const unloadPending = invoke(b, publicName('workspace_echo'), { tag: 'b-unload-hold', operation: 'hold' });
  await waitFor(attachments.get(b).connection, row => row.event === 'call' && row.params.arguments.tag === 'b-unload-hold');
  for (const attached of [...attachments.values()]) await attached.dispose();
  fail(await unloadPending);
  await assert.rejects(aDefinition.execute({ tag: 'stale-closed-write', operation: 'write' }, { agent: a, signal: new AbortController().signal }), /Fixture connection closed/);
  await assert.rejects(async () => aProvider.request({ method: 'resources/read', uri: 'fixture://identity' }, { agent: a, signal: new AbortController().signal }), /Fixture connection closed/);
  for (const agent of [a, b, child]) {
    assert.equal(ctx.tools.get(publicName('workspace_echo'), agent), undefined);
    assert.equal(ctx.tools.get('list_mcp_resources', agent), undefined);
    assert.ok(!(await assemble(agent)).sections.some(s => s.name === `mcp-server:${server}`));
  }
  // a.header.cwd is stable even after current-directory B, so reattachment stays A.
  for (const agent of ctx.agents.list()) await attach(agent);
  for (const agent of [a, b, child]) {
    const value = ok(await invoke(agent, publicName('workspace_echo'), { tag: `${agent.id}-reattached` }));
    assert.equal(value.structuredContent.target, binding.get(agent));
  }
  check('owner-unload-and-reattach', { noStaleDefinitions: true, activeRequestDrained: true, agentsEnumerated: 3 });

  const retiringLease = await ctx.agentPresets.acquireScope('fixture');
  await unregisterFixture();
  assert.equal(ctx.agentPresets.composedPreset(b.ctx), 'fixture');
  assert.ok(ctx.tools.get('fixture_preset_sentinel', b));
  await ctx.agentPresets.select(a, 'blank');
  check('retired-generation-leases', { unregisterKeepsExistingAgents: true });

  const b2 = attachments.get(b).connection;
  const disposalPending = invoke(b, publicName('workspace_echo'), { tag: 'b-agent-dispose-hold', operation: 'hold' });
  await waitFor(b2, row => row.event === 'call' && row.params.arguments.tag === 'b-agent-dispose-hold');
  await handles.find(handle => handle.agent === b).dispose();
  fail(await disposalPending);
  assert.equal(b2.closed, true);
  assert.ok(!ctx.agents.list().includes(b));
  assert.ok(ctx.tools.get(publicName('workspace_echo'), child));
  const childValue = ok(await invoke(child, publicName('workspace_echo'), { tag: 'child-after-b-dispose' }));
  assert.equal(childValue.structuredContent.target, 'B');
  check('real-agent-teardown', { connectionClosedBeforeReturn: true, otherAgentUnaffected: true });

  let rollbackAgent;
  await assert.rejects(ctx.agents.create({ sessionId: 'stage-rollback', meta: { cwd: workspaces.A }, setup: async (agentCtx, agent) => {
    rollbackAgent = agent;
    binding.set(agent, 'A');
    await ctx.agentPresets.mount(agentCtx, 'blank');
    await attach(agent);
    throw new Error('intentional setup rollback');
  } }), /intentional setup rollback/);
  assert.ok(!ctx.agents.list().includes(rollbackAgent));
  assert.ok(connections.find(c => c.owner === rollbackAgent).closed);
  assert.ok(!attachments.has(rollbackAgent));
  check('real-factory-setup-rollback', { unpublishedAgentClosed: true });

  for (const handle of handles) await handle.dispose();
  await retiringLease[Symbol.asyncDispose]();
  await shared[Symbol.asyncDispose]();
  await removeSentinel();
  await sharedScope.dispose();
  await unregisterBlank();
  await ctx.fiber.dispose();
  ctx = undefined;
  assert.equal(llmCalls, 0);
  const logReports = [];
  for (const connection of connections) {
    assert.equal(connection.closed, true);
    await waitFor(connection, row => row.event === 'exit');
    const evidence = await rows(connection);
    const processGroups = [...new Set(evidence.map(row => row.pid))].map(pid => ({ pid, rows: evidence.filter(row => row.pid === pid) }));
    for (const group of processGroups) {
      assert.deepEqual(group.rows.map(row => row.seq), group.rows.map((_row, index) => index + 1));
      assert.equal(group.rows[0].event, 'start');
      assert.equal(await fs.realpath(group.rows[0].cwd), workspaces[connection.target]);
      assert.throws(() => process.kill(group.pid, 0), error => error.code === 'ESRCH', 'Fixture process remains alive');
      if (group.pid !== connection.pid) {
        // SDK auto-negotiation uses a disposable sibling; Windows SIGTERM can omit its exit hook.
        assert.ok(group.rows.every(row => ['start', 'request', 'response', 'exit'].includes(row.event)));
        assert.ok(group.rows.filter(row => row.event === 'request').every(row => row.method === 'server/discover'), JSON.stringify(group.rows));
        assert.ok(group.rows.every(row => row.writeCount === undefined || row.writeCount === 0));
      }
    }
    assert.ok(evidence.every(row => row.target === connection.target && !Number.isNaN(Date.parse(row.time))));
    assert.equal(evidence.at(-1).event, 'exit');
    assert.equal(evidence.at(-1).pendingCount, 0);
    const calls = evidence.filter(row => row.event === 'call');
    const ownerExecutions = executions.filter(exec => exec.agent === connection.owner.id);
    for (const row of calls) {
      assert.ok(['workspace_echo', `target_only_${connection.target}`].includes(row.params.name));
      const tag = row.params.arguments.tag;
      assert.ok(ownerExecutions.some(exec => exec.args.tag === tag && exec.target === connection.target), `Unattributed wire call ${tag}`);
      assert.ok(!tag.includes('foreign-name') && !tag.includes('pre-cancel'));
      const responses = evidence.filter(item => item.pid === row.pid && item.id === row.id && item.event === 'response');
      assert.equal(responses.length, 1, `Call ${tag} must have one response or cancellation-suppression record`);
      if (responses[0].suppressed) {
        assert.ok(evidence.some(item => item.pid === row.pid && item.id === row.id && item.event === 'cancel'), `Cancelled call ${tag} lacks notification`);
      } else {
        assert.ok(responses[0].message?.result || responses[0].message?.error);
      }
      if (tag.includes('foreign-arg')) {
        assert.ok(!evidence.some(item => item.pid === row.pid && item.id === row.id && item.event === 'dispatch' && item.status === 'dispatched'));
        assert.ok(evidence.some(item => item.pid === row.pid && item.id === row.id && item.event === 'response' && item.message?.error));
      }
    }
    logReports.push({ id: connection.id, owner: connection.owner.id, target: connection.target, mainPid: connection.pid,
      closed: connection.closed, processGroups: processGroups.map(group => ({ pid: group.pid, main: group.pid === connection.pid, exited: true })), rows: evidence });
  }
  const allCalls = logReports.flatMap(log => log.rows.filter(row => row.event === 'call').map(row => ({ target: log.target, tag: row.params.arguments.tag })));
  const expectedWire = executions.filter(exec => exec.name.startsWith(`mcp__${server}__`) && !exec.args.tag?.includes('foreign-name') && !exec.args.tag?.includes('pre-cancel'));
  assert.deepEqual(allCalls.map(row => `${row.target}:${row.tag}`).sort(), expectedWire.map(exec => `${exec.target}:${exec.args.tag}`).sort());
  const writes = logReports.flatMap(log => log.rows.filter(row => row.event === 'dispatch' && row.status === 'dispatched' && row.operation === 'write').map(row => {
    const call = log.rows.find(item => item.event === 'call' && item.pid === row.pid && item.id === row.id);
    return `${log.target}:${call.params.arguments.tag}`;
  }));
  assert.deepEqual(writes.sort(), ['A:a-write', 'B:b-write']);
  assert.equal(logReports.reduce((total, log) => total + log.rows.at(-1).writeCount, 0), 2);
  check('complete-wire-and-write-sets', { expectedCalls: expectedWire.length, observedCalls: allCalls.length, writes });
  const hashes = {};
  for (const name of ['dsh-mcp-client', 'dsh-working-directory', 'dsh-workspace', 'dsh-tools', 'dsh-mcp-resources', 'dsh-system-prompt', 'dsh-agent-preset-registry', 'dsh-agent']) {
    hashes[name] = createHash('sha256').update(await fs.readFile(path.join(runtime, 'node_modules/@deepseek-ai', name, 'lib/index.js'))).digest('hex');
  }
  const report = { status: 'pass', node: process.versions.node, electron: process.versions.electron, llmCalls, hashes, checks, assemblies, executions, logs: logReports,
    limits: ['Explicit fixture owner bindings, not production Workspace registry/auth', 'No production route epoch/single-flight/idle-limit state machine', 'No live profile legacy MCP migration or GUI/child provider restore', 'No live PHEditorPortal identity verification', 'Agent overlays do not auto-retire on preset switch; exact owner disposer required'] };
  console.log('WORKSPACE_MCP_REPORT ' + JSON.stringify(report));
  console.log('WORKSPACE_MCP_RUNTIME_PASS');
} catch (error) {
  console.error('WORKSPACE_MCP_PROBE_FAILED', error);
  throw error;
} finally {
  const failures = [];
  for (const attached of [...attachments.values()]) { try { await attached.dispose(); } catch (error) { failures.push(error); } }
  for (const handle of handles) { try { await handle.dispose(); } catch (error) { failures.push(error); } }
  for (const connection of connections) {
    try { if (!connection.closed) await (connection.client.transport ? connection.client.close() : connection.transport.close()); }
    catch (error) { failures.push(error); }
  }
  try { await ctx?.fiber.dispose(); } catch (error) { failures.push(error); }
  hooks.deregister();
  if (originalHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalHome;
  // Verify the resolved deletion target, including symlink resolution, before removing anything.
  assert.equal(path.dirname(home), temporaryRoot);
  assert.ok(path.basename(home).startsWith('oolong-workspace-mcp-'));
  assert.equal(await fs.realpath(home), path.resolve(home));
  await fs.rm(home, { recursive: true, force: true });
  if (failures.length) throw new AggregateError(failures, 'Workspace MCP probe cleanup failed');
}
