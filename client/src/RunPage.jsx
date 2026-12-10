import { useEffect, useState } from 'react';
import { createApi, createPacer } from './runner/api.js';
import { runExperiment, STRATEGIES, MAX_REPEATS, maxCallsPerRun } from './runner/runExperiment.js';
import { runInSandbox } from './sandbox/runInSandbox.js';

// The free tier allows 5 model calls a minute; 13 s apart leaves a margin.
const MIN_CALL_INTERVAL_MS = 13_000;
const DATASET_ID = 1;

export default function RunPage() {
  const [setups, setSetups] = useState(null);
  const [setupId, setSetupId] = useState(null);
  const [repeats, setRepeats] = useState(MAX_REPEATS);
  const [dataset, setDataset] = useState(null);
  const [log, setLog] = useState([]);
  const [state, setState] = useState({ running: false, experimentId: null, total: 0, done: 0, error: null, result: null });

  useEffect(() => {
    const api = createApi();
    Promise.all([api.listSetups(), api.getDataset(DATASET_ID)])
      .then(([list, ds]) => {
        const runnable = list.filter((s) => STRATEGIES[s.kind]);
        setSetups(runnable);
        setSetupId(runnable[0]?.id ?? null);
        setDataset(ds);
      })
      .catch((err) => setState((s) => ({ ...s, error: `Could not load the setups and dataset: ${err.message}` })));
  }, []);

  const selected = setups?.find((s) => s.id === setupId);
  const callsPerRun = selected ? maxCallsPerRun(selected) : 1;
  const calls = dataset ? dataset.items.length * repeats * callsPerRun : 0;

  async function start() {
    const setup = selected;
    setLog([]);
    setState({ running: true, experimentId: null, total: dataset.items.length * repeats, done: 0, error: null, result: null });
    const add = (line) => setLog((l) => [...l, line]);
    try {
      const result = await runExperiment({
        api: createApi(),
        datasetId: DATASET_ID,
        setup,
        repeats,
        runCode: runInSandbox,
        pacer: createPacer(MIN_CALL_INTERVAL_MS),
        note: `${setup.name}, ${repeats} repeat(s), started from /run`,
        onProgress: (e) => {
          if (e.type === 'experiment') setState((s) => ({ ...s, experimentId: e.experimentId }));
          if (e.type === 'start') add(`item ${e.item.id}, repeat ${e.repeat}: running…`);
          if (e.type === 'done') {
            const o = e.outcome;
            const tries = o.attempts > 1 ? ` after ${o.attempts} attempts` : '';
            add(`item ${e.item.id}, repeat ${e.repeat}: ${o.passed ? 'PASS' : `fail (${o.category})`}${tries}${o.error ? ` ${o.error}` : ''}`);
            setState((s) => ({ ...s, done: s.done + 1 }));
          }
        },
      });
      setState((s) => ({ ...s, running: false, result }));
    } catch (err) {
      setState((s) => ({ ...s, running: false, error: err.message }));
    }
  }

  if (!setups) return state.error ? <p className="error">{state.error}</p> : <p>Loading…</p>;

  return (
    <section>
      <h2>Run an experiment</h2>
      <p className="meta">
        Runs every item of dataset {dataset?.name} in this browser, with code tested in the Worker sandbox.
        Keep this tab open until it finishes. Model calls are spaced {MIN_CALL_INTERVAL_MS / 1000} s apart, and
        the server stops at its daily model call limit.
      </p>
      <p>
        <label>
          Setup{' '}
          <select value={setupId ?? ''} onChange={(e) => setSetupId(Number(e.target.value))} disabled={state.running}>
            {setups.map((s) => (
              <option key={s.id} value={s.id}>{s.name} (prompt {s.prompt_name} v{s.prompt_version})</option>
            ))}
          </select>
        </label>{' '}
        <label>
          Repeats{' '}
          <select value={repeats} onChange={(e) => setRepeats(Number(e.target.value))} disabled={state.running}>
            {Array.from({ length: MAX_REPEATS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>{' '}
        <button onClick={start} disabled={state.running || !setupId}>
          {state.running ? 'Running…' : `Run (${callsPerRun > 1 ? 'up to ' : ''}${calls} model calls)`}
        </button>
      </p>

      {state.experimentId && (
        <p>
          Experiment <a href={`/experiments/${state.experimentId}`}>#{state.experimentId}</a>: {state.done} of {state.total} runs done
          {state.result && (state.result.stoppedBecause ? `, stopped early: ${state.result.stoppedBecause}` : ', finished')}
        </p>
      )}
      {state.result && state.result.tracing.dropped + state.result.tracing.rejected > 0 && (
        <p className="error">
          Tracing lost {state.result.tracing.dropped} event(s) and the server rejected {state.result.tracing.rejected}.
        </p>
      )}
      {state.error && <p className="error">Run failed: {state.error}</p>}
      {log.length > 0 && <pre>{log.join('\n')}</pre>}
    </section>
  );
}
