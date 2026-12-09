// Ingest stores events correctly, safely, and only once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, traceCreate, obsCreate } from './helpers.js';
import { MAX_TEXT_BYTES, MAX_EVENTS } from '../server/ingest.js';

let srv;
before(async () => (srv = await startServer()));
after(() => srv.close());

const ingest = (token, events) => srv.request('POST', '/api/ingest', { token, body: { events } });

test('a trace with two observations is stored and returned as a tree', async () => {
  const { token } = await srv.createExperiment();
  const res = await ingest(token, [
    traceCreate('t1'),
    obsCreate('o1', 't1'),
    obsCreate('o2', 't1', { parent_id: 'o1', type: 'evaluator' }),
    { type: 'observation-update', body: { id: 'o1', output: 'done', status: 'ok', tokens_in: 5, tokens_out: 7, latency_ms: 40 } },
    { type: 'trace-update', body: { id: 't1', output: 'pass', status: 'ok', ended_at: '2026-12-09T12:00:05.000Z' } },
  ]);
  assert.deepEqual(res.body, { accepted: 5, errors: [] });

  const { status, body } = await srv.request('GET', '/api/traces/t1');
  assert.equal(status, 200);
  assert.equal(body.trace.status, 'ok');
  assert.equal(body.observations.length, 1);
  const [root] = body.observations;
  assert.equal(root.id, 'o1');
  assert.equal(root.tokens_out, 7);
  assert.equal(root.children[0].id, 'o2');
});

test('sending the same batch twice stores it once (safe retries)', async () => {
  const { token } = await srv.createExperiment();
  const events = [traceCreate('t-dup'), obsCreate('o-dup', 't-dup')];
  await ingest(token, events);
  const second = await ingest(token, events);
  assert.equal(second.body.errors.length, 0);
  const { body } = await srv.request('GET', '/api/traces/t-dup');
  assert.equal(body.observations.length, 1);
});

test('text over 20 KB is cut and flagged', async () => {
  const { token } = await srv.createExperiment();
  await ingest(token, [traceCreate('t-big', { input: 'x'.repeat(MAX_TEXT_BYTES + 5000) })]);
  const { body } = await srv.request('GET', '/api/traces/t-big');
  assert.equal(body.trace.truncated, 1);
  assert.ok(body.trace.input.endsWith('…[truncated]'));
  assert.ok(body.trace.input.length < MAX_TEXT_BYTES + 50);
});

test('text at exactly 20 KB is kept whole', async () => {
  const { token } = await srv.createExperiment();
  await ingest(token, [traceCreate('t-edge', { input: 'x'.repeat(MAX_TEXT_BYTES) })]);
  const { body } = await srv.request('GET', '/api/traces/t-edge');
  assert.equal(body.trace.truncated, 0);
  assert.equal(body.trace.input.length, MAX_TEXT_BYTES);
});

test('a token cannot touch another experiment\'s traces', async () => {
  const a = await srv.createExperiment();
  const b = await srv.createExperiment();
  await ingest(a.token, [traceCreate('t-owned-by-a'), obsCreate('o-owned-by-a', 't-owned-by-a')]);

  const res = await ingest(b.token, [
    { type: 'trace-update', body: { id: 't-owned-by-a', output: 'hijacked' } },
    obsCreate('o-intruder', 't-owned-by-a'),
    { type: 'observation-update', body: { id: 'o-owned-by-a', output: 'hijacked' } },
    traceCreate('t-owned-by-a'),
  ]);
  assert.equal(res.body.accepted, 0);
  assert.equal(res.body.errors.length, 4);

  const { body } = await srv.request('GET', '/api/traces/t-owned-by-a');
  assert.equal(body.trace.output, null);
  assert.equal(body.observations.length, 1);
  assert.equal(body.observations[0].output, null);
});

test('a parent must already exist in the same trace', async () => {
  const { token } = await srv.createExperiment();
  const res = await ingest(token, [traceCreate('t-p'), obsCreate('o-child', 't-p', { parent_id: 'nope' })]);
  assert.equal(res.body.accepted, 1);
  assert.equal(res.body.errors[0].error, 'parent observation not found in this trace');
});

test('bad events are reported by index and do not cancel the batch', async () => {
  const { token } = await srv.createExperiment();
  const res = await ingest(token, [
    traceCreate('t-mixed'),
    { type: 'nonsense', body: {} },
    obsCreate('o-badtype', 't-mixed', { type: 'llm' }),
    obsCreate('o-extra', 't-mixed', { secret_field: 1 }),
    obsCreate('o-good', 't-mixed'),
  ]);
  assert.equal(res.body.accepted, 2);
  assert.deepEqual(res.body.errors.map((e) => e.index), [1, 2, 3]);
});

test('batch shape and size are checked', async () => {
  const { token } = await srv.createExperiment();
  assert.equal((await srv.request('POST', '/api/ingest', { token, body: {} })).status, 400);
  assert.equal((await ingest(token, [])).status, 400);
  const tooMany = Array.from({ length: MAX_EVENTS + 1 }, (_, i) => traceCreate(`t-many-${i}`));
  assert.equal((await ingest(token, tooMany)).status, 413);
});

// Regression: a server started before new routes existed answered the new page with a
// bare "not found", which did not say which request failed or why.
test('an unknown API route names the request and suggests a restart', async () => {
  const res = await srv.request('GET', '/api/no-such-route?x=1');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'no API route for GET /api/no-such-route?x=1 (if the page is newer than the server, restart the server)');
});

test('an unknown trace is a 404', async () => {
  assert.equal((await srv.request('GET', '/api/traces/does-not-exist')).status, 404);
});
