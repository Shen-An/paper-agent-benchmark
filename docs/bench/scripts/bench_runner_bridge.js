#!/usr/bin/env node
// bench 结果桥接器：把 run_gates.js 的逐例结果转成平台可写入 case_results 的 JSON。
// 不依赖平台 Java 代码；平台 Worker 只需把 Agent 产物落成 answers.jsonl 后调用本脚本。
//
// 用法:
//   node bench_runner_bridge.js --cases cases/C.jsonl --corpus <语料目录> --answers answers.jsonl --out platform-results.json
//   node bench_runner_bridge.js --cases it-cases-t1.jsonl --corpus <目录> --answers answers.jsonl --out r.json
//
// 映射（RULES_ONLY_DEC04，0 次 LLM 调用）:
//   PASSED      -> PASSED   (score=1)
//   GATE_FAILED -> FAILED   (score=0)
//   SKIPPED     -> NOT_RUN  （answers.jsonl 里没有该 caseId，或产物为空）
//   ERROR       -> INFRA_ERROR
// 另输出 manualReview 标记（§2.4 人工复核队列），不改自动 verdict。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const here = __dirname;
const benchRoot = path.resolve(here, '..');
const argv = process.argv.slice(2);
function opt(name, def) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
}
const casesFile = opt('cases');
const corpusDir = opt('corpus');
const answersFile = opt('answers');
const outFile = opt('out');
const sampleRate = Number(opt('sample-rate', '0.05'));
if (!casesFile || !corpusDir || !answersFile || !outFile) {
  console.error('用法: node bench_runner_bridge.js --cases <jsonl> --corpus <目录> --answers <jsonl> --out <json>');
  process.exit(2);
}

const cases = fs.readFileSync(casesFile, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
const answers = new Map();
for (const l of fs.readFileSync(answersFile, 'utf8').split(/\r?\n/).filter(l => l.trim())) {
  const o = JSON.parse(l);
  answers.set(o.caseId, o.answer);
}

// 调 run_gates.js 产出逐例结果（其内部会做版本绑定校验）
const tmpOut = path.join(os.tmpdir(), `bench-gates-${process.pid}-${Date.now()}.jsonl`);
const r = spawnSync(process.execPath, [
  path.join(here, 'run_gates.js'),
  '--cases', path.resolve(casesFile),
  '--corpus', path.resolve(corpusDir),
  '--answers', path.resolve(answersFile),
  '--out', tmpOut,
  ...(argv.includes('--allow-unversioned') ? ['--allow-unversioned'] : []),
], { cwd: benchRoot, encoding: 'utf8' });
if (r.status !== 0) {
  process.stderr.write(r.stdout || '');
  process.stderr.write(r.stderr || '');
  console.error(`run_gates.js 失败（exit ${r.status}）`);
  process.exit(r.status || 1);
}
const gateRows = fs.readFileSync(tmpOut, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
fs.unlinkSync(tmpOut);

function normText(s) {
  return String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, '');
}
function pointCoverage(ans, points) {
  if (!Array.isArray(points) || !points.length) return null;
  const a = normText(ans);
  let sum = 0;
  for (const p of points) {
    const t = normText(p);
    if (t.length < 5) { sum += a.includes(t) ? 1 : 0; continue; }
    const grams = [];
    for (let i = 0; i + 5 <= t.length; i++) grams.push(t.slice(i, i + 5));
    const hit = grams.filter(g => a.includes(g)).length;
    sum += grams.length ? hit / grams.length : 0;
  }
  return Number((sum / points.length).toFixed(4));
}
function sectionBody(ans, name) {
  // 逐行扫描取「## <name>」标题到下一个「## 」之间的正文。
  // 注意：不能用 /^##\s*name\s*$([\s\S]*?)(?=^##\s|$)/m —— 多行模式下 $ 也匹配标题行行尾，
  // 惰性捕获会在标题行结束处直接命中空串，导致推导链恒为空（empty_derivation 恒真）。
  const lines = String(ans || '').split(/\r?\n/);
  const head = new RegExp(`^##\\s*${name}\\s*$`);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (head.test(lines[i].trim())) { start = i + 1; break; }
  }
  if (start < 0) return '';
  const out = [];
  for (let i = start; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}
function hash01(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

const VERDICT = { PASSED: 'PASSED', GATE_FAILED: 'FAILED', SKIPPED: 'NOT_RUN', ERROR: 'INFRA_ERROR' };
const rows = [];
const suiteAgg = {};
for (const g of gateRows) {
  const c = cases.find(x => x.caseId === g.caseId) || {};
  const ans = answers.get(g.caseId);
  const review = [];
  if (ans !== undefined && String(ans).trim() && /ABANDON/i.test(ans) && c.expectedVerdict && c.expectedVerdict !== 'abstain') {
    review.push('abstain_on_non_abstain_case');
  }
  // 弃权题（expectedVerdict=abstain）的 expectedPoints 描述的是期望行为（如「应判 ABANDON 并给出论文 ID」），
  // 不是答案里会出现的要点文本，不参与覆盖率判定（否则 8 道 W 弃权题恒被误标）。
  if (c.suite === 'W' && c.expectedVerdict !== 'abstain' && g.status === 'PASSED') {
    const cov = pointCoverage(ans, c.expectedPoints);
    if (cov !== null && cov < 0.5) review.push(`low_point_coverage:${cov}`);
  }
  if (c.track === 'temporal' && g.status === 'PASSED') {
    const body = sectionBody(ans, '推导链');
    if (body.replace(/\s+/g, '').length < 20) review.push('empty_derivation');
  }
  if (sampleRate > 0 && hash01(String(g.caseId)) < sampleRate) review.push('random_sample');

  const verdict = VERDICT[g.status] || 'INFRA_ERROR';
  const score = verdict === 'PASSED' ? 1 : (verdict === 'FAILED' ? 0 : null);
  const row = {
    caseId: g.caseId,
    suite: g.suite,
    verdict,
    autoVerdict: verdict,
    score,
    reason: verdict === 'PASSED' ? '全部确定性 gate 通过' : (g.reasons || []).join('；') || (verdict === 'NOT_RUN' ? '未交付产物' : ''),
    gates: g.gates || [],
    manualReview: review.length > 0,
    manualReviewReasons: review,
  };
  if (g.reward) {
    row.temporalReward = g.reward.temporalReward;
    row.leadTime = g.reward.leadTime;
    row.mechanismHitRate = g.reward.mechanismHitRate;
  }
  rows.push(row);

  const s = suiteAgg[g.suite] || (suiteAgg[g.suite] = { total: 0, PASSED: 0, FAILED: 0, NOT_RUN: 0, INFRA_ERROR: 0 });
  s.total++;
  s[verdict]++;
}

const summary = {
  total: rows.length,
  passed: rows.filter(x => x.verdict === 'PASSED').length,
  failed: rows.filter(x => x.verdict === 'FAILED').length,
  notRun: rows.filter(x => x.verdict === 'NOT_RUN').length,
  infraError: rows.filter(x => x.verdict === 'INFRA_ERROR').length,
  manualReview: rows.filter(x => x.manualReview).length,
  bySuite: suiteAgg,
};
summary.passRate = summary.passed + summary.failed > 0
  ? Number((summary.passed / (summary.passed + summary.failed)).toFixed(4)) : null;

const payload = {
  scoringPolicy: 'RULES_ONLY_DEC04',
  llmJudgeEnabled: false,
  benchVersion: (() => { try { return require('./bench_version.js').readCurrent().benchVersion; } catch { return null; } })(),
  corpusRevision: (() => {
    try {
      const t = fs.readFileSync(path.join(benchRoot, 'paper-index.yaml'), 'utf8');
      return (t.match(/^\s+revision:\s*(\S+)/m) || [])[1] || null;
    } catch { return null; }
  })(),
  casesFile: path.relative(benchRoot, path.resolve(casesFile)).replace(/\\/g, '/'),
  summary,
  results: rows,
};
fs.writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log(`平台结果已写入 ${outFile}: ${JSON.stringify(summary)}`);
