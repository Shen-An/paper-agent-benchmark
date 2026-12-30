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


// 主题词过滤：static 轨的 keywords 里混进了 gate 定位符、正确数值和判定性措辞，
// 直接搬到 active 题面会把答案送给 Agent（如 C-0001-A 主题词含 §4.2，问的正是「是否出自 §4.2」）。
// 规则：定位符相关、非题面出现的数字/章节号、判定性词、答案里才有的限定条件一律剔除；
// 剔除后不足 2 个时用实体名 + 中性词兜底。
function normKw(s) { return String(s || '').replace(/\s+/g, ''); }
function filterTopicKeywords(c, keywords) {
  const locators = (c.gate || []).filter(g => g.type === 'locator_exists').map(g => g.args.locator);
  const required = (c.gate || []).filter(g => g.type === 'scope_preserved').flatMap(g => g.args.required || []);
  const prompt = c.prompt || '';
  const verdictWords = /未报告|未报|待核|没有|不对等|不存在|无证据|缺/;
  const out = [];
  for (const k of keywords) {
    const nk = normKw(k);
    if (!nk) continue;
    if (locators.some(l => { const nl = normKw(l); return nl.includes(nk) || nk.includes(nl); })) continue;
    if (/^§/.test(k) && !prompt.includes(k)) continue;
    if (/\d/.test(k) && !prompt.includes(k)) continue;           // 题面没出现过的数字（含正确答案/章节号）
    if (verdictWords.test(k)) continue;                          // 判定性措辞
    if (required.some(r => normKw(r) === nk) && !prompt.includes(k)) continue;
    if (out.some(x => normKw(x) === nk)) continue;
    out.push(k);
  }
  if (out.length < 2) {
    const entities = (c.gate || []).filter(g => g.type === 'entity_exists').flatMap(g => g.args.entities || []);
    // 兜底用页面里确实存在的中性节名（digest 的「设定」「结果」两节）
    const neutrals = c.subtype === 'C5' ? ['论文索引'] : ['设定', '结果'];
    for (const x of [...entities, ...neutrals]) {
      if (out.length >= 2) break;
      if (!out.includes(x)) out.push(x);
    }
  }
  return out;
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
  const keywords = filterTopicKeywords(c, (c.retrievalAnchors && c.retrievalAnchors.keywords) || []);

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

  // 防御：active 题面不得出现锚点文件路径，主题词不得含 gate 定位符
  for (const p of paths) {
    if (prompt.includes(p)) throw new Error(`${activeId} 题面泄漏锚点路径: ${p}`);
  }
  const locs = (c.gate || []).filter(g => g.type === 'locator_exists').map(g => normKw(g.args.locator));
  for (const k of keywords) {
    for (const l of locs) {
      if (l.includes(normKw(k)) || normKw(k).includes(l)) throw new Error(`${activeId} 主题词「${k}」泄漏定位符 ${l}`);
    }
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
    retrievalAnchors: { ...c.retrievalAnchors, keywords },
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
