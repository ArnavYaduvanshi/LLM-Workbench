// Saved experiments, committed as seed/experiments.json so a fresh database (for example after
// Render wipes its disk) still has results to show. Datasets and setups have their own files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countExperiments, exportExperimentRows, insertSeedRow } from './db.js';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SEED_FILE = path.join(rootDir, 'seed', 'experiments.json');
export const SEED_VERSION = 1;

// Builds the seed object for the given experiment ids. Throws on an unknown or unfinished one.
export function exportSeed(db, ids) {
  const experiments = ids.map((id) => {
    const rows = exportExperimentRows(db, id);
    if (!rows) throw new Error(`experiment ${id} does not exist`);
    if (rows.experiment.status === 'running') throw new Error(`experiment ${id} is still running`);
    return rows;
  });
  return { version: SEED_VERSION, experiments };
}

// Returns an error message, or null if the seed has the expected shape.
export function checkSeedShape(data) {
  if (!data || data.version !== SEED_VERSION || !Array.isArray(data.experiments)) {
    return `seed needs version ${SEED_VERSION} and an experiments list`;
  }
  for (const e of data.experiments) {
    if (!Number.isInteger(e?.experiment?.id)) return 'each experiment needs an integer id';
    for (const key of ['traces', 'observations', 'scores']) {
      if (!Array.isArray(e[key])) return `experiment ${e.experiment.id}: ${key} must be a list`;
    }
  }
  return null;
}

// Imports the seed only into a database with no experiments, so it never mixes with live runs.
// Every insert keeps its original id and skips ids that exist, so a repeat import is harmless.
// Returns the number of experiments imported.
export function importSeed(db, file = SEED_FILE) {
  if (!fs.existsSync(file) || countExperiments(db) > 0) return 0;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const error = checkSeedShape(data);
  if (error) throw new Error(`${path.basename(file)}: ${error}`);
  return insertSeed(db, data);
}

export function insertSeed(db, data) {
  db.transaction(() => {
    for (const e of data.experiments) {
      insertSeedRow(db, 'experiments', e.experiment);
      for (const t of e.traces) insertSeedRow(db, 'traces', t);
      for (const o of e.observations) insertSeedRow(db, 'observations', o);
      for (const s of e.scores) insertSeedRow(db, 'scores', s);
    }
  })();
  return data.experiments.length;
}
