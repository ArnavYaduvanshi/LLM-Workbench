// Scores and experiment status arrive through ingest, scoped to the token's experiment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, traceCreate, obsCreate } from './helpers.js';
import { importSetups, checkSetupsShape, SETUPS_FILE } from '../server/setups.js';
import { listSetups } from '../server/db.js';
import fs from 'node:fs';

let srv;
before(async () => (srv = await startServer({ seed: true })));
after(() => srv.close());

const newRun = async () => (await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: 1 } })).body;
const ingest = (token, events) => srv.request('POST', '/api/ingest', { token, body: { events } });
const score = (id, traceId, extra = {}) => ({
  type: 'score-create', body: { id, trace_id: traceId, name: 'pass', value: 0, source: 'code', ...extra },
});

test('a score with a failure category is stored and shown on the trace', async () => {
  const { token } = await newRun();
  const res = await ingest(token, [
    traceCreate('s-t1', { dataset_item_id: 1 }),
    obsCreate('s-o1', 's-t1', { type: 'evaluator' }),
    score('s-1', 's-t1', { observation_id: 's-o1', category: 'wrong_output', comment: 'expected 4, got 5' }),
    score('s-1', 's-t1', { category: 'wrong_output' }), // a retried duplicate
  ]);
  assert.deepEqual(res.body, { accepted: 4, errors: [] });
  const { body } = await srv.request('GET', '/api/traces/s-t1');
  assert.deepEqual(body.scores, [{
    id: 's-1', observation_id: 's-o1', name: 'pass', value: 0, category: 'wrong_output', source: 'code', comment: 'expected 4, got 5',
  }]);
});

test('bad scores are rejected', async () => {
  const { token } = await newRun();
  await ingest(token, [traceCreate('s-t2')]);
  const res = await ingest(token, [
    score('s-2', 's-t2', { category: 'oops' }),
    score('s-3', 's-t2', { value: '1' }),
    score('s-4', 's-t2', { source: 'human' }),
    score('s-5', 's-t2', { observation_id: 'not-here' }),
    score('s-6', 'no-such-trace'),
  ]);
  assert.equal(res.body.accepted, 0);
});

test('a trace can only point at an item of its experiment\'s dataset', async () => {
  const { token } = await newRun();
  const res = await ingest(token, [traceCreate('s-t3', { dataset_item_id: 999 })]);
  assert.match(res.body.errors[0].error, /not in this experiment's dataset/);
  const bare = (await srv.request('POST', '/api/experiments', { body: {} })).body;
  const res2 = await ingest(bare.token, [traceCreate('s-t4', { dataset_item_id: 1 })]);
  assert.equal(res2.body.accepted, 0);
});

test('experiment-finish sets the status once', async () => {
  const { id, token } = await newRun();
  const finish = (status) => ingest(token, [{ type: 'experiment-finish', body: { status, finished_at: '2026-12-09T12:05:00Z' } }]);
  await finish('stopped');
  await finish('finished');
  const { experiment } = (await srv.request('GET', `/api/experiments/${id}`)).body;
  assert.equal(experiment.status, 'stopped');
  assert.equal(experiment.finished_at, '2026-12-09T12:05:00.000Z');
});

test('POST /api/experiments checks dataset_id and setup_id', async () => {
  const post = (body) => srv.request('POST', '/api/experiments', { body });
  assert.equal((await post({ dataset_id: 1 })).status, 400);
  assert.equal((await post({ dataset_id: 99, setup_id: 1 })).status, 400);
  assert.equal((await post({ dataset_id: 1, setup_id: 99 })).status, 400);
  assert.equal((await post({ dataset_id: 1, setup_id: 1 })).status, 201);
});

test('experiments list shows pass counts', async () => {
  const { id, token } = await newRun();
  await ingest(token, [traceCreate('s-t5'), score('s-7', 's-t5', { value: 1 }), traceCreate('s-t6'), score('s-8', 's-t6', { category: 'timeout' })]);
  const row = (await srv.request('GET', '/api/experiments')).body.experiments.find((e) => e.id === id);
  assert.equal(row.trace_count, 2);
  assert.equal(row.passed_count, 1);
  assert.equal(row.setup_name, 'A: single shot');
  assert.equal((await srv.request('GET', '/api/experiments/abc')).status, 404);
});

test('setups seed is well formed and its import is idempotent', () => {
  assert.equal(checkSetupsShape(JSON.parse(fs.readFileSync(SETUPS_FILE, 'utf8'))), null);
  const before = listSetups(srv.db);
  importSetups(srv.db);
  importSetups(srv.db);
  assert.deepEqual(listSetups(srv.db), before);
  assert.equal(before[0].kind, 'single_shot');
  assert.deepEqual(before.map((s) => [s.kind, s.prompt_id]), [['single_shot', 1], ['retry_loop', 1], ['single_shot', 2]]);
  assert.equal(before[1].config.max_attempts, 3);
});

test('prompt versions are listed, and each experiment shows the prompt it ran with', async () => {
  const { prompts } = (await srv.request('GET', '/api/prompts')).body;
  assert.deepEqual(prompts.map((p) => [p.id, p.name, p.version, p.label]), [[1, 'default', 1, 'baseline'], [2, 'default', 2, 'self-check']]);
  // v2 is v1 plus the self-check sentence and nothing else, so a comparison isolates that one change.
  assert.ok(prompts[1].template.startsWith(prompts[0].template + '\n'));
  assert.match(prompts[1].template.slice(prompts[0].template.length), /^\nBefore you answer, go through the task's rules one by one/);

  const v2 = (await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: 3 } })).body;
  const v1 = await newRun();
  const rows = (await srv.request('GET', '/api/experiments')).body.experiments;
  const row = (id) => rows.find((e) => e.id === id);
  assert.deepEqual([row(v1.id).prompt_version, row(v2.id).prompt_version], [1, 2]);
  assert.deepEqual([row(v1.id).prompt_id, row(v2.id).prompt_id], [1, 2]); // the compare page finds the template by id
  assert.equal(row(v2.id).prompt_label, 'self-check');
  const page = (await srv.request('GET', `/api/experiments/${v2.id}`)).body;
  assert.deepEqual([page.prompt.version, page.prompt.template], [2, prompts[1].template]);
});

test('a retry_loop setup must set max_attempts from 1 to 4', () => {
  const data = JSON.parse(fs.readFileSync(SETUPS_FILE, 'utf8'));
  const b = data.setups.find((s) => s.kind === 'retry_loop');
  for (const bad of [undefined, 0, 5, 2.5, '3']) {
    b.config = { max_attempts: bad };
    assert.match(checkSetupsShape(data), /max_attempts from 1 to 4/, String(bad));
  }
});
