// Entry point: reads configuration from the environment and starts the server.
import { openDb } from './db.js';
import { createApp } from './app.js';
import { importDatasets } from './datasets.js';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const ingestSecret = process.env.INGEST_SECRET;
if (!ingestSecret || ingestSecret.length < 32) {
  fail('INGEST_SECRET must be set and at least 32 characters long (see .env.example).');
}

const rawCap = process.env.EXPERIMENTS_DAILY_CAP;
const experimentsDailyCap = rawCap ? Number(rawCap) : 20;
if (!Number.isInteger(experimentsDailyCap) || experimentsDailyCap < 0) {
  fail('EXPERIMENTS_DAILY_CAP must be a whole number of 0 or more.');
}

const db = openDb();
importDatasets(db); // idempotent: safe on every start
const app = createApp({ db, ingestSecret, experimentsDailyCap });
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`LLM Workbench listening on port ${port}`));
