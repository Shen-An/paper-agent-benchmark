// `evaluator.paper-benchmark` — ARSI OperationDefinition implementing contract.agentbench.
//
// The evaluator is a bridge: it calls the platform R04 internal RSI HTTP API
// (experiment context, candidate bundle upload, round pre-registration, run
// submission/polling) and records an ARSI `rsi.measurement/v1` Measurement via
// `context.recordMeasurement`. Candidate scope is independently re-checked with
// the shared R05 Target guard (`workers/rsi/lib/target-scope.mjs`) before any
// bundle upload or run submission.
//
// Fatal/orchestration errors throw (code preserved):
//   RUNNER_TOKEN_MISSING, TASK_SET_MISMATCH, ROUND_LIMIT_EXCEEDED,
//   BUNDLE_DIGEST_MISMATCH, PLATFORM_UNAVAILABLE, PLATFORM_RUN_TIMEOUT,
//   RUN_CANCELLED, plus abort errors from context.signal.
// Business outcomes (FAILED cases, INFRA_ERROR, PENDING_REVIEW, Target guard
// rejection) return a valid Measurement and `{ measurementRef }` normally.

import { candidateVersionFor, computeBundleDigest, sha256Hex } from '../lib/canonical-digest.mjs';
import { buildCanonicalZip } from '../lib/canonical-zip.mjs';
import { buildTargetSchema, targetSpecFromSchema, verifyCandidateDiff } from '../lib/target-scope.mjs';
import { agentbenchContract as upstreamAgentbenchContract, parseFileTree } from './upstream.mjs';
import { createPlatformClient, PlatformHttpError } from './platform-client.mjs';
import { codedError, isEnoent } from './errors.mjs';
import { assembleGuardRejectedMeasurement, assembleMeasurement } from './measurement.mjs';
import { loadBaselineBundleTree, overlayTree } from '../lib/bundle-tree.mjs';

export const PAPER_BENCHMARK_EVALUATOR_ID = 'evaluator.paper-benchmark';
export const DEFAULT_RUNNER_TOKEN_ENV = 'PAPER_AGENT_RSI_RUNNER_TOKEN';
export const DEFAULT_POLL_INTERVAL_MS = 3000;
export const DEFAULT_RUN_TIMEOUT_MS = 3600000;
export const BRIDGE_FACT_KIND = 'rsi-paper-bridge-state';

export const PAPER_BENCHMARK_CONFIG_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['platformBaseUrl', 'experimentId'],
  properties: {
    platformBaseUrl: { type: 'string', minLength: 1 },
    experimentId: { type: 'string', minLength: 1 },
    runnerTokenEnv: { type: 'string', default: DEFAULT_RUNNER_TOKEN_ENV },
    pollIntervalMs: { type: 'integer', minimum: 200 },
    runTimeoutMs: { type: 'integer', minimum: 1000 },
    baselineBundleDir: { type: 'string', minLength: 1 },
  },
};

const INITIAL_BRIDGE_STATE = Object.freeze({
  currentRound: 0,
  lastTrainCallId: null,
  baselineValCallId: null,
  baselineValRunId: null,
  baselineDurationMs: null,
});

const SAFE_FACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * ARSI FileFacts uses `safeId`: ^[A-Za-z0-9][A-Za-z0-9._-]*$.
 * Platform experiment IDs (`RSI-<hex>`) satisfy it directly; anything else is
 * mapped to a deterministic sha256-derived identifier.
 */
export function bridgeFactId(experimentId) {
  const text = String(experimentId ?? '');
  return SAFE_FACT_ID_RE.test(text) ? text : 'exp-' + sha256Hex(text).slice(0, 32);
}

function normalizeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('evaluator.paper-benchmark config must be an object');
  }
  if (typeof config.platformBaseUrl !== 'string' || config.platformBaseUrl.trim().length === 0) {
    throw new TypeError('evaluator.paper-benchmark config.platformBaseUrl must be a non-empty string');
  }
  if (typeof config.experimentId !== 'string' || config.experimentId.trim().length === 0) {
    throw new TypeError('evaluator.paper-benchmark config.experimentId must be a non-empty string');
  }
  const pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const runTimeoutMs = config.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 200) {
    throw new RangeError('evaluator.paper-benchmark config.pollIntervalMs must be an integer >= 200');
  }
  if (!Number.isInteger(runTimeoutMs) || runTimeoutMs < 1000) {
    throw new RangeError('evaluator.paper-benchmark config.runTimeoutMs must be an integer >= 1000');
  }
  return {
    platformBaseUrl: config.platformBaseUrl,
    experimentId: config.experimentId,
    runnerTokenEnv: config.runnerTokenEnv ?? DEFAULT_RUNNER_TOKEN_ENV,
    pollIntervalMs,
    runTimeoutMs,
    ...(config.baselineBundleDir ? { baselineBundleDir: config.baselineBundleDir } : {}),
  };
}

function normalizeStatus(status) {
  return typeof status === 'string' ? status.toUpperCase() : '';
}

function isCancelledStatus(status) {
  return status === 'CANCELLING' || status === 'CANCELLED';
}

function makeAbortError() {
  return new DOMException('This operation was aborted', 'AbortError');
}

function abortReason(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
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

async function throwRunCancelled(context) {
  if (context.signal?.aborted) {
    if (typeof context.signal.throwIfAborted === 'function') context.signal.throwIfAborted();
    throw abortReason(context.signal);
  }
  throw codedError('RUN_CANCELLED', 'Platform run cancelled');
}

async function readBridgeState(context, experimentId) {
  const factId = bridgeFactId(experimentId);
  let raw = null;
  try {
    raw = await context.facts.read(BRIDGE_FACT_KIND, factId);
  } catch (error) {
    if (!isEnoent(error)) throw error;
    raw = null;
  }
  const state = { ...INITIAL_BRIDGE_STATE };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (Number.isSafeInteger(raw.currentRound) && raw.currentRound >= 0) state.currentRound = raw.currentRound;
    if (typeof raw.lastTrainCallId === 'string') state.lastTrainCallId = raw.lastTrainCallId;
    if (typeof raw.baselineValCallId === 'string') state.baselineValCallId = raw.baselineValCallId;
    if (typeof raw.baselineValRunId === 'string') state.baselineValRunId = raw.baselineValRunId;
    if (typeof raw.baselineDurationMs === 'number' && Number.isFinite(raw.baselineDurationMs)) {
      state.baselineDurationMs = raw.baselineDurationMs;
    }
  }
  return { factId, state };
}

async function writeBridgeState(context, factId, state) {
  await context.facts.write(BRIDGE_FACT_KIND, factId, { ...state });
}

async function patchBridgeState(context, experimentId, patch) {
  const { factId, state } = await readBridgeState(context, experimentId);
  const next = { ...state, ...patch };
  await writeBridgeState(context, factId, next);
  return next;
}

const SUITE_BY_KEY = Object.freeze([
  { key: 'train', purpose: 'RSI_TRAIN' },
  { key: 'val', purpose: 'RSI_VAL' },
  { key: 'test', purpose: 'RSI_TEST' },
]);

/** Match input.taskIds against the three frozen suite case ID sets (order-insensitive, exact). */
export function matchRunPurpose(exp, taskIds) {
  const sorted = [...taskIds].sort();
  const suites = exp && typeof exp === 'object' ? exp.suites : null;
  if (!suites || typeof suites !== 'object') return null;
  for (const { key, purpose } of SUITE_BY_KEY) {
    const suite = suites[key];
    if (!suite || !Array.isArray(suite.benchmarkCaseIds)) continue;
    const expected = [...suite.benchmarkCaseIds].sort();
    if (expected.length !== sorted.length) continue;
    let equal = true;
    for (let index = 0; index < expected.length; index += 1) {
      if (expected[index] !== sorted[index]) { equal = false; break; }
    }
    if (!equal) continue;
    // Compatibility: suite ID lives on suites.<key>.benchmarkSuiteId; fall back to
    // the top-level trainSuiteId/valSuiteId/testSuiteId alias when absent.
    const benchmarkSuiteId = suite.benchmarkSuiteId ?? exp[`${key}SuiteId`] ?? null;
    if (typeof benchmarkSuiteId !== 'string' || benchmarkSuiteId.length === 0) {
      throw codedError('INVALID_EXPERIMENT_CONTEXT', `Experiment context is missing suites.${key}.benchmarkSuiteId`);
    }
    return { runPurpose: purpose, suiteKey: key, suite, benchmarkSuiteId };
  }
  return null;
}

function parseTargetScope(exp) {
  const raw = exp?.targetScope;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      throw codedError('INVALID_TARGET_SCOPE', 'Experiment targetScope is not valid JSON');
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw codedError('INVALID_TARGET_SCOPE', 'Experiment context is missing targetScope');
  }
  return raw;
}

function maxRoundsOf(exp) {
  const raw = exp?.budget?.maxRounds ?? exp?.maxRounds;
  const value = typeof raw === 'string' && raw.trim().length > 0 ? Number(raw) : raw;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw codedError('INVALID_EXPERIMENT_CONTEXT', 'Experiment context is missing a valid budget.maxRounds');
  }
  return value;
}

function extractOptimizerModelLabel(exp) {
  const resource = exp?.optimizerResource;
  const candidates = [
    exp?.optimizerModelLabel,
    typeof resource === 'string' ? resource : undefined,
    resource && typeof resource === 'object' ? resource.modelLabel : undefined,
    resource && typeof resource === 'object' ? resource.modelId : undefined,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

/**
 * Advance the per-experiment bridge cursor and derive the execution round.
 * State is persisted before network work; retries with the same callId never
 * double-increment the training round.
 */
async function deriveRound({ context, experimentId, runPurpose, maxRounds }) {
  const callId = context.callId;
  if (typeof callId !== 'string' || callId.length === 0) {
    throw codedError('INVALID_CONTEXT', 'context.callId must be a non-empty string');
  }
  const { factId, state: current } = await readBridgeState(context, experimentId);
  const next = { ...current };
  let dirty = false;
  let rsiRoundNo;

  if (runPurpose === 'RSI_TRAIN') {
    if (current.lastTrainCallId !== callId) {
      next.currentRound = current.currentRound + 1;
      next.lastTrainCallId = callId;
      dirty = true;
    }
    rsiRoundNo = next.currentRound;
  } else if (runPurpose === 'RSI_VAL') {
    if (current.baselineValCallId === null || current.baselineValCallId === undefined) {
      next.baselineValCallId = callId;
      dirty = true;
      rsiRoundNo = 0;
    } else if (current.baselineValCallId === callId) {
      rsiRoundNo = 0;
    } else {
      rsiRoundNo = Math.max(1, current.currentRound);
    }
  } else if (runPurpose === 'RSI_TEST') {
    rsiRoundNo = 0;
  } else {
    throw codedError('INVALID_RUN_PURPOSE', `Unsupported run purpose ${String(runPurpose)}`);
  }

  if (runPurpose === 'RSI_TRAIN' && (rsiRoundNo < 1 || rsiRoundNo > maxRounds)) {
    throw codedError('ROUND_LIMIT_EXCEEDED', `ROUND_LIMIT_EXCEEDED: training round ${rsiRoundNo} exceeds maxRounds ${maxRounds}`);
  }
  if (runPurpose === 'RSI_VAL' && (rsiRoundNo < 0 || rsiRoundNo > maxRounds)) {
    throw codedError('ROUND_LIMIT_EXCEEDED', `ROUND_LIMIT_EXCEEDED: validation round ${rsiRoundNo} exceeds maxRounds ${maxRounds}`);
  }

  if (dirty) await writeBridgeState(context, factId, next);
  return { factId, state: next, rsiRoundNo };
}

// Cache parsed initial/candidate trees per artifact store (content-addressed, immutable).
const treeCaches = new WeakMap();
const baselineBundleTrees = new WeakMap();

function treeCacheFor(context) {
  const key = context?.artifacts;
  if (!key || typeof key !== 'object') return null;
  let cache = treeCaches.get(key);
  if (!cache) {
    cache = new Map();
    treeCaches.set(key, cache);
  }
  return cache;
}

async function loadCandidateTree(context, candidateRef, cache, prefetchedCandidate, cfg) {
  const candidate = prefetchedCandidate ?? await context.readCandidate(candidateRef);
  const artifactRef = candidate?.artifactRef;
  if (typeof artifactRef !== 'string' || artifactRef.length === 0) {
    throw codedError('INVALID_CANDIDATE', `Candidate ${String(candidateRef)} is missing artifactRef`);
  }
  if (cache && cache.has(artifactRef)) return cache.get(artifactRef);
  const parsed = parseFileTree(await context.artifacts.readJson(artifactRef));
  const baseTree = cfg ? baselineBundleTrees.get(cfg) : null;
  const tree = baseTree ? overlayTree(baseTree, parsed) : parsed;
  if (cache) cache.set(artifactRef, tree);
  return tree;
}

function conflictExistingCandidateVersion(error) {
  if (!(error instanceof PlatformHttpError) || error.status !== 409 || error.code !== 'ROUND_CANDIDATE_CONFLICT') {
    return undefined;
  }
  const body = error.body;
  if (!body || typeof body !== 'object') return undefined;
  const candidates = [
    body.candidateVersion,
    body.candidate_version,
    body.existingCandidateVersion,
    body.existing_candidate_version,
    body.existing && typeof body.existing === 'object' ? body.existing.candidateVersion : undefined,
    body.existing && typeof body.existing === 'object' ? body.existing.candidate_version : undefined,
    body.round && typeof body.round === 'object' ? body.round.candidateVersion : undefined,
    body.round && typeof body.round === 'object' ? body.round.candidate_version : undefined,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Register the candidate round row. Reuses an existing row for the same
 * content-addressed candidate when `exp.rounds` exposes it; otherwise tries
 * Math.max(1, rsiRoundNo) and, on 409 ROUND_CANDIDATE_CONFLICT, walks the
 * remaining 1..maxRounds rows until one is accepted.
 */
async function registerRoundRow({
  client,
  exp,
  runPurpose,
  rsiRoundNo,
  currentRound,
  maxRounds,
  candidateVersion,
  parentLabel,
  bundleDigest,
  candidateDiff,
}) {
  if (Array.isArray(exp?.rounds)) {
    const existing = exp.rounds.find((row) => row
      && typeof row === 'object'
      && row.candidateVersion === candidateVersion
      && Number.isSafeInteger(row.roundNo)
      && row.roundNo >= 1
      && row.roundNo <= maxRounds);
    if (existing) return existing.roundNo;
  }

  let preferred = Math.max(1, rsiRoundNo);
  // RSI_TEST is anchored at round 0; if earlier training rounds exist, try the
  // current round row first (010 §2.1) before conflict retries.
  if (runPurpose === 'RSI_TEST' && currentRound > 0) {
    preferred = Math.min(maxRounds, Math.max(1, currentRound));
  }
  if (preferred > maxRounds) preferred = maxRounds;

  const order = [];
  for (let roundNo = preferred; roundNo <= maxRounds; roundNo += 1) order.push(roundNo);
  for (let roundNo = 1; roundNo < preferred; roundNo += 1) order.push(roundNo);

  let lastConflict = null;
  for (const roundNo of order) {
    try {
      await client.registerRound({
        roundNo,
        candidateVersion,
        parentVersion: parentLabel,
        bundleDigest,
        candidateDiff,
        status: 'RUNNING',
      });
      return roundNo;
    } catch (error) {
      if (error instanceof PlatformHttpError && error.status === 409 && error.code === 'ROUND_CANDIDATE_CONFLICT') {
        const existingVersion = conflictExistingCandidateVersion(error);
        if (existingVersion === candidateVersion) return roundNo;
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }
  if (lastConflict) throw lastConflict;
  throw codedError('ROUND_CANDIDATE_CONFLICT', 'ROUND_CANDIDATE_CONFLICT: no free rsi_rounds row available');
}

async function waitForTerminalRun({ client, context, runId, pollIntervalMs, runTimeoutMs }) {
  const deadline = Date.now() + runTimeoutMs;
  for (;;) {
    context.signal?.throwIfAborted?.();
    if (Date.now() >= deadline) {
      throw codedError('PLATFORM_RUN_TIMEOUT', `PLATFORM_RUN_TIMEOUT: run ${runId} did not reach a terminal state within ${runTimeoutMs}ms`);
    }
    const run = await client.getRun(runId);
    context.signal?.throwIfAborted?.();
    if (!run || typeof run !== 'object') {
      throw codedError('RUN_RESPONSE_INVALID', `Platform run ${runId} response is empty`);
    }
    const status = normalizeStatus(run.status);
    if (isCancelledStatus(status)) await throwRunCancelled(context);
    if (status === 'COMPLETED' || status === 'REVIEW_REQUIRED' || status === 'FAILED') return run;

    // Still queued/running: also observe experiment-level cancellation.
    const expNow = await client.getExperiment();
    context.signal?.throwIfAborted?.();
    if (isCancelledStatus(normalizeStatus(expNow?.executionStatus))) await throwRunCancelled(context);

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw codedError('PLATFORM_RUN_TIMEOUT', `PLATFORM_RUN_TIMEOUT: run ${runId} did not reach a terminal state within ${runTimeoutMs}ms`);
    }
    await sleepAbortable(Math.min(pollIntervalMs, remaining), context.signal);
  }
}

function resolveMeasurementRef(recorded) {
  const ref = typeof recorded === 'string' ? recorded : recorded?.ref;
  if (typeof ref !== 'string' || ref.length === 0) {
    throw codedError('MEASUREMENT_REF_INVALID', 'context.recordMeasurement did not return a measurement ref string');
  }
  return ref;
}

/**
 * Build the evaluator OperationDefinition.
 * `contract` defaults to the upstream `agentbenchContract`; pass the caller's
 * object to guarantee Registry.assertContract identity/digest match.
 */
export function paperBenchmarkDefinition(contract = upstreamAgentbenchContract) {
  const resolvedContract = contract ?? upstreamAgentbenchContract;
  return {
    id: PAPER_BENCHMARK_EVALUATOR_ID,
    description: 'Paper Agent benchmark evaluator: runs frozen RSI suites through the platform R04 internal API and maps case results to ARSI Measurements',
    contract: resolvedContract,
    configSchema: PAPER_BENCHMARK_CONFIG_SCHEMA,
    create(config, services) {
      const resolvedConfig = normalizeConfig(config);
      if (resolvedConfig.baselineBundleDir) baselineBundleTrees.set(resolvedConfig, loadBaselineBundleTree(resolvedConfig.baselineBundleDir));
      const tokenProvider = typeof services?.tokenProvider === 'function' ? services.tokenProvider : undefined;

      async function execute(input, context) {
        context.signal?.throwIfAborted?.();
        const startedAt = new Date().toISOString();
        const experimentId = resolvedConfig.experimentId;
        const { pollIntervalMs, runTimeoutMs, runnerTokenEnv } = resolvedConfig;

  const client = createPlatformClient({
          platformBaseUrl: resolvedConfig.platformBaseUrl,
          experimentId,
          runnerTokenEnv,
          tokenProvider,
          signal: context.signal,
        });

        // 1. Experiment context + purpose derivation. Token resolution happens on
        //    this first request; RUNNER_TOKEN_MISSING / TASK_SET_MISMATCH throw
        //    before any bridge state is modified.
        const exp = await client.getExperiment();
        context.signal?.throwIfAborted?.();
        if (!exp || typeof exp !== 'object' || Array.isArray(exp)) {
          throw codedError('INVALID_EXPERIMENT_CONTEXT', 'Platform experiment response is empty');
        }
        if (isCancelledStatus(normalizeStatus(exp.executionStatus))) await throwRunCancelled(context);

        const taskIds = Array.isArray(input?.taskIds) ? input.taskIds : [];
        const matched = matchRunPurpose(exp, taskIds);
        if (!matched) {
          throw codedError('TASK_SET_MISMATCH', 'TASK_SET_MISMATCH: input.taskIds does not exactly match any frozen experiment suite');
        }
        const { runPurpose, suite, benchmarkSuiteId } = matched;
        const maxRounds = maxRoundsOf(exp);
        const targetScope = parseTargetScope(exp);
        const baseReleaseId = exp.baseReleaseId;
        if (typeof baseReleaseId !== 'string' || baseReleaseId.length === 0) {
          throw codedError('INVALID_EXPERIMENT_CONTEXT', 'Experiment context is missing baseReleaseId');
        }

        // 2. Round cursor derivation (facts-backed, callId idempotent).
        const roundInfo = await deriveRound({ context, experimentId, runPurpose, maxRounds });
        const rsiRoundNo = roundInfo.rsiRoundNo;
        const currentRound = roundInfo.state.currentRound;

        // 3. Candidate + initial baseline trees.
        const cand = await context.readCandidate(input.candidateRef);
        const treeCache = treeCacheFor(context);
        const candidateTree = await loadCandidateTree(context, input.candidateRef, treeCache, cand, resolvedConfig);
        const candidateBundleDigest = computeBundleDigest(candidateTree);

        const meta = await context.applicationMetadata();
        const initialCandidateRef = meta?.initialCandidateRef;
        if (typeof initialCandidateRef !== 'string' || initialCandidateRef.length === 0) {
          throw codedError('INVALID_APPLICATION_METADATA', 'applicationMetadata().initialCandidateRef is missing');
        }
        const initialTree = initialCandidateRef === input.candidateRef
          ? candidateTree
          : await loadCandidateTree(context, initialCandidateRef, treeCache, undefined, resolvedConfig);
        const baselineBundleDigest = computeBundleDigest(initialTree);
        const baseBundleDigest = (typeof exp.baseBundleDigest === 'string' && exp.baseBundleDigest.length > 0)
          ? exp.baseBundleDigest
          : baselineBundleDigest;
        const optimizerModelLabel = extractOptimizerModelLabel(exp);

        // 4. Subject selection: baseline release vs real candidate (with Target guard).
        let subject;
        let targetGuard = null;
        let candidateVersion = null;

        const isBaselineVal = runPurpose === 'RSI_VAL' && rsiRoundNo === 0;
        const isBaselineContent = candidateBundleDigest === baselineBundleDigest;

        if (isBaselineVal || isBaselineContent) {
          subject = {
            kind: 'release',
            agentReleaseId: baseReleaseId,
            candidateVersion: null,
            bundleDigest: baseBundleDigest,
            label: baseReleaseId,
          };
        } else {
          const parentRef = cand.parentRef || initialCandidateRef;
          let parentTree;
          if (parentRef === input.candidateRef) parentTree = candidateTree;
          else if (parentRef === initialCandidateRef) parentTree = initialTree;
          else parentTree = await loadCandidateTree(context, parentRef, treeCache, undefined, resolvedConfig);
          const parentBundleDigest = computeBundleDigest(parentTree);
          const parentLabel = parentBundleDigest === baselineBundleDigest
            ? baseReleaseId
            : candidateVersionFor(parentBundleDigest);

          let targetSchema;
          try {
            targetSchema = buildTargetSchema(targetScope, initialTree);
          } catch (error) {
            throw codedError('INVALID_TARGET_SCOPE', `Invalid experiment targetScope: ${error instanceof Error ? error.message : String(error)}`);
          }
          const targetSpec = targetSpecFromSchema(targetSchema);
          const diffResult = verifyCandidateDiff(parentTree, candidateTree, targetSpec);

          if (diffResult.passed === false) {
            const finishedAt = new Date().toISOString();
            const measurement = await assembleGuardRejectedMeasurement({
              context,
              input,
              exp,
              suite,
              benchmarkSuiteId,
              runPurpose,
              rsiRoundNo,
              cand,
              candidateBundleDigest,
              guard: { reasonCode: diffResult.reasonCode, violatedPaths: diffResult.violatedPaths },
              startedAt,
              finishedAt,
              optimizerModelLabel,
            });
            const recorded = await context.recordMeasurement(measurement);
            return { measurementRef: resolveMeasurementRef(recorded) };
          }

          targetGuard = {
            passed: true,
            reasonCode: diffResult.reasonCode,
            violatedPaths: diffResult.violatedPaths,
          };
          candidateVersion = candidateVersionFor(candidateBundleDigest);

          // Upload the canonical zip, verify the platform-computed digest, then
          // pre-register the candidate round row.
          const zipBytes = buildCanonicalZip(candidateTree);
          const upload = await client.uploadBundle({ zipBytes, parentCandidateVersion: parentLabel });
          const uploadedDigest = upload?.bundleDigest;
          if (uploadedDigest !== candidateBundleDigest) {
            throw codedError(
              'BUNDLE_DIGEST_MISMATCH',
              `BUNDLE_DIGEST_MISMATCH: local ${candidateBundleDigest} != platform ${String(uploadedDigest)}`,
            );
          }
          await registerRoundRow({
            client,
            exp,
            runPurpose,
            rsiRoundNo,
            currentRound,
            maxRounds,
            candidateVersion,
            parentLabel,
            bundleDigest: candidateBundleDigest,
            candidateDiff: diffResult.diff,
          });
          subject = {
            kind: 'candidate',
            agentReleaseId: null,
            candidateVersion,
            bundleDigest: candidateBundleDigest,
            label: candidateVersion,
          };
        }

        // 5. Idempotent run submission (runPurpose is never sent; the platform derives it).
        const subjectIdentity = subject.agentReleaseId || subject.candidateVersion;
        const sortedTaskIds = [...taskIds].sort();
        const idemMaterial = [
          experimentId,
          runPurpose,
          String(rsiRoundNo),
          subjectIdentity,
          subject.bundleDigest,
          sortedTaskIds.join(','),
        ].join('|');
        const idempotencyKey = 'rsi-' + sha256Hex(idemMaterial).slice(0, 40);

        const runPayload = { experimentId, benchmarkSuiteId, rsiRoundNo, idempotencyKey };
        if (subject.kind === 'release') {
          runPayload.agentReleaseId = subject.agentReleaseId;
        } else {
          runPayload.candidateVersion = subject.candidateVersion;
          runPayload.bundleDigest = subject.bundleDigest;
        }
        const submitted = await client.submitRun(runPayload);
        const submittedRunId = submitted?.runId ?? submitted?.id;
        if (submittedRunId === undefined || submittedRunId === null || String(submittedRunId).length === 0) {
          throw codedError('RUN_RESPONSE_INVALID', 'POST /runs response is missing runId');
        }
        const runId = String(submittedRunId);

        // Confirmed submit/reuse: charge exactly once for this execution.
        if (typeof context.charge === 'function') await context.charge('evaluationRuns', 1);

        const isBaselineValidation = runPurpose === 'RSI_VAL' && rsiRoundNo === 0;
        if (isBaselineValidation) {
          await patchBridgeState(context, experimentId, { baselineValRunId: runId });
        }

        // 6. Poll to a terminal state.
        const pollStartedMs = Date.now();
        const run = await waitForTerminalRun({ client, context, runId, pollIntervalMs, runTimeoutMs });
        const finishedAt = new Date().toISOString();

        if (isBaselineValidation) {
          let durationMs = Date.now() - pollStartedMs;
          const runStarted = Date.parse(run?.startedAt ?? '');
          const runFinished = Date.parse(run?.finishedAt ?? '');
          if (Number.isFinite(runStarted) && Number.isFinite(runFinished) && runFinished >= runStarted) {
            durationMs = runFinished - runStarted;
          }
          await patchBridgeState(context, experimentId, { baselineValRunId: runId, baselineDurationMs: durationMs });
        }

        // 7. Assemble + record Measurement.
        const measurement = await assembleMeasurement({
          context,
          input,
          exp,
          suite,
          benchmarkSuiteId,
          runPurpose,
          rsiRoundNo,
          subject,
          run,
          runId,
          cand,
          startedAt,
          finishedAt,
          targetGuard,
          optimizerModelLabel,
        });
        const recorded = await context.recordMeasurement(measurement);
        return { measurementRef: resolveMeasurementRef(recorded) };
      }

      return {
        async execute(input, context) {
          return execute(input, context);
        },
        async dispose() {},
      };
    },
  };
}

/**
 * Register the evaluator on an ARSI runtime/registry.
 * Returns an array of disposer functions (one for `registerOperation`).
 */
export function registerPaperEvaluators(runtime, { agentbenchContract: contract } = {}) {
  const registry = runtime && typeof runtime === 'object' && runtime.registry
    ? runtime.registry
    : runtime;
  if (!registry || typeof registry.registerOperation !== 'function') {
    throw new TypeError('registerPaperEvaluators requires an ARSI runtime or registry exposing registerOperation(definition)');
  }
  const definition = paperBenchmarkDefinition(contract ?? upstreamAgentbenchContract);
  const dispose = registry.registerOperation(definition);
  return typeof dispose === 'function' ? [dispose] : [];
}
