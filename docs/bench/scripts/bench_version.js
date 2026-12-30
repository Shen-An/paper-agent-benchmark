#!/usr/bin/env node
// bench 版本 ↔ 语料修订 绑定库。
// 约定：
//   docs/bench/current.yaml            —— 当前生效版本指针（benchVersion / corpusRevision / versionFile）
//   docs/bench/versions/bench-vN.yaml  —— 冻结版本记录：绑定的 corpusRevision + 发布物 sha256 清单
// 规则：扩库或改用例 → 只能新建版本文件（bump_bench_version.js），已冻结的旧版本文件不得修改。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const benchRoot = path.resolve(__dirname, '..');
const currentPath = path.join(benchRoot, 'current.yaml');
const versionsDir = path.join(benchRoot, 'versions');

function sha256(file) {
  // 按文本读取并归一化换行（CRLF→LF）：仓库开启 core.autocrlf 时不同机器检出换行不同，
  // 归一化后摘要只反映内容，不会因平台换行差异误报「冻结文件被改」。
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

// 需要纳入版本摘要的发布物（相对 benchRoot，排序稳定）
function listVersionedFiles() {
  const out = [];
  const add = (rel) => { if (fs.existsSync(path.join(benchRoot, rel))) out.push(rel); };
  const addDir = (rel, filter) => {
    const d = path.join(benchRoot, rel);
    if (!fs.existsSync(d)) return;
    for (const f of fs.readdirSync(d).sort()) if (filter(f)) out.push(`${rel}/${f}`);
  };
  addDir('cases', (f) => f.endsWith('.jsonl'));
  addDir('manifests', (f) => f.endsWith('.yaml'));
  addDir('snapshots', () => false);
  for (const f of ['it-cases-t1.jsonl', 'it-cases-t2-t6.jsonl', 'paper-index.yaml', 'paper-years.yaml', 'rubrics.yaml']) add(f);
  // snapshots/<id>/manifest.json
  const snapDir = path.join(benchRoot, 'snapshots');
  if (fs.existsSync(snapDir)) {
    for (const d of fs.readdirSync(snapDir).sort()) {
      if (fs.existsSync(path.join(snapDir, d, 'manifest.json'))) out.push(`snapshots/${d}/manifest.json`);
    }
  }
  return [...new Set(out)].sort();
}

function digestAll() {
  const digests = {};
  for (const rel of listVersionedFiles()) digests[rel] = sha256(path.join(benchRoot, rel));
  return digests;
}

// 极简解析：顶层 key: value 与 digests: 下的两空格缩进 path: sha
function parseVersionYaml(text) {
  const doc = { digests: {} };
  let inDigests = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    if (/^digests:\s*$/.test(raw)) { inDigests = true; continue; }
    if (inDigests) {
      const m = raw.match(/^\s{2}(.+?):\s*([0-9a-f]{64})\s*$/);
      if (m) { doc.digests[m[1]] = m[2]; continue; }
      if (!/^\s/.test(raw)) inDigests = false;
    }
    const kv = raw.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) {
      let v = kv[2].trim();
      if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { v = v.replace(/^"|"$/g, ''); } }
      else if (v === 'true') v = true;
      else if (v === 'false') v = false;
      doc[kv[1]] = v;
    }
  }
  return doc;
}

function readCurrent() {
  if (!fs.existsSync(currentPath)) return null;
  const doc = parseVersionYaml(fs.readFileSync(currentPath, 'utf8'));
  return {
    benchVersion: doc.benchVersion,
    corpusRevision: doc.corpusRevision,
    versionFile: doc.versionFile || `versions/bench-${doc.benchVersion}.yaml`,
    raw: doc,
  };
}

function versionFilePath(v) {
  return path.join(benchRoot, 'versions', `bench-${v}.yaml`);
}

function readVersion(v) {
  const p = versionFilePath(v);
  if (!fs.existsSync(p)) return null;
  const doc = parseVersionYaml(fs.readFileSync(p, 'utf8'));
  doc.file = p;
  return doc;
}

function listVersions() {
  if (!fs.existsSync(versionsDir)) return [];
  return fs.readdirSync(versionsDir)
    .map((f) => (f.match(/^bench-(v\d+)\.yaml$/) || [])[1])
    .filter(Boolean)
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

function currentCorpusRevision() {
  const idx = path.join(benchRoot, 'paper-index.yaml');
  if (!fs.existsSync(idx)) return null;
  return (fs.readFileSync(idx, 'utf8').match(/^\s+revision:\s*(\S+)/m) || [])[1] || null;
}

// 当前数据是否与当前冻结版本一致
function verifyCurrent() {
  const problems = [];
  const cur = readCurrent();
  if (!cur) return { ok: false, problems: ['缺少 docs/bench/current.yaml'] };
  if (!cur.benchVersion) problems.push('current.yaml 缺 benchVersion');
  const ver = readVersion(cur.benchVersion);
  if (!ver) return { ok: false, problems: [`versions/bench-${cur.benchVersion}.yaml 不存在`], current: cur };
  if (ver.benchVersion !== cur.benchVersion) problems.push(`版本文件 benchVersion=${ver.benchVersion} 与 current.yaml=${cur.benchVersion} 不一致`);
  if (cur.corpusRevision && ver.corpusRevision !== cur.corpusRevision) problems.push(`版本文件 corpusRevision=${ver.corpusRevision} 与 current.yaml=${cur.corpusRevision} 不一致`);
  if (ver.corpusRevision !== currentCorpusRevision()) problems.push(`版本文件 corpusRevision=${ver.corpusRevision} 与 paper-index.yaml=${currentCorpusRevision()} 不一致`);
  if (ver.frozen !== true) problems.push(`版本文件 ${cur.benchVersion} 未标记 frozen: true`);
  const actual = digestAll();
  for (const rel of Object.keys(actual)) {
    if (!(rel in ver.digests)) problems.push(`版本文件未登记发布物 ${rel}`);
    else if (ver.digests[rel] !== actual[rel]) problems.push(`发布物 ${rel} 与冻结版本摘要不一致（被修改后必须出新版本）`);
  }
  for (const rel of Object.keys(ver.digests)) {
    if (!(rel in actual)) problems.push(`版本文件登记了不存在的发布物 ${rel}`);
  }
  return { ok: problems.length === 0, problems, current: cur, version: ver };
}

module.exports = {
  benchRoot, currentPath, versionsDir,
  sha256, listVersionedFiles, digestAll, parseVersionYaml,
  readCurrent, readVersion, versionFilePath, listVersions,
  currentCorpusRevision, verifyCurrent,
};
