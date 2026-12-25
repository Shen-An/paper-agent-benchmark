// Mapping from platform RSI run results to an ARSI `rsi.measurement/v1` record.
//
// All artifact payloads are written through `context.artifacts.putJson` and
// wrapped with the upstream `typedArtifact` helper (same `digest` function used
// by ARSI itself for `schemaDigest`). Every item, evidence index, metric
// observation, metric definition and training feedback object is validated
// against the upstream schemas in the test suite.
//
// Evidence isolation: raw platform `reason` text is only copied into the item
// `details` artifact for RSI_TRAIN. RSI_VAL / RSI_TEST details always store
// `reason: null`, and `run.caseResults[].evidence` is never copied anywhere.

import {
  digest,
  evaluationFeedbackSchema,
  metricDefinitionSchema,
  typedArtifact,
} from './upstream.mjs';
import { codedError } from './errors.mjs';

export const PAPER_ITEM_DETAILS_SCHEMA_ID = 'rsi.paper-item-details/v1';
export const PAPER_CONDITIONS_SCHEMA_ID = 'conditions.paper-benchmark/v1';
export const PAPER_PROVENANCE_SCHEMA_ID = 'provenance.paper-benchmark/v1';
export const PAPER_PROFILE_SCHEMA_ID = 'profile.paper-benchmark/v1';
export const EVALUATION_FEEDBACK_SCHEMA_ID = 'rsi.evaluation-feedback/v1';
export const ARSI_COMMIT = '791be8e7fb9c537e9bf19796a1db289028b24141';
export const BRIDGE_VERSION = 'evaluator.paper-benchmark/1';
export const DSH_VERSION = '0.2.2-rc.5';
export const IMPLEMENTATION_DIGEST = 'paper-benchmark-v1';

const nullableString = Object.freeze({ type: ['string', 'null'] });
const nullableNumber = Object.freeze({ type: ['number', 'null'] });

/** Local JSON Schema for the per-item `details` artifact (`rsi.paper-item-details/v1`). */
export const paperItemDetailsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['caseId', 'verdict', 'score', 'durationMs', 'runId', 'resultId', 'reason'],
  properties: {
    caseId: { type: 'string', minLength: 1 },
    verdict: { type: ['string', 'null'] },
    score: nullableNumber,
    durationMs: nullableNumber,
    runId: nullableString,
    resultId: nullableString,
    reason: nullableString,
    guardReason: nullableString,
    violatedPaths: { type: 'array', items: { type: 'string', minLength: 1 } },
    note: nullableString,
  },
};

/** Local JSON Schema for `conditions.paper-benchmark/v1`. */
export const paperConditionsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['fixed', 'variable'],
  properties: {
    fixed: {
      type: 'object',
      additionalProperties: false,
      required: [
        'benchmarkSuiteId',
        'suiteVersionNo',
        'corpusRev',
        'evaluatorVersion',
        'scoringPolicy',
        'llmJudgeEnabled',
        'modelDeploymentId',
        'modelId',
        'modelFingerprint',
        'parameters',
        'runtimeProfileDigest',
        'evalImageDigest',
        'dshVersion',
        'revisionStatus',
      ],
      properties: {
        benchmarkSuiteId: nullableString,
        suiteVersionNo: { type: ['integer', 'string', 'null'] },
        corpusRev: nullableString,
        evaluatorVersion: nullableString,
        scoringPolicy: { type: 'string', minLength: 1 },
        llmJudgeEnabled: { type: 'boolean' },
        modelDeploymentId: nullableString,
        modelId: nullableString,
        modelFingerprint: nullableString,
        parameters: { type: ['object', 'array', 'string', 'number', 'boolean', 'null'] },
        runtimeProfileDigest: nullableString,
        evalImageDigest: nullableString,
        dshVersion: { type: 'string', minLength: 1 },
        revisionStatus: nullableString,
      },
    },
    variable: {
      type: 'object',
      additionalProperties: false,
      required: ['runPurpose', 'rsiRoundNo', 'candidateVersion', 'agentReleaseId', 'bundleDigest'],
      properties: {
        runPurpose: { enum: ['RSI_TRAIN', 'RSI_VAL', 'RSI_TEST'] },
        rsiRoundNo: { type: 'integer', minimum: 0 },
        candidateVersion: nullableString,
        agentReleaseId: nullableString,
        bundleDigest: nullableString,
      },
    },
  },
};

/** Local JSON Schema for `provenance.paper-benchmark/v1`. */
export const paperProvenanceSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'baseReleaseId',
    'candidateVersion',
    'bundleDigest',
    'platformRunId',
    'parentCandidateRef',
    'arsiCommit',
    'bridge',
    'optimizerModelLabel',
  ],
  properties: {
    baseReleaseId: nullableString,
    candidateVersion: nullableString,
    bundleDigest: nullableString,
    platformRunId: nullableString,
    parentCandidateRef: nullableString,
    arsiCommit: { type: 'string', minLength: 1 },
    bridge: { type: 'string', minLength: 1 },
    optimizerModelLabel: nullableString,
  },
};

const outcomeCountsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['PASSED', 'FAILED', 'PENDING_REVIEW', 'INFRA_ERROR', 'NOT_RUN'],
  properties: {
    PASSED: { type: 'integer', minimum: 0 },
    FAILED: { type: 'integer', minimum: 0 },
    PENDING_REVIEW: { type: 'integer', minimum: 0 },
    INFRA_ERROR: { type: 'integer', minimum: 0 },
    NOT_RUN: { type: 'integer', minimum: 0 },
  },
};

const targetGuardSchema = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      additionalProperties: false,
      required: ['passed', 'reasonCode', 'violatedPaths'],
      properties: {
        passed: { type: 'boolean' },
        reasonCode: { type: 'string', minLength: 1 },
        violatedPaths: { type: 'array', items: { type: 'string', minLength: 1 } },
      },
    },
  ],
};

/** Local JSON Schema for `profile.paper-benchmark/v1` (includes `platformRunId` for selectors). */
export const paperProfileSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'requestedTaskIds',
    'platformRunId',
    'runStatus',
    'runPurpose',
    'rsiRoundNo',
    'outcomeCounts',
    'decidableCount',
    'totalCount',
    'passRate',
    'coverageRate',
    'comparisonScopeKey',
    'targetGuard',
  ],
  properties: {
    requestedTaskIds: { type: 'array', items: { type: 'string', minLength: 1 } },
    platformRunId: nullableString,
    runStatus: nullableString,
    runPurpose: { type: 'string', minLength: 1 },
    rsiRoundNo: { type: 'integer', minimum: 0 },
    outcomeCounts: outcomeCountsSchema,
    decidableCount: { type: 'integer', minimum: 0 },
    totalCount: { type: 'integer', minimum: 0 },
    passRate: nullableNumber,
    coverageRate: nullableNumber,
    comparisonScopeKey: nullableString,
    targetGuard: targetGuardSchema,
  },
};

/** Platform verdict -> item status/coverage (010 §2.1 table). */
export const VERDICT_TO_ITEM = Object.freeze({
  PASSED: Object.freeze({ status: 'succeeded', coverage: 'complete' }),
  FAILED: Object.freeze({ status: 'succeeded', coverage: 'complete' }),
  PENDING_REVIEW: Object.freeze({ status: 'unknown', coverage: 'none' }),
  INFRA_ERROR: Object.freeze({ status: 'failed', coverage: 'none' }),
  NOT_RUN: Object.freeze({ status: 'unknown', coverage: 'none' }),
});

export const VERDICT_ORDER = Object.freeze(['PASSED', 'FAILED', 'PENDING_REVIEW', 'INFRA_ERROR', 'NOT_RUN']);

/** Coerce unknown/missing verdicts into the five-state table (as NOT_RUN). */
export function normalizeVerdict(verdict) {
  return typeof verdict === 'string' && Object.prototype.hasOwnProperty.call(VERDICT_TO_ITEM, verdict)
    ? verdict
    : 'NOT_RUN';
}

const SUCCESS_RATE_DEFINITION = Object.freeze({
  id: 'successRate',
  description: 'Share of decidable cases passing rule checks',
  unit: 'ratio',
  valueKind: 'scalar',
  version: 1,
  aggregation: 'ratio',
  mapping: 'PASSED/(PASSED+FAILED)',
});

const COVERAGE_RATE_DEFINITION = Object.freeze({
  id: 'coverageRate',
  description: 'Share of requested cases with a decidable verdict',
  unit: 'ratio',
  valueKind: 'scalar',
  version: 1,
  aggregation: 'ratio',
  mapping: '(PASSED+FAILED)/total',
});

// Metric definition refs are cached per artifact store so they are written once.
const metricDefinitionCache = new WeakMap();

async function metricDefinitionRefs(context) {
  const key = context?.artifacts;
  if (key && typeof key === 'object') {
    const cached = metricDefinitionCache.get(key);
    if (cached) return cached;
  }
  const successRateRef = await context.artifacts.putJson({ ...SUCCESS_RATE_DEFINITION });
  const coverageRateRef = await context.artifacts.putJson({ ...COVERAGE_RATE_DEFINITION });
  const refs = { successRate: successRateRef, coverageRate: coverageRateRef };
  if (key && typeof key === 'object') metricDefinitionCache.set(key, refs);
  return refs;
}

function emptyOutcomeCounts() {
  return { PASSED: 0, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 };
}

/**
 * Build the two required metrics (`successRate`, `coverageRate`) plus the shared
 * source statistics artifact they point at.
 */
async function buildMetrics(context, { passed, failed, decidable, total, guardRejected }) {
  const defs = await metricDefinitionRefs(context);
  const successRate = decidable > 0 ? passed / decidable : null;
  const coverageRate = total > 0 ? decidable / total : null;
  const sourceRef = await context.artifacts.putJson({
    successRate,
    coverageRate,
    passed,
    failed,
    decidable,
    total,
  });

  if (guardRejected) {
    const reason = 'Candidate rejected by Target guard';
    return {
      successRate,
      coverageRate,
      metrics: {
        successRate: { definitionRef: defs.successRate, status: 'unavailable', value: null, reason, source: null },
        coverageRate: { definitionRef: defs.coverageRate, status: 'unavailable', value: null, reason, source: null },
      },
    };
  }

  const metrics = {};
  if (decidable > 0) {
    metrics.successRate = {
      definitionRef: defs.successRate,
      status: 'available',
      value: { kind: 'scalar', value: successRate },
      source: { artifactRef: sourceRef, pointer: '/successRate' },
    };
  } else {
    metrics.successRate = {
      definitionRef: defs.successRate,
      status: 'unavailable',
      value: null,
      reason: 'No decidable cases',
      source: null,
    };
  }
  if (total > 0) {
    metrics.coverageRate = {
      definitionRef: defs.coverageRate,
      status: 'available',
      value: { kind: 'scalar', value: coverageRate },
      source: { artifactRef: sourceRef, pointer: '/coverageRate' },
    };
  } else {
    metrics.coverageRate = {
      definitionRef: defs.coverageRate,
      status: 'unavailable',
      value: null,
      reason: 'No requested cases',
      source: null,
    };
  }
  return { successRate, coverageRate, metrics };
}

function buildConditions({ exp, suite, benchmarkSuiteId, run, runPurpose, rsiRoundNo, subject }) {
  const fixed = {
    benchmarkSuiteId: suite?.benchmarkSuiteId ?? benchmarkSuiteId ?? null,
    suiteVersionNo: suite?.suiteVersionNo ?? exp?.suiteVersionNo ?? null,
    corpusRev: suite?.corpusRev ?? exp?.corpusRev ?? null,
    evaluatorVersion: run?.evaluatorVersion ?? exp?.evaluatorVersion ?? exp?.evaluatorVersionId ?? null,
    scoringPolicy: 'RULES_ONLY_DEC04',
    llmJudgeEnabled: false,
    modelDeploymentId: exp?.targetModel?.modelDeploymentId ?? exp?.targetModelDeploymentId ?? run?.modelDeploymentId ?? null,
    modelId: exp?.targetModel?.modelId ?? null,
    modelFingerprint: exp?.targetModel?.modelFingerprint ?? null,
    parameters: exp?.targetModel?.parameters ?? null,
    runtimeProfileDigest: exp?.runtimeProfileDigest ?? run?.runtimeProfileDigest ?? null,
    evalImageDigest: exp?.baseEvalImageDigest ?? exp?.evalImageDigest ?? null,
    dshVersion: DSH_VERSION,
    revisionStatus: exp?.targetModel?.revisionStatus ?? null,
  };
  const variable = {
    runPurpose,
    rsiRoundNo,
    candidateVersion: subject?.candidateVersion ?? null,
    agentReleaseId: subject?.agentReleaseId ?? null,
    bundleDigest: subject?.bundleDigest ?? null,
  };
  return { fixed, variable };
}

function buildProvenance({ exp, cand, subject, runId, optimizerModelLabel }) {
  return {
    baseReleaseId: exp?.baseReleaseId ?? null,
    candidateVersion: subject?.candidateVersion ?? null,
    bundleDigest: subject?.bundleDigest ?? null,
    platformRunId: runId ?? null,
    parentCandidateRef: cand?.parentRef ?? null,
    arsiCommit: ARSI_COMMIT,
    bridge: BRIDGE_VERSION,
    optimizerModelLabel: optimizerModelLabel ?? null,
  };
}

function buildProfile({
  input,
  runStatusRaw,
  runId,
  runPurpose,
  rsiRoundNo,
  counts,
  decidable,
  total,
  passed,
  comparisonScopeKey,
  targetGuard,
}) {
  return {
    requestedTaskIds: [...input.taskIds],
    platformRunId: runId ?? null,
    runStatus: runStatusRaw ?? null,
    runPurpose,
    rsiRoundNo,
    outcomeCounts: {
      PASSED: counts.PASSED,
      FAILED: counts.FAILED,
      PENDING_REVIEW: counts.PENDING_REVIEW,
      INFRA_ERROR: counts.INFRA_ERROR,
      NOT_RUN: counts.NOT_RUN,
    },
    decidableCount: decidable,
    totalCount: total,
    passRate: decidable > 0 ? passed / decidable : null,
    coverageRate: total > 0 ? decidable / total : null,
    comparisonScopeKey: comparisonScopeKey ?? null,
    targetGuard: targetGuard ?? null,
  };
}

function truncateText(value, maxLength) {
  const text = typeof value === 'string' ? value : '';
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

/** Build up to 20 failed rule checks for a FAILED training case (010 feedback shape). */
function buildFailedChecks(reason, detailsArtifactRef) {
  const raw = typeof reason === 'string' ? reason : '';
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const texts = (lines.length > 0 ? lines : ['Rule check failed'])
    .slice(0, 20)
    .map((line) => truncateText(line, 400) || 'Rule check failed');
  return texts.map((text, index) => ({
    id: 'rule-' + index,
    status: 'failed',
    score: null,
    reason: text,
    source: { artifactRef: detailsArtifactRef, pointer: '/reason' },
  }));
}

function evidenceEntry({ id, kind, artifactRef, itemId, access }) {
  return {
    id,
    kind,
    artifactRef,
    mediaType: 'application/json',
    sizeBytes: null,
    itemId,
    attemptId: null,
    access,
    integrity: 'complete',
  };
}

/**
 * Assemble a normal (platform-run-backed) Measurement.
 *
 * @param {object} params
 * @param {object} params.context ARSI evaluator context (artifacts/callId/experimentId)
 * @param {{ candidateRef: string, taskIds: string[] }} params.input
 * @param {object} params.exp Platform experiment context
 * @param {object} params.suite Frozen suite entry (`{ benchmarkSuiteId, corpusRev, benchmarkCaseIds }`)
 * @param {string} params.benchmarkSuiteId
 * @param {'RSI_TRAIN'|'RSI_VAL'|'RSI_TEST'} params.runPurpose
 * @param {number} params.rsiRoundNo
 * @param {{ kind: 'release'|'candidate', agentReleaseId: string|null, candidateVersion: string|null, bundleDigest: string|null }} params.subject
 * @param {object} params.run Platform run detail (terminal)
 * @param {string} params.runId
 * @param {object} params.cand Candidate record from context.readCandidate
 * @param {string} params.startedAt ISO timestamp
 * @param {string} params.finishedAt ISO timestamp
 * @param {object|null} [params.targetGuard]
 * @param {string|null} [params.optimizerModelLabel]
 */
export async function assembleMeasurement({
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
  targetGuard = null,
  optimizerModelLabel = null,
}) {
  const taskIds = Array.isArray(input?.taskIds) ? input.taskIds : [];
  const total = taskIds.length;
  const runIdValue = runId ?? run?.runId ?? run?.id;
  if (runIdValue === undefined || runIdValue === null || String(runIdValue).length === 0) {
    throw codedError('RUN_RESPONSE_INVALID', 'Platform run response is missing runId');
  }
  const runIdString = String(runIdValue);
  const runStatusRaw = typeof run?.status === 'string' ? run.status : null;
  const runStatus = typeof runStatusRaw === 'string' ? runStatusRaw.toUpperCase() : '';

  const rows = Array.isArray(run?.caseResults) ? run.caseResults : [];
  const rowByCaseId = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.benchmarkCaseId === undefined || row.benchmarkCaseId === null) continue;
    const key = String(row.benchmarkCaseId);
    if (!rowByCaseId.has(key)) rowByCaseId.set(key, row);
  }

  const counts = emptyOutcomeCounts();
  const access = runPurpose === 'RSI_TRAIN' ? 'execution' : 'private';
  const items = [];
  const itemEvidenceEntries = [];

  const conditionsObj = buildConditions({ exp, suite, benchmarkSuiteId, run, runPurpose, rsiRoundNo, subject });
  const comparisonKey = digest(conditionsObj.fixed);
  const conditionsRef = await context.artifacts.putJson(conditionsObj);
  const conditionsArtifact = typedArtifact(PAPER_CONDITIONS_SCHEMA_ID, paperConditionsSchema, conditionsRef);

  for (let index = 0; index < taskIds.length; index += 1) {
    const caseId = taskIds[index];
    const row = rowByCaseId.get(String(caseId));
    const missingRow = row === undefined;
    const rawVerdict = missingRow ? 'NOT_RUN' : row.verdict;
    const effectiveVerdict = normalizeVerdict(rawVerdict);
    counts[effectiveVerdict] += 1;
    const mapping = VERDICT_TO_ITEM[effectiveVerdict];
    const verdictForDetails = missingRow
      ? 'NOT_RUN'
      : (rawVerdict === undefined || rawVerdict === null ? 'NOT_RUN' : String(rawVerdict));

    const rawResultId = missingRow ? null : (row.resultId ?? null);
    const detailsObj = {
      caseId,
      verdict: verdictForDetails,
      score: missingRow ? null : (row.score ?? null),
      durationMs: missingRow ? null : (row.durationMs ?? null),
      runId: runIdString,
      resultId: rawResultId === null || rawResultId === undefined ? null : String(rawResultId),
      reason: runPurpose === 'RSI_TRAIN'
        ? truncateText(missingRow ? '' : (row.reason ?? ''), 1000)
        : null,
    };
    if (missingRow) detailsObj.note = 'missing result row';

    const detailsRef = await context.artifacts.putJson(detailsObj);
    const detailsArtifact = typedArtifact(PAPER_ITEM_DETAILS_SCHEMA_ID, paperItemDetailsSchema, detailsRef);

    let evaluation = null;
    if (
      runPurpose === 'RSI_TRAIN'
      && !missingRow
      && (effectiveVerdict === 'PASSED' || effectiveVerdict === 'FAILED')
    ) {
      const checks = effectiveVerdict === 'FAILED' ? buildFailedChecks(detailsObj.reason, detailsRef) : [];
      const feedback = {
        schemaVersion: 'rsi.evaluation-feedback/v1',
        itemId: caseId,
        attemptId: runIdString,
        executionStatus: effectiveVerdict,
        scoreStatus: 'valid',
        passed: effectiveVerdict === 'PASSED',
        primaryReward: null,
        passThreshold: null,
        checks,
        checksComplete: true,
        diagnostics: [],
        truncated: false,
        source: { artifactRef: detailsRef, pointer: '/reason' },
      };
      const feedbackRef = await context.artifacts.putJson(feedback);
      evaluation = typedArtifact(EVALUATION_FEEDBACK_SCHEMA_ID, evaluationFeedbackSchema, feedbackRef);
    }

    const itemEvidenceEntry = evidenceEntry({
      id: 'ev-item-' + index,
      kind: 'platform-case-result',
      artifactRef: detailsRef,
      itemId: caseId,
      access,
    });
    const itemEvidenceRef = await context.artifacts.putJson({
      schemaVersion: 'rsi.measurement-evidence/v1',
      entries: [itemEvidenceEntry],
    });
    itemEvidenceEntries.push(itemEvidenceEntry);

    items.push({
      id: caseId,
      subject: { kind: 'task', id: caseId, parameters: null },
      status: mapping.status,
      coverage: mapping.coverage,
      comparisonKey,
      metrics: {},
      evaluation,
      evidenceIndexRef: itemEvidenceRef,
      details: detailsArtifact,
    });
  }

  const passed = counts.PASSED;
  const failed = counts.FAILED;
  const pendingReview = counts.PENDING_REVIEW;
  const decidable = passed + failed;
  const nonDecidable = total - decidable;

  let status;
  if (runStatus === 'FAILED') status = 'failed';
  else if (pendingReview > 0) status = 'unknown';
  else if (decidable > 0) status = 'succeeded';
  else status = 'failed';

  let coverage;
  if (nonDecidable === 0 && total > 0) coverage = 'complete';
  else if (decidable > 0) coverage = 'partial';
  else coverage = 'none';

  const { metrics } = await buildMetrics(context, { passed, failed, decidable, total, guardRejected: false });

  const provenanceObj = buildProvenance({ exp, cand, subject, runId: runIdString, optimizerModelLabel });
  const provenanceRef = await context.artifacts.putJson(provenanceObj);
  const provenanceArtifact = typedArtifact(PAPER_PROVENANCE_SCHEMA_ID, paperProvenanceSchema, provenanceRef);

  const profileObj = buildProfile({
    input,
    runStatusRaw,
    runId: runIdString,
    runPurpose,
    rsiRoundNo,
    counts,
    decidable,
    total,
    passed,
    comparisonScopeKey: run?.comparisonScopeKey ?? null,
    targetGuard,
  });
  const profileRef = await context.artifacts.putJson(profileObj);
  const profileArtifact = typedArtifact(PAPER_PROFILE_SCHEMA_ID, paperProfileSchema, profileRef);

  const itemsRef = await context.artifacts.putJson({ schemaVersion: 'rsi.measurement-items/v1', items });

  const runSummaryEntry = evidenceEntry({
    id: 'ev-run-summary',
    kind: 'platform-run-summary',
    artifactRef: profileRef,
    itemId: null,
    access,
  });
  const evidenceIndexRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries: [...itemEvidenceEntries, runSummaryEntry],
  });

  return {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement-' + context.callId,
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef: input.candidateRef,
    evaluator: { pluginId: 'evaluator.paper-benchmark', implementationDigest: IMPLEMENTATION_DIGEST },
    startedAt,
    finishedAt,
    status,
    coverage,
    comparisonKey,
    conditions: conditionsArtifact,
    provenance: provenanceArtifact,
    metrics,
    itemsRef,
    evidenceIndexRef,
    profile: profileArtifact,
    diagnosticsRef: null,
    extensions: [],
  };
}

/**
 * Assemble the synthetic Measurement for a candidate rejected by the Target guard.
 * No platform run is created; every item is failed/none with private evidence.
 */
export async function assembleGuardRejectedMeasurement({
  context,
  input,
  exp,
  suite,
  benchmarkSuiteId,
  runPurpose,
  rsiRoundNo,
  cand,
  candidateBundleDigest,
  guard,
  startedAt,
  finishedAt,
  optimizerModelLabel = null,
}) {
  const taskIds = Array.isArray(input?.taskIds) ? input.taskIds : [];
  const total = taskIds.length;
  const violatedPaths = Array.isArray(guard?.violatedPaths) ? [...guard.violatedPaths] : [];
  const reasonCode = typeof guard?.reasonCode === 'string' && guard.reasonCode.length > 0 ? guard.reasonCode : 'TARGET_REJECTED';
  const guardSummary = { passed: false, reasonCode, violatedPaths };
  const subjectLike = { candidateVersion: null, agentReleaseId: null, bundleDigest: candidateBundleDigest ?? null };
  const counts = { ...emptyOutcomeCounts(), NOT_RUN: total };

  const conditionsObj = buildConditions({ exp, suite, benchmarkSuiteId, run: null, runPurpose, rsiRoundNo, subject: subjectLike });
  const conditionsRef = await context.artifacts.putJson(conditionsObj);
  const conditionsArtifact = typedArtifact(PAPER_CONDITIONS_SCHEMA_ID, paperConditionsSchema, conditionsRef);

  const items = [];
  const itemEvidenceEntries = [];
  for (let index = 0; index < taskIds.length; index += 1) {
    const caseId = taskIds[index];
    const detailsObj = {
      caseId,
      verdict: null,
      score: null,
      durationMs: null,
      runId: null,
      resultId: null,
      reason: null,
      guardReason: reasonCode,
      violatedPaths,
    };
    const detailsRef = await context.artifacts.putJson(detailsObj);
    const detailsArtifact = typedArtifact(PAPER_ITEM_DETAILS_SCHEMA_ID, paperItemDetailsSchema, detailsRef);

    const itemEvidenceEntry = evidenceEntry({
      id: 'ev-item-' + index,
      kind: 'platform-case-result',
      artifactRef: detailsRef,
      itemId: caseId,
      access: 'private',
    });
    const itemEvidenceRef = await context.artifacts.putJson({
      schemaVersion: 'rsi.measurement-evidence/v1',
      entries: [itemEvidenceEntry],
    });
    itemEvidenceEntries.push(itemEvidenceEntry);

    items.push({
      id: caseId,
      subject: { kind: 'task', id: caseId, parameters: null },
      status: 'failed',
      coverage: 'none',
      comparisonKey: null,
      metrics: {},
      evaluation: null,
      evidenceIndexRef: itemEvidenceRef,
      details: detailsArtifact,
    });
  }

  const { metrics } = await buildMetrics(context, { passed: 0, failed: 0, decidable: 0, total, guardRejected: true });

  const provenanceObj = buildProvenance({ exp, cand, subject: subjectLike, runId: null, optimizerModelLabel });
  const provenanceRef = await context.artifacts.putJson(provenanceObj);
  const provenanceArtifact = typedArtifact(PAPER_PROVENANCE_SCHEMA_ID, paperProvenanceSchema, provenanceRef);

  const profileObj = buildProfile({
    input,
    runStatusRaw: 'GUARD_REJECTED',
    runId: null,
    runPurpose,
    rsiRoundNo,
    counts,
    decidable: 0,
    total,
    passed: 0,
    comparisonScopeKey: null,
    targetGuard: guardSummary,
  });
  const profileRef = await context.artifacts.putJson(profileObj);
  const profileArtifact = typedArtifact(PAPER_PROFILE_SCHEMA_ID, paperProfileSchema, profileRef);

  const itemsRef = await context.artifacts.putJson({ schemaVersion: 'rsi.measurement-items/v1', items });

  const runSummaryEntry = evidenceEntry({
    id: 'ev-run-summary',
    kind: 'platform-run-summary',
    artifactRef: profileRef,
    itemId: null,
    access: 'private',
  });
  const evidenceIndexRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries: [...itemEvidenceEntries, runSummaryEntry],
  });

  return {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement-' + context.callId,
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef: input.candidateRef,
    evaluator: { pluginId: 'evaluator.paper-benchmark', implementationDigest: IMPLEMENTATION_DIGEST },
    startedAt,
    finishedAt,
    status: 'failed',
    coverage: 'none',
    comparisonKey: null,
    conditions: conditionsArtifact,
    provenance: provenanceArtifact,
    metrics,
    itemsRef,
    evidenceIndexRef,
    profile: profileArtifact,
    diagnosticsRef: null,
    extensions: [],
  };
}

/** Exposed for tests: verify the upstream metric definition schemas are unchanged. */
export function metricDefinitionObjects() {
  return {
    successRate: { ...SUCCESS_RATE_DEFINITION },
    coverageRate: { ...COVERAGE_RATE_DEFINITION },
    metricDefinitionSchema,
  };
}
