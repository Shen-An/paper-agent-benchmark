import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createSupervisor, buildOptimizerResourceLabel } from '../runner/supervisor.mjs';
import { verifyRsitokLocally } from '../runner/rsitok.mjs';

const SECRET = 'rsi-runner-lifecycle-test-secret';

function startMockPlatform() {
  const state = {
    experiments: new Map(),
    runs: new Map(),
    statusCalls: [],
    finalizeCalls: [],
    submitCalls: [],
    authHeaders: [],
    seq: 0,
  };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const auth = req.headers.authorization || '';
    state.authHeaders.push(auth);
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const verified = verifyRsitokLocally(token, SECRET);
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (!verified.ok) return send(401, { code: 'UNAUTHENTICATED', detail: verified.reason });
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/internal/v1/rsi/queue') {
      const items = [...state.experiments.values()]
        .filter((e) => e.executionStatus === 'QUEUED')
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.experimentId.localeCompare(b.experimentId))
        .map((e) => ({ id: e.experimentId, createdAt: e.createdAt }));
      return send(200, { items });
    }
    const expMatch = p.match(/^\/internal\/v1\/rsi\/experiments\/([^/]+)$/);
    if (req.method === 'GET' && expMatch) {
      const e = state.experiments.get(expMatch[1]);
      return e ? send(200, e) : send(404, { code: 'RSI_EXPERIMENT_NOT_FOUND' });
    }
    const statusMatch = p.match(/^\/internal\/v1\/rsi\/experiments\/([^/]+)\/status$/);
    if (req.method === 'POST' && statusMatch) {
      const id = statusMatch[1];
      const e = state.experiments.get(id);
      if (!e) return send(404, { code: 'RSI_EXPERIMENT_NOT_FOUND' });
      state.statusCalls.push({ id, ...body, token });
      if (body.targetStatus === 'RUNNING') {
        const activeCount = [...state.experiments.values()].filter((x) => ['RUNNING', 'INDEPENDENT_TESTING'].includes(x.executionStatus)).length;
        if (activeCount >= 1) return send(409, { code: 'RSI_EXPERIMENT_SLOT_BUSY', detail: 'slot busy' });
      }
      e.executionStatus = body.targetStatus;
      return send(200, { executionStatus: e.executionStatus });
    }
    const runsMatch = p.match(/^\/internal\/v1\/rsi\/experiments\/([^/]+)\/runs$/);
    if (req.method === 'GET' && runsMatch) {
      return send(200, { items: [...state.runs.values()].filter((r) => r.experimentId === runsMatch[1]) });
    }
    if (req.method === 'POST' && p === '/internal/v1/rsi/runs') {
      state.submitCalls.push(body);
      const key = body.experimentId + ':' + body.idempotencyKey;
      for (const r of state.runs.values()) {
        if (r.idempotencyKey === body.idempotencyKey && r.experimentId === body.experimentId) {
          return send(200, { runId: r.runId, status: r.status });
        }
      }
      const runId = 'RUN-MOCK-' + (++state.seq);
      state.runs.set(runId, { ...body, runId, status: 'COMPLETED', idempotencyKey: body.idempotencyKey });
      return send(202, { runId, status: 'QUEUED' });
    }
    const runMatch = p.match(/^\/internal\/v1\/rsi\/runs\/([^/]+)$/);
    if (req.method === 'GET' && runMatch) {
      const r = state.runs.get(runMatch[1]);
      return r ? send(200, r) : send(404, { code: 'BENCHMARK_RUN_NOT_FOUND' });
    }
    const finalizeMatch = p.match(/^\/internal\/v1\/rsi\/experiments\/([^/]+)\/finalize$/);
    if (req.method === 'POST' && finalizeMatch) {
      const id = finalizeMatch[1];
      const e = state.experiments.get(id);
      state.finalizeCalls.push({ id, ...body, token });
      if (!e) return send(404, { code: 'RSI_EXPERIMENT_NOT_FOUND' });
      e.executionStatus = 'COMPLETED';
      return send(200, { executionStatus: 'COMPLETED', adoptionStatus: 'CANDIDATE_READY', testDelta: 0, testCompleted: true, selectedRoundNo: null, summary: {} });
    }
    return send(404, { code: 'NOT_FOUND', path: p });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: 'http://127.0.0.1:' + server.address().port,
        state,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function fakeChild({ crash = false, doneMsg = { ok: true, outcome: 'completed' }, onStart } = {}) {
  const emitter = new EventEmitter();
  emitter.sent = [];
  emitter.send = (msg) => {
    emitter.sent.push(msg);
    if (msg.type === 'start' && typeof onStart === 'function') onStart(msg, emitter);
    return true;
  };
  emitter.kill = () => {};
  return emitter;
}

test('supervisor claims QUEUED FIFO with single-active lock, signs valid rsitok and leaks no token', async () => {
  const platform = await startMockPlatform();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-sup-'));
  try {
    platform.state.experiments.set('E1', { experimentId: 'E1', executionStatus: 'QUEUED', createdAt: '2026-12-25T00:00:01Z', baseReleaseId: 'rel-1', testSuiteId: 'SV-TEST' });
    platform.state.experiments.set('E2', { experimentId: 'E2', executionStatus: 'QUEUED', createdAt: '2026-12-25T00:00:02Z', baseReleaseId: 'rel-1', testSuiteId: 'SV-TEST' });
    const logs = [];
    const children = [];
    const sup = createSupervisor({
      platformBaseUrl: platform.baseUrl, tokenSecret: SECRET, workRoot, pollIntervalMs: 10, concurrency: 1,
    }, {
      sleepImpl: async () => {},
      prepareWorkspaceImpl: async () => ({ expDir: '/tmp/dummy' }),
      spawnChildImpl: async (childEnv) => {
        assert.equal(childEnv.PAPER_AGENT_RSI_TOKEN_SECRET, undefined);
        assert.equal(childEnv.PAPER_AGENT_RSI_RUNNER_TOKEN, undefined);
        const child = fakeChild({
          onStart: (msg, emitter) => {
            setImmediate(() => emitter.emit('message', { type: 'ready' }));
            setImmediate(() => setTimeout(() => {
              platform.state.experiments.get(msg.experimentId).executionStatus = 'COMPLETED';
              emitter.emit('message', { type: 'done', ok: true, outcome: 'completed' });
            }, 5));
          },
        });
        children.push(child);
        return child;
      },
      logger: (level, message, detail) => logs.push({ level, message, detail }),
    });

    await sup.tick();
    assert.equal(platform.state.experiments.get('E1').executionStatus, 'RUNNING');
    assert.equal(platform.state.experiments.get('E2').executionStatus, 'QUEUED');
    assert.equal(children.length, 1);
    assert.equal(children[0].sent[0].type, 'start');
    assert.equal(children[0].sent[0].runnerToken.startsWith('rsitok.'), true);
    assert.equal(verifyRsitokLocally(children[0].sent[0].runnerToken, SECRET).payload.experimentId, 'E1');
    assert.equal(platform.state.statusCalls.length, 1); // E1 claimed; E2 not attempted while active slot full

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sup.active.size, 0);
    await sup.tick();
    assert.equal(platform.state.experiments.get('E2').executionStatus, 'RUNNING');
    assert.equal(children.length, 2);
    assert.equal(verifyRsitokLocally(children[1].sent[0].runnerToken, SECRET).payload.experimentId, 'E2');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sup.active.size, 0);

    assert.equal(platform.state.authHeaders.every((h) => h.startsWith('Bearer rsitok.')), true);
    const logText = JSON.stringify(logs);
    for (const h of platform.state.authHeaders) {
      assert.equal(logText.includes(h), false, 'token leaked into logs: ' + h);
    }
    const label = buildOptimizerResourceLabel({ OPTIMIZER_MODEL: 'm', OPTIMIZER_ENDPOINT: 'http://model-stub:18099/v1', PAPER_AGENT_RSI_TOKEN_SECRET: SECRET });
    assert.equal(label.includes(SECRET), false);
    assert.equal(label.length <= 256, true);
  } finally {
    await platform.close();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});

test('child hard crash without done converges RUNNING experiment via independent-test rescue', async () => {
  const platform = await startMockPlatform();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-sup-crash-'));
  try {
    platform.state.experiments.set('E3', { experimentId: 'E3', executionStatus: 'QUEUED', createdAt: '2026-12-25T01:00:00Z', baseReleaseId: 'rel-1', testSuiteId: 'SV-TEST', suites: { test: { benchmarkSuiteId: 'SV-TEST' } } });
    const logs = [];
    const sup = createSupervisor({
      platformBaseUrl: platform.baseUrl, tokenSecret: SECRET, workRoot, pollIntervalMs: 10, concurrency: 1,
    }, {
      sleepImpl: async () => {},
      prepareWorkspaceImpl: async () => ({ expDir: '/tmp/dummy' }),
      spawnChildImpl: async () => {
        const child = fakeChild({
          onStart: (msg, emitter) => {
            setImmediate(() => emitter.emit('message', { type: 'ready' }));
            setImmediate(() => emitter.emit('exit', 1));
          },
        });
        return child;
      },
      logger: (level, message, detail) => logs.push({ level, message, detail }),
    });
    await sup.tick();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(platform.state.experiments.get('E3').executionStatus, 'COMPLETED');
    assert.equal(platform.state.finalizeCalls.length, 1);
    assert.equal(platform.state.finalizeCalls[0].allowFromRunning, true);
    assert.equal(platform.state.submitCalls.length >= 1, true);
    assert.equal(platform.state.submitCalls.every((c) => c.runPurpose === undefined || c.benchmarkSuiteId === 'SV-TEST'), true);
  } finally {
    await platform.close();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});

test('rsi-runner restart cancels orphan active experiments with RSI_RUNNER_RESTART_NO_RESUME', async () => {
  const platform = await startMockPlatform();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-sup-restart-'));
  try {
    platform.state.experiments.set('E_ORPHAN', { experimentId: 'E_ORPHAN', executionStatus: 'RUNNING', createdAt: '2026-12-25T02:00:00Z' });
    fs.writeFileSync(path.join(workRoot, '.supervisor-state.json'), JSON.stringify({ activeExperimentIds: ['E_ORPHAN'] }));
    const sup = createSupervisor({ platformBaseUrl: platform.baseUrl, tokenSecret: SECRET, workRoot, pollIntervalMs: 10 }, {
      sleepImpl: async () => {},
    });
    await sup.cancelRestartOrphans();
    assert.equal(platform.state.experiments.get('E_ORPHAN').executionStatus, 'CANCELLED');
    assert.equal(platform.state.statusCalls.some((c) => c.id === 'E_ORPHAN' && c.reason === 'RSI_RUNNER_RESTART_NO_RESUME'), true);
  } finally {
    await platform.close();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});
