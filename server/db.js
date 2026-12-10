// Data-access module. All SQL in the project lives in this file;
// routes and other modules call these functions and never write SQL themselves.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// Schema notes (see CLAUDE.md "Schema decisions"):
// - observations carry started_at/ended_at in addition to latency_ms.
// - traces and observations carry a `truncated` flag set when a text field was cut at 20 KB.
// - experiments.dataset_id / setup_id have no foreign keys yet: those tables arrive in steps 4-5.
// - daily_counters backs the daily-cap middleware.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS experiments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset_id  INTEGER,
  setup_id    INTEGER,
  model       TEXT,
  status      TEXT NOT NULL DEFAULT 'running',
  note        TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS traces (
  id              TEXT PRIMARY KEY,
  experiment_id   INTEGER NOT NULL REFERENCES experiments(id),
  dataset_item_id INTEGER,
  name            TEXT NOT NULL,
  input           TEXT,
  output          TEXT,
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  status          TEXT NOT NULL DEFAULT 'running',
  metadata_json   TEXT,
  truncated       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS observations (
  id          TEXT PRIMARY KEY,
  trace_id    TEXT NOT NULL REFERENCES traces(id),
  parent_id   TEXT REFERENCES observations(id),
  type        TEXT NOT NULL CHECK (type IN ('generation', 'tool', 'evaluator')),
  name        TEXT NOT NULL,
  input       TEXT,
  output      TEXT,
  model       TEXT,
  tokens_in   INTEGER,
  tokens_out  INTEGER,
  latency_ms  INTEGER,
  status      TEXT NOT NULL DEFAULT 'running',
  started_at  TEXT NOT NULL,
  ended_at    TEXT,
  truncated   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_observations_trace  ON observations(trace_id);
CREATE INDEX IF NOT EXISTS idx_observations_parent ON observations(parent_id);
CREATE INDEX IF NOT EXISTS idx_traces_experiment   ON traces(experiment_id);

CREATE TABLE IF NOT EXISTS datasets (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

-- JSON columns hold text; the functions below parse them on the way out.
-- reference_solution: a file map (code items) or the answer text (extraction).
CREATE TABLE IF NOT EXISTS dataset_items (
  id                 INTEGER PRIMARY KEY,
  dataset_id         INTEGER NOT NULL REFERENCES datasets(id),
  type               TEXT NOT NULL CHECK (type IN ('code_writing', 'bug_fixing', 'extraction')),
  input              TEXT NOT NULL,
  expected_json      TEXT,
  starter_files_json TEXT NOT NULL,
  tests_json         TEXT,
  reference_solution TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dataset_items_dataset ON dataset_items(dataset_id);

CREATE TABLE IF NOT EXISTS prompts (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  template   TEXT NOT NULL,
  label      TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS setups (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('single_shot', 'retry_loop', 'tool_agent')),
  prompt_id   INTEGER NOT NULL REFERENCES prompts(id),
  config_json TEXT NOT NULL DEFAULT '{}'
);

-- category: why a run failed (NULL on a pass). Added to the design's columns so the
-- dashboard can break results down by failure category without parsing comments.
CREATE TABLE IF NOT EXISTS scores (
  id             TEXT PRIMARY KEY,
  trace_id       TEXT NOT NULL REFERENCES traces(id),
  observation_id TEXT REFERENCES observations(id),
  name           TEXT NOT NULL,
  value          REAL NOT NULL,
  category       TEXT CHECK (category IN ('syntax_error', 'runtime_error', 'wrong_output', 'timeout',
                                          'bad_format', 'step_limit', 'api_error')),
  source         TEXT NOT NULL CHECK (source IN ('code', 'human', 'llm_judge')),
  comment        TEXT
);

CREATE INDEX IF NOT EXISTS idx_scores_trace ON scores(trace_id);

CREATE TABLE IF NOT EXISTS daily_counters (
  day   TEXT NOT NULL,
  name  TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, name)
);
`;

export function openDb(file = process.env.DB_PATH || 'data/workbench.db') {
  // ':memory:' gives tests a throwaway database; otherwise make sure the folder exists.
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL'); // readers don't block the writer
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

// Used by /api/health: proves the database file is open and answering.
export function ping(db) {
  return db.prepare('SELECT 1 AS ok').get().ok === 1;
}

// --- daily caps ---

// Adds one to today's counter only while it is below `limit`, in a single statement,
// so two requests at the same moment cannot both slip past the cap.
// Returns true if the call is allowed.
export function incrementDailyCounter(db, name, day, limit) {
  if (limit <= 0) return false;
  const row = db
    .prepare(
      `INSERT INTO daily_counters (day, name, count) VALUES (?, ?, 1)
       ON CONFLICT (day, name) DO UPDATE SET count = count + 1 WHERE count < ?
       RETURNING count`,
    )
    .get(day, name, limit);
  return row !== undefined;
}

// --- experiments ---

export function createExperiment(db, { dataset_id = null, setup_id = null, model = null, note = null, started_at }) {
  const info = db
    .prepare('INSERT INTO experiments (dataset_id, setup_id, model, note, started_at) VALUES (?, ?, ?, ?, ?)')
    .run(dataset_id, setup_id, model, note, started_at);
  return Number(info.lastInsertRowid);
}

export function getExperimentRow(db, id) {
  return db.prepare('SELECT * FROM experiments WHERE id = ?').get(id);
}

// Only a running experiment can be finished, and only once.
export function finishExperiment(db, { id, status, finished_at }) {
  db.prepare(
    "UPDATE experiments SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'",
  ).run(status, finished_at, id);
}

// One row per experiment with its setup, pass count and the dashboard's headline numbers.
// A run scored api_error is a provider failure, not a model result: it is counted in
// api_error_count and left out of everything else. "Counted" runs are scored and not api_error.
// Averages are over counted runs. tokens_per_solved is all tokens of counted runs divided by
// runs passed, so it is what one success cost, failed runs included. Uses IS_STEP, defined below.
export function listExperiments(db) {
  return db
    .prepare(
      `WITH run AS (
         SELECT t.id, t.experiment_id, sc.value AS score,
                (sc.value IS NOT NULL AND COALESCE(sc.category, '') <> 'api_error') AS counted,
                (sc.category = 'api_error') AS api_error,
                (SELECT COALESCE(SUM(COALESCE(o.tokens_in, 0) + COALESCE(o.tokens_out, 0)), 0)
                   FROM observations o WHERE o.trace_id = t.id) AS tokens,
                (SELECT COUNT(*) FROM observations o WHERE ${IS_STEP} AND o.type = 'generation') AS turns,
                (SELECT COALESCE(SUM(latency_ms), 0) FROM observations o WHERE ${IS_STEP} AND o.type = 'generation' AND o.status = 'ok') AS model_ms
         FROM traces t
         LEFT JOIN scores sc ON sc.trace_id = t.id AND sc.name = 'pass'
       )
       SELECT e.*, s.name AS setup_name, s.kind AS setup_kind, d.name AS dataset_name,
              p.id AS prompt_id, p.name AS prompt_name, p.version AS prompt_version, p.label AS prompt_label,
              COUNT(r.id) AS trace_count,
              COALESCE(SUM(r.counted), 0) AS scored_count,
              COALESCE(SUM(r.api_error), 0) AS api_error_count,
              SUM(CASE WHEN r.score = 1 THEN 1 ELSE 0 END) AS passed_count,
              AVG(CASE WHEN r.counted THEN r.turns END) AS avg_turns,
              AVG(CASE WHEN r.counted THEN r.tokens END) AS tokens_per_run,
              SUM(CASE WHEN r.counted THEN r.tokens END) * 1.0
                / NULLIF(SUM(CASE WHEN r.score = 1 THEN 1 ELSE 0 END), 0) AS tokens_per_solved,
              AVG(CASE WHEN r.counted THEN r.model_ms END) AS avg_model_ms
       FROM experiments e
       LEFT JOIN setups s ON s.id = e.setup_id
       LEFT JOIN prompts p ON p.id = s.prompt_id
       LEFT JOIN datasets d ON d.id = e.dataset_id
       LEFT JOIN run r ON r.experiment_id = e.id
       GROUP BY e.id ORDER BY e.id DESC`,
    )
    .all();
}

// Pass rate by task type (api_error runs left out, as in listExperiments), and how many
// failed runs fell in each category (api_error included, so it is still reported).
export function getExperimentSummary(db, experimentId) {
  const byType = db
    .prepare(
      `SELECT i.type, COUNT(sc.id) AS runs, SUM(CASE WHEN sc.value = 1 THEN 1 ELSE 0 END) AS passed
       FROM traces t
       JOIN dataset_items i ON i.id = t.dataset_item_id
       JOIN scores sc ON sc.trace_id = t.id AND sc.name = 'pass'
       WHERE t.experiment_id = ? AND COALESCE(sc.category, '') <> 'api_error'
       GROUP BY i.type ORDER BY MIN(i.id)`,
    )
    .all(experimentId);
  const categories = db
    .prepare(
      `SELECT sc.category, COUNT(*) AS runs
       FROM traces t JOIN scores sc ON sc.trace_id = t.id AND sc.name = 'pass'
       WHERE t.experiment_id = ? AND sc.value = 0
       GROUP BY sc.category ORDER BY runs DESC, sc.category`,
    )
    .all(experimentId);
  return { by_type: byType, categories };
}

// A model turn is a generation that is not a provider attempt nested under another generation.
const IS_STEP = `o.trace_id = t.id AND (o.type = 'evaluator' OR (o.type = 'generation'
  AND NOT EXISTS (SELECT 1 FROM observations p WHERE p.id = o.parent_id AND p.type = 'generation')))`;
const SPAN_MS = (start, end) => `(julianday(${end}) - julianday(${start})) * 86400000`;

// The traces of one experiment, each with its pass score and token/observation totals.
// Times (ms): model_ms is the successful model turns' latency (the successful provider call, timed by the
// server); test_ms is the evaluators' time; wait_ms is the trace time not covered by any model
// turn or test run, which is the rate-limit wait between attempts.
export function getExperimentTraces(db, experimentId) {
  return db
    .prepare(
      `SELECT t.id, t.name, t.dataset_item_id, t.status, t.started_at, t.ended_at, t.metadata_json,
              sc.value AS score, sc.category,
              (SELECT COALESCE(SUM(tokens_in), 0)  FROM observations o WHERE o.trace_id = t.id) AS tokens_in,
              (SELECT COALESCE(SUM(tokens_out), 0) FROM observations o WHERE o.trace_id = t.id) AS tokens_out,
              (SELECT COUNT(*) FROM observations o WHERE ${IS_STEP} AND o.type = 'generation') AS generations,
              (SELECT COALESCE(SUM(latency_ms), 0) FROM observations o WHERE ${IS_STEP} AND o.type = 'generation' AND o.status = 'ok') AS model_ms,
              (SELECT COALESCE(SUM(latency_ms), 0) FROM observations o WHERE ${IS_STEP} AND o.type = 'evaluator') AS test_ms,
              CASE WHEN t.ended_at IS NULL THEN NULL ELSE MAX(0, ROUND(${SPAN_MS('t.started_at', 't.ended_at')}
                - (SELECT COALESCE(SUM(${SPAN_MS('o.started_at', 'o.ended_at')}), 0) FROM observations o WHERE ${IS_STEP}))) END AS wait_ms
       FROM traces t
       LEFT JOIN scores sc ON sc.trace_id = t.id AND sc.name = 'pass'
       WHERE t.experiment_id = ?
       ORDER BY t.started_at, t.rowid`,
    )
    .all(experimentId);
}

export function experimentExists(db, id) {
  return db.prepare('SELECT 1 FROM experiments WHERE id = ?').get(id) !== undefined;
}

// --- datasets ---

export function upsertDataset(db, { id, name }) {
  db.prepare(
    'INSERT INTO datasets (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name',
  ).run(id, name);
}

export function upsertDatasetItem(db, item) {
  const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
  db.prepare(
    `INSERT INTO dataset_items
       (id, dataset_id, type, input, expected_json, starter_files_json, tests_json, reference_solution)
     VALUES (@id, @dataset_id, @type, @input, @expected_json, @starter_files_json, @tests_json, @reference_solution)
     ON CONFLICT (id) DO UPDATE SET
       dataset_id = excluded.dataset_id, type = excluded.type, input = excluded.input,
       expected_json = excluded.expected_json, starter_files_json = excluded.starter_files_json,
       tests_json = excluded.tests_json, reference_solution = excluded.reference_solution`,
  ).run({
    id: item.id,
    dataset_id: item.dataset_id,
    type: item.type,
    input: item.input,
    expected_json: json(item.expected_json),
    starter_files_json: json(item.starter_files),
    tests_json: json(item.tests),
    reference_solution: JSON.stringify(item.reference_solution),
  });
}

export function listDatasets(db) {
  return db
    .prepare(
      `SELECT d.id, d.name, COUNT(i.id) AS item_count
       FROM datasets d LEFT JOIN dataset_items i ON i.dataset_id = d.id
       GROUP BY d.id ORDER BY d.id`,
    )
    .all();
}

export function getDataset(db, id) {
  const dataset = db.prepare('SELECT id, name FROM datasets WHERE id = ?').get(id);
  if (!dataset) return undefined;
  const rows = db.prepare('SELECT * FROM dataset_items WHERE dataset_id = ? ORDER BY id').all(id);
  const parse = (text) => (text === null ? null : JSON.parse(text));
  dataset.items = rows.map((row) => ({
    id: row.id,
    type: row.type,
    input: row.input,
    expected_json: parse(row.expected_json),
    starter_files: parse(row.starter_files_json),
    tests: parse(row.tests_json),
    reference_solution: parse(row.reference_solution),
  }));
  return dataset;
}

// --- prompts and setups ---

export function upsertPrompt(db, p) {
  db.prepare(
    `INSERT INTO prompts (id, name, version, template, label, created_at)
     VALUES (@id, @name, @version, @template, @label, @created_at)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, version = excluded.version,
       template = excluded.template, label = excluded.label, created_at = excluded.created_at`,
  ).run({ label: null, ...p });
}

export function upsertSetup(db, s) {
  db.prepare(
    `INSERT INTO setups (id, name, kind, prompt_id, config_json)
     VALUES (@id, @name, @kind, @prompt_id, @config_json)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
       prompt_id = excluded.prompt_id, config_json = excluded.config_json`,
  ).run({ id: s.id, name: s.name, kind: s.kind, prompt_id: s.prompt_id, config_json: JSON.stringify(s.config ?? {}) });
}

// Every prompt version, oldest first. Versions are never edited once used: a change is a new
// version with a new id, and a setup that uses it.
export function listPrompts(db) {
  return db.prepare('SELECT id, name, version, label, template, created_at FROM prompts ORDER BY id').all();
}

// The prompt an experiment ran with, through its setup (undefined if it has no setup).
export function getExperimentPrompt(db, experimentId) {
  return db
    .prepare(
      `SELECT p.id, p.name, p.version, p.label, p.template
       FROM experiments e JOIN setups s ON s.id = e.setup_id JOIN prompts p ON p.id = s.prompt_id
       WHERE e.id = ?`,
    )
    .get(experimentId);
}

export function listSetups(db) {
  return db
    .prepare(
      `SELECT s.id, s.name, s.kind, s.config_json, p.id AS prompt_id, p.name AS prompt_name, p.version AS prompt_version
       FROM setups s JOIN prompts p ON p.id = s.prompt_id ORDER BY s.id`,
    )
    .all()
    .map(({ config_json, ...row }) => ({ ...row, config: JSON.parse(config_json) }));
}

// The setup with its prompt template, used by /api/llm to build the system prompt.
export function getSetupWithPrompt(db, setupId) {
  const row = db
    .prepare(
      `SELECT s.id, s.name, s.kind, s.config_json, p.template, p.name AS prompt_name, p.version AS prompt_version
       FROM setups s JOIN prompts p ON p.id = s.prompt_id WHERE s.id = ?`,
    )
    .get(setupId);
  if (!row) return undefined;
  const { config_json, ...rest } = row;
  return { ...rest, config: JSON.parse(config_json) };
}

export function datasetExists(db, id) {
  return db.prepare('SELECT 1 FROM datasets WHERE id = ?').get(id) !== undefined;
}

export function setupExists(db, id) {
  return db.prepare('SELECT 1 FROM setups WHERE id = ?').get(id) !== undefined;
}

export function getDatasetItem(db, id) {
  const row = db.prepare('SELECT * FROM dataset_items WHERE id = ?').get(id);
  if (!row) return undefined;
  const parse = (text) => (text === null ? null : JSON.parse(text));
  return {
    id: row.id,
    dataset_id: row.dataset_id,
    type: row.type,
    input: row.input,
    expected_json: parse(row.expected_json),
    starter_files: parse(row.starter_files_json),
    tests: parse(row.tests_json),
    reference_solution: parse(row.reference_solution),
  };
}

// --- scores ---

export function insertScore(db, s) {
  db.prepare(
    `INSERT INTO scores (id, trace_id, observation_id, name, value, category, source, comment)
     VALUES (@id, @trace_id, @observation_id, @name, @value, @category, @source, @comment)
     ON CONFLICT (id) DO NOTHING`,
  ).run(s);
}

export function getScoreOwner(db, scoreId) {
  return db.prepare('SELECT trace_id FROM scores WHERE id = ?').get(scoreId);
}

export function getScores(db, traceId) {
  return db
    .prepare('SELECT id, observation_id, name, value, category, source, comment FROM scores WHERE trace_id = ? ORDER BY rowid')
    .all(traceId);
}

// --- traces and observations ---

// Which experiment owns this trace / observation (undefined if it does not exist).
export function getTraceExperiment(db, traceId) {
  return db.prepare('SELECT experiment_id FROM traces WHERE id = ?').get(traceId)?.experiment_id;
}

export function getObservationOwner(db, observationId) {
  return db
    .prepare(
      `SELECT o.trace_id, t.experiment_id FROM observations o
       JOIN traces t ON t.id = o.trace_id WHERE o.id = ?`,
    )
    .get(observationId);
}

// Inserts ignore an id that already exists, so a retried batch stores nothing twice.
export function insertTrace(db, t) {
  db.prepare(
    `INSERT INTO traces (id, experiment_id, dataset_item_id, name, input, metadata_json, started_at, truncated)
     VALUES (@id, @experiment_id, @dataset_item_id, @name, @input, @metadata_json, @started_at, @truncated)
     ON CONFLICT (id) DO NOTHING`,
  ).run(t);
}

// Updates only overwrite fields that were sent (COALESCE keeps the old value for nulls).
export function updateTrace(db, t) {
  db.prepare(
    `UPDATE traces SET
       output    = COALESCE(@output, output),
       status    = COALESCE(@status, status),
       ended_at  = COALESCE(@ended_at, ended_at),
       truncated = truncated OR @truncated
     WHERE id = @id`,
  ).run(t);
}

export function insertObservation(db, o) {
  db.prepare(
    `INSERT INTO observations (id, trace_id, parent_id, type, name, input, model, started_at, truncated)
     VALUES (@id, @trace_id, @parent_id, @type, @name, @input, @model, @started_at, @truncated)
     ON CONFLICT (id) DO NOTHING`,
  ).run(o);
}

export function updateObservation(db, o) {
  db.prepare(
    `UPDATE observations SET
       output     = COALESCE(@output, output),
       input      = COALESCE(@input, input),
       model      = COALESCE(@model, model),
       status     = COALESCE(@status, status),
       tokens_in  = COALESCE(@tokens_in, tokens_in),
       tokens_out = COALESCE(@tokens_out, tokens_out),
       latency_ms = COALESCE(@latency_ms, latency_ms),
       ended_at   = COALESCE(@ended_at, ended_at),
       truncated  = truncated OR @truncated
     WHERE id = @id`,
  ).run(o);
}

export function getTrace(db, id) {
  return db.prepare('SELECT * FROM traces WHERE id = ?').get(id);
}

export function getObservations(db, traceId) {
  return db
    .prepare('SELECT * FROM observations WHERE trace_id = ? ORDER BY started_at, rowid')
    .all(traceId);
}

// --- seed export and import ---

// The columns copied for saved experiments. Listed by hand so the seed file has a fixed shape,
// and a schema change shows up here instead of silently changing the file.
export const SEED_COLUMNS = {
  experiments: ['id', 'dataset_id', 'setup_id', 'model', 'status', 'note', 'started_at', 'finished_at'],
  traces: ['id', 'experiment_id', 'dataset_item_id', 'name', 'input', 'output', 'started_at', 'ended_at', 'status', 'metadata_json', 'truncated'],
  observations: ['id', 'trace_id', 'parent_id', 'type', 'name', 'input', 'output', 'model', 'tokens_in', 'tokens_out', 'latency_ms', 'status', 'started_at', 'ended_at', 'truncated'],
  scores: ['id', 'trace_id', 'observation_id', 'name', 'value', 'category', 'source', 'comment'],
};
const cols = (table, alias) => SEED_COLUMNS[table].map((c) => `${alias}.${c}`).join(', ');

export function countExperiments(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM experiments').get().n;
}

// One experiment with all its rows, in insertion order (rowid), so a parent row always comes
// before the rows that point to it and the import never breaks a foreign key.
export function exportExperimentRows(db, id) {
  const experiment = db.prepare(`SELECT ${cols('experiments', 'e')} FROM experiments e WHERE e.id = ?`).get(id);
  if (!experiment) return null;
  const traces = db.prepare(`SELECT ${cols('traces', 't')} FROM traces t WHERE t.experiment_id = ? ORDER BY t.rowid`).all(id);
  const observations = db
    .prepare(`SELECT ${cols('observations', 'o')} FROM observations o JOIN traces t ON t.id = o.trace_id
              WHERE t.experiment_id = ? ORDER BY o.rowid`)
    .all(id);
  const scores = db
    .prepare(`SELECT ${cols('scores', 's')} FROM scores s JOIN traces t ON t.id = s.trace_id
              WHERE t.experiment_id = ? ORDER BY s.rowid`)
    .all(id);
  return { experiment, traces, observations, scores };
}

// Inserts one saved row with its original id; a row whose id exists already is left alone,
// so importing the same seed twice changes nothing.
export function insertSeedRow(db, table, row) {
  const names = SEED_COLUMNS[table];
  const values = Object.fromEntries(names.map((c) => [c, row[c] ?? null]));
  db.prepare(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((c) => '@' + c).join(', ')})
     ON CONFLICT (id) DO NOTHING`,
  ).run(values);
}

// --- compare ---

// Every run of one experiment with its item, repeat and pass score, for the item-by-item
// comparison. Ordered by item, then start time.
export function getExperimentRuns(db, experimentId) {
  return db
    .prepare(
      `SELECT t.id AS trace_id, t.dataset_item_id AS item_id, i.type,
              json_extract(t.metadata_json, '$.repeat') AS repeat,
              sc.value AS score, sc.category
       FROM traces t
       LEFT JOIN dataset_items i ON i.id = t.dataset_item_id
       LEFT JOIN scores sc ON sc.trace_id = t.id AND sc.name = 'pass'
       WHERE t.experiment_id = ?
       ORDER BY t.dataset_item_id, t.started_at, t.rowid`,
    )
    .all(experimentId);
}
