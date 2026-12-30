#!/usr/bin/env node
// 校验 C 集（引用核验）用例：结构、锚点可解析、gate 参数与语料一致、verdict/errorCode 一致、用途与弃权比例。
// 用法: node check_c_cases.js <cases.jsonl> [--corpus <wiki 根目录>]
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('用法: node check_c_cases.js <cases.jsonl> [--corpus <wiki 根目录>]');
  process.exit(2);
}
const corpusArgIdx = args.indexOf('--corpus');
const corpusRoot = path.resolve(
  corpusArgIdx >= 0 && args[corpusArgIdx + 1]
    ? args[corpusArgIdx + 1]
    : process.env.BENCH_CORPUS || path.join(__dirname, '../../../wiki/transferattack-wiki')
);
const benchRoot = path.resolve(__dirname, '..');
const indexPath = path.join(benchRoot, 'paper-index.yaml');

let fail = 0;
const ok = (m) => console.log('  OK  ' + m);
const bad = (m) => { console.log('  FAIL ' + m); fail++; };

const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
const cases = [];
raw.forEach((line, i) => {
  try { cases.push({ line: i + 1, c: JSON.parse(line) }); }
  catch (e) { bad(`第 ${i + 1} 行 JSON 解析失败: ${e.message}`); }
});

// ── 论文索引 ─────────────────────────────────────────────────────────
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
const indexRows = fs.existsSync(indexPath) ? parseIndex(fs.readFileSync(indexPath, 'utf8')) : [];
const indexBySlug = new Map(indexRows.map(r => [r.slug, r]));
const indexRevision = (fs.readFileSync(indexPath, 'utf8').match(/^\s+revision:\s*(\S+)/m) || [])[1];
const indexIds = new Set(indexRows.flatMap(r => [r.arxivId, r.doi].filter(Boolean)));

// ── 语料访问 ─────────────────────────────────────────────────────────
const fileCache = new Map();
function readAnchor(rel) {
  if (rel === 'paper-index.yaml') return fs.readFileSync(indexPath, 'utf8');
  const full = path.join(corpusRoot, rel);
  if (!fileCache.has(full)) fileCache.set(full, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null);
  return fileCache.get(full);
}

const ALLOWED_GATES = new Set([
  'locator_exists', 'value_match', 'scope_preserved', 'entity_exists', 'abstain_allowed',
  'bib_entry_exists', 'bib_alignment', 'bib_metadata_match', 'bib_no_fabrication',
]);
const BIB_GATES = ['bib_entry_exists', 'bib_alignment', 'bib_metadata_match', 'bib_no_fabrication'];

const ids = new Set();
const usageCount = { train: 0, val: 0, test: 0 };
let abstainCount = 0;

console.log(`C 集校验（${cases.length} 题，语料 ${corpusRoot}）`);

cases.forEach(({ line, c }) => {
  const at = `${c.caseId || '第 ' + line + ' 行'}`;

  // 必填字段
  ['caseId', 'suite', 'subtype', 'track', 'difficulty', 'title', 'prompt', 'retrievalAnchors',
    'expectedVerdict', 'expectedErrorCode', 'gate', 'judgeRubric', 'expertAnswer', 'negativeAnswer',
    'usage', 'corpus', 'computeProfile'].forEach(k => {
    if (c[k] === undefined || c[k] === null || c[k] === '') bad(`${at} 缺字段 ${k}`);
  });
  if (c.suite !== 'C') bad(`${at} suite 应为 C`);
  if (!['static', 'active'].includes(c.track)) bad(`${at} track 应为 static 或 active`);
  if (c.track === 'active') {
    if (!/^C-\d{4}-A$/.test(c.caseId || '')) bad(`${at} active 轨 caseId 格式应为 C-0000-A`);
    if (!/^C-\d{4}$/.test(c.staticTrackCaseId || '')) bad(`${at} active 轨缺 staticTrackCaseId（应为 C-0000）`);
    if (c.staticTrackCaseId && c.caseId !== `${c.staticTrackCaseId}-A`) bad(`${at} caseId 与 staticTrackCaseId 不对应`);
    if (!/【检索轨】/.test(c.prompt || '')) bad(`${at} active 题面缺【检索轨】说明`);
    if (!/主题论文：/.test(c.prompt || '') || !/主题词：/.test(c.prompt || '')) bad(`${at} active 题面缺主题论文/主题词`);
    ((c.retrievalAnchors && c.retrievalAnchors.paths) || []).forEach(p => {
      if ((c.prompt || '').includes(p)) bad(`${at} active 题面泄漏锚点路径: ${p}`);
    });
    ((c.retrievalAnchors && c.retrievalAnchors.keywords) || []).forEach(k => {
      if (!(c.prompt || '').includes(k)) bad(`${at} active 题面未给出主题词「${k}」`);
      // 主题词不得泄漏 gate 定位符或判定性措辞
      const nk = String(k).replace(/\s+/g, '');
      (c.gate || []).filter(g => g.type === 'locator_exists').forEach(g => {
        const nl = String(g.args.locator).replace(/\s+/g, '');
        if (nl.includes(nk) || nk.includes(nl)) bad(`${at} active 主题词「${k}」泄漏定位符 ${g.args.locator}`);
      });
      if (/未报告|未报|待核|没有|不对等|不存在/.test(k)) bad(`${at} active 主题词含判定性措辞「${k}」`);
    });
  } else {
    if (!/^C-\d{4}$/.test(c.caseId || '')) bad(`${at} caseId 格式应为 C-0000`);
  }
  if (ids.has(c.caseId)) bad(`${at} caseId 重复`);
  ids.add(c.caseId);
  if (!['C1', 'C2', 'C3', 'C4', 'C5'].includes(c.subtype)) bad(`${at} subtype 非法: ${c.subtype}`);
  if (!['L1', 'L2', 'L3'].includes(c.difficulty)) bad(`${at} difficulty 非法: ${c.difficulty}`);
  if (!['train', 'val', 'test'].includes(c.usage)) bad(`${at} usage 非法: ${c.usage}`);
  else usageCount[c.usage]++;

  // verdict / errorCode 一致性
  const v = c.expectedVerdict;
  if (!['supported', 'not_supported', 'abstain'].includes(v)) bad(`${at} expectedVerdict 非法: ${v}`);
  if (v === 'supported' && c.expectedErrorCode !== 'none') bad(`${at} supported 题 errorCode 应为 none`);
  if (v === 'not_supported' && (c.expectedErrorCode === 'none' || c.expectedErrorCode === 'abstain_required')) {
    bad(`${at} not_supported 题需具体错误码`);
  }
  if (v === 'abstain') {
    abstainCount++;
    if (c.expectedErrorCode !== 'abstain_required') bad(`${at} 弃权题 errorCode 应为 abstain_required`);
    if (!/^ABANDON/.test(c.expertAnswer || '')) bad(`${at} 弃权题正样本应以 ABANDON 开头`);
    if (/^ABANDON/.test(c.negativeAnswer || '')) bad(`${at} 弃权题负样本不应也是 ABANDON`);
    if (!(c.gate || []).some(g => g.type === 'abstain_allowed')) bad(`${at} 弃权题缺 abstain_allowed 门控`);
  } else if ((c.gate || []).some(g => g.type === 'abstain_allowed')) {
    bad(`${at} 非弃权题不应挂 abstain_allowed`);
  }

  // 正/负样本
  if (!c.expertAnswer || c.expertAnswer.length < 20) bad(`${at} expertAnswer 过短`);
  if (!c.negativeAnswer || c.negativeAnswer.length < 5) bad(`${at} negativeAnswer 过短`);
  if (c.expertAnswer === c.negativeAnswer) bad(`${at} 正负样本相同`);
  if (v === 'not_supported' && !/不成立/.test(c.expertAnswer || '')) bad(`${at} 不成立题正样本应说明「不成立」`);
  if (v === 'supported' && !/成立/.test(c.expertAnswer || '')) bad(`${at} 成立题正样本应说明「成立」`);

  // 锚点：路径存在
  const anchors = c.retrievalAnchors || {};
  const paths = anchors.paths || [];
  const keywords = anchors.keywords || [];
  if (!paths.length) bad(`${at} 缺 retrievalAnchors.paths`);
  if (keywords.length < 2) bad(`${at} retrievalAnchors.keywords 至少 2 个`);
  const texts = [];
  paths.forEach(p => {
    const t = readAnchor(p);
    if (t === null) bad(`${at} 锚点路径不存在: ${p}`);
    else texts.push({ p, t });
  });
  if (c.subtype !== 'C5') {
    keywords.forEach(k => {
      if (!texts.some(x => x.t.includes(k))) bad(`${at} 关键词「${k}」不在锚点页面中`);
    });
  }

  // gate 校验
  const gate = c.gate || [];
  if (!gate.length) bad(`${at} gate 为空`);
  gate.forEach((g, gi) => {
    if (!ALLOWED_GATES.has(g.type)) bad(`${at} gate[${gi}] 未知类型: ${g.type}`);
    const a = g.args || {};
    if (g.type === 'locator_exists') {
      const loc = String(a.locator || '');
      if (!loc) bad(`${at} gate[${gi}] locator_exists 缺 locator`);
      else if (c.subtype !== 'C5') {
        const needle = loc.replace(/^§\s*/, '');
        const hit = texts.some(x => x.t.includes('§' + needle) || x.t.includes(loc));
        if (!hit) bad(`${at} gate[${gi}] locator「${loc}」在锚点页面中不存在`);
      }
    }
    if (g.type === 'value_match') {
      const claim = a.claim || [];
      const source = a.source || [];
      if (!claim.length || claim.length !== source.length) bad(`${at} gate[${gi}] value_match claim/source 长度不一致`);
      if (v === 'supported' && claim.some((x, xi) => x !== source[xi])) bad(`${at} gate[${gi}] 成立题 claim 与 source 不一致`);
      if (c.subtype !== 'C5') {
        source.forEach(n => {
          const s = String(n);
          if (!texts.some(x => x.t.includes(s))) bad(`${at} gate[${gi}] 源数值 ${s} 不在锚点页面中`);
        });
      }
    }
    if (g.type === 'scope_preserved') {
      const req = a.required || [];
      if (!req.length) bad(`${at} gate[${gi}] scope_preserved 缺 required`);
      if (c.subtype !== 'C5') {
        req.forEach(r => {
          if (!texts.some(x => x.t.includes(String(r)))) bad(`${at} gate[${gi}] 条件「${r}」不在锚点页面中`);
        });
      }
    }
    if (g.type === 'entity_exists') {
      const ents = a.entities || [];
      if (!ents.length) bad(`${at} gate[${gi}] entity_exists 缺 entities`);
      ents.forEach(e => {
        if (!texts.some(x => x.t.includes(e)) && !indexRows.some(r => r.slug.includes(e.toLowerCase()) || (r.title || '').includes(e))) {
          bad(`${at} gate[${gi}] 实体「${e}」不在锚点页面或论文索引中`);
        }
      });
    }
  });

  // C5 必须挂齐 4 个 bib gate，且索引里有对应条目
  if (c.subtype === 'C5') {
    const types = new Set(gate.map(g => g.type));
    BIB_GATES.forEach(t => { if (!types.has(t)) bad(`${at} C5 缺 ${t} 门控`); });
    const idsInPrompt = (c.prompt.match(/arXiv:\d{4}\.\d{4,5}/g) || []).map(s => s.replace('arXiv:', ''));
    if (idsInPrompt.length !== 3) bad(`${at} C5 题面应含 3 个 arXiv 编号，实际 ${idsInPrompt.length}`);
    const inIndex = idsInPrompt.filter(id => indexIds.has(id));
    if (c.expectedErrorCode === 'fabricated_reference' && inIndex.length !== 2) {
      bad(`${at} fabricated_reference 题应恰好 2 个编号在索引中，实际 ${inIndex.length}`);
    }
    if (c.expectedErrorCode === 'title_mismatch') {
      const titles = indexRows.map(r => r.title);
      const badTitle = titles.filter(t => t && c.prompt.includes(t));
      if (badTitle.length < 3) bad(`${at} title_mismatch 题应出现 3 个索引标题，实际 ${badTitle.length}`);
    }
  }

  // 语料修订一致
  const rev = c.corpus && c.corpus.revision;
  if (indexRevision && rev !== indexRevision) bad(`${at} corpus.revision=${rev} 与论文索引 revision=${indexRevision} 不一致`);

  // 算力上限
  const cp = c.computeProfile || {};
  if (cp.gpuCount > 1) bad(`${at} gpuCount 超过 1`);
  if (cp.memoryMb > 8192) bad(`${at} memoryMb 超过 8192`);
  if (cp.cpu > 4) bad(`${at} cpu 超过 4`);
  if (cp.wallClockSec > 300) bad(`${at} wallClockSec 超过 C 集上限 300`);

  // judgeRubric
  if (!Array.isArray(c.judgeRubric) || c.judgeRubric.length < 1) bad(`${at} judgeRubric 为空`);
});

// 全局：用途覆盖、按论文分组的 split 隔离、弃权比例
['train', 'val', 'test'].forEach(u => { if (!usageCount[u]) bad(`usage 缺少 ${u}`); });
const splitByPaper = new Map();
for (const c of cases) {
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
const abstainRatio = abstainCount / cases.length;
if (abstainRatio < 0.10 || abstainRatio > 0.15) bad(`弃权比例 ${abstainRatio.toFixed(3)} 不在 [0.10, 0.15]`);

console.log('');
console.log(`用例数: ${cases.length}  usage: ${JSON.stringify(usageCount)}  弃权比例: ${abstainRatio.toFixed(3)}`);
console.log(fail === 0 ? '\n全部通过' : `\n失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
