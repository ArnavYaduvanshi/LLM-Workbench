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

export function createExperiment(db, { model, note, started_at }) {
  const info = db
    .prepare('INSERT INTO experiments (model, note, started_at) VALUES (?, ?, ?)')
    .run(model, note, started_at);
  return Number(info.lastInsertRowid);
}

export function experimentExists(db, id) {
  return db.prepare('SELECT 1 FROM experiments WHERE id = ?').get(id) !== undefined;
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
    `INSERT INTO traces (id, experiment_id, name, input, metadata_json, started_at, truncated)
     VALUES (@id, @experiment_id, @name, @input, @metadata_json, @started_at, @truncated)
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
