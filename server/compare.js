// Item-by-item comparison of two experiments on the same dataset (pure functions, no SQL).
//
// Each item ran several times per experiment. For each item we compare the pass fraction
// (passed / counted runs) of A and B: higher in B means B fixed it, lower means B broke it.
// Runs scored api_error are provider failures, not model results, so they are not counted.
// The paired test is an exact sign test on fixed vs broken items: McNemar's test on items.

// Groups runs by item: { item_id, type, counted, passed, api_errors, runs: [...] }.
export function itemStats(runs) {
  const items = new Map();
  for (const r of runs) {
    if (!items.has(r.item_id)) items.set(r.item_id, { item_id: r.item_id, type: r.type, counted: 0, passed: 0, api_errors: 0, runs: [] });
    const item = items.get(r.item_id);
    item.runs.push({ trace_id: r.trace_id, repeat: r.repeat, score: r.score, category: r.category });
    if (r.score === null || r.score === undefined) continue; // not scored yet
    if (r.category === 'api_error') item.api_errors++;
    else {
      item.counted++;
      if (r.score === 1) item.passed++;
    }
  }
  return items;
}

// 'fixed', 'broken' or 'same' by pass fraction; 'no data' if either side has no counted run.
// Fractions are compared by cross-multiplying, so 2/3 and 4/6 are equal without rounding.
export function itemChange(a, b) {
  if (!a || !b || a.counted === 0 || b.counted === 0) return 'no data';
  const diff = b.passed * a.counted - a.passed * b.counted;
  return diff > 0 ? 'fixed' : diff < 0 ? 'broken' : 'same';
}

// Exact two-sided sign test: how likely a split at least this uneven is if fixed and broken
// were equally likely. Items with no change carry no information and are left out.
export function signTest(fixed, broken) {
  const n = fixed + broken;
  if (n === 0) return 1;
  let tail = 0;
  let choose = 1; // C(n, 0), then C(n, k) built up step by step
  for (let k = 0; k <= Math.min(fixed, broken); k++) {
    tail += choose;
    choose = (choose * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

const plural = (n, word) => `${n} item${n === 1 ? '' : 's'}${word ? ` ${word}` : ''}`;

// The result in plain words, with its main limit.
export function describe({ fixed, broken, same, noData, pValue, labelA, labelB }) {
  const compared = fixed + broken + same;
  const parts = [`Compared with ${labelA}, ${labelB} fixed ${plural(fixed)} and broke ${plural(broken)}; ${plural(same)} did not change.`];
  if (noData > 0) parts.push(`${plural(noData)} had no counted runs on one side and ${noData === 1 ? 'is' : 'are'} left out.`);
  if (fixed + broken === 0) {
    parts.push('No item changed, so there is no difference to test.');
  } else if (pValue < 0.05) {
    parts.push(`A split this uneven would be unlikely if neither side were better (exact sign test, p = ${pValue.toFixed(3)}).`);
  } else {
    parts.push(`This is not evidence of a difference: with ${plural(fixed + broken, 'changed')}, a split like this happens by chance often (exact sign test, p = ${pValue.toFixed(2)}).`);
  }
  parts.push(`Limits: ${plural(compared)} compared, one dataset, hand-written tasks; runs that failed with an API error are not counted.`);
  return parts.join(' ');
}

// The whole comparison. a and b are { experiment, runs } with runs from getExperimentRuns.
export function compareExperiments(a, b) {
  const aItems = itemStats(a.runs);
  const bItems = itemStats(b.runs);
  const ids = [...new Set([...aItems.keys(), ...bItems.keys()])].sort((x, y) => x - y);
  const items = ids.map((id) => {
    const ai = aItems.get(id);
    const bi = bItems.get(id);
    return { item_id: id, type: (ai ?? bi).type, a: ai ?? null, b: bi ?? null, change: itemChange(ai, bi) };
  });
  const count = (change) => items.filter((i) => i.change === change).length;
  const result = { fixed: count('fixed'), broken: count('broken'), same: count('same'), noData: count('no data') };
  const pValue = signTest(result.fixed, result.broken);
  const label = (e) => `#${e.id}${e.setup_name ? ` (${e.setup_name})` : ''}`;
  return {
    items,
    fixed: result.fixed,
    broken: result.broken,
    same: result.same,
    no_data: result.noData,
    p_value: pValue,
    summary: describe({ ...result, pValue, labelA: label(a.experiment), labelB: label(b.experiment) }),
  };
}
