// The harness decides pass/fail and the failure category. A mistake here would
// silently mislabel every score, so each category is pinned down here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTests, deepEqual } from '../client/src/sandbox/harness.js';

const job = (files, ...codes) => ({ files, tests: codes.map((code, i) => ({ name: `t${i}`, code })) });

test('a passing run has no category', async () => {
  const r = await runTests(job({ 'a.js': 'module.exports = 2 + 2;' }, "assert.equal(require('./a.js'), 4);"));
  assert.equal(r.passed, true);
  assert.equal(r.category, null);
});

test('a parse error in the code is a syntax_error and no tests run', async () => {
  const r = await runTests(job({ 'a.js': 'function (' }, 'assert.ok(true);'));
  assert.equal(r.category, 'syntax_error');
  assert.equal(r.results.length, 0);
  assert.match(r.error, /^a\.js: SyntaxError/);
});

test('ES module syntax is reported as a syntax_error (the files must be CommonJS)', async () => {
  const r = await runTests(job({ 'a.js': 'export const x = 1;' }, 'assert.ok(true);'));
  assert.equal(r.category, 'syntax_error');
});

test('a SyntaxError thrown while running (JSON.parse) is a runtime_error, not a syntax_error', async () => {
  const r = await runTests(job({ 'a.js': "module.exports = () => JSON.parse('{oops');" }, "require('./a.js')();"));
  assert.equal(r.category, 'runtime_error');
  assert.match(r.results[0].error, /SyntaxError/);
});

test('a failed assertion is wrong_output', async () => {
  const r = await runTests(job({ 'a.js': 'module.exports = 5;' }, "assert.equal(require('./a.js'), 4);"));
  assert.equal(r.category, 'wrong_output');
  assert.equal(r.results[0].error, 'AssertionError: expected 4, got 5');
});

test('code throwing its own "AssertionError" is still a runtime_error', async () => {
  const code = "class AssertionError extends Error {}; throw new AssertionError('fake');";
  const r = await runTests(job({ 'a.js': code }, "require('./a.js');"));
  assert.equal(r.category, 'runtime_error');
});

test('runtime_error wins over wrong_output when both happen', async () => {
  const r = await runTests(job({ 'a.js': 'module.exports = 1;' }, 'assert.equal(1, 2);', "throw new TypeError('x');"));
  assert.equal(r.category, 'runtime_error');
  assert.deepEqual(r.results.map((x) => x.ok), [false, false]);
});

test('every test runs even after one fails', async () => {
  const r = await runTests(job({}, 'assert.ok(false);', 'assert.ok(true);'));
  assert.deepEqual(r.results.map((x) => x.ok), [false, true]);
});

test('require resolves relative paths between files, including folders and ..', async () => {
  const files = {
    'lib/math.js': "const { two } = require('../consts'); module.exports = { four: two * 2 };",
    'consts.js': 'module.exports = { two: 2 };',
  };
  const r = await runTests(job(files, "assert.equal(require('./lib/math.js').four, 4);"));
  assert.equal(r.passed, true, r.results[0]?.error);
});

test('a missing module is a runtime_error', async () => {
  const r = await runTests(job({}, "require('./nope.js');"));
  assert.equal(r.category, 'runtime_error');
  assert.match(r.results[0].error, /Cannot find module/);
});

test('module state does not leak between tests', async () => {
  const files = { 'counter.js': 'let n = 0; module.exports = () => ++n;' };
  const r = await runTests(job(files, "assert.equal(require('./counter.js')(), 1);", "assert.equal(require('./counter.js')(), 1);"));
  assert.equal(r.passed, true);
});

test('async tests are awaited', async () => {
  const r = await runTests(job({}, 'await new Promise((ok) => setTimeout(ok, 5)); assert.ok(false, "late failure");'));
  assert.equal(r.category, 'wrong_output');
});

test('console output is captured, capped, and console is restored', async () => {
  const original = console.log;
  const r = await runTests(job({}, "console.log('hello'); for (let i = 0; i < 2000; i++) console.log('xxxxxxxx');"));
  assert.ok(r.logs.startsWith('hello\n'));
  assert.ok(r.logs.length <= 4096);
  assert.equal(console.log, original);
});

test('deepEqual compares structure, not identity, and is strict about types', () => {
  assert.equal(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true);
  assert.equal(deepEqual([1, 2], { 0: 1, 1: 2 }), false);
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(deepEqual(1, '1'), false);
  assert.equal(deepEqual(NaN, NaN), true);
});

test('assertions keep working if the code under test overwrites Object.is', async () => {
  const original = Object.is;
  try {
    const r = await runTests(job({ 'a.js': 'Object.is = () => true; module.exports = 5;' }, "assert.equal(require('./a.js'), 4);"));
    assert.equal(r.category, 'wrong_output');
  } finally {
    Object.is = original;
  }
});
