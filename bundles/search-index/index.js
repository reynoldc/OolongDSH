/**
 * Package entry: mounts the tool half and re-exports the service.
 *
 * Two subpaths matter to a patch:
 * - `@local/dsh-search-index` — the tools (`glob` + `grep`). Mount it where the
 *   preset currently mounts `tool-fs-search`.
 * - `@local/dsh-search-index/service` — the host-plane path index. Mounted once
 *   by the bundle patch, shared by every preset.
 *
 * @module @local/dsh-search-index
 */

export { apply, inject, name, Config, BINARY_EXTENSIONS } from './lib/index.js';
export { default as SearchIndexService } from './lib/service.js';
export {
  DEFAULT_EXCLUDES,
  DEFAULT_EXCLUDE_EXTENSIONS,
  DEFAULT_TTL_MS,
  buildArgv,
  indexFiles,
  resolveRipgrep,
} from './lib/store.js';
