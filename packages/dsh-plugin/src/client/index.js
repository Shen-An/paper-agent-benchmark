import { PLUGIN_CSS } from './styles.js'
import { createBenchmarkConsole } from './benchmark-console.js'
import { createWorkspaceWorkbench } from './workspace-workbench.js'

export const PLUGIN_ID = '@paper-agent/dsh-benchmark-preview'
export const BENCHMARK_PANEL_ID = 'paper-benchmark-preview'
export const WORKSPACE_PANEL_ID = 'paper-workspace-workbench'
export const BENCHMARK_SIDEBAR_LABEL = 'Benchmark · 维护台'
export const WORKSPACE_SIDEBAR_LABEL = '论文工作空间'

const STYLE_ATTR = 'data-paper-agent-plugin-style'
const STYLE_REF_ATTR = 'data-paper-agent-ref-count'

const FALLBACK_EMPTY_SNAPSHOT = Object.freeze({
  items: Object.freeze([]),
  state: 'idle',
  phase: 'ready',
  error: null,
})

function mountStyles() {
  if (typeof document === 'undefined' || !document || !document.head) {
    return () => {}
  }
  let styleEl = typeof document.head.querySelector === 'function'
    ? document.head.querySelector(`style[${STYLE_ATTR}="${PLUGIN_ID}"]`)
    : null
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.setAttribute(STYLE_ATTR, PLUGIN_ID)
    styleEl.setAttribute(STYLE_REF_ATTR, '1')
    styleEl.textContent = PLUGIN_CSS
    document.head.appendChild(styleEl)
  } else {
    const currentCount = Number(
      typeof styleEl.getAttribute === 'function'
        ? styleEl.getAttribute(STYLE_REF_ATTR)
        : styleEl.attrs?.[STYLE_REF_ATTR] ?? 1,
    ) || 1
    styleEl.setAttribute(STYLE_REF_ATTR, String(currentCount + 1))
    styleEl.textContent = PLUGIN_CSS
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    const currentCount = Number(
      typeof styleEl.getAttribute === 'function'
        ? styleEl.getAttribute(STYLE_REF_ATTR)
        : styleEl.attrs?.[STYLE_REF_ATTR] ?? 1,
    ) || 1
    const nextCount = currentCount - 1
    if (nextCount > 0) {
      styleEl.setAttribute(STYLE_REF_ATTR, String(nextCount))
      return
    }
    if (styleEl.parentNode && typeof styleEl.parentNode.removeChild === 'function') {
      styleEl.parentNode.removeChild(styleEl)
    } else if (typeof styleEl.remove === 'function') {
      styleEl.remove()
    }
  }
}

function createWorkspaceSourceBridge(ctx) {
  let activeSource = null
  let upstreamUnsub = null
  const listeners = new Set()

  function notify() {
    for (const fn of listeners) fn()
  }

  function attach(nextSource) {
    if (activeSource === nextSource) return
    if (typeof upstreamUnsub === 'function') {
      upstreamUnsub()
      upstreamUnsub = null
    }
    activeSource = nextSource || null
    if (activeSource && typeof activeSource.subscribe === 'function') {
      upstreamUnsub = activeSource.subscribe(notify)
    }
    notify()
  }

  const initialService = typeof ctx.get === 'function' ? ctx.get('workspaces') : ctx.workspaces
  if (initialService && initialService.list) {
    attach(initialService.list)
  }

  let detachInject = null
  if (typeof ctx.inject === 'function') {
    const fork = ctx.inject(['workspaces'], (wsCtx) => {
      const service = typeof wsCtx.get === 'function' ? wsCtx.get('workspaces') : wsCtx.workspaces
      attach(service && service.list ? service.list : null)
      if (typeof wsCtx.effect === 'function') {
        wsCtx.effect(function* () {
          yield () => attach(null)
        })
      }
    })
    detachInject = () => {
      if (fork && typeof fork.dispose === 'function') fork.dispose()
      else if (typeof fork === 'function') fork()
    }
  }

  return {
    source: {
      getSnapshot() {
        if (activeSource && typeof activeSource.getSnapshot === 'function') {
          return activeSource.getSnapshot() || FALLBACK_EMPTY_SNAPSHOT
        }
        return FALLBACK_EMPTY_SNAPSHOT
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      refresh() {
        if (activeSource && typeof activeSource.refresh === 'function') {
          activeSource.refresh()
          return true
        }
        return false
      },
    },
    dispose() {
      if (typeof detachInject === 'function') detachInject()
      attach(null)
      listeners.clear()
    },
  }
}

export function createPlugin(React, options = {}) {
  const { createElement: h } = React
  const BenchmarkConsolePanel = createBenchmarkConsole(React, options)
  const WorkspaceWorkbenchPanel = createWorkspaceWorkbench(React)

  function BenchmarkIcon() {
    return h(
      'svg',
      {
        width: 16,
        height: 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2 }),
      h('line', { x1: 6, y1: 2.5, x2: 6, y2: 13.5 }),
      h('line', { x1: 8.5, y1: 6, x2: 11.5, y2: 6 }),
      h('line', { x1: 8.5, y1: 9.5, x2: 11.5, y2: 9.5 }),
    )
  }

  function WorkspaceIcon() {
    return h(
      'svg',
      {
        width: 16,
        height: 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z' }),
      h('path', { d: 'M9.5 2.5v3h3' }),
      h('line', { x1: 5.5, y1: 8.2, x2: 10.5, y2: 8.2 }),
      h('line', { x1: 5.5, y1: 10.8, x2: 9, y2: 10.8 }),
    )
  }

  return {
    inject: ['slots'],
    apply(ctx) {
      const wsBridge = createWorkspaceSourceBridge(ctx)
      const benchmarkStore = {}
      const workspaceStore = {}

      function BoundBenchmarkPanel() {
        return h(BenchmarkConsolePanel, { sessionStore: benchmarkStore })
      }

      function BoundWorkspacePanel() {
        return h(WorkspaceWorkbenchPanel, { workspaceSource: wsBridge.source, sessionStore: workspaceStore })
      }

      ctx.effect(function* () {
        yield () => wsBridge.dispose()
        yield mountStyles()
        yield ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: BENCHMARK_PANEL_ID,
        }, BoundBenchmarkPanel))
        yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: BENCHMARK_PANEL_ID,
          order: 50,
          label: () => BENCHMARK_SIDEBAR_LABEL,
        }, BenchmarkIcon))
        yield ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: WORKSPACE_PANEL_ID,
        }, BoundWorkspacePanel))
        yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: WORKSPACE_PANEL_ID,
          order: 51,
          label: () => WORKSPACE_SIDEBAR_LABEL,
        }, WorkspaceIcon))
      })
    },
  }
}
