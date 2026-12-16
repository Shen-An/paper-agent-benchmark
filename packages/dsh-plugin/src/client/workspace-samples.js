export const FALLBACK_WORKSPACES = [
  {
    workspaceId: 'sample-default',
    title: '默认工作区',
    path: '~/paper-agent',
  },
  {
    workspaceId: 'sample-survey',
    title: '对抗攻击综述',
    path: '~/research/survey-attack',
  },
  {
    workspaceId: 'sample-benchmark',
    title: 'Benchmark 论文',
    path: '~/research/benchmark-paper',
  },
]

export const WORKSPACE_SAMPLES = {
  'sample-default': {
    sampleKey: 'sample-default',
    displayTitle: '默认工作区',
    defaultFile: 'main.tex',
    fileTree: [
      { kind: 'dir', path: 'sections', name: 'sections', depth: 0 },
      { kind: 'file', path: 'sections/intro.tex', name: 'intro.tex', depth: 1, parent: 'sections' },
      { kind: 'file', path: 'sections/advantage.tex', name: 'advantage.tex', depth: 1, parent: 'sections' },
      { kind: 'file', path: 'sections/conclusion.tex', name: 'conclusion.tex', depth: 1, parent: 'sections' },
      { kind: 'file', path: 'main.tex', name: 'main.tex', depth: 0, note: '当前' },
      { kind: 'file', path: 'refs.bib', name: 'refs.bib', depth: 0 },
      { kind: 'file', path: 'architecture.png', name: 'architecture.png', depth: 0 },
      { kind: 'file', path: 'paper-agent.sty', name: 'paper-agent.sty', depth: 0 },
    ],
    latexLines: [
      '\\documentclass[UTF8]{ctexart}',
      '\\usepackage{amsmath}',
      '\\usepackage{graphicx}',
      '',
      '\\title{我的第一篇 LaTeX 文档}',
      '\\author{你的名字}',
      '\\date{\\today}',
      '',
      '\\begin{document}',
      '',
      '\\maketitle',
      '',
      '\\section{引言}',
      '这是我使用 TeXstudio 编写的第一篇中文 LaTeX 文档。',
      '',
      '\\section{LaTeX 的优势}',
      '\\begin{itemize}',
      '  \\item 专业的排版效果',
      '  \\item 强大的数学公式支持：$E = mc^2$',
      '  \\item 适合撰写学术论文',
      '\\end{itemize}',
      '',
      '\\section{结论}',
      '通过本文档，我已经成功配置了 TeXstudio 环境！',
      '',
      '\\end{document}',
    ],
    renderedDoc: {
      title: '我的第一篇 LaTeX 文档',
      author: '你的名字',
      date: '2026 年 12 月',
      sections: [
        {
          id: 'sec-1',
          heading: '1 引言',
          lines: [13, 14],
          paragraphs: ['这是我使用 TeXstudio 编写的第一篇中文 LaTeX 文档。'],
        },
        {
          id: 'sec-2',
          heading: '2 LaTeX 的优势',
          lines: [16, 17, 18, 19, 20, 21],
          bullets: [
            '专业的排版效果',
            '强大的数学公式支持：E = mc²',
            '适合撰写学术论文',
          ],
        },
        {
          id: 'sec-3',
          heading: '3 结论',
          lines: [23, 24],
          paragraphs: ['通过本文档，我已经成功配置了 TeXstudio 环境！'],
        },
      ],
    },
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: '这篇文档的第三节结论写得太单薄了，帮我补两句实验支撑。',
      },
      {
        id: 'm2',
        role: 'assistant',
        text: '结论目前只有一句环境说明。建议补上实验条件与可复现性两点，并指出结论只适用于本机环境，避免审稿人质疑泛化范围。',
        locs: [
          { label: '§3 结论 · L23', file: 'main.tex', line: 23, section: 'sec-3' },
        ],
        tags: ['正文无实验章节'],
      },
      {
        id: 'm3',
        role: 'user',
        text: '数学公式那行能不能改成行间公式？',
      },
      {
        id: 'm4',
        role: 'assistant',
        text: '可以。把 $E = mc^2$ 换成 \\[ E = mc^2 \\] 或 equation 环境即可，行间公式会自动居中并单独占行。阶段 1 不执行真实编译，右侧仍为静态排版占位。',
        locs: [
          { label: '§2 LaTeX 的优势 · L19', file: 'main.tex', line: 19, section: 'sec-2' },
        ],
        tags: ['静态占位提示'],
      },
    ],
  },

  'sample-survey': {
    sampleKey: 'sample-survey',
    displayTitle: '对抗攻击综述',
    defaultFile: 'survey.tex',
    fileTree: [
      { kind: 'file', path: 'survey.tex', name: 'survey.tex', depth: 0, note: '当前' },
      { kind: 'dir', path: 'sections', name: 'sections', depth: 0 },
      { kind: 'file', path: 'sections/threat-model.tex', name: 'threat-model.tex', depth: 1, parent: 'sections' },
      { kind: 'file', path: 'sections/transfer.tex', name: 'transfer.tex', depth: 1, parent: 'sections' },
      { kind: 'dir', path: 'tables', name: 'tables', depth: 0 },
      { kind: 'file', path: 'tables/transfer-table.tex', name: 'transfer-table.tex', depth: 1, parent: 'tables' },
      { kind: 'file', path: 'transferattack.bib', name: 'transferattack.bib', depth: 0 },
    ],
    latexLines: [
      '\\documentclass[UTF8]{ctexart}',
      '\\usepackage{amsmath,booktabs}',
      '',
      '\\title{对抗攻击方法综述}',
      '\\author{Research Team}',
      '\\date{2026 年 12 月}',
      '',
      '\\begin{document}',
      '\\maketitle',
      '',
      '\\section{研究背景}',
      '深度模型在安全敏感场景中的鲁棒性问题日益突出。',
      '',
      '\\section{威胁模型}',
      '设分类器 $f: \\mathcal{X} \\to \\mathcal{Y}$，对抗样本满足 $\\|x\' - x\\|_p \\le \\epsilon$ 且 $f(x\') \\neq f(x)$。',
      '',
      '\\section{迁移攻击方法比较}',
      '\\begin{itemize}',
      '  \\item MI-FGSM 引入动量项稳定迭代梯度方向，提高黑盒迁移成功率。',
      '  \\item DI-FGSM 通过输入随机缩放与填充抑制对替代模型的过拟合。',
      '  \\item TI-FGSM 使用平移不变核平滑梯度，对防御模型效果更稳健。',
      '\\end{itemize}',
      '',
      '\\end{document}',
    ],
    renderedDoc: {
      title: '对抗攻击方法综述',
      author: 'Research Team',
      date: '2026 年 12 月',
      sections: [
        {
          id: 'sv-1',
          heading: '1 研究背景',
          lines: [11, 12],
          paragraphs: ['深度模型在安全敏感场景中的鲁棒性问题日益突出。'],
        },
        {
          id: 'sv-2',
          heading: '2 威胁模型',
          lines: [14, 15],
          paragraphs: ['设分类器 f : X → Y，对抗样本满足 ‖x′ − x‖p ≤ ε 且 f(x′) ≠ f(x)。'],
        },
        {
          id: 'sv-3',
          heading: '3 迁移攻击方法比较',
          lines: [17, 18, 19, 20, 21, 22],
          bullets: [
            'MI-FGSM 引入动量项稳定迭代梯度方向，提高黑盒迁移成功率。',
            'DI-FGSM 通过输入随机缩放与填充抑制对替代模型的过拟合。',
            'TI-FGSM 使用平移不变核平滑梯度，对防御模型效果更稳健。',
          ],
        },
      ],
    },
    messages: [
      {
        id: 'sv-m1',
        role: 'user',
        text: '第二节威胁模型的扰动预算是否需要标明默认 L_inf = 16/255？',
      },
      {
        id: 'sv-m2',
        role: 'assistant',
        text: '建议在威胁模型末尾补充常见 ImageNet 评测设定（如 L_∞ 且 ε = 16/255），与 TransferAttack Wiki 评测表口径保持一致。',
        locs: [
          { label: '§2 威胁模型 · L15', file: 'survey.tex', line: 15, section: 'sv-2' },
        ],
        tags: ['口径对齐 TransferAttack Wiki'],
      },
      {
        id: 'sv-m3',
        role: 'user',
        text: '第三节三个方法对比够不够清楚？',
      },
      {
        id: 'sv-m4',
        role: 'assistant',
        text: '要点准确，建议后续补一张 booktabs 迁移率对照表引用 tables/transfer-table.tex，并注明替代模型与目标模型配对。',
        locs: [
          { label: '§3 迁移攻击方法比较 · L19', file: 'survey.tex', line: 19, section: 'sv-3' },
        ],
        tags: ['建议补充表格'],
      },
    ],
  },

  'sample-benchmark': {
    sampleKey: 'sample-benchmark',
    displayTitle: 'Benchmark 论文',
    defaultFile: 'benchmark.tex',
    fileTree: [
      { kind: 'file', path: 'benchmark.tex', name: 'benchmark.tex', depth: 0, note: '当前' },
      { kind: 'dir', path: 'sections', name: 'sections', depth: 0 },
      { kind: 'file', path: 'sections/protocol.tex', name: 'protocol.tex', depth: 1, parent: 'sections' },
      { kind: 'file', path: 'sections/metrics.tex', name: 'metrics.tex', depth: 1, parent: 'sections' },
      { kind: 'dir', path: 'figures', name: 'figures', depth: 0 },
      { kind: 'file', path: 'figures/pipeline.pdf', name: 'pipeline.pdf', depth: 1, parent: 'figures' },
      { kind: 'file', path: 'refs.bib', name: 'refs.bib', depth: 0 },
    ],
    latexLines: [
      '\\documentclass[UTF8]{ctexart}',
      '\\usepackage{amsmath,booktabs}',
      '',
      '\\title{Paper Agent Benchmark: 可复现论文评测协议}',
      '\\author{Paper Agent Benchmark Contributors}',
      '\\date{2026 年 12 月}',
      '',
      '\\begin{document}',
      '\\maketitle',
      '',
      '\\section{冻结评测集协议}',
      '每次评测运行固定 Agent 发布版本、评测集版本与只读语料修订，保证跨版本对照可复现。',
      '',
      '\\section{指标口径}',
      '\\begin{itemize}',
      '  \\item 通过率 = 通过用例数 / 可判定用例数（分母为零记为 —）。',
      '  \\item 覆盖率 = 可判定用例数 / 评测集总用例数。',
      '  \\item RSI 实验严格隔离训练、验证与独立测试三组用例。',
      '\\end{itemize}',
      '',
      '\\end{document}',
    ],
    renderedDoc: {
      title: 'Paper Agent Benchmark: 可复现论文评测协议',
      author: 'Paper Agent Benchmark Contributors',
      date: '2026 年 12 月',
      sections: [
        {
          id: 'bm-1',
          heading: '1 冻结评测集协议',
          lines: [11, 12],
          paragraphs: ['每次评测运行固定 Agent 发布版本、评测集版本与只读语料修订，保证跨版本对照可复现。'],
        },
        {
          id: 'bm-2',
          heading: '2 指标口径',
          lines: [14, 15, 16, 17, 18, 19],
          bullets: [
            '通过率 = 通过用例数 / 可判定用例数（分母为零记为 —）。',
            '覆盖率 = 可判定用例数 / 评测集总用例数。',
            'RSI 实验严格隔离训练、验证与独立测试三组用例。',
          ],
        },
      ],
    },
    messages: [
      {
        id: 'bm-m1',
        role: 'user',
        text: '指标口径里通过率分母写得是否和平台 spec 一致？',
      },
      {
        id: 'bm-m2',
        role: 'assistant',
        text: '与平台规格一致：通过率分母为可判定用例数，覆盖率为可判定 / 总用例数，分母为零时显式展示 “—”。',
        locs: [
          { label: '§2 指标口径 · L16', file: 'benchmark.tex', line: 16, section: 'bm-2' },
        ],
        tags: ['指标口径一致'],
      },
    ],
  },
}

const SAMPLE_KEYS = ['sample-default', 'sample-survey', 'sample-benchmark']

function matchKeywordSampleKey(ws) {
  const hay = `${ws?.workspaceId || ''} ${ws?.title || ''} ${ws?.path || ''}`.toLowerCase()
  if (hay.includes('survey') || hay.includes('attack') || hay.includes('综述')) return 'sample-survey'
  if (hay.includes('bench') || hay.includes('评测')) return 'sample-benchmark'
  return null
}

export function resolveWorkspaceSample(workspaceId, indexHint = 0, allWorkspaces = null) {
  if (workspaceId && WORKSPACE_SAMPLES[workspaceId]) {
    return WORKSPACE_SAMPLES[workspaceId]
  }
  if (Array.isArray(allWorkspaces) && allWorkspaces.length > 0) {
    const used = new Set()
    const assignments = new Map()
    for (const ws of allWorkspaces) {
      if (ws.workspaceId && WORKSPACE_SAMPLES[ws.workspaceId]) {
        assignments.set(ws.workspaceId, ws.workspaceId)
        used.add(ws.workspaceId)
      } else {
        const kw = matchKeywordSampleKey(ws)
        if (kw && !used.has(kw)) {
          assignments.set(ws.workspaceId, kw)
          used.add(kw)
        }
      }
    }
    let cursor = 0
    for (const ws of allWorkspaces) {
      if (assignments.has(ws.workspaceId)) continue
      const freeKey = SAMPLE_KEYS.find((k) => !used.has(k))
      const assigned = freeKey || SAMPLE_KEYS[cursor % SAMPLE_KEYS.length]
      assignments.set(ws.workspaceId, assigned)
      used.add(assigned)
      cursor += 1
    }
    const resolvedKey = assignments.get(workspaceId)
    if (resolvedKey && WORKSPACE_SAMPLES[resolvedKey]) {
      return WORKSPACE_SAMPLES[resolvedKey]
    }
  }
  const key = SAMPLE_KEYS[Math.abs(indexHint) % SAMPLE_KEYS.length]
  return WORKSPACE_SAMPLES[key]
}
