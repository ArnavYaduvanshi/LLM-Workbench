// Writes saved experiments to seed/experiments.json.
// Usage: npm run export-seed -- [--db data/seed-run.db] <experiment id> [more ids]
import fs from 'node:fs';
import { openDb } from '../server/db.js';
import { exportSeed, SEED_FILE } from '../server/seed.js';

const args = process.argv.slice(2);
const dbFlag = args.indexOf('--db');
const dbPath = dbFlag === -1 ? undefined : args.splice(dbFlag, 2)[1];
const ids = args.map(Number);
if (ids.length === 0 || !ids.every(Number.isInteger)) {
  console.error('Usage: npm run export-seed -- [--db <path>] <experiment id> [more ids]');
  process.exit(1);
}

const db = openDb(dbPath);
const seed = exportSeed(db, ids);
fs.writeFileSync(SEED_FILE, JSON.stringify(seed, null, 2) + '\n');
for (const e of seed.experiments) {
  console.log(`experiment ${e.experiment.id}: ${e.traces.length} traces, ${e.observations.length} observations, ${e.scores.length} scores`);
}
console.log(`wrote ${SEED_FILE} (${Math.round(fs.statSync(SEED_FILE).size / 1024)} KB)`);
