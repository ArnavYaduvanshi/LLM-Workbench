// Saved experiments: export, import into a fresh database, the committed seed file itself,
// and the dashboard numbers built from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.js';
import { createApi, createPacer } from '../client/src/runner/api.js';
import { runExperiment } from '../client/src/runner/runExperiment.js';
import { createTracer } from '../client/src/tracing/client.js';
import { LlmError } from '../server/llm/gemini.js';
import { DATASET_FILES, importDatasets } from '../server/datasets.js';
import { importSetups } from '../server/setups.js';
import { openDb, createExperiment, countExperiments, listExperiments, getExperimentSummary } from '../server/db.js';
import { exportSeed, importSeed, insertSeed, checkSeedShape, SEED_FILE } from '../server/seed.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';

const dataset = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8'));
const byId = (id) => dataset.items.find((i) => i.id === id);
const fileBlocks = (files) => Object.entries(files).map(([p, s]) => `File: ${p}\n\`\`\`js\n${s}\`\`\``).join('\n\n');

// A model that solves items 1 and 3 and answers item 2 in a bad format, so the seed holds
// passes and a failure category.
const llm = {
  model: 'fake-model',
  async complete({ messages, beforeAttempt }) {
    beforeAttempt();
    const task = messages[0].text;
    const text = task.startsWith(byId(1).input) ? fileBlocks(byId(1).reference_solution)
      : task.startsWith(byId(2).input) ? 'no code'
      : byId(3).reference_solution;
    return { text, tokensIn: 10, tokensOut: 5, model: 'fake-model' };
  },
};

async function recordedExperiment(model = llm) {
  const srv = await startServer({ seed: true, seedItems: [1, 2, 3], llm: model });
  const api = createApi({ baseUrl: srv.baseUrl });
  const setup = (await api.listSetups()).find((s) => s.kind === 'single_shot');
  const result = await runExperiment({
    api, datasetId: 1, setup, repeats: 1, runCode: runInNodeSandbox, pacer: createPacer(0),
    makeTracer: (opts) => createTracer({ ...opts, flushIntervalMs: 20, onError: () => {} }),
  });
  return { srv, id: result.experimentId };
}

function freshDb() {
  const db = openDb(':memory:');
  importDatasets(db);
  importSetups(db);
  return db;
}

function writeTemp(data) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llmwb-seed-')), 'experiments.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

test('export then import into an empty database gives back the same rows, categories included', async () => {
  const { srv, id } = await recordedExperiment();
  try {
    const seed = exportSeed(srv.db, [id]);
    assert.equal(checkSeedShape(seed), null);
    const [saved] = seed.experiments;
    assert.equal(saved.traces.length, 3);
    assert.deepEqual(saved.scores.map((s) => s.category).sort(), ['bad_format', null, null].sort());

    const db = freshDb();
    assert.equal(importSeed(db, writeTemp(seed)), 1);
    assert.deepEqual(exportSeed(db, [id]), seed);
    // Experiments created after the import get new ids, never a seeded one.
    assert.ok(createExperiment(db, { started_at: new Date().toISOString() }) > id);
  } finally {
    await srv.close();
  }
});

test('the import is idempotent and never mixes with existing experiments', async () => {
  const { srv, id } = await recordedExperiment();
  try {
    const seed = exportSeed(srv.db, [id]);
    const file = writeTemp(seed);
    const db = freshDb();
    assert.equal(importSeed(db, file), 1);
    assert.equal(importSeed(db, file), 0); // the database has experiments now: skipped
    // Even a forced second insert changes nothing, because every row keeps its id.
    insertSeed(db, seed);
    assert.deepEqual(exportSeed(db, [id]), seed);
    assert.equal(countExperiments(db), 1);

    // A database with its own experiments is left alone.
    const live = freshDb();
    createExperiment(live, { started_at: new Date().toISOString() });
    assert.equal(importSeed(live, file), 0);
    assert.equal(countExperiments(live), 1);
  } finally {
    await srv.close();
  }
});

test('export refuses unknown and unfinished experiments; a malformed seed fails loudly', () => {
  const db = freshDb();
  assert.throws(() => exportSeed(db, [42]), /experiment 42 does not exist/);
  const id = createExperiment(db, { started_at: new Date().toISOString() });
  assert.throws(() => exportSeed(db, [id]), /still running/);
  assert.throws(() => importSeed(freshDb(), writeTemp({ version: 1, experiments: [{ experiment: {} }] })), /integer id/);
});

test('dashboard numbers: pass rate, turns, tokens, by task type and category, the same after a seed import', async () => {
  const { srv, id } = await recordedExperiment();
  try {
    const db = freshDb();
    importSeed(db, writeTemp(exportSeed(srv.db, [id])));
    for (const source of [srv.db, db]) {
      const row = listExperiments(source).find((e) => e.id === id);
      // 3 runs of 15 tokens each (10 in + 5 out); items 1 and 3 pass, item 2 is bad_format.
      assert.deepEqual(
        [row.scored_count, row.passed_count, row.avg_turns, row.tokens_per_run, row.tokens_per_solved],
        [3, 2, 1, 15, 22.5],
      );
      assert.ok(row.avg_model_ms >= 0);
      assert.deepEqual(getExperimentSummary(source, id), {
        by_type: [
          { type: 'code_writing', runs: 1, passed: 1 },
          { type: 'bug_fixing', runs: 1, passed: 0 },
          { type: 'extraction', runs: 1, passed: 1 },
        ],
        categories: [{ category: 'bad_format', runs: 1 }],
      });
    }
  } finally {
    await srv.close();
  }
});

test('an API error is reported apart: not in the pass rate, the averages or model time', async () => {
  // Item 2's call fails after 150 ms, like a provider outage.
  const failing = {
    model: 'fake-model',
    async complete(args) {
      if (args.messages[0].text.startsWith(byId(2).input)) {
        await new Promise((r) => setTimeout(r, 150));
        throw new LlmError('model call failed: HTTP 503', { status: 502, kind: 'provider' });
      }
      return llm.complete(args);
    },
  };
  const { srv, id } = await recordedExperiment(failing);
  try {
    const row = listExperiments(srv.db).find((e) => e.id === id);
    assert.deepEqual(
      [row.scored_count, row.api_error_count, row.passed_count, row.avg_turns, row.tokens_per_run, row.tokens_per_solved],
      [2, 1, 2, 1, 15, 15],
    );
    const summary = getExperimentSummary(srv.db, id);
    assert.deepEqual(summary.by_type.map((t) => t.type), ['code_writing', 'extraction']);
    assert.deepEqual(summary.categories, [{ category: 'api_error', runs: 1 }]);
    // The failed call took ~150 ms, but it has no successful time, so it adds no model time.
    const failed = (await srv.request('GET', `/api/experiments/${id}`)).body.traces.find((t) => t.dataset_item_id === 2);
    assert.equal(failed.category, 'api_error');
    assert.equal(failed.model_ms, 0);
    assert.ok(row.avg_model_ms < 100, `avg_model_ms ${row.avg_model_ms}`);
  } finally {
    await srv.close();
  }
});

test('the committed seed loads into a fresh database and is complete', { skip: !fs.existsSync(SEED_FILE) }, () => {
  const db = freshDb();
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  assert.equal(checkSeedShape(seed), null);
  assert.equal(importSeed(db, SEED_FILE), seed.experiments.length);
  const itemIds = new Set(dataset.items.map((i) => i.id));
  for (const e of seed.experiments) {
    assert.ok(['finished', 'stopped'].includes(e.experiment.status), `experiment ${e.experiment.id} is ${e.experiment.status}`);
    // Every item ran, and on its current text: an item edited after the run makes the seed stale.
    assert.deepEqual(new Set(e.traces.map((t) => t.dataset_item_id)), itemIds, `experiment ${e.experiment.id} does not cover every item`);
    for (const t of e.traces) {
      assert.ok(itemIds.has(t.dataset_item_id), `trace ${t.id} points to unknown item ${t.dataset_item_id}`);
      assert.equal(t.input, byId(t.dataset_item_id).input, `trace ${t.id} ran on an older text of item ${t.dataset_item_id}`);
      const scores = e.scores.filter((s) => s.trace_id === t.id && s.name === 'pass');
      assert.equal(scores.length, 1, `trace ${t.id} needs exactly one pass score`);
      assert.equal(scores[0].category === null, scores[0].value === 1, `trace ${t.id}: category must be set exactly on a fail`);
    }
  }
});
