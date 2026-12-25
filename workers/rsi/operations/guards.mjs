// `rsi.budget-guard` and `rsi.target-guard` custom operation plugins.
//
// Budget guard computes the dual-ledger case + wall-clock reserve from the
// platform experiment view and the bridge state fact, with baseline health
// checked whenever a baseline validation run ID has been recorded.
// Target guard performs a full-tree canonical candidate diff against the
// baseline-derived dynamic Target schema.

import {
  budgetGuardContract,
  targetGuardContract,
} from '../lib/custom-contracts.mjs';
import {
  computeBundleDigest,
  candidateVersionFor,
  fileTreeToMap,
  sha256Hex,
} from '../lib/canonical-digest.mjs';
import {
  buildTargetSchema,
  targetSpecFromSchema,
  verifyCandidateDiff,
} from '../lib/target-scope.mjs';
import { parseFileTree } from '../.upstream/arsi-source/dist/src/contracts/index.js';
import { platformRequest } from './http.mjs';
import { loadBaselineBundleTree, overlayTree } from '../lib/bundle-tree.mjs';

const BRIDGE_STATE_KIND = 'rsi-paper-bridge-state';
const DEFAULT_BASELINE_MS = 180000;
const DEFAULT_WALL_MS = 7200000;

/**
 * Pure budget formula (specs/011 §2.1 section 4).
 * Priority of failure reasons: BASELINE_VAL_INCOMPLETE -> CASE_BUDGET_RESERVE
 * -> WALL_CLOCK_RESERVE -> OK.
 */
export function computeBudgetOk({
  budget,
  usedCaseExecutions,
  baselineHealthy,
  elapsedMs,
  baselineDurationMs,
  defaultBaselineMs = DEFAULT_BASELINE_MS,
} = {}) {
  const b = budget && typeof budget === 'object' ? budget : {};
  const used = Number.isFinite(usedCaseExecutions) ? Math.max(0, Math.trunc(usedCaseExecutions)) : 0;
  const trainCount = Number.isFinite(b.trainCount) ? Math.max(0, Math.trunc(b.trainCount)) : 0;
  const valCount = Number.isFinite(b.valCount) ? Math.max(0, Math.trunc(b.valCount)) : 0;
  const neededThisRound = trainCount + valCount;
  const caseLimit = Number.isFinite(b.caseExecutionLimit)
    ? Math.max(0, Math.trunc(b.caseExecutionLimit))
    : 0;
  const hardReserveCases = Number.isFinite(b.hardReserveTestCases)
    ? Math.max(0, Math.trunc(b.hardReserveTestCases))
    : 2 * (Number.isFinite(b.testCount) ? Math.max(0, Math.trunc(b.testCount)) : 0);
  const remainingCases = Math.max(0, caseLimit - used);

  const caseBudgetOk = used + neededThisRound + hardReserveCases <= caseLimit;
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const baselineEstimate = Number.isFinite(baselineDurationMs) && baselineDurationMs > 0
    ? baselineDurationMs
    : (Number.isFinite(defaultBaselineMs) && defaultBaselineMs > 0 ? defaultBaselineMs : DEFAULT_BASELINE_MS);
  const wallLimit = Number.isFinite(b.elapsedWallMs) && b.elapsedWallMs > 0
    ? b.elapsedWallMs
    : DEFAULT_WALL_MS;
  const wallOk = elapsed + baselineEstimate * 2 < wallLimit;

  let reason;
  if (baselineHealthy === false) reason = 'BASELINE_VAL_INCOMPLETE';
  else if (!caseBudgetOk) reason = 'CASE_BUDGET_RESERVE';
  else if (!wallOk) reason = 'WALL_CLOCK_RESERVE';
  else reason = 'OK';

  return {
    budgetOk: reason === 'OK',
    reason,
    usedCaseExecutions: used,
    neededThisRound,
    hardReserveCases,
    remainingCases,
  };
}

function parseTimestampMs(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

async function readBridgeState(context, experimentId) {
  if (typeof context?.facts?.read !== 'function') return null;
  // Mirrors extension/evaluator.mjs bridgeFactId: safe IDs are used directly,
  // otherwise the SHA-256-derived `exp-` alias is tried as a fallback.
  const id = String(experimentId ?? '');
  const candidateIds = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)
    ? [id, `exp-${sha256Hex(id).slice(0, 32)}`]
    : [`exp-${sha256Hex(id).slice(0, 32)}`, id];
  for (const factId of candidateIds) {
    try {
      const record = await context.facts.read(BRIDGE_STATE_KIND, factId);
      if (record && typeof record === 'object') {
        return record.value !== undefined && record.value !== null && typeof record.value === 'object'
          ? record.value
          : record;
      }
    } catch {
      // Try next fact ID alias; preflight may precede any bridge state write.
    }
  }
  return null;
}

export const budgetGuardDefinition = {
  id: 'rsi.budget-guard',
  description: 'Dual-ledger case and wall-clock budget guard with baseline health check',
  contract: budgetGuardContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['platformBaseUrl', 'experimentId'],
    properties: {
      platformBaseUrl: { type: 'string', minLength: 1 },
      experimentId: { type: 'string', minLength: 1 },
      runnerTokenEnv: {
        type: 'string',
        default: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
      },
      estimatedDefaultBaselineWallMs: {
        type: 'integer',
        minimum: 1000,
      },
    },
  },
  async create(config) {
    const experimentPath = `/internal/v1/rsi/experiments/${encodeURIComponent(config.experimentId)}`;

    return {
      async execute(_input, context) {
        context.signal?.throwIfAborted?.();

        const exp = await platformRequest(config, {
          method: 'GET',
          path: experimentPath,
          signal: context.signal,
        });
        const usedCaseExecutions = exp?.usage?.usedCaseExecutions ?? 0;
        const bridgeState = await readBridgeState(context, config.experimentId);
        const baselineValRunId =
          (typeof bridgeState?.baselineValRunId === 'string' && bridgeState.baselineValRunId) || '';

        // Before baselineVal has run (preflight), there is no baseline health failure.
        // Once baselineValRunId is recorded inside the loop, the run must be healthy.
        let baselineHealthy = true;
        if (baselineValRunId) {
          const run = await platformRequest(config, {
            method: 'GET',
            path: `/internal/v1/rsi/runs/${encodeURIComponent(baselineValRunId)}`,
            signal: context.signal,
          });
          const counts = run?.outcomeCounts ?? {};
          const decided =
            Number.isFinite(run?.decidableCount)
              ? run.decidableCount
              : (Number(counts.PASSED) || 0) + (Number(counts.FAILED) || 0);
          baselineHealthy = Boolean(
            run?.status === 'COMPLETED' &&
              (Number(counts.PENDING_REVIEW) || 0) === 0 &&
              decided > 0,
          );
        }

        const startMs =
          parseTimestampMs(exp?.runningSince) ??
          parseTimestampMs(exp?.timing?.runningSince) ??
          parseTimestampMs(exp?.createdAt) ??
          parseTimestampMs(exp?.timing?.createdAt) ??
          Date.now();
        const elapsedMs = Math.max(0, Date.now() - startMs);
        const baselineDurationMs =
          bridgeState?.baselineDurationMs ?? exp?.timing?.baselineValWallMs ?? null;

        return computeBudgetOk({
          budget: exp?.budget ?? {},
          usedCaseExecutions,
          baselineHealthy,
          elapsedMs,
          baselineDurationMs,
          defaultBaselineMs: config.estimatedDefaultBaselineWallMs ?? DEFAULT_BASELINE_MS,
        });
      },
    };
  },
};

function parseTargetScope(raw) {
  if (raw === null || raw === undefined || raw === '') return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? raw : {};
}

async function readFileTree(context, candidateRef, baselineTree) {
  const candidate = await context.readCandidate(candidateRef);
  const ref = candidate?.artifactRef;
  if (!ref) throw new Error(`Candidate ${candidateRef} has no artifactRef`);
  const raw = await context.artifacts.readJson(ref);
  // Normalize through upstream parseFileTree to accept both FileTreeArtifact
  // and raw file arrays; lib helpers accept that shape directly.
  const parsed = parseFileTree(raw);
  // ARSI candidate artifacts are harness-root file trees (plugins/...); the
  // platform canonical digest covers the full bundle. Overlay onto the full
  // baseline tree so candidate identity matches the evaluator and the platform.
  return baselineTree ? overlayTree(baselineTree, parsed) : parsed;
}

export const targetGuardDefinition = {
  id: 'rsi.target-guard',
  description: 'Full canonical file-tree diff guard against dynamic Target schema',
  contract: targetGuardContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['platformBaseUrl', 'experimentId'],
    properties: {
      platformBaseUrl: { type: 'string', minLength: 1 },
      experimentId: { type: 'string', minLength: 1 },
      runnerTokenEnv: {
        type: 'string',
        default: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
      },
      baselineBundleDir: { type: 'string', minLength: 1 },
      maxChangedFiles: { type: 'integer', minimum: 1 },
      maxChangedBytes: { type: 'integer', minimum: 1 },
    },
  },
  async create(config) {
    const experimentPath = `/internal/v1/rsi/experiments/${encodeURIComponent(config.experimentId)}`;
    const baselineTree = config.baselineBundleDir ? loadBaselineBundleTree(config.baselineBundleDir) : null;

    return {
      async execute(input, context) {
        context.signal?.throwIfAborted?.();

        const exp = await platformRequest(config, {
          method: 'GET',
          path: experimentPath,
          signal: context.signal,
        });
        const targetScope = parseTargetScope(exp?.targetScope);
        const baseReleaseId = String(exp?.baseReleaseId || '');

        const candidateTree = await readFileTree(context, input.candidateRef, baselineTree);
        const parentTree = await readFileTree(context, input.parentCandidateRef, baselineTree);
        const meta = await context.applicationMetadata();
        const initialTree = await readFileTree(context, meta.initialCandidateRef, baselineTree);

        const candidateBundleDigest = computeBundleDigest(candidateTree);
        const parentBundleDigest = computeBundleDigest(parentTree);
        const baselineBundleDigest = computeBundleDigest(initialTree);
        const parentVersion =
          parentBundleDigest === baselineBundleDigest
            ? (baseReleaseId || candidateVersionFor(baselineBundleDigest))
            : candidateVersionFor(parentBundleDigest);

        if (
          input.proposerStatus === 'no-change' ||
          candidateBundleDigest === parentBundleDigest
        ) {
          return {
            targetOk: true,
            hasEffectiveChange: false,
            reasonCode: 'NO_EFFECTIVE_CHANGE',
            guardDetailCode: '',
            candidateRef: input.parentCandidateRef,
            candidateVersion: parentVersion,
            parentVersion,
            rejectedCandidateVersion: '',
            skipOutcomeKind: 'NO_CHANGE',
            diffJson: '[]',
          };
        }

        const candidateVersion = candidateVersionFor(candidateBundleDigest);
        const targetSchema = buildTargetSchema(targetScope, fileTreeToMap(initialTree), {
          maxChangedFiles: config.maxChangedFiles ?? 4,
          maxChangedBytes: config.maxChangedBytes ?? 65536,
        });
        const targetSpec = targetSpecFromSchema(targetSchema);
        const diff = verifyCandidateDiff(parentTree, candidateTree, targetSpec);

        if (!diff.passed) {
          return {
            targetOk: false,
            hasEffectiveChange: false,
            reasonCode: 'TARGET_VIOLATION',
            guardDetailCode: diff.reasonCode,
            candidateRef: input.parentCandidateRef,
            candidateVersion,
            parentVersion,
            rejectedCandidateVersion: candidateVersion,
            skipOutcomeKind: 'GUARD_REJECTED',
            diffJson: JSON.stringify(diff.diff),
          };
        }

        return {
          targetOk: true,
          hasEffectiveChange: true,
          reasonCode: 'OK',
          guardDetailCode: '',
          candidateRef: input.candidateRef,
          candidateVersion,
          parentVersion,
          rejectedCandidateVersion: '',
          skipOutcomeKind: 'NO_CHANGE',
          diffJson: JSON.stringify(diff.diff),
        };
      },
    };
  },
};
