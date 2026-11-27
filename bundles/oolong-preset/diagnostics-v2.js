import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

// Resolve from the running Harness, never install or copy a second scope
// package: its parent bindings must belong to the Host's module instance.
let bindScopeParent;
async function loadHostScope(ctx) {
  const anchors = [process.argv[1],
    ...(process.resourcesPath ? [join(process.resourcesPath, 'app.asar', 'dsh', 'package.json')] : []),
    ...ctx.agentPresets.inspectCompositions().flatMap(c => c.modules.map(m => m.baseUrl)).filter(Boolean),
  ].filter(Boolean);
  const failures = [];
  for (const anchor of anchors) {
    try {
      const url = anchor.startsWith('file:') ? new URL(anchor) : pathToFileURL(anchor);
      const resolved = createRequire(url).resolve('@deepseek-ai/dsh-scope');
      ({ bindScopeParent } = await import(pathToFileURL(resolved).href));
      return;
    } catch (error) { failures.push(error.message); }
  }
  throw new Error('Cannot resolve the Host scope module: ' + failures.join('; '));
}

export const name = 'lite-dev-diagnostics';
export const inject = ['cordisInspect', 'agentPresets', 'tools', 'systemPrompt', 'tokenMeter'];
const sortedSchemas = schemas => [...schemas].sort((a, b) => a.name.localeCompare(b.name));
const REQUIRED = ['read', 'write', 'edit', 'glob', 'grep', 'read_image', 'pwsh',
  'working_directory', 'job_list', 'job_output', 'job_kill', 'skill', 'web_search',
  'web_fetch', 'ask_user_question', 'todo_write', 'exit_plan_mode', 'subagent',
  'subagent_fork', 'send_message', 'interrupt_agent', 'list_agents', 'present',
  'sidebar_open', 'render_ui', 'validate_dsh_ui'];
const FORBIDDEN = ['workflow', 'get_goal', 'create_goal', 'update_goal',
  'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete',
  'plugin_manager', 'cordis_inspect_list', 'cordis_inspect_query',
  'load_workspace_dependencies', 'guizang_library_add', 'guizang_voice'];

async function sample(ctx, id, signal) {
  signal?.throwIfAborted();
  const lease = await ctx.agentPresets.acquireScope(id);
  try {
    signal?.throwIfAborted();
    const child = {};
    bindScopeParent(child, lease.key);
    const tools = sortedSchemas(ctx.tools.schemas(lease.key));
    const childTools = sortedSchemas(ctx.tools.schemas(child));
    const assembly = await ctx.systemPrompt.assemble({ scope: lease.key, signal });
    const childAssembly = await ctx.systemPrompt.assemble({ scope: child, signal });
    const scoped = ctx.tools.get('render_ui', child);
    const global = ctx.tools.get('render_ui');
    return {
      tools, childTools, assembly, childAssembly,
      rendererPreserved: !!scoped && !!global && scoped !== global &&
        scoped.execute === global.execute && scoped.output === global.output &&
        scoped.presentCall === global.presentCall && scoped.presentResult === global.presentResult,
    };
  } finally {
    await lease[Symbol.asyncDispose]();
  }
}

// acquireScope/list/inventory may await the Host Loader, including this apply.
// Even readDocument can race a preset's registration during startup. Register
// only: all resolution and sampling belongs to the explicit inspect request.
export function apply(ctx) {
  let runtimeBaseline;
  ctx.effect(() => ctx.cordisInspect.register({
    manifest: {
      id: 'LiteDevDiagnostics',
      description: 'Read-only preset composition, scope inheritance and static prompt diagnostics. Does not create sessions or call a model.',
      methods: [{
        name: 'inspect',
        description: 'Inspect lite-dev and synthetic descendant scopes on demand. Compare the Standard declaration, schemas and prompt with the first successful inspect (not a pre-install baseline).',
        inputSchema: {
          type: 'object',
          properties: { detail: { type: 'boolean', default: false } },
          additionalProperties: false,
        },
        outputSchema: { type: 'object' },
      }],
    },
    async query(method, input, { signal }) {
      if (method !== 'inspect') throw new Error(`Unknown method: ${method}`);
      signal?.throwIfAborted();
      if (!bindScopeParent) await loadHostScope(ctx);
      const standard = await sample(ctx, 'standard', signal);
      const lite = await sample(ctx, 'lite-dev', signal);
      const names = lite.childTools.map(t => t.name);
      const inventory = (await ctx.agentPresets.compositionInventory()).filter(c => ['standard', 'lite-dev'].includes(c.id));
      const spawnRow = inventory.find(c => c.id === 'lite-dev')?.rows.find(r => r.entryId === 'tool-subagent');
      // modelSelectionSettings deliberately installs spawn/discovery on real
      // Agents, not the standing preset or this synthetic descendant.
      const sessionBoundSpawn = spawnRow?.enabled === true && spawnRow.fiberState === 2;
      const prompt = [...lite.childAssembly.sections, ...lite.childAssembly.contexts]
        .map(s => s.text).join('\n\n');
      const staticEstimate = result => {
        const text = [...result.childAssembly.sections, ...result.childAssembly.contexts]
          .map(s => s.text).join('\n\n');
        const promptEstimate = ctx.tokenMeter.estimateMessage({
          id: 'lite-dev-static-diagnostics', role: 'system',
          source: { kind: 'system-prompt' }, content: text ? [{ type: 'text', text }] : [],
        });
        const schemaEstimate = result.childTools.length
          ? Math.ceil(JSON.stringify(result.childTools).length / 4) + 4 : 0;
        return { system: promptEstimate, schemas: schemaEstimate, total: promptEstimate + schemaEstimate };
      };
      const standardDocument = (await ctx.agentPresets.readDocument('standard')).content;
      const sections = lite.childAssembly.sections.map(s => ({
        name: s.name, chars: s.text.length,
        ...(input?.detail ? { text: s.text } : {}),
      }));
      const roster = await ctx.agentPresets.list();
      signal?.throwIfAborted();
      const snapshot = {
        declaration: standardDocument,
        schemas: JSON.stringify(standard.tools),
        fence: standard.assembly.sections.find(s => s.name === 'genui:fence')?.text,
      };
      const baseline = runtimeBaseline ?? snapshot;
      const result = JSON.parse(JSON.stringify({
        roster,
        baseline: {
          declaration: 'first-successful-inspect',
          runtime: 'first-successful-inspect',
          preInstallRuntimeCaptured: false,
        },
        composition: inventory,
        compositionIsolation: ctx.agentPresets.inspectCompositions().filter(c => ['standard', 'lite-dev'].includes(c.id)).map(c => ({ id: c.id, leakedServices: c.leakedServices })),
        standardUnchanged: {
          declaration: snapshot.declaration === baseline.declaration,
          toolSchemas: snapshot.schemas === baseline.schemas,
          genuiPrompt: snapshot.fence === baseline.fence,
        },
        lite: {
          tools: names,
          missingCore: REQUIRED.filter(name => !names.includes(name) && !(name === 'subagent' && sessionBoundSpawn)),
          sessionBoundDelegation: {
            configuredAndActive: sessionBoundSpawn,
            absentFromColdView: !names.includes('subagent'),
            actualAgentExecutionTested: false,
            explanation: 'The shipped modelSelectionSettings tool installs subagent and optional route discovery when a real Agent joins the preset. Active composition and source contract verified; no real Agent or model execution performed.',
          },
          forbiddenVisible: names.filter(name => FORBIDDEN.includes(name) || name.startsWith('mcp__')),
          scopedAndDescendantSchemasMatch: JSON.stringify(lite.tools) === JSON.stringify(lite.childTools),
          assembledToolNamesMatch: JSON.stringify(lite.childAssembly.tools.map(t => t.name).sort()) === JSON.stringify([...names].sort()),
          rendererCallbacksPreserved: lite.rendererPreserved,
          renderSchemaOptional: lite.childTools.find(t => t.name === 'render_ui')?.parameters.properties.spec.description.includes('do not require UI') ?? false,
          noCompulsoryUiText: !prompt.includes('默认就该出 UI') && !prompt.includes('USE THIS whenever'),
          noIrrelevantMcpGuidance: !lite.childAssembly.sections.some(s => s.name.startsWith('mcp') && s.text.length),
          sections,
          contexts: lite.childAssembly.contexts.map(c => ({ name: c.name, chars: c.text.length })),
        },
        staticPromptSchemaEstimate: {
          standard: staticEstimate(standard), lite: staticEstimate(lite),
          limitation: 'Character-based preset cold-view heuristic, not a tokenizer or actual first-turn/provider token usage. Excludes real session context, dynamic skill catalog, project agreements and adapter overhead.',
        },
      }));
      // Persist immutable values only after the entire query succeeds. Failed
      // or cancelled first queries remain retryable and cannot seed a baseline.
      runtimeBaseline ??= snapshot;
      return result;
    },
  }));
}
