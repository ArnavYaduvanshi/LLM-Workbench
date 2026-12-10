// Small display helpers shared by pages.

// Wilson score interval for a pass rate: the range of true pass rates that fit the result,
// at 95% confidence (z = 1.96). Unlike "p ± 1.96·sd", it stays inside 0..1 and works for
// small samples and for 0% or 100%. Returns { low, high } as fractions, or null for n = 0.
// Limit: it treats every run as independent. Repeats of one item are not, so with repeats
// the true range is wider than shown.
export function wilson(passed, n, z = 1.96) {
  if (!n) return null;
  const p = passed / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  // At 0 or all passed the exact bound is 0 or 1; set it, since center - margin can round
  // to a tiny non-zero number like 7e-18.
  return {
    low: passed === 0 ? 0 : Math.max(0, center - margin),
    high: passed === n ? 1 : Math.min(1, center + margin),
  };
}

const pct = (x) => Math.round(100 * x);

// "25 / 27 (93%, 77–98%)": the pass rate with its 95% Wilson range, or a dash when nothing
// is scored yet.
export function passRate(passed, runs) {
  if (!runs) return '–';
  const { low, high } = wilson(passed, runs);
  return `${passed} / ${runs} (${pct(passed / runs)}%, ${pct(low)}–${pct(high)}%)`;
}

export const WILSON_NOTE =
  'The range is a 95% Wilson interval: the true pass rates that fit this result. It treats runs as independent; repeats of one item are not, so the real range is somewhat wider.';

// The lines of text as [{ text, changed }], where changed means the line is not in other.
// Used to mark what one prompt version adds to (or lacks from) another.
export function markChangedLines(text, other) {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').map((line) => ({ text: line, changed: !otherLines.has(line) }));
}

// The model badge on the home page: the model new runs use (from the server) and how it
// relates to the models the listed results came from. Returns { model, note }.
export function modelBadge(serverModel, experiments) {
  const resultModels = [...new Set(experiments.map((e) => e.model).filter(Boolean))];
  const from = resultModels.join(', ');
  if (!serverModel) {
    return {
      model: from || 'none',
      note: `Model calls are disabled on this server (no API key)${from ? `; the results below come from ${from}` : ''}.`,
    };
  }
  if (resultModels.length === 0) return { model: serverModel, note: 'New runs use this model.' };
  if (resultModels.length === 1 && resultModels[0] === serverModel) {
    return { model: serverModel, note: 'New runs use this model, and all results below come from it.' };
  }
  return { model: serverModel, note: `New runs use this model; the results below come from ${from}.` };
}

// A prompt version as shown on the pages, for example "default v2 (self-check)".
export function promptLabel(name, version, label) {
  if (!name) return '';
  return `${name} v${version}${label ? ` (${label})` : ''}`;
}
