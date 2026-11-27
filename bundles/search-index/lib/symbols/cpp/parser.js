/**
 * Loads the vendored web-tree-sitter runtime and the C++ grammar.
 *
 * Both are WASM and vendored under `./vendor` (no native modules, no install
 * time download). Licenses: web-tree-sitter MIT, tree-sitter-cpp MIT,
 * tree-sitter-wasms Unlicense (see ./vendor/*.LICENSE and README).
 *
 * @module @local/dsh-search-index/symbols/cpp/parser
 */
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const vendor = join(dirname(fileURLToPath(import.meta.url)), 'vendor');
/** Identifies the grammar + runtime pair; stored with the index so an upgrade re-parses. */
export const PARSER_VERSION = 'web-tree-sitter@0.25.10+tree-sitter-wasms@0.1.13/cpp';
let loading;

/** @returns {Promise<import('web-tree-sitter').Parser>} a fresh parser (call `.delete()` when done). */
export async function createCppParser() {
  loading ??= (async () => {
    const {Parser, Language} = await import('./vendor/tree-sitter.js');
    await Parser.init({locateFile: name => join(vendor, name)});
    const language = await Language.load(join(vendor, 'tree-sitter-cpp.wasm'));
    return {Parser, language};
  })();
  loading.catch(() => { loading = undefined; });
  const {Parser, language} = await loading;
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

