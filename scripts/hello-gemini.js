// Step 1: one model call from Node, to prove the key and model work.
// Run with: npm run hello   (loads .env via Node's built-in --env-file)

const apiKey = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_MODEL;

if (!apiKey || !model) {
  console.error('Missing GEMINI_API_KEY or GEMINI_MODEL in .env (see .env.example).');
  process.exit(1);
}

const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const body = {
  contents: [{ role: 'user', parts: [{ text: 'Reply with one short sentence: what is 2 + 2?' }] }],
};

try {
  const res = await fetch(url, {
    method: 'POST',
    // The key goes in a header, not the URL, so it never shows up in logged URLs.
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    // Print only the status and the provider's message, never the request headers.
    console.error(`Request failed: HTTP ${res.status} ${data.error?.message ?? ''}`);
    process.exit(1);
  }

  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  const usage = data.usageMetadata ?? {};

  console.log(`Model:      ${model}`);
  console.log(`Reply:      ${text.trim() || '(empty reply)'}`);
  console.log(`Tokens in:  ${usage.promptTokenCount ?? '?'}`);
  console.log(`Tokens out: ${usage.candidatesTokenCount ?? '?'}`);
} catch (err) {
  console.error(`Network error: ${err.message}`);
  process.exit(1);
}
