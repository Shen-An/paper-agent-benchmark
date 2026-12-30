#!/usr/bin/env node
// Stage 2：LLM as Judge 软打分。
// 契约（见 bench-design.md §2.4）：
//   - 只在 gate 全通过（GATE_PASSED）后运行；gate 未过直接沿用 gate 状态，不调 judge
//   - judge 只看：题面、Agent 产物、冻结语料相关页面、rubric 锚点；不给 expertAnswer，不看 gate 结果
//   - 固定模型、温度 0、同题 3 次独立调用；每个维度去掉最宽松（最高）的一次，取其余两次均值
//   - 任一次评分极差 ≥ disagreementThreshold → PENDING_REVIEW，不计入自动指标
// 用法:
//   node run_judge.js --cases cases/C.jsonl --answers ans.jsonl --corpus <语料目录>
//   node run_judge.js ... --mock         # 不调模型，用固定桩验证打分/汇总管线
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('./run_gates.js');

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const benchRoot = path.resolve(__dirname, '..');
const casesFile = opt('cases');
const answersFile = opt('answers');
const corpusDir = opt('corpus');
const judgeFile = opt('judge', path.join(benchRoot, 'judge.yaml'));
const outFile = opt('out');
const mock = argv.includes('--mock');
if (!casesFile || !answersFile || !corpusDir) {
  console.error('用法: node run_judge.js --cases <jsonl> --answers <jsonl> --corpus <语料目录> [--judge judge.yaml] [--mock] [--out out.jsonl]');
  process.exit(2);
}

// ---------- 极简 YAML（judge.yaml 的标量 + rubrics.yaml 的 dimensions 两/三层结构） ----------
function parseScalars(text) {
  const doc = {};
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    const m = raw.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    else if (v === 'null' || v === '') v = null;
    else if (v === 'true') v = true;
    else if (v === 'false') v = false;
    else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    doc[m[1]] = v;
  }
  return doc;
}
function parseRubrics(text) {
  const dims = {};
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    const m2 = raw.match(/^  ([a-z_]+):\s*$/);
    if (m2) { cur = m2[1]; dims[cur] = {}; continue; }
    const m4 = raw.match(/^    ([a-z0-9]+):\s*(.+)$/);
    if (m4 && cur) dims[cur][m4[1]] = m4[2].trim();
  }
  return dims;
}

const judgeCfg = parseScalars(fs.readFileSync(judgeFile, 'utf8'));
const rubricsPath = path.join(path.dirname(judgeFile), judgeCfg.rubrics || 'rubrics.yaml');
const rubrics = parseRubrics(fs.readFileSync(rubricsPath, 'utf8'));

const model = judgeCfg.model || process.env.BENCH_JUDGE_MODEL || null;
const baseUrl = (process.env.BENCH_JUDGE_BASE_URL || (judgeCfg.baseUrl && judgeCfg.baseUrl.startsWith('${') ? '' : judgeCfg.baseUrl) || '').replace(/\/$/, '');
const apiKey = process.env[judgeCfg.apiKeyEnv || 'BENCH_JUDGE_API_KEY'] || '';

if (!mock && (!model || !baseUrl || !apiKey)) {
  console.error('Judge 未配置完整：需要 judge.yaml 的 model（或 BENCH_JUDGE_MODEL）、BENCH_JUDGE_BASE_URL、BENCH_JUDGE_API_KEY。');
  console.error('model 当前为空属于「待锁定」——必须与生成 Agent 不同模型，锁定后写入 judge.yaml。');
  process.exit(2);
}

const cases = fs.readFileSync(casesFile, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
const answers = new Map();
for (const l of fs.readFileSync(answersFile, 'utf8').split(/\r?\n/).filter(l => l.trim())) {
  const o = JSON.parse(l);
  answers.set(o.caseId, o.answer);
}

function buildMessages(c, answer) {
  const dims = c.judgeRubric || [];
  const rubricText = dims.map((d) => {
    const r = rubrics[d] || {};
    return [`维度 ${d}（${r.label || d}）`, `0 分: ${r.s0 || ''}`, `1 分: ${r.s1 || ''}`, `2 分: ${r.s2 || ''}`, `3 分: ${r.s3 || ''}`].join('\n');
  }).join('\n\n');
  const maxChars = Number(judgeCfg.maxCorpusChars || 6000);
  const corpus = G.caseTexts(c).join('\n').slice(0, maxChars);
  const user = [
    '【题面】', c.prompt,
    '', '【冻结语料页面节选】', corpus || '（无）',
    '', '【评分维度与锚点】', rubricText,
    '', '【待评产物】', answer,
    '', `只输出 JSON：{"scores":{"维度":0|1|2|3},"reasons":{"维度":"一句理由"},"quotes":{"维度":"产物中的原句片段"}}`,
  ].join('\n');
  return [
    { role: 'system', content: '你是论文写作与引用核验的评审。只依据题面、产物和冻结语料页面按锚点打分，不引入外部知识，不猜测参考答案。' },
    { role: 'user', content: user },
  ];
}

function parseJudgeJson(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) t = t.slice(i, j + 1);
  const o = JSON.parse(t);
  if (!o || typeof o.scores !== 'object') throw new Error('缺少 scores');
  return o;
}

async function callJudge(messages) {
  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, temperature: Number(judgeCfg.temperature || 0), messages }),
  });
  if (!resp.ok) throw new Error(`judge HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = await resp.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return parseJudgeJson(content);
}

async function mockJudge(c) {
  const dims = c.judgeRubric || [];
  const scores = {}, reasons = {}, quotes = {};
  for (const d of dims) { scores[d] = 2; reasons[d] = 'mock 固定桩'; quotes[d] = ''; }
  return { scores, reasons, quotes };
}

function trimmedScore(values) {
  // 去掉最宽松（最高）的一次，取其余两次均值；返回 {score, spread}
  const spread = Math.max(...values) - Math.min(...values);
  const sorted = [...values].sort((a, b) => a - b);
  const rest = sorted.slice(0, sorted.length - 1);
  const mean = rest.reduce((a, b) => a + b, 0) / rest.length;
  return { score: Number(mean.toFixed(3)), spread };
}

async function main() {
  const results = [];
  const counts = {};
  for (const c of cases) {
    const ans = answers.get(c.caseId);
    const gate = G.evaluateCase(c, ans === undefined ? '' : ans);
    if (gate.status !== 'GATE_PASSED') {
      results.push({ caseId: c.caseId, status: gate.status, gateReasons: gate.reasons });
      counts[gate.status] = (counts[gate.status] || 0) + 1;
      continue;
    }
    const dims = c.judgeRubric || [];
    const runs = [];
    let err = null;
    try {
      const messages = buildMessages(c, ans);
      for (let i = 0; i < Number(judgeCfg.repeats || 3); i++) {
        runs.push(mock ? await mockJudge(c) : await callJudge(messages));
      }
    } catch (e) { err = e; }
    if (err) {
      results.push({ caseId: c.caseId, status: 'ERROR', detail: String(err.message || err).slice(0, 300) });
      counts.ERROR = (counts.ERROR || 0) + 1;
      continue;
    }
    const perDim = {};
    let maxSpread = 0;
    for (const d of dims) {
      const vals = runs.map((r) => Number(r.scores[d]));
      if (vals.some((v) => !Number.isFinite(v))) {
        err = new Error(`维度 ${d} 分数缺失或非数字`);
        break;
      }
      const { score, spread } = trimmedScore(vals);
      perDim[d] = { score, spread, raw: vals, reason: (runs[0].reasons || {})[d] || '' };
      maxSpread = Math.max(maxSpread, spread);
    }
    if (err) {
      results.push({ caseId: c.caseId, status: 'ERROR', detail: String(err.message || err).slice(0, 300) });
      counts.ERROR = (counts.ERROR || 0) + 1;
      continue;
    }
    const status = maxSpread >= Number(judgeCfg.disagreementThreshold || 2) ? 'PENDING_REVIEW' : 'PASS';
    const overall = Number((dims.reduce((a, d) => a + perDim[d].score, 0) / Math.max(dims.length, 1)).toFixed(3));
    results.push({
      caseId: c.caseId, status, gateStatus: 'GATE_PASSED', maxSpread,
      overall, overallNormalized: Number((overall / 3).toFixed(3)), dims: perDim,
    });
    counts[status] = (counts[status] || 0) + 1;
  }
  console.log('judge 结果:', results.length, '题', JSON.stringify(counts));
  if (outFile) fs.writeFileSync(outFile, results.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

main().catch((e) => { console.error(e); process.exit(1); });
