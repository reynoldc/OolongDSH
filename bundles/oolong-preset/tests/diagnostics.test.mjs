import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let serial = 0;
const core = ['read', 'write', 'edit', 'glob', 'grep', 'read_image', 'pwsh',
  'working_directory', 'job_list', 'job_output', 'job_kill', 'skill', 'web_search',
  'web_fetch', 'ask_user_question', 'todo_write', 'exit_plan_mode', 'subagent_fork',
  'send_message', 'interrupt_agent', 'list_agents', 'present', 'sidebar_open',
  'render_ui', 'validate_dsh_ui'];

async function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oolong-lite-unit-'));
  const scopeDir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-scope');
  fs.mkdirSync(scopeDir, { recursive: true });
  fs.writeFileSync(path.join(scopeDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-scope', type: 'module', exports: './index.js',
  }), 'utf8');
  fs.writeFileSync(path.join(scopeDir, 'index.js'),
    'export function bindScopeParent(child, parent) { child.parent = parent; }\n', 'utf8');
  const anchor = pathToFileURL(path.join(root, 'package.json')).href;
  const effects = [];
  let provider;
  let ready;
  const gate = new Promise(resolve => { ready = resolve; });
  const state = {
    calls: [], acquired: 0, released: 0, assembled: 0, inventories: 0, rosters: 0, documents: 0,
    declaration: 'standard-original', fence: 'standard-fence-original',
    reverse: false, failAcquire: undefined, failAssemble: undefined,
    afterAcquire: undefined,
  };
  const wire = name => ({ name, description: name, parameters: {
    type: 'object', properties: { spec: { type: 'object', description: 'USE THIS whenever' } },
  } });
  const standardTools = [...core, 'subagent', 'workflow'].map(wire);
  const liteTools = core.map(wire);
  liteTools.find(tool => tool.name === 'render_ui').parameters.properties.spec.description = 'do not require UI';
  const globalRenderer = { execute() {}, output: {}, presentCall() {}, presentResult() {} };
  const localRenderer = { ...globalRenderer };
  const scopeId = scope => (scope.parent ?? scope).id;
  const ctx = {
    effect(factory) { const cleanup = factory(); effects.push(cleanup); return cleanup; },
    cordisInspect: {
      register(value) { provider = value; return () => { provider = undefined; }; },
    },
    agentPresets: {
      async readDocument(id) { state.documents++; assert.equal(id, 'standard'); return { content: state.declaration }; },
      inspectCompositions() { return ['standard', 'lite-dev'].map(id => ({
        id, modules: [{ baseUrl: anchor }], leakedServices: [],
      })); },
      async acquireScope(id) {
        state.calls.push(id);
        await gate;
        if (state.failAcquire === id) { state.failAcquire = undefined; throw new Error('acquire failed'); }
        state.acquired++;
        state.afterAcquire?.(id);
        let disposed = false;
        return { key: { id }, async [Symbol.asyncDispose]() {
          assert.equal(disposed, false, 'lease disposed twice');
          disposed = true; state.released++;
        } };
      },
      async compositionInventory() {
        state.inventories++;
        return [{ id: 'standard', rows: [] }, { id: 'lite-dev', rows: [{
          entryId: 'tool-subagent', enabled: true, fiberState: 2,
        }] }];
      },
      async list() { state.rosters++; return [{ id: 'standard' }, { id: 'lite-dev' }]; },
    },
    tools: {
      schemas(scope) {
        const tools = scopeId(scope) === 'standard' ? standardTools : liteTools;
        return state.reverse ? [...tools].reverse() : tools;
      },
      get(name, scope) {
        assert.equal(name, 'render_ui');
        return scope && scopeId(scope) === 'lite-dev' ? localRenderer : globalRenderer;
      },
    },
    systemPrompt: {
      async assemble({ scope, signal }) {
        state.assembled++;
        signal?.throwIfAborted();
        const id = scopeId(scope);
        const stage = `${id}:${scope.parent ? 'child' : 'parent'}`;
        if (state.failAssemble === stage) { state.failAssemble = undefined; throw new Error('assemble failed'); }
        return {
          sections: [{ name: 'genui:fence', text: id === 'standard' ? state.fence : 'optional UI' }],
          contexts: [], tools: ctx.tools.schemas(scope),
        };
      },
    },
    tokenMeter: { estimateMessage() { return 10; } },
  };
  t.after(() => {
    for (const effect of effects.reverse()) effect?.();
    assert.equal(provider, undefined, 'Inspect registration leaked');
    assert.equal(state.acquired, state.released, 'Scope lease leaked');
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('oolong-lite-unit-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { apply } = await import(`../diagnostics-v2.js?unit=${++serial}`);
  return { ctx, state, standardTools, ready, apply,
    provider: () => provider,
    inspect: (input = {}, signal) => provider.query('inspect', input, { signal }),
  };
}

async function deadline(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('apply waited on its own readiness gate')), 500);
    })]);
  } finally { clearTimeout(timer); }
}

test('apply registers before Host ready without acquiring or assembling any scope', async t => {
  const h = await harness(t);
  await deadline(h.apply(h.ctx));
  assert.ok(h.provider());
  assert.deepEqual(h.state.calls, []);
  assert.equal(h.state.assembled, 0);
  assert.equal(h.state.inventories, 0);
  assert.equal(h.state.rosters, 0);
  assert.equal(h.state.documents, 0);
  // Readiness deliberately cannot settle until apply has returned.
  h.ready();
  const result = await h.inspect({ detail: true });
  assert.deepEqual(h.state.calls, ['standard', 'lite-dev']);
  assert.equal(h.state.assembled, 4);
  assert.equal(h.state.released, 2);
  assert.deepEqual(result.lite.missingCore, []);
  assert.deepEqual(result.lite.forbiddenVisible, []);
  assert.equal(result.lite.rendererCallbacksPreserved, true);
  assert.equal(result.lite.scopedAndDescendantSchemasMatch, true);
  assert.equal(result.lite.assembledToolNamesMatch, true);
  assert.equal(result.lite.renderSchemaOptional, true);
  assert.equal(result.lite.noCompulsoryUiText, true);
  assert.equal(result.lite.sessionBoundDelegation.actualAgentExecutionTested, false);
  assert.equal(result.lite.sections[0].text, 'optional UI');
  assert.equal(result.staticPromptSchemaEstimate.standard.system, 10);
});

test('all baselines explicitly start at first inspect, not installation', async t => {
  const h = await harness(t);
  await h.apply(h.ctx);
  h.state.declaration = 'standard-changed-before-inspect';
  h.standardTools[0].description = 'changed-before-inspect';
  h.state.fence = 'changed-before-inspect';
  h.ready();
  const result = await h.inspect();
  assert.deepEqual(result.standardUnchanged, { declaration: true, toolSchemas: true, genuiPrompt: true });
  assert.deepEqual(result.baseline, {
    declaration: 'first-successful-inspect', runtime: 'first-successful-inspect', preInstallRuntimeCaptured: false,
  });
  assert.match(h.provider().manifest.methods[0].description, /not a pre-install baseline/);
  assert.equal('text' in result.lite.sections[0], false);
});

test('runtime baseline is immutable and detects drift, not tool ordering', async t => {
  const h = await harness(t);
  await h.apply(h.ctx); h.ready(); await h.inspect();
  h.state.reverse = true;
  assert.equal((await h.inspect()).standardUnchanged.toolSchemas, true);
  h.standardTools[0].description = 'mutated in place';
  let result = await h.inspect();
  assert.equal(result.standardUnchanged.toolSchemas, false);
  assert.equal(result.standardUnchanged.genuiPrompt, true);
  h.standardTools[0].description = h.standardTools[0].name;
  h.state.fence = 'new fence';
  result = await h.inspect();
  assert.equal(result.standardUnchanged.toolSchemas, true);
  assert.equal(result.standardUnchanged.genuiPrompt, false);
  h.state.fence = 'standard-fence-original';
  assert.equal((await h.inspect()).standardUnchanged.genuiPrompt, true);
  h.state.declaration = 'new declaration';
  assert.equal((await h.inspect()).standardUnchanged.declaration, false);
  h.state.declaration = 'standard-original';
  assert.equal((await h.inspect()).standardUnchanged.declaration, true);
});

for (const [kind, stage] of [
  ['acquire', 'standard'], ['assemble', 'standard:parent'],
  ['assemble', 'standard:child'], ['assemble', 'lite-dev:child'],
]) {
  test(`${kind} failure at ${stage} releases leases and leaves first inspect retryable`, async t => {
    const h = await harness(t);
    await h.apply(h.ctx); h.ready();
    if (kind === 'acquire') h.state.failAcquire = stage;
    else h.state.failAssemble = stage;
    await assert.rejects(h.inspect(), /failed/);
    assert.equal(h.state.acquired, h.state.released);
    h.standardTools[0].description = 'new retry baseline';
    h.state.fence = 'new retry fence';
    const result = await h.inspect();
    assert.equal(result.standardUnchanged.toolSchemas, true);
    assert.equal(result.standardUnchanged.genuiPrompt, true);
  });
}

test('pre-aborted queries acquire nothing; cancellation after acquire releases and can retry', async t => {
  const h = await harness(t);
  await h.apply(h.ctx); h.ready();
  const before = new AbortController(); before.abort();
  await assert.rejects(h.inspect({}, before.signal), { name: 'AbortError' });
  assert.deepEqual(h.state.calls, []);
  const during = new AbortController();
  h.state.afterAcquire = () => during.abort();
  await assert.rejects(h.inspect({}, during.signal), { name: 'AbortError' });
  assert.equal(h.state.released, 1);
  h.state.afterAcquire = undefined;
  assert.equal((await h.inspect()).standardUnchanged.toolSchemas, true);
});

test('unknown methods reject without sampling and concurrent first queries have no shared abort state', async t => {
  const h = await harness(t);
  await h.apply(h.ctx); h.ready();
  await assert.rejects(h.provider().query('unknown', {}, {}), /Unknown method/);
  assert.deepEqual(h.state.calls, []);
  const controller = new AbortController(); controller.abort();
  const [cancelled, success] = await Promise.allSettled([h.inspect({}, controller.signal), h.inspect()]);
  assert.equal(cancelled.status, 'rejected');
  assert.equal(success.status, 'fulfilled');
  assert.equal(success.value.standardUnchanged.toolSchemas, true);
});
