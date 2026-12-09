// The tracing client must batch, retry with backoff, cap its queue, and never throw.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTracer } from '../client/src/tracing/client.js';

// A fake fetch that answers with the given statuses in turn (the last one repeats).
function fakeFetch(statuses = [200]) {
  const calls = [];
  const fn = async (url, init) => {
    const status = statuses[Math.min(calls.length, statuses.length - 1)];
    calls.push(JSON.parse(init.body).events);
    if (status === 'network') throw new Error('network down');
    return { ok: status < 300, status, json: async () => ({ accepted: 0, errors: [] }) };
  };
  return { fn, calls };
}

function makeTracer(options = {}) {
  const delays = [];
  const errors = [];
  const tracer = createTracer({
    token: 't',
    sleep: async (ms) => delays.push(ms), // no real waiting in tests
    onError: (message) => errors.push(message),
    ...options,
  });
  return { tracer, delays, errors };
}

test('flushes when a batch is full and keeps events in order', async () => {
  const f = fakeFetch();
  const { tracer } = makeTracer({ fetch: f.fn, batchSize: 3 });
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  names.forEach((name) => tracer.startTrace({ name }));
  await tracer.shutdown();
  assert.deepEqual(f.calls.map((batch) => batch.length), [3, 3, 1]);
  assert.deepEqual(f.calls.flat().map((e) => e.body.name), names);
  assert.equal(tracer.stats().sent, 7);
});

test('flushes on the timer when the batch is not full', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const f = fakeFetch();
    const { tracer } = makeTracer({ fetch: f.fn, flushIntervalMs: 2000 });
    tracer.startTrace({ name: 'lonely' });
    mock.timers.tick(1999);
    assert.equal(f.calls.length, 0);
    mock.timers.tick(1);
    assert.equal(f.calls.length, 1);
    await tracer.shutdown();
  } finally {
    mock.timers.reset();
  }
});

test('retries 503 and 429 with exponential backoff, then succeeds', async () => {
  const f = fakeFetch([503, 429, 200]);
  const { tracer, delays } = makeTracer({ fetch: f.fn });
  tracer.startTrace({ name: 'x' });
  await tracer.flush();
  assert.equal(f.calls.length, 3);
  assert.deepEqual(delays, [1000, 2000]);
  assert.deepEqual(tracer.stats(), { sent: 1, rejected: 0, dropped: 0, pending: 0 });
});

test('gives up after maxRetries on network errors, drops the batch, and does not throw', async () => {
  const f = fakeFetch(['network']);
  const { tracer, delays, errors } = makeTracer({ fetch: f.fn, maxRetries: 2 });
  tracer.startTrace({ name: 'x' });
  await tracer.flush();
  assert.equal(f.calls.length, 3);
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(tracer.stats().dropped, 1);
  assert.match(errors[0], /dropped a batch of 1 event\(s\) after 3 attempt\(s\): network down/);
});

test('does not retry a 400 or 401', async () => {
  for (const status of [400, 401]) {
    const f = fakeFetch([status]);
    const { tracer, delays } = makeTracer({ fetch: f.fn });
    tracer.startTrace({ name: 'x' });
    await tracer.flush();
    assert.equal(f.calls.length, 1, `status ${status}`);
    assert.deepEqual(delays, []);
    assert.equal(tracer.stats().dropped, 1);
  }
});

test('caps the queue and counts what it drops', () => {
  const f = fakeFetch();
  const { tracer } = makeTracer({ fetch: f.fn, maxQueue: 5, batchSize: 100 });
  for (let i = 0; i < 8; i++) tracer.startTrace({ name: `t${i}` });
  assert.deepEqual(tracer.stats(), { sent: 0, rejected: 0, dropped: 3, pending: 5 });
  tracer.shutdown();
});

test('never throws into the caller, even with bad input and a broken error handler', async () => {
  const circular = {};
  circular.self = circular;
  const { tracer } = makeTracer({
    fetch: null, // calling fetch itself blows up
    maxRetries: 0,
    onError: () => {
      throw new Error('handler broke');
    },
  });
  assert.doesNotThrow(() => tracer.startTrace({ name: 'x', input: circular }).end({ output: circular }));
  await tracer.shutdown();
  assert.equal(tracer.stats().dropped, 2);
});

test('observe records the result, and records then rethrows an error', async () => {
  const f = fakeFetch();
  const { tracer } = makeTracer({ fetch: f.fn });
  const value = await tracer.observe({ traceId: 't', type: 'tool', name: 'ok' }, async (obs) => {
    obs.set({ tokensIn: 3 });
    return 42;
  });
  assert.equal(value, 42);
  await assert.rejects(
    tracer.observe({ traceId: 't', type: 'tool', name: 'bad' }, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  await tracer.shutdown();
  const updates = f.calls.flat().filter((e) => e.type === 'observation-update').map((e) => e.body);
  assert.equal(updates[0].output, '42');
  assert.equal(updates[0].tokens_in, 3);
  assert.equal(updates[0].status, 'ok');
  assert.equal(updates[1].status, 'error');
  assert.equal(updates[1].output, 'boom');
});
