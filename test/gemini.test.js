// The Gemini adapter: retries the right errors, counts every call, never leaks the key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiClient, LlmError } from '../server/llm/gemini.js';

const KEY = 'test-key-that-must-never-appear';
const ok = (text = 'hi', usage = { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 4 }) => ({
  ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: usage }),
});
const fail = (status, body = {}) => ({ ok: false, status, json: async () => body });
const rateLimit = (delay) => fail(429, delay ? { error: { details: [{ '@type': 'RetryInfo', retryDelay: delay }] } } : {});

function makeClient(responses, options = {}) {
  const calls = [];
  const waits = [];
  const client = createGeminiClient({
    apiKey: KEY,
    model: 'test-model',
    sleep: async (ms) => waits.push(ms),
    fetch: async (url, init) => {
      calls.push({ url, init });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    },
    ...options,
  });
  return { client, calls, waits };
}

const ask = (client, beforeAttempt) =>
  client.complete({ system: 'sys', messages: [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'a' }], beforeAttempt });

test('sends the key in a header only, and maps roles and the system prompt', async () => {
  const { client, calls } = makeClient([ok()]);
  await ask(client);
  assert.ok(!calls[0].url.includes(KEY));
  assert.equal(calls[0].init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.systemInstruction.parts[0].text, 'sys');
  assert.deepEqual(body.contents.map((c) => c.role), ['user', 'model']);
});

test('returns text and counts thinking tokens as output', async () => {
  const { client } = makeClient([ok('answer')]);
  assert.deepEqual(await ask(client), { text: 'answer', tokensIn: 10, tokensOut: 7, model: 'test-model' });
});

test('skips thought parts in the reply text', async () => {
  const reply = { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: 'final' }] } }] }) };
  const { client } = makeClient([reply]);
  assert.equal((await ask(client)).text, 'final');
});

test('retries 5xx and network errors with backoff, then succeeds', async () => {
  const { client, calls, waits } = makeClient([fail(503), new TypeError('fetch failed'), ok()]);
  assert.equal((await ask(client)).text, 'hi');
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [1000, 2000]);
});

test('a timeout is retried and reported as a timeout', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const { client, calls } = makeClient([timeout]);
  await assert.rejects(ask(client), (err) => err instanceof LlmError && /timed out after 60000 ms/.test(err.message) && err.status === 504);
  assert.equal(calls.length, 3);
});

test('a 429 with a short retryDelay (per-minute limit) waits that long and retries', async () => {
  const { client, waits } = makeClient([rateLimit('12s'), ok()]);
  assert.equal((await ask(client)).text, 'hi');
  assert.deepEqual(waits, [12000]);
});

test('a 429 without a short retryDelay (per-day limit) is not retried', async () => {
  for (const response of [rateLimit(null), rateLimit('3600s')]) {
    const { client, calls } = makeClient([response, ok()]);
    await assert.rejects(ask(client), (err) => err.kind === 'rate_limit' && err.status === 429);
    assert.equal(calls.length, 1);
  }
});

test('other 4xx errors are not retried, and the message does not leak details', async () => {
  const { client, calls } = makeClient([fail(400, { error: { message: `bad key ${KEY}` } })]);
  await assert.rejects(ask(client), (err) => err.kind === 'provider' && !err.message.includes(KEY));
  assert.equal(calls.length, 1);
});

test('beforeAttempt runs before every call, retries included, and can stop them', async () => {
  let allowed = 2;
  let checks = 0;
  const gate = () => {
    checks++;
    return allowed-- > 0;
  };
  const { client, calls } = makeClient([fail(500)]);
  await assert.rejects(ask(client, gate), (err) => err.kind === 'cap' && err.status === 429);
  assert.equal(calls.length, 2);
  assert.equal(checks, 3);
});

test('an empty reply is an error, not an empty answer', async () => {
  const empty = { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }) };
  const { client } = makeClient([empty]);
  await assert.rejects(ask(client), (err) => err.kind === 'bad_reply' && /SAFETY/.test(err.message));
});
