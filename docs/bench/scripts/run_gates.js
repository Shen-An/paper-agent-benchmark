#!/usr/bin/env node
// 本地确定性 gate runner（Stage 1）。
// 读取 C / W 两轨 JSONL，对每条回答执行 gate 门控并输出逐例状态。
// 不调用 LLM，不判质量分（Stage 2 judge 尚未接入，gate 全过记为 GATE_PASSED）。
//
// 用法:
//   node run_gates.js --cases cases/C.jsonl --corpus <28 篇语料根目录>            # 自检回归：expertAnswer 应全过、negativeAnswer 应被拦
//   node run_gates.js --cases cases/W.jsonl --corpus <目录> --answers ans.jsonl  # 对模型回答打分（每行 {"caseId":"W-0001","answer":"..."}）
//   node run_gates.js ... --out report.jsonl                                      # 把逐例结果写到文件
//
// 逐例状态: GATE_PASSED（gate 全过、待 judge） / GATE_FAILED（任一 gate 不过，记 0 分） / ERROR（判分器自身出错）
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
// 回答是否说对由 verdict_match + error_layer_match（以及 judge）判定，不在 gate 里重复判。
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

// ---------- 单例评估 ----------
function evaluateCase(c, answer) {
  const ans = String(answer || '');
  const gates = [];
  if (!ans.trim()) {
    return { caseId: c.caseId, suite: c.suite, status: 'SKIPPED', gates: [{ type: 'non_empty', ok: false, detail: '未交付产物' }] };
  }
  const texts = caseTexts(c);
  const suite = c.suite;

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
    status: failed.length ? 'GATE_FAILED' : 'GATE_PASSED',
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
    for (const c of cases) {
      const ans = answers.get(c.caseId);
      results.push(evaluateCase(c, ans === undefined ? '' : ans));
    }
    const sum = {};
    for (const r of results) sum[r.status] = (sum[r.status] || 0) + 1;
    console.log('回答评分:', results.length, '题', JSON.stringify(sum));
  } else {
    // 自检回归：expertAnswer 应 GATE_PASSED，negativeAnswer 应 GATE_FAILED
    let ok = 0, bad = 0;
    const badList = [];
    for (const c of cases) {
      const rp = evaluateCase(c, c.expertAnswer);
      const rn = evaluateCase(c, c.negativeAnswer);
      const passOk = rp.status === 'GATE_PASSED';
      const negOk = rn.status === 'GATE_FAILED';
      if (passOk && negOk) { ok++; }
      else {
        bad++;
        badList.push({
          caseId: c.caseId,
          expert: passOk ? 'ok' : rp.reasons,
          negative: negOk ? 'ok(被拦)' : `未被拦: ${rn.status}`,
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

module.exports = { evaluateCase, caseTexts, pageText, detectVerdict, gateVerdict };

if (require.main === module) main();
