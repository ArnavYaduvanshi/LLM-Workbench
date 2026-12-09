// What Node can check about the sandbox. The real browser blocking (fetch removed,
// import() refused by the CSP, infinite loop killed in a Worker) runs on /sandbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { lockdown, BLOCKED_GLOBALS } from '../client/src/sandbox/harness.js';
import { buildSandboxScript, SANDBOX_CSP } from '../server/sandboxScript.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';
import { startServer } from './helpers.js';

test('lockdown removes names from the scope and from its prototype chain', () => {
  // Shaped like a Worker: fetch lives on the prototype, WebSocket on the object itself.
  const proto = { fetch() {}, importScripts() {}, postMessage() {} };
  const scope = Object.create(proto);
  scope.WebSocket = function WebSocket() {};
  const leftovers = lockdown(scope);
  assert.deepEqual(leftovers, []);
  for (const name of ['fetch', 'importScripts', 'postMessage', 'WebSocket']) {
    assert.equal(scope[name], undefined, name);
    assert.equal(proto[name], undefined, `${name} on the prototype`);
  }
});

test('lockdown reports a name it cannot remove, so the Worker can refuse to run', () => {
  const scope = {};
  Object.defineProperty(scope, 'fetch', { value: () => {}, writable: false, configurable: false });
  assert.deepEqual(lockdown(scope), ['fetch']);
});

test('the blocked list covers the network APIs, nested workers and postMessage', () => {
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'EventSource', 'Worker', 'postMessage']) {
    assert.ok(BLOCKED_GLOBALS.includes(name), name);
  }
});

test('the Worker script parses as a classic script and exposes no harness names as globals', () => {
  const source = buildSandboxScript();
  assert.doesNotMatch(source, /^\s*export\s/m);
  // Run it against a fake Worker scope and check that only the listener got added.
  const listeners = [];
  const workerProto = { postMessage() {}, fetch() {} };
  const self = Object.assign(Object.create(workerProto), { addEventListener: (type, fn) => listeners.push(type) });
  const context = vm.createContext({ self, console });
  vm.runInContext(source, context);
  assert.deepEqual(listeners, ['message']);
  for (const name of ['runTests', 'lockdown', 'deepEqual', 'assert', 'sendResult', 'AssertionError']) {
    assert.equal(vm.runInContext(`typeof ${name}`, context), 'undefined', `${name} is visible to code under test`);
  }
  assert.equal(self.fetch, undefined);
  assert.equal(self.postMessage, undefined);
});

test('the Node runner kills an infinite loop', async () => {
  const started = Date.now();
  const result = await runInNodeSandbox(
    { files: { 'loop.js': 'while (true) {}' }, tests: [{ name: 'hang', code: "require('./loop.js');" }] },
    { timeoutMs: 300 },
  );
  assert.equal(result.category, 'timeout');
  assert.ok(Date.now() - started < 2000);
});

test('the Node runner kills a test that never settles', async () => {
  const result = await runInNodeSandbox(
    { files: {}, tests: [{ name: 'hang', code: 'await new Promise(() => {});' }] },
    { timeoutMs: 300 },
  );
  assert.equal(result.category, 'timeout');
});

describeServer();
function describeServer() {
  let srv;
  before(async () => (srv = await startServer()));
  after(() => srv.close());

  test('/sandbox-worker.js is served as JavaScript with the strict CSP', async () => {
    const res = await fetch(`${srv.baseUrl}/sandbox-worker.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/javascript/);
    assert.equal(res.headers.get('content-security-policy'), SANDBOX_CSP);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await res.text(), buildSandboxScript());
  });

  test('the CSP allows no network sources and no script sources', () => {
    assert.match(SANDBOX_CSP, /default-src 'none'/);
    assert.equal(SANDBOX_CSP.match(/script-src ([^;]*)/)[1].trim(), "'unsafe-eval'");
  });
}
