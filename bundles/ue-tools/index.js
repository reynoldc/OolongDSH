/**
 * Unreal Engine tools for DeepSeek Harness.
 *
 * Two tools, each answering a cost measured across 39 recorded UE sessions:
 *
 * - `ue_export_asset` — the t3d export was issued 17 times through `pwsh`, each
 *   call reserving a shell timeout against a slow editor launch. This gives it
 *   its own budget and a richness verdict.
 * - `wait_agents` — one review session spent 5,025 s (84 minutes) in
 *   `Start-Sleep` between `list_agents` polls. The service primitive that does
 *   the waiting properly already exists.
 *
 * A patch mounts the halves by subpath, so a preset can take one without the
 * other:
 *
 *   name: '@local/dsh-ue-tools/export-asset'
 *   name: '@local/dsh-ue-tools/wait-agents'
 *
 * @module @local/dsh-ue-tools
 */

import { applyExportAsset } from './export-asset.js';
import { applyWaitAgents } from './wait-agents.js';

export const name = 'ue-tools';

/** Services required when both tools are mounted together. */
export const inject = ['tools', 'systemPrompt', 'subprocess', 'workingDirectory'];

/**
 * Mount both tools. A composition that wants only one should import its subpath.
 * @param {import('@deepseek-ai/cordis').Context} ctx - owning context.
 * @param {object} config - resolved configuration.
 * @returns {Promise<void>} resolves once both tools are registered.
 */
export async function apply(ctx, config = {}) {
  await applyExportAsset(ctx, config);
  await applyWaitAgents(ctx, config);
}

export { applyExportAsset, applyWaitAgents };
export { assessT3d, findUproject, newestT3d, parseDetect } from './export-asset.js';
export { DEFAULT_TIMEOUT_MS as WAIT_AGENTS_DEFAULT_TIMEOUT_MS, childStates } from './wait-agents.js';
