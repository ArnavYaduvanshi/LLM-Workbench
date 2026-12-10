// Setup B end to end with a scripted fake model that answers differently per attempt.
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

const items = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8')).items;
const byId = (id) => items.find((i) => i.id === id);
const fileBlocks = (files) => Object.entries(files).map(([p, s]) => `File: ${p}\n\`\`\`js\n${s}\`\`\``).join('\n\n');

// answers[itemId] = list of replies by attempt (1-based); the attempt number is read from
// the conversation length the server sends (1 message, then 3, then 5).
function scriptedLlm(answers, { failAttempt } = {}) {
  const calls = [];
  return {
    model: 'fake-model',
    calls,
    async complete({ messages, beforeAttempt }) {
      if (!beforeAttempt()) throw new LlmError('daily model call limit reached', { status: 429, kind: 'cap' });
      const attempt = (messages.length + 1) / 2;
      const itemId = items.find((i) => messages[0].text.startsWith(i.input))?.id;
      calls.push({ itemId, attempt, messages });
      if (failAttempt && failAttempt(itemId, attempt)) throw new LlmError('model call failed: HTTP 500', { status: 502, kind: 'provider' });
      const list = answers[itemId];
      return { text: list[Math.min(attempt, list.length) - 1], tokensIn: 10, tokensOut: 5, model: 'fake-model' };
    },
  };
}

const right = {
  1: fileBlocks(byId(1).reference_solution),
  2: fileBlocks(byId(2).reference_solution),
  3: byId(3).reference_solution,
};
const wrong = {
  1: fileBlocks(byId(1).starter_files), // the stub returns []
  2: fileBlocks({ 'timetable.js': byId(2).reference_solution['timetable.js'] }), // midnight bug still there
  3: JSON.stringify({ ...byId(3).expected_json, room: 'Orchid' }),
};

async function runB(llm, repeats = 1) {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm });
  const api = createApi({ baseUrl: srv.baseUrl });
  const setup = (await api.listSetups()).find((s) => s.kind === 'retry_loop');
  const result = await runExperiment({
    api, datasetId: 1, setup, repeats, runCode: runInNodeSandbox, pacer: createPacer(0),
    makeTracer: (opts) => createTracer({ ...opts, flushIntervalMs: 50, onError: () => {} }),
  });
  const experiment = (await srv.request('GET', `/api/experiments/${result.experimentId}`)).body;
  return { srv, result, experiment };
}

test('wrong then right: the retry shows as a second attempt with its own evaluator, and the item passes', async () => {
  const llm = scriptedLlm({ 1: [wrong[1], right[1]], 2: [wrong[2], right[2]], 3: [wrong[3], right[3]] });
  const { srv, result, experiment } = await runB(llm);
  try {
    assert.deepEqual(result.runs.map((r) => [r.itemId, r.passed, r.attempts]), [[1, true, 2], [2, true, 2], [3, true, 2]]);
    assert.ok(experiment.traces.every((t) => t.score === 1 && t.generations === 2));

    const trace = (await srv.request('GET', `/api/traces/${experiment.traces[1].id}`)).body;
    assert.deepEqual(trace.observations.map((o) => o.name), ['attempt 1', 'attempt 2']);
    const [first, second] = trace.observations;
    assert.deepEqual(first.children.map((c) => c.type), ['evaluator']);
    assert.deepEqual(second.children.map((c) => c.type), ['evaluator']);
    assert.equal(JSON.parse(first.children[0].output).passed, false);
    assert.equal(JSON.parse(second.children[0].output).passed, true);
    // The score points at the evaluator of the attempt that decided the result.
    assert.equal(trace.scores[0].observation_id, second.children[0].id);
    // Attempt 2's recorded prompt contains the previous answer and the feedback.
    assert.match(second.input, /Your answer did not pass[\s\S]*tests failed/);
  } finally {
    await srv.close();
  }
});

test('the second request carries the previous answer and feedback, in order', async () => {
  const llm = scriptedLlm({ 1: [right[1]], 2: [right[2]], 3: [wrong[3], right[3]] });
  const { srv } = await runB(llm);
  try {
    const retry = llm.calls.find((c) => c.itemId === 3 && c.attempt === 2);
    assert.deepEqual(retry.messages.map((m) => m.role), ['user', 'assistant', 'user']);
    assert.equal(retry.messages[1].text, wrong[3]);
    assert.match(retry.messages[2].text, /These fields are wrong: room\./);
    assert.ok(!retry.messages[2].text.includes('Juniper'), 'the answer key leaked into feedback');
  } finally {
    await srv.close();
  }
});

test('stops after the first pass: an item right on attempt 1 makes one call', async () => {
  const llm = scriptedLlm({ 1: [right[1]], 2: [right[2]], 3: [right[3]] });
  const { srv, experiment } = await runB(llm);
  try {
    assert.equal(llm.calls.length, 3);
    assert.ok(experiment.traces.every((t) => t.generations === 1 && t.score === 1));
  } finally {
    await srv.close();
  }
});

test('never right: exactly max_attempts tries, and the last failure category is kept', async () => {
  const llm = scriptedLlm({ 1: [wrong[1], wrong[1], 'no code here'], 2: [right[2]], 3: [right[3]] });
  const { srv, result, experiment } = await runB(llm);
  try {
    const item1 = experiment.traces.find((t) => t.dataset_item_id === 1);
    assert.equal(item1.generations, 3);
    assert.equal(item1.score, 0);
    assert.equal(item1.category, 'bad_format'); // the last attempt's category, not the first's
    assert.equal(result.runs[0].attempts, 3);
    assert.equal(llm.calls.filter((c) => c.itemId === 1).length, 3);
  } finally {
    await srv.close();
  }
});

test('a model error on a retry ends the item as api_error, without more attempts', async () => {
  const llm = scriptedLlm({ 1: [wrong[1], right[1]], 2: [right[2]], 3: [right[3]] }, { failAttempt: (id, attempt) => id === 1 && attempt === 2 });
  const { srv, experiment } = await runB(llm);
  try {
    const item1 = experiment.traces.find((t) => t.dataset_item_id === 1);
    assert.equal(item1.category, 'api_error');
    assert.equal(item1.generations, 2);
    assert.equal(llm.calls.filter((c) => c.itemId === 1).length, 2);
    assert.ok(experiment.traces.filter((t) => t.dataset_item_id !== 1).every((t) => t.score === 1));
  } finally {
    await srv.close();
  }
});

test('the rate-limit wait between attempts is outside every observation', async () => {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: scriptedLlm({ 1: [wrong[1], right[1]], 2: [right[2]], 3: [right[3]] }) });
  try {
    const api = createApi({ baseUrl: srv.baseUrl });
    const setup = (await api.listSetups()).find((s) => s.kind === 'retry_loop');
    const result = await runExperiment({
      api, datasetId: 1, setup, repeats: 1, runCode: runInNodeSandbox, pacer: createPacer(400),
      makeTracer: (opts) => createTracer({ ...opts, flushIntervalMs: 50, onError: () => {} }),
    });
    const { traces } = (await srv.request('GET', `/api/experiments/${result.experimentId}`)).body;
    const trace = (await srv.request('GET', `/api/traces/${traces[0].id}`)).body;
    for (const generation of trace.observations) {
      assert.ok(generation.latency_ms < 300, `${generation.name} latency includes the wait`);
    }
    // The experiment table splits the time: the one wait between attempts is wait time, not model time.
    // The pacer spaces call starts 400 ms apart, so the wait is 400 ms minus attempt 1's own work.
    const [retried, ...firstTry] = traces;
    const span = (o) => Date.parse(o.ended_at) - Date.parse(o.started_at);
    const attempt1Work = span(trace.observations[0]) + span(trace.observations[0].children[0]);
    assert.ok(Math.abs(retried.wait_ms + attempt1Work - 400) < 60, `wait_ms ${retried.wait_ms}, attempt 1 took ${attempt1Work} ms`);
    assert.ok(retried.model_ms < 300, `model_ms ${retried.model_ms}`);
    assert.ok(retried.test_ms >= 0);
    // An item that passed first time had no wait inside its trace (the wait is before it opens).
    for (const t of firstTry) assert.ok(t.wait_ms < 100, `wait_ms ${t.wait_ms} on a first-try pass`);
  } finally {
    await srv.close();
  }
});
