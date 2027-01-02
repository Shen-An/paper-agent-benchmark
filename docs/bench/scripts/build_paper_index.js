#!/usr/bin/env node
// 从冻结语料（28 篇 digest）与 paper-years.yaml 生成 paper-index.yaml。
// 论文索引是 G4 参考文献门控与 C5 子类的唯一事实来源：
//   bib_entry_exists / bib_metadata_match / bib_no_fabrication 都只查这张表。
//
// 用法:
//   node build_paper_index.js --corpus <wiki 根目录> [--years ../paper-years.yaml] [--out ../paper-index.yaml]
//   corpus 根目录需包含 adversarial-examples/<direction>/papers/<slug>/digest.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const corpus = path.resolve(opt('--corpus', path.join(here, '../../../vendor/transferattack-wiki/wiki')));
const yearsFile = path.resolve(opt('--years', path.join(here, '../paper-years.yaml')));
const outFile = path.resolve(opt('--out', path.join(here, '../paper-index.yaml')));

// 语料修订：默认读仓库 vendor/transferattack-wiki.lock.json 的 commit，可用 --revision 覆盖
function defaultRevision() {
  try {
    const repoRoot = path.resolve(here, '../../..');
    const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vendor/transferattack-wiki.lock.json'), 'utf8'));
    return lock && lock.commit ? lock.commit : '';
  } catch { return ''; }
}
const revision = opt('--revision', defaultRevision());
if (!revision) {
  console.error('无法确定 corpus revision：请传 --revision <sha> 或先更新 vendor/transferattack-wiki.lock.json');
  process.exit(2);
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.name === 'digest.md') out.push(p);
  }
  return out;
}

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

// paper-years.yaml 是按块写的简单 YAML：取每个 `- slug:` 块内的标量字段。
function parseYears(text) {
  const rows = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    const start = line.match(/^\s*-\s+slug:\s*(\S+)\s*$/);
    if (start) {
      if (cur) rows.push(cur);
      cur = { slug: start[1] };
      continue;
    }
    if (!cur) continue;
    if (/^\s*#/.test(line) || line.trim() === '') continue;
    if (/^[A-Za-z]/.test(line)) { rows.push(cur); cur = null; continue; }
    const kv = line.match(/^\s+([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].replace(/\s+#.*$/, '').trim();
    if (val === '' || val === '>-') continue;
    val = val.replace(/^["']|["']$/g, '');
    if (!(key in cur)) cur[key] = val;
  }
  if (cur) rows.push(cur);
  return rows;
}

const yearsText = fs.readFileSync(yearsFile, 'utf8');
const years = parseYears(yearsText);
const yearBySlug = new Map(years.map(r => [r.slug, r]));

const digests = walk(corpus).map((file) => {
  const text = fs.readFileSync(file, 'utf8');
  const fm = frontmatter(text);
  const slug = path.basename(path.dirname(file));
  const rel = path.relative(corpus, file).split(path.sep).join('/');
  const direction = rel.split('/')[1];
  const y = yearBySlug.get(slug) || {};
  const arxiv = (y.arxivId || '').replace(/v\d+$/, '');
  return {
    slug,
    title: fm.paper_title || '',
    direction,
    year: y.year ? Number(y.year) : null,
    arxivId: arxiv || null,
    doi: y.doi || null,
    venue: y.venue || null,
    confidence: y.confidence || 'unknown',
    path: rel,
  };
}).sort((a, b) => a.slug.localeCompare(b.slug));

const lines = [];
lines.push(`# 论文索引（冻结语料内 ${digests.length} 篇）`);
lines.push('#');
lines.push('# 用途：G4 参考文献门控与 C5 子类的唯一核验依据。索引外的条目一律不通过。');
lines.push('# 生成：node scripts/build_paper_index.js --corpus <wiki 根目录>');
lines.push('# 字段：slug / title / direction / year / arxivId（去版本号）/ doi / venue / path');
lines.push(`corpus:`);
lines.push(`  knowledgeBaseId: transferattack-wiki`);
lines.push(`  revision: ${revision}`);
lines.push(`  paperCount: ${digests.length}`);
lines.push(`papers:`);
for (const p of digests) {
  lines.push(`  - slug: ${p.slug}`);
  lines.push(`    title: ${JSON.stringify(p.title)}`);
  lines.push(`    direction: ${p.direction}`);
  lines.push(`    year: ${p.year === null ? 'null' : p.year}`);
  lines.push(`    arxivId: ${p.arxivId ? JSON.stringify(p.arxivId) : 'null'}`);
  lines.push(`    doi: ${p.doi ? JSON.stringify(p.doi) : 'null'}`);
  lines.push(`    venue: ${p.venue ? JSON.stringify(p.venue) : 'null'}`);
  lines.push(`    confidence: ${p.confidence}`);
  lines.push(`    path: ${JSON.stringify(p.path)}`);
}

fs.writeFileSync(outFile, lines.join('\n') + '\n', 'utf8');
console.log(`写入 ${outFile}: ${digests.length} 篇`);
const missing = digests.filter(p => !p.year).map(p => p.slug);
if (missing.length) console.log('无年份（仅信息，不影响索引）:', missing.join(', '));
const noArxiv = digests.filter(p => !p.arxivId).map(p => p.slug);
console.log(`无 arXiv ID: ${noArxiv.length} 篇 -> ${noArxiv.join(', ')}`);
