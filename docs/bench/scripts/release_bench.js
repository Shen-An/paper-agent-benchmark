#!/usr/bin/env node
// 扩库 / 改用例后的发布回归：一条命令跑完
//   check_corpus_revision.js
//   check_c_cases.js   cases/C.jsonl、cases/C-active.jsonl
//   check_w_cases.js   cases/W.jsonl、cases/W-active.jsonl
//   check_it_cases.js  it-cases-t1.jsonl、it-cases-t2-t6.jsonl
//   check_i_cases.js   cases/I.jsonl（I 诊断轨）
//   run_gates.js       C/W/I-T/I 七份用例的正负样本自检回归
//   check_bench_version.js（除 --allow-dirty-version）
// 用法: node release_bench.js [--corpus <语料检出目录>] [--allow-dirty-version]
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const here = __dirname;
const benchRoot = path.resolve(here, '..');
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const corpusArg = opt('corpus', process.env.BENCH_CORPUS || path.resolve(benchRoot, '../../../vendor/transferattack-wiki'));
const corpus = path.resolve(corpusArg);
const allowDirty = argv.includes('--allow-dirty-version');

if (!fs.existsSync(corpus)) {
  console.error(`语料目录不存在: ${corpus}（用 --corpus 指定 语料检出目录）`);
  process.exit(2);
}

const node = process.execPath;
const steps = [
  { name: '语料修订一致性', args: ['scripts/check_corpus_revision.js'] },
  { name: 'C 集 static 校验', args: ['scripts/check_c_cases.js', 'cases/C.jsonl', '--corpus', corpus] },
  { name: 'C 集 active 校验', args: ['scripts/check_c_cases.js', 'cases/C-active.jsonl', '--corpus', corpus] },
  { name: 'W 集 static 校验', args: ['scripts/check_w_cases.js', 'cases/W.jsonl', '--corpus', corpus] },
  { name: 'W 集 active 校验', args: ['scripts/check_w_cases.js', 'cases/W-active.jsonl', '--corpus', corpus] },
  { name: 'I-T T1 校验', args: ['scripts/check_it_cases.js', 'it-cases-t1.jsonl'] },
  { name: 'I-T T2–T6 校验', args: ['scripts/check_it_cases.js', 'it-cases-t2-t6.jsonl'] },
  { name: 'I 诊断轨校验', args: ['scripts/check_i_cases.js', 'cases/I.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 C', args: ['scripts/run_gates.js', '--cases', 'cases/C.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 C-active', args: ['scripts/run_gates.js', '--cases', 'cases/C-active.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 W', args: ['scripts/run_gates.js', '--cases', 'cases/W.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 W-active', args: ['scripts/run_gates.js', '--cases', 'cases/W-active.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 I-T T1', args: ['scripts/run_gates.js', '--cases', 'it-cases-t1.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 I-T T2–T6', args: ['scripts/run_gates.js', '--cases', 'it-cases-t2-t6.jsonl', '--corpus', corpus] },
  { name: 'gate 回归 I 诊断轨', args: ['scripts/run_gates.js', '--cases', 'cases/I.jsonl', '--corpus', corpus] },
];
if (!allowDirty) steps.push({ name: '版本绑定校验', args: ['scripts/check_bench_version.js'] });

let failed = 0;
const rows = [];
for (const s of steps) {
  const r = spawnSync(node, s.args, { cwd: benchRoot, encoding: 'utf8' });
  const ok = r.status === 0;
  if (!ok) failed++;
  const tail = (r.stdout || '').trim().split(/\r?\n/).slice(-1)[0] || (r.stderr || '').trim().split(/\r?\n/).slice(-1)[0] || '';
  rows.push(`${ok ? 'PASS' : 'FAIL'}  ${s.name}  ${ok ? '' : tail}`);
  if (!ok) {
    console.log(`\n[FAIL] ${s.name}`);
    console.log((r.stdout || '').trim());
    console.log((r.stderr || '').trim());
  }
}

console.log('\n=== bench 发布回归 ===');
for (const r of rows) console.log(r);
console.log(`\n${steps.length - failed}/${steps.length} 通过`);
process.exit(failed ? 1 : 0);
