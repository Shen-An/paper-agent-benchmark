import {
  INITIAL_AGENTS,
  INITIAL_BASELINES,
  INITIAL_CASES,
  INITIAL_FEEDBACK,
  INITIAL_MODEL_DEPLOYMENTS,
  INITIAL_RSI_EXPERIMENTS,
  INITIAL_RUNS,
  INITIAL_SUITES,
  canSetBaseline,
  computeRunMetrics,
  formatCaseStatus,
  formatRunStatus,
  formatSuitePurpose,
  adaptPlatformCase,
  adaptPlatformSuite,
  getCompatibleAgents,
  getCompatibleSuites,
  scopeKey,
  toCreateCasePayload,
  toUpdateCasePayload,
} from './benchmark-data.js'

export function createBenchmarkConsole(React, { seedDemoData = false } = {}) {
  const { createElement: h, useEffect, useMemo, useRef, useState } = React

  function cloneInitial(data) {
    return JSON.parse(JSON.stringify(data))
  }

  function deploymentFields(deployment) {
    return {
      modelDeploymentId: deployment?.modelDeploymentId || 'md-demo-standard',
      modelName: deployment?.displayName || 'Demo · Standard',
      modelId: deployment?.modelId || 'local-stub-standard',
      revisionLabel: deployment?.revisionLabel || 'stub-v1',
    }
  }

  function modelRevisionLabel(run) {
    return run.revisionLabel || run.modelFingerprint || run.fingerprint || 'UNPINNED'
  }

  function modelLabel(run) {
    const name = run.modelName || run.modelLabel || 'Demo · Standard'
    const modelId = run.modelId || 'unknown'
    return `${name} · ${modelId} · ${modelRevisionLabel(run)}`
  }

  function sameModelCondition(left, right) {
    if (!left || !right) return false
    return (left.modelDeploymentId || '') === (right.modelDeploymentId || '')
      && (left.modelId || '') === (right.modelId || '')
      && modelRevisionLabel(left) === modelRevisionLabel(right)
  }

  function formatNow() {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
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
    const [mAgentKey, setMAgentKey] = useState(initialAgentKey || agents[0]?.agentKey || 'paper-agent')
    const mAgent = agents.find((a) => a.agentKey === mAgentKey) || agents[0]
    const [mRelease, setMRelease] = useState(mAgent.activeRelease)
    const mSuites = getCompatibleSuites(suites, mAgentKey)
    const [mSuiteId, setMSuiteId] = useState(
      mSuites.some((s) => s.suiteVersionId === initialSuiteId)
        ? initialSuiteId
        : (mSuites[0]?.suiteVersionId || suites[0]?.suiteVersionId || ''),
    )
    const [mModelDeploymentId, setMModelDeploymentId] = useState(
      modelDeployments.some((deployment) => deployment.modelDeploymentId === initialModelDeploymentId)
        ? initialModelDeploymentId
        : (modelDeployments[0]?.modelDeploymentId || 'md-demo-standard'),
    )
    const selectedDeployment = modelDeployments.find((deployment) => deployment.modelDeploymentId === mModelDeploymentId) || modelDeployments[0]

    return h(
      ModalFrame,
      {
        title: '发起评测运行',
        subtitle: '阶段 1 本地内存态模拟，提交后立即插入 QUEUED 运行并更新列表',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': 'confirm-new-run',
            onClick: () => onSubmit({
              agentKey: mAgentKey,
              agentVersion: mRelease,
              suiteVersionId: mSuiteId,
              modelDeployment: selectedDeployment,
            }),
          }, '提交运行'),
        ],
      },
      h(
        'div',
        { className: 'pa-form-grid' },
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
                const nextAg = agents.find((a) => a.agentKey === next)
                if (nextAg) setMRelease(nextAg.activeRelease)
                const nextSu = getCompatibleSuites(suites, next)
                if (nextSu.length > 0 && !nextSu.some((s) => s.suiteVersionId === mSuiteId)) {
                  setMSuiteId(nextSu[0].suiteVersionId)
                }
              },
            },
            agents.map((a) => h('option', { key: a.agentKey, value: a.agentKey }, `${a.name} (${a.agentKey})`)),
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
              value: mRelease,
              onChange: (e) => setMRelease(e.target.value),
            },
            mAgent.releases.map((rel) => h('option', { key: rel, value: rel }, rel)),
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
            mSuites.map((s) => h('option', { key: s.suiteVersionId, value: s.suiteVersionId }, `${s.suiteVersionId} · ${s.name} (${s.totalCases} 例)`)),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('label', { className: 'pa-field-label', htmlFor: 'pa-nr-model' }, '目标模型部署（阶段 1 演示数据）'),
          h(
            'select',
            {
              id: 'pa-nr-model',
              className: 'pa-select',
              value: mModelDeploymentId,
              onChange: (e) => setMModelDeploymentId(e.target.value),
            },
            modelDeployments.map((deployment) => h(
              'option',
              { key: deployment.modelDeploymentId, value: deployment.modelDeploymentId },
              `${deployment.displayName} · ${deployment.modelId} · ${deployment.revisionLabel}`,
            )),
          ),
        ),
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

  function NewSuiteModal({ cases, onClose, onSubmit }) {
    const approved = cases.filter((c) => c.status === 'APPROVED')
    const [name, setName] = useState('')
    const [purpose, setPurpose] = useState('REGRESSION')
    const [picked, setPicked] = useState(() => approved.map((c) => `${c.caseId}@${c.version}`))
    return h(
      ModalFrame,
      {
        title: '发布冻结评测集版本',
        subtitle: '仅允许选择已审核通过（APPROVED）的用例版本',
        onClose,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'pa-btn', onClick: onClose }, '取消'),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'pa-btn pa-btn-primary',
            'data-action': 'confirm-new-suite',
            disabled: picked.length === 0,
            onClick: () => onSubmit({ name, purpose, selectedMembers: picked }),
          }, `发布版本（${picked.length} 例）`),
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
          h('label', { className: 'pa-field-label', htmlFor: 'pa-ns-purpose' }, '用途'),
          h(
            'select',
            { id: 'pa-ns-purpose', className: 'pa-select', value: purpose, onChange: (e) => setPurpose(e.target.value) },
            ['REGRESSION', 'TRAIN', 'VAL', 'TEST'].map((p) => h('option', { key: p, value: p }, formatSuitePurpose(p))),
          ),
        ),
        h(
          'div',
          { className: 'pa-field' },
          h('span', { className: 'pa-field-label' }, '勾选纳入冻结快照的已审核用例'),
          h(
            'div',
            { className: 'pa-scope-group' },
            approved.map((c) => {
              const ref = `${c.caseId}@${c.version}`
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
          'aria-label': `打开 ${pt.label} 运行 ${pt.runId}（通过率 ${pt.passRate.toFixed(1)}%）`,
          className: 'pa-chart-dot',
          'data-trend-run': pt.runId,
          onClick: () => onSelectRun(pt.runId),
          onKeyDown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              if (typeof e.preventDefault === 'function') e.preventDefault()
              onSelectRun(pt.runId)
            }
          },
        }, h('title', null, `${pt.label} · ${pt.runId} · ${pt.passRate.toFixed(1)}%`)),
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

    const [agents, setAgents] = usePersistedState(store, 'agents', () => cloneInitial(INITIAL_AGENTS))
    const [cases, setCases] = usePersistedState(store, 'cases', () => (seedDemoData ? cloneInitial(INITIAL_CASES) : []))
    const [suites, setSuites] = usePersistedState(store, 'suites', () => (seedDemoData ? cloneInitial(INITIAL_SUITES) : []))
    const [modelDeployments] = usePersistedState(store, 'modelDeployments', () => cloneInitial(INITIAL_MODEL_DEPLOYMENTS))
    const [runs, setRuns] = usePersistedState(store, 'runs', () => (seedDemoData
      ? cloneInitial(INITIAL_RUNS).map((run) => ({
          ...run,
          ...deploymentFields(modelDeployments[0]),
        }))
      : []))
    const [baselines, setBaselines] = usePersistedState(store, 'baselines', () => (seedDemoData ? cloneInitial(INITIAL_BASELINES) : {}))
    const [feedbacks, setFeedbacks] = usePersistedState(store, 'feedbacks', () => (seedDemoData ? cloneInitial(INITIAL_FEEDBACK) : []))
    const [rsiList, setRsiList] = usePersistedState(store, 'rsiList', () => (seedDemoData ? cloneInitial(INITIAL_RSI_EXPERIMENTS) : []))

    const [entryMode, setEntryMode] = usePersistedState(store, 'entryMode', 'agent')
    const [selectedAgentKey, setSelectedAgentKey] = usePersistedState(store, 'selectedAgentKey', 'paper-agent')
    const [selectedSuiteId, setSelectedSuiteId] = usePersistedState(store, 'selectedSuiteId', seedDemoData ? 'SV-2026.12-03' : '')
    const [selectedModelDeploymentId, setSelectedModelDeploymentId] = usePersistedState(
      store,
      'selectedModelDeploymentId',
      modelDeployments[0]?.modelDeploymentId || 'md-demo-standard',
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

    function showToast(text) {
      setToast(text)
    }

    async function platformRequest(path, options = {}) {
      const response = await fetch(path, {
        credentials: 'same-origin',
        headers: {
          accept: 'application/json',
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
        ...options,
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

    async function refreshPlatformData() {
      setPlatformStatus('loading')
      setPlatformError('')
      try {
        const [casePage, suitePage] = await Promise.all([
          platformRequest('/paper-agent-platform/benchmark-cases?limit=200'),
          platformRequest('/paper-agent-platform/benchmark-suites?limit=200'),
        ])
        setCases((casePage?.items || []).map(adaptPlatformCase))
        // Draft rows are editable containers, not published suite versions; keep them out of
        // the version picker and suite cards while retaining their IDs for future editing.
        setSuites((suitePage?.items || [])
          .filter((suite) => suite?.status !== 'DRAFT' && (suite?.versionNo ?? 1) > 0)
          .map(adaptPlatformSuite))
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

    const activeAgent = agents.find((a) => a.agentKey === selectedAgentKey) || agents[0]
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
    ) || modelDeployments[0]
    const currentScopeKey = scopeKey(selectedAgentKey, selectedSuiteId, activeModelDeployment.modelDeploymentId)

    const scopedRuns = useMemo(
      () => runs.filter((r) => (
        r.agentKey === selectedAgentKey
        && r.suiteVersionId === selectedSuiteId
        && r.modelDeploymentId === activeModelDeployment.modelDeploymentId
      )),
      [runs, selectedAgentKey, selectedSuiteId, activeModelDeployment.modelDeploymentId],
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
          const m = computeRunMetrics(run)
          return {
            runId: run.runId,
            label: `${suite.suiteVersionId} ${suite.name}`,
            shortLabel: suite.suiteVersionId.replace('SV-2026.', ''),
            passRate: m.passRate,
          }
        }).filter(Boolean)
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
        const m = computeRunMetrics(run)
        return {
          runId: run.runId,
          label: `${ag.name} ${ag.activeRelease}`,
          shortLabel: ag.name,
          passRate: m.passRate,
        }
      }).filter(Boolean)
    }, [entryMode, compatibleSuites, compatibleAgents, runs, selectedAgentKey, selectedSuiteId, activeModelDeployment.modelDeploymentId, trendWindow])

    // ── Mutation Handlers (In-Memory Stage 1 State) ──

    function handleCreateRun({ agentKey, agentVersion, suiteVersionId, modelDeployment }) {
      const suite = suites.find((s) => s.suiteVersionId === suiteVersionId)
      const resolvedDeployment = modelDeployments.find(
        (deployment) => deployment.modelDeploymentId === modelDeployment?.modelDeploymentId,
      ) || modelDeployments[0]
      const nextNum = runs.reduce((max, r) => {
        const num = Number(r.runId.replace('RUN-', '')) || 2400
        return Math.max(max, num)
      }, 2412) + 1
      const newRunId = `RUN-${nextNum}`
      const memberCases = (suite?.members || []).map((ref) => {
        const cid = ref.split('@')[0]
        const found = cases.find((c) => c.caseId === cid)
        return {
          caseId: cid,
          title: found ? found.title : cid,
          verdict: 'PENDING',
          score: null,
          evidence: '已入队，等待评测执行器领取（阶段 1 本地假数据模拟）。',
        }
      })
      const nextRun = {
        runId: newRunId,
        agentKey,
        agentVersion,
        suiteVersionId,
        corpusRev: suite?.corpusRev || '706a2d4',
        status: 'QUEUED',
        dateLabel: '刚刚',
        createdAt: formatNow(),
        createdBy: 'admin',
        totalCases: suite?.totalCases || memberCases.length || 20,
        executedCases: 0,
        basePassed: 0,
        baseFailed: 0,
        modelLabel: `${resolvedDeployment.modelId} / ${resolvedDeployment.displayName}`,
        ...deploymentFields(resolvedDeployment),
        caseResults: memberCases,
      }
      setRuns((prev) => [nextRun, ...prev])
      setRunFilter('ALL')
      setModal(null)
      setActiveTab('runs')
      showToast(`已发起评测运行 ${newRunId}（状态：QUEUED）`)
    }

    function handleCancelRun(runId) {
      setRuns((prev) => prev.map((r) => (
        r.runId === runId && (r.status === 'QUEUED' || r.status === 'RUNNING')
          ? { ...r, status: 'CANCELLED' }
          : r
      )))
      showToast(`已取消评测运行 ${runId}`)
    }

    function handleRerun(run) {
      handleCreateRun({
        agentKey: run.agentKey,
        agentVersion: run.agentVersion,
        suiteVersionId: run.suiteVersionId,
        modelDeployment: modelDeployments.find(
          (deployment) => deployment.modelDeploymentId === run.modelDeploymentId,
        ) || {
          modelDeploymentId: run.modelDeploymentId,
          displayName: run.modelName || run.modelLabel,
          modelId: run.modelId || 'unknown',
          revisionLabel: modelRevisionLabel(run),
        },
      })
    }

    function handleSetBaseline(run) {
      if (!canSetBaseline(run)) {
        showToast(`仅允许将已完成或待复核且有可判定用例的运行设为基线（${run?.runId || ''} 不可用）`)
        return
      }
      const key = scopeKey(run.agentKey, run.suiteVersionId, run.modelDeploymentId)
      setBaselines((prev) => ({ ...prev, [key]: run.runId }))
      showToast(`已将 ${run.runId} 设为 ${run.suiteVersionId} / ${modelLabel(run)} 当前基线`)
    }

    function handleManualReview(runId, caseId, verdict) {
      const targetRun = runs.find((r) => r.runId === runId)
      if (!targetRun || (targetRun.status !== 'REVIEW_REQUIRED' && targetRun.status !== 'COMPLETED')) {
        showToast('仅已完成或待复核的运行支持逐例人工复核')
        return
      }
      const existingItem = (targetRun.caseResults || []).find((c) => c.caseId === caseId)
      if (!existingItem || existingItem.verdict === verdict) return

      setRuns((prev) => prev.map((r) => {
        if (r.runId !== runId) return r
        const nextResults = r.caseResults.map((item) => {
          if (item.caseId !== caseId) return item
          const cleanEvidence = item.evidence.replace(/\s*\[人工复核：[^\]]+\]\s*$/g, '')
          return {
            ...item,
            verdict,
            score: verdict === 'PASS' ? 1.0 : 0.0,
            evidence: `${cleanEvidence} [人工复核：${verdict === 'PASS' ? '通过' : '失败'}]`,
          }
        })
        const stillPending = nextResults.some((item) => item.verdict === 'NEEDS_REVIEW')
        const nextStatus = r.status === 'REVIEW_REQUIRED' && !stillPending ? 'COMPLETED' : r.status
        return { ...r, caseResults: nextResults, status: nextStatus }
      }))
      showToast(`已提交人工复核：${runId} / ${caseId} → ${verdict === 'PASS' ? '通过' : '失败'}`)
    }

    async function handleCaseStatus(caseId, nextStatus) {
      const item = cases.find((c) => c.caseId === caseId)
      const benchmarkCaseId = item?.benchmarkCaseId || caseId
      if (platformStatus !== 'connected') {
        showToast(`平台未连接，无法更新用例 ${caseId}`)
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
        showToast(`用例 ${caseId} 状态已更新为 ${formatCaseStatus(nextStatus).label}`)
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

    async function handleUpdateCase(caseId, { title, type, prompt, rubric }) {
      const item = cases.find((c) => c.caseId === caseId)
      if (!item) {
        showToast(`未找到用例 ${caseId}`)
        return
      }
      if (!isCaseEditable(item)) {
        showToast('仅草稿或需修改的用例可编辑；待审核或已通过用例已锁定')
        return
      }
      if (platformStatus !== 'connected') {
        showToast(`平台未连接，无法编辑用例 ${caseId}`)
        return
      }
      try {
        const benchmarkCaseId = item.benchmarkCaseId || caseId
        const updated = await platformRequest(`/paper-agent-platform/benchmark-cases/${encodeURIComponent(benchmarkCaseId)}`, {
          method: 'PUT',
          body: JSON.stringify(toUpdateCasePayload(item, { title, type, prompt, rubric })),
        })
        await refreshPlatformData()
        setModal(null)
        const nextStatus = adaptPlatformCase(updated).status || item.status
        showToast(`已保存用例 ${caseId} 的修改，当前状态：${formatCaseStatus(nextStatus).label}`)
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }

    async function handlePublishSuite({ name, purpose, selectedMembers }) {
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
            description: `维护台发布，包含 ${selectedMembers.length} 条已审核用例`,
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
              compatibleAgents: ['paper-agent'],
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

    function handleRsiAdopt(exp) {
      setRsiList((prev) => prev.map((item) => {
        if (item.expId === exp.expId) return { ...item, status: 'ADOPTED' }
        if (item.agentKey === exp.agentKey && item.status === 'ADOPTED') {
          return { ...item, status: 'SUPERSEDED' }
        }
        return item
      }))
      setAgents((prev) => prev.map((ag) => (
        ag.agentKey === exp.agentKey
          ? {
              ...ag,
              activeRelease: exp.candidateVersion,
              releases: ag.releases.includes(exp.candidateVersion)
                ? ag.releases
                : [exp.candidateVersion, ...ag.releases],
            }
          : ag
      )))
      setModal(null)
      showToast(`已采用候选版本 ${exp.candidateVersion}（原基线 ${exp.baseVersion} 可随时回退）`)
    }

    function handleRsiRollback(exp) {
      setRsiList((prev) => prev.map((item) => (
        item.expId === exp.expId ? { ...item, status: 'ROLLED_BACK' } : item
      )))
      setAgents((prev) => prev.map((ag) => (
        ag.agentKey === exp.agentKey ? { ...ag, activeRelease: exp.baseVersion } : ag
      )))
      setModal(null)
      showToast(`已回退至基线版本 ${exp.baseVersion}`)
    }

    function handleStartRsi() {
      const nextNum = rsiList.reduce((max, e) => Math.max(max, Number(e.expId.replace('RSI-', '')) || 100), 109) + 1
      const expId = `RSI-${nextNum}`
      const created = {
        expId,
        agentKey: selectedAgentKey,
        baseVersion: activeAgent.activeRelease,
        candidateVersion: `${activeAgent.activeRelease}-cand${nextNum}`,
        targetScope: 'citation-check/SKILL.md + 行为 Prompt',
        trainSuite: 'SV-2026.12-03',
        valSuite: 'SV-2026.11-28',
        testSuite: 'SV-2026.11-20',
        valDelta: '评估中',
        testDelta: '—',
        status: 'RUNNING',
        rounds: 1,
        createdAt: formatNow(),
        summary: '本地假数据发起的离线 RSI 候选实验占位，阶段 3 接通 Docker 沙箱与 ARSI。',
      }
      setRsiList((prev) => [created, ...prev])
      showToast(`已发起 RSI 实验 ${expId}`)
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
                      'aria-pressed': su.suiteVersionId === selectedSuiteId,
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
                      'aria-pressed': su.suiteVersionId === selectedSuiteId,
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
                      'aria-pressed': ag.agentKey === selectedAgentKey,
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
                  const refs = suites.filter((s) => s.members.some((m) => m.startsWith(`${item.caseId}@`)))
                  return h(
                    'tr',
                    {
                      key: item.caseId,
                      ...clickableRowProps(() => setModal({ type: 'case', caseId: item.caseId })),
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
                              'data-case-edit': item.caseId,
                              onClick: (e) => {
                                e.stopPropagation()
                                setModal({ type: 'editcase', caseId: item.caseId })
                              },
                            }, '编辑')
                          : null,
                        h('button', {
                          type: 'button',
                          className: 'pa-btn pa-btn-sm',
                          'data-case-open': item.caseId,
                          onClick: (e) => {
                            e.stopPropagation()
                            setModal({ type: 'case', caseId: item.caseId })
                          },
                        }, '详情 / 审核'),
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
      const filtered = runs.filter((r) => runFilter === 'ALL' || r.status === runFilter)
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
            h('p', { className: 'pa-subtitle' }, '管理评测队列、取消、按原配置复跑及逐例人工复核'),
          ),
          h(
            'div',
            { className: 'pa-actions' },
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
              ['CANCELLED', '已取消'],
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
                  h('th', { scope: 'col' }, 'Agent / 版本'),
                  h('th', { scope: 'col' }, '评测集'),
                  h('th', { scope: 'col' }, '目标模型'),
                  h('th', { scope: 'col' }, '通过率'),
                  h('th', { scope: 'col' }, '覆盖率'),
                  h('th', { scope: 'col' }, '状态'),
                  h('th', { scope: 'col' }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                filtered.map((run) => {
                  const m = computeRunMetrics(run)
                  const st = formatRunStatus(run.status)
                  const isBase = baselines[scopeKey(run.agentKey, run.suiteVersionId, run.modelDeploymentId)] === run.runId
                  const ag = agents.find((a) => a.agentKey === run.agentKey)
                  return h(
                    'tr',
                    {
                      key: run.runId,
                      ...clickableRowProps(() => setModal({ type: 'run', runId: run.runId })),
                    },
                    h(
                      'td',
                      { className: 'pa-mono pa-nowrap' },
                      run.runId,
                      isBase ? h('span', { className: 'pa-badge pa-badge-business', style: { marginLeft: '6px' } }, '基线') : null,
                    ),
                    h('td', { className: 'pa-nowrap' }, `${ag ? ag.name : run.agentKey} · ${run.agentVersion}`),
                    h('td', { className: 'pa-mono pa-nowrap' }, run.suiteVersionId),
                    h(
                      'td',
                      { className: 'pa-nowrap', title: `${run.modelId || 'unknown'} · ${run.modelDeploymentId || 'unknown'}` },
                      modelLabel(run),
                    ),
                    h('td', { className: 'pa-nowrap' }, m.passRateText),
                    h('td', { className: 'pa-nowrap' }, m.coverageText),
                    h('td', { className: 'pa-nowrap' }, h('span', { className: `pa-badge pa-badge-${st.tone}` }, st.label)),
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
                          : null,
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

    function renderReport() {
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
        const bv = b?.verdict || '—'
        const cv = c?.verdict || '—'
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
                  disabled: !candCanBeBaseline,
                  title: candCanBeBaseline ? undefined : '仅已完成或待复核且有可判定用例的运行可设为基线',
                  onClick: () => handleSetBaseline(candRun),
                }, `将 ${candRun.runId} 设为基线`)
              : null,
          ),
        ),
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

    function renderRsi() {
      const shownFeedback = feedbacks.filter((f) => fbFilter === 'ALL' || f.status === fbFilter)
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
            h('p', { className: 'pa-subtitle' }, '审核脱敏用户反馈并整理为用例，跟踪 RSI 候选迭代、采用与回退'),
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
                h('span', { className: fb.status === 'PENDING' ? 'pa-badge pa-badge-warn' : fb.status === 'CONVERTED' ? 'pa-badge pa-badge-success' : 'pa-badge pa-badge-neutral' }, fb.status === 'PENDING' ? '待审核' : fb.status === 'CONVERTED' ? `已转用例 ${fb.convertedCaseId || ''}` : '已忽略'),
                h('span', { className: 'pa-card-meta' }, `${fb.agentVersion} · 语料 ${fb.corpusRev} · ${fb.userLabel}`),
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
          h('h2', { className: 'pa-card-title' }, 'RSI 离线进化实验与候选'),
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
                  h('th', { scope: 'col' }, '实验'),
                  h('th', { scope: 'col' }, '基线 → 候选'),
                  h('th', { scope: 'col' }, '修改范围'),
                  h('th', { scope: 'col' }, '验证集 / 独立测试'),
                  h('th', { scope: 'col' }, '状态'),
                  h('th', { scope: 'col' }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                rsiList.map((exp) => h(
                  'tr',
                  { key: exp.expId },
                  h('td', { className: 'pa-mono pa-nowrap' }, exp.expId),
                  h('td', { className: 'pa-mono pa-nowrap' }, `${exp.baseVersion} → ${exp.candidateVersion}`),
                  h('td', null, exp.targetScope),
                  h('td', { className: 'pa-mono pa-nowrap' }, `${exp.valDelta} / ${exp.testDelta}`),
                  h(
                    'td',
                    { className: 'pa-nowrap' },
                    h(
                      'span',
                      {
                        className: exp.status === 'ADOPTED'
                          ? 'pa-badge pa-badge-success'
                          : exp.status === 'CANDIDATE_READY'
                            ? 'pa-badge pa-badge-business'
                            : exp.status === 'ROLLED_BACK' || exp.status === 'SUPERSEDED'
                              ? 'pa-badge pa-badge-neutral'
                              : 'pa-badge pa-badge-warn',
                      },
                      exp.status === 'ADOPTED'
                        ? '已采用'
                        : exp.status === 'CANDIDATE_READY'
                          ? '待采用'
                          : exp.status === 'ROLLED_BACK'
                            ? '已回退'
                            : exp.status === 'SUPERSEDED'
                              ? '已被替代'
                              : '运行中',
                    ),
                  ),
                  h(
                    'td',
                    { className: 'pa-nowrap' },
                    h(
                      'div',
                      { className: 'pa-actions' },
                      h('button', {
                        type: 'button',
                        className: 'pa-btn pa-btn-sm',
                        onClick: () => setModal({ type: 'rsi', expId: exp.expId }),
                      }, '详情'),
                      exp.status === 'CANDIDATE_READY'
                        ? h('button', {
                            type: 'button',
                            className: 'pa-btn pa-btn-sm pa-btn-primary',
                            'data-rsi-adopt': exp.expId,
                            onClick: () => handleRsiAdopt(exp),
                          }, '采用候选')
                        : null,
                      exp.status === 'ADOPTED'
                        ? h('button', {
                            type: 'button',
                            className: 'pa-btn pa-btn-sm pa-btn-danger',
                            'data-rsi-rollback': exp.expId,
                            onClick: () => handleRsiRollback(exp),
                          }, '回退基线')
                        : null,
                    ),
                  ),
                )),
              ),
            ),
          ),
        ),
      )
    }

    function renderModal() {
      if (!modal) return null
      const closeModal = () => setModal(null)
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
      if (modal.type === 'editcase') {
        const item = cases.find((c) => c.caseId === modal.caseId)
        if (!item || !isCaseEditable(item)) return null
        return h(NewCaseModal, {
          key: `edit-case-${item.benchmarkCaseId}`,
          initialCase: item,
          onClose: closeModal,
          onSubmit: (fields) => handleUpdateCase(item.caseId, fields),
        })
      }
      if (modal.type === 'newsuite') {
        return h(NewSuiteModal, { cases, onClose: closeModal, onSubmit: handlePublishSuite })
      }
      if (modal.type === 'run') {
        const run = runs.find((r) => r.runId === modal.runId)
        if (!run) return null
        const m = computeRunMetrics(run)
        const st = formatRunStatus(run.status)
        const allowBaseline = canSetBaseline(run)
        const allowManualReview = run.status === 'REVIEW_REQUIRED' || run.status === 'COMPLETED'
        const pendingLabel = run.status === 'QUEUED' ? '排队中' : run.status === 'CANCELLED' ? '已取消' : '执行中'
        return h(
          ModalFrame,
          {
            title: `运行详情 · ${run.runId}`,
            subtitle: `${run.agentKey}@${run.agentVersion} × ${run.suiteVersionId} · 语料 ${run.corpusRev} · 模型 ${modelLabel(run)}`,
            onClose: closeModal,
            footer: [
              run.status === 'QUEUED' || run.status === 'RUNNING'
                ? h('button', { key: 'cancel', type: 'button', className: 'pa-btn pa-btn-danger', onClick: () => handleCancelRun(run.runId) }, '取消运行')
                : null,
              h('button', { key: 'rerun', type: 'button', className: 'pa-btn', onClick: () => handleRerun(run) }, '按原配置复跑'),
              h('button', {
                key: 'base',
                type: 'button',
                className: 'pa-btn pa-btn-primary',
                'data-modal-set-baseline': run.runId,
                disabled: !allowBaseline,
                title: allowBaseline ? undefined : '仅已完成或待复核且有可判定用例的运行可设为基线',
                onClick: () => handleSetBaseline(run),
              }, '设为当前基线'),
            ],
          },
          h(
            'div',
            { className: 'pa-scope-row' },
            h(
              'div',
              { className: 'pa-scope-group' },
              h('span', { className: `pa-badge pa-badge-${st.tone}` }, st.label),
              h('span', { className: 'pa-card-meta' }, `通过率 ${m.passRateText} · 覆盖率 ${m.coverageText} · 待复核 ${m.needsReview}`),
            ),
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
                  h('th', { scope: 'col' }, '用例'),
                  h('th', { scope: 'col' }, '证据摘要'),
                  h('th', { scope: 'col' }, '判定'),
                  h('th', { scope: 'col' }, '人工复核'),
                ),
              ),
              h(
                'tbody',
                null,
                run.caseResults.map((item) => h(
                  'tr',
                  { key: item.caseId },
                  h('td', { className: 'pa-mono pa-nowrap' }, item.caseId),
                  h('td', null, item.evidence),
                  h('td', { className: 'pa-mono pa-nowrap' }, item.verdict),
                  h(
                    'td',
                    { className: 'pa-nowrap' },
                    allowManualReview && item.verdict !== 'PENDING'
                      ? h(
                          'div',
                          { className: 'pa-actions' },
                          h('button', {
                            type: 'button',
                            className: 'pa-btn pa-btn-sm',
                            'data-review-pass': item.caseId,
                            disabled: item.verdict === 'PASS',
                            onClick: () => handleManualReview(run.runId, item.caseId, 'PASS'),
                          }, '判定通过'),
                          h('button', {
                            type: 'button',
                            className: 'pa-btn pa-btn-sm pa-btn-danger',
                            'data-review-fail': item.caseId,
                            disabled: item.verdict === 'FAIL',
                            onClick: () => handleManualReview(run.runId, item.caseId, 'FAIL'),
                          }, '判定失败'),
                        )
                      : h('span', { className: 'pa-card-meta' }, item.verdict === 'PENDING' ? pendingLabel : '不可复核'),
                  ),
                )),
              ),
            ),
          ),
        )
      }
      if (modal.type === 'case') {
        const item = cases.find((c) => c.caseId === modal.caseId)
        if (!item) return null
        const st = formatCaseStatus(item.status)
        return h(
          ModalFrame,
          {
            title: `用例详情 · ${item.caseId}@${item.version}`,
            subtitle: `${item.type} · ${item.corpusRev} · 作者 ${item.author}`,
            onClose: closeModal,
            footer: [
              isCaseEditable(item)
                ? h('button', {
                    key: 'edit',
                    type: 'button',
                    className: 'pa-btn',
                    'data-case-edit-modal': item.caseId,
                    onClick: () => setModal({ type: 'editcase', caseId: item.caseId }),
                  }, '编辑用例')
                : null,
              item.status === 'DRAFT' || item.status === 'CHANGES_REQUESTED'
                ? h('button', { key: 'sub', type: 'button', className: 'pa-btn', onClick: () => handleCaseStatus(item.caseId, 'IN_REVIEW') }, '提交审核')
                : null,
              item.status === 'IN_REVIEW'
                ? h('button', {
                    key: 'rej',
                    type: 'button',
                    className: 'pa-btn pa-btn-danger',
                    'data-case-reject': item.caseId,
                    onClick: () => handleCaseStatus(item.caseId, 'CHANGES_REQUESTED'),
                  }, '退回修改')
                : null,
              item.status === 'IN_REVIEW'
                ? h('button', {
                    key: 'app',
                    type: 'button',
                    className: 'pa-btn pa-btn-primary',
                    'data-case-approve': item.caseId,
                    onClick: () => handleCaseStatus(item.caseId, 'APPROVED'),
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
            const cid = ref.split('@')[0]
            const found = cases.find((c) => c.caseId === cid)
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
      if (modal.type === 'rsi') {
        const exp = rsiList.find((e) => e.expId === modal.expId)
        if (!exp) return null
        return h(
          ModalFrame,
          {
            title: `RSI 实验详情 · ${exp.expId}`,
            subtitle: `${exp.baseVersion} → ${exp.candidateVersion} · 轮次 ${exp.rounds}`,
            onClose: closeModal,
            footer: [
              exp.status === 'CANDIDATE_READY'
                ? h('button', { key: 'adopt', type: 'button', className: 'pa-btn pa-btn-primary', onClick: () => handleRsiAdopt(exp) }, '采用候选')
                : null,
              exp.status === 'ADOPTED'
                ? h('button', { key: 'rb', type: 'button', className: 'pa-btn pa-btn-danger', onClick: () => handleRsiRollback(exp) }, '回退至基线')
                : null,
            ],
          },
          h('div', { className: 'pa-card' }, h('div', { className: 'pa-field-label' }, '修改范围与结论'), h('div', null, `${exp.targetScope}：${exp.summary}`)),
          h(
            'dl',
            { className: 'pa-kv-list' },
            [
              ['训练集', exp.trainSuite],
              ['验证集', `${exp.valSuite} (${exp.valDelta})`],
              ['独立测试集', `${exp.testSuite} (${exp.testDelta})`],
            ].map(([k, v]) => h('div', { key: k, className: 'pa-kv-row' }, h('dt', { className: 'pa-kv-key' }, k), h('dd', { className: 'pa-kv-val pa-mono' }, v))),
          ),
        )
      }
      return null
    }

    const tabs = [
      { id: 'overview', label: '评测概览', count: null },
      { id: 'cases', label: '用例库', count: cases.length },
      { id: 'suites', label: '评测集', count: suites.length },
      { id: 'runs', label: '评测运行', count: runs.length },
      { id: 'report', label: '结果与对照', count: null },
      { id: 'rsi', label: '反馈与 RSI', count: pendingFeedbackCount },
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
                  : renderRsi(),
      ),
      renderModal(),
      toast ? h('div', { className: 'pa-toast', role: 'status', 'data-testid': 'benchmark-toast' }, toast) : null,
    )
  }
}
