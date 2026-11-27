/**
 * Project-type providers for the symbol index.
 *
 * The symbol index itself (storage, updates, queries) is project-agnostic. A
 * provider describes ONE kind of project: where its sources live, which files
 * it parses, which directories are noise, and how to pre-process the language
 * (for example masking Unreal reflection macros). Adding another project type
 * means adding one object here; nothing else in the pipeline changes.
 *
 * @module @local/dsh-search-index/symbols/providers
 */
import {maskSource} from './unreal-mask.js';

/**
 * @typedef {object} SymbolProvider
 * @property {string} id - stable id stored in settings and in the database metadata.
 * @property {string} label - user-facing name.
 * @property {string} language - parser id; only `cpp` exists today.
 * @property {number} version - bump when extraction output changes; forces re-parse.
 * @property {string[]} extensions - lowercase file extensions that are parsed.
 * @property {string[]} defaultSourceDirs - workspace-relative directories scanned when none are configured.
 * @property {string[]} excludeDirs - directory basenames never entered.
 * @property {RegExp[]} excludeFiles - file-name patterns skipped (recorded with a reason).
 * @property {number} maxFileBytes - larger files are skipped (recorded, not silent).
 * @property {(options: object) => ((text: string) => {masked: string, tags: object[]})} createPreprocess
 * @property {(workspace: string) => Promise<boolean>} detect - cheap check used only to suggest a provider.
 */

const KB = 1024;

/** @type {SymbolProvider} */
export const unreal = Object.freeze({
  id: 'unreal',
  label: 'Unreal Engine project',
  language: 'cpp',
  version: 1,
  extensions: ['.h', '.hpp', '.inl'],
  defaultSourceDirs: ['Source', 'Plugins'],
  excludeDirs: [
    'Intermediate', 'Binaries', 'Saved', 'DerivedDataCache', '.git', 'node_modules',
    'ThirdParty', 'Third', 'Content', 'Build',
  ],
  excludeFiles: [/\.generated\.h$/i, /\.gen\.h$/i, /\.pb\.h$/i, /\.pb\.cc\.h$/i],
  maxFileBytes: 1024 * KB,
  createPreprocess: ({callMacros = [], identMacros = []} = {}) =>
    text => maskSource(text, {callMacros, identMacros}),
  async detect(workspace) {
    const {readdir} = await import('node:fs/promises');
    try { return (await readdir(workspace)).some(name => name.toLowerCase().endsWith('.uproject')); }
    catch { return false; }
  },
});

/** Generic C++: no macro handling, no project assumptions. */
export const cpp = Object.freeze({
  id: 'cpp',
  label: 'Generic C++ project',
  language: 'cpp',
  version: 1,
  extensions: ['.h', '.hpp', '.hh', '.hxx'],
  defaultSourceDirs: ['src', 'include', 'source'],
  excludeDirs: ['.git', 'node_modules', 'build', 'out', 'bin', 'obj', 'third_party', 'vendor', 'external'],
  excludeFiles: [/\.pb\.h$/i],
  maxFileBytes: 1024 * KB,
  createPreprocess: () => undefined,
  async detect() { return false; },
});

const registry = new Map([unreal, cpp].map(provider => [provider.id, provider]));

export const PROVIDER_IDS = Object.freeze([...registry.keys()]);
export const getProvider = id => registry.get(id);
export const listProviders = () => [...registry.values()].map(({id, label, language, defaultSourceDirs, extensions}) =>
  ({id, label, language, defaultSourceDirs, extensions}));

/** Suggest a provider for a workspace. Never enables anything by itself. */
export async function detectProvider(workspace) {
  for (const provider of registry.values()) if (await provider.detect(workspace)) return provider.id;
  return undefined;
}
