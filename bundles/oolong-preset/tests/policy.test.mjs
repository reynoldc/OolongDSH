import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { apply } from '../index-v1.js';
import { hiddenGlobals, optionalRenderTool } from '../policy.js';

const tool = name => ({ name, description: name, parameters: {
  type: 'object', properties: { spec: { type: 'object', description: 'USE THIS whenever status' } },
}, output: { schema: { type: 'string' }, render() {}, presentationMeta() {} },
execute() {}, presentCall() {}, presentResult() {} });
const makeHarness = () => {
  const global = new Map(['read', 'write', 'glob', 'working_directory', 'render_ui',
    'validate_dsh_ui', 'sidebar_open', 'plugin_manager', 'workflow',
    'mcp__PHEditorPortal__scene_tools'].map(n => [n, tool(n)]));
  const local = new Map(['read', 'write', 'glob', 'subagent', 'subagent_fork',
    'job_output', 'exit_plan_mode'].map(n => [n, tool(n)]));
  let restrictions = [];
  const listeners = new Set();
  const effects = [];
  const sections = new Map();
  const emit = () => { for (const fn of [...listeners]) fn(); };
  const tools = {
    schemas(scope) {
      if (!scope) return [...global.values()];
      const result = new Map(global);
      if (scope === 'child') for (const [n, t] of local) result.set(n, t);
      for (const n of [...result.keys()]) {
        if (restrictions.some(r => r.deny.includes(n))) result.delete(n);
      }
      if (scope !== 'child') for (const [n, t] of local) result.set(n, t);
      return [...result.values()];
    },
    get(name, scope) { return this.schemas(scope).find(t => t.name === name); },
    restrict(filter) {
      assert.ok(filter.deny.every(n => global.has(n)));
      assert.ok(!('allow' in filter));
      restrictions.push(filter); emit();
      return () => { restrictions = restrictions.filter(r => r !== filter); emit(); };
    },
    register(t) {
      assert.ok(!local.has(t.name));
      local.set(t.name, t); emit();
      return () => { if (local.get(t.name) === t) local.delete(t.name); emit(); };
    },
  };
  const ctx = {
    tools, systemPrompt: {
      getSectionOrder() { return 100; },
      section(s) { sections.set(s.name, s); return () => sections.delete(s.name); },
    },
    effect(factory) { const cleanup = factory(); effects.push(cleanup); return cleanup; },
    on(event, fn) { assert.equal(event, 'tools/change'); listeners.add(fn); return () => listeners.delete(fn); },
  };
  return { ctx, global, local, sections, emit,
    dispose() { for (const cleanup of effects.reverse()) cleanup?.(); } };
};

test('only generic global additions are allowed; run_code is never restricted', () => {
  assert.deepEqual(hiddenGlobals(['read', 'working_directory', 'render_ui', 'run_code',
    'schedule_create', 'guizang_voice'].map(name => ({ name }))),
  ['guizang_voice', 'schedule_create']);
});
test('GenUI schema clone changes guidance only; callbacks and original preserved', () => {
  const original = tool('render_ui');
  const shadow = optionalRenderTool(original);
  for (const key of ['execute', 'output', 'presentCall', 'presentResult']) assert.equal(shadow[key], original[key]);
  assert.notEqual(shadow.parameters, original.parameters);
  assert.match(original.parameters.properties.spec.description, /USE THIS/);
  assert.match(shadow.parameters.properties.spec.description, /do not require UI/);
});
test('preset and descendants keep local core tools without changing global/Standard', () => {
  const h = makeHarness();
  const before = JSON.stringify(h.ctx.tools.schemas());
  const render = h.global.get('render_ui');
  apply(h.ctx);
  for (const scope of ['preset', 'child']) {
    const names = h.ctx.tools.schemas(scope).map(t => t.name);
    for (const core of ['read', 'write', 'glob', 'subagent', 'subagent_fork', 'job_output', 'exit_plan_mode']) assert.ok(names.includes(core), core);
    assert.ok(!names.includes('plugin_manager'));
    assert.ok(!names.includes('workflow'));
    assert.ok(!names.some(n => n.startsWith('mcp__')));
    assert.equal(h.ctx.tools.get('render_ui', scope).execute, render.execute);
  }
  assert.equal(JSON.stringify(h.ctx.tools.schemas()), before);
  assert.equal(h.sections.get('oolong:efficient-execution').text, '');
  h.dispose();
  assert.equal(JSON.stringify(h.ctx.tools.schemas()), before);
  assert.equal(h.ctx.tools.get('render_ui', 'child'), render);
});
test('late global extensions are hidden and unregister cleanly', () => {
  const h = makeHarness(); apply(h.ctx);
  h.global.set('new_specialized_tool', tool('new_specialized_tool')); h.emit();
  assert.ok(!h.ctx.tools.get('new_specialized_tool', 'child'));
  h.global.delete('new_specialized_tool'); h.emit();
  assert.ok(h.ctx.tools.get('read', 'child'));
  h.dispose();
  assert.equal(h.sections.size, 0);
});
test('manifest and exported display resources are complete', () => {
  const base = new URL('../', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(!manifest.dependencies && !manifest.scripts);
  for (const file of ['index-v1.js', 'policy.js', 'diagnostics-v2.js', 'cordis.patch.yml', 'README.md', 'icon.svg']) assert.ok(existsSync(new URL(file, base)), file);
  for (const file of ['locale/en.json', 'locale/zh.json', 'locale/diagnostics/en.json', 'locale/diagnostics/zh.json']) {
    const json = JSON.parse(readFileSync(new URL(file, base), 'utf8'));
    assert.ok(json.meta.title && json.meta.description);
  }
  const icon = readFileSync(new URL('icon.svg', base), 'utf8');
  assert.match(icon, /^<svg /); assert.match(icon, /<\/svg>/);
  assert.ok(statSync(new URL('icon.svg', base)).size < 256 * 1024);
  const patch = readFileSync(new URL('cordis.patch.yml', base), 'utf8');
  assert.ok(!patch.includes('preset-standard'));
  assert.ok(!/(?<!!)\!js /.test(patch));
  // The bundle now carries two presets. These exclusions describe lite-dev only:
  // `ue` legitimately mounts the goal tools, so the check must be scoped to the
  // lite-dev row and not to the whole file.
  const rows = patch.split(/^    - id: /m);
  const liteRow = rows.find(row => row.startsWith('preset-lite-dev'));
  const ueRow = rows.find(row => row.startsWith('preset-ue'));
  assert.ok(liteRow, 'preset-lite-dev row missing');
  assert.ok(ueRow, 'preset-ue row missing');
  assert.ok(!liteRow.includes('dsh-tool-goal') && !liteRow.includes('dsh-tool-workflow') && !liteRow.includes('dsh-tool-schedule'));
  // Neither preset may point at a subpath the runtime no longer exports.
  assert.ok(!patch.includes('dsh-tool-subagent-control/list-agents'), 'removed runtime subpath still referenced');
  // Ids that stored sessions and profile patches address must stay stable.
  assert.match(liteRow, /\n\s+id: lite-dev\n/);
  assert.match(ueRow, /\n\s+id: ue\n/);
  assert.ok(patch.includes('id: lite-dev-diagnostics'));
});
