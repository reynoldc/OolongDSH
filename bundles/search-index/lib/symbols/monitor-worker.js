import {parentPort} from 'node:worker_threads';
import {checkSources} from './monitor.js';
parentPort.once('message', message => {
  try { parentPort.postMessage({type: 'done', ...checkSources(message.job)}); }
  catch (error) { parentPort.postMessage({type: 'error', message: String(error.message ?? error)}); }
});
