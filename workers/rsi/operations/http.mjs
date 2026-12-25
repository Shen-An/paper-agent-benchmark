// Shared HTTP / token helpers for R06 custom operation plugins.
//
// Every platform request sends `Authorization: Bearer <RSI_RUNNER token>` and
// `Accept: application/json`, uses a 15s per-request timeout combined with the
// optional caller signal, and retries transient failures with 500ms/1000ms/2000ms
// backoff. Tokens and response bodies are never logged; only method, path,
// status and the backend `code` appear in diagnostics.

export const DEFAULT_HTTP_TIMEOUT_MS = 15000;
export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([500, 1000, 2000]);
export const DEFAULT_RUNNER_TOKEN_ENV = 'PAPER_AGENT_RSI_RUNNER_TOKEN';

const RETRYABLE_HTTP_STATUS = new Set([502, 503, 504]);

export class OperationPlatformError extends Error {
  constructor(message, { code, status = null, body = null } = {}) {
    super(message || code || `Platform HTTP error${status ? ` ${status}` : ''}`);
    this.name = 'OperationPlatformError';
    this.code = code || `RSI_HTTP_${status ?? 'ERROR'}`;
    this.status = status;
    this.body = body;
  }
}

function isAbortError(error) {
  return Boolean(
    error &&
      (error.name === 'AbortError' ||
        (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError')),
  );
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
    const err = new Error('Operation aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function sleep(ms, signal) {
  if (signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve the RSI_RUNNER token for one experiment.
 * Priority: `extension/token-store.mjs#getExperimentRunnerToken(experimentId)`,
 * then `process.env[config.runnerTokenEnv || DEFAULT_RUNNER_TOKEN_ENV]`.
 * Throws an error with `code = 'RUNNER_TOKEN_MISSING'` when both are empty.
 */
export async function resolveRunnerToken(config = {}) {
  const experimentId = config?.experimentId;
  try {
    const store = await import('../extension/token-store.mjs');
    if (typeof store?.getExperimentRunnerToken === 'function' && experimentId) {
      const token = store.getExperimentRunnerToken(experimentId);
      if (typeof token === 'string' && token.length > 0) return token;
    }
    // Optional provider injection used by the runner integration.
    if (typeof store?.getRunnerTokenProvider === 'function' && experimentId) {
      const provider = store.getRunnerTokenProvider();
      if (typeof provider === 'function') {
        const provided = await provider(experimentId);
        if (typeof provided === 'string' && provided.length > 0) return provided;
      }
    }
  } catch {
    // Optional module absent or unavailable: fall back to environment.
  }
  const envName = config?.runnerTokenEnv || DEFAULT_RUNNER_TOKEN_ENV;
  const envToken = process.env[envName];
  if (typeof envToken === 'string' && envToken.length > 0) return envToken;
  const err = new Error('RUNNER_TOKEN_MISSING');
  err.code = 'RUNNER_TOKEN_MISSING';
  throw err;
}

function combineSignal(signal) {
  const timeout = AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS);
  if (!signal) return timeout;
  return AbortSignal.any([timeout, signal]);
}

/**
 * Perform one platform HTTP request with bounded retries.
 *
 * GET: retries network errors and any 5xx up to 3 times.
 * POST: retries transient network errors and 502/503/504 up to 3 times;
 *       all other 4xx responses (including 400/409/422) throw immediately.
 */
export async function platformRequest(config, { method, path, body, signal } = {}) {
  throwIfAborted(signal);
  const token = await resolveRunnerToken(config);
  const base = String(config.platformBaseUrl || '').replace(/\/+$/, '');
  const url = `${base}${path}`;
  const isGet = method === 'GET';
  const delays = DEFAULT_RETRY_DELAYS_MS;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    throwIfAborted(signal);
    let response;
    let networkError = null;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: combineSignal(signal),
      });
    } catch (error) {
      if (isAbortError(error) && signal?.aborted) throw error;
      networkError = error;
    }

    if (networkError) {
      if (attempt < delays.length) {
        console.warn(`[rsi-operations] ${method} ${path} network-error retry=${attempt + 1}`);
        await sleep(delays[attempt], signal);
        continue;
      }
      const err = new OperationPlatformError(`PLATFORM_UNAVAILABLE: ${method} ${path}`, {
        code: 'PLATFORM_UNAVAILABLE',
      });
      err.cause = networkError;
      throw err;
    }

    const status = response.status;
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (response.ok) {
      if (parsed === null && text) {
        throw new OperationPlatformError(`INVALID_JSON_RESPONSE: ${method} ${path}`, {
          code: 'INVALID_JSON_RESPONSE',
          status,
          body: text,
        });
      }
      return parsed ?? {};
    }

    const backendCode =
      parsed && typeof parsed === 'object' && typeof parsed.code === 'string' && parsed.code
        ? parsed.code
        : `RSI_HTTP_${status}`;
    const retryable = isGet ? status >= 500 : RETRYABLE_HTTP_STATUS.has(status);
    if (retryable && attempt < delays.length) {
      console.warn(`[rsi-operations] ${method} ${path} status=${status} code=${backendCode} retry=${attempt + 1}`);
      await sleep(delays[attempt], signal);
      continue;
    }
    console.warn(`[rsi-operations] ${method} ${path} status=${status} code=${backendCode}`);
    throw new OperationPlatformError(`${backendCode}: ${method} ${path} failed (${status})`, {
      code: backendCode,
      status,
      body: parsed ?? text,
    });
  }
  throw new OperationPlatformError(`PLATFORM_UNAVAILABLE: ${method} ${path}`, {
    code: 'PLATFORM_UNAVAILABLE',
  });
}

/**
 * Extract `platformRunId` from a Measurement's `profile` TypedArtifact.
 * Returns '' when missing or unreadable.
 */
export async function readProfilePlatformRunId(context, measurement) {
  const profile = measurement?.profile;
  if (!profile) return '';
  const direct = typeof profile === 'object' ? profile.platformRunId : null;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const artifactRef = typeof profile === 'string' ? profile : profile?.artifactRef;
  if (!artifactRef || typeof context?.artifacts?.readJson !== 'function') return '';
  let body;
  try {
    body = await context.artifacts.readJson(artifactRef);
  } catch {
    return '';
  }
  const runId = body && typeof body === 'object' ? body.platformRunId : null;
  return typeof runId === 'string' && runId.trim() ? runId.trim() : '';
}
