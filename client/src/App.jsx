import { useEffect, useState } from 'react';
import TraceView from './TraceView.jsx';
import SandboxPage from './SandboxPage.jsx';
import RunPage from './RunPage.jsx';
import ExperimentPage from './ExperimentPage.jsx';
import ComparePage from './ComparePage.jsx';
import AboutPage from './AboutPage.jsx';
import Loading from './Loading.jsx';
import { pickKeyComparisons } from './keyResults.js';
import { passRate, WILSON_NOTE, promptLabel, modelBadge } from './format.js';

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
  if (path === '/about') return <AboutPage />;
  return <Home />;
}

const NAV = [
  ['/', 'Experiments'],
  ['/run', 'Run'],
  ['/compare', 'Compare'],
  ['/about', 'Limitations & future'],
  ['/sandbox', 'Sandbox checks'],
];

// The section a path belongs to, for highlighting the nav (an experiment or trace is under Experiments).
function section(pathname) {
  const path = pathname.replace(/\/$/, '') || '/';
  return NAV.find(([href]) => href !== '/' && path.startsWith(href))?.[0] ?? '/';
}

export default function App() {
  const current = section(window.location.pathname);
  return (
    <main>
      <header className="top">
        <h1>
          <a href="/">LLM Workbench</a>
        </h1>
        <nav>
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className={href === current ? 'current' : undefined}>{label}</a>
          ))}
        </nav>
      </header>
      {pageFor(window.location.pathname)}
    </main>
  );
}

function Home() {
  const [health, setHealth] = useState('checking...');
  const [experiments, setExperiments] = useState(null);
  const [serverModel, setServerModel] = useState(undefined); // undefined until /api/health answers

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => {
        setHealth(data.ok ? 'API and database OK' : 'API up, database not OK');
        setServerModel(data.model ?? null);
      })
      .catch(() => setHealth('API unreachable'));
    fetch('/api/experiments')
      .then((res) => res.json())
      .then((data) => setExperiments(data.experiments ?? []))
      .catch(() => setExperiments([]));
  }, []);

  const runs = (experiments ?? []).filter((e) => e.setup_id !== null);

  return (
    <>
      <p className="intro">
        A small workbench for evaluating LLM setups. Each experiment runs a model over 12 validated JavaScript and
        data-extraction tasks; the code it writes is tested in a sandbox in your browser, and every step is recorded
        as a trace you can open. Experiments can be compared item by item.
      </p>
      {experiments !== null && serverModel !== undefined && <ModelBadge {...modelBadge(serverModel, runs)} />}
      {experiments !== null && <KeyResults experiments={runs} />}
      <h2>Experiments</h2>
      {experiments === null ? (
        <Loading what="experiments" />
      ) : runs.length === 0 ? (
        <p>No experiments yet.</p>
      ) : (
        <div className="table-wrap"><table>
          <thead>
            <tr>
              <th>#</th><th>Setup</th><th>Prompt</th><th>Dataset</th><th>Model</th><th>Status</th>
              <th title={`Passed runs out of counted runs, with a 95% range. ${WILSON_NOTE} Runs that failed with an API error are not model results: they are shown separately and not counted here or in the averages.`}>Pass rate (95% range)</th>
              <th className="num" title="Average model turns per run (setup B can use up to 3)">Turns / run</th>
              <th className="num" title="Average tokens (in + out) per counted run">Tokens / run</th>
              <th className="num" title="All tokens spent divided by runs passed: what one success cost">Tokens / solved</th>
              <th className="num" title="Average time of the successful model calls per run, without rate-limit waits or failed calls">Model time / run</th>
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
                <td className="num">{e.avg_turns === null ? '' : e.avg_turns.toFixed(1)}</td>
                <td className="num">{e.tokens_per_run === null ? '' : Math.round(e.tokens_per_run)}</td>
                <td className="num">{e.tokens_per_solved === null ? '' : Math.round(e.tokens_per_solved)}</td>
                <td className="num">{e.avg_model_ms === null ? '' : `${(e.avg_model_ms / 1000).toFixed(1)} s`}</td>
                <td>{new Date(e.started_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      <p className="meta">Status: {health}</p>
    </>
  );
}

function ModelBadge({ model, note }) {
  return (
    <p className="model-badge">
      <span className="model-label">Model</span> <strong>{model}</strong> <span className="meta">· {note}</span>
    </p>
  );
}

// The highlighted comparisons, each with its result in plain words from /api/compare.
function KeyResults({ experiments }) {
  const pairs = pickKeyComparisons(experiments);
  const [summaries, setSummaries] = useState({});
  const key = pairs.map((p) => `${p.a}-${p.b}`).join(',');

  useEffect(() => {
    for (const p of pairs) {
      fetch(`/api/compare?a=${p.a}&b=${p.b}`)
        .then((res) => res.json())
        .then((body) => setSummaries((s) => ({ ...s, [`${p.a}-${p.b}`]: body.summary ?? body.error })))
        .catch(() => {});
    }
  }, [key]); // pairs are rebuilt on every render; key changes only when the chosen pairs do

  if (pairs.length === 0) return null;
  return (
    <div className="key-results">
      <h2>Key results</h2>
      {pairs.map((p) => (
        <p key={`${p.a}-${p.b}`}>
          <strong>{p.title}</strong> <a href={`/compare?a=${p.a}&b=${p.b}`}>Compare #{p.a} and #{p.b}</a>
          <br />
          <span className="meta">{summaries[`${p.a}-${p.b}`] ?? 'Loading…'}</span>
        </p>
      ))}
    </div>
  );
}
