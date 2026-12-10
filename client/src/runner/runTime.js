// Run-time estimates for /run, and plain explanations when a run cannot go on.

// The pacer starts a call at most once per interval; answer and test time add a little on top.
// Measured on the seed runs: about 14 to 16 s per call with a 13 s interval.
export const EXTRA_PER_CALL_MS = { low: 1_000, high: 5_000 };

// { lowMs, highMs } for runs item runs that make minCalls to maxCalls model calls each.
// Rate-limit waits are not included.
export function estimateRunMs({ runs, minCallsPerRun = 1, maxCallsPerRun = 1, intervalMs }) {
  return {
    lowMs: runs * minCallsPerRun * (intervalMs + EXTRA_PER_CALL_MS.low),
    highMs: runs * maxCallsPerRun * (intervalMs + EXTRA_PER_CALL_MS.high),
  };
}

// Time left from the average time of the runs done so far; null before the first one.
export function remainingMs({ done, total, elapsedMs }) {
  if (done <= 0) return null;
  return Math.max(0, (total - done) * (elapsedMs / done));
}

// "45 s", "9 min", "1 h 5 min"
export function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

// "about 9–11 min", "about 9 min" when both ends are the same, "about 50 min to 1 h 5 min".
export function formatRange({ lowMs, highMs }) {
  const low = formatDuration(lowMs);
  const high = formatDuration(highMs);
  if (low === high) return `about ${low}`;
  if (low.endsWith(' min') && high.endsWith(' min') && !high.includes('h')) return `about ${low.slice(0, -4)}–${high}`;
  return `about ${low} to ${high}`;
}

const untilUtcMidnight = (now) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
};

// A plain explanation of why a run stopped or could not start, and what to do.
// kind is the /api/llm error kind; status and message come from the failed request.
export function explainStop({ kind, status, message = '', now = Date.now() }) {
  const reset = `It resets at 00:00 UTC, in about ${formatDuration(untilUtcMidnight(now))}.`;
  if (kind === 'cap') {
    return `This server's daily limit on model calls is used up. ${reset} The runs that finished are saved, and the experiment is marked stopped.`;
  }
  if (kind === 'rate_limit') {
    return 'The model provider kept refusing calls after three one-minute waits, so its daily quota is probably used up. Try again later. The runs that finished are saved, and the experiment is marked stopped.';
  }
  if (kind === 'not_configured') {
    return 'This server has no model API key (GEMINI_API_KEY), so it cannot run experiments. The saved experiments can still be viewed and compared.';
  }
  if (status === 429 && /experiments/.test(message)) {
    return `This server's daily limit on new experiments is reached. ${reset} The saved experiments can still be viewed and compared.`;
  }
  return message;
}
