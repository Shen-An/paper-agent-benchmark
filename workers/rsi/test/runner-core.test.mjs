import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { signRsitok, verifyRsitokLocally, sanitizeErrorText } from '../runner/rsitok.mjs';
import { buildChildEnv, prepareExperimentWorkspace } from '../runner/workspace.mjs';
import { assembleBaselineBundle } from '../runner/prepare-baseline-bundle.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const NODE = '/home/shenan/.nvm/versions/node/v24.22.1/bin/node';
const YAML = await import(pathToFileURL(path.join(REPO, 'workers/rsi/.upstream/arsi-source/node_modules/yaml/dist/index.js')).href);
const { runtimeEvolutionFileSchema } = await import(pathToFileURL(path.join(REPO, 'workers/rsi/.upstream/arsi-source/dist/src/contracts/runtime-evolution.js')).href);
const { validate } = await import(pathToFileURL(path.join(REPO, 'workers/rsi/.upstream/arsi-source/dist/src/shared/schema.js')).href);

test('rsitok sign/verify matches Java HMAC(secret, payloadSegment) and rejects tamper/expiry', () => {
  const secret = 'test-rsi-token-secret-for-junit-009';
  const { token, payloadSegment, sigSegment, payload } = signRsitok({
    experimentId: 'RSI-ABCDEF123456', role: 'RSI_RUNNER', secret, exp: 4102444800, jti: 'fixed-jti',
  });
  assert.equal(token.split('.').length, 3);
  assert.equal(token.startsWith('rsitok.'), true);
  assert.equal(payload.experimentId, 'RSI-ABCDEF123456');
  assert.equal(payload.role, 'RSI_RUNNER');
  assert.equal(payload.exp, 4102444800);
  assert.equal(payload.jti, 'fixed-jti');
  const expectedSig = crypto.createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.from(payloadSegment, 'ascii')).digest('base64url');
  assert.equal(sigSegment, expectedSig);
  assert.equal(verifyRsitokLocally(token, secret).ok, true);
  assert.equal(verifyRsitokLocally(token.slice(0, -1) + (sigSegment.endsWith('A') ? 'B' : 'A'), secret).ok, false);
  assert.equal(verifyRsitokLocally(token, 'wrong-secret').ok, false);
  const expired = signRsitok({ experimentId: 'RSI-ABCDEF123456', secret, exp: 1 }).token;
  assert.equal(verifyRsitokLocally(expired, secret).reason, 'EXPIRED');
  assert.equal(sanitizeErrorText('failed with ' + token + ' and PAPER_AGENT_RSI_TOKEN_SECRET=abc123').includes(token), false);
  assert.equal(sanitizeErrorText(token).includes('[REDACTED_TOKEN]'), true);
});

test('buildChildEnv whitelists optimizer settings and excludes all platform tokens', () => {
  const env = buildChildEnv({
    PATH: '/usr/bin', HOME: '/home/sandbox',
    OPTIMIZER_MODEL: 'opt-model', OPTIMIZER_ENDPOINT: 'http://model-stub:18099/v1', OPTIMIZER_API_KEY: 'opt-key',
    PAPER_AGENT_PLATFORM_URL: 'http://platform-app:8080',
    PAPER_AGENT_RSI_TOKEN_SECRET: 'super-secret-hmac', PAPER_AGENT_RSI_RUNNER_TOKEN: 'rsitok.xxx.yyy',
    PAPER_AGENT_WORKER_TOKEN: 'worker-tok', S3_SECRET_KEY: 's3-secret', AWS_ACCESS_KEY_ID: 'aws',
  });
  assert.equal(env.OPTIMIZER_MODEL, 'opt-model');
  assert.equal(env.OPTIMIZER_ENDPOINT, 'http://model-stub:18099/v1');
  assert.equal(env.OPTIMIZER_API_KEY, 'opt-key');
  assert.equal(env.PAPER_AGENT_PLATFORM_URL, 'http://platform-app:8080');
  for (const k of Object.keys(env)) {
    if (k !== 'OPTIMIZER_API_KEY') {
      assert.equal(/TOKEN|SECRET|KEY|PASSWORD|AUTH/i.test(k), false, 'unexpected sensitive key ' + k);
    }
  }
  assert.equal(env.PAPER_AGENT_RSI_TOKEN_SECRET, undefined);
  assert.equal(env.PAPER_AGENT_RSI_RUNNER_TOKEN, undefined);
});

test('prepare-baseline-bundle.mjs assembly matches Python prepare-bundle.py digest byte-for-byte', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-assemble-cmp-'));
  try {
    const source = path.join(tmp, 'services/agents/paper-agent');
    const bundle = path.join(source, 'bundle');
    fs.mkdirSync(path.join(bundle, 'plugins/paper-instructions/prompts'), { recursive: true });
    fs.mkdirSync(path.join(source, '.dsh/skills/citation-check'), { recursive: true });
    const files = {
      'bundle.yaml': 'bundle: paper-rsi\n',
      'agent.yaml': 'agent: paper-agent\n',
      'dependencies.lock': 'lock: true\n',
      'plugins/paper-instructions/index.js': "export const name = 'paper-instructions';\n",
      'plugins/paper-instructions/package.json': '{"name":"paper-instructions"}\n',
      'plugins/paper-instructions/cordis.patch.yml': '[]\n',
      'plugins/paper-instructions/prompts/paper-behavior.md': '# Behavior\n核对实验条件\n',
    };
    for (const [rel, txt] of Object.entries(files)) {
      fs.writeFileSync(path.join(bundle, rel), txt, 'utf8');
    }
    fs.writeFileSync(path.join(source, 'AGENTS.md'), '# Paper Agent\n', 'utf8');
    fs.writeFileSync(path.join(source, '.dsh/skills/citation-check/SKILL.md'), '---\nname: "citation-check"\ndescription: "核对引用"\n---\n# Skill\n', 'utf8');

    const outNode = path.join(tmp, 'out-node');
    const outPy = path.join(tmp, 'out-py');
    const nodeBundle = assembleBaselineBundle(tmp, outNode);
    execFileSync('python3', [path.join(REPO, 'services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py'),
      '--repo-root', tmp, '--out', outPy], { encoding: 'utf8' });
    const digestOf = (dir) => execFileSync('python3', [path.join(REPO, 'services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py'),
      '--bundle-dir', dir, '--digest-only'], { encoding: 'utf8' }).trim();
    assert.equal(digestOf(nodeBundle), digestOf(path.join(outPy, 'bundle')));
    assert.equal(fs.existsSync(path.join(nodeBundle, 'plugins/paper-instructions/AGENTS.md')), true);
    assert.equal(fs.existsSync(path.join(nodeBundle, 'plugins/paper-instructions/skills/citation-check/SKILL.md')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('prepareExperimentWorkspace generates valid recipe/memory/reflection and enforces baseline digest', async () => {
  const seedBaselineDir = '/home/shenan/.cache/pa-rsi-baseline/assemble/bundle';
  assert.equal(fs.existsSync(seedBaselineDir), true, 'run prepare-rsi-baseline.py first');
  const baseBundleDigest = 'e7d396ba61f1335fbf1202e2fcc7d9dce2066651c25887a4d69e9412e45e79f3';
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-ws-'));
  try {
    const exp = {
      experimentId: 'RSI-TESTWORK01',
      baseBundleDigest,
      targetScope: { prompt: true, skills: ['citation-check'] },
      budget: { maxRounds: 2, caseExecutionLimit: 64, evaluationRuns: 20, elapsedWallMs: 3600000 },
      suites: {
        train: { benchmarkSuiteId: 'SV-TRAIN', corpusRev: 'c1', benchmarkCaseIds: ['C-T1@v1'] },
        val: { benchmarkSuiteId: 'SV-VAL', corpusRev: 'c1', benchmarkCaseIds: ['C-V1@v1', 'C-V2@v1'] },
        test: { benchmarkSuiteId: 'SV-TEST', corpusRev: 'c1', benchmarkCaseIds: ['C-S1@v1'] },
      },
      regressionTolerance: 0,
      guardCaseIds: ['C-V1@v1'],
      reflectionEnabled: true,
    };
    const ws = await prepareExperimentWorkspace({ workRoot, exp, seedBaselineDir });
    assert.equal(ws.baselineDigest, baseBundleDigest);

    const recipe = YAML.parse(fs.readFileSync(ws.recipePath, 'utf8'));
    assert.equal(recipe.watchdog, false);
    assert.equal(recipe.application.plugin, 'application.harness');
    assert.equal(recipe.policy.id, 'policy.paper-wikiskill');
    assert.equal(path.isAbsolute(recipe.application.config.target.schema), true);
    assert.equal(path.isAbsolute(recipe.application.config.baseline.directory), true);
    assert.equal(path.isAbsolute(recipe.bindings.proposer.config.prompt), true);
    assert.equal(recipe.policy.config.dataset.validationTaskIds.length, 2);
    assert.equal(recipe.policy.config.guardCaseIds[0], 'C-V1@v1');
    assert.equal(recipe.bindings.evaluator.config.experimentId, 'RSI-TESTWORK01');
    assert.equal(recipe.bindings.evaluator.config.platformBaseUrl, 'http://platform-app:8080');
    assert.deepEqual(recipe.policy.config.allowedPaths, [
      'plugins/paper-instructions/prompts/paper-behavior.md',
      'plugins/paper-instructions/skills/citation-check/SKILL.md',
    ]);

    const policyYaml = YAML.parse(fs.readFileSync(ws.policyYamlPath, 'utf8'));
    for (const key of Object.keys(recipe.policy.config)) {
      assert.equal(Boolean(policyYaml.config_schema.properties[key]), true, 'policy.config key not declared: ' + key);
    }

    const mem = YAML.parse(fs.readFileSync(ws.memoryYamlPath, 'utf8'));
    const refl = YAML.parse(fs.readFileSync(ws.reflectionYamlPath, 'utf8'));
    validate(runtimeEvolutionFileSchema('memory'), mem, 'memory.yaml');
    validate(runtimeEvolutionFileSchema('reflection'), refl, 'reflection.yaml');

    const all = new Set(ws.allStepIds);
    const evidenceAll = new Set(ws.evidenceStepIds);
    assert.equal(all.size > 20, true);
    assert.deepEqual(mem.evidence.includeSteps, ['train']);
    assert.deepEqual(mem.evidence.excludeSteps, ws.evidenceStepIds.filter((x) => x !== 'train'));
    assert.deepEqual(refl.evidence.includeSteps, ['train', 'propose']);
    assert.deepEqual(refl.evidence.excludeSteps, ws.evidenceStepIds.filter((x) => !['train', 'propose'].includes(x)));
    assert.equal(new Set([...mem.evidence.includeSteps, ...mem.evidence.excludeSteps]).size, evidenceAll.size);
    assert.equal(new Set([...refl.evidence.includeSteps, ...refl.evidence.excludeSteps]).size, evidenceAll.size);
    assert.deepEqual(refl.targets.include.proposer, ['/prompt']);
    assert.equal(refl.evidence.includeSteps.includes('select'), false);

    // Regression guard for "No eligible Memory calls.": structural steps (loop/if/control)
    // must never be listed in excludeSteps, because ARSI matchesStepPath treats an ancestor
    // location as matching every descendant runtime path (e.g. steps/search matches
    // steps/search/iteration-0/train). Only executable leaf steps may be enumerated.
    for (const structural of ['search', 'stopOnBudget', 'validateAndSelect', 'independentTest', 'finishStopReason']) {
      assert.equal(mem.evidence.excludeSteps.includes(structural), false, 'structural step leaked into memory excludeSteps: ' + structural);
      assert.equal(refl.evidence.excludeSteps.includes(structural), false, 'structural step leaked into reflection excludeSteps: ' + structural);
    }
    assert.equal(ws.evidenceStepIds.includes('train'), true);
    assert.equal(ws.evidenceStepIds.includes('propose'), true);
    assert.equal(ws.evidenceStepIds.includes('search'), false);

    // Mismatch baseline must fail closed
    await assert.rejects(
      () => prepareExperimentWorkspace({ workRoot, exp: { ...exp, experimentId: 'RSI-BADBASE01', baseBundleDigest: 'f'.repeat(64) }, seedBaselineDir }),
      /BASELINE_BUNDLE_DIGEST_MISMATCH/,
    );
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});

test('generated recipe loads through real ARSI Recipe.load with all 9 bindings', async () => {
  const seedBaselineDir = '/home/shenan/.cache/pa-rsi-baseline/assemble/bundle';
  if (!fs.existsSync(seedBaselineDir)) return;
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-recipe-load-'));
  const savedEnv = {
    OPTIMIZER_MODEL: process.env.OPTIMIZER_MODEL,
    OPTIMIZER_ENDPOINT: process.env.OPTIMIZER_ENDPOINT,
    OPTIMIZER_API_KEY: process.env.OPTIMIZER_API_KEY,
    PAPER_AGENT_PLATFORM_URL: process.env.PAPER_AGENT_PLATFORM_URL,
  };
  process.env.OPTIMIZER_MODEL = 'optimizer-stub-model';
  process.env.OPTIMIZER_ENDPOINT = 'http://127.0.0.1:18099/v1';
  process.env.OPTIMIZER_API_KEY = 'placeholder-key';
  process.env.PAPER_AGENT_PLATFORM_URL = 'http://platform-app:8080';
  try {
    const exp = {
      experimentId: 'RSI-LOADTEST01',
      baseBundleDigest: 'e7d396ba61f1335fbf1202e2fcc7d9dce2066651c25887a4d69e9412e45e79f3',
      targetScope: { prompt: true, skills: ['citation-check'] },
      budget: { maxRounds: 2, caseExecutionLimit: 64 },
      suites: {
        train: { benchmarkSuiteId: 'SV-TRAIN', corpusRev: 'c1', benchmarkCaseIds: ['C-T1@v1'] },
        val: { benchmarkSuiteId: 'SV-VAL', corpusRev: 'c1', benchmarkCaseIds: ['C-V1@v1'] },
        test: { benchmarkSuiteId: 'SV-TEST', corpusRev: 'c1', benchmarkCaseIds: ['C-S1@v1'] },
      },
    };
    const ws = await prepareExperimentWorkspace({ workRoot, exp, seedBaselineDir });
    const { createRuntime, Recipe } = await import(pathToFileURL(path.join(REPO, 'workers/rsi/.upstream/arsi-source/dist/src/index.js')).href);
    const { registerPaperEvaluators } = await import(pathToFileURL(path.join(REPO, 'workers/rsi/extension/index.mjs')).href);
    const { registerPaperOperations } = await import(pathToFileURL(path.join(REPO, 'workers/rsi/operations/index.mjs')).href);
    const runtime = await createRuntime({ rootDirectory: workRoot, directory: path.join(workRoot, '.rsi-runtime'), homeDirectory: false });
    try {
      registerPaperEvaluators(runtime);
      registerPaperOperations(runtime);
      runtime.registry.registerPolicy('policy.paper-wikiskill', ws.policyYamlPath);
      const recipe = await Recipe.load(ws.recipePath, runtime.registry);
      assert.equal(recipe.id, 'paper-agent-wikiskill');
      assert.equal(recipe.watchdog, false);
      assert.equal(Object.keys(recipe.bindings).length, 9);
      assert.equal(recipe.policyConfig.maxRounds, 2);
      assert.equal(recipe.policyConfig.dataset.validationTaskIds.length, 1);
      assert.ok(recipe.memory && recipe.reflection);
    } finally {
      await runtime.dispose();
    }
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});
