// Small display helpers shared by pages.

// "7 / 9 (78%)", or a dash when nothing is scored yet.
export const passRate = (passed, runs) => (runs ? `${passed} / ${runs} (${Math.round((100 * passed) / runs)}%)` : '–');
