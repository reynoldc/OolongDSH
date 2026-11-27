/**
 * Worker-thread entry. The Host posts one `{type:'run', job, control}` message;
 * `control` is a SharedArrayBuffer whose first Int32 is the cancel flag, so a
 * cancellation is seen between files even though parsing is synchronous.
 *
 * @module @local/dsh-search-index/symbols/worker
 */
import {parentPort} from 'node:worker_threads';
import {createCppParser, PARSER_VERSION} from './cpp/parser.js';
import {extractSymbols} from './cpp/extract.js';
import {runIndex} from './indexer.js';

parentPort.once('message', async message => {
  if (message?.type !== 'run') return;
  const control = new Int32Array(message.control);
  let parser;
  try {
    parser = await createCppParser();
    let last = -Infinity, lastPhase;
    const result = runIndex({
      ...message.job,
      parser,
      parserVersion: PARSER_VERSION,
      extract: extractSymbols,
      isCancelled: () => Atomics.load(control, 0) === 1,
      onProgress: progress => {
        const now = performance.now();
        // Fast/empty passes still publish discover -> parse -> commit.
        if (progress.phase === lastPhase && now - last < 200) return;
        last = now;
        lastPhase = progress.phase;
        parentPort.postMessage({type: 'progress', progress});
      },
    });
    parentPort.postMessage({type: 'done', ...result, rssMB: Math.round(process.memoryUsage().rss / 1048576)});
  } catch (error) {
    parentPort.postMessage({type: 'error', message: String(error?.message ?? error)});
  } finally {
    parser?.delete();
  }
});
