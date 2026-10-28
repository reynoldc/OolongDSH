/**
 * `search_index`: inspect and rebuild the workspace path index.
 *
 * This is the agent-facing half of the management surface the design note
 * describes. The settings page is its other caller; both are meant to call the
 * same `ctx.searchIndex` methods, which is why the logic lives there and this
 * file only adapts arguments.
 *
 * Having it as a tool first is deliberate: an index the user cannot inspect or
 * rebuild is hard to trust, and `rebuild` is exactly what the tool needs to do
 * when the model suspects the index is stale but `glob`'s fallback is not the
 * right answer for a whole tree.
 *
 * @module @local/dsh-search-index/tool
 */

/**
 * Resolve `defineTool` lazily so the module stays importable outside an install.
 * @returns {Promise<Function>} the `defineTool` helper.
 */
async function defineToolFrom() {
  const module = await import('@deepseek-ai/dsh-tools');
  return module.defineTool;
}

/**
 * Render one status row as a line of text.
 * @param {object} status - from `ctx.searchIndex.stat`.
 * @returns {string} the display line.
 */
function describe(status) {
  const lines = [`Workspace: ${status.workspace}`, 'Configured roots:', ...status.roots.map(r=>`  ${r}`)];
  if (!status.indexed) return [...lines,'Index: absent; next indexed glob builds it.'].join('\n');
  const meta=status.meta;
  lines.push('Indexed roots:',...(meta.roots??[]).map(r=>`  ${r}`));
  lines.push(`Files: ${meta.fileCount}`,`Size: ${(meta.bytes/1048576).toFixed(1)} MB`,
    `Built at: ${meta.builtAt}`,`Build duration: ${meta.buildMs} ms`);
  if(status.stale)lines.push('Stale or changed: next indexed glob refreshes before replying.');
  if(status.building)lines.push('Rebuild in progress.');
  if (status.configurationMatches === false) lines.push('Configuration changed: next indexed glob will rebuild before querying.');
  if (meta.missingRoots?.length) lines.push('Missing roots (skipped):',...meta.missingRoots.map(r=>`  ${r}`));
  return lines.join('\n');
}

/**
 * Register the `search_index` tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying tools,
 *   workingDirectory and searchIndex.
 * @returns {Promise<void>} resolves once the tool is registered.
 */
export async function applySearchIndexTool(ctx) {
  const defineTool = await defineToolFrom();

  ctx.tools.register(
    defineTool({
      name: 'search_index',
      description:
        'Inspect or rebuild the path index behind `glob`. ' +
        '`status` reports the current workspace index (file count, size, age) and flags configured roots that no longer exist. ' +
        '`rebuild` forces a fresh build, which is worth doing after a branch switch or a large checkout when `glob` may be ' +
        'answering from an outdated index. TTL expiry and observed tool mutations refresh before the next indexed reply. ' +
        '`clear` removes the index, so the next `glob` builds it again on demand.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['status', 'rebuild', 'clear'],
          description: 'What to do: report status, force a rebuild, or remove the index.',
        },
      },
      timeoutMs: 180_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', required: true },
            text: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args, exec) {
        const workdir =
          exec.agent === undefined
            ? process.cwd()
            : await ctx.workingDirectory.ensure(exec.agent, exec.signal);

        if (args.action === 'status') {
          const status = await ctx.searchIndex.stat(workdir);
          return { action: 'status', text: describe(status) };
        }
        if (args.action === 'clear') {
          await ctx.searchIndex.clear(workdir);
          return {
            action: 'clear',
            text: `Removed the index for ${workdir}. The next glob builds it on demand.`,
          };
        }
        const meta = await ctx.searchIndex.rebuildNow(workdir,exec.signal);
        return {
          action: 'rebuild',
          text:
            `Rebuilt the index for ${workdir}: ${meta.fileCount} files, ` +
            `${(meta.bytes / 1048576).toFixed(1)} MB in ${meta.buildMs} ms.`,
        };
      },
    }),
  );
}

export { describe };
