/**
 * `wait_agents`: block until the subagents you started finish.
 *
 * The Harness already notifies a parent when a child settles
 * (`agent/inbox/spliced` carries both `agent-message` and `subagent-settled`),
 * and `list_agents` already says "You will be notified … there is no need to
 * keep checking its status". Models do not obey it: in one recorded review
 * session the agent issued 17 `list_agents` polls and 20 `Start-Sleep` calls
 * totalling 5,025 seconds — 84 minutes of a 2,077-second wait window spent
 * sleeping between polls.
 *
 * The service primitive those polls were emulating already exists:
 * `ctx.subagents.waitForChildren(parent)` joins progressing children and
 * resolves when they are idle. This tool exposes it with a deadline, so the
 * model can express "wait until the review finishes" instead of inventing a
 * polling loop.
 *
 * @module @local/dsh-ue-tools/wait-agents
 */

/** Default ceiling; a review pass is minutes, not tens of minutes. */
const DEFAULT_TIMEOUT_MS = 600_000;

/** Poll interval used while waiting on the service primitive. */
const POLL_INTERVAL_MS = 500;

/**
 * Resolve `defineTool` lazily so the module stays importable outside an install.
 * @returns {Promise<Function>} the `defineTool` helper.
 */
async function defineToolFrom() {
  const module = await import('@deepseek-ai/dsh-tools');
  return module.defineTool;
}

/**
 * Wait one millisecond budget, honouring cancellation.
 * @param {number} ms - delay.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<void>} resolves after the delay or rejects on abort.
 */
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('wait_agents was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error('wait_agents was cancelled'));
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Describe the children that have not settled yet.
 *
 * The catalog rows carry `mode`, not `kind`; one-shot children are skipped
 * because they can never be continued or waited on selectively. Diagnostics
 * rows are ignored here — `list_agents` is the surface that reports those.
 * @param {object} ctx - context carrying subagents and agents.
 * @param {object} parent - the calling agent.
 * @returns {Promise<{running: string[], inactive: string[]}>} child ids by state.
 */
async function childStates(ctx, parent) {
  const entries = await ctx.subagents.listChildren(parent.id, undefined);
  const running = [];
  const inactive = [];
  for (const entry of entries) {
    if ('kind' in entry && entry.kind === 'diagnostic') continue;
    if (entry.mode !== 'continuable') continue;
    const status = ctx.agents.get(entry.id)?.status;
    if (status === 'running') running.push(entry.id);
    else inactive.push(entry.id);
  }
  return { running, inactive };
}

/**
 * Register the `wait_agents` tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying tools,
 *   subagents, agents and systemPrompt.
 * @param {object} [config] - plugin configuration.
 * @param {number} [config.timeoutMs] - default deadline.
 * @returns {Promise<void>} resolves once the tool is registered.
 */
export async function applyWaitAgents(ctx, config = {}) {
  const defineTool = await defineToolFrom();
  const defaultTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  ctx.tools.register(
    defineTool({
      name: 'wait_agents',
      description:
        'Wait until the subagents you started have finished, instead of polling or sleeping. ' +
        'Returns as soon as every child has settled, or reports which ones are still running when the timeout expires. ' +
        'Prefer this over `list_agents` plus a sleep: the Harness notifies you when a child settles, and a sleep loop ' +
        'wastes the whole interval. After a timeout you may call `wait_agents` again or `send_message` to steer a child.',
      parameters: {
        timeoutMs: {
          type: 'number',
          description: `Maximum time to wait in milliseconds. Defaults to ${String(defaultTimeoutMs)}.`,
        },
      },
      timeoutMs: defaultTimeoutMs + 30_000,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            settled: { type: 'boolean', required: true },
            waitedMs: { type: 'number', required: true },
            running: { type: 'array', required: true, items: { type: 'string' } },
            inactive: { type: 'array', required: true, items: { type: 'string' } },
          },
        },
        render: (_args, value) => {
          const lines = [
            value.settled
              ? `All subagents finished after ${(value.waitedMs / 1000).toFixed(1)} s.`
              : `Still running after ${(value.waitedMs / 1000).toFixed(1)} s.`,
          ];
          if (value.running.length > 0) {
            lines.push(`Running: ${value.running.join(', ')}`);
            lines.push('Call `wait_agents` again, or `send_message` to steer one.');
          }
          if (value.inactive.length > 0) {
            lines.push(`Finished (notify-only): ${value.inactive.join(', ')}`);
          }
          return [{ type: 'text', text: lines.join('\n') }];
        },
      },
      async execute(args, exec) {
        const parent = exec.agent;
        if (parent === undefined) {
          throw new Error('wait_agents requires a calling agent (exec.agent was undefined)');
        }
        const budget = args.timeoutMs ?? defaultTimeoutMs;
        const startedAt = Date.now();
        let observed = await childStates(ctx, parent);

        // Nothing to wait for: report rather than blocking for the full budget.
        if (observed.running.length === 0) {
          return {
            settled: true,
            waitedMs: 0,
            running: [],
            inactive: observed.inactive,
          };
        }

        while (observed.running.length > 0) {
          const elapsed = Date.now() - startedAt;
          if (elapsed >= budget) break;
          exec.signal.throwIfAborted?.();
          await delay(Math.min(POLL_INTERVAL_MS, budget - elapsed), exec.signal);
          // The service owns the authoritative join; this poll only decides when
          // to stop asking, so a child that dies without settling cannot hang
          // the tool past its budget.
          await ctx.subagents.waitForChildren(parent);
          observed = await childStates(ctx, parent);
        }

        return {
          settled: observed.running.length === 0,
          waitedMs: Date.now() - startedAt,
          running: observed.running,
          inactive: observed.inactive,
        };
      },
    }),
  );
}

// Loader-facing exports: helper-only exports are not a Cordis plugin entry.
export const name = 'ue-wait-agents';
export const inject = ['tools', 'subagents', 'agents'];
export { applyWaitAgents as apply, DEFAULT_TIMEOUT_MS, childStates };
