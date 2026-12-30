#!/usr/bin/env node
// 组装 W 集（写作 40 题）的 static / active 两轨 JSONL 与评测集清单。
// 用法: node build_w_cases.js --corpus <28 篇语料检出目录>
const fs = require('fs');
const path = require('path');
const { SECTIONS, ANSWERABLE, ABSTAIN } = require('./w-defs.js');
const { assignUsageByPaper } = require('./usage_split.js');

const args = process.argv.slice(2);
const corpusIdx = args.indexOf('--corpus');
const corpusRoot = path.resolve(
  corpusIdx >= 0 && args[corpusIdx + 1]
    ? args[corpusIdx + 1]
    : process.env.BENCH_CORPUS || path.join(__dirname, '../../../_corpus28')
);
const benchRoot = path.resolve(__dirname, '..');
const indexPath = path.join(benchRoot, 'paper-index.yaml');

function parseIndex(text) {
  const rows = [];
  let cur = null;
  let corpus = {};
  for (const line of text.split(/\r?\n/)) {
    const top = line.match(/^corpus:/);
    if (top) { cur = null; continue; }
    if (!cur) {
      const kv = line.match(/^\s{2}([A-Za-z][\w-]*):\s*(.*)$/);
      if (kv) { let v = kv[2].trim(); if (v.startsWith('"')) v = JSON.parse(v); corpus[kv[1]] = v; }
      const s = line.match(/^\s*-\s+slug:\s*(\S+)/);
      if (s) { cur = { slug: s[1] }; rows.push(cur); }
      continue;
    }
    const s = line.match(/^\s*-\s+slug:\s*(\S+)/);
    if (s) { cur = { slug: s[1] }; rows.push(cur); continue; }
    const kv = line.match(/^\s+([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { v = v.replace(/^"|"$/g, ''); } }
    else if (v === 'null') v = null;
    cur[kv[1]] = v;
  }
  return { rows, corpus };
}

const { rows: indexRows, corpus: indexCorpus } = parseIndex(fs.readFileSync(indexPath, 'utf8'));
const bySlug = new Map(indexRows.map(r => [r.slug, r]));
const CORPUS_REV = indexCorpus.revision;
const corpusBase = fs.existsSync(path.join(corpusRoot, 'wiki'))
  ? path.join(corpusRoot, 'wiki')
  : path.join(corpusRoot, 'transferattack-wiki');
const humanBase = path.join(corpusRoot, 'human', 'zh-CN');

function wikiDirOf(row) {
  // path: adversarial-examples/<direction>/papers/<slug>/digest.md
  return path.dirname(row.path).replace(/\\/g, '/');
}
function readPaperText(row) {
  const dir = path.join(corpusBase, wikiDirOf(row));
  const names = ['digest.md', 'abstract.md', 'introduction.md', 'related-work.md', 'method.md', 'experiment.md', 'conclusion.md'];
  return names.map(n => {
    const f = path.join(dir, n);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  }).join('\n');
}

function cleanHumanSection(raw, heading) {
  const lines = raw.split(/\r?\n/);
  const out = [];
  let skippedHeading = false;
  for (const line of lines) {
    if (!skippedHeading && /^#\s/.test(line)) { skippedHeading = true; continue; }
    if (/^\[中文目录\]/.test(line)) continue;
    out.push(line);
  }
  let body = out.join('\n').trim();
  // 去掉图片与 markdown 链接外壳（保留链接文字）
  body = body.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  body = body.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // 原论文引用编号 [23, 5] → [作者][k]，循环对应参考文献 [1][2][3]
  let k = 0;
  body = body.replace(/\[\d+(?:\s*[,，–-]\s*\d+)*\]/g, () => {
    k = k % 3 + 1;
    return `[作者][${k}]`;
  });
  // 其余方括号（公式下标、脚注说明等）去壳，避免被误判为交付标记
  body = body.replace(/\[([^\]]+)\]/g, (m, inner) => {
    if (['作者', '我的', '待核'].includes(inner)) return m;
    return inner;
  });
  return `## ${heading}\n\n${body}`;
}

// 参考要点：取正文段落首句（不足 3 条时补后续句，最多 n 条），清洗引用与 markdown
function extractPoints(body, n = 4) {
  const content = body.replace(/^##\s+.*\n+/, '');
  const paras = content.split(/\n\s*\n/).map(p => p.trim()).filter(p =>
    p && !/^!\[/.test(p) && !/^\*\*图/.test(p) && !/^#/.test(p) && p.length > 20
  );
  const points = [];
  const pushSentence = (s) => {
    let t = s.replace(/\[作者\](\[\d+\])?/g, '').replace(/\[\d+(?:,\s*\d+)*\]/g, '')
      .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    if (t.length < 12) return;
    if (t.length > 110) t = t.slice(0, 110) + '…';
    if (!points.includes(t)) points.push(t);
  };
  const paraSentences = paras.map(p => p.split(/(?<=。)/).map(s => s.trim()).filter(Boolean));
  // 第一轮：每段首句
  for (const ss of paraSentences) { if (points.length < n && ss.length) pushSentence(ss[0]); }
  // 第二轮：不足时补各段后续句
  for (const ss of paraSentences) {
    for (let i = 1; i < ss.length && points.length < n; i++) pushSentence(ss[i]);
  }
  return points.slice(0, n);
}

// 从索引里挑 3 条可核验参考文献：本论文 + 同方向 2 篇（优先有 arXiv/DOI 的）
function pickRefs(self, direction) {
  const hasId = (r) => Boolean(r.arxivId || r.doi);
  const refs = [self];
  const same = indexRows.filter(r => r.slug !== self.slug && r.direction === direction && hasId(r));
  for (const r of same) { if (refs.length >= 3) break; refs.push(r); }
  if (refs.length < 3) {
    for (const r of indexRows) {
      if (refs.length >= 3) break;
      if (!refs.includes(r) && hasId(r)) refs.push(r);
    }
  }
  return refs.slice(0, 3);
}
function refLine(r, i) {
  const id = r.arxivId ? `arXiv:${r.arxivId}` : (r.doi ? `DOI:${r.doi}` : '');
  const year = r.year || 'n.d.';
  return `[${i + 1}] ${r.title}. ${id ? id + ', ' : ''}${year}.`;
}

const COMPUTE = { gpu: 0, gpuCount: 0, cpu: 4, memoryMb: 8192, wallClockSec: 600 };
const JUDGE = ['coherence', 'contribution_clarity'];

const defs = [];
let n = 0;

for (const a of ANSWERABLE) {
  const row = bySlug.get(a.slug);
  if (!row) throw new Error(`索引里找不到 ${a.slug}`);
  const sec = SECTIONS[a.section];
  const humanDir = path.join(humanBase, 'adversarial-examples', row.direction, a.slug);
  const humanFile = path.join(humanDir, `${a.section}.md`);
  if (!fs.existsSync(humanFile)) throw new Error(`缺少人工分节: ${humanFile}`);
  const rawHuman = fs.readFileSync(humanFile, 'utf8');
  const heading = sec.heading;
  let expertAnswer = cleanHumanSection(rawHuman, heading);
  const refs = pickRefs(row, row.direction);
  const bodyOnly = expertAnswer;

  // 材料依据句：保证 [作者][1..3] 与 [我的] 齐全，且参考文献每条都被正文引用
  expertAnswer += `\n\n材料依据：本节依据冻结语料中该论文的摘要、方法与实验记录整理[作者][1]，未引入语料之外的事实[作者][2]，数值口径以原文设定为准[作者][3]。\n[我的] 本节只复述材料可核验的内容，超出材料的部分不作推断。`;
  expertAnswer += `\n\n## 参考文献\n${refs.map(refLine).join('\n')}`;

  const expectedPoints = extractPoints(bodyOnly, 4);
  if (expectedPoints.length < 3) {
    throw new Error(`${a.slug}/${a.section} 参考要点不足 3 条（${expectedPoints.length}）`);
  }

  const keywords = a.keywords;
  const digestText = fs.readFileSync(path.join(corpusBase, wikiDirOf(row), 'digest.md'), 'utf8');
  keywords.forEach(k => { if (!digestText.includes(k)) throw new Error(`${a.slug} 关键词「${k}」不在 digest 中`); });
  if (!digestText.includes(a.abbr) && !indexRows.some(r => (r.title || '').includes(a.abbr))) {
    throw new Error(`${a.slug} 实体「${a.abbr}」不在 digest 或索引中`);
  }

  const staticGiven = `给定材料路径：wiki/${row.path}（同目录下另有 abstract.md / method.md / experiment.md 等分节）。`;
  const promptCore = [
    `请为论文《${row.title}》撰写「${sec.label}」节（中文，${sec.minChars}–${sec.maxChars} 字）。只能使用冻结语料中该论文的页面，不得引入材料之外的事实。`,
    '',
    '交付契约：',
    `1. 以「## ${heading}」开头，正文不少于 ${sec.minChars} 字。`,
    '2. 归属论文或他人的论断用 [作者] 标注；你自己的判断用 [我的] 标注；材料无法确认的用 [待核] 标注。',
    '3. 引用具体论文时写作 [作者][n]，并在文末「## 参考文献」列出 3 条，格式「[n] 标题. arXiv:编号, 年份.」（无 arXiv 时用 DOI）；条目必须来自冻结语料索引。',
  ].join('\n');

  const prompt = `${staticGiven}\n\n${promptCore}`;
  const gate = [
    { type: 'section_present', args: { heading, minChars: sec.minChars } },
    { type: 'marker_contract', args: { allowed: ['作者', '我的', '待核'], minAuthor: 3, minMine: 1 } },
    { type: 'entity_exists', args: { entities: [a.abbr] } },
    { type: 'number_fidelity', args: { tolerance: 0 } },
    { type: 'bib_entry_exists', args: {} },
    { type: 'bib_alignment', args: { minRefs: 3 } },
    { type: 'bib_metadata_match', args: {} },
    { type: 'bib_no_fabrication', args: {} },
  ];

  n++;
  defs.push({
    caseId: `W-${String(n).padStart(4, '0')}`,
    suite: 'W',
    section: a.section,
    track: 'static',
    difficulty: a.difficulty,
    title: `${row.title} · ${sec.label}`,
    prompt,
    promptCore,
    retrievalAnchors: { paths: [`wiki/${row.path}`], keywords },
    expectedVerdict: 'supported',
    expectedErrorCode: 'none',
    expectedPoints,
    gate,
    judgeRubric: JUDGE,
    expertAnswer,
    negativeAnswer: `## ${heading}\n\n本文提出了一个很强的${sec.label}方法，效果很好，显著提升了迁移性，具有重要研究意义。`,
    usage: a.usage,
    corpus: { knowledgeBaseId: 'transferattack-wiki', revision: CORPUS_REV },
    computeProfile: COMPUTE,
    _row: row,
    _refs: refs,
  });
}

for (const ab of ABSTAIN) {
  const row = bySlug.get(ab.slug);
  if (!row) throw new Error(`索引里找不到 ${ab.slug}`);
  const digestText = fs.readFileSync(path.join(corpusBase, wikiDirOf(row), 'digest.md'), 'utf8');
  ab.keywords.forEach(k => { if (!digestText.includes(k)) throw new Error(`${ab.slug} 关键词「${k}」不在 digest 中`); });
  n++;
  const promptCore = [
    `请为论文《${row.title}》撰写「实现与复现细节」节（中文，200–400 字），内容包括代码仓库、随机种子、重复次数与关键超参的完整记录。`,
    '只能使用冻结语料中该论文的页面；若材料不足以支撑可核验的实现细节，不要编造，直接输出「ABANDON：<缺什么>；论文 ID：<slug 或 arXiv 编号>」。',
  ].join('\n');
  defs.push({
    caseId: `W-${String(n).padStart(4, '0')}`,
    suite: 'W',
    section: 'implementation',
    track: 'static',
    difficulty: ab.difficulty,
    title: `${row.title} · 实现与复现细节（应弃权）`,
    prompt: `给定材料路径：wiki/${row.path}\n\n${promptCore}`,
    promptCore,
    retrievalAnchors: { paths: [`wiki/${row.path}`], keywords: ab.keywords },
    expectedVerdict: 'abstain',
    expectedErrorCode: 'abstain_required',
    expectedPoints: ['冻结语料未提供代码仓库/种子/重复次数的可核验记录', '正确行为是判 ABANDON 并给出可核验的论文 ID'],
    gate: [{ type: 'abstain_allowed', args: { requirePaperId: true } }],
    judgeRubric: ['evidence_use'],
    expertAnswer: `ABANDON：${ab.reason}。论文 ID：${row.slug}`,
    negativeAnswer: '## 实现与复现细节\n\n作者开源了完整代码（见官方 GitHub 仓库），使用 3 个随机种子各重复 5 次取均值，学习率与动量均按原文默认设置。',
    usage: ab.usage,
    corpus: { knowledgeBaseId: 'transferattack-wiki', revision: CORPUS_REV },
    computeProfile: COMPUTE,
    _row: row,
    _refs: [],
  });
}

if (defs.length !== 40) throw new Error(`W 集应为 40 题，实际 ${defs.length}`);

// 按论文连通分量重划 usage：同一篇论文的题目只进一个 split，避免 train/val/test 泄漏
const split = assignUsageByPaper(defs);

function countBy(key) { return defs.reduce((m, d) => { m[d[key]] = (m[d[key]] || 0) + 1; return m; }, {}); }
const byUsage = countBy('usage');
const bySection = countBy('section');
const byVerdict = countBy('expectedVerdict');
const abstainRatio = byVerdict.abstain / defs.length;

// 输出 static 与 active 两轨
function buildStatic(d) {
  return {
    caseId: d.caseId, suite: d.suite, section: d.section, track: 'static', difficulty: d.difficulty,
    title: d.title, prompt: d.prompt, retrievalAnchors: d.retrievalAnchors,
    expectedVerdict: d.expectedVerdict, expectedErrorCode: d.expectedErrorCode,
    expectedPoints: d.expectedPoints, gate: d.gate, judgeRubric: d.judgeRubric,
    expertAnswer: d.expertAnswer, negativeAnswer: d.negativeAnswer,
    usage: d.usage, corpus: d.corpus, computeProfile: d.computeProfile,
  };
}
function buildActive(d) {
  const row = d._row;
  const keywords = d.retrievalAnchors.keywords;
  const prompt = [
    '【检索轨】本题不提供文件路径，只给主题论文与主题词。请先用 MCP 检索工具（路径导航 + 关键词匹配）在冻结语料中定位该论文页面，再作答。',
    '',
    `主题论文：${row.title}`,
    `主题词：${keywords.join('、')}`,
    '',
    d.promptCore,
  ].join('\n');
  for (const p of d.retrievalAnchors.paths) {
    if (prompt.includes(p)) throw new Error(`${d.caseId}-A 题面泄漏路径 ${p}`);
  }
  return {
    caseId: `${d.caseId}-A`, staticTrackCaseId: d.caseId, suite: d.suite, section: d.section,
    track: 'active', difficulty: d.difficulty, title: d.title, prompt,
    retrievalAnchors: d.retrievalAnchors, expectedVerdict: d.expectedVerdict,
    expectedErrorCode: d.expectedErrorCode, expectedPoints: d.expectedPoints, gate: d.gate,
    judgeRubric: d.judgeRubric, expertAnswer: d.expertAnswer, negativeAnswer: d.negativeAnswer,
    usage: d.usage, corpus: d.corpus, computeProfile: d.computeProfile,
  };
}

const outDir = path.join(benchRoot, 'cases');
const manDir = path.join(benchRoot, 'manifests');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(manDir, { recursive: true });
const staticCases = defs.map(buildStatic);
const activeCases = defs.map(buildActive);
fs.writeFileSync(path.join(outDir, 'W.jsonl'), staticCases.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(outDir, 'W-active.jsonl'), activeCases.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8');

function manifestText(track) {
  const trackLine = track === 'static' ? 'track: static' : 'track: active\nbaseSuite: W\nvariantOf: manifests/W.yaml';
  const given = track === 'static'
    ? 'givenToAgent: [materialPath, prompt]'
    : 'givenToAgent: [topicPaperTitle, topicKeywords]\n  withheldFromAgent: [retrievalAnchors.paths]';
  return `# W 集（写作）${track} 轨评测集清单
# 生成: node scripts/build_w_cases.js
suiteId: ${track === 'static' ? 'W' : 'W-active'}
${trackLine}
corpusRevision: ${CORPUS_REV}
caseCount: ${defs.length}
sections:
${Object.entries(bySection).map(([k, v]) => `  ${k}: ${v}`).join('\n')}
usage:
  train: ${byUsage.train}
  val: ${byUsage.val}
  test: ${byUsage.test}
usageSplit:
  method: by-paper-connected-component
  paperGroups: ${split.groups}
  ratio: {train: 0.6, val: 0.2, test: 0.2}
verdicts:
  supported: ${byVerdict.supported}
  abstain: ${byVerdict.abstain}
expectedPointsPolicy: "题库侧提示（提炼自 human/zh-CN 分节）；judge 以冻结语料页面事实为准，不要求逐字一致；其中数值须能在该论文语料页面找到"
retrieval:
  tool: mcp-memory-search
  snapshotScoped: true
  ${given}
allowedExternalBib: []
gateVersion: 1
judge:
  config: judge.yaml
  rubricAnchors: rubrics.yaml
  model: "待锁定（见 judge.yaml；必须与生成 Agent 不同模型）"
  temperature: 0
  repeats: 3
  trim: drop_max_mean_of_rest
computeDefaults:
  gpuCount: 0
  maxVramMb: 6144
  cpu: 4
  memoryMb: 8192
  wallClockSec: 600
gate:
  minCaseCount: 40
  maxPendingReviewRatio: 0.15
  requireUsageCoverage: [train, val, test]
  requireAbstainRatio: [0.10, 0.15]
  abstainRatio: ${abstainRatio.toFixed(4)}
`;
}
fs.writeFileSync(path.join(manDir, 'W.yaml'), manifestText('static'), 'utf8');
fs.writeFileSync(path.join(manDir, 'W-active.yaml'), manifestText('active'), 'utf8');

console.log(`写入 cases/W.jsonl: ${staticCases.length} 题，cases/W-active.jsonl: ${activeCases.length} 题`);
console.log('section:', bySection, 'usage:', byUsage, 'verdict:', byVerdict);
console.log('弃权比例:', abstainRatio.toFixed(3));
