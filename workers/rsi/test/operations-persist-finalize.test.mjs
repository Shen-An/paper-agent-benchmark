import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';

import { createRuntime } from '../.upstream/arsi-source/dist/src/index.js';
import { digest } from '../.upstream/arsi-source/dist/src/shared/json.js';
import { validate } from '../.upstream/arsi-source/dist/src/shared/schema.js';
import {
  persistRoundContract,
  experimentStatusContract,
  finalizeContract,
} from '../lib/custom-contracts.mjs';
import {
  persistRoundDefinition,
  experimentStatusDefinition,
} from '../operations/persist.mjs';
import { finalizeDefinition } from '../operations/finalize.mjs';
import { registerPaperOperations, paperOperationIds } from '../operations/index.mjs';
import {
  TEST_EXPERIMENT_ID,
  TEST_RUNNER_TOKEN,
  createMockContext,
  makeMeasurement,
  startMockPlatform,
} from './operations-helpers.mjs';

process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = TEST_RUNNER_TOKEN;

const baseConfig = () => ({
  platformBaseUrl: '',
  experimentId: TEST_EXPERIMENT_ID,
  regressionTolerance: 0,
  guardCaseIds: ['GUARD-1'],
});

function persistInput(overrides = {}) {
  return {
    roundNo: 1,
    parentCandidateRef: 'cand-parent',
    parentVersion: 'paper-agent@0.5.0-rsi1',
    parentMeasurementRef: 'meas-parent',
    candidateRef: 'cand-cand',
    roundCandidateVersion: 'cand-abcdef0123456789',
    outcomeKind: 'SELECTED',
    selectorDecisionRef: 'decision-1',
    selectorAccepted: true,
    targetOk: true,
    diffJson: '[{"path":"plugins/paper-instructions/prompts/paper-behavior.md","change":"modify"}]',
    candidateValidationRef: 'meas-cand',
    guardDetailCode: '',
    ...overrides,
  };
}

async function runPersist({ input, selectedRoundNo = 1 }) {
  const platform = await startMockPlatform(({ method, url, headers, body }) => {
    assert.equal(method, 'POST');
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    assert.equal(url, `/internal/v1/rsi/experiments/${TEST_EXPERIMENT_ID}/rounds/persist`);
    return { status: 200, json: { recorded: true, accepted: body.accepted, selectedRoundNo } };
  });
  try {
    const cfg = { ...baseConfig(), platformBaseUrl: platform.baseUrl };
    const artifacts = new Map([
      ['decision-1', {
        version: 1,
        comparable: true,
        coverageNotDecreased: true,
        zeroRegression: true,
        passRateImproved: true,
        candidateFeasible: true,
        accepted: input.selectorAccepted,
        reasonCode: input.selectorAccepted ? 'ACCEPTED' : 'REGRESSION_ON_PASSED_CASES',
        regressedCaseIds: [],
        guardViolations: [],
      }],
    ]);
    const facts = {
      calls: [
        { bindingId: 'proposer', status: 'succeeded', callId: 'call-r1', revisionRef: 'rev-r1' },
      ],
      'evolution-runs': [
        { status: 'activated', memoryRef: 'mem-ref-r1' },
      ],
    };
    const op = await persistRoundDefinition.create(cfg);
    const out = await op.execute(input, createMockContext({ artifacts, facts }));
    validate(persistRoundContract.output_schema, out, 'out');
    return { out, body: platform.requests[0].body };
  } finally {
    await platform.close();
  }
}

test('rsi.persist-round: SELECTED accepted=true', async () => {
  const { out, body } = await runPersist({ input: persistInput(), selectedRoundNo: 1 });
  assert.equal(body.status, 'COMPLETED');
  assert.equal(body.accepted, true);
  assert.equal(body.candidateVersion, 'cand-abcdef0123456789');
  const reason = JSON.parse(body.selectorReason);
  assert.equal(reason.accepted, body.accepted);
  assert.equal(reason.reasonCode, 'ACCEPTED');
  assert.equal(body.selectorReasonCode, 'ACCEPTED');
  assert.equal(JSON.parse(body.summary).proposeCallId, 'call-r1');
  assert.equal(out.recorded, true);
  assert.equal(out.accepted, true);
  assert.equal(out.selectedRoundNo, 1);
  assert.equal(out.nextIncumbentRef, 'cand-cand');
  assert.equal(out.nextMeasurementRef, 'meas-cand');
  assert.match(out.reflectionVersion, /^ref-[0-9a-f]{12}$/);
  assert.match(out.memoryVersion, /^mem-[0-9a-f]{12}$/);
});

test('rsi.persist-round: SELECTED accepted=false retains parent', async () => {
  const { out, body } = await runPersist({
    input: persistInput({ selectorAccepted: false }),
    selectedRoundNo: 0,
  });
  assert.equal(body.accepted, false);
  assert.equal(JSON.parse(body.selectorReason).accepted, body.accepted);
  assert.equal(body.selectorReasonCode, 'REGRESSION_ON_PASSED_CASES');
  assert.equal(out.accepted, false);
  assert.equal(out.selectedRoundNo, 0);
  assert.equal(out.nextIncumbentRef, 'cand-parent');
  assert.equal(out.nextMeasurementRef, 'meas-parent');
});

test('rsi.persist-round: NO_CHANGE uses parentVersion and empty diff', async () => {
  const { out, body } = await runPersist({
    input: persistInput({
      outcomeKind: 'NO_CHANGE',
      selectorAccepted: false,
      candidateRef: 'cand-parent',
      roundCandidateVersion: 'paper-agent@0.5.0-rsi1',
      diffJson: '[]',
      candidateValidationRef: '',
    }),
    selectedRoundNo: 0,
  });
  assert.equal(body.status, 'COMPLETED');
  assert.equal(body.accepted, false);
  assert.equal(body.candidateVersion, 'paper-agent@0.5.0-rsi1');
  assert.deepEqual(body.candidateDiff, []);
  const reason = JSON.parse(body.selectorReason);
  assert.equal(reason.accepted, body.accepted);
  assert.equal(reason.reasonCode, 'NO_EFFECTIVE_CHANGE');
  assert.equal(reason.executed, false);
  assert.equal(reason.comparable, false);
  assert.equal(body.selectorReasonCode, 'NO_EFFECTIVE_CHANGE');
  assert.equal(out.accepted, false);
  assert.equal(out.nextIncumbentRef, 'cand-parent');
  assert.equal(out.nextMeasurementRef, 'meas-parent');
});

test('rsi.persist-round: GUARD_REJECTED records rejected candidate version and guard detail', async () => {
  const { out, body } = await runPersist({
    input: persistInput({
      outcomeKind: 'GUARD_REJECTED',
      selectorAccepted: false,
      guardDetailCode: 'TARGET_PATH_NOT_ALLOWED',
      candidateValidationRef: '',
    }),
    selectedRoundNo: 0,
  });
  assert.equal(body.accepted, false);
  assert.equal(body.candidateVersion, 'cand-abcdef0123456789');
  assert.equal(body.selectorReasonCode, 'TARGET_VIOLATION');
  const reason = JSON.parse(body.selectorReason);
  assert.equal(reason.accepted, body.accepted);
  assert.equal(reason.guardReasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.equal(reason.executed, false);
  assert.equal(out.nextIncumbentRef, 'cand-parent');
  assert.equal(out.nextMeasurementRef, 'meas-parent');
});

test('rsi.experiment-status: posts targetStatus and returns executionStatus', async () => {
  const platform = await startMockPlatform(({ method, url, headers, body }) => {
    assert.equal(method, 'POST');
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    assert.equal(url, `/internal/v1/rsi/experiments/${TEST_EXPERIMENT_ID}/status`);
    assert.deepEqual(body, { targetStatus: 'INDEPENDENT_TESTING', reason: 'MAX_ROUNDS' });
    return { status: 200, json: { executionStatus: 'INDEPENDENT_TESTING' } };
  });
  try {
    const cfg = { ...baseConfig(), platformBaseUrl: platform.baseUrl };
    const op = await experimentStatusDefinition.create(cfg);
    const out = await op.execute(
      { targetStatus: 'INDEPENDENT_TESTING', reason: 'MAX_ROUNDS' },
      createMockContext(),
    );
    validate(experimentStatusContract.output_schema, out, 'out');
    assert.deepEqual(out, { ok: true, executionStatus: 'INDEPENDENT_TESTING' });
  } finally {
    await platform.close();
  }
});

async function runFinalize({ testDelta, testCompleted, executionStatus, adoptionStatus }) {
  const platform = await startMockPlatform(({ method, url, headers, body }) => {
    assert.equal(method, 'POST');
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    assert.equal(url, `/internal/v1/rsi/experiments/${TEST_EXPERIMENT_ID}/finalize`);
    return {
      status: 200,
      json: { executionStatus, adoptionStatus, testDelta, testCompleted },
    };
  });
  try {
    const cfg = { ...baseConfig(), platformBaseUrl: platform.baseUrl };
    const artifacts = new Map([
      ['profile-RUN-H0', { platformRunId: 'RUN-H0' }],
      ['profile-RUN-HT', { platformRunId: 'RUN-HT' }],
    ]);
    const measurements = new Map([
      ['meas-h0', makeMeasurement({ candidateRef: 'cand-parent', platformRunId: 'RUN-H0' })],
      ['meas-ht', makeMeasurement({ candidateRef: 'cand-cand', platformRunId: 'RUN-HT' })],
    ]);
    const op = await finalizeDefinition.create(cfg);
    const out = await op.execute(
      {
        incumbentCandidateRef: 'cand-cand',
        testH0MeasurementRef: 'meas-h0',
        testHtMeasurementRef: 'meas-ht',
        stopReason: 'MAX_ROUNDS',
      },
      createMockContext({ artifacts, measurements }),
    );
    validate(finalizeContract.output_schema, out, 'out');
    return { out, body: platform.requests[0].body };
  } finally {
    await platform.close();
  }
}

test('rsi.finalize: extracts both platform run IDs and maps complete result', async () => {
  const { out, body } = await runFinalize({
    executionStatus: 'COMPLETED',
    adoptionStatus: 'CANDIDATE_READY',
    testDelta: 25.0,
    testCompleted: true,
  });
  assert.deepEqual(body, {
    stopReason: 'MAX_ROUNDS',
    testH0RunId: 'RUN-H0',
    testHtRunId: 'RUN-HT',
  });
  assert.deepEqual(out, {
    finalized: true,
    executionStatus: 'COMPLETED',
    adoptionStatus: 'CANDIDATE_READY',
    testDelta: 25.0,
    testCompleted: true,
  });
});

test('rsi.finalize: null testDelta maps to 0 with testCompleted=false', async () => {
  const { out } = await runFinalize({
    executionStatus: 'COMPLETED_INCOMPLETE_TEST',
    adoptionStatus: 'NONE',
    testDelta: null,
    testCompleted: false,
  });
  assert.equal(out.testDelta, 0);
  assert.equal(out.testCompleted, false);
  assert.equal(out.executionStatus, 'COMPLETED_INCOMPLETE_TEST');
  assert.equal(out.adoptionStatus, 'NONE');
});

test('registerPaperOperations: registers all 6 operations with upstream selector digest', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'rsi-operations-reg-'));
  let runtime;
  try {
    runtime = await createRuntime({ rootDirectory: tmpDir, homeDirectory: false });
    const disposers = registerPaperOperations(runtime);
    assert.equal(disposers.length, 6);
    for (const id of paperOperationIds) {
      assert.ok(runtime.registry.get(id), `operation ${id} must be registered`);
    }
    const custom = runtime.registry.get('selector.paper-dec05');
    const builtin = runtime.registry.get('selector.metric');
    assert.ok(custom && builtin);
    assert.equal(digest(custom.contract), digest(builtin.contract));
  } finally {
    if (runtime) await runtime.dispose();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
