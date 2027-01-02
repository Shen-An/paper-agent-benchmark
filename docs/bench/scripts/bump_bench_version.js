#!/usr/bin/env node
// 发布新的 bench 版本：扩库 / 改用例后调用。
// 流程：先跑发布回归（除版本摘要校验）→ 生成 versions/bench-vN.yaml（记录新 corpusRevision + 发布物 sha256）→ 更新 current.yaml。
// 旧版本文件只增不改：已有 versions/bench-v*.yaml 永远不会被本脚本改动。
// 用法: node bump_bench_version.js --note "扩充到 60 篇" [--corpus-revision <sha>] [--corpus <目录>] [--skip-checks]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const V = require('./bench_version.js');

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const note = opt('note', '');
const skipChecks = argv.includes('--skip-checks');
const corpusArg = opt('corpus', process.env.BENCH_CORPUS || path.resolve(V.benchRoot, '../../../vendor/transferattack-wiki'));

const indexRev = V.currentCorpusRevision();
const corpusRev = opt('corpus-revision', indexRev);
if (!corpusRev) { console.error('拿不到 corpusRevision'); process.exit(2); }
if (corpusRev !== indexRev) {
  console.error(`--corpus-revision=${corpusRev} 与 paper-index.yaml=${indexRev} 不一致；先重建 paper-index 再发版`);
  process.exit(2);
}

// 1. 发布回归（不含版本摘要校验，因为此时数据已变、旧版本摘要尚未更新）
if (!skipChecks) {
  const r = spawnSync(process.execPath, ['scripts/release_bench.js', '--corpus', corpusArg, '--allow-dirty-version'], {
    cwd: V.benchRoot, stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.error('\n发布回归未通过，未创建新版本。');
    process.exit(1);
  }
}

// 2. 计算新版本号与摘要
const versions = V.listVersions();
const nextNum = versions.length ? Number(versions[versions.length - 1].slice(1)) + 1 : 1;
const nextVersion = `v${nextNum}`;
const digests = V.digestAll();

const cur = V.readCurrent();
if (cur && cur.benchVersion) {
  const prev = V.readVersion(cur.benchVersion);
  if (prev && prev.corpusRevision === corpusRev) {
    const same = Object.keys(digests).length === Object.keys(prev.digests).length
      && Object.keys(digests).every((k) => prev.digests[k] === digests[k]);
    if (same) {
      console.log(`数据与当前版本 ${cur.benchVersion} 完全一致，无需发新版本。`);
      process.exit(0);
    }
  }
}

const today = new Date().toISOString().slice(0, 10);
const lines = [];
lines.push(`# bench 冻结版本记录 —— 发布后不得修改本文件；扩库或改用例只能新建版本`);
lines.push(`benchVersion: ${nextVersion}`);
lines.push(`corpusRevision: ${corpusRev}`);
lines.push(`frozen: true`);
lines.push(`frozenAt: "${today}"`);
if (note) lines.push(`note: "${String(note).replace(/"/g, "'")}"`);
lines.push(`previousVersion: ${cur && cur.benchVersion ? cur.benchVersion : 'null'}`);
lines.push(`fileCount: ${Object.keys(digests).length}`);
lines.push(`digests:`);
for (const rel of Object.keys(digests).sort()) lines.push(`  ${rel}: ${digests[rel]}`);

fs.mkdirSync(V.versionsDir, { recursive: true });
const vf = V.versionFilePath(nextVersion);
if (fs.existsSync(vf)) { console.error(`${vf} 已存在，拒绝覆盖`); process.exit(2); }
fs.writeFileSync(vf, lines.join('\n') + '\n', 'utf8');

fs.writeFileSync(V.currentPath, [
  '# 当前生效的 bench 版本指针（由 bump_bench_version.js 维护）',
  `benchVersion: ${nextVersion}`,
  `corpusRevision: ${corpusRev}`,
  `versionFile: versions/bench-${nextVersion}.yaml`,
  '',
].join('\n'), 'utf8');

console.log(`\n已发布 ${nextVersion}: corpusRevision=${corpusRev}，登记发布物 ${Object.keys(digests).length} 个`);
console.log(`旧版本文件保持不动；current.yaml 已指向 versions/bench-${nextVersion}.yaml`);
