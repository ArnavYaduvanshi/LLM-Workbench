// Item-by-item comparison: the sign test, the fixed/broken rules, the route, and the seeded runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { signTest, itemStats, itemChange, compareExperiments } from '../server/compare.js';
import { createExperiment } from '../server/db.js';
import { importSeed } from '../server/seed.js';

test('the sign test gives exact two-sided p-values', () => {
  assert.equal(signTest(0, 0), 1);
  assert.equal(signTest(1, 0), 1);
  assert.equal(signTest(0, 1), 1);
  assert.equal(signTest(5, 0), 0.0625); // 2 × (1/2)^5
  assert.equal(signTest(6, 0), 0.03125);
  assert.equal(signTest(8, 2), 0.109375); // 2 × (1 + 10 + 45) / 1024
  assert.equal(signTest(2, 8), 0.109375); // symmetric
  assert.equal(signTest(5, 5), 1); // capped at 1
  assert.ok(Math.abs(signTest(20, 5) - 0.004077) < 1e-6);
});

const run = (item_id, score, category = null, type = 'code_writing') => ({ trace_id: `${item_id}-${Math.random()}`, item_id, type, repeat: 1, score, category });

test('items compare by pass fraction over counted runs; API errors and unscored runs are not counted', () => {
  const stats = itemStats([run(1, 1), run(1, 0, 'api_error'), run(1, 1), run(2, 0, 'wrong_output'), run(2, null)]);
  assert.deepEqual([stats.get(1).counted, stats.get(1).passed, stats.get(1).api_errors], [2, 2, 1]);
  assert.deepEqual([stats.get(2).counted, stats.get(2).passed, stats.get(2).runs.length], [1, 0, 2]);

  const s = (passed, counted) => ({ passed, counted });
  assert.equal(itemChange(s(1, 3), s(3, 3)), 'fixed');
  assert.equal(itemChange(s(3, 3), s(2, 2)), 'same'); // 100% both, one B run was an API error
  assert.equal(itemChange(s(2, 3), s(4, 6)), 'same'); // equal fractions, no rounding
  assert.equal(itemChange(s(2, 3), s(1, 2)), 'broken');
  assert.equal(itemChange(s(3, 3), s(0, 0)), 'no data');
  assert.equal(itemChange(undefined, s(1, 1)), 'no data');
});

test('the comparison counts changes, leaves out items without data, and says so in plain words', () => {
  const a = { experiment: { id: 1, setup_name: 'A' }, runs: [run(1, 1), run(2, 0, 'wrong_output'), run(3, 1), run(4, 1)] };
  const b = { experiment: { id: 2, setup_name: 'B' }, runs: [run(1, 1), run(2, 1), run(3, 0, 'wrong_output'), run(4, 0, 'api_error')] };
  const result = compareExperiments(a, b);
  assert.deepEqual(result.items.map((i) => i.change), ['same', 'fixed', 'broken', 'no data']);
  assert.deepEqual([result.fixed, result.broken, result.same, result.no_data, result.p_value], [1, 1, 1, 1, 1]);
  assert.match(result.summary, /Compared with #1 \(A\), #2 \(B\) fixed 1 item and broke 1 item; 1 item did not change\./);
  assert.match(result.summary, /1 item had no counted runs on one side and is left out\./);
  assert.match(result.summary, /not evidence of a difference/);

  const strong = compareExperiments(
    { experiment: { id: 1 }, runs: [1, 2, 3, 4, 5, 6].map((i) => run(i, 0, 'wrong_output')) },
    { experiment: { id: 2 }, runs: [1, 2, 3, 4, 5, 6].map((i) => run(i, 1)) },
  );
  assert.equal(strong.p_value, 0.03125);
  assert.match(strong.summary, /unlikely if neither side were better \(exact sign test, p = 0\.031\)/);
});

test('the route checks its input', async () => {
  const srv = await startServer({ seed: true });
  try {
    const one = createExperiment(srv.db, { dataset_id: 1, setup_id: 1, started_at: '2026-12-10T10:00:00Z' });
    const two = createExperiment(srv.db, { dataset_id: 1, setup_id: 2, started_at: '2026-12-10T11:00:00Z' });
    const other = createExperiment(srv.db, { dataset_id: 99, setup_id: 1, started_at: '2026-12-10T12:00:00Z' });
    const get = (q) => srv.request('GET', `/api/compare${q}`);

    assert.equal((await get('')).status, 400);
    assert.equal((await get(`?a=${one}&b=x`)).status, 400);
    assert.match((await get(`?a=${one}&b=${one}`)).body.error, /two different experiments/);
    assert.deepEqual(await get(`?a=${one}&b=12345`), { status: 404, body: { error: 'experiment 12345 not found' } });
    assert.match((await get(`?a=${one}&b=${other}`)).body.error, /different datasets/);

    const ok = await get(`?a=${one}&b=${two}`);
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.a.id, ok.body.b.id, ok.body.items.length], [one, two, 0]);
  } finally {
    await srv.close();
  }
});

test('the seeded runs: B fixed 5 items and broke none; API error runs are left out', async () => {
  const srv = await startServer({ seed: true });
  try {
    importSeed(srv.db);
    const { status, body } = await srv.request('GET', '/api/compare?a=1&b=2');
    assert.equal(status, 200);
    assert.deepEqual([body.fixed, body.broken, body.same, body.no_data, body.p_value], [5, 0, 7, 0, 0.0625]);
    const item = (id) => body.items.find((i) => i.item_id === id);
    assert.deepEqual([item(11).a.passed, item(11).a.counted, item(11).b.passed, item(11).b.counted, item(11).change], [1, 3, 3, 3, 'fixed']);
    // Item 5: A had 1 API error and B had 2; only the counted runs are compared.
    assert.deepEqual([item(5).a.counted, item(5).a.api_errors, item(5).b.counted, item(5).b.api_errors, item(5).change], [2, 1, 1, 2, 'same']);
    assert.equal(item(11).a.runs.length, 3);
    assert.ok(item(11).a.runs.every((r) => typeof r.trace_id === 'string' && [1, 2, 3].includes(r.repeat)));
    assert.match(body.summary, /#2 \(B: retry loop\) fixed 5 items and broke 0 items; 7 items did not change/);

    // The prompt comparison: A with v1 against A2 with v2.
    const prompts = (await srv.request('GET', '/api/compare?a=1&b=3')).body;
    assert.deepEqual([prompts.fixed, prompts.broken, prompts.p_value], [1, 1, 1]);
    assert.deepEqual([prompts.a.prompt_version, prompts.b.prompt_version], [1, 2]);
  } finally {
    await srv.close();
  }
});
