// Builds the Express app. Kept separate from index.js so tests can create an app
// with an in-memory database, a test secret and a fake clock.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ping, createExperiment, getTrace, getObservations, getScores, listDatasets, getDataset,
  datasetExists, setupExists, listSetups, listExperiments, getExperimentRow, getExperimentTraces, getExperimentSummary, getExperimentRuns,
  listPrompts, getExperimentPrompt } from './db.js';
import { llmHandler } from './llmRoute.js';
import { buildSandboxScript, SANDBOX_CSP } from './sandboxScript.js';
import { createIngestToken } from './tokens.js';
import { ingestBatch, MAX_EVENTS } from './ingest.js';
import { buildTree } from './tree.js';
import { compareExperiments } from './compare.js';
import { dailyCap } from './middleware/dailyCap.js';
import { requireIngestToken } from './middleware/ingestAuth.js';

const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

// Body of POST /api/experiments: { dataset_id?, setup_id?, note? }.
// dataset_id and setup_id come together (a real run) or not at all (e.g. the demo trace).
// The model is not accepted from the client: the server records the one it calls.
function validateExperimentBody(db) {
  return (req, res, next) => {
    const body = req.body ?? {};
    const bad = (error) => res.status(400).json({ error });
    if (typeof body !== 'object' || Array.isArray(body)) return bad('body must be an object');
    for (const key of Object.keys(body)) {
      if (!['note', 'dataset_id', 'setup_id'].includes(key)) return bad(`unknown field ${key}`);
    }
    if (body.note != null && (typeof body.note !== 'string' || body.note.length > 500)) {
      return bad('note must be a string of at most 500 characters');
    }
    if ((body.dataset_id == null) !== (body.setup_id == null)) return bad('give both dataset_id and setup_id, or neither');
    if (body.dataset_id != null && (!Number.isInteger(body.dataset_id) || !datasetExists(db, body.dataset_id))) {
      return bad('unknown dataset_id');
    }
    if (body.setup_id != null && (!Number.isInteger(body.setup_id) || !setupExists(db, body.setup_id))) {
      return bad('unknown setup_id');
    }
    next();
  };
}

const parseId = (raw) => (/^\d+$/.test(raw) ? Number(raw) : NaN);

export function createApp({
  db, ingestSecret, experimentsDailyCap, llm = null, llmDailyCap = 20, now = () => Date.now(),
}) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => {
    try {
      // The model new runs use (its name only, never the key), or null when model calls are off.
      res.json({ ok: ping(db), model: llm?.model ?? null });
    } catch {
      res.status(503).json({ ok: false, error: 'database unavailable' });
    }
  });

  // Validation runs before the cap, so a malformed request does not use up the day's quota.
  app.post(
    '/api/experiments',
    validateExperimentBody(db),
    dailyCap({ db, name: 'experiments', limit: experimentsDailyCap, now }),
    (req, res) => {
      const { note = null, dataset_id = null, setup_id = null } = req.body ?? {};
      const model = dataset_id == null ? null : llm?.model ?? null;
      const id = createExperiment(db, { dataset_id, setup_id, model, note, started_at: new Date(now()).toISOString() });
      const { token, expiresAt } = createIngestToken(id, ingestSecret, now());
      res.status(201).json({ id, token, expires_at: new Date(expiresAt).toISOString() });
    },
  );

  app.get('/api/experiments', (req, res) => {
    res.json({ experiments: listExperiments(db) });
  });

  app.get('/api/experiments/:id', (req, res) => {
    const experiment = getExperimentRow(db, parseId(req.params.id));
    if (!experiment) return res.status(404).json({ error: 'experiment not found' });
    res.json({
      experiment,
      prompt: getExperimentPrompt(db, experiment.id) ?? null,
      traces: getExperimentTraces(db, experiment.id),
      summary: getExperimentSummary(db, experiment.id),
    });
  });

  // Two experiments on the same dataset, item by item: GET /api/compare?a=ID&b=ID.
  // a is the baseline; "fixed" and "broken" describe b against it. Setups and models may differ.
  app.get('/api/compare', (req, res) => {
    const a = parseId(String(req.query.a ?? ''));
    const b = parseId(String(req.query.b ?? ''));
    if (Number.isNaN(a) || Number.isNaN(b)) return res.status(400).json({ error: 'a and b must be experiment ids' });
    if (a === b) return res.status(400).json({ error: 'pick two different experiments' });
    const rows = listExperiments(db);
    const ea = rows.find((e) => e.id === a);
    const eb = rows.find((e) => e.id === b);
    if (!ea || !eb) return res.status(404).json({ error: `experiment ${!ea ? a : b} not found` });
    if (ea.dataset_id !== eb.dataset_id) {
      return res.status(400).json({ error: 'experiments ran on different datasets, so their items cannot be paired' });
    }
    const result = compareExperiments(
      { experiment: ea, runs: getExperimentRuns(db, a) },
      { experiment: eb, runs: getExperimentRuns(db, b) },
    );
    res.json({ a: ea, b: eb, ...result });
  });

  // The same token as ingest: model calls are tied to a capped, server-created experiment.
  app.post('/api/llm', requireIngestToken({ db, secret: ingestSecret, now }), llmHandler({ db, llm, dailyCap: llmDailyCap, now }));

  app.get('/api/prompts', (req, res) => {
    res.json({ prompts: listPrompts(db) });
  });

  app.get('/api/setups', (req, res) => {
    res.json({ setups: listSetups(db) });
  });

  app.post('/api/ingest', requireIngestToken({ db, secret: ingestSecret, now }), (req, res) => {
    const events = req.body?.events;
    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({ error: 'body must be { "events": [...] } with at least one event' });
    }
    if (events.length > MAX_EVENTS) {
      return res.status(413).json({ error: `too many events: at most ${MAX_EVENTS} per batch` });
    }
    res.json(ingestBatch(db, req.experimentId, events));
  });

  app.get('/api/datasets', (req, res) => {
    res.json({ datasets: listDatasets(db) });
  });

  app.get('/api/datasets/:id', (req, res) => {
    const id = Number(req.params.id);
    const dataset = Number.isInteger(id) ? getDataset(db, id) : undefined;
    if (!dataset) return res.status(404).json({ error: 'dataset not found' });
    res.json(dataset);
  });

  app.get('/api/traces/:id', (req, res) => {
    const trace = getTrace(db, req.params.id);
    if (!trace) return res.status(404).json({ error: 'trace not found' });
    res.json({ trace, observations: buildTree(getObservations(db, trace.id)), scores: getScores(db, trace.id) });
  });

  // Unknown /api paths get a JSON 404 instead of the React page. The message names the
  // request: a common cause is a page built from newer code than the running server.
  app.use('/api', (req, res) => res.status(404).json({
    error: `no API route for ${req.method} ${req.originalUrl} (if the page is newer than the server, restart the server)`,
  }));

  // The sandbox Worker script, with a CSP that blocks all network access from inside it.
  app.get('/sandbox-worker.js', (req, res) => {
    res.set({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Security-Policy': SANDBOX_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.send(buildSandboxScript());
  });

  // Serve the built React files; any other GET falls back to index.html
  // so the single-page app can handle its own routes.
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(distDir, 'index.html'), (err) => err && next());
  });

  // Bad JSON and oversized bodies get a clear JSON error, not an HTML stack trace.
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'request body is not valid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'request body too large' });
    console.error(err.message);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
