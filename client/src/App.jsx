import { useEffect, useState } from 'react';
import TraceView from './TraceView.jsx';
import SandboxPage from './SandboxPage.jsx';
import RunPage from './RunPage.jsx';
import ExperimentPage from './ExperimentPage.jsx';

// No router library: a few fixed paths, matched by hand.
function pageFor(pathname) {
  const path = pathname.replace(/\/$/, '') || '/';
  const trace = path.match(/^\/traces\/([^/]+)$/);
  if (trace) return <TraceView id={decodeURIComponent(trace[1])} />;
  const experiment = path.match(/^\/experiments\/(\d+)$/);
  if (experiment) return <ExperimentPage id={experiment[1]} />;
  if (path === '/sandbox') return <SandboxPage />;
  if (path === '/run') return <RunPage />;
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
        <a href="/run">Run an experiment</a> · <a href="/sandbox">Sandbox checks</a>
      </p>
      <h2>Experiments</h2>
      {experiments === null ? (
        <p>Loading…</p>
      ) : runs.length === 0 ? (
        <p>No experiments yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>#</th><th>Setup</th><th>Dataset</th><th>Model</th><th>Status</th><th>Passed</th><th>Started</th></tr>
          </thead>
          <tbody>
            {runs.map((e) => (
              <tr key={e.id}>
                <td><a href={`/experiments/${e.id}`}>#{e.id}</a></td>
                <td>{e.setup_name}</td>
                <td>{e.dataset_name}</td>
                <td>{e.model}</td>
                <td>{e.status}</td>
                <td>{e.passed_count ?? 0} / {e.trace_count}</td>
                <td>{new Date(e.started_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
