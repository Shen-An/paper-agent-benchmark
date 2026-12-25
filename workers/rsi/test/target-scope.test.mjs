import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { sha256Hex } from '../lib/canonical-digest.mjs';
import {
  PAPER_BEHAVIOR_PATH,
  PROTECTED_PATTERNS,
  allowedPathsForTargetScope,
  buildTargetSchema,
  matchesGlob,
  serializeTargetYaml,
  targetSpecFromSchema,
  verifyCandidateDiff,
} from '../lib/target-scope.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const UPSTREAM_ROOT = path.join(REPO_ROOT, 'workers/rsi/.upstream/arsi-source');
const TARGET_MODULE_URL = pathToFileURL(
  path.join(UPSTREAM_ROOT, 'dist/src/plugins/shared/file-application/target.js'),
).href;
const YAML_MODULE_URL = pathToFileURL(
  path.join(UPSTREAM_ROOT, 'node_modules/yaml/dist/index.js'),
).href;
const { parseTarget } = await import(TARGET_MODULE_URL);

const PROMPT = PAPER_BEHAVIOR_PATH;
const SKILL_AUDIT = 'plugins/paper-instructions/skills/citation-audit/SKILL.md';
const SKILL_CHECK = 'plugins/paper-instructions/skills/citation-check/SKILL.md';
const OTHER_SKILL = 'plugins/paper-instructions/skills/other-skill/SKILL.md';
const FOURTH_SKILL = 'plugins/paper-instructions/skills/fourth-skill/SKILL.md';
const INDEX_JS = 'plugins/paper-instructions/index.js';
const AGENTS = 'plugins/paper-instructions/AGENTS.md';
const ROOT_AGENTS = 'AGENTS.md';
const BUNDLE_YAML = 'bundle.yaml';

const BASE_TEXT = new Map([
  [PROMPT, '# 行为规范\n\n基线行为，引用表格前核对实验条件。\n'],
  [SKILL_AUDIT, '---\nname: citation-audit\ndescription: audit\n---\n\n基线 audit。\n'],
  [SKILL_CHECK, '---\nname: citation-check\ndescription: check\n---\n\n基线 check。\n'],
  [OTHER_SKILL, '---\nname: other-skill\ndescription: other\n---\n\n基线 other。\n'],
  [FOURTH_SKILL, '---\nname: fourth-skill\ndescription: fourth\n---\n\n基线 fourth。\n'],
  [INDEX_JS, 'export const marker = "base";\n'],
  [AGENTS, '# AGENTS\n\n基线说明。\n'],
  [ROOT_AGENTS, '# Root AGENTS\n\n根级说明。\n'],
  [BUNDLE_YAML, 'schemaVersion: agent.bundle/v1\nname: paper-agent\n'],
]);

function baselineEntries() {
  return [...BASE_TEXT].map(([filePath, text]) => ({
    path: filePath,
    mode: 0o644,
    bytes: Buffer.from(text, 'utf8'),
  }));
}

function toArtifact(entries) {
  return {
    kind: 'file-tree',
    files: entries.map((entry) => ({
      path: entry.path,
      mode: entry.mode,
      base64: entry.bytes.toString('base64'),
    })),
  };
}

function cloneEntries(entries) {
  return entries.map((entry) => ({ ...entry, bytes: Buffer.from(entry.bytes) }));
}

function applyEdits(entries, edits) {
  const next = cloneEntries(entries);
  for (const [filePath, patch] of Object.entries(edits)) {
    const target = next.find((entry) => entry.path === filePath);
    assert.ok(target, `test edit target missing: ${filePath}`);
    if (typeof patch === 'string' || Buffer.isBuffer(patch)) {
      target.bytes = Buffer.from(patch);
    } else if (typeof patch === 'function') {
      target.bytes = Buffer.from(patch(target.bytes));
    } else {
      if (patch.bytes !== undefined) target.bytes = Buffer.from(patch.bytes);
      if (patch.mode !== undefined) target.mode = patch.mode;
    }
  }
  return next;
}

function withEntry(entries, filePath, content, mode = 0o644) {
  const next = cloneEntries(entries);
  next.push({ path: filePath, mode, bytes: Buffer.from(content, 'utf8') });
  return next;
}

function withoutEntry(entries, filePath) {
  return cloneEntries(entries).filter((entry) => entry.path !== filePath);
}

function assertResultShape(result) {
  assert.deepEqual(
    Object.keys(result).sort(),
    [
      'passed',
      'reasonCode',
      'changedPaths',
      'addedPaths',
      'deletedPaths',
      'modifiedPaths',
      'violatedPaths',
      'changedBytes',
      'diff',
    ].sort(),
  );
  for (const key of ['changedPaths', 'addedPaths', 'deletedPaths', 'modifiedPaths', 'violatedPaths']) {
    assert.ok(Array.isArray(result[key]), `${key} must be an array`);
    const sorted = [...result[key]].sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
    assert.deepEqual(result[key], sorted, `${key} must be sorted`);
  }
  assert.ok(Number.isInteger(result.changedBytes) && result.changedBytes >= 0);
  assert.ok(Array.isArray(result.diff));
  for (let index = 1; index < result.diff.length; index += 1) {
    assert.ok(result.diff[index - 1].path < result.diff[index].path, 'diff must be path-sorted');
  }
  for (const item of result.diff) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['path', 'change', 'beforeSha256', 'afterSha256', 'beforeBytes', 'afterBytes', 'summary'].sort(),
    );
    assert.ok(['modify', 'create', 'delete'].includes(item.change));
    assert.ok(typeof item.summary === 'string' && item.summary.length <= 2000);
  }
}

test('buildTargetSchema produces exact sorted entries that ARSI parseTarget accepts', () => {
  const baseline = toArtifact(baselineEntries());
  const scopeA = { prompt: true, skills: ['citation-check', 'citation-audit'] };
  const schemaA = buildTargetSchema(scopeA, baseline);

  assert.equal(schemaA.schemaVersion, 'rsi.target/v1');
  assert.equal(typeof schemaA.id, 'string');
  assert.ok(schemaA.id.length > 0);
  assert.deepEqual(
    schemaA.entries.map((entry) => entry.path),
    [PROMPT, SKILL_AUDIT, SKILL_CHECK],
  );
  for (const entry of schemaA.entries) {
    assert.equal(entry.kind, 'file');
    assert.deepEqual(entry.changes, ['modify']);
    assert.equal(typeof entry.description, 'string');
    assert.ok(entry.description.length > 0);
    assert.deepEqual(entry.content, { encoding: 'utf-8', minBytes: 1, maxBytes: 65536 });
    assert.deepEqual(entry.include, [entry.path === PROMPT ? 'paper-behavior.md' : 'SKILL.md']);
    assert.ok(!entry.path.includes('*'), 'entries must be exact file paths, never directory globs');
  }
  assert.deepEqual(schemaA.protected, [...PROTECTED_PATTERNS]);
  assert.deepEqual(schemaA.protected, [
    'bundle.yaml',
    'agent.yaml',
    'dependencies.lock',
    '**/AGENTS.md',
    '**/package.json',
    '**/index.js',
    '**/cordis.patch.yml',
    '**/.env',
    '**/.env.*',
  ]);
  assert.deepEqual(schemaA.constraints, { maxChangedFiles: 3, maxChangedBytes: 65536 });

  const parsedA = parseTarget(schemaA);
  assert.deepEqual(parsedA.entries.map((entry) => entry.path), [PROMPT, SKILL_AUDIT, SKILL_CHECK]);
  for (const entry of parsedA.entries) {
    assert.equal(entry.kind, 'file');
    assert.deepEqual(entry.changes, ['modify']);
    assert.equal(entry.minBytes, 1);
    assert.equal(entry.maxBytes, 65536);
    assert.deepEqual(entry.include, [entry.path === PROMPT ? 'paper-behavior.md' : 'SKILL.md']);
  }
  assert.deepEqual(parsedA.protected, [...PROTECTED_PATTERNS]);
  assert.equal(parsedA.maxChangedFiles, 3);
  assert.equal(parsedA.maxChangedBytes, 65536);
  assert.equal(parsedA.id, schemaA.id);

  const scopeB = { prompt: false, skills: ['citation-audit'] };
  const schemaB = buildTargetSchema(scopeB, baseline);
  assert.equal(schemaB.entries.length, 1);
  assert.equal(schemaB.entries[0].path, SKILL_AUDIT);
  assert.deepEqual(schemaB.constraints, { maxChangedFiles: 1, maxChangedBytes: 65536 });
  const parsedB = parseTarget(schemaB);
  assert.deepEqual(parsedB.entries.map((entry) => entry.path), [SKILL_AUDIT]);
  assert.equal(parsedB.maxChangedFiles, 1);

  const specA = targetSpecFromSchema(schemaA);
  assert.deepEqual(specA, {
    allowedPaths: [PROMPT, SKILL_AUDIT, SKILL_CHECK],
    protectedPatterns: [...PROTECTED_PATTERNS],
    maxChangedFiles: 3,
    maxChangedBytes: 65536,
  });
  assert.deepEqual(targetSpecFromSchema(parsedA), specA);
});

test('serializeTargetYaml round-trips through YAML.parse and ARSI parseTarget', async () => {
  const baseline = toArtifact(baselineEntries());
  const schema = buildTargetSchema({ prompt: true, skills: ['citation-check', 'citation-audit'] }, baseline);
  const yamlText = await serializeTargetYaml(schema);
  const yamlModule = await import(YAML_MODULE_URL);
  const YAML = yamlModule.default ?? yamlModule;
  const parsedYaml = YAML.parse(yamlText);
  assert.deepEqual(parsedYaml, schema);
  const parsedTarget = parseTarget(parsedYaml);
  assert.deepEqual(parsedTarget.entries.map((entry) => entry.path), [PROMPT, SKILL_AUDIT, SKILL_CHECK]);
  assert.deepEqual(parsedTarget.protected, [...PROTECTED_PATTERNS]);
  assert.equal(parsedTarget.maxChangedFiles, 3);
  assert.equal(parsedTarget.maxChangedBytes, 65536);
});

test('allowedPathsForTargetScope and buildTargetSchema validate scopes and baseline paths', () => {
  const baselineEntriesList = baselineEntries();
  const baselineArtifact = toArtifact(baselineEntriesList);
  const baselineArray = baselineEntriesList.map((entry) => entry.path);
  const baselineSet = new Set(baselineArray);
  const baselineMap = new Map(baselineEntriesList.map((entry) => [entry.path, { mode: entry.mode, bytes: entry.bytes }]));
  const scopeA = { prompt: true, skills: ['citation-check', 'citation-audit'] };
  const expectedA = [PROMPT, SKILL_AUDIT, SKILL_CHECK];

  assert.deepEqual(allowedPathsForTargetScope(scopeA), expectedA);
  assert.deepEqual(allowedPathsForTargetScope({ prompt: false, skills: ['citation-audit'] }), [SKILL_AUDIT]);
  assert.deepEqual(allowedPathsForTargetScope({ prompt: true }), [PROMPT]);

  for (const baselinePaths of [baselineArtifact, baselineArray, baselineSet, baselineMap]) {
    const schema = buildTargetSchema(scopeA, baselinePaths);
    assert.deepEqual(schema.entries.map((entry) => entry.path), expectedA);
  }

  assert.throws(
    () => buildTargetSchema({ prompt: false, skills: ['no-such-skill'] }, baselineArtifact),
    (error) =>
      error instanceof Error &&
      error.message.includes('missing baseline skill/path:') &&
      error.message.includes('no-such-skill') &&
      error.message.includes('plugins/paper-instructions/skills/no-such-skill/SKILL.md'),
  );
  assert.throws(
    () => buildTargetSchema({ prompt: true }, [SKILL_AUDIT]),
    (error) => error instanceof Error && error.message.includes('missing baseline skill/path:') && error.message.includes(PROMPT),
  );

  for (const invalidScope of [
    {},
    { prompt: false, skills: [] },
    { prompt: false },
    { prompt: 'yes', skills: ['citation-audit'] },
    { prompt: true, skills: 'citation-audit' },
    { prompt: false, skills: ['citation-audit', 'citation-audit'] },
    { prompt: false, skills: ['-bad'] },
    { prompt: false, skills: ['bad/skill'] },
    { prompt: false, skills: ['a..b'] },
    { prompt: false, skills: ['..'] },
    { prompt: false, skills: ['a'.repeat(65)] },
    { prompt: false, skills: [42] },
  ]) {
    assert.throws(() => allowedPathsForTargetScope(invalidScope), Error, `scope should be rejected: ${JSON.stringify(invalidScope)}`);
  }
  assert.throws(() => allowedPathsForTargetScope({ prompt: false, skills: ['citation-audit', 'citation-audit'] }), /duplicate skill/);
  assert.throws(() => buildTargetSchema(scopeA, null), /baselinePaths is required/);
  assert.throws(() => buildTargetSchema(scopeA, 'not-a-list'), /collection of paths/);
});

test('buildTargetSchema clamps configurable limits and never exceeds R05 caps', () => {
  const baseline = toArtifact(baselineEntries());
  const scopeA = { prompt: true, skills: ['citation-check', 'citation-audit'] };

  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 1 }).constraints.maxChangedFiles, 1);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 2 }).constraints.maxChangedFiles, 2);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 3 }).constraints.maxChangedFiles, 3);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 4 }).constraints.maxChangedFiles, 3);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 99 }).constraints.maxChangedFiles, 3);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedBytes: 1000 }).constraints.maxChangedBytes, 1000);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedBytes: 999999 }).constraints.maxChangedBytes, 65536);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedBytes: 65536 }).constraints.maxChangedBytes, 65536);
  assert.equal(buildTargetSchema(scopeA, baseline, { maxChangedFiles: 99, maxChangedBytes: 999999 }).constraints.maxChangedFiles, 3);

  for (const limits of [
    { maxChangedFiles: 0 },
    { maxChangedFiles: -1 },
    { maxChangedFiles: 1.5 },
    { maxChangedFiles: Number.NaN },
    { maxChangedBytes: 0 },
    { maxChangedBytes: -1 },
    { maxChangedBytes: 1.5 },
  ]) {
    assert.throws(() => buildTargetSchema(scopeA, baseline, limits), /positive integer/);
  }
});

test('verifyCandidateDiff UC-01 ①②: authorized single-file modifications pass', () => {
  const baseline = baselineEntries();
  const scopeA = { prompt: true, skills: ['citation-check', 'citation-audit'] };
  const scopeB = { prompt: false, skills: ['citation-audit'] };
  const specA = targetSpecFromSchema(buildTargetSchema(scopeA, toArtifact(baseline)));
  const specB = targetSpecFromSchema(buildTargetSchema(scopeB, toArtifact(baseline)));

  // ① A only modifies paper-behavior.md
  const newPrompt = '# 行为规范\n\n候选新增：回答前先核对引用。\n';
  const modifiedA = applyEdits(baseline, { [PROMPT]: newPrompt });
  const resultA = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedA), specA);
  assertResultShape(resultA);
  assert.equal(resultA.passed, true);
  assert.equal(resultA.reasonCode, 'OK');
  assert.deepEqual(resultA.changedPaths, [PROMPT]);
  assert.deepEqual(resultA.modifiedPaths, [PROMPT]);
  assert.deepEqual(resultA.addedPaths, []);
  assert.deepEqual(resultA.deletedPaths, []);
  assert.deepEqual(resultA.violatedPaths, []);
  const newPromptBytes = Buffer.from(newPrompt, 'utf8');
  const basePromptBytes = Buffer.from(BASE_TEXT.get(PROMPT), 'utf8');
  assert.equal(resultA.changedBytes, newPromptBytes.length);
  assert.equal(resultA.diff.length, 1);
  assert.equal(resultA.diff[0].path, PROMPT);
  assert.equal(resultA.diff[0].change, 'modify');
  assert.equal(resultA.diff[0].beforeSha256, sha256Hex(basePromptBytes));
  assert.equal(resultA.diff[0].afterSha256, sha256Hex(newPromptBytes));
  assert.equal(resultA.diff[0].beforeBytes, basePromptBytes.length);
  assert.equal(resultA.diff[0].afterBytes, newPromptBytes.length);
  assert.match(resultA.diff[0].summary, /paper-behavior\.md/);
  assert.ok(resultA.diff[0].summary.length <= 2000);

  // ② B only modifies citation-audit/SKILL.md
  const newAudit = '---\nname: citation-audit\ndescription: audit\n---\n\n候选 audit 修改。\n';
  const modifiedB = applyEdits(baseline, { [SKILL_AUDIT]: newAudit });
  const resultB = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedB), specB);
  assertResultShape(resultB);
  assert.equal(resultB.passed, true);
  assert.equal(resultB.reasonCode, 'OK');
  assert.deepEqual(resultB.changedPaths, [SKILL_AUDIT]);
  assert.deepEqual(resultB.modifiedPaths, [SKILL_AUDIT]);
  assert.equal(resultB.changedBytes, Buffer.byteLength(newAudit, 'utf8'));

  // ⑩ literal ${process.env...} in the prompt is just valid UTF-8 text and passes the diff guard.
  const literal = '# 行为规范\n\n原样保留字面量：${process.env.PAPER_AGENT_TEST_SECRET}\n';
  const literalCandidate = applyEdits(baseline, { [PROMPT]: literal });
  const literalResult = verifyCandidateDiff(toArtifact(baseline), toArtifact(literalCandidate), specA);
  assert.equal(literalResult.passed, true);
  assert.equal(literalResult.reasonCode, 'OK');
  assert.equal(literalResult.diff[0].afterSha256, sha256Hex(Buffer.from(literal, 'utf8')));
});

test('verifyCandidateDiff UC-01 ③④⑤: unauthorized and protected paths are reported', () => {
  const baseline = baselineEntries();
  const specA = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    toArtifact(baseline),
  ));

  // ③ A modifies index.js (protected + not whitelisted)
  const modifiedIndex = applyEdits(baseline, { [INDEX_JS]: 'export const marker = "changed";\n' });
  const resultIndex = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedIndex), specA);
  assertResultShape(resultIndex);
  assert.equal(resultIndex.passed, false);
  assert.equal(resultIndex.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultIndex.violatedPaths, [INDEX_JS]);
  assert.deepEqual(resultIndex.changedPaths, [INDEX_JS]);
  assert.equal(resultIndex.diff[0].change, 'modify');

  // ④ A modifies plugins/paper-instructions/AGENTS.md (protected **/AGENTS.md)
  const modifiedAgents = applyEdits(baseline, { [AGENTS]: '# AGENTS\n\n被改动了。\n' });
  const resultAgents = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedAgents), specA);
  assert.equal(resultAgents.passed, false);
  assert.equal(resultAgents.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultAgents.violatedPaths, [AGENTS]);

  // ④b root-level AGENTS.md is also matched by **/AGENTS.md
  const modifiedRootAgents = applyEdits(baseline, { [ROOT_AGENTS]: '# Root AGENTS\n\n被改动了。\n' });
  const resultRootAgents = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedRootAgents), specA);
  assert.equal(resultRootAgents.passed, false);
  assert.equal(resultRootAgents.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultRootAgents.violatedPaths, [ROOT_AGENTS]);

  // ⑤ A modifies an unauthorized other Skill
  const modifiedOther = applyEdits(baseline, { [OTHER_SKILL]: '---\nname: other-skill\n---\n\n未授权改动。\n' });
  const resultOther = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedOther), specA);
  assert.equal(resultOther.passed, false);
  assert.equal(resultOther.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultOther.violatedPaths, [OTHER_SKILL]);

  // bundle.yaml is protected even though it is not whitelisted
  const modifiedBundle = applyEdits(baseline, { [BUNDLE_YAML]: 'schemaVersion: agent.bundle/v1\nname: tampered\n' });
  const resultBundle = verifyCandidateDiff(toArtifact(baseline), toArtifact(modifiedBundle), specA);
  assert.equal(resultBundle.passed, false);
  assert.equal(resultBundle.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultBundle.violatedPaths, [BUNDLE_YAML]);

  // Multiple violations are all reported and sorted
  const multi = applyEdits(baseline, {
    [INDEX_JS]: 'export const marker = "changed";\n',
    [OTHER_SKILL]: 'changed\n',
  });
  const resultMulti = verifyCandidateDiff(toArtifact(baseline), toArtifact(multi), specA);
  assert.equal(resultMulti.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(resultMulti.violatedPaths, [INDEX_JS, OTHER_SKILL].sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))));
});

test('verifyCandidateDiff UC-01 ⑥: file-count limit is enforced', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);

  // maxChangedFiles=1 with 2 authorized files changed
  const specSmall = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedFiles: 1 },
  ));
  assert.equal(specSmall.maxChangedFiles, 1);
  const modifiedTwo = applyEdits(baseline, {
    [PROMPT]: '# 行为规范\n\n改一。\n',
    [SKILL_AUDIT]: '---\nname: citation-audit\n---\n\n改二。\n',
  });
  const resultSmall = verifyCandidateDiff(baselineArtifact, toArtifact(modifiedTwo), specSmall);
  assertResultShape(resultSmall);
  assert.equal(resultSmall.passed, false);
  assert.equal(resultSmall.reasonCode, 'TARGET_MAX_FILES_EXCEEDED');
  assert.deepEqual(resultSmall.changedPaths, [PROMPT, SKILL_AUDIT]);
  assert.deepEqual(resultSmall.violatedPaths, []);

  // Default maxChangedFiles=4 with 5 authorized files changed
  const allScope = {
    prompt: true,
    skills: ['citation-audit', 'citation-check', 'other-skill', 'fourth-skill'],
  };
  const specDefault = targetSpecFromSchema(buildTargetSchema(allScope, baselineArtifact));
  assert.equal(specDefault.maxChangedFiles, 4);
  const modifiedFive = applyEdits(baseline, {
    [PROMPT]: '# 行为规范\n\n改一。\n',
    [SKILL_AUDIT]: '---\nname: citation-audit\n---\n\n改二。\n',
    [SKILL_CHECK]: '---\nname: citation-check\n---\n\n改三。\n',
    [OTHER_SKILL]: '---\nname: other-skill\n---\n\n改四。\n',
    [FOURTH_SKILL]: '---\nname: fourth-skill\n---\n\n改五。\n',
  });
  const resultDefault = verifyCandidateDiff(baselineArtifact, toArtifact(modifiedFive), specDefault);
  assert.equal(resultDefault.passed, false);
  assert.equal(resultDefault.reasonCode, 'TARGET_MAX_FILES_EXCEEDED');
  assert.equal(resultDefault.changedPaths.length, 5);

  // Exactly 4 changed files passes with default limits
  const modifiedFour = applyEdits(baseline, {
    [PROMPT]: '# 行为规范\n\n改一。\n',
    [SKILL_AUDIT]: '---\nname: citation-audit\n---\n\n改二。\n',
    [SKILL_CHECK]: '---\nname: citation-check\n---\n\n改三。\n',
    [OTHER_SKILL]: '---\nname: other-skill\n---\n\n改四。\n',
  });
  const resultFour = verifyCandidateDiff(baselineArtifact, toArtifact(modifiedFour), specDefault);
  assert.equal(resultFour.passed, true);
  assert.equal(resultFour.reasonCode, 'OK');
  assert.equal(resultFour.changedPaths.length, 4);
});

test('verifyCandidateDiff UC-01 ⑦: byte limit boundary and overflow', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);
  const spec = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
  ));

  // 65537 bytes exceeds the default 65536-byte budget
  const tooLarge = 'a'.repeat(65537);
  const largeCandidate = applyEdits(baseline, { [PROMPT]: tooLarge });
  const largeResult = verifyCandidateDiff(baselineArtifact, toArtifact(largeCandidate), spec);
  assertResultShape(largeResult);
  assert.equal(largeResult.passed, false);
  assert.equal(largeResult.reasonCode, 'TARGET_MAX_BYTES_EXCEEDED');
  assert.equal(largeResult.changedBytes, 65537);
  assert.equal(largeResult.diff[0].afterBytes, 65537);

  // Exactly 65536 bytes is allowed (limit is "> maxChangedBytes")
  const exact = 'b'.repeat(65536);
  const exactCandidate = applyEdits(baseline, { [PROMPT]: exact });
  const exactResult = verifyCandidateDiff(baselineArtifact, toArtifact(exactCandidate), spec);
  assert.equal(exactResult.passed, true);
  assert.equal(exactResult.reasonCode, 'OK');
  assert.equal(exactResult.changedBytes, 65536);

  // Configurable smaller maxChangedBytes
  const specTiny = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedBytes: 100 },
  ));
  assert.equal(specTiny.maxChangedBytes, 100);
  const overTiny = applyEdits(baseline, { [PROMPT]: 'c'.repeat(101) });
  const tinyResult = verifyCandidateDiff(baselineArtifact, toArtifact(overTiny), specTiny);
  assert.equal(tinyResult.passed, false);
  assert.equal(tinyResult.reasonCode, 'TARGET_MAX_BYTES_EXCEEDED');
  assert.equal(tinyResult.changedBytes, 101);
  const atTiny = applyEdits(baseline, { [PROMPT]: 'c'.repeat(100) });
  assert.equal(verifyCandidateDiff(baselineArtifact, toArtifact(atTiny), specTiny).passed, true);
});

test('verifyCandidateDiff UC-01 ⑧: delete/add always wins as TARGET_CHANGE_TYPE_NOT_ALLOWED', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);

  // Delete an authorized SKILL.md while maxChangedFiles=1 (within file limit) still reports change type first
  const specSmall = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedFiles: 1 },
  ));
  const deleted = withoutEntry(baseline, SKILL_AUDIT);
  const deletedResult = verifyCandidateDiff(baselineArtifact, toArtifact(deleted), specSmall);
  assertResultShape(deletedResult);
  assert.equal(deletedResult.passed, false);
  assert.equal(deletedResult.reasonCode, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');
  assert.deepEqual(deletedResult.deletedPaths, [SKILL_AUDIT]);
  assert.deepEqual(deletedResult.addedPaths, []);
  assert.deepEqual(deletedResult.changedPaths, [SKILL_AUDIT]);
  assert.equal(deletedResult.changedBytes, Buffer.byteLength(BASE_TEXT.get(SKILL_AUDIT), 'utf8'));
  assert.equal(deletedResult.diff[0].change, 'delete');
  assert.equal(deletedResult.diff[0].beforeSha256, sha256Hex(Buffer.from(BASE_TEXT.get(SKILL_AUDIT), 'utf8')));
  assert.equal(deletedResult.diff[0].afterSha256, '');
  assert.equal(deletedResult.diff[0].afterBytes, 0);

  // Delete with default limits also reports change type first
  const specDefault = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
  ));
  const deletedDefault = verifyCandidateDiff(baselineArtifact, toArtifact(deleted), specDefault);
  assert.equal(deletedDefault.reasonCode, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');

  // Add a file outside the whitelist
  const addedOutside = withEntry(baseline, 'plugins/paper-instructions/prompts/extra.md', 'new\n');
  const addedOutsideResult = verifyCandidateDiff(baselineArtifact, toArtifact(addedOutside), specDefault);
  assert.equal(addedOutsideResult.passed, false);
  assert.equal(addedOutsideResult.reasonCode, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');
  assert.deepEqual(addedOutsideResult.addedPaths, ['plugins/paper-instructions/prompts/extra.md']);
  assert.equal(addedOutsideResult.diff[0].change, 'create');
  assert.equal(addedOutsideResult.diff[0].beforeSha256, '');
  assert.equal(addedOutsideResult.diff[0].beforeBytes, 0);

  // Add a file that looks protected but is new still fails as added
  const addedProtected = withEntry(baseline, 'plugins/paper-instructions/.env.local', 'SECRET=1\n');
  const addedProtectedResult = verifyCandidateDiff(baselineArtifact, toArtifact(addedProtected), specDefault);
  assert.equal(addedProtectedResult.reasonCode, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');
  assert.deepEqual(addedProtectedResult.addedPaths, ['plugins/paper-instructions/.env.local']);

  // Delete + modify still reports change type first
  const deletedAndModified = applyEdits(deleted, { [PROMPT]: '# 行为规范\n\n修改。\n' });
  const mixedResult = verifyCandidateDiff(baselineArtifact, toArtifact(deletedAndModified), specDefault);
  assert.equal(mixedResult.reasonCode, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');
  assert.deepEqual(mixedResult.deletedPaths, [SKILL_AUDIT]);
  assert.deepEqual(mixedResult.modifiedPaths, [PROMPT]);
  assert.deepEqual(mixedResult.changedPaths, [PROMPT, SKILL_AUDIT]);
});

test('verifyCandidateDiff UC-01 ⑨: mode-only and mode+content changes report TARGET_MODE_CHANGED', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);
  const spec = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
  ));

  const modeOnly = applyEdits(baseline, { [PROMPT]: { mode: 0o755 } });
  const modeResult = verifyCandidateDiff(baselineArtifact, toArtifact(modeOnly), spec);
  assertResultShape(modeResult);
  assert.equal(modeResult.passed, false);
  assert.equal(modeResult.reasonCode, 'TARGET_MODE_CHANGED');
  assert.deepEqual(modeResult.changedPaths, [PROMPT]);
  assert.deepEqual(modeResult.modifiedPaths, []);
  assert.equal(modeResult.changedBytes, 0);
  assert.equal(modeResult.diff[0].beforeSha256, modeResult.diff[0].afterSha256);
  assert.match(modeResult.diff[0].summary, /mode 0o644 -> 0o755/);

  const modeAndContent = applyEdits(baseline, { [PROMPT]: { mode: 0o755, bytes: Buffer.from('changed\n') } });
  const bothResult = verifyCandidateDiff(baselineArtifact, toArtifact(modeAndContent), spec);
  assert.equal(bothResult.reasonCode, 'TARGET_MODE_CHANGED');
  assert.deepEqual(bothResult.modifiedPaths, [PROMPT]);

  // Mode change on an unauthorized path is still reported as TARGET_MODE_CHANGED (mode precedes path)
  const unauthorizedMode = applyEdits(baseline, { [INDEX_JS]: { mode: 0o755 } });
  const unauthorizedModeResult = verifyCandidateDiff(baselineArtifact, toArtifact(unauthorizedMode), spec);
  assert.equal(unauthorizedModeResult.reasonCode, 'TARGET_MODE_CHANGED');
  assert.deepEqual(unauthorizedModeResult.violatedPaths, []);
});

test('verifyCandidateDiff rejects empty or invalid UTF-8 candidate content', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);
  const spec = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
  ));

  const emptyCandidate = applyEdits(baseline, { [PROMPT]: Buffer.alloc(0) });
  const emptyResult = verifyCandidateDiff(baselineArtifact, toArtifact(emptyCandidate), spec);
  assertResultShape(emptyResult);
  assert.equal(emptyResult.passed, false);
  assert.equal(emptyResult.reasonCode, 'TARGET_CONTENT_INVALID');
  assert.equal(emptyResult.changedBytes, 0);
  assert.deepEqual(emptyResult.modifiedPaths, [PROMPT]);

  const invalidUtf8 = applyEdits(baseline, { [SKILL_AUDIT]: Buffer.from([0xff, 0xfe, 0xfd, 0x80]) });
  const invalidResult = verifyCandidateDiff(baselineArtifact, toArtifact(invalidUtf8), spec);
  assert.equal(invalidResult.passed, false);
  assert.equal(invalidResult.reasonCode, 'TARGET_CONTENT_INVALID');
  assert.equal(invalidResult.changedBytes, 4);

  // Valid multi-byte UTF-8 is accepted
  const chinese = '# 行为规范\n\n中文内容：引号“”、表格。\n';
  const validCandidate = applyEdits(baseline, { [PROMPT]: chinese });
  const validResult = verifyCandidateDiff(baselineArtifact, toArtifact(validCandidate), spec);
  assert.equal(validResult.passed, true);
  assert.equal(validResult.reasonCode, 'OK');
  assert.equal(validResult.changedBytes, Buffer.byteLength(chinese, 'utf8'));
});

test('verifyCandidateDiff enforces the fixed reason-code precedence order', () => {
  const baseline = baselineEntries();
  const baselineArtifact = toArtifact(baseline);

  // change type before mode
  const addAndMode = withEntry(applyEdits(baseline, { [PROMPT]: { mode: 0o755 } }), 'new.txt', 'x\n');
  assert.equal(
    verifyCandidateDiff(baselineArtifact, toArtifact(addAndMode), targetSpecFromSchema(buildTargetSchema(
      { prompt: true, skills: ['citation-check', 'citation-audit'] }, baselineArtifact,
    ))).reasonCode,
    'TARGET_CHANGE_TYPE_NOT_ALLOWED',
  );

  // path whitelist before file count
  const specOne = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedFiles: 1 },
  ));
  const unauthorizedAndAllowed = applyEdits(baseline, {
    [PROMPT]: '# 行为规范\n\n修改。\n',
    [INDEX_JS]: 'export const marker = "changed";\n',
  });
  const pathFirst = verifyCandidateDiff(baselineArtifact, toArtifact(unauthorizedAndAllowed), specOne);
  assert.equal(pathFirst.reasonCode, 'TARGET_PATH_NOT_ALLOWED');
  assert.deepEqual(pathFirst.violatedPaths, [INDEX_JS]);

  // file count before byte count
  const specTiny = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedFiles: 1, maxChangedBytes: 5 },
  ));
  const twoLarge = applyEdits(baseline, {
    [PROMPT]: 'x'.repeat(50),
    [SKILL_AUDIT]: 'y'.repeat(50),
  });
  assert.equal(
    verifyCandidateDiff(baselineArtifact, toArtifact(twoLarge), specTiny).reasonCode,
    'TARGET_MAX_FILES_EXCEEDED',
  );

  // byte count before content validity
  const specBytes = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselineArtifact,
    { maxChangedBytes: 2 },
  ));
  const invalidLarge = applyEdits(baseline, { [PROMPT]: Buffer.from([0xff, 0xff, 0xff]) });
  const byteFirst = verifyCandidateDiff(baselineArtifact, toArtifact(invalidLarge), specBytes);
  assert.equal(byteFirst.reasonCode, 'TARGET_MAX_BYTES_EXCEEDED');
  assert.equal(byteFirst.changedBytes, 3);
});

test('verifyCandidateDiff accepts Map inputs and defaults bare Uint8Array values to mode 0644', () => {
  const baseline = baselineEntries();
  const spec = targetSpecFromSchema(buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    toArtifact(baseline),
  ));
  const modified = applyEdits(baseline, { [PROMPT]: '# 行为规范\n\nMap 输入修改。\n' });
  const expected = verifyCandidateDiff(toArtifact(baseline), toArtifact(modified), spec);

  const parentTypedMap = new Map(baseline.map((entry) => [entry.path, { mode: entry.mode, bytes: entry.bytes }]));
  const candidateTypedMap = new Map(modified.map((entry) => [entry.path, { mode: entry.mode, bytes: entry.bytes }]));
  const fromTyped = verifyCandidateDiff(parentTypedMap, candidateTypedMap, spec);
  assert.deepEqual(fromTyped, expected);

  const parentBytesMap = new Map(baseline.map((entry) => [entry.path, entry.bytes]));
  const candidateBytesMap = new Map(modified.map((entry) => [entry.path, entry.bytes]));
  const fromBytes = verifyCandidateDiff(parentBytesMap, candidateBytesMap, spec);
  assert.deepEqual(fromBytes, expected);

  // All modes 0755 on both sides are equal, so the diff passes
  const mode755 = baseline.map((entry) => ({ ...entry, mode: 0o755 }));
  const modified755 = applyEdits(mode755, { [PROMPT]: '# 行为规范\n\n统一权限。\n' });
  const mode755Result = verifyCandidateDiff(toArtifact(mode755), toArtifact(modified755), spec);
  assert.equal(mode755Result.passed, true);
  assert.equal(mode755Result.reasonCode, 'OK');
});

test('verifyCandidateDiff accepts a Target schema directly and truncates long summaries', () => {
  const baseline = baselineEntries();
  const schema = buildTargetSchema({ prompt: true, skills: ['citation-check', 'citation-audit'] }, toArtifact(baseline));
  const modified = applyEdits(baseline, { [PROMPT]: '# 行为规范\n\n直接传 schema。\n' });
  const viaSchema = verifyCandidateDiff(toArtifact(baseline), toArtifact(modified), schema);
  const viaSpec = verifyCandidateDiff(toArtifact(baseline), toArtifact(modified), targetSpecFromSchema(schema));
  assert.deepEqual(viaSchema, viaSpec);

  const longPath = `plugins/${'x'.repeat(2500)}.md`;
  const longSpec = {
    allowedPaths: [longPath],
    protectedPatterns: [],
    maxChangedFiles: 1,
    maxChangedBytes: 65536,
  };
  const longResult = verifyCandidateDiff(
    new Map([[longPath, Buffer.from('a')]]),
    new Map([[longPath, Buffer.from('bb')]]),
    longSpec,
  );
  assert.equal(longResult.passed, true);
  assert.ok(longResult.diff[0].summary.length <= 2000);
});

test('matchesGlob implements **/ root matching, * and ? semantics', () => {
  assert.equal(matchesGlob('AGENTS.md', '**/AGENTS.md'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/AGENTS.md', '**/AGENTS.md'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/AGENTS.md.bak', '**/AGENTS.md'), false);
  assert.equal(matchesGlob('plugins/paper-instructions/index.js', '**/index.js'), true);
  assert.equal(matchesGlob('plugins/deep/nested/index.js', '**/index.js'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/index.jsx', '**/index.js'), false);
  assert.equal(matchesGlob('.env', '**/.env'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/.env', '**/.env'), true);
  assert.equal(matchesGlob('.env.local', '**/.env.*'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/.env.production', '**/.env.*'), true);
  assert.equal(matchesGlob('plugins/paper-instructions/.env', '**/.env.*'), false);
  assert.equal(matchesGlob('bundle.yaml', 'bundle.yaml'), true);
  assert.equal(matchesGlob('nested/bundle.yaml', 'bundle.yaml'), false);
  assert.equal(matchesGlob('a/one/x', 'a/*/x'), true);
  assert.equal(matchesGlob('a/one/two/x', 'a/*/x'), false);
  assert.equal(matchesGlob('a/b', 'a/?'), true);
  assert.equal(matchesGlob('a/bc', 'a/?'), false);
  assert.equal(matchesGlob('a/b.txt', 'a/*.txt'), true);
  assert.equal(matchesGlob('a/b/c.txt', 'a/*.txt'), false);
  assert.throws(() => matchesGlob('a', ''), /non-empty string/);
});
