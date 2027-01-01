import {
  INITIAL_AGENTS,
  INITIAL_BASELINES,
  INITIAL_CASES,
  INITIAL_FEEDBACK,
  INITIAL_MODEL_DEPLOYMENTS,
  INITIAL_RUNS,
  INITIAL_SUITES,
  canSetBaseline,
  computeRunMetrics,
  formatCaseStatus,
  formatRunStatus,
  formatSuitePurpose,
  adaptPlatformCase,
  adaptPlatformSuite,
  adaptPlatformRun,
  adaptPlatformResult,
  formatRunRate,
  formatResultVerdict,
  formatOutcomeCounts,
  formatPlatformError,
  isActiveRunStatus,
  getCompatibleAgents,
  getCompatibleSuites,
  scopeKey,
  toCreateCasePayload,
  toUpdateCasePayload,
} from './benchmark-data.js'

export const RSI_ACTIVE_EXECUTION_STATUSES = Object.freeze(['QUEUED', 'RUNNING', 'INDEPENDENT_TESTING', 'CANCELLING'])

const RSI_EXECUTION_LABELS = Object.freeze({
  QUEUED: '排队中',
  RUNNING: '执行中',
  INDEPENDENT_TESTING: '独立测试中',
  COMPLETED: '已完成',
  COMPLETED_INCOMPLETE_TEST: '独立测试不完整',
  BUDGET_EXHAUSTED: '预算耗尽',
  CANCELLING: '取消中',
  CANCELLED: '已取消',
  FAILED: '失败',
})

export const RSI_TERMINAL_EXECUTION_STATUSES = Object.freeze([
  'COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED',
])

const RSI_BUDGET_KEY_ALIASES = Object.freeze({
  max_rounds: 'maxRounds',
  case_execution_limit: 'caseExecutionLimit',
  hard_reserve_test_cases: 'hardReserveTestCases',
  evaluation_runs: 'evaluationRuns',
  elapsed_wall_ms: 'elapsedWallMs',
  train_count: 'trainCount',
  val_count: 'valCount',
  test_count: 'testCount',
  min_required_case_executions: 'minRequiredCaseExecutions',
  max_active_experiments: 'maxActiveExperiments',
})

function parseRsiJson(value) {
  return parseJsonObject(value)
}

function normalizeRsiBudget(raw) {
  const obj = parseRsiJson(raw)
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const out = {}
  for (const [key, value] of Object.entries(obj)) {
    out[RSI_BUDGET_KEY_ALIASES[key] || key] = value
  }
  return out
}

function normalizeRsiUsage(raw) {
  const obj = parseRsiJson(raw)
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const out = { ...obj }
  if (out.used_case_executions !== undefined && out.usedCaseExecutions === undefined) {
    out.usedCaseExecutions = out.used_case_executions
  }
  return out
}

/** Percentage-point delta with explicit sign for positive values; zero has no plus sign. */
export function formatRsiDelta(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return `${num > 0 ? '+' : ''}${num.toFixed(2)} pt`
}

function formatRsiAdoptionStatus(status) {
  if (status === 'CANDIDATE_READY') return '候选待审批（未上线）(CANDIDATE_READY)'
  return status || 'NONE'
}

/** 009 FR-012: only REGRESSION runs (or legacy runs without runPurpose) belong in the run list. */
export function filterRegressionRuns(runs) {
  return (runs || []).filter((run) => {
    if (!run) return false
    const purpose = run.runPurpose
    return purpose === undefined || purpose === null || purpose === '' || purpose === 'REGRESSION'
  })
}

function pickFirst(obj, ...keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key]
  }
  return null
}

function parseJsonObject(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'object') return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch { return null }
  }
  return null
}

export function isActiveRsiExperiment(exp) {
  return RSI_ACTIVE_EXECUTION_STATUSES.includes(exp?.executionStatus)
}

/** Normalize backend RSI experiment (camelCase or snake_case) into the read-only console shape. */
export function normalizeRsiExperiment(raw) {
  const exp = raw && typeof raw === 'object' ? raw : {}
  const rounds = Array.isArray(exp.rounds) ? exp.rounds.map((round) => ({
    ...(round && typeof round === 'object' ? round : {}),
    roundNo: pickFirst(round, 'roundNo', 'round_no'),
    status: pickFirst(round, 'status') || '',
    parentVersion: pickFirst(round, 'parentVersion', 'parent_version'),
    candidateVersion: pickFirst(round, 'candidateVersion', 'candidate_version'),
    bundleDigest: pickFirst(round, 'bundleDigest', 'bundle_digest'),
    candidateDiff: pickFirst(round, 'candidateDiff', 'candidate_diff'),
    selectorReason: pickFirst(round, 'selectorReason', 'selector_reason'),
    selectorReasonCode: pickFirst(round, 'selectorReasonCode', 'selector_reason_code'),
    summary: parseRsiJson(round?.summary) ?? round?.summary ?? null,
    memoryVersion: pickFirst(round, 'memoryVersion', 'memory_version'),
    reflectionVersion: pickFirst(round, 'reflectionVersion', 'reflection_version'),
    valComparison: parseRsiJson(pickFirst(round, 'valComparison', 'val_comparison')) ?? pickFirst(round, 'valComparison', 'val_comparison') ?? null,
    trainRun: parseRsiJson(pickFirst(round, 'trainRun', 'train_run')) ?? pickFirst(round, 'trainRun', 'train_run') ?? null,
  })) : []
  const selectedCandidate = parseRsiJson(pickFirst(exp, 'selectedCandidate', 'selected_candidate'))
    ?? (exp.selectedCandidate && typeof exp.selectedCandidate === 'object' ? exp.selectedCandidate : null)
  return {
    ...exp,
    id: pickFirst(exp, 'id', 'experimentId', 'expId') || '',
    agentKey: pickFirst(exp, 'agentKey', 'agent_key') || '',
    baseReleaseId: pickFirst(exp, 'baseReleaseId', 'base_release_id') || '',
    targetModelDeploymentId: pickFirst(exp, 'targetModelDeploymentId', 'target_model_deployment_id') || '',
    runtimeProfileDigest: pickFirst(exp, 'runtimeProfileDigest', 'runtime_profile_digest') || '',
    evaluatorVersion: pickFirst(exp, 'evaluatorVersion', 'evaluator_version') || '',
    policyId: pickFirst(exp, 'policyId', 'policy_id') || '',
    optimizerResource: pickFirst(exp, 'optimizerResource', 'optimizer_resource'),
    trainSuiteId: pickFirst(exp, 'trainSuiteId', 'train_suite_id') || '',
    valSuiteId: pickFirst(exp, 'valSuiteId', 'val_suite_id') || '',
    testSuiteId: pickFirst(exp, 'testSuiteId', 'test_suite_id') || '',
    targetScope: parseRsiJson(exp.targetScope) ?? parseRsiJson(exp.target_scope) ?? null,
    budget: normalizeRsiBudget(exp.budget),
    usage: normalizeRsiUsage(pickFirst(exp, 'usage')),
    baselineValidation: parseRsiJson(pickFirst(exp, 'baselineValidation', 'baseline_validation')),
    independentTest: parseRsiJson(pickFirst(exp, 'independentTest', 'independent_test')),
    summary: parseRsiJson(exp.summary) ?? exp.summary ?? null,
    executionStatus: pickFirst(exp, 'executionStatus', 'execution_status') || exp.status || 'QUEUED',
    adoptionStatus: pickFirst(exp, 'adoptionStatus', 'adoption_status') || 'NONE',
    selectedRoundNo: pickFirst(exp, 'selectedRoundNo', 'selected_round_no'),
    selectedCandidate,
    rounds,
    createdAt: pickFirst(exp, 'createdAt', 'created_at') || '',
    updatedAt: pickFirst(exp, 'updatedAt', 'updated_at') || '',
    createdBy: pickFirst(exp, 'createdBy', 'created_by') || '',
  }
}

function formatRsiValue(value) {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value) } catch { return String(value) }
}

export function formatRsiTargetScope(scope) {
  if (!scope || typeof scope !== 'object') return '—'
  const prompt = scope.prompt === true ? 'prompt=true' : 'prompt=false'
  const skills = Array.isArray(scope.skills) ? scope.skills.join(', ') : ''
  return skills ? `${prompt} · skills=[${skills}]` : prompt
}

export function formatRsiBudget(budget) {
  const normalized = normalizeRsiBudget(budget)
  if (!normalized) return '—'
  const keys = ['maxRounds', 'caseExecutionLimit', 'evaluationRuns', 'elapsedWallMs', 'trainCount', 'valCount', 'testCount', 'hardReserveTestCases', 'minRequiredCaseExecutions']
  const shown = keys.filter((key) => normalized[key] !== undefined && normalized[key] !== null)
    .map((key) => `${key}=${formatRsiValue(normalized[key])}`)
  const extra = Object.keys(normalized).filter((key) => !keys.includes(key) && normalized[key] !== undefined && normalized[key] !== null)
    .map((key) => `${key}=${formatRsiValue(normalized[key])}`)
  return [...shown, ...extra].join(' · ') || '—'
}

export function createBenchmarkConsole(React, { seedDemoData = false } = {}) {
  const { createElement: h, useEffect, useMemo, useRef, useState } = React

  function cloneInitial(data) {
    return JSON.parse(JSON.stringify(data))
  }

  function deploymentFields(deployment) {
    return {
      modelDeploymentId: deployment?.modelDeploymentId || deployment?.id || '',
      modelName: deployment?.displayName || '',
      modelId: deployment?.modelId || '',
      revisionLabel: deployment?.revisionLabel || '',
      revisionStatus: deployment?.revisionStatus || 'PINNED',
      modelFingerprint: deployment?.modelFingerprint || '',
      unpinnedWarning: deployment?.revisionStatus === 'UNPINNED' || deployment?.unpinnedWarning === true,
    }
  }

  function modelRevisionLabel(run) {
    return run.revisionLabel || (run.unpinnedWarning ? 'UNPINNED' : '未知修订')
  }

  function modelLabel(run) {
    const name = run.modelName || run.modelLabel || run.modelId || '未知模型'
    const modelId = run.modelId || 'unknown'
    return `${name} · ${modelId} · ${modelRevisionLabel(run)}`
  }

  function isUnpinned(run) {
    return run?.revisionStatus === 'UNPINNED' || run?.unpinnedWarning === true
  }

  function unpinnedBadge(run) {
    return isUnpinned(run)
      ? h('span', { className: 'pa-badge pa-badge-warn', 'data-unpinned': 'true', style: { marginLeft: '6px' } }, 'UNPINNED · 不可完全复现')
      : null
  }

  function normalizeAgents(items) {
    return (items || []).filter((a) => a && a.enabled !== false).map((a) => {
      const rawReleases = Array.isArray(a.releases) ? a.releases : []
      const releases = rawReleases.map((rel) => (typeof rel === 'string'
        ? { releaseId: rel, version: rel, contractVersion: '', runnable: true }
        : {
            releaseId: rel?.releaseId || rel?.id || '',
            version: rel?.version || rel?.releaseId || rel?.id || '',
            contractVersion: rel?.contractVersion || '',
            runnable: rel?.runnable !== false,
          })).filter((rel) => rel.releaseId)
      return {
        ...a,
        agentKey: a.agentKey || a.id || '',
        activeRelease: a.activeRelease || a.activeReleaseId || releases[0]?.releaseId || '',
        releases,
      }
    })
  }

  const CODEX_REQUEST_HEADERS = {
    Originator: 'codex_cli_rs',
    'User-Agent': 'codex_cli_rs/0.50.0 (Mac OS 15.0; arm64) Apple_Terminal/455.1',
    Version: '0.50.0',
  }

  function modelProtocolLabel(deployment) {
    return deployment?.endpointPolicy?.protocol === 'openai-responses'
      ? 'OpenAI Responses（Codex 请求头）'
      : 'OpenAI Chat Completions'
  }

  function normalizeModelDeployments(items) {
    return (items || []).filter((m) => m && m.enabled !== false && m.modelMode === 'LOCAL_ENDPOINT').map((m) => ({
      ...m,
      modelDeploymentId: m.modelDeploymentId || m.id || '',
      displayName: m.displayName || m.modelId || '未命名模型',
      provider: m.provider || '',
      modelId: m.modelId || '',
      revisionLabel: m.revisionLabel || (m.revisionStatus === 'UNPINNED' ? 'UNPINNED' : '默认'),
      revisionStatus: m.revisionStatus || 'PINNED',
      unpinnedWarning: m.revisionStatus === 'UNPINNED' || m.unpinnedWarning === true,
      baseUrl: m.endpointPolicy?.baseUrl || m.baseUrl || '',
      apiKeyConfigured: m.apiKeyConfigured === true,
      apiKeyPreview: m.apiKeyPreview || null,
      modelFingerprint: m.modelFingerprint || '',
      createdAt: m.createdAt || '',
      parameters: m.parameters || {},
    }))
  }

  function publishedRegressionSuites(suiteList) {
    return (suiteList || []).filter((s) => (
      s && s.purpose === 'REGRESSION' && s.status !== 'DRAFT'
      && (Number(s.versionNo ?? s.version_no) > 0 || s.status === 'PUBLISHED')
    ))
  }

  function newIdempotencyKey() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID()
    }
    return `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }

  function shortId(value) {
    const text = String(value || '')
    return text.length > 18 ? `${text.slice(0, 18)}…` : text
  }

  function formatDuration(ms) {
    if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '—'
    const n = Number(ms)
    return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${n}ms`
  }

  function sameModelCondition(left, right) {
    if (!left || !right) return false
    return (left.modelDeploymentId || '') === (right.modelDeploymentId || '')
      && (left.modelId || '') === (right.modelId || '')
      && modelRevisionLabel(left) === modelRevisionLabel(right)
  }

  function usePersistedState(store, key, init) {
    const [val, setVal] = useState(() => (key in store ? store[key] : (typeof init === 'function' ? init() : init)))
    useEffect(() => {
      store[key] = val
    }, [store, key, val])
    return [val, setVal]
  }

  function ModalFrame({ title, subtitle, onClose, footer, children }) {
    const dialogRef = useRef(null)

    useEffect(() => {
      const el = dialogRef.current
      if (el && typeof el.focus === 'function') {
        el.focus()
      }
    }, [])

    useEffect(() => {
      if (typeof window === 'undefined') return undefined
      const onKeyDown = (e) => {
        if (e.key === 'Escape') {
          if (typeof e.preventDefault === 'function') e.preventDefault()
          onClose()
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [onClose])

    return h(
      'div',
      {
        className: 'pa-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        onClick: (e) => {
          if (e.target === e.currentTarget) onClose()
        },
      },
      h(
        'div',
        { className: 'pa-modal', ref: dialogRef, tabIndex: -1 },
        h(
          'div',
          { className: 'pa-modal-head' },
          h(
            'div',
            null,
            h('h2', { className: 'pa-card-title' }, title),
            subtitle ? h('div', { className: 'pa-card-meta' }, subtitle) : null,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'aria-label': '关闭弹窗',
              onClick: onClose,
            },
            '关闭',
          ),
        ),
        h('div', { className: 'pa-modal-body' }, children),
        footer ? h('div', { className: 'pa-modal-foot' }, footer) : null,
      ),
    )
  }

  function NewRunModal({ agents, suites, modelDeployments, initialAgentKey, initialSuiteId, initialModelDeploymentId, onClose, onSubmit }) {
    const runnableAgents = normalizeAgents(agents)
    const availableSuites = publishedRegressionSuites(suites)
    const enabledModels = normalizeModelDeployments(modelDeployments)
    const [mAgentKey, setMAgentKey] = useState(
      runnableAgents.some((a) => a.agentKey === initialAgentKey) ? initialAgentKey : (runnableAgents[0]?.agentKey || ''),
    )
    const mAgent = runnableAgents.find((a) => a.agentKey === mAgentKey) || runnableAgents[0]
    const runnableReleases = (mAgent?.releases || []).filter((rel) => rel.runnable !== false)
    const [mReleaseId, setMReleaseId] = useState(
      runnableReleases.some((rel) => rel.releaseId === mAgent?.activeReleaseId)
        ? mAgent.activeReleaseId : (runnableReleases[0]?.releaseId || ''),
    )
    const mSuites = getCompatibleSuites(availableSuites, mAgent?.agentKey || '')
    const [mSuiteId, setMSuiteId] = useState(
      mSuites.some((s) => s.suiteVersionId === initialSuiteId) ? initialSuiteId : (mSuites[0]?.suiteVersionId || ''),
    )
    const [mModelDeploymentId, setMModelDeploymentId] = useState(
      enabledModels.some((m) => m.modelDeploymentId === initialModelDeploymentId)
        ? initialModelDeploymentId : (enabledModels[0]?.modelDeploymentId || ''),
    )
    const [mMemoryMb, setMMemoryMb] = useState('2048')
    useEffect(() => {
      if (!runnableAgents.some((a) => a.agentKey === mAgentKey)) {
        setMAgentKey(runnableAgents[0]?.agentKey || '')
      }
    }, [runnableAgents.map((a) => a.agentKey).join('|'), mAgentKey])
    useEffect(() => {
      if (!runnableReleases.some((rel) => rel.releaseId === mReleaseId)) {
        setMReleaseId(
          runnableReleases.some((rel) => rel.releaseId === mAgent?.activeReleaseId)
            ? mAgent.activeReleaseId
            : (runnableReleases[0]?.releaseId || ''),
        )
      }
    }, [runnableReleases.map((r) => r.releaseId).join('|'), mAgent?.activeReleaseId, mReleaseId])
    useEffect(() => {
      if (!mSuites.some((s) => s.suiteVersionId === mSuiteId)) {
        setMSuiteId(mSuites[0]?.suiteVersionId || '')
      }
    }, [mSuites.map((s) => s.suiteVersionId).join('|'), mSuiteId])
    useEffect(() => {
      if (!enabledModels.some((m) => m.modelDeploymentId === mModelDeploymentId)) {
        setMModelDeploymentId(enabledModels[0]?.modelDeploymentId || '')
      }
    }, [enabledModels.map((m) => m.modelDeploymentId).join('|'), mModelDeploymentId])
    const [formError, setFormError] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const idemStateRef = useRef({ fingerprint: '', key: '' })
    const fingerprint = [mAgentKey, mReleaseId, mSuiteId, mModelDeploymentId].join('|')
    const memoryValue = Number(mMemoryMb)
    const memoryValid = Number.isInteger(memoryValue) && memoryValue >= 256 && memoryValue <= 8192
    if (idemStateRef.current.fingerprint !== fingerprint || !idemStateRef.current.key) {
      idemStateRef.current = { fingerprint, key: newIdempotencyKey() }
    }
    const selectedDeployment = enabledModels.find((m) => m.modelDeploymentId === mModelDeploymentId)
    const emptyHints = []
    if (runnableAgents.length === 0 || runnableReleases.length === 0) {
      emptyHints.push('暂无启用的 Agent 发布版本，请先登记并发布 Agent 版本')
    }
    if (availableSuites.length === 0 || mSuites.length === 0) {
      emptyHints.push('暂无已发布的 REGRESSION 评测集，请先在评测集页发布评测集')
    }
    if (enabledModels.length === 0) {
      emptyHints.push('暂无可用模型配置，请先到「模型设置」添加模型')
    }
    const canSubmit = !submitting && memoryValid && Boolean(mReleaseId && mSuiteId && mModelDeploymentId) && emptyHints.length === 0

    async function handleSubmit() {
      if (!canSubmit) return
      setSubmitting(true)
      setFormError('')
      try {
        await onSubmit({
          agentReleaseId: mReleaseId,
          benchmarkSuiteId: mSuiteId,
          modelDeploymentId: mModelDeploymentId,
          idempotencyKey: idemStateRef.current.key,
          runtimeProfile: { memoryMb: memoryValue },
        })
      } catch (error) {
        setFormError(formatPlatformError(error))
        setSubmitting(false)
      }
    }

    return h(
      ModalFrame,
      {
        title: '发起评测运行',
        subtitle: '提交后平台冻结配置并由云端 Docker 沙箱执行，结果写入数据库，刷新不丢失',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': 'confirm-new-run',
            disabled: !canSubmit,
            onClick: handleSubmit,
          }, submitting ? '提交中…' : '提交运行'),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
        emptyHints.length > 0
          ? h('div', { className: 'pa-notice pa-notice-left', 'data-testid': 'new-run-empty-hint' },
              emptyHints.map((hint) => h('div', { key: hint }, hint)))
          : null,
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-agent' }, '目标 Agent'),
          h(
            'select',
            {
              id: 'pa-nr-agent',
              className: 'pa-select',
              value: mAgentKey,
              onChange: (e) => {
                const next = e.target.value
                setMAgentKey(next)
                const nextAgent = runnableAgents.find((a) => a.agentKey === next)
                const nextReleases = (nextAgent?.releases || []).filter((rel) => rel.runnable !== false)
                setMReleaseId(nextAgent?.activeReleaseId && nextReleases.some((r) => r.releaseId === nextAgent.activeReleaseId)
                  ? nextAgent.activeReleaseId : (nextReleases[0]?.releaseId || ''))
                const nextSuites = getCompatibleSuites(availableSuites, next)
                if (!nextSuites.some((s) => s.suiteVersionId === mSuiteId)) {
                  setMSuiteId(nextSuites[0]?.suiteVersionId || '')
                }
              },
            },
            runnableAgents.map((a) => h('option', { key: a.agentKey, value: a.agentKey }, `${a.name || a.agentKey} (${a.agentKey})`)),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-rel' }, '发布版本'),
          h(
            'select',
            {
              id: 'pa-nr-rel',
              className: 'pa-select',
              value: mReleaseId,
              onChange: (e) => setMReleaseId(e.target.value),
            },
            runnableReleases.map((rel) => h(
              'option',
              { key: rel.releaseId, value: rel.releaseId },
              `${mAgent?.agentKey || ''} ${rel.version} · ${shortId(rel.releaseId)}`,
            )),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-suite' }, '冻结评测集版本（仅显示兼容集合）'),
          h(
            'select',
            {
              id: 'pa-nr-suite',
              className: 'pa-select',
              value: mSuiteId,
              onChange: (e) => setMSuiteId(e.target.value),
            },
            mSuites.map((s) => h(
              'option',
              { key: s.suiteVersionId, value: s.suiteVersionId },
              `${s.name || s.suiteVersionId} v${s.versionNo ?? 1}（${s.totalCases} 例）`,
            )),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-model' }, '目标模型部署（LOCAL_ENDPOINT）'),
          h(
            'select',
            {
              id: 'pa-nr-model',
              className: 'pa-select',
              value: mModelDeploymentId,
              onChange: (e) => setMModelDeploymentId(e.target.value),
            },
            enabledModels.map((deployment) => h(
              'option',
              { key: deployment.modelDeploymentId, value: deployment.modelDeploymentId },
              `${deployment.displayName}（${deployment.modelId} · ${deployment.revisionLabel}）`,
            )),
          ),
          selectedDeployment && isUnpinned(selectedDeployment)
            ? h('div', { className: 'pa-card-meta', 'data-unpinned': 'true' }, 'UNPINNED · 不可完全复现')
            : null,
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-memory' }, '沙箱内存上限（MiB）'),
          h('input', {
            id: 'pa-nr-memory',
            className: 'pa-input',
            type: 'number',
            min: '256',
            max: '8192',
            step: '256',
            value: mMemoryMb,
            onChange: (e) => setMMemoryMb(e.target.value),
          }),
          h('span', { className: 'pa-card-meta' }, '默认 2048 MiB，适配本机 8GB 内存环境；范围 256–8192，超过宿主可用内存保护预算会被拒绝'),
        ),
        formError ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert', 'data-testid': 'new-run-error' }, formError) : null,
      ),
    )
  }

  function isCaseEditable(item) {
    return item?.status === 'DRAFT' || item?.status === 'CHANGES_REQUESTED'
  }

  function NewCaseModal({ onClose, onSubmit, initialCase = null }) {
    const editing = Boolean(initialCase)
    const [title, setTitle] = useState(initialCase?.title || '')
    const [type, setType] = useState(initialCase?.type || '问答核对')
    const [prompt, setPrompt] = useState(initialCase?.prompt || '')
    const [rubric, setRubric] = useState(initialCase?.rubric || '')
    return h(
      ModalFrame,
      {
        title: editing ? `编辑评测用例 · ${initialCase.caseId}@${initialCase.version}` : '新建评测用例',
        subtitle: editing
          ? '仅草稿或需修改的用例可编辑；保存后不会自动提交审核'
          : '保存到平台数据库并提交审核（IN_REVIEW），刷新页面后仍保留',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': editing ? 'confirm-edit-case' : 'confirm-new-case',
            onClick: () => onSubmit({ title, type, prompt, rubric }),
          }, editing ? '保存修改' : '保存到平台并提交审核'),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nc-title' }, '用例标题'),
          h('input', { id: 'pa-nc-title', className: 'pa-input', placeholder: '例如：核对表 2 中 DI-FGSM 迁移成功率', value: title, onChange: (e) => setTitle(e.target.value) }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nc-type' }, '用例类型'),
          h(
            'select',
            { id: 'pa-nc-type', className: 'pa-select', value: type, onChange: (e) => setType(e.target.value) },
            ['问答核对', '引用核查', '执行任务'].map((t) => h('option', { key: t, value: t }, t)),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nc-prompt' }, '评测输入 Prompt'),
          h('textarea', { id: 'pa-nc-prompt', className: 'pa-textarea', value: prompt, onChange: (e) => setPrompt(e.target.value) }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nc-rubric' }, '评分标准'),
          h('textarea', { id: 'pa-nc-rubric', className: 'pa-textarea', value: rubric, onChange: (e) => setRubric(e.target.value) }),
        ),
      ),
    )
  }

  function ImportCasesModal({ onClose, onSubmit, loadSources }) {
    const [sources, setSources] = useState([])
    const [source, setSource] = useState('')
    const [targetStatus, setTargetStatus] = useState('APPROVED')
    const [loading, setLoading] = useState(true)
    const [loadError, setLoadError] = useState('')
    const [formError, setFormError] = useState('')
    const [submitting, setSubmitting] = useState(false)

    useEffect(() => {
      let cancelled = false
      loadSources()
        .then((page) => {
          if (cancelled) return
          const items = Array.isArray(page?.items) ? page.items : []
          setSources(items)
          const preferred = items.find((item) => item.source === 'cases/C.jsonl') || items[0]
          setSource(preferred?.source || '')
        })
        .catch((error) => {
          if (!cancelled) setLoadError(formatPlatformError(error))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
      return () => { cancelled = true }
    }, [])

    const selected = sources.find((item) => item.source === source)
    async function handleSubmit() {
      if (!source || submitting) return
      setSubmitting(true)
      setFormError('')
      try {
        await onSubmit({ source, targetStatus })
      } catch (error) {
        setFormError(formatPlatformError(error))
        setSubmitting(false)
      }
    }

    return h(
      ModalFrame,
      {
        title: '从文档导入用例',
        subtitle: '读取服务端 docs/bench 下的 JSONL 文档题库，按同一事务批量导入；重复 caseKey 默认跳过',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': 'confirm-import-cases',
            disabled: !source || loading || submitting,
            onClick: handleSubmit,
          }, submitting ? '导入中…' : `导入 ${selected?.count ?? 0} 条用例`),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
        loading ? h('div', { className: 'pa-card-meta' }, '正在读取文档题库目录…') : null,
        loadError ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert' }, loadError) : null,
        !loading && !loadError && sources.length === 0
          ? h('div', { className: 'pa-card-meta' }, '未找到 docs/bench 下的 JSONL 文档题库')
          : null,
        sources.length > 0 ? h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ic-source' }, '文档题库文件'),
          h(
            'select',
            {
              id: 'pa-ic-source',
              className: 'pa-select',
              value: source,
              onChange: (e) => setSource(e.target.value),
            },
            sources.map((item) => h(
              'option',
              { key: item.source, value: item.source },
              `${item.label}（${item.count} 题） · ${item.source}`,
            )),
          ),
          h('span', { className: 'pa-card-meta' }, '语料修订取自每条文档记录的 corpus.revision，并归一化为冻结快照修订标识'),
        ) : null,
        sources.length > 0 ? h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ic-status' }, '导入后状态'),
          h(
            'select',
            {
              id: 'pa-ic-status',
              className: 'pa-select',
              value: targetStatus,
              onChange: (e) => setTargetStatus(e.target.value),
            },
            [
              ['APPROVED', '已通过（APPROVED，可直接组建评测集）'],
              ['IN_REVIEW', '待审核（IN_REVIEW）'],
              ['DRAFT', '草稿（DRAFT）'],
            ].map(([value, label]) => h('option', { key: value, value }, label)),
          ),
          h('span', { className: 'pa-card-meta' }, '文档未提供评分标准时会补充默认规则说明；文档 gate 中无法自动判定的项标记为需要人工复核'),
        ) : null,
        formError ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert', 'data-testid': 'import-cases-error' }, formError) : null,
      ),
    )
  }

  function DeleteCaseModal({ target, onClose, onDelete }) {
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState('')
    async function handleDelete() {
      if (submitting) return
      setSubmitting(true)
      setError('')
      try {
        await onDelete(target.benchmarkCaseId)
      } catch (err) {
        setError(formatPlatformError(err))
        setSubmitting(false)
      }
    }
    return h(
      ModalFrame,
      {
        title: '删除用例',
        subtitle: `${target.caseId}@${target.version} · ${target.title}`,
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-danger',
            'data-action': 'confirm-delete-case',
            disabled: submitting,
            onClick: handleDelete,
          }, submitting ? '删除中…' : '确认删除'),
        ],
      },
      h('div', { className: 'pa-card' },
        h('div', { className: 'pa-field-label' }, '删除后不可恢复'),
        h('div', { className: 'pa-card-meta' }, '如果该用例已被任何评测集（包括草稿）引用，平台会拒绝删除；请先从评测集中移除引用。'),
      ),
      error ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert', 'data-testid': 'delete-case-error' }, error) : null,
    )
  }

  function NewSuiteModal({ cases, initial = null, onClose, onSubmit }) {
    const editing = Boolean(initial)
    const editingDraft = editing && (initial.status === 'DRAFT' || initial.versionNo === 0)
    const approved = cases.filter((c) => c.status === 'APPROVED')
    const [name, setName] = useState(initial?.name || '')
    const [description, setDescription] = useState(initial?.description || '')
    const [purpose, setPurpose] = useState(initial?.purpose || 'REGRESSION')
    const [caseQuery, setCaseQuery] = useState('')
    const [picked, setPicked] = useState(() => (
      editing ? [...new Set(initial?.members || [])] : []
    ))
    const refOf = (c) => `${c.caseId}@${c.version}`
    const query = caseQuery.trim().toLowerCase()
    const tokens = query ? query.split(/\s+/).filter(Boolean) : []
    const matchesQuery = (c) => {
      if (tokens.length === 0) return true
      const id = String(c.caseId || '').toLowerCase()
      const key = String(c.caseKey || '').toLowerCase()
      const title = String(c.title || '').toLowerCase()
      const kind = String(c.kind || c.type || '').toLowerCase()
      return tokens.every((token) => {
        // A single letter is a suite prefix filter (C / I / W / ...), not a title substring.
        if (/^[a-z]$/.test(token)) return id.startsWith(token) || key.startsWith(token)
        return id.includes(token) || key.includes(token) || title.includes(token) || kind.includes(token)
      })
    }
    const filtered = approved.filter(matchesQuery)
    const filteredRefs = filtered.map(refOf)
    const prefixes = [...new Set(approved.map((c) => String(c.caseId || '').split('-')[0]).filter(Boolean))]
    const selectedInFiltered = filteredRefs.filter((ref) => picked.includes(ref)).length
    const allFilteredSelected = filtered.length > 0 && selectedInFiltered === filtered.length
    const selectFiltered = () => setPicked((prev) => [...new Set([...prev, ...filteredRefs])])
    const clearFiltered = () => setPicked((prev) => prev.filter((ref) => !filteredRefs.includes(ref)))
    return h(
      ModalFrame,
      {
        title: editing ? `编辑评测集${editingDraft ? '草稿' : ''} · ${initial.suiteVersionId}` : '发布冻结评测集版本',
        subtitle: editing
          ? (editingDraft ? '仅草稿可编辑；保存后不会自动发布' : '已发布版本不可篡改；保存会生成新的冻结版本，旧版本保持不变')
          : '仅允许选择已审核通过（APPROVED）的用例版本',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': editing ? 'confirm-edit-suite' : 'confirm-new-suite',
            disabled: picked.length === 0,
            onClick: () => onSubmit({
              suiteVersionId: initial?.suiteVersionId,
              name,
              description,
              purpose,
              selectedMembers: picked,
            }),
          }, editingDraft ? '保存修改' : (editing ? `保存并发布新版本（${picked.length} 例）` : `发布版本（${picked.length} 例）`)),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ns-name' }, '评测集名称'),
          h('input', { id: 'pa-ns-name', className: 'pa-input', placeholder: '例如：引用与表格回归集', value: name, onChange: (e) => setName(e.target.value) }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ns-desc' }, '描述（可选）'),
          h('input', { id: 'pa-ns-desc', className: 'pa-input', placeholder: '例如：覆盖引用核验与表格数值回归', value: description, onChange: (e) => setDescription(e.target.value) }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ns-purpose' }, '用途'),
          h(
            'select',
            { id: 'pa-ns-purpose', className: 'pa-select', value: purpose, onChange: (e) => setPurpose(e.target.value) },
            ['REGRESSION', 'RSI_TRAIN', 'RSI_VAL', 'RSI_TEST', 'TRAIN', 'VAL', 'TEST'].map((p) => h('option', { key: p, value: p }, formatSuitePurpose(p))),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('span', { className: 'pa-field-label' }, `勾选纳入冻结快照的已审核用例（已选 ${picked.length} / 已审核 ${approved.length}）`),
          h(
            'div',
            { className: 'pa-actions', style: { marginBottom: '8px', flexWrap: 'wrap', alignItems: 'center' } },
            h('input', {
              id: 'pa-ns-case-filter',
              className: 'pa-input',
              type: 'search',
              placeholder: '按编号或标题筛选，如 C、I、C-0001',
              value: caseQuery,
              'data-testid': 'suite-case-filter',
              style: { flex: '1 1 220px', minWidth: '180px' },
              onChange: (e) => setCaseQuery(e.target.value),
            }),
            prefixes.map((prefix) => {
              const active = query === prefix.toLowerCase()
              return h('button', {
                key: `prefix-${prefix}`,
                type: 'button',
                className: 'pa-chip-btn pa-mono',
                'aria-pressed': active,
                'data-suite-prefix': prefix,
                title: `只看 ${prefix} 类用例`,
                onClick: () => setCaseQuery(active ? '' : prefix),
              }, prefix)
            }),
          ),
          h(
            'div',
            { className: 'pa-actions', style: { marginBottom: '8px', flexWrap: 'wrap', alignItems: 'center' } },
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'data-action': 'select-filtered-cases',
              disabled: filtered.length === 0 || allFilteredSelected,
              onClick: selectFiltered,
            }, `全选筛选结果（${filtered.length}）`),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'data-action': 'clear-filtered-cases',
              disabled: selectedInFiltered === 0,
              onClick: clearFiltered,
            }, '取消筛选结果'),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'data-action': 'clear-all-cases',
              disabled: picked.length === 0,
              onClick: () => setPicked([]),
            }, '清空已选'),
            h('span', { className: 'pa-card-meta' }, `筛选后 ${filtered.length} 条 · 已选 ${picked.length} 条`),
          ),
          h(
            'div',
            { className: 'pa-scope-group' },
            filtered.length === 0
              ? h('span', { className: 'pa-card-meta' }, approved.length === 0 ? '暂无已审核用例' : '没有匹配筛选条件的用例')
              : filtered.map((c) => {
                  const ref = refOf(c)
                  const checked = picked.includes(ref)
                  return h('button', {
                    key: ref,
                    type: 'button',
                    className: 'pa-chip-btn pa-mono',
                    'aria-pressed': checked,
                    onClick: () => setPicked((prev) => (checked ? prev.filter((x) => x !== ref) : [...prev, ref])),
                  }, `${checked ? '✓ ' : ''}${ref}`)
                }),
          ),
        ),
      ),
    )
  }

  function DeleteSuiteModal({ target, onClose, onDelete }) {
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState('')
    async function handleDelete() {
      if (submitting) return
      setSubmitting(true)
      setError('')
      try {
        await onDelete(target.suiteVersionId)
      } catch (err) {
        setError(formatPlatformError(err))
        setSubmitting(false)
      }
    }
    return h(
      ModalFrame,
      {
        title: '删除评测集',
        subtitle: `${target.suiteVersionId} · ${target.name}`,
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-danger',
            'data-action': 'confirm-delete-suite',
            disabled: submitting,
            onClick: handleDelete,
          }, submitting ? '删除中…' : '确认删除'),
        ],
      },
      h('div', { className: 'pa-card' },
        h('div', { className: 'pa-field-label' }, '删除后不可恢复'),
        h('div', { className: 'pa-card-meta' }, '如果评测集已被评测运行、评测基线或 RSI 实验引用，平台会拒绝删除。'),
      ),
      error ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert', 'data-testid': 'delete-suite-error' }, error) : null,
    )
  }

  function NewModelModal({ initial = null, sourceId = '', onClose, onSubmit }) {
    const copying = Boolean(sourceId)
    const savedKey = initial?.apiKeyConfigured === true
    const [displayName, setDisplayName] = useState(initial?.displayName || '')
    const [provider, setProvider] = useState(initial?.provider || 'openai-compatible')
    const [modelId, setModelId] = useState(initial?.modelId || '')
    const [baseUrl, setBaseUrl] = useState(initial?.baseUrl || '')
    const [protocol, setProtocol] = useState(
      initial?.endpointPolicy?.protocol === 'openai-responses' ? 'openai-responses' : 'openai-completions',
    )
    const [apiKey, setApiKey] = useState('')
    const [showKey, setShowKey] = useState(false)
    const [temperature, setTemperature] = useState(String(initial?.parameters?.temperature ?? 0))
    const [revisionLabel, setRevisionLabel] = useState(
      initial?.revisionLabel && initial.revisionLabel !== 'UNPINNED' ? initial.revisionLabel : '',
    )
    const [formError, setFormError] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const canSubmit = !submitting && Boolean(modelId.trim() && baseUrl.trim())

    async function handleSubmit() {
      if (!canSubmit) return
      const trimmedBase = baseUrl.trim()
      if (!/^https?:\/\//i.test(trimmedBase)) {
        setFormError('API Base URL 需以 http:// 或 https:// 开头')
        return
      }
      const temp = Number(temperature)
      if (String(temperature).trim() === '' || Number.isNaN(temp) || temp < 0 || temp > 2) {
        setFormError('temperature 需为 0–2 之间的数字')
        return
      }
      const endpointPolicy = {
        baseUrl: trimmedBase,
        protocol,
      }
      if (protocol === 'openai-responses') {
        endpointPolicy.headers = { ...CODEX_REQUEST_HEADERS }
      }
      const payload = {
        modelMode: 'LOCAL_ENDPOINT',
        provider: provider.trim() || 'openai-compatible',
        modelId: modelId.trim(),
        displayName: displayName.trim() || modelId.trim(),
        revisionLabel: revisionLabel.trim() || 'UNPINNED',
        parameters: { temperature: temp },
        endpointPolicy,
        enabled: true,
      }
      if (apiKey.trim()) payload.endpointPolicy.apiKey = apiKey.trim()
      else if (copying && sourceId && savedKey) payload.reuseApiKeyFromId = sourceId
      setSubmitting(true)
      setFormError('')
      try {
        await onSubmit(payload)
      } catch (error) {
        setFormError(formatPlatformError(error))
        setSubmitting(false)
      }
    }

    return h(
      ModalFrame,
      {
        title: copying ? '复制为新模型配置' : '添加模型配置',
        subtitle: '支持 OpenAI Chat Completions 与 OpenAI Responses（Codex 请求头）；保存后生成不可变模型快照，评测运行会冻结该配置',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': 'confirm-model-config',
            disabled: !canSubmit,
            onClick: handleSubmit,
          }, submitting ? '保存中…' : '保存模型配置'),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-display-name' }, '模型名称（展示用）'),
          h('input', {
            id: 'pa-nm-display-name',
            className: 'pa-input',
            placeholder: '例如：DeepSeek Chat',
            value: displayName,
            onChange: (e) => setDisplayName(e.target.value),
          }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-base-url' }, 'API Base URL'),
          h('input', {
            id: 'pa-nm-base-url',
            className: 'pa-input',
            placeholder: 'https://api.deepseek.com/v1 或 http://host.docker.internal:11434/v1',
            value: baseUrl,
            onChange: (e) => setBaseUrl(e.target.value),
            autoComplete: 'off',
          }),
          h('span', { className: 'pa-card-meta' }, '公网地址需使用 HTTPS；本地/内网地址需部署时加入 PAPER_AGENT_MODEL_ALLOWED_HOSTS'),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-protocol' }, '接口协议'),
          h(
            'select',
            {
              id: 'pa-nm-protocol',
              className: 'pa-input',
              value: protocol,
              onChange: (e) => setProtocol(e.target.value),
            },
            [
              h('option', { key: 'chat', value: 'openai-completions' }, 'OpenAI Chat Completions（默认）'),
              h('option', { key: 'responses', value: 'openai-responses' }, 'OpenAI Responses + Codex 请求头（AgentRouter 等）'),
            ],
          ),
          h('span', { className: 'pa-card-meta' }, 'Responses 协议调用 /v1/responses，并附带 Originator、User-Agent、Version 三个 Codex 请求头'),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-model-id' }, '模型 ID'),
          h('input', {
            id: 'pa-nm-model-id',
            className: 'pa-input',
            placeholder: '例如：deepseek-chat 或 qwen2.5:32b',
            value: modelId,
            onChange: (e) => setModelId(e.target.value),
            autoComplete: 'off',
          }),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-api-key' }, 'API 密钥'),
          h(
            'div',
            { className: 'pa-key-row' },
            h('input', {
              id: 'pa-nm-api-key',
              className: 'pa-input',
              type: showKey ? 'text' : 'password',
              placeholder: copying && savedKey
                ? `已保存 ${initial?.apiKeyPreview || 'API 密钥'}，留空则沿用`
                : '留空表示该端点不需要 API 密钥',
              value: apiKey,
              onChange: (e) => setApiKey(e.target.value),
              autoComplete: 'new-password',
              spellCheck: false,
            }),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'data-action': 'toggle-model-key',
              'aria-pressed': showKey,
              onClick: () => setShowKey((prev) => !prev),
            }, showKey ? '隐藏密钥' : '显示密钥'),
          ),
          h('span', { className: 'pa-card-meta' }, '密钥只写不读：保存后服务端仅返回脱敏预览，不会回显明文'),
        ),
        h(
          'div',
          { className: 'pa-form-grid pa-model-advanced' },
          h(
            'div',
            { className: 'pa-field' },
            h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-provider' }, '供应商标识'),
            h('input', {
              id: 'pa-nm-provider',
              className: 'pa-input',
              placeholder: 'openai-compatible',
              value: provider,
              onChange: (e) => setProvider(e.target.value),
            }),
          ),
          h(
            'div',
            { className: 'pa-field' },
            h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-temperature' }, 'temperature（固定生成参数）'),
            h('input', {
              id: 'pa-nm-temperature',
              className: 'pa-input',
              type: 'number',
              min: '0',
              max: '2',
              step: '0.1',
              value: temperature,
              onChange: (e) => setTemperature(e.target.value),
            }),
          ),
          h(
            'div',
            { className: 'pa-field' },
            h('label', { className: 'pa-field-label', htmlFor: 'pa-nm-revision' }, '修订标签（可选）'),
            h('input', {
              id: 'pa-nm-revision',
              className: 'pa-input',
              placeholder: '留空标记为 UNPINNED',
              value: revisionLabel,
              onChange: (e) => setRevisionLabel(e.target.value),
            }),
          ),
        ),
        formError ? h('div', { className: 'pa-badge pa-badge-error', role: 'alert', 'data-testid': 'model-config-error' }, formError) : null,
      ),
    )
  }

  function TrendChart({ points, onSelectRun }) {
    if (!points.length) {
      return h('div', { className: 'pa-card-meta' }, '当前范围暂无可判定运行，无法绘制趋势。')
    }
    const width = 560
    const height = 186
    const padL = 46
    const padR = 56
    const padT = 18
    const padB = 30
    const chartW = width - padL - padR
    const chartH = height - padT - padB
    const minY = 50
    const maxY = 100
    const toX = (idx) => (points.length === 1 ? padL + chartW / 2 : padL + (idx / (points.length - 1)) * chartW)
    const toY = (val) => {
      const clamped = Math.max(minY, Math.min(maxY, val))
      return padT + ((maxY - clamped) / (maxY - minY)) * chartH
    }
    const coords = points.map((p, idx) => ({ ...p, x: toX(idx), y: toY(p.passRate) }))
    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')
    const areaPath = coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + chartH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + chartH).toFixed(1)} Z`
      : ''

    return h(
      'svg',
      {
        className: 'pa-chart-svg',
        viewBox: `0 0 ${width} ${height}`,
        role: 'img',
        'aria-label': '通过率趋势图',
      },
      [60, 70, 80, 90, 100].map((tick) => {
        const y = toY(tick)
        return h(
          'g',
          { key: tick },
          h('line', { x1: padL, y1: y, x2: width - padR, y2: y, className: 'pa-chart-grid' }),
          h('text', { x: 4, y: y + 4, className: 'pa-chart-label' }, `${tick}%`),
        )
      }),
      areaPath ? h('path', { d: areaPath, className: 'pa-chart-area' }) : null,
      coords.length > 1 ? h('path', { d: linePath, className: 'pa-chart-line' }) : null,
      coords.map((pt) => h(
        'g',
        { key: pt.runId },
        h('circle', {
          cx: pt.x,
          cy: pt.y,
          r: 5,
          tabIndex: 0,
          role: 'button',
          'aria-label': `打开 ${pt.label} 运行 ${pt.runId}（通过率 ${Number(pt.passRate).toFixed(1)}%）`,
          className: 'pa-chart-dot',
          'data-trend-run': pt.runId,
          onClick: () => onSelectRun(pt.runId),
          onKeyDown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              if (typeof e.preventDefault === 'function') e.preventDefault()
              onSelectRun(pt.runId)
            }
          },
        }, h('title', null, `${pt.label} · ${pt.runId} · ${Number(pt.passRate).toFixed(1)}%`)),
        h('text', {
          x: pt.x,
          y: height - 8,
          textAnchor: 'middle',
          className: 'pa-chart-label',
        }, pt.shortLabel),
      )),
    )
  }

  return function BenchmarkConsolePanel({ sessionStore }) {
    const fallbackStoreRef = useRef({})
    const store = sessionStore || fallbackStoreRef.current

    const [agents, setAgents] = usePersistedState(store, 'agents', () => (seedDemoData ? cloneInitial(INITIAL_AGENTS) : []))
    const [cases, setCases] = usePersistedState(store, 'cases', () => (seedDemoData ? cloneInitial(INITIAL_CASES) : []))
    const [suites, setSuites] = usePersistedState(store, 'suites', () => (seedDemoData ? cloneInitial(INITIAL_SUITES) : []))
    const [modelDeployments, setModelDeployments] = usePersistedState(
      store, 'modelDeployments', () => (seedDemoData ? cloneInitial(INITIAL_MODEL_DEPLOYMENTS) : []),
    )
    const [runs, setRuns] = usePersistedState(store, 'runs', () => [])
    const [baselines, setBaselines] = usePersistedState(store, 'baselines', () => (seedDemoData ? cloneInitial(INITIAL_BASELINES) : {}))
    const [feedbacks, setFeedbacks] = usePersistedState(store, 'feedbacks', () => (seedDemoData ? cloneInitial(INITIAL_FEEDBACK) : []))
    const [rsiList, setRsiList] = useState([])
    const [rsiError, setRsiError] = useState('')
    const [rsiLoading, setRsiLoading] = useState(false)
    const [rsiDetail, setRsiDetail] = useState(null)
    const [rsiDetailError, setRsiDetailError] = useState('')

    const [entryMode, setEntryMode] = usePersistedState(store, 'entryMode', 'agent')
    const [selectedAgentKey, setSelectedAgentKey] = usePersistedState(store, 'selectedAgentKey', 'paper-agent')
    const [selectedSuiteId, setSelectedSuiteId] = usePersistedState(store, 'selectedSuiteId', seedDemoData ? 'SV-2026.12-03' : '')
    const [selectedModelDeploymentId, setSelectedModelDeploymentId] = usePersistedState(
      store,
      'selectedModelDeploymentId',
      modelDeployments[0]?.modelDeploymentId || '',
    )
    const [activeTab, setActiveTab] = usePersistedState(store, 'activeTab', 'overview')
    const [trendWindow, setTrendWindow] = usePersistedState(store, 'trendWindow', '14d')

    const [caseFilter, setCaseFilter] = usePersistedState(store, 'caseFilter', 'ALL')
    const [caseSearch, setCaseSearch] = usePersistedState(store, 'caseSearch', '')
    const [runFilter, setRunFilter] = usePersistedState(store, 'runFilter', 'ALL')
    const [expandedSuites, setExpandedSuites] = usePersistedState(store, 'expandedSuites', () => (seedDemoData ? { 'SV-2026.12-03': true } : {}))

    const [compareBaseId, setCompareBaseId] = usePersistedState(store, 'compareBaseId', seedDemoData ? 'RUN-2409' : '')
    const [compareCandId, setCompareCandId] = usePersistedState(store, 'compareCandId', seedDemoData ? 'RUN-2411' : '')
    const [compareCatFilter, setCompareCatFilter] = usePersistedState(store, 'compareCatFilter', 'ALL')
    const [fbFilter, setFbFilter] = usePersistedState(store, 'fbFilter', 'ALL')

    const [modal, setModal] = useState(null)
    const [toast, setToast] = useState('')
    const [platformStatus, setPlatformStatus] = useState('loading')
    const [platformError, setPlatformError] = useState('')
    const [currentRunDetail, setCurrentRunDetail] = useState(null)
    const [runDetailError, setRunDetailError] = useState('')
    const [reviewDrafts, setReviewDrafts] = useState({})
    const [expandedResults, setExpandedResults] = useState({})
    const [evidencePreview, setEvidencePreview] = useState(null)
    const runDetailSeqRef = useRef(0)
    const rsiDetailSeqRef = useRef(0)
    const evidenceSeqRef = useRef(0)
    const previewUrlRef = useRef(null)

    function revokePreviewUrl(url) {
      if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(url) } catch { /* ignore */ }
      }
    }

    function updateEvidencePreview(next) {
      const prevUrl = previewUrlRef.current
      const nextUrl = next?.downloadUrl || null
      if (prevUrl && prevUrl !== nextUrl) revokePreviewUrl(prevUrl)
      previewUrlRef.current = nextUrl
      setEvidencePreview(next)
    }

    useEffect(() => () => {
      revokePreviewUrl(previewUrlRef.current)
      previewUrlRef.current = null
    }, [])

    function showToast(text) {
      setToast(text)
    }

    async function platformRequest(path, options = {}) {
      const { headers: extraHeaders, ...restOptions } = options
      const response = await fetch(path, {
        credentials: 'same-origin',
        ...restOptions,
        headers: {
          accept: 'application/json',
          ...(restOptions.body ? { 'content-type': 'application/json' } : {}),
          ...(extraHeaders || {}),
        },
      })
      const text = await response.text()
      let payload = null
      try { payload = text ? JSON.parse(text) : null } catch { payload = text }
      if (!response.ok) {
        const message = payload && typeof payload === 'object'
          ? (payload.detail || payload.title || payload.message || `请求失败（${response.status}）`)
          : (payload || `请求失败（${response.status}）`)
        const error = new Error(message)
        error.status = response.status
        error.payload = payload
        throw error
      }
      return payload
    }

    async function loadRuns(query = '') {
      try {
        const suffix = query ? `&${query}` : ''
        const page = await platformRequest(`/paper-agent-platform/benchmark-runs?limit=200&runPurpose=REGRESSION${suffix}`)
        setRuns(filterRegressionRuns((page?.items || []).map(adaptPlatformRun)))
        return page
      } catch (error) {
        if (error?.status !== 404) throw error
        return null
      }
    }

    async function loadRunDetail(runId, includeResults = true) {
      const seq = ++runDetailSeqRef.current
      try {
        const detail = await platformRequest(
          `/paper-agent-platform/benchmark-runs/${encodeURIComponent(runId)}${includeResults ? '' : '?includeResults=false'}`,
        )
        const adapted = adaptPlatformRun(detail)
        if (seq === runDetailSeqRef.current) {
          setCurrentRunDetail(adapted)
          setRunDetailError('')
        }
        return adapted
      } catch (error) {
        if (seq === runDetailSeqRef.current) {
          setRunDetailError(formatPlatformError(error))
        }
        throw error
      }
    }

    async function loadRsiExperiments() {
      try {
        const page = await platformRequest('/paper-agent-platform/rsi-experiments?limit=200')
        const items = Array.isArray(page?.items) ? page.items : (Array.isArray(page) ? page : [])
        setRsiList(items.map(normalizeRsiExperiment))
        setRsiError('')
        return items
      } catch (error) {
        // Keep last successful list on transient failure so active polling can recover (specs/009).
        setRsiError(formatPlatformError(error))
        return null
      } finally {
        setRsiLoading(false)
      }
    }

    async function loadRsiDetail(expId) {
      const seq = ++rsiDetailSeqRef.current
      try {
        const detail = await platformRequest(`/paper-agent-platform/rsi-experiments/${encodeURIComponent(expId)}`)
        const normalized = normalizeRsiExperiment(detail)
        if (seq === rsiDetailSeqRef.current) {
          setRsiDetail(normalized)
          setRsiDetailError('')
        }
        return normalized
      } catch (error) {
        if (seq === rsiDetailSeqRef.current) {
          setRsiDetail(null)
          setRsiDetailError(formatPlatformError(error))
        }
        throw error
      }
    }

    async function refreshPlatformData() {
      setPlatformStatus('loading')
      setPlatformError('')
      try {
        const [casePage, suitePage, agentPage, modelPage] = await Promise.all([
          platformRequest('/paper-agent-platform/benchmark-cases?limit=200'),
          platformRequest('/paper-agent-platform/benchmark-suites?limit=200'),
          platformRequest('/paper-agent-platform/agents'),
          platformRequest('/paper-agent-platform/model-deployments?enabled=true'),
        ])
        setCases((casePage?.items || []).map(adaptPlatformCase))
        // Draft rows are editable containers, not published suite versions; keep them out of
        // the version picker and suite cards while retaining their IDs for future editing.
        setSuites((suitePage?.items || [])
          .filter((suite) => suite?.status !== 'DRAFT' && (suite?.versionNo ?? 1) > 0)
          .map(adaptPlatformSuite))
        setAgents(normalizeAgents(agentPage?.items || []))
        setModelDeployments(normalizeModelDeployments(modelPage?.items || []))
        await loadRuns().catch(() => {})
        setPlatformStatus('connected')
      } catch (error) {
        setPlatformStatus('unavailable')
        setPlatformError(error instanceof Error ? error.message : String(error))
      }
    }

    useEffect(() => {
      refreshPlatformData()
    }, [])

    useEffect(() => {
      if (!toast || typeof setTimeout !== 'function') return undefined
      const timer = setTimeout(() => setToast(''), 3200)
      return () => clearTimeout(timer)
    }, [toast])

    const activeInList = runs.some((r) => isActiveRunStatus(r.status))
    const modalRunId = modal?.type === 'run' ? modal.runId : null
    const activeDetail = Boolean(
      modalRunId && currentRunDetail?.runId === modalRunId && isActiveRunStatus(currentRunDetail.status),
    )
    useEffect(() => {
      if (activeTab !== 'runs' || (!activeInList && !activeDetail) || typeof setTimeout !== 'function') {
        return undefined
      }
      let cancelled = false
      let timer = null
      const tick = async () => {
        if (cancelled) return
        try { await loadRuns() } catch { /* ignore transient polling error */ }
        if (!cancelled && modalRunId) {
          try { await loadRunDetail(modalRunId) } catch { /* surfaced via runDetailError */ }
        }
        if (!cancelled) timer = setTimeout(tick, 3000)
      }
      timer = setTimeout(tick, 3000)
      return () => {
        cancelled = true
        if (timer !== null) clearTimeout(timer)
      }
    }, [activeTab, activeInList, activeDetail, modalRunId])

    useEffect(() => {
      evidenceSeqRef.current += 1
      updateEvidencePreview(null)
      setExpandedResults({})
      setRunDetailError('')
      if (modalRunId && (!currentRunDetail || currentRunDetail.runId !== modalRunId)) {
        loadRunDetail(modalRunId).catch(() => {})
      }
      if (!modalRunId && currentRunDetail) {
        runDetailSeqRef.current += 1
        setCurrentRunDetail(null)
      }
    }, [modalRunId])

    useEffect(() => {
      if (activeTab !== 'rsi') return undefined
      setRsiLoading(true)
      setRsiError('')
      loadRsiExperiments()
      return undefined
    }, [activeTab])

    const activeRsiInList = rsiList.some(isActiveRsiExperiment)
    const modalRsiId = modal?.type === 'rsi' ? modal.expId : null
    const activeRsiDetail = Boolean(
      modalRsiId && rsiDetail?.id === modalRsiId && isActiveRsiExperiment(rsiDetail),
    )
    useEffect(() => {
      if (activeTab !== 'rsi' || (!activeRsiInList && !activeRsiDetail) || typeof setTimeout !== 'function') {
        return undefined
      }
      let cancelled = false
      let timer = null
      const tick = async () => {
        if (cancelled) return
        try { await loadRsiExperiments() } catch { /* keep previous list */ }
        if (!cancelled && modalRsiId) {
          try { await loadRsiDetail(modalRsiId) } catch { /* surfaced via rsiDetailError */ }
        }
        if (!cancelled) timer = setTimeout(tick, 3000)
      }
      timer = setTimeout(tick, 3000)
      return () => {
        cancelled = true
        if (timer !== null) clearTimeout(timer)
      }
    }, [activeTab, activeRsiInList, activeRsiDetail, modalRsiId])

    useEffect(() => {
      if (modalRsiId && (!rsiDetail || rsiDetail.id !== modalRsiId)) {
        setRsiDetailError('')
        loadRsiDetail(modalRsiId).catch(() => {})
      }
      if (!modalRsiId && (rsiDetail || rsiDetailError)) {
        rsiDetailSeqRef.current += 1
        setRsiDetail(null)
        setRsiDetailError('')
      }
    }, [modalRsiId])

    useEffect(() => {
      const pendingIds = new Set(
        (currentRunDetail?.caseResults || []).filter((item) => item.verdict === 'PENDING_REVIEW').map((item) => item.resultId),
      )
      setReviewDrafts((prev) => {
        const keys = Object.keys(prev)
        const stale = keys.filter((key) => !pendingIds.has(key))
        return stale.length === 0 ? prev : Object.fromEntries(keys.filter((key) => pendingIds.has(key)).map((key) => [key, prev[key]]))
      })
    }, [currentRunDetail])

    const compatibleSuites = useMemo(
      () => getCompatibleSuites(suites, selectedAgentKey),
      [suites, selectedAgentKey],
    )
    const compatibleAgents = useMemo(
      () => getCompatibleAgents(agents, suites, selectedSuiteId),
      [agents, suites, selectedSuiteId],
    )

    function pickAgent(nextAgentKey) {
      setSelectedAgentKey(nextAgentKey)
      const compat = getCompatibleSuites(suites, nextAgentKey)
      if (compat.length > 0 && !compat.some((s) => s.suiteVersionId === selectedSuiteId)) {
        setSelectedSuiteId(compat[0].suiteVersionId)
      }
    }

    function pickSuite(nextSuiteId) {
      setSelectedSuiteId(nextSuiteId)
      const compat = getCompatibleAgents(agents, suites, nextSuiteId)
      if (compat.length > 0 && !compat.some((a) => a.agentKey === selectedAgentKey)) {
        setSelectedAgentKey(compat[0].agentKey)
      }
    }

    const activeAgent = agents.find((a) => a.agentKey === selectedAgentKey) || agents[0] || {
      agentKey: "",
      name: "暂无 Agent 发布",
      activeRelease: "",
    }
    const activeSuite = suites.find((s) => s.suiteVersionId === selectedSuiteId) || suites[0] || {
      suiteVersionId: '',
      name: '暂无评测集',
      purpose: 'REGRESSION',
      corpusRev: '',
      totalCases: 0,
      agents: [],
      members: [],
    }
    const activeModelDeployment = modelDeployments.find(
      (deployment) => deployment.modelDeploymentId === selectedModelDeploymentId,
    ) || modelDeployments[0] || { modelDeploymentId: "", displayName: "暂无可用模型" }
    const currentScopeKey = scopeKey(activeAgent.agentKey, activeSuite.suiteVersionId, activeModelDeployment.modelDeploymentId)

    const scopedRuns = useMemo(
      () => runs.filter((r) => (
        r.agentKey === activeAgent.agentKey
        && r.suiteVersionId === activeSuite.suiteVersionId
        && r.modelDeploymentId === activeModelDeployment.modelDeploymentId
      )),
      [runs, activeAgent.agentKey, activeSuite.suiteVersionId, activeModelDeployment.modelDeploymentId],
    )

    const latestDecidableRun = useMemo(
      () => scopedRuns.find((r) => canSetBaseline(r)) || null,
      [scopedRuns],
    )
    const latestMetrics = latestDecidableRun ? computeRunMetrics(latestDecidableRun) : null
    const runningInScope = scopedRuns.filter((r) => r.status === 'RUNNING' || r.status === 'QUEUED')
    const baselineRunId = baselines[currentScopeKey] || null
    const baselineRun = runs.find((r) => r.runId === baselineRunId) || null
    const baselineMetrics = baselineRun ? computeRunMetrics(baselineRun) : null

    const totalPendingReviews = useMemo(
      () => runs.reduce((acc, r) => acc + computeRunMetrics(r).needsReview, 0),
      [runs],
    )
    const pendingFeedbackCount = useMemo(
      () => feedbacks.filter((f) => f.status === 'PENDING').length,
      [feedbacks],
    )

    const trendPoints = useMemo(() => {
      if (entryMode === 'agent') {
        const list = compatibleSuites.map((suite) => {
          const run = runs.find(
            (r) => r.agentKey === selectedAgentKey
              && r.suiteVersionId === suite.suiteVersionId
              && r.modelDeploymentId === activeModelDeployment.modelDeploymentId
              && canSetBaseline(r),
          )
          if (!run) return null
          const rawRate = run.passRate !== undefined && run.passRate !== null ? Number(run.passRate) : null
          if (rawRate === null || Number.isNaN(rawRate)) return null
          return {
            runId: run.runId,
            label: `${suite.suiteVersionId} ${suite.name}`,
            shortLabel: String(suite.suiteVersionId).replace('SV-2026.', ''),
            passRate: rawRate * 100,
          }
        }).filter((p) => p && p.passRate !== null && !Number.isNaN(p.passRate))
        return trendWindow === '14d' ? list.slice(0, 3) : list
      }
      return compatibleAgents.map((ag) => {
        const run = runs.find(
          (r) => r.agentKey === ag.agentKey
            && r.suiteVersionId === selectedSuiteId
            && r.modelDeploymentId === activeModelDeployment.modelDeploymentId
            && canSetBaseline(r),
        )
        if (!run) return null
        const rawRate = run.passRate !== undefined && run.passRate !== null ? Number(run.passRate) : null
        if (rawRate === null || Number.isNaN(rawRate)) return null
        return {
          runId: run.runId,
          label: `${ag.name} ${ag.activeRelease}`,
          shortLabel: ag.name,
          passRate: rawRate * 100,
        }
      }).filter((p) => p && p.passRate !== null && !Number.isNaN(p.passRate))
    }, [entryMode, compatibleSuites, compatibleAgents, runs, selectedAgentKey, selectedSuiteId, activeModelDeployment.modelDeploymentId, trendWindow])

    // ── Mutation Handlers (In-Memory Stage 1 State) ──

    async function handleCreateRun({ agentReleaseId, modelDeploymentId, benchmarkSuiteId, idempotencyKey, runtimeProfile }) {
      try {
        const created = await platformRequest('/paper-agent-platform/benchmark-runs', {
          method: 'POST',
          body: JSON.stringify({
            agentReleaseId,
            modelDeploymentId,
            benchmarkSuiteId,
            idempotencyKey,
            ...(runtimeProfile ? { runtimeProfile } : {}),
          }),
        })
        const createdId = created?.id || created?.runId
        await loadRuns().catch(() => {})
        setRunFilter('ALL')
        setActiveTab('runs')
        setCurrentRunDetail(null)
        if (createdId) setModal({ type: 'run', runId: createdId })
        else setModal(null)
        showToast(`已提交评测运行 ${createdId}（状态：${created?.status || 'QUEUED'}）`)
        return created
      } catch (error) {
        showToast(formatPlatformError(error))
        throw error
      }
    }

    async function handleCreateModel(payload) {
      try {
        const created = await platformRequest('/paper-agent-platform/model-deployments', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        const normalized = normalizeModelDeployments([created])[0]
        if (normalized) {
          setModelDeployments((prev) => [
            normalized,
            ...prev.filter((item) => item.modelDeploymentId !== normalized.modelDeploymentId),
          ])
          setSelectedModelDeploymentId(normalized.modelDeploymentId)
        }
        setModal(null)
        showToast(`模型配置已保存：${normalized?.displayName || payload.displayName || payload.modelId}，已设为当前评测模型`)
        return created
      } catch (error) {
        showToast(formatPlatformError(error))
        throw error
      }
    }

    async function handleCancelRun(runId) {
      try {
        await platformRequest(`/paper-agent-platform/benchmark-runs/${encodeURIComponent(runId)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({}),
        })
        await loadRuns().catch(() => {})
        if (modalRunId === runId) await loadRunDetail(runId).catch(() => {})
        showToast(`已请求取消评测运行 ${runId}（已产生的结果会保留）`)
      } catch (error) {
        showToast(formatPlatformError(error))
      }
    }

    async function handleRerun(run) {
      const runId = run?.runId || run?.id
      if (!runId) return
      try {
        const created = await platformRequest(
          `/paper-agent-platform/benchmark-runs/${encodeURIComponent(runId)}/rerun`,
          { method: 'POST', body: JSON.stringify({}) },
        )
        const createdId = created?.id || created?.runId
        await loadRuns().catch(() => {})
        setModal({ type: 'run', runId: createdId })
        showToast(`已按原配置发起复跑：新运行 ${createdId}（关联原运行 ${runId}）`)
        return created
      } catch (error) {
        showToast(formatPlatformError(error))
        return null
      }
    }

    async function handleManualReview(runId, resultId, verdict, reason) {
      const trimmed = String(reason || '').trim()
      if (!trimmed) {
        showToast('请填写复核理由')
        return
      }
      try {
        await platformRequest(
          `/paper-agent-platform/benchmark-runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(resultId)}/review`,
          { method: 'PUT', body: JSON.stringify({ verdict, reason: trimmed }) },
        )
        setReviewDrafts((prev) => {
          const next = { ...prev }
          delete next[resultId]
          return next
        })
        await loadRuns().catch(() => {})
        const refreshed = await loadRunDetail(runId).catch(() => null)
        showToast(refreshed?.status === 'COMPLETED'
          ? '复核已保存，本次运行已全部完成'
          : `已保存人工复核：${resultId} → ${verdict === 'PASSED' ? '通过' : '未通过'}`)
      } catch (error) {
        if (error?.status === 409) {
          showToast('该结果已被复核或运行状态已变化')
          await loadRunDetail(runId).catch(() => {})
        } else {
          showToast(formatPlatformError(error))
        }
      }
    }

    async function handleViewEvidence(runId, resultId, evidenceId) {
      const seq = ++evidenceSeqRef.current
      updateEvidencePreview({ state: 'loading', evidenceId })
      try {
        const response = await fetch(
          `/paper-agent-platform/benchmark-runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(resultId)}/evidence/${encodeURIComponent(evidenceId)}`,
          { credentials: 'same-origin', headers: { accept: 'application/json, text/plain, */*' } },
        )
        if (seq !== evidenceSeqRef.current) return
        if (!response.ok) {
          const errText = await response.text()
          if (seq !== evidenceSeqRef.current) return
          let message = '证据不存在或已被清理'
          try {
            const parsed = JSON.parse(errText)
            if (parsed?.detail) message += `：${parsed.detail}`
          } catch { /* keep default message */ }
          updateEvidencePreview({ state: 'error', evidenceId, message })
          return
        }
        const contentType = (response.headers?.get?.('content-type') || '').toLowerCase()
        const disposition = (response.headers?.get?.('content-disposition') || '').toLowerCase()
        const sha256 = response.headers?.get?.('x-paper-agent-evidence-sha256') || ''
        const isBinary = disposition.includes('attachment')
          || contentType.includes('application/octet-stream')
          || (contentType && !contentType.includes('json') && !contentType.startsWith('text/'))
        if (isBinary) {
          let downloadUrl = null
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            try {
              const blob = typeof response.blob === 'function'
                ? await response.blob()
                : new Blob([await response.arrayBuffer()], { type: contentType || 'application/octet-stream' })
              if (seq !== evidenceSeqRef.current) return
              downloadUrl = URL.createObjectURL(blob)
            } catch { downloadUrl = null }
          }
          if (seq !== evidenceSeqRef.current) {
            revokePreviewUrl(downloadUrl)
            return
          }
          updateEvidencePreview({
            state: 'binary', evidenceId, contentType, sha256, downloadUrl,
            message: `二进制附件（${contentType || 'application/octet-stream'}）${sha256 ? ` · sha256 ${sha256.slice(0, 12)}…` : ''}`,
          })
          return
        }
        const text = await response.text()
        if (seq !== evidenceSeqRef.current) return
        let content = text
        if (contentType.includes('application/json')) {
          try { content = JSON.stringify(JSON.parse(text), null, 2) } catch { content = text }
        }
        updateEvidencePreview({ state: 'ready', evidenceId, contentType, sha256, content })
      } catch (error) {
        if (seq !== evidenceSeqRef.current) return
        updateEvidencePreview({ state: 'error', evidenceId, message: `证据读取失败：${formatPlatformError(error)}` })
      }
    }

    function handleSetBaseline() {
      showToast('基线管理与回归对照图表将在 R17/R18 提供，本批不在浏览器内存中写入假基线')
    }

    async function handleCaseStatus(caseKeyOrId, nextStatus) {
      const item = cases.find((c) => c.benchmarkCaseId === caseKeyOrId || c.caseId === caseKeyOrId)
      const benchmarkCaseId = item?.benchmarkCaseId || caseKeyOrId
      if (platformStatus !== 'connected') {
        showToast(`平台未连接，无法更新用例 ${benchmarkCaseId}`)
        return
      }
      try {
        if (nextStatus === 'IN_REVIEW') {
          await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}/submit`, { method: 'POST' })
        } else if (nextStatus === 'APPROVED') {
          await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}/review`, {
            method: 'PUT',
            body: JSON.stringify({ decision: 'APPROVED', reason: '维护台审核通过' }),
          })
        } else if (nextStatus === 'CHANGES_REQUESTED') {
          await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}/review`, {
            method: 'PUT',
            body: JSON.stringify({ decision: 'CHANGES_REQUESTED', reason: '维护台退回修改' }),
          })
        } else {
          throw new Error(`不支持的用例状态：${nextStatus}`)
        }
        await refreshPlatformData()
        showToast(`用例 ${benchmarkCaseId} 状态已更新为 ${formatCaseStatus(nextStatus).label}`)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }

    async function handleCreateCase({ title, type, prompt, rubric }) {
      if (platformStatus !== 'connected') {
        showToast('平台未连接，无法新建用例；请先启动 Spring 平台后端')
        return
      }
      try {
        const payload = toCreateCasePayload({ title, type, prompt, rubric })
        const created = await platformRequest('/paper-agent-platform/benchmark-cases', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        const adapted = adaptPlatformCase(created)
        if (adapted.benchmarkCaseId) {
          await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(adapted.benchmarkCaseId)}/submit`, { method: 'POST' })
        }
        await refreshPlatformData()
        setModal(null)
        showToast(`已新建用例 ${adapted.benchmarkCaseId} 并保存到数据库，状态：待审核`)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }

    async function handleImportCases({ source, targetStatus }) {
      if (platformStatus !== 'connected') {
        throw new Error('平台未连接，无法导入用例；请先启动 Spring 平台后端')
      }
      const result = await platformRequest('/paper-agent-platform/benchmark-cases/import', {
        method: 'POST',
        body: JSON.stringify({ source, targetStatus }),
      })
      await refreshPlatformData()
      setModal(null)
      const statusText = targetStatus === 'APPROVED' ? '已通过' : (targetStatus === 'IN_REVIEW' ? '待审核' : '草稿')
      showToast(`已从 ${source} 导入 ${result?.imported ?? 0} 条用例，跳过 ${result?.skipped ?? 0} 条，状态：${statusText}`)
    }

    async function handleDeleteCase(benchmarkCaseId) {
      if (platformStatus !== 'connected') {
        throw new Error('平台未连接，无法删除用例；请先启动 Spring 平台后端')
      }
      await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}`, {
        method: 'DELETE',
      })
      await refreshPlatformData()
      setModal(null)
      showToast(`已删除用例 ${benchmarkCaseId}`)
    }

    async function handleUpdateCase(caseKeyOrId, { title, type, prompt, rubric }) {
      const item = cases.find((c) => c.benchmarkCaseId === caseKeyOrId || c.caseId === caseKeyOrId)
      if (!item) {
        showToast(`未找到用例 ${caseKeyOrId}`)
        return
      }
      if (!isCaseEditable(item)) {
        showToast('仅草稿或需修改的用例可编辑；待审核或已通过用例已锁定')
        return
      }
      if (platformStatus !== 'connected') {
        showToast(`平台未连接，无法编辑用例 ${item.caseId || caseKeyOrId}`)
        return
      }
      try {
        const benchmarkCaseId = item.benchmarkCaseId || caseKeyOrId
        const updated = await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}`, {
          method: 'PUT',
          body: JSON.stringify(toUpdateCasePayload(item, { title, type, prompt, rubric })),
        })
        await refreshPlatformData()
        setModal(null)
        const nextStatus = adaptPlatformCase(updated).status || item.status
        showToast(`已保存用例 ${item.caseId || benchmarkCaseId} 的修改，当前状态：${formatCaseStatus(nextStatus).label}`)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }

    async function handlePublishSuite({ name, description, purpose, selectedMembers }) {
      if (platformStatus !== 'connected') {
        showToast('平台未连接，无法发布评测集；请先启动 Spring 平台后端')
        return
      }
      try {
        const suiteName = name.trim() || '自定义冻结评测集'
        const selectedCases = selectedMembers
          .map((ref) => cases.find((item) => `${item.caseId}@${item.version}` === ref))
          .filter(Boolean)
        const corpusRevisions = new Set(selectedCases
          .map((item) => item.corpusRevisionId || item.corpusRev)
          .filter(Boolean))
        if (corpusRevisions.size > 1) {
          showToast('所选用例来自不同语料修订，无法发布为同一评测集')
          return
        }
        const corpusRevisionId = [...corpusRevisions][0] || 'transferattack-wiki@706a2d4'
        const draft = await platformRequest('/paper-agent-platform/benchmark-suites', {
          method: 'POST',
          body: JSON.stringify({
            name: suiteName,
            description: description.trim() || `维护台发布，包含 ${selectedMembers.length} 条已审核用例`,
          }),
        })
        const draftId = draft?.benchmarkSuiteId
        if (!draftId) throw new Error('平台未返回评测集草稿 ID')
        const published = await platformRequest(
          `/paper-agent-platform/benchmark-suites/${encodeURIComponent(draftId)}/versions`,
          {
            method: 'POST',
            body: JSON.stringify({
              purpose,
              corpusRevisionId,
              caseIds: selectedMembers,
              compatibleAgents: [],
            }),
          },
        )
        await refreshPlatformData()
        if (published?.benchmarkSuiteId) setSelectedSuiteId(published.benchmarkSuiteId)
        setActiveTab('suites')
        setModal(null)
        showToast(`已发布冻结评测集版本 ${published?.benchmarkSuiteId || draftId}（含 ${selectedMembers.length} 条用例）`)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }

    async function handleUpdateSuite({ suiteVersionId, name, description, purpose, selectedMembers }) {
      if (platformStatus !== 'connected') {
        showToast('平台未连接，无法编辑评测集；请先启动 Spring 平台后端')
        return
      }
      try {
        const suiteName = name.trim() || '未命名评测集'
        const existing = suites.find((item) => item.suiteVersionId === suiteVersionId)
        const selectedCases = selectedMembers
          .map((ref) => cases.find((item) => `${item.caseId}@${item.version}` === ref))
          .filter(Boolean)
        const corpusRevisions = new Set(selectedCases
          .map((item) => item.corpusRevisionId || item.corpusRev)
          .filter(Boolean))
        if (corpusRevisions.size > 1) {
          showToast('所选用例来自不同语料修订，无法保存为同一评测集')
          return
        }
        const isDraft = existing?.status === 'DRAFT' || existing?.versionNo === 0
        let saved
        if (isDraft) {
          saved = await platformRequest(
            `/paper-agent-platform/benchmark-suites/${encodeURIComponent(suiteVersionId)}`,
            {
              method: 'PUT',
              body: JSON.stringify({
                name: suiteName,
                description: description.trim() || null,
                caseIds: selectedMembers,
                compatibleAgents: existing?.agents || [],
              }),
            },
          )
        } else {
          const corpusRevisionId = [...corpusRevisions][0] || existing?.corpusRevisionId || ''
          if (!corpusRevisionId) {
            showToast('所选用例缺少语料修订信息，无法发布新版本')
            return
          }
          saved = await platformRequest(
            `/paper-agent-platform/benchmark-suites/${encodeURIComponent(suiteVersionId)}/versions`,
            {
              method: 'POST',
              body: JSON.stringify({
                purpose: purpose || existing?.purpose || 'REGRESSION',
                corpusRevisionId,
                caseIds: selectedMembers,
                compatibleAgents: existing?.agents || [],
                name: suiteName,
                description: description.trim() || null,
              }),
            },
          )
        }
        await refreshPlatformData()
        if (saved?.benchmarkSuiteId) setSelectedSuiteId(saved.benchmarkSuiteId)
        setModal(null)
        showToast(isDraft
          ? `已保存评测集草稿 ${saved?.benchmarkSuiteId || suiteVersionId} 的修改`
          : `已编辑评测集并发布新版本 ${saved?.benchmarkSuiteId || suiteVersionId}`)
      } catch (error) {
        showToast(formatPlatformError(error))
      }
    }

    async function handleDeleteSuite(suiteVersionId) {
      if (platformStatus !== 'connected') {
        throw new Error('平台未连接，无法删除评测集；请先启动 Spring 平台后端')
      }
      await platformRequest(`/paper-agent-platform/benchmark-suites/${encodeURIComponent(suiteVersionId)}`, {
        method: 'DELETE',
      })
      await refreshPlatformData()
      if (selectedSuiteId === suiteVersionId) setSelectedSuiteId('')
      setModal(null)
      showToast(`已删除评测集 ${suiteVersionId}`)
    }

    function handleConvertFeedback(fb) {
      if (!fb || fb.status !== 'PENDING') return
      const nextNum = cases.reduce((max, c) => Math.max(max, Number(c.caseId.replace('C-', '')) || 1030), 1038) + 1
      const newCaseId = `C-${nextNum}`
      const newCase = {
        caseId: newCaseId,
        version: 'v1',
        title: `[反馈转化] ${fb.summary}`,
        type: '问答核对',
        status: 'IN_REVIEW',
        corpusRev: `transferattack-wiki @ ${fb.corpusRev}`,
        prompt: fb.question,
        rubric: `源自反馈 ${fb.feedbackId}：${fb.sanitizedExcerpt}`,
        author: 'admin',
        updatedAt: '刚刚',
      }
      setCases((prev) => [newCase, ...prev])
      setFeedbacks((prev) => prev.map((f) => (
        f.feedbackId === fb.feedbackId ? { ...f, status: 'CONVERTED', convertedCaseId: newCaseId } : f
      )))
      setModal(null)
      showToast(`已将反馈 ${fb.feedbackId} 整理为待审核用例 ${newCaseId}`)
    }

    function handleIgnoreFeedback(feedbackId) {
      setFeedbacks((prev) => prev.map((f) => (
        f.feedbackId === feedbackId && f.status === 'PENDING' ? { ...f, status: 'IGNORED' } : f
      )))
      setModal(null)
      showToast(`已忽略反馈 ${feedbackId}`)
    }

    function handleStartRsi() {
      // 009: no local fake experiment creation; experiments are created via the admin API only.
      setModal({ type: 'rsi-create-info' })
    }

    function openCompareWithBaseline() {
      if (baselineRun) {
        setCompareBaseId(baselineRun.runId)
        const otherInScope = scopedRuns.find((r) => r.runId !== baselineRun.runId && canSetBaseline(r))
        const otherInSuite = runs.find((r) => r.suiteVersionId === baselineRun.suiteVersionId && r.runId !== baselineRun.runId && canSetBaseline(r))
        const picked = otherInScope || otherInSuite || baselineRun
        setCompareCandId(picked.runId)
      }
      setActiveTab('report')
    }

    function clickableRowProps(onActivate) {
      if (!onActivate) return {}
      return {
        className: 'pa-row-clickable',
        tabIndex: 0,
        onClick: onActivate,
        onKeyDown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            if (typeof e.preventDefault === 'function') e.preventDefault()
            onActivate()
          }
        },
      }
    }

    // ── Sub-Views ──

    function renderOverview() {
      const summaryRows = entryMode === 'agent'
        ? compatibleSuites.map((suite) => {
            const run = runs.find((r) => r.agentKey === selectedAgentKey && r.suiteVersionId === suite.suiteVersionId && r.modelDeploymentId === activeModelDeployment.modelDeploymentId && canSetBaseline(r))
              || runs.find((r) => r.agentKey === selectedAgentKey && r.suiteVersionId === suite.suiteVersionId && r.modelDeploymentId === activeModelDeployment.modelDeploymentId)
            return {
              key: suite.suiteVersionId,
              label: `${suite.suiteVersionId} · ${suite.name}`,
              purpose: suite.purpose,
              run,
            }
          })
        : compatibleAgents.map((ag) => {
            const run = runs.find((r) => r.agentKey === ag.agentKey && r.suiteVersionId === selectedSuiteId && r.modelDeploymentId === activeModelDeployment.modelDeploymentId && canSetBaseline(r))
              || runs.find((r) => r.agentKey === ag.agentKey && r.suiteVersionId === selectedSuiteId && r.modelDeploymentId === activeModelDeployment.modelDeploymentId)
            return {
              key: ag.agentKey,
              label: `${ag.name} · ${ag.activeRelease}`,
              purpose: ag.agentKey,
              run,
            }
          })

      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'overview' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '评测概览'),
            h('p', { className: 'pa-subtitle' }, `${activeAgent.name} × ${activeSuite.name} · 近期运行、基线与进度`),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('button', {
              type: 'button',
              className: 'pa-btn',
              'data-action': 'goto-runs',
              onClick: () => setActiveTab('runs'),
            }, '全部运行'),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'open-new-run',
              onClick: () => setModal({ type: 'newrun', agentKey: selectedAgentKey, suiteVersionId: selectedSuiteId }),
            }, '发起评测运行'),
          ),
        ),
        h(
          'div',
          { className: 'pa-scope-bar' },
          entryMode === 'agent'
            ? [
                h(
                  'div',
                  { key: 'agents', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, 'Agent'),
                    agents.map((ag) => h('button', {
                      key: ag.agentKey,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': ag.agentKey === selectedAgentKey,
                      onClick: () => pickAgent(ag.agentKey),
                    }, `${ag.name} · ${ag.activeRelease}`)),
                  ),
                ),
                h(
                  'div',
                  { key: 'suites', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, '该 Agent 的评测集'),
                    compatibleSuites.map((su) => h('button', {
                      key: su.suiteVersionId,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': su.suiteVersionId === activeSuite.suiteVersionId,
                      onClick: () => pickSuite(su.suiteVersionId),
                    }, `${su.suiteVersionId} · ${su.name}`)),
                  ),
                  h('span', { className: 'pa-card-meta' }, `当前范围：${activeAgent.name} ${activeAgent.activeRelease} × ${activeSuite.suiteVersionId} × ${activeModelDeployment.displayName} · ${scopedRuns.length} 次运行`),
                ),
                h(
                  'div',
                  { key: 'models', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, '目标模型'),
                    modelDeployments.map((deployment) => h('button', {
                      key: deployment.modelDeploymentId,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': deployment.modelDeploymentId === activeModelDeployment.modelDeploymentId,
                      onClick: () => setSelectedModelDeploymentId(deployment.modelDeploymentId),
                    }, `${deployment.displayName} · ${deployment.revisionLabel}`)),
                  ),
                ),
              ]
            : [
                h(
                  'div',
                  { key: 'suites-first', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, '评测集版本'),
                    suites.map((su) => h('button', {
                      key: su.suiteVersionId,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': su.suiteVersionId === activeSuite.suiteVersionId,
                      onClick: () => pickSuite(su.suiteVersionId),
                    }, `${su.suiteVersionId} · ${su.name}`)),
                  ),
                ),
                h(
                  'div',
                  { key: 'agents-second', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, '兼容 Agent'),
                    compatibleAgents.map((ag) => h('button', {
                      key: ag.agentKey,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': ag.agentKey === activeAgent.agentKey,
                      onClick: () => pickAgent(ag.agentKey),
                    }, `${ag.name} · ${ag.activeRelease}`)),
                  ),
                  h('span', { className: 'pa-card-meta' }, `当前范围：${activeSuite.suiteVersionId} × ${activeAgent.name} × ${activeModelDeployment.displayName} · ${scopedRuns.length} 次运行`),
                ),
                h(
                  'div',
                  { key: 'models-suite-first', className: 'pa-scope-row' },
                  h(
                    'div',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-scope-label' }, '目标模型'),
                    modelDeployments.map((deployment) => h('button', {
                      key: deployment.modelDeploymentId,
                      type: 'button',
                      className: 'pa-chip-btn',
                      'aria-pressed': deployment.modelDeploymentId === activeModelDeployment.modelDeploymentId,
                      onClick: () => setSelectedModelDeploymentId(deployment.modelDeploymentId),
                    }, `${deployment.displayName} · ${deployment.revisionLabel}`)),
                  ),
                ),
              ],
        ),
        h(
          'div',
          { className: 'pa-kpi-grid', 'data-testid': 'benchmark-evaluation-area' },
          h(
            'article',
            { className: 'pa-card' },
            h('span', { className: 'pa-kpi-label' }, '最新通过率'),
            h('div', { className: 'pa-kpi-value' }, latestMetrics ? latestMetrics.passRateText : '—'),
            h(
              'span',
              { className: latestDecidableRun ? 'pa-kpi-note pa-kpi-note-success' : 'pa-kpi-note' },
              latestDecidableRun ? `运行 ${latestDecidableRun.runId}（${latestDecidableRun.agentVersion} · ${modelLabel(latestDecidableRun)}）` : '暂无可判定运行',
            ),
          ),
          h(
            'article',
            { className: 'pa-card' },
            h('span', { className: 'pa-kpi-label' }, '覆盖率'),
            h('div', { className: 'pa-kpi-value' }, latestMetrics ? latestMetrics.coverageText : '—'),
            h('span', { className: 'pa-kpi-note' }, latestMetrics ? `可判定 ${latestMetrics.decidable} / 共 ${latestMetrics.total} 例` : '分母为零记为 —'),
          ),
          h(
            'article',
            { className: 'pa-card' },
            h('span', { className: 'pa-kpi-label' }, '进行中的运行'),
            h('div', { className: 'pa-kpi-value' }, String(runningInScope.length)),
            h('span', { className: 'pa-kpi-note' }, runningInScope[0] ? `${runningInScope[0].runId} · 已执行 ${runningInScope[0].executedCases} / ${runningInScope[0].totalCases}` : '当前范围无排队或执行中运行'),
          ),
          h(
            'article',
            { className: 'pa-card' },
            h('span', { className: 'pa-kpi-label' }, '待人工复核'),
            h('div', { className: 'pa-kpi-value' }, String(latestMetrics ? latestMetrics.needsReview : 0)),
            h('span', { className: 'pa-kpi-note pa-kpi-note-warn' }, `最新运行逐例待复核 · 全范围 ${totalPendingReviews}`),
          ),
        ),
        h(
          'div',
          { className: 'pa-split' },
          h(
            'article',
            { className: 'pa-card' },
            h(
              'div',
              { className: 'pa-card-head' },
              h(
                'div',
                null,
                h('h2', { className: 'pa-card-title' }, '通过率趋势'),
                h('div', { className: 'pa-card-meta' }, entryMode === 'agent' ? '该 Agent 在各评测集上的最新通过率（点击数据点打开运行详情）' : '各 Agent 在该评测集上的最新通过率（点击数据点打开运行详情）'),
              ),
              entryMode === 'agent'
                ? h(
                    'div',
                    { className: 'pa-segmented' },
                    h('button', {
                      type: 'button',
                      className: 'pa-seg-btn',
                      'aria-pressed': trendWindow === '14d',
                      onClick: () => setTrendWindow('14d'),
                    }, '近 14 天'),
                    h('button', {
                      type: 'button',
                      className: 'pa-seg-btn',
                      'aria-pressed': trendWindow === '30d',
                      onClick: () => setTrendWindow('30d'),
                    }, '近 30 天'),
                  )
                : null,
            ),
            h(TrendChart, {
              points: trendPoints,
              onSelectRun: (runId) => setModal({ type: 'run', runId }),
            }),
          ),
          h(
            'aside',
            { className: 'pa-card' },
            h(
              'div',
              { className: 'pa-card-head' },
              h('h2', { className: 'pa-card-title' }, '当前基线'),
              h('span', { className: 'pa-badge pa-badge-business' }, 'BASELINE'),
            ),
            baselineRun
              ? [
                  h(
                    'dl',
                    { key: 'kv', className: 'pa-kv-list' },
                    [
                      ['运行', baselineRun.runId],
                      ['Agent 版本', baselineRun.agentVersion],
                      ['评测集', baselineRun.suiteVersionId],
                      ['语料修订', baselineRun.corpusRev],
                      ['指定人', `${baselineRun.createdBy} · ${baselineRun.createdAt}`],
                      ['通过率', `${baselineMetrics.passRateText}（${baselineMetrics.passed} / ${baselineMetrics.decidable} 可判定）`],
                    ].map(([k, v]) => h(
                      'div',
                      { key: k, className: 'pa-kv-row' },
                      h('dt', { className: 'pa-kv-key' }, k),
                      h('dd', { className: 'pa-kv-val pa-mono' }, v),
                    )),
                  ),
                  h(
                    'div',
                    { key: 'btns', className: 'pa-actions' },
                    h('button', {
                      type: 'button',
                      className: 'pa-btn pa-btn-sm',
                      'data-action': 'baseline-view-run',
                      onClick: () => setModal({ type: 'run', runId: baselineRun.runId }),
                    }, '查看运行'),
                    h('button', {
                      type: 'button',
                      className: 'pa-btn pa-btn-sm',
                      'data-action': 'baseline-compare',
                      onClick: openCompareWithBaseline,
                    }, '回归对照'),
                  ),
                ]
              : h('div', { className: 'pa-card-meta' }, '当前范围尚未指定基线，可在运行详情或结果页设置。'),
          ),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h(
            'div',
            { className: 'pa-card-head' },
            h('h2', { className: 'pa-card-title' }, entryMode === 'agent' ? '各评测集最新运行汇总' : '各 Agent 评测汇总'),
            h('span', { className: 'pa-card-meta' }, '点击或按回车查看逐例证据与人工复核'),
          ),
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, entryMode === 'agent' ? '评测集' : 'Agent'),
                  h('th', { scope: 'col' }, '最新运行'),
                  h('th', { scope: 'col' }, '通过率'),
                  h('th', { scope: 'col' }, '覆盖率'),
                  h('th', { scope: 'col' }, '状态'),
                ),
              ),
              h(
                'tbody',
                null,
                summaryRows.map((row) => {
                  const m = row.run ? computeRunMetrics(row.run) : null
                  const st = row.run ? formatRunStatus(row.run.status) : { label: '无运行', tone: 'neutral' }
                  return h(
                    'tr',
                    {
                      key: row.key,
                      ...clickableRowProps(row.run ? () => setModal({ type: 'run', runId: row.run.runId }) : null),
                    },
                    h('td', null, row.label),
                    h('td', { className: 'pa-mono pa-nowrap' }, row.run ? row.run.runId : '—'),
                    h('td', { className: 'pa-nowrap' }, m ? m.passRateText : '—'),
                    h('td', { className: 'pa-nowrap' }, m ? m.coverageText : '—'),
                    h('td', { className: 'pa-nowrap' }, h('span', { className: `pa-badge pa-badge-${st.tone}` }, st.label)),
                  )
                }),
              ),
            ),
          ),
        ),
      )
    }

    function renderCases() {
      const filtered = cases.filter((c) => {
        if (caseFilter !== 'ALL' && c.status !== caseFilter) return false
        if (caseSearch.trim().length > 0) {
          const q = caseSearch.trim().toLowerCase()
          return c.caseId.toLowerCase().includes(q) || c.title.toLowerCase().includes(q) || c.type.toLowerCase().includes(q)
        }
        return true
      })

      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'cases' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '用例库'),
            h('p', { className: 'pa-subtitle' }, '共享可复跑用例池，经审核通过后由冻结评测集按版本引用'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('input', {
              type: 'search',
              className: 'pa-input',
              placeholder: '搜索用例编号或标题…',
              value: caseSearch,
              onChange: (e) => setCaseSearch(e.target.value),
              'aria-label': '搜索用例',
            }),
            h('button', {
              type: 'button',
              className: 'pa-btn',
              'data-action': 'import-cases',
              onClick: () => setModal({ type: 'importcases' }),
            }, '导入用例'),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'open-new-case',
              onClick: () => setModal({ type: 'newcase' }),
            }, '新建用例'),
          ),
        ),
        h(
          'div',
          { className: 'pa-scope-row' },
          h(
            'div',
            { className: 'pa-scope-group' },
            [
              ['ALL', '全部'],
              ['APPROVED', '已通过'],
              ['IN_REVIEW', '待审核'],
              ['CHANGES_REQUESTED', '需修改'],
              ['DRAFT', '草稿'],
            ].map(([val, label]) => h('button', {
              key: val,
              type: 'button',
              className: 'pa-chip-btn',
              'aria-pressed': caseFilter === val,
              onClick: () => setCaseFilter(val),
            }, label)),
          ),
          h('span', { className: 'pa-card-meta' }, `共匹配 ${filtered.length} / ${cases.length} 条用例`),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, '用例'),
                  h('th', { scope: 'col' }, '标题'),
                  h('th', { scope: 'col' }, '类型'),
                  h('th', { scope: 'col' }, '状态'),
                  h('th', { scope: 'col' }, '被评测集引用'),
                  h('th', { scope: 'col' }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                filtered.map((item) => {
                  const st = formatCaseStatus(item.status)
                  const uniqueCaseId = item.benchmarkCaseId || `${item.caseId}@${item.version}`
                  const refs = suites.filter((s) => s.members.includes(uniqueCaseId))
                  return h(
                    'tr',
                    {
                      key: uniqueCaseId,
                      ...clickableRowProps(() => setModal({ type: 'case', benchmarkCaseId: uniqueCaseId, caseId: item.caseId })),
                    },
                    h('td', { className: 'pa-mono pa-nowrap' }, `${item.caseId}@${item.version}`),
                    h('td', null, item.title),
                    h('td', { className: 'pa-nowrap' }, item.type),
                    h('td', { className: 'pa-nowrap' }, h('span', { className: `pa-badge pa-badge-${st.tone}` }, st.label)),
                    h(
                      'td',
                      null,
                      refs.length > 0
                        ? refs.map((s) => h('span', { key: s.suiteVersionId, className: 'pa-badge pa-badge-neutral', style: { marginRight: '4px' } }, s.suiteVersionId.replace('SV-2026.', '')))
                        : h('span', { className: 'pa-card-meta' }, '未引用'),
                    ),
                    h(
                      'td',
                      { className: 'pa-nowrap' },
                      h(
                        'div',
                        { className: 'pa-actions' },
                        isCaseEditable(item)
                          ? h('button', {
                              type: 'button',
                              className: 'pa-btn pa-btn-sm',
                              'data-case-edit': uniqueCaseId,
                              onClick: (e) => {
                                e.stopPropagation()
                                setModal({ type: 'editcase', benchmarkCaseId: uniqueCaseId, caseId: item.caseId })
                              },
                            }, '编辑')
                          : null,
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm',
                          'data-case-open': uniqueCaseId,
                          onClick: (e) => {
                            e.stopPropagation()
                            setModal({ type: 'case', benchmarkCaseId: uniqueCaseId, caseId: item.caseId })
                          },
                        }, '详情 / 审核'),
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm pa-btn-danger',
                          'data-case-delete': uniqueCaseId,
                          disabled: refs.length > 0,
                          title: refs.length > 0 ? '已被评测集引用，请先移除引用' : '删除用例',
                          onClick: (e) => {
                            e.stopPropagation()
                            setModal({ type: 'deletecase', benchmarkCaseId: uniqueCaseId })
                          },
                        }, '删除'),
                      ),
                    ),
                  )
                }),
              ),
            ),
          ),
        ),
      )
    }

    function renderSuites() {
      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'suites' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '评测集'),
            h('p', { className: 'pa-subtitle' }, '按用途冻结已审核用例版本快照，一经发布不可篡改'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'open-new-suite',
              onClick: () => setModal({ type: 'newsuite' }),
            }, '发布新评测集版本'),
          ),
        ),
        suites.map((suite) => {
          const isOpen = !!expandedSuites[suite.suiteVersionId]
          const isDraft = suite.status === 'DRAFT' || suite.versionNo === 0
          const hasRuns = runs.some((run) => (run.benchmarkSuiteId || run.suiteVersionId) === suite.suiteVersionId)
          return h(
            'article',
            { key: suite.suiteVersionId, className: 'pa-card' },
            h(
              'div',
              { className: 'pa-card-head' },
              h(
                'div',
                null,
                h('h2', { className: 'pa-card-title' }, `${suite.suiteVersionId} · ${suite.name}`),
                h('div', { className: 'pa-card-meta' }, `用途 ${formatSuitePurpose(suite.purpose)} · 语料修订 ${suite.corpusRev} · 总用例 ${suite.totalCases}（样例展开 ${suite.members.length} 条）· 发布于 ${suite.publishedAt}`),
              ),
              h(
                'div',
                { className: 'pa-actions' },
                h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-sm',
                  onClick: () => setExpandedSuites((prev) => ({ ...prev, [suite.suiteVersionId]: !isOpen })),
                }, isOpen ? '收起成员' : '展开成员'),
                h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-sm',
                  onClick: () => setModal({ type: 'suite', suiteVersionId: suite.suiteVersionId }),
                }, '成员清单'),
                h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-sm',
                  'data-suite-edit': suite.suiteVersionId,
                  title: isDraft ? '编辑草稿评测集' : '编辑并生成新的冻结版本（旧版本保留）',
                  onClick: () => setModal({ type: 'editsuite', suiteVersionId: suite.suiteVersionId }),
                }, '编辑'),
                h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-sm pa-btn-danger',
                  'data-suite-delete': suite.suiteVersionId,
                  disabled: hasRuns,
                  title: hasRuns ? '已有评测运行引用，无法删除' : '删除评测集',
                  onClick: () => setModal({ type: 'deletesuite', suiteVersionId: suite.suiteVersionId }),
                }, '删除'),
                h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-sm pa-btn-primary',
                  onClick: () => setModal({
                    type: 'newrun',
                    agentKey: suite.agents.includes(selectedAgentKey) ? selectedAgentKey : suite.agents[0],
                    suiteVersionId: suite.suiteVersionId,
                  }),
                }, '用此集发起运行'),
              ),
            ),
            isOpen
              ? h(
                  'div',
                  { className: 'pa-scope-group' },
                  suite.members.map((ref) => {
                    const cid = ref.split('@')[0]
                    return h('button', {
                      key: ref,
                      type: 'button',
                      className: 'pa-chip-btn pa-mono',
                      onClick: () => setModal({ type: 'case', caseId: cid }),
                    }, ref)
                  }),
                )
              : null,
          )
        }),
      )
    }

    function renderRuns() {
      const regressionRuns = filterRegressionRuns(runs)
      const filtered = regressionRuns.filter((r) => runFilter === 'ALL' || r.status === runFilter)
      const activeCount = regressionRuns.filter((r) => isActiveRunStatus(r.status)).length
      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'runs' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '评测运行'),
            h('p', { className: 'pa-subtitle' }, '管理云端评测队列、取消、按原配置复跑、证据查看与逐例人工复核'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            activeCount > 0 ? h('span', { className: 'pa-card-meta', 'data-testid': 'runs-polling-indicator' }, `自动刷新中 · 3s（活跃 ${activeCount}）`) : null,
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'runs-new-run',
              onClick: () => setModal({ type: 'newrun', agentKey: selectedAgentKey, suiteVersionId: selectedSuiteId }),
            }, '发起评测运行'),
          ),
        ),
        h(
          'div',
          { className: 'pa-scope-row' },
          h(
            'div',
            { className: 'pa-scope-group' },
            [
              ['ALL', '全部'],
              ['QUEUED', '排队中'],
              ['RUNNING', '执行中'],
              ['REVIEW_REQUIRED', '待复核'],
              ['COMPLETED', '已完成'],
              ['CANCELLING', '取消中'],
              ['CANCELLED', '已取消'],
              ['FAILED', '失败'],
            ].map(([val, label]) => h('button', {
              key: val,
              type: 'button',
              className: 'pa-chip-btn',
              'aria-pressed': runFilter === val,
              onClick: () => setRunFilter(val),
            }, label)),
          ),
          h('span', { className: 'pa-card-meta' }, `共 ${filtered.length} 条运行记录`),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, '运行'),
                  h('th', { scope: 'col' }, 'Agent / 发布'),
                  h('th', { scope: 'col' }, '评测集'),
                  h('th', { scope: 'col' }, '目标模型'),
                  h('th', { scope: 'col' }, '进度'),
                  h('th', { scope: 'col' }, '五态计数'),
                  h('th', { scope: 'col' }, '通过率'),
                  h('th', { scope: 'col' }, '覆盖率'),
                  h('th', { scope: 'col' }, '状态'),
                  h('th', { scope: 'col' }, '创建时间'),
                  h('th', { scope: 'col' }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                filtered.map((run) => {
                  const st = formatRunStatus(run.status)
                  const isBase = baselines[scopeKey(run.agentKey, run.suiteVersionId, run.modelDeploymentId)] === run.runId
                  const ag = agents.find((a) => a.agentKey === run.agentKey)
                  return h(
                    'tr',
                    {
                      key: run.runId,
                      'data-run-status': run.status,
                      ...clickableRowProps(() => setModal({ type: 'run', runId: run.runId })),
                    },
                    h(
                      'td',
                      { className: 'pa-mono pa-nowrap', title: run.runId },
                      shortId(run.runId),
                      run.rerunOfRunId ? h('span', { className: 'pa-badge pa-badge-business', title: `复跑自 ${run.rerunOfRunId}`, style: { marginLeft: '6px' } }, '复跑') : null,
                      isBase ? h('span', { className: 'pa-badge pa-badge-business', style: { marginLeft: '6px' } }, '基线') : null,
                    ),
                    h('td', { className: 'pa-nowrap' }, `${ag ? ag.name : run.agentKey} · ${shortId(run.agentVersion || run.agentReleaseId)}`),
                    h('td', { className: 'pa-mono pa-nowrap', title: run.benchmarkSuiteId }, shortId(run.benchmarkSuiteId)),
                    h(
                      'td',
                      { className: 'pa-nowrap', title: `${run.modelId || 'unknown'} · ${run.modelDeploymentId || 'unknown'}` },
                      modelLabel(run),
                      unpinnedBadge(run),
                    ),
                    h('td', { className: 'pa-nowrap' }, `${run.executedCount ?? 0} / ${run.totalCount ?? 0}`),
                    h('td', { className: 'pa-nowrap' }, formatOutcomeCounts(run.outcomeCounts)),
                    h('td', { className: 'pa-nowrap', 'data-run-pass-rate': run.passRate === null || run.passRate === undefined ? '—' : formatRunRate(run.passRate) }, formatRunRate(run.passRate)),
                    h('td', { className: 'pa-nowrap' }, formatRunRate(run.coverageRate)),
                    h('td', { className: 'pa-nowrap' }, h('span', { className: `pa-badge pa-badge-${st.tone}` }, `${st.label}(${run.status})`)),
                    h('td', { className: 'pa-nowrap' }, String(run.createdAt || '—')),
                    h(
                      'td',
                      { className: 'pa-nowrap' },
                      h(
                        'div',
                        { className: 'pa-actions' },
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm',
                          'data-run-open': run.runId,
                          onClick: (e) => {
                            e.stopPropagation()
                            setModal({ type: 'run', runId: run.runId })
                          },
                        }, '详情'),
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm',
                          'data-run-rerun': run.runId,
                          onClick: (e) => {
                            e.stopPropagation()
                            handleRerun(run)
                          },
                        }, '复跑'),
                        run.status === 'QUEUED' || run.status === 'RUNNING'
                          ? h('button', {
                              type: 'button',
                              className: 'pa-btn pa-btn-sm pa-btn-danger',
                              'data-run-cancel': run.runId,
                              onClick: (e) => {
                                e.stopPropagation()
                                handleCancelRun(run.runId)
                              },
                            }, '取消')
                          : run.status === 'CANCELLING'
                            ? h('button', { type: 'button', className: 'pa-btn pa-btn-sm', disabled: true, 'data-run-cancelling': run.runId }, '取消中…')
                            : null,
                      ),
                    ),
                  )
                }),
              ),
            ),
          ),
          filtered.length === 0 ? h('div', { className: 'pa-card-meta' }, '暂无评测运行，点击「发起评测运行」提交一次真实云端评测。') : null,
        ),
      )
    }

    function renderReport() {
      // Baseline management and regression charts are delivered in R17/R18; no fabricated baselines here.
      const baseRun = runs.find((r) => r.runId === compareBaseId) || runs[0] || null
      const candRun = runs.find((r) => r.runId === compareCandId) || runs[1] || baseRun
      const sameSuite = Boolean(baseRun && candRun && baseRun.suiteVersionId === candRun.suiteVersionId)
      const sameCorpus = Boolean(baseRun && candRun && baseRun.corpusRev === candRun.corpusRev)
      const sameModel = sameModelCondition(baseRun, candRun)
      const comparable = Boolean(
        baseRun && candRun && sameSuite && sameCorpus && sameModel,
      )
      const comparisonLabel = !sameSuite || !sameCorpus
        ? '评测集或语料修订不一致 · 仅供参考'
        : !sameModel
          ? '目标模型不同 · 仅作模型对照'
          : '条件一致 · 可直接对照'
      const candCanBeBaseline = canSetBaseline(candRun)

      const caseIds = Array.from(new Set([
        ...(baseRun?.caseResults || []).map((c) => c.caseId),
        ...(candRun?.caseResults || []).map((c) => c.caseId),
      ]))
      const diffRows = caseIds.map((cid) => {
        const b = (baseRun?.caseResults || []).find((c) => c.caseId === cid)
        const c = (candRun?.caseResults || []).find((x) => x.caseId === cid)
        const bv = b?.status || b?.verdict || '—'
        const cv = c?.status || c?.verdict || '—'
        let change = 'SAME'
        if (cv === 'PENDING' || cv === '—') change = 'UNDECIDED'
        else if (cv === 'NEEDS_REVIEW') change = 'NEEDS_REVIEW'
        else if (bv !== 'PASS' && cv === 'PASS') change = 'IMPROVED'
        else if (bv === 'PASS' && cv === 'FAIL') change = 'REGRESSED'
        return {
          caseId: cid,
          title: c?.title || b?.title || cid,
          baseVerdict: bv,
          candVerdict: cv,
          evidence: c?.evidence || b?.evidence || '',
          change,
        }
      })

      const counts = {
        PASS: diffRows.filter((d) => d.candVerdict === 'PASS').length,
        FAIL: diffRows.filter((d) => d.candVerdict === 'FAIL').length,
        NEEDS_REVIEW: diffRows.filter((d) => d.candVerdict === 'NEEDS_REVIEW').length,
        IMPROVED: diffRows.filter((d) => d.change === 'IMPROVED').length,
        REGRESSED: diffRows.filter((d) => d.change === 'REGRESSED').length,
      }
      const maxCount = Math.max(1, diffRows.length)
      const shownRows = diffRows.filter((d) => {
        if (compareCatFilter === 'ALL') return true
        if (compareCatFilter === 'IMPROVED' || compareCatFilter === 'REGRESSED') return d.change === compareCatFilter
        return d.candVerdict === compareCatFilter
      })

      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'report' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '结果与对照'),
            h('p', { className: 'pa-subtitle' }, '在一致评测集、语料与模型条件下对比 Agent 回归，或明确切换模型进行模型对照'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('button', {
              type: 'button',
              className: 'pa-btn',
              'data-action': 'swap-compare',
              disabled: !baseRun || !candRun,
              onClick: () => {
                if (!baseRun || !candRun) return
                setCompareBaseId(candRun.runId)
                setCompareCandId(baseRun.runId)
              },
            }, '交换对照'),
            candRun
              ? h('button', {
                  type: 'button',
                  className: 'pa-btn pa-btn-primary',
                  'data-action': 'report-set-baseline',
                  disabled: true,
                  title: candCanBeBaseline ? undefined : '仅已完成或待复核且有可判定用例的运行可设为基线',
                  onClick: () => handleSetBaseline(candRun),
                }, `将 ${candRun.runId} 设为基线`)
              : null,
          ),
        ),
        h('div', { className: 'pa-notice', 'data-testid': 'report-r17-notice' },
          '提示：基线设定与回归对照图表将在 R17/R18 提供；本批「评测运行」产生的真实运行不会在此自动生成基线对照结论，请到「评测运行」页签查看进度、证据与复核。'),
        h(
          'div',
          { className: 'pa-scope-row' },
          h(
            'div',
            { className: 'pa-scope-group' },
            h('label', { className: 'pa-scope-label', htmlFor: 'pa-cmp-base' }, '基线运行'),
            h(
              'select',
              {
                id: 'pa-cmp-base',
                className: 'pa-select',
                value: baseRun?.runId || '',
                onChange: (e) => setCompareBaseId(e.target.value),
              },
              runs.map((r) => h('option', { key: r.runId, value: r.runId }, `${r.runId} (${r.agentVersion} · ${r.suiteVersionId} · ${modelLabel(r)})`)),
            ),
            h('label', { className: 'pa-scope-label', htmlFor: 'pa-cmp-cand' }, '候选运行'),
            h(
              'select',
              {
                id: 'pa-cmp-cand',
                className: 'pa-select',
                value: candRun?.runId || '',
                onChange: (e) => setCompareCandId(e.target.value),
              },
              runs.map((r) => h('option', { key: r.runId, value: r.runId }, `${r.runId} (${r.agentVersion} · ${r.suiteVersionId} · ${modelLabel(r)})`)),
            ),
          ),
          h(
            'span',
            { className: comparable ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-warn' },
            comparisonLabel,
          ),
        ),
        h(
          'div',
          { className: 'pa-split' },
          h(
            'article',
            { className: 'pa-card' },
            h(
              'div',
              { className: 'pa-card-head' },
              h('h2', { className: 'pa-card-title' }, '候选结果分布（点击联动筛选下表）'),
              compareCatFilter !== 'ALL'
                ? h('button', { type: 'button', className: 'pa-btn pa-btn-sm', onClick: () => setCompareCatFilter('ALL') }, '清除筛选')
                : null,
            ),
            [
              ['PASS', '通过', counts.PASS, 'pa-bar-fill-success'],
              ['FAIL', '失败', counts.FAIL, 'pa-bar-fill-error'],
              ['NEEDS_REVIEW', '待复核', counts.NEEDS_REVIEW, 'pa-bar-fill-warn'],
              ['IMPROVED', '较基线新增通过', counts.IMPROVED, 'pa-bar-fill-business'],
              ['REGRESSED', '较基线回归失败', counts.REGRESSED, 'pa-bar-fill-error'],
            ].map(([key, label, count, fillClass]) => h(
              'button',
              {
                key,
                type: 'button',
                className: 'pa-bar-row',
                'data-compare-filter': key,
                'aria-pressed': compareCatFilter === key,
                onClick: () => setCompareCatFilter((prev) => (prev === key ? 'ALL' : key)),
              },
              h('span', null, label),
              h('div', { className: 'pa-bar-track' }, h('div', { className: fillClass, style: { width: `${Math.round((count / maxCount) * 100)}%` } })),
              h('span', { className: 'pa-mono', style: { textAlign: 'right' } }, String(count)),
            )),
          ),
          h(
            'aside',
            { className: 'pa-card' },
            h('h2', { className: 'pa-card-title' }, '指标对比摘要'),
            h(
              'dl',
              { className: 'pa-kv-list' },
              [
                ['基线模型', baseRun ? modelLabel(baseRun) : '—'],
                ['候选模型', candRun ? modelLabel(candRun) : '—'],
                ['基线通过率', baseRun ? computeRunMetrics(baseRun).passRateText : '—'],
                ['候选通过率', candRun ? computeRunMetrics(candRun).passRateText : '—'],
                ['基线覆盖率', baseRun ? computeRunMetrics(baseRun).coverageText : '—'],
                ['候选覆盖率', candRun ? computeRunMetrics(candRun).coverageText : '—'],
              ].map(([k, v]) => h(
                'div',
                { key: k, className: 'pa-kv-row' },
                h('dt', { className: 'pa-kv-key' }, k),
                h('dd', { className: 'pa-kv-val pa-mono' }, v),
              )),
            ),
          ),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h('h2', { className: 'pa-card-title' }, `逐例回归差异（显示 ${shownRows.length} 条）`),
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, '用例'),
                  h('th', { scope: 'col' }, '标题'),
                  h('th', { scope: 'col' }, '基线判定'),
                  h('th', { scope: 'col' }, '候选判定'),
                  h('th', { scope: 'col' }, '变化'),
                ),
              ),
              h(
                'tbody',
                null,
                shownRows.map((row) => h(
                  'tr',
                  { key: row.caseId },
                  h('td', { className: 'pa-mono pa-nowrap' }, row.caseId),
                  h('td', null, row.title),
                  h('td', { className: 'pa-mono pa-nowrap' }, row.baseVerdict),
                  h('td', { className: 'pa-mono pa-nowrap' }, row.candVerdict),
                  h(
                    'td',
                    { className: 'pa-nowrap' },
                    h(
                      'span',
                      {
                        className: row.change === 'IMPROVED'
                          ? 'pa-badge pa-badge-success'
                          : row.change === 'REGRESSED'
                            ? 'pa-badge pa-badge-error'
                            : row.change === 'NEEDS_REVIEW'
                              ? 'pa-badge pa-badge-warn'
                              : 'pa-badge pa-badge-neutral',
                      },
                      row.change === 'IMPROVED'
                        ? '新增通过'
                        : row.change === 'REGRESSED'
                          ? '回归失败'
                          : row.change === 'NEEDS_REVIEW'
                            ? '待复核'
                            : row.change === 'UNDECIDED'
                              ? '未判定'
                              : '保持一致',
                    ),
                  ),
                )),
              ),
            ),
          ),
        ),
      )
    }

    function renderModelSettings() {
      const activeId = activeModelDeployment.modelDeploymentId
      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'models' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '模型设置'),
            h('p', { className: 'pa-subtitle' }, '配置评测使用的 OpenAI Chat Completions / Responses 模型 API；保存后生成不可变模型快照，并在发起评测时冻结使用'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'models-new',
              onClick: () => setModal({ type: 'newmodel' }),
            }, '添加模型配置'),
          ),
        ),
        h(
          'div',
          { className: 'pa-notice' },
          h(
            'div',
            { className: 'pa-notice-left' },
            h('span', { className: 'pa-badge pa-badge-business' }, 'API 密钥只写不读'),
            h('span', null, '保存后列表只显示脱敏预览；复制已有配置时留空密钥可沿用原密钥，修改其他字段会生成新的模型快照。'),
          ),
        ),
        modelDeployments.length === 0
          ? h(
              'article',
              { className: 'pa-card', 'data-testid': 'models-empty' },
              h('div', { className: 'pa-card-title' }, '还没有模型配置'),
              h('p', { className: 'pa-card-meta' }, '点击右上角「添加模型配置」，填写 API Base URL、模型 ID 和 API 密钥即可开始评测。'),
            )
          : h(
              'div',
              { className: 'pa-model-grid' },
              modelDeployments.map((deployment) => {
                const selected = deployment.modelDeploymentId === activeId
                return h(
                  'article',
                  {
                    key: deployment.modelDeploymentId,
                    className: 'pa-model-card',
                    'data-model-card': deployment.modelDeploymentId,
                    'data-model-selected': selected ? 'true' : 'false',
                  },
                  h(
                    'div',
                    { className: 'pa-model-card-head' },
                    h('div', { className: 'pa-model-title' }, deployment.displayName),
                    h(
                      'div',
                      { className: 'pa-actions' },
                      selected ? h('span', { className: 'pa-badge pa-badge-business' }, '当前评测模型') : null,
                      h(
                        'span',
                        { className: deployment.apiKeyConfigured ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-neutral' },
                        deployment.apiKeyConfigured ? 'API 密钥已配置' : '未配置 API 密钥',
                      ),
                      deployment.unpinnedWarning
                        ? h('span', { className: 'pa-badge pa-badge-warn' }, 'UNPINNED · 不可完全复现')
                        : h('span', { className: 'pa-badge pa-badge-neutral' }, 'PINNED'),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'pa-model-meta' },
                    h('span', null, `模型 ID：${deployment.modelId || '—'}`),
                    h('span', null, `供应商：${deployment.provider || '—'}`),
                    h('span', null, `协议：${modelProtocolLabel(deployment)}`),
                    h('span', null, `修订：${deployment.revisionLabel || '—'}`),
                  ),
                  h(
                    'div',
                    { className: 'pa-model-meta' },
                    h('span', { className: 'pa-model-endpoint' }, 'API Base URL：', h('code', { className: 'pa-mono' }, deployment.baseUrl || '—')),
                  ),
                  h(
                    'div',
                    { className: 'pa-model-meta' },
                    h('span', null, `配置指纹：${deployment.modelFingerprint ? `${deployment.modelFingerprint.slice(0, 12)}…` : '—'}`),
                    deployment.apiKeyPreview ? h('span', null, `密钥预览：${deployment.apiKeyPreview}`) : null,
                    deployment.createdAt ? h('span', null, `创建：${deployment.createdAt}`) : null,
                  ),
                  h(
                    'div',
                    { className: 'pa-model-actions' },
                    h('button', {
                      type: 'button',
                      className: selected ? 'pa-btn pa-btn-sm' : 'pa-btn pa-btn-sm pa-btn-primary',
                      'data-action': 'use-model',
                      'data-model-use': deployment.modelDeploymentId,
                      disabled: selected,
                      onClick: () => {
                        setSelectedModelDeploymentId(deployment.modelDeploymentId)
                        showToast(`已选择模型：${deployment.displayName}`)
                      },
                    }, selected ? '当前评测模型' : '用于评测'),
                    h('button', {
                      type: 'button',
                      className: 'pa-btn pa-btn-sm',
                      'data-action': 'copy-model',
                      'data-model-edit': deployment.modelDeploymentId,
                      onClick: () => setModal({ type: 'newmodel', sourceId: deployment.modelDeploymentId, initial: deployment }),
                    }, '复制为新配置'),
                  ),
                )
              }),
            ),
      )
    }

    function rsiRoundProgress(exp) {
      const rounds = Array.isArray(exp?.rounds) ? exp.rounds.length : null
      const done = rounds !== null ? rounds : rsiField(exp, 'roundCount', 'round_count') ?? rsiField(exp, 'currentRoundNo', 'current_round_no')
      if (done === null || done === undefined) return '—'
      const maxRounds = exp?.budget?.maxRounds ?? rsiField(exp, 'maxRounds', 'max_rounds')
      return maxRounds === null || maxRounds === undefined ? String(done) : `${done} / ${maxRounds}`
    }
    function renderRsi() {
      const shownFeedback = feedbacks.filter((f) => fbFilter === 'ALL' || f.status === fbFilter)
      const activeCount = rsiList.filter(isActiveRsiExperiment).length
      return h(
        'div',
        { className: 'pa-container', 'data-benchmark-page': 'rsi' },
        h(
          'div',
          { className: 'pa-page-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pa-title' }, '反馈与 RSI'),
            h('p', { className: 'pa-subtitle' }, '审核脱敏用户反馈并整理为用例，只读查看由管理员 API 创建的 RSI 实验'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-primary',
              'data-action': 'start-rsi',
              onClick: handleStartRsi,
            }, '发起新 RSI 实验'),
          ),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h(
            'div',
            { className: 'pa-card-head' },
            h('h2', { className: 'pa-card-title' }, '用户授权反馈审核'),
            h(
              'div',
              { className: 'pa-scope-group' },
              [
                ['ALL', '全部'],
                ['PENDING', '待审核'],
                ['CONVERTED', '已转用例'],
                ['IGNORED', '已忽略'],
              ].map(([val, label]) => h('button', {
                key: val,
                type: 'button',
                className: 'pa-chip-btn',
                'aria-pressed': fbFilter === val,
                onClick: () => setFbFilter(val),
              }, label)),
            ),
          ),
          shownFeedback.map((fb) => h(
            'div',
            { key: fb.feedbackId, className: 'pa-scope-row' },
            h(
              'div',
              { style: { flex: '1', minWidth: '220px' } },
              h(
                'div',
                { className: 'pa-scope-group', style: { marginBottom: '4px' } },
                h('strong', { className: 'pa-mono' }, fb.feedbackId),
                h('span', { className: fb.status === 'PENDING' ? 'pa-badge pa-badge-warn' : fb.status === 'CONVERTED' ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-neutral' }, fb.status === 'PENDING' ? '待审核' : fb.status === 'CONVERTED' ? '已转用例 ' + (fb.convertedCaseId || '') : '已忽略'),
                h('span', { className: 'pa-card-meta' }, fb.agentVersion + ' · 语料 ' + fb.corpusRev + ' · ' + fb.userLabel),
              ),
              h('div', null, fb.summary),
            ),
            h(
              'div',
              { className: 'pa-actions' },
              h('button', {
                type: 'button',
                className: 'pa-btn pa-btn-sm',
                onClick: () => setModal({ type: 'feedback', feedbackId: fb.feedbackId }),
              }, '查看详情'),
              fb.status === 'PENDING'
                ? [
                    h('button', {
                      key: 'conv',
                      type: 'button',
                      className: 'pa-btn pa-btn-sm pa-btn-primary',
                      'data-fb-convert': fb.feedbackId,
                      onClick: () => handleConvertFeedback(fb),
                    }, '整理为用例'),
                    h('button', {
                      key: 'ign',
                      type: 'button',
                      className: 'pa-btn pa-btn-sm',
                      'data-fb-ignore': fb.feedbackId,
                      onClick: () => handleIgnoreFeedback(fb.feedbackId),
                    }, '忽略'),
                  ]
                : null,
            ),
          )),
        ),
        h(
          'article',
          { className: 'pa-card' },
          h(
            'div',
            { className: 'pa-card-head' },
            h('h2', { className: 'pa-card-title' }, 'RSI 实验（只读）'),
            h(
              'div',
              { className: 'pa-scope-group' },
              rsiLoading ? h('span', { className: 'pa-card-meta', 'data-testid': 'rsi-loading' }, '正在加载 RSI 实验…') : null,
              activeCount > 0 ? h('span', { className: 'pa-card-meta', 'data-testid': 'rsi-polling-indicator' }, '自动刷新中 · 3s（活跃 ' + activeCount + '）') : null,
            ),
          ),
          rsiError ? h('div', { className: 'pa-card-meta', 'data-testid': 'rsi-error', role: 'alert' }, rsiError) : null,
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, '实验 ID'),
                  h('th', { scope: 'col' }, '基线发布 / 目标模型'),
                  h('th', { scope: 'col' }, '策略 · 修改范围'),
                  h('th', { scope: 'col' }, '轮次进度'),
                  h('th', { scope: 'col' }, '训练 / 验证 / 独立测试集'),
                  h('th', { scope: 'col' }, '执行状态'),
                  h('th', { scope: 'col' }, '采用状态'),
                  h('th', { scope: 'col' }, '选中轮次'),
                  h('th', { scope: 'col' }, '创建时间'),
                  h('th', { scope: 'col' }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                rsiList.length === 0
                  ? h('tr', null, h('td', { colSpan: 10, className: 'pa-card-meta', 'data-testid': 'rsi-empty' },
                    '暂无 RSI 实验（仅展示管理员 API 创建的真实数据，不使用演示数据）'))
                  : rsiList.map((exp) => h(
                      'tr',
                      { key: exp.id || 'rsi-row', 'data-rsi-exp-id': exp.id },
                      h('td', { className: 'pa-mono pa-nowrap' }, exp.id || '—'),
                      h(
                        'td',
                        { className: 'pa-mono' },
                        h('div', null, exp.baseReleaseId || '—'),
                        h('div', { className: 'pa-card-meta' }, exp.targetModelDeploymentId || '—'),
                      ),
                      h('td', null,
                        exp.policyId || '—',
                        h('div', { className: 'pa-card-meta' },
                          /wikiskill/i.test(String(exp.policyId || '')) ? 'WikiSkill · ' + formatRsiTargetScope(exp.targetScope) : formatRsiTargetScope(exp.targetScope)),
                      ),
                      h('td', { className: 'pa-mono pa-nowrap', 'data-rsi-round-progress': rsiRoundProgress(exp) }, rsiRoundProgress(exp)),
                      h('td', { className: 'pa-mono pa-nowrap', 'data-testid': 'rsi-row-suites' },
                        (exp.trainSuiteId || '—') + ' / ' + (exp.valSuiteId || '—') + ' / ' + (exp.testSuiteId || '—')),
                      h(
                        'td',
                        { className: 'pa-nowrap' },
                        h(
                          'span',
                          {
                            className: isActiveRsiExperiment(exp) ? 'pa-badge pa-badge-warn' : 'pa-badge pa-badge-neutral',
                            'data-rsi-execution-status': exp.executionStatus,
                          },
                          (RSI_EXECUTION_LABELS[exp.executionStatus] || exp.executionStatus) + '(' + exp.executionStatus + ')',
                        ),
                      ),
                      h('td', { className: 'pa-nowrap' },
                        h('span', {
                          className: exp.adoptionStatus === 'CANDIDATE_READY' ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-neutral',
                          'data-rsi-adoption-status': exp.adoptionStatus,
                        }, formatRsiAdoptionStatus(exp.adoptionStatus))),
                      h('td', { className: 'pa-mono pa-nowrap', 'data-rsi-selected-round': String(exp.selectedRoundNo ?? '—') },
                        exp.selectedRoundNo === null || exp.selectedRoundNo === undefined ? '—' : String(exp.selectedRoundNo)),
                      h('td', { className: 'pa-nowrap' }, exp.createdAt || '—'),
                      h('td', { className: 'pa-nowrap' },
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm',
                          'data-rsi-detail': exp.id,
                          onClick: () => setModal({ type: 'rsi', expId: exp.id }),
                        }, '详情')),
                    )),
              ),
            ),
          ),
        ),
      )
    }

    function rsiField(obj, camel, snake) {
      if (!obj || typeof obj !== 'object') return null
      if (obj[camel] !== undefined && obj[camel] !== null) return obj[camel]
      if (snake && obj[snake] !== undefined && obj[snake] !== null) return obj[snake]
      return null
    }

    function rsiKv(key, value, testId) {
      return h(
        'div',
        { key, className: 'pa-kv-row' },
        h('dt', { className: 'pa-kv-key' }, key),
        h('dd', { className: 'pa-kv-val pa-mono', ...(testId ? { 'data-testid': testId } : {}) }, value),
      )
    }

    function rsiTruncate(text, max = 120) {
      const value = String(text ?? '')
      return value.length > max ? `${value.slice(0, max)}…` : value
    }

    function rsiRenderDiff(diffRaw) {
      if (diffRaw === null || diffRaw === undefined || diffRaw === '') return '—'
      const parsed = parseRsiJson(diffRaw)
      if (!Array.isArray(parsed)) {
        return typeof diffRaw === 'string' ? rsiTruncate(diffRaw) : rsiTruncate(formatRsiValue(diffRaw))
      }
      if (parsed.length === 0) return '无文件差异'
      return parsed.map((item) => {
        if (typeof item === 'string') return item
        if (!item || typeof item !== 'object') return rsiTruncate(formatRsiValue(item))
        const filePath = item.path || item.file || item.filePath || '—'
        const detail = item.summary || item.change || item.description || ''
        return detail ? `${filePath}: ${rsiTruncate(detail, 80)}` : String(filePath)
      }).join('；')
    }

    const RSI_SELECTOR_KEYS = ['comparable', 'coverageNotDecreased', 'zeroRegression', 'passRateImproved']

    function rsiRenderSelector(reasonRaw) {
      const parsed = parseRsiJson(reasonRaw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return typeof reasonRaw === 'string' ? rsiTruncate(reasonRaw) : (reasonRaw ? rsiTruncate(formatRsiValue(reasonRaw)) : '—')
      }
      const flags = RSI_SELECTOR_KEYS.filter((key) => parsed[key] !== undefined && parsed[key] !== null)
        .map((key) => h('span', {
          key,
          className: parsed[key] === true ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-error',
          style: { marginRight: '4px' },
        }, `${key} ${parsed[key] === true ? '✓' : '✗'}`))
      return flags.length > 0 ? flags : rsiTruncate(formatRsiValue(parsed))
    }

    function rsiRenderRunSummary(run, label) {
      const parsed = parseRsiJson(run)
      if (!parsed || typeof parsed !== 'object') return '—'
      const runId = rsiField(parsed, 'runId', 'run_id') ?? rsiField(parsed, 'id') ?? '—'
      const passRate = rsiField(parsed, 'passRate', 'pass_rate')
      const status = rsiField(parsed, 'status')
      return `${label} ${formatRunRate(passRate)} · runId=${formatRsiValue(runId)}` + (status ? ` (${status})` : '')
    }

    function rsiRenderWarningBanner(exp) {
      const it = rsiField(exp, 'independentTest', 'independent_test')
      const incomplete = exp.executionStatus === 'COMPLETED_INCOMPLETE_TEST'
        || exp.execution_status === 'COMPLETED_INCOMPLETE_TEST'
        || rsiField(it, 'testIncomplete', 'test_incomplete') === true
      if (!incomplete) return null
      const warning = rsiField(it, 'warning') || '测试运行未完整完成（含 PENDING_REVIEW / NOT_RUN），不计算独立测试差值，也不自动采用候选。'
      return h('div', {
        className: 'pa-notice',
        role: 'alert',
        'data-testid': 'rsi-detail-incomplete-warning',
        style: { borderColor: 'var(--dsw-alias-state-warn-primary)', background: 'var(--dsw-alias-state-warn-tertiary)' },
      }, h('div', { className: 'pa-notice-left' },
        h('span', { className: 'pa-badge pa-badge-warn' }, '独立测试验证未完成'),
        h('span', null, warning),
      ))
    }

    function rsiRenderFrozenSection(exp) {
      const usage = normalizeRsiUsage(rsiField(exp, 'usage'))
      const usedCaseExecutions = usage ? rsiField(usage, 'usedCaseExecutions', 'used_case_executions') : rsiField(exp, 'usedCaseExecutions', 'used_case_executions')
      const baselineValidation = rsiField(exp, 'baselineValidation', 'baseline_validation')
      const hasSelectedRound = exp.selectedRoundNo !== null && exp.selectedRoundNo !== undefined
      return h('div', { className: 'pa-card', 'data-testid': 'rsi-detail-frozen' },
        h('h3', { className: 'pa-card-title' }, '冻结条件与预算'),
        h('dl', { className: 'pa-kv-list' }, [
          rsiKv('实验 ID', exp.id || '—', 'rsi-detail-id'),
          rsiKv('策略 ID（policyId）', exp.policyId || '—', 'rsi-detail-policy-id'),
          rsiKv('基线发布（baseReleaseId）', exp.baseReleaseId || '—', 'rsi-detail-base-release'),
          rsiKv('目标模型部署（targetModelDeploymentId）', exp.targetModelDeploymentId || '—', 'rsi-detail-model-deployment'),
          rsiKv('运行时摘要（runtimeProfileDigest）', exp.runtimeProfileDigest || '—'),
          rsiKv('评分器版本（evaluatorVersion）', exp.evaluatorVersion || '—'),
          rsiKv('训练 / 验证 / 独立测试集', (exp.trainSuiteId || '—') + ' / ' + (exp.valSuiteId || '—') + ' / ' + (exp.testSuiteId || '—'), 'rsi-detail-suites'),
          rsiKv('修改范围（targetScope）', formatRsiTargetScope(exp.targetScope), 'rsi-detail-target-scope'),
          rsiKv('预算（budget）', formatRsiBudget(exp.budget), 'rsi-detail-budget'),
          usedCaseExecutions !== null && usedCaseExecutions !== undefined
            ? rsiKv('已执行用例次数（usage.usedCaseExecutions）', String(usedCaseExecutions), 'rsi-detail-used-case-executions')
            : null,
          rsiKv('执行状态（executionStatus）', (RSI_EXECUTION_LABELS[exp.executionStatus] || exp.executionStatus) + '(' + exp.executionStatus + ')', 'rsi-detail-execution-status'),
          rsiKv('采用状态（adoptionStatus）', formatRsiAdoptionStatus(exp.adoptionStatus), 'rsi-detail-adoption-status'),
          rsiKv('已选轮次（selectedRoundNo）', hasSelectedRound ? String(exp.selectedRoundNo) : '无（尚未有候选晋级；H_T = H_0 或实验未结束）', 'rsi-detail-selected-round'),
          rsiKv('已选候选（selectedCandidate）', formatRsiValue(exp.selectedCandidate), 'rsi-detail-selected-candidate'),
          baselineValidation ? rsiKv('轮 0 基线验证（baselineValidation）', `${formatRsiValue(rsiField(baselineValidation, 'status'))} · passRate=${formatRunRate(rsiField(baselineValidation, 'passRate', 'pass_rate'))} · coverageRate=${formatRunRate(rsiField(baselineValidation, 'coverageRate', 'coverage_rate'))}`) : null,
          rsiKv('优化器资源（optimizerResource）', exp.optimizerResource || '—'),
          rsiKv('创建时间（createdAt）', exp.createdAt || '—', 'rsi-detail-created-at'),
          exp.updatedAt ? rsiKv('更新时间（updatedAt）', exp.updatedAt) : null,
          exp.createdBy ? rsiKv('创建者（createdBy）', exp.createdBy) : null,
          exp.summary !== null && exp.summary !== undefined ? rsiKv('摘要（summary）', formatRsiValue(exp.summary)) : null,
        ].filter(Boolean)),
      )
    }

    function rsiRenderRoundsSection(exp) {
      const rounds = Array.isArray(exp.rounds) ? exp.rounds : []
      return h('div', { className: 'pa-card', 'data-testid': 'rsi-detail-rounds' },
        h('h3', { className: 'pa-card-title' }, '迭代记录（rounds · ' + rounds.length + '）'),
        rounds.length === 0
          ? h('div', { className: 'pa-card-meta' }, '暂无迭代轮次记录')
          : h('div', { className: 'pa-table-wrap' }, h('table', { className: 'pa-table' },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, '轮次'),
              h('th', { scope: 'col' }, '状态'),
              h('th', { scope: 'col' }, '父版本 → 候选版本'),
              h('th', { scope: 'col' }, '改动文件摘要'),
              h('th', { scope: 'col' }, '四项判定'),
              h('th', { scope: 'col' }, '原因码'),
              h('th', { scope: 'col' }, '晋级结果'),
              h('th', { scope: 'col' }, 'Memory / Reflection'),
              h('th', { scope: 'col' }, '训练 / 验证运行'),
            )),
            h('tbody', null, rounds.map((round, idx) => {
              const parsed = parseRsiJson(rsiField(round, 'selectorReason', 'selector_reason'))
              const parentVersion = rsiField(round, 'parentVersion', 'parent_version')
              const candidateVersion = rsiField(round, 'candidateVersion', 'candidate_version')
              const noChange = parentVersion && candidateVersion && String(parentVersion) === String(candidateVersion)
              const reasonCode = rsiField(round, 'selectorReasonCode', 'selector_reason_code')
                ?? rsiField(parsed, 'reasonCode', 'reason_code') ?? '—'
              const accepted = parsed?.accepted === true
              const notExecuted = rsiField(parsed, 'executed') === false
              return h('tr', { key: String(rsiField(round, 'roundNo', 'round_no') ?? idx) },
                h('td', { className: 'pa-mono pa-nowrap' }, rsiField(round, 'roundNo', 'round_no') ?? '—'),
                h('td', { className: 'pa-mono pa-nowrap' }, rsiField(round, 'status') || '—'),
                h('td', { className: 'pa-mono pa-nowrap' },
                  formatRsiValue(parentVersion), ' → ', formatRsiValue(candidateVersion),
                  noChange ? h('span', { className: 'pa-card-meta' }, '（无改动）') : null,
                ),
                h('td', { className: 'pa-card-meta pa-rsi-diff' }, rsiRenderDiff(rsiField(round, 'candidateDiff', 'candidate_diff'))),
                h('td', null, rsiRenderSelector(rsiField(round, 'selectorReason', 'selector_reason'))),
                h('td', { className: 'pa-mono pa-nowrap' }, formatRsiValue(reasonCode)),
                h('td', { className: 'pa-nowrap' },
                  h('span', { className: accepted ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-neutral' },
                    accepted ? '晋级' : '保留父版本'),
                  notExecuted ? h('div', { className: 'pa-card-meta' }, '（未执行验证）') : null,
                ),
                h('td', { className: 'pa-mono pa-nowrap' },
                  'Memory: ' + formatRsiValue(rsiField(round, 'memoryVersion', 'memory_version')),
                  h('div', null, 'Reflection: ' + formatRsiValue(rsiField(round, 'reflectionVersion', 'reflection_version'))),
                ),
                h('td', { className: 'pa-card-meta' },
                  h('div', null, rsiRenderRunSummary(rsiField(round, 'trainRun', 'train_run'), '训练')),
                  h('div', null, (() => {
                    const directVal = rsiField(round, 'valComparison', 'val_comparison')
                    if (directVal) return rsiRenderRunSummary(directVal, '验证')
                    const candId = rsiField(parsed, 'candidateRunId', 'candidate_run_id')
                    const candRate = parsed?.candidate?.passRate
                    const parentId = rsiField(parsed, 'parentRunId', 'parent_run_id')
                    if (candId) {
                      const rateText = typeof candRate === 'number' ? ` · ${(candRate * 100).toFixed(1)}%` : ''
                      return `验证：${candId}${rateText}${parentId ? ` (父 ${parentId})` : ''}`
                    }
                    return rsiRenderRunSummary(null, '验证')
                  })()),
                ),
              )
            })),
          )),
      )
    }

    function rsiRenderIndependentCard(title, run) {
      const parsed = parseRsiJson(run)
      const outcomeCounts = parseRsiJson(rsiField(parsed, 'outcomeCounts', 'outcome_counts'))
        ?? rsiField(parsed, 'outcomeCounts', 'outcome_counts')
      return h('div', { className: 'pa-card' },
        h('h3', { className: 'pa-card-title' }, title),
        parsed && typeof parsed === 'object'
          ? h('dl', { className: 'pa-kv-list' }, [
              rsiKv('status', formatRsiValue(rsiField(parsed, 'status') || '—')),
              rsiKv('passRate', formatRunRate(rsiField(parsed, 'passRate', 'pass_rate'))),
              rsiKv('coverageRate', formatRunRate(rsiField(parsed, 'coverageRate', 'coverage_rate'))),
              rsiKv('outcomeCounts', formatOutcomeCounts(outcomeCounts)),
              rsiKv('runId', formatRsiValue(rsiField(parsed, 'runId', 'run_id') ?? '—')),
            ])
          : h('div', { className: 'pa-card-meta' }, '—（暂无运行）'),
      )
    }

    function rsiRenderIndependentTestSection(exp) {
      const it = rsiField(exp, 'independentTest', 'independent_test')
      const status = exp.executionStatus || exp.execution_status
      const selectedRoundNo = it ? (rsiField(it, 'selectedRoundNo', 'selected_round_no') ?? exp.selectedRoundNo) : exp.selectedRoundNo
      const testDelta = it ? rsiField(it, 'testDelta', 'test_delta') : null
      const valDelta = it ? rsiField(it, 'valDelta', 'val_delta') : null
      const hTEqualsH0 = it ? rsiField(it, 'hTEqualsH0', 'h_t_equals_h0') === true : false
      let hint = ''
      if (hTEqualsH0 || (selectedRoundNo == null && status === 'COMPLETED')) {
        hint = 'H_T 等于初始基线 H_0'
      } else if (selectedRoundNo == null && !RSI_TERMINAL_EXECUTION_STATUSES.includes(status)) {
        hint = '尚未有候选晋级，H_T 当前取初始基线 H_0'
      }
      const cases = it && Array.isArray(rsiField(it, 'cases')) ? rsiField(it, 'cases') : []
      const changeLabels = { improved: '提升', regressed: '退化' }
      return h('div', { className: 'pa-card', 'data-testid': 'rsi-detail-independent-test' },
        h('h3', { className: 'pa-card-title' }, '独立测试对照（H_0 vs H_T）'),
        it ? h('div', { className: 'pa-split' },
          rsiRenderIndependentCard('H_0（初始基线）', rsiField(it, 'h0')),
          rsiRenderIndependentCard('H_T（最终选中）', rsiField(it, 'ht')),
        ) : h('div', { className: 'pa-card-meta' }, '独立测试尚未开始'),
        h('dl', { className: 'pa-kv-list', style: { marginTop: '12px' } }, [
          rsiKv('testDelta（百分点）', testDelta === null || testDelta === undefined ? '未完成' : (formatRsiDelta(testDelta) ?? '未完成'), 'rsi-detail-test-delta'),
          rsiKv('valDelta（百分点）', valDelta === null || valDelta === undefined ? '—' : (formatRsiDelta(valDelta) ?? '—'), 'rsi-detail-val-delta'),
          rsiKv('selectedRoundNo', String(selectedRoundNo ?? '—')),
          rsiKv('finalCandidateVersion', formatRsiValue(rsiField(it, 'finalCandidateVersion', 'final_candidate_version'))),
        ]),
        hint ? h('div', { className: 'pa-notice', 'data-testid': 'rsi-detail-ht-hint', style: { marginTop: '10px' } },
          h('div', { className: 'pa-notice-left' }, h('span', null, hint)),
        ) : null,
        cases.length > 0
          ? h('div', { className: 'pa-table-wrap', style: { marginTop: '12px' } }, h('table', { className: 'pa-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, '用例'),
                h('th', { scope: 'col' }, 'H_0 判定'),
                h('th', { scope: 'col' }, 'H_T 判定'),
                h('th', { scope: 'col' }, '变化'),
              )),
              h('tbody', null, cases.map((item, idx) => h('tr', { key: String(rsiField(item, 'benchmarkCaseId', 'benchmark_case_id') ?? idx) },
                h('td', { className: 'pa-mono pa-nowrap' }, formatRsiValue(rsiField(item, 'caseKey', 'case_key') ?? rsiField(item, 'benchmarkCaseId', 'benchmark_case_id'))),
                h('td', { className: 'pa-mono pa-nowrap' }, formatRsiValue(rsiField(item, 'h0Verdict', 'h0_verdict'))),
                h('td', { className: 'pa-mono pa-nowrap' }, formatRsiValue(rsiField(item, 'htVerdict', 'ht_verdict'))),
                h('td', null, changeLabels[rsiField(item, 'change')] || '不变'),
              ))),
            ))
          : null,
        h('div', { className: 'pa-card-meta', 'data-testid': 'rsi-r21-notice', style: { marginTop: '10px' } },
          '候选采用与 ES384 签名发布将在后续版本（R21）由管理员显式操作'),
      )
    }

    /** R06 read-only detail body: warning banner, frozen conditions, rounds, independent test. */
    function renderRsiDetailBody(exp, errorText) {
      if (!exp) return h('div', { className: 'pa-card-meta', 'data-testid': 'rsi-detail-error' }, errorText || '暂无实验详情')
      return h(
        'div',
        { 'data-testid': 'rsi-detail-body' },
        errorText ? h('div', { className: 'pa-card-meta', 'data-testid': 'rsi-detail-error', role: 'alert' }, errorText) : null,
        rsiRenderWarningBanner(exp),
        rsiRenderFrozenSection(exp),
        rsiRenderRoundsSection(exp),
        rsiRenderIndependentTestSection(exp),
      )
    }

    function renderModal() {
      if (!modal) return null
      const closeModal = () => setModal(null)
      if (modal.type === 'newmodel') {
        return h(NewModelModal, {
          initial: modal.initial || null,
          sourceId: modal.sourceId || '',
          onClose: closeModal,
          onSubmit: handleCreateModel,
        })
      }
      if (modal.type === 'newrun') {
        return h(NewRunModal, {
          agents,
          suites,
          modelDeployments,
          initialAgentKey: modal.agentKey,
          initialSuiteId: modal.suiteVersionId,
          initialModelDeploymentId: modal.modelDeploymentId || selectedModelDeploymentId,
          onClose: closeModal,
          onSubmit: handleCreateRun,
        })
      }
      if (modal.type === 'newcase') {
        return h(NewCaseModal, { onClose: closeModal, onSubmit: handleCreateCase })
      }
      if (modal.type === 'importcases') {
        return h(ImportCasesModal, {
          onClose: closeModal,
          onSubmit: handleImportCases,
          loadSources: () => platformRequest('/paper-agent-platform/benchmark-cases/import-sources'),
        })
      }
      if (modal.type === 'deletecase') {
        const target = cases.find((c) => (c.benchmarkCaseId || `${c.caseId}@${c.version}`) === modal.benchmarkCaseId)
        if (!target) return null
        return h(DeleteCaseModal, { target, onClose: closeModal, onDelete: handleDeleteCase })
      }
      if (modal.type === 'editcase') {
        const targetId = modal.benchmarkCaseId || modal.caseId
        const item = cases.find((c) => c.benchmarkCaseId === targetId || c.caseId === targetId)
        if (!item || !isCaseEditable(item)) return null
        return h(NewCaseModal, {
          key: `edit-case-${item.benchmarkCaseId}`,
          initialCase: item,
          onClose: closeModal,
          onSubmit: (fields) => handleUpdateCase(item.benchmarkCaseId || item.caseId, fields),
        })
      }
      if (modal.type === 'newsuite') {
        return h(NewSuiteModal, { cases, onClose: closeModal, onSubmit: handlePublishSuite })
      }
      if (modal.type === 'editsuite') {
        const suite = suites.find((item) => item.suiteVersionId === modal.suiteVersionId)
        if (!suite) return null
        return h(NewSuiteModal, {
          key: `edit-suite-${suite.suiteVersionId}`,
          cases,
          initial: suite,
          onClose: closeModal,
          onSubmit: handleUpdateSuite,
        })
      }
      if (modal.type === 'deletesuite') {
        const suite = suites.find((item) => item.suiteVersionId === modal.suiteVersionId)
        if (!suite) return null
        return h(DeleteSuiteModal, { target: suite, onClose: closeModal, onDelete: handleDeleteSuite })
      }
      if (modal.type === 'run') {
        const run = currentRunDetail?.runId === modal.runId
          ? currentRunDetail
          : runs.find((r) => r.runId === modal.runId)
        if (!run) {
          return h(ModalFrame, {
            title: `运行详情 · ${modal.runId}`,
            subtitle: runDetailError ? '加载运行详情失败' : '正在从平台加载真实运行数据…',
            onClose: closeModal,
          },
          runDetailError
            ? h('div', { className: 'pa-scope-row' },
                h('span', { className: 'pa-card-meta' }, runDetailError),
                h('button', { type: 'button', className: 'pa-btn pa-btn-sm', onClick: () => loadRunDetail(modal.runId).catch(() => {}) }, '重试'))
            : h('div', { className: 'pa-card-meta' }, '正在加载运行详情…'))
        }
        const st = formatRunStatus(run.status)
        const allowManualReview = run.status === 'RUNNING' || run.status === 'REVIEW_REQUIRED'
        const counters = run.outcomeCounts || {}
        const caseResults = Array.isArray(run.caseResults) ? run.caseResults : []
        return h(
          ModalFrame,
          {
            title: `运行详情 · ${run.runId}`,
            subtitle: `${run.agentKey}@${run.agentVersion || run.agentReleaseId} × ${run.benchmarkSuiteId} · 语料 ${run.corpusRev || '—'} · 模型 ${modelLabel(run)}`,
            onClose: closeModal,
            footer: [
              run.status === 'QUEUED' || run.status === 'RUNNING'
                ? h('button', {
                    key: 'cancel', type: 'button', className: 'pa-btn pa-btn-danger',
                    'data-modal-cancel': run.runId, onClick: () => handleCancelRun(run.runId),
                  }, '取消运行')
                : run.status === 'CANCELLING'
                  ? h('button', { key: 'cancel', type: 'button', className: 'pa-btn', disabled: true }, '取消中…')
                  : null,
              h('button', {
                key: 'rerun', type: 'button', className: 'pa-btn',
                'data-modal-rerun': run.runId, onClick: () => handleRerun(run),
              }, '按原配置复跑'),
              h('button', {
                key: 'base', type: 'button', className: 'pa-btn pa-btn-primary',
                'data-modal-set-baseline': run.runId, disabled: true,
                title: '基线管理与对照图表将在 R17/R18 提供',
                onClick: () => {},
              }, '设为当前基线（R17）'),
            ],
          },
          h(
            'div',
            { className: 'pa-scope-row' },
            h(
              'div',
              { className: 'pa-scope-group' },
              h('span', { className: `pa-badge pa-badge-${st.tone}`, 'data-run-status': run.status }, `${st.label}(${run.status})`),
              unpinnedBadge(run),
              run.rerunOfRunId ? h('span', { className: 'pa-card-meta', 'data-rerun-of': run.rerunOfRunId }, `复跑自 ${run.rerunOfRunId}`) : null,
              h('span', { className: 'pa-card-meta' }, `通过率 ${formatRunRate(run.passRate)} · 覆盖率 ${formatRunRate(run.coverageRate)} · 可判定数 ${run.decidableCount ?? 0}（PASSED + FAILED）`),
            ),
          ),
          h(
            'div',
            { className: 'pa-card-meta', 'data-testid': 'run-frozen-summary' },
            `冻结配置：发布 ${run.agentReleaseId || '—'} · 评测集 ${run.benchmarkSuiteId || '—'} · 模型 ${run.modelId || '—'} (${run.revisionStatus || 'PINNED'}${run.modelFingerprint ? ` · 指纹 ${run.modelFingerprint.slice(0, 12)}` : ''}) · 语料 ${run.corpusRev || '—'} · runtimeProfileDigest ${String(run.runtimeProfileDigest || '—').slice(0, 12)} · evaluatorVersion ${run.evaluatorVersionId || 'rules-v1'} · comparisonScopeKey ${String(run.comparisonScopeKey || '—').slice(0, 12)}`,
          ),
          h(
            'div',
            { className: 'pa-card-meta', 'data-testid': 'run-outcome-counts' },
            `五态计数：${formatOutcomeCounts(counters)} · 进度 ${run.executedCount ?? 0}/${run.totalCount ?? 0}`,
          ),
          h(
            'div',
            { className: 'pa-table-wrap' },
            h(
              'table',
              { className: 'pa-table' },
              h(
                'thead',
                null,
                h('tr', null,
                  h('th', { scope: 'col' }, '用例'),
                  h('th', { scope: 'col' }, '判定'),
                  h('th', { scope: 'col' }, '得分'),
                  h('th', { scope: 'col' }, '耗时'),
                  h('th', { scope: 'col' }, '证据与人工复核')),
              ),
              h(
                'tbody',
                null,
                caseResults.map((item) => {
                  const v = formatResultVerdict(item.verdict)
                  const expanded = expandedResults[item.resultId] === true
                  const draft = reviewDrafts[item.resultId] || ''
                  const canReview = allowManualReview && item.verdict === 'PENDING_REVIEW'
                  const evidence = Array.isArray(item.evidence) ? item.evidence : []
                  return h(
                    'tr',
                    { key: item.resultId || item.caseId, 'data-result-id': item.resultId, 'data-result-verdict': item.verdict },
                    h('td', { className: 'pa-mono pa-nowrap' }, `${item.caseKey || item.title || item.caseId} (${v.label})`),
                    h('td', { className: 'pa-mono pa-nowrap' }, `${v.label}(${item.verdict})`),
                    h('td', { className: 'pa-nowrap' }, item.score === null || item.score === undefined ? '—' : String(item.score)),
                    h('td', { className: 'pa-nowrap' }, formatDuration(item.durationMs)),
                    h(
                      'td',
                      null,
                      h(
                        'div',
                        { className: 'pa-actions' },
                        item.verdict !== 'NOT_RUN'
                          ? h('button', {
                              type: 'button',
                              className: 'pa-btn pa-btn-sm',
                              'data-result-expand': item.resultId,
                              onClick: () => setExpandedResults((prev) => ({ ...prev, [item.resultId]: !expanded })),
                            }, expanded ? '收起' : '证据/理由')
                          : null,
                        canReview
                          ? h('input', {
                              type: 'text',
                              className: 'pa-input',
                              'data-review-reason': item.resultId,
                              placeholder: '填写复核理由（必填）',
                              value: draft,
                              onChange: (e) => setReviewDrafts((prev) => ({ ...prev, [item.resultId]: e.target.value })),
                            })
                          : null,
                        canReview
                          ? h('button', {
                              type: 'button', className: 'pa-btn pa-btn-sm',
                              'data-review-pass': item.resultId,
                              onClick: () => handleManualReview(run.runId, item.resultId, 'PASSED', draft),
                            }, '复核通过')
                          : null,
                        canReview
                          ? h('button', {
                              type: 'button', className: 'pa-btn pa-btn-sm pa-btn-danger',
                              'data-review-fail': item.resultId,
                              onClick: () => handleManualReview(run.runId, item.resultId, 'FAILED', draft),
                            }, '复核不通过')
                          : null,
                        item.reviewNote
                          ? h('span', { className: 'pa-card-meta' }, `已由 ${item.reviewedBy || '管理员'} 复核：${item.reviewNote}`)
                          : null,
                      ),
                      expanded
                        ? h(
                            'div',
                            { className: 'pa-card-meta', 'data-testid': 'result-detail' },
                            h('div', null, `判定理由：${item.reason || '—'}`),
                            evidence.map((ev) => h(
                              'div',
                              { key: ev.evidenceId, className: 'pa-card-meta' },
                              `${ev.type || 'EVIDENCE'} · ${ev.summary || ''}${ev.locator ? ` · ${ev.locator}` : ''}`,
                              ev.evidenceId
                                ? h('button', {
                                    type: 'button', className: 'pa-btn pa-btn-sm',
                                    'data-open-evidence': ev.evidenceId,
                                    onClick: () => handleViewEvidence(run.runId, item.resultId, ev.evidenceId),
                                  }, '查看原文')
                                : null,
                            )),
                          )
                        : null,
                    ),
                  )
                }),
              ),
            ),
          ),
          evidencePreview
            ? h(
                'div',
                { className: 'pa-card-meta', 'data-testid': 'evidence-preview' },
                evidencePreview.state === 'loading'
                  ? '正在读取证据…'
                  : evidencePreview.state === 'error'
                    ? evidencePreview.message
                    : evidencePreview.state === 'binary'
                      ? h('div', null, evidencePreview.message,
                          evidencePreview.downloadUrl
                            ? h('a', {
                                href: evidencePreview.downloadUrl,
                                download: `${evidencePreview.evidenceId}.bin`,
                              }, '下载附件')
                            : null)
                      : h('pre', { className: 'pa-evidence-pre' }, evidencePreview.content),
              )
            : null,
        )
      }
      if (modal.type === 'case') {
        const targetId = modal.benchmarkCaseId || modal.caseId
        const item = cases.find((c) => c.benchmarkCaseId === targetId || c.caseId === targetId)
        if (!item) return null
        const uniqueCaseId = item.benchmarkCaseId || item.caseId
        const st = formatCaseStatus(item.status)
        const caseRefs = suites.filter((s) => s.members.includes(uniqueCaseId))
        return h(
          ModalFrame,
          {
            title: `用例详情 · ${item.caseId}@${item.version}`,
            subtitle: `${item.type} · ${item.corpusRev} · 作者 ${item.author}`,
            onClose: closeModal,
            footer: [
              h('button', {
                key: 'delete',
                type: 'button',
                className: 'pa-btn pa-btn-danger',
                'data-case-delete-modal': uniqueCaseId,
                disabled: caseRefs.length > 0,
                title: caseRefs.length > 0 ? '已被评测集引用，请先移除引用' : '删除用例',
                onClick: () => setModal({ type: 'deletecase', benchmarkCaseId: uniqueCaseId }),
              }, '删除用例'),
              isCaseEditable(item)
                ? h('button', {
                    key: 'edit',
                    type: 'button',
                    className: 'pa-btn',
                    'data-case-edit-modal': uniqueCaseId,
                    onClick: () => setModal({ type: 'editcase', benchmarkCaseId: uniqueCaseId, caseId: item.caseId }),
                  }, '编辑用例')
                : null,
              item.status === 'DRAFT' || item.status === 'CHANGES_REQUESTED'
                ? h('button', { key: 'sub', type: 'button', className: 'pa-btn', onClick: () => handleCaseStatus(uniqueCaseId, 'IN_REVIEW') }, '提交审核')
                : null,
              item.status === 'IN_REVIEW'
                ? h('button', {
                    key: 'rej',
                    type: 'button',
                    className: 'pa-btn pa-btn-danger',
                    'data-case-reject': uniqueCaseId,
                    onClick: () => handleCaseStatus(uniqueCaseId, 'CHANGES_REQUESTED'),
                  }, '退回修改')
                : null,
              item.status === 'IN_REVIEW'
                ? h('button', {
                    key: 'app',
                    type: 'button',
                    className: 'pa-btn pa-btn-primary',
                    'data-case-approve': uniqueCaseId,
                    onClick: () => handleCaseStatus(uniqueCaseId, 'APPROVED'),
                  }, '通过审核')
                : null,
            ],
          },
          h('div', { className: 'pa-scope-group' }, h('span', { className: `pa-badge pa-badge-${st.tone}` }, st.label), h('strong', null, item.title)),
          h('div', { className: 'pa-card' }, h('div', { className: 'pa-field-label' }, '评测输入 Prompt'), h('div', null, item.prompt)),
          h('div', { className: 'pa-card' }, h('div', { className: 'pa-field-label' }, '评分标准'), h('div', null, item.rubric)),
        )
      }
      if (modal.type === 'suite') {
        const suite = suites.find((s) => s.suiteVersionId === modal.suiteVersionId)
        if (!suite) return null
        return h(
          ModalFrame,
          {
            title: `评测集成员清单 · ${suite.suiteVersionId}`,
            subtitle: `${suite.name} · 语料修订 ${suite.corpusRev} · 兼容 ${suite.agents.join(', ')}`,
            onClose: closeModal,
          },
          suite.members.map((ref) => {
            const found = cases.find((c) => c.benchmarkCaseId === ref || c.caseId === ref.split('@')[0])
            return h(
              'div',
              { key: ref, className: 'pa-scope-row' },
              h('span', { className: 'pa-mono pa-nowrap' }, ref),
              h('span', { style: { flex: 1 } }, found ? found.title : '冻结用例成员'),
            )
          }),
        )
      }
      if (modal.type === 'feedback') {
        const fb = feedbacks.find((f) => f.feedbackId === modal.feedbackId)
        if (!fb) return null
        return h(
          ModalFrame,
          {
            title: `反馈详情 · ${fb.feedbackId}`,
            subtitle: `${fb.agentKey}@${fb.agentVersion} · 语料 ${fb.corpusRev} · ${fb.userLabel}`,
            onClose: closeModal,
            footer: fb.status === 'PENDING'
              ? [
                  h('button', { key: 'ign', type: 'button', className: 'pa-btn', onClick: () => handleIgnoreFeedback(fb.feedbackId) }, '忽略'),
                  h('button', { key: 'conv', type: 'button', className: 'pa-btn pa-btn-primary', onClick: () => handleConvertFeedback(fb) }, '整理为待审核用例'),
                ]
              : null,
          },
          h('div', { className: 'pa-card' }, h('div', { className: 'pa-field-label' }, '用户问题（已脱敏）'), h('div', null, fb.question)),
          h('div', { className: 'pa-card' }, h('div', { className: 'pa-field-label' }, '问题摘要'), h('div', null, fb.sanitizedExcerpt)),
        )
      }
      if (modal.type === 'rsi-create-info') {
        return h(
          ModalFrame,
          {
            title: '发起新 RSI 实验',
            subtitle: '只读维护台 · 通过管理员 API 创建',
            onClose: closeModal,
          },
          h(
            'div',
            { className: 'pa-card', 'data-testid': 'rsi-create-info' },
            h('div', null, '实验通过管理员 API POST /api/v1/admin/rsi-experiments 创建，本页仅做真实数据只读展示。'),
            h('div', { className: 'pa-card-meta', style: { marginTop: '8px' } },
              '创建需提供基线发布、目标模型部署、RSI_TRAIN / RSI_VAL / RSI_TEST 三集互斥评测集、targetScope 与满足硬预留的 budget；本页不提供本地假创建、采用或回退操作。'),
          ),
        )
      }
      if (modal.type === 'rsi') {
        const exp = (rsiDetail?.id === modal.expId ? rsiDetail : null)
          || rsiList.find((e) => e.id === modal.expId)
        return h(
          ModalFrame,
          {
            title: `RSI 实验详情 · ${modal.expId}`,
            subtitle: '只读视图 · 执行状态与采用状态分开显示；不提供本地采用/回退操作',
            onClose: closeModal,
          },
          renderRsiDetailBody(exp, rsiDetailError),
        )
      }
      return null
    }

    const tabs = [
      { id: 'overview', label: '评测概览', count: null },
      { id: 'cases', label: '用例库', count: cases.length },
      { id: 'suites', label: '评测集', count: suites.length },
      { id: 'runs', label: '评测运行', count: filterRegressionRuns(runs).length },
      { id: 'report', label: '结果与对照', count: null },
      { id: 'rsi', label: '反馈与 RSI', count: pendingFeedbackCount },
      { id: 'models', label: '模型设置', count: modelDeployments.length },
    ]

    return h(
      'div',
      {
        className: 'pa-shell',
        'data-paper-agent-panel': 'paper-benchmark-preview',
        'data-active-tab': activeTab,
      },
      h(
        'header',
        { className: 'pa-topbar' },
        h(
          'div',
          { className: 'pa-brand' },
          h('span', { className: 'pa-brand-muted' }, '默认工作区'),
          h('span', { className: 'pa-brand-sep', 'aria-hidden': true }, '/'),
          h('span', { className: 'pa-brand-title' }, 'Benchmark 维护台'),
        ),
        h(
          'div',
          { className: 'pa-segmented', role: 'group', 'aria-label': '管理入口切换' },
          h('button', {
            type: 'button',
            className: 'pa-seg-btn',
            'data-entry-mode': 'agent',
            'aria-pressed': entryMode === 'agent',
            onClick: () => setEntryMode('agent'),
          }, '按 Agent'),
          h('button', {
            type: 'button',
            className: 'pa-seg-btn',
            'data-entry-mode': 'suite',
            'aria-pressed': entryMode === 'suite',
            onClick: () => setEntryMode('suite'),
          }, '按评测集'),
        ),
      ),
      h(
        'nav',
        { className: 'pa-subtabs', role: 'tablist', 'aria-label': 'Benchmark 维护台页面' },
        tabs.map((tab) => h(
          'button',
          {
            key: tab.id,
            type: 'button',
            role: 'tab',
            className: 'pa-subtab',
            'data-benchmark-tab': tab.id,
            'aria-selected': activeTab === tab.id,
            onClick: () => setActiveTab(tab.id),
          },
          tab.label,
          tab.count !== null ? h('span', { className: 'pa-subtab-count' }, String(tab.count)) : null,
        )),
      ),
      h(
        'div',
        { className: 'pa-scroll' },
        h(
          'div',
          { className: 'pa-container', style: { marginBottom: '12px' } },
          h(
            'div',
            { className: 'pa-notice', role: 'status' },
            h(
              'div',
              { className: 'pa-notice-left' },
              h('span', { className: platformStatus === 'connected' ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-warn' },
                platformStatus === 'connected' ? '平台已连接' : platformStatus === 'loading' ? '正在连接平台' : '平台未连接'),
              h('span', null, platformStatus === 'connected'
                ? '用例库与评测集读取/写入 Spring 平台数据库；刷新页面后从后端重新加载。'
                : platformStatus === 'loading'
                  ? '正在读取 Spring 平台用例库与评测集…'
                  : `无法读取平台数据：${platformError || '请检查后端是否启动'}`),
            ),
          ),
        ),
        activeTab === 'overview'
          ? renderOverview()
          : activeTab === 'cases'
            ? renderCases()
            : activeTab === 'suites'
              ? renderSuites()
              : activeTab === 'runs'
                ? renderRuns()
                : activeTab === 'report'
                  ? renderReport()
                  : activeTab === 'rsi'
                    ? renderRsi()
                    : renderModelSettings(),
      ),
      renderModal(),
      toast ? h('div', { className: 'pa-toast', role: 'status', 'data-testid': 'benchmark-toast' }, toast) : null,
    )
  }
}
