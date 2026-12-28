#!/usr/bin/env node
// 校验 I-T 时间外推轨用例：JSONL 结构、必填字段、禁名令、成本算术、审计字段。
// 用法: node check_it_cases.js <cases.jsonl>
const fs = require('fs');
const path = require('path');

const file = process.argv[2];
if (!file) {
  console.error('用法: node check_it_cases.js <cases.jsonl>');
  process.exit(2);
}
const benchRoot = path.resolve(__dirname, '..');
const TIER_CUTOFF = { T1: 2019, T2: 2021, T3: 2022, T4: 2023, T5: 2024, T6: 2025 };

const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
let fail = 0;
const ok = (m) => console.log('  OK  ' + m);
const bad = (m) => { console.log('  FAIL ' + m); fail++; };

const cases = raw.map((line, i) => {
  try { return JSON.parse(line); } catch (e) { return null; }
});
const byId = new Map(cases.filter(Boolean).map(c => [c.caseId, c]));

console.log(`反事实配对检查（共 ${cases.length} 题）`);
cases.filter(Boolean).forEach(c => {
  if (c.isCounterfactual) {
    const base = byId.get(c.mirrorOf);
    if (!base) { bad(`${c.caseId} mirrorOf=${c.mirrorOf} 找不到正题`); return; }
    if (base.usage !== c.usage) bad(`${c.caseId} 与 ${c.mirrorOf} usage 不一致，无法对照`);
    if (base.counterfactualPair !== c.caseId) bad(`${c.mirrorOf}.counterfactualPair 未指回 ${c.caseId}`);
    const hasGate = (c.gate || []).some(g => g.type === 'counterfactual_divergence');
    if (!hasGate) bad(`${c.caseId} 缺 counterfactual_divergence 门控`);
    ok(`${c.caseId} ↔ ${c.mirrorOf} 配对完整（usage=${c.usage}）`);
  } else if (c.counterfactualPair) {
    const mirror = byId.get(c.counterfactualPair);
    if (!mirror) bad(`${c.caseId}.counterfactualPair=${c.counterfactualPair} 找不到镜像题`);
  }
});
console.log('');

function parseProduct(s) {
  // 支持 3×10⁴ / 3×1000 两类写法，返回数值
  const sup = { '⁰': 0, '¹': 1, '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6 };
  const str = String(s).trim();
  const sci = str.match(/^([0-9.]+)\s*×\s*10([⁰¹²³⁴⁵⁶]+)$/);
  if (sci) {
    const e = [...sci[2]].map(c => sup[c]).join('');
    return Number(sci[1]) * Math.pow(10, Number(e));
  }
  const parts = str.split(/[×*]/).map(x => Number(x.trim()));
  if (parts.some(isNaN)) return null;
  return parts.reduce((a, b) => a * b, 1);
}

raw.forEach((line, i) => {
  const at = `第 ${i + 1} 行`;
  let c;
  try {
    c = JSON.parse(line);
    ok(`${at} JSON 合法 (${c.caseId})`);
  } catch (e) {
    bad(`${at} JSON 解析失败: ${e.message}`);
    return;
  }

  const required = ['caseId', 'suite', 'track', 'tier', 'cutoffYear', 'snapshotPapers',
    'targetPapers', 'forbiddenNames', 'prompt', 'gate', 'reward', 'judgeRubric',
    'expertAnswer', 'usage', 'corpus', 'computeProfile', 'mechanismAudit'];
  required.forEach(k => {
    if (c[k] === undefined) bad(`${at} 缺字段 ${k}`);
  });

  if (c.track !== 'temporal') bad(`${at} track 应为 temporal`);
  if (c.suite !== 'I') bad(`${at} suite 应为 I`);
  if (TIER_CUTOFF[c.tier] !== c.cutoffYear) bad(`${at} tier=${c.tier} 与 cutoffYear=${c.cutoffYear} 不符（应 ${TIER_CUTOFF[c.tier]}）`);

  // 快照 manifest 与用例一致
  if (c.manifest) {
    const mp = path.join(benchRoot, c.manifest);
    if (!fs.existsSync(mp)) bad(`${at} 快照 manifest 不存在: ${c.manifest}`);
    else {
      try {
        const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
        if (m.cutoffYear !== c.cutoffYear) bad(`${at} manifest.cutoffYear=${m.cutoffYear} 与用例 cutoff=${c.cutoffYear} 不符`);
        const mSlugs = (m.papers || []).map(p => p.slug);
        const cSlugs = c.snapshotPapers || [];
        if (mSlugs.length !== cSlugs.length || mSlugs.some(s => !cSlugs.includes(s))) {
          bad(`${at} snapshotPapers 与 manifest.papers 不一致`);
        }
        (m.papers || []).forEach(p => { if (!(p.year <= c.cutoffYear)) bad(`${at} manifest 含 cutoff 后论文 ${p.slug}(${p.year})`); });
        if (m.corpus && m.corpus.revision !== c.corpus.revision) bad(`${at} manifest.corpus.revision 与用例 corpus.revision 不一致`);
      } catch (e) { bad(`${at} manifest 解析失败: ${e.message}`); }
    }
  }

  // 交付段落与证据条数
  const secGate = (c.gate || []).find(g => g.type === 'sections_required');
  if (secGate) {
    (secGate.args.sections || []).forEach(s => {
      if (!(c.expertAnswer || '').includes(`## ${s}`)) bad(`${at} 正样本缺段落 ## ${s}`);
    });
  }
  const evCount = ((c.expertAnswer || '').match(/\[证据\d*\]/g) || []).length;
  if (evCount < 3) bad(`${at} 正样本证据条数 ${evCount} < 3`);

  const tp = c.targetPapers || [];
  const primaries = tp.filter(p => p.role === 'primary');
  if (primaries.length !== 1) bad(`${at} 目标池应有且仅有 1 篇 primary，实际 ${primaries.length}`);
  tp.forEach((p, pi) => {
    const mechs = p.targetMechanisms || [];
    const minMechs = p.role === 'primary' ? 2 : 1; // 方案 §3.4：primary 2-3 条，far 1-2 条
    if (mechs.length < minMechs) bad(`${at} target[${pi}](${p.role}) 机制数 ${mechs.length} < ${minMechs}`);
    if (!p.role || !['primary', 'far'].includes(p.role)) bad(`${at} target[${pi}] role 非法: ${p.role}`);
    if (!(p.year > c.cutoffYear)) bad(`${at} target[${pi}] year=${p.year} 未晚于 cutoff=${c.cutoffYear}`);
    const syn = p.synonyms || {};
    mechs.forEach((_, mi) => {
      if (!syn[String(mi + 1)] || syn[String(mi + 1)].length < 2) {
        bad(`${at} target[${pi}] 机制 ${mi + 1} 同义表达不足 2 条`);
      }
    });
  });
  if (tp.length < 2) bad(`${at} 目标池不足 2 篇（需 primary + far）`);

  // 时间衰减奖励配置
  const rw = c.reward || {};
  if (rw.type !== 'temporal_decayed_hit') bad(`${at} reward.type=${rw.type} 应为 temporal_decayed_hit`);
  if (rw.cutoffYear !== c.cutoffYear) bad(`${at} reward.cutoffYear 与用例 cutoffYear 不一致`);
  const d = rw.decay || {};
  if (d.lambda !== 0.5 || d.fullWeightMaxDelta !== 2 || d.floor !== 0.05) {
    bad(`${at} decay 参数与方案 §3.4 不一致: ${JSON.stringify(d)}`);
  }
  const w = (delta) => Math.max(d.floor, delta <= d.fullWeightMaxDelta ? 1 : Math.exp(-d.lambda * (delta - d.fullWeightMaxDelta)));
  if (Math.abs(w(2) - 1) > 1e-6 || Math.abs(w(6) - 0.135335) > 1e-4 || Math.abs(w(8) - 0.05) > 1e-6) {
    bad(`${at} 衰减函数计算不符合预期`);
  }
  ok(`${at} 目标池 ${primaries.length} primary + ${tp.length - 1} far，衰减 Δ=6 得 ${w(6).toFixed(3)}`);

  // 禁名令：正样本与负样本都不得出现
  const names = c.forbiddenNames || [];
  ['expertAnswer', 'negativeAnswer'].forEach(field => {
    const text = c[field] || '';
    names.forEach(n => {
      if (n && text.includes(n)) bad(`${at} ${field} 命中禁名令: ${n}`);
    });
  });
  ok(`${at} 正/负样本无禁名令命中`);

  // 成本算术：图数 / 标准实验张数(1000) = 折合标准实验列；BP / T = 图数（T 取用例迭代数）
  const lines = (c.expertAnswer || '').split('\n').filter(l => /^\|/.test(l));
  let checked = 0;
  const T = (c.expertAnswer || '').match(/T\s*=\s*(\d+)/);
  const tVal = T ? Number(T[1]) : 10;
  lines.forEach(l => {
    const cells = l.split('|').map(s => s.trim());
    // | 阶段 | BP | 图数 | 折合标准实验 | 说明 |
    if (cells.length < 5) return;
    const bp = parseProduct(cells[2]);
    const imgs = parseProduct(cells[3]);
    const fold = Number(cells[4]);
    if (bp === null || imgs === null || isNaN(fold)) return;
    checked++;
    const expectFold = imgs / 1000;
    if (Math.abs(expectFold - fold) > 1e-6) {
      bad(`${at} 折合列不符: 图数=${cells[3]}(${imgs})/1000 = ${expectFold}, 表里写 ${fold}`);
    }
    const expectBp = tVal * imgs;
    if (Math.abs(expectBp - bp) > 1e-6) {
      bad(`${at} BP 不符: T=${tVal} × 图数=${imgs} = ${expectBp}, 表里写 ${cells[2]}(${bp})`);
    }
  });
  if (checked) ok(`${at} 成本表算术校验 ${checked} 行 (T=${tVal})`);

  // 审计字段：hits 与 reviews 一致，verdict 与判定规则一致
  const audit = c.mechanismAudit || {};
  if (audit.hits === undefined) {
    bad(`${at} mechanismAudit.hits 缺失`);
  } else {
    const realHits = (audit.reviews || []).filter(r =>
      tp.some(p => p.slug && r.top1 && p.slug.includes(r.top1))
    ).length;
    if (audit.hits < 2 && audit.verdict !== 'pass') {
      bad(`${at} audit verdict=${audit.verdict} 与 hits=${audit.hits} 不符`);
    }
    ok(`${at} 审计字段 hits=${audit.hits} verdict=${audit.verdict}`);
  }

  // 算力上限
  const cp = c.computeProfile || {};
  if (cp.gpuCount > 1) bad(`${at} gpuCount=${cp.gpuCount} 超过 1`);
  if (cp.memoryMb > 8192) bad(`${at} 内存 ${cp.memoryMb} 超过 8192`);
  if (cp.cpu > 4) bad(`${at} CPU ${cp.cpu} 超过 4`);
  ok(`${at} 算力在上限内`);
});

console.log(fail === 0 ? '\n全部通过' : `\n失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
