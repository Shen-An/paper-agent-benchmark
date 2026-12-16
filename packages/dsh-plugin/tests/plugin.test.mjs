import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { DEFAULT_CONFIG, apply as applyHost, name as hostPluginName, resolvePluginConfig } from '../index.js'
import { buildClientBundleSource } from '../scripts/build-client.mjs'
import { INITIAL_RUNS, computeRunMetrics, canSetBaseline } from '../src/client/benchmark-data.js'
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

function loadClientBundle(reactRuntime, { withDocument = true, testConcat = false } = {}) {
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
  })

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
    get(serviceName) {
      if (serviceName === 'workspaces' && hasWorkspacesService) return workspacesService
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

test('Benchmark Console panel supports all 6 tabs, modals surviving re-render & Escape, run/review/case/suite/report/RSI workflows, and session persistence', () => {
  const reactRuntime = createMockReact()
  const { pluginExports, winEvents } = loadClientBundle(reactRuntime, { withDocument: false })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx)

  const bmMain = instance.registrations.find((r) => r.slotName === 'main' && r.options.key === 'paper-benchmark-preview')

  // Initial overview render
  let tree = reactRuntime.renderTree(bmMain.component)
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
  modelSelect.props.onChange({ target: { value: 'md-demo-reasoning' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-run')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.equal(tree.props['data-active-tab'], 'runs')
  assert.match(collectText(tree), /RUN-2413/)
  assert.match(collectText(tree), /Demo · Reasoning · stub-v2/)

  // Open RUN-2413 detail modal: baseline button must be disabled for QUEUED run, cancel & rerun work
  collectNodes(tree, (n) => n.props?.['data-run-open'] === 'RUN-2413')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /Demo · Reasoning · stub-v2/)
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
  assert.match(collectText(tree), /Demo · Reasoning · stub-v2/)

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
  assert.match(collectText(tree), /已将 RUN-2409 设为 SV-2026\.12-03 \/ Demo · Standard · stub-v1 当前基线/)
  winEvents.dispatch('keydown', { key: 'Escape' })
  tree = reactRuntime.renderTree(bmMain.component)

  // Cases tab: approve C-1035 and create a new case
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'cases')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-case-open'] === 'C-1035')[0].props.onClick({ stopPropagation() {} })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-case-approve'] === 'C-1035')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /用例 C-1035 状态已更新为 已通过/)

  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-case')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const titleInput = collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-nc-title')[0]
  titleInput.props.onChange({ target: { value: '核对定理 3.2 边界假设' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-case')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /核对定理 3\.2 边界假设/)

  // Suites tab: publish new suite
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'suites')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'open-new-suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  const suiteNameInput = collectNodes(tree, (n) => n.type === 'input' && n.props?.id === 'pa-ns-name')[0]
  suiteNameInput.props.onChange({ target: { value: '公式与定理复核集' } })
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'confirm-new-suite')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  assert.match(collectText(tree), /公式与定理复核集/)

  // Report tab: swap A/B and filter REGRESSED
  collectNodes(tree, (n) => n.props?.['data-benchmark-tab'] === 'report')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
  collectNodes(tree, (n) => n.props?.['data-action'] === 'swap-compare')[0].props.onClick()
  tree = reactRuntime.renderTree(bmMain.component)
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
  assert.equal(tree.props['data-active-tab'], 'rsi', 'active tab must persist across sidebar panel switch')
  assert.match(collectText(tree), /RSI-110/, 'session fake data mutations must persist across sidebar panel switch')

  reactRuntime.unmountTree()
  instance.disposeAll()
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
