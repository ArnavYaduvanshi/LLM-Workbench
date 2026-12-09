// Evaluator factory: builds the checker for a dataset item from its type.
// runCode is the sandbox runner to use (the browser Worker, or the Node runner in tests).
import { deepEqual } from './harness.js';

const CODE_TYPES = ['code_writing', 'bug_fixing'];

// Extraction: the answer is JSON text. Each expected key is one check, and extra keys fail.
export function checkExtraction(answerText, expected) {
  let answer;
  try {
    answer = JSON.parse(answerText);
  } catch {
    return { passed: false, category: 'bad_format', results: [], logs: '', error: 'answer is not valid JSON' };
  }
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
    return { passed: false, category: 'bad_format', results: [], logs: '', error: 'answer must be a JSON object' };
  }
  const results = Object.keys(expected).map((key) => {
    const ok = deepEqual(answer[key], expected[key]);
    return { name: key, ok, error: ok ? null : `expected ${JSON.stringify(expected[key])}, got ${JSON.stringify(answer[key])}` };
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
    return async (answerText) => checkExtraction(answerText, item.expected_json);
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
