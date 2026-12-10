import { useEffect, useState } from 'react';
import Loading from './Loading.jsx';

// Shows one trace and its observation tree. Click a row to see its input and output.
export default function TraceView({ id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch(`/api/traces/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        setData(body);
      })
      .catch((err) => setError(err.message));
  }, [id]);

  if (error) return <p className="error">Could not load trace: {error}</p>;
  if (!data) return <Loading what="trace" />;

  const { trace, observations, scores = [] } = data;
  const pass = scores.find((s) => s.name === 'pass');
  return (
    <section>
      {trace.experiment_id != null && (
        <p className="breadcrumb"><a href={`/experiments/${trace.experiment_id}`}>← Experiment #{trace.experiment_id}</a></p>
      )}
      <h2>{trace.name}</h2>
      {pass && (
        <p className={`result ${pass.value === 1 ? 'status-ok' : 'status-error'}`}>
          {pass.value === 1 ? 'Passed' : `Failed: ${pass.category}`}
          {pass.value !== 1 && pass.comment && <span className="meta"> · {pass.comment}</span>}
        </p>
      )}
      <p className="meta">
        <Status value={trace.status} /> · started {formatTime(trace.started_at)}
        {trace.ended_at && ` · took ${msBetween(trace.started_at, trace.ended_at)} ms`}
        {trace.truncated ? <TruncatedBadge /> : null}
      </p>
      <TextBlock label="Input" text={trace.input} />
      <TextBlock label="Output" text={trace.output} />
      <TextBlock label="Metadata" text={trace.metadata_json} />

      {scores.length > 0 && (
        <>
          <h3>Scores</h3>
          <ul>
            {scores.map((s) => (
              <li key={s.id}>
                <strong>{s.name}</strong>: <span className={s.value === 1 ? 'status-ok' : 'status-error'}>{s.value}</span>
                {s.category && ` · ${s.category}`} <span className="meta">({s.source})</span>
                {s.comment && <span className="meta"> · {s.comment}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Observations</h3>
      {observations.length === 0 ? (
        <p>No observations.</p>
      ) : (
        <ul className="tree">
          {observations.map((node) => <ObservationNode key={node.id} node={node} />)}
        </ul>
      )}
    </section>
  );
}

function ObservationNode({ node }) {
  return (
    <li>
      <details>
        <summary>
          <span className={`type type-${node.type}`}>{node.type}</span> <strong>{node.name}</strong>{' '}
          <Status value={node.status} />
          {node.latency_ms != null && ` · ${node.latency_ms} ms`}
          {node.tokens_in != null && ` · ${node.tokens_in} in / ${node.tokens_out ?? 0} out tokens`}
          {node.truncated ? <TruncatedBadge /> : null}
        </summary>
        <div className="detail">
          {node.model && <p className="meta">Model: {node.model}</p>}
          <p className="meta">
            Started {formatTime(node.started_at)}
            {node.ended_at && `, ended ${formatTime(node.ended_at)}`}
          </p>
          <TextBlock label="Input" text={node.input} />
          <TextBlock label="Output" text={node.output} />
        </div>
      </details>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child) => <ObservationNode key={child.id} node={child} />)}
        </ul>
      )}
    </li>
  );
}

function Status({ value }) {
  return <span className={`status status-${value}`}>{value}</span>;
}

function TruncatedBadge() {
  return <span className="badge" title="A text field was longer than 20 KB and was cut">truncated</span>;
}

function TextBlock({ label, text }) {
  if (text == null) return null;
  return (
    <div className="text-block">
      <div className="label">{label}</div>
      <pre>{prettyJson(text)}</pre>
    </div>
  );
}

// Stored text is often JSON; show it indented when it parses, as-is otherwise.
function prettyJson(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

const formatTime = (iso) => new Date(iso).toLocaleString();
const msBetween = (a, b) => Date.parse(b) - Date.parse(a);
