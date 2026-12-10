// Setup B: up to max_attempts tries. After each failure the model sees its previous
// answer and feedback on what failed, then tries again in the same conversation.
// A failed model call (api_error) is not retried here: it ends the item, as in setup A.
import { buildFeedback } from '../feedback.js';

export const retryLoop = {
  kind: 'retry_loop',
  async attempt(ctx) {
    const maxAttempts = ctx.setup.config?.max_attempts ?? 3;
    const followups = [];
    let result;
    let attempts = 0;
    while (attempts < maxAttempts) {
      attempts++;
      const reply = await ctx.generate(followups);
      result = await ctx.grade(reply);
      if (result.passed || attempts === maxAttempts) break;
      followups.push({ role: 'assistant', text: reply.text }, { role: 'user', text: buildFeedback(ctx.item, result) });
    }
    // The score is the last attempt's result, so a run that never passes keeps its last category.
    return { passed: result.passed, category: result.category, error: result.error, observationId: result.observationId, attempts };
  },
};
