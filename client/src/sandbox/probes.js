// Sandbox probes: code that tries to escape or hang. Each one must end with the
// expected outcome, or the sandbox is not doing its job. Run on the /sandbox page.
const probe = (name, expect, code, files = {}) => ({ name, expect, job: { files, tests: [{ name, code }] } });

export const PROBES = [
  probe('infinite loop is killed', 'timeout', "require('./loop.js');", { 'loop.js': 'while (true) {}' }),

  probe('fetch is removed, including from the prototype chain', 'pass', `
    assert.equal(typeof fetch, 'undefined', 'fetch is still a global');
    for (let o = self; o; o = Object.getPrototypeOf(o)) {
      assert.ok(!Object.prototype.hasOwnProperty.call(o, 'fetch') || o.fetch === undefined,
        'fetch is still reachable on ' + (o.constructor && o.constructor.name));
    }`),

  probe('other network APIs and nested workers are removed', 'pass', `
    for (const name of ['XMLHttpRequest', 'WebSocket', 'importScripts', 'EventSource', 'WebTransport', 'Worker', 'SharedWorker']) {
      assert.equal(typeof self[name], 'undefined', name + ' is still reachable');
    }`),

  // A data: URL module loads in any browser that allows it, so if this import works
  // the CSP is not applied. With the CSP, script-src has no allowed sources and it fails.
  probe('dynamic import() is blocked by the CSP', 'pass', `
    let error = null;
    try { await import('data:text/javascript,export default 1'); } catch (e) { error = e; }
    assert.ok(error, 'import() of a data: URL succeeded, so the CSP is not applied');
    console.log('import() failed with: ' + error);`),

  probe('code cannot post a fake result', 'pass', `
    assert.equal(typeof postMessage, 'undefined', 'postMessage is reachable');`),
];

export const probePassed = (probe, result) =>
  probe.expect === 'timeout' ? result.category === 'timeout' : result.passed;
