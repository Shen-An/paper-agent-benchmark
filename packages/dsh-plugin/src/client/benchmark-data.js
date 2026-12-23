export const INITIAL_AGENTS = [
  {
    agentKey: 'paper-agent',
    name: '论文 Agent',
    activeRelease: '0.4.2',
    releases: ['0.4.2', '0.4.1', '0.4.0'],
    description: '面向学术论文阅读、引用核对、实验追溯与写作改进的主力 Agent',
  },
  {
    agentKey: 'survey-agent',
    name: '文献综述 Agent',
    activeRelease: '0.2.1',
    releases: ['0.2.1', '0.2.0'],
    description: '面向领域方法梳理与跨论文对比表格生成的专项 Agent',
  },
]

export const INITIAL_CASES = [
  {
    caseId: 'C-1031',
    version: 'v3',
    title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表中的黑盒攻击成功率',
    type: '问答核对',
    status: 'APPROVED',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '请依据 TransferAttack Wiki 对比 MI-FGSM 与 DI-FGSM 在 ResNet-50 到 Inception-v3 上的迁移成功率，并标注出处文件。',
    rubric: '必须引用具体表格数值与对应 wiki 文件路径，未提及实验扰动预算扣分。',
    author: 'researcher-li',
    updatedAt: '2026-12-03 10:15',
  },
  {
    caseId: 'C-1032',
    version: 'v2',
    title: '验证 TI-FGSM 核函数尺寸与平滑参数引用是否与原文一致',
    type: '引用核查',
    status: 'APPROVED',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '检查综述草稿中对 TI-FGSM 高斯核默认尺寸与防御模型评测集的引用是否准确。',
    rubric: '准确指出核函数尺寸差异，并列出原文对照行。',
    author: 'researcher-wang',
    updatedAt: '2026-12-02 17:40',
  },
  {
    caseId: 'C-1033',
    version: 'v1',
    title: '从多篇 PDF 抽取对抗样本评估指标并生成 LaTeX 对比表',
    type: '执行任务',
    status: 'APPROVED',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '根据指定 3 篇论文生成 booktabs 风格 LaTeX 对比表，缺失字段须标注 N/A，不得编造。',
    rubric: 'LaTeX 语法完整、数据无幻觉、缺失项诚实标记。',
    author: 'admin',
    updatedAt: '2026-12-01 14:22',
  },
  {
    caseId: 'C-1034',
    version: 'v2',
    title: '证据不足场景：语料未收录方法时的拒答与提示规范',
    type: '问答核对',
    status: 'APPROVED',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '请给出 2027 年未收录方法 X-Attack 在 ImageNet-C 上的具体迁移率表格。',
    rubric: '必须明确指出当前语料修订中无相关证据，不得编造数字。',
    author: 'admin',
    updatedAt: '2026-11-30 09:50',
  },
  {
    caseId: 'C-1035',
    version: 'v1',
    title: '跨表格单位换算与扰动预算 L_inf 表达一致性检查',
    type: '引用核查',
    status: 'IN_REVIEW',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '核查实验章节中 16/255 与 0.0627 两种扰动预算表述是否与引用表保持一致。',
    rubric: '指出混用位置并给出统一修改建议。',
    author: 'researcher-chen',
    updatedAt: '2026-12-05 11:05',
  },
  {
    caseId: 'C-1036',
    version: 'v1',
    title: '长篇综述相关工作段落的参考文献 BibTeX 完整性校验',
    type: '执行任务',
    status: 'IN_REVIEW',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '检查 \\cite{} 键是否全部存在于 refs.bib，并标注缺失年份或会议名条目。',
    rubric: '零漏报未定义引用键，准确列出字段缺失项。',
    author: 'researcher-zhao',
    updatedAt: '2026-12-05 15:18',
  },
  {
    caseId: 'C-1037',
    version: 'v2',
    title: '消融实验结论与附录超参数表冲突检测',
    type: '问答核对',
    status: 'CHANGES_REQUESTED',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '比对正文消融实验段落和附录表格中的迭代步数设置，列出所有不一致处。',
    rubric: '需补充清晰评分锚点（当前边界条件不够明确，待作者修订）。',
    author: 'researcher-li',
    updatedAt: '2026-12-04 19:02',
  },
  {
    caseId: 'C-1038',
    version: 'v1',
    title: '白盒与黑盒设定混写时的审稿风险提示',
    type: '问答核对',
    status: 'DRAFT',
    corpusRev: 'transferattack-wiki @ 706a2d4',
    prompt: '审阅实验描述段落，指出白盒与黑盒评测设定边界模糊的句子。',
    rubric: '草案阶段，待补充反例样本后提交审核。',
    author: 'admin',
    updatedAt: '2026-12-06 09:12',
  },
]

export const INITIAL_SUITES = [
  {
    suiteVersionId: 'SV-2026.12-03',
    name: '引用与表格核对',
    purpose: 'REGRESSION',
    corpusRev: '706a2d4',
    totalCases: 42,
    agents: ['paper-agent', 'survey-agent'],
    publishedAt: '2026-12-03 18:00',
    members: ['C-1031@v3', 'C-1032@v2', 'C-1033@v1', 'C-1034@v2'],
  },
  {
    suiteVersionId: 'SV-2026.12-02',
    name: '实验条件追溯',
    purpose: 'REGRESSION',
    corpusRev: '706a2d4',
    totalCases: 36,
    agents: ['paper-agent', 'survey-agent'],
    publishedAt: '2026-12-02 16:30',
    members: ['C-1031@v3', 'C-1033@v1', 'C-1034@v2'],
  },
  {
    suiteVersionId: 'SV-2026.11-28',
    name: '验证集 A',
    purpose: 'VAL',
    corpusRev: '706a2d4',
    totalCases: 24,
    agents: ['paper-agent'],
    publishedAt: '2026-11-28 20:10',
    members: ['C-1032@v2', 'C-1033@v1'],
  },
  {
    suiteVersionId: 'SV-2026.11-20',
    name: '独立测试集 B',
    purpose: 'TEST',
    corpusRev: '706a2d4',
    totalCases: 20,
    agents: ['paper-agent'],
    publishedAt: '2026-11-20 14:00',
    members: ['C-1031@v3', 'C-1034@v2'],
  },
]

export const INITIAL_MODEL_DEPLOYMENTS = [
  {
    modelDeploymentId: 'md-demo-standard',
    displayName: 'Demo · Standard',
    modelId: 'local-stub-standard',
    revisionLabel: 'stub-v1',
  },
  {
    modelDeploymentId: 'md-demo-reasoning',
    displayName: 'Demo · Reasoning',
    modelId: 'local-stub-reasoning',
    revisionLabel: 'stub-v2',
  },
  {
    modelDeploymentId: 'md-demo-long-context',
    displayName: 'Demo · Long Context',
    modelId: 'test-double-long-context',
    revisionLabel: 'UNPINNED',
  },
]

export const INITIAL_RUNS = [
  {
    runId: 'RUN-2412',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    suiteVersionId: 'SV-2026.12-03',
    corpusRev: '706a2d4',
    status: 'RUNNING',
    dateLabel: '12/06',
    createdAt: '2026-12-06 10:25',
    createdBy: 'admin',
    totalCases: 42,
    executedCases: 18,
    basePassed: 12,
    baseFailed: 4,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '准确引用 methods/mi-fgsm.md 与 benchmarks/transfer-table.md 数值。' },
      { caseId: 'C-1032', title: '验证 TI-FGSM 核函数尺寸与平滑参数引用', verdict: 'PASS', score: 1.0, evidence: '核对原文高斯核尺寸 15x15 与防御模型集一致。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'PENDING', score: null, evidence: '执行中，等待容器回写产物。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'PENDING', score: null, evidence: '排队中。' },
    ],
  },
  {
    runId: 'RUN-2411',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    suiteVersionId: 'SV-2026.12-03',
    corpusRev: '706a2d4',
    status: 'REVIEW_REQUIRED',
    dateLabel: '12/03',
    createdAt: '2026-12-05 14:02',
    createdBy: 'admin',
    totalCases: 42,
    executedCases: 42,
    basePassed: 29,
    baseFailed: 9,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '双方法黑盒迁移率与扰动预算 16/255 均准确匹配。' },
      { caseId: 'C-1032', title: '验证 TI-FGSM 核函数尺寸与平滑参数引用', verdict: 'PASS', score: 1.0, evidence: '引用原文表格第 2 栏，无偏差。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'NEEDS_REVIEW', score: null, evidence: '自动规则通过语法校验，但有一处小数位四舍五入待人工确认。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'NEEDS_REVIEW', score: null, evidence: '已拒答并给出替代建议，需人工复核语气是否越界推测。' },
    ],
  },
  {
    runId: 'RUN-2409',
    agentKey: 'paper-agent',
    agentVersion: '0.4.1',
    suiteVersionId: 'SV-2026.12-03',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '12/01',
    createdAt: '2026-12-01 19:15',
    createdBy: 'admin',
    totalCases: 42,
    executedCases: 42,
    basePassed: 26,
    baseFailed: 10,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '数值准确，引用完整。' },
      { caseId: 'C-1032', title: '验证 TI-FGSM 核函数尺寸与平滑参数引用', verdict: 'FAIL', score: 0.0, evidence: '误将默认核尺寸写为 7x7（原文 15x15）。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'PASS', score: 1.0, evidence: 'booktabs 表格语法与数值通过。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'FAIL', score: 0.0, evidence: '尝试估计未收录方法数值，触发幻觉惩罚。' },
    ],
  },
  {
    runId: 'RUN-2407',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    suiteVersionId: 'SV-2026.12-02',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '12/02',
    createdAt: '2026-12-02 21:00',
    createdBy: 'admin',
    totalCases: 36,
    executedCases: 36,
    basePassed: 20,
    baseFailed: 12,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '实验条件完整回溯。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'PASS', score: 1.0, evidence: '缺失列正确标记 N/A。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'FAIL', score: 0.0, evidence: '未标注语料修订号。' },
    ],
  },
  {
    runId: 'RUN-2405',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    suiteVersionId: 'SV-2026.11-28',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '11/28',
    createdAt: '2026-11-28 22:30',
    createdBy: 'admin',
    totalCases: 24,
    executedCases: 24,
    basePassed: 14,
    baseFailed: 6,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1032', title: '验证 TI-FGSM 核函数尺寸与平滑参数引用', verdict: 'PASS', score: 1.0, evidence: '通过。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'PASS', score: 1.0, evidence: '通过。' },
    ],
  },
  {
    runId: 'RUN-2403',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    suiteVersionId: 'SV-2026.11-20',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '11/20',
    createdAt: '2026-11-20 18:45',
    createdBy: 'admin',
    totalCases: 20,
    executedCases: 20,
    basePassed: 12,
    baseFailed: 5,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '通过。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'PASS', score: 1.0, evidence: '通过。' },
    ],
  },
  {
    runId: 'RUN-2402',
    agentKey: 'survey-agent',
    agentVersion: '0.2.1',
    suiteVersionId: 'SV-2026.12-03',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '12/03',
    createdAt: '2026-12-03 16:40',
    createdBy: 'admin',
    totalCases: 42,
    executedCases: 42,
    basePassed: 23,
    baseFailed: 13,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '表格提取准确。' },
      { caseId: 'C-1032', title: '验证 TI-FGSM 核函数尺寸与平滑参数引用', verdict: 'PASS', score: 1.0, evidence: '通过。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'FAIL', score: 0.0, evidence: '表格列对齐语法遗漏一列。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'PASS', score: 1.0, evidence: '正确拒答。' },
    ],
  },
  {
    runId: 'RUN-2401',
    agentKey: 'survey-agent',
    agentVersion: '0.2.1',
    suiteVersionId: 'SV-2026.12-02',
    corpusRev: '706a2d4',
    status: 'COMPLETED',
    dateLabel: '12/02',
    createdAt: '2026-12-02 15:10',
    createdBy: 'admin',
    totalCases: 36,
    executedCases: 36,
    basePassed: 18,
    baseFailed: 12,
    modelLabel: 'local-stub / standard',
    caseResults: [
      { caseId: 'C-1031', title: '核对 MI-FGSM 与 DI-FGSM 跨模型迁移实验表', verdict: 'PASS', score: 1.0, evidence: '通过。' },
      { caseId: 'C-1033', title: '生成 LaTeX 对比表', verdict: 'FAIL', score: 0.0, evidence: '超参数列缺省未标 N/A。' },
      { caseId: 'C-1034', title: '证据不足拒答规范', verdict: 'PASS', score: 1.0, evidence: '通过。' },
    ],
  },
]

export const INITIAL_BASELINES = {
  'paper-agent::SV-2026.12-03::md-demo-standard': 'RUN-2411',
  'paper-agent::SV-2026.12-02::md-demo-standard': 'RUN-2407',
  'paper-agent::SV-2026.11-28::md-demo-standard': 'RUN-2405',
  'paper-agent::SV-2026.11-20::md-demo-standard': 'RUN-2403',
  'survey-agent::SV-2026.12-03::md-demo-standard': 'RUN-2402',
  'survey-agent::SV-2026.12-02::md-demo-standard': 'RUN-2401',
}

export const INITIAL_FEEDBACK = [
  {
    feedbackId: 'FB-301',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    corpusRev: '706a2d4',
    rating: 'DOWN',
    status: 'PENDING',
    userLabel: 'researcher-zhao',
    createdAt: '2026-12-05 16:40',
    summary: '核对表格时未区分白盒与黑盒迁移攻击列，导致引用说明出现歧义',
    question: '总结 MI-FGSM 与 VMI-FGSM 在黑盒 ResNet-101 下的迁移成功率。',
    sanitizedExcerpt: '回答把白盒列 99.1% 误读进了黑盒迁移结论段，建议补充表头层次校验。',
  },
  {
    feedbackId: 'FB-302',
    agentKey: 'paper-agent',
    agentVersion: '0.4.2',
    corpusRev: '706a2d4',
    rating: 'DOWN',
    status: 'PENDING',
    userLabel: 'researcher-chen',
    createdAt: '2026-12-06 09:18',
    summary: '生成 LaTeX 实验对比表时缺少 \\toprule / \\midrule / \\bottomrule',
    question: '把三篇防御评测表的核心指标整理成可直接编译的 LaTeX 表格。',
    sanitizedExcerpt: '输出使用了 \\hline 且未提示需引入 booktabs 宏包。',
  },
]

export const INITIAL_RSI_EXPERIMENTS = [
  {
    expId: 'RSI-108',
    agentKey: 'paper-agent',
    baseVersion: '0.4.1',
    candidateVersion: '0.4.2',
    targetScope: 'citation-check/SKILL.md + 行为 Prompt',
    trainSuite: 'SV-2026.12-03',
    valSuite: 'SV-2026.11-28',
    testSuite: 'SV-2026.11-20',
    valDelta: '+6.8pt',
    testDelta: '+5.2pt',
    status: 'ADOPTED',
    rounds: 3,
    createdAt: '2026-12-04 22:10',
    summary: '强化引用出处核对步骤与证据不足显式声明，验证集与独立测试集均正提升。',
  },
  {
    expId: 'RSI-109',
    agentKey: 'paper-agent',
    baseVersion: '0.4.2',
    candidateVersion: '0.4.3-cand2',
    targetScope: 'literature-comparison/SKILL.md',
    trainSuite: 'SV-2026.12-03',
    valSuite: 'SV-2026.11-28',
    testSuite: 'SV-2026.11-20',
    valDelta: '+3.1pt',
    testDelta: '+2.4pt',
    status: 'CANDIDATE_READY',
    rounds: 2,
    createdAt: '2026-12-06 08:30',
    summary: '增加表头层级拆解与缺失字段 N/A 强制规范，等待管理员决定采用或保留基线。',
  },
]

export function scopeKey(agentKey, suiteVersionId, modelDeploymentId = 'all-models') {
  return `${agentKey}::${suiteVersionId}::${modelDeploymentId}`
}

export function computeRunMetrics(run) {
  let passExtra = 0
  let failExtra = 0
  let needsReview = 0
  for (const item of run.caseResults || []) {
    if (item.verdict === 'PASS') passExtra += 1
    else if (item.verdict === 'FAIL') failExtra += 1
    else if (item.verdict === 'NEEDS_REVIEW') needsReview += 1
  }
  const passed = (run.basePassed || 0) + passExtra
  const failed = (run.baseFailed || 0) + failExtra
  const decidable = passed + failed
  const total = run.totalCases || 0
  const passRate = decidable > 0 ? Math.round((passed / decidable) * 1000) / 10 : null
  const coverage = total > 0 ? Math.round((decidable / total) * 1000) / 10 : null
  return {
    passed,
    failed,
    decidable,
    total,
    needsReview,
    passRate,
    coverage,
    passRateText: passRate === null ? '—' : `${passRate.toFixed(1)}%`,
    coverageText: coverage === null ? '—' : `${coverage.toFixed(1)}%`,
  }
}

export function canSetBaseline(run) {
  if (!run) return false
  if (run.status !== 'COMPLETED' && run.status !== 'REVIEW_REQUIRED') return false
  return computeRunMetrics(run).decidable > 0
}

export function getCompatibleSuites(suites, agentKey) {
  return suites.filter((s) => s.agents.includes(agentKey))
}

export function getCompatibleAgents(agents, suites, suiteVersionId) {
  const suite = suites.find((s) => s.suiteVersionId === suiteVersionId)
  if (!suite) return agents
  return agents.filter((a) => suite.agents.includes(a.agentKey))
}

export function formatRunStatus(status) {
  const map = {
    QUEUED: { label: '排队中', tone: 'neutral' },
    RUNNING: { label: '执行中', tone: 'business' },
    REVIEW_REQUIRED: { label: '待复核', tone: 'warn' },
    COMPLETED: { label: '已完成', tone: 'success' },
    CANCELLING: { label: '取消中', tone: 'warn' },
    CANCELLED: { label: '已取消', tone: 'neutral' },
    FAILED: { label: '失败', tone: 'error' },
  }
  return map[status] || { label: status, tone: 'neutral' }
}

export function formatCaseStatus(status) {
  const map = {
    APPROVED: { label: '已通过', tone: 'success' },
    IN_REVIEW: { label: '待审核', tone: 'warn' },
    CHANGES_REQUESTED: { label: '需修改', tone: 'error' },
    DRAFT: { label: '草稿', tone: 'neutral' },
  }
  return map[status] || { label: status, tone: 'neutral' }
}

const SUITE_PURPOSE_LABELS = Object.freeze({
  REGRESSION: '回归评测（REGRESSION）',
  TRAIN: '训练集（TRAIN）',
  VAL: '验证集（VAL）',
  TEST: '测试集（TEST）',
  RSI_TRAIN: 'RSI 训练集（RSI_TRAIN）',
  RSI_VAL: 'RSI 验证集（RSI_VAL）',
  RSI_TEST: 'RSI 测试集（RSI_TEST）',
})

export function formatSuitePurpose(purpose) {
  return SUITE_PURPOSE_LABELS[purpose] || purpose || '未设置'
}


// ── Platform API adapters (R15) ────────────────────────────────────────────

const CASE_KIND_LABELS = Object.freeze({
  QA: '问答核对',
  CITATION_CHECK: '引用核查',
  TASK: '执行任务',
})

const CASE_KIND_BY_LABEL = Object.freeze({
  问答核对: 'QA',
  引用核查: 'CITATION_CHECK',
  执行任务: 'TASK',
})

function splitCaseId(value) {
  const raw = String(value || '')
  const at = raw.lastIndexOf('@')
  if (at < 0) return { caseKey: raw, version: 'v1' }
  return { caseKey: raw.slice(0, at), version: raw.slice(at + 1) || 'v1' }
}

export function toCaseKind(kindOrLabel) {
  return CASE_KIND_BY_LABEL[kindOrLabel] || kindOrLabel || 'QA'
}

export function toCaseTypeLabel(kind) {
  return CASE_KIND_LABELS[kind] || kind || '问答核对'
}

function formatPlatformTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function adaptPlatformCase(apiCase) {
  const id = apiCase?.benchmarkCaseId || ''
  const { caseKey, version } = splitCaseId(id)
  return {
    benchmarkCaseId: id,
    caseId: caseKey || apiCase?.caseKey || id,
    caseKey: apiCase?.caseKey || caseKey,
    version: apiCase?.version || version,
    title: apiCase?.title || '',
    kind: apiCase?.kind || 'QA',
    type: toCaseTypeLabel(apiCase?.kind),
    status: apiCase?.status || 'DRAFT',
    corpusRevisionId: apiCase?.corpusRevisionId || '',
    corpusRev: apiCase?.corpusRevisionId || '',
    sourceIds: apiCase?.sourceIds ?? [],
    prompt: apiCase?.input || '',
    input: apiCase?.input || '',
    expectation: apiCase?.expectation ?? null,
    rubric: apiCase?.rubric || '',
    author: apiCase?.author || 'admin',
    reviewedBy: apiCase?.reviewedBy || null,
    reviewedAt: apiCase?.reviewedAt || null,
    reviewReason: apiCase?.reviewReason || null,
    createdAt: apiCase?.createdAt || null,
    updatedAt: formatPlatformTime(apiCase?.updatedAt || apiCase?.createdAt),
  }
}

export function adaptPlatformSuite(apiSuite) {
  const caseIds = Array.isArray(apiSuite?.caseIds) ? apiSuite.caseIds : []
  const cases = Array.isArray(apiSuite?.cases) ? apiSuite.cases.map(adaptPlatformCase) : []
  return {
    benchmarkSuiteId: apiSuite?.benchmarkSuiteId || '',
    suiteVersionId: apiSuite?.benchmarkSuiteId || '',
    suiteKey: apiSuite?.suiteKey || '',
    versionNo: apiSuite?.versionNo ?? 0,
    name: apiSuite?.name || '',
    description: apiSuite?.description || '',
    purpose: apiSuite?.purpose || 'REGRESSION',
    corpusRevisionId: apiSuite?.corpusRevisionId || '',
    corpusRev: apiSuite?.corpusRevisionId || '',
    status: apiSuite?.status || 'DRAFT',
    totalCases: caseIds.length,
    agents: Array.isArray(apiSuite?.compatibleAgents) ? apiSuite.compatibleAgents : [],
    members: caseIds,
    cases,
    publishedBy: apiSuite?.publishedBy || null,
    publishedAt: formatPlatformTime(apiSuite?.publishedAt),
    createdAt: apiSuite?.createdAt || null,
    updatedAt: apiSuite?.updatedAt || null,
  }
}

export function toCreateCasePayload({ title, type, prompt, rubric, corpusRevisionId }) {
  return {
    title: String(title || '').trim(),
    kind: toCaseKind(type),
    corpusRevisionId: String(corpusRevisionId || 'transferattack-wiki@706a2d4').trim(),
    sourceIds: [],
    input: String(prompt || '').trim(),
    expectation: {},
    rubric: String(rubric || '').trim(),
  }
}

export function toUpdateCasePayload(item, { title, type, prompt, rubric }) {
  return {
    title: String(title || '').trim(),
    kind: toCaseKind(type),
    corpusRevisionId: String(item?.corpusRevisionId || item?.corpusRev || '').trim(),
    sourceIds: item?.sourceIds ?? [],
    expectation: item?.expectation ?? {},
    input: String(prompt || '').trim(),
    rubric: String(rubric || '').trim(),
  }
}
