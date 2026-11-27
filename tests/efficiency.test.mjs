import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as efficiency from '../bundles/search-index/lib/efficiency.js';

const NAME = 'oolong:efficient-execution';
const OWNED_TOOLS = ['glob', 'grep', 'search_index', 'log_evidence', 'symbol_query'];

/**
 * Fixture-scoped prompt inclusion only, not an actual mounted-runtime diagnostic.
 * No installation, project/profile/skill access, temporary scripts or mutations.
 * The strict fake rejects unknown slots, duplicate owned IDs, and side effects.
 */
function fixture(order = 140) {
  const registrations = new Map();
  const scopeTools = new Map();
  const queries = [];
  const orderQueries = [];
  const forbid = () => assert.fail('guidance must not register/execute mutation tools or change policy');
  const ctx = new Proxy({
    systemPrompt: Object.freeze({
      getSectionOrder(slot) {
        orderQueries.push(slot);
        assert.equal(slot, 'TOOL_GLOB', 'reuse the valid existing slot, not a guessed name');
        return order;
      },
      section(section) {
        assert.deepEqual(Object.keys(section).sort(), ['name', 'order', 'text']);
        assert.equal(section.order, order, 'preserve the resolved slot order without arithmetic');
        assert.equal(typeof section.text, 'function');
        if (registrations.has(section.name)) throw new Error(`Duplicate owned section: ${section.name}`);
        registrations.set(section.name, section);
      },
    }),
    tools: Object.freeze({
      get(name, scope) {
        queries.push({ name, scope });
        return scopeTools.get(scope)?.get(name);
      },
      register: forbid,
      execute: forbid,
    }),
  }, {
    get(target, key, receiver) {
      assert.ok(key in target, `unexpected context access: ${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
    set: forbid,
  });
  function tools(scope, names) {
    scopeTools.set(scope, new Map(names.map(name => [name, Object.freeze({ name })])));
  }
  function render(scope) {
    return registrations.get(NAME).text({ scope });
  }
  return { ctx, registrations, queries, orderQueries, scopeTools, tools, render };
}

function mount(f) {
  assert.equal(efficiency.applyEfficiency(f.ctx), undefined, 'synchronous prompt registration only');
  assert.equal(f.registrations.size, 1);
  assert.equal(f.queries.length, 0, 'visibility is resolved at prompt rendering, not mounting');
  return f;
}

test('exports the exact mount contract and registers one owned section in the existing slot', () => {
  assert.deepEqual(Object.keys(efficiency), ['applyEfficiency']);
  const f = mount(fixture());
  assert.deepEqual([...f.registrations.keys()], [NAME]);
  assert.deepEqual(f.orderQueries, ['TOOL_GLOB']);
});

test('does not assume a numeric order or invent a slot', () => {
  const f = mount(fixture('resolved-sdk-order'));
  assert.equal(f.registrations.get(NAME).order, 'resolved-sdk-order');
});

test('duplicate owned IDs fail visibly through the prompt registry, without suppressing errors', () => {
  const f = mount(fixture());
  assert.throws(() => efficiency.applyEfficiency(f.ctx), /Duplicate owned section: oolong:efficient-execution/);
  assert.equal(f.registrations.size, 1);
});

test('fixture prompt inclusion: scoped standard and UE visible, bare Host and disabled scopes hidden', t => {
  const f = mount(fixture());
  const standard = { id: 'standard' };
  const ue = { id: 'ue' };
  const host = { id: 'bare-host' };
  const disabled = { id: 'disabled-search' };
  f.tools(standard, ['glob', 'grep', 'log_evidence']);
  f.tools(ue, ['glob', 'grep', 'search_index', 'log_evidence']);
  f.tools(host, ['read', 'pwsh', 'todo_write']);
  f.tools(disabled, ['read', 'pwsh']);
  f.tools(undefined, []);

  assert.ok(f.render(standard).includes('Efficient execution'));
  assert.equal(f.render(standard), f.render(ue));
  assert.equal(f.render(host), '');
  assert.equal(f.render(disabled), '');
  assert.equal(f.render(undefined), '');
  t.diagnostic('Fixture only: standard=1, UE=1, bare Host=0, disabled=0 efficiency sections; actual runtime inclusion needs a separate mounted diagnostic.');
});

test('each enabled owned tool gates visibility; tool availability uses !== undefined', () => {
  for (const name of OWNED_TOOLS) {
    const f = mount(fixture());
    const scope = Object.freeze({ id: name });
    // A false-y registered sentinel is deliberately still present.
    f.scopeTools.set(scope, new Map([[name, null]]));
    assert.ok(f.render(scope).length > 0, name);
    assert.ok(f.queries.every(query => query.scope === scope), 'pass the exact render scope to every lookup');
  }
});

test('visibility changes with the current scope without cached or cross-scope tool leakage', () => {
  const f = mount(fixture());
  const enabled = { id: 'enabled' };
  const isolated = { id: 'isolated' };
  f.tools(enabled, ['glob']);
  f.tools(isolated, []);
  assert.ok(f.render(enabled));
  assert.equal(f.render(isolated), '');
  f.tools(enabled, []);
  assert.equal(f.render(enabled), '');
  f.tools(isolated, ['grep']);
  assert.ok(f.render(isolated));
});

test('log instructions appear only when the scoped log_evidence tool exists', () => {
  const f = mount(fixture());
  const scope = {};
  f.tools(scope, ['glob']);
  assert.doesNotMatch(f.render(scope), /log_evidence/);
  f.tools(scope, ['glob', 'log_evidence']);
  assert.match(f.render(scope), /Use log_evidence with fixed timestamp\/object selectors/);
});

test('symbol-first guidance is scoped to actual symbol_query visibility, not symbol_index or other search tools', () => {
  const f = mount(fixture());
  const standard = {id: 'standard'}, ue = {id: 'ue'}, host = {id: 'host'}, legacy = {id: 'legacy'};
  f.tools(standard, OWNED_TOOLS); f.tools(ue, OWNED_TOOLS);
  f.tools(host, ['read', 'pwsh']); f.tools(legacy, ['glob', 'grep', 'symbol_index']);
  assert.match(f.render(standard), /C\+\+\/Unreal source retrieval/);
  assert.equal(f.render(standard), f.render(ue));
  assert.equal(f.render(host), '');
  assert.doesNotMatch(f.render(legacy), /C\+\+\/Unreal source retrieval|symbol_query/);
  f.tools(standard, ['glob', 'grep']);
  assert.doesNotMatch(f.render(standard), /C\+\+\/Unreal source retrieval|symbol_query/);
  assert.match(f.render(ue), /C\+\+\/Unreal source retrieval/, 'unloading another scope cannot suppress UE guidance');
});

test('symbol retrieval rules cover type location, structural actions and same-name disambiguation', () => {
  const f = mount(fixture()), scope = {};
  f.tools(scope, ['symbol_query']);
  const text = f.render(scope);
  for (const rule of [
    /class\/struct\/enum in an unknown file, use symbol_query action=find first, not project-wide grep/,
    /bases, derived classes, interface implementers, member declarations, override candidates or reflection tags/,
    /corresponding action\/filter first; disambiguate same-name targets by qname\/file/,
    /Read the returned file:line before analysis or edits/,
    /syntactic candidates, not compiler-verified/,
  ]) assert.match(text, rule);
});

test('symbol retrieval rules retain scoped fallback, manual-first builds and current-source verification', () => {
  const f = mount(fixture()), scope = {};
  f.tools(scope, ['symbol_query']);
  const text = f.render(scope);
  for (const rule of [
    /On disabled\/not-ready, explain and fall back to glob\/grep/,
    /never start symbol_index action=build without the user's request/,
    /Missing, unresolved or ambiguous results allow scoped fallback/,
    /no match is negative evidence only for the indexed directories, not the whole project/,
    /stale\/updating snapshots can locate candidates, but verify current source before claiming facts/,
  ]) assert.match(text, rule);
});

test('symbol retrieval rules skip known files, text searches, repeated targets and per-task status calls', () => {
  const f = mount(fixture()), scope = {};
  f.tools(scope, ['symbol_query']);
  const text = f.render(scope);
  for (const rule of [
    /Read a known file directly/,
    /use grep for function bodies, call sites, strings, logs and content outside index coverage/,
    /Do not repeat queries for an already located, unchanged target/,
    /do not wait for an update or run a status check before every task/,
  ]) assert.match(text, rule);
});

test('all visible prompt variants stay concise and preserve required execution and safety policies', t => {
  const f = mount(fixture());
  for (const names of [['glob'], ['grep'], ['search_index'], ['log_evidence'], ['symbol_query'], OWNED_TOOLS]) {
    const scope = {};
    f.tools(scope, names);
    const text = f.render(scope);
    // Preserve the original non-symbol budget; the targeted symbol rules get a separate bounded allowance.
    const budget = names.includes('symbol_query') ? 3600 : 2500;
    assert.ok(text.length <= budget, `prompt length ${text.length} exceeds the ${budget}-character budget`);
    assert.ok(text.length > 0);
    for (const rule of [
      /Review, permissions, human approval, filesystem approvals, plan mode, Story-lite and new-file scope consent stay unchanged/,
      /Follow skill-required docs before code/,
      /Build rules stay unchanged: no new server or UE build by default/,
      /native multiple tool calls in one assistant response for independent read-only work\/tool status/,
      /same-file literal edits in one response as sequential calls, never parallel writes or dependent edits/,
      /read-before-edit observations; after p4 checkout re-read/,
      /file-changed refusal requires a fresh read, not a bypass/,
      /Native APIs suffice; do not add a bulk mutation tool/,
      /Keep todo_write tracking; send state changes alongside the next actual work, not a solo turn or every tiny edit/,
      /Batch plan\/docs and final proof within separate meaningful stages/,
      /never defer skill-required pre-code docs/,
      /Batch reads of known relevant files with bounded slices; follow symbols before guessing filenames/,
      /Do not default to whole-file 2000-line reads/,
      /stable temporary verification script with explicit UTF-8 instead of huge PowerShell quoting chains/,
      /Collect command\/background results and investigate nonzero exits; preserve interruption semantics/,
      /short conclusion, what was ruled out, paths:lines, next test/,
      /Parent\/child follow-ups ask delta questions, not repeated full surveys/,
      /Lead with key facts\/notes rather than repeated boilerplate/,
      /Delegate only useful independent work; do not add unsupported extra Reviews/,
      /After a completed stage with huge logs\/context, suggest the user-available manual \/compact early/,
      /Do not change thresholds or automatic compaction policy, or claim automatic reduction of observed latency/,
    ]) assert.match(text, rule);
    assert.doesNotMatch(text, /Promise\.all|multi_tool_use\.parallel|Set-Content|Invoke-Expression|Start-Process/);
  }
  const scope = {};
  f.tools(scope, ['log_evidence']);
  const text = f.render(scope);
  t.diagnostic(`Fixture full prompt: ${text.length} characters (limit 2500); section count ${f.registrations.size}.`);
  assert.match(text, /inspect missing-timestamp and unmatched counts/);
  assert.match(text, /Samples are not negative proof: retrieve the full report when needed/);
  assert.match(text, /Do not repeatedly dump large raw log outputs/);
});

test('registration errors propagate instead of hiding policy or invalid-order failures', () => {
  const expected = new Error('registry rejected this mount');
  const ctx = {
    systemPrompt: {
      getSectionOrder(slot) { assert.equal(slot, 'TOOL_GLOB'); return 140; },
      section() { throw expected; },
    },
    tools: { get() { assert.fail('do not resolve visibility before rendering'); } },
  };
  assert.throws(() => efficiency.applyEfficiency(ctx), error => error === expected);
});
