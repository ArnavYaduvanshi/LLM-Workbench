// Tracing client: records traces and observations and sends them to /api/ingest in batches.
// Plain JavaScript with no dependencies, so it runs in the browser and in Node.
//
// Producer-consumer queue: recording an event only pushes it onto an in-memory queue.
// A timer (every flushIntervalMs) or a full batch (batchSize events) triggers a flush.
// One batch is in flight at a time, so events reach the server in the order they were made.
//
// It never throws into the caller. Failures are counted in stats() and reported to onError.

const isRetryable = (status) => status === 429 || status >= 500;

// Inputs and outputs are sent as text. Converting here (not at send time) means one
// unserializable value cannot break a whole batch.
function toText(value) {
  if (value == null) return undefined;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return '[unserializable value]';
    }
  }
}

export function createTracer({
  baseUrl = '',
  token,
  fetch: fetchFn = globalThis.fetch,
  flushIntervalMs = 2000,
  batchSize = 20,
  maxQueue = 1000,
  maxRetries = 4, // retries after the first try: waits 1s, 2s, 4s, 8s
  baseDelayMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(), // the clock for every timestamp; tests can pass a fake one
  onError = (message) => console.warn(`[tracer] ${message}`),
} = {}) {
  const queue = [];
  const counts = { sent: 0, rejected: 0, dropped: 0 };
  let inFlight = null;

  const report = (message) => {
    try {
      onError(message);
    } catch {
      // a broken error handler must not break the caller either
    }
  };

  const timer = setInterval(() => flush(), flushIntervalMs);
  timer.unref?.(); // in Node, don't keep the process alive just for this timer

  function enqueue(type, body) {
    try {
      if (queue.length >= maxQueue) {
        counts.dropped++;
        return;
      }
      queue.push({ type, body });
      if (queue.length >= batchSize) flush();
    } catch (err) {
      report(`could not queue event: ${err?.message}`);
    }
  }

  // Sends one batch, retrying on 429, 5xx and network errors with exponential backoff.
  // Other 4xx errors are not retried: sending the same bad batch again cannot succeed.
  async function send(batch) {
    for (let attempt = 0; ; attempt++) {
      let retryable = true;
      let reason;
      try {
        const res = await fetchFn(`${baseUrl}/api/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ events: batch }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const rejected = Array.isArray(data.errors) ? data.errors.length : 0;
          if (rejected > 0) report(`${rejected} event(s) rejected, first: ${data.errors[0].error}`);
          counts.rejected += rejected;
          counts.sent += batch.length - rejected;
          return;
        }
        retryable = isRetryable(res.status);
        reason = `HTTP ${res.status}`;
      } catch (err) {
        reason = err?.message ?? String(err); // network error: worth retrying
      }
      if (!retryable || attempt >= maxRetries) {
        counts.dropped += batch.length;
        report(`dropped a batch of ${batch.length} event(s) after ${attempt + 1} attempt(s): ${reason}`);
        return;
      }
      await sleep(baseDelayMs * 2 ** attempt);
    }
  }

  async function drain() {
    try {
      while (queue.length > 0) {
        const batch = queue.slice(0, batchSize);
        await send(batch);
        queue.splice(0, batch.length);
      }
    } catch (err) {
      report(`flush failed: ${err?.message}`);
    }
  }

  // Sends everything queued. Calls made while a flush runs share the same promise.
  function flush() {
    if (!inFlight) inFlight = drain().finally(() => (inFlight = null));
    return inFlight;
  }

  function startTrace({ name, input, metadata, datasetItemId } = {}) {
    const id = crypto.randomUUID();
    enqueue('trace-create', {
      id, name, input: toText(input), metadata: toText(metadata), dataset_item_id: datasetItemId,
      started_at: new Date(now()).toISOString(),
    });
    return {
      id,
      end({ output, status = 'ok' } = {}) {
        enqueue('trace-update', { id, output: toText(output), status, ended_at: new Date(now()).toISOString() });
      },
    };
  }

  // startedAt (ms since epoch) is optional, for recording something that already happened.
  function startObservation({ traceId, parentId, type, name, input, model, startedAt = now() } = {}) {
    const id = crypto.randomUUID();
    enqueue('observation-create', {
      id, trace_id: traceId, parent_id: parentId, type, name,
      input: toText(input), model, started_at: new Date(startedAt).toISOString(),
    });
    return {
      id,
      // latencyMs overrides the measured time, e.g. with the server's time for the successful attempt.
      end({ output, status = 'ok', tokensIn, tokensOut, input, model, latencyMs, endedAt = now() } = {}) {
        enqueue('observation-update', {
          id, output: toText(output), status, tokens_in: tokensIn, tokens_out: tokensOut,
          input: toText(input), model,
          latency_ms: latencyMs ?? endedAt - startedAt, ended_at: new Date(endedAt).toISOString(),
        });
      },
    };
  }

  // Decorator-style helper: records an observation around fn and returns fn's result.
  // fn receives { id, set } — use id as parentId for child observations, and
  // set({ output, tokensIn, tokensOut, input, model, latencyMs }) to record more than the return value.
  // If fn throws, the observation is marked as an error and fn's error is rethrown unchanged.
  async function observe(options, fn) {
    const startedAt = now();
    const obs = startObservation({ ...options, startedAt });
    const extra = {};
    const ctx = { id: obs.id, startedAt, set: (fields) => Object.assign(extra, fields) };
    try {
      const result = await fn(ctx);
      obs.end({ output: 'output' in extra ? extra.output : result, ...extra });
      return result;
    } catch (err) {
      obs.end({ output: String(err?.message ?? err), ...extra, status: 'error' });
      throw err;
    }
  }

  // A code-evaluator score on a trace (value 1 = pass, 0 = fail) with an optional failure category.
  function score({ traceId, observationId, name, value, category, comment } = {}) {
    enqueue('score-create', {
      id: crypto.randomUUID(), trace_id: traceId, observation_id: observationId, name, value,
      category: category ?? undefined, comment: toText(comment), source: 'code',
    });
  }

  // Marks the token's experiment as done ('finished') or cut short ('stopped').
  function finishExperiment(status = 'finished') {
    enqueue('experiment-finish', { status, finished_at: new Date(now()).toISOString() });
  }

  // Stops the timer and sends what is left. Call it when a run ends.
  function shutdown() {
    clearInterval(timer);
    return flush();
  }

  const stats = () => ({ ...counts, pending: queue.length });

  return { startTrace, startObservation, observe, score, finishExperiment, flush, shutdown, stats };
}
