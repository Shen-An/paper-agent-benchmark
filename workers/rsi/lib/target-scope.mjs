// R05 dynamic Target schema generation and independent candidate-diff guard.
//
// The generated target object is accepted by ARSI's parseTarget
// (src/plugins/shared/file-application/target.ts):
//   - top-level allowed keys: schemaVersion, id, description, entries, protected, constraints
//   - schemaVersion must be 'rsi.target/v1'
//   - every entry REQUIRES path, kind, description, changes
//   - include is optional (default ['**/*']) and allowed for kind: 'file'
//   - content is optional with allowed keys encoding ('utf-8'), minBytes, maxBytes
//   - constraints is optional with allowed keys maxChangedFiles, maxChangedBytes
// parseTarget flattens content.minBytes/maxBytes onto the entry and requires
// entry.description to be a string, so buildTargetSchema always emits it.

import {
  compareBundlePaths,
  normalizeBundlePath,
  normalizeFileEntries,
  normalizeFileMode,
  sha256Hex,
} from './canonical-digest.mjs';

export const PAPER_BEHAVIOR_PATH = 'plugins/paper-instructions/prompts/paper-behavior.md';
export const PROTECTED_PATTERNS = Object.freeze([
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

const SKILL_PATH_PREFIX = 'plugins/paper-instructions/skills/';
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_MAX_CHANGED_FILES = 4;
const DEFAULT_MAX_CHANGED_BYTES = 65536;
const MAX_CHANGED_FILES_CAP = 4;
const MAX_CHANGED_BYTES_CAP = 65536;
const TARGET_ID = 'paper-agent-rsi-target';
const MAX_SUMMARY_CHARS = 2000;

function validateTargetScope(targetScope) {
  if (!targetScope || typeof targetScope !== 'object' || Array.isArray(targetScope)) {
    throw new TypeError('targetScope must be an object');
  }
  const prompt = targetScope.prompt === undefined ? false : targetScope.prompt;
  const skills = targetScope.skills === undefined ? [] : targetScope.skills;
  if (typeof prompt !== 'boolean') throw new TypeError('targetScope.prompt must be a boolean');
  if (!Array.isArray(skills)) throw new TypeError('targetScope.skills must be an array of skill names');
  const seen = new Set();
  for (const skill of skills) {
    if (typeof skill !== 'string' || !SKILL_NAME_RE.test(skill) || skill.includes('..')) {
      throw new Error(`invalid skill name in targetScope.skills: ${String(skill)}`);
    }
    if (seen.has(skill)) throw new Error(`duplicate skill in targetScope.skills: ${skill}`);
    seen.add(skill);
  }
  if (prompt !== true && skills.length === 0) {
    throw new Error('targetScope must enable prompt or select at least one skill');
  }
  return { prompt, skills: [...skills] };
}

/**
 * Pure mapping from targetScope to the sorted exact-file whitelist.
 * Throws on invalid scope, duplicate skills, or an empty selection.
 */
export function allowedPathsForTargetScope(targetScope) {
  const { prompt, skills } = validateTargetScope(targetScope);
  const paths = [];
  if (prompt) paths.push(PAPER_BEHAVIOR_PATH);
  for (const skill of skills) paths.push(`${SKILL_PATH_PREFIX}${skill}/SKILL.md`);
  return paths.sort(compareBundlePaths);
}

function isFileTreeArtifact(value) {
  return Boolean(value && typeof value === 'object' && value.kind === 'file-tree' && Array.isArray(value.files));
}

function collectBaselinePaths(baselinePaths) {
  if (baselinePaths === null || baselinePaths === undefined) {
    throw new TypeError('baselinePaths is required');
  }
  const paths = [];
  if (isFileTreeArtifact(baselinePaths)) {
    for (const file of baselinePaths.files) {
      if (!file || typeof file.path !== 'string') throw new TypeError('baseline FileTreeArtifact entries must have path');
      paths.push(normalizeBundlePath(file.path));
    }
  } else if (baselinePaths instanceof Map) {
    for (const key of baselinePaths.keys()) paths.push(normalizeBundlePath(key));
  } else if (typeof baselinePaths === 'string') {
    throw new TypeError('baselinePaths must be a collection of paths, not a single string');
  } else if (typeof baselinePaths[Symbol.iterator] === 'function') {
    for (const item of baselinePaths) {
      if (typeof item === 'string') paths.push(normalizeBundlePath(item));
      else if (item && typeof item === 'object' && typeof item.path === 'string') paths.push(normalizeBundlePath(item.path));
      else throw new TypeError('baselinePaths entries must be path strings');
    }
  } else {
    throw new TypeError('baselinePaths must be an Iterable<string>, Map, or FileTreeArtifact');
  }
  return new Set(paths);
}

function resolvePositiveLimit(value, fallback, cap, label) {
  if (value === undefined || value === null) return Math.min(fallback, cap);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive integer`);
  }
  // Values above the R05 hard cap are clamped, not rejected: maxChangedFiles
  // can never exceed 4 and maxChangedBytes can never exceed 65536.
  return Math.min(value, cap);
}

/**
 * Build the deterministic dynamic Target schema for one experiment.
 *
 * @param {{ prompt?: boolean, skills?: string[] }} targetScope
 * @param {Iterable<string>|Map|{kind:'file-tree', files:Array<{path:string}>}} baselinePaths
 * @param {{ maxChangedFiles?: number, maxChangedBytes?: number }} [limits]
 */
export function buildTargetSchema(targetScope, baselinePaths, limits = {}) {
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) {
    throw new TypeError('limits must be an object');
  }
  const allowedPaths = allowedPathsForTargetScope(targetScope);
  const baseline = collectBaselinePaths(baselinePaths);
  const missing = allowedPaths.filter((path) => !baseline.has(path));
  if (missing.length > 0) {
    throw new Error(`missing baseline skill/path: ${missing.join(', ')}`);
  }

  const entries = allowedPaths.map((path) => {
    const isPrompt = path === PAPER_BEHAVIOR_PATH;
    const skillName = isPrompt ? null : path.slice(SKILL_PATH_PREFIX.length, -'/SKILL.md'.length);
    return {
      path,
      kind: 'file',
      description: isPrompt
        ? 'Paper Agent behavior prompt (exact single-file target)'
        : `Paper Agent skill definition: ${skillName} (exact single-file target)`,
      changes: ['modify'],
      include: [isPrompt ? 'paper-behavior.md' : 'SKILL.md'],
      content: { encoding: 'utf-8', minBytes: 1, maxBytes: 65536 },
    };
  });
  entries.sort((a, b) => compareBundlePaths(a.path, b.path));

  const configuredFiles = resolvePositiveLimit(
    limits.maxChangedFiles,
    DEFAULT_MAX_CHANGED_FILES,
    MAX_CHANGED_FILES_CAP,
    'limits.maxChangedFiles',
  );
  const maxChangedFiles = Math.max(1, Math.min(configuredFiles, entries.length));
  const maxChangedBytes = resolvePositiveLimit(
    limits.maxChangedBytes,
    DEFAULT_MAX_CHANGED_BYTES,
    MAX_CHANGED_BYTES_CAP,
    'limits.maxChangedBytes',
  );

  return {
    schemaVersion: 'rsi.target/v1',
    id: TARGET_ID,
    description: 'Paper Agent RSI target: exact whitelist of selected Markdown prompt/skill files',
    entries,
    protected: [...PROTECTED_PATTERNS],
    constraints: { maxChangedFiles, maxChangedBytes },
  };
}

/**
 * Extract the guard spec from either a schema produced by buildTargetSchema
 * or a Target parsed by ARSI parseTarget (flattened entries, top-level limits).
 */
export function targetSpecFromSchema(targetObj) {
  if (!targetObj || typeof targetObj !== 'object' || Array.isArray(targetObj)) {
    throw new TypeError('target schema must be an object');
  }
  if (!Array.isArray(targetObj.entries)) throw new Error('target schema entries must be an array');
  const allowedPaths = targetObj.entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') {
      throw new Error('target entry is missing path');
    }
    return normalizeBundlePath(entry.path);
  });
  if (new Set(allowedPaths).size !== allowedPaths.length) {
    throw new Error('target schema contains duplicate entry paths');
  }
  allowedPaths.sort(compareBundlePaths);

  const protectedPatterns = targetObj.protected === undefined ? [] : targetObj.protected;
  if (!Array.isArray(protectedPatterns) || protectedPatterns.some((pattern) => typeof pattern !== 'string')) {
    throw new Error('target schema protected must be an array of glob strings');
  }
  const constraints = targetObj.constraints === undefined ? {} : targetObj.constraints;
  if (!constraints || typeof constraints !== 'object' || Array.isArray(constraints)) {
    throw new Error('target schema constraints must be an object');
  }
  const maxChangedFiles = constraints.maxChangedFiles ?? targetObj.maxChangedFiles ?? DEFAULT_MAX_CHANGED_FILES;
  const maxChangedBytes = constraints.maxChangedBytes ?? targetObj.maxChangedBytes ?? DEFAULT_MAX_CHANGED_BYTES;
  if (!Number.isSafeInteger(maxChangedFiles) || maxChangedFiles < 1) {
    throw new Error('target maxChangedFiles must be a positive integer');
  }
  if (!Number.isSafeInteger(maxChangedBytes) || maxChangedBytes < 1) {
    throw new Error('target maxChangedBytes must be a positive integer');
  }
  return {
    allowedPaths,
    protectedPatterns: [...protectedPatterns],
    maxChangedFiles,
    maxChangedBytes,
  };
}

const globCache = new Map();

function escapeRegexChar(character) {
  return /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;
}

/**
 * Compile a path glob to a RegExp:
 *   '**\/' -> zero or more directory levels (so '**\/AGENTS.md' matches root AGENTS.md)
 *   '**'   -> any characters including '/'
 *   '*'    -> any characters except '/'
 *   '?'    -> one character except '/'
 */
export function globToRegExp(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('glob pattern must be a non-empty string');
  }
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          source += '(?:[^/]+/)*';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += escapeRegexChar(character);
    }
  }
  source += '$';
  const regex = new RegExp(source);
  globCache.set(pattern, regex);
  return regex;
}

/** Match a POSIX path against a glob pattern (argument order matches node:path matchesGlob). */
export function matchesGlob(path, pattern) {
  if (typeof path !== 'string') throw new TypeError('path must be a string');
  return globToRegExp(pattern).test(path);
}

function normalizeDiffFileMap(files) {
  const map = new Map();
  for (const entry of normalizeFileEntries(files)) {
    map.set(entry.path, { mode: normalizeFileMode(entry.mode), bytes: entry.bytes });
  }
  return map;
}

function buildDiffSummary(path, change, before, after, modeChanged) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  let summary;
  if (change === 'create') {
    summary = `create ${name} (+${after.bytes.length} bytes)`;
  } else if (change === 'delete') {
    summary = `delete ${name} (-${before.bytes.length} bytes)`;
  } else {
    const delta = after.bytes.length - before.bytes.length;
    const sign = delta >= 0 ? '+' : '';
    const parts = [`modify ${name} (${sign}${delta} bytes)`];
    if (modeChanged) parts.push(`mode 0o${before.mode.toString(8)} -> 0o${after.mode.toString(8)}`);
    summary = parts.join('; ');
  }
  return summary.length > MAX_SUMMARY_CHARS ? summary.slice(0, MAX_SUMMARY_CHARS) : summary;
}

/**
 * Independent full-file-tree diff guard for one candidate round.
 *
 * Fixed decision order:
 *   added/deleted -> mode -> path whitelist/protected -> maxChangedFiles
 *   -> maxChangedBytes -> UTF-8/non-empty -> OK
 *
 * Always returns all keys:
 *   { passed, reasonCode, changedPaths, addedPaths, deletedPaths, modifiedPaths,
 *     violatedPaths, changedBytes, diff }
 */
export function verifyCandidateDiff(parentFiles, candidateFiles, targetSpec) {
  if (!targetSpec || typeof targetSpec !== 'object' || Array.isArray(targetSpec)) {
    throw new TypeError('targetSpec must be an object');
  }
  const spec = !Array.isArray(targetSpec.allowedPaths) && Array.isArray(targetSpec.entries)
    ? targetSpecFromSchema(targetSpec)
    : targetSpec;
  const { allowedPaths, protectedPatterns = [], maxChangedFiles, maxChangedBytes } = spec;
  if (!Array.isArray(allowedPaths) || allowedPaths.some((path) => typeof path !== 'string')) {
    throw new TypeError('targetSpec.allowedPaths must be an array of strings');
  }
  if (!Array.isArray(protectedPatterns) || protectedPatterns.some((pattern) => typeof pattern !== 'string')) {
    throw new TypeError('targetSpec.protectedPatterns must be an array of strings');
  }
  if (!Number.isSafeInteger(maxChangedFiles) || maxChangedFiles < 1) {
    throw new TypeError('targetSpec.maxChangedFiles must be a positive integer');
  }
  if (!Number.isSafeInteger(maxChangedBytes) || maxChangedBytes < 1) {
    throw new TypeError('targetSpec.maxChangedBytes must be a positive integer');
  }

  const parent = normalizeDiffFileMap(parentFiles);
  const candidate = normalizeDiffFileMap(candidateFiles);

  const addedPaths = [];
  const deletedPaths = [];
  const modifiedPaths = [];
  const modeChangedPaths = [];
  for (const [path, before] of parent) {
    const after = candidate.get(path);
    if (!after) {
      deletedPaths.push(path);
      continue;
    }
    if (!before.bytes.equals(after.bytes)) modifiedPaths.push(path);
    if (before.mode !== after.mode) modeChangedPaths.push(path);
  }
  for (const path of candidate.keys()) {
    if (!parent.has(path)) addedPaths.push(path);
  }
  addedPaths.sort(compareBundlePaths);
  deletedPaths.sort(compareBundlePaths);
  modifiedPaths.sort(compareBundlePaths);
  modeChangedPaths.sort(compareBundlePaths);

  const changedPaths = [...new Set([
    ...addedPaths,
    ...deletedPaths,
    ...modifiedPaths,
    ...modeChangedPaths,
  ])].sort(compareBundlePaths);

  let changedBytes = 0;
  for (const path of addedPaths) changedBytes += candidate.get(path).bytes.length;
  for (const path of modifiedPaths) changedBytes += candidate.get(path).bytes.length;
  for (const path of deletedPaths) changedBytes += parent.get(path).bytes.length;

  const diff = changedPaths.map((path) => {
    const before = parent.get(path);
    const after = candidate.get(path);
    const change = before === undefined ? 'create' : after === undefined ? 'delete' : 'modify';
    const modeChanged = Boolean(before && after && before.mode !== after.mode);
    return {
      path,
      change,
      beforeSha256: before ? sha256Hex(before.bytes) : '',
      afterSha256: after ? sha256Hex(after.bytes) : '',
      beforeBytes: before ? before.bytes.length : 0,
      afterBytes: after ? after.bytes.length : 0,
      summary: buildDiffSummary(path, change, before, after, modeChanged),
    };
  });

  const result = (passed, reasonCode, violatedPaths = []) => ({
    passed,
    reasonCode,
    changedPaths: [...changedPaths],
    addedPaths: [...addedPaths],
    deletedPaths: [...deletedPaths],
    modifiedPaths: [...modifiedPaths],
    violatedPaths: [...violatedPaths].sort(compareBundlePaths),
    changedBytes,
    diff,
  });

  if (addedPaths.length > 0 || deletedPaths.length > 0) {
    return result(false, 'TARGET_CHANGE_TYPE_NOT_ALLOWED');
  }
  if (modeChangedPaths.length > 0) {
    return result(false, 'TARGET_MODE_CHANGED');
  }
  const allowedSet = new Set(allowedPaths);
  const violatedPaths = changedPaths.filter((path) =>
    !allowedSet.has(path) || protectedPatterns.some((pattern) => matchesGlob(path, pattern)));
  if (violatedPaths.length > 0) {
    return result(false, 'TARGET_PATH_NOT_ALLOWED', violatedPaths);
  }
  if (changedPaths.length > maxChangedFiles) {
    return result(false, 'TARGET_MAX_FILES_EXCEEDED');
  }
  if (changedBytes > maxChangedBytes) {
    return result(false, 'TARGET_MAX_BYTES_EXCEEDED');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const path of [...addedPaths, ...modifiedPaths]) {
    const after = candidate.get(path);
    if (after.bytes.length === 0) return result(false, 'TARGET_CONTENT_INVALID');
    try {
      decoder.decode(after.bytes);
    } catch {
      return result(false, 'TARGET_CONTENT_INVALID');
    }
  }
  return result(true, 'OK');
}

/**
 * Serialize a Target schema to YAML using the yaml package shipped with the
 * pinned ARSI checkout. Kept async so the module has no static npm dependency.
 */
export async function serializeTargetYaml(targetObj, options = {}) {
  const moduleUrl = options.yamlModuleUrl
    ?? new URL('../.upstream/arsi-source/node_modules/yaml/dist/index.js', import.meta.url);
  const mod = await import(typeof moduleUrl === 'string' ? moduleUrl : moduleUrl.href);
  const yaml = mod.default ?? mod;
  if (!yaml || typeof yaml.stringify !== 'function') {
    throw new Error('serializeTargetYaml: yaml module does not expose stringify');
  }
  return yaml.stringify(targetObj, { lineWidth: 0 });
}
