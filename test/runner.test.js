// End to end with a fake model: the runner uses the real API, the real tracing client
// and the sandbox harness, and every item run must end with exactly one stored score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer } from './helpers.js';
import { createApi, createPacer } from '../client/src/runner/api.js';
import { runExperiment } from '../client/src/runner/runExperiment.js';
import { createTracer } from '../client/src/tracing/client.js';
import { LlmError } from '../server/llm/gemini.js';
import { DATASET_FILES } from '../server/datasets.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';

const dataset = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8'));
const reference = (id) => dataset.items.find((i) => i.id === id).reference_solution;
const asFileBlocks = (files) => Object.entries(files).map(([p, s]) => `File: ${p}\n\`\`\`js\n${s}\`\`\``).join('\n\n');

// Answers by item id: item 1 correct, item 2 unparseable, item 3 correct but fenced.
function scriptedLlm({ failOnCall, rateLimitCalls = [] } = {}) {
  let n = 0;
  return {
    model: 'fake-model',
    async complete({ messages, beforeAttempt }) {
      if (!beforeAttempt()) throw new LlmError('daily model call limit reached', { status: 429, kind: 'cap' });
      n++;
      if (n === failOnCall) throw new LlmError('model call failed: HTTP 500', { status: 502, kind: 'provider' });
      if (rateLimitCalls.includes(n)) throw new LlmError('model rate limit reached (per-minute or per-day quota); try again later', { status: 429, kind: 'rate_limit' });
      const task = messages[0].text;
      let text;
      if (task.includes('circularRuns')) text = `Here you go.\n\n${asFileBlocks(reference(1))}`;
      else if (task.includes('occurrences')) text = 'I would change addMonths.'; // item 2: no File: block
      else text = '```json\n' + reference(3) + '\n```';
      return { text, tokensIn: 100, tokensOut: 20, model: 'fake-model' };
    },
  };
}

async function run(srv, options = {}) {
  const api = createApi({ baseUrl: srv.baseUrl });
  const setup = (await api.listSetups()).find((s) => s.kind === 'single_shot');
  return runExperiment({
    api, datasetId: 1, setup, repeats: options.repeats ?? 2, onProgress: options.onProgress, sleep: options.sleep,
    runCode: runInNodeSandbox,
    pacer: createPacer(0),
    makeTracer: (opts) => createTracer({ ...opts, flushIntervalMs: 50, onError: () => {} }),
  });
}

test('setup A stores a score with the right category for every item and repeat', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm() });
  try {
    const result = await run(srv);
    assert.equal(result.stoppedBecause, null);
    assert.deepEqual(result.tracing, { sent: result.tracing.sent, rejected: 0, dropped: 0, pending: 0 });

    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.equal(body.experiment.status, 'finished');
    assert.equal(body.traces.length, 6);
    const byItem = (id) => body.traces.filter((t) => t.dataset_item_id === id);
    assert.deepEqual(byItem(1).map((t) => [t.score, t.category]), [[1, null], [1, null]]);
    assert.deepEqual(byItem(2).map((t) => [t.score, t.category]), [[0, 'bad_format'], [0, 'bad_format']]);
    assert.deepEqual(byItem(3).map((t) => [t.score, t.category]), [[1, null], [1, null]]);
    for (const t of body.traces) {
      assert.equal(t.generations, 1);
      assert.equal(t.tokens_in, 100);
    }

    // The trace tree: a generation with the exact prompt, its evaluator nested under it, and the score.
    const trace = (await srv.request('GET', `/api/traces/${byItem(1)[0].id}`)).body;
    assert.deepEqual(trace.observations.map((o) => [o.type, o.name]), [['generation', 'attempt 1']]);
    const [generation] = trace.observations;
    assert.equal(generation.model, 'fake-model');
    assert.match(generation.input, /You are a careful assistant/);
    assert.deepEqual(generation.children.map((o) => o.type), ['evaluator']);
    assert.equal(trace.scores.length, 1);
    assert.equal(trace.scores[0].observation_id, generation.children[0].id);
  } finally {
    await srv.close();
  }
});

test('a failed model call is scored api_error and the run goes on', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm({ failOnCall: 2 }) });
  try {
    const result = await run(srv, { repeats: 1 });
    assert.equal(result.stoppedBecause, null);
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.deepEqual(body.traces.map((t) => t.category), [null, 'api_error', null]);
    assert.equal(body.traces[1].status, 'error');
  } finally {
    await srv.close();
  }
});

test('hitting the daily model limit stops the run, scores the last item, and marks the experiment stopped', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm(), llmDailyCap: 2 });
  try {
    const result = await run(srv, { repeats: 3 });
    assert.match(result.stoppedBecause, /daily model call limit/);
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.equal(body.experiment.status, 'stopped');
    assert.equal(body.traces.length, 3);
    assert.equal(body.traces[2].category, 'api_error');
    assert.ok(body.traces.every((t) => t.score !== null));
  } finally {
    await srv.close();
  }
});

// Regression: the rate-limit wait used to run inside the trace and the generation
// observation, so every latency after the first call included ~13 s of waiting.
test('a rate-limited item waits outside any trace and runs again; the run finishes', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm({ rateLimitCalls: [1, 2] }) });
  try {
    const sleeps = [];
    const events = [];
    const result = await run(srv, {
      repeats: 1,
      sleep: async (ms) => sleeps.push(ms),
      onProgress: (e) => e.type === 'rate_limited' && events.push([e.item.id, e.retry, e.of]),
    });
    assert.equal(result.stoppedBecause, null);
    assert.deepEqual(sleeps, [60_000, 60_000]);
    assert.deepEqual(events, [[1, 1, 3], [1, 2, 3]]);
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.equal(body.experiment.status, 'finished');
    // Item 1: two rate-limited runs (api_error, not counted), then the run that passed.
    const item1 = body.traces.filter((t) => t.dataset_item_id === 1).map((t) => [t.score, t.category]);
    assert.deepEqual(item1, [[0, 'api_error'], [0, 'api_error'], [1, null]]);
  } finally {
    await srv.close();
  }
});

test('a rate limit that does not clear after 3 waits stops the run with kind rate_limit', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm({ rateLimitCalls: [1, 2, 3, 4] }) });
  try {
    const sleeps = [];
    const result = await run(srv, { repeats: 1, sleep: async (ms) => sleeps.push(ms) });
    assert.equal(sleeps.length, 3);
    assert.equal(result.stopKind, 'rate_limit');
    assert.match(result.stoppedBecause, /rate limit/);
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.equal(body.experiment.status, 'stopped');
    assert.equal(body.traces.length, 4); // item 1 tried 4 times, items 2 and 3 never started
  } finally {
    await srv.close();
  }
});

test('a server without a model stops the run at the first call', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: null });
  try {
    const result = await run(srv, { repeats: 1, sleep: async () => {} });
    assert.equal(result.stopKind, 'not_configured');
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.equal(body.experiment.status, 'stopped');
    assert.equal(body.traces.length, 1); // not one api_error per item
  } finally {
    await srv.close();
  }
});

test('the daily cap stops at once: no rate-limit wait', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llmDailyCap: 0, llm: scriptedLlm() });
  try {
    const sleeps = [];
    const result = await run(srv, { repeats: 1, sleep: async (ms) => sleeps.push(ms) });
    assert.deepEqual(sleeps, []);
    assert.equal(result.stopKind, 'cap');
  } finally {
    await srv.close();
  }
});

test('rate-limit waits are not counted as model or trace latency', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm() });
  try {
    const api = createApi({ baseUrl: srv.baseUrl });
    const setup = (await api.listSetups()).find((s) => s.kind === 'single_shot');
    const result = await runExperiment({
      api, datasetId: 1, setup, repeats: 1, runCode: runInNodeSandbox,
      pacer: createPacer(400), // real waiting: about 400 ms before every call after the first
      makeTracer: (opts) => createTracer({ ...opts, flushIntervalMs: 50, onError: () => {} }),
    });
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    for (const t of body.traces.slice(1)) {
      assert.ok(Date.parse(t.ended_at) - Date.parse(t.started_at) < 300, 'trace duration includes the wait');
      const trace = (await srv.request('GET', `/api/traces/${t.id}`)).body;
      assert.ok(trace.observations[0].latency_ms < 300, 'generation latency includes the wait');
    }
  } finally {
    await srv.close();
  }
});

test('provider retries show as child attempts; tokens and model turns are not double counted', async () => {
  const attempts = [
    { outcome: 'http_error', status: 503, at_ms: 0, ms: 40000 },
    { outcome: 'ok', status: 200, at_ms: 41000, ms: 25000 },
  ];
  const base = scriptedLlm();
  const llm = { model: 'fake-model', complete: async (args) => ({ ...(await base.complete(args)), attempts }) };
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm });
  try {
    const result = await run(srv, { repeats: 1 });
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    const first = body.traces[0];
    assert.equal(first.generations, 1);
    assert.equal(first.tokens_in, 100);
    const trace = (await srv.request('GET', `/api/traces/${first.id}`)).body;
    const generation = trace.observations.find((o) => o.type === 'generation');
    assert.equal(generation.latency_ms, 25000); // the successful attempt only
    assert.deepEqual(generation.children.filter((c) => c.type === 'generation').map((c) => [c.name, c.status, c.latency_ms, c.tokens_in]), [
      ['provider attempt 1: http_error (HTTP 503)', 'error', 40000, null],
      ['provider attempt 2: ok (HTTP 200)', 'ok', 25000, null],
    ]);
  } finally {
    await srv.close();
  }
});

test('a timed-out call is scored api_error and its attempt is in the trace', async () => {
  const { LlmError: Err } = await import('../server/llm/gemini.js');
  const llm = {
    model: 'fake-model',
    complete: async ({ beforeAttempt }) => {
      beforeAttempt();
      throw new Err('model call failed: timed out after 180000 ms', { status: 504, kind: 'timeout', attempts: [{ outcome: 'timeout', at_ms: 0, ms: 180000 }] });
    },
  };
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm });
  try {
    const result = await run(srv, { repeats: 1 });
    assert.equal(result.stoppedBecause, null); // a timeout is not a reason to stop the whole run
    const { body } = await srv.request('GET', `/api/experiments/${result.experimentId}`);
    assert.deepEqual(body.traces.map((t) => t.category), ['api_error', 'api_error', 'api_error']);
  } finally {
    await srv.close();
  }
});

test('the pacer spaces calls at least the given interval apart', async () => {
  let clock = 0;
  const waits = [];
  const pacer = createPacer(13000, { now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  await pacer.wait();
  clock += 4000;
  await pacer.wait();
  clock += 20000;
  await pacer.wait();
  assert.deepEqual(waits, [9000]);
});
