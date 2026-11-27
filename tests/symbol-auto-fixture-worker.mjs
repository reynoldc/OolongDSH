// Deterministic race/failure fixture; still commits through the real indexer/parser in a Worker.
import {parentPort} from 'node:worker_threads';
import {readFileSync, appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createCppParser, PARSER_VERSION} from '../bundles/search-index/lib/symbols/cpp/parser.js';
import {extractSymbols} from '../bundles/search-index/lib/symbols/cpp/extract.js';
import {runIndex} from '../bundles/search-index/lib/symbols/indexer.js';
parentPort.once('message', async ({job, control}) => {
  let parser;
  try {
    appendFileSync(join(job.workspace, '.fixture-passes'), 'pass\n');
    let mode = ''; try { mode = readFileSync(join(job.workspace, '.fixture-mode'), 'utf8'); } catch {}
    parentPort.postMessage({type: 'progress', progress: {phase: 'fixture', done: 0, total: 0}});
    await delay(180);
    if (mode === 'fail') throw new Error('fixture automatic build failure');
    parser = await createCppParser();
    const result = runIndex({...job, parser, parserVersion: PARSER_VERSION, extract: extractSymbols,
      isCancelled: () => Atomics.load(new Int32Array(control), 0) === 1});
    if (mode === 'after') {
      parentPort.postMessage({type: 'progress', progress: {phase: 'fixture-after-commit', done: 0, total: 0}});
      await delay(180);
    }
    parentPort.postMessage({type: 'done', ...result});
  } catch (error) { parentPort.postMessage({type: 'error', message: error.message}); }
  finally { parser?.delete(); }
});
