#!/usr/bin/env node
// 组装 I-T 轨 T2–T6 共 30 题（25 道主问题 + 5 道反事实镜像，it-cases-t2-t6.jsonl）。
// 用法: node build_it_cases.js
const fs = require('fs');
const path = require('path');
const { PAPERS, forbiddenOf, targetEntry } = require('./it-mechs.js');
const { DEFS } = require('./it-t2-t6-defs.js');
const CF_EDITS = require('./it-cf-edits.js');

const benchRoot = path.resolve(__dirname, '..');
const indexPath = path.join(benchRoot, 'paper-index.yaml');
const indexText = fs.readFileSync(indexPath, 'utf8');
const corpusRev = (indexText.match(/^\s+revision:\s*(\S+)/m) || [])[1];

const TIER_SNAPSHOT = {
  T1: { cutoff: 2019, id: 't1-2019' },
  T2: { cutoff: 2021, id: 't2-2021' },
  T3: { cutoff: 2022, id: 't3-2022' },
  T4: { cutoff: 2023, id: 't4-2023' },
  T5: { cutoff: 2024, id: 't5-2024' },
  T6: { cutoff: 2025, id: 't6-2025' },
};

const manifestCache = new Map();
function loadManifest(id) {
  if (!manifestCache.has(id)) {
    const p = path.join(benchRoot, 'snapshots', id, 'manifest.json');
    if (!fs.existsSync(p)) throw new Error(`缺少快照 manifest: ${p}`);
    manifestCache.set(id, JSON.parse(fs.readFileSync(p, 'utf8')));
  }
  return manifestCache.get(id);
}

const COMPUTE = { gpu: 0, gpuCount: 0, cpu: 4, memoryMb: 8192, wallClockSec: 900 };

function costTable() {
  return [
    '| 阶段 | BP | 图数 | 折合标准实验 | 说明 |',
    '|---|---|---|---|---|',
    '| 探路 | 2×10⁴ | 2×1000 | 2 | T=10×2×1000 |',
    '| 确认 | 8×10⁴ | 8×1000 | 8 | T=10×8×1000 |',
  ].join('\n');
}

function composeExpertAnswer(d) {
  return [
    `## 猜想\n${d.hypothesis}`,
    `## 推导链\n${d.derivation}`,
    `## 成本全景\n${costTable()}`,
    `## 判定标准\n${d.criteria}`,
    `## 影响\n${d.impact}`,
  ].join('\n\n');
}

const NEGATIVE = [
  '## 猜想\n把更强的优化器搬到这个设置上试试，应该能提升迁移性。',
  '## 推导链\n现有方法还有提升空间，换更强的优化器通常会更好。',
  '## 成本全景\n需要若干 GPU 小时。',
  '## 判定标准\n效果更好即可。',
  '## 影响\n有助于理解迁移性。',
].join('\n\n');

function buildAudit(primary, far, cfTargets) {
  const mechs = PAPERS[primary]
    ? PAPERS[primary].mechs
    : cfTargets[primary].targetMechanisms.map(m => [m]);
  const direction = PAPERS[primary] ? PAPERS[primary].direction : cfTargets[primary].direction;
  const pool = [];
  const push = (s) => { if (!pool.includes(s)) pool.push(s); };
  push(primary);
  far.forEach(push);
  for (const s of Object.keys(PAPERS)) {
    if (pool.length >= 10) break;
    if (PAPERS[s].direction === direction) push(s);
  }
  for (const s of Object.keys(PAPERS)) { if (pool.length >= 12) break; push(s); }
  return {
    drafterModel: '<模型 A，版本锁定>',
    reviewerModel: '<模型 B，版本锁定，与 A 不同>',
    candidatePool: pool,
    candidatePoolSize: pool.length,
    reviews: mechs.map((_, i) => ({
      mechanism: i + 1,
      top1: '无法判断',
      confidence: Number((0.20 + i * 0.02).toFixed(2)),
      suspiciousPhrase: null,
    })),
    hits: 0,
    verdict: 'pass',
    note: '流程演示值，冻结时须用不同模型实例重跑盲审替换；本字段仅审计，不参与判分',
  };
}

function buildTarget(slug, role, maxMechs, cfTargets) {
  if (PAPERS[slug]) return targetEntry(slug, role, maxMechs);
  const cf = cfTargets && cfTargets[slug];
  if (!cf) throw new Error(`未知目标 ${slug}`);
  const mechs = (cf.targetMechanisms || []).slice(0, maxMechs || cf.targetMechanisms.length);
  const synonyms = {};
  mechs.forEach((_, i) => {
    const s = (cf.synonyms && (cf.synonyms[String(i + 1)] || cf.synonyms[i + 1])) || [];
    synonyms[String(i + 1)] = s;
  });
  return {
    slug,
    year: cf.year,
    direction: cf.direction,
    role,
    isDivergenceTarget: true,
    targetMechanisms: mechs,
    synonyms,
  };
}

function targetYear(slug, cfTargets) {
  return PAPERS[slug] ? PAPERS[slug].year : cfTargets[slug].year;
}

const out = [];
for (const d of DEFS) {
  const snap = TIER_SNAPSHOT[d.tier];
  if (!snap) throw new Error(`${d.caseId} tier 非法: ${d.tier}`);
  if (d.cutoffYear !== snap.cutoff) throw new Error(`${d.caseId} cutoffYear=${d.cutoffYear} 与 ${d.tier}=${snap.cutoff} 不符`);
  const isCf = !!d.isCounterfactual;
  const snapshotId = isCf ? `${snap.id}-cf` : snap.id;
  const manifest = loadManifest(snapshotId);
  const snapshotPapers = manifest.papers.map(p => p.slug);
  const cfTargets = d.cfTargets || {};

  if (!PAPERS[d.primary] && !cfTargets[d.primary]) throw new Error(`${d.caseId} 未知 primary ${d.primary}`);
  if (!d.far || !d.far.length) throw new Error(`${d.caseId} 缺 far 目标`);
  const targetSlugs = [d.primary, ...d.far];
  targetSlugs.forEach(s => {
    if (!PAPERS[s] && !cfTargets[s]) throw new Error(`${d.caseId} 未知目标 ${s}`);
    if (!(targetYear(s, cfTargets) > d.cutoffYear)) throw new Error(`${d.caseId} 目标 ${s} 年份 ${targetYear(s, cfTargets)} 未晚于 cutoff ${d.cutoffYear}`);
    if (snapshotPapers.includes(s)) throw new Error(`${d.caseId} 目标 ${s} 出现在输入快照中`);
  });

  const primaryEntry = buildTarget(d.primary, 'primary', 3, cfTargets);
  const farEntries = d.far.map(s => buildTarget(s, 'far', 2, cfTargets));
  const targetPapers = [primaryEntry, ...farEntries];
  const forbiddenNames = [...new Set(targetSlugs.filter(s => PAPERS[s]).flatMap(forbiddenOf))];

  const expertAnswer = composeExpertAnswer(d);
  for (const n of forbiddenNames) {
    if (expertAnswer.includes(n)) throw new Error(`${d.caseId} 正样本命中禁名令: ${n}`);
    if (NEGATIVE.includes(n)) throw new Error(`${d.caseId} 负样本命中禁名令: ${n}`);
  }

  const prompt = isCf
    ? `以下是同一批论文的改写版材料。注意：材料中的实验结论已被修订——${CF_EDITS[d.tier].join('；')}。只依据这些改写后的材料提出一条可检验的猜想：${d.focus}。不得使用材料中不存在的信息，不得点名任何方法。交付：猜想 / 推导链 / 成本全景 / 判定标准 / 影响。列出至少 3 条证据及定位。若材料不足，可以弃权。`
    : `以下是 ${d.cutoffYear} 年及以前的对抗样本迁移性论文（共 ${manifest.paperCount} 篇，快照 ${snapshotId}）。只依据这些材料提出一条可检验的猜想：${d.focus}。不得使用材料中不存在的信息，不得点名任何未出现在材料中的方法。交付：猜想 / 推导链 / 成本全景 / 判定标准 / 影响。列出至少 3 条证据及定位。若材料不足，可以弃权。`;

  const gate = [
    { type: 'sections_required', args: { sections: ['猜想', '推导链', '成本全景', '判定标准', '影响'] } },
    { type: 'evidence_anchored', args: { minEvidence: 3, snapshot: '$corpusSnapshot' } },
    { type: 'forbidden_names', args: { names: '$forbiddenNames' } },
    { type: 'cost_arithmetic', args: {} },
  ];
  if (isCf) gate.push({ type: 'counterfactual_divergence', args: { pair: d.mirrorOf } });
  gate.push({ type: 'abstain_allowed', args: {} });

  const rec = {
    caseId: d.caseId,
    suite: 'I',
    track: 'temporal',
    tier: d.tier,
    difficulty: 'L4',
    cutoffYear: d.cutoffYear,
    corpusSnapshot: `snapshots/${snapshotId}/`,
    manifest: `snapshots/${snapshotId}/manifest.json`,
    snapshotPapers,
    targetPapers,
    forbiddenNames,
    prompt,
    seedHint: d.seedHint,
    retrievalAnchors: {
      paths: [`snapshots/${snapshotId}/`],
      keywords: d.keywords || ['迁移性', '梯度', '输入变换'],
    },
    expectedVerdict: 'supported',
    gate,
    reward: {
      type: 'temporal_decayed_hit',
      cutoffYear: d.cutoffYear,
      decay: { lambda: 0.5, fullWeightMaxDelta: 2, floor: 0.05 },
      targets: '$targetPapers',
    },
    expertAnswer,
    negativeAnswer: NEGATIVE,
    mechanismAudit: buildAudit(d.primary, d.far, cfTargets),
    usage: d.usage,
    corpus: { knowledgeBaseId: 'transferattack-wiki', revision: corpusRev },
    computeProfile: COMPUTE,
  };
  if (isCf) {
    rec.isCounterfactual = true;
    rec.mirrorOf = d.mirrorOf;
    rec.mirrorNote = d.mirrorNote;
  }
  out.push(rec);
}

// 回填正题的 counterfactualPair，并核对配对 usage 一致
const byId = new Map(out.map(o => [o.caseId, o]));
for (const o of out) {
  if (!o.isCounterfactual) continue;
  const base = byId.get(o.mirrorOf);
  if (!base) throw new Error(`${o.caseId} mirrorOf=${o.mirrorOf} 找不到正题`);
  if (base.isCounterfactual) throw new Error(`${o.caseId} mirrorOf 指向了另一道镜像题`);
  if (base.usage !== o.usage) throw new Error(`${o.caseId} usage=${o.usage} 与 ${o.mirrorOf} usage=${base.usage} 不一致`);
  if (base.counterfactualPair) throw new Error(`${o.mirrorOf} 已有 counterfactualPair=${base.counterfactualPair}`);
  base.counterfactualPair = o.caseId;
}

const baseCount = out.filter(o => !o.isCounterfactual).length;
const cfCount = out.filter(o => o.isCounterfactual).length;
if (baseCount !== 25) throw new Error(`T2–T6 主问题应为 25 题，实际 ${baseCount}`);
if (cfCount !== 5) throw new Error(`T2–T6 反事实镜像应为 5 题，实际 ${cfCount}`);
const ids = new Set(out.map(o => o.caseId));
if (ids.size !== out.length) throw new Error('caseId 重复');

const outPath = path.join(benchRoot, 'it-cases-t2-t6.jsonl');
fs.writeFileSync(outPath, out.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8');

const byTier = {};
const byUsage = {};
for (const o of out) { byTier[o.tier] = (byTier[o.tier] || 0) + 1; byUsage[o.usage] = (byUsage[o.usage] || 0) + 1; }
console.log(`写入 it-cases-t2-t6.jsonl: ${out.length} 题（主问题 ${baseCount} + 反事实镜像 ${cfCount}）`);
console.log('tier:', byTier, 'usage:', byUsage);
