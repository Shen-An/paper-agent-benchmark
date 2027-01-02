#!/usr/bin/env node
// 语料修订一致性检查：vendor/transferattack-wiki.lock.json（平台检出语料用）与 bench 数据（paper-index / 用例 / 快照）
// 必须指向同一个 corpus revision；deploy/scripts 里的 CORPUS_REV 常量另行列出（平台快照目录需在服务器同步）。
// 用法: node check_corpus_revision.js
'use strict';
const fs = require('fs');
const path = require('path');

const here = __dirname;
const benchRoot = path.resolve(here, '..');
const repoRoot = path.resolve(benchRoot, '../..');

const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vendor/transferattack-wiki.lock.json'), 'utf8'));
const sourceRev = lock.commit;

const indexPath = path.join(benchRoot, 'paper-index.yaml');
const indexRev = (fs.readFileSync(indexPath, 'utf8').match(/^\s+revision:\s*(\S+)/m) || [])[1];

const problems = [];
if (indexRev !== sourceRev) problems.push(`paper-index.yaml revision=${indexRev} 与 lock=${sourceRev} 不一致`);

// 用例文件
const casesDir = path.join(benchRoot, 'cases');
for (const f of fs.readdirSync(casesDir).filter(x => x.endsWith('.jsonl')).sort()) {
  const revs = new Set();
  for (const line of fs.readFileSync(path.join(casesDir, f), 'utf8').split(/\r?\n/).filter(Boolean)) {
    const o = JSON.parse(line);
    if (o.corpus && o.corpus.revision) revs.add(o.corpus.revision);
  }
  for (const r of revs) if (r !== sourceRev) problems.push(`cases/${f} corpus.revision=${r} 与 lock=${sourceRev} 不一致`);
  console.log(`cases/${f}: ${[...revs].join(',') || '无 corpus 字段'}`);
}
for (const f of fs.readdirSync(benchRoot).filter(x => /^it-cases-.*\.jsonl$/.test(x)).sort()) {
  const revs = new Set();
  for (const line of fs.readFileSync(path.join(benchRoot, f), 'utf8').split(/\r?\n/).filter(Boolean)) {
    const o = JSON.parse(line);
    if (o.corpus && o.corpus.revision) revs.add(o.corpus.revision);
  }
  for (const r of revs) if (r !== sourceRev) problems.push(`${f} corpus.revision=${r} 与 lock=${sourceRev} 不一致`);
  console.log(`${f}: ${[...revs].join(',') || '无 corpus 字段'}`);
}

// 快照 manifest
const snapDir = path.join(benchRoot, 'snapshots');
if (fs.existsSync(snapDir)) {
  for (const d of fs.readdirSync(snapDir).sort()) {
    const mf = path.join(snapDir, d, 'manifest.json');
    if (!fs.existsSync(mf)) continue;
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    const r = m.corpus && m.corpus.revision;
    if (r !== sourceRev) problems.push(`snapshots/${d}/manifest.json revision=${r} 与 lock=${sourceRev} 不一致`);
  }
}

// 平台部署脚本里的常量（服务器快照目录名，需人工同步，不计入失败）
const deployDir = path.join(repoRoot, 'deploy/scripts');
const stale = [];
if (fs.existsSync(deployDir)) {
  for (const f of fs.readdirSync(deployDir).filter(x => x.endsWith('.py'))) {
    const t = fs.readFileSync(path.join(deployDir, f), 'utf8');
    for (const m of t.matchAll(/CORPUS_REV\s*=\s*['"]([0-9a-f]{40})['"]/g)) {
      if (m[1] !== sourceRev) stale.push(`deploy/scripts/${f}: ${m[1].slice(0, 8)}`);
    }
  }
}

console.log(`\nvendor/transferattack-wiki.lock.json commit: ${sourceRev}`);
console.log(`paper-index.yaml revision: ${indexRev}`);
if (stale.length) {
  console.log(`\n平台部署脚本仍引用旧修订（需在服务器同步快照目录后一并更新）：`);
  for (const s of stale) console.log('  - ' + s);
}
if (problems.length) {
  console.log(`\n失败 ${problems.length} 项：`);
  for (const p of problems) console.log('  - ' + p);
  process.exit(1);
}
console.log('\nbench 数据与 transferattack-wiki.lock.json 语料修订一致');
