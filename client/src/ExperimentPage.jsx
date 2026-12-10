import { useEffect, useState } from 'react';
import Loading from './Loading.jsx';
import { StatTiles, ByTypeTable, FailuresTable } from './Stats.jsx';
import { PromptPanel } from './PromptView.jsx';

// One experiment: a row per item run with its score, tokens and time, linking to the trace.
export default function ExperimentPage({ id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [prompts, setPrompts] = useState([]);

  useEffect(() => {
    fetch(`/api/experiments/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        setData(body);
      })
      .catch((err) => setError(err.message));
  }, [id]);

  // Every prompt version, to mark what this experiment's prompt adds to the previous version.
  useEffect(() => {
    fetch('/api/prompts').then((res) => res.json()).then((body) => setPrompts(body.prompts ?? [])).catch(() => {});
  }, []);

  if (error) return <p className="error">Could not load experiment: {error}</p>;
  if (!data) return <Loading what="experiment" />;

  const { experiment, prompt, traces, summary } = data;
  // A run that failed with an API error is a provider failure, not a model result: it is
  // reported on its own and left out of the pass rate.
  const scored = traces.filter((t) => t.score !== null);
  const apiErrors = scored.filter((t) => t.category === 'api_error').length;
  const counted = scored.length - apiErrors;
  const passed = scored.filter((t) => t.score === 1).length;
  const modelFailures = summary?.categories.filter((c) => c.category !== 'api_error') ?? [];
  const base = prompt && prompts.find((p) => p.name === prompt.name && p.version === prompt.version - 1);

  return (
    <section>
      <h2>Experiment #{experiment.id}</h2>
      <p className="meta">
        <span className={`status status-${experiment.status === 'finished' ? 'ok' : experiment.status === 'running' ? 'running' : 'error'}`}>
          {experiment.status}
        </span>
        {' · '}model {experiment.model ?? 'none'} · started {new Date(experiment.started_at).toLocaleString()}
        {experiment.note && ` · ${experiment.note}`}
      </p>
      <StatTiles passed={passed} counted={counted} total={traces.length} apiErrors={apiErrors} />
      {scored.length < traces.length && <p className="meta">{traces.length - scored.length} run(s) have no score yet.</p>}
      {summary && summary.by_type.length > 0 && (
        <div className="side-by-side">
          <ByTypeTable rows={summary.by_type} />
          <FailuresTable rows={modelFailures} />
        </div>
      )}
      {prompt && <PromptPanel prompt={prompt} base={base} />}
      <h3>Runs</h3>
      <div className="table-wrap"><table>
        <thead>
          <tr><th>Item</th><th>Repeat</th><th>Result</th><th className="num">Model turns</th><th className="num">Tokens in / out</th>
            <th className="num" title="Time the model took to answer, summed over attempts (the successful provider call, timed by the server)">Model time</th>
            <th className="num" title="Time spent running the tests in the sandbox">Test time</th>
            <th className="num" title="Time between steps, mostly the rate-limit wait between attempts">Wait time</th>
            <th className="num" title="Wall-clock time from opening to closing the trace">Total</th><th>Trace</th></tr>
        </thead>
        <tbody>
          {traces.map((t) => {
            const meta = safeParse(t.metadata_json);
            return (
              <tr key={t.id}>
                <td>#{t.dataset_item_id ?? '?'} {meta.item_type ?? ''}</td>
                <td>{meta.repeat ?? ''}</td>
                <td className={t.score === 1 ? 'status-ok' : 'status-error'}>
                  {t.score === null ? 'no score' : t.score === 1 ? 'pass' : `fail: ${t.category}`}
                </td>
                <td className="num">{t.generations}</td>
                <td className="num">{t.tokens_in} / {t.tokens_out}</td>
                <td className="num">{seconds(t.model_ms)}</td>
                <td className="num">{seconds(t.test_ms)}</td>
                <td className="num">{seconds(t.wait_ms)}</td>
                <td className="num">{t.ended_at ? seconds(Date.parse(t.ended_at) - Date.parse(t.started_at)) : ''}</td>
                <td><a href={`/traces/${t.id}`}>open</a></td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
    </section>
  );
}

const seconds = (ms) => (ms === null || ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`);

function safeParse(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}
