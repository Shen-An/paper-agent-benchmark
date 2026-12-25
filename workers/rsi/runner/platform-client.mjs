// R06 platform HTTP client for rsi-runner (supervisor + rescue paths).
import { sanitizeErrorText } from './rsitok.mjs';

export class PlatformClientError extends Error {
  constructor(status, code, detail, bodyText) {
    super(sanitizeErrorText(detail || code || 'PLATFORM_ERROR'));
    this.name = 'PlatformClientError';
    this.status = status;
    this.code = code || 'PLATFORM_ERROR';
    this.bodyText = bodyText;
  }
}

export function createPlatformClient({ platformBaseUrl, tokenProvider, fetchImpl = fetch, timeoutMs = 20000 }) {
  const base = String(platformBaseUrl || '').replace(/\/+$/, '');
  if (!base) throw new TypeError('platformBaseUrl is required');

  async function request(method, path, body, opts = {}) {
    const token = typeof tokenProvider === 'function' ? await tokenProvider() : tokenProvider;
    if (!token) throw new PlatformClientError(401, 'RUNNER_TOKEN_MISSING', 'runner token missing');
    const signal = opts.signal ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs || timeoutMs), opts.signal])
      : AbortSignal.timeout(opts.timeoutMs || timeoutMs);
    const url = base + path;
    const attempts = method === 'GET' || opts.idempotent ? 3 : 2;
    let lastError;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetchImpl(url, {
          method,
          headers: {
            Authorization: 'Bearer ' + token,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(opts.headers || {}),
          },
          body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
          signal,
        });
        const raw = await res.text();
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = { raw }; }
        if (res.ok) return parsed;
        const code = parsed && parsed.code ? parsed.code : 'HTTP_' + res.status;
        const detail = parsed && parsed.detail ? parsed.detail : raw;
        const err = new PlatformClientError(res.status, code, detail, raw);
        if (res.status >= 500 || res.status === 429) {
          lastError = err;
          if (i + 1 < attempts) {
            await new Promise((r) => setTimeout(r, 500 * (i + 1)));
            continue;
          }
        }
        throw err;
      } catch (e) {
        if (e instanceof PlatformClientError) throw e;
        lastError = e;
        if (signal.aborted) throw e;
        if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    throw lastError;
  }

  return {
    queue: (signal) => request('GET', '/internal/v1/rsi/queue', undefined, { signal }),
    getExperiment: (id, signal) => request('GET', `/internal/v1/rsi/experiments/${encodeURIComponent(id)}`, undefined, { signal }),
    transitionStatus: (id, body, signal) => request('POST', `/internal/v1/rsi/experiments/${encodeURIComponent(id)}/status`, body, { signal, idempotent: true }),
    listRuns: (id, signal) => request('GET', `/internal/v1/rsi/experiments/${encodeURIComponent(id)}/runs?limit=200`, undefined, { signal }),
    submitRun: (body, signal) => request('POST', '/internal/v1/rsi/runs', body, { signal, idempotent: true }),
    getRun: (runId, signal) => request('GET', `/internal/v1/rsi/runs/${encodeURIComponent(runId)}`, undefined, { signal }),
    finalize: (id, body, signal) => request('POST', `/internal/v1/rsi/experiments/${encodeURIComponent(id)}/finalize`, body, { signal, idempotent: true }),
    request,
  };
}
