// Shared in-memory mocks for R06 operation plugin unit tests.
// Uses a local `node:http` platform server on an ephemeral port and a mock
// ARSI execution context (artifacts, facts, measurements, candidates).

import http from 'node:http';

export const TEST_EXPERIMENT_ID = 'RSI-TEST01';
export const TEST_RUNNER_TOKEN = 'rsitok-test-secret';

export async function startMockPlatform(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body };
      requests.push(record);
      try {
        const reply = await handler(record);
        const status = reply?.status ?? 200;
        const payload = reply?.json ?? {};
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'MOCK_HANDLER_ERROR', message: String(error?.message || error) }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function createMockContext({
  artifacts = new Map(),
  measurements = new Map(),
  candidates = new Map(),
  facts = {},
  initialCandidateRef = 'cand-initial',
  callId = 'call-test-1',
  experimentId = TEST_EXPERIMENT_ID,
  signal = undefined,
} = {}) {
  let artifactSeq = 0;
  return {
    callId,
    experimentId,
    signal,
    artifacts: {
      async putJson(obj) {
        const ref = `artifact-${++artifactSeq}`;
        artifacts.set(ref, structuredClone(obj));
        return ref;
      },
      async readJson(ref) {
        if (!artifacts.has(ref)) throw new Error(`missing artifact: ${String(ref)}`);
        return structuredClone(artifacts.get(ref));
      },
    },
    facts: {
      async read(kind, id) {
        const table = facts[kind];
        if (!table) throw new Error(`missing fact kind: ${kind}`);
        const value = table instanceof Map ? table.get(id) : table[id];
        if (value === undefined) throw new Error(`missing fact: ${kind}/${String(id)}`);
        return value;
      },
      async list(kind) {
        const table = facts[kind];
        if (!table) return [];
        if (Array.isArray(table)) return table;
        if (table instanceof Map) return [...table.values()];
        if (table && typeof table === 'object') return Object.values(table);
        return [];
      },
      async write(kind, id, value) {
        if (!facts[kind]) facts[kind] = new Map();
        facts[kind].set(id, value);
      },
    },
    async readMeasurement(ref) {
      if (!measurements.has(ref)) throw new Error(`missing measurement: ${String(ref)}`);
      return structuredClone(measurements.get(ref));
    },
    async readCandidate(ref) {
      if (!candidates.has(ref)) throw new Error(`missing candidate: ${String(ref)}`);
      return structuredClone(candidates.get(ref));
    },
    async applicationMetadata() {
      return { initialCandidateRef };
    },
  };
}

export function makeFileTree(entries) {
  return {
    kind: 'file-tree',
    files: entries.map((entry) => ({
      path: entry.path,
      mode: entry.mode ?? 0o644,
      base64: Buffer.from(entry.content, 'utf8').toString('base64'),
    })),
  };
}

export function makeComparisonView(overrides = {}) {
  const cases = overrides.cases ?? [
    { benchmarkCaseId: 'C-1', caseKey: 'C-1@v1', verdict: 'PASSED' },
    { benchmarkCaseId: 'C-2', caseKey: 'C-2@v1', verdict: 'PASSED' },
    { benchmarkCaseId: 'C-3', caseKey: 'C-3@v1', verdict: 'PASSED' },
    { benchmarkCaseId: 'C-4', caseKey: 'C-4@v1', verdict: 'FAILED' },
  ];
  return {
    runId: 'RUN-PARENT',
    status: 'COMPLETED',
    runPurpose: 'RSI_VAL',
    benchmarkSuiteId: 'suite-val-1',
    corpusRev: 'corpus-1',
    evaluatorVersion: 'evaluator-1',
    modelDeploymentId: 'dep-frozen-1',
    modelFingerprint: 'fp-frozen-1',
    modelParametersHash: 'param-hash-1',
    runtimeProfileDigest: 'rtp-frozen-1',
    evalImageDigest: 'img-frozen-1',
    outcomeCounts: {
      PASSED: 3,
      FAILED: 1,
      PENDING_REVIEW: 0,
      INFRA_ERROR: 0,
      NOT_RUN: 0,
    },
    decidableCount: 4,
    totalCount: 4,
    cases,
    ...overrides,
  };
}

export function makeMeasurement({
  ref,
  candidateRef,
  platformRunId,
  status = 'completed',
} = {}) {
  return {
    schemaVersion: 'rsi.measurement/v1',
    ref: ref || 'measurement-test',
    experimentId: TEST_EXPERIMENT_ID,
    candidateRef: candidateRef || 'cand-parent',
    status,
    profile: {
      schemaId: 'profile.paper-benchmark/v1',
      schemaDigest: 'profile-digest',
      artifactRef: `profile-${platformRunId || 'none'}`,
    },
  };
}
