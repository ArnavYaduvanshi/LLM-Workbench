// POST /api/llm: one model turn for one dataset item of the token's experiment.
// The client sends only { item_id, followups }. The server builds the system prompt
// (the setup's prompt template + output-format rules) and the first user message
// (the item's task), so the proxy cannot be used as a general chatbot.
import { getExperimentRow, getSetupWithPrompt, getDatasetItem, incrementDailyCounter } from './db.js';
import { formatInstructions, renderTask } from '../client/src/runner/answerFormat.js';
import { LlmError } from './llm/gemini.js';

export const MAX_FOLLOWUPS = 6;
// A follow-up can be the model's own previous reply, so this matches the 20 KB text cap.
export const MAX_FOLLOWUP_CHARS = 20 * 1024;

// followups continue the conversation after the task: assistant, user, assistant, user...
// They must start with an assistant turn and end with a user turn.
function checkFollowups(followups) {
  if (!Array.isArray(followups)) return 'followups must be a list';
  if (followups.length > MAX_FOLLOWUPS) return `at most ${MAX_FOLLOWUPS} followups`;
  if (followups.length % 2 !== 0) return 'followups must end with a user message';
  for (const [i, m] of followups.entries()) {
    const role = i % 2 === 0 ? 'assistant' : 'user';
    if (m?.role !== role) return `followup ${i} must have role "${role}"`;
    if (typeof m.text !== 'string' || m.text === '' || m.text.length > MAX_FOLLOWUP_CHARS) {
      return `followup ${i} text must be 1 to ${MAX_FOLLOWUP_CHARS} characters`;
    }
    if (Object.keys(m).some((k) => k !== 'role' && k !== 'text')) return `followup ${i} has unknown fields`;
  }
  return null;
}

export function llmHandler({ db, llm, dailyCap, now }) {
  return async (req, res) => {
    if (!llm) return res.status(503).json({ error: 'model is not configured on this server', kind: 'not_configured' });

    const body = req.body ?? {};
    if (Object.keys(body).some((k) => k !== 'item_id' && k !== 'followups')) {
      return res.status(400).json({ error: 'body may only contain item_id and followups' });
    }
    if (!Number.isInteger(body.item_id) || body.item_id <= 0) return res.status(400).json({ error: 'item_id must be a positive integer' });
    const followups = body.followups ?? [];
    const followupError = checkFollowups(followups);
    if (followupError) return res.status(400).json({ error: followupError });

    const experiment = getExperimentRow(db, req.experimentId);
    if (experiment.status !== 'running') return res.status(409).json({ error: 'experiment is not running' });
    const setup = experiment.setup_id == null ? undefined : getSetupWithPrompt(db, experiment.setup_id);
    if (!setup) return res.status(400).json({ error: 'experiment has no setup' });
    const item = getDatasetItem(db, body.item_id);
    if (!item || item.dataset_id !== experiment.dataset_id) {
      return res.status(400).json({ error: "item is not in this experiment's dataset" });
    }

    const system = `${setup.template}\n\n${formatInstructions(item.type)}`;
    const messages = [{ role: 'user', text: renderTask(item) }, ...followups];
    // Counted before every call to the provider, retries included, so this matches its daily quota.
    const beforeAttempt = () => incrementDailyCounter(db, 'llm', new Date(now()).toISOString().slice(0, 10), dailyCap);

    try {
      const reply = await llm.complete({ system, messages, beforeAttempt });
      res.json({
        text: reply.text,
        tokens_in: reply.tokensIn,
        tokens_out: reply.tokensOut,
        model: reply.model,
        attempts: reply.attempts ?? [],
        // Returned so the runner can record the exact prompt on the generation observation.
        prompt: { system, messages },
      });
    } catch (err) {
      if (err instanceof LlmError) {
        return res.status(err.status).json({ error: err.message, kind: err.kind, attempts: err.attempts });
      }
      console.error(`llm: unexpected error: ${err?.message}`);
      res.status(500).json({ error: 'model call failed' });
    }
  };
}
