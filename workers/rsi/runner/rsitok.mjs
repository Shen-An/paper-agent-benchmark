// R06 rsitok local issuer (must be byte-compatible with R04 RsiTokenService).
import crypto from 'node:crypto';

export function signRsitok({ experimentId, role = 'RSI_RUNNER', secret, exp, ttlSeconds = 3600, jti }) {
  if (!experimentId || typeof experimentId !== 'string') throw new TypeError('experimentId is required');
  if (!secret || typeof secret !== 'string') throw new TypeError('secret is required');
  if (role !== 'RSI_RUNNER' && role !== 'RSI_OPTIMIZER') throw new TypeError('invalid role');
  const expValue = exp == null ? Math.floor(Date.now() / 1000) + ttlSeconds : Number(exp);
  if (!Number.isInteger(expValue) || expValue <= 0) throw new TypeError('invalid exp');
  const payload = {
    experimentId,
    role,
    exp: expValue,
    jti: jti || crypto.randomUUID(),
  };
  const payloadSegment = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigSegment = crypto.createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(payloadSegment, 'ascii')).digest('base64url');
  return { token: 'rsitok.' + payloadSegment + '.' + sigSegment, payload, payloadSegment, sigSegment };
}

export function verifyRsitokLocally(token, secret) {
  if (typeof token !== 'string' || !secret) return { ok: false, reason: 'BAD_INPUT' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'rsitok' || !parts[1] || !parts[2]) return { ok: false, reason: 'BAD_FORMAT' };
  const expected = crypto.createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(parts[1], 'ascii')).digest('base64url');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(parts[2], 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'BAD_SIGNATURE' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'BAD_PAYLOAD' };
  }
  if (!payload || typeof payload.experimentId !== 'string' || !Number.isInteger(payload.exp)) {
    return { ok: false, reason: 'BAD_PAYLOAD' };
  }
  if (payload.exp <= Math.floor(Date.now() / 1000)) return { ok: false, reason: 'EXPIRED', payload };
  return { ok: true, payload };
}

export function sanitizeErrorText(value) {
  const text = value == null ? '' : String(value);
  return text.replace(/rsitok\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/(PAPER_AGENT_RSI_TOKEN_SECRET|OPTIMIZER_API_KEY|PAPER_AGENT_WORKER_TOKEN)=[^\s,;]+/g, '$1=[REDACTED]');
}
