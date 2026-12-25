// Tests for evaluator registration/contract compatibility, token resolution and
// the platform HTTP client (retry, timeout, 4xx problem+json, abort).

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  agentbenchContract,
  clearExperimentRunnerToken,
  clearExperimentRunnerTokens,
  createPlatformClient,
  getExperimentRunnerToken,
  PAPER_BENCHMARK_CONFIG_SCHEMA,
  paperBenchmarkDefinition,
  PlatformHttpError,
  registerPaperEvaluators,
  resolveRunnerToken,
  setExperimentRunnerToken,
  setRunnerTokenProvider,
} from '../extension/index.mjs';
import { digest, Registry } from '../extension/upstream.mjs';
import {
  makeExperiment,
  parseConfig,
  startMockPlatform,
} from './evaluator-test-helpers.mjs';

async function startScriptedServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body });
    await handler(req, res, requests.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function send(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/problem+json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

test('registration: definition implements contract.agentbench, configSchema matches 010, real Registry.assertContract passes', async () => {
  const definition = paperBenchmarkDefinition(agentbenchContract);
  assert.equal(definition.id, 'evaluator.paper-benchmark');
  assert.equal(typeof definition.description, 'string');
  assert.ok(definition.description.length > 0);
  assert.equal(definition.contract, agentbenchContract);
  assert.equal(definition.contract.id, 'contract.agentbench');
  assert.deepEqual(Object.keys(definition).sort(), ['configSchema', 'contract', 'create', 'description', 'id']);

  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.type, 'object');
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.additionalProperties, false);
  assert.deepEqual(PAPER_BENCHMARK_CONFIG_SCHEMA.required, ['platformBaseUrl', 'experimentId']);
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.platformBaseUrl.minLength, 1);
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.experimentId.minLength, 1);
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.runnerTokenEnv.default, 'PAPER_AGENT_RSI_RUNNER_TOKEN');
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.pollIntervalMs.type, 'integer');
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.pollIntervalMs.minimum, 200);
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.runTimeoutMs.type, 'integer');
  assert.equal(PAPER_BENCHMARK_CONFIG_SCHEMA.properties.runTimeoutMs.minimum, 1000);

  // Upstream parseConfig fills the runnerTokenEnv default and validates required fields.
  const parsed = parseConfig(PAPER_BENCHMARK_CONFIG_SCHEMA, {
    platformBaseUrl: 'http://127.0.0.1:1',
    experimentId: 'RSI-000000000000',
  });
  assert.equal(parsed.runnerTokenEnv, 'PAPER_AGENT_RSI_RUNNER_TOKEN');
  assert.throws(() => parseConfig(PAPER_BENCHMARK_CONFIG_SCHEMA, { experimentId: 'RSI-000000000000' }));
  assert.throws(() => parseConfig(PAPER_BENCHMARK_CONFIG_SCHEMA, {
    platformBaseUrl: 'http://127.0.0.1:1',
    experimentId: 'RSI-000000000000',
    pollIntervalMs: 100,
  }));
  assert.throws(() => parseConfig(PAPER_BENCHMARK_CONFIG_SCHEMA, {
    platformBaseUrl: 'http://127.0.0.1:1',
    experimentId: 'RSI-000000000000',
    unexpected: true,
  }));

  const op = await definition.create({ platformBaseUrl: 'http://127.0.0.1:1', experimentId: 'RSI-000000000000' });
  assert.equal(typeof op.execute, 'function');
  assert.equal(typeof op.dispose, 'function');
  await op.dispose();

  // Real upstream Registry: assertContract compares contract.id + digest.
  const registry = new Registry();
  const disposers = registerPaperEvaluators({ registry }, { agentbenchContract });
  assert.equal(Array.isArray(disposers), true);
  assert.equal(disposers.length, 1);
  assert.equal(typeof disposers[0], 'function');
  registry.assertContract(agentbenchContract, 'evaluator.paper-benchmark', 'evaluator');
  const registered = registry.get('evaluator.paper-benchmark');
  assert.equal(registered.id, 'evaluator.paper-benchmark');
  assert.equal(registered.contract.id, 'contract.agentbench');
  assert.equal(digest(registered.contract), digest(agentbenchContract));
  assert.match(registry.identity('evaluator.paper-benchmark'), /^[a-f0-9]{64}$/);

  // Registering without an explicit contract uses the upstream root export.
  const registry2 = new Registry();
  const disposers2 = registerPaperEvaluators(registry2);
  assert.equal(disposers2.length, 1);
  registry2.assertContract(agentbenchContract, 'evaluator.paper-benchmark', 'evaluator');

  disposers2[0]();
  assert.throws(() => registry2.get('evaluator.paper-benchmark'));
  disposers[0]();
  assert.throws(() => registry.get('evaluator.paper-benchmark'));
});

test('token resolution: provider > in-memory store > env, custom env name, and RUNNER_TOKEN_MISSING', async (t) => {
  const experimentId = 'RSI-token-test';
  const experiment = makeExperiment({ experimentId });
  const platform = await startMockPlatform({ experiment, token: 'env-token' });
  const previousEnv = process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
  t.after(async () => {
    await platform.close();
    clearExperimentRunnerToken(experimentId);
    clearExperimentRunnerTokens();
    setRunnerTokenProvider(null);
    delete process.env.CUSTOM_RUNNER_TOKEN_ENV;
    if (previousEnv === undefined) delete process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
    else process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = previousEnv;
  });
  clearExperimentRunnerToken(experimentId);
  setRunnerTokenProvider(null);
  process.env.PAPER_AGENT_RSI_RUNNER_TOKEN = 'env-token';

  // 1. env fallback
  const c1 = createPlatformClient({ platformBaseUrl: platform.baseUrl, experimentId });
  const exp1 = await c1.getExperiment();
  assert.equal(exp1.experimentId, experimentId);
  assert.equal(platform.requests.at(-1).headers.authorization, 'Bearer env-token');

  // 2. in-memory store takes precedence over env
  setExperimentRunnerToken(experimentId, 'store-token');
  assert.equal(getExperimentRunnerToken(experimentId), 'store-token');
  platform.token = 'store-token';
  const c2 = createPlatformClient({ platformBaseUrl: platform.baseUrl, experimentId });
  await c2.getExperiment();
  assert.equal(platform.requests.at(-1).headers.authorization, 'Bearer store-token');

  // 3. module-level provider takes precedence over store
  setRunnerTokenProvider(async (id) => {
    assert.equal(id, experimentId);
    return 'provider-token';
  });
  platform.token = 'provider-token';
  const c3 = createPlatformClient({ platformBaseUrl: platform.baseUrl, experimentId });
  await c3.getExperiment();
  assert.equal(platform.requests.at(-1).headers.authorization, 'Bearer provider-token');

  // 4. explicit tokenProvider option takes precedence over module provider
  platform.token = 'explicit-provider-token';
  const c4 = createPlatformClient({
    platformBaseUrl: platform.baseUrl,
    experimentId,
    tokenProvider: () => 'explicit-provider-token',
  });
  await c4.getExperiment();
  assert.equal(platform.requests.at(-1).headers.authorization, 'Bearer explicit-provider-token');

  // 5. custom runnerTokenEnv
  setRunnerTokenProvider(null);
  clearExperimentRunnerToken(experimentId);
  delete process.env.PAPER_AGENT_RSI_RUNNER_TOKEN;
  process.env.CUSTOM_RUNNER_TOKEN_ENV = 'custom-env-token';
  platform.token = 'custom-env-token';
  const c5 = createPlatformClient({
    platformBaseUrl: platform.baseUrl,
    experimentId,
    runnerTokenEnv: 'CUSTOM_RUNNER_TOKEN_ENV',
  });
  await c5.getExperiment();
  assert.equal(platform.requests.at(-1).headers.authorization, 'Bearer custom-env-token');
  delete process.env.CUSTOM_RUNNER_TOKEN_ENV;

  // 6. missing token: exact error code/message, no HTTP request dispatched
  const before = platform.requests.length;
  const c6 = createPlatformClient({ platformBaseUrl: platform.baseUrl, experimentId });
  await assert.rejects(
    () => c6.getExperiment(),
    (error) => {
      assert.equal(error.code, 'RUNNER_TOKEN_MISSING');
      assert.equal(error.message, 'RUNNER_TOKEN_MISSING');
      return true;
    },
  );
  assert.equal(platform.requests.length, before);
  await assert.rejects(
    () => resolveRunnerToken({ experimentId }),
    (error) => error.code === 'RUNNER_TOKEN_MISSING',
  );
});

test('platform client: 5xx is retried 3 times then PLATFORM_UNAVAILABLE; recovery succeeds', async (t) => {
  let mode = 'recover';
  let hits = 0;
  const server = await startScriptedServer((req, res) => {
    hits += 1;
    if (mode === 'recover') {
      if (hits <= 2) {
        send(res, 503, { code: 'RSI_TEMPORARILY_UNAVAILABLE', detail: 'try again' });
        return;
      }
      send(res, 200, { experimentId: 'RSI-retry', executionStatus: 'RUNNING' });
      return;
    }
    send(res, 503, { code: 'RSI_TEMPORARILY_UNAVAILABLE', detail: 'still down' });
  });
  t.after(async () => { await server.close(); });

  const client = createPlatformClient({
    platformBaseUrl: server.baseUrl,
    experimentId: 'RSI-retry',
    tokenProvider: () => 'retry-token',
    retryDelaysMs: [10, 10, 10],
    timeoutMs: 1000,
  });
  const exp = await client.getExperiment();
  assert.equal(exp.experimentId, 'RSI-retry');
  assert.equal(server.requests.length, 3);
  assert.ok(server.requests.every((request) => request.headers.authorization === 'Bearer retry-token'));

  mode = 'fail';
  hits = 0;
  server.requests.length = 0;
  await assert.rejects(
    () => client.getExperiment(),
    (error) => {
      assert.equal(error.code, 'PLATFORM_UNAVAILABLE');
      assert.equal(error.name, 'PlatformUnavailableError');
      return true;
    },
  );
  assert.equal(server.requests.length, 4); // 1 initial + 3 retries
});

test('platform client: non-5xx business errors surface backend code/detail/violatedPaths immediately', async (t) => {
  const server = await startScriptedServer((req, res) => {
    send(res, 422, {
      code: 'RSI_TARGET_VIOLATION',
      detail: 'protected file changed',
      violatedPaths: ['plugins/paper-instructions/index.js'],
    });
  });
  t.after(async () => { await server.close(); });
  const client = createPlatformClient({
    platformBaseUrl: server.baseUrl,
    experimentId: 'RSI-422',
    tokenProvider: () => 't',
    retryDelaysMs: [10, 10, 10],
  });
  await assert.rejects(
    () => client.registerRound({ roundNo: 1 }),
    (error) => {
      assert.ok(error instanceof PlatformHttpError);
      assert.equal(error.code, 'RSI_TARGET_VIOLATION');
      assert.equal(error.detail, 'protected file changed');
      assert.equal(error.status, 422);
      assert.deepEqual(error.violatedPaths, ['plugins/paper-instructions/index.js']);
      return true;
    },
  );
  assert.equal(server.requests.length, 1, '4xx must not be retried');
});

test('platform client: caller abort propagates AbortError immediately (not PLATFORM_UNAVAILABLE)', async (t) => {
  const server = await startScriptedServer((req, res) => {
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    }, 5000);
    timer.unref();
    req.on('close', () => clearTimeout(timer));
  });
  t.after(async () => { await server.close(); });
  const controller = new AbortController();
  const client = createPlatformClient({
    platformBaseUrl: server.baseUrl,
    experimentId: 'RSI-abort',
    tokenProvider: () => 't',
    signal: controller.signal,
    timeoutMs: 5000,
    retryDelaysMs: [10, 10, 10],
  });
  const timer = setTimeout(() => controller.abort(), 60);
  const started = Date.now();
  try {
    await assert.rejects(
      () => client.getExperiment(),
      (error) => {
        assert.equal(error.name, 'AbortError');
        return true;
      },
    );
  } finally {
    clearTimeout(timer);
  }
  assert.ok(Date.now() - started < 1000);
  assert.equal(server.requests.length, 1);
});

test('platform client: per-request timeout is retried and finally throws PLATFORM_UNAVAILABLE', async (t) => {
  const server = await startScriptedServer((req, res) => {
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    }, 1000);
    timer.unref();
    req.on('close', () => clearTimeout(timer));
  });
  t.after(async () => { await server.close(); });
  const client = createPlatformClient({
    platformBaseUrl: server.baseUrl,
    experimentId: 'RSI-timeout',
    tokenProvider: () => 't',
    timeoutMs: 25,
    retryDelaysMs: [10, 10, 10],
  });
  await assert.rejects(
    () => client.getExperiment(),
    (error) => {
      assert.equal(error.code, 'PLATFORM_UNAVAILABLE');
      return true;
    },
  );
  assert.equal(server.requests.length, 4);
});
