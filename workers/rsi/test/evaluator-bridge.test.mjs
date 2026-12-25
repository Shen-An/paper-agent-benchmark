// End-to-end tests for evaluator.paper-benchmark using an in-process mock HTTP
// platform (node:http on 127.0.0.1) and the in-memory ARSI context whose
// recordMeasurement validates every Measurement with the REAL upstream schemas.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  agentbenchContract,
  clearExperimentRunnerToken,
  paperBenchmarkDefinition,
  setExperimentRunnerToken,
} from '../extension/index.mjs';
import { candidateVersionFor, computeBundleDigest } from '../lib/canonical-digest.mjs';
import {
  BASELINE_FILES,
  createMockContext,
  makeExperiment,
  makeTree,
  MemoryArtifacts,
  MemoryFacts,
  modifiedPromptCandidateTree,
  protectedFileCandidateTree,
  requestsOf,
  startMockPlatform,
  validateMeasurementWithUpstream,
} from './evaluator-test-helpers.mjs';

const EXPERIMENT_ID = 'RSI-0123456789ab';
const TOKEN = 'test-runner-token';

function row(id, verdict, extra = {}) {
  return {
    resultId: 'result-' + id,
    benchmarkCaseId: id,
    caseKey: 'key-' + id,
    verdict,
    autoVerdict: verdict,
    score: verdict === 'PASSED' ? 1 : verdict === 'FAILED' ? 0 : null,
    durationMs: 100,
    reason: verdict === 'FAILED' ? 'rule check failed' : 'ok',
    evidence: [],
    ...extra,
  };
}

async function setupScenario(t, {
  experimentOverrides = {},
  platformOptions = {},
  candidateTree,
  parentCandidateTree,
  callId = 'call-1',
  signal,
  configOverrides = {},
} = {}) {
  const experimentId = experimentOverrides.experimentId ?? EXPERIMENT_ID;
  const artifacts = new MemoryArtifacts();
  const facts = new MemoryFacts();
  const baselineTree = makeTree();
  const baselineArtifactRef = await artifacts.putJson(baselineTree);
  const candidates = new Map();
  candidates.set('cand-initial', { ref: 'cand-initial', artifactRef: baselineArtifactRef, parentRef: null });

  let candidateParentRef = 'cand-initial';
  if (parentCandidateTree !== undefined) {
    const parentArtifactRef = await artifacts.putJson(parentCandidateTree);
    candidates.set('cand-parent', { ref: 'cand-parent', artifactRef: parentArtifactRef, parentRef: 'cand-initial' });
    candidateParentRef = 'cand-parent';
  }

  const chosenCandidateTree = candidateTree ?? modifiedPromptCandidateTree();
  const candidateArtifactRef = await artifacts.putJson(chosenCandidateTree);
  candidates.set('cand-candidate', { ref: 'cand-candidate', artifactRef: candidateArtifactRef, parentRef: candidateParentRef });

  const candidateDigest = computeBundleDigest(chosenCandidateTree);
  const baselineDigest = computeBundleDigest(baselineTree);
  const experiment = makeExperiment({
    ...experimentOverrides,
    experimentId,
    baseBundleDigest: experimentOverrides.baseBundleDigest ?? baselineDigest,
  });
  const platform = await startMockPlatform({
    experiment,
    token: TOKEN,
    options: {
      ...platformOptions,
      bundleDigestForUpload: platformOptions.bundleDigestForUpload ?? candidateDigest,
    },
  });
  t.after(async () => {
    clearExperimentRunnerToken(experimentId);
    await platform.close();
  });
  setExperimentRunnerToken(experimentId, TOKEN);

  const context = createMockContext({
    callId,
    experimentId,
    artifacts,
    facts,
    candidates,
    initialCandidateRef: 'cand-initial',
    signal,
  });
  const definition = paperBenchmarkDefinition(agentbenchContract);
  const operation = await definition.create({
    platformBaseUrl: platform.baseUrl,
    experimentId,
    pollIntervalMs: 200,
    runTimeoutMs: 5000,
    ...configOverrides,
  });
  return {
    experimentId,
    experiment,
    platform,
    context,
    artifacts,
    facts,
    candidates,
    definition,
    operation,
    baselineTree,
    candidateTree: chosenCandidateTree,
    baselineDigest,
    candidateDigest,
  };
}

async function recordedMeasurement(scenario, result) {
  assert.equal(typeof result.measurementRef, 'string');
  assert.ok(result.measurementRef.length > 0);
  return scenario.context.readMeasurement(result.measurementRef);
}

test('bridge a: PASSED+FAILED training (candidate) and validation (baseline) succeed', async (t) => {
  // --- RSI_TRAIN with a real candidate (upload + round registration + candidate run) ---
  const trainRows = [
    row('case-train-1', 'PASSED', { reason: 'PASSED_REASON_OK' }),
    row('case-train-2', 'FAILED', { reason: 'TRAIN_FAIL_REASON_ABC', evidence: [{ evidenceId: 'ev-1', type: 'ANSWER', summary: 'TRAIN_FAIL_REASON_ABC', locator: 's3://x' }] }),
    row('case-train-3', 'PASSED', { reason: 'ok' }),
  ];
  const train = await setupScenario(t, {
    callId: 'call-train-1',
    platformOptions: { runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: trainRows },
  });
  const trainInput = { candidateRef: 'cand-candidate', taskIds: [...train.experiment.suites.train.benchmarkCaseIds] };
  const trainResult = await train.operation.execute(trainInput, train.context);
  const trainMeasurement = await recordedMeasurement(train, trainResult);
  assert.equal(trainMeasurement.status, 'succeeded');
  assert.equal(trainMeasurement.coverage, 'complete');

  const trainItems = await validateMeasurementWithUpstream(trainMeasurement, train.artifacts, {
    experimentId: train.experimentId,
    callId: 'call-train-1',
  });
  assert.deepEqual(trainItems.map((item) => item.id), trainInput.taskIds);
  const passedItem = trainItems.find((item) => item.id === 'case-train-1');
  const failedItem = trainItems.find((item) => item.id === 'case-train-2');
  assert.equal(passedItem.status, 'succeeded');
  assert.equal(passedItem.coverage, 'complete');
  assert.equal(failedItem.status, 'succeeded');
  assert.equal(failedItem.coverage, 'complete');
  assert.notEqual(passedItem.evaluation, null);
  assert.notEqual(failedItem.evaluation, null);
  const passedFeedback = await train.artifacts.readJson(passedItem.evaluation.artifactRef);
  const failedFeedback = await train.artifacts.readJson(failedItem.evaluation.artifactRef);
  assert.equal(passedFeedback.passed, true);
  assert.equal(failedFeedback.passed, false);
  assert.ok(failedFeedback.checks.length >= 1);
  assert.ok(failedFeedback.checks[0].reason.includes('TRAIN_FAIL_REASON_ABC'));

  assert.equal(trainMeasurement.metrics.successRate.status, 'available');
  assert.equal(trainMeasurement.metrics.successRate.value.value, 2 / 3);
  assert.equal(trainMeasurement.metrics.coverageRate.value.value, 1);

  assert.equal(train.context.chargeCalls.length, 1);
  assert.deepEqual(train.context.chargeCalls[0], { metric: 'evaluationRuns', amount: 1 });

  // Bundle upload (multipart) with parentCandidateVersion = baseReleaseId.
  const bundles = requestsOf(train.platform, 'POST', '/internal/v1/rsi/bundles');
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].multipart.fields.experimentId, EXPERIMENT_ID);
  assert.equal(bundles[0].multipart.fields.parentCandidateVersion, 'rel-base-1');
  assert.equal(bundles[0].multipart.files.length, 1);
  assert.equal(bundles[0].multipart.files[0].name, 'bundle');
  assert.equal(bundles[0].multipart.files[0].filename, 'bundle.zip');
  assert.equal(bundles[0].multipart.files[0].contentType, 'application/zip');
  assert.ok(bundles[0].multipart.files[0].size > 0);
  assert.equal(train.platform.uploads.length, 1);
  assert.equal(train.platform.uploads[0].fields.parentCandidateVersion, 'rel-base-1');

  // Round registration row.
  const candidateVersion = candidateVersionFor(train.candidateDigest);
  assert.equal(candidateVersion, 'cand-' + train.candidateDigest.slice(0, 16));
  const rounds = requestsOf(train.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].body.roundNo, 1);
  assert.equal(rounds[0].body.candidateVersion, candidateVersion);
  assert.equal(rounds[0].body.parentVersion, 'rel-base-1');
  assert.equal(rounds[0].body.bundleDigest, train.candidateDigest);
  assert.equal(rounds[0].body.status, 'RUNNING');
  assert.equal(Array.isArray(rounds[0].body.candidateDiff), true);
  assert.equal(rounds[0].body.candidateDiff.length, 1);
  assert.equal(rounds[0].body.candidateDiff[0].path, 'plugins/paper-instructions/prompts/paper-behavior.md');
  assert.equal(rounds[0].body.candidateDiff[0].change, 'modify');
  assert.match(rounds[0].body.candidateDiff[0].beforeSha256, /^[a-f0-9]{64}$/);
  assert.match(rounds[0].body.candidateDiff[0].afterSha256, /^[a-f0-9]{64}$/);

  // Run submission payload.
  const runPosts = requestsOf(train.platform, 'POST', '/internal/v1/rsi/runs');
  assert.equal(runPosts.length, 1);
  const runBody = runPosts[0].body;
  assert.equal(runBody.experimentId, EXPERIMENT_ID);
  assert.equal(runBody.benchmarkSuiteId, 'suite-train');
  assert.equal(runBody.rsiRoundNo, 1);
  assert.equal(runBody.candidateVersion, candidateVersion);
  assert.equal(runBody.bundleDigest, train.candidateDigest);
  assert.equal('runPurpose' in runBody, false);
  assert.equal('agentReleaseId' in runBody, false);
  assert.match(runBody.idempotencyKey, /^rsi-[a-f0-9]{40}$/);
  assert.ok(requestsOf(train.platform, 'GET', '/internal/v1/rsi/runs/run-1').length >= 2);
  assert.equal(train.platform.runs.size, 1);

  // Cursor fact.
  assert.deepEqual(train.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID), {
    currentRound: 1,
    lastTrainCallId: 'call-train-1',
    baselineValCallId: null,
    baselineValRunId: null,
    baselineDurationMs: null,
  });

  // --- RSI_VAL baseline (round 0, baseline release, no bundle/round) ---
  const valRows = [
    row('case-val-1', 'PASSED', { reason: 'ok' }),
    row('case-val-2', 'FAILED', { reason: 'SECRET_VAL_ANSWER_XYZ', evidence: [{ evidenceId: 'ev-val', type: 'ANSWER', summary: 'SECRET_VAL_ANSWER_XYZ', locator: 's3://x' }] }),
  ];
  const val = await setupScenario(t, {
    callId: 'call-val-1',
    candidateTree: makeTree(),
    platformOptions: { runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: valRows },
  });
  const valInput = { candidateRef: 'cand-candidate', taskIds: [...val.experiment.suites.val.benchmarkCaseIds] };
  const valResult = await val.operation.execute(valInput, val.context);
  const valMeasurement = await recordedMeasurement(val, valResult);
  assert.equal(valMeasurement.status, 'succeeded');
  assert.equal(valMeasurement.coverage, 'complete');
  const valItems = await validateMeasurementWithUpstream(valMeasurement, val.artifacts, {
    experimentId: val.experimentId,
    callId: 'call-val-1',
  });
  assert.equal(valItems.length, 2);
  for (const item of valItems) {
    assert.equal(item.status, 'succeeded');
    assert.equal(item.coverage, 'complete');
    assert.equal(item.evaluation, null);
    const details = await val.artifacts.readJson(item.details.artifactRef);
    assert.equal(details.reason, null);
  }
  assert.equal(val.artifacts.allText().includes('SECRET_VAL_ANSWER_XYZ'), false);
  assert.equal(val.context.chargeCalls.length, 1);
  assert.equal(requestsOf(val.platform, 'POST', '/internal/v1/rsi/bundles').length, 0);
  assert.equal(requestsOf(val.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`).length, 0);
  const valRunBody = requestsOf(val.platform, 'POST', '/internal/v1/rsi/runs')[0].body;
  assert.equal(valRunBody.agentReleaseId, 'rel-base-1');
  assert.equal(valRunBody.benchmarkSuiteId, 'suite-val');
  assert.equal(valRunBody.rsiRoundNo, 0);
  assert.equal('candidateVersion' in valRunBody, false);
  assert.equal('bundleDigest' in valRunBody, false);
  assert.equal('runPurpose' in valRunBody, false);
  const valFacts = val.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID);
  assert.equal(valFacts.currentRound, 0);
  assert.equal(valFacts.lastTrainCallId, null);
  assert.equal(valFacts.baselineValCallId, 'call-val-1');
  assert.equal(valFacts.baselineValRunId, 'run-1');
  assert.equal(typeof valFacts.baselineDurationMs, 'number');
  assert.ok(valFacts.baselineDurationMs >= 0);
});

test('bridge b: all INFRA_ERROR (run FAILED) returns a failed/none Measurement without throwing', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-infra',
    candidateTree: makeTree(),
    platformOptions: {
      runStatusSequence: ['RUNNING', 'FAILED'],
      caseResults: [
        row('case-train-1', 'INFRA_ERROR', { reason: 'sandbox failed 1' }),
        row('case-train-2', 'INFRA_ERROR', { reason: 'sandbox failed 2' }),
        row('case-train-3', 'INFRA_ERROR', { reason: 'sandbox failed 3' }),
      ],
    },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  const result = await scenario.operation.execute(input, scenario.context);
  const measurement = await recordedMeasurement(scenario, result);
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  const items = await validateMeasurementWithUpstream(measurement, scenario.artifacts, {
    experimentId: scenario.experimentId,
    callId: 'call-infra',
  });
  for (const item of items) {
    assert.equal(item.status, 'failed');
    assert.equal(item.coverage, 'none');
    assert.equal(item.evaluation, null);
  }
  assert.equal(measurement.metrics.successRate.status, 'unavailable');
  assert.equal(measurement.metrics.successRate.source, null);
  assert.ok(measurement.metrics.successRate.reason.length > 0);
  assert.equal(measurement.metrics.coverageRate.status, 'available');
  assert.equal(measurement.metrics.coverageRate.value.value, 0);
  assert.equal(scenario.context.chargeCalls.length, 1);
  assert.equal(scenario.platform.runs.size, 1);
});

test('bridge c: PENDING_REVIEW / REVIEW_REQUIRED returns unknown/partial with unknown item', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-review',
    candidateTree: makeTree(),
    platformOptions: {
      runStatusSequence: ['RUNNING', 'REVIEW_REQUIRED'],
      caseResults: [
        row('case-train-1', 'PASSED'),
        row('case-train-2', 'PENDING_REVIEW'),
        row('case-train-3', 'NOT_RUN'),
      ],
    },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  const result = await scenario.operation.execute(input, scenario.context);
  const measurement = await recordedMeasurement(scenario, result);
  assert.equal(measurement.status, 'unknown');
  assert.notEqual(measurement.coverage, 'complete');
  assert.equal(measurement.coverage, 'partial');
  const items = await validateMeasurementWithUpstream(measurement, scenario.artifacts, {
    experimentId: scenario.experimentId,
    callId: 'call-review',
  });
  const pending = items.find((item) => item.id === 'case-train-2');
  assert.equal(pending.status, 'unknown');
  assert.equal(pending.coverage, 'none');
  assert.equal(pending.evaluation, null);
  assert.equal(measurement.metrics.successRate.value.value, 1);
  assert.equal(measurement.metrics.coverageRate.value.value, 1 / 3);
  assert.equal(scenario.context.chargeCalls.length, 1);
});

test('bridge d: RSI_VAL / RSI_TEST isolate raw answers; RSI_TRAIN keeps training reason (positive control)', async (t) => {
  const SECRET = 'SECRET_VAL_ANSWER_XYZ';

  // RSI_VAL (baseline branch)
  const val = await setupScenario(t, {
    callId: 'call-iso-val',
    candidateTree: makeTree(),
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [
        row('case-val-1', 'PASSED', { reason: SECRET, evidence: [{ evidenceId: 'ev-1', type: 'ANSWER', summary: SECRET, locator: 's3://secret/1' }] }),
        row('case-val-2', 'FAILED', { reason: SECRET, evidence: [{ evidenceId: 'ev-2', type: 'ANSWER', summary: SECRET, locator: 's3://secret/2' }] }),
      ],
    },
  });
  const valResult = await val.operation.execute(
    { candidateRef: 'cand-candidate', taskIds: [...val.experiment.suites.val.benchmarkCaseIds] },
    val.context,
  );
  const valMeasurement = await recordedMeasurement(val, valResult);
  const valItems = await validateMeasurementWithUpstream(valMeasurement, val.artifacts, {
    experimentId: val.experimentId,
    callId: 'call-iso-val',
  });
  assert.equal(val.artifacts.allText().includes(SECRET), false, 'RSI_VAL leaked secret answer into artifacts');
  assert.equal(val.artifacts.allText().includes('s3://secret'), false, 'RSI_VAL leaked evidence locator');
  for (const item of valItems) {
    assert.equal(item.evaluation, null);
    const details = await val.artifacts.readJson(item.details.artifactRef);
    assert.equal(details.reason, null);
    const evidence = await val.artifacts.readJson(item.evidenceIndexRef);
    assert.ok(evidence.entries.every((entry) => entry.access === 'private'));
  }
  const valTopEvidence = await val.artifacts.readJson(valMeasurement.evidenceIndexRef);
  assert.ok(valTopEvidence.entries.every((entry) => entry.access === 'private'));

  // RSI_TEST (candidate branch, rsiRoundNo fixed at 0, candidate registered in round 1)
  const testScenario = await setupScenario(t, {
    callId: 'call-iso-test',
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [
        row('case-test-1', 'PASSED', { reason: SECRET, evidence: [{ evidenceId: 'ev-1', type: 'ANSWER', summary: SECRET, locator: 's3://secret/1' }] }),
        row('case-test-2', 'FAILED', { reason: SECRET, evidence: [{ evidenceId: 'ev-2', type: 'ANSWER', summary: SECRET, locator: 's3://secret/2' }] }),
      ],
    },
  });
  const testResult = await testScenario.operation.execute(
    { candidateRef: 'cand-candidate', taskIds: [...testScenario.experiment.suites.test.benchmarkCaseIds] },
    testScenario.context,
  );
  const testMeasurement = await recordedMeasurement(testScenario, testResult);
  const testItems = await validateMeasurementWithUpstream(testMeasurement, testScenario.artifacts, {
    experimentId: testScenario.experimentId,
    callId: 'call-iso-test',
  });
  assert.equal(testScenario.artifacts.allText().includes(SECRET), false, 'RSI_TEST leaked secret answer into artifacts');
  assert.equal(testScenario.artifacts.allText().includes('s3://secret'), false, 'RSI_TEST leaked evidence locator');
  for (const item of testItems) {
    assert.equal(item.evaluation, null);
    const details = await testScenario.artifacts.readJson(item.details.artifactRef);
    assert.equal(details.reason, null);
    const evidence = await testScenario.artifacts.readJson(item.evidenceIndexRef);
    assert.ok(evidence.entries.every((entry) => entry.access === 'private'));
  }
  const testTopEvidence = await testScenario.artifacts.readJson(testMeasurement.evidenceIndexRef);
  assert.ok(testTopEvidence.entries.every((entry) => entry.access === 'private'));
  // Candidate branch details for RSI_TEST.
  assert.equal(requestsOf(testScenario.platform, 'POST', '/internal/v1/rsi/bundles').length, 1);
  const testRounds = requestsOf(testScenario.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`);
  assert.equal(testRounds.length, 1);
  assert.equal(testRounds[0].body.roundNo, 1);
  const testRunBody = requestsOf(testScenario.platform, 'POST', '/internal/v1/rsi/runs')[0].body;
  assert.equal(testRunBody.rsiRoundNo, 0);
  assert.equal(testRunBody.benchmarkSuiteId, 'suite-test');
  assert.equal(testRunBody.candidateVersion, candidateVersionFor(testScenario.candidateDigest));
  assert.equal(testRunBody.bundleDigest, testScenario.candidateDigest);

  // RSI_TRAIN positive control: failure reason is stored and execution evidence is exposed.
  const TRAIN_REASON = 'TRAIN_FAIL_REASON_ABC';
  const train = await setupScenario(t, {
    callId: 'call-iso-train',
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [
        row('case-train-1', 'PASSED', { reason: 'ok' }),
        row('case-train-2', 'FAILED', { reason: TRAIN_REASON, evidence: [{ evidenceId: 'ev-1', type: 'ANSWER', summary: TRAIN_REASON, locator: 's3://x' }] }),
        row('case-train-3', 'FAILED', { reason: 'other failure' }),
      ],
    },
  });
  const trainResult = await train.operation.execute(
    { candidateRef: 'cand-candidate', taskIds: [...train.experiment.suites.train.benchmarkCaseIds] },
    train.context,
  );
  const trainMeasurement = await recordedMeasurement(train, trainResult);
  const trainItems = await validateMeasurementWithUpstream(trainMeasurement, train.artifacts, {
    experimentId: train.experimentId,
    callId: 'call-iso-train',
  });
  assert.ok(train.artifacts.allText().includes(TRAIN_REASON), 'RSI_TRAIN reason should be present in artifacts');
  const failedTrainItem = trainItems.find((item) => item.id === 'case-train-2');
  assert.notEqual(failedTrainItem.evaluation, null);
  const failedDetails = await train.artifacts.readJson(failedTrainItem.details.artifactRef);
  assert.ok(failedDetails.reason.includes(TRAIN_REASON));
  const trainTopEvidence = await train.artifacts.readJson(trainMeasurement.evidenceIndexRef);
  assert.ok(trainTopEvidence.entries.every((entry) => entry.access === 'execution'));
});

test('bridge e: Target-guard rejection returns failed Measurement and never uploads or submits a run', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-guard',
    candidateTree: protectedFileCandidateTree(),
    platformOptions: { runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: [] },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  const result = await scenario.operation.execute(input, scenario.context);
  const measurement = await recordedMeasurement(scenario, result);
  assert.equal(measurement.status, 'failed');
  assert.equal(measurement.coverage, 'none');
  assert.equal(measurement.comparisonKey, null);
  const items = await validateMeasurementWithUpstream(measurement, scenario.artifacts, {
    experimentId: scenario.experimentId,
    callId: 'call-guard',
  });
  assert.equal(items.length, input.taskIds.length);
  for (const item of items) {
    assert.equal(item.status, 'failed');
    assert.equal(item.coverage, 'none');
    assert.equal(item.evaluation, null);
    assert.deepEqual(item.metrics, {});
    const details = await scenario.artifacts.readJson(item.details.artifactRef);
    assert.equal(details.guardReason, 'TARGET_PATH_NOT_ALLOWED');
    assert.deepEqual(details.violatedPaths, ['plugins/paper-instructions/index.js']);
    assert.equal(details.runId, null);
    const evidence = await scenario.artifacts.readJson(item.evidenceIndexRef);
    assert.equal(evidence.entries[0].access, 'private');
  }
  for (const key of ['successRate', 'coverageRate']) {
    assert.equal(measurement.metrics[key].status, 'unavailable');
    assert.equal(measurement.metrics[key].value, null);
    assert.equal(measurement.metrics[key].source, null);
    assert.equal(measurement.metrics[key].reason, 'Candidate rejected by Target guard');
  }
  const profile = await scenario.artifacts.readJson(measurement.profile.artifactRef);
  assert.deepEqual(profile.targetGuard, {
    passed: false,
    reasonCode: 'TARGET_PATH_NOT_ALLOWED',
    violatedPaths: ['plugins/paper-instructions/index.js'],
  });
  assert.equal(profile.platformRunId, null);

  // No upload, no round registration, no run submission, no charge.
  assert.equal(requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/bundles').length, 0);
  assert.equal(requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/runs').length, 0);
  assert.equal(requestsOf(scenario.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`).length, 0);
  assert.equal(scenario.platform.requests.filter((request) => request.method !== 'GET').length, 0);
  assert.equal(scenario.platform.runs.size, 0);
  assert.equal(scenario.context.chargeCalls.length, 0);
  assert.equal(scenario.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID).currentRound, 1);
});

test('bridge f: same callId retry reuses idempotencyKey and runId without double-incrementing currentRound', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-idem',
    candidateTree: makeTree(),
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [
        row('case-train-1', 'PASSED'),
        row('case-train-2', 'FAILED'),
        row('case-train-3', 'PASSED'),
      ],
    },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  const first = await scenario.operation.execute(input, scenario.context);
  const second = await scenario.operation.execute(input, scenario.context);
  assert.equal(typeof first.measurementRef, 'string');
  assert.equal(typeof second.measurementRef, 'string');

  const runPosts = requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/runs');
  assert.equal(runPosts.length, 2);
  const key1 = runPosts[0].body.idempotencyKey;
  const key2 = runPosts[1].body.idempotencyKey;
  assert.match(key1, /^rsi-[a-f0-9]{40}$/);
  assert.equal(key1, key2);
  assert.deepEqual(runPosts[0].body, runPosts[1].body);

  // Platform deduplicated to one run; both Measurements reference the same platform runId.
  assert.equal(scenario.platform.runs.size, 1);
  assert.equal(scenario.platform.runsByIdem.size, 1);
  const m1 = await scenario.context.readMeasurement(first.measurementRef);
  const m2 = await scenario.context.readMeasurement(second.measurementRef);
  const p1 = await scenario.artifacts.readJson(m1.profile.artifactRef);
  const p2 = await scenario.artifacts.readJson(m2.profile.artifactRef);
  assert.equal(p1.platformRunId, 'run-1');
  assert.equal(p2.platformRunId, 'run-1');
  assert.equal(scenario.context.recordedMeasurements.length, 2);

  const state = scenario.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID);
  assert.equal(state.currentRound, 1);
  assert.equal(state.lastTrainCallId, 'call-idem');
});

test('bridge g: abort during polling rejects promptly with AbortError and records no Measurement', async (t) => {
  const controller = new AbortController();
  const scenario = await setupScenario(t, {
    callId: 'call-abort',
    candidateTree: makeTree(),
    signal: controller.signal,
    configOverrides: { pollIntervalMs: 200, runTimeoutMs: 10000 },
    platformOptions: { runStatusSequence: ['RUNNING'], caseResults: [] },
  });
  const timer = setTimeout(() => controller.abort(), 100);
  const started = Date.now();
  try {
    await assert.rejects(
      () => scenario.operation.execute(
        { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] },
        scenario.context,
      ),
      (error) => {
        assert.equal(error.name, 'AbortError');
        return true;
      },
    );
  } finally {
    clearTimeout(timer);
  }
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `abort rejection took too long: ${elapsed}ms`);
  assert.equal(scenario.context.recordedMeasurements.length, 0);
  assert.equal(scenario.context.measurements.size, 0);
});

test('bridge h: taskIds not matching any frozen suite rejects with TASK_SET_MISMATCH before any write', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-mismatch',
    candidateTree: makeTree(),
    platformOptions: { runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: [] },
  });
  await assert.rejects(
    () => scenario.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: ['case-train-1', 'case-train-2', 'case-unknown'] },
      scenario.context,
    ),
    (error) => {
      assert.equal(error.code, 'TASK_SET_MISMATCH');
      return true;
    },
  );
  assert.equal(scenario.platform.requests.filter((request) => request.method !== 'GET').length, 0);
  assert.equal(scenario.platform.runs.size, 0);
  assert.equal(scenario.context.recordedMeasurements.length, 0);
  assert.equal(scenario.context.chargeCalls.length, 0);
  assert.equal(scenario.facts.dump().length, 0);
});

test('bridge: ROUND_CANDIDATE_CONFLICT retries the next free round row while keeping execution rsiRoundNo', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-conflict',
    experimentOverrides: { maxRounds: 2 },
    platformOptions: {
      preoccupiedRounds: [
        { roundNo: 1, candidateVersion: 'cand-occupied', parentVersion: 'rel-base-1', bundleDigest: 'f'.repeat(64), status: 'RUNNING' },
      ],
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [row('case-train-1', 'PASSED'), row('case-train-2', 'FAILED'), row('case-train-3', 'PASSED')],
    },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  const result = await scenario.operation.execute(input, scenario.context);
  const measurement = await recordedMeasurement(scenario, result);
  assert.equal(measurement.status, 'succeeded');

  const candidateVersion = candidateVersionFor(scenario.candidateDigest);
  const rounds = requestsOf(scenario.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`);
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].body.roundNo, 1);
  assert.equal(rounds[1].body.roundNo, 2);
  assert.equal(rounds[1].body.candidateVersion, candidateVersion);
  assert.equal(rounds[1].body.parentVersion, 'rel-base-1');
  assert.equal(scenario.platform.rounds.get('1').candidateVersion, 'cand-occupied');
  assert.equal(scenario.platform.rounds.get('2').candidateVersion, candidateVersion);

  const runBody = requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/runs')[0].body;
  assert.equal(runBody.rsiRoundNo, 1);
  assert.equal(runBody.candidateVersion, candidateVersion);
});

test('bridge: non-baseline parent candidate uses cand-<digest16> parent label', async (t) => {
  const parentTree = makeTree({
    ...BASELINE_FILES,
    'plugins/paper-instructions/prompts/paper-behavior.md': '# Behavior\nParent candidate prompt.\n',
  });
  const scenario = await setupScenario(t, {
    callId: 'call-parent-label',
    candidateTree: modifiedPromptCandidateTree(),
    parentCandidateTree: parentTree,
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [row('case-train-1', 'PASSED'), row('case-train-2', 'FAILED'), row('case-train-3', 'PASSED')],
    },
  });
  const parentLabel = candidateVersionFor(computeBundleDigest(parentTree));
  const result = await scenario.operation.execute(
    { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] },
    scenario.context,
  );
  await recordedMeasurement(scenario, result);
  const bundles = requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/bundles');
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].multipart.fields.parentCandidateVersion, parentLabel);
  const rounds = requestsOf(scenario.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].body.parentVersion, parentLabel);
  assert.equal(rounds[0].body.roundNo, 1);
});

test('bridge: platform bundleDigest mismatch throws BUNDLE_DIGEST_MISMATCH before round registration or run submission', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-digest-mismatch',
    platformOptions: { bundleDigestForUpload: '0'.repeat(64), runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: [] },
  });
  await assert.rejects(
    () => scenario.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] },
      scenario.context,
    ),
    (error) => {
      assert.equal(error.code, 'BUNDLE_DIGEST_MISMATCH');
      return true;
    },
  );
  assert.equal(requestsOf(scenario.platform, 'POST', `/internal/v1/rsi/experiments/${EXPERIMENT_ID}/rounds`).length, 0);
  assert.equal(requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/runs').length, 0);
  assert.equal(scenario.context.recordedMeasurements.length, 0);
});

test('bridge: training round beyond budget.maxRounds rejects with ROUND_LIMIT_EXCEEDED', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-round-1',
    candidateTree: makeTree(),
    experimentOverrides: {
      budget: { maxRounds: 1, caseExecutionLimit: 100, evaluationRuns: 12, elapsedWallMs: 7200000, hardReserveTestCases: 4 },
    },
    platformOptions: {
      runStatusSequence: ['RUNNING', 'COMPLETED'],
      caseResults: [row('case-train-1', 'PASSED'), row('case-train-2', 'FAILED'), row('case-train-3', 'PASSED')],
    },
  });
  const input = { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] };
  await scenario.operation.execute(input, scenario.context);
  assert.equal(scenario.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID).currentRound, 1);

  scenario.context.callId = 'call-round-2';
  await assert.rejects(
    () => scenario.operation.execute(input, scenario.context),
    (error) => {
      assert.equal(error.code, 'ROUND_LIMIT_EXCEEDED');
      return true;
    },
  );
  assert.equal(scenario.facts.get('rsi-paper-bridge-state', EXPERIMENT_ID).currentRound, 1);
  assert.equal(requestsOf(scenario.platform, 'POST', '/internal/v1/rsi/runs').length, 1);
});

test('bridge: run that never reaches a terminal state rejects with PLATFORM_RUN_TIMEOUT', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-timeout',
    candidateTree: makeTree(),
    configOverrides: { runTimeoutMs: 1000, pollIntervalMs: 200 },
    platformOptions: { runStatusSequence: ['RUNNING'], caseResults: [] },
  });
  const started = Date.now();
  await assert.rejects(
    () => scenario.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] },
      scenario.context,
    ),
    (error) => {
      assert.equal(error.code, 'PLATFORM_RUN_TIMEOUT');
      return true;
    },
  );
  assert.ok(Date.now() - started >= 900, 'timeout fired too early');
  assert.equal(scenario.context.recordedMeasurements.length, 0);
});

test('bridge: platform-side cancellation (run CANCELLING or experiment CANCELLING) rejects with RUN_CANCELLED', async (t) => {
  const runCancelled = await setupScenario(t, {
    callId: 'call-cancel-run',
    candidateTree: makeTree(),
    platformOptions: { runStatusSequence: ['RUNNING', 'CANCELLING'], caseResults: [] },
  });
  await assert.rejects(
    () => runCancelled.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: [...runCancelled.experiment.suites.train.benchmarkCaseIds] },
      runCancelled.context,
    ),
    (error) => {
      assert.equal(error.code, 'RUN_CANCELLED');
      assert.equal(error.message, 'Platform run cancelled');
      return true;
    },
  );
  assert.equal(runCancelled.context.recordedMeasurements.length, 0);

  const expCancelled = await setupScenario(t, {
    callId: 'call-cancel-exp',
    candidateTree: makeTree(),
    platformOptions: {
      experimentStatusSequence: ['RUNNING', 'CANCELLING'],
      runStatusSequence: ['RUNNING'],
      caseResults: [],
    },
  });
  await assert.rejects(
    () => expCancelled.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: [...expCancelled.experiment.suites.train.benchmarkCaseIds] },
      expCancelled.context,
    ),
    (error) => {
      assert.equal(error.code, 'RUN_CANCELLED');
      return true;
    },
  );
  assert.equal(expCancelled.context.recordedMeasurements.length, 0);
});

test('bridge: missing runner token rejects with RUNNER_TOKEN_MISSING before any HTTP request', async (t) => {
  const scenario = await setupScenario(t, {
    callId: 'call-no-token',
    candidateTree: makeTree(),
    platformOptions: { runStatusSequence: ['RUNNING', 'COMPLETED'], caseResults: [] },
  });
  clearExperimentRunnerToken(EXPERIMENT_ID);
  const previousEnv = process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
  delete process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
  t.after(() => {
    if (previousEnv === undefined) delete process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
    else process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = previousEnv;
  });
  await assert.rejects(
    () => scenario.operation.execute(
      { candidateRef: 'cand-candidate', taskIds: [...scenario.experiment.suites.train.benchmarkCaseIds] },
      scenario.context,
    ),
    (error) => {
      assert.equal(error.code, 'RUNNER_TOKEN_MISSING');
      assert.equal(error.message, 'RUNNER_TOKEN_MISSING');
      return true;
    },
  );
  assert.equal(scenario.platform.requests.length, 0);
  assert.equal(scenario.facts.dump().length, 0);
});
