// Builds the Express app. Kept separate from index.js so tests can create an app
// with an in-memory database, a test secret and a fake clock.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ping, createExperiment, getTrace, getObservations, listDatasets, getDataset } from './db.js';
import { buildSandboxScript, SANDBOX_CSP } from './sandboxScript.js';
import { createIngestToken } from './tokens.js';
import { ingestBatch, MAX_EVENTS } from './ingest.js';
import { buildTree } from './tree.js';
import { dailyCap } from './middleware/dailyCap.js';
import { requireIngestToken } from './middleware/ingestAuth.js';

const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

// Body of POST /api/experiments: { note?, model? }. More fields arrive with datasets and setups.
function validateExperimentBody(req, res, next) {
  const body = req.body ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'body must be an object' });
  for (const key of Object.keys(body)) {
    if (!['note', 'model'].includes(key)) return res.status(400).json({ error: `unknown field ${key}` });
  }
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > 500)) {
    return res.status(400).json({ error: 'note must be a string of at most 500 characters' });
  }
  if (body.model != null && (typeof body.model !== 'string' || body.model.length > 100)) {
    return res.status(400).json({ error: 'model must be a string of at most 100 characters' });
  }
  next();
}

export function createApp({ db, ingestSecret, experimentsDailyCap, now = () => Date.now() }) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => {
    try {
      res.json({ ok: ping(db) });
    } catch {
      res.status(503).json({ ok: false, error: 'database unavailable' });
    }
  });

  // Validation runs before the cap, so a malformed request does not use up the day's quota.
  app.post(
    '/api/experiments',
    validateExperimentBody,
    dailyCap({ db, name: 'experiments', limit: experimentsDailyCap, now }),
    (req, res) => {
      const { note = null, model = null } = req.body ?? {};
      const id = createExperiment(db, { note, model, started_at: new Date(now()).toISOString() });
      const { token, expiresAt } = createIngestToken(id, ingestSecret, now());
      res.status(201).json({ id, token, expires_at: new Date(expiresAt).toISOString() });
    },
  );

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
    res.json({ trace, observations: buildTree(getObservations(db, trace.id)) });
  });

  // Unknown /api paths get a JSON 404 instead of the React page.
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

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
