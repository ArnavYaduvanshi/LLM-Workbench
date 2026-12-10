import { useEffect, useState } from 'react';
import { promptLabel } from './format.js';
import { StatTiles } from './Stats.jsx';
import { TypeSwitch, SystemPrompt } from './PromptView.jsx';
import Loading from './Loading.jsx';

// Two experiments side by side: headline numbers, the summary in plain words, and every item
// with each run linked to its trace. The choice lives in the URL (/compare?a=1&b=2), so a
// comparison can be shared. A is the baseline; "fixed" and "broken" describe B against it.
export default function ComparePage() {
  const [experiments, setExperiments] = useState(null);
  const [pick, setPick] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return { a: q.get('a'), b: q.get('b') };
  });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [prompts, setPrompts] = useState([]);

  // Load the experiment list; without a choice in the URL, compare the two latest.
  useEffect(() => {
    fetch('/api/experiments')
      .then((res) => res.json())
      .then(({ experiments: all = [] }) => {
        const runs = all.filter((e) => e.setup_id !== null); // newest first
        setExperiments(runs);
        setPick((p) => (p.a && p.b ? p : { a: String(runs[1]?.id ?? ''), b: String(runs[0]?.id ?? '') }));
      })
      .catch(() => setExperiments([]));
  }, []);

  useEffect(() => {
    fetch('/api/prompts').then((res) => res.json()).then((body) => setPrompts(body.prompts ?? [])).catch(() => {});
  }, []);

  // Fetch the comparison whenever the choice changes, and keep it in the URL.
  useEffect(() => {
    if (!pick.a || !pick.b) return;
    window.history.replaceState(null, '', `/compare?a=${pick.a}&b=${pick.b}`);
    setData(null);
    setError(null);
    fetch(`/api/compare?a=${encodeURIComponent(pick.a)}&b=${encodeURIComponent(pick.b)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        setData(body);
      })
      .catch((err) => setError(err.message));
  }, [pick.a, pick.b]);

  if (experiments === null) return <Loading what="experiments" />;
  if (experiments.length < 2) return <p>At least two experiments are needed to compare.</p>;

  const chooser = (side) => (
    <select value={pick[side]} onChange={(e) => setPick((p) => ({ ...p, [side]: e.target.value }))}>
      {experiments.map((e) => (
        <option key={e.id} value={e.id}>#{e.id} {e.setup_name} · prompt v{e.prompt_version} · {e.model}</option>
      ))}
    </select>
  );

  return (
    <section>
      <h2>Compare experiments</h2>
      <p>
        A (baseline) {chooser('a')} &nbsp;against&nbsp; B {chooser('b')}
      </p>
      {error && <p className="error">Cannot compare: {error}</p>}
      {!error && !data && <Loading what="comparison" />}
      {data && <Comparison data={data} prompts={prompts} />}
    </section>
  );
}

// What differs besides the setup, for example "prompts and models", or '' if nothing does.
function differences(a, b) {
  const parts = [];
  if (a.prompt_name !== b.prompt_name || a.prompt_version !== b.prompt_version) parts.push('prompts');
  if (a.model !== b.model) parts.push('models');
  return parts.join(' and ');
}

const seconds = (ms) => (ms === null || ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`);
const round = (x) => (x === null || x === undefined ? '' : Math.round(x));

function Comparison({ data, prompts }) {
  const { a, b } = data;
  const promptA = prompts.find((p) => p.id === a.prompt_id);
  const promptB = prompts.find((p) => p.id === b.prompt_id);
  const rows = [
    ['Setup', a.setup_name, b.setup_name],
    ['Prompt', promptLabel(a.prompt_name, a.prompt_version, a.prompt_label), promptLabel(b.prompt_name, b.prompt_version, b.prompt_label)],
    ['Model', a.model, b.model],
    ['Turns / run', a.avg_turns?.toFixed(1) ?? '', b.avg_turns?.toFixed(1) ?? ''],
    ['Tokens / run', round(a.tokens_per_run), round(b.tokens_per_run)],
    ['Tokens / solved', round(a.tokens_per_solved), round(b.tokens_per_solved)],
    ['Model time / run', seconds(a.avg_model_ms), seconds(b.avg_model_ms)],
  ];
  return (
    <>
      <div className="side-by-side">
        {[['A', a], ['B', b]].map(([side, e]) => (
          <div key={side}>
            <h3><a href={`/experiments/${e.id}`}>{side}: #{e.id}</a> <span className="meta">{e.setup_name}</span></h3>
            <StatTiles passed={e.passed_count ?? 0} counted={e.scored_count} total={e.trace_count} apiErrors={e.api_error_count} />
          </div>
        ))}
      </div>
      <table>
        <thead>
          <tr><th></th><th><a href={`/experiments/${a.id}`}>A: #{a.id}</a></th><th><a href={`/experiments/${b.id}`}>B: #{b.id}</a></th></tr>
        </thead>
        <tbody>
          {rows.map(([label, x, y]) => (
            <tr key={label}><th>{label}</th><td>{x}</td><td>{y}</td></tr>
          ))}
        </tbody>
      </table>
      {differences(a, b) && <p className="meta">The two experiments used different {differences(a, b)}.</p>}

      <p><strong>{data.summary}</strong></p>

      {promptA && promptB && promptA.id !== promptB.id && <PromptDiff a={promptA} b={promptB} />}

      <table>
        <thead>
          <tr><th>Item</th><th>A runs</th><th>A passed</th><th>B runs</th><th>B passed</th><th>Change</th></tr>
        </thead>
        <tbody>
          {data.items.map((item) => (
            <tr key={item.item_id}>
              <td>#{item.item_id} {item.type}</td>
              <td><Runs stats={item.a} /></td>
              <td>{item.a ? `${item.a.passed} / ${item.a.counted}` : ''}</td>
              <td><Runs stats={item.b} /></td>
              <td>{item.b ? `${item.b.passed} / ${item.b.counted}` : ''}</td>
              <td className={item.change === 'fixed' ? 'status-ok' : item.change === 'broken' ? 'status-error' : ''}>{item.change}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="meta">
        Each mark is one run, linked to its trace: ✓ pass, ✗ fail, API = failed with an API error (not counted).
        An item is fixed or broken when its pass fraction over counted runs went up or down.
      </p>
    </>
  );
}

// The two system prompts side by side, for one task type at a time: lines only in B are
// marked as added, lines only in A as removed.
function PromptDiff({ a, b }) {
  const [type, setType] = useState('code_writing');
  return (
    <section className="panel">
      <h3>The prompts differ</h3>
      <TypeSwitch value={type} onChange={setType} />
      <div className="side-by-side">
        <SystemPrompt prompt={a} type={type} other={b} kind="removed" />
        <SystemPrompt prompt={b} type={type} other={a} kind="added" />
      </div>
      <p className="meta">The exact system prompts each experiment sent for this task type. Lines only in B are green, lines only in A are red.</p>
    </section>
  );
}

function Runs({ stats }) {
  if (!stats) return null;
  return stats.runs.map((r, i) => {
    const mark = r.score === null ? '…' : r.category === 'api_error' ? 'API' : r.score === 1 ? '✓' : '✗';
    const title = `repeat ${r.repeat ?? '?'}${r.category ? `: ${r.category}` : ''}`;
    return (
      <span key={r.trace_id}>
        {i > 0 && ' '}
        <a href={`/traces/${r.trace_id}`} title={title} className={r.score === 1 ? 'status-ok' : 'status-error'}>{mark}</a>
      </span>
    );
  });
}
