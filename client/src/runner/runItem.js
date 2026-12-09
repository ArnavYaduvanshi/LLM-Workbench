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

// Errors that mean later calls would fail too, so the whole run should stop.
const STOPS_RUN = ['cap', 'rate_limit'];

// callModel(itemId, followups) -> { text, tokens_in, tokens_out, model, prompt }
// runCode(job) -> sandbox result
// pace() waits for the rate limit. It runs before the trace opens and between model turns,
// never inside an observation, so rate-limit waits do not count as model latency.
// Returns { passed, category, error?, observationId?, stopRun }.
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
    // One model turn, recorded as a generation observation with the exact prompt the server built.
    generate: async (followups = []) => {
      if (turn > 0) await pace();
      return tracer.observe(
        { traceId: trace.id, type: 'generation', name: `model turn ${++turn}`, input: { item_id: item.id, followups } },
        async (obs) => {
          const reply = await callModel(item.id, followups);
          obs.set({ input: reply.prompt, model: reply.model, tokensIn: reply.tokens_in, tokensOut: reply.tokens_out, output: reply.text });
          return reply;
        },
      );
    },
    // Parse and test one reply in the sandbox, recorded as an evaluator observation.
    grade: (replyText) =>
      tracer.observe({ traceId: trace.id, type: 'evaluator', name: 'run tests', input: replyText }, async (obs) => {
        const result = await gradeReply(item, replyText, runCode);
        return { ...result, observationId: obs.id };
      }),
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
    outcome = { passed: false, category: 'api_error', error: err.message, stopRun: STOPS_RUN.includes(err.kind) };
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
