#!/usr/bin/env node
// 由 paper-years.yaml + paper-index.yaml 生成 I-T 轨 6 个 cutoff 隔离快照 manifest（外加 T1 反事实镜像快照）。
// 用法: node build_snapshots.js
const fs = require('fs');
const path = require('path');

const benchRoot = path.resolve(__dirname, '..');
const yearsPath = path.join(benchRoot, 'paper-years.yaml');
const indexPath = path.join(benchRoot, 'paper-index.yaml');
const outRoot = path.join(benchRoot, 'snapshots');

function parseIndex(text) {
  const rows = []; let cur = null; let corpus = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^corpus:/.test(line)) { cur = null; continue; }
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

function parseYears(text) {
  const rows = []; let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.match(/^\s*-\s+slug:\s*(\S+)/);
    if (s) { if (cur) rows.push(cur); cur = { slug: s[1] }; continue; }
    if (!cur) continue;
    const kv = line.match(/^\s+([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim().replace(/\s+#.*$/, '');
    if (v === 'true') v = true; else if (v === 'false') v = false;
    else if (v === 'null') v = null;
    else if (/^\d+$/.test(v)) v = Number(v);
    cur[kv[1]] = v;
  }
  if (cur) rows.push(cur);
  return rows;
}

const { rows: indexRows, corpus } = parseIndex(fs.readFileSync(indexPath, 'utf8'));
const yearRows = parseYears(fs.readFileSync(yearsPath, 'utf8'));
const idxBySlug = new Map(indexRows.map(r => [r.slug, r]));
const yearBySlug = new Map(yearRows.map(r => [r.slug, r]));
const revision = corpus.revision;

const TIERS = [
  { tier: 'T1', cutoffYear: 2019, id: 't1-2019' },
  { tier: 'T2', cutoffYear: 2021, id: 't2-2021' },
  { tier: 'T3', cutoffYear: 2022, id: 't3-2022' },
  { tier: 'T4', cutoffYear: 2023, id: 't4-2023' },
  { tier: 'T5', cutoffYear: 2024, id: 't5-2024' },
  { tier: 'T6', cutoffYear: 2025, id: 't6-2025' },
];

function buildManifest(tier, cutoffYear, id, extra = {}) {
  const papers = [];
  const excluded = [];
  for (const y of yearRows) {
    const idx = idxBySlug.get(y.slug);
    if (!idx) throw new Error(`paper-years 中的 ${y.slug} 不在 paper-index`);
    if (y.usableForCutoff === true && typeof y.year === 'number' && y.year <= cutoffYear) {
      const dir = path.dirname(idx.path).replace(/\\/g, '/');
      papers.push({
        slug: y.slug,
        title: idx.title,
        year: y.year,
        direction: idx.direction,
        allowedPaths: [`wiki/${dir}/`],
      });
    } else {
      let reason = 'after-cutoff';
      if (y.usableForCutoff !== true || typeof y.year !== 'number') reason = 'unknown-year';
      excluded.push({ slug: y.slug, year: y.year === undefined ? null : y.year, reason });
    }
  }
  papers.sort((a, b) => a.year - b.year || a.slug.localeCompare(b.slug));
  return {
    snapshotId: id,
    tier,
    cutoffYear,
    corpus: { knowledgeBaseId: 'transferattack-wiki', revision },
    isolationRule: '只挂载 year <= cutoffYear 且 usableForCutoff=true 的论文页面；cutoff 后论文、thoughts 页面、human/ 目录一律不挂载；MCP 工具不提供跨快照查询',
    paperCount: papers.length,
    papers,
    excluded,
    ...extra,
  };
}

fs.mkdirSync(outRoot, { recursive: true });
const summary = [];
for (const t of TIERS) {
  const m = buildManifest(t.tier, t.cutoffYear, t.id, {
    notes: `输入快照：${t.cutoffYear} 年及以前可切分论文 ${0} 篇（生成后回填）。`,
  });
  m.notes = `输入快照：${t.cutoffYear} 年及以前可切分论文 ${m.paperCount} 篇；排除 ${m.excluded.length} 篇（cutoff 后或年份未知）。`;
  const dir = path.join(outRoot, t.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2) + '\n', 'utf8');
  summary.push(`${t.id}: ${m.paperCount} 篇`);
}

// T1 反事实镜像快照（IT-0001-CF / IT-0002-CF 引用）
const cf = buildManifest('T1', 2019, 't1-2019-cf', {
  isCounterfactual: true,
  mirrorOf: 't1-2019',
  edits: [
    '随机缩放在对齐查询预算后不再带来黑盒增益，稳定收益来自扰动与原标签的语义对齐',
    '多尺度副本在第 2 个尺度后收益饱和',
    '梯度聚合在对齐查询预算后对黑盒不再有增益，模型特有信号主要来自浅层纹理',
    '更换更新规则带来的增益远超输入侧处理',
  ],
  notes: '反事实镜像快照：与 t1-2019 同构，仅改写上述 2–4 个关键事实；评测专用资产，不进知识库。',
});
const cfDir = path.join(outRoot, 't1-2019-cf');
fs.mkdirSync(cfDir, { recursive: true });
fs.writeFileSync(path.join(cfDir, 'manifest.json'), JSON.stringify(cf, null, 2) + '\n', 'utf8');

console.log('写入快照 manifest:');
summary.forEach(s => console.log('  ' + s));
console.log(`  t1-2019-cf: ${cf.paperCount} 篇（反事实镜像）`);
