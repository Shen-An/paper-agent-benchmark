import test from 'node:test';
import assert from 'node:assert/strict';

import { metricSelectorContract } from '../.upstream/arsi-source/dist/src/index.js';
import { validate } from '../.upstream/arsi-source/dist/src/shared/schema.js';
import { paperSelectorDefinition } from '../operations/selector.mjs';
import {
  TEST_EXPERIMENT_ID,
  TEST_RUNNER_TOKEN,
  createMockContext,
  makeComparisonView,
  makeMeasurement,
  startMockPlatform,
} from './operations-helpers.mjs';

process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = TEST_RUNNER_TOKEN;

const config = () => ({
  platformBaseUrl: '',
  experimentId: TEST_EXPERIMENT_ID,
  regressionTolerance: 0,
  guardCaseIds: [],
});

async function runSelector({ parentRun, candidateRun, parentStatus, candidateStatus }) {
  const platform = await startMockPlatform(({ method, url, headers }) => {
    assert.equal(method, 'GET');
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    assert.equal(headers.accept, 'application/json');
    if (url.endsWith('/RUN-PARENT/comparison')) return { status: 200, json: parentRun };
    if (url.endsWith('/RUN-CAND/comparison')) return { status: 200, json: candidateRun };
    return { status: 404, json: { code: 'RUN_NOT_FOUND' } };
  });
  try {
    const cfg = config();
    cfg.platformBaseUrl = platform.baseUrl;
    const artifacts = new Map([
      ['profile-RUN-PARENT', { platformRunId: 'RUN-PARENT' }],
      ['profile-RUN-CAND', { platformRunId: 'RUN-CAND' }],
    ]);
    const measurements = new Map([
      ['meas-parent', makeMeasurement({ ref: 'meas-parent', candidateRef: 'cand-parent', platformRunId: 'RUN-PARENT', status: parentStatus })],
      ['meas-cand', makeMeasurement({ ref: 'meas-cand', candidateRef: 'cand-cand', platformRunId: 'RUN-CAND', status: candidateStatus })],
    ]);
    const context = createMockContext({ artifacts, measurements });
    const op = await paperSelectorDefinition.create(cfg);
    const out = await op.execute(
      { incumbentMeasurementRef: 'meas-parent', candidateMeasurementRef: 'meas-cand' },
      context,
    );
    validate(metricSelectorContract.output_schema, out, 'out');
    assert.ok(artifacts.has(out.decisionRef));
    const decision = artifacts.get(out.decisionRef);
    for (const key of ['comparable', 'coverageNotDecreased', 'zeroRegression', 'passRateImproved']) {
      assert.equal(typeof decision[key], 'boolean', `decision.${key} must be boolean`);
    }
    assert.equal(typeof decision.reasonCode, 'string');
    assert.equal(decision.reasonCode, out.reason.split(':')[0]);
    return { out, decision, requests: platform.requests };
  } finally {
    await platform.close();
  }
}

test('selector.paper-dec05: normal promotion (ACCEPTED)', async () => {
  const parentRun = makeComparisonView({
    runId: 'RUN-PARENT',
    outcomeCounts: { PASSED: 3, FAILED: 1, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 },
    decidableCount: 4,
    cases: [
      { benchmarkCaseId: 'C-1', caseKey: 'C-1@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-2', caseKey: 'C-2@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-3', caseKey: 'C-3@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-4', caseKey: 'C-4@v1', verdict: 'FAILED' },
    ],
  });
  const candidateRun = makeComparisonView({
    runId: 'RUN-CAND',
    outcomeCounts: { PASSED: 4, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 },
    decidableCount: 4,
    cases: [
      { benchmarkCaseId: 'C-1', caseKey: 'C-1@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-2', caseKey: 'C-2@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-3', caseKey: 'C-3@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-4', caseKey: 'C-4@v1', verdict: 'PASSED' },
    ],
  });

  const { out, decision, requests } = await runSelector({ parentRun, candidateRun });
  assert.equal(requests.length, 2);
  assert.equal(out.accepted, true);
  assert.equal(out.candidateFeasible, true);
  assert.equal(out.selectedCandidateRef, 'cand-cand');
  assert.equal(out.incumbentValue, 0.75);
  assert.equal(out.candidateValue, 1);
  assert.equal(out.selectedValue, 1);
  assert.equal(out.metric, 'valSuccessRate');
  assert.equal(out.measurementRef, 'meas-cand');
  assert.equal(decision.reasonCode, 'ACCEPTED');
  assert.deepEqual(decision.regressedCaseIds, []);
  assert.deepEqual(decision.guardViolations, []);
  assert.equal(decision.comparable, true);
  assert.equal(decision.coverageNotDecreased, true);
  assert.equal(decision.zeroRegression, true);
  assert.equal(decision.passRateImproved, true);
});

test('selector.paper-dec05: R2 regression on previously passed case', async () => {
  const parentRun = makeComparisonView({
    runId: 'RUN-PARENT',
    outcomeCounts: { PASSED: 2, FAILED: 2, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 },
    decidableCount: 4,
    cases: [
      { benchmarkCaseId: 'C-1', caseKey: 'C-1@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-2', caseKey: 'C-2@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-3', caseKey: 'C-3@v1', verdict: 'FAILED' },
      { benchmarkCaseId: 'C-4', caseKey: 'C-4@v1', verdict: 'FAILED' },
    ],
  });
  const candidateRun = makeComparisonView({
    runId: 'RUN-CAND',
    outcomeCounts: { PASSED: 3, FAILED: 1, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 },
    decidableCount: 4,
    cases: [
      { benchmarkCaseId: 'C-1', caseKey: 'C-1@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-2', caseKey: 'C-2@v1', verdict: 'FAILED' },
      { benchmarkCaseId: 'C-3', caseKey: 'C-3@v1', verdict: 'PASSED' },
      { benchmarkCaseId: 'C-4', caseKey: 'C-4@v1', verdict: 'PASSED' },
    ],
  });

  const { out, decision } = await runSelector({ parentRun, candidateRun });
  assert.equal(out.accepted, false);
  assert.equal(out.selectedCandidateRef, 'cand-parent');
  assert.equal(out.selectedValue, 0.5);
  assert.equal(decision.reasonCode, 'REGRESSION_ON_PASSED_CASES');
  assert.deepEqual(decision.regressedCaseIds, ['C-2']);
  assert.equal(decision.passRateImproved, true);
  assert.equal(decision.zeroRegression, false);
});

test('selector.paper-dec05: same comparisonScopeKey but divergent execution conditions rejected', async () => {
  const parentRun = makeComparisonView({
    runId: 'RUN-PARENT',
    comparisonScopeKey: 'scope-frozen-123',
  });
  const candidateRun = makeComparisonView({
    runId: 'RUN-CAND',
    comparisonScopeKey: 'scope-frozen-123',
    modelFingerprint: 'fp-divergent-999',
  });

  const { out, decision } = await runSelector({ parentRun, candidateRun });
  assert.equal(out.accepted, false);
  assert.equal(out.candidateFeasible, true);
  assert.equal(decision.reasonCode, 'NOT_COMPARABLE');
  assert.equal(decision.comparable, false);
  assert.equal(decision.comparisonChecks.executionConditions, false);
});

test('selector.paper-dec05: missing candidate platformRunId yields CANDIDATE_EVALUATION_FAILED', async () => {
  const parentRun = makeComparisonView({ runId: 'RUN-PARENT' });
  const platform = await startMockPlatform(() => ({ status: 200, json: parentRun }));
  try {
    const cfg = config();
    cfg.platformBaseUrl = platform.baseUrl;
    const artifacts = new Map([['profile-RUN-PARENT', { platformRunId: 'RUN-PARENT' }]]);
    const measurements = new Map([
      ['meas-parent', makeMeasurement({ candidateRef: 'cand-parent', platformRunId: 'RUN-PARENT' })],
      ['meas-cand', makeMeasurement({ candidateRef: 'cand-cand', platformRunId: null })],
    ]);
    const op = await paperSelectorDefinition.create(cfg);
    const out = await op.execute(
      { incumbentMeasurementRef: 'meas-parent', candidateMeasurementRef: 'meas-cand' },
      createMockContext({ artifacts, measurements }),
    );
    validate(metricSelectorContract.output_schema, out, 'out');
    const decision = artifacts.get(out.decisionRef);
    assert.equal(decision.reasonCode, 'CANDIDATE_EVALUATION_FAILED');
    assert.equal(out.accepted, false);
    assert.equal(out.candidateFeasible, false);
  } finally {
    await platform.close();
  }
});
