// Entry point: reads configuration from the environment and starts the server.
import { openDb } from './db.js';
import { createApp } from './app.js';
import { importDatasets } from './datasets.js';
import { importSetups } from './setups.js';
import { importSeed } from './seed.js';
import { createGeminiClient } from './llm/gemini.js';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const ingestSecret = process.env.INGEST_SECRET;
if (!ingestSecret || ingestSecret.length < 32) {
  fail('INGEST_SECRET must be set and at least 32 characters long (see .env.example).');
}

function readCap(name, fallback) {
  const raw = process.env[name];
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < 0) fail(`${name} must be a whole number of 0 or more.`);
  return value;
}
const experimentsDailyCap = readCap('EXPERIMENTS_DAILY_CAP', 20);
// Calls to the model per UTC day, retries included. The free tier of the current key allows 20.
const llmDailyCap = readCap('DAILY_CAP', 20);

// Without a key the server still serves the dashboard; /api/llm answers 503.
const { GEMINI_API_KEY, GEMINI_MODEL } = process.env;
if (GEMINI_API_KEY && !GEMINI_MODEL) fail('GEMINI_MODEL must be set when GEMINI_API_KEY is set.');
const llm = GEMINI_API_KEY ? createGeminiClient({ apiKey: GEMINI_API_KEY, model: GEMINI_MODEL }) : null;
if (!llm) console.warn('GEMINI_API_KEY is not set: model calls are disabled.');

const db = openDb();
importDatasets(db); // both imports are idempotent: safe on every start
importSetups(db);
// Saved experiments, only into a database that has none (for example a fresh Render disk).
const seeded = importSeed(db);
if (seeded > 0) console.log(`Imported ${seeded} saved experiment(s) from seed/experiments.json`);
const app = createApp({ db, ingestSecret, experimentsDailyCap, llm, llmDailyCap });
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`LLM Workbench listening on port ${port}`));
