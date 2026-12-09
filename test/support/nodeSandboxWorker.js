import { parentPort } from 'node:worker_threads';
import { runTests } from '../../client/src/sandbox/harness.js';

parentPort.once('message', async (job) => {
  parentPort.postMessage(await runTests(job));
});
