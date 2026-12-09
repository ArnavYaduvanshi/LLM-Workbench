// Data-access module. All SQL in the project lives in this file;
// routes call these functions and never write SQL themselves.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file = process.env.DB_PATH || 'data/workbench.db') {
  // ':memory:' gives tests a throwaway database; otherwise make sure the folder exists.
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL'); // readers don't block the writer
  db.pragma('foreign_keys = ON');
  return db;
}

// Used by /api/health: proves the database file is open and answering.
export function ping(db) {
  return db.prepare('SELECT 1 AS ok').get().ok === 1;
}
