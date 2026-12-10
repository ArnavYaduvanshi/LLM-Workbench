// Setup A: one model turn, one test run, no feedback.
export const singleShot = {
  kind: 'single_shot',
  async attempt(ctx) {
    const reply = await ctx.generate();
    const result = await ctx.grade(reply);
    return { passed: result.passed, category: result.category, error: result.error, observationId: result.observationId, attempts: 1 };
  },
};
