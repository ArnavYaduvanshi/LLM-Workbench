// POST /api/experiments is open, so it is capped per UTC day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

test('experiments stop at the daily cap and the cap resets the next UTC day', async () => {
  const srv = await startServer({ experimentsDailyCap: 2 });
  try {
    const create = () => srv.request('POST', '/api/experiments', { body: { note: 'cap test' } });
    assert.equal((await create()).status, 201);
    assert.equal((await create()).status, 201);
    const third = await create();
    assert.equal(third.status, 429);
    assert.match(third.body.error, /daily experiments limit/);

    srv.clock.now += 24 * 60 * 60 * 1000;
    assert.equal((await create()).status, 201);
  } finally {
    await srv.close();
  }
});

test('an invalid body is rejected without using up the cap', async () => {
  const srv = await startServer({ experimentsDailyCap: 1 });
  try {
    const bad = await srv.request('POST', '/api/experiments', { body: { note: 42 } });
    assert.equal(bad.status, 400);
    const unknown = await srv.request('POST', '/api/experiments', { body: { admin: true } });
    assert.equal(unknown.status, 400);
    assert.equal((await srv.request('POST', '/api/experiments', { body: {} })).status, 201);
  } finally {
    await srv.close();
  }
});

test('a created experiment returns a token that expires in 90 minutes', async () => {
  const srv = await startServer();
  try {
    const { status, body } = await srv.request('POST', '/api/experiments', { body: {} });
    assert.equal(status, 201);
    assert.equal(typeof body.token, 'string');
    assert.equal(Date.parse(body.expires_at) - srv.clock.now, 90 * 60 * 1000);
  } finally {
    await srv.close();
  }
});
