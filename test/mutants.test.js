// Do the tests catch plausible wrong answers? Each mutant is the reference solution with one
// mistake in it: a find/replace, or (for bug-fixing items) one file put back to its buggy
// starter version, so each planted bug is checked on its own. Every mutant must fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DATASET_FILES } from '../server/datasets.js';
import { createEvaluator } from '../client/src/sandbox/evaluators.js';
import { runInNodeSandbox } from './support/nodeSandbox.js';

const dataset = JSON.parse(fs.readFileSync(DATASET_FILES[0], 'utf8'));
const S = 'solution.js';

// [item id, what is wrong, file, find, replace] or [item id, what is wrong, file] (= starter file)
const MUTANTS = [
  [1, 'no wrap-around merge', S, 'runs.length > 1 &&', 'false &&'],
  [1, 'walks UTF-16 units', S, 'for (const ch of s)', 'for (const ch of s.split(""))'],
  [1, 'merges into the last run', S, 'runs[0][1] += runs.pop()[1];', 'runs[runs.length - 1][1] += runs.shift()[1];'],
  [1, 'compares case-insensitively', S, 'last[0] === ch', 'last[0].toLowerCase() === ch.toLowerCase()'],

  [4, 'strict < for the width', S, '<= width', '< width'],
  [4, 'skips empty paragraphs', S, "lines.push('');\n      continue;", 'continue;'],
  [4, 'drops the last line', S, '    lines.push(line);\n  }\n  return', '  }\n  return'],
  [4, 'keeps repeated spaces', S, ".split(' ').filter(Boolean)", ".split(' ')"],

  [5, 'keeps "" doubled', S, "field += '\"';", "field += '\"\"';"],
  [5, 'a quote anywhere starts quoting', S, "!fieldStarted && ch === '\"'", "ch === '\"'"],
  [5, 'always adds a final row', S, 'if (row.length > 0 || fieldStarted)', 'if (true)'],
  [5, 'a lone \\r is a line break', S, "(text[at] === '\\r' && text[at + 1] === '\\n')", "text[at] === '\\r'"],
  [5, 'no check after a closing quote', S, "throw new Error('bad quote: text after a closing quote');", ''],

  [10, '^ groups left to right', S, "return { op: '^', a: base, b: parseUnary() };", "return { op: '^', a: base, b: parseAtom() };"],
  [10, '-2^2 is (-2)^2', S, "return { neg: parseUnary() };", "const inner = parseUnary(); return inner.op === '^' ? { op: '^', a: { neg: inner.a }, b: inner.b } : { neg: inner };"],
  [10, 'no division-by-zero check', S, "if (b === 0) throw new Error('division by zero');", ''],
  [10, 'ignores leftover tokens', S, 'if (pos < tokens.length) fail', 'if (false) fail'],
  [10, 'no decimals', S, '/^[0-9]+(\\.[0-9]+)?/', '/^[0-9]+/'],

  [2, 'addMonths overflows into the next month', 'dates.js'],
  [2, 'normalize mutates its input', 'rules.js'],
  [2, 'monthly series drifts', 'series.js'],
  [2, 'Saturday moves one day', 'schedule.js'],

  [6, 'floors cents', 'money.js'],
  [6, 'applies codes in name order', 'discounts.js'],
  [6, 'rewrites the caller\'s lines', 'cart.js'],

  [7, 'expires one tick late', 'expiry.js'],
  [7, 'get does not refresh recency', 'cache.js', '    entries.delete(key);\n    if (isExpired', '    if (isExpired'],
  [7, 'size counts expired entries', 'cache.js', '    let live = 0;\n    for (const e of entries.values()) if (!isExpired(e, now(), ttlMs)) live++;\n    return live;', '    return entries.size;'],

  [11, 'no id tie-break', 'order.js'],
  [11, 'cursor splits on every |', 'cursor.js'],
  [11, 'sorts the caller\'s array', 'pages.js', '[...items].sort', 'items.sort'],
  [11, 'next is set when the last page is exactly full', 'pages.js', 'start + limit < feed.length', 'page.length === limit'],
];

for (const [id, name, file, find, replace] of MUTANTS) {
  test(`item ${id} rejects a mutant: ${name}`, async () => {
    const item = dataset.items.find((i) => i.id === id);
    const reference = item.reference_solution[file];
    let mutated;
    if (find === undefined) {
      mutated = item.starter_files[file];
      assert.notEqual(mutated, reference, 'starter file is the same as the reference');
    } else {
      // The find text must occur exactly once, or the mutant would silently be the reference.
      assert.equal(reference.split(find).length, 2, `find text not found once in ${file}`);
      mutated = reference.replace(find, () => replace);
    }
    const result = await createEvaluator(item, runInNodeSandbox)({ ...item.reference_solution, [file]: mutated });
    assert.equal(result.passed, false, `the tests pass on this mutant`);
    assert.notEqual(result.category, 'syntax_error', 'the mutant does not even parse');
  });
}

test('every code item has at least one mutant', () => {
  const covered = new Set(MUTANTS.map((m) => m[0]));
  for (const item of dataset.items) if (item.type !== 'extraction') assert.ok(covered.has(item.id), `item ${item.id}`);
});
