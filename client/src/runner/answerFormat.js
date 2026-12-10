// The answer contract between the server's prompt and the runner's parser.
// The server adds formatInstructions() after the prompt version's task framing, and the
// runner parses replies with parseCodeAnswer(). Keeping both here means a prompt edit
// cannot silently break parsing.

const CODE_TYPES = ['code_writing', 'bug_fixing'];

export function formatInstructions(type) {
  if (CODE_TYPES.includes(type)) {
    return [
      'Answer format:',
      '- For every file you create or change, write a line "File: <path>" and then the complete file in a ```js code block.',
      '- Write whole files, not diffs. Leave out files you did not change.',
      '- Use CommonJS (require and module.exports), not import/export.',
    ].join('\n');
  }
  return 'Answer format: reply with only the JSON object, with no other text.';
}

// The exact system prompt for an item type: the prompt version's template, then the format
// rules. The server sends this, and the experiment and compare pages show it, so the pages
// always show what the model was given.
export function buildSystemPrompt(template, type) {
  return `${template}\n\n${formatInstructions(type)}`;
}

// The first user message: the task, plus the starter files for code items.
export function renderTask(item) {
  if (!CODE_TYPES.includes(item.type)) return item.input;
  const files = Object.entries(item.starter_files)
    .map(([path, source]) => `File: ${path}\n\`\`\`js\n${source.replace(/\n$/, '')}\n\`\`\``)
    .join('\n\n');
  return `${item.input}\n\nCurrent files:\n\n${files}`;
}

// A "File:" header, tolerating Markdown around it: "File: a.js", "**File:** `a.js`",
// "### File: a.js", "file: ./lib/a.js".
const HEADER = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*file\s*:?\s*(?:\*\*|__)?\s*`?(?:\.\/)?([\w./-]+?\.js)`?\s*(?:\*\*|__)?\s*:?\s*$/i;
// An opening fence with any label: ```, ```js, ```javascript, ```JS, ```js title="a.js".
const FENCE_OPEN = /^\s*```(.*)$/;
const FENCE_CLOSE = /^\s*```\s*$/;
// Fallback when there is no header line: a path written in the fence label.
const PATH_IN_LABEL = /(?:^|[\s"'=:])(?:\.\/)?([\w./-]+\.js)\b/;

// Returns { files: { path: source } } or { error } (which the runner scores as bad_format).
export function parseCodeAnswer(text) {
  if (typeof text !== 'string' || text.trim() === '') return { error: 'empty reply' };
  const lines = text.split(/\r?\n/);
  const files = {};
  let pendingPath = null;
  for (let i = 0; i < lines.length; i++) {
    const header = HEADER.exec(lines[i]);
    if (header) {
      pendingPath = header[1];
      continue;
    }
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) continue;
    const path = pendingPath ?? PATH_IN_LABEL.exec(open[1])?.[1] ?? null;
    const body = [];
    let closed = false;
    for (i++; i < lines.length; i++) {
      if (FENCE_CLOSE.test(lines[i])) {
        closed = true;
        break;
      }
      body.push(lines[i]);
    }
    if (!closed) return { error: 'a code block is not closed (the reply may have been cut off)' };
    if (path) files[path] = `${body.join('\n')}\n`;
    pendingPath = null;
  }
  if (Object.keys(files).length === 0) {
    return { error: 'no "File: <path>" followed by a code block was found' };
  }
  return { files };
}
