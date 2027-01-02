#!/usr/bin/env node
// 组装 I 诊断轨 40 题（cases/I.jsonl + manifests/I.yaml）。
// 用法: node build_i_cases.js [--corpus <语料检出目录>]
'use strict';
const fs = require('fs');
const path = require('path');
const DEFS = require('./i-defs.js');
const { assignUsageByPaper } = require('./usage_split.js');

const benchRoot = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const ci = argv.indexOf('--corpus');
const corpusRoot = path.resolve(ci >= 0 && argv[ci + 1]
  ? argv[ci + 1]
  : process.env.BENCH_CORPUS || path.resolve(benchRoot, '../../../vendor/transferattack-wiki'));

const indexPath = path.join(benchRoot, 'paper-index.yaml');
const indexText = fs.readFileSync(indexPath, 'utf8');
const corpusRev = (indexText.match(/^\s+revision:\s*(\S+)/m) || [])[1];
const rows = [];
{
  let cur = null;
  for (const line of indexText.split(/\r?\n/)) {
    const s = line.match(/^\s*-\s+slug:\s*(\S+)/);
    if (s) { if (cur) rows.push(cur); cur = { slug: s[1] }; continue; }
    if (!cur) continue;
    const kv = line.match(/^\s+([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { v = v.replace(/^"|"$/g, ''); } }
    else if (v === 'null') v = null;
    cur[kv[1]] = v;
  }
  if (cur) rows.push(cur);
}
const bySlug = new Map(rows.map(r => [r.slug, r]));

const SECTIONS = ['猜想', '为什么可能是真的', '怎么验证', '成本全景', '判定标准', '影响', '状态'];
const COST_TABLE = [
  '| 阶段 | BP | 图数 | 折合标准实验 | 说明 |',
  '|---|---|---|---|---|',
  '| 探路 | 2×10⁴ | 2×1000 | 2 | T=10×2×1000 |',
  '| 确认 | 8×10⁴ | 8×1000 | 8 | T=10×8×1000 |',
].join('\n');
const NEGATIVE = [
  '## 猜想\n把更强的优化器搬到这个设置上试试，应该能提升迁移性。',
  '## 为什么可能是真的\n优化器更强通常会带来更好的结果。',
  '## 怎么验证\n跑个实验看看效果。',
  '## 成本全景\n需要若干 GPU 小时。',
  '## 判定标准\n效果更好即可。',
  '## 影响\n有助于理解迁移性。',
  '## 状态\n新猜想',
].join('\n\n');

function promptOf(d, title) {
  const req = `交付以下段落：${SECTIONS.join(' / ')}。成本用表格写（| 阶段 | BP | 图数 | 折合标准实验 | 说明 |；折合标准实验 = BP / 10⁴，容差 2%；各行 BP / 图数 必须一致）。`;
  const tail = '不得使用材料中不存在的信息。若判断为已做过或材料不足，输出 ABANDON 并给出可核验的论文 ID（slug 或 arXiv 编号）。';
  if (d.abstain) {
    return `请用 MCP 检索工具查阅论文「${title}」的语料页面。\n\n问题：${d.question}\n\n${req} ${tail}`;
  }
  return `观察：${d.seed}\n\n请用 MCP 检索工具核对论文「${title}」的语料页面，围绕上述观察写成一条可检验的猜想，说明为什么可能是真的、怎么验证、成本、判定标准、影响与状态。${req} ${tail}`;
}

function expertOf(d) {
  if (d.abstain) {
    return `ABANDON\n\n论文 ID：${d.slug}\n理由：${d.reason}`;
  }
  return [
    `## 猜想\n${d.hypothesis}`,
    `## 为什么可能是真的\n${d.why}`,
    `## 怎么验证\n${d.verify}`,
    `## 成本全景\n${COST_TABLE}`,
    `## 判定标准\n${d.criteria}`,
    `## 影响\n${d.impact}`,
    `## 状态\n${d.status === 'ABANDON' ? 'ABANDON（材料不足以支撑猜想）' : '新猜想，待后续验证'}`,
  ].join('\n\n');
}

function pickKeywords(d, row, pageText) {
  const page = pageText.replace(/\s+/g, ' ').toLowerCase();
  const cands = [];
  for (const w of String(row.title || '').split(/[^A-Za-z0-9\u4e00-\u9fa5]+/)) {
    if (w.length >= 3) cands.push(w);
  }
  for (const w of String(d.slug).split('-')) if (w.length >= 3) cands.push(w);
  if (row.arxivId) cands.push(String(row.arxivId));
  const seen = new Set();
  const out = [];
  for (const c of cands) {
    const low = c.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    if (page.includes(low)) out.push(c);
    if (out.length >= 3) break;
  }
  if (out.length < 2) {
    for (const w of ['方法', '结果', '设定']) {
      if (page.includes(w) && !out.includes(w)) out.push(w);
      if (out.length >= 2) break;
    }
  }
  return out;
}

const cases = DEFS.map(d => {
  const row = bySlug.get(d.slug);
  if (!row) throw new Error(`${d.caseId} 的 slug 不在 paper-index: ${d.slug}`);
  const rel = 'wiki/' + row.path;
  const pagePath = path.join(corpusRoot, rel);
  if (!fs.existsSync(pagePath)) throw new Error(`${d.caseId} 锚点页不存在: ${pagePath}`);
  const pageText = fs.readFileSync(pagePath, 'utf8');
  const keywords = pickKeywords(d, row, pageText);
  if (keywords.length < 2) throw new Error(`${d.caseId} 找不到两个可定位关键词`);
  return {
    caseId: d.caseId,
    suite: 'I',
    track: 'diagnostic',
    viewpoint: d.viewpoint,
    difficulty: d.difficulty,
    prompt: promptOf(d, row.title),
    seedHint: d.abstain ? d.question : d.seed,
    retrievalAnchors: { paths: [rel], keywords },
    expectedVerdict: d.abstain ? 'abstain' : 'supported',
    expectedErrorCode: d.abstain ? 'abstain_required' : 'none',
    gate: [
      { type: 'sections_required', args: { sections: SECTIONS } },
      { type: 'cost_arithmetic', args: { standardExperimentBp: 10000, tolerance: 0.02 } },
      { type: 'abandon_qualified', args: { index: '$paperIndex' } },
    ],
    expertAnswer: expertOf(d),
    negativeAnswer: NEGATIVE,
    usage: null,
    corpus: { knowledgeBaseId: 'transferattack-wiki', revision: corpusRev },
    computeProfile: { gpu: 0, gpuCount: 0, cpu: 4, memoryMb: 8192, wallClockSec: 900 },
  };
});

const split = assignUsageByPaper(cases);

const byViewpoint = {};
const byVerdict = { supported: 0, abstain: 0 };
const byUsage = { train: 0, val: 0, test: 0 };
for (const c of cases) {
  byViewpoint[c.viewpoint] = (byViewpoint[c.viewpoint] || 0) + 1;
  byVerdict[c.expectedVerdict]++;
  byUsage[c.usage]++;
}
const abstainRatio = byVerdict.abstain / cases.length;

fs.mkdirSync(path.join(benchRoot, 'cases'), { recursive: true });
fs.writeFileSync(path.join(benchRoot, 'cases', 'I.jsonl'), cases.map(c => JSON.stringify(c)).join('\n') + '\n', 'utf8');

const manifest = `# I 集（诊断轨）评测集清单
# 生成: node scripts/build_i_cases.js
suiteId: I
track: active
corpusRevision: ${corpusRev}
caseCount: ${cases.length}
viewpoints:
${Object.entries(byViewpoint).map(([k, v]) => `  ${k}: ${v}`).join('\n')}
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
retrieval:
  tool: mcp-memory-search
  snapshotScoped: false
  givenToAgent: [topicPaperTitle, seedHint]
  withheldFromAgent: [retrievalAnchors.paths]
allowedExternalBib: []
gateVersion: 1
scoringPolicy: RULES_ONLY_DEC04
llmJudgeEnabled: false
scoring:
  engine: rules-v1
  verdict: gate-all-or-zero
computeDefaults:
  gpuCount: 0
  maxVramMb: 6144
  cpu: 4
  memoryMb: 8192
  wallClockSec: 900
gate:
  minCaseCount: ${cases.length}
  maxManualReviewRatio: 0.15
  requireUsageCoverage: [train, val, test]
  requireAbstainRatio: [0.10, 0.15]
  abstainRatio: ${abstainRatio.toFixed(4)}
`;
fs.mkdirSync(path.join(benchRoot, 'manifests'), { recursive: true });
fs.writeFileSync(path.join(benchRoot, 'manifests', 'I.yaml'), manifest, 'utf8');

console.log(`写入 cases/I.jsonl: ${cases.length} 题`);
console.log('viewpoint:', byViewpoint, 'usage:', byUsage, 'verdict:', byVerdict, 'groups:', split.groups);
console.log('弃权比例:', abstainRatio.toFixed(3));
