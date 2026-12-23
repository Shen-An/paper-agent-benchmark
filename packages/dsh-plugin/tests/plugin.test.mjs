import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { DEFAULT_CONFIG, PLATFORM_PROXY_PREFIX, apply as applyHost, createPlatformProxyHandler, name as hostPluginName, resolvePluginConfig } from '../index.js'
import { buildClientBundleSource } from '../scripts/build-client.mjs'
import { INITIAL_RUNS, computeRunMetrics, canSetBaseline, formatSuitePurpose, toUpdateCasePayload } from '../src/client/benchmark-data.js'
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

function loadClientBundle(reactRuntime, { withDocument = true, testConcat = false, fetchImpl = null, factoryOptions = undefined } = {}) {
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
      const versionNo = 1
      const id = `${draft.suiteKey}-v${versionNo}`
      const published = {
        ...draft,
        benchmarkSuiteId: id,
        versionNo,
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
    return json(404, { status: 404, code: 'NOT_FOUND', detail: `unexpected ${method} ${path}` })
  }

  return { fetchMock, requests, cases, suites }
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
  relSelect.props.onChange({ target: { value: '0.4.1' } })
  tree = reactRuntime.renderTree(bmMain.component)
  // Re-render parent without unmounting modal
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(
    collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-rel')[0].props.value,
    '0.4.1',
    'Hoisted NewRunModal must preserve local form state across parent re-renders',
  )

  // Escape closes modal cleanly (P1 #5)
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run').length, 0)

  // Go to Runs tab, set filter to COMPLETED, then open New Run modal and submit -> resets filter & shows RUN-2413
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'runs')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const completedFilter = collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '已完成')[0]
  completedFilter.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)

  const openNewRunInRunsBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n).includes('发起评测运行'))[0]
  openNewRunInRunsBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const modelSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-nr-model')[0]
  assert.ok(modelSelect, 'New Run modal model deployment select must exist')
  assert.ok(modelSelect.props.children.length >= 3, 'model deployment select must expose demo options')
  assert.match(collectText(modelSelect), /Demo · Long Context · test-double-long-context · UNPINNED/)
  modelSelect.props.onChange({ target: { value: 'md-demo-reasoning' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(tree.props['data-active-tab'], 'runs')
  assert.match(collectText(tree), /RUN-2413/)
  assert.match(collectText(tree), /SV-2026\.12-03/)
  assert.match(collectText(tree), /Demo · Reasoning · local-stub-reasoning · stub-v2/)

  // Open RUN-2413 detail modal: baseline button must be disabled for QUEUED run, cancel & rerun work
  collectNodes(tree, (n) => n.props?.['data-run-open'] === 'RUN-2413')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /Demo · Reasoning · local-stub-reasoning · stub-v2/)
  const baselineBtnQueued = collectNodes(tree, (n) => n.props?.['data-modal-set-baseline'] === 'RUN-2413')[0]
  assert.equal(baselineBtnQueued.props.disabled, true, 'QUEUED run cannot be set as baseline')

  const cancelBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '取消运行')[0]
  cancelBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已取消评测运行 RUN-2413/)

  const rerunBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '按原配置复跑')[0]
  rerunBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /RUN-2414/)
  assert.match(collectText(tree), /Demo · Reasoning · local-stub-reasoning · stub-v2/)

  // Close modal via Escape, then open RUN-2411 (REVIEW_REQUIRED) and submit manual reviews for C-1033 & C-1034
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-run-open'] === 'RUN-2411')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  const reviewC1033 = collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'C-1033')[0]
  assert.equal(reviewC1033.props.disabled, false)
  reviewC1033.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  // After reviewing C-1033 as PASS, button is disabled (idempotent)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'C-1033')[0].props.disabled, true)
  collectNodes(tree, (n) => n.props?.['data-review-pass'] === 'C-1034')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /人工复核/)

  // Close RUN-2411 modal, open RUN-2409 (COMPLETED) -> set as baseline
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-run-open'] === 'RUN-2409')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  const baselineBtnCompleted = collectNodes(tree, (n) => n.props?.['data-modal-set-baseline'] === 'RUN-2409')[0]
  assert.equal(baselineBtnCompleted.props.disabled, false)
  baselineBtnCompleted.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已将 RUN-2409 设为 SV-2026\.12-03 \/ Demo · Standard · local-stub-standard · stub-v1 当前基线/)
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
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === 'C-1039').length, 0,
    'in-review case must not expose an edit action')
  const createdCase = platform.cases.get(createdId)
  createdCase.sourceIds = ['source-42']
  createdCase.expectation = { answer: '42' }
  collectNodes(tree, (n) => n.props?.['data-case-open'] === 'C-1039')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-case-reject'] === 'C-1039')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'CHANGES_REQUESTED')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit-modal'] === 'C-1039').length, 1,
    'changes-requested case detail must expose an edit action')
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  const editRowButton = collectNodes(tree, (n) => n.props?.['data-case-edit'] === 'C-1039')[0]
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
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === 'C-1039').length, 1,
    'edited case must still expose edit while it is a draft')
  // Resubmit the edited case, approve it, and verify the approved row is read-only.
  collectNodes(tree, (n) => n.props?.['data-case-open'] === 'C-1039')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.type === 'button' && collectText(n).trim() === '提交审核')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'IN_REVIEW')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit-modal'] === 'C-1039').length, 0,
    'in-review case must not expose an edit action in detail')
  collectNodes(tree, (n) => n.props?.['data-case-approve'] === 'C-1039')[0].props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(platform.cases.get(createdId).status, 'APPROVED')
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-approve'] === 'C-1039').length, 0,
    'approved case must not expose a second approve action')
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(collectNodes(tree, (n) => n.props?.['data-case-edit'] === 'C-1039').length, 0,
    'approved case must remain read-only')

  // Suites tab: publish new suite
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'suites')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const purposeSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-ns-purpose')[0]
  assert.ok(purposeSelect, 'suite purpose select must exist')
  assert.deepEqual(purposeSelect.props.children.map((option) => option.props.value), ['REGRESSION', 'TRAIN', 'VAL', 'TEST'])
  assert.deepEqual(purposeSelect.props.children.map((option) => collectText(option).trim()), ['回归评测（REGRESSION）', '训练集（TRAIN）', '验证集（VAL）', '测试集（TEST）'])
  assert.equal(purposeSelect.props.value, 'REGRESSION')
  const suiteNameInput = collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-ns-name')[0]
  suiteNameInput.props.onChange({ target: { value: '公式与定理复核集' } })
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

  // Report tab: same-model runs are directly comparable; different models are marked as model-only comparison.
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'report')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const baseSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-cmp-base')[0]
  baseSelect.props.onChange({ target: { value: 'RUN-2412' } })
  tree = reactRuntime.renderTree(bmMain.component)
  const candidateSelect = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-cmp-cand')[0]
  candidateSelect.props.onChange({ target: { value: 'RUN-2411' } })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /条件一致 · 可直接对照/)
  assert.match(collectText(tree), /Demo · Standard · local-stub-standard · stub-v1/)

  // Same-suite run on a different model snapshot must be marked as a model-only comparison.
  const candidateSelectAfterSameModel = collectNodes(tree, (n) => n.type === 'select' && n.props?.id === 'pa-cmp-cand')[0]
  candidateSelectAfterSameModel.props.onChange({ target: { value: 'RUN-2413' } })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /目标模型不同 · 仅作模型对照/)
  assert.match(collectText(tree), /Demo · Reasoning · local-stub-reasoning · stub-v2/)
  assert.match(collectText(tree), /Demo · Standard · local-stub-standard · stub-v1/)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'swap-compare')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /目标模型不同 · 仅作模型对照/)
  const regressedFilterBtn = collectNodes(tree, (n) => n.type === 'button' && collectText(n).includes('较基线回归失败'))[0]
  regressedFilterBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /清除筛选/)

  // RSI tab: convert FB-301, ignore FB-302, adopt RSI-109 (supersedes RSI-108), rollback RSI-109, start new RSI
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'rsi')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-fb-convert'] === 'FB-301')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已转用例/)

  const ignoreBtn = collectNodes(tree, (n) => typeof n.props?.['data-fb-ignore'] === 'string')[0]
  ignoreBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已忽略/)

  collectNodes(tree, (n) => n.props?.['data-rsi-adopt'] === 'RSI-109')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已采用候选版本 0\.4\.3-cand2/)
  assert.match(collectText(tree), /已被替代/)

  const rollbackBtn = collectNodes(tree, (n) => n.props?.['data-rsi-rollback'] === 'RSI-109')[0]
  rollbackBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /已回退/)

  const startRsiBtn = collectNodes(tree, (n) => n.props?.['data-action'] === 'start-rsi')[0]
  startRsiBtn.props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /RSI-110/)

  // Unmount & remount Benchmark panel (simulating sidebar switch) -> sessionStore preserves state!
  reactRuntime.unmountTree()
  tree = reactRuntime.renderTree(bmMain.component)
  await new Promise((resolve) => setTimeout(resolve, 0))
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(tree.props['data-active-tab'], 'rsi', 'active tab must persist across sidebar panel switch')
  assert.match(collectText(tree), /RSI-110/, 'session state must persist across sidebar panel switch')
  assert.equal(platform.cases.get('C-1039@v1').status, 'APPROVED', 'approved case must remain persisted in the platform mock')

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

  const blocked = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/unknown`), blocked, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(blocked.status, 404)

  const tooLarge = makeRes()
  await handler(makeReq(`${PLATFORM_PROXY_PREFIX}/benchmark-cases`, 'POST', 'x'.repeat(1024 * 1024 + 1)), tooLarge, { get: () => ({ requestRejection: () => undefined }) })
  assert.equal(tooLarge.status, 413)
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
