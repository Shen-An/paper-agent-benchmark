import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  candidateVersionFor,
  compareBundlePaths,
  computeBundleDigest,
  fileTreeToMap,
  normalizeBundlePath,
  normalizeFileEntries,
  sha256Hex,
} from '../lib/canonical-digest.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PREPARE_SCRIPT = path.join(
  REPO_ROOT,
  'services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py',
);

test('computeBundleDigest matches prepare-bundle.py for FileTreeArtifact, Map and entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r05-digest-'));
  try {
    const files = new Map([
      ['bundle.yaml', Buffer.from('schemaVersion: agent.bundle/v1\nname: paper-agent\n', 'utf8')],
      ['plugins/paper-instructions/index.js', Buffer.from("export const note = 'hello';\n", 'utf8')],
      ['plugins/paper-instructions/AGENTS.md', Buffer.from('# AGENTS\n\n保持谨慎。\n', 'utf8')],
      [
        'plugins/paper-instructions/prompts/paper-behavior.md',
        Buffer.from('# 行为规范\n\n引用表格时必须核对实验条件。\n', 'utf8'),
      ],
      [
        'plugins/paper-instructions/skills/citation-audit/SKILL.md',
        Buffer.from('---\nname: citation-audit\n---\n\n逐条核对引用。\n', 'utf8'),
      ],
      [
        'plugins/paper-instructions/skills/citation-check/SKILL.md',
        Buffer.from('---\nname: citation-check\n---\n\n核对正文引用与参考文献。\n', 'utf8'),
      ],
    ]);

    for (const [relative, bytes] of files) {
      const absolute = path.join(tmp, ...relative.split('/'));
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, bytes);
    }

    const pythonDigest = execFileSync(
      'python3',
      [PREPARE_SCRIPT, '--bundle-dir', tmp, '--digest-only'],
      { encoding: 'utf8' },
    ).trim();
    assert.match(pythonDigest, /^[0-9a-f]{64}$/);

    const entriesBytes = [...files].map(([filePath, bytes]) => ({ path: filePath, bytes }));
    const entriesBase64 = [...files].map(([filePath, bytes]) => ({
      path: filePath,
      base64: bytes.toString('base64'),
    }));
    const artifact = {
      kind: 'file-tree',
      files: [...files].map(([filePath, bytes]) => ({
        path: filePath,
        mode: 0o644,
        base64: bytes.toString('base64'),
      })),
    };
    const reversedMap = new Map([...files].reverse());
    const typedMap = new Map(
      [...files].map(([filePath, bytes]) => [filePath, { mode: 0o755, bytes }]),
    );

    const cases = [
      ['entries bytes', entriesBytes],
      ['entries base64', entriesBase64],
      ['FileTreeArtifact', artifact],
      ['Map<path, Buffer>', files],
      ['Map<path, Buffer> reversed', reversedMap],
      ['Map<path, {mode, bytes}>', typedMap],
    ];
    for (const [label, input] of cases) {
      assert.equal(computeBundleDigest(input), pythonDigest, `${label} digest must equal Python`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sha256Hex supports strings, Buffers and Uint8Arrays', () => {
  const abcHex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(sha256Hex('abc'), abcHex);
  assert.equal(sha256Hex(Buffer.from('abc', 'utf8')), abcHex);
  assert.equal(sha256Hex(new TextEncoder().encode('abc')), abcHex);
  assert.equal(sha256Hex('中文'), sha256Hex(Buffer.from('中文', 'utf8')));
  assert.throws(() => sha256Hex(123), TypeError);
});

test('candidateVersionFor uses first 16 lowercase hex chars and validates digest', () => {
  const digest = '0123456789abcdef'.repeat(4);
  assert.equal(digest.length, 64);
  assert.equal(candidateVersionFor(digest), 'cand-0123456789abcdef');
  assert.equal(candidateVersionFor(digest).length, 21);
  for (const invalid of [
    digest.toUpperCase(),
    digest.slice(0, 63),
    `${digest}0`,
    'g'.repeat(64),
    '',
    null,
    42,
  ]) {
    assert.throws(() => candidateVersionFor(invalid), /64-character lowercase hex/);
  }
});

test('path validation rejects backslash, traversal, absolute and empty paths', () => {
  assert.equal(normalizeBundlePath('plugins/paper-instructions/prompts/paper-behavior.md'), 'plugins/paper-instructions/prompts/paper-behavior.md');
  for (const bad of [
    '',
    'a\\b',
    '../evil',
    'a/../b',
    'a/..',
    '..',
    '/etc/passwd',
    'a//b',
    './a',
    'a/.',
    'a/',
    'C:/evil',
    'a\0b',
  ]) {
    assert.throws(() => normalizeBundlePath(bad), Error, `expected rejection for ${JSON.stringify(bad)}`);
  }
  assert.throws(() => normalizeBundlePath(123), TypeError);
});

test('normalizeFileEntries rejects duplicate paths in artifacts and entries arrays', () => {
  const one = { path: 'a.txt', mode: 0o644, base64: Buffer.from('a').toString('base64') };
  assert.throws(
    () => normalizeFileEntries({ kind: 'file-tree', files: [one, { ...one, base64: Buffer.from('b').toString('base64') }] }),
    /duplicate bundle path: a\.txt/,
  );
  assert.throws(
    () => normalizeFileEntries([{ path: 'a.txt', bytes: Buffer.from('a') }, { path: 'a.txt', bytes: Buffer.from('b') }]),
    /duplicate bundle path: a\.txt/,
  );
  assert.throws(() => normalizeFileEntries([{ path: 'a.txt' }]), /bytes or base64/);
  assert.throws(() => normalizeFileEntries(new Map([['a.txt', 'plain-string-is-not-bytes']])), TypeError);
  assert.throws(() => normalizeFileEntries(null), TypeError);
});

test('fileTreeToMap preserves modes and bytes; Map input is normalized', () => {
  const bytes = Buffer.from('你好, bundle', 'utf8');
  const artifact = {
    kind: 'file-tree',
    files: [{ path: 'plugins/paper-instructions/prompts/paper-behavior.md', mode: 0o755, base64: bytes.toString('base64') }],
  };
  const map = fileTreeToMap(artifact);
  assert.ok(map instanceof Map);
  assert.deepEqual([...map.keys()], ['plugins/paper-instructions/prompts/paper-behavior.md']);
  assert.equal(map.get('plugins/paper-instructions/prompts/paper-behavior.md').mode, 0o755);
  assert.deepEqual(map.get('plugins/paper-instructions/prompts/paper-behavior.md').bytes, bytes);

  const fromTypedMap = fileTreeToMap(new Map([['x/y.txt', { mode: 0o600, bytes }]]));
  assert.equal(fromTypedMap.get('x/y.txt').mode, 0o600);
  assert.deepEqual(fromTypedMap.get('x/y.txt').bytes, bytes);

  const fromBytesMap = fileTreeToMap(new Map([['x/y.txt', bytes]]));
  assert.equal(fromBytesMap.get('x/y.txt').mode, 0o644);
  assert.deepEqual(fromBytesMap.get('x/y.txt').bytes, bytes);
});

test('compareBundlePaths orders by UTF-8 bytes', () => {
  const paths = ['b.txt', 'a/z.txt', 'a/a.txt', 'B.txt', 'é.txt', 'z.txt'];
  const sorted = [...paths].sort(compareBundlePaths);
  assert.deepEqual(sorted, ['B.txt', 'a/a.txt', 'a/z.txt', 'b.txt', 'z.txt', 'é.txt']);
  assert.ok(compareBundlePaths('a', 'b') < 0);
  assert.equal(compareBundlePaths('a', 'a'), 0);
});
