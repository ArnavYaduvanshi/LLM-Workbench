// The eval of the eval: every committed item must fail on its starter and pass on its
// reference solution. If someone edits an item and breaks its checker, this fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DATASET_FILES, checkDatasetShape, importDatasets } from '../server/datasets.js';
import { openDb, listDatasets, getDataset } from '../server/db.js';
import { validateItem, checkExtraction, stripCodeFence } from '../client/src/sandbox/evaluators.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';
import { startServer } from './helpers.js';

const datasets = DATASET_FILES.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));

for (const dataset of datasets) {
  test(`dataset ${dataset.name} is well formed`, () => {
    assert.equal(checkDatasetShape(dataset), null);
  });

  for (const item of dataset.items) {
    test(`dataset ${dataset.name} item ${item.id} (${item.type}) validates`, async () => {
      const v = await validateItem(item, runInNodeSandbox);
      assert.deepEqual(v.problems, []);
      assert.equal(v.starter.passed, false);
      assert.equal(v.reference.passed, true);
    });
  }
}

test('validation rejects an item whose tests cannot catch the problem', async () => {
  const item = {
    type: 'code_writing',
    starter_files: { 'a.js': 'module.exports = 1;' },
    tests: [{ name: 'too weak', code: 'assert.ok(true);' }],
    reference_solution: { 'a.js': 'module.exports = 2;' },
  };
  const v = await validateItem(item, runInNodeSandbox);
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /starter passes/);
});

test('validation rejects an item whose reference solution is wrong', async () => {
  const item = {
    type: 'code_writing',
    starter_files: { 'a.js': 'module.exports = 1;' },
    tests: [{ name: 'is 2', code: "assert.equal(require('./a.js'), 2);" }],
    reference_solution: { 'a.js': 'module.exports = 3;' },
  };
  const v = await validateItem(item, runInNodeSandbox);
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /reference solution fails/);
});

test('extraction checker: one check per rule, extra keys fail, bad JSON is bad_format', () => {
  const expected = { a: 1, b: 'x' };
  const rules = [{ field: 'a', match: 'exact' }, { field: 'b', match: 'exact' }];
  assert.equal(checkExtraction('{"b":"x","a":1}', expected, rules).passed, true);
  const wrong = checkExtraction('{"a":2,"b":"x"}', expected, rules);
  assert.equal(wrong.category, 'wrong_output');
  assert.deepEqual(wrong.results.map((r) => r.ok), [false, true]);
  assert.equal(checkExtraction('{"a":1,"b":"x","c":0}', expected, rules).passed, false);
  assert.equal(checkExtraction('not json', expected, rules).category, 'bad_format');
  assert.equal(checkExtraction('[1]', expected, rules).category, 'bad_format');
});

test('extraction checker: "text" fields ignore case and spacing, "exact" fields do not', () => {
  const expected = { room: 'Juniper Room', date: '2025-03-05', count: 14 };
  const rules = [{ field: 'room', match: 'text' }, { field: 'date', match: 'exact' }, { field: 'count', match: 'exact' }];
  const check = (answer) => checkExtraction(JSON.stringify(answer), expected, rules).results.map((r) => r.ok);

  assert.deepEqual(check({ room: '  juniper   ROOM ', date: '2025-03-05', count: 14 }), [true, true, true]);
  assert.deepEqual(check({ room: 'Juniper Room', date: '2025-3-5', count: 14 }), [true, false, true]);
  assert.deepEqual(check({ room: 'Juniper Room', date: ' 2025-03-05', count: 14 }), [true, false, true]);
  assert.deepEqual(check({ room: 'Juniper Room', date: '2025-03-05', count: '14' }), [true, true, false]);
  // "text" only applies to strings: a number or null in a text field fails.
  assert.deepEqual(check({ room: null, date: '2025-03-05', count: 14 }), [false, true, true]);
  // Different words still fail.
  assert.deepEqual(check({ room: 'Juniper', date: '2025-03-05', count: 14 }), [false, true, true]);
});

test('extraction checker: strings compare in NFC form, and accents are still required', () => {
  const expected = { host: 'Tomás Ferreira', city: 'São Paulo' };
  const rules = [{ field: 'host', match: 'text' }, { field: 'city', match: 'exact' }];
  const check = (answer) => checkExtraction(JSON.stringify(answer), expected, rules).results.map((r) => r.ok);
  const decomposed = (s) => s.normalize('NFD');
  assert.notEqual(decomposed('Tomás'), 'Tomás'); // the test input really is a different code point sequence
  assert.deepEqual(check({ host: decomposed('tomás ferreira'), city: decomposed('São Paulo') }), [true, true]);
  assert.deepEqual(check({ host: 'Tomas Ferreira', city: 'Sao Paulo' }), [false, false]);
});

test('stripCodeFence removes one fence around the whole answer, and nothing else', () => {
  assert.equal(stripCodeFence('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripCodeFence('  ```JSON\r\n{"a":1}\r\n```  \n'), '{"a":1}');
  assert.equal(stripCodeFence('```\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripCodeFence('```json\n{\n  "a": 1\n}```'), '{\n  "a": 1\n}');
  assert.equal(stripCodeFence('{"a":1}'), '{"a":1}');
  const withProse = 'Here you go:\n```json\n{"a":1}\n```';
  assert.equal(stripCodeFence(withProse), withProse);
});

test('extraction checker accepts a fenced answer but not prose around it', () => {
  const expected = { a: 1 };
  const rules = [{ field: 'a', match: 'exact' }];
  assert.equal(checkExtraction('```json\n{"a": 1}\n```', expected, rules).passed, true);
  assert.equal(checkExtraction('Sure! ```json\n{"a": 1}\n```', expected, rules).category, 'bad_format');
});

test('item 3 passes with a fenced, differently-cased answer, and fails on a loose time format', async () => {
  const item = datasets[0].items.find((i) => i.type === 'extraction');
  const answer = { ...item.expected_json, room: 'juniper', booked_by: 'PRIYA  NAIR' };
  const evaluate = (a) => checkExtraction('```json\n' + JSON.stringify(a) + '\n```', item.expected_json, item.tests);
  assert.equal(evaluate(answer).passed, true);
  assert.equal(evaluate({ ...answer, start: '2:30pm' }).passed, false);
});

test('the shape check requires one valid rule per expected key for extraction', () => {
  const base = structuredClone(datasets[0]);
  const item = base.items.find((i) => i.type === 'extraction');
  item.tests = item.tests.slice(1);
  assert.match(checkDatasetShape(base), /one \{ field, match/);
  item.tests = [...structuredClone(datasets[0]).items.find((i) => i.type === 'extraction').tests];
  item.tests[0].match = 'fuzzy';
  assert.match(checkDatasetShape(base), /one \{ field, match/);
});

test('the dataset import is idempotent', () => {
  const db = openDb(':memory:');
  importDatasets(db);
  const first = getDataset(db, 1);
  importDatasets(db);
  importDatasets(db);
  assert.deepEqual(listDatasets(db), [{ id: 1, name: 'v1', item_count: datasets[0].items.length }]);
  assert.deepEqual(getDataset(db, 1), first);
});

test('the dataset routes return the items as committed', async () => {
  const srv = await startServer();
  try {
    importDatasets(srv.db);
    const list = await srv.request('GET', '/api/datasets');
    assert.deepEqual(list.body.datasets, [{ id: 1, name: 'v1', item_count: datasets[0].items.length }]);

    const one = await srv.request('GET', '/api/datasets/1');
    assert.equal(one.status, 200);
    const fromFile = datasets[0].items.map(({ id, type, input, starter_files, tests, expected_json, reference_solution }) => (
      { id, type, input, expected_json: expected_json ?? null, starter_files, tests: tests ?? null, reference_solution }
    ));
    assert.deepEqual(one.body.items, fromFile);

    assert.equal((await srv.request('GET', '/api/datasets/99')).status, 404);
    assert.equal((await srv.request('GET', '/api/datasets/abc')).status, 404);
  } finally {
    await srv.close();
  }
});
