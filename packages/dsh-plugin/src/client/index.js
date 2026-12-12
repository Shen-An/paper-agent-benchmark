/* global window, document */
;window.__ModuleLoader__.load({
  id: '@paper-agent/dsh-benchmark-preview',
  factory(require) {
    'use strict'
    const { createElement: h, useRef, useState } = require('react')

    const PLUGIN_ID = '@paper-agent/dsh-benchmark-preview'
    const PANEL_ID = 'paper-benchmark-preview'
    const SIDEBAR_LABEL = 'Paper Agent · 预览'
    const STYLE_ATTR = 'data-paper-agent-plugin-style'

    const VIEWS = Object.freeze({
      benchmark: {
        id: 'benchmark',
        tabLabel: 'Benchmark 后台',
        title: 'Benchmark 后台 · 静态预览',
        subtitle: '论文 Agent × 引用与表格核对 · 阶段 1 静态评测样例',
      },
      workspace: {
        id: 'workspace',
        tabLabel: '论文 Agent 前台',
        title: '论文 Agent 工作空间 · 静态预览',
        subtitle: '本机论文阅读与可核查问答预览 · 阶段 1 静态样例',
      },
    })

    const BENCHMARK_KPIS = Object.freeze([
      {
        label: '最新通过率',
        value: '77.5%',
        note: '较 0.4.1 基线提升 6.8pt（静态样例）',
        tone: 'success',
      },
      {
        label: '可判定覆盖率',
        value: '95.2%',
        note: '可判定 40 / 共 42 例',
        tone: 'default',
      },
      {
        label: '样例评测运行',
        value: '3 组',
        note: '按冻结评测集 SV-2026.12-03',
        tone: 'default',
      },
      {
        label: '待人工复核',
        value: '2 例',
        note: '仅展示静态占位，阶段 4 接入审核',
        tone: 'warn',
      },
    ])

    const BENCHMARK_RUNS = Object.freeze([
      {
        runId: 'RUN-2411',
        agentVersion: '0.4.2',
        suiteVersion: 'SV-2026.12-03',
        corpusRev: '706a2d4',
        passRate: '77.5%',
        coverage: '95.2%',
        status: '当前基线',
        tone: 'business',
      },
      {
        runId: 'RUN-2409',
        agentVersion: '0.4.1',
        suiteVersion: 'SV-2026.12-03',
        corpusRev: '706a2d4',
        passRate: '70.7%',
        coverage: '95.2%',
        status: '已完成',
        tone: 'success',
      },
      {
        runId: 'RUN-2404',
        agentVersion: '0.4.0',
        suiteVersion: 'SV-2026.12-02',
        corpusRev: '706a2d4',
        passRate: '64.3%',
        coverage: '90.5%',
        status: '历史归档',
        tone: 'neutral',
      },
    ])

    const BASELINE_ROWS = Object.freeze([
      ['运行编号', 'RUN-2411'],
      ['Agent 版本', '论文 Agent · 0.4.2'],
      ['评测集版本', 'SV-2026.12-03 · 引用与表格核对'],
      ['语料修订', 'transferattack-wiki @ 706a2d4'],
      ['通过率 / 覆盖', '77.5%（31 / 40 可判定）'],
    ])

    const WORKSPACE_QA_SAMPLE = Object.freeze({
      question: '对比 TransferAttack Wiki 中 MI-FGSM 与 DI-FGSM 在跨模型迁移攻击上的核心差异，并列出对应依据。',
      answerLead: '以下为阶段 1 静态样例回答，用于验证论文工作空间的标题层级、问答卡片边界与宿主主题联动：',
      bullets: [
        'MI-FGSM 通过在迭代梯度更新中引入动量项，稳定更新方向并缓解陷入局部极值的问题，从而提升黑盒迁移率。',
        'DI-FGSM 在每步迭代前对输入图像施加随机尺寸变换与填充，通过输入多样性抑制对替代模型的过拟合。',
        '两者在组合使用（如 MI-DI-FGSM）时通常表现出互补增益，具体实验设置需以对应评测表的固定模型与扰动预算为准。',
      ],
      citations: [
        'TransferAttack Wiki · methods/mi-fgsm.md',
        'TransferAttack Wiki · methods/di-fgsm.md',
        'TransferAttack Wiki · benchmarks/transfer-table.md',
      ],
      attribution: '静态样例归因 · 论文 Agent 0.4.2 · 语料修订 transferattack-wiki @ 706a2d4',
    })

    const PLUGIN_CSS = `
.pa-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: var(--dsh-content-font-size, inherit);
  line-height: 1.55;
}

.pa-topbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px clamp(20px, 3.5vw, 40px);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
}

.pa-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.pa-brand-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}

.pa-brand-sep {
  color: var(--dsw-alias-label-caption);
}

.pa-brand-sub {
  color: var(--dsw-alias-label-secondary);
  font-size: 0.92em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pa-switcher {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
}

.pa-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 0.92em;
  font-weight: 500;
  padding: 6px 14px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

@media (hover: hover) {
  .pa-tab:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-tab:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.pa-tab[aria-selected="true"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l3);
  font-weight: 600;
}

.pa-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 24px clamp(20px, 3.5vw, 40px) 44px;
  box-sizing: border-box;
}

.pa-container {
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.pa-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-secondary);
  font-size: 0.9em;
}

.pa-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 0.84em;
  font-weight: 600;
  white-space: nowrap;
}

.pa-badge-business {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
}

.pa-badge-success {
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-state-success-primary);
}

.pa-badge-warn {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
}

.pa-badge-neutral {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

.pa-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pa-title {
  margin: 0;
  font-size: 1.5em;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}

.pa-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.95em;
}

.pa-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pa-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-secondary);
  font-size: 0.88em;
}

.pa-chip-active {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}

.pa-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 14px;
}

.pa-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 20px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  box-sizing: border-box;
}

.pa-kpi-label {
  font-size: 0.88em;
  color: var(--dsw-alias-label-secondary);
}

.pa-kpi-value {
  font-size: 1.75em;
  font-weight: 700;
  line-height: 1.15;
  color: var(--dsw-alias-label-primary);
}

.pa-kpi-note {
  font-size: 0.85em;
  color: var(--dsw-alias-label-tertiary);
}

.pa-kpi-note-success {
  color: var(--dsw-alias-state-success-primary);
}

.pa-kpi-note-warn {
  color: var(--dsw-alias-state-warn-label);
}

.pa-split {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(260px, 1fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 860px) {
  .pa-split {
    grid-template-columns: 1fr;
  }
}

.pa-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pa-card-title {
  margin: 0;
  font-size: 1.05em;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.pa-card-meta {
  font-size: 0.86em;
  color: var(--dsw-alias-label-caption);
}

.pa-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.pa-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.92em;
}

.pa-table th,
.pa-table td {
  text-align: left;
  padding: 10px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  white-space: nowrap;
}

.pa-table th {
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.88em;
}

.pa-table tbody tr:last-child td {
  border-bottom: none;
}

.pa-kv-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
}

.pa-kv-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-size: 0.92em;
}

.pa-kv-row:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.pa-kv-key {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  flex: none;
}

.pa-kv-val {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  text-align: right;
  word-break: break-word;
}

.pa-qa-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pa-qa-user {
  align-self: flex-end;
  max-width: 82%;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-button-ghost-active-fill);
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}

.pa-qa-role {
  font-size: 0.82em;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  margin-bottom: 6px;
}

.pa-qa-agent {
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 10px;
  word-break: break-word;
}

.pa-qa-list {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--dsw-alias-label-primary);
}

.pa-citations {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.pa-citation {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-state-business-primary);
  font-size: 0.84em;
}

.pa-composer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px dashed var(--dsw-alias-border-l3);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-caption);
  font-size: 0.9em;
}

.pa-mono {
  font-family: var(--ds-font-family-code, var(--dsw-font-family-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace));
}
`

    const STYLE_REF_ATTR = 'data-paper-agent-ref-count'

    function resolveInitialView(rawView) {
      return rawView === 'workspace' ? 'workspace' : 'benchmark'
    }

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

    function PreviewIcon() {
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

    function PreviewBenchmark() {
      return h(
        'section',
        {
          className: 'pa-container',
          'data-preview-view': 'benchmark',
          'aria-label': VIEWS.benchmark.title,
        },
        h(
          'div',
          { className: 'pa-notice', role: 'status' },
          h('span', { className: 'pa-badge pa-badge-warn' }, '阶段 1 静态预览'),
          h('span', null, '当前展示随插件包交付的静态评测样例，用于验证 DSH 侧栏挂载、主面板版式与宿主主题联动；不执行平台 HTTPS 请求或评测操作。'),
        ),
        h(
          'header',
          { className: 'pa-header' },
          h('h1', { className: 'pa-title' }, VIEWS.benchmark.title),
          h('p', { className: 'pa-subtitle' }, VIEWS.benchmark.subtitle),
        ),
        h(
          'div',
          { className: 'pa-chips', 'aria-label': '静态评测范围' },
          h('span', { className: 'pa-chip pa-chip-active' }, 'Agent：论文 Agent · 0.4.2'),
          h('span', { className: 'pa-chip' }, '评测集：SV-2026.12-03 · 引用与表格核对'),
          h('span', { className: 'pa-chip' }, '语料修订：transferattack-wiki @ 706a2d4'),
        ),
        h(
          'div',
          { className: 'pa-kpi-grid', 'aria-label': '评测指标概览' },
          BENCHMARK_KPIS.map((item) => h(
            'article',
            { key: item.label, className: 'pa-card' },
            h('span', { className: 'pa-kpi-label' }, item.label),
            h('div', { className: 'pa-kpi-value' }, item.value),
            h(
              'span',
              {
                className: item.tone === 'success'
                  ? 'pa-kpi-note pa-kpi-note-success'
                  : item.tone === 'warn'
                    ? 'pa-kpi-note pa-kpi-note-warn'
                    : 'pa-kpi-note',
              },
              item.note,
            ),
          )),
        ),
        h(
          'div',
          { className: 'pa-split', 'data-testid': 'benchmark-evaluation-area' },
          h(
            'article',
            { className: 'pa-card', 'aria-label': '静态评测运行样例' },
            h(
              'div',
              { className: 'pa-card-head' },
              h('h2', { className: 'pa-card-title' }, '静态评测运行样例'),
              h('span', { className: 'pa-card-meta' }, '只读样例 · 3 条记录'),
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
                    h('th', { scope: 'col' }, '运行'),
                    h('th', { scope: 'col' }, '版本'),
                    h('th', { scope: 'col' }, '评测集'),
                    h('th', { scope: 'col' }, '通过率'),
                    h('th', { scope: 'col' }, '覆盖率'),
                    h('th', { scope: 'col' }, '状态'),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  BENCHMARK_RUNS.map((run) => h(
                    'tr',
                    { key: run.runId },
                    h('td', { className: 'pa-mono' }, run.runId),
                    h('td', { className: 'pa-mono' }, run.agentVersion),
                    h('td', { className: 'pa-mono' }, run.suiteVersion),
                    h('td', null, run.passRate),
                    h('td', null, run.coverage),
                    h(
                      'td',
                      null,
                      h('span', { className: `pa-badge pa-badge-${run.tone}` }, run.status),
                    ),
                  )),
                ),
              ),
            ),
          ),
          h(
            'aside',
            { className: 'pa-card', 'aria-label': '当前基线摘要' },
            h(
              'div',
              { className: 'pa-card-head' },
              h('h2', { className: 'pa-card-title' }, '当前基线摘要'),
              h('span', { className: 'pa-badge pa-badge-business' }, 'BASELINE'),
            ),
            h(
              'dl',
              { className: 'pa-kv-list' },
              BASELINE_ROWS.map(([k, v]) => h(
                'div',
                { key: k, className: 'pa-kv-row' },
                h('dt', { className: 'pa-kv-key' }, k),
                h('dd', { className: 'pa-kv-val' }, v),
              )),
            ),
          ),
        ),
      )
    }

    function PreviewWorkspace() {
      return h(
        'section',
        {
          className: 'pa-container',
          'data-preview-view': 'workspace',
          'aria-label': VIEWS.workspace.title,
        },
        h(
          'div',
          { className: 'pa-notice', role: 'status' },
          h('span', { className: 'pa-badge pa-badge-business' }, '阶段 1 前台预览'),
          h('span', null, '当前展示随插件包交付的静态论文工作空间样例，用于验证同一主面板内的前后台切换与宿主主题联动；不调用模型或读写本机文件。'),
        ),
        h(
          'header',
          { className: 'pa-header' },
          h('h1', { className: 'pa-title' }, VIEWS.workspace.title),
          h('p', { className: 'pa-subtitle' }, VIEWS.workspace.subtitle),
        ),
        h(
          'div',
          { className: 'pa-chips', 'aria-label': '工作空间上下文' },
          h('span', { className: 'pa-chip pa-chip-active' }, 'Agent：论文 Agent · 0.4.2'),
          h('span', { className: 'pa-chip' }, '知识库：TransferAttack Wiki @ 706a2d4'),
          h('span', { className: 'pa-chip' }, '运行模式：静态样例（无模型调用）'),
        ),
        h(
          'article',
          {
            className: 'pa-card',
            'data-testid': 'workspace-qa-area',
            'aria-label': '论文问答预览区域',
          },
          h(
            'div',
            { className: 'pa-card-head' },
            h('h2', { className: 'pa-card-title' }, '论文问答预览区域'),
            h('span', { className: 'pa-card-meta' }, '静态会话样例 · 带引用来源占位'),
          ),
          h(
            'div',
            { className: 'pa-qa-stack' },
            h(
              'div',
              { className: 'pa-qa-user' },
              h('div', { className: 'pa-qa-role' }, '研究者提问（样例）'),
              h('div', null, WORKSPACE_QA_SAMPLE.question),
            ),
            h(
              'div',
              { className: 'pa-qa-agent' },
              h('div', { className: 'pa-qa-role' }, '论文 Agent · 静态样例回复'),
              h('div', null, WORKSPACE_QA_SAMPLE.answerLead),
              h(
                'ul',
                { className: 'pa-qa-list' },
                WORKSPACE_QA_SAMPLE.bullets.map((line) => h('li', { key: line }, line)),
              ),
              h(
                'div',
                { className: 'pa-citations', 'aria-label': '引用依据样例' },
                WORKSPACE_QA_SAMPLE.citations.map((cite) => h(
                  'span',
                  { key: cite, className: 'pa-citation pa-mono' },
                  cite,
                )),
              ),
              h('div', { className: 'pa-card-meta' }, WORKSPACE_QA_SAMPLE.attribution),
            ),
            h(
              'div',
              { className: 'pa-composer' },
              h('span', null, '输入论文问题或拖入 PDF/Markdown 资料（阶段 1 静态预览，阶段 4 接入本机任务执行）'),
              h('span', { className: 'pa-badge pa-badge-neutral' }, '只读预览'),
            ),
          ),
        ),
      )
    }

    const TAB_ORDER = Object.freeze(['benchmark', 'workspace'])

    function createAppShell(initialView) {
      const startView = resolveInitialView(initialView)
      return function AppShell() {
        const [activeView, setActiveView] = useState(startView)
        const tabRefs = typeof useRef === 'function' ? useRef({}) : { current: {} }
        const currentMeta = activeView === 'workspace' ? VIEWS.workspace : VIEWS.benchmark

        function selectView(nextView, shouldFocus) {
          setActiveView(nextView)
          if (shouldFocus) {
            const target = tabRefs.current[nextView]
            if (target && typeof target.focus === 'function') {
              target.focus()
            }
          }
        }

        function handleTabKeyDown(event) {
          const currentIndex = TAB_ORDER.indexOf(activeView)
          let nextIndex = -1
          if (event.key === 'ArrowRight') {
            nextIndex = (currentIndex + 1) % TAB_ORDER.length
          } else if (event.key === 'ArrowLeft') {
            nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length
          } else if (event.key === 'Home') {
            nextIndex = 0
          } else if (event.key === 'End') {
            nextIndex = TAB_ORDER.length - 1
          }
          if (nextIndex >= 0) {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            selectView(TAB_ORDER[nextIndex], true)
          }
        }

        return h(
          'div',
          {
            className: 'pa-shell',
            'data-paper-agent-shell': PANEL_ID,
            'data-active-view': activeView,
          },
          h(
            'div',
            { className: 'pa-topbar' },
            h(
              'div',
              { className: 'pa-brand' },
              h('span', { className: 'pa-brand-title' }, 'Paper Agent'),
              h('span', { className: 'pa-brand-sep', 'aria-hidden': true }, '/'),
              h('span', { className: 'pa-brand-sub' }, currentMeta.tabLabel),
            ),
            h(
              'div',
              {
                className: 'pa-switcher',
                role: 'tablist',
                'aria-label': '前后台预览视图切换',
              },
              TAB_ORDER.map((viewKey) => {
                const isActive = activeView === viewKey
                return h(
                  'button',
                  {
                    key: viewKey,
                    ref: (el) => { tabRefs.current[viewKey] = el },
                    type: 'button',
                    role: 'tab',
                    id: `paper-tab-${viewKey}`,
                    className: 'pa-tab',
                    tabIndex: isActive ? 0 : -1,
                    'data-view-trigger': viewKey,
                    'aria-selected': isActive,
                    'aria-controls': 'paper-tabpanel-main',
                    onClick: () => selectView(viewKey, false),
                    onKeyDown: handleTabKeyDown,
                  },
                  VIEWS[viewKey].tabLabel,
                )
              }),
            ),
          ),
          h(
            'div',
            {
              id: 'paper-tabpanel-main',
              role: 'tabpanel',
              'aria-labelledby': activeView === 'workspace' ? 'paper-tab-workspace' : 'paper-tab-benchmark',
              className: 'pa-scroll',
            },
            activeView === 'workspace'
              ? h(PreviewWorkspace)
              : h(PreviewBenchmark),
          ),
        )
      }
    }

    return {
      inject: ['slots'],
      apply(ctx, config) {
        const AppShell = createAppShell(config?.defaultView)
        ctx.effect(function* () {
          yield mountStyles()
          yield ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
          }, AppShell))
          yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            label: () => SIDEBAR_LABEL,
          }, PreviewIcon))
        })
      },
    }
  },
});
