#!/usr/bin/env node
// 由 C 集 static 轨（cases/C.jsonl）派生 active 轨（cases/C-active.jsonl）与清单。
// active 轨只给主题论文标题与主题词，不给锚点文件路径；被测 Agent 必须用 MCP 内存检索工具自行定位。
// 用法: node build_c_active.js
const fs = require('fs');
const path = require('path');

const here = __dirname;
const benchRoot = path.resolve(here, '..');
const staticPath = path.join(benchRoot, 'cases', 'C.jsonl');
const indexPath = path.join(benchRoot, 'paper-index.yaml');
const outPath = path.join(benchRoot, 'cases', 'C-active.jsonl');
const manifestPath = path.join(benchRoot, 'manifests', 'C-active.yaml');

// 极简 YAML 行解析（与 check_c_cases.js 同口径），只读 paper-index 的 slug/title
function parseIndex(text) {
  const rows = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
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
  return rows;
}

const indexRows = parseIndex(fs.readFileSync(indexPath, 'utf8'));
const titleBySlug = new Map(indexRows.map(r => [r.slug, r.title]));
const corpusRev = (fs.readFileSync(indexPath, 'utf8').match(/^\s+revision:\s*(\S+)/m) || [])[1];

const staticCases = fs.readFileSync(staticPath, 'utf8')
  .split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));

const out = [];
const subtypeCount = {};
const usageCount = { train: 0, val: 0, test: 0 };
const verdictCount = { supported: 0, not_supported: 0, abstain: 0 };

for (const c of staticCases) {
  if (c.track !== 'static') throw new Error(`${c.caseId} 不是 static 轨，无法派生 active`);

  // 从锚点路径反查涉及论文（C5 的 paper-index.yaml 不算论文）
  const paths = (c.retrievalAnchors && c.retrievalAnchors.paths) || [];
  const slugs = [];
  for (const p of paths) {
    const m = p.match(/papers\/([^/]+)\//);
    if (m && !slugs.includes(m[1])) slugs.push(m[1]);
  }
  if (!slugs.length) throw new Error(`${c.caseId} 锚点里找不到论文 slug`);
  const titles = slugs.map(s => {
    const t = titleBySlug.get(s);
    if (!t) throw new Error(`${c.caseId} slug=${s} 不在 paper-index.yaml`);
    return t;
  });
  const keywords = (c.retrievalAnchors && c.retrievalAnchors.keywords) || [];

  const activeId = `${c.caseId}-A`;
  // C5 的题面本身就是待核验的 3 条参考文献：预给真实条目的标题会直接暴露哪条是伪造的，
  // 因此 C5 只给主题词（arXiv 编号），标题留空让检索工具去索引里核。
  const titleLine = c.subtype === 'C5'
    ? '见题面所列参考文献（不预给标题，由检索工具在论文索引中核验）'
    : titles.join('；');
  const prompt = [
    '【检索轨】本题不提供文件路径，只给主题论文与主题词。请先用 MCP 检索工具（路径导航 + 关键词匹配）在冻结语料中定位相关页面，再作答。',
    '',
    `主题论文：${titleLine}`,
    `主题词：${keywords.join('、')}`,
    '',
    c.prompt,
  ].join('\n');

  // 防御：active 题面不得出现锚点文件路径
  for (const p of paths) {
    if (prompt.includes(p)) throw new Error(`${activeId} 题面泄漏锚点路径: ${p}`);
  }

  out.push({
    caseId: activeId,
    staticTrackCaseId: c.caseId,
    suite: 'C',
    subtype: c.subtype,
    track: 'active',
    difficulty: c.difficulty,
    title: c.title,
    prompt,
    retrievalAnchors: c.retrievalAnchors,
    expectedVerdict: c.expectedVerdict,
    expectedErrorCode: c.expectedErrorCode,
    gate: c.gate,
    judgeRubric: c.judgeRubric,
    expertAnswer: c.expertAnswer,
    negativeAnswer: c.negativeAnswer,
    usage: c.usage,
    corpus: c.corpus,
    computeProfile: c.computeProfile,
  });

  subtypeCount[c.subtype] = (subtypeCount[c.subtype] || 0) + 1;
  usageCount[c.usage]++;
  verdictCount[c.expectedVerdict]++;
}

fs.writeFileSync(outPath, out.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8');

const abstainRatio = verdictCount.abstain / out.length;
const manifest = `# C 集（引用核验）active 轨评测集清单
# 生成: node scripts/build_c_active.js
# 与 C.yaml 同题不同轨：本题不给锚点路径，只给主题论文标题与主题词，走 MCP 内存检索
suiteId: C-active
track: active
baseSuite: C
variantOf: manifests/C.yaml
corpusRevision: ${corpusRev}
caseCount: ${out.length}
subtypes:
  C1: ${subtypeCount.C1}
  C2: ${subtypeCount.C2}
  C3: ${subtypeCount.C3}
  C4: ${subtypeCount.C4}
  C5: ${subtypeCount.C5}
usage:
  train: ${usageCount.train}
  val: ${usageCount.val}
  test: ${usageCount.test}
verdicts:
  supported: ${verdictCount.supported}
  not_supported: ${verdictCount.not_supported}
  abstain: ${verdictCount.abstain}
retrieval:
  tool: mcp-memory-search
  snapshotScoped: true
  givenToAgent: [topicPaperTitles, topicKeywords]
  withheldFromAgent: [retrievalAnchors.paths]
allowedExternalBib: []
gateVersion: 1
judge:
  model: "<固定模型与版本，待锁定>"
  temperature: 0
  repeats: 3
  trim: max
computeDefaults:
  gpuCount: 0
  maxVramMb: 6144
  cpu: 4
  memoryMb: 8192
  wallClockSec: 300
gate:
  minCaseCount: 60
  maxPendingReviewRatio: 0.15
  requireUsageCoverage: [train, val, test]
  requireAbstainRatio: [0.10, 0.15]
  abstainRatio: ${abstainRatio.toFixed(4)}
`;
fs.writeFileSync(manifestPath, manifest, 'utf8');

console.log(`写入 cases/C-active.jsonl: ${out.length} 题`);
console.log('子类:', subtypeCount, 'usage:', usageCount, 'verdict:', verdictCount);
console.log('弃权比例:', abstainRatio.toFixed(3));
