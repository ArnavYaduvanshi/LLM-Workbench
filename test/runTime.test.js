// The run-time estimate on /run, the time left, and the plain explanations of a stopped run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRunMs, remainingMs, formatDuration, formatRange, explainStop } from '../client/src/runner/runTime.js';
import { pickKeyComparisons } from '../client/src/keyResults.js';

const INTERVAL = 13_000;
const MIN = 60_000;

test('the estimate covers the measured seed runs (12 items, 3 repeats)', () => {
  const a = estimateRunMs({ runs: 36, intervalMs: INTERVAL });
  const b = estimateRunMs({ runs: 36, maxCallsPerRun: 3, intervalMs: INTERVAL });
  // Measured: A took 577 s and 565 s (A2); B took 857 s.
  for (const ms of [577_000, 565_000]) assert.ok(a.lowMs <= ms && ms <= a.highMs, `A ${ms}`);
  assert.ok(b.lowMs <= 857_000 && 857_000 <= b.highMs);
  assert.equal(b.lowMs, a.lowMs); // B is as fast as A when every item passes first time
  assert.equal(b.highMs, 3 * a.highMs);
  assert.equal(formatRange(a), 'about 8–11 min');
  assert.equal(formatRange(b), 'about 8–32 min');
});

test('time left comes from the average run so far, and is unknown before the first run', () => {
  assert.equal(remainingMs({ done: 0, total: 36, elapsedMs: 5000 }), null);
  assert.equal(remainingMs({ done: 6, total: 36, elapsedMs: 90_000 }), 450_000);
  assert.equal(remainingMs({ done: 36, total: 36, elapsedMs: 600_000 }), 0);
});

test('durations read naturally', () => {
  assert.equal(formatDuration(45_000), '45 s');
  assert.equal(formatDuration(9 * MIN), '9 min');
  assert.equal(formatDuration(65 * MIN), '1 h 5 min');
  assert.equal(formatRange({ lowMs: 9 * MIN, highMs: 9 * MIN + 10_000 }), 'about 9 min');
  assert.equal(formatRange({ lowMs: 50 * MIN, highMs: 65 * MIN }), 'about 50 min to 1 h 5 min');
  assert.equal(formatRange({ lowMs: 30_000, highMs: 5 * MIN }), 'about 30 s to 5 min');
});

test('a stopped run is explained by which limit was hit and when it resets', () => {
  const now = Date.parse('2026-12-10T21:30:00Z');
  assert.match(explainStop({ kind: 'cap', now }), /daily limit on model calls.*00:00 UTC, in about 2 h 30 min.*saved/);
  assert.match(explainStop({ kind: 'rate_limit', now }), /three one-minute waits.*daily quota.*saved/);
  const experiments = explainStop({ status: 429, message: 'daily experiments limit reached (20 per day); it resets at 00:00 UTC', now });
  assert.match(experiments, /limit on new experiments.*in about 2 h 30 min/);
  assert.match(explainStop({ kind: 'not_configured' }), /no model API key.*saved experiments/);
  assert.equal(explainStop({ status: 502, kind: 'provider', message: 'model call failed: HTTP 503' }), 'model call failed: HTTP 503');
});

test('key comparisons use the newest finished experiment of each setup on one dataset', () => {
  const e = (id, setup_id, status = 'finished', dataset_id = 1) => ({ id, setup_id, status, dataset_id });
  assert.deepEqual(pickKeyComparisons([e(1, 1), e(2, 2), e(3, 3)]).map(({ a, b }) => [a, b]), [[1, 2], [1, 3]]);
  // A newer finished run of a setup is used; a running or stopped one is not.
  assert.deepEqual(pickKeyComparisons([e(1, 1), e(2, 2), e(4, 1), e(5, 2, 'running'), e(6, 2, 'stopped')]).map(({ a, b }) => [a, b]), [[4, 2]]);
  // Only experiments on the baseline's dataset are paired; a missing side drops that comparison.
  assert.deepEqual(pickKeyComparisons([e(1, 1), e(2, 2, 'finished', 9)]), []);
  assert.deepEqual(pickKeyComparisons([]), []);
});
