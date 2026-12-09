// /api/ingest must refuse anything but a fresh, untampered token for an existing experiment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, traceCreate } from './helpers.js';
import { createIngestToken, INGEST_TOKEN_TTL_MS } from '../server/tokens.js';

let srv;
before(async () => (srv = await startServer()));
after(() => srv.close());

const batch = (id) => ({ events: [traceCreate(id)] });

test('a valid token is accepted', async () => {
  const { token } = await srv.createExperiment();
  const res = await srv.request('POST', '/api/ingest', { token, body: batch('auth-ok') });
  assert.equal(res.status, 200);
  assert.equal(res.body.accepted, 1);
});

test('a missing token is rejected', async () => {
  const res = await srv.request('POST', '/api/ingest', { body: batch('auth-missing') });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'missing ingest token');
});

test('an expired token is rejected', async () => {
  const { token } = await srv.createExperiment();
  const start = srv.clock.now;
  srv.clock.now = start + INGEST_TOKEN_TTL_MS + 1;
  try {
    const res = await srv.request('POST', '/api/ingest', { token, body: batch('auth-expired') });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'ingest token expired');
  } finally {
    srv.clock.now = start;
  }
});

test('a token with an edited payload is rejected', async () => {
  // Point a real token at another experiment and keep the old signature.
  const { token } = await srv.createExperiment();
  const [payload, signature] = token.split('.');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  data.exp_id += 1;
  const forged = `${Buffer.from(JSON.stringify(data)).toString('base64url')}.${signature}`;
  const res = await srv.request('POST', '/api/ingest', { token: forged, body: batch('auth-forged') });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'invalid ingest token');
});

test('a token with an edited signature is rejected', async () => {
  const { token } = await srv.createExperiment();
  const last = token.at(-1) === 'A' ? 'B' : 'A';
  const res = await srv.request('POST', '/api/ingest', { token: token.slice(0, -1) + last, body: batch('auth-sig') });
  assert.equal(res.status, 401);
});

test('a token signed with another secret is rejected', async () => {
  const { id } = await srv.createExperiment();
  const { token } = createIngestToken(id, 'some-other-secret-that-is-also-long-enough', srv.clock.now);
  const res = await srv.request('POST', '/api/ingest', { token, body: batch('auth-other-secret') });
  assert.equal(res.status, 401);
});

test('a garbage token is rejected', async () => {
  for (const token of ['abc', 'a.b.c', '.', 'x.']) {
    const res = await srv.request('POST', '/api/ingest', { token, body: batch('auth-garbage') });
    assert.equal(res.status, 401, `token "${token}"`);
  }
});
