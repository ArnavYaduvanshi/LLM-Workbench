// Starts a real app on a random port with an in-memory database and a controllable clock.
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importDatasets, DATASET_FILES } from '../server/datasets.js';
import { importSetups } from '../server/setups.js';

export const SECRET = 'test-secret-that-is-at-least-32-characters-long';

// The committed dataset with only the given item ids, written to a temp file to import.
// Runner tests use it so that their scripted model answers do not change as the dataset grows.
function datasetSubset(itemIds) {
  const data = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8'));
  data.items = data.items.filter((i) => itemIds.includes(i.id));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llmwb-')), 'dataset.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

// seed: load the committed dataset, prompts and setups. seedItems: import only these item ids.
// llm: a fake model client.
export async function startServer({ experimentsDailyCap = 100, llmDailyCap = 100, llm = null, seed = false, seedItems = null } = {}) {
  const clock = { now: Date.parse('2026-12-09T12:00:00Z') };
  const db = openDb(':memory:');
  if (seed) {
    importDatasets(db, seedItems ? [datasetSubset(seedItems)] : undefined);
    importSetups(db);
  }
  const app = createApp({ db, ingestSecret: SECRET, experimentsDailyCap, llm, llmDailyCap, now: () => clock.now });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://localhost:${server.address().port}`;

  const request = async (method, path, { body, token } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(baseUrl + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  return {
    db, clock, baseUrl, request,
    createExperiment: async () => (await request('POST', '/api/experiments', { body: {} })).body,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Event builders for tests.
export const traceCreate = (id, extra = {}) => ({
  type: 'trace-create', body: { id, name: 'test trace', started_at: '2026-12-09T12:00:00.000Z', ...extra },
});
export const obsCreate = (id, traceId, extra = {}) => ({
  type: 'observation-create',
  body: { id, trace_id: traceId, type: 'generation', name: `obs ${id}`, started_at: '2026-12-09T12:00:01.000Z', ...extra },
});
