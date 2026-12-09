// Short-lived ingest tokens: "<payload>.<signature>", both base64url.
// The payload says which experiment may write and until when; the HMAC signature
// (keyed with INGEST_SECRET) proves the server issued it, so no database lookup is needed.
import crypto from 'node:crypto';

export const INGEST_TOKEN_TTL_MS = 90 * 60 * 1000; // 1.5 hours: enough for a full run

const sign = (payload, secret) =>
  crypto.createHmac('sha256', secret).update(payload).digest('base64url');

export function createIngestToken(experimentId, secret, now = Date.now()) {
  const expiresAt = now + INGEST_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ exp_id: experimentId, expires_at: expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt };
}

// Returns { ok: true, experimentId } or { ok: false, error }.
export function verifyIngestToken(token, secret, now = Date.now()) {
  const invalid = { ok: false, error: 'invalid ingest token' };
  if (typeof token !== 'string' || token === '') return { ok: false, error: 'missing ingest token' };

  const parts = token.split('.');
  if (parts.length !== 2) return invalid;
  const [payload, signature] = parts;

  // Constant-time comparison, so response timing does not leak how much of a guess was right.
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return invalid;

  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return invalid;
  }
  if (!Number.isInteger(data?.exp_id) || !Number.isFinite(data?.expires_at)) return invalid;
  if (now >= data.expires_at) return { ok: false, error: 'ingest token expired' };
  return { ok: true, experimentId: data.exp_id };
}
