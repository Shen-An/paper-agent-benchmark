import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { DEFAULT_CONFIG, PLATFORM_PROXY_PREFIX, apply as applyHost, createPlatformProxyHandler, name as hostPluginName, resolvePluginConfig } from '../index.js'
import { createPaperAgentSkillProvider, parseSkillMarkdown, PROJECT_SKILL_PROVIDER_NAME } from '../skill-provider.js'
import { buildClientBundleSource } from '../scripts/build-client.mjs'
import { INITIAL_RUNS, computeRunMetrics, canSetBaseline, formatSuitePurpose, toUpdateCasePayload } from '../src/client/benchmark-data.js'
import {
  filterRegressionRuns,
  formatRsiBudget,
  formatRsiTargetScope,
  isActiveRsiExperiment,
  normalizeRsiExperiment,
} from '../src/client/benchmark-console.js'
import { resolveWorkspaceSample } from '../src/client/workspace-samples.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG_DIR = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(PKG_DIR, '..', '..')
const CLIENT_BUNDLE = path.join(PKG_DIR, 'dist', 'client.js')
const PKG_JSON_PATH = path.join(PKG_DIR, 'package.json')
const BUNDLE_PATCH_PATH = path.join(PKG_DIR, 'cordis.patch.yml')
const WEB_PATCH_PATH = path.join(REPO_ROOT, 'profiles', 'web', 'cordis.patch.yml')

function stripYamlComments(content) {
  return content
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n')
}

function depsEqual(prevDeps, nextDeps) {
  if (!prevDeps || !nextDeps || prevDeps.length !== nextDeps.length) return false
  for (let i = 0; i < prevDeps.length; i += 1) {
    if (!Object.is(prevDeps[i], nextDeps[i])) return false
  }
  return true
}

function createMockReact() {
  const hookStore = new Map()
  let currentPath = 'root'
  let stateCursor = 0
  let refCursor = 0
  let memoCursor = 0
  let effectCursor = 0
  let storeCursor = 0
  let pendingEffects = []
  let activePaths = new Set()

  function createBucket(componentType) {
    return {
      type: componentType,
      states: [],
      refs: [],
      memos: [],
      effects: [],
      stores: [],
    }
  }

  function cleanupBucket(bucket) {
    for (const eff of bucket.effects) {
      if (typeof eff?.cleanup === 'function') {
        eff.cleanup()
        eff.cleanup = undefined
      }
    }
    for (const st of bucket.stores) {
      if (typeof st?.unsub === 'function') {
        st.unsub()
        st.unsub = undefined
      }
    }
  }

  function getBucket(key) {
    if (!hookStore.has(key)) {
      hookStore.set(key, createBucket(null))
    }
    return hookStore.get(key)
  }

  function createElement(type, props, ...children) {
    const flatChildren = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)
    return {
      type,
      props: {
        ...(props || {}),
        children: flatChildren,
      },
    }
  }

  function useState(initialValue) {
    const bucket = getBucket(currentPath)
    const idx = stateCursor++
    if (!(idx in bucket.states)) {
      bucket.states[idx] = typeof initialValue === 'function' ? initialValue() : initialValue
    }
    const capturedPath = currentPath
    const setState = (next) => {
      const targetBucket = hookStore.get(capturedPath)
      if (!targetBucket) return
      targetBucket.states[idx] = typeof next === 'function' ? next(targetBucket.states[idx]) : next
    }
    return [bucket.states[idx], setState]
  }

  function useRef(initialValue) {
    const bucket = getBucket(currentPath)
    const idx = refCursor++
    if (!(idx in bucket.refs)) {
      bucket.refs[idx] = { current: initialValue }
    }
    return bucket.refs[idx]
  }

  function useMemo(factory, deps) {
    const bucket = getBucket(currentPath)
    const idx = memoCursor++
    const prev = bucket.memos[idx]
    if (!prev || !deps || !depsEqual(prev.deps, deps)) {
      const value = factory()
      bucket.memos[idx] = { value, deps: deps ? [...deps] : null }
      return value
    }
    return prev.value
  }

  function useEffect(effectFn, deps) {
    const bucket = getBucket(currentPath)
    const idx = effectCursor++
    const prev = bucket.effects[idx]
    const shouldRun = !prev || !deps || !depsEqual(prev.deps, deps)
    if (shouldRun) {
      pendingEffects.push({ bucket, idx, effectFn, deps: deps ? [...deps] : null, prev })
    }
  }

  const externalStoreStats = {
    subscribeCount: 0,
    unsubscribeCount: 0,
  }

  function useSyncExternalStore(subscribe, getSnapshot) {
    const bucket = getBucket(currentPath)
    const idx = storeCursor++
    const prev = bucket.stores[idx]
    if (!prev || prev.subscribe !== subscribe) {
      if (typeof prev?.unsub === 'function') {
        prev.unsub()
        externalStoreStats.unsubscribeCount += 1
      }
      externalStoreStats.subscribeCount += 1
      const rawUnsub = subscribe(() => {})
      const unsub = typeof rawUnsub === 'function'
        ? () => {
            rawUnsub()
            externalStoreStats.unsubscribeCount += 1
          }
        : undefined
      bucket.stores[idx] = { subscribe, unsub }
    }
    return getSnapshot()
  }

  function renderTree(Component, props = {}) {
    pendingEffects = []
    const nextActivePaths = new Set()

    const expand = (node, nodePath) => {
      if (node === null || node === undefined || typeof node !== 'object') {
        return node
      }
      if (typeof node.type === 'function') {
        const key = node.props?.key !== undefined ? `${nodePath}[k=${node.props.key}]` : nodePath
        nextActivePaths.add(key)

        const existing = hookStore.get(key)
        if (!existing || existing.type !== node.type) {
          if (existing) cleanupBucket(existing)
          hookStore.set(key, createBucket(node.type))
        }

        const prevPath = currentPath
        const prevSC = stateCursor
        const prevRC = refCursor
        const prevMC = memoCursor
        const prevEC = effectCursor
        const prevStC = storeCursor
        currentPath = key
        stateCursor = 0
        refCursor = 0
        memoCursor = 0
        effectCursor = 0
        storeCursor = 0
        const rendered = node.type(node.props || {})
        currentPath = prevPath
        stateCursor = prevSC
        refCursor = prevRC
        memoCursor = prevMC
        effectCursor = prevEC
        storeCursor = prevStC
        return expand(rendered, `${key}/fn`)
      }

      if (typeof node.props?.ref === 'object' && node.props.ref !== null) {
        node.props.ref.current = {
          tagName: String(node.type || '').toUpperCase(),
          focused: false,
          scrolledIntoViewCount: 0,
          focus() { this.focused = true },
          scrollIntoView() { this.scrolledIntoViewCount += 1 },
          contains() { return false },
          querySelector() { return null },
        }
      }

      return {
        ...node,
        props: {
          ...(node.props || {}),
          children: (node.props?.children || []).map((child, idx) => expand(child, `${nodePath}.${idx}`)),
        },
      }
    }

    const tree = expand(createElement(Component, props), 'root')

    // Unmount components that disappeared from the tree
    for (const [key, bucket] of [...hookStore.entries()]) {
      if (!nextActivePaths.has(key)) {
        cleanupBucket(bucket)
        hookStore.delete(key)
      }
    }
    activePaths = nextActivePaths

    // Flush effects after commit
    for (const entry of pendingEffects) {
      if (typeof entry.prev?.cleanup === 'function') {
        entry.prev.cleanup()
      }
      const cleanup = entry.effectFn()
      entry.bucket.effects[entry.idx] = {
        deps: entry.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      }
    }
    pendingEffects = []

    return tree
  }

  function unmountTree() {
    for (const [, bucket] of [...hookStore.entries()]) {
      cleanupBucket(bucket)
    }
    hookStore.clear()
    activePaths.clear()
  }

  return {
    createElement,
    useState,
    useRef,
    useMemo,
    useEffect,
    useSyncExternalStore,
    renderTree,
    unmountTree,
    externalStoreStats,
  }
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.props?.children || []) {
    collectNodes(child, predicate, out)
  }
  return out
}

function collectText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.props?.children || []).map(collectText).join(' ')
}

async function flushPromises(times = 8) {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function createEventTargetMock() {
  const listeners = new Map()
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn(event)
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0
    },
  }
}

function loadClientBundle(reactRuntime, { withDocument = true, testConcat = false, fetchImpl = null, factoryOptions = undefined, timers = undefined } = {}) {
  const source = readFileSync(CLIENT_BUNDLE, 'utf8')
  const registeredModules = []
  const styleNodes = []
  const winEvents = createEventTargetMock()
  const docEvents = createEventTargetMock()

  const head = {
    querySelector(selector) {
      return styleNodes.find((el) => selector.includes(el.attrs['data-paper-agent-plugin-style'])) || null
    },
    appendChild(el) {
      el.parentNode = head
      styleNodes.push(el)
      return el
    },
    removeChild(el) {
      const idx = styleNodes.indexOf(el)
      if (idx >= 0) styleNodes.splice(idx, 1)
      el.parentNode = null
      return el
    },
  }

  const documentMock = {
    head,
    addEventListener: docEvents.addEventListener,
    removeEventListener: docEvents.removeEventListener,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        attrs: {},
        textContent: '',
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] ?? null },
        remove() { head.removeChild(this) },
      }
    },
  }

  const sandbox = {
    window: {
      addEventListener: winEvents.addEventListener,
      removeEventListener: winEvents.removeEventListener,
      __ModuleLoader__: {
        load(descriptor) {
          registeredModules.push(descriptor)
        },
      },
    },
  }
  if (fetchImpl) sandbox.fetch = fetchImpl
  if (timers) Object.assign(sandbox, timers)
  if (withDocument) {
    sandbox.document = documentMock
  }

  const initialGlobals = new Set(Object.keys(sandbox))
  const scriptBody = testConcat
    ? `(function(){})\n${source}\n(function(){})()`
    : source

  vm.runInNewContext(scriptBody, sandbox, { filename: CLIENT_BUNDLE })
  assert.equal(registeredModules.length, 1, 'client bundle must register exactly one DSH module')

  const leakedGlobals = Object.keys(sandbox).filter((k) => !initialGlobals.has(k))
  assert.deepEqual(leakedGlobals, [], 'client bundle must not leak top-level globals')

  const descriptor = registeredModules[0]
  const pluginExports = descriptor.factory((id) => {
    if (id === 'react') return reactRuntime
    throw new Error(`Unexpected external require: ${id}`)
  }, factoryOptions)

  return { descriptor, pluginExports, styleNodes, winEvents, docEvents }
}

function createFakeCtx(workspaceSnapshot, { omitWorkspacesInitially = false } = {}) {
  const registrations = []
  const disposers = []
  const listeners = new Set()
  const deferredInjects = []
  let hasWorkspacesService = !omitWorkspacesInitially
  let currentSnap = workspaceSnapshot || {
    items: [
      { workspaceId: 'ws-alpha', title: '默认工作区', path: '/home/user/paper-agent' },
      { workspaceId: 'ws-survey', title: '对抗攻击综述', path: '/home/user/research/survey-attack' },
    ],
    state: 'idle',
    phase: 'ready',
    error: null,
  }

  const workspacesService = {
    list: {
      getSnapshot: () => currentSnap,
      subscribe(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
  }

  const ctx = {
    webServer: null,
    connection: { requestRejection: () => undefined },
    get(serviceName) {
      if (serviceName === 'workspaces' && hasWorkspacesService) return workspacesService
      if (serviceName === 'webServer') return ctx.webServer
      if (serviceName === 'connection') return ctx.connection
      return undefined
    },
    inject(services, callback) {
      const entry = { services, callback, disposed: false }
      deferredInjects.push(entry)
      const makeSubCtx = () => ({
        workspaces: workspacesService,
        get: ctx.get,
        effect: ctx.effect,
      })
      if (services.includes('workspaces') && hasWorkspacesService) {
        callback(makeSubCtx())
      }
      return {
        dispose() { entry.disposed = true },
      }
    },
    effect(fn) {
      const iter = fn()
      for (const disposer of iter) {
        if (typeof disposer === 'function') disposers.push(disposer)
      }
    },
    slots: {
      inject(slotName, factory) {
        const reg = factory()
        reg.slotName = slotName
        registrations.push(reg)
        return () => { reg.disposed = true }
      },
      register(options, component) {
        return { options, component, disposed: false }
      },
    },
  }

  return {
    ctx,
    registrations,
    setWorkspaceSnapshot(next) {
      currentSnap = next
      for (const fn of listeners) fn()
    },
    attachWorkspacesLater() {
      hasWorkspacesService = true
      for (const entry of deferredInjects) {
        if (!entry.disposed && entry.services.includes('workspaces')) {
          entry.callback({
            workspaces: workspacesService,
            get: ctx.get,
            effect: ctx.effect,
          })
        }
      }
    },
    disposeAll() {
      for (const dispose of [...disposers].reverse()) dispose()
    },
  }
}

function createPlatformFetchMock() {
  const requests = []
  const cases = new Map()
  const suites = new Map([[
    'SV-2026.12-03',
    {
      benchmarkSuiteId: 'SV-2026.12-03',
      suiteKey: 'SV-2026.12-03',
      versionNo: 1,
      name: '引用与表格核对',
      description: '平台已有发布评测集',
      purpose: 'REGRESSION',
      corpusRevisionId: '706a2d4',
      status: 'PUBLISHED',
      caseIds: [],
      cases: [],
      compatibleAgents: ['paper-agent', 'survey-agent'],
      publishedBy: 'admin',
      publishedAt: '2026-12-03T10:00:00Z',
    },
  ]])
  let nextCase = 1039
  let nextSuite = 1
  let nextSuiteKey = 'SV-2026-12-23'
  let nextRunSeq = 1
  const models = new Map([
    ['md-model-local', {
      id: 'md-model-local', modelDeploymentId: 'md-model-local', displayName: '本地冻结模型甲', modelId: 'frozen-a',
      modelMode: 'LOCAL_ENDPOINT', provider: 'local-openai', revisionLabel: 'rev-1', revisionStatus: 'PINNED',
      modelFingerprint: 'a'.repeat(64), enabled: true, parameters: { temperature: 0 }, endpointPolicy: { baseUrl: 'http://127.0.0.1:18099/v1' },
    }],
    ['md-model-unpinned', {
      id: 'md-model-unpinned', modelDeploymentId: 'md-model-unpinned', displayName: '别名未固定模型乙', modelId: 'alias-b',
      modelMode: 'LOCAL_ENDPOINT', provider: 'local-openai', revisionLabel: 'UNPINNED', revisionStatus: 'UNPINNED',
      modelFingerprint: 'b'.repeat(64), unpinnedWarning: true, enabled: true, parameters: { temperature: 0 }, endpointPolicy: { baseUrl: 'http://127.0.0.1:18099/v1' },
    }],
    ['md-model-byok', {
      id: 'md-model-byok', modelDeploymentId: 'md-model-byok', displayName: 'BYOK 模型丙', modelId: 'byok-c',
      modelMode: 'BYOK', provider: 'byok', revisionLabel: 'rev-3', revisionStatus: 'PINNED',
      modelFingerprint: 'c'.repeat(64), enabled: true, parameters: {}, endpointPolicy: { baseUrl: 'http://127.0.0.1:18099/v1' },
    }],
  ])
  const agents = [
    { agentKey: 'paper-agent', name: '论文 Agent', enabled: true, activeReleaseId: 'rel-paper-v1', activeRelease: '1.0.0',
      releases: [{ releaseId: 'rel-paper-v1', version: '1.0.0', contractVersion: '1.0', runnable: true, bundleDigest: 'd'.repeat(64), evalImageDigest: 'e'.repeat(64) }] },
  ]
  const runs = new Map()
  const rsiExperiments = new Map()
  const hooks = { createRun: null, createModel: null, rerun: null, review: null, listRuns: null, rsiExperiments: null }

  function mockRunView(run, includeResults = true) {
    const cr = run._caseResults || []
    const c = { PASSED: 0, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 }
    for (const item of cr) if (c[item.verdict] !== undefined) c[item.verdict] += 1
    const decidable = c.PASSED + c.FAILED
    const total = cr.length
    return {
      id: run.runId, runId: run.runId, agentKey: run.agentKey, agentReleaseId: run.agentReleaseId, agentVersion: run.agentVersion || '1.0.0',
      benchmarkSuiteId: run.benchmarkSuiteId, suiteVersionId: run.benchmarkSuiteId,
      modelDeploymentId: run.modelDeploymentId, modelLabel: run.modelLabel, modelName: run.modelLabel,
      modelId: run.modelId, modelProvider: 'local-openai', modelMode: 'LOCAL_ENDPOINT', revisionLabel: run.revisionLabel,
      revisionStatus: run.revisionStatus, modelFingerprint: run.modelFingerprint || 'f'.repeat(64),
      unpinnedWarning: run.revisionStatus === 'UNPINNED',
      status: run.status, runPurpose: run.runPurpose || 'REGRESSION', corpusRev: run.corpusRev || '706a2d4',
      comparisonScopeKey: run.comparisonScopeKey || 'cscope1234567890', runtimeProfileDigest: 'r'.repeat(64),
      evaluatorVersionId: 'rules-v1', epoch: run.epoch ?? 1, createdAt: run.createdAt, startedAt: run.startedAt || null, finishedAt: run.finishedAt || null,
      rerunOfRunId: run.rerunOfRunId || null,
      totalCount: total, executedCount: total - c.NOT_RUN, decidableCount: decidable,
      passRate: decidable === 0 ? null : Number((c.PASSED / decidable).toFixed(4)),
      coverageRate: total === 0 ? null : Number((decidable / total).toFixed(4)),
      outcomeCounts: c,
      caseResults: includeResults ? cr.map((x) => ({ ...x })) : [],
      resultsIncluded: includeResults,
      frozenManifest: includeResults ? (run.frozenManifest || { runId: run.runId, model: { modelDeploymentId: run.modelDeploymentId }, suite: { benchmarkCaseIds: cr.map((x) => x.benchmarkCaseId) }, runtimeProfile: { cpus: 2 } }) : undefined,
    }
  }

  function mockCreateRunInternal(body, rerunOfRunId = null) {
    const seq = nextRunSeq++
    const model = models.get(body.modelDeploymentId) || [...models.values()].find((m) => m.modelMode === 'LOCAL_ENDPOINT') || {}
    const suite = suites.get(body.benchmarkSuiteId)
    const sourceCaseIds = suite?.caseIds?.length ? suite.caseIds : ['C-MOCK-1', 'C-MOCK-2', 'C-MOCK-3']
    const caseResults = sourceCaseIds.map((cid, idx) => ({
      resultId: `res-${seq}-${idx + 1}`, id: `res-${seq}-${idx + 1}`, benchmarkCaseId: cid, caseId: cid,
      caseKey: `C-M${seq}-${idx + 1}`, title: `题目 ${idx + 1}`, caseType: 'QA',
      verdict: 'NOT_RUN', autoVerdict: 'NOT_RUN', score: null, durationMs: null, reason: null, evidence: [], reviewNote: null,
    }))
    const runId = `RUN-API-${String(seq).padStart(4, '0')}`
    const rec = {
      runId, agentKey: 'paper-agent', agentReleaseId: body.agentReleaseId, agentVersion: '1.0.0',
      benchmarkSuiteId: body.benchmarkSuiteId, modelDeploymentId: body.modelDeploymentId,
      modelLabel: model.displayName || model.modelId || '模型', modelId: model.modelId || 'frozen-model',
      revisionLabel: model.revisionLabel || 'rev-1', revisionStatus: model.revisionStatus || 'PINNED',
      modelFingerprint: model.modelFingerprint || 'f'.repeat(64),
      status: 'QUEUED', corpusRev: suite?.corpusRevisionId || '706a2d4',
      createdAt: new Date(Date.UTC(2026, 11, 24, 8, 0, seq)).toISOString(),
      _idempotencyKey: body.idempotencyKey || null, _requestKey: `${body.agentReleaseId}|${body.modelDeploymentId}|${body.benchmarkSuiteId}`,
      rerunOfRunId, _caseResults: caseResults,
    }
    runs.set(runId, rec)
    return rec
  }

  const json = (status, payload) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    async arrayBuffer() { return new TextEncoder().encode(JSON.stringify(payload)).buffer },
    async text() { return JSON.stringify(payload) },
  })

  async function fetchMock(url, options = {}) {
    const target = new URL(String(url), 'http://dsh.invalid')
    const method = (options.method || 'GET').toUpperCase()
    requests.push({ url: String(url), method, headers: options.headers || {}, body: options.body })
    const path = target.pathname
    if (path.endsWith('/benchmark-cases/import-sources') && method === 'GET') {
      return json(200, {
        items: [
          { source: 'cases/C.jsonl', name: 'C.jsonl', label: 'C 引用 · static', count: 2 },
          { source: 'cases/I.jsonl', name: 'I.jsonl', label: 'I 诊断', count: 1 },
        ],
      })
    }
    if (path.endsWith('/benchmark-cases/import') && method === 'POST') {
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      const id = 'C-DOC-1@v1'
      if (!cases.has(id)) {
        cases.set(id, {
          benchmarkCaseId: id,
          caseKey: 'C-DOC-1',
          version: 'v1',
          title: '文档导入用例',
          kind: 'CITATION_CHECK',
          status: body.targetStatus || 'DRAFT',
          corpusRevisionId: 'd34620c9b4553320dbc8cdff7209536d16b19d33',
          sourceIds: ['adversarial-examples/digest.md'],
          input: '文档中的真实题目',
          expectation: { requiredKeywords: ['迁移性'] },
          rubric: '按文档 gate 规则判定',
          author: 'admin',
          reviewedBy: body.targetStatus === 'APPROVED' ? 'admin' : null,
          reviewedAt: body.targetStatus === 'APPROVED' ? '2026-12-31T15:00:00Z' : null,
          reviewReason: null,
          createdAt: '2026-12-31T15:00:00Z',
          updatedAt: '2026-12-31T15:00:00Z',
        })
      }
      return json(200, {
        source: body.source,
        total: 2,
        imported: 2,
        skipped: 0,
        status: body.targetStatus || 'DRAFT',
        caseIds: [id],
      })
    }
    if (path.endsWith('/benchmark-cases') && method === 'GET') {
      return json(200, { items: [...cases.values()], nextCursor: null })
    }
    if (path.endsWith('/benchmark-cases') && method === 'POST') {
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      const caseKey = `C-${nextCase++}`
      const id = `${caseKey}@v1`
      const created = {
        benchmarkCaseId: id,
        caseKey,
        version: 'v1',
        title: body.title,
        kind: body.kind,
        status: 'DRAFT',
        corpusRevisionId: body.corpusRevisionId,
        sourceIds: body.sourceIds,
        input: body.input,
        expectation: body.expectation,
        rubric: body.rubric,
        author: 'admin',
        reviewedBy: null,
        reviewedAt: null,
        reviewReason: null,
        createdAt: '2026-12-23T08:00:00Z',
        updatedAt: '2026-12-23T08:00:00Z',
      }
      cases.set(id, created)
      return json(201, created)
    }
    const caseUpdateMatch = path.match(/\/benchmark-cases\/([^/]+)$/)
    if (caseUpdateMatch && method === 'PUT') {
      const id = decodeURIComponent(caseUpdateMatch[1])
      const item = cases.get(id)
      if (!item) return json(404, { status: 404, code: 'BENCHMARK_CASE_NOT_FOUND', detail: '用例不存在' })
      if (item.status === 'APPROVED') return json(409, { status: 409, code: 'CASE_VERSION_LOCKED', detail: '已审核用例不可修改，请创建新版本' })
      if (item.status !== 'DRAFT' && item.status !== 'CHANGES_REQUESTED') return json(409, { status: 409, code: 'CASE_IN_REVIEW', detail: '审核中的用例不可修改' })
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      Object.assign(item, {
        title: body.title,
        kind: body.kind,
        corpusRevisionId: body.corpusRevisionId,
        sourceIds: body.sourceIds,
        input: body.input,
        expectation: body.expectation,
        rubric: body.rubric,
        status: 'DRAFT',
        reviewReason: null,
        updatedAt: '2026-12-23T08:03:00Z',
      })
      return json(200, item)
    }
    if (caseUpdateMatch && method === 'DELETE') {
      const id = decodeURIComponent(caseUpdateMatch[1])
      if (!cases.has(id)) return json(404, { status: 404, code: 'BENCHMARK_CASE_NOT_FOUND', detail: '用例不存在' })
      cases.delete(id)
      return json(204, null)
    }
    const caseMatch = path.match(/\/benchmark-cases\/([^/]+)\/(submit|review)$/)
    if (caseMatch) {
      const id = decodeURIComponent(caseMatch[1])
      const item = cases.get(id)
      if (!item) return json(404, { status: 404, code: 'BENCHMARK_CASE_NOT_FOUND', detail: '用例不存在' })
      if (caseMatch[2] === 'submit') item.status = 'IN_REVIEW'
      else item.status = JSON.parse(Buffer.from(options.body).toString('utf8')).decision
      item.updatedAt = '2026-12-23T08:01:00Z'
      return json(200, item)
    }
    if (path.endsWith('/benchmark-suites') && method === 'GET') {
      return json(200, { items: [...suites.values()], nextCursor: null })
    }
    if (path.endsWith('/benchmark-suites') && method === 'POST') {
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      const suiteKey = `${nextSuiteKey}-${nextSuite++}`
      const id = `${suiteKey}-v0`
      const created = {
        benchmarkSuiteId: id,
        suiteKey,
        versionNo: 0,
        name: body.name,
        description: body.description || '',
        purpose: 'REGRESSION',
        corpusRevisionId: '',
        status: 'DRAFT',
        caseIds: [],
        cases: [],
        compatibleAgents: [],
        publishedBy: 'admin',
        publishedAt: null,
      }
      suites.set(id, created)
      return json(201, created)
    }
    const suitePublishMatch = path.match(/\/benchmark-suites\/([^/]+)\/versions$/)
    if (suitePublishMatch && method === 'POST') {
      const draftId = decodeURIComponent(suitePublishMatch[1])
      const draft = suites.get(draftId)
      if (!draft) return json(404, { status: 404, code: 'BENCHMARK_SUITE_NOT_FOUND', detail: '评测集草稿不存在' })
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      let maxVersion = 0
      for (const item of suites.values()) {
        if (item.suiteKey === draft.suiteKey && Number.isInteger(item.versionNo)) maxVersion = Math.max(maxVersion, item.versionNo)
      }
      const versionNo = maxVersion + 1
      const id = `${draft.suiteKey}-v${versionNo}`
      const published = {
        ...draft,
        benchmarkSuiteId: id,
        versionNo,
        name: body.name || draft.name,
        description: body.description == null ? draft.description : body.description,
        purpose: body.purpose,
        corpusRevisionId: body.corpusRevisionId,
        status: 'PUBLISHED',
        caseIds: body.caseIds,
        compatibleAgents: body.compatibleAgents || ['paper-agent'],
        publishedBy: 'admin',
        publishedAt: '2026-12-23T08:02:00Z',
      }
      suites.set(id, published)
      return json(201, published)
    }
    const suiteMatch = path.match(/\/benchmark-suites\/([^/]+)$/)
    if (suiteMatch && method === 'PUT') {
      const id = decodeURIComponent(suiteMatch[1])
      const suite = suites.get(id)
      if (!suite) return json(404, { status: 404, code: 'BENCHMARK_SUITE_NOT_FOUND', detail: '评测集不存在' })
      if (suite.versionNo !== 0) return json(409, { status: 409, code: 'SUITE_VERSION_LOCKED', detail: '已发布评测集不可修改，请发布新版本' })
      const body = JSON.parse(Buffer.from(options.body).toString('utf8'))
      Object.assign(suite, {
        name: body.name,
        description: body.description || '',
        caseIds: body.caseIds || [],
        compatibleAgents: body.compatibleAgents || suite.compatibleAgents || [],
      })
      return json(200, suite)
    }
    if (suiteMatch && method === 'DELETE') {
      const id = decodeURIComponent(suiteMatch[1])
      if (!suites.has(id)) return json(404, { status: 404, code: 'BENCHMARK_SUITE_NOT_FOUND', detail: '评测集不存在' })
      suites.delete(id)
      return json(204, null)
    }
    if (path.endsWith('/agents') && method === 'GET') {
      return json(200, { items: agents })
    }
    if (path.endsWith('/model-deployments') && method === 'GET') {
      return json(200, {
        items: [...models.values()].map((item) => {
          const { _rawKey, ...safe } = item
          return safe
        }),
      })
    }
    if (path.endsWith('/model-deployments') && method === 'POST') {
      const body = JSON.parse(typeof options.body === 'string' ? options.body : Buffer.from(options.body || '').toString('utf8'))
      if (hooks.createModel) {
        const custom = hooks.createModel(body, models, json)
        if (custom) return custom
      }
      if (!body.modelMode || !body.provider || !body.modelId || !body.endpointPolicy?.baseUrl) {
        return json(422, { status: 422, code: 'INVALID_MODEL_DEPLOYMENT', detail: 'modelMode、provider、modelId 必填' })
      }
      const id = body.id || `md-model-new-${models.size + 1}`
      if (models.has(id)) {
        return json(409, { status: 409, code: 'MODEL_DEPLOYMENT_ALREADY_EXISTS', detail: '模型部署 ID 已存在' })
      }
      const source = body.reuseApiKeyFromId ? models.get(body.reuseApiKeyFromId) : null
      const rawKey = body.endpointPolicy.apiKey || source?._rawKey || ''
      const created = {
        id,
        modelDeploymentId: id,
        displayName: body.displayName || body.modelId,
        provider: body.provider,
        modelId: body.modelId,
        modelMode: body.modelMode,
        revisionLabel: body.revisionLabel || 'UNPINNED',
        revisionStatus: body.revisionLabel && body.revisionLabel !== 'UNPINNED' ? 'PINNED' : 'UNPINNED',
        modelFingerprint: 'd'.repeat(64),
        enabled: body.enabled !== false,
        parameters: body.parameters || {},
        endpointPolicy: (() => {
          const { apiKey, ...safePolicy } = body.endpointPolicy
          return safePolicy
        })(),
        apiKeyConfigured: Boolean(rawKey),
        apiKeyPreview: rawKey ? `••••${rawKey.slice(-4)}` : null,
        createdAt: '2026-12-31T12:00:00Z',
      }
      models.set(id, { ...created, _rawKey: rawKey })
      return json(201, created)
    }
    if (path.endsWith('/benchmark-runs') && method === 'GET') {
      if (hooks.listRuns) return hooks.listRuns(target, runs, mockRunView, json)
      const statusFilter = target.searchParams.get('status')
      const purposeFilter = target.searchParams.get('runPurpose')
      const items = [...runs.values()]
        .filter((r) => !statusFilter || r.status === statusFilter)
        .filter((r) => !purposeFilter || (r.runPurpose || 'REGRESSION') === purposeFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((r) => mockRunView(r, false))
      return json(200, { items, nextCursor: null })
    }
    if (path.endsWith('/rsi-experiments') && method === 'GET') {
      if (hooks.rsiExperiments) return hooks.rsiExperiments(target, rsiExperiments, json)
      return json(200, { items: [...rsiExperiments.values()], nextCursor: null })
    }
    const rsiDetailMatch = path.match(/\/rsi-experiments\/([^/]+)$/)
    if (rsiDetailMatch && method === 'GET') {
      const id = decodeURIComponent(rsiDetailMatch[1])
      const item = rsiExperiments.get(id)
      if (!item) return json(404, { status: 404, code: 'RSI_EXPERIMENT_NOT_FOUND', detail: 'RSI 实验不存在' })
      return json(200, item)
    }
    if (path.endsWith('/benchmark-runs') && method === 'POST') {
      const body = JSON.parse(typeof options.body === 'string' ? options.body : Buffer.from(options.body || '').toString('utf8'))
      if (hooks.createRun) {
        const custom = hooks.createRun(body, runs, mockCreateRunInternal, mockRunView, json)
        if (custom) return custom
      }
      if (!body.agentReleaseId || !body.modelDeploymentId || !body.benchmarkSuiteId) {
        return json(422, { status: 422, code: 'INVALID_BENCHMARK_RUN', detail: '缺少必填字段 agentReleaseId / modelDeploymentId / benchmarkSuiteId' })
      }
      if (body.idempotencyKey) {
        const existing = [...runs.values()].find((r) => r._idempotencyKey === body.idempotencyKey)
        if (existing) {
          const reqKey = `${body.agentReleaseId}|${body.modelDeploymentId}|${body.benchmarkSuiteId}`
          if (existing._requestKey !== reqKey) {
            return json(409, { status: 409, code: 'IDEMPOTENCY_CONFLICT', detail: '同一幂等键对应了不同的评测参数' })
          }
          return json(200, mockRunView(existing, true))
        }
      }
      const rec = mockCreateRunInternal(body)
      return json(202, mockRunView(rec, true))
    }
    const runReviewMatch = path.match(/\/benchmark-runs\/([^/]+)\/results\/([^/]+)\/review$/)
    if (runReviewMatch && method === 'PUT') {
      const rid = decodeURIComponent(runReviewMatch[1])
      const resultId = decodeURIComponent(runReviewMatch[2])
      const run = runs.get(rid)
      if (!run) return json(404, { status: 404, code: 'BENCHMARK_RUN_NOT_FOUND', detail: '运行不存在' })
      if (hooks.review) return hooks.review(run, resultId, options, json, mockRunView)
      const body = JSON.parse(typeof options.body === 'string' ? options.body : Buffer.from(options.body || '').toString('utf8'))
      const item = run._caseResults.find((x) => x.resultId === resultId)
      if (!item) return json(404, { status: 404, code: 'BENCHMARK_RESULT_NOT_FOUND', detail: '用例结果不存在' })
      if (!body.reason || !String(body.reason).trim()) {
        return json(422, { status: 422, code: 'INVALID_REVIEW_REASON', detail: '复核理由必填' })
      }
      if (!['RUNNING', 'REVIEW_REQUIRED'].includes(run.status) || item.verdict !== 'PENDING_REVIEW') {
        return json(409, { status: 409, code: 'INVALID_REVIEW_STATE', detail: '该结果已被复核或运行状态已变化' })
      }
      item.verdict = body.verdict
      item.reviewNote = String(body.reason).trim()
      item.reviewedBy = 'admin'
      item.reviewedAt = new Date().toISOString()
      const remaining = run._caseResults.filter((x) => x.verdict === 'PENDING_REVIEW').length
      if (run.status === 'REVIEW_REQUIRED' && remaining === 0) {
        run.status = 'COMPLETED'
        run.finishedAt = new Date().toISOString()
      }
      return json(200, { result: { ...item }, run: mockRunView(run, true) })
    }
    const runEvidenceMatch = path.match(/\/benchmark-runs\/([^/]+)\/results\/([^/]+)\/evidence\/([^/]+)$/)
    if (runEvidenceMatch && method === 'GET') {
      return json(200, { evidenceId: decodeURIComponent(runEvidenceMatch[3]), content: '证据原文详情' })
    }
    const runCancelMatch = path.match(/\/benchmark-runs\/([^/]+)\/cancel$/)
    if (runCancelMatch && method === 'POST') {
      const run = runs.get(decodeURIComponent(runCancelMatch[1]))
      if (!run) return json(404, { status: 404, code: 'BENCHMARK_RUN_NOT_FOUND', detail: '运行不存在' })
      if (run.status === 'QUEUED') { run.status = 'CANCELLED'; run.finishedAt = new Date().toISOString() }
      else if (run.status === 'RUNNING') run.status = 'CANCELLING'
      return json(200, mockRunView(run, true))
    }
    const runRerunMatch = path.match(/\/benchmark-runs\/([^/]+)\/rerun$/)
    if (runRerunMatch && method === 'POST') {
      const run = runs.get(decodeURIComponent(runRerunMatch[1]))
      if (!run) return json(404, { status: 404, code: 'BENCHMARK_RUN_NOT_FOUND', detail: '运行不存在' })
      if (hooks.rerun) return hooks.rerun(run, json, mockCreateRunInternal, mockRunView)
      const rec = mockCreateRunInternal({
        agentReleaseId: run.agentReleaseId, modelDeploymentId: run.modelDeploymentId, benchmarkSuiteId: run.benchmarkSuiteId,
      }, run.runId)
      rec.modelLabel = run.modelLabel; rec.modelId = run.modelId; rec.revisionLabel = run.revisionLabel; rec.revisionStatus = run.revisionStatus
      return json(202, mockRunView(rec, true))
    }
    const runDetailMatch = path.match(/\/benchmark-runs\/([^/]+)$/)
    if (runDetailMatch && method === 'GET') {
      const run = runs.get(decodeURIComponent(runDetailMatch[1]))
      if (!run) return json(404, { status: 404, code: 'BENCHMARK_RUN_NOT_FOUND', detail: '运行不存在' })
      return json(200, mockRunView(run, target.searchParams.get('includeResults') !== 'false'))
    }
    return json(404, { status: 404, code: 'NOT_FOUND', detail: `unexpected ${method} ${path}` })
  }

  return { fetchMock, requests, cases, suites, models, agents, runs, rsiExperiments, hooks }
}

test('dist/client.js matches src/client/*.js build output and npm pack includes only runtime files', () => {
  const expected = buildClientBundleSource()
  const actual = readFileSync(CLIENT_BUNDLE, 'utf8')
  assert.equal(actual.replace(/\r\n/g, '\n'), expected.replace(/\r\n/g, '\n'), 'dist/client.js must be up to date with src/client/*.js')

  const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8'))
  assert.equal(pkg.name, '@paper-agent/dsh-benchmark-preview')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './dist/client.js')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh?.client?.platform, 'web')

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const stdout = execFileSync(
    npmCmd,
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: PKG_DIR, encoding: 'utf8', shell: process.platform === 'win32' },
  )
  const [packInfo] = JSON.parse(stdout)
  const packedFiles = new Set(packInfo.files.map((f) => f.path))
  assert.ok(packedFiles.has('package.json'))
  assert.ok(packedFiles.has('cordis.patch.yml'))
  assert.ok(packedFiles.has('index.js'))
  assert.ok(packedFiles.has('skill-provider.js'))
  assert.ok(packedFiles.has('dist/client.js'))
  assert.ok(!packedFiles.has('tests/plugin.test.mjs'))
})

test('bundle cordis.patch.yml and profiles/web/cordis.patch.yml align on id and complete config keys', () => {
  const bundlePatch = stripYamlComments(readFileSync(BUNDLE_PATCH_PATH, 'utf8'))
  const webPatch = stripYamlComments(readFileSync(WEB_PATCH_PATH, 'utf8'))

  assert.match(bundlePatch, /- insert:/)
  assert.match(bundlePatch, /id:\s*paper-benchmark-preview/)
  assert.doesNotMatch(webPatch, /- insert:/)
  assert.match(webPatch, /- id:\s*paper-benchmark-preview/)

  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const keyPattern = new RegExp(`\\b${key}:\\s*\\S+`)
    assert.match(bundlePatch, keyPattern)
    assert.match(webPatch, keyPattern)
  }
})

test('host index.js resolves defaults and profiles/web overrides safely and returns void', () => {
  assert.equal(hostPluginName, 'paper-benchmark-preview')
  assert.deepEqual(resolvePluginConfig(undefined), DEFAULT_CONFIG)
  assert.deepEqual(resolvePluginConfig({ profile: 'web', defaultView: 'workspace' }), {
    profile: 'web',
    defaultView: 'workspace',
    platformBaseUrl: '',
    devAdminUser: '',
    devAdminRole: '',
  })
  assert.equal(applyHost(null), undefined)
  const logs = []
  assert.equal(applyHost({ logger: (s) => ({ debug: (...a) => logs.push([s, ...a]) }) }, { profile: 'web' }), undefined)
  assert.equal(logs.length, 1)
})

test('host plugin registers the repository paper-agent skills in the global skill registry', async () => {
  const providers = []
  const effectLabels = []
  const ctx = {
    logger: () => ({ debug() {}, warn() {} }),
    inject(services, callback) {
      if (!services.includes('skills')) return
      const skills = {
        registerProvider(create) {
          const provider = create({ signal: new AbortController().signal, invalidate() {} })
          providers.push(provider)
          return () => {}
        },
      }
      callback({
        skills,
        get: (key) => (key === 'skills' ? skills : undefined),
        effect: (fn, label) => {
          effectLabels.push(label)
          return fn()
        },
      })
    },
  }

  // Skills must register even when the platform proxy is not configured.
  assert.equal(applyHost(ctx, { profile: 'web' }), undefined)
  assert.equal(providers.length, 1)
  assert.equal(providers[0].name, PROJECT_SKILL_PROVIDER_NAME)
  assert.deepEqual(effectLabels, ['paper-agent-project: skills'])

  const skills = await providers[0].list({})
  assert.equal(skills.length, 102, '81 paper-agent workflow skills plus 21 repository project skills')
  const names = new Set(skills.map((skill) => skill.name))
  for (const expected of ['paper-reading', 'citation-check', 'paper-slides', 'software-standards', 'openspec']) {
    assert.ok(names.has(expected), `${expected} must be discoverable without copying files into DSH_HOME`)
  }
  const citation = skills.find((skill) => skill.name === 'citation-check')
  assert.equal(citation.provider, PROJECT_SKILL_PROVIDER_NAME)
  assert.deepEqual(citation.invocation, { modelInvocable: true, userInvocable: true })
  assert.match(citation.resourceBase.path, /services\/agents\/paper-agent\/\.dsh\/skills\/citation-check$/)
  const loaded = await providers[0].get(citation, {})
  assert.equal(loaded.name, 'citation-check')
  assert.match(loaded.content, /提取待核主张及引用对象/)
  assert.doesNotMatch(loaded.content, /^---/)
})

test('project skill provider parses invocation policy, folded descriptions, and skips malformed skills', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pa-skill-provider-'))
  try {
    mkdirSync(path.join(root, 'visible-skill'))
    writeFileSync(path.join(root, 'visible-skill', 'SKILL.md'), [
      '---',
      'name: visible-skill',
      'description: "Visible \\"quoted\\" skill"',
      'whenToUse: >-',
      '  Use when',
      '  testing folds.',
      'disable-model-invocation: false',
      'user-invocable: yes',
      'metadata:',
      '  owner: test',
      '---',
      '# Visible',
      'Body line',
      '',
    ].join('\n'))
    mkdirSync(path.join(root, 'user-only'))
    writeFileSync(path.join(root, 'user-only', 'SKILL.md'), [
      '---',
      "name: user-only",
      "description: 'It''s user only'",
      'disable-model-invocation: true',
      'user-invocable: false',
      '---',
      'Hidden body',
      '',
    ].join('\n'))
    writeFileSync(path.join(root, 'flat-skill.md'), [
      '---',
      'name: flat-skill',
      'description: Flat markdown skill',
      '---',
      'Flat body',
      '',
    ].join('\n'))
    mkdirSync(path.join(root, 'broken'))
    writeFileSync(path.join(root, 'broken', 'SKILL.md'), '---\nname: broken\n---\nMissing description')

    const warnings = []
    const provider = createPaperAgentSkillProvider({
      roots: [{ dir: root, source: 'custom', rank: 300 }],
      logger: { warn: (message) => warnings.push(message) },
    })
    const skills = await provider.list({})
    assert.deepEqual(skills.map((skill) => skill.name), ['flat-skill', 'user-only', 'visible-skill'])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /broken\/SKILL\.md ignored.*missing skill description/)

    const visible = skills.find((skill) => skill.name === 'visible-skill')
    assert.equal(visible.description, 'Visible "quoted" skill')
    assert.equal(visible.whenToUse, 'Use when testing folds.')
    assert.deepEqual(visible.invocation, { modelInvocable: true, userInvocable: true })
    assert.deepEqual((await provider.get(visible, {})).content, '# Visible\nBody line\n')

    const userOnly = skills.find((skill) => skill.name === 'user-only')
    assert.equal(userOnly.description, "It's user only")
    assert.deepEqual(userOnly.invocation, { modelInvocable: false, userInvocable: false })

    const flat = skills.find((skill) => skill.name === 'flat-skill')
    assert.equal(flat.resourceBase.path, root)
    assert.equal(parseSkillMarkdown(readFileSync(path.join(root, 'flat-skill.md'), 'utf8')).content, 'Flat body\n')
    assert.equal(await provider.get({ ...flat, locator: { file: path.join(root, 'missing.md'), directory: root } }, {}), undefined)
    assert.equal(await provider.get({ ...visible, locator: { file: path.join(root, 'broken', 'SKILL.md'), directory: root } }, {}), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('benchmark data integrity, zero-denominator metrics, baseline guards, and collision-free workspace sample resolution', () => {
  for (const run of INITIAL_RUNS) {
    const m = computeRunMetrics(run)
    assert.ok(m.decidable <= run.executedCases, `${run.runId}: decidable (${m.decidable}) must not exceed executedCases (${run.executedCases})`)
    assert.ok(m.passed + m.failed + m.needsReview <= run.executedCases, `${run.runId}: passed+failed+needsReview must not exceed executedCases`)
  }
  const run2412 = INITIAL_RUNS.find((r) => r.runId === 'RUN-2412')
  assert.equal(computeRunMetrics(run2412).decidable, 18)
  assert.equal(canSetBaseline(run2412), false)
  assert.equal(canSetBaseline(INITIAL_RUNS.find((r) => r.runId === 'RUN-2411')), true)

  const zeroMetrics = computeRunMetrics({
    executedCases: 0,
    totalCases: 0,
    basePassed: 0,
    baseFailed: 0,
    reviewItems: [],
  })
  assert.equal(zeroMetrics.passRate, null)
  assert.equal(zeroMetrics.coverage, null)

  // Arbitrary UUID host IDs must map cleanly without hash collisions
  const uuidWorkspaces = [
    { workspaceId: '8e7c9f01-aaaa-4000-8000-000000000001', title: 'Workspace One' },
    { workspaceId: '9f8d0e12-bbbb-4000-8000-000000000002', title: 'Workspace Two' },
    { workspaceId: 'a09e1f23-cccc-4000-8000-000000000003', title: 'Workspace Three' },
  ]
  const resolvedKeys = uuidWorkspaces.map((w, idx) => resolveWorkspaceSample(w.workspaceId, idx, uuidWorkspaces).sampleKey)
  assert.equal(new Set(resolvedKeys).size, 3, 'three distinct host workspaces must resolve to three distinct samples')
})

test('plugin registers TWO separate sidebar.panellist + main entries with optional workspaces bridge, zero hardcoded colors, and HMR-safe styles', () => {
  const reactRuntime = createMockReact()
  const { descriptor, pluginExports, styleNodes } = loadClientBundle(reactRuntime, {
    withDocument: true,
    testConcat: true,
  })

  assert.equal(descriptor.id, '@paper-agent/dsh-benchmark-preview')
  assert.deepEqual(Array.from(pluginExports.inject), ['slots'])

  // Mount when workspaces service is absent initially -> both panels must still register!
  const instanceA = createFakeCtx(null, { omitWorkspacesInitially: true })
  pluginExports.apply(instanceA.ctx)

  assert.equal(styleNodes.length, 1)
  const cssText = styleNodes[0].textContent
  assert.match(cssText, /--dsw-alias-bg-base/)
  assert.match(cssText, /--ds-font-family-code/)
  assert.match(cssText, /--dsw-alias-toast-bg/)
  assert.doesNotMatch(cssText, /#[0-9a-fA-F]{3,8}\b/, 'CSS must not hardcode hex colors')
  assert.doesNotMatch(cssText, /\brgba?\s*\(/, 'CSS must not hardcode rgb/rgba colors')
  assert.doesNotMatch(cssText, /\bhsla?\s*\(/, 'CSS must not hardcode hsl/hsla colors')

  const wsMainA = instanceA.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-workspace-workbench')
  assert.ok(wsMainA, 'workspace panel must still mount when workspaces service is absent')
  let wsTreeA = reactRuntime.renderTree(wsMainA.component)
  assert.match(collectText(wsTreeA), /宿主未注册工作区 · 内置样例切换/)
  // Late arrival of workspaces service populates options live
  instanceA.attachWorkspacesLater()
  wsTreeA = reactRuntime.renderTree(wsMainA.component)
  assert.equal(collectNodes(wsTreeA, (n) => n.props?.['data-testid'] === 'workspace-selector')[0].props.disabled, false)
  reactRuntime.unmountTree()

  // Verify HMR overlapping mount/dispose preserves styles until ref-count reaches 0.
  const instanceB = createFakeCtx()
  pluginExports.apply(instanceB.ctx)
  assert.equal(styleNodes[0].getAttribute('data-paper-agent-ref-count'), '2')
  instanceA.disposeAll()
  assert.equal(styleNodes.length, 1)
  assert.equal(styleNodes[0].getAttribute('data-paper-agent-ref-count'), '1')

  const sidebarEntries = instanceB.registrations.filter((r) => r.slotName === 'sidebar.panellist')
  const mainEntries = instanceB.registrations.filter((r) => r.slotName === 'main')
  assert.equal(sidebarEntries.length, 2, 'must register two sidebar.panellist entries')
  assert.equal(mainEntries.length, 2, 'must register two main panel entries')

  const bmSidebar = sidebarEntries.find((e) => e.options.id === 'paper-benchmark-preview')
  const wsSidebar = sidebarEntries.find((e) => e.options.id === 'paper-workspace-workbench')
  const bmMain = mainEntries.find((e) => e.options.key === 'paper-benchmark-preview')
  const wsMain = mainEntries.find((e) => e.options.key === 'paper-workspace-workbench')
  assert.ok(bmSidebar && wsSidebar && bmMain && wsMain)
  assert.equal(bmSidebar.options.label(), 'Benchmark · 维护台')
  assert.equal(wsSidebar.options.label(), '论文工作空间')
  assert.equal(reactRuntime.renderTree(bmSidebar.component).type, 'svg')
  assert.equal(reactRuntime.renderTree(wsSidebar.component).type, 'svg')
  reactRuntime.unmountTree()

  instanceB.disposeAll()
  assert.equal(styleNodes.length, 0)
  assert.equal(bmMain.disposed, true)
  assert.equal(wsMain.disposed, true)
})

test('toUpdateCasePayload updates editable fields while preserving existing metadata', () => {
  const payload = toUpdateCasePayload({
    corpusRevisionId: 'transferattack-wiki@706a2d4',
    sourceIds: ['source-42'],
    expectation: { answer: '42' },
  }, {
    title: '  修订标题  ',
    type: '引用核查',
    prompt: '  新 Prompt  ',
    rubric: '  新标准  ',
  })
  assert.deepEqual(payload, {
    title: '修订标题',
    kind: 'CITATION_CHECK',
    corpusRevisionId: 'transferattack-wiki@706a2d4',
    sourceIds: ['source-42'],
    expectation: { answer: '42' },
    input: '新 Prompt',
    rubric: '新标准',
  })
})

test('suite purpose renders in both Chinese and English while keeping stable API enum values', () => {
  assert.deepEqual(['REGRESSION', 'TRAIN', 'VAL', 'TEST', 'RSI_TRAIN', 'RSI_VAL', 'RSI_TEST'].map(formatSuitePurpose), [
    '回归评测（REGRESSION）', '训练集（TRAIN）', '验证集（VAL）', '测试集（TEST）', 'RSI 训练集（RSI_TRAIN）', 'RSI 验证集（RSI_VAL）', 'RSI 测试集（RSI_TEST）',
  ])
  assert.equal(formatSuitePurpose('UNKNOWN_FUTURE'), 'UNKNOWN_FUTURE')
})

test('production console starts with empty business data and does not show demo runs or feedback', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  platform.suites.clear()
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  for (const [tab, label] of [['cases', '用例库'], ['suites', '评测集'], ['runs', '评测运行'], ['rsi', '反馈与 RSI']]) {
    const button = collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === tab)[0]
    assert.ok(button, `${label} tab must exist`)
    assert.equal(collectText(button).replace(/\s+/g, ''), `${label.replace(/\s+/g, '')}0`, `${label} must start empty in production`)
  }
  for (const tab of ['overview', 'cases', 'suites', 'runs', 'report', 'rsi']) {
    collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === tab)[0].props.onClick()
    tree = reactRuntime.renderTree(bmMain.component)
    const text = collectText(tree)
    assert.doesNotMatch(text, /RUN-24\d\d|C-1031|FB-301|RSI-109/, `${tab} must not contain hardcoded demo records`)
  }
})

test('Benchmark Console panel supports all 6 tabs, modals surviving re-render & Escape, run/review/case/suite/report/RSI workflows, and session persistence', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const { pluginExports, winEvents } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock, factoryOptions: { seedDemoData: true } })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)

  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')

  // Initial overview render; wait for the platform-backed cases/suites refresh.
  let tree = reactRuntime.renderTree(bmMain.component)
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(tree.props['data-active-tab'], 'overview')
  assert.match(collectText(tree), /评测概览/)

  // Switch entry mode to 'suite'
  collectNodes(tree, (n) => n.props?.['data-entry-mode'] === 'suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /兼容 Agent/)

  // Open New Run modal -> mutate form select -> trigger parent re-render -> verify modal state survives (P1 #1)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const relSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-rel')[0]
  assert.ok(relSelect, 'New Run modal release select must exist')
  relSelect.props.onChange({ target: { value: 'rel-paper-v1' } })
  tree = reactRuntime.renderTree(bmMain.component)
  // Re-render parent without unmounting modal
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(
    collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-rel')[0].props.value,
    'rel-paper-v1',
    'Hoisted NewRunModal must preserve local form state across parent re-renders',
  )

  // Escape closes modal cleanly (P1 #5)
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run').length, 0)

  // Go to Runs tab, filter COMPLETED, open New Run modal -> real dropdowns + real POST /benchmark-runs
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const completedFilter = collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '已完成')[0]
  completedFilter.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)

  const openNewRunInRunsBtn = collectNodes(tree, (n) => n.props?.['data-action'] === 'runs-new-run')[0]
  openNewRunInRunsBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const modelSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-model')[0]
  assert.ok(modelSelect, 'New Run modal model deployment select must exist')
  assert.deepEqual(modelSelect.props.children.map((o) => o.props.value), ['md-model-local', 'md-model-unpinned'],
    'model deployment select must only expose enabled LOCAL_ENDPOINT models')
  const suiteSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-suite')[0]
  assert.deepEqual(suiteSelect.props.children.map((o) => o.props.value), ['SV-2026.12-03'],
    'suite select must only expose published REGRESSION suites')
  collectNodes(tree, (n) => n.props?.id === 'pa-nr-suite')[0].props.onChange({ target: { value: 'SV-2026.12-03' } })
  modelSelect.props.onChange({ target: { value: 'md-model-unpinned' } })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(collectNodes(tree, (n) => n.props?.['data-unpinned'] === 'true').length >= 1, 'UNPINNED risk badge must appear')

  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const createdRuns = [...platform.runs.values()]
  assert.equal(createdRuns.length, 1, 'platform mock must persist exactly one run via API')
  const firstRealRunId = createdRuns[0].runId
  assert.equal(tree.props['data-active-tab'], 'runs')
  assert.ok(collectText(tree).includes(firstRealRunId), 'newly created run detail must show real run id')
  assert.doesNotMatch(collectText(tree), /RUN-2413/, 'must never fabricate RUN-2413')
  assert.ok(collectText(tree).includes('别名未固定模型乙'), 'detail must show selected model label')
  const baselineBtnQueued = collectNodes(tree, (n) => n.props?.['data-modal-set-baseline'] === firstRealRunId)[0]
  assert.equal(baselineBtnQueued.props.disabled, true, 'baseline button stays disabled (R17)')

  // Cancel QUEUED run via real cancel API
  collectNodes(tree, (n) => n.props?.['data-modal-cancel'] === firstRealRunId)[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(platform.requests.some((r) => r.method === 'POST' && r.url.includes(`/benchmark-runs/${firstRealRunId}/cancel`)))
  assert.match(collectText(tree), /CANCELLED/)

  // Rerun via real rerun API -> opens new run
  collectNodes(tree, (n) => n.props?.['data-modal-rerun'] === firstRealRunId)[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(platform.requests.some((r) => r.method === 'POST' && r.url.includes(`/benchmark-runs/${firstRealRunId}/rerun`)))
  const rerunRunId = [...platform.runs.values()].map((r) => r.runId).find((id) => id !== firstRealRunId)
  assert.ok(rerunRunId, 'rerun must create a new run on platform')
  assert.ok(collectText(tree).includes(`复跑自 ${firstRealRunId}`), 'rerun detail must show rerunOfRunId relation')
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)

  // Manual review on seeded REVIEW_REQUIRED run via real PUT review API
  const seededReviewRun = {
    runId: 'RUN-REV-001', agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
    benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
    revisionLabel: 'rev-1', revisionStatus: 'PINNED', modelFingerprint: 'a'.repeat(64), status: 'REVIEW_REQUIRED',
    createdAt: '2026-12-24T08:10:00Z', epoch: 1,
    _caseResults: [
      { resultId: 'res-pend-1', id: 'res-pend-1', benchmarkCaseId: 'C-REV-1', caseId: 'C-REV-1', caseKey: 'C-1033', title: '待复核题', verdict: 'PENDING_REVIEW', autoVerdict: 'PENDING_REVIEW', score: null, durationMs: 300, reason: '规则通过后需人工复核', evidence: [], reviewNote: null },
      { resultId: 'res-pend-2', id: 'res-pend-2', benchmarkCaseId: 'C-REV-2', caseId: 'C-REV-2', caseKey: 'C-1034', title: '待复核题2', verdict: 'PENDING_REVIEW', autoVerdict: 'PENDING_REVIEW', score: null, durationMs: 250, reason: '规则通过后需人工复核', evidence: [], reviewNote: null },
    ],
  }
  platform.runs.set(seededReviewRun.runId, seededReviewRun)
  // Trigger a real list refresh through UI cancel on the existing QUEUED rerun run so runs reload from API
  collectNodes(tree, (n) => n.props?.['data-run-cancel'] === rerunRunId)[0].props.onClick({ stopPropagation() {} })
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-run-open'] === 'RUN-REV-001')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-pend-1')[0].props.disabled, undefined)
  collectNodes(tree, (n) => n.props?.['data-review-reason'] === 'res-pend-1')[0].props.onChange({ target: { value: '核对原文一致' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-pend-1')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(platform.requests.some((r) => r.method === 'PUT' && r.url.includes('/results/res-pend-1/review')), 'review must PUT to platform')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-pend-1').length, 0, 'reviewed row must not offer review button again')
  collectNodes(tree, (n) => n.props?.['data-review-reason'] === 'res-pend-2')[0].props.onChange({ target: { value: '核对原文不一致' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-review-fail'] === 'res-pend-2')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(collectText(tree).includes('复核已保存') || collectText(tree).includes('已保存人工复核'))
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)

  // Cases tab: create a case through the platform API, submit it, then refresh from the backend.
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'cases')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /平台已连接/)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-case')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const titleInput = collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-nc-title')[0]
  titleInput.props.onChange({ target: { value: '核对定理 3.2 边界假设' } })
  tree = reactRuntime.renderTree(bmMain.component)
  const promptInput = collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-prompt')[0]
  promptInput.props.onChange({ target: { value: '请核对定理 3.2 的边界假设。' } })
  tree = reactRuntime.renderTree(bmMain.component)
  const rubricInput = collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-rubric')[0]
  rubricInput.props.onChange({ target: { value: '必须给出边界条件和出处。' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-case')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /核对定理 3\.2 边界假设/)
  assert.match(collectText(tree), /待审核/)
  const createRequest = platform.requests.find((r) => r.method === 'POST' && r.url.endsWith('/benchmark-cases'))
  assert.ok(createRequest, 'new case must POST to the platform proxy')
  assert.equal(JSON.parse(Buffer.from(createRequest.body).toString('utf8')).kind, 'QA')
  assert.ok(platform.requests.some((r) => r.method === 'POST' && r.url.endsWith('/submit')), 'new case must submit for review')

  const createdId = 'C-1039@v1'
  // A submitted case is locked; after a changes-requested decision it becomes editable.
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === createdId).length, 0,
    'in-review case must not expose an edit action')
  const createdCase = platform.cases.get(createdId)
  createdCase.sourceIds = ['source-42']
  createdCase.expectation = { answer: '42' }
  collectNodes(tree, (n) => n.props?.['data-case-open'] === createdId)[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-case-reject'] === createdId)[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'CHANGES_REQUESTED')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit-modal'] === createdId).length, 1,
    'changes-requested case detail must expose an edit action')
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  const editRowButton = collectNodes(tree, (n) => n.props?.['data-case-edit'] === createdId)[0]
  assert.ok(editRowButton, 'case library row must expose an edit button for an editable case')
  assert.equal(collectText(editRowButton).trim(), '编辑')
  editRowButton.props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /编辑评测用例 · C-1039@v1/)
  assert.equal(collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-nc-title')[0].props.value, '核对定理 3.2 边界假设')
  assert.equal(collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-prompt')[0].props.value, '请核对定理 3.2 的边界假设。')
  assert.equal(collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-rubric')[0].props.value, '必须给出边界条件和出处。')
  collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-nc-title')[0].props.onChange({ target: { value: '核对定理 3.2 边界假设（修订）' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nc-type')[0].props.onChange({ target: { value: '引用核查' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-prompt')[0].props.onChange({ target: { value: '请核对定理 3.2 的边界假设并给出引用。' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.type === 'textarea' && n.props?.id === 'pa-nc-rubric')[0].props.onChange({ target: { value: '必须给出边界条件、出处和推导。' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-edit-case')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  const updateRequest = platform.requests.find((r) => r.method === 'PUT' && /\/benchmark-cases\/[^/]+$/.test(r.url))
  assert.ok(updateRequest, 'saving an edited case must PUT to the platform proxy')
  assert.equal(updateRequest.url, '/paper-agent-platform/benchmark-cases/C-1039%40v1')
  assert.deepEqual(JSON.parse(Buffer.from(updateRequest.body).toString('utf8')), {
    title: '核对定理 3.2 边界假设（修订）',
    kind: 'CITATION_CHECK',
    corpusRevisionId: 'transferattack-wiki@706a2d4',
    sourceIds: ['source-42'],
    expectation: { answer: '42' },
    input: '请核对定理 3.2 的边界假设并给出引用。',
    rubric: '必须给出边界条件、出处和推导。',
  })
  assert.equal(platform.cases.get(createdId).status, 'DRAFT', 'saving a changes-requested case returns it to DRAFT, as the backend does')
  assert.equal(platform.cases.get(createdId).reviewReason, null, 'editing clears the previous review reason')
  assert.match(collectText(tree), /核对定理 3\.2 边界假设（修订）/)
  assert.match(collectText(tree), /引用核查/)
  assert.match(collectText(tree), /已保存用例 C-1039 的修改，当前状态：草稿/)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === createdId).length, 1,
    'edited case must still expose edit while it is a draft')
  // Resubmit the edited case, approve it, and verify the approved row is read-only.
  collectNodes(tree, (n) => n.props?.['data-case-open'] === createdId)[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '提交审核')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'IN_REVIEW')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit-modal'] === createdId).length, 0,
    'in-review case must not expose an edit action in detail')
  collectNodes(tree, (n) => n.props?.['data-case-approve'] === createdId)[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'APPROVED')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-approve'] === createdId).length, 0,
    'approved case must not expose a second approve action')
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === createdId).length, 0,
    'approved case must remain read-only')

  // Suites tab: publish new suite
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'suites')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const purposeSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-ns-purpose')[0]
  assert.ok(purposeSelect, 'suite purpose select must exist')
  assert.deepEqual(purposeSelect.props.children.map((option) => option.props.value), ['REGRESSION', 'RSI_TRAIN', 'RSI_VAL', 'RSI_TEST', 'TRAIN', 'VAL', 'TEST'])
  assert.deepEqual(purposeSelect.props.children.map((option) => collectText(option).trim()), ['回归评测（REGRESSION）', 'RSI 训练集（RSI_TRAIN）', 'RSI 验证集（RSI_VAL）', 'RSI 测试集（RSI_TEST）', '训练集（TRAIN）', '验证集（VAL）', '测试集（TEST）'])
  assert.equal(purposeSelect.props.value, 'REGRESSION')
  const suiteNameInput = collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-ns-name')[0]
  suiteNameInput.props.onChange({ target: { value: '公式与定理复核集' } })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-suite')[0].props.disabled, true,
    'a new suite starts with no cases selected until the user picks them')
  collectNodes(tree, (n) => n.props?.['data-action'] === 'select-filtered-cases')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-suite')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /公式与定理复核集/)
  assert.match(collectText(tree), /用途 回归评测（REGRESSION） · 语料修订/)
  const suitePublishRequest = platform.requests.find((r) => r.method === 'POST' && /\/benchmark-suites\/[^/]+\/versions$/.test(r.url))
  assert.ok(suitePublishRequest, 'suite publish must POST a version to the platform proxy')
  const suitePublishBody = JSON.parse(Buffer.from(suitePublishRequest.body).toString('utf8'))
  assert.deepEqual(suitePublishBody.caseIds, ['C-1039@v1'])
  assert.equal(suitePublishBody.purpose, 'REGRESSION')
  assert.equal(suitePublishBody.corpusRevisionId, 'transferattack-wiki@706a2d4')
  assert.ok([...platform.suites.values()].some((suite) => suite.status === 'PUBLISHED' && suite.name === '公式与定理复核集'))

  // Report tab: R17/R18 scope notice shown, fake in-memory baseline button disabled, no crash with real runs
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'report')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'report-r17-notice').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-action'] === 'report-set-baseline')[0].props.disabled, true)
  assert.doesNotMatch(collectText(tree), /RUN-24\d\d/)

  // RSI tab (009): feedback workflow unchanged; RSI list comes only from the backend API
  platform.rsiExperiments.set('RSI-000000000001', {
    id: 'RSI-000000000001',
    agentKey: 'paper-agent',
    baseReleaseId: 'rel-paper-v1',
    targetModelDeploymentId: 'md-model-local',
    policyId: 'policy.paper-wikiskill',
    executionStatus: 'QUEUED',
    adoptionStatus: 'NONE',
    selectedRoundNo: null,
    createdAt: '2026-12-25T08:00:00Z',
    items: [],
  })
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'rsi')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-fb-convert'] === 'FB-301')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已转用例/)

  const ignoreBtn = collectNodes(tree, (n) => typeof n.props?.['data-fb-ignore'] === 'string')[0]
  ignoreBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已忽略/)

  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-adopt']).length, 0, '009 removes fake adopt button')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-rollback']).length, 0, '009 removes fake rollback button')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-exp-id'] === 'RSI-000000000001').length, 1)
  assert.doesNotMatch(collectText(tree), /RSI-108|RSI-109|RSI-110/, 'seedDemoData must never inject fake RSI experiments')

  const startRsiBtn = collectNodes(tree, (n) => n.props?.['data-action'] === 'start-rsi')[0]
  startRsiBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /POST \/api\/v1\/admin\/rsi-experiments/)
  assert.equal(platform.rsiExperiments.size, 1, 'info modal must not create any local fake experiment')

  // Unmount & remount Benchmark panel (simulating sidebar switch) -> sessionStore preserves state!
  reactRuntime.unmountTree()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(tree.props['data-active-tab'], 'rsi', 'active tab must persist across sidebar panel switch')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-exp-id'] === 'RSI-000000000001').length, 1, 'real RSI list is restored from backend')
  assert.equal(platform.cases.get('C-1039@v1').status, 'APPROVED', 'approved case must remain persisted in the platform mock')

  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('模型设置页支持新增、密钥显示切换、复制复用密钥并设为当前评测模型', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'models')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-benchmark-page'] === 'models').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-model-card']).length, 2, 'only enabled LOCAL_ENDPOINT models are listed')
  assert.match(collectText(tree), /模型设置/)

  collectNodes(tree, (n) => n.props?.['data-action'] === 'models-new')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const setField = (id, value) => {
    collectNodes(tree, (n) => n.props?.id === id)[0].props.onChange({ target: { value } })
  }
  setField('pa-nm-display-name', '测试云端模型')
  setField('pa-nm-base-url', 'https://api.deepseek.com/v1')
  setField('pa-nm-protocol', 'openai-responses')
  setField('pa-nm-model-id', 'deepseek-chat')
  setField('pa-nm-api-key', 'sk-test-secret-9999')
  setField('pa-nm-temperature', '0.2')
  tree = reactRuntime.renderTree(bmMain.component)
  const keyInput = () => collectNodes(tree, (n) => n.props?.id === 'pa-nm-api-key')[0]
  assert.equal(keyInput().props.type, 'password')
  collectNodes(tree, (n) => n.props?.['data-action'] === 'toggle-model-key')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(keyInput().props.type, 'text')
  assert.equal(keyInput().props.value, 'sk-test-secret-9999')
  collectNodes(tree, (n) => n.props?.['data-action'] === 'toggle-model-key')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(keyInput().props.type, 'password')

  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-model-config')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const modelPosts = () => platform.requests.filter((r) => r.method === 'POST' && r.url === '/paper-agent-platform/model-deployments')
  assert.equal(modelPosts().length, 1)
  const firstBody = JSON.parse(modelPosts()[0].body)
  assert.equal(firstBody.modelMode, 'LOCAL_ENDPOINT')
  assert.equal(firstBody.provider, 'openai-compatible')
  assert.equal(firstBody.modelId, 'deepseek-chat')
  assert.equal(firstBody.displayName, '测试云端模型')
  assert.equal(firstBody.parameters.temperature, 0.2)
  assert.equal(firstBody.endpointPolicy.baseUrl, 'https://api.deepseek.com/v1')
  assert.equal(firstBody.endpointPolicy.apiKey, 'sk-test-secret-9999')
  assert.equal(firstBody.endpointPolicy.protocol, 'openai-responses')
  assert.equal(firstBody.endpointPolicy.headers.Originator, 'codex_cli_rs')
  assert.match(firstBody.endpointPolicy.headers['User-Agent'], /^codex_cli_rs\//)
  assert.equal(firstBody.endpointPolicy.headers.Version, '0.50.0')
  assert.equal(firstBody.endpointPolicy.headers.Authorization, undefined)
  assert.equal(firstBody.reuseApiKeyFromId, undefined)
  const newCard = collectNodes(tree, (n) => n.props?.['data-model-card'] === 'md-model-new-4')[0]
  assert.ok(newCard, 'new model card must appear after save')
  assert.equal(newCard.props['data-model-selected'], 'true')
  const text = collectText(tree)
  assert.match(text, /测试云端模型/)
  assert.match(text, /API 密钥已配置/)
  assert.match(text, /••••9999/)
  assert.match(text, /OpenAI Responses（Codex 请求头）/, 'model card shows the saved wire protocol')
  assert.doesNotMatch(text, /sk-test-secret-9999/, 'saved API key must not be rendered')

  // Newly saved model becomes the default selection in the evaluation run modal.
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'runs-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const modelSelect = collectNodes(tree, (n) => n.props?.id === 'pa-nr-model')[0]
  assert.equal(modelSelect.props.value, 'md-model-new-4')
  assert.ok(modelSelect.props.children.some((opt) => opt.props?.value === 'md-model-new-4'))
  assert.equal(collectNodes(tree, (n) => n.props?.id === 'pa-nr-memory')[0].props.value, '2048', 'run modal defaults to a host-safe 2048 MiB sandbox memory limit')

  // Copying an existing configuration with a blank key reuses the stored secret.
  collectNodes(tree, (n) => n.props?.['aria-label'] === '关闭弹窗')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'models')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-model-edit'] === 'md-model-new-4')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectNodes(tree, (n) => n.props?.id === 'pa-nm-api-key')[0].props.placeholder, /已保存/)
  setField('pa-nm-display-name', '测试云端模型副本')
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-model-config')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(modelPosts().length, 2)
  const secondBody = JSON.parse(modelPosts()[1].body)
  assert.equal(secondBody.reuseApiKeyFromId, 'md-model-new-4')
  assert.equal(secondBody.endpointPolicy.apiKey, undefined)
  assert.equal(secondBody.endpointPolicy.protocol, 'openai-responses')
  assert.equal(secondBody.endpointPolicy.headers.Originator, 'codex_cli_rs')
  assert.match(collectText(tree), /测试云端模型副本/)
  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('用例库支持从 docs/bench 文档题库导入用例并刷新列表', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'cases')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const importButton = collectNodes(tree, (n) => n.props?.['data-action'] === 'import-cases')[0]
  assert.ok(importButton, 'cases page must expose a document import action')
  importButton.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  const sourceSelect = collectNodes(tree, (n) => n.props?.id === 'pa-ic-source')[0]
  assert.equal(sourceSelect.props.value, 'cases/C.jsonl', 'the C static document source is preselected when available')
  assert.ok(sourceSelect.props.children.some((option) => option.props?.value === 'cases/I.jsonl'), 'all discovered document JSONL files are selectable')
  assert.equal(collectNodes(tree, (n) => n.props?.id === 'pa-ic-status')[0].props.value, 'APPROVED')
  assert.match(collectText(tree), /C 引用 · static（2 题）/, 'modal shows the document source and case count')

  const confirmButton = collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-import-cases')[0]
  assert.equal(confirmButton.props.disabled, false)
  confirmButton.props.onClick()
  await flushPromises()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const posts = platform.requests.filter((r) => r.method === 'POST' && r.url === '/paper-agent-platform/benchmark-cases/import')
  assert.equal(posts.length, 1)
  assert.deepEqual(JSON.parse(posts[0].body), { source: 'cases/C.jsonl', targetStatus: 'APPROVED' })
  assert.match(collectText(tree), /文档导入用例/, 'imported document cases refresh into the cases table')
  assert.match(collectText(tree), /已从 cases\/C\.jsonl 导入 2 条用例/, 'import result summary is shown to the operator')

  const deleteButton = collectNodes(tree, (n) => n.props?.['data-case-delete'] === 'C-DOC-1@v1')[0]
  assert.ok(deleteButton, 'unreferenced cases must expose a delete button')
  assert.equal(collectText(deleteButton).trim(), '删除')
  assert.equal(deleteButton.props.disabled, false)
  deleteButton.props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /删除后不可恢复/)
  const confirmDelete = collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-delete-case')[0]
  assert.ok(confirmDelete, 'delete confirmation must require explicit confirmation')
  confirmDelete.props.onClick()
  await flushPromises()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const deletes = platform.requests.filter((r) => r.method === 'DELETE' && r.url === '/paper-agent-platform/benchmark-cases/C-DOC-1%40v1')
  assert.equal(deletes.length, 1)
  assert.equal(platform.cases.has('C-DOC-1@v1'), false)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-delete'] === 'C-DOC-1@v1').length, 0)
  assert.match(collectText(tree), /已删除用例 C-DOC-1@v1/)
  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('评测集支持编辑生成新冻结版本和删除，旧版本保持不变', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  platform.cases.set('C-SUITE-1@v1', {
    benchmarkCaseId: 'C-SUITE-1@v1',
    caseKey: 'C-SUITE-1',
    version: 'v1',
    title: '评测集用已审核用例',
    kind: 'QA',
    status: 'APPROVED',
    corpusRevisionId: 'd34620c9b4553320dbc8cdff7209536d16b19d33',
    sourceIds: [],
    input: '题目',
    expectation: {},
    rubric: '规则',
    author: 'admin',
    reviewedBy: 'admin',
    reviewedAt: '2026-12-31T15:00:00Z',
    reviewReason: null,
    createdAt: '2026-12-31T15:00:00Z',
    updatedAt: '2026-12-31T15:00:00Z',
  })
  const suiteId = 'SV-2026-12-31-edit-v1'
  platform.suites.set(suiteId, {
    benchmarkSuiteId: suiteId,
    suiteKey: 'SV-2026-12-31-edit',
    versionNo: 1,
    name: '待编辑评测集',
    description: '旧描述',
    purpose: 'REGRESSION',
    corpusRevisionId: 'd34620c9b4553320dbc8cdff7209536d16b19d33',
    status: 'PUBLISHED',
    caseIds: ['C-SUITE-1@v1'],
    cases: [],
    compatibleAgents: ['paper-agent'],
    publishedBy: 'admin',
    publishedAt: '2026-12-31T15:00:00Z',
  })
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'suites')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const editButton = collectNodes(tree, (n) => n.props?.['data-suite-edit'] === suiteId)[0]
  assert.ok(editButton, 'published suite must expose an edit action that creates a new version')
  assert.ok(!editButton.props.disabled)
  editButton.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /编辑评测集 · SV-2026-12-31-edit-v1/)
  assert.match(collectText(tree), /保存会生成新的冻结版本/)
  const nameInput = collectNodes(tree, (n) => n.props?.id === 'pa-ns-name')[0]
  assert.equal(nameInput.props.value, '待编辑评测集')
  const descInput = collectNodes(tree, (n) => n.props?.id === 'pa-ns-desc')[0]
  assert.equal(descInput.props.value, '旧描述')
  nameInput.props.onChange({ target: { value: '已编辑评测集' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.id === 'pa-ns-desc')[0].props.onChange({ target: { value: '新描述' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-edit-suite')[0].props.onClick()
  await flushPromises()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const suiteVersionPosts = platform.requests.filter((r) => r.method === 'POST' && r.url === `/paper-agent-platform/benchmark-suites/${suiteId}/versions`)
  assert.equal(suiteVersionPosts.length, 1)
  assert.deepEqual(JSON.parse(suiteVersionPosts[0].body), {
    purpose: 'REGRESSION',
    corpusRevisionId: 'd34620c9b4553320dbc8cdff7209536d16b19d33',
    caseIds: ['C-SUITE-1@v1'],
    compatibleAgents: ['paper-agent'],
    name: '已编辑评测集',
    description: '新描述',
  })
  const newVersionId = 'SV-2026-12-31-edit-v2'
  assert.equal(platform.suites.has(suiteId), true, 'the original published version must remain untouched')
  assert.equal(platform.suites.get(suiteId).name, '待编辑评测集')
  assert.equal(platform.suites.get(newVersionId).name, '已编辑评测集')
  assert.match(collectText(tree), /已编辑评测集/)
  assert.match(collectText(tree), /已编辑评测集并发布新版本/)

  const deleteButton = collectNodes(tree, (n) => n.props?.['data-suite-delete'] === newVersionId)[0]
  assert.ok(deleteButton, 'suite must expose a delete button')
  deleteButton.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /删除后不可恢复/)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-delete-suite')[0].props.onClick()
  await flushPromises()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(platform.requests.some((r) => r.method === 'DELETE' && r.url === `/paper-agent-platform/benchmark-suites/${newVersionId}`))
  assert.equal(platform.suites.has(newVersionId), false)
  assert.equal(platform.suites.has(suiteId), true, 'deleting a new version must not delete the old version')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-suite-delete'] === newVersionId).length, 0)
  assert.match(collectText(tree), /已删除评测集/)
  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('host platform proxy rejects untrusted callers, forwards allow-listed API paths with injected dev admin headers, and blocks body overflow', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return {
          status: 200,
          headers: { get: (name) => (name === 'content-type' ? 'application/json' : null) },
          async arrayBuffer() { return new TextEncoder().encode(JSON.stringify({ items: [], nextCursor: null })).buffer },
        }
      },
    },
  )
  const makeReq = (url, method = 'GET', body = '') => ({
    url,
    method,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  })
  const makeRes = () => {
    const res = { status: 0, headers: {}, body: '', writeHead(status, headers) { this.status = status; this.headers = headers || {} }, end(body) { this.body = body ? Buffer.from(body).toString('utf8') : '' } }
    return res
  }

  const untrusted = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases`), untrusted, { get: () => ({ requestRejection: () => 403 }) })
  assert.equal(untrusted.status, 403)
  assert.equal(calls.length, 0)

  const allowed = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases?limit=10`), allowed, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(allowed.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:18080/api/v1/admin/benchmark-cases?limit=10')
  assert.equal(calls[0].options.headers['X-Paper-Agent-User'], 'admin')
  assert.equal(calls[0].options.headers['X-Paper-Agent-Role'], 'ADMIN')

  const deleteAllowed = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases/C-DOC-1%40v1`, 'DELETE'), deleteAllowed, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(deleteAllowed.status, 200, 'DELETE must be forwarded for a concrete case id')
  assert.equal(calls[1].options.method, 'DELETE')
  const deleteImport = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases/import`, 'DELETE'), deleteImport, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(deleteImport.status, 405, 'DELETE must not be allowed on the import action path')
  assert.equal(calls.length, 2, 'rejected DELETE must never reach the platform')
  const suiteDeleteAllowed = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-suites/SV-2026-12-31-edit-v0`, 'DELETE'), suiteDeleteAllowed, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(suiteDeleteAllowed.status, 200, 'DELETE must be forwarded for a concrete suite id')
  assert.equal(calls[2].options.method, 'DELETE')

  const blocked = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/unknown`), blocked, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(blocked.status, 404)

  const tooLarge = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases`, 'POST', 'x'.repeat(1024 * 1024 + 1)), tooLarge, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(tooLarge.status, 413)
})

test('host platform proxy supports DSH 0.4 connection.admit without weakening trust checks', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return {
          status: 200,
          headers: { get: (name) => (name === 'content-type' ? 'application/json' : null) },
          async arrayBuffer() { return new TextEncoder().encode('{"items":[]}').buffer },
        }
      },
    },
  )
  const req = () => ({
    url: `${PLATFORM_PROXY_PREFIX}/model-deployments?enabled=true`,
    method: 'GET',
    headers: { host: '127.0.0.1:18091' },
  })
  const makeRes = () => ({
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers || {} },
    end(body) { this.body = body ? Buffer.from(body).toString('utf8') : '' },
  })

  const seen = []
  const admitted = makeRes()
  await handler(req(), admitted, {
    get: () => ({
      admit(trust) {
        seen.push(trust)
        return { peer: { principal: { kind: 'owner' } } }
      },
    }),
  })
  assert.equal(admitted.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(seen[0].headers.host, '127.0.0.1:18091')

  const rejected = makeRes()
  await handler(req(), rejected, { get: () => ({ admit: () => ({ rejection: 403 }) }) })
  assert.equal(rejected.status, 403)
  assert.equal(calls.length, 1, 'rejected 0.4 admission must never reach the platform')

  const unavailable = makeRes()
  await handler(req(), unavailable, { get: () => ({}) })
  assert.equal(unavailable.status, 503)
  assert.equal(calls.length, 1)
})

test('Workspace Workbench panel covers 3-pane layout, stable external store subscribe, bidirectional locate, collapsed->split restore, drag cleanup, and fallbacks', () => {
  const reactRuntime = createMockReact()
  const { pluginExports, winEvents, docEvents } = loadClientBundle(reactRuntime, { withDocument: false })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)

  const wsMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-workspace-workbench')
  let tree = reactRuntime.renderTree(wsMain.component)
  const initialSubCount = reactRuntime.externalStoreStats.subscribeCount

  // Three panes visible simultaneously (SC-001)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-latex-source').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-render-preview').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-chat-pane').length, 1)
  assert.match(collectText(tree), /静态排版占位/)

  // FileTree click updates current file selection (FR-010) and must NOT resubscribe external store (P1 #2)
  const refsFileBtn = collectNodes(tree, (n) => n.props?.['data-tree-file'] === 'refs.bib')[0]
  refsFileBtn.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(reactRuntime.externalStoreStats.subscribeCount, initialSubCount, 'useSyncExternalStore subscribe must stay stable across re-renders')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-tree-file'] === 'refs.bib')[0].props['aria-current'], 'true')

  // Line numbers toggle (FR-011)
  const lnToggle = collectNodes(tree, (n) => n.props?.['data-toggle'] === 'line-numbers')[0]
  lnToggle.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-ln').length, 0)

  // Answer -> Document location (FR-012) also switches currentFile back to loc.file
  const locBtn = collectNodes(tree, (n) => typeof n.props?.['data-locate-btn'] === 'string')[0]
  locBtn.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-latex-line pa-latex-line-active').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-paper-sec pa-paper-sec-active').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-tree-file'] === 'main.tex')[0].props['aria-current'], 'true')

  // Positive reverse locate from linked source line (line 19) and rendered section (sec-conclusion)
  const linkedLine = collectNodes(tree, (n) => n.props?.['data-latex-line'] === 19)[0]
  linkedLine.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /已定位 main\.tex · L19/)

  const linkedSec = collectNodes(tree, (n) => n.props?.['data-render-section'] === 'sec-3')[0]
  assert.ok(linkedSec, 'rendered section sec-3 must exist')
  linkedSec.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /已定位 main\.tex · L23/)

  // Unlinked source line shows toast
  collectNodes(tree, (n) => n.props?.['data-latex-line'] === 1)[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /第 1 行暂无关联回答/)

  // Collapse document mode -> click locate chip automatically restores split mode (FR-012/FR-013)
  collectNodes(tree, (n) => n.props?.['data-chat-toggle'] === 'collapse')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(tree.props['data-chat-layout'], 'collapsed')
  collectNodes(tree, (n) => typeof n.props?.['data-locate-btn'] === 'string')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(tree.props['data-chat-layout'], 'split', 'locating from collapsed mode must restore split layout')

  // Maximize chat mode toggle
  collectNodes(tree, (n) => n.props?.['data-chat-toggle'] === 'maximize')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(tree.props['data-chat-layout'], 'maximized')
  collectNodes(tree, (n) => n.props?.['data-chat-toggle'] === 'maximize')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(tree.props['data-chat-layout'], 'split')

  // Resizer drag updates chat height and cleans up window listeners on unmount (P1 #3)
  const resizer = collectNodes(tree, (n) => n.props?.className === 'pa-resizer')[0]
  resizer.props.onPointerDown({ clientY: 500, preventDefault() {} })
  assert.equal(winEvents.listenerCount('pointermove'), 1)
  winEvents.dispatch('pointermove', { clientY: 440 })
  tree = reactRuntime.renderTree(wsMain.component)
  const chatPaneAfterDrag = collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-chat-pane')[0]
  assert.equal(chatPaneAfterDrag.props.style.height, '355px')
  // Unmount mid-drag must clean up window listeners!
  reactRuntime.unmountTree()
  assert.equal(winEvents.listenerCount('pointermove'), 0, 'unmounting mid-drag must remove window pointermove listener')
  assert.equal(winEvents.listenerCount('pointerup'), 0, 'unmounting mid-drag must remove window pointerup listener')

  // Remount preserves chatHeight & lineNumbers=false via sessionStore
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-ln').length, 0)

  // Open workspace menu -> Escape closes it (P1 #5)
  collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-selector')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-ws-option'] === 'ws-survey').length, 1)
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-ws-option'] === 'ws-survey').length, 0)

  // Switch host workspace to 'ws-survey' (SC-002)
  collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-selector')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  collectNodes(tree, (n) => n.props?.['data-ws-option'] === 'ws-survey')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(tree.props['data-workspace-id'], 'ws-survey')
  assert.match(collectText(tree), /对抗攻击方法综述/)

  // Locate in ws-survey, then delete ws-survey from host -> active highlight must NOT leak into fallback workspace (P1 #4)
  collectNodes(tree, (n) => typeof n.props?.['data-locate-btn'] === 'string')[0].props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-latex-line pa-latex-line-active').length, 1)

  instance.setWorkspaceSnapshot({
    items: [{ workspaceId: 'ws-only', title: '唯一工作区', path: '/only' }],
    state: 'idle',
    phase: 'ready',
    error: null,
  })
  tree = reactRuntime.renderTree(wsMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-selector')[0].props.disabled, true)
  assert.equal(collectNodes(tree, (n) => n.props?.className === 'pa-latex-line pa-latex-line-active').length, 0)

  // Loading & Empty states fall back cleanly
  instance.setWorkspaceSnapshot({ items: [], state: 'loading', phase: 'loading', error: null })
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /工作区列表加载中/)

  instance.setWorkspaceSnapshot({ items: [], state: 'idle', phase: 'ready', error: null })
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /宿主未注册工作区/)

  // Error state -> Retry shows honest diagnostic notice without pretending reload succeeded (P2 #3)
  instance.setWorkspaceSnapshot({
    items: [],
    state: 'error',
    phase: 'ready',
    error: { code: 'ERR', message: 'offline' },
  })
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /宿主工作区列表加载失败/)
  const retryBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '重试')[0]
  retryBtn.props.onClick()
  tree = reactRuntime.renderTree(wsMain.component)
  assert.match(collectText(tree), /宿主工作区流自动重连中，当前仍为错误态/)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'workspace-latex-source').length, 1)

  reactRuntime.unmountTree()
  assert.equal(docEvents.listenerCount('pointerdown'), 0)
  instance.disposeAll()
})


test('host platform proxy allows /benchmark-runs and rejects internal and traversal paths', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return { status: 200, headers: { get: () => 'application/json' }, async arrayBuffer() { return new TextEncoder().encode('{"ok":true}').buffer } }
      },
    },
  )
  const makeReq = (url, method = 'GET', body = '') => ({
    url, method, headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  })
  const makeRes = () => ({ status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h || {} }, end(b) { this.body = b ? Buffer.from(b).toString('utf8') : '' } })

  const ok = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-runs?limit=5`), ok, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(ok.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:18080/api/v1/admin/benchmark-runs?limit=5')

  for (const bad of [
    `${PLATFORM_PROXY_PREFIX}/internal/v1/executor/runs/claim`,
    `${PLATFORM_PROXY_PREFIX}/../internal/v1/executor/runs/claim`,
    `${PLATFORM_PROXY_PREFIX}/%2e%2e/internal/v1/executor/runs/claim`,
    `${PLATFORM_PROXY_PREFIX}/benchmark-runs/..%2f..%2finternal%2fv1`,
  ]) {
    const r = makeRes()
    await handler(makeReq(bad, 'POST', '{}'), r, { get: () => ({ requestRejection: () => undefined }) })
    assert.equal(r.status, 404, `${bad} must be rejected with 404`)
  }
  assert.equal(calls.length, 1, 'no non-whitelisted path may reach platform')
})

test('host platform proxy allows POST /model-deployments for model settings and keeps admin headers host-side', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return {
          status: 201,
          headers: { get: () => 'application/json' },
          async arrayBuffer() { return new TextEncoder().encode('{"id":"md-new"}').buffer },
        }
      },
    },
  )
  const makeReq = (url, method = 'GET', body = '') => ({
    url, method, headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  })
  const makeRes = () => ({ status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h || {} }, end(b) { this.body = b ? Buffer.from(b).toString('utf8') : '' } })
  const webCtx = { get: () => ({ requestRejection: () => undefined }) }
  const body = JSON.stringify({ modelMode: 'LOCAL_ENDPOINT', provider: 'openai-compatible', modelId: 'm', endpointPolicy: { baseUrl: 'https://api.deepseek.com/v1' } })
  const res = makeRes()
  await handler(makeReq('/paper-agent-platform/model-deployments', 'POST', body), res, webCtx)
  assert.equal(res.status, 201)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:18080/api/v1/admin/model-deployments')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers['X-Paper-Agent-User'], 'admin')
  assert.equal(calls[0].options.headers['X-Paper-Agent-Role'], 'ADMIN')
  assert.equal(calls[0].options.body.toString('utf8'), body)
})

test('run dropdowns filter published REGRESSION suites and LOCAL_ENDPOINT models and show honest empty hints', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  platform.suites.set('SV-DRAFT-0', {
    benchmarkSuiteId: 'SV-DRAFT-0', versionNo: 0, name: '草稿容器', purpose: 'REGRESSION', status: 'DRAFT',
    corpusRevisionId: '706a2d4', caseIds: [], cases: [], compatibleAgents: ['paper-agent'],
  })
  platform.suites.set('SV-TRAIN-1', {
    benchmarkSuiteId: 'SV-TRAIN-1', versionNo: 1, name: '训练集版本', purpose: 'TRAIN', status: 'PUBLISHED',
    corpusRevisionId: '706a2d4', caseIds: [], cases: [], compatibleAgents: ['paper-agent'],
  })
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'runs-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const suiteValues = collectNodes(tree, (n) => n.props?.id === 'pa-nr-suite')[0].props.children.map((o) => o.props.value)
  assert.deepEqual(suiteValues, ['SV-2026.12-03'], 'draft and TRAIN suites must be excluded from run modal')
  const modelValues = collectNodes(tree, (n) => n.props?.id === 'pa-nr-model')[0].props.children.map((o) => o.props.value)
  assert.deepEqual(modelValues, ['md-model-local', 'md-model-unpinned'])
  assert.doesNotMatch(collectText(tree), /md-demo/)

  // Empty state hints with fresh component
  reactRuntime.unmountTree()
  instance.disposeAll()
  platform.suites.clear()
  platform.models.clear()
  const reactRuntime2 = createMockReact()
  const loaded2 = loadClientBundle(reactRuntime2, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance2 = createFakeCtx()
  loaded2.pluginExports.apply(instance2.ctx)
  const bmMain2 = instance2.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree2 = reactRuntime2.renderTree(bmMain2.component)
  await flushPromises()
  tree2 = reactRuntime2.renderTree(bmMain2.component)
  collectNodes(tree2, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree2 = reactRuntime2.renderTree(bmMain2.component)
  collectNodes(tree2, (n) => n.props?.['data-action'] === 'runs-new-run')[0].props.onClick()
  tree2 = reactRuntime2.renderTree(bmMain2.component)
  assert.equal(collectNodes(tree2, (n) => n.props?.['data-testid'] === 'new-run-empty-hint').length, 1, 'empty hints must be shown')
  assert.match(collectText(tree2), /暂无已发布的 REGRESSION 评测集/)
  assert.equal(collectNodes(tree2, (n) => n.props?.['data-action'] === 'confirm-new-run')[0].props.disabled, true)
  reactRuntime2.unmountTree()
  instance2.disposeAll()
})

test('run creation handles 202/200 and 422/409 errors, and renders passRate with dash for null vs percentage for decimal', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  // Seed two runs for rate formatting: one passRate null (all INFRA_ERROR), one passRate 0.75
  const rateRuns = [
    { runId: 'RUN-NULL-RATE', pass: 0, fail: 0, infra: 2 },
    { runId: 'RUN-QUARTER-RATE', pass: 3, fail: 1, infra: 1 },
  ]
  for (const spec of rateRuns) {
    const cr = []
    for (let i = 0; i < spec.pass; i++) cr.push({ resultId: `${spec.runId}-p${i}`, verdict: 'PASSED', autoVerdict: 'PASSED' })
    for (let i = 0; i < spec.fail; i++) cr.push({ resultId: `${spec.runId}-f${i}`, verdict: 'FAILED', autoVerdict: 'FAILED' })
    for (let i = 0; i < spec.infra; i++) cr.push({ resultId: `${spec.runId}-i${i}`, verdict: 'INFRA_ERROR', autoVerdict: 'INFRA_ERROR' })
    platform.runs.set(spec.runId, {
      runId: spec.runId, agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
      benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
      revisionLabel: 'rev-1', revisionStatus: 'PINNED', status: 'COMPLETED', createdAt: '2026-12-24T07:00:00Z', _caseResults: cr,
    })
  }
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const rateCells = collectNodes(tree, (n) => typeof n.props?.['data-run-pass-rate'] === 'string').map((n) => n.props['data-run-pass-rate'])
  assert.ok(rateCells.includes('—'), `null passRate must display —, got ${JSON.stringify(rateCells)}`)
  assert.ok(rateCells.includes('75%'), `0.75 passRate must display 75%, got ${JSON.stringify(rateCells)}`)

  // computeRunMetrics unit check: decidable only PASSED+FAILED
  const cm = computeRunMetrics({ caseResults: [{ verdict: 'PASSED' }, { verdict: 'FAILED' }, { verdict: 'INFRA_ERROR' }, { verdict: 'PENDING_REVIEW' }, { verdict: 'NOT_RUN' }] })
  assert.equal(cm.decidable, 2)
  assert.equal(cm.passRate, 0.5)

  // Error 422 display with [code] and detail in modal
  platform.hooks.createRun = () => null
  const origFetch = platform.fetchMock
  platform.hooks.createRun = (body) => ({ ok: false, status: 422, headers: { get: () => 'application/problem+json' }, async text() { return JSON.stringify({ status: 422, code: 'AGENT_SUITE_INCOMPATIBLE', detail: '评测集用途必须为 REGRESSION' }) }, async arrayBuffer() { return new TextEncoder().encode('{}').buffer } })
  collectNodes(tree, (n) => n.props?.['data-action'] === 'runs-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const errNode = collectNodes(tree, (n) => n.props?.['data-testid'] === 'new-run-error')[0]
  assert.ok(errNode, '422 error alert must be shown in modal')
  assert.match(collectText(errNode), /AGENT_SUITE_INCOMPATIBLE/)
  assert.match(collectText(errNode), /REGRESSION/)
  assert.equal(platform.runs.size, 2, '422 must not create any in-memory fake run')
  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('review guards empty reason, preserves drafts on refresh and handles 409 INVALID_REVIEW_STATE', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const run = {
    runId: 'RUN-DRAFT-01', agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
    benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
    revisionLabel: 'rev-1', revisionStatus: 'PINNED', status: 'REVIEW_REQUIRED', createdAt: '2026-12-24T07:00:00Z', _caseResults: [
      { resultId: 'res-ok', id: 'res-ok', benchmarkCaseId: 'C1', caseKey: 'C1', verdict: 'PASSED', autoVerdict: 'PASSED', reason: 'ok', evidence: [] },
      { resultId: 'res-pr', id: 'res-pr', benchmarkCaseId: 'C2', caseKey: 'C2', verdict: 'PENDING_REVIEW', autoVerdict: 'PENDING_REVIEW', reason: '需复核', evidence: [] },
    ],
  }
  platform.runs.set(run.runId, run)
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-run-open'] === run.runId)[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-pass']).length, 1, 'only PENDING_REVIEW row shows review buttons')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-ok').length, 0)

  // Empty reason blocks submit and shows toast
  const beforePut = platform.requests.filter((r) => r.method === 'PUT').length
  collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-pr')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.requests.filter((r) => r.method === 'PUT').length, beforePut, 'empty reason must not call PUT')
  assert.match(collectText(tree), /请填写复核理由/)

  // Fill draft then trigger refresh via list request; draft must survive
  collectNodes(tree, (n) => n.props?.['data-review-reason'] === 'res-pr')[0].props.onChange({ target: { value: '核对了一半的理由' } })
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-reason'] === 'res-pr')[0].props.value, '核对了一半的理由', 'review draft must survive re-renders')

  // 409 INVALID_REVIEW_STATE path
  platform.hooks.review = () => ({
    ok: false, status: 409, headers: { get: () => 'application/problem+json' },
    async text() { return JSON.stringify({ status: 409, code: 'INVALID_REVIEW_STATE', detail: '该结果已被复核' }) },
    async arrayBuffer() { return new ArrayBuffer(0) },
  })
  collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'res-pr')[0].props.onClick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /该结果已被复核或运行状态已变化/)
  reactRuntime.unmountTree()
  instance.disposeAll()
})

test('cancel and rerun buttons follow run status and surface rerun dependency failures', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  for (const [id, st] of [['RUN-Q', 'QUEUED'], ['RUN-R', 'RUNNING'], ['RUN-C', 'CANCELLING'], ['RUN-F', 'COMPLETED']]) {
    platform.runs.set(id, {
      runId: id, agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
      benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
      revisionLabel: 'rev-1', revisionStatus: 'PINNED', status: st, createdAt: '2026-12-24T07:00:00Z', _caseResults: [],
    })
  }
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-run-cancel'] === 'RUN-Q').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-run-cancel'] === 'RUN-R').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-run-cancelling'] === 'RUN-C')[0].props.disabled, true)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-run-cancel'] === 'RUN-F').length, 0)

  // Rerun dependency failure surfaces message via toast
  platform.hooks.rerun = () => ({
    ok: false, status: 409, headers: { get: () => 'application/problem+json' },
    async text() { return JSON.stringify({ status: 409, code: 'REPLAY_DEPENDENCY_UNAVAILABLE', detail: '复跑依赖缺失', missingDependencies: ['模型部署:md-model-local'] }) },
    async arrayBuffer() { return new ArrayBuffer(0) },
  })
  collectNodes(tree, (n) => n.props?.['data-run-rerun'] === 'RUN-F')[0].props.onClick({ stopPropagation() {} })
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const toast = collectNodes(tree, (n) => n.props?.['data-testid'] === 'benchmark-toast')[0]
  assert.ok(toast, 'rerun failure toast must be visible')
  assert.match(collectText(toast), /REPLAY_DEPENDENCY_UNAVAILABLE/)
  assert.match(collectText(toast), /md-model-local/)
  reactRuntime.unmountTree()
  instance.disposeAll()
})

function createFakeIntervals() {
  const entries = new Map()
  let seq = 1
  return {
    setInterval(fn, ms) {
      const id = seq++
      entries.set(id, { fn, ms, once: false })
      return id
    },
    clearInterval(id) { entries.delete(id) },
    setTimeout(fn, ms) {
      const id = seq++
      entries.set(id, { fn, ms, once: true })
      return id
    },
    clearTimeout(id) { entries.delete(id) },
    active() { return entries.size },
    intervals() { return [...entries.values()] },
    tick() {
      for (const [id, entry] of [...entries.entries()]) {
        if (entry.once) entries.delete(id)
        entry.fn()
      }
    },
  }
}

test('host platform proxy forwards /rsi-experiments to admin API and blocks traversal/internal escapes', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return { status: 200, headers: { get: () => 'application/json' }, async arrayBuffer() { return new TextEncoder().encode('{"items":[]}').buffer } }
      },
    },
  )
  const makeReq = (url, method = 'GET', body = '') => ({
    url, method, headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  })
  const makeRes = () => ({ status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h || {} }, end(b) { this.body = b ? Buffer.from(b).toString('utf8') : '' } })
  const webCtx = { get: () => ({ requestRejection: () => undefined }) }

  const listRes = makeRes()
  await handler(makeReq('/paper-agent-platform/rsi-experiments?limit=50&agentKey=paper-agent'), listRes, webCtx)
  assert.equal(listRes.status, 200)
  assert.equal(calls[0].url, 'http://127.0.0.1:18080/api/v1/admin/rsi-experiments?limit=50&agentKey=paper-agent')
  assert.equal(calls[0].options.headers['X-Paper-Agent-Role'], 'ADMIN')

  const detailRes = makeRes()
  await handler(makeReq('/paper-agent-platform/rsi-experiments/RSI-000000000001'), detailRes, webCtx)
  assert.equal(detailRes.status, 200)
  assert.equal(calls[1].url, 'http://127.0.0.1:18080/api/v1/admin/rsi-experiments/RSI-000000000001')

  const cancelRes = makeRes()
  await handler(makeReq('/paper-agent-platform/rsi-experiments/RSI-000000000001/cancel', 'POST', '{"reason":"test"}'), cancelRes, webCtx)
  assert.equal(cancelRes.status, 200)
  assert.equal(calls[2].url, 'http://127.0.0.1:18080/api/v1/admin/rsi-experiments/RSI-000000000001/cancel')

  for (const bad of [
    '/paper-agent-platform/rsi-experiments/..%2fbenchmark-runs',
    '/paper-agent-platform/rsi-experiments/%2e%2e%2fbenchmark-runs',
    '/paper-agent-platform/rsi-experiments/%2e%2e/internal/v1/rsi/experiments',
    '/paper-agent-platform/rsi-experiments/..%5c..%5cinternal%5cv1%5crsi',
    '/paper-agent-platform/rsi-experiments/..\\\\..\\\\internal',
    '/paper-agent-platform/internal/v1/rsi/experiments',
    '/paper-agent-platform/internal/v1/rsi/queue',
    '/paper-agent-platform/../internal/v1/rsi/queue',
  ]) {
    const r = makeRes()
    await handler(makeReq(bad, 'POST', '{}'), r, webCtx)
    assert.equal(r.status, 404, `${bad} must be rejected with 404`)
  }
  assert.equal(calls.length, 3, 'only whitelisted admin paths may reach the platform')
})

test('filterRegressionRuns and normalizeRsiExperiment enforce 009 regression-only list and snake/camel tolerance', () => {
  const sample = [
    { runId: 'R-legacy' },
    { runId: 'R-reg', runPurpose: 'REGRESSION' },
    { runId: 'R-empty', runPurpose: '' },
    { runId: 'R-train', runPurpose: 'RSI_TRAIN' },
    { runId: 'R-val', runPurpose: 'RSI_VAL' },
    { runId: 'R-test', runPurpose: 'RSI_TEST' },
    { runId: 'R-bogus', runPurpose: 'SOMETHING_ELSE' },
  ]
  assert.deepEqual(filterRegressionRuns(sample).map((r) => r.runId), ['R-legacy', 'R-reg', 'R-empty'])
  assert.equal(filterRegressionRuns([undefined, null]).length, 0)
  assert.deepEqual(filterRegressionRuns(undefined), [])

  const snake = {
    id: 'RSI-abc123def456',
    agent_key: 'paper-agent',
    base_release_id: 'rel-paper-v1',
    target_model_deployment_id: 'md-model-local',
    policy_id: 'policy.paper-wikiskill',
    execution_status: 'RUNNING',
    adoption_status: 'NONE',
    selected_round_no: null,
    train_suite_id: 'SV-TRAIN-1',
    val_suite_id: 'SV-VAL-1',
    test_suite_id: 'SV-TEST-1',
    target_scope: '{"prompt":true,"skills":["citation-check","table-check"]}',
    budget: '{"maxRounds":2,"caseExecutionLimit":32,"hardReserveTestCases":8,"minRequiredCaseExecutions":32}',
    rounds: [{
      round_no: 1, status: 'RUNNING', candidate_version: 'cand-r1',
      selector_reason: 'baseline accepted',
      selector_reason_code: 'BASELINE_ACCEPTED',
    }],
    created_at: '2026-12-25T09:00:00Z',
  }
  const exp = normalizeRsiExperiment(snake)
  assert.equal(exp.id, 'RSI-abc123def456')
  assert.equal(exp.policyId, 'policy.paper-wikiskill')
  assert.equal(exp.baseReleaseId, 'rel-paper-v1')
  assert.equal(exp.targetModelDeploymentId, 'md-model-local')
  assert.equal(exp.executionStatus, 'RUNNING')
  assert.equal(exp.adoptionStatus, 'NONE')
  assert.equal(exp.selectedRoundNo, null)
  assert.equal(exp.trainSuiteId, 'SV-TRAIN-1')
  assert.equal(exp.valSuiteId, 'SV-VAL-1')
  assert.equal(exp.testSuiteId, 'SV-TEST-1')
  assert.deepEqual(exp.targetScope, { prompt: true, skills: ['citation-check', 'table-check'] })
  assert.equal(exp.budget.hardReserveTestCases, 8)
  assert.equal(exp.rounds.length, 1)
  assert.equal(exp.rounds[0].roundNo, 1)
  assert.equal(exp.rounds[0].candidateVersion, 'cand-r1')
  assert.equal(exp.rounds[0].selectorReason, 'baseline accepted')
  assert.equal(exp.createdAt, '2026-12-25T09:00:00Z')
  assert.equal(isActiveRsiExperiment(exp), true)
  assert.match(formatRsiTargetScope(exp.targetScope), /prompt=true/)
  assert.match(formatRsiTargetScope(exp.targetScope), /citation-check, table-check/)
  assert.match(formatRsiBudget(exp.budget), /maxRounds=2/)
  assert.match(formatRsiBudget(exp.budget), /hardReserveTestCases=8/)

  const camel = normalizeRsiExperiment({
    experimentId: 'RSI-111111111111', baseReleaseId: 'rel-2', targetModelDeploymentId: 'md-2',
    executionStatus: 'COMPLETED', adoptionStatus: 'NONE', selectedRoundNo: 2,
    targetScope: { prompt: false, skills: [] }, budget: { maxRounds: 3 }, rounds: [],
  })
  assert.equal(camel.id, 'RSI-111111111111')
  assert.equal(camel.selectedRoundNo, 2)
  assert.equal(isActiveRsiExperiment(camel), false)
  assert.deepEqual(camel.rounds, [])
  assert.equal(formatRsiTargetScope(camel.targetScope), 'prompt=false')

  const empty = normalizeRsiExperiment(null)
  assert.equal(empty.id, '')
  assert.equal(empty.selectedRoundNo, null)
  assert.deepEqual(empty.rounds, [])
  assert.equal('expId' in empty, false, 'no fake expId fields')
  assert.equal('candidateVersion' in empty, false, 'no fake candidateVersion fields')
})

test('RSI tab uses real backend data only, shows backend errors, renders read-only detail, and polls with cleanup', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const timers = createFakeIntervals()
  // seedDemoData=true still must not show INITIAL_RSI_EXPERIMENTS
  const { pluginExports } = loadClientBundle(reactRuntime, {
    withDocument: false, fetchImpl: platform.fetchMock, factoryOptions: { seedDemoData: true }, timers,
  })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  const switchTab = async (tab) => {
    collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === tab)[0].props.onClick()
    tree = reactRuntime.renderTree(bmMain.component)
    await flushPromises()
    tree = reactRuntime.renderTree(bmMain.component)
  }
  const countRsiRequests = () => platform.requests.filter((r) => r.url.includes('/rsi-experiments')).length

  await switchTab('rsi')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-empty').length, 1)
  assert.doesNotMatch(collectText(tree), /RSI-108|RSI-109/)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-adopt']).length, 0)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-rollback']).length, 0)

  // Backend error -> code + detail shown, list stays empty (never falls back to fake data)
  platform.hooks.rsiExperiments = () => ({
    ok: false, status: 422, headers: { get: () => 'application/problem+json' },
    async text() { return JSON.stringify({ status: 422, code: 'RSI_EXPERIMENT_FILTER_INVALID', detail: '非法状态枚举' }) },
    async arrayBuffer() { return new TextEncoder().encode('{}').buffer },
  })
  await switchTab('overview')
  await switchTab('rsi')
  const errNode = collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-error')[0]
  assert.ok(errNode, 'backend error must be shown in RSI tab')
  assert.match(collectText(errNode), /RSI_EXPERIMENT_FILTER_INVALID/)
  assert.match(collectText(errNode), /非法状态枚举/)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-empty').length, 1)
  platform.hooks.rsiExperiments = null

  const runningExp = {
    id: 'RSI-0000000000aa',
    agentKey: 'paper-agent',
    baseReleaseId: 'rel-paper-v1',
    targetModelDeploymentId: 'md-model-local',
    policyId: 'policy.paper-wikiskill',
    executionStatus: 'RUNNING',
    adoptionStatus: 'NONE',
    selectedRoundNo: null,
    trainSuiteId: 'SV-TRAIN-1',
    valSuiteId: 'SV-VAL-1',
    testSuiteId: 'SV-TEST-1',
    targetScope: { prompt: true, skills: ['citation-check'] },
    budget: { maxRounds: 2, caseExecutionLimit: 32, hardReserveTestCases: 8, minRequiredCaseExecutions: 32 },
    rounds: [{ roundNo: 1, status: 'RUNNING', candidateVersion: 'cand-r1', selectorReason: '选择器待判定' }],
    createdAt: '2026-12-25T09:00:00Z',
  }
  const cancelledExp = {
    id: 'RSI-0000000000bb',
    baseReleaseId: 'rel-paper-v1',
    targetModelDeploymentId: 'md-model-local',
    policyId: 'policy.custom',
    execution_status: 'CANCELLED',
    adoption_status: 'NONE',
    selected_round_no: null,
    train_suite_id: 'SV-TRAIN-2',
    val_suite_id: 'SV-VAL-2',
    test_suite_id: 'SV-TEST-2',
    created_at: '2026-12-25T08:00:00Z',
  }
  platform.rsiExperiments.set(runningExp.id, runningExp)
  platform.rsiExperiments.set(cancelledExp.id, cancelledExp)
  await switchTab('overview')
  await switchTab('rsi')

  assert.equal(collectNodes(tree, (n) => typeof n.props?.['data-rsi-exp-id'] === 'string').length, 2)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-execution-status'] === 'RUNNING').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-execution-status'] === 'CANCELLED').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-adoption-status'] === 'NONE').length, 2)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-selected-round'] === '—').length, 2)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-polling-indicator').length, 1)
  assert.equal(timers.active(), 1, 'non-terminal RSI experiment must start 3s polling')
  assert.equal(timers.intervals()[0].ms, 3000)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-adopt']).length, 0)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-rollback']).length, 0)

  // 3s polling refreshes list
  const beforeTick = countRsiRequests()
  timers.tick()
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(countRsiRequests() >= beforeTick + 1, 'polling must refresh RSI experiments')

  // Detail modal: read-only fields + rounds table + no adopt/rollback buttons
  collectNodes(tree, (n) => n.props?.['data-rsi-detail'] === runningExp.id)[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.ok(platform.requests.some((r) => r.url.includes('/paper-agent-platform/rsi-experiments/' + runningExp.id)), 'detail must load real backend experiment')
  const detailBody = collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-detail-body')[0]
  assert.ok(detailBody, 'read-only detail body must render')
  const detailText = collectText(detailBody)
  for (const expected of [
    runningExp.id, 'policy.paper-wikiskill', 'rel-paper-v1', 'md-model-local',
    'SV-TRAIN-1', 'SV-VAL-1', 'SV-TEST-1', 'citation-check',
    'maxRounds=2', 'caseExecutionLimit=32', 'hardReserveTestCases=8',
    'RUNNING', 'NONE', '尚未有候选晋级', '2026-12-25T09:00:00Z',
    'cand-r1', '选择器待判定',
  ]) {
    assert.ok(detailText.includes(expected), 'detail must show ' + expected)
  }
  assert.equal(collectNodes(tree, (n) => collectText(n).trim() === '采用候选').filter((n) => n.type === 'button').length, 0)
  assert.equal(collectNodes(tree, (n) => collectText(n).trim() === '回退基线').filter((n) => n.type === 'button').length, 0)

  // Tab switch and unmount clear the polling timer
  await switchTab('overview')
  assert.equal(timers.active(), 0, 'leaving RSI tab must clear polling timer')
  await switchTab('rsi')
  assert.equal(timers.active(), 1)
  reactRuntime.unmountTree()
  assert.equal(timers.active(), 0, 'unmount must clear polling timer')
  instance.disposeAll()
})

test('runs tab requests runPurpose=REGRESSION and defensively filters mixed RSI runs', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  platform.runs.set('RUN-REG-1', {
    runId: 'RUN-REG-1', agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
    benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
    revisionLabel: 'rev-1', revisionStatus: 'PINNED', status: 'COMPLETED', createdAt: '2026-12-24T07:00:00Z', _caseResults: [],
  })
  for (const [id, purpose] of [['RUN-RSI-TRAIN', 'RSI_TRAIN'], ['RUN-RSI-VAL', 'RSI_VAL'], ['RUN-RSI-TEST', 'RSI_TEST']]) {
    platform.runs.set(id, {
      runId: id, agentKey: 'paper-agent', agentReleaseId: 'rel-paper-v1', agentVersion: '1.0.0',
      benchmarkSuiteId: 'SV-2026.12-03', modelDeploymentId: 'md-model-local', modelLabel: '本地冻结模型甲', modelId: 'frozen-a',
      revisionLabel: 'rev-1', revisionStatus: 'PINNED', status: 'RUNNING', runPurpose: purpose,
      createdAt: '2026-12-24T07:00:00Z', _caseResults: [],
    })
  }
  // Simulate a backend that ignores runPurpose so the frontend defensive filter is exercised.
  platform.hooks.listRuns = (target, runs, mockRunView, json) => json(200, {
    items: [...runs.values()].map((r) => mockRunView(r, false)),
    nextCursor: null,
  })
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  assert.ok(platform.requests.some((r) => r.url === '/paper-agent-platform/benchmark-runs?limit=200&runPurpose=REGRESSION'),
    'runs list must request runPurpose=REGRESSION')
  const opened = collectNodes(tree, (n) => typeof n.props?.['data-run-open'] === 'string').map((n) => n.props['data-run-open'])
  assert.deepEqual(opened, ['RUN-REG-1'], 'RSI_* runs must never be rendered in the regression run list')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'runs-polling-indicator').length, 0,
    'running RSI_* runs must not trigger regression polling')

  // Legacy mock run objects with no runPurpose survive via adaptPlatformRun -> REGRESSION
  platform.hooks.listRuns = (target, runs, mockRunView, json) => {
    const row = mockRunView(runs.get('RUN-REG-1'), false)
    delete row.runPurpose
    return json(200, { items: [row], nextCursor: null })
  }
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'overview')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.deepEqual(collectNodes(tree, (n) => typeof n.props?.['data-run-open'] === 'string').map((n) => n.props['data-run-open']), ['RUN-REG-1'])

  reactRuntime.unmountTree()
  instance.disposeAll()
})

async function openRsiDetailInHarness(exp) {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  platform.rsiExperiments.set(exp.id, exp)
  const { pluginExports } = loadClientBundle(reactRuntime, {
    withDocument: false, fetchImpl: platform.fetchMock, factoryOptions: {},
  })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'rsi')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-rsi-detail'] === exp.id)[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)
  const detailBody = collectNodes(tree, (n) => n.props?.['data-testid'] === 'rsi-detail-body')[0]
  return { tree, detailBody, text: collectText(detailBody) }
}

test('R06 RSI detail renders R1 accept and R2 regression rejection, four checks and candidate-not-adopted state', async () => {
  const exp = {
    id: 'RSI-r06accept01', policyId: 'policy.paper-wikiskill', baseReleaseId: 'rel-paper-base',
    targetModelDeploymentId: 'md-model-local', trainSuiteId: 'SV-T', valSuiteId: 'SV-V', testSuiteId: 'SV-S',
    targetScope: { prompt: true, skills: [] }, budget: { maxRounds: 2, caseExecutionLimit: 64, hardReserveTestCases: 8 },
    usage: { usedCaseExecutions: 40 },
    executionStatus: 'COMPLETED', adoptionStatus: 'CANDIDATE_READY', selectedRoundNo: 1,
    selectedCandidate: { roundNo: 1, version: 'cand-r1' },
    rounds: [
      { roundNo: 1, status: 'COMPLETED', parentVersion: 'paper-agent@1.0.0', candidateVersion: 'cand-r1',
        candidateDiff: [{ path: 'plugins/paper-instructions/prompts/paper-behavior.md', change: 'modify', summary: 'modify +42 bytes' }],
        selectorReason: JSON.stringify({ version: 1, comparable: true, coverageNotDecreased: true, zeroRegression: true, passRateImproved: true, accepted: true, reasonCode: 'ACCEPTED', executed: true }),
        selectorReasonCode: 'ACCEPTED', memoryVersion: 'mem-111', reflectionVersion: 'ref-111' },
      { roundNo: 2, status: 'COMPLETED', parentVersion: 'cand-r1', candidateVersion: 'cand-r2',
        candidateDiff: [{ path: 'plugins/paper-instructions/prompts/paper-behavior.md', change: 'modify', summary: 'modify +30 bytes' }],
        selectorReason: JSON.stringify({ version: 1, comparable: true, coverageNotDecreased: true, zeroRegression: false, passRateImproved: true, accepted: false, reasonCode: 'REGRESSION_ON_PASSED_CASES', executed: true }),
        selectorReasonCode: 'REGRESSION_ON_PASSED_CASES', memoryVersion: 'mem-222', reflectionVersion: 'ref-222' },
    ],
    independentTest: {
      h0: { runId: 'RUN-H0', status: 'COMPLETED', passRate: 0.5, coverageRate: 1, outcomeCounts: { PASSED: 2, FAILED: 2 } },
      ht: { runId: 'RUN-HT', status: 'COMPLETED', passRate: 0.75, coverageRate: 1, outcomeCounts: { PASSED: 3, FAILED: 1 } },
      hTEqualsH0: false, selectedRoundNo: 1, testDelta: 25.0, valDelta: 25.0, testIncomplete: false,
      cases: [{ benchmarkCaseId: 'C-S-1', caseKey: 'c-s-1', h0Verdict: 'FAILED', htVerdict: 'PASSED', change: 'improved' }],
    },
  }
  const { tree, text } = await openRsiDetailInHarness(exp)
  for (const expected of ['ACCEPTED', 'REGRESSION_ON_PASSED_CASES', '晋级', '保留父版本', 'zeroRegression ✗', 'paper-behavior.md', '+25.00 pt', '候选待审批（未上线）', 'mem-222', 'ref-222', '候选采用', 'R21']) {
    assert.ok(text.includes(expected), 'missing ' + expected)
  }
  assert.equal(collectNodes(tree, (n) => n.props?.['data-rsi-adopt'] || n.props?.['data-rsi-rollback']).length, 0)
  assert.equal(collectNodes(tree, (n) => n.type === 'button' && ['采用候选', '回退基线', '采用', '回退'].includes(collectText(n).trim())).length, 0)
})

test('R06 RSI detail flags COMPLETED_INCOMPLETE_TEST warning and never formats null testDelta as 0.00', async () => {
  const exp = {
    id: 'RSI-r06incomplete', policyId: 'policy.paper-wikiskill', baseReleaseId: 'rel-paper-base',
    targetModelDeploymentId: 'md-model-local', trainSuiteId: 'SV-T', valSuiteId: 'SV-V', testSuiteId: 'SV-S',
    targetScope: { prompt: true, skills: [] }, budget: { maxRounds: 2 },
    executionStatus: 'COMPLETED_INCOMPLETE_TEST', adoptionStatus: 'NONE', selectedRoundNo: null, rounds: [],
    independentTest: {
      h0: { runId: 'RUN-H0', status: 'COMPLETED', passRate: 0.5, coverageRate: 1 },
      ht: { runId: 'RUN-HT', status: 'CANCELLED', passRate: null, coverageRate: null },
      hTEqualsH0: false, selectedRoundNo: null, testDelta: null, testIncomplete: true, warning: '独立测试验证未完成（含 PENDING_REVIEW 或未完成运行）',
    },
  }
  const { detailBody, text } = await openRsiDetailInHarness(exp)
  assert.ok(text.includes('独立测试验证未完成'), 'warning banner must show')
  assert.ok(text.includes('未完成'), 'delta must show 未完成')
  const deltaNode = collectNodes(detailBody, (n) => n.props?.['data-testid'] === 'rsi-detail-test-delta')[0]
  assert.equal(collectText(deltaNode), '未完成')
})

test('R06 RSI detail shows H_T equals H_0 and 0.00 pt when no round is selected', async () => {
  const exp = {
    id: 'RSI-r06h0h0', policyId: 'policy.paper-wikiskill', baseReleaseId: 'rel-paper-base',
    targetModelDeploymentId: 'md-model-local', trainSuiteId: 'SV-T', valSuiteId: 'SV-V', testSuiteId: 'SV-S',
    targetScope: { prompt: true, skills: [] }, budget: { maxRounds: 2 },
    executionStatus: 'COMPLETED', adoptionStatus: 'CANDIDATE_READY', selectedRoundNo: null,
    rounds: [{ roundNo: 1, status: 'COMPLETED', parentVersion: 'paper-agent@1.0.0', candidateVersion: 'paper-agent@1.0.0', selectorReason: { version: 1, comparable: true, coverageNotDecreased: true, zeroRegression: true, passRateImproved: false, accepted: false, reasonCode: 'PASS_RATE_NOT_IMPROVED' }, selectorReasonCode: 'PASS_RATE_NOT_IMPROVED' }],
    independentTest: {
      h0: { runId: 'RUN-SAME', status: 'COMPLETED', passRate: 0.75, coverageRate: 1 },
      ht: { runId: 'RUN-SAME', status: 'COMPLETED', passRate: 0.75, coverageRate: 1 },
      hTEqualsH0: true, selectedRoundNo: null, finalCandidateVersion: 'paper-agent@1.0.0', testDelta: 0, testIncomplete: false,
    },
  }
  const { text } = await openRsiDetailInHarness(exp)
  assert.ok(text.includes('H_T 等于初始基线 H_0'), 'hint must show')
  assert.ok(text.includes('0.00 pt'), '0.00 pt must show')
  assert.ok(text.includes('（无改动）'), 'equal parent/candidate annotated')
})

test('Batch A: proxy fails closed without connection service, enforces strict method+path allowlist, and forwards evidence headers', async () => {
  const calls = []
  const handler = createPlatformProxyHandler(
    { platformBaseUrl: 'http://127.0.0.1:18080', devAdminUser: 'admin', devAdminRole: 'ADMIN' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        const headers = new Map([
          ['content-type', 'application/octet-stream'],
          ['content-disposition', 'attachment; filename="answer.md"'],
          ['x-paper-agent-evidence-sha256', 'a'.repeat(64)],
        ])
        return {
          status: 200,
          headers: { get: (k) => headers.get(String(k).toLowerCase()) ?? null },
          async arrayBuffer() { return new TextEncoder().encode('hello evidence').buffer },
        }
      },
    },
  )
  const makeReq = (url, method = 'GET', body = '') => ({
    url, method, headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  })
  const makeRes = () => ({ status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h || {} }, end(b) { this.body = b ? Buffer.from(b).toString('utf8') : '' } })
  const missingConnCtx = { get: () => undefined }
  const goodCtx = { get: () => ({ requestRejection: () => undefined }) }

  const r1 = makeRes()
  await handler(makeReq('/paper-agent-platform/benchmark-runs'), r1, missingConnCtx)
  assert.ok(r1.status === 403 || r1.status === 503, `expected fail-closed status, got ${r1.status}`)
  assert.equal(calls.length, 0)

  for (const [method, url] of [
    ['POST', '/paper-agent-platform/rsi-experiments/RSI-1/tokens'],
    ['PUT', '/paper-agent-platform/agents/paper-agent/active-release'],
    ['DELETE', '/paper-agent-platform/benchmark-runs/RUN-1'],
  ]) {
    const r = makeRes()
    await handler(makeReq(url, method, '{}'), r, goodCtx)
    assert.ok(r.status === 404 || r.status === 405, `${method} ${url} must be blocked, got ${r.status}`)
  }
  assert.equal(calls.length, 0)

  const evRes = makeRes()
  await handler(makeReq('/paper-agent-platform/benchmark-runs/RUN-1/evidence/ev-1'), evRes, goodCtx)
  assert.equal(evRes.status, 200)
  assert.equal(evRes.headers['Content-Disposition'] || evRes.headers['content-disposition'], 'attachment; filename="answer.md"')
  assert.equal(evRes.headers['X-Paper-Agent-Evidence-Sha256'] || evRes.headers['x-paper-agent-evidence-sha256'], 'a'.repeat(64))
})

test('Batch A: computeRunMetrics uses summary fields when resultsIncluded is false', () => {
  const m = computeRunMetrics({
    runId: 'RUN-SUMMARY',
    resultsIncluded: false,
    caseResults: [],
    outcomeCounts: { PASSED: 3, FAILED: 1, PENDING_REVIEW: 1, INFRA_ERROR: 0 },
    totalCount: 5,
    decidableCount: 4,
    passRate: 0.75,
    coverageRate: 0.8,
  })
  assert.equal(m.total, 5)
  assert.equal(m.decidable, 4)
  assert.equal(m.passed, 3)
  assert.equal(m.failed, 1)
  assert.equal(m.needsReview, 1)
  assert.equal(m.passRate, 0.75)
  assert.equal(m.coverage, 0.8)
})

test('评测集发布弹窗支持按 C/I/W 前缀筛选用例并全选筛选结果', async () => {
  const reactRuntime = createMockReact()
  const platform = createPlatformFetchMock()
  const addApproved = (id, title) => {
    platform.cases.set(id, {
      benchmarkCaseId: id,
      caseKey: id.split('@')[0],
      version: 'v1',
      title,
      kind: 'QA',
      status: 'APPROVED',
      corpusRevisionId: 'd34620c9b4553320dbc8cdff7209536d16b19d33',
      sourceIds: [],
      input: '题目',
      expectation: {},
      rubric: '规则',
      author: 'admin',
      reviewedBy: 'admin',
      reviewedAt: '2026-12-31T15:00:00Z',
      reviewReason: null,
      createdAt: '2026-12-31T15:00:00Z',
      updatedAt: '2026-12-31T15:00:00Z',
    })
  }
  addApproved('C-0001@v1', 'C 组引用题一')
  addApproved('C-0002@v1', 'C 组引用题二')
  addApproved('I-0001@v1', 'I 组诊断题一')
  addApproved('I-0002@v1', 'I 组诊断题二')
  addApproved('W-0001@v1', 'W 组摘要题')
  const { pluginExports } = loadClientBundle(reactRuntime, { withDocument: false, fetchImpl: platform.fetchMock })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)
  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')
  let tree = reactRuntime.renderTree(bmMain.component)
  await flushPromises()
  tree = reactRuntime.renderTree(bmMain.component)

  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'suites')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)

  const filterInput = collectNodes(tree, (n) => n.props?.['data-testid'] === 'suite-case-filter')[0]
  assert.ok(filterInput, 'suite publish modal must provide a case filter input')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-suite-prefix'] === 'C').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-suite-prefix'] === 'I').length, 1)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-suite-prefix'] === 'W').length, 1)

  // Prefix quick-filter: only C cases remain visible.
  collectNodes(tree, (n) => n.props?.['data-suite-prefix'] === 'C')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-testid'] === 'suite-case-filter')[0].props.value, 'C')
  let modalText = collectText(tree)
  assert.match(modalText, /C-0001@v1/)
  assert.match(modalText, /C-0002@v1/)
  assert.doesNotMatch(modalText, /I-0001@v1/)
  assert.doesNotMatch(modalText, /W-0001@v1/)
  assert.match(modalText, /筛选后 2 条/)

  // Clear all, then select all filtered C cases and publish only them.
  collectNodes(tree, (n) => n.props?.['data-action'] === 'clear-all-cases')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-suite')[0].props.disabled, true)
  const selectFiltered = collectNodes(tree, (n) => n.props?.['data-action'] === 'select-filtered-cases')[0]
  assert.equal(selectFiltered.props.disabled, false)
  assert.match(collectText(selectFiltered), /全选筛选结果（2）/)
  selectFiltered.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已选 2 条/)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-suite')[0].props.onClick()
  await flushPromises()
  await flushPromises()
  const publishRequest = platform.requests.find((r) => r.method === 'POST' && /\/benchmark-suites\/[^/]+\/versions$/.test(r.url))
  assert.ok(publishRequest, 'suite publish must POST a version')
  assert.deepEqual(JSON.parse(Buffer.from(publishRequest.body).toString('utf8')).caseIds, ['C-0001@v1', 'C-0002@v1'])
})
