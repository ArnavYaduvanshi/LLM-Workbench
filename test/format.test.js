// The Wilson interval shown next to every pass rate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wilson, passRate, modelBadge } from '../client/src/format.js';

const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.0005, `${label}: ${actual} vs ${expected}`);

test('wilson matches hand-computed 95% intervals', () => {
  const a = wilson(21, 30); // the example in design.md: 70% over 30 runs
  close(a.low, 0.5212, '21/30 low');
  close(a.high, 0.8334, '21/30 high');
  const b = wilson(25, 27); // seeded setup A
  close(b.low, 0.7663, '25/27 low');
  close(b.high, 0.9794, '25/27 high');
  const c = wilson(5, 10);
  close(c.low, 0.2366, '5/10 low');
  close(c.high, 0.7634, '5/10 high'); // symmetric around 50%
});

test('wilson stays inside 0..1 at the edges and is honest about tiny samples', () => {
  const none = wilson(0, 27);
  assert.equal(none.low, 0);
  close(none.high, 0.1246, '0/27 high'); // 0% passed still allows up to ~12%
  const all = wilson(26, 26);
  close(all.low, 0.8713, '26/26 low'); // 100% passed does not mean the true rate is 100%
  assert.equal(all.high, 1);
  const one = wilson(1, 1);
  close(one.low, 0.2065, '1/1 low');
  assert.equal(wilson(0, 0), null);
  for (let n = 1; n <= 40; n++) {
    for (let k = 0; k <= n; k++) {
      const { low, high } = wilson(k, n);
      assert.ok(low >= 0 && high <= 1 && low <= k / n + 1e-12 && high >= k / n - 1e-12, `${k}/${n}`);
    }
  }
});

test('passRate shows the rate with its range, or a dash with no runs', () => {
  assert.equal(passRate(25, 27), '25 / 27 (93%, 77–98%)');
  assert.equal(passRate(26, 26), '26 / 26 (100%, 87–100%)');
  assert.equal(passRate(0, 0), '–');
});

test('the model badge says which model new runs use and where the results came from', () => {
  const runs = (...models) => models.map((model) => ({ model }));
  assert.deepEqual(modelBadge('m1', runs('m1', 'm1')), { model: 'm1', note: 'New runs use this model, and all results below come from it.' });
  assert.deepEqual(modelBadge('m2', runs('m1', 'm1')), { model: 'm2', note: 'New runs use this model; the results below come from m1.' });
  assert.deepEqual(modelBadge('m1', runs('m1', 'm2')), { model: 'm1', note: 'New runs use this model; the results below come from m1, m2.' });
  assert.deepEqual(modelBadge('m1', []), { model: 'm1', note: 'New runs use this model.' });
  assert.deepEqual(modelBadge(null, runs('m1')), { model: 'm1', note: 'Model calls are disabled on this server (no API key); the results below come from m1.' });
  assert.deepEqual(modelBadge(null, []), { model: 'none', note: 'Model calls are disabled on this server (no API key).' });
});
