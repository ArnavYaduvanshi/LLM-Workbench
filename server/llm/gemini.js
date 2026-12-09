// Adapter for the Gemini API: complete({ system, messages }) -> { text, tokensIn, tokensOut, model, attempts }.
// Swapping providers means writing another file with the same complete() shape.
//
// Retries: 5xx and network errors are retried with backoff. A 429 is retried only when
// Google asks for a short wait (a per-minute limit). A timeout is NOT retried: this model
// can think for minutes, and a retry repeats the whole slow call and uses quota again.
// beforeAttempt() runs before EVERY call to Google, so our daily count matches theirs;
// if it returns false, no call is made.
//
// attempts: one entry per call to Google, { outcome, status?, at_ms, ms }, where at_ms is
// when the attempt started relative to the first one. The runner shows them in the trace.

export class LlmError extends Error {
  constructor(message, { status, kind, attempts = [] }) {
    super(message);
    this.status = status; // HTTP status to return to our client
    this.kind = kind; // 'cap' | 'rate_limit' | 'provider' | 'timeout' | 'bad_reply'
    this.attempts = attempts;
  }
}

export const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_RETRY_WAIT_MS = 30_000;

// Google's 429 body can include RetryInfo { retryDelay: "12s" }.
function retryDelayMs(body) {
  const info = body?.error?.details?.find((d) => typeof d?.retryDelay === 'string');
  const seconds = info ? Number.parseFloat(info.retryDelay) : NaN;
  return Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : null;
}

export function createGeminiClient({
  apiKey,
  model,
  fetch: fetchFn = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxAttempts = 3,
  baseDelayMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  async function complete({ system, messages, beforeAttempt = () => true }) {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
    });
    const attempts = [];
    const firstStart = now();
    const fail = (message, status, kind) => new LlmError(message, { status, kind, attempts });

    for (let attempt = 1; ; attempt++) {
      if (!beforeAttempt()) throw fail('daily model call limit reached', 429, 'cap');

      const start = now();
      const log = (outcome, status) => attempts.push({ outcome, ...(status ? { status } : {}), at_ms: start - firstStart, ms: now() - start });
      let res;
      let data = {};
      try {
        res = await fetchFn(url, {
          method: 'POST',
          // The key goes in a header, never in the URL or in any error message.
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        data = await res.json().catch(() => ({}));
      } catch (err) {
        if (err?.name === 'TimeoutError') {
          log('timeout');
          throw fail(`model call failed: timed out after ${timeoutMs} ms`, 504, 'timeout');
        }
        log('network_error');
        if (attempt >= maxAttempts) throw fail('model call failed: network error', 504, 'provider');
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }

      if (res.ok) {
        const parts = data.candidates?.[0]?.content?.parts ?? [];
        const text = parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
        if (text === '') {
          log('empty_reply', res.status);
          const reason = data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? 'no text';
          throw fail(`model returned no text (${reason})`, 502, 'bad_reply');
        }
        log('ok', res.status);
        const usage = data.usageMetadata ?? {};
        return {
          text,
          tokensIn: usage.promptTokenCount ?? 0,
          // Thinking tokens are billed as output, so they count as output here.
          tokensOut: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          model,
          attempts,
        };
      }

      if (res.status === 429) {
        log('rate_limited', 429);
        const wait = retryDelayMs(data);
        if (wait === null || wait > MAX_RETRY_WAIT_MS || attempt >= maxAttempts) {
          throw fail('model rate limit reached (per-minute or per-day quota); try again later', 429, 'rate_limit');
        }
        await sleep(wait);
        continue;
      }

      log('http_error', res.status);
      if (res.status >= 500 && attempt < maxAttempts) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      throw fail(`model call failed: HTTP ${res.status}`, 502, 'provider');
    }
  }

  return { complete, model };
}
