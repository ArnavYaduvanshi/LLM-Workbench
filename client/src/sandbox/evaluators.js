// Evaluator factory: builds the checker for a dataset item from its type.
// runCode is the sandbox runner to use (the browser Worker, or the Node runner in tests).
import { deepEqual } from './harness.js';

const CODE_TYPES = ['code_writing', 'bug_fixing'];

// Why a run failed. Stored on its score (scores.category); null means it passed.
export const FAILURE_CATEGORIES = [
  'syntax_error', 'runtime_error', 'wrong_output', 'timeout', 'bad_format', 'step_limit', 'api_error',
];

export const MATCH_MODES = ['text', 'exact'];

// Models often wrap JSON in a Markdown fence (```json ... ```). If the WHOLE answer is
// one fenced block, return what is inside it; otherwise return the text unchanged, so
// prose around the JSON still counts as bad_format (the prompt asks for JSON only).
export function stripCodeFence(text) {
  const match = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/.exec(text);
  return match ? match[1] : text;
}

// Strings are compared in Unicode NFC form in both modes, so "á" typed as one character and
// "a" + a combining accent are equal. Accents are still required: "Tomas" is not "Tomás".
// "text": strings compared ignoring case, leading/trailing space and repeated spaces.
// "exact": the value must match exactly (used for formats the prompt states, and numbers).
const nfc = (v) => (typeof v === 'string' ? v.normalize('NFC') : v);
const normalizeText = (s) => nfc(s).trim().replace(/\s+/g, ' ').toLowerCase();
function fieldMatches(actual, expected, mode) {
  if (mode === 'text') {
    return typeof actual === 'string' && typeof expected === 'string' && normalizeText(actual) === normalizeText(expected);
  }
  return deepEqual(nfc(actual), nfc(expected));
}

// Extraction: the answer is JSON text. rules is [{ field, match }], one per expected key.
// Each rule is one check, and extra keys fail.
export function checkExtraction(answerText, expected, rules) {
  let answer;
  try {
    answer = JSON.parse(stripCodeFence(answerText));
  } catch {
    return { passed: false, category: 'bad_format', results: [], logs: '', error: 'answer is not valid JSON' };
  }
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
    return { passed: false, category: 'bad_format', results: [], logs: '', error: 'answer must be a JSON object' };
  }
  const results = rules.map(({ field, match }) => {
    const ok = fieldMatches(answer[field], expected[field], match);
    const how = match === 'text' ? ' (ignoring case and spacing)' : '';
    return { name: field, ok, error: ok ? null : `expected ${JSON.stringify(expected[field])}${how}, got ${JSON.stringify(answer[field])}` };
  });
  const extra = Object.keys(answer).filter((key) => !(key in expected));
  if (extra.length > 0) results.push({ name: 'no extra keys', ok: false, error: `unexpected keys: ${extra.join(', ')}` });
  const passed = results.every((r) => r.ok);
  return { passed, category: passed ? null : 'wrong_output', results, logs: '' };
}

// Returns evaluate(candidate) -> Promise<result>.
// Code items: candidate is a file map laid over the starter files.
// Extraction items: candidate is the answer text.
export function createEvaluator(item, runCode) {
  if (CODE_TYPES.includes(item.type)) {
    return (files) => runCode({ files: { ...item.starter_files, ...files }, tests: item.tests });
  }
  if (item.type === 'extraction') {
    return async (answerText) => checkExtraction(answerText, item.expected_json, item.tests);
  }
  throw new Error(`no evaluator for item type ${item.type}`);
}

// An item is valid only if its starter fails and its reference solution passes.
// For extraction the "starter" is a plausible but wrong answer in starter_files["answer.json"].
export async function validateItem(item, runCode) {
  const evaluate = createEvaluator(item, runCode);
  const isCode = CODE_TYPES.includes(item.type);
  const starter = await evaluate(isCode ? {} : item.starter_files['answer.json']);
  const reference = await evaluate(item.reference_solution);
  const problems = [];
  if (starter.passed) problems.push('starter passes its tests (the tests do not catch the problem)');
  if (!reference.passed) problems.push(`reference solution fails (${reference.category})`);
  return { ok: problems.length === 0, problems, starter, reference };
}
