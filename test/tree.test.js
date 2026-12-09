import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../server/tree.js';

const row = (id, parent_id, started_at) => ({ id, parent_id, started_at });

test('nests children under parents and orders siblings by start time', () => {
  const tree = buildTree([
    row('b', null, '2026-01-01T00:00:02Z'),
    row('a', null, '2026-01-01T00:00:01Z'),
    row('a2', 'a', '2026-01-01T00:00:04Z'),
    row('a1', 'a', '2026-01-01T00:00:03Z'),
  ]);
  assert.deepEqual(tree.map((n) => n.id), ['a', 'b']);
  assert.deepEqual(tree[0].children.map((n) => n.id), ['a1', 'a2']);
  assert.deepEqual(tree[1].children, []);
});

test('an observation whose parent is missing becomes a root instead of vanishing', () => {
  const tree = buildTree([row('orphan', 'gone', '2026-01-01T00:00:01Z')]);
  assert.deepEqual(tree.map((n) => n.id), ['orphan']);
});
