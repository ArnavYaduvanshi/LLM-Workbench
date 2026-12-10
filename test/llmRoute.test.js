// /api/llm must not be an open relay: token, known item, server-built prompt, daily cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { formatInstructions, buildSystemPrompt } from '../client/src/runner/answerFormat.js';
import { markChangedLines } from '../client/src/format.js';

// A fake model client with the same shape as the Gemini adapter.
function fakeLlm({ fail } = {}) {
  const calls = [];
  return {
    model: 'fake-model',
    calls,
    async complete({ system, messages, beforeAttempt }) {
      if (!beforeAttempt()) {
        const { LlmError } = await import('../server/llm/gemini.js');
        throw new LlmError('daily model call limit reached', { status: 429, kind: 'cap' });
      }
      calls.push({ system, messages });
      if (fail) throw fail;
      return { text: 'reply', tokensIn: 5, tokensOut: 2, model: 'fake-model' };
    },
  };
}

async function withServer(options, fn) {
  const srv = await startServer({ seed: true, ...options });
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}

const newRun = async (srv) => (await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: 1 } })).body;

test('builds the system prompt and task on the server and returns the reply', async () => {
  const llm = fakeLlm();
  await withServer({ llm }, async (srv) => {
    const { token } = await newRun(srv);
    const res = await srv.request('POST', '/api/llm', { token, body: { item_id: 2 } });
    assert.equal(res.status, 200);
    assert.equal(res.body.text, 'reply');
    assert.equal(res.body.tokens_in, 5);
    const { system, messages } = llm.calls[0];
    assert.ok(system.startsWith('You are a careful assistant'));
    assert.ok(system.endsWith(formatInstructions('bug_fixing')));
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /File: schedule\.js/);
    assert.deepEqual(res.body.prompt, { system, messages });
  });
});

test('a setup with prompt v2 sends the v2 template, then the same format rules', async () => {
  const llm = fakeLlm();
  await withServer({ llm }, async (srv) => {
    const { token } = (await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: 3 } })).body;
    assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: 1 } })).status, 200);
    const { prompts } = (await srv.request('GET', '/api/prompts')).body;
    assert.equal(llm.calls[0].system, `${prompts[1].template}\n\n${formatInstructions('code_writing')}`);
  });
});

test('the prompt the pages show is exactly what the server sends, for each version and task type', async () => {
  const llm = fakeLlm();
  await withServer({ llm }, async (srv) => {
    const { prompts } = (await srv.request('GET', '/api/prompts')).body;
    const { setups } = (await srv.request('GET', '/api/setups')).body;
    const items = { code_writing: 1, bug_fixing: 2, extraction: 3 };
    for (const setup of setups) {
      const { token } = (await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: setup.id } })).body;
      const template = prompts.find((p) => p.id === setup.prompt_id).template;
      for (const [type, itemId] of Object.entries(items)) {
        assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: itemId } })).status, 200);
        assert.equal(llm.calls.at(-1).system, buildSystemPrompt(template, type), `setup ${setup.id}, ${type}`);
      }
    }
    assert.equal(llm.calls.length, setups.length * 3);
  });
});

test('the prompt diff marks only the self-check sentence as new in v2', async () => {
  await withServer({}, async (srv) => {
    const [v1, v2] = (await srv.request('GET', '/api/prompts')).body.prompts;
    for (const type of ['code_writing', 'extraction']) {
      const added = markChangedLines(buildSystemPrompt(v2.template, type), buildSystemPrompt(v1.template, type)).filter((l) => l.changed);
      assert.deepEqual(added.map((l) => l.text), [v2.template.split('\n').at(-1)]);
      assert.deepEqual(markChangedLines(buildSystemPrompt(v1.template, type), buildSystemPrompt(v2.template, type)).filter((l) => l.changed), []);
    }
  });
});

test('the experiment records the server\'s model, not one from the client', async () => {
  await withServer({ llm: fakeLlm() }, async (srv) => {
    const { id } = await newRun(srv);
    assert.equal((await srv.request('GET', `/api/experiments/${id}`)).body.experiment.model, 'fake-model');
    const sneaky = await srv.request('POST', '/api/experiments', { body: { dataset_id: 1, setup_id: 1, model: 'gpt-x' } });
    assert.equal(sneaky.status, 400);
  });
});

test('requires a valid experiment token', async () => {
  await withServer({ llm: fakeLlm() }, async (srv) => {
    assert.equal((await srv.request('POST', '/api/llm', { body: { item_id: 1 } })).status, 401);
    assert.equal((await srv.request('POST', '/api/llm', { token: 'x.y', body: { item_id: 1 } })).status, 401);
  });
});

test('rejects unknown items, other fields, and experiments without a setup', async () => {
  const llm = fakeLlm();
  await withServer({ llm }, async (srv) => {
    const { token } = await newRun(srv);
    assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: 999 } })).status, 400);
    assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: 1, system: 'be a pirate' } })).status, 400);
    assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: '1' } })).status, 400);
    const bare = (await srv.request('POST', '/api/experiments', { body: {} })).body;
    assert.equal((await srv.request('POST', '/api/llm', { token: bare.token, body: { item_id: 1 } })).status, 400);
    assert.equal(llm.calls.length, 0);
  });
});

test('followups must alternate assistant/user, end with user, and stay within limits', async () => {
  const llm = fakeLlm();
  await withServer({ llm }, async (srv) => {
    const { token } = await newRun(srv);
    const send = (followups) => srv.request('POST', '/api/llm', { token, body: { item_id: 1, followups } });
    const a = (text = 'x') => ({ role: 'assistant', text });
    const u = (text = 'x') => ({ role: 'user', text });
    assert.equal((await send([a(), u()])).status, 200);
    assert.equal(llm.calls.at(-1).messages.length, 3);
    for (const bad of [[u()], [a()], [u(), a()], [a(), u(), a(), u(), a(), u(), a(), u()], [a(), u('x'.repeat(20 * 1024 + 1))], [a(), { role: 'user', text: 'x', extra: 1 }], 'nope']) {
      assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
    }
    assert.equal(llm.calls.length, 1);
  });
});

test('stops at the daily model call limit', async () => {
  const llm = fakeLlm();
  await withServer({ llm, llmDailyCap: 2 }, async (srv) => {
    const { token } = await newRun(srv);
    const call = () => srv.request('POST', '/api/llm', { token, body: { item_id: 1 } });
    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 200);
    const third = await call();
    assert.equal(third.status, 429);
    assert.equal(third.body.kind, 'cap');
    assert.equal(llm.calls.length, 2);
  });
});

test('a finished experiment cannot make more model calls', async () => {
  await withServer({ llm: fakeLlm() }, async (srv) => {
    const { token } = await newRun(srv);
    await srv.request('POST', '/api/ingest', { token, body: { events: [{ type: 'experiment-finish', body: { status: 'finished', finished_at: '2026-12-09T12:01:00Z' } }] } });
    assert.equal((await srv.request('POST', '/api/llm', { token, body: { item_id: 1 } })).status, 409);
  });
});

test('without a model configured, /api/llm answers 503', async () => {
  await withServer({ llm: null }, async (srv) => {
    const { token } = await newRun(srv);
    const res = await srv.request('POST', '/api/llm', { token, body: { item_id: 1 } });
    assert.equal(res.status, 503);
    assert.equal(res.body.kind, 'not_configured'); // the runner stops on this kind
  });
});

test('/api/health names the model new runs use (never the key), or null without one', async () => {
  await withServer({ llm: fakeLlm() }, async (srv) => {
    assert.deepEqual((await srv.request('GET', '/api/health')).body, { ok: true, model: 'fake-model' });
  });
  await withServer({ llm: null }, async (srv) => {
    assert.deepEqual((await srv.request('GET', '/api/health')).body, { ok: true, model: null });
  });
});
