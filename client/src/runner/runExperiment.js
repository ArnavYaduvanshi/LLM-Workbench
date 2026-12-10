// Runs one experiment: every item of a dataset, `repeats` times, under one setup.
// Repeats are the outer loop, so a run that stops early still covers every item evenly.
import { createTracer } from '../tracing/client.js';
import { runItem } from './runItem.js';
import { singleShot } from './setups/singleShot.js';
import { retryLoop } from './setups/retryLoop.js';

// Setups share one interface (Strategy). Adding a setup means adding an entry here.
export const STRATEGIES = { [singleShot.kind]: singleShot, [retryLoop.kind]: retryLoop };

// Most model calls one item run can make under a setup (for the call estimate on /run).
export const maxCallsPerRun = (setup) => (setup.kind === 'retry_loop' ? setup.config?.max_attempts ?? 3 : 1);

export const MAX_REPEATS = 3;

// When the provider rate-limits a call for longer than the server will wait, the item run ends
// as api_error (not counted). The runner then waits outside any trace and runs the same item and
// repeat again as a new trace, up to RATE_LIMIT_RETRIES times, before it stops the experiment.
export const RATE_LIMIT_WAIT_MS = 60_000;
export const RATE_LIMIT_RETRIES = 3;

export async function runExperiment({
  api, datasetId, setup, repeats = MAX_REPEATS, runCode, pacer, note,
  onProgress = () => {}, makeTracer = createTracer,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const strategy = STRATEGIES[setup.kind];
  if (!strategy) throw new Error(`setup kind "${setup.kind}" is not implemented yet`);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) throw new Error(`repeats must be 1 to ${MAX_REPEATS}`);

  const dataset = await api.getDataset(datasetId);
  const { id: experimentId, token } = await api.createExperiment({ dataset_id: datasetId, setup_id: setup.id, note });
  onProgress({ type: 'experiment', experimentId, total: dataset.items.length * repeats });

  const tracer = makeTracer({ baseUrl: api.baseUrl, token });
  const callModel = (itemId, followups) => api.callLlm(token, itemId, followups);
  const pace = () => pacer.wait();

  const runs = [];
  let stoppedBecause = null;
  let stopKind = null;
  let crashed = true; // stays true if the loop throws, so the experiment is marked as stopped
  try {
    outer: for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const item of dataset.items) {
        onProgress({ type: 'start', item, repeat });
        let outcome;
        for (let retry = 1; ; retry++) {
          outcome = await runItem({ tracer, item, setup, repeat, strategy, callModel, runCode, pace });
          runs.push({ itemId: item.id, repeat, ...outcome });
          if (outcome.errorKind !== 'rate_limit' || retry > RATE_LIMIT_RETRIES) break;
          onProgress({ type: 'rate_limited', item, repeat, retry, of: RATE_LIMIT_RETRIES, waitMs: RATE_LIMIT_WAIT_MS });
          await sleep(RATE_LIMIT_WAIT_MS); // between traces, so the wait is in no observation
        }
        onProgress({ type: 'done', item, repeat, outcome });
        if (outcome.stopRun) {
          stoppedBecause = outcome.error;
          stopKind = outcome.errorKind;
          break outer;
        }
      }
    }
    crashed = false;
  } finally {
    tracer.finishExperiment(stoppedBecause || crashed ? 'stopped' : 'finished');
    await tracer.shutdown();
  }
  return { experimentId, runs, stoppedBecause, stopKind, tracing: tracer.stats() };
}
