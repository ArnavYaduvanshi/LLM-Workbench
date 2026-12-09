// Smoke test for the native SQLite driver. better-sqlite3 13.2.0 loaded fine on
// Windows/Node 22 but segfaulted on the first `new Database()`, so this test
// actually opens a database and runs a query instead of only importing the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, ping } from '../server/db.js';

test('openDb opens an in-memory database and ping answers', () => {
  const db = openDb(':memory:');
  assert.equal(ping(db), true);
  db.close();
});
