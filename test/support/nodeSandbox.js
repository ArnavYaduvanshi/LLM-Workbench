// Node runner for the shared harness, used by tests to validate OUR OWN task files
// (starter code and reference solutions). It has no network lockdown or CSP, so it
// must never run model output; generated code only ever runs in the browser Worker.
import { Worker } from 'node:worker_threads';

const workerUrl = new URL('./nodeSandboxWorker.js', import.meta.url);

export function runInNodeSandbox(job, { timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const worker = new Worker(workerUrl);
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ passed: false, category: 'timeout', results: [], logs: '', error: `killed after ${timeoutMs} ms` }),
      timeoutMs,
    );
    worker.once('message', finish);
    worker.once('error', (err) => finish({ passed: false, category: 'runtime_error', results: [], logs: '', error: err.message }));
    worker.postMessage(job);
  });
}
