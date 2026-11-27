/**
 * Host-plane plugin row for the source symbol index. Mounted by the bundle
 * patch next to the path-index service so one instance serves every preset.
 * It registers no tools: those are mounted per preset with `glob`/`grep`.
 *
 * @module @local/dsh-search-index/symbols
 */
export {default} from './service.js';
