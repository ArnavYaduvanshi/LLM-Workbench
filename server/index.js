// Express entry point: API routes plus the built React app, as one service.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, ping } from './db.js';

const db = openDb();
const app = express();
const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

app.get('/api/health', (req, res) => {
  try {
    res.json({ ok: ping(db) });
  } catch (err) {
    res.status(503).json({ ok: false, error: 'database unavailable' });
  }
});

// Unknown /api paths get a JSON 404 instead of the React page.
app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

// Serve the built React files; any other GET falls back to index.html
// so the single-page app can handle its own routes.
app.use(express.static(distDir));
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(distDir, 'index.html'), (err) => err && next());
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`LLM Workbench listening on port ${port}`));
