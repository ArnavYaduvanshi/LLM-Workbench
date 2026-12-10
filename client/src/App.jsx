import { useEffect, useState } from 'react';
import TraceView from './TraceView.jsx';
import SandboxPage from './SandboxPage.jsx';
import RunPage from './RunPage.jsx';
import ExperimentPage from './ExperimentPage.jsx';
import ComparePage from './ComparePage.jsx';
import { passRate, WILSON_NOTE, promptLabel } from './format.js';

// No router library: a few fixed paths, matched by hand.
function pageFor(pathname) {
  const path = pathname.replace(/\/$/, '') || '/';
  const trace = path.match(/^\/traces\/([^/]+)$/);
  if (trace) return <TraceView id={decodeURIComponent(trace[1])} />;
  const experiment = path.match(/^\/experiments\/(\d+)$/);
  if (experiment) return <ExperimentPage id={experiment[1]} />;
  if (path === '/sandbox') return <SandboxPage />;
  if (path === '/run') return <RunPage />;
  if (path === '/compare') return <ComparePage />;
  return <Home />;
}

export default function App() {
  return (
    <main>
      <h1>
        <a href="/">LLM Workbench</a>
      </h1>
      {pageFor(window.location.pathname)}
    </main>
  );
}

function Home() {
  const [health, setHealth] = useState('checking...');
  const [experiments, setExperiments] = useState(null);

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setHealth(data.ok ? 'API and database OK' : 'API up, database not OK'))
      .catch(() => setHealth('API unreachable'));
    fetch('/api/experiments')
      .then((res) => res.json())
      .then((data) => setExperiments(data.experiments ?? []))
      .catch(() => setExperiments([]));
  }, []);

  const runs = (experiments ?? []).filter((e) => e.setup_id !== null);

  return (
    <>
      <p className="meta">Status: {health}</p>
      <p>
        <a href="/run">Run an experiment</a> · <a href="/compare">Compare experiments</a> · <a href="/sandbox">Sandbox checks</a>
      </p>
      <h2>Experiments</h2>
      {experiments === null ? (
        <p>Loading…</p>
      ) : runs.length === 0 ? (
        <p>No experiments yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>#</th><th>Setup</th><th>Prompt</th><th>Dataset</th><th>Model</th><th>Status</th>
              <th title={`Passed runs out of counted runs, with a 95% range. ${WILSON_NOTE} Runs that failed with an API error are not model results: they are shown separately and not counted here or in the averages.`}>Pass rate (95% range)</th>
              <th title="Average model turns per run (setup B can use up to 3)">Turns / run</th>
              <th title="Average tokens (in + out) per counted run">Tokens / run</th>
              <th title="All tokens spent divided by runs passed: what one success cost">Tokens / solved</th>
              <th title="Average time of the successful model calls per run, without rate-limit waits or failed calls">Model time / run</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((e) => (
              <tr key={e.id}>
                <td><a href={`/experiments/${e.id}`}>#{e.id}</a></td>
                <td>{e.setup_name}</td>
                <td>{promptLabel(e.prompt_name, e.prompt_version, e.prompt_label)}</td>
                <td>{e.dataset_name}</td>
                <td>{e.model}</td>
                <td>{e.status}</td>
                <td>
                  {passRate(e.passed_count ?? 0, e.scored_count)}
                  {e.api_error_count > 0 && <span className="meta"> · {e.api_error_count} API error(s), not counted</span>}
                </td>
                <td>{e.avg_turns === null ? '' : e.avg_turns.toFixed(1)}</td>
                <td>{e.tokens_per_run === null ? '' : Math.round(e.tokens_per_run)}</td>
                <td>{e.tokens_per_solved === null ? '' : Math.round(e.tokens_per_solved)}</td>
                <td>{e.avg_model_ms === null ? '' : `${(e.avg_model_ms / 1000).toFixed(1)} s`}</td>
                <td>{new Date(e.started_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
