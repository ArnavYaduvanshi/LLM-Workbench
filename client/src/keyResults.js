// The comparisons the home page highlights, chosen by setup rather than by experiment id, so the
// links still work after the seed is made again. Setups are never edited once used, so their ids
// keep their meaning.
export const KEY_COMPARISONS = [
  { title: 'Does a retry loop help?', baselineSetup: 1, otherSetup: 2 },
  { title: 'Does the self-check prompt help?', baselineSetup: 1, otherSetup: 3 },
];

// For each key comparison, the newest finished experiment of each setup on one dataset:
// [{ title, a, b }] with experiment ids, leaving out comparisons that lack an experiment.
export function pickKeyComparisons(experiments, comparisons = KEY_COMPARISONS) {
  const newest = (setupId, datasetId) =>
    experiments
      .filter((e) => e.setup_id === setupId && e.status === 'finished' && (datasetId === undefined || e.dataset_id === datasetId))
      .sort((x, y) => y.id - x.id)[0];
  const picked = [];
  for (const c of comparisons) {
    const a = newest(c.baselineSetup);
    const b = a && newest(c.otherSetup, a.dataset_id);
    if (a && b) picked.push({ title: c.title, a: a.id, b: b.id });
  }
  return picked;
}
