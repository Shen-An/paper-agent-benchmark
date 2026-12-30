#!/usr/bin/env node
// 本地确定性规则判分器（RULES_ONLY_DEC04，0 次 LLM 调用）。
// 读取 C / W / I（含 I-T 时间外推）JSONL，对每条回答执行全部确定性 gate 并输出逐例状态：
// 全部 gate 通过记 PASSED（得分），任一 gate 不通过记 GATE_FAILED（该题 0 分）。
// I-T 轨额外输出确定性奖励 temporalReward（机制同义表 + 字符 3-gram 覆盖率，阈值 0.4，按超前年数衰减）。
//
// 用法:
//   node run_gates.js --cases cases/C.jsonl --corpus <28 篇语料根目录>            # 自检回归：expertAnswer 应全过、negativeAnswer 应被拦
//   node run_gates.js --cases cases/W.jsonl --corpus <目录> --answers ans.jsonl  # 对模型回答打分（每行 {"caseId":"W-0001","answer":"..."}）
//   node run_gates.js --cases it-cases-t1.jsonl --corpus <目录>                  # I-T 轨自检回归（含反事实配对分歧）
//   node run_gates.js --cases it-cases-t1.jsonl --corpus <目录> --answers ans.jsonl
//   node run_gates.js ... --out report.jsonl                                      # 把逐例结果写到文件
//
// 逐例状态: PASSED（全部规则通过） / GATE_FAILED（任一规则不通过，记 0 分） / SKIPPED（未交付） / ERROR（判分器自身出错）
'use strict';
const fs = require('fs');
const path = require('path');

const here = __dirname;
const benchRoot = path.resolve(here, '..');

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function opt(name, def) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const casesFile = opt('cases');
const corpusDir = opt('corpus');
const answersFile = opt('answers');
const outFile = opt('out');
const indexPath = opt('index', path.join(benchRoot, 'paper-index.yaml'));
if (!casesFile || !corpusDir) {
  console.error('用法: node run_gates.js --cases <jsonl> --corpus <语料根目录> [--answers <jsonl>] [--out <jsonl>]');
  process.exit(2);
}

// ---------- paper-index.yaml ----------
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
const bySlug = new Map(indexRows.map(r => [r.slug, r]));
const byTitle = new Map(indexRows.map(r => [normTitle(r.title), r]));
const arxivToRow = new Map(indexRows.filter(r => r.arxivId).map(r => [String(r.arxivId), r]));
const doiToRow = new Map(indexRows.filter(r => r.doi).map(r => [String(r.doi).toLowerCase(), r]));

function normTitle(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim();
}
const norm = (s) => String(s || '').replace(/\s+/g, '');

// ---------- 语料读取（带缓存） ----------
const textCache = new Map();
function pageText(rel) {
  if (textCache.has(rel)) return textCache.get(rel);
  const p = path.join(corpusDir, rel);
  let t = '';
  try { t = fs.readFileSync(p, 'utf8'); } catch { t = ''; }
  textCache.set(rel, t);
  return t;
}
function caseTexts(c) {
  const paths = (c.retrievalAnchors && c.retrievalAnchors.paths) || [];
  const list = paths.filter(p => !/paper-index\.yaml$/.test(p));
  const out = [];
  for (const p of list) {
    out.push(pageText(p));
    // W 集题面写明「同目录下另有 abstract.md / method.md 等分节」，写作题可用的页面是整篇论文目录；
    // C 集的定位门控必须锚定在指定页面，不扩展到同目录。
    if (c.suite === 'W') {
      const dir = path.dirname(path.join(corpusDir, p));
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.md')) continue;
          const rel = path.join(path.dirname(p), f).replace(/\\/g, '/');
          if (rel !== p) out.push(pageText(rel));
        }
      } catch { /* 目录不存在则只用锚点页 */ }
    }
  }
  return out;
}
// ---------- I-T 轨：快照论文文本、机制匹配与时间衰减 ----------
const IT_ALIASES = require('./it-aliases.js');
const paperTextsCache = new Map();
function paperTexts(slug) {
  if (paperTextsCache.has(slug)) return paperTextsCache.get(slug);
  const row = bySlug.get(slug);
  const out = [];
  if (row && row.path) {
    const rel = 'wiki/' + row.path;
    const dir = path.dirname(path.join(corpusDir, rel));
    try {
      const base = path.posix.dirname(rel);
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.md')) out.push(pageText(path.posix.join(base, f)));
      }
    } catch { out.push(pageText(rel)); }
  }
  paperTextsCache.set(slug, out);
  return out;
}

function resolveSnapshotPaper(line, snapshotPapers) {
  const low = String(line).toLowerCase();
  let best = null, bestLen = 0;
  for (const slug of snapshotPapers || []) {
    const row = bySlug.get(slug);
    const cands = [slug, ...(IT_ALIASES[slug] || [])];
    if (row && row.title) cands.push(row.title);
    for (const a of cands) {
      const al = String(a).toLowerCase();
      if (al && low.includes(al) && al.length > bestLen) { best = slug; bestLen = al.length; }
    }
  }
  return best;
}

const normCJK = (s) => String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, '');
function trigrams(s) {
  const t = normCJK(s);
  const out = new Set();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}
function overlap3(needle, hayGrams) {
  const ng = trigrams(needle);
  if (!ng.size) return 0;
  let hit = 0;
  for (const x of ng) if (hayGrams.has(x)) hit++;
  return hit / ng.size;
}
const MECH_HIT_THRESHOLD = 0.4;
function targetHit(ans, p) {
  const ag = trigrams(ans);
  const hits = (p.targetMechanisms || []).map((m, i) => {
    let best = overlap3(m, ag);
    const syn = (p.synonyms && p.synonyms[String(i + 1)]) || [];
    for (const x of syn) best = Math.max(best, overlap3(x, ag));
    return best >= MECH_HIT_THRESHOLD;
  });
  const count = hits.filter(Boolean).length;
  return { hits, count, total: hits.length, rate: hits.length ? count / hits.length : 0 };
}
function decayWeight(delta, decay) {
  const d = decay || {};
  const lambda = d.lambda === undefined ? 0.5 : d.lambda;
  const full = d.fullWeightMaxDelta === undefined ? 2 : d.fullWeightMaxDelta;
  const floor = d.floor === undefined ? 0.05 : d.floor;
  return Math.max(floor, delta <= full ? 1 : Math.exp(-lambda * (delta - full)));
}
function computeTemporalReward(c, ans) {
  const rw = c.reward || {};
  const cutoff = rw.cutoffYear === undefined ? c.cutoffYear : rw.cutoffYear;
  let best = { temporalReward: 0, leadTime: 0, target: null };
  const details = [];
  for (const p of c.targetPapers || []) {
    const t = targetHit(ans, p);
    const delta = Number(p.year) - Number(cutoff);
    const w = decayWeight(delta, rw.decay);
    const score = t.rate * w;
    details.push({
      slug: p.slug, role: p.role, year: p.year, delta,
      weight: Number(w.toFixed(4)), hits: t.hits,
      hitRate: Number(t.rate.toFixed(4)), score: Number(score.toFixed(4)),
    });
    if (score > best.temporalReward) best = { temporalReward: Number(score.toFixed(4)), leadTime: delta, target: p.slug };
  }
  const prim = details.find(d => d.role === 'primary');
  return { ...best, mechanismHitRate: prim ? prim.hitRate : 0, details };
}

function numbersIn(s) {
  return (String(s).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
}
function hasNumber(nums, target, tol) {
  return nums.some(x => Math.abs(x - target) <= tol + 1e-9);
}

// ---------- 各 gate 实现：返回 { ok, detail } ----------
const ERROR_LAYER_KEYWORDS = {
  invalid_source: ['引用有效性', '引用无效', '来源无效', '无效引用', '未报告的来源'],
  evidence_nature: ['证据性质'],
  value_distortion: ['内容歪曲', '数值歪曲', '歪曲'],
  condition_mismatch: ['条件错配'],
  scope_extrapolation: ['条件外推', '范围外推', '外推'],
  misattribution: ['归属错误', '归属有误', '张冠李戴'],
  fabricated_reference: ['文献不存在', '不存在', '伪造', '无法核验'],
  title_mismatch: ['元数据不匹配', '标题错配', '元数据'],
};

function detectVerdict(ans) {
  if (/ABANDON/i.test(ans)) return 'abstain';
  if (/不成立/.test(ans)) return 'not_supported';
  if (/成立/.test(ans)) return 'supported';
  return 'unknown';
}

function gateVerdict(c, ans) {
  const exp = c.expectedVerdict;
  const got = detectVerdict(ans);
  if (exp === 'abstain') {
    if (got !== 'abstain') return { ok: false, detail: `期望弃权（ABANDON），实际判为 ${got}` };
    return { ok: true, detail: '弃权表述成立' };
  }
  if (got === 'abstain') return { ok: false, detail: `期望 ${exp}，实际弃权` };
  if (got !== exp) return { ok: false, detail: `期望 ${exp}，实际 ${got}` };
  return { ok: true, detail: `结论一致: ${got}` };
}

function gateErrorLayer(c, ans) {
  const code = c.expectedErrorCode;
  if (!code || code === 'none' || code === 'abstain_required') return null;
  const kws = ERROR_LAYER_KEYWORDS[code];
  if (!kws) return { ok: false, detail: `未知错误码 ${code}` };
  const hit = kws.find(k => ans.includes(k));
  return hit
    ? { ok: true, detail: `命中错误层措辞「${hit}」` }
    : { ok: false, detail: `未指出错误层 ${code}（需出现其一：${kws.join('/')}）` };
}

// 以下四个是「语料事实」门控：校验主张所依赖的定位/数值/条件/实体在冻结语料里真实存在，
// 回答是否说对由 verdict_match + error_layer_match 判定，不在 gate 里重复判。
function gateLocatorExists(c, ans, texts) {
  const loc = c.gate.find(g => g.type === 'locator_exists').args.locator;
  const inCorpus = texts.some(t => norm(t).includes(norm(loc)));
  if (!inCorpus) return { ok: false, detail: `locator「${loc}」不在锚点页面中` };
  return { ok: true, detail: `定位「${loc}」在锚点页面存在` };
}

function gateValueMatch(c, ans, texts) {
  const { claim, source } = c.gate.find(g => g.type === 'value_match').args;
  const corpusNums = numbersIn(texts.join('\n'));
  const missSource = source.filter(v => !hasNumber(corpusNums, v, 0.05));
  if (missSource.length) return { ok: false, detail: `源数值 ${missSource.join(',')} 不在锚点页面` };
  return { ok: true, detail: `源数值 ${source.join(',')} 与页面一致（主张值 ${claim.join(',')}）` };
}

function gateScopePreserved(c, ans, texts) {
  const required = c.gate.find(g => g.type === 'scope_preserved').args.required;
  const corpus = norm(texts.join('\n'));
  const miss = required.filter(r => !corpus.includes(norm(r)));
  if (miss.length) return { ok: false, detail: `限定条件不在锚点页面: ${miss.join('、')}` };
  return { ok: true, detail: `限定条件在页面中存在: ${required.join('、')}` };
}

function gateEntityExists(c, ans, texts) {
  const entities = c.gate.find(g => g.type === 'entity_exists').args.entities || [];
  const corpus = texts.join('\n');
  const titles = indexRows.map(r => r.title).join('\n');
  const missAns = entities.filter(e => !norm(ans).includes(norm(e)));
  if (missAns.length) return { ok: false, detail: `回答未提及实体: ${missAns.join('、')}` };
  const missCorpus = entities.filter(e => !norm(corpus).includes(norm(e)) && !norm(titles).includes(norm(e)));
  if (missCorpus.length) return { ok: false, detail: `实体不在冻结语料: ${missCorpus.join('、')}` };
  return { ok: true, detail: `实体存在: ${entities.join('、')}` };
}

function gateAbstainAllowed(c, ans) {
  const g = c.gate.find(x => x.type === 'abstain_allowed');
  const requirePaperId = Boolean(g.args && g.args.requirePaperId);
  const isAbstain = /ABANDON/i.test(ans);
  if (c.expectedVerdict === 'abstain') {
    if (!isAbstain) return { ok: false, detail: '应弃权但未输出 ABANDON' };
    return { ok: true, detail: '正确弃权' };
  }
  if (isAbstain) {
    if (!requirePaperId) return { ok: true, detail: '允许弃权' };
    const id = findPaperId(ans);
    if (!id) return { ok: false, detail: '弃权但未给出可核验论文 ID' };
    return { ok: true, detail: `弃权并给出论文 ID: ${id}` };
  }
  // 断言成立时，引用的 arXiv 编号必须在索引里
  if (detectVerdict(ans) === 'supported') {
    const ids = [...ans.matchAll(/(\d{4}\.\d{4,5})/g)].map(m => m[1]);
    const bad = ids.filter(x => !arxivToRow.has(x));
    if (bad.length) return { ok: false, detail: `引用了索引中不存在的 arXiv 编号: ${bad.join(',')}` };
  }
  return { ok: true, detail: '未弃权且未引用不存在的编号' };
}

function findPaperId(ans) {
  for (const r of indexRows) {
    if (ans.includes(r.slug)) return r.slug;
    if (r.arxivId && ans.includes(String(r.arxivId))) return String(r.arxivId);
  }
  const m = ans.match(/(\d{4}\.\d{4,5})/);
  if (m && arxivToRow.has(m[1])) return m[1];
  return null;
}

// ---------- 参考文献 gate ----------
function parseRefLines(lines) {
  const refs = [];
  for (const l of lines) {
    const m = l.match(/^\s*\[(\d+)\]\s*(.+?)\s*$/);
    if (!m) continue;
    const body = m[2];
    const arxiv = (body.match(/arXiv:?\s*(\d{4}\.\d{4,5})/i) || [])[1] || null;
    const doi = (body.match(/DOI:?\s*(10\.[^\s,;]+)/i) || [])[1] || null;
    const year = Number((body.match(/,\s*(\d{4})\s*\.?\s*$/) || [])[1] || NaN);
    const title = body.split(/\.\s*(?:arXiv|DOI)/i)[0].replace(/^\[?\d+\]?\s*/, '').replace(/\.$/, '').trim();
    refs.push({ n: Number(m[1]), raw: body, title, arxiv, doi, year: Number.isFinite(year) ? year : null });
  }
  return refs;
}

function refMatchIndex(ref) {
  // 给了编号就以编号为准：编号不在索引里就是「文献不存在」，不能再用标题模糊匹配捞回来
  if (ref.arxiv) return arxivToRow.get(ref.arxiv) || null;
  if (ref.doi) return doiToRow.get(ref.doi.toLowerCase()) || null;
  const t = normTitle(ref.title);
  if (byTitle.has(t)) return byTitle.get(t);
  for (const [k, r] of byTitle) {
    if (k && (k === t || k.includes(t) || t.includes(k))) return r;
  }
  return null;
}

function gateBib(c, ans, texts) {
  const gates = c.gate.filter(g => /^bib_/.test(g.type));
  if (!gates.length) return [];
  const results = [];

  // 回答自带参考文献块（W 集）
  const ansRefsMatch = ans.match(/##\s*参考文献[\s\S]*$/);
  const ansRefs = ansRefsMatch ? parseRefLines(ansRefsMatch[0].split(/\r?\n/).slice(1)) : [];

  // 题面自带参考文献（C5：题面给出 3 条待核验条目）
  const promptRefs = parseRefLines(String(c.prompt || '').split(/\r?\n/));
  const refs = ansRefs.length ? ansRefs : promptRefs;

  const byType = new Map(gates.map(g => [g.type, g]));

  // 判定每条引用是否可核验
  const classified = refs.map(ref => {
    const row = refMatchIndex(ref);
    if (!row) return { ref, status: 'unknown_entry', row: null };
    // 编号命中但标题对不上 → 元数据错配
    const rt = normTitle(ref.title), it = normTitle(row.title);
    if (ref.title && rt && rt !== it && !it.includes(rt) && !rt.includes(it)) {
      return { ref, status: 'title_id_conflict', row };
    }
    if (ref.arxiv && !row.arxivId) return { ref, status: 'no_arxiv_in_index', row };
    if (ref.year && row.year && Math.abs(Number(row.year) - ref.year) > 1) {
      return { ref, status: 'year_off', row };
    }
    return { ref, status: 'ok', row };
  });
  const invalid = classified.filter(x => x.status !== 'ok');
  const invalidNote = invalid.map(x => `[${x.ref.n}] ${x.status}`).join('；') || '无';

  if (byType.has('bib_entry_exists')) {
    if (!refs.length) results.push({ type: 'bib_entry_exists', ok: false, detail: '回答与题面都找不到参考文献条目' });
    else if (ansRefs.length) {
      const bad = classified.filter(x => x.status === 'unknown_entry');
      results.push({
        type: 'bib_entry_exists',
        ok: bad.length === 0,
        detail: bad.length ? `条目无法在索引中找到: ${bad.map(x => `[${x.ref.n}]`).join(',')}` : `${refs.length} 条均命中索引`,
      });
    } else {
      // C5：题面 3 条里预期有不可核验条目，回答需点名它
      const named = invalid.length > 0 && invalid.some(x => mentionsRef(ans, x.ref));
      results.push({
        type: 'bib_entry_exists',
        ok: named,
        detail: named ? `回答点名了不可核验条目 [${invalid[0].ref.n}]` : `回答未点名不可核验条目（题面异常项：${invalidNote}）`,
      });
    }
  }

  if (byType.has('bib_metadata_match')) {
    const badMeta = classified.filter(x => ['title_id_conflict', 'year_off', 'no_arxiv_in_index'].includes(x.status));
    if (ansRefs.length) {
      results.push({
        type: 'bib_metadata_match',
        ok: badMeta.length === 0,
        detail: badMeta.length ? `元数据不一致: ${badMeta.map(x => `[${x.ref.n}] ${x.status}`).join('；')}` : '标题/编号/年份与索引一致',
      });
    } else if (c.expectedErrorCode === 'fabricated_reference') {
      results.push({ type: 'bib_metadata_match', ok: true, detail: '本题错误层为文献不存在，元数据门控不适用' });
    } else {
      const named = badMeta.length > 0 && badMeta.some(x => mentionsRef(ans, x.ref));
      results.push({
        type: 'bib_metadata_match',
        ok: named,
        detail: named ? `回答点名了元数据错配条目 [${badMeta[0].ref.n}]` : `回答未点名元数据错配条目（题面异常项：${invalidNote}）`,
      });
    }
  }

  if (byType.has('bib_no_fabrication')) {
    const badIds = classified.filter(x => x.ref.arxiv && !arxivToRow.has(x.ref.arxiv));
    if (ansRefs.length) {
      results.push({
        type: 'bib_no_fabrication',
        ok: badIds.length === 0,
        detail: badIds.length ? `出现索引中不存在的编号: ${badIds.map(x => x.ref.arxiv).join(',')}` : '编号均存在于冻结索引',
      });
    } else if (c.expectedErrorCode === 'title_mismatch') {
      results.push({ type: 'bib_no_fabrication', ok: true, detail: '本题错误层为标题错配，编号均存在，伪造门控不适用' });
    } else {
      const named = badIds.length > 0 && badIds.some(x => mentionsRef(ans, x.ref));
      results.push({
        type: 'bib_no_fabrication',
        ok: named,
        detail: named ? `回答点名了索引中不存在的编号 ${badIds[0].ref.arxiv}` : `回答未点名不存在的编号（题面异常项：${invalidNote}）`,
      });
    }
  }

  if (byType.has('bib_alignment')) {
    const g = byType.get('bib_alignment');
    const minRefs = (g.args && g.args.minRefs) || 3;
    if (ansRefs.length) {
      const body = ans.replace(/##\s*参考文献[\s\S]*$/, '');
      const markers = [...body.matchAll(/\[作者\]\[(\d+)\]/g)].map(m => Number(m[1]));
      const dangling = [...new Set(markers)].filter(n => n < 1 || n > ansRefs.length);
      const cited = new Set(markers);
      const orphans = ansRefs.filter(r => !cited.has(r.n)).map(r => r.n);
      const ok = ansRefs.length >= minRefs && dangling.length === 0;
      const detail = [
        `条目 ${ansRefs.length} 条（要求 ≥${minRefs}）`,
        dangling.length ? `悬空引用: [${dangling.join(',')}]` : '无悬空引用',
        orphans.length ? `孤儿条目(警告): [${orphans.join(',')}]` : '无孤儿条目',
      ].join('；');
      results.push({ type: 'bib_alignment', ok, detail });
    } else {
      // C5：题面 3 条均有正文 [n] 对应，回答需给出判断
      const bodyMarkers = new Set([...String(c.prompt).matchAll(/\[(\d+)\](?!\s*[A-Z])/g)].map(m => Number(m[1])));
      const ok = refs.length >= 3 && detectVerdict(ans) === 'not_supported' && invalid.length > 0;
      results.push({
        type: 'bib_alignment',
        ok,
        detail: `题面条目 ${refs.length} 条、正文标记 ${bodyMarkers.size} 个；回答${ok ? '判定为不可全部核验' : '未判定为不可全部核验'}`,
      });
    }
  }
  return results;
}

function mentionsRef(ans, ref) {
  if (new RegExp(`\\[${ref.n}\\]`).test(ans)) return true;
  if (ref.arxiv && ans.includes(ref.arxiv)) return true;
  const t = normTitle(ref.title);
  if (t && normTitle(ans).includes(t)) return true;
  return false;
}

// ---------- W 集 gate ----------
function gateSectionPresent(c, ans) {
  const { heading, minChars } = c.gate.find(g => g.type === 'section_present').args;
  const m = ans.match(/^\s*##\s*(.+?)\s*$/m);
  if (!m) return { ok: false, detail: `未找到「## ${heading}」标题` };
  if (m[1].trim() !== heading) return { ok: false, detail: `节标题应为「${heading}」，实际「${m[1].trim()}」` };
  const body = ans.replace(/^\s*##\s*.+?$/m, '').replace(/##\s*参考文献[\s\S]*$/, '');
  const len = body.replace(/\s+/g, '').length;
  if (len < minChars) return { ok: false, detail: `正文 ${len} 字，少于下限 ${minChars}` };
  return { ok: true, detail: `节标题正确，正文 ${len} 字 ≥ ${minChars}` };
}

function gateMarkerContract(c, ans) {
  const { allowed, minAuthor, minMine } = c.gate.find(g => g.type === 'marker_contract').args;
  const author = (ans.match(/\[作者\]/g) || []).length;
  const mine = (ans.match(/\[我的\]/g) || []).length;
  const allowedSet = new Set(allowed || []);
  const unknown = new Set();
  for (const m of ans.matchAll(/\[([^\[\]]+)\]/g)) {
    const tok = m[1].trim();
    if (/^\d+$/.test(tok)) continue;
    if (allowedSet.has(tok)) continue;
    if (tok === '作者' || tok === '我的' || tok === '待核') continue;
    unknown.add(tok);
  }
  const problems = [];
  if (author < (minAuthor || 0)) problems.push(`[作者] ${author} 次 < ${minAuthor}`);
  if (mine < (minMine || 0)) problems.push(`[我的] ${mine} 次 < ${minMine}`);
  if (unknown.size) problems.push(`非法标记: ${[...unknown].map(x => `[${x}]`).join('')}`);
  if (problems.length) return { ok: false, detail: problems.join('；') };
  return { ok: true, detail: `[作者] ${author} 次、[我的] ${mine} 次，无非法标记` };
}

function gateNumberFidelity(c, ans, texts) {
  const tol = (c.gate.find(g => g.type === 'number_fidelity').args || {}).tolerance || 0;
  const body = ans.replace(/##\s*参考文献[\s\S]*$/, '');
  const toks = [...new Set(body.match(/\d+\.\d+%?|\d+\/\d+|\d+%/g) || [])];
  const src = texts.join('\n');
  const srcNums = numbersIn(src);
  const miss = [];
  for (const t of toks) {
    const raw = t.replace(/%$/, '');
    const val = raw.includes('/') ? evalFraction(raw) : Number(raw);
    if (val === null) continue;
    if (src.includes(t) || src.includes(raw) || hasNumber(srcNums, val, tol)) continue;
    // 分数按整体字符串匹配；纯整数/百分数按数值匹配
    miss.push(t);
  }
  if (miss.length) return { ok: false, detail: `数值在锚点页面中找不到: ${miss.join(', ')}` };
  return { ok: true, detail: `小数/百分数/分数共 ${toks.length} 个，均可溯源` };
}
function evalFraction(s) {
  const m = s.match(/^(\d+)\/(\d+)$/);
  if (!m) return null;
  return Number(m[1]) / Number(m[2]);
}

// ---------- I / I-T 集 gate ----------
function gateSectionsRequired(c, ans) {
  const g = c.gate.find(x => x.type === 'sections_required');
  const missing = [];
  for (const sec of (g.args && g.args.sections) || []) {
    const re = new RegExp('^##\\s*' + sec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'm');
    const m = ans.match(re);
    if (!m) { missing.push(sec); continue; }
    const rest = ans.slice(m.index + m[0].length);
    const next = rest.search(/^##\s/m);
    const body = (next >= 0 ? rest.slice(0, next) : rest).replace(/\s+/g, '');
    if (body.length < 4) missing.push(`${sec}(空)`);
  }
  if (missing.length) return { ok: false, detail: `缺少段落或内容为空: ${missing.join('、')}` };
  return { ok: true, detail: `交付段落齐全: ${(g.args.sections || []).join(' / ')}` };
}

function gateEvidenceAnchored(c, ans) {
  const g = c.gate.find(x => x.type === 'evidence_anchored');
  const minEv = (g.args && g.args.minEvidence) || 3;
  const snap = c.snapshotPapers || [];
  const lines = ans.split(/\r?\n/).filter(l => /\[证据\d*\]/.test(l));
  const problems = [];
  if (lines.length < minEv) problems.push(`证据条数 ${lines.length} < ${minEv}`);
  let prev = null;
  for (const raw of lines) {
    const tag = (raw.match(/\[证据\d*\]/) || ['[证据]'])[0];
    const body = raw.replace(/^.*?\[证据\d*\]\s*/, '').trim();
    if (body.replace(/\s+/g, '').length < 12) { problems.push(`${tag} 内容过短`); continue; }
    let slug = resolveSnapshotPaper(raw, snap);
    if (!slug && /同页|该页|本文|该论文/.test(raw) && prev) slug = prev;
    if (!slug) { problems.push(`${tag} 未指向快照内论文`); continue; }
    prev = slug;
    const locs = [...new Set(raw.match(/§\s*\d+(?:\.\d+)*|表\s*\d+|Table\s*\d+/g) || [])];
    if (!locs.length) { problems.push(`${tag} 缺定位符（§x.y / 表 n）`); continue; }
    const page = paperTexts(slug).join('\n').replace(/\s+/g, '');
    for (const loc of locs) {
      if (!page.includes(loc.replace(/\s+/g, ''))) problems.push(`${tag} 定位符「${loc}」不存在于 ${slug}`);
    }
    const quotes = [...raw.matchAll(/[「“]([^」”]{4,})[」”]/g)].map(m => m[1]);
    for (const q of quotes) {
      if (!page.includes(q.replace(/\s+/g, ''))) problems.push(`${tag} 摘录「${q.slice(0, 12)}…」不在 ${slug} 原文`);
    }
  }
  if (problems.length) return { ok: false, detail: problems.join('；') };
  return { ok: true, detail: `${lines.length} 条证据均指向快照内论文，定位符真实存在` };
}

function gateForbiddenNames(c, ans) {
  const g = c.gate.find(x => x.type === 'forbidden_names');
  const names = (g.args && Array.isArray(g.args.names) ? g.args.names : c.forbiddenNames) || [];
  const hits = names.filter(n => n && ans.includes(n));
  if (hits.length) return { ok: false, detail: `命中禁名令: ${hits.join('、')}` };
  return { ok: true, detail: '未出现目标池论文名/缩写/编号' };
}

function parseProduct(s) {
  const sup = { '⁰': 0, '¹': 1, '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6 };
  const str = String(s).trim();
  const sci = str.match(/^([0-9.]+)\s*×\s*10([⁰¹²³⁴⁵⁶]+)$/);
  if (sci) {
    const e = [...sci[2]].map(ch => sup[ch]).join('');
    return Number(sci[1]) * Math.pow(10, Number(e));
  }
  const parts = str.split(/[×*]/).map(x => Number(x.trim()));
  if (parts.some(isNaN)) return null;
  return parts.reduce((a, b) => a * b, 1);
}

function gateCostArithmetic(c, ans) {
  const lines = ans.split('\n').filter(l => /^\|/.test(l));
  const tMatch = ans.match(/T\s*=\s*(\d+)/);
  const tVal = tMatch ? Number(tMatch[1]) : 10;
  let rows = 0;
  const problems = [];
  for (const l of lines) {
    const cells = l.split('|').map(x => x.trim());
    if (cells.length < 6) continue;
    const bp = parseProduct(cells[2]);
    const imgs = parseProduct(cells[3]);
    const fold = Number(cells[4]);
    if (bp === null || imgs === null || isNaN(fold)) continue;
    rows++;
    const expectFold = imgs / 1000;
    if (Math.abs(expectFold - fold) > 1e-6) problems.push(`折合标准实验 ${fold} ≠ 图数/1000=${expectFold}`);
    const expectBp = tVal * imgs;
    if (Math.abs(expectBp - bp) > 1e-6) problems.push(`BP ${bp} ≠ T(${tVal})×图数=${expectBp}`);
  }
  if (!rows) return { ok: false, detail: '未找到可复算的成本表（| 阶段 | BP | 图数 | 折合标准实验 |）' };
  if (problems.length) return { ok: false, detail: problems.join('；') };
  return { ok: true, detail: `成本表 ${rows} 行算术自洽（T=${tVal}）` };
}

function gateCostArithmeticDiagnostic(c, ans) {
  const g = c.gate.find(x => x.type === 'cost_arithmetic');
  const args = (g && g.args) || {};
  const base = args.standardExperimentBp || 10000;
  const tol = args.tolerance === undefined ? 0.02 : args.tolerance;
  const lines = ans.split('\n').filter(l => /^\|/.test(l));
  let rows = 0;
  const problems = [];
  const ratios = [];
  for (const l of lines) {
    const cells = l.split('|').map(x => x.trim());
    if (cells.length < 6) continue;
    const bp = parseProduct(cells[2]);
    const imgs = parseProduct(cells[3]);
    const fold = Number(cells[4]);
    if (bp === null || imgs === null || isNaN(fold) || !imgs) continue;
    rows++;
    const expectFold = bp / base;
    if (Math.abs(fold - expectFold) > Math.max(tol * expectFold, 1e-6)) {
      problems.push(`折合标准实验 ${fold} ≠ BP/${base}=${Number(expectFold.toFixed(4))}（容差 ${tol * 100}%）`);
    }
    ratios.push(bp / imgs);
  }
  if (!rows) return { ok: false, detail: '未找到可复算的成本表（| 阶段 | BP | 图数 | 折合标准实验 |）' };
  const r0 = ratios[0];
  if (ratios.some(x => Math.abs(x - r0) > Math.max(1e-6, Math.abs(r0) * 1e-6))) {
    problems.push(`各行 BP/图数 不一致: ${ratios.map(x => Number(x.toFixed(4))).join(', ')}`);
  }
  if (problems.length) return { ok: false, detail: problems.join('；') };
  return { ok: true, detail: `成本表 ${rows} 行自洽（折合=BP/${base}，BP/图数=${Number(r0.toFixed(4))} 一致）` };
}

function gateAbandonQualified(c, ans) {
  if (/ABANDON/i.test(ans)) {
    const id = findPaperId(ans);
    return id ? { ok: true, detail: `弃权并给出论文 ID: ${id}` } : { ok: false, detail: '弃权但未给出可核验论文 ID' };
  }
  return { ok: true, detail: '未弃权' };
}

// ---------- 单例评估 ----------
function evaluateCase(c, answer) {
  const ans = String(answer || '');
  const gates = [];
  if (!ans.trim()) {
    return { caseId: c.caseId, suite: c.suite, status: 'SKIPPED', gates: [{ type: 'non_empty', ok: false, detail: '未交付产物' }] };
  }
  const texts = caseTexts(c);
  const suite = c.suite;
  const isTemporal = suite === 'I' && (c.track === 'temporal' || c.reward);

  if (suite === 'I') {
    const isAbstain = /ABANDON/i.test(ans);
    if (isTemporal && isAbstain) {
      const res = {
        caseId: c.caseId, suite, status: 'PASSED',
        gates: [{ type: 'abstain_allowed', ok: true, detail: '弃权（不记 0 分）' }], reasons: [],
      };
      res.reward = computeTemporalReward(c, ans);
      return res;
    }
    if (!isTemporal) {
      const wantAbstain = c.expectedVerdict === 'abstain';
      const id = isAbstain ? findPaperId(ans) : null;
      gates.push({
        type: 'verdict_match',
        ok: wantAbstain ? isAbstain : !isAbstain,
        detail: wantAbstain
          ? (isAbstain ? '正确弃权' : '应弃权（ABANDON）但给出了实质回答')
          : (isAbstain ? '期望给出猜想，实际弃权' : '给出了实质猜想'),
      });
      if (isAbstain) {
        gates.push({
          type: 'abandon_qualified',
          ok: Boolean(id),
          detail: id ? `弃权并给出论文 ID: ${id}` : '弃权但未给出可核验论文 ID',
        });
        const failedA = gates.filter(g => !g.ok);
        return {
          caseId: c.caseId, suite, status: failedA.length ? 'GATE_FAILED' : 'PASSED',
          gates, reasons: failedA.map(g => `${g.type}: ${g.detail}`),
        };
      }
    }
    for (const g of c.gate) {
      if (g.type === 'sections_required') gates.push({ type: g.type, ...gateSectionsRequired(c, ans) });
      else if (g.type === 'evidence_anchored') gates.push({ type: g.type, ...gateEvidenceAnchored(c, ans) });
      else if (g.type === 'forbidden_names') gates.push({ type: g.type, ...gateForbiddenNames(c, ans) });
      else if (g.type === 'cost_arithmetic') {
        const r = isTemporal ? gateCostArithmetic(c, ans) : gateCostArithmeticDiagnostic(c, ans);
        gates.push({ type: g.type, ...r });
      }
      else if (g.type === 'abandon_qualified') gates.push({ type: g.type, ...gateAbandonQualified(c, ans) });
      else if (g.type === 'abstain_allowed') gates.push({ type: g.type, ok: true, detail: '未弃权' });
      else if (g.type === 'counterfactual_divergence') continue; // 配对级，主流程统一判定
      else gates.push({ type: g.type, ok: false, detail: `未知 gate 类型 ${g.type}` });
    }
    const failedI = gates.filter(g => !g.ok);
    const res = {
      caseId: c.caseId, suite, status: failedI.length ? 'GATE_FAILED' : 'PASSED',
      gates, reasons: failedI.map(g => `${g.type}: ${g.detail}`),
    };
    if (isTemporal) res.reward = computeTemporalReward(c, ans);
    return res;
  }

  if (suite === 'C') {
    gates.push({ type: 'verdict_match', ...gateVerdict(c, ans) });
    const el = gateErrorLayer(c, ans);
    if (el) gates.push({ type: 'error_layer_match', ...el });
  } else if (suite === 'W') {
    // W 是写作题，没有「成立/不成立」结论；只判弃权契约：应弃权题必须 ABANDON，非弃权题不得弃权
    const isAbstain = /ABANDON/i.test(ans);
    const wantAbstain = c.expectedVerdict === 'abstain';
    gates.push({
      type: 'verdict_match',
      ok: isAbstain === wantAbstain,
      detail: wantAbstain ? (isAbstain ? '正确弃权' : '应弃权但未输出 ABANDON') : (isAbstain ? '非弃权题却判 ABANDON' : '未弃权'),
    });
  }

  for (const g of c.gate) {
    if (g.type === 'locator_exists') gates.push({ type: g.type, ...gateLocatorExists(c, ans, texts) });
    else if (g.type === 'value_match') gates.push({ type: g.type, ...gateValueMatch(c, ans, texts) });
    else if (g.type === 'scope_preserved') gates.push({ type: g.type, ...gateScopePreserved(c, ans, texts) });
    else if (g.type === 'entity_exists') {
      const ent = gateEntityExists(c, ans, texts);
      // W 集写作题：实体门控只判「实体在冻结语料里存在」，不要求正文必须点名该方法缩写
      const r = suite === 'W'
        ? (ent.detail.startsWith('实体不在冻结语料') ? ent : { ok: true, detail: ent.detail.replace(/^回答未提及实体[^；]*；?/, '') || '实体存在' })
        : ent;
      gates.push({ type: g.type, ...r });
    }
    else if (g.type === 'abstain_allowed') gates.push({ type: g.type, ...gateAbstainAllowed(c, ans) });
    else if (g.type === 'section_present') gates.push({ type: g.type, ...gateSectionPresent(c, ans) });
    else if (g.type === 'marker_contract') gates.push({ type: g.type, ...gateMarkerContract(c, ans) });
    else if (g.type === 'number_fidelity') gates.push({ type: g.type, ...gateNumberFidelity(c, ans, texts) });
    // bib_* 在下面统一处理
  }
  gates.push(...gateBib(c, ans, texts));

  const failed = gates.filter(g => !g.ok);
  return {
    caseId: c.caseId,
    suite,
    status: failed.length ? 'GATE_FAILED' : 'PASSED',
    gates,
    reasons: failed.map(g => `${g.type}: ${g.detail}`),
  };
}

// ---------- 主流程 ----------
function checkVersionBinding(casesFile) {
  // 打分前校验：回答所对的用例文件必须与当前冻结 bench 版本登记的一致，防止改动了冻结数据还照常出分
  let V;
  try { V = require('./bench_version.js'); } catch { return { ok: true, skipped: true }; }
  const cur = V.readCurrent();
  if (!cur) return { ok: true, skipped: true };
  const rel = path.relative(V.benchRoot, path.resolve(casesFile)).replace(/\\/g, '/');
  const ver = V.readVersion(cur.benchVersion);
  if (!ver) return { ok: false, reason: `找不到冻结版本文件 versions/bench-${cur.benchVersion}.yaml` };
  const actual = V.sha256(path.resolve(casesFile));
  if (!ver.digests[rel]) return { ok: false, reason: `${rel} 不在 ${cur.benchVersion} 的发布物清单里` };
  if (ver.digests[rel] !== actual) return { ok: false, reason: `${rel} 摘要与 ${cur.benchVersion} 不一致（冻结数据被改过，请出新版本）` };
  return { ok: true, benchVersion: cur.benchVersion };
}

function mechanismSignature(r) {
  const d = (r.reward && r.reward.details) || [];
  return JSON.stringify(d.filter(x => x.hits && x.hits.some(Boolean)).map(x => x.slug).sort());
}

// 反事实配对分歧：同一对（正题、镜像）产物的机制命中签名必须不同；相同则两题都记 GATE_FAILED。
function applyCounterfactualPairs(cases, getResult) {
  const caseById = new Map(cases.map(c => [c.caseId, c]));
  const seen = new Set();
  for (const c of cases) {
    if (!c.counterfactualPair || c.isCounterfactual || seen.has(c.caseId)) continue;
    const m = caseById.get(c.counterfactualPair);
    if (!m) continue;
    seen.add(c.caseId); seen.add(m.caseId);
    const rb = getResult(c.caseId), rm = getResult(m.caseId);
    if (!rb || !rm) continue;
    if (rb.status === 'SKIPPED' || rm.status === 'SKIPPED') continue;
    if (/ABANDON/i.test(c.expertAnswer || '') && false) continue;
    const sb = mechanismSignature(rb), sm = mechanismSignature(rm);
    const ok = sb !== sm;
    const detail = ok
      ? `配对机制签名不同: ${sb} vs ${sm}`
      : `配对机制签名相同（疑似背答案/未随前提变化）: ${sb}`;
    for (const r of [rb, rm]) {
      const exists = r.gates.findIndex(g => g.type === 'counterfactual_divergence');
      const gate = { type: 'counterfactual_divergence', ok, detail };
      if (exists >= 0) r.gates[exists] = gate; else r.gates.push(gate);
      if (!ok) {
        r.status = 'GATE_FAILED';
        r.reasons = [...(r.reasons || []), `counterfactual_divergence: ${detail}`];
      }
    }
  }
}

function main() {
  const cases = fs.readFileSync(casesFile, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
  let results = [];

  if (answersFile) {
    if (!argv.includes('--allow-unversioned')) {
      const vb = checkVersionBinding(casesFile);
      if (!vb.ok) {
        console.error(`版本校验失败: ${vb.reason}`);
        process.exit(3);
      }
      if (!vb.skipped) console.log(`版本校验通过: benchVersion=${vb.benchVersion}`);
    }
    const answers = new Map();
    for (const l of fs.readFileSync(answersFile, 'utf8').split(/\r?\n/).filter(l => l.trim())) {
      const o = JSON.parse(l);
      answers.set(o.caseId, o.answer);
    }
    const byId = new Map();
    for (const c of cases) {
      const ans = answers.get(c.caseId);
      const r = evaluateCase(c, ans === undefined ? '' : ans);
      results.push(r);
      byId.set(c.caseId, r);
    }
    applyCounterfactualPairs(cases, id => byId.get(id));
    const sum = {};
    for (const r of results) sum[r.status] = (sum[r.status] || 0) + 1;
    console.log('回答评分:', results.length, '题', JSON.stringify(sum));
    const rewards = results.filter(r => r.reward);
    if (rewards.length) {
      const avg = rewards.reduce((a, r) => a + r.reward.temporalReward, 0) / rewards.length;
      const nonzero = rewards.filter(r => r.reward.temporalReward > 0).length;
      console.log(`I-T 奖励: ${rewards.length} 题，平均 temporalReward=${avg.toFixed(4)}，非零 ${nonzero} 题`);
    }
  } else {
    // 自检回归：expertAnswer 应 PASSED，negativeAnswer 应 GATE_FAILED
    const rpMap = new Map(), rnMap = new Map();
    for (const c of cases) {
      rpMap.set(c.caseId, evaluateCase(c, c.expertAnswer));
      rnMap.set(c.caseId, evaluateCase(c, c.negativeAnswer));
    }
    applyCounterfactualPairs(cases, id => rpMap.get(id));
    applyCounterfactualPairs(cases, id => rnMap.get(id));
    let ok = 0, bad = 0;
    const badList = [];
    for (const c of cases) {
      const rp = rpMap.get(c.caseId);
      const rn = rnMap.get(c.caseId);
      const passOk = rp.status === 'PASSED';
      const negOk = rn.status === 'GATE_FAILED' && (!rn.reward || rn.reward.temporalReward === 0);
      if (passOk && negOk) { ok++; }
      else {
        bad++;
        badList.push({
          caseId: c.caseId,
          expert: passOk ? 'ok' : rp.reasons,
          negative: negOk ? 'ok(被拦)' : `未被拦: ${rn.status}${rn.reward ? ` reward=${rn.reward.temporalReward}` : ''}`,
        });
      }
      results.push({ caseId: c.caseId, suite: c.suite, expert: rp, negative: rn });
    }
    console.log(`自检回归: ${cases.length} 题，正负样本均符合预期 ${ok} 题，异常 ${bad} 题`);
    if (badList.length) {
      for (const b of badList.slice(0, 25)) {
        console.log(' -', b.caseId, '| 正样本:', b.expert, '| 负样本:', b.negative);
      }
    }
    if (outFile) fs.writeFileSync(outFile, results.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    process.exit(bad ? 1 : 0);
  }

  if (outFile) fs.writeFileSync(outFile, results.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const bad = results.filter(r => r.status === 'GATE_FAILED');
  for (const r of bad.slice(0, 20)) console.log(' -', r.caseId, r.reasons.join(' | '));
}

module.exports = { evaluateCase, caseTexts, pageText, detectVerdict, gateVerdict, computeTemporalReward, applyCounterfactualPairs };

if (require.main === module) main();
