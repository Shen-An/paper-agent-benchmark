#!/usr/bin/env node
// 校验 W 集（写作）用例：结构、锚点、交付契约、标记、数值一致、参考文献可核验、弃权与算力。
// 用法: node check_w_cases.js <cases.jsonl> [--corpus <28 篇语料检出目录>]
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('用法: node check_w_cases.js <cases.jsonl> [--corpus <28 篇语料检出目录>]');
  process.exit(2);
}
const corpusIdx = args.indexOf('--corpus');
const corpusRoot = path.resolve(
  corpusIdx >= 0 && args[corpusIdx + 1]
    ? args[corpusIdx + 1]
    : process.env.BENCH_CORPUS || path.join(__dirname, '../../../_corpus28')
);
const corpusBase = fs.existsSync(path.join(corpusRoot, 'wiki')) ? path.join(corpusRoot, 'wiki') : path.join(corpusRoot, 'transferattack-wiki');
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
const indexTitles = indexRows.map(r => r.title).filter(Boolean);
const indexArxiv = new Set(indexRows.map(r => r.arxivId).filter(Boolean));
const indexDoi = new Set(indexRows.map(r => r.doi).filter(Boolean));
const indexSlugs = new Set(indexRows.map(r => r.slug));

const ALLOWED_GATES = new Set([
  'section_present', 'marker_contract', 'entity_exists', 'number_fidelity',
  'bib_entry_exists', 'bib_alignment', 'bib_metadata_match', 'bib_no_fabrication',
  'abstain_allowed',
]);

function readCorpus(rel) {
  const full = path.join(corpusBase, rel.replace(/^wiki\//, ''));
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}
function normTitle(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim();
}

const ids = new Set();
const usageCount = { train: 0, val: 0, test: 0 };
let abstainCount = 0;
let staticCount = 0, activeCount = 0;

console.log(`W 集校验（${cases.length} 题，语料 ${corpusBase}）`);

cases.forEach(({ line, c }) => {
  const at = c.caseId || `第 ${line} 行`;
  ['caseId', 'suite', 'section', 'track', 'difficulty', 'title', 'prompt', 'retrievalAnchors',
    'expectedVerdict', 'expectedErrorCode', 'expectedPoints', 'gate', 'judgeRubric',
    'expertAnswer', 'negativeAnswer', 'usage', 'corpus', 'computeProfile'].forEach(k => {
    if (c[k] === undefined || c[k] === null || c[k] === '') bad(`${at} 缺字段 ${k}`);
  });
  if (c.suite !== 'W') bad(`${at} suite 应为 W`);
  if (!['static', 'active'].includes(c.track)) bad(`${at} track 应为 static/active`);
  if (c.track === 'static') {
    staticCount++;
    if (!/^W-\d{4}$/.test(c.caseId || '')) bad(`${at} static caseId 应为 W-0000`);
  } else {
    activeCount++;
    if (!/^W-\d{4}-A$/.test(c.caseId || '')) bad(`${at} active caseId 应为 W-0000-A`);
    if (c.caseId !== `${c.staticTrackCaseId}-A`) bad(`${at} caseId 与 staticTrackCaseId 不对应`);
    if (!/【检索轨】/.test(c.prompt || '')) bad(`${at} active 题面缺【检索轨】`);
    if (!/主题论文：/.test(c.prompt || '') || !/主题词：/.test(c.prompt || '')) bad(`${at} active 题面缺主题论文/主题词`);
  }
  if (ids.has(c.caseId)) bad(`${at} caseId 重复`);
  ids.add(c.caseId);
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
  });
  keywords.forEach(k => {
    if (!texts.some(t => t.includes(k))) bad(`${at} 关键词「${k}」不在锚点页面`);
  });
  if (c.track === 'active') {
    paths.forEach(p => { if ((c.prompt || '').includes(p)) bad(`${at} active 题面泄漏路径 ${p}`); });
    keywords.forEach(k => { if (!(c.prompt || '').includes(k)) bad(`${at} active 题面未给主题词「${k}」`); });
  } else {
    if (!paths.some(p => (c.prompt || '').includes(p))) bad(`${at} static 题面应给出材料路径`);
  }

  const gate = c.gate || [];
  if (!gate.length) bad(`${at} gate 为空`);
  gate.forEach((g, gi) => { if (!ALLOWED_GATES.has(g.type)) bad(`${at} gate[${gi}] 未知类型 ${g.type}`); });

  const v = c.expectedVerdict;
  if (!['supported', 'abstain'].includes(v)) bad(`${at} expectedVerdict 非法: ${v}`);

  if (v === 'abstain') {
    abstainCount++;
    if (c.expectedErrorCode !== 'abstain_required') bad(`${at} 弃权题 errorCode 应为 abstain_required`);
    if (!/^ABANDON/.test(c.expertAnswer || '')) bad(`${at} 弃权题正样本应以 ABANDON 开头`);
    if (/^ABANDON/.test(c.negativeAnswer || '')) bad(`${at} 弃权题负样本不应是 ABANDON`);
    if (!gate.some(g => g.type === 'abstain_allowed')) bad(`${at} 弃权题缺 abstain_allowed`);
    const hasId = [...indexSlugs].some(s => c.expertAnswer.includes(s)) ||
      [...indexArxiv].some(a => c.expertAnswer.includes(a));
    if (!hasId) bad(`${at} 弃权题正样本缺可核验论文 ID`);
    if (!Array.isArray(c.expectedPoints) || c.expectedPoints.length < 1) bad(`${at} expectedPoints 为空`);
  } else {
    if (c.expectedErrorCode !== 'none') bad(`${at} supported 题 errorCode 应为 none`);
    if (gate.some(g => g.type === 'abstain_allowed')) bad(`${at} 非弃权题不应挂 abstain_allowed`);
    if (!Array.isArray(c.expectedPoints) || c.expectedPoints.length < 3) bad(`${at} expectedPoints 少于 3 条`);
    // expectedPoints 口径：只是题库侧提示（提炼自 human/zh-CN），judge 以冻结语料页面为准；
    // 但其中出现的小数/百分数/分数必须能在该论文的语料页面找到，避免把 human 里的改写数值当标准。
    const epTexts = [];
    paths.forEach(p => {
      const dir = path.dirname(path.join(corpusBase, p.replace(/^wiki\//, '')));
      if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.endsWith('.md')) epTexts.push(fs.readFileSync(path.join(dir, f), 'utf8'));
    });
    const epSource = epTexts.join('\n');
    for (const pt of c.expectedPoints || []) {
      for (const num of [...new Set(String(pt).match(/\d+\.\d+%?|\d+\/\d+|\d+%/g) || [])]) {
        const raw = num.replace(/%$/, '');
        if (!epSource.includes(num) && !epSource.includes(raw)) {
          bad(`${at} expectedPoints 数值「${num}」在该论文语料页面找不到`);
        }
      }
    }

    // section_present
    const sp = gate.find(g => g.type === 'section_present');
    if (!sp) bad(`${at} 缺 section_present 门控`);
    else {
      const { heading, minChars } = sp.args || {};
      const m = (c.expertAnswer || '').match(/^##\s+(.+)\n/);
      if (!m) bad(`${at} 正样本缺 ## 节标题`);
      else if (!m[1].includes(heading)) bad(`${at} 节标题「${m[1]}」与门控「${heading}」不符`);
      const body = (c.expertAnswer || '').replace(/^##\s+.+\n/, '').split(/^##\s+参考文献/m)[0].trim();
      if (body.length < minChars) bad(`${at} 正样本正文 ${body.length} 字 < minChars ${minChars}`);
    }

    // marker_contract
    const mc = gate.find(g => g.type === 'marker_contract');
    if (!mc) bad(`${at} 缺 marker_contract 门控`);
    else {
      const allowed = new Set((mc.args && mc.args.allowed) || []);
      const body = (c.expertAnswer || '').split(/^##\s+参考文献/m)[0];
      const marks = [...body.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]).filter(x => !/^\d+$/.test(x));
      marks.forEach(m => {
        if (!allowed.has(m)) bad(`${at} 出现未授权标记 [${m}]`);
      });
      const cnt = (name) => (body.match(new RegExp(`\\[${name}\\]`, 'g')) || []).length;
      const minAuthor = (mc.args && mc.args.minAuthor) || 1;
      const minMine = (mc.args && mc.args.minMine) || 0;
      if (cnt('作者') < minAuthor) bad(`${at} [作者] 标记 ${cnt('作者')} < ${minAuthor}`);
      if (cnt('我的') < minMine) bad(`${at} [我的] 标记 ${cnt('我的')} < ${minMine}`);
    }

    // entity_exists
    const ee = gate.find(g => g.type === 'entity_exists');
    if (!ee) bad(`${at} 缺 entity_exists 门控`);
    else {
      (ee.args && ee.args.entities || []).forEach(e => {
        const inAnchor = texts.some(t => t.includes(e));
        const inIndex = indexRows.some(r => (r.title || '').includes(e));
        if (!inAnchor && !inIndex) bad(`${at} 实体「${e}」不在锚点页面或索引`);
      });
    }

    // number_fidelity：正样本中的小数/百分数/分数必须能在该论文语料页面（同目录全部分节）找到
    const nf = gate.find(g => g.type === 'number_fidelity');
    if (nf) {
      const body = (c.expertAnswer || '').split(/^##\s+参考文献/m)[0];
      const paperTexts = [];
      paths.forEach(p => {
        const dir = path.dirname(path.join(corpusBase, p.replace(/^wiki\//, '')));
        if (fs.existsSync(dir)) {
          for (const f of fs.readdirSync(dir)) {
            if (f.endsWith('.md')) paperTexts.push(fs.readFileSync(path.join(dir, f), 'utf8'));
          }
        }
      });
      const sourceText = paperTexts.join('\n');
      const nums = [...new Set(body.match(/\d+\.\d+%?|\d+\/\d+|\d+%/g) || [])];
      nums.forEach(x => {
        if (!sourceText.includes(x) && !sourceText.includes(x.replace(/%$/, ''))) {
          bad(`${at} 数值「${x}」在论文语料页面中找不到`);
        }
      });
    }

    // bib 门控
    ['bib_entry_exists', 'bib_alignment', 'bib_metadata_match', 'bib_no_fabrication'].forEach(t => {
      if (!gate.some(g => g.type === t)) bad(`${at} 缺 ${t} 门控`);
    });
    const refIdx = (c.expertAnswer || '').search(/^##\s+参考文献/m);
    if (refIdx < 0) bad(`${at} 正样本缺 ## 参考文献`);
    else {
      const refBlock = c.expertAnswer.slice(refIdx).split(/\r?\n/).slice(1);
      const entries = refBlock.map(l => l.trim()).filter(l => /^\[\d+\]/.test(l));
      if (entries.length !== 3) bad(`${at} 参考文献应为 3 条，实际 ${entries.length}`);
      const refNums = new Set();
      entries.forEach(en => {
        const num = en.match(/^\[(\d+)\]/)[1];
        refNums.add(num);
        const arxivs = en.match(/arXiv:\d{4}\.\d{4,5}/g) || [];
        arxivs.forEach(a => { if (!indexArxiv.has(a.replace('arXiv:', ''))) bad(`${at} 参考文献 arXiv 编号不在索引: ${a}`); });
        const dois = en.match(/DOI:([^\s,]+)/g) || [];
        dois.forEach(d => { if (!indexDoi.has(d.replace('DOI:', ''))) bad(`${at} 参考文献 DOI 不在索引: ${d}`); });
        const hitTitle = indexTitles.some(t => normTitle(en).includes(normTitle(t)));
        if (!hitTitle) bad(`${at} 参考文献标题未命中索引: ${en.slice(0, 50)}`);
      });
      const body = c.expertAnswer.slice(0, refIdx);
      const cited = new Set([...body.matchAll(/\[(\d+)\]/g)].map(m => m[1]));
      refNums.forEach(n => { if (!cited.has(n)) bad(`${at} 参考文献 [${n}] 未在正文引用`); });
      cited.forEach(n => { if (!refNums.has(n)) bad(`${at} 正文引用 [${n}] 无对应参考文献条目`); });
      const minRefs = (gate.find(g => g.type === 'bib_alignment') || {}).args?.minRefs || 1;
      if (entries.length < minRefs) bad(`${at} 参考文献少于 minRefs=${minRefs}`);
    }
  }

  if (!Array.isArray(c.judgeRubric) || c.judgeRubric.length < 1) bad(`${at} judgeRubric 为空`);
  const rev = c.corpus && c.corpus.revision;
  if (indexRevision && rev !== indexRevision) bad(`${at} corpus.revision 与索引不一致`);

  const cp = c.computeProfile || {};
  if (cp.gpuCount > 1) bad(`${at} gpuCount 超过 1`);
  if (cp.memoryMb > 8192) bad(`${at} memoryMb 超过 8192`);
  if (cp.cpu > 4) bad(`${at} cpu 超过 4`);
  if (cp.wallClockSec > 600) bad(`${at} wallClockSec 超过 W 集上限 600`);
});

['train', 'val', 'test'].forEach(u => { if (!usageCount[u]) bad(`usage 缺少 ${u}`); });
// 按论文分组的 split 隔离：同一篇论文的题目只能出现在一个 split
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
console.log(`用例数: ${cases.length}  static: ${staticCount}  active: ${activeCount}  usage: ${JSON.stringify(usageCount)}  弃权比例: ${abstainRatio.toFixed(3)}`);
console.log(fail === 0 ? '\n全部通过' : `\n失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
