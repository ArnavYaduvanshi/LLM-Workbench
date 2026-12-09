import { useCallback, useEffect, useState } from 'react';
import { runInSandbox } from './sandbox/runInSandbox.js';
import { validateItem } from './sandbox/evaluators.js';
import { PROBES, probePassed } from './sandbox/probes.js';

// Runs in this browser, in the real Worker sandbox:
//  1. every dataset item: starter must fail, reference must pass;
//  2. probes that try to escape or hang the sandbox.
// It runs once on load (no model calls, nothing is stored).
export default function SandboxPage() {
  const [items, setItems] = useState(null);
  const [probes, setProbes] = useState(null);
  const [error, setError] = useState(null);
  const [running, setRunning] = useState(false);

  const runAll = useCallback(async () => {
    setRunning(true);
    setError(null);
    setItems(null);
    setProbes(null);
    try {
      const list = await fetchJson('/api/datasets');
      const itemRows = [];
      for (const { id } of list.datasets) {
        const dataset = await fetchJson(`/api/datasets/${id}`);
        for (const item of dataset.items) {
          itemRows.push({ dataset: dataset.name, item, validation: await validateItem(item, runInSandbox) });
        }
      }
      setItems(itemRows);

      const probeRows = [];
      for (const probe of PROBES) {
        const started = performance.now();
        const result = await runInSandbox(probe.job);
        probeRows.push({ probe, result, ok: probePassed(probe, result), ms: Math.round(performance.now() - started) });
      }
      setProbes(probeRows);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => {
    runAll();
  }, [runAll]);

  const allOk = items && probes && items.every((r) => r.validation.ok) && probes.every((r) => r.ok);

  return (
    <section>
      <h2>Sandbox checks</h2>
      <p className="meta">
        Runs in this browser's Worker sandbox. {running ? 'Running…' : <button onClick={runAll}>Run again</button>}
      </p>
      {error && <p className="error">Could not run checks: {error}</p>}
      {items && probes && (
        <p id="sandbox-summary" className={allOk ? 'status-ok' : 'status-error'}>
          {allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}
        </p>
      )}

      <h3>Dataset items</h3>
      {items ? (
        <table>
          <thead>
            <tr><th>Item</th><th>Type</th><th>Starter (must fail)</th><th>Reference (must pass)</th><th>Valid</th></tr>
          </thead>
          <tbody>
            {items.map(({ dataset, item, validation }) => (
              <tr key={item.id}>
                <td>{dataset} #{item.id}</td>
                <td>{item.type}</td>
                <td>{describe(validation.starter)}</td>
                <td>{describe(validation.reference)}</td>
                <td className={validation.ok ? 'status-ok' : 'status-error'}>
                  {validation.ok ? 'valid' : validation.problems.join('; ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>…</p>
      )}

      <h3>Probes</h3>
      {probes ? (
        <table>
          <thead>
            <tr><th>Probe</th><th>Expected</th><th>Got</th><th>Time</th><th>Detail</th></tr>
          </thead>
          <tbody>
            {probes.map(({ probe, result, ok, ms }) => (
              <tr key={probe.name}>
                <td>{probe.name}</td>
                <td>{probe.expect}</td>
                <td className={ok ? 'status-ok' : 'status-error'}>{result.passed ? 'pass' : result.category}</td>
                <td>{ms} ms</td>
                <td className="meta">{detail(result)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>…</p>
      )}
    </section>
  );
}

async function fetchJson(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function describe(result) {
  if (result.passed) return `pass (${result.results.length}/${result.results.length})`;
  const passedCount = result.results.filter((r) => r.ok).length;
  return `${result.category} (${passedCount}/${result.results.length} checks pass)`;
}

function detail(result) {
  const failed = result.results.find((r) => !r.ok);
  return [result.error, failed?.error, result.logs?.trim()].filter(Boolean).join(' | ');
}
