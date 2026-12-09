// Imports the committed dataset files into the database on startup.
// The import is an upsert by id, so running it any number of times gives the same rows,
// and editing an item in the file updates it on the next start.
//
// The server never runs dataset code. That starter code fails and reference solutions
// pass is checked by `npm test` (test/dataset.test.js) and on the /sandbox page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertDataset, upsertDatasetItem } from './db.js';
import { MATCH_MODES } from '../client/src/sandbox/evaluators.js';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATASET_FILES = [path.join(rootDir, 'datasets', 'v1.json')];
export const ITEM_TYPES = ['code_writing', 'bug_fixing', 'extraction'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFileMap = (v) => isObject(v) && Object.values(v).every((s) => typeof s === 'string');
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

// Returns an error message, or null if the dataset is well formed.
export function checkDatasetShape(data) {
  if (!isObject(data) || !isPositiveInt(data.id) || typeof data.name !== 'string' || !Array.isArray(data.items)) {
    return 'dataset needs id (positive integer), name and items';
  }
  const seen = new Set();
  for (const item of data.items) {
    const where = `item ${item?.id}`;
    if (!isPositiveInt(item?.id) || seen.has(item.id)) return `${where}: id must be a unique positive integer`;
    seen.add(item.id);
    if (!ITEM_TYPES.includes(item.type)) return `${where}: unknown type ${item.type}`;
    if (typeof item.input !== 'string' || item.input.trim() === '') return `${where}: input is required`;
    if (!isFileMap(item.starter_files)) return `${where}: starter_files must map paths to strings`;
    if (item.type === 'extraction') {
      if (!isObject(item.expected_json)) return `${where}: expected_json must be an object`;
      if (typeof item.reference_solution !== 'string') return `${where}: reference_solution must be JSON text`;
      if (typeof item.starter_files['answer.json'] !== 'string') return `${where}: starter_files needs answer.json`;
      // For extraction, tests are the field rules: exactly one { field, match } per expected key.
      const fields = Object.keys(item.expected_json);
      const rules = item.tests;
      const rulesOk = Array.isArray(rules) && rules.length === fields.length
        && rules.every((r) => fields.includes(r?.field) && MATCH_MODES.includes(r?.match))
        && new Set(rules.map((r) => r.field)).size === fields.length;
      if (!rulesOk) return `${where}: tests must give one { field, match: "text" | "exact" } per expected_json key`;
    } else {
      const testsOk = Array.isArray(item.tests) && item.tests.length > 0
        && item.tests.every((t) => typeof t?.name === 'string' && typeof t?.code === 'string');
      if (!testsOk) return `${where}: tests must be a non-empty list of { name, code }`;
      if (!isFileMap(item.reference_solution)) return `${where}: reference_solution must map paths to strings`;
    }
  }
  return null;
}

export function importDatasets(db, files = DATASET_FILES) {
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const error = checkDatasetShape(data);
    if (error) throw new Error(`${path.basename(file)}: ${error}`);
    db.transaction(() => {
      upsertDataset(db, { id: data.id, name: data.name });
      for (const item of data.items) upsertDatasetItem(db, { ...item, dataset_id: data.id });
    })();
  }
}
