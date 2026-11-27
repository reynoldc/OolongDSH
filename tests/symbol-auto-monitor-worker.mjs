// Deterministic slow metadata worker; intentionally imports no parser/extractor.
import {parentPort} from 'node:worker_threads';
import {setTimeout as delay} from 'node:timers/promises';
import {checkSources} from '../bundles/search-index/lib/symbols/monitor.js';
parentPort.once('message', async ({job}) => {
  await delay(150);
  try { parentPort.postMessage({type: 'done', ...checkSources(job)}); }
  catch (error) { parentPort.postMessage({type: 'error', message: error.message}); }
});
