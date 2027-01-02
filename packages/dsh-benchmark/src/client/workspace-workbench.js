import { FALLBACK_WORKSPACES, resolveWorkspaceSample } from './workspace-samples.js'

const EMPTY_HOST_SNAPSHOT = Object.freeze({
  items: Object.freeze([]),
  state: 'idle',
  phase: 'ready',
  error: null,
})

function noopSubscribe() {
  return () => {}
}

function getEmptySnapshot() {
  return EMPTY_HOST_SNAPSHOT
}

export function createWorkspaceWorkbench(React) {
  const { createElement: h, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

  function usePersistedState(store, key, init) {
    const [val, setVal] = useState(() => (key in store ? store[key] : (typeof init === 'function' ? init() : init)))
    useEffect(() => {
      store[key] = val
    }, [store, key, val])
    return [val, setVal]
  }

  function renderHighlightedLatex(line) {
    if (!line) return ' '
    const parts = []
    const tokenRe = /(\\[a-zA-Z]+|\$[^$]+\$)/g
    let lastIndex = 0
    let match = tokenRe.exec(line)
    let keyIdx = 0
    while (match !== null) {
      if (match.index > lastIndex) {
        parts.push(line.slice(lastIndex, match.index))
      }
      const token = match[0]
      const cls = token.startsWith('\\') ? 'pa-tok-cmd' : 'pa-tok-math'
      parts.push(h('span', { key: `tok-${keyIdx++}`, className: cls }, token))
      lastIndex = match.index + token.length
      match = tokenRe.exec(line)
    }
    if (lastIndex < line.length) {
      parts.push(line.slice(lastIndex))
    }
    return parts
  }

  function FileTree({ entries, currentFile, onSelectFile }) {
    const [expandedDirs, setExpandedDirs] = useState(() => ({}))
    const isDirExpanded = (dirPath) => expandedDirs[dirPath] !== false

    const visibleEntries = entries.filter((entry) => {
      if (entry.depth === 0) return true
      const parentDir = entry.parent || 'sections'
      return isDirExpanded(parentDir)
    })

    return h(
      'aside',
      { className: 'pa-tree', 'aria-label': '论文工作区文件树' },
      h('div', { className: 'pa-tree-head' }, '资源管理器'),
      visibleEntries.map((entry) => {
        if (entry.kind === 'dir') {
          const open = isDirExpanded(entry.path)
          return h(
            'button',
            {
              key: entry.path,
              type: 'button',
              className: 'pa-tree-item pa-tree-dir',
              'data-tree-dir': entry.path,
              'aria-expanded': open,
              onClick: () => setExpandedDirs((prev) => ({ ...prev, [entry.path]: !open })),
            },
            h('span', { className: 'pa-tree-name' }, `${open ? '▾' : '▸'} ${entry.name}`),
          )
        }
        const isCurrent = entry.path === currentFile
        return h(
          'button',
          {
            key: entry.path,
            type: 'button',
            className: 'pa-tree-item',
            'data-tree-file': entry.path,
            'aria-current': isCurrent ? 'true' : undefined,
            style: entry.depth > 0 ? { paddingLeft: '20px' } : undefined,
            title: entry.path,
            onClick: () => onSelectFile(entry.path),
          },
          h('span', { className: 'pa-tree-name' }, `· ${entry.name}`),
          isCurrent ? h('span', { className: 'pa-card-meta' }, '当前') : null,
        )
      }),
    )
  }

  function LatexSource({
    lines,
    showLineNumbers,
    wrapLines,
    locatedLine,
    lineRefs,
    onLineClick,
  }) {
    return h(
      'div',
      {
        className: 'pa-latex-scroll pa-mono',
        'data-testid': 'workspace-latex-source',
        'aria-label': 'LaTeX 源码只读预览',
      },
      lines.map((line, index) => {
        const lineNo = index + 1
        const isLocated = locatedLine === lineNo
        return h(
          'div',
          {
            key: `L${lineNo}`,
            ref: (el) => {
              lineRefs.current[lineNo] = el
            },
            tabIndex: 0,
            role: 'button',
            'aria-label': `第 ${lineNo} 行源码，按回车反查关联回答`,
            className: isLocated ? 'pa-latex-line pa-latex-line-active' : 'pa-latex-line',
            'data-latex-line': lineNo,
            onClick: () => onLineClick(lineNo),
            onKeyDown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                if (typeof e.preventDefault === 'function') e.preventDefault()
                onLineClick(lineNo)
              }
            },
          },
          showLineNumbers ? h('span', { className: 'pa-ln' }, String(lineNo)) : null,
          h(
            'span',
            { className: wrapLines ? 'pa-code-text pa-code-wrap' : 'pa-code-text' },
            renderHighlightedLatex(line),
          ),
          isLocated ? h('span', { className: 'pa-line-hint' }, '↩ 定位到回答') : null,
        )
      }),
    )
  }

  function RenderedPreview({
    doc,
    zoomMode,
    locatedSection,
    sectionRefs,
    onSectionClick,
    onExplainCompile,
  }) {
    return h(
      'div',
      { className: 'pa-wb-pane', 'data-testid': 'workspace-render-preview' },
      h(
        'div',
        { className: 'pa-wb-pane-head' },
        h(
          'div',
          { className: 'pa-wb-pane-title' },
          h('span', null, '渲染结果'),
          h('span', { className: 'pa-card-meta pa-mono' }, 'xelatex · 占位'),
        ),
        zoomMode.controls,
      ),
      h(
        'div',
        { className: 'pa-render-banner', role: 'status' },
        h('span', null, '• 静态排版占位 · 未经 LaTeX 编译（阶段 1 不引入 TeX 引擎）'),
        h('button', {
          type: 'button',
          className: 'pa-btn pa-btn-sm pa-btn-ghost',
          onClick: onExplainCompile,
        }, '如何启用编译'),
      ),
      h(
        'div',
        { className: 'pa-render-scroll' },
        h(
          'article',
          {
            className: zoomMode.value === '80' ? 'pa-paper-sheet pa-paper-sheet-80' : 'pa-paper-sheet',
            'aria-label': '论文静态排版预览',
          },
          h('h2', { className: 'pa-paper-title' }, doc.title),
          h(
            'div',
            { className: 'pa-paper-meta' },
            h('span', null, doc.author),
            h('span', null, doc.date),
          ),
          doc.sections.map((sec) => {
            const isLocated = locatedSection === sec.id
            return h(
              'section',
              {
                key: sec.id,
                ref: (el) => {
                  sectionRefs.current[sec.id] = el
                },
                tabIndex: 0,
                role: 'button',
                'aria-label': `定位段落 ${sec.heading} 关联回答`,
                className: isLocated ? 'pa-paper-sec pa-paper-sec-active' : 'pa-paper-sec',
                'data-render-section': sec.id,
                onClick: () => onSectionClick(sec.id),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    if (typeof e.preventDefault === 'function') e.preventDefault()
                    onSectionClick(sec.id)
                  }
                },
              },
              h('h3', null, sec.heading),
              (sec.paragraphs || []).map((p, idx) => h('p', { key: `${sec.id}-p-${idx}` }, p)),
              sec.bullets && sec.bullets.length > 0
                ? h('ul', null, sec.bullets.map((b, idx) => h('li', { key: `${sec.id}-b-${idx}` }, b)))
                : null,
            )
          }),
          h('div', { className: 'pa-paper-foot' }, '— 占位渲染，非编译产物 —'),
        ),
      ),
    )
  }

  return function WorkspaceWorkbenchPanel({ workspaceSource, sessionStore }) {
    const fallbackStoreRef = useRef({})
    const store = sessionStore || fallbackStoreRef.current

    const storeBinding = useMemo(() => {
      if (workspaceSource && typeof workspaceSource.subscribe === 'function' && typeof workspaceSource.getSnapshot === 'function') {
        return {
          subscribe: (listener) => workspaceSource.subscribe(listener),
          getSnapshot: () => workspaceSource.getSnapshot() || EMPTY_HOST_SNAPSHOT,
        }
      }
      return { subscribe: noopSubscribe, getSnapshot: getEmptySnapshot }
    }, [workspaceSource])

    const hostSnapshot = useSyncExternalStore(
      storeBinding.subscribe,
      storeBinding.getSnapshot,
      storeBinding.getSnapshot,
    )

    const hostItems = Array.isArray(hostSnapshot?.items) ? hostSnapshot.items : EMPTY_HOST_SNAPSHOT.items
    const hostState = hostSnapshot?.state || 'idle'
    const hostPhase = hostSnapshot?.phase || 'ready'
    const isHostLoading = (hostState === 'loading' || hostPhase === 'pending') && hostItems.length === 0
    const isHostError = hostState === 'error'
    const usingHostList = !isHostError && hostItems.length > 0

    const [selectedWorkspaceId, setSelectedWorkspaceId] = usePersistedState(store, 'selectedWorkspaceId', null)
    const [wsMenuOpen, setWsMenuOpen] = useState(false)
    const [showLineNumbers, setShowLineNumbers] = usePersistedState(store, 'showLineNumbers', true)
    const [wrapLines, setWrapLines] = usePersistedState(store, 'wrapLines', false)
    const [zoom, setZoom] = usePersistedState(store, 'zoom', 'fit')
    const [currentFile, setCurrentFile] = usePersistedState(store, 'currentFile', null)
    const [locationState, setLocationState] = usePersistedState(store, 'locationState', null)
    const [chatLayout, setChatLayout] = usePersistedState(store, 'chatLayout', 'split')
    const [chatHeight, setChatHeight] = usePersistedState(store, 'chatHeight', 295)
    const [toast, setToast] = useState('')

    const lineRefs = useRef({})
    const sectionRefs = useRef({})
    const messageRefs = useRef({})
    const dragCleanupRef = useRef(null)
    const wsMenuContainerRef = useRef(null)

    const availableWorkspaces = useMemo(
      () => (usingHostList ? hostItems : FALLBACK_WORKSPACES),
      [usingHostList, hostItems],
    )

    const activeWorkspace = useMemo(() => {
      if (selectedWorkspaceId) {
        const found = availableWorkspaces.find((w) => w.workspaceId === selectedWorkspaceId)
        if (found) return found
      }
      return availableWorkspaces[0] || FALLBACK_WORKSPACES[0]
    }, [availableWorkspaces, selectedWorkspaceId])

    const activeWorkspaceIndex = Math.max(
      0,
      availableWorkspaces.findIndex((w) => w.workspaceId === activeWorkspace.workspaceId),
    )

    const sample = useMemo(
      () => resolveWorkspaceSample(activeWorkspace.workspaceId, activeWorkspaceIndex, availableWorkspaces),
      [activeWorkspace.workspaceId, activeWorkspaceIndex, availableWorkspaces],
    )

    const resolvedCurrentFile = currentFile && sample.fileTree.some((f) => f.path === currentFile)
      ? currentFile
      : sample.defaultFile

    const effectiveLocationState = locationState && locationState.sampleKey === sample.sampleKey
      ? locationState
      : null

    const canSwitchWorkspace = usingHostList
      ? hostItems.length > 1
      : availableWorkspaces.length > 1

    const isWsMenuVisible = wsMenuOpen && canSwitchWorkspace

    useEffect(() => {
      if (!toast || typeof setTimeout !== 'function') return undefined
      const timer = setTimeout(() => setToast(''), 3200)
      return () => clearTimeout(timer)
    }, [toast])

    // Clean up any active resizer window listeners on unmount.
    useEffect(() => () => {
      if (typeof dragCleanupRef.current === 'function') {
        dragCleanupRef.current()
        dragCleanupRef.current = null
      }
    }, [])

    // Dismiss workspace listbox on Escape or outside pointerdown.
    useEffect(() => {
      if (!isWsMenuVisible || typeof window === 'undefined') return undefined
      const onKeyDown = (e) => {
        if (e.key === 'Escape') setWsMenuOpen(false)
      }
      const onPointerDown = (e) => {
        const container = wsMenuContainerRef.current
        if (container && typeof container.contains === 'function' && !container.contains(e.target)) {
          setWsMenuOpen(false)
        }
      }
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('pointerdown', onPointerDown)
      return () => {
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('pointerdown', onPointerDown)
      }
    }, [isWsMenuVisible])

    // Post-commit scroll after locationState updates (and after collapsed/maximized clears).
    useEffect(() => {
      if (!effectiveLocationState) return
      if (effectiveLocationState.target === 'doc') {
        const lineEl = lineRefs.current[effectiveLocationState.line]
        if (lineEl && typeof lineEl.scrollIntoView === 'function') {
          lineEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
        const secEl = sectionRefs.current[effectiveLocationState.section]
        if (secEl && typeof secEl.scrollIntoView === 'function') {
          secEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      } else if (effectiveLocationState.target === 'chat') {
        const msgEl = messageRefs.current[effectiveLocationState.messageId]
        if (msgEl && typeof msgEl.scrollIntoView === 'function') {
          msgEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      }
    }, [effectiveLocationState, chatLayout])

    function selectWorkspace(nextId) {
      setWsMenuOpen(false)
      if (nextId === activeWorkspace.workspaceId) return
      setSelectedWorkspaceId(nextId)
      setCurrentFile(null)
      setLocationState(null)
    }

    function locateFromMessage(message, loc) {
      if (loc.file && sample.fileTree.some((f) => f.path === loc.file)) {
        setCurrentFile(loc.file)
      }
      if (chatLayout !== 'split') {
        setChatLayout('split')
      }
      setLocationState({
        sampleKey: sample.sampleKey,
        file: loc.file,
        line: loc.line,
        section: loc.section,
        messageId: message.id,
        target: 'doc',
        nonce: Date.now(),
      })
    }

    function locateBackFromLine(lineNo) {
      const targetMsg = sample.messages.find((m) => (m.locs || []).some((l) => l.line === lineNo))
      if (!targetMsg) {
        const sec = sample.renderedDoc.sections.find((s) => (s.lines || []).includes(lineNo))
        const bySec = sec ? sample.messages.find((m) => (m.locs || []).some((l) => l.section === sec.id)) : null
        if (!bySec) {
          setToast(`第 ${lineNo} 行暂无关联回答`)
          return
        }
        const loc = bySec.locs.find((l) => l.section === sec.id) || bySec.locs[0]
        setLocationState({
          sampleKey: sample.sampleKey,
          file: loc.file,
          line: lineNo,
          section: sec.id,
          messageId: bySec.id,
          target: 'chat',
          nonce: Date.now(),
        })
        return
      }
      const loc = targetMsg.locs.find((l) => l.line === lineNo) || targetMsg.locs[0]
      setLocationState({
        sampleKey: sample.sampleKey,
        file: loc.file,
        line: loc.line,
        section: loc.section,
        messageId: targetMsg.id,
        target: 'chat',
        nonce: Date.now(),
      })
    }

    function locateBackFromSection(sectionId) {
      const targetMsg = sample.messages.find((m) => (m.locs || []).some((l) => l.section === sectionId))
      if (!targetMsg) {
        setToast('该段落暂无关联回答')
        return
      }
      const loc = targetMsg.locs.find((l) => l.section === sectionId) || targetMsg.locs[0]
      setLocationState({
        sampleKey: sample.sampleKey,
        file: loc.file,
        line: loc.line,
        section: loc.section,
        messageId: targetMsg.id,
        target: 'chat',
        nonce: Date.now(),
      })
    }

    function handleResizerPointerDown(e) {
      if (typeof window === 'undefined' || chatLayout !== 'split') return
      if (typeof e.preventDefault === 'function') e.preventDefault()
      if (typeof dragCleanupRef.current === 'function') {
        dragCleanupRef.current()
        dragCleanupRef.current = null
      }
      const startY = e.clientY
      const startHeight = chatHeight
      const onMove = (ev) => {
        const delta = startY - ev.clientY
        const next = Math.max(160, Math.min(520, startHeight + delta))
        setChatHeight(next)
      }
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', cleanup)
        window.removeEventListener('pointercancel', cleanup)
        window.removeEventListener('blur', cleanup)
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null
        }
      }
      dragCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', cleanup)
      window.addEventListener('pointercancel', cleanup)
      window.addEventListener('blur', cleanup)
    }

    function handleResizerKeyDown(e) {
      if (chatLayout !== 'split') return
      if (e.key === 'ArrowUp') {
        if (typeof e.preventDefault === 'function') e.preventDefault()
        setChatHeight((hVal) => Math.min(520, hVal + 24))
      } else if (e.key === 'ArrowDown') {
        if (typeof e.preventDefault === 'function') e.preventDefault()
        setChatHeight((hVal) => Math.max(160, hVal - 24))
      }
    }

    function handleHostRetry() {
      const triggered = workspaceSource && typeof workspaceSource.refresh === 'function'
        ? workspaceSource.refresh()
        : false
      const latest = storeBinding.getSnapshot()
      if (latest && latest.state === 'error') {
        setToast(triggered ? '已请求宿主重连工作区列表，当前仍为错误态，已回退默认样例。' : '宿主工作区流自动重连中，当前仍为错误态，已回退默认样例。')
      } else {
        setToast('已同步最新宿主工作区列表。')
      }
    }

    const hostStatusBadge = isHostLoading
      ? h('span', { className: 'pa-badge pa-badge-neutral', 'data-ws-status': 'loading' }, '工作区列表加载中 · 显示默认样例')
      : isHostError
        ? h(
            'span',
            { className: 'pa-scope-group', 'data-ws-status': 'error' },
            h('span', { className: 'pa-badge pa-badge-error' }, '宿主工作区列表加载失败 · 已回退默认样例'),
            h('button', {
              type: 'button',
              className: 'pa-btn pa-btn-sm',
              'data-action': 'ws-retry',
              onClick: handleHostRetry,
            }, '重试'),
          )
        : !usingHostList
          ? h('span', { className: 'pa-badge pa-badge-neutral', 'data-ws-status': 'empty' }, '宿主未注册工作区 · 内置样例切换')
          : hostItems.length === 1
            ? h('span', { className: 'pa-badge pa-badge-neutral', 'data-ws-status': 'single' }, '宿主已注册 1 个工作区')
            : h('span', { className: 'pa-badge pa-badge-business', 'data-ws-status': 'ready' }, `宿主工作区 · ${hostItems.length} 个`)

    const isUpperHidden = chatLayout === 'collapsed' || chatLayout === 'maximized'

    const zoomControls = h(
      'div',
      { className: 'pa-segmented' },
      h('button', {
        type: 'button',
        className: 'pa-seg-btn',
        'aria-pressed': zoom === 'fit',
        onClick: () => setZoom('fit'),
      }, '适应宽度'),
      h('button', {
        type: 'button',
        className: 'pa-seg-btn',
        'aria-pressed': zoom === '80',
        onClick: () => setZoom('80'),
      }, '80%'),
    )

    return h(
      'div',
      {
        className: 'pa-shell',
        'data-paper-agent-panel': 'paper-workspace-workbench',
        'data-workspace-id': activeWorkspace.workspaceId,
        'data-chat-layout': chatLayout,
      },
      h(
        'header',
        { className: 'pa-topbar' },
        h(
          'div',
          { className: 'pa-brand' },
          h('span', { className: 'pa-brand-muted', title: activeWorkspace.path }, activeWorkspace.title),
          h('span', { className: 'pa-brand-sep', 'aria-hidden': true }, '/'),
          h('span', { className: 'pa-brand-title' }, '论文工作空间'),
        ),
        hostStatusBadge,
      ),
      h(
        'div',
        { className: 'pa-wb-root' },
        h(
          'div',
          {
            className: isUpperHidden ? 'pa-wb-upper pa-wb-upper-hidden' : 'pa-wb-upper',
            'data-testid': 'workspace-upper-panes',
          },
          h(
            'section',
            { className: 'pa-wb-pane', 'aria-label': 'LaTeX 源码区' },
            h(
              'div',
              { className: 'pa-wb-pane-head' },
              h(
                'div',
                { className: 'pa-wb-pane-title' },
                h('span', null, 'LaTeX 源码'),
                h('span', { className: 'pa-card-meta pa-mono' }, resolvedCurrentFile),
              ),
              h(
                'div',
                { className: 'pa-actions' },
                h('button', {
                  type: 'button',
                  className: 'pa-chip-btn',
                  'data-toggle': 'line-numbers',
                  'aria-pressed': showLineNumbers,
                  onClick: () => setShowLineNumbers((v) => !v),
                }, '行号'),
                h('button', {
                  type: 'button',
                  className: 'pa-chip-btn',
                  'data-toggle': 'line-wrap',
                  'aria-pressed': wrapLines,
                  onClick: () => setWrapLines((v) => !v),
                }, '换行'),
                h('span', { className: 'pa-badge pa-badge-neutral' }, '只读'),
              ),
            ),
            h(
              'div',
              { className: 'pa-wb-source-body' },
              h(FileTree, {
                entries: sample.fileTree,
                currentFile: resolvedCurrentFile,
                onSelectFile: (filePath) => {
                  setCurrentFile(filePath)
                  setToast(`已选中 ${filePath}（阶段 1 展示随包交付的主源码样例）`)
                },
              }),
              h(LatexSource, {
                lines: sample.latexLines,
                showLineNumbers,
                wrapLines,
                locatedLine: effectiveLocationState ? effectiveLocationState.line : null,
                lineRefs,
                onLineClick: locateBackFromLine,
              }),
            ),
          ),
          h(RenderedPreview, {
            doc: sample.renderedDoc,
            zoomMode: { value: zoom, controls: zoomControls },
            locatedSection: effectiveLocationState ? effectiveLocationState.section : null,
            sectionRefs,
            onSectionClick: locateBackFromSection,
            onExplainCompile: () => setToast('阶段 1 仅展示静态排版占位，不引入 TeX 引擎；真实编译与编辑链路在后续阶段交付。'),
          }),
        ),
        !isUpperHidden
          ? h(
              'div',
              {
                className: 'pa-resizer',
                role: 'separator',
                tabIndex: 0,
                'aria-orientation': 'horizontal',
                'aria-label': '拖动或按上下方向键调整对话区高度',
                'aria-valuenow': chatHeight,
                'aria-valuemin': 160,
                'aria-valuemax': 520,
                onPointerDown: handleResizerPointerDown,
                onKeyDown: handleResizerKeyDown,
              },
              h('span', { className: 'pa-resizer-bar' }),
            )
          : null,
        h(
          'section',
          {
            className: isUpperHidden ? 'pa-chat-pane pa-chat-pane-full' : 'pa-chat-pane',
            style: isUpperHidden ? undefined : { height: `${chatHeight}px` },
            'data-testid': 'workspace-chat-pane',
            'aria-label': '论文工作台对话区',
          },
          h(
            'div',
            { className: 'pa-chat-toolbar' },
            h(
              'div',
              { className: 'pa-scope-group' },
              h('strong', null, `对话 ${sample.messages.length} 条`),
              effectiveLocationState
                ? h(
                    'span',
                    { className: 'pa-scope-group' },
                    h('span', { className: 'pa-badge pa-badge-business pa-mono' }, `已定位 ${effectiveLocationState.file} · L${effectiveLocationState.line}`),
                    h('button', {
                      type: 'button',
                      className: 'pa-btn pa-btn-sm pa-btn-ghost',
                      onClick: () => setLocationState(null),
                    }, '清除定位'),
                  )
                : h('span', { className: 'pa-card-meta' }, '点击回答定位标记或源码行可双向联动'),
            ),
            h(
              'div',
              { className: 'pa-actions' },
              h('button', {
                type: 'button',
                className: 'pa-btn pa-btn-sm',
                'data-chat-toggle': 'collapse',
                onClick: () => setChatLayout((prev) => (prev === 'collapsed' ? 'split' : 'collapsed')),
              }, chatLayout === 'collapsed' ? '▾ 展开文档' : '▴ 收起文档'),
              h('button', {
                type: 'button',
                className: 'pa-btn pa-btn-sm',
                'data-chat-toggle': 'maximize',
                onClick: () => setChatLayout((prev) => (prev === 'maximized' ? 'split' : 'maximized')),
              }, chatLayout === 'maximized' ? '还原分屏' : '最大化'),
            ),
          ),
          h(
            'div',
            { className: 'pa-chat-messages' },
            sample.messages.map((msg) => {
              const isActive = effectiveLocationState && effectiveLocationState.messageId === msg.id
              return h(
                'div',
                {
                  key: msg.id,
                  ref: (el) => {
                    messageRefs.current[msg.id] = el
                  },
                  className: isActive ? 'pa-msg pa-msg-active' : 'pa-msg',
                  'data-chat-message': msg.id,
                },
                h(
                  'span',
                  { className: msg.role === 'assistant' ? 'pa-msg-avatar pa-msg-avatar-ai' : 'pa-msg-avatar' },
                  msg.role === 'assistant' ? 'AI' : '我',
                ),
                h(
                  'div',
                  { className: 'pa-msg-body' },
                  h('div', null, msg.text),
                  (msg.locs && msg.locs.length > 0) || (msg.tags && msg.tags.length > 0)
                    ? h(
                        'div',
                        { className: 'pa-msg-locs' },
                        (msg.locs || []).map((loc) => h('button', {
                          key: `${msg.id}-${loc.line}`,
                          type: 'button',
                          className: 'pa-loc-chip pa-mono',
                          'data-locate-btn': `${loc.file}:${loc.line}`,
                          onClick: () => locateFromMessage(msg, loc),
                        }, `↗ ${loc.label}`)),
                        (msg.tags || []).map((tag) => h('span', { key: tag, className: 'pa-badge pa-badge-warn' }, tag)),
                      )
                    : null,
                ),
              )
            }),
          ),
          h(
            'div',
            { className: 'pa-composer-wrap' },
            h(
              'div',
              { className: 'pa-composer-box' },
              h(
                'div',
                { className: 'pa-composer-top', ref: wsMenuContainerRef },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pa-ws-trigger',
                    'data-testid': 'workspace-selector',
                    disabled: !canSwitchWorkspace,
                    'aria-haspopup': 'listbox',
                    'aria-expanded': isWsMenuVisible,
                    title: `${activeWorkspace.title} (${activeWorkspace.path})`,
                    onClick: () => {
                      if (canSwitchWorkspace) setWsMenuOpen((v) => !v)
                    },
                  },
                  h('span', { className: 'pa-ws-title' }, activeWorkspace.title),
                  h('span', { className: 'pa-ws-path pa-mono' }, activeWorkspace.path),
                  canSwitchWorkspace ? h('span', { 'aria-hidden': true }, '▾') : null,
                ),
                isWsMenuVisible
                  ? h(
                      'div',
                      { className: 'pa-ws-menu', role: 'listbox', 'aria-label': '选择工作区' },
                      availableWorkspaces.map((ws) => h(
                        'button',
                        {
                          key: ws.workspaceId,
                          type: 'button',
                          role: 'option',
                          className: 'pa-ws-opt',
                          'data-ws-option': ws.workspaceId,
                          'aria-selected': ws.workspaceId === activeWorkspace.workspaceId,
                          title: `${ws.title} — ${ws.path}`,
                          onClick: () => selectWorkspace(ws.workspaceId),
                        },
                        h('strong', null, ws.title),
                        h('span', { className: 'pa-ws-path pa-mono' }, ws.path),
                      )),
                    )
                  : null,
                h('span', { className: 'pa-card-meta' }, usingHostList ? '只读自宿主工作区列表' : '内置工作区样例'),
              ),
              h('div', { className: 'pa-composer-placeholder' }, '描述你想要构建的内容，/ 调用指令，@ 文件或对话（阶段 1 静态占位，不发送真实请求）'),
              h(
                'div',
                { className: 'pa-composer-foot' },
                h('span', null, '工作区内修改 · 只读预览'),
                h(
                  'div',
                  { className: 'pa-actions' },
                  h('span', { className: 'pa-card-meta' }, '阶段 1 无模型调用'),
                  h('button', {
                    type: 'button',
                    className: 'pa-btn pa-btn-sm pa-btn-primary',
                    disabled: true,
                    title: '阶段 1 输入区为不可发送的占位',
                  }, '发送（占位）'),
                ),
              ),
            ),
          ),
        ),
      ),
      toast ? h('div', { className: 'pa-toast', role: 'status', 'data-testid': 'workspace-toast' }, toast) : null,
    )
  }
}
