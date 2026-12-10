import { useState } from 'react';
import { buildSystemPrompt } from './runner/answerFormat.js';
import { markChangedLines, promptLabel } from './format.js';

export const TASK_TYPES = [
  ['code_writing', 'Code writing'],
  ['bug_fixing', 'Bug fixing'],
  ['extraction', 'Extraction'],
];

// Buttons to pick the task type whose system prompt is shown.
export function TypeSwitch({ value, onChange }) {
  return (
    <p className="switch" role="group" aria-label="Task type">
      {TASK_TYPES.map(([type, label]) => (
        <button key={type} type="button" className={type === value ? 'on' : undefined} onClick={() => onChange(type)}>{label}</button>
      ))}
    </p>
  );
}

// The exact system prompt one prompt version gives for one task type. Lines missing from the
// other version are marked (added in green, or removed in red when kind is 'removed').
export function SystemPrompt({ prompt, type, other, kind = 'added' }) {
  const lines = other ? markChangedLines(buildSystemPrompt(prompt.template, type), buildSystemPrompt(other.template, type)) : null;
  return (
    <div className="prompt">
      <div className="prompt-title">Prompt {promptLabel(prompt.name, prompt.version, prompt.label)}</div>
      <pre>
        {lines
          ? lines.map((l, i) => (
            <span key={i} className={l.changed ? `line-${kind}` : undefined}>{l.text}{i < lines.length - 1 ? '\n' : ''}</span>
          ))
          : buildSystemPrompt(prompt.template, type)}
      </pre>
    </div>
  );
}

// One prompt with a type switch, marking what it adds to base (the previous version), if any.
export function PromptPanel({ prompt, base }) {
  const [type, setType] = useState('code_writing');
  return (
    <section className="panel">
      <h3>System prompt</h3>
      <TypeSwitch value={type} onChange={setType} />
      <SystemPrompt prompt={prompt} type={type} other={base} />
      <p className="meta">
        Exactly what the model received as the system prompt for this task type: the prompt version's text, then the
        answer-format rules.{base && ` Highlighted lines are new since ${promptLabel(base.name, base.version, base.label)}.`}{' '}
        The user message is the item's task, shown on each trace page.
      </p>
    </section>
  );
}
