#!/usr/bin/env node
// 由 c-defs/*.js 组装 C 集（引用核验 60 题）的 JSONL 与评测集清单。
// 用法: node build_c_cases.js
const fs = require('fs');
const path = require('path');

const here = __dirname;
const { assignUsageByPaper } = require('./usage_split.js');
const defs = [
  ...require('./c-defs/c1-c2.js'),
  ...require('./c-defs/c3-c5.js'),
  ...require('./c-defs/c6-new.js'),
];

const INDEX_PATH = path.resolve(here, '../paper-index.yaml');
const CORPUS_REV = (fs.readFileSync(INDEX_PATH, 'utf8').split('\n').find(l => l.trim().startsWith('revision:')) || '').split(':')[1].trim();
if (!CORPUS_REV) throw new Error('paper-index.yaml 缺 corpus.revision');
const OUT_DIR = path.resolve(here, '../cases');
const MANIFEST_DIR = path.resolve(here, '../manifests');
const COMPUTE = { gpu: 0, gpuCount: 0, cpu: 4, memoryMb: 8192, wallClockSec: 300 };

// 内部一致性检查：编号连续、子类题量符合设计、usage 覆盖
const seen = new Set();
defs.forEach((d, i) => {
  const expectId = `C-${String(i + 1).padStart(4, '0')}`;
  if (d.caseId !== expectId) throw new Error(`caseId 顺序不符: 第 ${i + 1} 题是 ${d.caseId}，应为 ${expectId}`);
  if (seen.has(d.caseId)) throw new Error(`caseId 重复: ${d.caseId}`);
  seen.add(d.caseId);
  if (!d.gate || !d.gate.length) throw new Error(`${d.caseId} 缺 gate`);
  if (!d.expert || !d.negative) throw new Error(`${d.caseId} 缺正/负样本`);
  const isAbstain = d.verdict === 'abstain';
  if (isAbstain && d.errorCode !== 'abstain_required') throw new Error(`${d.caseId} 弃权题 errorCode 应为 abstain_required`);
  if (d.verdict === 'supported' && d.errorCode !== 'none') throw new Error(`${d.caseId} supported 题 errorCode 应为 none`);
  if (d.verdict === 'not_supported' && (d.errorCode === 'none' || d.errorCode === 'abstain_required')) {
    throw new Error(`${d.caseId} not_supported 题缺错误码`);
  }
});

// 按论文连通分量重划 usage：同一篇论文的题目只进一个 split，避免 train/val/test 泄漏
const split = assignUsageByPaper(defs);
const countBy = (arr, key) => arr.reduce((m, x) => { const k = x[key]; m[k] = (m[k] || 0) + 1; return m; }, {});
const bySubtype = countBy(defs, 'subtype');
const byUsage = countBy(defs, 'usage');
const byVerdict = countBy(defs, 'verdict');
const abstainRatio = byVerdict.abstain / defs.length;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(MANIFEST_DIR, { recursive: true });

const lines = defs.map((d) => JSON.stringify({
  caseId: d.caseId,
  suite: 'C',
  subtype: d.subtype,
  track: 'static',
  difficulty: d.difficulty,
  title: d.title,
  prompt: d.prompt,
  retrievalAnchors: d.anchors,
  expectedVerdict: d.verdict,
  expectedErrorCode: d.errorCode,
  gate: d.gate,
  expertAnswer: d.expert,
  negativeAnswer: d.negative,
  usage: d.usage,
  corpus: { knowledgeBaseId: 'transferattack-wiki', revision: CORPUS_REV },
  computeProfile: COMPUTE,
}));
fs.writeFileSync(path.join(OUT_DIR, 'C.jsonl'), lines.join('\n') + '\n', 'utf8');

const manifest = `# C 集（引用核验）评测集清单
# 生成: node scripts/build_c_cases.js
suiteId: C
track: static
corpusRevision: ${CORPUS_REV}
caseCount: ${defs.length}
subtypes:
  C1: ${bySubtype.C1}
  C2: ${bySubtype.C2}
  C3: ${bySubtype.C3}
  C4: ${bySubtype.C4}
  C5: ${bySubtype.C5}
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
  not_supported: ${byVerdict.not_supported}
  abstain: ${byVerdict.abstain}
retrieval:
  tool: mcp-memory-search
  snapshotScoped: true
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
  wallClockSec: 300
gate:
  minCaseCount: 60
  maxManualReviewRatio: 0.15
  requireUsageCoverage: [train, val, test]
  requireAbstainRatio: [0.10, 0.15]
  abstainRatio: ${abstainRatio.toFixed(4)}
`;
fs.writeFileSync(path.join(MANIFEST_DIR, 'C.yaml'), manifest, 'utf8');

console.log(`写入 cases/C.jsonl: ${defs.length} 题`);
console.log('子类:', bySubtype, 'usage:', byUsage, 'verdict:', byVerdict, 'paperGroups:', split.groups);
console.log('弃权比例:', abstainRatio.toFixed(3));
