/**
 * DEC-05 选择器纯判定逻辑（specs/011-rsi-multiround-independent-test §2.1 第 2 节 / FR-004）。
 *
 * 纯函数模块：不读文件、不发网络请求、不访问环境变量或时钟，不修改任何输入对象。
 * 通过率与覆盖率比较一律使用整数交叉相乘，避免浮点舍入误差与缩分母投机。
 */

const EXECUTION_CONDITION_KEYS = [
  'modelDeploymentId',
  'modelFingerprint',
  'modelParametersHash',
  'runtimeProfileDigest',
  'evalImageDigest',
];

function toNonNegInt(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return 0;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
}

function isNonEmpty(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.length > 0;
  return true;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function assertRegressionTolerance(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`regressionTolerance must be a non-negative integer, got ${String(value)}`);
  }
  return value;
}

/**
 * 统一计数口径：
 * - 优先读 outcomeCounts 的 PASSED / FAILED / PENDING_REVIEW / INFRA_ERROR / NOT_RUN（缺省键补 0）；
 *   outcomeCounts 不存在时由 run.cases 的 verdict 统计；
 * - total 优先 run.totalCount，否则五态之和；
 * - decidable 优先 run.decidableCount，否则 passed + failed；
 * - 所有计数保证为非负整数。
 */
function getCounts(run) {
  const r = run && typeof run === 'object' ? run : {};
  const oc = r.outcomeCounts;
  let passed = 0;
  let failed = 0;
  let pendingReview = 0;
  let infraError = 0;
  let notRun = 0;

  if (oc !== null && oc !== undefined && typeof oc === 'object') {
    passed = toNonNegInt(oc.PASSED);
    failed = toNonNegInt(oc.FAILED);
    pendingReview = toNonNegInt(oc.PENDING_REVIEW);
    infraError = toNonNegInt(oc.INFRA_ERROR);
    notRun = toNonNegInt(oc.NOT_RUN);
  } else {
    const cases = Array.isArray(r.cases) ? r.cases : [];
    for (const row of cases) {
      switch (row && row.verdict) {
        case 'PASSED':
          passed += 1;
          break;
        case 'FAILED':
          failed += 1;
          break;
        case 'PENDING_REVIEW':
          pendingReview += 1;
          break;
        case 'INFRA_ERROR':
          infraError += 1;
          break;
        case 'NOT_RUN':
          notRun += 1;
          break;
        default:
          break;
      }
    }
  }

  const sumFive = passed + failed + pendingReview + infraError + notRun;
  const total =
    r.totalCount !== null && r.totalCount !== undefined ? toNonNegInt(r.totalCount) : sumFive;
  const decidable =
    r.decidableCount !== null && r.decidableCount !== undefined
      ? toNonNegInt(r.decidableCount)
      : passed + failed;

  return { passed, failed, pendingReview, infraError, notRun, decidable, total };
}

function summarize(counts) {
  const { passed, failed, decidable, total } = counts;
  return {
    passed,
    failed,
    decidable,
    total,
    passRate: decidable > 0 ? passed / decidable : null,
    coverageRate: total > 0 ? decidable / total : null,
  };
}

function getCases(run) {
  return run && Array.isArray(run.cases) ? run.cases : [];
}

function sortedIds(rows) {
  return rows.map((row) => String(row && row.benchmarkCaseId)).sort();
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getCondition(run, key) {
  if (!run || typeof run !== 'object') return undefined;
  if (run[key] !== undefined) return run[key];
  const nested = run.executionConditions;
  return nested && typeof nested === 'object' ? nested[key] : undefined;
}

function isDecidable(row) {
  return Boolean(row) && (row.verdict === 'PASSED' || row.verdict === 'FAILED');
}

/**
 * 计算 DEC-05 完整 decision 对象（写入 selector_reason 的规范 JSON）。
 *
 * @param {object} options
 * @param {object|null} options.parentRun
 * @param {object|null} options.candidateRun
 * @param {number} [options.regressionTolerance=0] 非负整数
 * @param {string[]} [options.guardCaseIds=[]]
 * @param {object|null} [options.parentMeasurement]
 * @param {object|null} [options.candidateMeasurement]
 * @param {string} [options.valSuiteId]
 * @param {string} [options.incumbentMeasurementRef]
 * @param {string} [options.candidateMeasurementRef]
 * @param {string} [options.parentCandidateRef]
 * @param {string} [options.candidateCandidateRef]
 */
export function evaluateDec05(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const regressionTolerance = assertRegressionTolerance(opts.regressionTolerance ?? 0);
  if (
    opts.guardCaseIds !== undefined &&
    opts.guardCaseIds !== null &&
    !Array.isArray(opts.guardCaseIds)
  ) {
    throw new TypeError('guardCaseIds must be an array of strings');
  }
  const guardCaseIds = (opts.guardCaseIds ?? []).map((g) => String(g));

  const parentRun = opts.parentRun ?? null;
  const candidateRun = opts.candidateRun ?? null;
  const parentMeasurement = opts.parentMeasurement ?? null;
  const candidateMeasurement = opts.candidateMeasurement ?? null;
  const valSuiteId = opts.valSuiteId;

  const p = getCounts(parentRun);
  const c = getCounts(candidateRun);

  // 两边平台运行 COMPLETED、PENDING_REVIEW=0、NOT_RUN=0，且两边均有可判题（decidable > 0）；
  // 若传入 Measurement，则失败的 Measurement（status === 'failed'）不可作为有效评测。
  // candidateFeasible 的全部条件都是 runCompleted 的子集，因此 candidateFeasible=false 时必有
  // comparable=false，reasonCode 稳定落入 CANDIDATE_EVALUATION_FAILED。
  const runCompleted = Boolean(
    parentRun &&
      candidateRun &&
      parentRun.status === 'COMPLETED' &&
      candidateRun.status === 'COMPLETED' &&
      p.pendingReview === 0 &&
      c.pendingReview === 0 &&
      p.notRun === 0 &&
      c.notRun === 0 &&
      p.decidable > 0 &&
      c.decidable > 0 &&
      (candidateMeasurement == null || candidateMeasurement.status !== 'failed') &&
      (parentMeasurement == null || parentMeasurement.status !== 'failed'),
  );

  const suiteId = Boolean(
    isNonEmpty(parentRun?.benchmarkSuiteId) &&
      parentRun.benchmarkSuiteId === candidateRun?.benchmarkSuiteId &&
      (valSuiteId === undefined || valSuiteId === null || valSuiteId === ''
        ? true
        : parentRun.benchmarkSuiteId === valSuiteId &&
          candidateRun?.benchmarkSuiteId === valSuiteId) &&
      (parentRun?.runPurpose === undefined || parentRun.runPurpose === 'RSI_VAL') &&
      (candidateRun?.runPurpose === undefined || candidateRun.runPurpose === 'RSI_VAL'),
  );

  const corpusRev = Boolean(
    isNonEmpty(parentRun?.corpusRev) && parentRun.corpusRev === candidateRun?.corpusRev,
  );
  const evaluatorVersion = Boolean(
    isNonEmpty(parentRun?.evaluatorVersion) &&
      parentRun.evaluatorVersion === candidateRun?.evaluatorVersion,
  );

  // 五个执行条件字段必须全部非空且逐项相等；两边同时为 null/undefined/'' 也判 false。
  const executionConditions = EXECUTION_CONDITION_KEYS.every((key) => {
    const pv = getCondition(parentRun, key);
    const cv = getCondition(candidateRun, key);
    return isNonEmpty(pv) && isNonEmpty(cv) && pv === cv;
  });

  // benchmarkCaseId 全集相等（排序后逐个相等）且 PASSED/FAILED 可判定集合完全相等。
  const pCases = getCases(parentRun);
  const cCases = getCases(candidateRun);
  const decidableCaseSet =
    arraysEqual(sortedIds(pCases), sortedIds(cCases)) &&
    arraysEqual(sortedIds(pCases.filter(isDecidable)), sortedIds(cCases.filter(isDecidable)));

  const comparisonChecks = {
    runCompleted,
    suiteId,
    corpusRev,
    evaluatorVersion,
    executionConditions,
    decidableCaseSet,
  };
  const comparable =
    comparisonChecks.runCompleted &&
    comparisonChecks.suiteId &&
    comparisonChecks.corpusRev &&
    comparisonChecks.evaluatorVersion &&
    comparisonChecks.executionConditions &&
    comparisonChecks.decidableCaseSet;

  const coverageNotDecreased =
    p.total > 0 && c.total > 0 && c.decidable * p.total >= p.decidable * c.total;

  // regressedCaseIds：父 verdict === 'PASSED' 的 benchmarkCaseId 在候选中缺失或无 PASSED 行（排序去重）。
  const candById = new Map();
  for (const row of cCases) {
    if (!row) continue;
    if (!candById.has(row.benchmarkCaseId)) candById.set(row.benchmarkCaseId, []);
    candById.get(row.benchmarkCaseId).push(row);
  }
  const regressedSet = new Set();
  for (const row of pCases) {
    if (!row || row.verdict !== 'PASSED') continue;
    const matches = candById.get(row.benchmarkCaseId) || [];
    if (matches.length === 0 || matches.some((m) => m.verdict !== 'PASSED')) {
      regressedSet.add(String(row.benchmarkCaseId));
    }
  }
  const regressedCaseIds = [...regressedSet].sort();

  // guardViolations 固定规则（注释固化语义并在单测覆盖）：
  // - 配置项含 '@' 时按 benchmarkCaseId 精确匹配候选行，否则按 caseKey 匹配候选行；
  // - 找不到任何匹配行、或所有匹配行中存在任意一行 verdict !== 'PASSED' 即视为违反守卫
  //   （同 caseKey 多行时采用更严防漏口径：全部匹配行均为 PASSED 才算通过守卫）；
  // - 返回违反的原始 guardCaseIds 字符串列表（排序去重）。
  const guardViolationSet = new Set();
  for (const g of guardCaseIds) {
    const matches = g.includes('@')
      ? cCases.filter((r) => r && r.benchmarkCaseId === g)
      : cCases.filter((r) => r && r.caseKey === g);
    if (matches.length === 0 || matches.some((r) => r.verdict !== 'PASSED')) {
      guardViolationSet.add(g);
    }
  }
  const guardViolations = [...guardViolationSet].sort();

  const zeroRegression =
    regressedCaseIds.length <= regressionTolerance && guardViolations.length === 0;
  const passRateImproved =
    p.decidable > 0 && c.decidable > 0 && c.passed * p.decidable > p.passed * c.decidable;
  const candidateFeasible = Boolean(
    candidateRun &&
      candidateRun.status === 'COMPLETED' &&
      (candidateMeasurement == null || candidateMeasurement.status !== 'failed') &&
      c.decidable > 0,
  );
  const accepted =
    comparable && coverageNotDecreased && zeroRegression && passRateImproved;

  let reasonCode;
  if (accepted) reasonCode = 'ACCEPTED';
  else if (!comparable) {
    reasonCode = candidateFeasible ? 'NOT_COMPARABLE' : 'CANDIDATE_EVALUATION_FAILED';
  } else if (!coverageNotDecreased) reasonCode = 'COVERAGE_DECREASED';
  else if (!zeroRegression) reasonCode = 'REGRESSION_ON_PASSED_CASES';
  else reasonCode = 'PASS_RATE_NOT_IMPROVED';

  const parentCandidateRef = opts.parentCandidateRef || '';
  const candidateCandidateRef = opts.candidateCandidateRef || '';

  return {
    version: 1,
    comparable,
    coverageNotDecreased,
    zeroRegression,
    passRateImproved,
    candidateFeasible,
    accepted,
    reasonCode,
    executed: true,
    regressionTolerance,
    guardCaseIds,
    parentRunId: parentRun?.runId || '',
    candidateRunId: candidateRun?.runId || '',
    parent: summarize(p),
    candidate: summarize(c),
    regressedCaseIds,
    guardViolations,
    comparisonChecks,
    selection: {
      incumbentMeasurementRef: opts.incumbentMeasurementRef || '',
      candidateMeasurementRef: opts.candidateMeasurementRef || '',
      parentCandidateRef,
      candidateCandidateRef,
      selectedCandidateRef: accepted ? candidateCandidateRef : parentCandidateRef,
    },
  };
}

/**
 * 将 decision 转换为严格符合上游 metricSelectorContract.output_schema 的 10 键对象。
 *
 * @param {object} decision evaluateDec05 的输出
 * @param {object} [refs]
 * @param {string} [refs.decisionRef] 插件 context.artifacts.putJson(decision) 返回的引用（非空字符串）
 */
export function toSelectorOutput(decision, refs = {}) {
  const d = decision && typeof decision === 'object' ? decision : {};
  const r = refs && typeof refs === 'object' ? refs : {};
  const sel = d.selection && typeof d.selection === 'object' ? d.selection : {};
  const accepted = d.accepted === true;

  const selectedCandidateRef =
    [
      sel.selectedCandidateRef,
      r.selectedCandidateRef,
      accepted ? r.candidateCandidateRef : r.parentCandidateRef,
      accepted ? r.candidateMeasurementRef : r.incumbentMeasurementRef,
      d.parentRunId,
    ].find(isNonEmptyString) || 'parent';

  const measurementRef =
    [
      r.candidateMeasurementRef,
      sel.candidateMeasurementRef,
      r.incumbentMeasurementRef,
      sel.incumbentMeasurementRef,
    ].find(isNonEmptyString) || 'none';

  // 插件正常调用一定传 putJson 后的非空 decisionRef；缺省时用非空占位保证满足 schema minLength:1。
  const decisionRef = isNonEmptyString(r.decisionRef) ? r.decisionRef : 'decision:unpersisted';

  const incumbentValue =
    typeof d.parent?.passRate === 'number' && Number.isFinite(d.parent.passRate)
      ? d.parent.passRate
      : 0;
  const candidateValue =
    typeof d.candidate?.passRate === 'number' && Number.isFinite(d.candidate.passRate)
      ? d.candidate.passRate
      : null;
  const selectedValue = accepted && candidateValue !== null ? candidateValue : incumbentValue;

  const reasonCode = isNonEmptyString(d.reasonCode) ? d.reasonCode : 'UNKNOWN';
  const regressedText =
    Array.isArray(d.regressedCaseIds) && d.regressedCaseIds.length > 0
      ? d.regressedCaseIds.join(',')
      : '-';
  const guardText =
    Array.isArray(d.guardViolations) && d.guardViolations.length > 0
      ? d.guardViolations.join(',')
      : '-';
  const reason = accepted
    ? `${reasonCode}: passRate ${String(incumbentValue)} -> ${String(candidateValue)}, 0 regressions`
    : `${reasonCode}: passRate ${String(incumbentValue)} -> ${String(candidateValue)}, regressed=${regressedText}, guardViolations=${guardText}`;

  return {
    accepted,
    candidateFeasible: d.candidateFeasible === true,
    selectedCandidateRef,
    reason,
    decisionRef,
    measurementRef,
    metric: 'valSuccessRate',
    incumbentValue,
    candidateValue,
    selectedValue,
  };
}

/**
 * persistRound 在未跑验证的 NO_CHANGE / GUARD_REJECTED 轮次合成规范 selectorReason。
 * 四项判定键固定全部 false（未经四项通过证明），accepted=false、executed=false。
 */
export function synthesizeSkippedSelectorReason({
  reasonCode,
  executed = false,
  regressionTolerance = 0,
  guardCaseIds = [],
  guardDetailCode = undefined,
  note = '',
} = {}) {
  // 跳过的轮次从未执行验证评测，executed 固定 false（参数仅为签名兼容保留）。
  void executed;
  const tol = assertRegressionTolerance(regressionTolerance ?? 0);
  if (guardCaseIds !== undefined && guardCaseIds !== null && !Array.isArray(guardCaseIds)) {
    throw new TypeError('guardCaseIds must be an array of strings');
  }
  const guards = (guardCaseIds ?? []).map((g) => String(g));

  const result = {
    version: 1,
    comparable: false,
    coverageNotDecreased: false,
    zeroRegression: false,
    passRateImproved: false,
    candidateFeasible: reasonCode === 'NO_EFFECTIVE_CHANGE',
    accepted: false,
    reasonCode,
    executed: false,
    regressionTolerance: tol,
    guardCaseIds: guards,
    regressedCaseIds: [],
    guardViolations: [],
    note: note ?? '',
  };
  if (reasonCode === 'TARGET_VIOLATION') {
    result.guardReasonCode = guardDetailCode || '';
  }
  return result;
}
