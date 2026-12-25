// Unit tests for workers/rsi/extension/measurement.mjs against the REAL upstream
// ARSI schemas (validateMeasurement, measurementItemsSchema,
// measurementEvidenceSchema, evidenceEntrySchema, evaluationFeedbackSchema,
// metricDefinitionSchema, metricSchema) and the local stable schema constants.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assembleGuardRejectedMeasurement,
  assembleMeasurement,
  normalizeVerdict,
  VERDICT_TO_ITEM,
  PAPER_ITEM_DETAILS_SCHEMA_ID,
  PAPER_CONDITIONS_SCHEMA_ID,
  PAPER_PROVENANCE_SCHEMA_ID,
  PAPER_PROFILE_SCHEMA_ID,
} from '../extension/measurement.mjs';
import {
  digest,
  evaluationFeedbackSchema,
  metricDefinitionSchema,
  metricSchema,
  validateMeasurement,
} from '../extension/upstream.mjs';
import {
  paperConditionsSchema,
  paperItemDetailsSchema,
  paperProfileSchema,
  paperProvenanceSchema,
} from '../extension/measurement.mjs';
import {
  createMockContext,
  makeExperiment,
  validateMeasurementWithUpstream,
  validateSchema,
} from './evaluator-test-helpers.mjs';

const EXPERIMENT_ID = 'RSI-0123456789ab';

function contextFor(callId) {
  return createMockContext({ callId, experimentId: EXPERIMENT_ID });
}

function buildParams(context, overrides = {}) {
  const exp = makeExperiment({ experimentId: EXPERIMENT_ID, ...(overrides.exp ?? {}) });
  const runPurpose = overrides.runPurpose ?? 'RSI_TRAIN';
  const suiteKey = runPurpose === 'RSI_TRAIN' ? 'train' : runPurpose === 'RSI_VAL' ? 'val' : 'test';
  const suite = exp.suites[suiteKey];
  const input = overrides.input ?? { candidateRef: 'cand-candidate', taskIds: [...suite.benchmarkCaseIds] };
  const subject = overrides.subject ?? {
    kind: 'candidate',
    agentReleaseId: null,
    candidateVersion: 'cand-' + 'a'.repeat(16),
    bundleDigest: 'a'.repeat(64),
  };
  const rsiRoundNo = overrides.rsiRoundNo ?? (runPurpose === 'RSI_TRAIN' ? 1 : 0);
  const run = overrides.run ?? {
    runId: 'run-1',
    id: 'run-1',
    status: overrides.runStatus ?? 'COMPLETED',
    runPurpose,
    rsiRoundNo,
    benchmarkSuiteId: suite.benchmarkSuiteId,
    evaluatorVersion: 'rules-v1',
    comparisonScopeKey: 'scope-key-1',
    caseResults: overrides.caseResults ?? [],
  };
  return {
    context,
    input,
    exp,
    suite,
    benchmarkSuiteId: suite.benchmarkSuiteId,
    runPurpose,
    rsiRoundNo,
    subject,
    run,
    runId: run.runId,
    cand: overrides.cand ?? { ref: 'cand-candidate', parentRef: 'cand-initial' },
    startedAt: '2026-12-25T00:00:00.000Z',
    finishedAt: '2026-12-25T00:00:01.000Z',
    targetGuard: overrides.targetGuard ?? null,
    optimizerModelLabel: overrides.optimizerModelLabel ?? 'optimizer-model-label',
  };
}

function row(id, verdict, extra = {}) {
  return {
    resultId: 'result-' + id,
    benchmarkCaseId: id,
    caseKey: 'key-' + id,
    verdict,
    autoVerdict: verdict,
    score: verdict === 'PASSED' ? 1 : verdict === 'FAILED' ? 0 : null,
    durationMs: 100,
    reason: '',
    evidence: [],
    ...extra,
  };
}

test('measurement: five-state mapping, schemas, metrics, feedback and artifacts all validate', async () => {
  const context = contextFor('call-five-state');
  const rows = [
    row('case-train-1', 'PASSED', { reason: 'PASSED_REASON_OK' }),
    row('case-train-2', 'FAILED', { reason: 'TRAIN_FAIL_REASON_ABC' }),
    row('case-train-3', 'PENDING_REVIEW', { reason: 'needs human review' }),
    row('case-train-4', 'INFRA_ERROR', { reason: 'sandbox crashed' }),
    row('case-train-5', 'NOT_RUN', { reason: '' }),
    // case-train-6 is intentionally absent -> synthesized NOT_RUN item with note
  ];
  const params = buildParams(context, {
    runStatus: 'COMPLETED',
    caseResults: rows,
    input: {
      candidateRef: 'cand-candidate',
      taskIds: ['case-train-1', 'case-train-2', 'case-train-3', 'case-train-4', 'case-train-5', 'case-train-6'],
    },
  });
  const measurement = await assembleMeasurement(params);
  validateMeasurement(measurement);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-five-state',
  });

  // Top-level counts/status/coverage: 1 PASSED, 1 FAILED, 1 PENDING_REVIEW, 1 INFRA_ERROR, 2 NOT_RUN.
  assert.equal(measurement.status, 'unknown');
  assert.equal(measurement.coverage, 'partial');
  assert.equal(items.length, 6);
  assert.deepEqual(items.map((item) => item.id), params.input.taskIds);

  const byId = new Map(items.map((item) => [item.id, item]));
  assert.deepEqual([byId.get('case-train-1').status, byId.get('case-train-1').coverage], ['succeeded', 'complete']);
  assert.deepEqual([byId.get('case-train-2').status, byId.get('case-train-2').coverage], ['succeeded', 'complete']);
  assert.deepEqual([byId.get('case-train-3').status, byId.get('case-train-3').coverage], ['unknown', 'none']);
  assert.deepEqual([byId.get('case-train-4').status, byId.get('case-train-4').coverage], ['failed', 'none']);
  assert.deepEqual([byId.get('case-train-5').status, byId.get('case-train-5').coverage], ['unknown', 'none']);
  assert.deepEqual([byId.get('case-train-6').status, byId.get('case-train-6').coverage], ['unknown', 'none']);
  for (const item of items) {
    assert.deepEqual(item.subject, { kind: 'task', id: item.id, parameters: null });
    assert.equal(item.comparisonKey, measurement.comparisonKey);
    assert.deepEqual(item.metrics, {});
    assert.equal(item.details.schemaId, PAPER_ITEM_DETAILS_SCHEMA_ID);
  }

  // Missing row synthesis: details note + reason null-safe.
  const missingDetails = await context.artifacts.readJson(byId.get('case-train-6').details.artifactRef);
  assert.equal(missingDetails.note, 'missing result row');
  assert.equal(missingDetails.verdict, 'NOT_RUN');
  assert.equal(missingDetails.reason, '');

  // Training evaluation feedback only for PASSED/FAILED (not PENDING_REVIEW / INFRA_ERROR / NOT_RUN).
  assert.notEqual(byId.get('case-train-1').evaluation, null);
  assert.notEqual(byId.get('case-train-2').evaluation, null);
  assert.equal(byId.get('case-train-3').evaluation, null);
  assert.equal(byId.get('case-train-4').evaluation, null);
  assert.equal(byId.get('case-train-5').evaluation, null);
  assert.equal(byId.get('case-train-6').evaluation, null);

  const passedFeedback = await context.artifacts.readJson(byId.get('case-train-1').evaluation.artifactRef);
  validateSchema(evaluationFeedbackSchema, passedFeedback);
  assert.equal(byId.get('case-train-1').evaluation.schemaId, 'rsi.evaluation-feedback/v1');
  assert.equal(byId.get('case-train-1').evaluation.schemaDigest, digest(evaluationFeedbackSchema));
  assert.equal(passedFeedback.schemaVersion, 'rsi.evaluation-feedback/v1');
  assert.equal(passedFeedback.itemId, 'case-train-1');
  assert.equal(passedFeedback.attemptId, 'run-1');
  assert.equal(passedFeedback.executionStatus, 'PASSED');
  assert.equal(passedFeedback.scoreStatus, 'valid');
  assert.equal(passedFeedback.passed, true);
  assert.deepEqual(passedFeedback.checks, []);
  assert.equal(passedFeedback.checksComplete, true);
  assert.deepEqual(passedFeedback.diagnostics, []);
  assert.equal(passedFeedback.truncated, false);
  assert.equal(passedFeedback.primaryReward, null);
  assert.equal(passedFeedback.passThreshold, null);
  assert.deepEqual(passedFeedback.source, { artifactRef: byId.get('case-train-1').details.artifactRef, pointer: '/reason' });

  const failedFeedback = await context.artifacts.readJson(byId.get('case-train-2').evaluation.artifactRef);
  validateSchema(evaluationFeedbackSchema, failedFeedback);
  assert.equal(failedFeedback.passed, false);
  assert.equal(failedFeedback.executionStatus, 'FAILED');
  assert.ok(failedFeedback.checks.length >= 1 && failedFeedback.checks.length <= 20);
  for (const check of failedFeedback.checks) {
    assert.equal(check.status, 'failed');
    assert.equal(check.score, null);
    assert.ok(typeof check.reason === 'string' && check.reason.length > 0 && check.reason.length <= 400);
    assert.deepEqual(check.source, { artifactRef: byId.get('case-train-2').details.artifactRef, pointer: '/reason' });
  }
  assert.ok(failedFeedback.checks[0].reason.includes('TRAIN_FAIL_REASON_ABC'));
  assert.match(failedFeedback.checks[0].id, /^rule-\d+$/);

  // Metrics: successRate = 1/2, coverageRate = 2/6, exact values and source pointers.
  assert.equal(measurement.metrics.successRate.status, 'available');
  assert.equal(measurement.metrics.successRate.value.kind, 'scalar');
  assert.equal(measurement.metrics.successRate.value.value, 1 / 2);
  assert.equal(measurement.metrics.successRate.source.pointer, '/successRate');
  assert.equal(measurement.metrics.coverageRate.status, 'available');
  assert.equal(measurement.metrics.coverageRate.value.value, 2 / 6);
  assert.equal(measurement.metrics.coverageRate.source.pointer, '/coverageRate');
  const successDef = await context.artifacts.readJson(measurement.metrics.successRate.definitionRef);
  const coverageDef = await context.artifacts.readJson(measurement.metrics.coverageRate.definitionRef);
  validateSchema(metricDefinitionSchema, successDef);
  validateSchema(metricDefinitionSchema, coverageDef);
  assert.equal(successDef.id, 'successRate');
  assert.equal(successDef.unit, 'ratio');
  assert.equal(successDef.valueKind, 'scalar');
  assert.equal(successDef.version, 1);
  assert.equal(successDef.aggregation, 'ratio');
  assert.equal(successDef.mapping, 'PASSED/(PASSED+FAILED)');
  assert.equal(coverageDef.id, 'coverageRate');
  assert.equal(coverageDef.mapping, '(PASSED+FAILED)/total');
  const metricSource = await context.artifacts.readJson(measurement.metrics.successRate.source.artifactRef);
  assert.deepEqual(metricSource, {
    successRate: 0.5,
    coverageRate: 2 / 6,
    passed: 1,
    failed: 1,
    decidable: 2,
    total: 6,
  });

  // conditions / provenance / profile artifacts and comparisonKey = digest(conditions.fixed).
  const conditions = await context.artifacts.readJson(measurement.conditions.artifactRef);
  assert.equal(measurement.conditions.schemaId, PAPER_CONDITIONS_SCHEMA_ID);
  assert.equal(measurement.conditions.schemaDigest, digest(paperConditionsSchema));
  assert.equal(measurement.comparisonKey, digest(conditions.fixed));
  assert.match(measurement.comparisonKey, /^[a-f0-9]{64}$/);
  assert.equal(conditions.fixed.benchmarkSuiteId, 'suite-train');
  assert.equal(conditions.fixed.scoringPolicy, 'RULES_ONLY_DEC04');
  assert.equal(conditions.fixed.llmJudgeEnabled, false);
  assert.equal(conditions.fixed.dshVersion, '0.2.2-rc.5');
  assert.equal(conditions.fixed.modelDeploymentId, 'md-1');
  assert.equal(conditions.fixed.modelId, 'model-1');
  assert.equal(conditions.fixed.modelFingerprint, 'fp-1');
  assert.equal(conditions.fixed.runtimeProfileDigest, 'runtime-profile-digest');
  assert.equal(conditions.fixed.evalImageDigest, 'e'.repeat(64));
  assert.equal(conditions.fixed.revisionStatus, 'FROZEN');
  assert.equal(conditions.variable.runPurpose, 'RSI_TRAIN');
  assert.equal(conditions.variable.rsiRoundNo, 1);
  assert.equal(conditions.variable.candidateVersion, 'cand-' + 'a'.repeat(16));

  const provenance = await context.artifacts.readJson(measurement.provenance.artifactRef);
  assert.equal(measurement.provenance.schemaId, PAPER_PROVENANCE_SCHEMA_ID);
  assert.equal(measurement.provenance.schemaDigest, digest(paperProvenanceSchema));
  assert.equal(provenance.baseReleaseId, 'rel-base-1');
  assert.equal(provenance.platformRunId, 'run-1');
  assert.equal(provenance.parentCandidateRef, 'cand-initial');
  assert.equal(provenance.arsiCommit, '791be8e7fb9c537e9bf19796a1db289028b24141');
  assert.equal(provenance.bridge, 'evaluator.paper-benchmark/1');
  assert.equal(provenance.optimizerModelLabel, 'optimizer-model-label');

  const profile = await context.artifacts.readJson(measurement.profile.artifactRef);
  assert.equal(measurement.profile.schemaId, PAPER_PROFILE_SCHEMA_ID);
  assert.equal(measurement.profile.schemaDigest, digest(paperProfileSchema));
  assert.equal(profile.platformRunId, 'run-1');
  assert.equal(profile.runStatus, 'COMPLETED');
  assert.equal(profile.runPurpose, 'RSI_TRAIN');
  assert.equal(profile.rsiRoundNo, 1);
  assert.deepEqual(profile.requestedTaskIds, params.input.taskIds);
  assert.deepEqual(profile.outcomeCounts, {
    PASSED: 1,
    FAILED: 1,
    PENDING_REVIEW: 1,
    INFRA_ERROR: 1,
    NOT_RUN: 2,
  });
  assert.equal(profile.decidableCount, 2);
  assert.equal(profile.totalCount, 6);
  assert.equal(profile.passRate, 1 / 2);
  assert.equal(profile.coverageRate, 2 / 6);
  assert.equal(profile.comparisonScopeKey, 'scope-key-1');
  assert.equal(profile.targetGuard, null);

  // Evidence access for RSI_TRAIN is execution on every entry; ids unique.
  const itemEvidence = await context.artifacts.readJson(byId.get('case-train-1').evidenceIndexRef);
  assert.equal(itemEvidence.schemaVersion, 'rsi.measurement-evidence/v1');
  assert.equal(itemEvidence.entries.length, 1);
  assert.equal(itemEvidence.entries[0].access, 'execution');
  assert.equal(itemEvidence.entries[0].kind, 'platform-case-result');
  assert.equal(itemEvidence.entries[0].itemId, 'case-train-1');
  assert.equal(itemEvidence.entries[0].integrity, 'complete');
  const topEvidence = await context.artifacts.readJson(measurement.evidenceIndexRef);
  assert.equal(topEvidence.entries.length, 7);
  assert.ok(topEvidence.entries.every((entry) => entry.access === 'execution'));
  const summaryEntry = topEvidence.entries.find((entry) => entry.id === 'ev-run-summary');
  assert.equal(summaryEntry.kind, 'platform-run-summary');
  assert.equal(summaryEntry.artifactRef, measurement.profile.artifactRef);
  assert.equal(summaryEntry.itemId, null);
  assert.equal(new Set(topEvidence.entries.map((entry) => entry.id)).size, topEvidence.entries.length);
  assert.equal(measurement.diagnosticsRef, null);
  assert.deepEqual(measurement.extensions, []);
  assert.equal(measurement.evaluator.pluginId, 'evaluator.paper-benchmark');
  assert.equal(measurement.evaluator.implementationDigest, 'paper-benchmark-v1');
});

test('measurement: verdict table matches 010 exactly', () => {
  assert.deepEqual(VERDICT_TO_ITEM, {
    PASSED: { status: 'succeeded', coverage: 'complete' },
    FAILED: { status: 'succeeded', coverage: 'complete' },
    PENDING_REVIEW: { status: 'unknown', coverage: 'none' },
    INFRA_ERROR: { status: 'failed', coverage: 'none' },
    NOT_RUN: { status: 'unknown', coverage: 'none' },
  });
  assert.equal(normalizeVerdict('PASSED'), 'PASSED');
  assert.equal(normalizeVerdict('BOGUS'), 'NOT_RUN');
  assert.equal(normalizeVerdict(undefined), 'NOT_RUN');
});

test('measurement: RSI_VAL / RSI_TEST artifacts never contain raw answers and evidence is private', async () => {
  const SECRET = 'SECRET_VAL_ANSWER_XYZ';
  for (const runPurpose of ['RSI_VAL', 'RSI_TEST']) {
    const callId = 'call-iso-' + runPurpose;
    const context = contextFor(callId);
    const suiteKey = runPurpose === 'RSI_VAL' ? 'val' : 'test';
    const ids = runPurpose === 'RSI_VAL' ? ['case-val-1', 'case-val-2'] : ['case-test-1', 'case-test-2'];
    const rows = [
      row(ids[0], 'PASSED', {
        reason: SECRET,
        evidence: [{ evidenceId: 'ev-answer-1', type: 'ANSWER', summary: SECRET, locator: 's3://secret/1' }],
      }),
      row(ids[1], 'FAILED', {
        reason: SECRET + ' second',
        evidence: [{ evidenceId: 'ev-answer-2', type: 'ANSWER', summary: SECRET, locator: 's3://secret/2' }],
      }),
    ];
    const params = buildParams(context, {
      runPurpose,
      caseResults: rows,
      input: { candidateRef: 'cand-candidate', taskIds: ids },
    });
    const measurement = await assembleMeasurement(params);
    validateMeasurement(measurement);
    const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
      experimentId: EXPERIMENT_ID,
      callId,
    });

    // No artifact JSON anywhere may contain the secret answer marker.
    const allText = context.artifacts.allText();
    assert.equal(allText.includes(SECRET), false, `${runPurpose}: secret leaked into artifacts`);
    assert.equal(allText.includes('s3://secret'), false, `${runPurpose}: evidence locator leaked into artifacts`);

    for (const item of items) {
      assert.equal(item.evaluation, null, `${runPurpose}: evaluation must be null`);
      const details = await context.artifacts.readJson(item.details.artifactRef);
      assert.equal(details.reason, null, `${runPurpose}: details.reason must be null`);
      const itemEvidence = await context.artifacts.readJson(item.evidenceIndexRef);
      assert.equal(itemEvidence.entries[0].access, 'private');
      assert.equal(itemEvidence.entries[0].itemId, item.id);
    }
    const topEvidence = await context.artifacts.readJson(measurement.evidenceIndexRef);
    assert.ok(topEvidence.entries.length === items.length + 1);
    assert.ok(topEvidence.entries.every((entry) => entry.access === 'private'));
    const conditions = await context.artifacts.readJson(measurement.conditions.artifactRef);
    assert.equal(conditions.variable.runPurpose, runPurpose);
    assert.equal(measurement.status, 'succeeded');
    assert.equal(measurement.coverage, 'complete');
  }

  // Positive control: RSI_TRAIN stores the truncated failure reason and exposes execution evidence.
  const trainContext = contextFor('call-iso-train');
  const trainSecret = 'TRAIN_FAIL_REASON_ABC';
  const trainParams = buildParams(trainContext, {
    runPurpose: 'RSI_TRAIN',
    caseResults: [
      row('case-train-1', 'PASSED', { reason: 'ok' }),
      row('case-train-2', 'FAILED', { reason: trainSecret, evidence: [{ evidenceId: 'ev-1', type: 'ANSWER', summary: trainSecret, locator: 's3://x' }] }),
      row('case-train-3', 'FAILED', { reason: '' }),
    ],
  });
  const trainMeasurement = await assembleMeasurement(trainParams);
  const trainItems = await validateMeasurementWithUpstream(trainMeasurement, trainContext.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-iso-train',
  });
  assert.ok(trainContext.artifacts.allText().includes(trainSecret));
  const failedTrain = trainItems.find((item) => item.id === 'case-train-2');
  assert.notEqual(failedTrain.evaluation, null);
  const failedDetails = await trainContext.artifacts.readJson(failedTrain.details.artifactRef);
  assert.ok(failedDetails.reason.includes(trainSecret));
  assert.equal(failedDetails.reason.length <= 1000, true);
  const emptyReasonItem = trainItems.find((item) => item.id === 'case-train-3');
  const emptyFeedback = await trainContext.artifacts.readJson(emptyReasonItem.evaluation.artifactRef);
  assert.equal(emptyFeedback.checks.length, 1);
  assert.equal(emptyFeedback.checks[0].reason, 'Rule check failed');
  const trainEvidence = await trainContext.artifacts.readJson(trainMeasurement.evidenceIndexRef);
  assert.ok(trainEvidence.entries.every((entry) => entry.access === 'execution'));
});

test('measurement: all INFRA_ERROR with FAILED run -> failed/none and successRate unavailable', async () => {
  const context = contextFor('call-infra');
  const params = buildParams(context, {
    runStatus: 'FAILED',
    caseResults: [
      row('case-train-1', 'INFRA_ERROR', { reason: 'sandbox failure 1' }),
      row('case-train-2', 'INFRA_ERROR', { reason: 'sandbox failure 2' }),
      row('case-train-3', 'INFRA_ERROR', { reason: 'sandbox failure 3' }),
    ],
  });
  const measurement = await assembleMeasurement(params);
  validateMeasurement(measurement);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-infra',
  });
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  for (const item of items) {
    assert.equal(item.status, 'failed');
    assert.equal(item.coverage, 'none');
    assert.equal(item.evaluation, null);
  }
  assert.equal(measurement.metrics.successRate.status, 'unavailable');
  assert.equal(measurement.metrics.successRate.value, null);
  assert.equal(measurement.metrics.successRate.source, null);
  assert.ok(typeof measurement.metrics.successRate.reason === 'string' && measurement.metrics.successRate.reason.length > 0);
  assert.equal(measurement.metrics.coverageRate.status, 'available');
  assert.equal(measurement.metrics.coverageRate.value.value, 0);
  const profile = await context.artifacts.readJson(measurement.profile.artifactRef);
  assert.equal(profile.runStatus, 'FAILED');
  assert.equal(profile.passRate, null);
  assert.equal(profile.coverageRate, 0);
  assert.deepEqual(profile.outcomeCounts, { PASSED: 0, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 3, NOT_RUN: 0 });
});

test('measurement: PENDING_REVIEW (REVIEW_REQUIRED) yields unknown/partial and never complete', async () => {
  const context = contextFor('call-review');
  const params = buildParams(context, {
    runStatus: 'REVIEW_REQUIRED',
    caseResults: [
      row('case-train-1', 'PASSED'),
      row('case-train-2', 'PENDING_REVIEW'),
      row('case-train-3', 'NOT_RUN'),
    ],
  });
  const measurement = await assembleMeasurement(params);
  validateMeasurement(measurement);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-review',
  });
  assert.equal(measurement.status, 'unknown');
  assert.equal(measurement.coverage, 'partial');
  assert.notEqual(measurement.coverage, 'complete');
  const pending = items.find((item) => item.id === 'case-train-2');
  assert.equal(pending.status, 'unknown');
  assert.equal(pending.coverage, 'none');
  assert.equal(pending.evaluation, null);
  assert.equal(measurement.metrics.successRate.value.value, 1);
  assert.equal(measurement.metrics.coverageRate.value.value, 1 / 3);
  const profile = await context.artifacts.readJson(measurement.profile.artifactRef);
  assert.equal(profile.runStatus, 'REVIEW_REQUIRED');
  assert.equal(profile.decidableCount, 1);
  assert.equal(profile.totalCount, 3);
});

test('measurement: completed run with zero decidable cases is failed/none and successRate unavailable', async () => {
  const context = contextFor('call-notrun');
  const params = buildParams(context, {
    runStatus: 'COMPLETED',
    caseResults: [row('case-train-1', 'NOT_RUN'), row('case-train-2', 'NOT_RUN'), row('case-train-3', 'NOT_RUN')],
  });
  const measurement = await assembleMeasurement(params);
  validateMeasurement(measurement);
  await validateMeasurementWithUpstream(measurement, context.artifacts, { experimentId: EXPERIMENT_ID, callId: 'call-notrun' });
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  assert.equal(measurement.metrics.successRate.status, 'unavailable');
  assert.equal(measurement.metrics.successRate.reason, 'No decidable cases');
  assert.equal(measurement.metrics.coverageRate.status, 'available');
  assert.equal(measurement.metrics.coverageRate.value.value, 0);
});

test('measurement: empty task list yields unavailable metrics and still validates', async () => {
  const context = contextFor('call-empty');
  const params = buildParams(context, {
    input: { candidateRef: 'cand-candidate', taskIds: [] },
    caseResults: [],
  });
  const measurement = await assembleMeasurement(params);
  validateMeasurement(measurement);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, { experimentId: EXPERIMENT_ID, callId: 'call-empty' });
  assert.equal(items.length, 0);
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  assert.equal(measurement.metrics.successRate.status, 'unavailable');
  assert.equal(measurement.metrics.coverageRate.status, 'unavailable');
  assert.equal(measurement.metrics.coverageRate.reason, 'No requested cases');
  assert.equal(measurement.metrics.coverageRate.source, null);
});

test('measurement: Target-guard rejection synthetic Measurement validates and carries guard details', async () => {
  const context = contextFor('call-guard-measure');
  const exp = makeExperiment({ experimentId: EXPERIMENT_ID });
  const suite = exp.suites.train;
  const input = { candidateRef: 'cand-candidate', taskIds: [...suite.benchmarkCaseIds] };
  const candidateBundleDigest = 'b'.repeat(64);
  const violatedPaths = ['plugins/paper-instructions/index.js'];
  const measurement = await assembleGuardRejectedMeasurement({
    context,
    input,
    exp,
    suite,
    benchmarkSuiteId: suite.benchmarkSuiteId,
    runPurpose: 'RSI_TRAIN',
    rsiRoundNo: 1,
    cand: { ref: 'cand-candidate', parentRef: 'cand-initial' },
    candidateBundleDigest,
    guard: { reasonCode: 'TARGET_PATH_NOT_ALLOWED', violatedPaths },
    startedAt: '2026-12-25T00:00:00.000Z',
    finishedAt: '2026-12-25T00:00:00.500Z',
  });
  validateMeasurement(measurement);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-guard-measure',
  });
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  assert.equal(measurement.comparisonKey, null);
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.status, 'failed');
    assert.equal(item.coverage, 'none');
    assert.equal(item.comparisonKey, null);
    assert.equal(item.evaluation, null);
    assert.deepEqual(item.metrics, {});
    const details = await context.artifacts.readJson(item.details.artifactRef);
    assert.equal(details.guardReason, 'TARGET_PATH_NOT_ALLOWED');
    assert.deepEqual(details.violatedPaths, violatedPaths);
    assert.equal(details.runId, null);
    const evidence = await context.artifacts.readJson(item.evidenceIndexRef);
    assert.equal(evidence.entries[0].access, 'private');
  }
  for (const key of ['successRate', 'coverageRate']) {
    const observation = measurement.metrics[key];
    validateSchema(metricSchema, observation);
    assert.equal(observation.status, 'unavailable');
    assert.equal(observation.value, null);
    assert.equal(observation.source, null);
    assert.equal(observation.reason, 'Candidate rejected by Target guard');
    const definition = await context.artifacts.readJson(observation.definitionRef);
    validateSchema(metricDefinitionSchema, definition);
  }
  const profile = await context.artifacts.readJson(measurement.profile.artifactRef);
  assert.deepEqual(profile.targetGuard, { passed: false, reasonCode: 'TARGET_PATH_NOT_ALLOWED', violatedPaths });
  assert.equal(profile.platformRunId, null);
  assert.equal(profile.decidableCount, 0);
  assert.equal(profile.totalCount, 3);
  assert.equal(profile.passRate, null);
  assert.equal(profile.coverageRate, 0);
  assert.equal(profile.comparisonScopeKey, null);
  assert.deepEqual(profile.outcomeCounts, { PASSED: 0, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 3 });
  const provenance = await context.artifacts.readJson(measurement.provenance.artifactRef);
  assert.equal(provenance.platformRunId, null);
  assert.equal(provenance.bundleDigest, candidateBundleDigest);
  assert.equal(provenance.candidateVersion, null);
  const conditions = await context.artifacts.readJson(measurement.conditions.artifactRef);
  assert.equal(conditions.variable.bundleDigest, candidateBundleDigest);
  const evidence = await context.artifacts.readJson(measurement.evidenceIndexRef);
  assert.ok(evidence.entries.every((entry) => entry.access === 'private'));
});

test('measurement: long failure reason is truncated to 1000 in details and 400 per check', async () => {
  const context = contextFor('call-truncate');
  const longReason = 'X'.repeat(1500) + '\n' + 'Y'.repeat(500);
  const params = buildParams(context, {
    caseResults: [
      row('case-train-1', 'FAILED', { reason: longReason }),
      row('case-train-2', 'PASSED', { reason: 'ok' }),
      row('case-train-3', 'PASSED', { reason: 'ok' }),
    ],
  });
  const measurement = await assembleMeasurement(params);
  const items = await validateMeasurementWithUpstream(measurement, context.artifacts, {
    experimentId: EXPERIMENT_ID,
    callId: 'call-truncate',
  });
  const failed = items.find((item) => item.id === 'case-train-1');
  const details = await context.artifacts.readJson(failed.details.artifactRef);
  assert.equal(details.reason.length, 1000);
  const feedback = await context.artifacts.readJson(failed.evaluation.artifactRef);
  assert.equal(feedback.checks.length, 1);
  assert.equal(feedback.checks[0].reason.length, 400);
  validateSchema(evaluationFeedbackSchema, feedback);
});
