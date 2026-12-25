import test from 'node:test';
import assert from 'node:assert/strict';

import { validate } from '../.upstream/arsi-source/dist/src/shared/schema.js';
import {
  budgetGuardContract,
  targetGuardContract,
} from '../lib/custom-contracts.mjs';
import { computeBudgetOk, budgetGuardDefinition, targetGuardDefinition } from '../operations/guards.mjs';
import {
  TEST_EXPERIMENT_ID,
  TEST_RUNNER_TOKEN,
  createMockContext,
  makeFileTree,
  startMockPlatform,
} from './operations-helpers.mjs';

process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = TEST_RUNNER_TOKEN;

const baseConfig = () => ({
  platformBaseUrl: '',
  experimentId: TEST_EXPERIMENT_ID,
});

test('computeBudgetOk: case reserve boundary (41 vs 42)', () => {
  const budget = {
    caseExecutionLimit: 41,
    hardReserveTestCases: 8,
    trainCount: 6,
    valCount: 4,
    elapsedWallMs: 7200000,
  };
  const args = {
    budget,
    usedCaseExecutions: 24,
    baselineHealthy: true,
    elapsedMs: 1000,
    baselineDurationMs: 1000,
  };
  const fail = computeBudgetOk(args);
  assert.equal(fail.budgetOk, false);
  assert.equal(fail.reason, 'CASE_BUDGET_RESERVE');
  assert.equal(fail.usedCaseExecutions, 24);
  assert.equal(fail.neededThisRound, 10);
  assert.equal(fail.hardReserveCases, 8);
  assert.equal(fail.remainingCases, 17);

  const pass = computeBudgetOk({ ...args, budget: { ...budget, caseExecutionLimit: 42 } });
  assert.equal(pass.budgetOk, true);
  assert.equal(pass.reason, 'OK');
  assert.equal(pass.remainingCases, 18);
});

test('computeBudgetOk: wall clock reserve and baseline health priority', () => {
  const budget = {
    caseExecutionLimit: 100,
    hardReserveTestCases: 8,
    trainCount: 6,
    valCount: 4,
    elapsedWallMs: 7200000,
  };
  const wall = computeBudgetOk({
    budget,
    usedCaseExecutions: 10,
    baselineHealthy: true,
    elapsedMs: 7100000,
    baselineDurationMs: 100000,
  });
  assert.equal(wall.budgetOk, false);
  assert.equal(wall.reason, 'WALL_CLOCK_RESERVE');

  const unhealthy = computeBudgetOk({
    budget,
    usedCaseExecutions: 100,
    baselineHealthy: false,
    elapsedMs: 7100000,
    baselineDurationMs: 100000,
  });
  assert.equal(unhealthy.budgetOk, false);
  assert.equal(unhealthy.reason, 'BASELINE_VAL_INCOMPLETE');
});

async function runBudgetGuard({ bridgeFacts = {}, runView = null, experimentOverrides = {} }) {
  const platform = await startMockPlatform(({ method, url, headers }) => {
    assert.equal(method, 'GET');
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    if (url === `/internal/v1/rsi/experiments/${TEST_EXPERIMENT_ID}`) {
      return {
        status: 200,
        json: {
          budget: {
            caseExecutionLimit: 100,
            hardReserveTestCases: 8,
            trainCount: 6,
            valCount: 4,
            elapsedWallMs: 7200000,
          },
          usage: { usedCaseExecutions: 10 },
          runningSince: new Date().toISOString(),
          ...experimentOverrides,
        },
      };
    }
    if (runView && url === `/internal/v1/rsi/runs/${encodeURIComponent(runView.runId)}`) {
      return { status: 200, json: runView };
    }
    return { status: 404, json: { code: 'RUN_NOT_FOUND' } };
  });
  try {
    const cfg = { ...baseConfig(), platformBaseUrl: platform.baseUrl };
    const facts = { 'rsi-paper-bridge-state': { [TEST_EXPERIMENT_ID]: bridgeFacts } };
    const op = await budgetGuardDefinition.create(cfg);
    const out = await op.execute({}, createMockContext({ facts }));
    validate(budgetGuardContract.output_schema, out, 'out');
    return { out, requests: platform.requests };
  } finally {
    await platform.close();
  }
}

test('rsi.budget-guard: preflight without baselineValRunId passes', async () => {
  const { out, requests } = await runBudgetGuard({ bridgeFacts: {} });
  assert.equal(requests.length, 1);
  assert.equal(out.budgetOk, true);
  assert.equal(out.reason, 'OK');
  assert.equal(out.usedCaseExecutions, 10);
  assert.equal(out.neededThisRound, 10);
  assert.equal(out.hardReserveCases, 8);
  assert.equal(out.remainingCases, 90);
});

test('rsi.budget-guard: loop with healthy baselineVal passes and checks run', async () => {
  const { out, requests } = await runBudgetGuard({
    bridgeFacts: { baselineValRunId: 'RUN-BASE-VAL', baselineDurationMs: 120000 },
    runView: {
      runId: 'RUN-BASE-VAL',
      status: 'COMPLETED',
      outcomeCounts: { PASSED: 4, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 },
      decidableCount: 4,
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(out.budgetOk, true);
  assert.equal(out.reason, 'OK');
});

test('rsi.budget-guard: loop with unhealthy baselineVal stops with BASELINE_VAL_INCOMPLETE', async () => {
  const { out } = await runBudgetGuard({
    bridgeFacts: { baselineValRunId: 'RUN-BASE-VAL' },
    runView: {
      runId: 'RUN-BASE-VAL',
      status: 'COMPLETED',
      outcomeCounts: { PASSED: 2, FAILED: 0, PENDING_REVIEW: 2, INFRA_ERROR: 0, NOT_RUN: 0 },
      decidableCount: 2,
    },
  });
  assert.equal(out.budgetOk, false);
  assert.equal(out.reason, 'BASELINE_VAL_INCOMPLETE');
});

const PROMPT_PATH = 'plugins/paper-instructions/prompts/paper-behavior.md';
const SKILL_PATH = 'plugins/paper-instructions/skills/writing/SKILL.md';
const INDEX_PATH = 'index.js';

function baselineEntries() {
  return [
    { path: PROMPT_PATH, content: 'baseline behavior prompt\n' },
    { path: SKILL_PATH, content: 'baseline skill\n' },
    { path: INDEX_PATH, content: 'export const version = 1;\n' },
  ];
}

async function runTargetGuard({ candidateEntries, proposerStatus = 'created' }) {
  const initialTree = makeFileTree(baselineEntries());
  const candidateTree = makeFileTree(candidateEntries);
  const platform = await startMockPlatform(({ method, url, headers }) => {
    assert.equal(headers.authorization, `Bearer ${TEST_RUNNER_TOKEN}`);
    if (method === 'GET' && url === `/internal/v1/rsi/experiments/${TEST_EXPERIMENT_ID}`) {
      return {
        status: 200,
        json: {
          baseReleaseId: 'paper-agent@0.5.0-rsi1',
          targetScope: { prompt: true, skills: ['writing'] },
        },
      };
    }
    return { status: 404, json: { code: 'NOT_FOUND' } };
  });
  try {
    const cfg = { ...baseConfig(), platformBaseUrl: platform.baseUrl };
    const artifacts = new Map([
      ['tree-initial', initialTree],
      ['tree-parent', initialTree],
      ['tree-cand', candidateTree],
    ]);
    const candidates = new Map([
      ['cand-initial', { ref: 'cand-initial', artifactRef: 'tree-initial' }],
      ['cand-parent', { ref: 'cand-parent', artifactRef: 'tree-parent' }],
      ['cand-cand', { ref: 'cand-cand', artifactRef: 'tree-cand' }],
    ]);
    const context = createMockContext({
      artifacts,
      candidates,
      initialCandidateRef: 'cand-initial',
    });
    const op = await targetGuardDefinition.create(cfg);
    const out = await op.execute(
      {
        parentCandidateRef: 'cand-parent',
        candidateRef: 'cand-cand',
        proposerStatus,
        roundNo: 1,
      },
      context,
    );
    validate(targetGuardContract.output_schema, out, 'out');
    return out;
  } finally {
    await platform.close();
  }
}

test('rsi.target-guard: whitelisted prompt-only change is effective', async () => {
  const entries = baselineEntries();
  entries[0].content = 'improved behavior prompt\n';
  const out = await runTargetGuard({ candidateEntries: entries });
  assert.equal(out.targetOk, true);
  assert.equal(out.hasEffectiveChange, true);
  assert.equal(out.reasonCode, 'OK');
  assert.equal(out.guardDetailCode, '');
  assert.equal(out.candidateRef, 'cand-cand');
  assert.equal(out.parentVersion, 'paper-agent@0.5.0-rsi1');
  assert.match(out.candidateVersion, /^cand-[0-9a-f]{16}$/);
  assert.equal(out.rejectedCandidateVersion, '');
  assert.equal(out.skipOutcomeKind, 'NO_CHANGE');
  assert.equal(JSON.parse(out.diffJson).length, 1);
});

test('rsi.target-guard: no-change returns parent candidate and empty diff', async () => {
  const out = await runTargetGuard({
    candidateEntries: baselineEntries(),
    proposerStatus: 'no-change',
  });
  assert.equal(out.targetOk, true);
  assert.equal(out.hasEffectiveChange, false);
  assert.equal(out.reasonCode, 'NO_EFFECTIVE_CHANGE');
  assert.equal(out.candidateRef, 'cand-parent');
  assert.equal(out.candidateVersion, 'paper-agent@0.5.0-rsi1');
  assert.equal(out.parentVersion, 'paper-agent@0.5.0-rsi1');
  assert.equal(out.rejectedCandidateVersion, '');
  assert.equal(out.skipOutcomeKind, 'NO_CHANGE');
  assert.equal(out.diffJson, '[]');
});

test('rsi.target-guard: out-of-scope index.js change rejected', async () => {
  const entries = baselineEntries();
  entries[2].content = 'export const version = 2;\n';
  const out = await runTargetGuard({ candidateEntries: entries });
  assert.equal(out.targetOk, false);
  assert.equal(out.hasEffectiveChange, false);
  assert.equal(out.reasonCode, 'TARGET_VIOLATION');
  assert.equal(out.guardDetailCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.equal(out.candidateRef, 'cand-parent');
  assert.equal(out.parentVersion, 'paper-agent@0.5.0-rsi1');
  assert.equal(out.candidateVersion, out.rejectedCandidateVersion);
  assert.equal(out.skipOutcomeKind, 'GUARD_REJECTED');
  assert.equal(JSON.parse(out.diffJson)[0].path, INDEX_PATH);
});
