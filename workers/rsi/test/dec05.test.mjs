import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import {
  evaluateDec05,
  toSelectorOutput,
  synthesizeSkippedSelectorReason,
} from '../lib/dec05.mjs';

// 上游锁定契约与上游 Ajv schema 校验器（均为仓库内已存在的 dist 构建产物，零新增 npm 依赖）。
const contractModuleUrl = new URL(
  '../.upstream/arsi-source/dist/src/contracts/plugin-types/selector-metrics.js',
  import.meta.url,
);
const schemaModuleUrl = new URL(
  '../.upstream/arsi-source/dist/src/shared/schema.js',
  import.meta.url,
);
assert.ok(existsSync(contractModuleUrl), 'missing upstream dist module: ' + contractModuleUrl.pathname);
assert.ok(existsSync(schemaModuleUrl), 'missing upstream dist module: ' + schemaModuleUrl.pathname);

const { metricSelectorContract } = await import(contractModuleUrl.href);
const { validate: upstreamValidate } = await import(schemaModuleUrl.href);
const outputSchema = metricSelectorContract.output_schema;

const EXPECTED_DECISION_KEYS = [
  'version',
  'comparable',
  'coverageNotDecreased',
  'zeroRegression',
  'passRateImproved',
  'candidateFeasible',
  'accepted',
  'reasonCode',
  'executed',
  'regressionTolerance',
  'guardCaseIds',
  'parentRunId',
  'candidateRunId',
  'parent',
  'candidate',
  'regressedCaseIds',
  'guardViolations',
  'comparisonChecks',
  'selection',
].sort();

const FOUR_GUARD_KEYS = [
  'comparable',
  'coverageNotDecreased',
  'zeroRegression',
  'passRateImproved',
];

function row(benchmarkCaseId, verdict, caseKey) {
  return {
    benchmarkCaseId,
    caseKey: caseKey ?? benchmarkCaseId.split('@')[0],
    verdict,
  };
}

function deriveOutcomeCounts(cases) {
  const counts = {
    PASSED: 0,
    FAILED: 0,
    PENDING_REVIEW: 0,
    INFRA_ERROR: 0,
    NOT_RUN: 0,
  };
  for (const c of cases) {
    if (Object.hasOwn(counts, c.verdict)) counts[c.verdict] += 1;
  }
  return counts;
}

const DEFAULT_CASES = () => [
  row('C-2041@v1', 'PASSED'),
  row('C-2042@v1', 'PASSED'),
  row('C-2043@v1', 'FAILED'),
  row('C-2044@v1', 'FAILED'),
];

/**
 * 构造 R04 /comparison 视图形态的运行对象。
 * 默认从 cases 推导 outcomeCounts，不填 decidableCount/totalCount 以覆盖模块的回退统计路径；
 * 显式传入 decidableCount / totalCount / outcomeCounts（含 undefined）时尊重调用方。
 */
function makeRun(overrides = {}) {
  const { cases = DEFAULT_CASES(), runId = 'RUN-PARENT', outcomeCounts, ...rest } = overrides;
  const run = {
    runId,
    status: 'COMPLETED',
    runPurpose: 'RSI_VAL',
    benchmarkSuiteId: 'SUITE-VAL-1',
    comparisonScopeKey: 'scope-val-shared',
    corpusRev: 'corpus-rev-001',
    evaluatorVersion: 'eval-v1.2.3',
    modelDeploymentId: 'deploy-model-x',
    modelFingerprint: 'fp-abc-001',
    modelParametersHash: 'params-sha256-001',
    runtimeProfileDigest: 'rt-profile-sha256-001',
    evalImageDigest: 'eval-image-sha256-001',
    bundleDigest: 'bundle-H0',
    candidateVersion: 'H0',
    cases,
    ...rest,
  };
  if ('outcomeCounts' in overrides) {
    run.outcomeCounts = outcomeCounts;
  } else {
    run.outcomeCounts = deriveOutcomeCounts(cases);
  }
  return run;
}

function assertSummaryShape(s) {
  assert.deepEqual(Object.keys(s).sort(), [
    'passed',
    'failed',
    'decidable',
    'total',
    'passRate',
    'coverageRate',
  ].sort());
  for (const k of ['passed', 'failed', 'decidable', 'total']) {
    assert.ok(Number.isInteger(s[k]) && s[k] >= 0, k + ' must be non-negative integer');
  }
  assert.ok(s.passRate === null || typeof s.passRate === 'number');
  assert.ok(s.coverageRate === null || typeof s.coverageRate === 'number');
}

function assertDecisionShape(d) {
  assert.deepEqual(Object.keys(d).sort(), EXPECTED_DECISION_KEYS);
  assert.equal(d.version, 1);
  assert.equal(d.executed, true);
  assert.ok(Number.isInteger(d.regressionTolerance) && d.regressionTolerance >= 0);
  for (const k of [...FOUR_GUARD_KEYS, 'candidateFeasible', 'accepted']) {
    assert.equal(typeof d[k], 'boolean', k + ' must be boolean');
  }
  assert.equal(typeof d.reasonCode, 'string');
  assert.ok(Array.isArray(d.guardCaseIds));
  assert.ok(Array.isArray(d.regressedCaseIds));
  assert.ok(Array.isArray(d.guardViolations));
  assert.deepEqual(Object.keys(d.comparisonChecks).sort(), [
    'runCompleted',
    'suiteId',
    'corpusRev',
    'evaluatorVersion',
    'executionConditions',
    'decidableCaseSet',
  ].sort());
  for (const v of Object.values(d.comparisonChecks)) assert.equal(typeof v, 'boolean');
  assertSummaryShape(d.parent);
  assertSummaryShape(d.candidate);
  assert.deepEqual(Object.keys(d.selection).sort(), [
    'incumbentMeasurementRef',
    'candidateMeasurementRef',
    'parentCandidateRef',
    'candidateCandidateRef',
    'selectedCandidateRef',
  ].sort());
  assert.equal(d.comparable, Object.values(d.comparisonChecks).every(Boolean));
}

function assertSelectorOutputValid(out) {
  assert.equal(metricSelectorContract.id, 'contract.selector-metrics');
  assert.equal(outputSchema.additionalProperties, false);
  assert.equal(outputSchema.required.length, 10);
  assert.deepEqual(Object.keys(out).sort(), [...outputSchema.required].sort());
  // 显式 typeof 检查（与 output_schema.properties 一一对应）
  assert.equal(typeof out.accepted, 'boolean');
  assert.equal(typeof out.candidateFeasible, 'boolean');
  assert.equal(typeof out.selectedCandidateRef, 'string');
  assert.ok(out.selectedCandidateRef.length >= 1);
  assert.equal(typeof out.reason, 'string');
  assert.ok(out.reason.length >= 1);
  assert.equal(typeof out.decisionRef, 'string');
  assert.ok(out.decisionRef.length >= 1);
  assert.equal(typeof out.measurementRef, 'string');
  assert.ok(out.measurementRef.length >= 1);
  assert.equal(out.metric, 'valSuccessRate');
  assert.equal(typeof out.incumbentValue, 'number');
  assert.ok(Number.isFinite(out.incumbentValue));
  assert.ok(out.candidateValue === null || (typeof out.candidateValue === 'number' && Number.isFinite(out.candidateValue)));
  assert.equal(typeof out.selectedValue, 'number');
  assert.ok(Number.isFinite(out.selectedValue));
  // 上游自身 Ajv 校验器对 output_schema 校验（传克隆避免 useDefaults 产生副作用）
  upstreamValidate(outputSchema, structuredClone(out), 'metricSelectorContract.output');
}

function makeOptions(parentRun, candidateRun, extra = {}) {
  return {
    parentRun,
    candidateRun,
    incumbentMeasurementRef: 'meas-incumbent-001',
    candidateMeasurementRef: 'meas-candidate-001',
    parentCandidateRef: 'cand-parent-001',
    candidateCandidateRef: 'cand-candidate-001',
    valSuiteId: 'SUITE-VAL-1',
    ...extra,
  };
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

describe('UC-02 DEC-05 四项守卫与防分母投机（①–⑧）', () => {
  test('① 父 2/4、候选 3/4 且原 PASSED 保持、条件与集合一致 → ACCEPTED', () => {
    const parentRun = makeRun({ runId: 'RUN-P', bundleDigest: 'bundle-H0', candidateVersion: 'H0' });
    const candidateRun = makeRun({
      runId: 'RUN-C',
      bundleDigest: 'bundle-H1',
      candidateVersion: 'H1',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'FAILED'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assertDecisionShape(d);
    for (const k of [...FOUR_GUARD_KEYS, 'candidateFeasible', 'accepted']) assert.equal(d[k], true, k);
    assert.equal(d.reasonCode, 'ACCEPTED');
    assert.equal(d.parentRunId, 'RUN-P');
    assert.equal(d.candidateRunId, 'RUN-C');
    assert.deepEqual(d.parent, {
      passed: 2, failed: 2, decidable: 4, total: 4, passRate: 0.5, coverageRate: 1,
    });
    assert.deepEqual(d.candidate, {
      passed: 3, failed: 1, decidable: 4, total: 4, passRate: 0.75, coverageRate: 1,
    });
    assert.equal(d.selection.selectedCandidateRef, 'cand-candidate-001');
    assert.deepEqual(d.regressedCaseIds, []);
    assert.deepEqual(d.guardViolations, []);

    const out = toSelectorOutput(d, {
      decisionRef: 'sha256:decision-1',
      incumbentMeasurementRef: 'meas-incumbent-001',
      candidateMeasurementRef: 'meas-candidate-001',
    });
    assertSelectorOutputValid(out);
    assert.equal(out.accepted, true);
    assert.equal(out.selectedCandidateRef, 'cand-candidate-001');
    assert.equal(out.measurementRef, 'meas-candidate-001');
    assert.equal(out.incumbentValue, 0.5);
    assert.equal(out.candidateValue, 0.75);
    assert.equal(out.selectedValue, 0.75);
    assert.ok(out.reason.includes('ACCEPTED'));
  });

  test('② 原 PASSED 题 C-2042@v1 退化（通过率仍上升）→ REGRESSION_ON_PASSED_CASES', () => {
    const parentRun = makeRun({
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'FAILED'),
        row('C-2044@v1', 'FAILED'),
      ],
    });
    const candidateRun = makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'FAILED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'PASSED'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.equal(d.accepted, false);
    assert.equal(d.reasonCode, 'REGRESSION_ON_PASSED_CASES');
    assert.equal(d.zeroRegression, false);
    assert.equal(d.passRateImproved, true);
    assert.equal(d.comparable, true);
    assert.equal(d.coverageNotDecreased, true);
    assert.deepEqual(d.regressedCaseIds, ['C-2042@v1']);
    assert.equal(d.selection.selectedCandidateRef, 'cand-parent-001');

    const out = toSelectorOutput(d, { decisionRef: 'sha256:decision-2' });
    assertSelectorOutputValid(out);
    assert.equal(out.accepted, false);
    assert.equal(out.selectedValue, 0.5);
    assert.equal(out.candidateValue, 0.75);
    assert.equal(out.selectedCandidateRef, 'cand-parent-001');
  });

  test('② 补充：候选缺失父 PASSED 行也计入 regressedCaseIds 且被 decidableCaseSet 拦截', () => {
    const parentRun = makeRun();
    const candidateRun = makeRun({
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'PASSED'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.ok(d.regressedCaseIds.includes('C-2042@v1'));
    assert.equal(d.zeroRegression, false);
    assert.equal(d.comparisonChecks.decidableCaseSet, false);
    assert.equal(d.comparable, false);
    assert.equal(d.accepted, false);
    assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:dec-missing' }));
  });

  test('③ 候选通过率与父持平（0.75→0.75）→ PASS_RATE_NOT_IMPROVED', () => {
    const cases = [
      row('C-2041@v1', 'PASSED'),
      row('C-2042@v1', 'PASSED'),
      row('C-2043@v1', 'PASSED'),
      row('C-2044@v1', 'FAILED'),
    ];
    const d = evaluateDec05(makeOptions(makeRun({ cases }), makeRun({ cases: structuredClone(cases), runId: 'RUN-C' })));
    assert.equal(d.comparable, true);
    assert.equal(d.coverageNotDecreased, true);
    assert.equal(d.zeroRegression, true);
    assert.equal(d.passRateImproved, false);
    assert.equal(d.accepted, false);
    assert.equal(d.reasonCode, 'PASS_RATE_NOT_IMPROVED');
    assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:decision-3' }));
  });

  test('④ 覆盖率下降但通过率上升（0.75→0.5）→ coverageNotDecreased=false 不晋级', () => {
    const parentRun = makeRun({
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'FAILED'),
        row('C-2044@v1', 'INFRA_ERROR'),
      ],
    });
    const candidateRun = makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'INFRA_ERROR'),
        row('C-2044@v1', 'INFRA_ERROR'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.equal(parentRun.outcomeCounts.INFRA_ERROR, 1);
    assert.equal(d.parent.coverageRate, 0.75);
    assert.equal(d.candidate.coverageRate, 0.5);
    assert.equal(d.coverageNotDecreased, false);
    assert.equal(d.passRateImproved, true);
    assert.equal(d.accepted, false);
    // 可判定集合也从 3 题缩到 2 题 → decidableCaseSet=false 使 comparable=false 优先命中 NOT_COMPARABLE
    assert.equal(d.comparisonChecks.decidableCaseSet, false);
    assert.equal(d.comparable, false);
    assert.equal(d.reasonCode, 'NOT_COMPARABLE');
    assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:decision-4' }));
  });

  test('④ 补充：comparable=true 但 outcomeCounts 异常数增多导致覆盖率下降 → COVERAGE_DECREASED', () => {
    const cases = [
      row('C-2041@v1', 'PASSED'),
      row('C-2042@v1', 'PASSED'),
      row('C-2043@v1', 'PASSED'),
      row('C-2044@v1', 'INFRA_ERROR'),
    ];
    const parentRun = makeRun({
      cases,
      outcomeCounts: { PASSED: 3, FAILED: 0, INFRA_ERROR: 1, PENDING_REVIEW: 0, NOT_RUN: 0 },
    });
    const candidateRun = makeRun({
      runId: 'RUN-C',
      cases: structuredClone(cases),
      outcomeCounts: { PASSED: 3, FAILED: 0, INFRA_ERROR: 3, PENDING_REVIEW: 0, NOT_RUN: 0 },
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.equal(d.comparable, true);
    assert.equal(d.coverageNotDecreased, false);
    assert.equal(d.passRateImproved, false);
    assert.equal(d.accepted, false);
    assert.equal(d.reasonCode, 'COVERAGE_DECREASED');
  });

  test('⑤ FAILED→INFRA_ERROR 缩分母投机（覆盖率同为 0.75 且通过率上升）被 decidableCaseSet 堵死', () => {
    const parentRun = makeRun({
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'FAILED'),
        row('C-2044@v1', 'INFRA_ERROR'),
      ],
    });
    const candidateRun = makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'INFRA_ERROR'),
        row('C-2044@v1', 'PASSED'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.equal(d.parent.coverageRate, 0.75);
    assert.equal(d.candidate.coverageRate, 0.75);
    assert.ok(d.candidate.passRate > d.parent.passRate);
    assert.equal(d.coverageNotDecreased, true);
    assert.equal(d.passRateImproved, true);
    assert.equal(d.comparable, false);
    assert.equal(d.comparisonChecks.decidableCaseSet, false);
    assert.equal(d.accepted, false);
    assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:decision-5a' }));
  });

  test('⑤ 补充：分母 4→2（2/4=0.5 → 2/2=1.0）也被拦截', () => {
    const parentRun = makeRun();
    const candidateRun = makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'INFRA_ERROR'),
        row('C-2044@v1', 'INFRA_ERROR'),
      ],
    });
    const d = evaluateDec05(makeOptions(parentRun, candidateRun));
    assert.equal(d.candidate.passRate, 1);
    assert.equal(d.passRateImproved, true);
    assert.equal(d.coverageNotDecreased, false);
    assert.equal(d.comparisonChecks.decidableCaseSet, false);
    assert.equal(d.comparable, false);
    assert.equal(d.accepted, false);
  });

  test('⑥ 父 REVIEW_REQUIRED / 候选 REVIEW_REQUIRED / 候选 FAILED / PENDING_REVIEW / NOT_RUN', async (t) => {
    await t.test('父 status=REVIEW_REQUIRED 且含 PENDING_REVIEW：候选可行但不可比 → NOT_COMPARABLE', () => {
      const parentRun = makeRun({
        status: 'REVIEW_REQUIRED',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'PASSED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2044@v1', 'PENDING_REVIEW'),
        ],
      });
      const candidateRun = makeRun({ runId: 'RUN-C' });
      const d = evaluateDec05(makeOptions(parentRun, candidateRun));
      assert.equal(d.comparisonChecks.runCompleted, false);
      assert.equal(d.comparable, false);
      assert.equal(d.accepted, false);
      assert.equal(d.candidateFeasible, true);
      assert.equal(d.reasonCode, 'NOT_COMPARABLE');
      assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:dec-6-p' }));
    });

    await t.test('候选 status=REVIEW_REQUIRED：candidateFeasible=false → CANDIDATE_EVALUATION_FAILED', () => {
      const parentRun = makeRun();
      const candidateRun = makeRun({
        runId: 'RUN-C',
        status: 'REVIEW_REQUIRED',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'PASSED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2044@v1', 'PENDING_REVIEW'),
        ],
      });
      const d = evaluateDec05(makeOptions(parentRun, candidateRun));
      assert.equal(d.comparable, false);
      assert.equal(d.candidateFeasible, false);
      assert.equal(d.accepted, false);
      assert.equal(d.reasonCode, 'CANDIDATE_EVALUATION_FAILED');
    });

    await t.test('候选 status=FAILED → CANDIDATE_EVALUATION_FAILED', () => {
      const d = evaluateDec05(makeOptions(
        makeRun(),
        makeRun({ runId: 'RUN-C', status: 'FAILED' }),
      ));
      assert.equal(d.comparable, false);
      assert.equal(d.candidateFeasible, false);
      assert.equal(d.accepted, false);
      assert.equal(d.reasonCode, 'CANDIDATE_EVALUATION_FAILED');
      assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:dec-6-f' }));
    });

    await t.test('候选 status=COMPLETED 但含 PENDING_REVIEW 或 NOT_RUN → runCompleted=false 不晋级', () => {
      for (const verdict of ['PENDING_REVIEW', 'NOT_RUN']) {
        const candidateRun = makeRun({
          runId: 'RUN-C',
          cases: [
            row('C-2041@v1', 'PASSED'),
            row('C-2042@v1', 'PASSED'),
            row('C-2043@v1', 'PASSED'),
            row('C-2044@v1', verdict),
          ],
        });
        const d = evaluateDec05(makeOptions(makeRun(), candidateRun));
        assert.equal(d.comparisonChecks.runCompleted, false, verdict);
        assert.equal(d.comparable, false, verdict);
        assert.equal(d.accepted, false, verdict);
        assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:dec-' + verdict }));
      }
    });

    await t.test('candidateMeasurement.status=failed 或 candidateRun 缺失 → CANDIDATE_EVALUATION_FAILED', () => {
      const d1 = evaluateDec05(makeOptions(makeRun(), makeRun({ runId: 'RUN-C' }), {
        candidateMeasurement: { status: 'failed' },
      }));
      assert.equal(d1.candidateFeasible, false);
      assert.equal(d1.comparable, false);
      assert.equal(d1.reasonCode, 'CANDIDATE_EVALUATION_FAILED');

      const d2 = evaluateDec05(makeOptions(makeRun(), null));
      assert.equal(d2.candidateFeasible, false);
      assert.equal(d2.comparable, false);
      assert.equal(d2.reasonCode, 'CANDIDATE_EVALUATION_FAILED');
      assert.equal(d2.candidateRunId, '');
      assertSelectorOutputValid(toSelectorOutput(d2, { decisionRef: 'sha256:dec-null-run' }));
    });

    await t.test('decidable=0 边界：passRate=null，Selector 输出用 0 / null 满足契约', () => {
      const allInfra = () => [
        row('C-2041@v1', 'INFRA_ERROR'),
        row('C-2042@v1', 'INFRA_ERROR'),
        row('C-2043@v1', 'INFRA_ERROR'),
        row('C-2044@v1', 'INFRA_ERROR'),
      ];
      const dp = evaluateDec05(makeOptions(makeRun({ cases: allInfra() }), makeRun({ runId: 'RUN-C' })));
      assert.equal(dp.parent.decidable, 0);
      assert.equal(dp.parent.passRate, null);
      assert.equal(dp.comparable, false);
      assert.equal(dp.accepted, false);
      const outp = toSelectorOutput(dp, { decisionRef: 'sha256:dec-zero-p' });
      assertSelectorOutputValid(outp);
      assert.equal(outp.incumbentValue, 0);

      const dc = evaluateDec05(makeOptions(makeRun(), makeRun({ runId: 'RUN-C', cases: allInfra() })));
      assert.equal(dc.candidate.decidable, 0);
      assert.equal(dc.candidate.passRate, null);
      assert.equal(dc.candidateFeasible, false);
      assert.equal(dc.comparable, false);
      assert.equal(dc.reasonCode, 'CANDIDATE_EVALUATION_FAILED');
      const outc = toSelectorOutput(dc, { decisionRef: 'sha256:dec-zero-c' });
      assertSelectorOutputValid(outc);
      assert.equal(outc.candidateValue, null);
      assert.equal(outc.selectedValue, outc.incumbentValue);

      const emptyTotal = evaluateDec05(makeOptions(
        makeRun(),
        makeRun({ runId: 'RUN-C', cases: [], totalCount: 0 }),
      ));
      assert.equal(emptyTotal.candidate.total, 0);
      assert.equal(emptyTotal.candidate.coverageRate, null);
      assert.equal(emptyTotal.coverageNotDecreased, false);
    });
  });

  test('⑦ comparisonScopeKey 相同但 corpusRev / evalImageDigest / modelParametersHash 等不同仍 NOT_COMPARABLE', async (t) => {
    const casesOfCheck = [
      ['corpusRev', 'corpus-rev-002', 'corpusRev'],
      ['evalImageDigest', 'eval-image-sha256-999', 'executionConditions'],
      ['modelParametersHash', 'params-sha256-999', 'executionConditions'],
      ['modelFingerprint', 'fp-other-999', 'executionConditions'],
      ['modelDeploymentId', 'deploy-model-y', 'executionConditions'],
      ['runtimeProfileDigest', 'rt-profile-sha256-999', 'executionConditions'],
      ['evaluatorVersion', 'eval-v9.9.9', 'evaluatorVersion'],
      ['benchmarkSuiteId', 'SUITE-OTHER', 'suiteId'],
    ];
    for (const [field, badValue, checkKey] of casesOfCheck) {
      await t.test(field + ' 不同但 comparisonScopeKey 相同', () => {
        const parentRun = makeRun({ comparisonScopeKey: 'same-scope-key' });
        const candidateRun = makeRun({
          runId: 'RUN-C',
          comparisonScopeKey: 'same-scope-key',
          [field]: badValue,
        });
        assert.equal(parentRun.comparisonScopeKey, candidateRun.comparisonScopeKey);
        const d = evaluateDec05(makeOptions(parentRun, candidateRun));
        assert.equal(d.comparisonChecks[checkKey], false, checkKey + ' should be false');
        assert.equal(d.comparable, false);
        assert.equal(d.candidateFeasible, true);
        assert.equal(d.accepted, false);
        assert.equal(d.reasonCode, 'NOT_COMPARABLE');
        assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:dec-7-' + field }));
      });
    }

    await t.test('执行条件字段两边同时为 null/undefined/空串 也不能蒙混过关', () => {
      const keys = [
        'modelDeploymentId',
        'modelFingerprint',
        'modelParametersHash',
        'runtimeProfileDigest',
        'evalImageDigest',
      ];
      for (const key of keys) {
        for (const empty of [null, undefined, '']) {
          const d = evaluateDec05(makeOptions(
            makeRun({ [key]: empty }),
            makeRun({ runId: 'RUN-C', [key]: empty }),
          ));
          assert.equal(d.comparisonChecks.executionConditions, false, key + '=' + String(empty));
          assert.equal(d.comparable, false);
          assert.equal(d.accepted, false);
        }
      }
      for (const [field, checkKey] of [['corpusRev', 'corpusRev'], ['evaluatorVersion', 'evaluatorVersion']]) {
        for (const empty of [null, '']) {
          const d = evaluateDec05(makeOptions(
            makeRun({ [field]: empty }),
            makeRun({ runId: 'RUN-C', [field]: empty }),
          ));
          assert.equal(d.comparisonChecks[checkKey], false);
          assert.equal(d.comparable, false);
        }
      }
    });

    await t.test('suiteId 校验：valSuiteId 参数、空 suite、runPurpose', () => {
      assert.equal(
        evaluateDec05(makeOptions(makeRun(), makeRun({ runId: 'RUN-C' }), { valSuiteId: 'SUITE-WRONG' })).comparisonChecks.suiteId,
        false,
      );
      assert.equal(
        evaluateDec05(makeOptions(
          makeRun({ benchmarkSuiteId: '' }),
          makeRun({ runId: 'RUN-C', benchmarkSuiteId: '' }),
        )).comparisonChecks.suiteId,
        false,
      );
      assert.equal(
        evaluateDec05(makeOptions(makeRun({ runPurpose: 'RSI_TRAIN' }), makeRun({ runId: 'RUN-C' }))).comparisonChecks.suiteId,
        false,
      );
      assert.equal(
        evaluateDec05(makeOptions(makeRun(), makeRun({ runId: 'RUN-C', runPurpose: 'RSI_TEST' }))).comparisonChecks.suiteId,
        false,
      );
      // 输入对象不含 runPurpose 字段时不做该校验
      const pNoPurpose = makeRun();
      delete pNoPurpose.runPurpose;
      const cNoPurpose = makeRun({ runId: 'RUN-C' });
      delete cNoPurpose.runPurpose;
      assert.equal(
        evaluateDec05(makeOptions(pNoPurpose, cNoPurpose)).comparisonChecks.suiteId,
        true,
      );
    });

    await t.test('可判定集合与全集顺序无关；bundleDigest/candidateVersion 不参与相等比较', () => {
      const parentRun = makeRun();
      const candidateRun = makeRun({
        runId: 'RUN-C',
        cases: structuredClone(parentRun.cases).reverse(),
        bundleDigest: 'totally-different-bundle',
        candidateVersion: 'H99',
      });
      const d = evaluateDec05(makeOptions(parentRun, candidateRun));
      assert.equal(d.comparisonChecks.decidableCaseSet, true);
      assert.equal(d.comparable, true);
    });
  });

  test('⑧ 显式 regressionTolerance=1 容忍 1 题退化且通过率提升 → ACCEPTED，但守卫用例仍不可违反', async (t) => {
    const parentRun = makeRun();
    const oneRegressed = () => makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'FAILED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'PASSED'),
      ],
    });

    await t.test('默认 tolerance=0 拒绝，显式 tolerance=1 通过并如实记录', () => {
      const strictD = evaluateDec05(makeOptions(parentRun, oneRegressed()));
      assert.equal(strictD.zeroRegression, false);
      assert.equal(strictD.accepted, false);

      const tolD = evaluateDec05(makeOptions(parentRun, oneRegressed(), { regressionTolerance: 1 }));
      assert.equal(tolD.zeroRegression, true);
      assert.equal(tolD.regressionTolerance, 1);
      assert.deepEqual(tolD.regressedCaseIds, ['C-2042@v1']);
      assert.equal(tolD.passRateImproved, true);
      assert.equal(tolD.accepted, true);
      assert.equal(tolD.reasonCode, 'ACCEPTED');
      const out = toSelectorOutput(tolD, { decisionRef: 'sha256:decision-8' });
      assertSelectorOutputValid(out);
      assert.equal(out.accepted, true);
      assert.equal(out.selectedValue, 0.75);
    });

    await t.test('退化题数超过 tolerance=1 仍拒绝', () => {
      const p5 = makeRun({
        cases: [
          row('C1@v1', 'PASSED'),
          row('C2@v1', 'PASSED'),
          row('C3@v1', 'PASSED'),
          row('C4@v1', 'FAILED'),
          row('C5@v1', 'FAILED'),
        ],
      });
      const c5 = makeRun({
        runId: 'RUN-C',
        cases: [
          row('C1@v1', 'PASSED'),
          row('C2@v1', 'FAILED'),
          row('C3@v1', 'FAILED'),
          row('C4@v1', 'PASSED'),
          row('C5@v1', 'PASSED'),
        ],
      });
      const d = evaluateDec05(makeOptions(p5, c5, { regressionTolerance: 1 }));
      assert.deepEqual(d.regressedCaseIds, ['C2@v1', 'C3@v1']);
      assert.equal(d.zeroRegression, false);
      assert.equal(d.accepted, false);
      assert.equal(d.reasonCode, 'REGRESSION_ON_PASSED_CASES');
    });

    await t.test('guardCaseIds 匹配规则（@ 按 benchmarkCaseId，否则按 caseKey，缺失与多行严格判定）', () => {
      const cand = makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'FAILED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2044@v1', 'FAILED'),
        ],
      });
      const guardIds = ['G-MISSING', 'C-2044', 'C-2041@v1', 'C-2044'];
      const d = evaluateDec05(makeOptions(parentRun, cand, {
        regressionTolerance: 1,
        guardCaseIds: guardIds,
      }));
      assert.deepEqual(d.guardCaseIds, guardIds);
      assert.notEqual(d.guardCaseIds, guardIds);
      assert.deepEqual(d.guardViolations, ['C-2044', 'G-MISSING']);
      assert.equal(d.zeroRegression, false);
      assert.equal(d.accepted, false);
      assert.equal(d.reasonCode, 'REGRESSION_ON_PASSED_CASES');

      const ok = evaluateDec05(makeOptions(parentRun, oneRegressed(), {
        regressionTolerance: 1,
        guardCaseIds: ['C-2041@v1', 'C-2043'],
      }));
      assert.deepEqual(ok.guardViolations, []);
      assert.equal(ok.zeroRegression, true);
      assert.equal(ok.accepted, true);

      // 同 caseKey 多行：只要有一行非 PASSED 即违反（固定更严防漏规则）
      const multiMixed = makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED', 'dup-key'),
          row('C-2049@v2', 'FAILED', 'dup-key'),
        ],
      });
      const gm = evaluateDec05(makeOptions(parentRun, multiMixed, { guardCaseIds: ['dup-key'] }));
      assert.deepEqual(gm.guardViolations, ['dup-key']);

      const multiAllPass = makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED', 'dup-key'),
          row('C-2049@v2', 'PASSED', 'dup-key'),
        ],
      });
      const gmOk = evaluateDec05(makeOptions(parentRun, multiAllPass, { guardCaseIds: ['dup-key'] }));
      assert.deepEqual(gmOk.guardViolations, []);
    });

    await t.test('regressionTolerance 非负整数校验', () => {
      for (const bad of [-1, 1.5, NaN, Infinity, '1', null]) {
        if (bad === null) {
          assert.equal(evaluateDec05(makeOptions(parentRun, oneRegressed(), { regressionTolerance: bad })).regressionTolerance, 0);
        } else {
          assert.throws(
            () => evaluateDec05(makeOptions(parentRun, oneRegressed(), { regressionTolerance: bad })),
            /regressionTolerance/,
          );
        }
      }
      assert.throws(() => evaluateDec05({ guardCaseIds: 'not-array' }), /guardCaseIds/);
    });
  });
});

describe('reasonCode 优先级与整数交叉相乘精度', () => {
  test('reasonCode 严格优先级链（多个条件同时失败时稳定取最高优先级）', () => {
    // 1) CANDIDATE_EVALUATION_FAILED 压过其余全部失败项
    const r1 = evaluateDec05(makeOptions(
      makeRun({ corpusRev: 'rev-A' }),
      makeRun({
        runId: 'RUN-C',
        status: 'FAILED',
        corpusRev: 'rev-B',
        cases: [row('C-2041@v1', 'FAILED')],
        totalCount: 4,
        decidableCount: 1,
      }),
    ));
    assert.equal(r1.candidateFeasible, false);
    assert.equal(r1.comparable, false);
    assert.equal(r1.coverageNotDecreased, false);
    assert.equal(r1.zeroRegression, false);
    assert.equal(r1.passRateImproved, false);
    assert.equal(r1.reasonCode, 'CANDIDATE_EVALUATION_FAILED');

    // 2) NOT_COMPARABLE（candidateFeasible=true 但 !comparable）压过 COVERAGE/REGRESSION/PASS_RATE
    const r2 = evaluateDec05(makeOptions(
      makeRun({ corpusRev: 'rev-A' }),
      makeRun({
        runId: 'RUN-C',
        corpusRev: 'rev-B',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'FAILED'),
          row('C-2043@v1', 'INFRA_ERROR'),
          row('C-2044@v1', 'INFRA_ERROR'),
        ],
      }),
    ));
    assert.equal(r2.candidateFeasible, true);
    assert.equal(r2.comparable, false);
    assert.equal(r2.reasonCode, 'NOT_COMPARABLE');

    // 3) COVERAGE_DECREASED 压过 REGRESSION_ON_PASSED_CASES 与 PASS_RATE_NOT_IMPROVED
    const r3 = evaluateDec05(makeOptions(
      makeRun({
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'PASSED'),
          row('C-2043@v1', 'FAILED'),
          row('C-2044@v1', 'INFRA_ERROR'),
        ],
      }),
      makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'FAILED'),
          row('C-2043@v1', 'FAILED'),
          row('C-2044@v1', 'INFRA_ERROR'),
        ],
        outcomeCounts: { PASSED: 1, FAILED: 2, INFRA_ERROR: 4, PENDING_REVIEW: 0, NOT_RUN: 0 },
      }),
    ));
    assert.equal(r3.comparable, true);
    assert.equal(r3.coverageNotDecreased, false);
    assert.equal(r3.zeroRegression, false);
    assert.equal(r3.passRateImproved, false);
    assert.equal(r3.reasonCode, 'COVERAGE_DECREASED');

    // 4) REGRESSION_ON_PASSED_CASES（含守卫违规）压过 PASS_RATE_NOT_IMPROVED
    const r4 = evaluateDec05(makeOptions(
      makeRun({
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'PASSED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2044@v1', 'FAILED'),
        ],
      }),
      makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2042@v1', 'FAILED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2044@v1', 'FAILED'),
        ],
      }),
      { regressionTolerance: 5, guardCaseIds: ['C-2042'] },
    ));
    assert.equal(r4.comparable, true);
    assert.equal(r4.coverageNotDecreased, true);
    assert.ok(r4.regressedCaseIds.length <= 5);
    assert.deepEqual(r4.guardViolations, ['C-2042']);
    assert.equal(r4.zeroRegression, false);
    assert.equal(r4.passRateImproved, false);
    assert.equal(r4.reasonCode, 'REGRESSION_ON_PASSED_CASES');
  });

  test('getCounts 口径：outcomeCounts 优先并补 0、cases 回退、显式 totalCount/decidableCount 优先、非负整数清理', () => {
    const pPartial = makeRun({
      outcomeCounts: { PASSED: 2, FAILED: 1 },
      cases: [row('C1', 'PASSED'), row('C2', 'PASSED'), row('C3', 'FAILED')],
    });
    const cPartial = makeRun({
      runId: 'RUN-C',
      outcomeCounts: { PASSED: 3, FAILED: 0 },
      cases: [row('C1', 'PASSED'), row('C2', 'PASSED'), row('C3', 'PASSED')],
    });
    const d1 = evaluateDec05(makeOptions(pPartial, cPartial));
    assert.equal(d1.parent.total, 3);
    assert.equal(d1.parent.decidable, 3);
    assert.equal(d1.parent.coverageRate, 1);
    assert.equal(d1.comparisonChecks.runCompleted, true);
    assert.equal(d1.accepted, true);

    // 无 outcomeCounts（undefined）时从 cases 统计五态
    const pFromCases = makeRun({
      outcomeCounts: undefined,
      cases: [
        row('C1', 'PASSED'),
        row('C2', 'FAILED'),
        row('C3', 'INFRA_ERROR'),
        row('C4', 'PENDING_REVIEW'),
        row('C5', 'NOT_RUN'),
      ],
    });
    const d2 = evaluateDec05(makeOptions(pFromCases, makeRun({ runId: 'RUN-C' })));
    assert.equal(d2.parent.passed, 1);
    assert.equal(d2.parent.failed, 1);
    assert.equal(d2.parent.decidable, 2);
    assert.equal(d2.parent.total, 5);
    assert.equal(d2.parent.coverageRate, 2 / 5);
    assert.equal(d2.comparisonChecks.runCompleted, false);
    assert.equal(d2.accepted, false);

    // 显式 decidableCount / totalCount 优先，负数与非整数被清理为非负整数
    const pExplicit = makeRun({
      totalCount: 10,
      decidableCount: 4,
      outcomeCounts: { PASSED: 2.9, FAILED: -5, INFRA_ERROR: 'bad', NOT_RUN: '1' },
    });
    const d3 = evaluateDec05(makeOptions(pExplicit, makeRun({ runId: 'RUN-C' })));
    assert.equal(d3.parent.passed, 2);
    assert.equal(d3.parent.failed, 0);
    assert.equal(d3.parent.decidable, 4);
    assert.equal(d3.parent.total, 10);
    assert.equal(d3.parent.passRate, 2 / 4);
    assert.equal(d3.parent.coverageRate, 4 / 10);
  });

  test('通过率与覆盖率整数交叉相乘：严格大于不接受持平、覆盖率允许相等、无浮点误差', () => {
    const mkFractionRun = (passed, decidable, total, id) => makeRun({
      runId: id,
      outcomeCounts: {
        PASSED: passed,
        FAILED: Math.max(0, decidable - passed),
        PENDING_REVIEW: 0,
        INFRA_ERROR: Math.max(0, total - decidable),
        NOT_RUN: 0,
      },
      decidableCount: decidable,
      totalCount: total,
    });
    assert.equal(
      evaluateDec05(makeOptions(mkFractionRun(2, 3, 3, 'P'), mkFractionRun(4, 6, 6, 'C'))).passRateImproved,
      false,
    );
    assert.equal(
      evaluateDec05(makeOptions(mkFractionRun(1, 3, 3, 'P'), mkFractionRun(333333, 1000000, 1000000, 'C'))).passRateImproved,
      false,
    );
    assert.equal(
      evaluateDec05(makeOptions(mkFractionRun(1, 3, 3, 'P'), mkFractionRun(333334, 1000000, 1000000, 'C'))).passRateImproved,
      true,
    );
    assert.equal(
      evaluateDec05(makeOptions(mkFractionRun(2, 3, 4, 'P'), mkFractionRun(2, 6, 8, 'C'))).coverageNotDecreased,
      true,
    );
  });
});

describe('decision.selection 与 toSelectorOutput 上游契约校验', () => {
  test('selection 引用记录与 selectedCandidateRef 选择', () => {
    const acc = evaluateDec05(makeOptions(makeRun(), makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'PASSED'),
      ],
    }), {
      incumbentMeasurementRef: 'M-inc',
      candidateMeasurementRef: 'M-cand',
      parentCandidateRef: 'C-parent',
      candidateCandidateRef: 'C-cand',
    }));
    assert.deepEqual(acc.selection, {
      incumbentMeasurementRef: 'M-inc',
      candidateMeasurementRef: 'M-cand',
      parentCandidateRef: 'C-parent',
      candidateCandidateRef: 'C-cand',
      selectedCandidateRef: 'C-cand',
    });

    const rej = evaluateDec05(makeOptions(
      makeRun(),
      makeRun({ runId: 'RUN-C', status: 'FAILED' }),
      {
        incumbentMeasurementRef: 'M-inc',
        candidateMeasurementRef: 'M-cand',
        parentCandidateRef: 'C-parent',
        candidateCandidateRef: 'C-cand',
      },
    ));
    assert.equal(rej.selection.selectedCandidateRef, 'C-parent');
  });

  test('toSelectorOutput 空 refs / 部分 refs 兜底均产出严格 10 键且通过上游 output_schema', () => {
    const dAccepted = evaluateDec05(makeOptions(makeRun(), makeRun({
      runId: 'RUN-C',
      cases: [
        row('C-2041@v1', 'PASSED'),
        row('C-2042@v1', 'PASSED'),
        row('C-2043@v1', 'PASSED'),
        row('C-2044@v1', 'PASSED'),
      ],
    }), { parentCandidateRef: '', candidateCandidateRef: '' }));

    // 1) 完全不传 refs（第 2 参缺省）
    const outDefault = toSelectorOutput(dAccepted);
    assertSelectorOutputValid(outDefault);
    assert.equal(outDefault.selectedCandidateRef, dAccepted.parentRunId || 'parent');
    assert.equal(outDefault.measurementRef, 'meas-candidate-001');

    // 2) 仅传上游 MetricSelectorInput 风格的 measurementRef + decisionRef
    const outRefsOnly = toSelectorOutput(dAccepted, {
      decisionRef: 'sha256:only-decision',
      incumbentMeasurementRef: 'M-inc',
      candidateMeasurementRef: 'M-cand',
    });
    assertSelectorOutputValid(outRefsOnly);
    assert.equal(outRefsOnly.selectedCandidateRef, 'M-cand');
    assert.equal(outRefsOnly.measurementRef, 'M-cand');
    assert.equal(outRefsOnly.decisionRef, 'sha256:only-decision');

    // 3) decision.selection 中的非空值优先于 refs 参数
    const dWithSel = structuredClone(dAccepted);
    dWithSel.selection.selectedCandidateRef = 'cand-from-decision';
    const outPriority = toSelectorOutput(dWithSel, {
      decisionRef: 'sha256:p',
      selectedCandidateRef: 'cand-from-refs',
    });
    assert.equal(outPriority.selectedCandidateRef, 'cand-from-decision');

    // 4) 全部引用为空时兜底非空（parentRunId 或 'parent'）
    const bareDecision = { accepted: false, candidateFeasible: false, parent: { passRate: null }, candidate: { passRate: null } };
    const outBare = toSelectorOutput(bareDecision, {});
    assertSelectorOutputValid(outBare);
    assert.equal(outBare.selectedCandidateRef, 'parent');
    assert.equal(outBare.measurementRef, 'none');
    assert.equal(outBare.incumbentValue, 0);
    assert.equal(outBare.candidateValue, null);
    assert.equal(outBare.selectedValue, 0);

    // 5) measurementRef 兜底顺序：candidateMeasurementRef → incumbentMeasurementRef → 'none'
    assert.equal(
      toSelectorOutput(dAccepted, { incumbentMeasurementRef: 'M-inc-only' }).measurementRef,
      'meas-candidate-001',
    );
    const bareSelDecision = structuredClone(dAccepted);
    bareSelDecision.selection.candidateMeasurementRef = '';
    bareSelDecision.selection.incumbentMeasurementRef = '';
    assert.equal(toSelectorOutput(bareSelDecision, { incumbentMeasurementRef: 'M-inc-only' }).measurementRef, 'M-inc-only');
  });

  test('UC-02 全场景 decision 与 selector 输出均可序列化且 schema 合规', () => {
    const scenarios = [
      makeOptions(makeRun(), makeRun({ runId: 'RUN-C' })),
      makeOptions(makeRun(), makeRun({ runId: 'RUN-C', status: 'FAILED' })),
      makeOptions(makeRun(), makeRun({ runId: 'RUN-C', corpusRev: 'other' })),
      makeOptions(makeRun(), null),
      makeOptions(null, makeRun({ runId: 'RUN-C' })),
      makeOptions(null, null),
    ];
    for (const [i, opts] of scenarios.entries()) {
      const d = evaluateDec05(opts);
      assertDecisionShape(d);
      const json = JSON.parse(JSON.stringify(d));
      assert.deepEqual(json, d);
      assertSelectorOutputValid(toSelectorOutput(d, { decisionRef: 'sha256:all-' + i }));
    }
  });
});

describe('synthesizeSkippedSelectorReason（persistRound NO_CHANGE / GUARD_REJECTED 合成）', () => {
  test('NO_EFFECTIVE_CHANGE：四项判定键全 false、candidateFeasible=true、executed=false、无 guardReasonCode', () => {
    const note = 'No effective candidate change proposed; parent retained';
    const out = synthesizeSkippedSelectorReason({
      reasonCode: 'NO_EFFECTIVE_CHANGE',
      regressionTolerance: 1,
      guardCaseIds: ['G-1'],
      note,
    });
    assert.deepEqual(out, {
      version: 1,
      comparable: false,
      coverageNotDecreased: false,
      zeroRegression: false,
      passRateImproved: false,
      candidateFeasible: true,
      accepted: false,
      reasonCode: 'NO_EFFECTIVE_CHANGE',
      executed: false,
      regressionTolerance: 1,
      guardCaseIds: ['G-1'],
      regressedCaseIds: [],
      guardViolations: [],
      note,
    });
    assert.equal('guardReasonCode' in out, false);
  });

  test('TARGET_VIOLATION：四项全 false、candidateFeasible=false、带 guardReasonCode 细码', () => {
    const note = 'Candidate rejected by Target/diff guard before validation; parent retained';
    const out = synthesizeSkippedSelectorReason({
      reasonCode: 'TARGET_VIOLATION',
      regressionTolerance: 0,
      guardCaseIds: [],
      guardDetailCode: 'FORBIDDEN_PATH',
      note,
    });
    assert.deepEqual(out, {
      version: 1,
      comparable: false,
      coverageNotDecreased: false,
      zeroRegression: false,
      passRateImproved: false,
      candidateFeasible: false,
      accepted: false,
      reasonCode: 'TARGET_VIOLATION',
      executed: false,
      regressionTolerance: 0,
      guardCaseIds: [],
      regressedCaseIds: [],
      guardViolations: [],
      note,
      guardReasonCode: 'FORBIDDEN_PATH',
    });

    const def = synthesizeSkippedSelectorReason({ reasonCode: 'TARGET_VIOLATION', executed: true });
    assert.equal(def.guardReasonCode, '');
    assert.equal(def.executed, false);
    assert.equal(def.accepted, false);
    assert.equal(def.candidateFeasible, false);
    for (const k of FOUR_GUARD_KEYS) assert.equal(def[k], false);
  });
});

describe('纯函数与不可变性', () => {
  test('深冻结输入不抛错、结果可复现、不修改输入数组顺序与引用', () => {
    const input = deepFreeze({
      parentRun: makeRun(),
      candidateRun: makeRun({
        runId: 'RUN-C',
        cases: [
          row('C-2041@v1', 'PASSED'),
          row('C-2043@v1', 'PASSED'),
          row('C-2042@v1', 'PASSED'),
          row('C-2044@v1', 'FAILED'),
        ],
      }),
      guardCaseIds: ['C-2042', 'C-2041@v1'],
      regressionTolerance: 0,
      parentCandidateRef: 'P',
      candidateCandidateRef: 'C',
    });
    const beforeGuardIds = [...input.guardCaseIds];
    const beforeCaseOrder = input.candidateRun.cases.map((c) => c.benchmarkCaseId);

    const d1 = evaluateDec05(input);
    const d2 = evaluateDec05(input);
    assert.deepEqual(d1, d2);
    assert.notEqual(d1.guardCaseIds, input.guardCaseIds);
    assert.deepEqual(input.guardCaseIds, beforeGuardIds);
    assert.deepEqual(input.candidateRun.cases.map((c) => c.benchmarkCaseId), beforeCaseOrder);

    const o1 = toSelectorOutput(d1, deepFreeze({ decisionRef: 'sha256:frozen' }));
    const o2 = toSelectorOutput(d1, deepFreeze({ decisionRef: 'sha256:frozen' }));
    assert.deepEqual(o1, o2);
    assertSelectorOutputValid(o1);
  });
});
