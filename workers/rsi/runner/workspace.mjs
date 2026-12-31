// R06 experiment workspace & recipe generator (011 §3.2, memory/reflection YAML).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildTargetSchema, serializeTargetYaml } from '../lib/target-scope.mjs';
import { computeBundleDigest } from '../lib/canonical-digest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(HERE, '..');

function arsiRoot() {
  return process.env.ARSI_SOURCE_ROOT || path.join(PACKAGE_ROOT, '.upstream/arsi-source');
}

let yamlPromise = null;
async function getYaml() {
  if (!yamlPromise) {
    yamlPromise = import(pathToFileURL(path.join(arsiRoot(), 'node_modules/yaml/dist/index.js')).href);
  }
  return yamlPromise;
}

export function buildChildEnv(parentEnv = {}) {
  const allow = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'OPTIMIZER_MODEL', 'OPTIMIZER_ENDPOINT', 'OPTIMIZER_API_KEY', 'PAPER_AGENT_PLATFORM_URL']);
  const out = {};
  for (const [k, v] of Object.entries(parentEnv)) {
    if (allow.has(k) && v !== undefined && v !== null) out[k] = String(v);
  }
  const nodeBin = path.dirname(process.execPath);
  if (!out.PATH || !out.PATH.split(path.delimiter).includes(nodeBin)) {
    out.PATH = out.PATH ? nodeBin + path.delimiter + out.PATH : nodeBin;
  }
  return out;
}

function copyTree(src, dst) {
  const stat = fs.lstatSync(src);
  if (stat.isSymbolicLink()) throw new Error('symlink refused: ' + src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src).sort()) copyTree(path.join(src, name), path.join(dst, name));
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function digestOfDirectory(dir) {
  const entries = [];
  function walk(root, relBase) {
    for (const name of fs.readdirSync(root).sort()) {
      const full = path.join(root, name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error('symlink refused in baseline: ' + full);
      const rel = relBase ? relBase + '/' + name : name;
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) entries.push({ path: rel, bytes: fs.readFileSync(full) });
    }
  }
  walk(dir, '');
  return computeBundleDigest(entries);
}

const STRUCTURAL_STEP_TYPES = new Set(['loop', 'if', 'control']);

export function collectStepIds(policyObj) {
  const ids = [];
  const seen = new Set();
  function visit(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) visit(item);
      return;
    }
    if (typeof obj.id === 'string' && obj.type) {
      if (!seen.has(obj.id)) { seen.add(obj.id); ids.push(obj.id); }
    }
    for (const key of ['steps', 'then', 'else', 'thenSteps', 'elseSteps']) {
      if (obj[key] !== undefined) visit(obj[key]);
    }
  }
  visit(policyObj && policyObj.steps ? policyObj.steps : policyObj);
  return ids;
}

/**
 * Steps that may be listed in evidence.includeSteps/excludeSteps.
 *
 * ARSI `matchesStepPath` treats an ancestor location as matching every
 * descendant runtime path (e.g. `steps/search` matches
 * `steps/search/iteration-0/train`). Listing a structural step such as the
 * top-level `search` loop in excludeSteps therefore excludes every step nested
 * inside it, leaving Memory with "No eligible Memory calls." Only leaf
 * (executable) steps are safe to enumerate.
 */
export function collectEvidenceStepIds(policyObj) {
  return collectStepIds(policyObj).filter((id) => {
    const step = findStep(policyObj, id);
    return step && !STRUCTURAL_STEP_TYPES.has(step.type);
  });
}

function findStep(policyObj, id) {
  let found = null;
  function visit(obj) {
    if (!obj || typeof obj !== 'object' || found) return;
    if (Array.isArray(obj)) {
      for (const item of obj) visit(item);
      return;
    }
    if (obj.id === id && obj.type) { found = obj; return; }
    for (const key of ['steps', 'then', 'else', 'thenSteps', 'elseSteps']) {
      if (obj[key] !== undefined) visit(obj[key]);
    }
  }
  visit(policyObj && policyObj.steps ? policyObj.steps : policyObj);
  return found;
}

const SAFE_EXP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SUPPORTED_POLICIES = new Set(['policy.paper-wikiskill']);

export async function prepareExperimentWorkspace({ workRoot, exp, seedBaselineDir, policyYamlPath, proposerMdPath }) {
  const yaml = await getYaml();
  const experimentId = exp.experimentId || exp.id;
  if (!experimentId || !SAFE_EXP_ID_RE.test(String(experimentId)) || String(experimentId).includes('..')) {
    throw new Error('Invalid experimentId: ' + String(experimentId));
  }
  if (exp.policyId && !SUPPORTED_POLICIES.has(exp.policyId)) {
    throw new Error('Unsupported policyId: ' + String(exp.policyId));
  }
  const resolvedRoot = path.resolve(workRoot);
  const expDir = path.resolve(resolvedRoot, String(experimentId));
  if (!expDir.startsWith(resolvedRoot + path.sep)) {
    throw new Error('experiment workspace escapes workRoot: ' + expDir);
  }
  fs.rmSync(expDir, { recursive: true, force: true });
  fs.mkdirSync(expDir, { recursive: true });

  const seedDir = seedBaselineDir || process.env.RSI_BASELINE_SEED_DIR || path.join(PACKAGE_ROOT, '.docker-baseline/bundle');
  if (!fs.existsSync(seedDir)) throw new Error('baseline seed directory missing: ' + seedDir + ' (run prepare-baseline-bundle.mjs first)');
  const baselineDir = path.join(expDir, 'baseline');
  copyTree(seedDir, baselineDir);

  // application.harness (readSkillSnapshot) requires a solver resource root with only
  // allowed top-level directories (plugins/, skills/, ...). Keep bundle.yaml/agent.yaml in
  // the full baselineDir for platform /bundles and expose only plugins/ to ARSI.
  const harnessBaselineDir = path.join(expDir, 'harness-baseline');
  copyTree(path.join(baselineDir, 'plugins'), path.join(harnessBaselineDir, 'plugins'));

  const baselineDigest = digestOfDirectory(baselineDir);
  if (exp.baseBundleDigest && exp.baseBundleDigest !== baselineDigest) {
    throw new Error('BASELINE_BUNDLE_DIGEST_MISMATCH: expected ' + exp.baseBundleDigest + ' but baseline seed is ' + baselineDigest
      + ' (rebuild baseline release with prepare-rsi-baseline.py)');
  }

  const baselinePaths = new Set();
  (function walk(root, relBase) {
    for (const name of fs.readdirSync(root).sort()) {
      const full = path.join(root, name);
      const rel = relBase ? relBase + '/' + name : name;
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) baselinePaths.add(rel);
    }
  })(baselineDir, '');

  const targetScope = typeof exp.targetScope === 'string' ? JSON.parse(exp.targetScope) : (exp.targetScope || { prompt: true, skills: [] });
  const targetSchema = buildTargetSchema(targetScope, baselinePaths);
  const targetYamlPath = path.join(expDir, 'target.yaml');
  fs.writeFileSync(targetYamlPath, await serializeTargetYaml(targetSchema), 'utf8');

  const proposerSrc = proposerMdPath || path.join(PACKAGE_ROOT, 'proposer.md');
  const proposerCopy = path.join(expDir, 'proposer.md');
  fs.copyFileSync(proposerSrc, proposerCopy);

  const policyFile = policyYamlPath || path.join(PACKAGE_ROOT, 'policy/paper-wikiskill/policy.yaml');
  const policyObj = yaml.parse(fs.readFileSync(policyFile, 'utf8'));
  const allStepIds = collectStepIds(policyObj);
  // Only leaf steps are safe in includeSteps/excludeSteps: excluding an ancestor
  // loop/if also excludes every nested step at runtime (see collectEvidenceStepIds).
  const evidenceStepIds = collectEvidenceStepIds(policyObj);
  const memoryInclude = ['train'];
  const memoryExclude = evidenceStepIds.filter((id) => !memoryInclude.includes(id));
  const reflectionInclude = ['train', 'propose'];
  const reflectionExclude = evidenceStepIds.filter((id) => !reflectionInclude.includes(id));

  const memoryYamlPath = path.join(expDir, 'memory.yaml');
  const reflectionYamlPath = path.join(expDir, 'reflection.yaml');
  fs.writeFileSync(memoryYamlPath, yaml.stringify({
    trigger: { on: 'after-step', step: 'train' },
    evidence: { view: 'training-summary', includeSteps: memoryInclude, excludeSteps: memoryExclude, maxMaterialBytes: 262144 },
    targets: { include: ['proposer'] },
    budget: { timeoutSeconds: 300 },
  }, { aliasDuplicateObjects: false }), 'utf8');
  fs.writeFileSync(reflectionYamlPath, yaml.stringify({
    trigger: { on: 'loop-iteration', every: 1 },
    evidence: { view: 'training-summary', window: 'cumulative', includeSteps: reflectionInclude, excludeSteps: reflectionExclude },
    targets: { include: { proposer: ['/prompt'] } },
    budget: { timeoutSeconds: 300, evidenceBytes: 262144 },
  }, { aliasDuplicateObjects: false }), 'utf8');

  const budget = exp.budget || {};
  const suites = exp.suites || {};
  const trainIds = Array.isArray(suites.train?.benchmarkCaseIds) ? suites.train.benchmarkCaseIds : [];
  const valIds = Array.isArray(suites.val?.benchmarkCaseIds) ? suites.val.benchmarkCaseIds : [];
  const testIds = Array.isArray(suites.test?.benchmarkCaseIds) ? suites.test.benchmarkCaseIds : [];
  if (trainIds.length > 0 || valIds.length > 0 || testIds.length > 0) {
    if (trainIds.length === 0 || valIds.length === 0 || testIds.length === 0) {
      throw new Error('All three RSI suites (train/val/test) must be non-empty');
    }
    const trainSet = new Set(trainIds);
    const valSet = new Set(valIds);
    if (valIds.some((id) => trainSet.has(id)) || testIds.some((id) => trainSet.has(id) || valSet.has(id))) {
      throw new Error('RSI suites (train/val/test) must be pairwise disjoint');
    }
  }
  const platformBaseUrl = exp.platformBaseUrl || process.env.PAPER_AGENT_PLATFORM_URL || 'http://platform-app:8080';
  const maxRounds = Number(budget.maxRounds || 3);
  const tokenEnv = 'PAPER_AGENT_RSI_RUNNER_TOKEN';
  const commonConfig = { platformBaseUrl, experimentId, runnerTokenEnv: tokenEnv };
  const regressionTolerance = Number(exp.regressionTolerance || 0);
  const guardCaseIds = Array.isArray(exp.guardCaseIds) ? exp.guardCaseIds : [];
  const allowedPaths = targetSchema.entries.map((e) => e.path).sort();
  const maxChangedFiles = targetSchema.constraints.maxChangedFiles;
  const maxChangedBytes = targetSchema.constraints.maxChangedBytes;
  const explicitEvalRuns = Number(budget.evaluationRuns);
  const evaluationRuns = Number.isInteger(explicitEvalRuns) && explicitEvalRuns > 0
    ? explicitEvalRuns
    : (1 + 2 * maxRounds + 2 + 8);

  const recipe = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'paper-agent-wikiskill',
    watchdog: false,
    application: {
      plugin: 'application.harness',
      config: {
        target: { schema: targetYamlPath },
        baseline: { directory: harnessBaselineDir },
      },
    },
    policy: {
      id: 'policy.paper-wikiskill',
      config: {
        maxRounds,
        stopAtScore: null,
        regressionTolerance,
        guardCaseIds,
        goal: 'Improve paper-agent citation and evidence-grounding behavior using authorized training failures, preserving passing behaviors and never memorizing case answers.',
        dataset: {
          trainTaskIds: suites.train?.benchmarkCaseIds || [],
          validationTaskIds: suites.val?.benchmarkCaseIds || [],
          testTaskIds: suites.test?.benchmarkCaseIds || [],
        },
        allowedPaths,
        maxChangedFiles,
        maxChangedBytes,
      },
    },
    bindings: {
      agent: {
        plugin: 'agent.pi',
        config: {
          model: '${OPTIMIZER_MODEL}',
          base_url: '${OPTIMIZER_ENDPOINT}',
          api_key: '${OPTIMIZER_API_KEY}',
          timeoutMs: 1800000,
          executionTimeoutMs: 3600000,
        },
      },
      proposer: {
        plugin: 'proposer.agent',
        config: { agentRef: 'agent', prompt: proposerCopy, evidenceView: 'training-summary', delivery: 'files' },
      },
      evaluator: {
        plugin: 'evaluator.paper-benchmark',
        config: { ...commonConfig, pollIntervalMs: 3000, runTimeoutMs: 3600000, baselineBundleDir: baselineDir },
      },
      selector: {
        plugin: 'selector.paper-dec05',
        config: { ...commonConfig, regressionTolerance, guardCaseIds },
      },
      budgetGuard: { plugin: 'rsi.budget-guard', config: { ...commonConfig } },
      targetGuard: { plugin: 'rsi.target-guard', config: { ...commonConfig, maxChangedFiles, maxChangedBytes, baselineBundleDir: baselineDir } },
      persistRound: { plugin: 'rsi.persist-round', config: { ...commonConfig, regressionTolerance, guardCaseIds } },
      experimentStatus: { plugin: 'rsi.experiment-status', config: { ...commonConfig } },
      finalize: { plugin: 'rsi.finalize', config: { ...commonConfig } },
    },
    memory: { configFile: memoryYamlPath },
    reflection: exp.reflectionEnabled === false ? false : { configFile: reflectionYamlPath },
    budget: {
      elapsedWallMs: Number(budget.elapsedWallMs || 7200000),
      evaluationRuns,
      operations: 400,
    },
  };

  const recipePath = path.join(expDir, 'recipe.yaml');
  fs.writeFileSync(recipePath, yaml.stringify(recipe, { aliasDuplicateObjects: false }), 'utf8');
  return {
    expDir, recipePath, policyYamlPath: policyFile, targetYamlPath,
    memoryYamlPath, reflectionYamlPath, proposerCopy, baselineDir,
    baselineDigest, allStepIds, evidenceStepIds,
  };
}
