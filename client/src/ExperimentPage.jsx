import { useEffect, useState } from 'react';

// One experiment: a row per item run with its score, tokens and time, linking to the trace.
export default function ExperimentPage({ id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch(`/api/experiments/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        setData(body);
      })
      .catch((err) => setError(err.message));
  }, [id]);

  if (error) return <p className="error">Could not load experiment: {error}</p>;
  if (!data) return <p>Loading experiment…</p>;

  const { experiment, traces } = data;
  const scored = traces.filter((t) => t.score !== null);
  const passed = scored.filter((t) => t.score === 1).length;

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
      <p>
        <strong>{passed} of {scored.length}</strong> scored runs passed
        {scored.length < traces.length && ` (${traces.length - scored.length} run(s) have no score yet)`}.
      </p>
      <table>
        <thead>
          <tr><th>Item</th><th>Repeat</th><th>Result</th><th>Model turns</th><th>Tokens in / out</th><th>Time</th><th>Trace</th></tr>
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
                <td>{t.generations}</td>
                <td>{t.tokens_in} / {t.tokens_out}</td>
                <td>{t.ended_at ? `${((Date.parse(t.ended_at) - Date.parse(t.started_at)) / 1000).toFixed(1)} s` : ''}</td>
                <td><a href={`/traces/${t.id}`}>open</a></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function safeParse(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}
