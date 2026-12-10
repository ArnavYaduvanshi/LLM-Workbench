// The lifecycle of one item run, shared by every setup (Template Method):
//   open trace -> setup.attempt(ctx) -> score -> close trace.
// A setup (Strategy) only decides what happens inside attempt(), using the ctx helpers.
import { ApiError } from './api.js';
import { parseCodeAnswer } from './answerFormat.js';
import { createEvaluator } from '../sandbox/evaluators.js';

// Grade one reply: parse it, then run the item's checker.
export async function gradeReply(item, replyText, runCode) {
  const evaluate = createEvaluator(item, runCode);
  if (item.type === 'extraction') return evaluate(replyText);
  const parsed = parseCodeAnswer(replyText);
  if (parsed.error) return { passed: false, category: 'bad_format', results: [], logs: '', error: parsed.error };
  return evaluate(parsed.files);
}

// When a model call needed more than one attempt (a retry after a 5xx, network error or
// short rate limit), each attempt becomes a child of the generation, so retries are visible.
// Children carry no tokens: those stay on the generation, so totals are not counted twice.
function recordAttempts(tracer, traceId, generation, attempts) {
  if (!Array.isArray(attempts) || attempts.length < 2) return;
  attempts.forEach((a, i) => {
    const startedAt = generation.startedAt + (a.at_ms ?? 0);
    const child = tracer.startObservation({
      traceId, parentId: generation.id, type: 'generation', startedAt,
      name: `provider attempt ${i + 1}: ${a.outcome}${a.status ? ` (HTTP ${a.status})` : ''}`,
    });
    child.end({ status: a.outcome === 'ok' ? 'ok' : 'error', output: a.outcome, latencyMs: a.ms, endedAt: startedAt + (a.ms ?? 0) });
  });
}

// Errors that mean later calls would fail too, so the whole run should stop.
const STOPS_RUN = ['cap', 'rate_limit', 'not_configured'];

// callModel(itemId, followups) -> { text, tokens_in, tokens_out, model, prompt }
// runCode(job) -> sandbox result
// pace() waits for the rate limit. It runs before the trace opens and between model turns,
// never inside an observation, so rate-limit waits do not count as model latency.
// Returns { passed, category, error?, observationId?, attempts?, stopRun }.
export async function runItem({ tracer, item, setup, repeat, strategy, callModel, runCode, pace = async () => {} }) {
  await pace();
  const trace = tracer.startTrace({
    name: `item ${item.id} (${item.type}), repeat ${repeat}`,
    input: item.input,
    datasetItemId: item.id,
    metadata: {
      dataset_item_id: item.id, item_type: item.type, repeat,
      setup: setup.name, setup_kind: setup.kind, prompt: `${setup.prompt_name} v${setup.prompt_version}`,
    },
  });

  let turn = 0;
  const ctx = {
    item,
    setup,
    // One model turn, recorded as a generation observation with the exact prompt the server built.
    // Returns the reply plus generationId, so grade() can nest its evaluator under it.
    generate: async (followups = []) => {
      if (turn > 0) await pace();
      return tracer.observe(
        { traceId: trace.id, type: 'generation', name: `attempt ${++turn}`, input: { item_id: item.id, followups } },
        async (obs) => {
          let reply;
          try {
            reply = await callModel(item.id, followups);
          } catch (err) {
            recordAttempts(tracer, trace.id, obs, err.attempts);
            throw err;
          }
          recordAttempts(tracer, trace.id, obs, reply.attempts);
          // Latency is the successful attempt as timed by the server, not failed attempts or backoff.
          const success = reply.attempts?.at(-1);
          obs.set({
            input: reply.prompt, model: reply.model, tokensIn: reply.tokens_in, tokensOut: reply.tokens_out,
            output: reply.text, ...(success?.outcome === 'ok' ? { latencyMs: success.ms } : {}),
          });
          return { ...reply, generationId: obs.id };
        },
      );
    },
    // Parse and test one reply in the sandbox, recorded as an evaluator observation under the
    // generation it grades, so each test run is visibly tied to the answer it checked.
    grade: (reply) =>
      tracer.observe(
        { traceId: trace.id, parentId: reply.generationId, type: 'evaluator', name: 'run tests', input: reply.text },
        async (obs) => {
          const result = await gradeReply(item, reply.text, runCode);
          return { ...result, observationId: obs.id };
        },
      ),
  };

  let outcome;
  try {
    outcome = await strategy.attempt(ctx);
  } catch (err) {
    if (!(err instanceof ApiError)) {
      // A bug in the runner, not a model failure: close the trace and let it surface.
      trace.end({ output: `runner error: ${err?.message}`, status: 'error' });
      throw err;
    }
    outcome = { passed: false, category: 'api_error', error: err.message, errorKind: err.kind, stopRun: STOPS_RUN.includes(err.kind) };
  }

  tracer.score({
    traceId: trace.id,
    observationId: outcome.observationId,
    name: 'pass',
    value: outcome.passed ? 1 : 0,
    category: outcome.passed ? null : outcome.category,
    comment: outcome.error ?? null,
  });
  trace.end({
    output: { passed: outcome.passed, category: outcome.passed ? null : outcome.category },
    status: outcome.category === 'api_error' ? 'error' : 'ok',
  });
  return { stopRun: false, ...outcome };
}
