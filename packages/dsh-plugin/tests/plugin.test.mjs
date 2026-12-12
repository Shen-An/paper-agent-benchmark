import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { DEFAULT_CONFIG, apply as applyHost, name as hostPluginName, resolvePluginConfig } from '../index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG_DIR = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(PKG_DIR, '..', '..')
const CLIENT_ENTRY = path.join(PKG_DIR, 'src', 'client', 'index.js')
const PKG_JSON_PATH = path.join(PKG_DIR, 'package.json')
const BUNDLE_PATCH_PATH = path.join(PKG_DIR, 'cordis.patch.yml')
const WEB_PATCH_PATH = path.join(REPO_ROOT, 'profiles', 'web', 'cordis.patch.yml')

function stripYamlComments(content) {
  return content
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n')
}

function createMockReact() {
  let stateSlots = []
  let refSlots = []
  let stateCursor = 0
  let refCursor = 0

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
    const slotIndex = stateCursor++
    if (!(slotIndex in stateSlots)) {
      stateSlots[slotIndex] = typeof initialValue === 'function' ? initialValue() : initialValue
    }
    const setState = (next) => {
      stateSlots[slotIndex] = typeof next === 'function' ? next(stateSlots[slotIndex]) : next
    }
    return [stateSlots[slotIndex], setState]
  }

  function useRef(initialValue) {
    const slotIndex = refCursor++
    if (!(slotIndex in refSlots)) {
      refSlots[slotIndex] = { current: initialValue }
    }
    return refSlots[slotIndex]
  }

  function renderTree(Component) {
    stateCursor = 0
    refCursor = 0
    const expand = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') {
        return node
      }
      if (typeof node.type === 'function') {
        return expand(node.type(node.props || {}))
      }
      return {
        ...node,
        props: {
          ...(node.props || {}),
          children: (node.props?.children || []).map(expand),
        },
      }
    }
    return expand(createElement(Component, null))
  }

  return { createElement, useState, useRef, renderTree }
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

function loadClientModule(reactRuntime, { withDocument = true, testConcat = false } = {}) {
  const source = readFileSync(CLIENT_ENTRY, 'utf8')
  const registeredModules = []
  const styleNodes = []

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

  // Must parse and run safely as a classic concatenated browser script (no ESM import/export).
  vm.runInNewContext(scriptBody, sandbox, { filename: CLIENT_ENTRY })
  assert.equal(registeredModules.length, 1, 'client entry must register exactly one DSH module')

  const leakedGlobals = Object.keys(sandbox).filter((k) => !initialGlobals.has(k))
  assert.deepEqual(leakedGlobals, [], 'client script must not leak top-level globals')

  const descriptor = registeredModules[0]
  const pluginExports = descriptor.factory((id) => {
    if (id === 'react') return reactRuntime
    throw new Error(`Unexpected external require: ${id}`)
  })

  return { descriptor, pluginExports, styleNodes }
}

function createFakeCtx() {
  const registrations = []
  const disposers = []
  const ctx = {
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
    disposeAll() {
      for (const dispose of [...disposers].reverse()) dispose()
    },
  }
}

test('package.json manifest and npm pack dry-run satisfy R01 package contract', () => {
  const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8'))
  assert.equal(pkg.name, '@paper-agent/dsh-benchmark-preview')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './src/client/index.js')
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
  assert.ok(packedFiles.has('package.json'), 'package.json must be packed')
  assert.ok(packedFiles.has('cordis.patch.yml'), 'cordis.patch.yml must be packed')
  assert.ok(packedFiles.has('index.js'), 'index.js must be packed')
  assert.ok(packedFiles.has('src/client/index.js'), 'src/client/index.js must be packed')
  assert.ok(!packedFiles.has('tests/plugin.test.mjs'), 'test files should stay out of packed artifact')
})

test('bundle cordis.patch.yml and project profiles/web/cordis.patch.yml align on id and complete config keys', () => {
  const bundlePatch = stripYamlComments(readFileSync(BUNDLE_PATCH_PATH, 'utf8'))
  const webPatch = stripYamlComments(readFileSync(WEB_PATCH_PATH, 'utf8'))

  assert.match(bundlePatch, /- insert:/)
  assert.match(bundlePatch, /id:\s*paper-benchmark-preview/)
  assert.match(bundlePatch, /name:\s*['"]@paper-agent\/dsh-benchmark-preview['"]/)
  assert.match(bundlePatch, /profile:\s*shared/)
  assert.match(bundlePatch, /defaultView:\s*benchmark/)

  assert.doesNotMatch(webPatch, /- insert:/, 'project Web override must patch existing row by id, not re-insert')
  assert.match(webPatch, /- id:\s*paper-benchmark-preview/)
  assert.match(webPatch, /profile:\s*web/)
  assert.match(webPatch, /defaultView:\s*benchmark/)

  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const keyPattern = new RegExp(`\\b${key}:\\s*\\S+`)
    assert.match(bundlePatch, keyPattern, `bundle cordis.patch.yml must define config key "${key}"`)
    assert.match(webPatch, keyPattern, `profiles/web/cordis.patch.yml must restate full config key "${key}"`)
  }
})

test('host index.js resolves defaults and profiles/web overrides safely and returns void from apply', () => {
  assert.equal(hostPluginName, 'paper-benchmark-preview')
  assert.deepEqual(resolvePluginConfig(undefined), DEFAULT_CONFIG)
  assert.deepEqual(resolvePluginConfig(null), DEFAULT_CONFIG)
  assert.deepEqual(resolvePluginConfig({ profile: '   ', defaultView: 'workspace' }), {
    profile: 'shared',
    defaultView: 'workspace',
  })
  assert.deepEqual(resolvePluginConfig({ profile: 'web', defaultView: 'benchmark' }), {
    profile: 'web',
    defaultView: 'benchmark',
  })
  assert.deepEqual(resolvePluginConfig({ profile: 'web', defaultView: 'invalid-view' }), {
    profile: 'web',
    defaultView: 'benchmark',
  })

  // Must not throw when ctx is absent or lacks logger, and must return undefined (Cordis void contract).
  assert.equal(applyHost(null), undefined)
  assert.equal(applyHost({}), undefined)

  const logs = []
  const fakeCtx = {
    logger(scope) {
      return { debug: (...args) => logs.push([scope, ...args]) }
    },
  }
  assert.equal(applyHost(fakeCtx, { profile: 'web', defaultView: 'benchmark' }), undefined)
  assert.equal(logs.length, 1)
  assert.equal(logs[0][0], 'paper-benchmark-preview')
})

test('browser plugin satisfies classic-script concatenation, R01 slots, R02 view switching, ARIA, DSH tokens, and HMR disposal', () => {
  const reactRuntime = createMockReact()
  const { descriptor, pluginExports, styleNodes } = loadClientModule(reactRuntime, {
    withDocument: true,
    testConcat: true,
  })

  assert.equal(descriptor.id, '@paper-agent/dsh-benchmark-preview')
  assert.deepEqual(Array.from(pluginExports.inject), ['slots'])

  const instanceA = createFakeCtx()
  pluginExports.apply(instanceA.ctx)

  // Verify scoped CSS uses only verified DSH tokens and contains zero hardcoded colors.
  assert.equal(styleNodes.length, 1, 'should mount one scoped <style> node')
  const cssText = styleNodes[0].textContent
  assert.match(cssText, /--dsw-alias-bg-base/)
  assert.match(cssText, /--dsw-alias-label-primary/)
  assert.match(cssText, /--dsw-alias-border-l2/)
  assert.match(cssText, /--dsw-alias-card-fill/)
  assert.match(cssText, /--ds-font-family-code/)
  assert.doesNotMatch(cssText, /#[0-9a-fA-F]{3,8}\b/, 'CSS must not hardcode hex colors')
  assert.doesNotMatch(cssText, /\brgba?\s*\(/, 'CSS must not hardcode rgb/rgba colors')
  assert.doesNotMatch(cssText, /\bhsla?\s*\(/, 'CSS must not hardcode hsl/hsla colors')

  // Verify overlapping HMR re-mount keeps <style> alive until all instances dispose.
  const instanceB = createFakeCtx()
  pluginExports.apply(instanceB.ctx)
  assert.equal(styleNodes.length, 1, 'overlapping mount must reuse single style node')
  assert.equal(styleNodes[0].getAttribute('data-paper-agent-ref-count'), '2')
  instanceA.disposeAll()
  assert.equal(styleNodes.length, 1, 'disposing old instance must not strip active instance styles')
  assert.equal(styleNodes[0].getAttribute('data-paper-agent-ref-count'), '1')

  // Verify R01 sidebar.panellist.id === main.key === 'paper-benchmark-preview'.
  const mainEntry = instanceB.registrations.find((r) => r.slotName === 'main')
  const sidebarEntry = instanceB.registrations.find((r) => r.slotName === 'sidebar.panellist')
  assert.ok(mainEntry, 'main slot must be registered')
  assert.ok(sidebarEntry, 'sidebar.panellist slot must be registered')
  assert.equal(mainEntry.options.key, 'paper-benchmark-preview')
  assert.equal(sidebarEntry.options.id, 'paper-benchmark-preview')
  assert.equal(typeof sidebarEntry.options.label, 'function')
  assert.ok(sidebarEntry.options.label().length > 0)

  // Sidebar icon renders cleanly.
  const iconTree = reactRuntime.renderTree(sidebarEntry.component)
  assert.equal(iconTree.type, 'svg')

  // Initial AppShell render shows R01 PreviewBenchmark (FR-002) with accessible tablist.
  const initialTree = reactRuntime.renderTree(mainEntry.component)
  assert.equal(initialTree.props['data-active-view'], 'benchmark')
  const tablist = collectNodes(initialTree, (n) => n.props?.role === 'tablist')[0]
  assert.ok(tablist, 'tablist role must exist')
  const tabs = collectNodes(initialTree, (n) => n.props?.role === 'tab')
  assert.equal(tabs.length, 2)
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[0].props.tabIndex, 0)
  assert.equal(tabs[1].props['aria-selected'], false)
  assert.equal(tabs[1].props.tabIndex, -1)
  const tabpanel = collectNodes(initialTree, (n) => n.props?.role === 'tabpanel')[0]
  assert.equal(tabpanel.props['aria-labelledby'], 'paper-tab-benchmark')
  assert.match(collectText(initialTree), /Benchmark 后台/)
  assert.match(collectText(initialTree), /静态评测运行样例/)
  assert.ok(collectNodes(initialTree, (n) => n.props?.['data-testid'] === 'benchmark-evaluation-area').length === 1)

  // R02: Keyboard ArrowRight switches from benchmark to workspace.
  let prevented = false
  tabs[0].props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented = true } })
  assert.equal(prevented, true)

  const workspaceTree = reactRuntime.renderTree(mainEntry.component)
  assert.equal(workspaceTree.props['data-active-view'], 'workspace')
  const wsPanel = collectNodes(workspaceTree, (n) => n.props?.role === 'tabpanel')[0]
  assert.equal(wsPanel.props['aria-labelledby'], 'paper-tab-workspace')
  assert.match(collectText(workspaceTree), /论文 Agent 工作空间/)
  assert.match(collectText(workspaceTree), /论文问答预览区域/)
  assert.ok(collectNodes(workspaceTree, (n) => n.props?.['data-testid'] === 'workspace-qa-area').length === 1)
  assert.equal(
    collectNodes(workspaceTree, (n) => n.type === 'div' && 'aria-disabled' in (n.props || {})).length,
    0,
    'generic <div> must not carry aria-disabled',
  )

  // R02 data-model: Re-selecting active view keeps current content unchanged.
  const workspaceBtnAgain = collectNodes(workspaceTree, (n) => n.props?.['data-view-trigger'] === 'workspace')[0]
  workspaceBtnAgain.props.onClick()
  const stillWorkspaceTree = reactRuntime.renderTree(mainEntry.component)
  assert.equal(stillWorkspaceTree.props['data-active-view'], 'workspace')

  // R02: Clicking benchmark tab switches back to PreviewBenchmark (SC-001).
  const benchmarkBtn = collectNodes(stillWorkspaceTree, (n) => n.props?.['data-view-trigger'] === 'benchmark')[0]
  benchmarkBtn.props.onClick()
  const backToBenchmarkTree = reactRuntime.renderTree(mainEntry.component)
  assert.equal(backToBenchmarkTree.props['data-active-view'], 'benchmark')
  assert.ok(collectNodes(backToBenchmarkTree, (n) => n.props?.['data-testid'] === 'benchmark-evaluation-area').length === 1)

  // Disposing final instance cleans up mounted style node and slot registrations.
  instanceB.disposeAll()
  assert.equal(styleNodes.length, 0, 'style node must be removed when ref count reaches 0')
  assert.equal(mainEntry.disposed, true)
  assert.equal(sidebarEntry.disposed, true)
})

test('browser plugin tolerates headless environment without document', () => {
  const reactRuntime = createMockReact()
  const { pluginExports } = loadClientModule(reactRuntime, { withDocument: false })
  const instance = createFakeCtx()
  pluginExports.apply(instance.ctx, { defaultView: 'workspace' })
  const mainEntry = instance.registrations.find((r) => r.slotName === 'main')
  const tree = reactRuntime.renderTree(mainEntry.component)
  assert.equal(tree.props['data-active-view'], 'workspace')
  instance.disposeAll()
})
