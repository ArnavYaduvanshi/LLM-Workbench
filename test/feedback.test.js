// Feedback must help the model without handing it the answer key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFeedback, MAX_FEEDBACK_CHARS } from '../client/src/runner/feedback.js';
import { gradeReply } from '../client/src/runner/runItem.js';
import { DATASET_FILES } from '../server/datasets.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';

const items = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8')).items;
const item = (type) => items.find((i) => i.type === type);
const fileBlocks = (files) => Object.entries(files).map(([p, s]) => `File: ${p}\n\`\`\`js\n${s}\`\`\``).join('\n\n');

test('code feedback lists only the failing tests with their assertion messages', async () => {
  const bugFix = item('bug_fixing');
  // Fix only the addMonths bug, so the tests of the other three bugs still fail.
  const half = { 'dates.js': bugFix.reference_solution['dates.js'] };
  const result = await gradeReply(bugFix, fileBlocks(half), runInNodeSandbox);
  const text = buildFeedback(bugFix, result);
  const failed = result.results.filter((r) => !r.ok);
  assert.match(text, new RegExp(`${failed.length} of ${result.results.length} tests failed`));
  for (const r of failed) assert.ok(text.includes(r.name), r.name);
  for (const r of result.results.filter((x) => x.ok)) assert.ok(!text.includes(`- ${r.name}:`), `passing test listed: ${r.name}`);
  assert.match(text, /expected .*got/);
  assert.match(text, /every file you change written out in full/);
});

test('extraction feedback names wrong fields but never reveals expected values', async () => {
  const extraction = item('extraction');
  const wrong = { ...extraction.expected_json, order_id: 'PO-7780', deliver_by: '2025-11-14', floor: 3 };
  const result = await gradeReply(extraction, JSON.stringify(wrong), runInNodeSandbox);
  const text = buildFeedback(extraction, result);
  assert.match(text, /These fields are wrong: order_id, deliver_by\./);
  assert.match(text, /keys that were not asked for \(floor\)/);
  for (const value of ['PO-7781', '2025-11-16']) assert.ok(!text.includes(value), `leaked ${value}`);
  // Not even fields the model already got right are echoed back as "expected".
  assert.ok(!/expected/i.test(text));
});

test('bad format repeats the format rules', async () => {
  const code = item('code_writing');
  const result = await gradeReply(code, 'function circularRuns() {}', runInNodeSandbox);
  assert.equal(result.category, 'bad_format');
  assert.match(buildFeedback(code, result), /could not be read[\s\S]*File: <path>/);
  const extraction = item('extraction');
  const bad = await gradeReply(extraction, 'The room is Juniper.', runInNodeSandbox);
  assert.match(buildFeedback(extraction, bad), /could not be read[\s\S]*only the JSON object/);
});

test('syntax errors and timeouts get their own messages', () => {
  const code = item('code_writing');
  assert.match(buildFeedback(code, { category: 'syntax_error', error: 'solution.js: SyntaxError: Unexpected token', results: [] }), /does not parse: solution\.js: SyntaxError/);
  assert.match(buildFeedback(code, { category: 'timeout', error: 'killed after 2000 ms', results: [] }), /did not finish in time/);
});

test('feedback is capped, and long lists and logs are cut', () => {
  const code = item('code_writing');
  const results = Array.from({ length: 40 }, (_, i) => ({ name: `test ${i}`, ok: false, error: 'x'.repeat(1000), category: 'wrong_output' }));
  const text = buildFeedback(code, { category: 'wrong_output', results, logs: 'y'.repeat(5000) });
  assert.ok(text.length <= MAX_FEEDBACK_CHARS + 1);
  assert.match(text, /40 of 40 tests failed/);
  assert.ok(!text.includes('test 39:'));
});
