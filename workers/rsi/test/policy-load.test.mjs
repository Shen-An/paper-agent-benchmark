import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RSI_ROOT = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const REPO_ROOT = path.resolve(RSI_ROOT, '../..');
const POLICY_PATH = path.join(RSI_ROOT, 'policy/paper-wikiskill/policy.yaml');
const UPSTREAM_DIST = path.join(RSI_ROOT, '.upstream/arsi-source/dist/src');
const TARGET_YAML_PATH = path.join(RSI_ROOT, 'target.yaml');

const upstream = await import(pathToFileURL(path.join(UPSTREAM_DIST, 'index.js')).href);
const { validate } = await import(pathToFileURL(path.join(UPSTREAM_DIST, 'shared/schema.js')).href);
const { readYaml } = await import(pathToFileURL(path.join(UPSTREAM_DIST, 'shared/yaml.js')).href);
const yamlModule = await import(
  pathToFileURL(path.join(RSI_ROOT, '.upstream/arsi-source/node_modules/yaml/dist/index.js')).href
);
const YAML = yamlModule.default ?? yamlModule;

const {
  createRuntime,
  Recipe,
  agentContract,
  proposerContract,
  agentbenchContract,
  metricSelectorContract,
} = upstream;

const {
  budgetGuardContract,
  targetGuardContract,
  persistRoundContract,
  experimentStatusContract,
  finalizeContract,
} = await import(pathToFileURL(path.join(RSI_ROOT, 'lib/custom-contracts.mjs')).href);

const CONTRACTS_BY_BINDING = {
  agent: agentContract,
  proposer: proposerContract,
  evaluator: agentbenchContract,
  selector: metricSelectorContract,
  budgetGuard: budgetGuardContract,
  targetGuard: targetGuardContract,
  persistRound: persistRoundContract,
  experimentStatus: experimentStatusContract,
  finalize: finalizeContract,
};

function stubDefinition(id, contract, configSchema) {
  return {
    id,
    description: `Test-only load stub for ${id}`,
    contract,
    configSchema: configSchema ?? { type: 'object', properties: {}, additionalProperties: false },
    async create() {
      return {
        async execute() {
          throw new Error(`${id} stub must not be executed in load tests`);
        },
        async dispose() {},
      };
    },
  };
}

async function createTestRuntime() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rsi-policy-load-'));
  const runtime = await createRuntime({ rootDirectory: dir, homeDirectory: false });
  runtime.registry.registerOperation(
    stubDefinition('evaluator.paper-benchmark', agentbenchContract, {
      type: 'object',
      additionalProperties: true,
    }),
  );
  runtime.registry.registerOperation(
    stubDefinition('selector.paper-dec05', metricSelectorContract),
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
  return { dir, runtime };
}

async function writeRecipe(dir, { recipeId, policyId, proposerPath }) {
  const recipe = {
    schemaVersion: 'rsi.recipe/v1',
    id: recipeId,
    watchdog: false,
    application: {
      plugin: 'application.harness',
      config: {
        target: { schema: TARGET_YAML_PATH },
        baseline: { directory: path.join(REPO_ROOT, 'services/agents/paper-agent/bundle') },
      },
    },
    policy: {
      id: policyId,
      config: {
        maxRounds: 2,
        dataset: {
          trainTaskIds: ['T1'],
          validationTaskIds: ['V1'],
          testTaskIds: ['S1'],
        },
        allowedPaths: [
          'plugins/paper-instructions/prompts/paper-behavior.md',
          'plugins/paper-instructions/skills/citation-audit/SKILL.md',
          'plugins/paper-instructions/skills/citation-check/SKILL.md',
        ],
        maxChangedFiles: 4,
        maxChangedBytes: 65536,
      },
    },
    bindings: {
      agent: {
        plugin: 'agent.pi',
        config: {
          model: 'placeholder-model',
          base_url: 'http://127.0.0.1:9/v1',
          api_key: '${OPTIMIZER_API_KEY}',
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
          experimentId: 'RSI-test0001',
        },
      },
      selector: { plugin: 'selector.paper-dec05', config: {} },
      budgetGuard: { plugin: 'rsi.budget-guard', config: {} },
      targetGuard: { plugin: 'rsi.target-guard', config: {} },
      persistRound: { plugin: 'rsi.persist-round', config: {} },
      experimentStatus: { plugin: 'rsi.experiment-status', config: {} },
      finalize: { plugin: 'rsi.finalize', config: {} },
    },
    budget: { elapsedWallMs: 1800000, evaluationRuns: 12, operations: 200 },
  };
  const recipePath = path.join(dir, `${recipeId}.yaml`);
  await writeFile(recipePath, YAML.stringify(recipe, { lineWidth: 0 }), 'utf8');
  return recipePath;
}

test('policy.paper-wikiskill loads through real ARSI Policy/Recipe with all 9 bindings', async () => {
  const { dir, runtime } = await createTestRuntime();
  try {
    const proposerPath = path.join(dir, 'proposer.md');
    await writeFile(proposerPath, '# proposer\n', 'utf8');
    const recipePath = await writeRecipe(dir, {
      recipeId: 'paper-agent-policy-load-test',
      policyId: 'policy.paper-wikiskill',
      proposerPath,
    });
    runtime.registry.registerPolicy('policy.paper-wikiskill', POLICY_PATH);

    const recipe = await Recipe.load(recipePath, runtime.registry);
    assert.equal(recipe.id, 'paper-agent-policy-load-test');
    assert.equal(recipe.policy.id, 'policy.paper-wikiskill');
    assert.equal(recipe.application.pluginId, 'application.harness');

    const policy = recipe.policy;
    assert.deepEqual(
      Object.keys(policy.requirements).sort(),
      Object.keys(CONTRACTS_BY_BINDING).sort(),
    );
    for (const [binding, contract] of Object.entries(CONTRACTS_BY_BINDING)) {
      assert.equal(policy.requirements[binding].id, contract.id, `${binding} contract id`);
    }
    assert.deepEqual(
      Object.keys(recipe.bindings).filter((name) => !name.startsWith('_')).sort(),
      Object.keys(CONTRACTS_BY_BINDING).sort(),
    );
    assert.equal(recipe.bindings.agent.pluginId, 'agent.pi');
    assert.equal(recipe.bindings.proposer.pluginId, 'proposer.agent');
    assert.equal(recipe.bindings.proposer.config.delivery, 'files');
    assert.equal(recipe.bindings.proposer.config.evidenceView, 'training-summary');
    assert.equal(recipe.bindings.evaluator.pluginId, 'evaluator.paper-benchmark');
    assert.equal(recipe.bindings.selector.pluginId, 'selector.paper-dec05');
    assert.equal(recipe.bindings.budgetGuard.pluginId, 'rsi.budget-guard');
    assert.equal(recipe.bindings.targetGuard.pluginId, 'rsi.target-guard');
    assert.equal(recipe.bindings.persistRound.pluginId, 'rsi.persist-round');
    assert.equal(recipe.bindings.experimentStatus.pluginId, 'rsi.experiment-status');
    assert.equal(recipe.bindings.finalize.pluginId, 'rsi.finalize');

    // Schema defaults from config_schema are applied by upstream parseConfig.
    assert.equal(recipe.policyConfig.stopAtScore, null);
    assert.equal(recipe.policyConfig.regressionTolerance, 0);
    assert.deepEqual(recipe.policyConfig.guardCaseIds, []);
    assert.equal(
      recipe.policyConfig.goal,
      'Improve paper-agent behavior using authorized training evidence without memorizing answers.',
    );
  } finally {
    await runtime.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('negative control: undeclared binding use is rejected by upstream Recipe.load', async () => {
  const { dir, runtime } = await createTestRuntime();
  try {
    const proposerPath = path.join(dir, 'proposer.md');
    await writeFile(proposerPath, '# proposer\n', 'utf8');
    const policyText = await readFile(POLICY_PATH, 'utf8');
    assert.ok(policyText.includes('use: budgetGuard'), 'policy.yaml must invoke budgetGuard');
    const badText = policyText.replace('use: budgetGuard', 'use: undeclaredThing');
    assert.notEqual(badText, policyText);
    assert.ok(badText.includes('use: undeclaredThing'));
    const badPolicyPath = path.join(dir, 'bad-policy.yaml');
    await writeFile(badPolicyPath, badText, 'utf8');

    runtime.registry.registerPolicy('policy.paper-bad-test', badPolicyPath);
    const recipePath = await writeRecipe(dir, {
      recipeId: 'paper-agent-bad-policy-test',
      policyId: 'policy.paper-bad-test',
      proposerPath,
    });
    await assert.rejects(
      () => Recipe.load(recipePath, runtime.registry),
      (error) => {
        assert.match(String(error && error.message), /undeclared/i);
        return true;
      },
    );
  } finally {
    await runtime.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

const VALID_SAMPLES = [
  {
    name: 'budgetGuard',
    contract: budgetGuardContract,
    input: {},
    output: {
      budgetOk: true,
      reason: 'OK',
      usedCaseExecutions: 0,
      neededThisRound: 2,
      hardReserveCases: 3,
      remainingCases: 10,
    },
  },
  {
    name: 'targetGuard',
    contract: targetGuardContract,
    input: {
      parentCandidateRef: 'cand-parent',
      candidateRef: 'cand-child',
      proposerStatus: 'created',
      roundNo: 1,
    },
    output: {
      targetOk: true,
      hasEffectiveChange: true,
      reasonCode: 'OK',
      guardDetailCode: '',
      candidateRef: 'cand-child',
      candidateVersion: 'cand-0123456789abcdef',
      parentVersion: 'cand-parent',
      rejectedCandidateVersion: '',
      skipOutcomeKind: 'NO_CHANGE',
      diffJson: '[]',
    },
  },
  {
    name: 'persistRound',
    contract: persistRoundContract,
    input: {
      roundNo: 1,
      parentCandidateRef: 'cand-parent',
      parentVersion: 'cand-parent',
      parentMeasurementRef: 'measurement-0',
      candidateRef: 'cand-child',
      roundCandidateVersion: 'cand-0123456789abcdef',
      outcomeKind: 'SELECTED',
      selectorDecisionRef: 'decision-1',
      selectorAccepted: true,
      targetOk: true,
      diffJson: '[]',
      candidateValidationRef: 'measurement-1',
      guardDetailCode: '',
    },
    output: {
      recorded: true,
      accepted: true,
      selectedRoundNo: 1,
      nextIncumbentRef: 'cand-child',
      nextMeasurementRef: 'measurement-1',
      memoryVersion: '',
      reflectionVersion: '',
    },
  },
  {
    name: 'experimentStatus',
    contract: experimentStatusContract,
    input: { targetStatus: 'INDEPENDENT_TESTING', reason: 'MAX_ROUNDS' },
    output: { ok: true, executionStatus: 'INDEPENDENT_TESTING' },
  },
  {
    name: 'finalize',
    contract: finalizeContract,
    input: {
      incumbentCandidateRef: 'cand-child',
      testH0MeasurementRef: '',
      testHtMeasurementRef: '',
      stopReason: 'MAX_ROUNDS',
    },
    output: {
      finalized: true,
      executionStatus: 'COMPLETED',
      adoptionStatus: 'CANDIDATE_READY',
      testDelta: 0,
      testCompleted: false,
    },
  },
];

test('custom contracts accept valid samples and reject unknown keys', () => {
  for (const sample of VALID_SAMPLES) {
    const { contract, input, output } = sample;
    assert.equal(typeof contract.id, 'string');
    assert.ok(contract.id.startsWith('contract.rsi-'), `${sample.name} contract id`);
    validate(contract.input_schema, structuredClone(input), `${sample.name}.input`);
    validate(contract.output_schema, structuredClone(output), `${sample.name}.output`);
    for (const schema of [contract.input_schema, contract.output_schema]) {
      assert.equal(schema.type, 'object');
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(
        [...schema.required].sort(),
        Object.keys(schema.properties).sort(),
        `${sample.name}: every property must be required`,
      );
    }
    assert.throws(
      () => validate(contract.input_schema, { ...structuredClone(input), unexpectedKey: 1 }, `${sample.name}.extra`),
      /unexpectedKey|additional properties/i,
    );
  }
  assert.equal(budgetGuardContract.id, 'contract.rsi-budget-guard');
  assert.equal(targetGuardContract.id, 'contract.rsi-target-guard');
  assert.equal(persistRoundContract.id, 'contract.rsi-persist-round');
  assert.equal(experimentStatusContract.id, 'contract.rsi-experiment-status');
  assert.equal(finalizeContract.id, 'contract.rsi-finalize');
});

function collectInvokeSteps(steps, out = []) {
  for (const step of steps ?? []) {
    if (!step || typeof step !== 'object') continue;
    if (step.type === 'invoke') {
      out.push(step);
      continue;
    }
    if (step.type === 'if') {
      collectInvokeSteps(step.then?.steps, out);
      collectInvokeSteps(step.else?.steps, out);
    } else if (step.type === 'loop' || step.type === 'foreach') {
      collectInvokeSteps(step.steps, out);
    }
  }
  return out;
}

test('every invoke step `with` matches its contract input schema exactly', async () => {
  const policyDoc = await readYaml(POLICY_PATH);
  const invokeSteps = collectInvokeSteps(policyDoc.steps);
  assert.ok(invokeSteps.length >= 14, `expected all invoke steps, got ${invokeSteps.length}`);

  const byId = new Map(invokeSteps.map((step) => [step.id, step]));
  for (const step of invokeSteps) {
    const contract = CONTRACTS_BY_BINDING[step.use];
    assert.ok(contract, `step ${step.id} uses unknown binding ${step.use}`);
    assert.equal(
      policyDoc.require[step.use].contract,
      contract.id,
      `step ${step.id} binding ${step.use} must require ${contract.id}`,
    );
    const withKeys = Object.keys(step.with ?? {}).sort();
    const requiredKeys = [...contract.input_schema.required].sort();
    const propertyKeys = Object.keys(contract.input_schema.properties ?? {}).sort();
    // No `with` key may fall outside the declared properties (closed schemas).
    for (const key of withKeys) {
      assert.ok(propertyKeys.includes(key), `step ${step.id}: key ${key} is not declared in ${contract.id}`);
    }
    // Every required key must be supplied by the step.
    for (const key of requiredKeys) {
      assert.ok(withKeys.includes(key), `step ${step.id}: missing required key ${key} of ${contract.id}`);
    }
    assert.equal(contract.input_schema.additionalProperties, false, `${contract.id} input must be closed`);
    // Custom RSI contracts require every property, so the key sets must be equal.
    if (contract.id.startsWith('contract.rsi-')) {
      assert.deepEqual(withKeys, requiredKeys, `step ${step.id} with keys must equal ${contract.id} required`);
      assert.deepEqual(requiredKeys, propertyKeys, `step ${step.id} contract must require every declared property`);
    }
  }

  const persistKeys = Object.keys(persistRoundContract.input_schema.properties).sort();
  for (const stepId of ['persistCandidate', 'persistSkipped']) {
    assert.deepEqual(Object.keys(byId.get(stepId).with).sort(), persistKeys, `${stepId} keys`);
    assert.equal(byId.get(stepId).use, 'persistRound');
    assert.equal(persistKeys.length, 13);
  }
  assert.deepEqual(
    Object.keys(byId.get('guardCandidate').with).sort(),
    Object.keys(targetGuardContract.input_schema.properties).sort(),
  );
  assert.deepEqual(
    Object.keys(byId.get('enterIndependentTesting').with).sort(),
    Object.keys(experimentStatusContract.input_schema.properties).sort(),
  );
  assert.deepEqual(
    Object.keys(byId.get('finalizeRun').with).sort(),
    Object.keys(finalizeContract.input_schema.properties).sort(),
  );
  assert.deepEqual(
    Object.keys(byId.get('finalizeRun').with).sort(),
    ['incumbentCandidateRef', 'stopReason', 'testH0MeasurementRef', 'testHtMeasurementRef'],
  );
  assert.deepEqual(Object.keys(byId.get('propose').with).sort(), ['editConstraints', 'evidenceRefs', 'goal', 'parent']);
  assert.deepEqual(
    Object.keys(byId.get('baselineVal').with).sort(),
    ['candidateRef', 'taskIds'],
  );
});
