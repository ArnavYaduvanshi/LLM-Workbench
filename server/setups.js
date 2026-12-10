// Imports the committed prompts and setups (seed/setups.json) on startup.
// Like the dataset import, it upserts by id, so it is safe to run on every start.
// A prompt's template holds the task framing only; the output-format rules are added
// by the server from client/src/runner/answerFormat.js, next to the parser.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertPrompt, upsertSetup } from './db.js';

export const SETUPS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'setups.json');
export const SETUP_KINDS = ['single_shot', 'retry_loop', 'tool_agent'];

const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Returns an error message, or null if the file is well formed.
export function checkSetupsShape(data) {
  if (!isObject(data) || !Array.isArray(data.prompts) || !Array.isArray(data.setups)) {
    return 'needs prompts and setups lists';
  }
  const promptIds = new Set();
  for (const p of data.prompts) {
    if (!isPositiveInt(p?.id) || promptIds.has(p.id)) return `prompt ${p?.id}: id must be a unique positive integer`;
    promptIds.add(p.id);
    if (typeof p.name !== 'string' || !isPositiveInt(p.version)) return `prompt ${p.id}: needs name and version`;
    if (typeof p.template !== 'string' || p.template.trim() === '') return `prompt ${p.id}: template is required`;
    if (Number.isNaN(Date.parse(p.created_at))) return `prompt ${p.id}: created_at must be a date`;
  }
  const setupIds = new Set();
  for (const s of data.setups) {
    if (!isPositiveInt(s?.id) || setupIds.has(s.id)) return `setup ${s?.id}: id must be a unique positive integer`;
    setupIds.add(s.id);
    if (typeof s.name !== 'string' || !SETUP_KINDS.includes(s.kind)) return `setup ${s.id}: needs name and a known kind`;
    if (!promptIds.has(s.prompt_id)) return `setup ${s.id}: prompt_id ${s.prompt_id} is not in this file`;
    if (s.config !== undefined && !isObject(s.config)) return `setup ${s.id}: config must be an object`;
    // Each extra attempt adds 2 follow-ups, and /api/llm accepts at most 6, so at most 4 attempts.
    if (s.kind === 'retry_loop' && !(Number.isInteger(s.config?.max_attempts) && s.config.max_attempts >= 1 && s.config.max_attempts <= 4)) {
      return `setup ${s.id}: retry_loop needs config.max_attempts from 1 to 4`;
    }
  }
  return null;
}

export function importSetups(db, file = SETUPS_FILE) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const error = checkSetupsShape(data);
  if (error) throw new Error(`${path.basename(file)}: ${error}`);
  db.transaction(() => {
    for (const p of data.prompts) upsertPrompt(db, p);
    for (const s of data.setups) upsertSetup(db, s);
  })();
}
