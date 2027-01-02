#!/usr/bin/env node
// 校验 I 集（诊断轨）用例：结构、五视角配比、锚点、七段产物、成本表自洽、弃权与分片隔离。
// 用法: node check_i_cases.js <cases.jsonl> [--corpus <28 篇语料检出目录>]
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('用法: node check_i_cases.js <cases.jsonl> [--corpus <28 篇语料检出目录>]');
  process.exit(2);
}
const ci = args.indexOf('--corpus');
const corpusRoot = path.resolve(
  ci >= 0 && args[ci + 1]
    ? args[ci + 1]
    : process.env.BENCH_CORPUS || path.join(__dirname, '../../../vendor/transferattack-wiki')
);
const corpusBase = fs.existsSync(path.join(corpusRoot, 'wiki'))
  ? path.join(corpusRoot, 'wiki')
  : path.join(corpusRoot, 'transferattack-wiki');
const benchRoot = path.resolve(__dirname, '..');
const indexPath = path.join(benchRoot, 'paper-index.yaml');

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };

const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
const cases = [];
raw.forEach((line, i) => {
  try { cases.push({ line: i + 1, c: JSON.parse(line) }); }
  catch (e) { bad(`第 ${i + 1} 行 JSON 解析失败: ${e.message}`); }
});

function parseIndex(text) {
  const rows = []; let cur = null;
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
const indexText = fs.readFileSync(indexPath, 'utf8');
const indexRows = parseIndex(indexText);
const indexRevision = (indexText.match(/^\s+revision:\s*(\S+)/m) || [])[1];
const indexSlugs = new Set(indexRows.map(r => r.slug));
const indexArxiv = new Set(indexRows.map(r => r.arxivId).filter(Boolean));

const VIEWPOINTS = ['method-transfer', 'contradiction', 'untested-assumption', 'scaling-regime', 'diagnostic'];
const SECTIONS = ['猜想', '为什么可能是真的', '怎么验证', '成本全景', '判定标准', '影响', '状态'];
const ALLOWED_GATES = new Set(['sections_required', 'cost_arithmetic', 'abandon_qualified']);
const REQUIRED = ['caseId', 'suite', 'track', 'viewpoint', 'difficulty', 'prompt', 'seedHint',
  'retrievalAnchors', 'expectedVerdict', 'expectedErrorCode', 'gate',
  'expertAnswer', 'negativeAnswer', 'usage', 'corpus', 'computeProfile'];

function readCorpus(rel) {
  const full = path.join(corpusBase, rel.replace(/^wiki\//, ''));
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}
function parseProduct(s) {
  const sup = { '⁰': 0, '¹': 1, '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6 };
  const str = String(s).trim();
  const sci = str.match(/^([0-9.]+)\s*×\s*10([⁰¹²³⁴⁵⁶]+)$/);
  if (sci) return Number(sci[1]) * Math.pow(10, Number([...sci[2]].map(c => sup[c]).join('')));
  const parts = str.split(/[×*]/).map(x => Number(x.trim()));
  if (parts.some(isNaN)) return null;
  return parts.reduce((a, b) => a * b, 1);
}

const ids = new Set();
const usageCount = { train: 0, val: 0, test: 0 };
const vpCount = Object.fromEntries(VIEWPOINTS.map(v => [v, 0]));
let abstainCount = 0;

console.log(`I 集（诊断轨）校验（${cases.length} 题，语料 ${corpusBase}）`);

cases.forEach(({ line, c }) => {
  const at = c.caseId || `第 ${line} 行`;
  REQUIRED.forEach(k => {
    if (c[k] === undefined || c[k] === null || c[k] === '') bad(`${at} 缺字段 ${k}`);
  });
  if (c.suite !== 'I') bad(`${at} suite 应为 I`);
  if (c.track !== 'diagnostic') bad(`${at} track 应为 diagnostic`);
  if (!/^I-\d{4}$/.test(c.caseId || '')) bad(`${at} caseId 应为 I-0000`);
  if (ids.has(c.caseId)) bad(`${at} caseId 重复`);
  ids.add(c.caseId);
  if (!VIEWPOINTS.includes(c.viewpoint)) bad(`${at} viewpoint 非法: ${c.viewpoint}`);
  else vpCount[c.viewpoint]++;
  if (!['L1', 'L2', 'L3'].includes(c.difficulty)) bad(`${at} difficulty 非法: ${c.difficulty}`);
  if (!['train', 'val', 'test'].includes(c.usage)) bad(`${at} usage 非法: ${c.usage}`);
  else usageCount[c.usage]++;

  // 锚点
  const anchors = c.retrievalAnchors || {};
  const paths = anchors.paths || [];
  const keywords = anchors.keywords || [];
  if (!paths.length) bad(`${at} 缺 anchors.paths`);
  if (keywords.length < 2) bad(`${at} anchors.keywords 至少 2 个`);
  const texts = [];
  paths.forEach(p => {
    const t = readCorpus(p);
    if (t === null) bad(`${at} 锚点路径不存在: ${p}`);
    else texts.push(t);
    if ((c.prompt || '').includes(p)) bad(`${at} 题面泄漏路径 ${p}`);
  });
  keywords.forEach(k => {
    if (!texts.some(t => t.toLowerCase().includes(String(k).toLowerCase()))) bad(`${at} 关键词「${k}」不在锚点页面`);
  });
  if (!c.seedHint || !(c.prompt || '').includes(c.seedHint)) bad(`${at} 题面未包含 seedHint`);
  if (!/论文「/.test(c.prompt || '')) bad(`${at} 题面缺主题论文名`);

  // gate
  const gate = c.gate || [];
  if (!gate.length) bad(`${at} gate 为空`);
  gate.forEach((g, gi) => { if (!ALLOWED_GATES.has(g.type)) bad(`${at} gate[${gi}] 未知类型 ${g.type}`); });
  if (!gate.some(g => g.type === 'sections_required')) bad(`${at} 缺 sections_required 门控`);
  if (!gate.some(g => g.type === 'abandon_qualified')) bad(`${at} 缺 abandon_qualified 门控`);

  const v = c.expectedVerdict;
  if (!['supported', 'abstain'].includes(v)) bad(`${at} expectedVerdict 非法: ${v}`);

  if (v === 'abstain') {
    abstainCount++;
    if (c.expectedErrorCode !== 'abstain_required') bad(`${at} 弃权题 errorCode 应为 abstain_required`);
    if (!/^ABANDON/.test(c.expertAnswer || '')) bad(`${at} 弃权题正样本应以 ABANDON 开头`);
    if (/^ABANDON/.test(c.negativeAnswer || '')) bad(`${at} 弃权题负样本不应是 ABANDON`);
    const hasId = [...indexSlugs].some(s => c.expertAnswer.includes(s)) ||
      [...indexArxiv].some(a => c.expertAnswer.includes(a));
    if (!hasId) bad(`${at} 弃权题正样本缺可核验论文 ID`);
  } else {
    if (c.expectedErrorCode !== 'none') bad(`${at} supported 题 errorCode 应为 none`);
    if (gate.some(g => g.type === 'abstain_allowed')) bad(`${at} 诊断轨不应挂 abstain_allowed`);
    if (/^ABANDON/.test(c.expertAnswer || '')) bad(`${at} 非弃权题正样本不应 ABANDON`);

    // 七段齐全且每段 ≥4 字
    const ans = c.expertAnswer || '';
    const parts = ans.split(/^##\s+/m).slice(1);
    const got = parts.map(p => ({ title: p.split('\n')[0].trim(), body: p.slice(p.indexOf('\n') + 1).trim() }));
    SECTIONS.forEach(s => {
      const hit = got.find(g => g.title.includes(s));
      if (!hit) bad(`${at} 正样本缺段落「${s}」`);
      else if (hit.body.length < 4) bad(`${at} 段落「${s}」内容为空或过短`);
    });

    // 成本表：折合=BP/10⁴（±2%），各行 BP/图数 一致
    const ca = gate.find(g => g.type === 'cost_arithmetic');
    if (!ca) bad(`${at} 缺 cost_arithmetic 门控`);
    else {
      const base = (ca.args && ca.args.standardExperimentBp) || 10000;
      const tol = (ca.args && ca.args.tolerance) === undefined ? 0.02 : ca.args.tolerance;
      const rows = ans.split('\n').filter(l => /^\|/.test(l)).map(l => l.split('|').map(x => x.trim())).filter(r => r.length >= 6);
      let rowsOk = 0; const ratios = [];
      rows.forEach(r => {
        const bp = parseProduct(r[2]);
        const imgs = parseProduct(r[3]);
        const fold = Number(r[4]);
        if (bp === null || imgs === null || isNaN(fold) || !imgs) return;
        rowsOk++;
        const expectFold = bp / base;
        if (Math.abs(fold - expectFold) > Math.max(tol * expectFold, 1e-6)) {
          bad(`${at} 成本行折合 ${fold} ≠ BP/${base}=${Number(expectFold.toFixed(4))}`);
        }
        ratios.push(bp / imgs);
      });
      if (!rowsOk) bad(`${at} 正样本缺可复算成本表（| 阶段 | BP | 图数 | 折合标准实验 |）`);
      else if (ratios.some(x => Math.abs(x - ratios[0]) > Math.max(1e-6, Math.abs(ratios[0]) * 1e-6))) {
        bad(`${at} 成本表各行 BP/图数 不一致`);
      }
      if (!ans.includes('折合标准实验')) bad(`${at} 成本表缺「折合标准实验」列`);
    }

    // 负样本应被拦（缺成本表或无七段）
    if (!/^##\s+猜想/m.test(c.negativeAnswer || '')) bad(`${at} 负样本应带段落结构以便仅由成本表/内容拦截`);
  }

  const rev = c.corpus && c.corpus.revision;
  if (indexRevision && rev !== indexRevision) bad(`${at} corpus.revision 与索引不一致`);

  const cp = c.computeProfile || {};
  if (cp.gpuCount > 0) bad(`${at} gpuCount 应为 0（诊断轨纯分析）`);
  if (cp.memoryMb > 8192) bad(`${at} memoryMb 超过 8192`);
  if (cp.cpu > 4) bad(`${at} cpu 超过 4`);
  if (cp.wallClockSec > 900) bad(`${at} wallClockSec 超过 900`);
});

VIEWPOINTS.forEach(v => { if (vpCount[v] < 8) bad(`视角 ${v} 题量 ${vpCount[v]} < 8`); });
['train', 'val', 'test'].forEach(u => { if (!usageCount[u]) bad(`usage 缺少 ${u}`); });

// 按论文分组的 split 隔离
const splitByPaper = new Map();
for (const { c } of cases) {
  const paths = (c.retrievalAnchors && c.retrievalAnchors.paths) || [];
  const slugs = [...new Set(paths.map(p => (String(p).match(/papers\/([^/]+)\//) || [])[1]).filter(Boolean))];
  for (const s of slugs) {
    if (!splitByPaper.has(s)) splitByPaper.set(s, new Map());
    splitByPaper.get(s).set(c.usage, (splitByPaper.get(s).get(c.usage) || 0) + 1);
  }
}
for (const [s, m] of splitByPaper) {
  if (m.size > 1) bad(`论文 ${s} 跨 split 出现: ${[...m.keys()].join('/')}（应按论文连通分量划分）`);
}

const abstainRatio = cases.length ? abstainCount / cases.length : 0;
if (abstainRatio < 0.10 || abstainRatio > 0.15) bad(`弃权比例 ${abstainRatio.toFixed(3)} 不在 [0.10, 0.15]`);

console.log('');
console.log(`用例数: ${cases.length}  视角: ${JSON.stringify(vpCount)}  usage: ${JSON.stringify(usageCount)}  弃权比例: ${abstainRatio.toFixed(3)}`);
console.log(fail === 0 ? '\n全部通过' : `\n失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
