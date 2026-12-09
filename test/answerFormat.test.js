// The parser decides bad_format. Too strict and good answers fail; too loose and junk passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCodeAnswer, renderTask, formatInstructions } from '../client/src/runner/answerFormat.js';

const code = 'module.exports = 1;';

test('reads "File:" blocks with any fence label', () => {
  for (const label of ['js', 'javascript', 'JS', 'JavaScript', '', 'js title="x"']) {
    const parsed = parseCodeAnswer(`File: a.js\n\`\`\`${label}\n${code}\n\`\`\``);
    assert.deepEqual(parsed, { files: { 'a.js': `${code}\n` } }, `label "${label}"`);
  }
});

test('tolerates Markdown around the File header', () => {
  for (const header of ['File: a.js', '**File:** a.js', '**File: a.js**', '### File: a.js', 'file: `a.js`', 'File: ./a.js', 'File a.js', 'File: a.js:']) {
    const parsed = parseCodeAnswer(`${header}\n\`\`\`js\n${code}\n\`\`\``);
    assert.deepEqual(Object.keys(parsed.files ?? {}), ['a.js'], `header "${header}"`);
  }
});

test('reads several files, with prose between them, and keeps folders', () => {
  const reply = [
    'I fixed two bugs.',
    'File: clock.js',
    '```js',
    'const a = 1;',
    '',
    'module.exports = a;',
    '```',
    'And the timetable:',
    'File: lib/timetable.js',
    '```javascript',
    'module.exports = 2;',
    '```',
  ].join('\n');
  assert.deepEqual(parseCodeAnswer(reply).files, {
    'clock.js': 'const a = 1;\n\nmodule.exports = a;\n',
    'lib/timetable.js': 'module.exports = 2;\n',
  });
});

test('falls back to a path in the fence label when there is no header', () => {
  assert.deepEqual(Object.keys(parseCodeAnswer('```js solution.js\nx\n```').files), ['solution.js']);
  assert.deepEqual(Object.keys(parseCodeAnswer('```js title="solution.js"\nx\n```').files), ['solution.js']);
});

test('Windows line endings work', () => {
  assert.deepEqual(parseCodeAnswer('File: a.js\r\n```js\r\nx\r\n```\r\n').files, { 'a.js': 'x\n' });
});

test('replies without file blocks are errors (scored as bad_format)', () => {
  assert.match(parseCodeAnswer('').error, /empty/);
  assert.match(parseCodeAnswer('function add(a, b) { return a + b; }').error, /no "File/);
  assert.match(parseCodeAnswer('```js\nno name for this file\n```').error, /no "File/);
  assert.match(parseCodeAnswer('File: a.js\n```js\ncut off here').error, /not closed/);
});

test('a header applies only to the next block', () => {
  const parsed = parseCodeAnswer('File: a.js\n```js\n1\n```\n```js\nunnamed\n```');
  assert.deepEqual(Object.keys(parsed.files), ['a.js']);
});

test('renderTask shows code items their starter files in the same format the parser reads', () => {
  const item = { type: 'bug_fixing', input: 'Fix it.', starter_files: { 'a.js': 'module.exports = 1;\n' } };
  const task = renderTask(item);
  assert.ok(task.startsWith('Fix it.'));
  assert.deepEqual(parseCodeAnswer(task).files, { 'a.js': 'module.exports = 1;\n' });
  assert.equal(renderTask({ type: 'extraction', input: 'Read this.', starter_files: { 'answer.json': '{}' } }), 'Read this.');
});

test('format instructions differ by item type', () => {
  assert.match(formatInstructions('bug_fixing'), /File: <path>/);
  assert.match(formatInstructions('extraction'), /only the JSON object/);
});
