#!/usr/bin/env node
// 校验当前 bench 版本绑定：current.yaml ↔ versions/bench-vN.yaml ↔ 发布物 sha256 ↔ corpusRevision。
// 用法: node check_bench_version.js
'use strict';
const V = require('./bench_version.js');

const res = V.verifyCurrent();
const cur = res.current || V.readCurrent();
if (cur) {
  console.log(`current: benchVersion=${cur.benchVersion} corpusRevision=${cur.corpusRevision}`);
}
const versions = V.listVersions();
if (versions.length) {
  console.log(`已冻结版本: ${versions.join(', ')}`);
  // 旧版本文件只增不改：检查都标了 frozen
  for (const v of versions) {
    const doc = V.readVersion(v);
    if (!doc || doc.frozen !== true) console.log(`  ! versions/bench-${v}.yaml 未标记 frozen: true`);
  }
}
if (!res.ok) {
  console.log(`\n失败 ${res.problems.length} 项：`);
  for (const p of res.problems) console.log('  - ' + p);
  process.exit(1);
}
console.log(`\n版本绑定一致：${Object.keys(res.version.digests).length} 个发布物摘要与冻结版本匹配`);
