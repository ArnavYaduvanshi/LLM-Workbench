// The runner's client for the platform API. The runner only talks to the server
// through these calls and the tracing client; it never touches the database.

export class ApiError extends Error {
  constructor(message, { status, kind, attempts = [] } = {}) {
    super(message);
    this.status = status;
    this.kind = kind; // from /api/llm: 'cap' | 'rate_limit' | 'provider' | 'timeout' | 'bad_reply' | 'not_configured'
    this.attempts = attempts; // from /api/llm: one entry per call to the provider
  }
}

export function createApi({ baseUrl = '', fetch: fetchFn = globalThis.fetch } = {}) {
  async function request(method, path, { body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (err) {
      throw new ApiError(`network error: ${err.message}`, { kind: 'network' });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || `HTTP ${res.status}`, {
        status: res.status, kind: data.kind, attempts: Array.isArray(data.attempts) ? data.attempts : [],
      });
    }
    return data;
  }

  return {
    baseUrl,
    getDataset: (id) => request('GET', `/api/datasets/${id}`),
    listSetups: () => request('GET', '/api/setups').then((d) => d.setups),
    createExperiment: (body) => request('POST', '/api/experiments', { body }),
    callLlm: (token, itemId, followups = []) =>
      request('POST', '/api/llm', { token, body: { item_id: itemId, followups } }),
  };
}

// Spaces calls at least minIntervalMs apart (the free tier allows 5 model calls a minute).
export function createPacer(minIntervalMs, { now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = -Infinity;
  return {
    async wait() {
      const delay = last + minIntervalMs - now();
      if (delay > 0) await sleep(delay);
      last = now();
    },
  };
}
