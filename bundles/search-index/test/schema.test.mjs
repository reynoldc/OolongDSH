/**
 * Measure the real JSON Schema bytes of the tools this bundle registers.
 *
 * The preset audit needs actual numbers rather than estimates, and `defineTool`
 * is a pure compiler, so mounting against a throwaway context and serialising
 * the result gives the exact wire cost.
 */

import { test } from 'node:test';

test('measure search-index tool schema bytes', async (t) => {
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

  const plugin = await import('../lib/index.js');
  await plugin.apply(root, { glob: true, grep: true, management: true });

  for (const name of ['glob', 'grep', 'search_index']) {
    const tool = registry.get(name);
    if (tool === undefined) throw new Error(`tool not registered: ${name}`);
    const bytes = Buffer.byteLength(
      JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }),
      'utf8',
    );
    t.diagnostic(`${name}: ${String(bytes)} B`);
  }
});
