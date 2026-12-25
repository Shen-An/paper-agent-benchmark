// In-memory RSI runner token store + resolution order.
//
// Integration code can inject a token either through `setExperimentRunnerToken`
// (e.g. after minting a short-lived `rsitok` for the experiment) or through an
// optional provider function. Resolution order in `resolveRunnerToken`:
//   1. explicit per-call provider / module provider (if it returns a non-empty token)
//   2. module in-memory store for the experiment
//   3. process.env[runnerTokenEnv || 'PAPER_AGENT_RSI_RUNNER_TOKEN']
//   4. throw Error('RUNNER_TOKEN_MISSING') with code RUNNER_TOKEN_MISSING
//
// Tokens are never logged by this module or by the platform client.

const experimentTokens = new Map();
let moduleTokenProvider = null;

/** Store (or clear, when token is null/undefined) the runner token for one experiment. */
export function setExperimentRunnerToken(experimentId, token) {
  if (typeof experimentId !== 'string' || experimentId.length === 0) {
    throw new TypeError('experimentId must be a non-empty string');
  }
  if (token === null || token === undefined) {
    experimentTokens.delete(experimentId);
    return;
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new TypeError('runner token must be a non-empty string (or null to clear)');
  }
  experimentTokens.set(experimentId, token);
}

/** Read the stored token for an experiment, or undefined when absent. */
export function getExperimentRunnerToken(experimentId) {
  return experimentTokens.get(experimentId);
}

/** Clear one experiment's stored token. */
export function clearExperimentRunnerToken(experimentId) {
  experimentTokens.delete(experimentId);
}

/** Clear every stored token (intended for tests / process shutdown). */
export function clearExperimentRunnerTokens() {
  experimentTokens.clear();
}

/**
 * Optional provider injection: `(experimentId) => string | Promise<string|null>`.
 * Pass null to remove a previously registered provider.
 */
export function setRunnerTokenProvider(provider) {
  if (provider !== null && provider !== undefined && typeof provider !== 'function') {
    throw new TypeError('runner token provider must be a function or null');
  }
  moduleTokenProvider = provider ?? null;
}

/** Current module-level provider (may be null). */
export function getRunnerTokenProvider() {
  return moduleTokenProvider;
}

function missingTokenError() {
  const error = new Error('RUNNER_TOKEN_MISSING');
  error.code = 'RUNNER_TOKEN_MISSING';
  return error;
}

/**
 * Resolve the RSI_RUNNER bearer token for one experiment.
 * @param {{ experimentId: string, runnerTokenEnv?: string, tokenProvider?: Function }} options
 * @returns {Promise<string>}
 */
export async function resolveRunnerToken({ experimentId, runnerTokenEnv, tokenProvider } = {}) {
  if (typeof experimentId !== 'string' || experimentId.length === 0) {
    throw new TypeError('experimentId must be a non-empty string');
  }
  const provider = typeof tokenProvider === 'function' ? tokenProvider : moduleTokenProvider;
  if (typeof provider === 'function') {
    const provided = await provider(experimentId);
    if (typeof provided === 'string' && provided.length > 0) return provided;
  }
  const stored = experimentTokens.get(experimentId);
  if (typeof stored === 'string' && stored.length > 0) return stored;
  const envName = typeof runnerTokenEnv === 'string' && runnerTokenEnv.length > 0
    ? runnerTokenEnv
    : 'PAPER_AGENT_RSI_RUNNER_TOKEN';
  const envValue = process.env[envName];
  if (typeof envValue === 'string' && envValue.length > 0) return envValue;
  throw missingTokenError();
}
