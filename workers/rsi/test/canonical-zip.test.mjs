import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { computeBundleDigest, sha256Hex } from '../lib/canonical-digest.mjs';
import {
  buildCanonicalZip,
  buildFileTreeFromEntries,
  crc32,
} from '../lib/canonical-zip.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PREPARE_SCRIPT = path.join(
  REPO_ROOT,
  'services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py',
);
const FILE_TREE_MODULE_URL = pathToFileURL(
  path.join(REPO_ROOT, 'workers/rsi/.upstream/arsi-source/dist/src/contracts/models/file-tree.js'),
).href;
const { parseFileTree } = await import(FILE_TREE_MODULE_URL);

const SAMPLE_FILES = [
  {
    path: 'bundle.yaml',
    bytes: Buffer.from('schemaVersion: agent.bundle/v1\nname: paper-agent\n', 'utf8'),
  },
  {
    path: 'plugins/paper-instructions/index.js',
    bytes: Buffer.from("export const marker = 'base';\n", 'utf8'),
  },
  {
    path: 'plugins/paper-instructions/AGENTS.md',
    bytes: Buffer.from('# AGENTS\n\n保持谨慎。\n', 'utf8'),
  },
  {
    path: 'plugins/paper-instructions/prompts/paper-behavior.md',
    bytes: Buffer.from('# 行为规范\n\n引用表格前核对实验条件；候选内容包含中文与符号 ✓。\n', 'utf8'),
  },
  {
    path: 'plugins/paper-instructions/skills/citation-audit/SKILL.md',
    bytes: Buffer.from('---\nname: citation-audit\ndescription: audit\n---\n\n逐条核对引用。\n', 'utf8'),
  },
  {
    path: 'plugins/paper-instructions/skills/citation-check/SKILL.md',
    bytes: Buffer.from('---\nname: citation-check\ndescription: check\n---\n\n核对正文引用。\n', 'utf8'),
  },
];

const PYTHON_INSPECT = [
  'import json, os, sys, zipfile',
  'zip_path, out_dir = sys.argv[1], sys.argv[2]',
  'os.makedirs(out_dir, exist_ok=True)',
  "with zipfile.ZipFile(zip_path, 'r') as zf:",
  '    testzip = zf.testzip()',
  '    infos = []',
  '    files = {}',
  '    for info in zf.infolist():',
  '        infos.append({',
  "            'filename': info.filename,",
  "            'compress_type': info.compress_type,",
  "            'date_time': list(info.date_time),",
  "            'flag_bits': info.flag_bits,",
  "            'create_system': info.create_system,",
  "            'external_attr': info.external_attr,",
  "            'file_size': info.file_size,",
  "            'compress_size': info.compress_size,",
  "            'crc': info.CRC,",
  '        })',
  '        files[info.filename] = zf.read(info.filename).hex()',
  '    zf.extractall(out_dir)',
  "print(json.dumps({'testzip': testzip, 'infos': infos, 'files': files}))",
].join('\n');

function walkFiles(directory, prefix = '') {
  const result = [];
  for (const name of fs.readdirSync(directory).sort()) {
    const absolute = path.join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = fs.lstatSync(absolute);
    if (stat.isDirectory()) result.push(...walkFiles(absolute, relative));
    else if (stat.isFile()) result.push({ path: relative, bytes: fs.readFileSync(absolute) });
  }
  return result;
}

test('buildCanonicalZip writes a deterministic STORED zip readable by Python zipfile and file(1)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r05-zip-'));
  try {
    const zipPath = path.join(tmp, 'candidate.zip');
    const extractDir = path.join(tmp, 'extracted');
    const zipBytes = buildCanonicalZip(SAMPLE_FILES);
    fs.writeFileSync(zipPath, zipBytes);

    const inspected = JSON.parse(execFileSync(
      'python3',
      ['-c', PYTHON_INSPECT, zipPath, extractDir],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    ));
    const expectedPaths = SAMPLE_FILES.map((file) => file.path).sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));

    assert.equal(inspected.testzip, null, 'zipfile.testzip() must report no CRC errors');
    assert.deepEqual(inspected.infos.map((info) => info.filename), expectedPaths);
    for (const info of inspected.infos) {
      const source = SAMPLE_FILES.find((file) => file.path === info.filename);
      assert.ok(source, `unexpected zip entry ${info.filename}`);
      assert.equal(info.compress_type, 0, 'entries must use STORE (method 0)');
      assert.deepEqual(info.date_time, [1980, 1, 1, 0, 0, 0]);
      assert.equal(info.flag_bits & 0x0800, 0x0800, 'UTF-8 filename flag must be set');
      assert.equal(info.create_system, 3, 'version made by must identify Unix');
      assert.equal(info.external_attr >>> 16, 0o100644, 'Unix regular-file 0644 permissions');
      assert.equal(info.file_size, source.bytes.length);
      assert.equal(info.compress_size, source.bytes.length);
      assert.equal(info.crc, crc32(source.bytes));
      assert.equal(inspected.files[info.filename], source.bytes.toString('hex'));
    }

    // Extracted bytes and recomputed digest match the original file set
    const extractedFiles = walkFiles(extractDir);
    assert.deepEqual(
      extractedFiles.map((file) => file.path).sort((a, b) =>
        Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))),
      expectedPaths,
    );
    for (const file of extractedFiles) {
      const source = SAMPLE_FILES.find((item) => item.path === file.path);
      assert.deepEqual(file.bytes, source.bytes, `extracted bytes differ: ${file.path}`);
    }
    assert.equal(computeBundleDigest(extractedFiles), computeBundleDigest(SAMPLE_FILES));
    const pythonDigest = execFileSync(
      'python3',
      [PREPARE_SCRIPT, '--bundle-dir', extractDir, '--digest-only'],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(computeBundleDigest(SAMPLE_FILES), pythonDigest);

    // file(1) recognizes the archive as a zip
    const fileOutput = execFileSync('file', ['--mime-type', zipPath], { encoding: 'utf8' }).trim();
    assert.match(fileOutput, /application\/zip/);
    const fileLong = execFileSync('file', [zipPath], { encoding: 'utf8' });
    assert.match(fileLong, /Zip archive data/);

    // Optional unzip -l check when available
    try {
      const unzipOutput = execFileSync('unzip', ['-l', zipPath], { encoding: 'utf8' });
      for (const expected of expectedPaths) assert.ok(unzipOutput.includes(expected));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCanonicalZip output is independent of input order and input shape', () => {
  const reversed = [...SAMPLE_FILES].reverse();
  const baseZip = buildCanonicalZip(SAMPLE_FILES);
  assert.deepEqual(buildCanonicalZip(reversed), baseZip);

  const artifact = {
    kind: 'file-tree',
    files: SAMPLE_FILES.map((file) => ({
      path: file.path,
      mode: 0o755,
      base64: file.bytes.toString('base64'),
    })),
  };
  assert.deepEqual(buildCanonicalZip(artifact), baseZip);

  const mapInput = new Map(SAMPLE_FILES.map((file) => [file.path, file.bytes]));
  assert.deepEqual(buildCanonicalZip(mapInput), baseZip);

  const typedMap = new Map(SAMPLE_FILES.map((file) => [file.path, { mode: 0o600, bytes: file.bytes }]));
  assert.deepEqual(buildCanonicalZip(typedMap), baseZip);

  const base64Entries = SAMPLE_FILES.map((file) => ({
    path: file.path,
    base64: file.bytes.toString('base64'),
  }));
  assert.deepEqual(buildCanonicalZip(base64Entries), baseZip);
});

test('buildCanonicalZip handles empty files and empty archives', () => {
  const entries = [
    { path: 'b.txt', bytes: Buffer.from('b', 'utf8') },
    { path: 'a/empty.txt', bytes: Buffer.alloc(0) },
  ];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r05-zip-empty-'));
  try {
    const zipPath = path.join(tmp, 'empty-entry.zip');
    fs.writeFileSync(zipPath, buildCanonicalZip(entries));
    const inspected = JSON.parse(execFileSync(
      'python3',
      ['-c', PYTHON_INSPECT, zipPath, path.join(tmp, 'out')],
      { encoding: 'utf8' },
    ));
    assert.equal(inspected.testzip, null);
    assert.deepEqual(inspected.infos.map((info) => info.filename), ['a/empty.txt', 'b.txt']);
    assert.equal(inspected.files['a/empty.txt'], '');
    assert.equal(inspected.files['b.txt'], Buffer.from('b').toString('hex'));

    const emptyZipPath = path.join(tmp, 'empty.zip');
    fs.writeFileSync(emptyZipPath, buildCanonicalZip([]));
    const emptyInspected = JSON.parse(execFileSync(
      'python3',
      ['-c', PYTHON_INSPECT, emptyZipPath, path.join(tmp, 'empty-out')],
      { encoding: 'utf8' },
    ));
    assert.equal(emptyInspected.testzip, null);
    assert.deepEqual(emptyInspected.infos, []);
    assert.deepEqual(emptyInspected.files, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildCanonicalZip rejects unsafe paths and duplicates', () => {
  const bytes = Buffer.from('x');
  for (const badPath of ['../evil', 'a/../b', 'a\\b', '/abs', '', 'a//b', 'C:/x']) {
    assert.throws(
      () => buildCanonicalZip([{ path: badPath, bytes }]),
      Error,
      `expected path rejection for ${JSON.stringify(badPath)}`,
    );
  }
  assert.throws(
    () => buildCanonicalZip([
      { path: 'a.txt', bytes },
      { path: 'a.txt', bytes: Buffer.from('y') },
    ]),
    /duplicate bundle path: a\.txt/,
  );
});

test('buildFileTreeFromEntries returns sorted 0644 FileTreeArtifact accepted by ARSI parseFileTree', () => {
  const tree = buildFileTreeFromEntries([...SAMPLE_FILES].reverse());
  assert.equal(tree.kind, 'file-tree');
  assert.deepEqual(
    tree.files.map((file) => file.path),
    SAMPLE_FILES.map((file) => file.path).sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))),
  );
  for (const file of tree.files) {
    const source = SAMPLE_FILES.find((item) => item.path === file.path);
    assert.equal(file.mode, 0o644);
    assert.equal(file.base64, source.bytes.toString('base64'));
  }
  assert.deepEqual(parseFileTree(tree), tree);
  assert.equal(computeBundleDigest(tree), computeBundleDigest(SAMPLE_FILES));
  assert.equal(computeBundleDigest(buildCanonicalZip(tree).length ? tree : []), computeBundleDigest(SAMPLE_FILES));
});

test('crc32 matches the standard IEEE test vector and handles empty input', () => {
  assert.equal(crc32(Buffer.from('123456789', 'ascii')).toString(16), 'cbf43926');
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32(new TextEncoder().encode('hello world')), 0x0d4a1185);
  assert.throws(() => crc32('not-bytes'), TypeError);
});
