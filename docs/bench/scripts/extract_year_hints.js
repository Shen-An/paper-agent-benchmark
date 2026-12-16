#!/usr/bin/env node
/**
 * 从知识库 digest.md 提取「本篇论文」的时间线索，辅助维护 paper-years.yaml。
 *
 * 难点：正文里大量 arXiv ID 属于被引文献而非本篇。本脚本按行内标志分级：
 *   SELF  — 含「本文 PDF」「第 1 页页脚」等标志，大概率是本篇
 *   PEND  — 位于「待核/版本/会议」段但未明确指向本篇，需人工判断
 *   OTHER — 明确指向他人（如"把 X 列为基线"），不可当本篇
 *   WEAK  — 只有年份数字，参考价值低
 *
 * 用法：
 *   node extract_year_hints.js <digest.md> [digest.md ...]
 *   node extract_year_hints.js --dir <本地知识库目录>
 *
 * 输出 JSON。置信度最终由人判定，脚本只做候选提取，不做决定。
 */

const fs = require('fs');
const path = require('path');

const SELF_MARKERS = [
  '本文 PDF', '本文的 PDF', '本文是 arXiv', '本文的 arXiv',
  '页脚印有', '页脚 arXiv', '页脚有水印',
  '第 1 页页脚', '首页页脚', '正文第 1 页',
  'PDF 第 1 页', 'PDF 元数据', '文件本身是',
  '按 20', '本次投喂未核对',
];
const PENDING_MARKERS = ['待核', '版本', '会议', '发表信息', '出版'];
const OTHER_MARKERS = ['被引', '参考文献', '前人', '该工作', '列为基线'];

function classify(line) {
  const hasSelf = SELF_MARKERS.some((m) => line.includes(m));
  const hasOther = OTHER_MARKERS.some((m) => line.includes(m));
  const hasPending = PENDING_MARKERS.some((m) => line.includes(m));
  if (hasSelf) return 'SELF';
  if (hasOther) return 'OTHER';
  if (hasPending) return 'PEND';
  return 'WEAK';
}

function extract(file) {
  const text = fs.readFileSync(file, 'utf8');
  const normalized = file.replace(/\\/g, '/');
  const slugM = normalized.match(/papers\/([^/]+)\/digest\.md$/)
    || normalized.match(/([^/]+)\.md$/);           // 兼容本地导出的扁平文件名
  const dirM = normalized.match(/adversarial-examples\/([^/]+)\/papers/)
    || normalized.match(/\/([^/]+)__[^/]+\.md$/);  // 兼容 <direction>__<slug>.md
  const slug = slugM ? slugM[1].replace(/^.*__/, '') : path.basename(path.dirname(file));
  const direction = dirM ? dirM[1] : 'unknown';

  const hints = [];
  text.split(/\r?\n/).forEach((line, i) => {
    // 必须含 arXiv ID / 年份 / 英文月日之一，且位于本篇或待核语境
    const hasTimeToken = /arXiv:\d{4}\.\d{4,5}|20[12][0-9]|\d{1,2}\s+[A-Z][a-z]{2}\s+20[12][0-9]/.test(line);
    if (!hasTimeToken) return;
    if (!SELF_MARKERS.concat(PENDING_MARKERS, OTHER_MARKERS).some((m) => line.includes(m))) return;

    const arxivIds = Array.from(line.matchAll(/arXiv:(\d{4})\.(\d{4,5})/g))
      .map((x) => `${x[1]}.${x[2]}`);
    const years = [...new Set(
      Array.from(line.matchAll(/\b(20[12][0-9])\b/g)).map((m) => +m[1])
    )];
    const dates = [
      ...(line.match(/\b20\d{2}-\d{2}-\d{2}\b/g) || []),
      ...Array.from(line.matchAll(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(20[12][0-9])/g))
        .map((m) => `${m[1]} ${m[2]} ${m[3]}`),
    ];

    hints.push({
      line: i + 1,
      class: classify(line),
      arxivIds,
      dates: [...new Set(dates)],
      years,
      // arXiv ID 前四位即 submission 年月，这是最强线索
      inferredYear: arxivIds.length ? 2000 + parseInt(arxivIds[0].slice(0, 2), 10) : (years[0] || null),
      text: line.trim().slice(0, 220),
    });
  });

  return { slug, direction, hints };
}

function collectFiles(args) {
  if (args[0] === '--dir') {
    const root = args[1];
    if (!root || !fs.existsSync(root)) {
      console.error('目录不存在:', root);
      process.exit(1);
    }
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(d, e.name);
      return e.isDirectory() ? walk(p) : (e.name === 'digest.md' ? [p] : []);
    });
    return walk(root);
  }
  return args;
}

const files = collectFiles(process.argv.slice(2));
if (files.length === 0) {
  console.error('用法: node extract_year_hints.js <digest.md> ... | --dir <知识库目录>');
  process.exit(1);
}

console.log(JSON.stringify(files.map(extract), null, 2));
