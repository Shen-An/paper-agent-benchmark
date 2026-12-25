// HTTP client for the platform R04 internal RSI endpoints.
//
// Every request:
//   - sends `Authorization: Bearer <RSI_RUNNER token>` (resolved through token-store;
//     the token value is never logged, echoed in errors, or stored in artifacts)
//   - has a 15s per-request timeout (AbortSignal.timeout(15000) combined with the
//     caller signal via AbortSignal.any)
//   - retries network errors and HTTP 5xx up to 3 times with 1s / 2s / 3s delays;
//     exhaustion throws Error with code PLATFORM_UNAVAILABLE
//   - surfaces non-retryable 4xx problem+json errors immediately as PlatformHttpError
//     carrying the backend `code`, `detail`, `violatedPaths` and raw body.

import { codedError } from './errors.mjs';
import { resolveRunnerToken } from './token-store.mjs';

export const DEFAULT_HTTP_TIMEOUT_MS = 15000;
export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 3000]);
export const DEFAULT_RUNNER_TOKEN_ENV = 'PAPER_AGENT_RSI_RUNNER_TOKEN';

export class PlatformHttpError extends Error {
  constructor(message, { code, detail, status, body, violatedPaths } = {}) {
    super(message || code || `Platform HTTP error${status ? ` ${status}` : ''}`);
    this.name = 'PlatformHttpError';
    this.code = code || `RSI_HTTP_${status ?? 'ERROR'}`;
    this.detail = detail ?? null;
    this.status = status ?? null;
    this.body = body ?? null;
    if (Array.isArray(violatedPaths)) this.violatedPaths = violatedPaths;
  }
}

export class PlatformUnavailableError extends Error {
  constructor(message, cause) {
    super(message || 'PLATFORM_UNAVAILABLE');
    this.name = 'PlatformUnavailableError';
    this.code = 'PLATFORM_UNAVAILABLE';
    this.cause = cause;
  }
}

function makeAbortError() {
  return new DOMException('This operation was aborted', 'AbortError');
}

function abortReason(signal) {
  if (!signal) return makeAbortError();
  if (signal.reason !== undefined) return signal.reason;
  return makeAbortError();
}

function sleepAbortable(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
    throw abortReason(signal);
  }
}

function parseJsonSafe(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Create a platform client bound to one experiment.
 *
 * @param {{
 *   platformBaseUrl: string,
 *   experimentId: string,
 *   runnerTokenEnv?: string,
 *   tokenProvider?: (experimentId: string) => string | Promise<string|null>,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   retryDelaysMs?: number[],
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createPlatformClient({
  platformBaseUrl,
  experimentId,
  runnerTokenEnv = DEFAULT_RUNNER_TOKEN_ENV,
  tokenProvider,
  signal,
  timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof platformBaseUrl !== 'string' || platformBaseUrl.trim().length === 0) {
    throw new TypeError('platformBaseUrl must be a non-empty string');
  }
  if (typeof experimentId !== 'string' || experimentId.trim().length === 0) {
    throw new TypeError('experimentId must be a non-empty string');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('global fetch is required to create a platform client');
  }
  const base = platformBaseUrl.replace(/\/+$/, '');
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  let cachedToken = null;

  async function getToken() {
    if (typeof cachedToken === 'string' && cachedToken.length > 0) return cachedToken;
    cachedToken = await resolveRunnerToken({ experimentId, runnerTokenEnv, tokenProvider });
    return cachedToken;
  }

  /**
   * Execute one internal API request with timeout + retry semantics.
   * @returns {Promise<{ status: number, data: any, headers: Headers }>}
   */
  async function request(method, path, { jsonBody, bodyFactory, headers = {}, signal: callSignal } = {}) {
    const callerSignal = callSignal ?? signal;
    throwIfAborted(callerSignal);
    const token = await getToken();
    throwIfAborted(callerSignal);
    const maxAttempts = 1 + delays.length;
    let lastError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) await sleepAbortable(delays[attempt - 1], callerSignal);
      throwIfAborted(callerSignal);

      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = callerSignal
        ? AbortSignal.any([callerSignal, timeoutSignal])
        : timeoutSignal;

      const requestHeaders = {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...headers,
      };
      const init = { method, headers: requestHeaders, signal: combinedSignal };
      if (typeof bodyFactory === 'function') {
        init.body = bodyFactory();
      } else if (jsonBody !== undefined) {
        init.body = JSON.stringify(jsonBody);
        requestHeaders['Content-Type'] = 'application/json';
      }

      let response;
      let responseText = '';
      try {
        response = await fetchImpl(`${base}${path}`, init);
        responseText = await response.text();
      } catch (error) {
        if (callerSignal?.aborted) {
          throwIfAborted(callerSignal);
          throw error;
        }
        // Network failure or per-request timeout: retryable.
        lastError = error;
        continue;
      }

      const parsedBody = parseJsonSafe(responseText);
      if (response.ok) {
        return { status: response.status, data: parsedBody, headers: response.headers };
      }

      if (response.status >= 500) {
        const code = (parsedBody && typeof parsedBody === 'object' && typeof parsedBody.code === 'string')
          ? parsedBody.code
          : `RSI_HTTP_${response.status}`;
        const detail = (parsedBody && typeof parsedBody === 'object' && typeof parsedBody.detail === 'string')
          ? parsedBody.detail
          : (responseText ? responseText.slice(0, 500) : '');
        lastError = new PlatformHttpError(`${code}: ${detail || `HTTP ${response.status}`}`, {
          code,
          detail,
          status: response.status,
          body: parsedBody,
          violatedPaths: parsedBody && typeof parsedBody === 'object' ? parsedBody.violatedPaths : undefined,
        });
        continue;
      }

      // Non-2xx and non-5xx: business/config error, do not retry.
      const code = (parsedBody && typeof parsedBody === 'object' && typeof parsedBody.code === 'string' && parsedBody.code.length > 0)
        ? parsedBody.code
        : `RSI_HTTP_${response.status}`;
      const detail = (parsedBody && typeof parsedBody === 'object' && typeof parsedBody.detail === 'string')
        ? parsedBody.detail
        : (responseText || '');
      throw new PlatformHttpError(`${code}: ${detail || `HTTP ${response.status}`}`, {
        code,
        detail,
        status: response.status,
        body: parsedBody,
        violatedPaths: parsedBody && typeof parsedBody === 'object' ? parsedBody.violatedPaths : undefined,
      });
    }

    throw new PlatformUnavailableError(
      `PLATFORM_UNAVAILABLE: ${method} ${path} failed after ${maxAttempts} attempt(s)`,
      lastError,
    );
  }

  const experimentPath = `/internal/v1/rsi/experiments/${encodeURIComponent(experimentId)}`;

  return {
    /** GET experiment context (RSI_RUNNER view). */
    async getExperiment() {
      const result = await request('GET', experimentPath);
      return result.data;
    },

    /** POST multipart candidate bundle. `zipBytes` is a Buffer/Uint8Array. */
    async uploadBundle({ zipBytes, parentCandidateVersion } = {}) {
      if (!(zipBytes instanceof Uint8Array)) {
        throw new TypeError('uploadBundle requires zipBytes as a Buffer or Uint8Array');
      }
      const bodyFactory = () => {
        const form = new FormData();
        form.append('experimentId', experimentId);
        if (parentCandidateVersion !== null && parentCandidateVersion !== undefined && String(parentCandidateVersion).length > 0) {
          form.append('parentCandidateVersion', String(parentCandidateVersion));
        }
        form.append('bundle', new Blob([zipBytes], { type: 'application/zip' }), 'bundle.zip');
        return form;
      };
      const result = await request('POST', '/internal/v1/rsi/bundles', { bodyFactory });
      return result.data;
    },

    /** POST a round pre-registration row for this experiment. */
    async registerRound(payload) {
      const result = await request('POST', `${experimentPath}/rounds`, { jsonBody: payload });
      return result.data;
    },

    /** POST an internal RSI run request. `runPurpose` is never sent. */
    async submitRun(payload) {
      const result = await request('POST', '/internal/v1/rsi/runs', { jsonBody: payload });
      return result.data;
    },

    /** GET a run's full detail (RSI_RUNNER view). */
    async getRun(runId) {
      const result = await request('GET', `/internal/v1/rsi/runs/${encodeURIComponent(String(runId))}`);
      return result.data;
    },
  };
}

/** Convenience for callers that only need the coded error shape. */
export function platformUnavailable(message, cause) {
  return codedError('PLATFORM_UNAVAILABLE', message || 'PLATFORM_UNAVAILABLE', { cause });
}
