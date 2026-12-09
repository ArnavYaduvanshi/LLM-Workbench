// Starts a real app on a random port with an in-memory database and a controllable clock.
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { importDatasets } from '../server/datasets.js';
import { importSetups } from '../server/setups.js';

export const SECRET = 'test-secret-that-is-at-least-32-characters-long';

// seed: load the committed dataset, prompts and setups. llm: a fake model client.
export async function startServer({ experimentsDailyCap = 100, llmDailyCap = 100, llm = null, seed = false } = {}) {
  const clock = { now: Date.parse('2026-12-09T12:00:00Z') };
  const db = openDb(':memory:');
  if (seed) {
    importDatasets(db);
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
