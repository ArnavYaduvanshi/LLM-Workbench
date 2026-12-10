// Feedback for setup B: turns a failed grading result into the next user message.
// It lives in code (not in the prompt version), like the output format, so the A/B
// comparison changes only one thing: whether the model sees its failures.
//
// Rule: never reveal the answer key. Code items show failing test names and assertion
// messages (what a developer sees from a failing test). Extraction items only name the
// wrong fields, because "expected X" there IS the answer and B would just copy it.
import { formatInstructions } from './answerFormat.js';

export const MAX_FEEDBACK_CHARS = 4000;
const MAX_LINE_CHARS = 300;
const MAX_FAILURES_LISTED = 10;
const MAX_LOG_CHARS = 500;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

function codeFeedback(item, result) {
  switch (result.category) {
    case 'bad_format':
      return [`Your answer could not be read: ${result.error}.`, formatInstructions(item.type)];
    case 'syntax_error':
      return [`Your code does not parse: ${clip(result.error ?? '', MAX_LINE_CHARS)}`];
    case 'timeout':
      return ['Your code did not finish in time (for example, it loops forever).'];
    default: {
      const failed = result.results.filter((r) => !r.ok);
      const lines = failed.slice(0, MAX_FAILURES_LISTED).map((r) => `- ${r.name}: ${clip(r.error ?? 'failed', MAX_LINE_CHARS)}`);
      if (failed.length > MAX_FAILURES_LISTED) lines.push(`- …and ${failed.length - MAX_FAILURES_LISTED} more`);
      const parts = [`${failed.length} of ${result.results.length} tests failed:`, lines.join('\n')];
      if (result.logs?.trim()) parts.push(`Console output:\n${clip(result.logs.trim(), MAX_LOG_CHARS)}`);
      return parts;
    }
  }
}

function extractionFeedback(item, result) {
  if (result.category === 'bad_format') {
    return [`Your answer could not be read: ${result.error}.`, formatInstructions(item.type)];
  }
  const wrongFields = result.results.filter((r) => !r.ok && r.name !== 'no extra keys').map((r) => r.name);
  const extra = result.results.find((r) => r.name === 'no extra keys' && !r.ok);
  const parts = [];
  if (wrongFields.length > 0) parts.push(`These fields are wrong: ${wrongFields.join(', ')}. Check the email thread again.`);
  if (extra) parts.push(`Your answer has keys that were not asked for (${clip(extra.error.replace(/^unexpected keys: /, ''), MAX_LINE_CHARS)}). Use exactly the keys listed in the task.`);
  return parts;
}

export function buildFeedback(item, result) {
  const isExtraction = item.type === 'extraction';
  const body = isExtraction ? extractionFeedback(item, result) : codeFeedback(item, result);
  const closing = isExtraction
    ? 'Reply with the corrected JSON object only.'
    : 'Fix the problem and answer again in the same format, with every file you change written out in full.';
  const text = ['Your answer did not pass.', ...body, closing].join('\n\n');
  return clip(text, MAX_FEEDBACK_CHARS);
}
