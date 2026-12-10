import { wilson, WILSON_NOTE } from './format.js';

const pct = (x) => `${Math.round(100 * x)}%`;

// Headline tiles: pass rate with its 95% range, counted runs, API errors.
export function StatTiles({ passed, counted, total, apiErrors }) {
  const range = wilson(passed, counted);
  return (
    <div className="tiles">
      <div className="tile" title={WILSON_NOTE}>
        <div className="tile-label">Pass rate</div>
        <div className="tile-value">{counted ? pct(passed / counted) : '–'}</div>
        <div className="tile-sub">{passed} / {counted} passed</div>
        {range && <div className="tile-sub nowrap">95% range {pct(range.low)}–{pct(range.high)}</div>}
      </div>
      <div className="tile" title="Runs with a model result. Runs that failed with an API error are not counted.">
        <div className="tile-label">Counted runs</div>
        <div className="tile-value">{counted}</div>
        <div className="tile-sub">of {total}</div>
      </div>
      <div className="tile" title="Provider failures (for example HTTP 503): not model results, so they are left out of every number">
        <div className="tile-label">API errors</div>
        <div className="tile-value">{apiErrors}</div>
        <div className="tile-sub">not counted</div>
      </div>
    </div>
  );
}

// Pass rate by task type: [{ type, passed, runs }].
export function ByTypeTable({ rows }) {
  return (
    <table className="compact">
      <thead>
        <tr><th>Task type</th><th className="num">Passed</th><th className="num">Rate</th><th className="num" title={WILSON_NOTE}>95% range</th></tr>
      </thead>
      <tbody>
        {rows.map((t) => {
          const range = wilson(t.passed, t.runs);
          return (
            <tr key={t.type}>
              <td>{t.type}</td>
              <td className="num">{t.passed} / {t.runs}</td>
              <td className="num">{t.runs ? pct(t.passed / t.runs) : '–'}</td>
              <td className="num">{range ? `${pct(range.low)}–${pct(range.high)}` : ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// Model failures by category: [{ category, runs }] (API errors are on their own tile).
export function FailuresTable({ rows }) {
  return (
    <table className="compact">
      <thead>
        <tr><th>Failure</th><th className="num">Runs</th></tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr><td colSpan={2}>none</td></tr>
        ) : (
          rows.map((c) => (
            <tr key={c.category}><td>{c.category}</td><td className="num">{c.runs}</td></tr>
          ))
        )}
      </tbody>
    </table>
  );
}
