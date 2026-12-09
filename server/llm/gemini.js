// Adapter for the Gemini API: complete({ system, messages }) -> { text, tokensIn, tokensOut, model }.
// Swapping providers means writing another file with the same complete() shape.
//
// Retries: 5xx, network errors and timeouts are retried with backoff. A 429 is retried
// only when Google asks for a short wait (a per-minute limit); a per-day limit is not.
// beforeAttempt() runs before EVERY call to Google, so our daily count matches theirs;
// if it returns false, no call is made.

export class LlmError extends Error {
  constructor(message, { status, kind }) {
    super(message);
    this.status = status; // HTTP status to return to our client
    this.kind = kind; // 'cap' | 'rate_limit' | 'provider' | 'bad_reply'
  }
}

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
  timeoutMs = 60_000,
  maxAttempts = 3,
  baseDelayMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  async function complete({ system, messages, beforeAttempt = () => true }) {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
    });

    for (let attempt = 1; ; attempt++) {
      if (!beforeAttempt()) throw new LlmError('daily model call limit reached', { status: 429, kind: 'cap' });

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
        const reason = err?.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : 'network error';
        if (attempt >= maxAttempts) throw new LlmError(`model call failed: ${reason}`, { status: 504, kind: 'provider' });
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }

      if (res.ok) {
        const parts = data.candidates?.[0]?.content?.parts ?? [];
        const text = parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
        if (text === '') {
          const reason = data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? 'no text';
          throw new LlmError(`model returned no text (${reason})`, { status: 502, kind: 'bad_reply' });
        }
        const usage = data.usageMetadata ?? {};
        return {
          text,
          tokensIn: usage.promptTokenCount ?? 0,
          // Thinking tokens are billed as output, so they count as output here.
          tokensOut: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          model,
        };
      }

      if (res.status === 429) {
        const wait = retryDelayMs(data);
        if (wait === null || wait > MAX_RETRY_WAIT_MS || attempt >= maxAttempts) {
          throw new LlmError('model rate limit reached (per-minute or per-day quota); try again later', { status: 429, kind: 'rate_limit' });
        }
        await sleep(wait);
        continue;
      }

      if (res.status >= 500 && attempt < maxAttempts) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      throw new LlmError(`model call failed: HTTP ${res.status}`, { status: 502, kind: 'provider' });
    }
  }

  return { complete, model };
}
