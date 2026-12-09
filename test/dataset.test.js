// The eval of the eval: every committed item must fail on its starter and pass on its
// reference solution. If someone edits an item and breaks its checker, this fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DATASET_FILES, checkDatasetShape, importDatasets } from '../server/datasets.js';
import { openDb, listDatasets, getDataset } from '../server/db.js';
import { validateItem, checkExtraction } from '../client/src/sandbox/evaluators.js';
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

test('extraction checker: one check per key, extra keys fail, bad JSON is bad_format', () => {
  const expected = { a: 1, b: 'x' };
  assert.equal(checkExtraction('{"b":"x","a":1}', expected).passed, true);
  const wrong = checkExtraction('{"a":2,"b":"x"}', expected);
  assert.equal(wrong.category, 'wrong_output');
  assert.deepEqual(wrong.results.map((r) => r.ok), [false, true]);
  assert.equal(checkExtraction('{"a":1,"b":"x","c":0}', expected).passed, false);
  assert.equal(checkExtraction('not json', expected).category, 'bad_format');
  assert.equal(checkExtraction('[1]', expected).category, 'bad_format');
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
