// Browser runner: one fresh Worker per run, killed after a hard timeout.
// A fresh Worker means nothing (globals, timers, module state) survives between runs.

export const SANDBOX_TIMEOUT_MS = 2000;

const failure = (category, error) => ({ passed: false, category, results: [], logs: '', error });

// job: { files, tests } as accepted by runTests in harness.js. Never rejects.
export function runInSandbox(job, { timeoutMs = SANDBOX_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let worker;
    let timer;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker?.terminate();
      resolve(result);
    };

    try {
      worker = new Worker('/sandbox-worker.js');
    } catch (err) {
      resolve(failure('runtime_error', `could not start sandbox: ${err.message}`));
      return;
    }
    // The timer covers loading the Worker script too, so a run can never hang.
    timer = setTimeout(() => finish(failure('timeout', `killed after ${timeoutMs} ms`)), timeoutMs);
    worker.onmessage = (event) => finish(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      finish(failure('runtime_error', event.message || 'sandbox worker error'));
    };
    worker.postMessage(job);
  });
}
