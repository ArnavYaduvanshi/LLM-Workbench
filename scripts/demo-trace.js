// Step 3 check: sends one trace with two observations through the real tracing client.
// No model call: the observations are fake, so this costs nothing.
//
// Usage: npm run demo-trace                                   (local server on port 3000)
//        npm run demo-trace -- https://your-app.onrender.com  (deployed server)
import { createTracer } from '../client/src/tracing/client.js';

const baseUrl = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');

// 1. Ask the server for an experiment and its short-lived ingest token.
const res = await fetch(`${baseUrl}/api/experiments`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ note: 'step 3 demo trace' }),
}).catch((err) => {
  console.error(`Could not reach ${baseUrl}: ${err.message}`);
  process.exit(1);
});
if (!res.ok) {
  const body = await res.json().catch(() => ({}));
  console.error(`Could not create experiment: HTTP ${res.status} ${body.error ?? ''}`);
  process.exit(1);
}
const { id: experimentId, token } = await res.json();

// 2. Record one trace with a generation and an evaluator observation.
const tracer = createTracer({ baseUrl, token });
const trace = tracer.startTrace({ name: 'demo: write add(a, b)', input: { task: 'Write add(a, b)' } });

const code = await tracer.observe(
  { traceId: trace.id, type: 'generation', name: 'model turn 1', model: 'fake-model', input: 'Write add(a, b)' },
  async (obs) => {
    obs.set({ tokensIn: 12, tokensOut: 9 });
    return 'function add(a, b) { return a + b; }';
  },
);

await tracer.observe(
  { traceId: trace.id, type: 'evaluator', name: 'run tests', input: code },
  async () => ({ passed: 3, failed: 0 }),
);

trace.end({ output: 'pass' });

// 3. Send everything and report.
await tracer.shutdown();
const stats = tracer.stats();
console.log(`Experiment ${experimentId}, trace ${trace.id}`);
console.log(`Events sent: ${stats.sent}, rejected: ${stats.rejected}, dropped: ${stats.dropped}`);
console.log(`View it at: ${baseUrl}/traces/${trace.id}`);
process.exit(stats.rejected + stats.dropped === 0 ? 0 : 1);
