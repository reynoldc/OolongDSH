/**
 * Measure the real JSON schema bytes of the two new tools.
 *
 * The audit test needs actual numbers, not estimates. `defineTool` is a pure
 * compiler from the parameter DSL to JSON Schema, so mounting the tools against
 * a throwaway context and serialising the result gives the exact wire cost.
 *
 * Requires a node_modules with the Harness packages (see the bundle README).
 */

import { test } from 'node:test';

const SCHEMA_NAMES = ['wait_agents', 'ue_export_asset'];

test('measure new tool schema bytes', async (t) => {
  const { Context } = await import('@deepseek-ai/cordis');
  const registry = new Map();
  const root = new Context();
  root.provide('tools', {
    register(tool) {
      registry.set(tool.name, tool);
    },
    get(name) {
      return registry.get(name);
    },
  });
  root.provide('systemPrompt', { section() {}, getSectionOrder: (name) => name });
  root.provide('workingDirectory', { ensure: async () => process.cwd() });
  root.provide('subprocess', {
    spawn() {
      throw new Error('not used in a schema measurement');
    },
  });

  const { applyWaitAgents } = await import('../wait-agents.js');
  const { applyExportAsset } = await import('../export-asset.js');
  await applyWaitAgents(root, {});
  await applyExportAsset(root, {});

  for (const name of SCHEMA_NAMES) {
    const tool = registry.get(name);
    if (tool === undefined) throw new Error(`tool not registered: ${name}`);
    const payload = {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    t.diagnostic(`${name}: ${String(bytes)} B`);
  }
});
