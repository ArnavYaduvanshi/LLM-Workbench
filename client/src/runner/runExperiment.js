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

export async function runExperiment({
  api, datasetId, setup, repeats = MAX_REPEATS, runCode, pacer, note,
  onProgress = () => {}, makeTracer = createTracer,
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
  let crashed = true; // stays true if the loop throws, so the experiment is marked as stopped
  try {
    outer: for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const item of dataset.items) {
        onProgress({ type: 'start', item, repeat });
        const outcome = await runItem({ tracer, item, setup, repeat, strategy, callModel, runCode, pace });
        runs.push({ itemId: item.id, repeat, ...outcome });
        onProgress({ type: 'done', item, repeat, outcome });
        if (outcome.stopRun) {
          stoppedBecause = outcome.error;
          break outer;
        }
      }
    }
    crashed = false;
  } finally {
    tracer.finishExperiment(stoppedBecause || crashed ? 'stopped' : 'finished');
    await tracer.shutdown();
  }
  return { experimentId, runs, stoppedBecause, tracing: tracer.stats() };
}
