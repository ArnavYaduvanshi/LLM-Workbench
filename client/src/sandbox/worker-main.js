// Worker entry point (classic script, not a module).
// The server builds /sandbox-worker.js as: harness.js (with "export " removed) + this file,
// and serves it with a strict Content-Security-Policy that blocks all network access.
// lockdown and runTests come from harness.js above this file. The server wraps both files
// in one function, so none of these names are globals: code under test runs through
// new Function, which only sees globals, so it cannot call sendResult or replace the harness.

// Keep a private reference before lockdown removes postMessage from the global scope.
const sendResult = self.postMessage.bind(self);
const stillReachable = lockdown(self);

self.addEventListener('message', async (event) => {
  try {
    if (stillReachable.length > 0) {
      // Fail closed: never run untrusted code with a network API still in reach.
      sendResult({ passed: false, category: 'runtime_error', results: [], logs: '',
        error: `sandbox could not remove: ${stillReachable.join(', ')}` });
      return;
    }
    sendResult(await runTests(event.data));
  } catch (err) {
    sendResult({ passed: false, category: 'runtime_error', results: [], logs: '',
      error: `sandbox error: ${err && err.message}` });
  }
});
