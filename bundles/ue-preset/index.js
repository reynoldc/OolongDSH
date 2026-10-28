/**
 * The "UE 开发" preset bundle.
 *
 * This package carries no runtime behavior: it exists so `dsh.profile.bundles`
 * can list it and the Loader picks up `cordis.patch.yml`, which inserts the
 * `@deepseek-ai/dsh-agent-preset` row that defines the `ue` preset.
 *
 * An empty `apply` keeps the row mountable from a patch that wants to reference
 * the package directly rather than its patch file.
 *
 * @module @local/dsh-ue-preset
 */

export const name = 'ue-preset';

/**
 * No host-side behavior: the preset composition lives entirely in the patch.
 * @returns {void}
 */
export function apply() {}
