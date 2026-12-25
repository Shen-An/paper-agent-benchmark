// R05/R06 load validation for the paper Agent ARSI setup.
//
// Assembles the paper-agent baseline bundle with prepare-bundle.py, generates an
// example dynamic Target (prompt + two real skills), writes a Spike Recipe that
// binds application.harness + policy.paper-wikiskill + all nine required
// operations, and verifies that upstream `Recipe.load` accepts every binding
// and contract digest. Nothing here executes an Agent, an evaluator or HTTP.
//
// Run from the repository root with Node 24:
//   node workers/rsi/validate.mjs

import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createRuntime,
  Recipe,
  agentbenchContract,
  metricSelectorContract,
} from './.upstream/arsi-source/dist/src/index.js';
import { parseTarget } from './.upstream/arsi-source/dist/src/plugins/shared/file-application/target.js';
import { readYaml } from './.upstream/arsi-source/dist/src/shared/yaml.js';
import {
  buildTargetSchema,
  serializeTargetYaml,
} from './lib/target-scope.mjs';
import { computeBundleDigest } from './lib/canonical-digest.mjs';
import {
  budgetGuardContract,
  targetGuardContract,
  persistRoundContract,
  experimentStatusContract,
  finalizeContract,
} from './lib/custom-contracts.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = path.resolve(root, '../..');
const prepareBundleScript = path.resolve(
  repoRoot,
  'services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py',
);
const policyPath = path.resolve(root, 'policy/paper-wikiskill/policy.yaml');
const repoProposerPath = path.resolve(root, 'proposer.md');
const repoRootTargetPath = path.resolve(root, 'target.yaml');

// Load-only defaults: Recipe.load never instantiates plugins, but keep the
// environment complete in case a future upstream change resolves placeholders
// earlier. No network call is made and no real credential is required.
process.env.OPTIMIZER_MODEL ||= 'placeholder-model';
process.env.OPTIMIZER_ENDPOINT ||= 'http://127.0.0.1:9/v1';
process.env.OPTIMIZER_API_KEY ||= 'placeholder-key';
process.env.PAPER_AGENT_RSI_RUNNER_TOKEN ||= 'rsitok.placeholder-for-load-only';

async function collectFiles(directory, prefix = '') {
  const entries = [];
  const names = (await readdir(path.join(directory, prefix))).sort();
  for (const name of names) {
    const relative = prefix ? `${prefix}/${name}` : name;
    const absolute = path.join(directory, relative);
    const info = await readdir(absolute, { withFileTypes: true }).catch(() => null);
    if (info) {
      entries.push(...(await collectFiles(directory, relative)));
    } else {
      const bytes = await readFile(absolute);
      entries.push({ path: relative, bytes, mode: 0o644 });
    }
  }
  return entries;
}

function stubDefinition(id, contract) {
  return {
    id,
    description: `Load-only validation stub for ${id} (replaced by the R06 implementation at run time)`,
    contract,
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    async create() {
      return {
        async execute() {
          throw new Error(`${id} is a load-only validation stub and must not be executed`);
        },
        async dispose() {},
      };
    },
  };
}

async function main() {
  if (!existsSync(prepareBundleScript)) {
    throw new Error(`prepare-bundle.py not found: ${prepareBundleScript}`);
  }
  if (!existsSync(policyPath)) {
    throw new Error(`policy file not found: ${policyPath}`);
  }

  // The repository's static example Target must stay parseable by upstream.
  const repoRootTarget = parseTarget(await readYaml(repoRootTargetPath));
  if (!Array.isArray(repoRootTarget.entries) || repoRootTarget.entries.length !== 3) {
    throw new Error(`target.yaml must describe 3 exact file entries, got ${repoRootTarget.entries?.length}`);
  }

  await mkdir(path.join(root, '.work'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const workspace = await mkdtemp(path.join(root, '.work', `validate-${stamp}-`));

  // 1. Assemble the baseline bundle with the same script the platform uses.
  const prepareOut = path.join(workspace, '.prepare');
  execFileSync(
    'python3',
    [prepareBundleScript, '--repo-root', repoRoot, '--out', prepareOut],
    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const preparedBundle = path.join(prepareOut, 'bundle');
  if (!existsSync(preparedBundle)) {
    throw new Error(`prepare-bundle.py did not produce ${preparedBundle}`);
  }
  const baseline = path.join(workspace, 'baseline');
  await cp(preparedBundle, baseline, { recursive: true });
  await rm(prepareOut, { recursive: true, force: true });

  // Required baseline artifacts, including the behavior prompt and dual-section plugin.
  for (const relative of [
    'bundle.yaml',
    'agent.yaml',
    'dependencies.lock',
    'plugins/paper-instructions/index.js',
    'plugins/paper-instructions/AGENTS.md',
    'plugins/paper-instructions/package.json',
    'plugins/paper-instructions/prompts/paper-behavior.md',
    'plugins/paper-instructions/skills/citation-check/SKILL.md',
    'plugins/paper-instructions/skills/citation-audit/SKILL.md',
  ]) {
    if (!existsSync(path.join(baseline, relative))) {
      throw new Error(`assembled baseline is missing ${relative}`);
    }
  }
  const pluginIndex = await readFile(
    path.join(baseline, 'plugins/paper-instructions/index.js'),
    'utf8',
  );
  for (const sectionName of ['paper-agent:instructions', 'paper-agent:behavior']) {
    if (!pluginIndex.includes(sectionName)) {
      throw new Error(`assembled baseline index.js does not register section ${sectionName}`);
    }
  }
  const behaviorText = await readFile(
    path.join(baseline, 'plugins/paper-instructions/prompts/paper-behavior.md'),
    'utf8',
  );
  if (behaviorText.trim().length === 0) {
    throw new Error('assembled baseline paper-behavior.md is empty');
  }

  const baselineFiles = await collectFiles(baseline);
  const bundleDigest = computeBundleDigest(baselineFiles);

  // 2. Generate the example dynamic Target (prompt + two real skills).
  const baselinePaths = baselineFiles.map((entry) => entry.path);
  const targetObj = buildTargetSchema(
    { prompt: true, skills: ['citation-check', 'citation-audit'] },
    baselinePaths,
    { maxChangedFiles: 4, maxChangedBytes: 65536 },
  );
  const targetPath = path.join(workspace, 'target.yaml');
  await writeFile(targetPath, await serializeTargetYaml(targetObj), 'utf8');
  const parsedTarget = parseTarget(await readYaml(targetPath));
  if (parsedTarget.entries.length !== 3) {
    throw new Error(`generated target.yaml must have 3 entries, got ${parsedTarget.entries.length}`);
  }
  if (parsedTarget.entries.some((entry) => entry.kind !== 'file')) {
    throw new Error('generated target.yaml must contain only exact file entries');
  }

  // 3. Copy the proposer prompt into the workspace and write the Spike Recipe.
  const proposerPath = path.join(workspace, 'proposer.md');
  await cp(repoProposerPath, proposerPath);

  const recipeObj = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'paper-agent-wikiskill-validate',
    description: 'Load-only Spike Recipe: application.harness + policy.paper-wikiskill with stub custom operations.',
    watchdog: false,
    application: {
      plugin: 'application.harness',
      config: {
        target: { schema: targetPath },
        baseline: { directory: baseline },
      },
    },
    policy: {
      id: 'policy.paper-wikiskill',
      config: {
        maxRounds: 2,
        dataset: {
          trainTaskIds: ['T1'],
          validationTaskIds: ['V1'],
          testTaskIds: ['S1'],
        },
        allowedPaths: targetObj.entries.map((entry) => entry.path),
        maxChangedFiles: 4,
        maxChangedBytes: 65536,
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
        config: {
          agentRef: 'agent',
          prompt: proposerPath,
          evidenceView: 'training-summary',
          delivery: 'files',
        },
      },
      evaluator: {
        plugin: 'evaluator.paper-benchmark',
        config: {
          platformBaseUrl: 'http://127.0.0.1:18080',
          experimentId: 'RSI-validate0001',
          runnerTokenEnv: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
          pollIntervalMs: 3000,
          runTimeoutMs: 3600000,
        },
      },
      selector: {
        plugin: 'rsi.validate-selector-stub',
        config: {},
      },
      budgetGuard: { plugin: 'rsi.budget-guard', config: {} },
      targetGuard: { plugin: 'rsi.target-guard', config: {} },
      persistRound: { plugin: 'rsi.persist-round', config: {} },
      experimentStatus: { plugin: 'rsi.experiment-status', config: {} },
      finalize: { plugin: 'rsi.finalize', config: {} },
    },
    budget: { elapsedWallMs: 1800000, evaluationRuns: 12, operations: 200 },
  };
  const yamlModule = await import('./.upstream/arsi-source/node_modules/yaml/dist/index.js');
  const YAML = yamlModule.default ?? yamlModule;
  const recipePath = path.join(workspace, 'recipe-spike.yaml');
  await writeFile(recipePath, YAML.stringify(recipeObj, { lineWidth: 0 }), 'utf8');

  // 4. Register operations/policy on a real runtime, then load the Recipe.
  const { paperBenchmarkDefinition } = await import('./extension/index.mjs');
  const runtime = await createRuntime({
    rootDirectory: workspace,
    homeDirectory: false,
  });
  try {
    runtime.registry.registerOperation(paperBenchmarkDefinition(agentbenchContract));
    runtime.registry.registerOperation(
      stubDefinition('rsi.validate-selector-stub', metricSelectorContract),
    );
    for (const [id, contract] of [
      ['rsi.budget-guard', budgetGuardContract],
      ['rsi.target-guard', targetGuardContract],
      ['rsi.persist-round', persistRoundContract],
      ['rsi.experiment-status', experimentStatusContract],
      ['rsi.finalize', finalizeContract],
    ]) {
      runtime.registry.registerOperation(stubDefinition(id, contract));
    }
    runtime.registry.registerPolicy('policy.paper-wikiskill', policyPath);

    const recipe = await Recipe.load(recipePath, runtime.registry);
    if (recipe.id !== 'paper-agent-wikiskill-validate') {
      throw new Error(`unexpected recipe id: ${recipe.id}`);
    }
    if (recipe.application.pluginId !== 'application.harness') {
      throw new Error(`unexpected application plugin: ${recipe.application.pluginId}`);
    }
    if (recipe.policy.id !== 'policy.paper-wikiskill') {
      throw new Error(`unexpected policy id: ${recipe.policy.id}`);
    }
    const output = {
      ok: true,
      recipeId: recipe.id,
      applicationPlugin: recipe.application.pluginId,
      policyId: recipe.policy.id,
      bundleDigest,
      workspace,
    };
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } finally {
    await runtime.dispose();
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`validate.mjs failed: ${error && error.stack ? error.stack : String(error)}\n`);
  process.exitCode = 1;
}
