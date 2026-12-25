// Shared test doubles for the evaluator.paper-benchmark bridge tests.
//
// The mock context validates recorded Measurements with the real upstream ARSI
// schemas (validateMeasurement, measurementItemsSchema, measurementEvidenceSchema,
// evidenceEntrySchema, evaluationFeedbackSchema, metricDefinitionSchema,
// metricSchema) and reads every referenced artifact, mirroring the upstream
// RuntimeFacts.validateArtifacts reference checks.

import http from 'node:http';
import {
  digest,
  evaluationFeedbackSchema,
  evidenceEntrySchema,
  measurementEvidenceSchema,
  measurementItemsSchema,
  metricDefinitionSchema,
  metricSchema,
  validateMeasurement,
} from '../extension/upstream.mjs';
import {
  paperConditionsSchema,
  paperItemDetailsSchema,
  paperProfileSchema,
  paperProvenanceSchema,
} from '../extension/measurement.mjs';
import { sha256Hex } from '../lib/canonical-digest.mjs';

const schemaModule = await import(new URL('../.upstream/arsi-source/dist/src/shared/schema.js', import.meta.url).href);
export const validateSchema = schemaModule.validate;
export const parseConfig = schemaModule.parseConfig;

export const BASELINE_FILES = Object.freeze({
  'bundle.yaml': 'name: paper-agent\nversion: 1\n',
  'agent.yaml': 'name: paper-agent\nversion: 1\n',
  'dependencies.lock': 'lockfileVersion: 1\n',
  'plugins/paper-instructions/index.js': 'export const name = "paper-instructions";\n',
  'plugins/paper-instructions/package.json': '{"name":"paper-instructions","version":"1.0.0"}\n',
  'plugins/paper-instructions/cordis.patch.yml': 'plugins: {}\n',
  'plugins/paper-instructions/AGENTS.md': '# AGENTS\nBase instructions for the paper agent.\n',
  'plugins/paper-instructions/prompts/paper-behavior.md': '# Behavior\nBase behavior prompt.\n',
  'plugins/paper-instructions/skills/citation-check/SKILL.md': '---\nname: "citation-check"\ndescription: "Check citations"\n---\nCheck citations before answering.\n',
});

/** Build an ARSI FileTreeArtifact from a { path: text|Buffer } map. */
export function makeTree(files = BASELINE_FILES) {
  return {
    kind: 'file-tree',
    files: Object.keys(files).sort().map((path) => ({
      path,
      mode: 0o644,
      base64: Buffer.from(files[path], 'utf8').toString('base64'),
    })),
  };
}

export function modifiedPromptCandidateTree() {
  return makeTree({
    ...BASELINE_FILES,
    'plugins/paper-instructions/prompts/paper-behavior.md': '# Behavior\nModified behavior prompt (candidate C1).\n',
  });
}

export function protectedFileCandidateTree() {
  return makeTree({
    ...BASELINE_FILES,
    'plugins/paper-instructions/index.js': 'export const name = "hacked";\n',
  });
}

export function makeExperiment(overrides = {}) {
  const experimentId = overrides.experimentId ?? 'RSI-0123456789ab';
  const trainIds = overrides.trainIds ?? ['case-train-1', 'case-train-2', 'case-train-3'];
  const valIds = overrides.valIds ?? ['case-val-1', 'case-val-2'];
  const testIds = overrides.testIds ?? ['case-test-1', 'case-test-2'];
  const base = {
    experimentId,
    agentKey: 'paper-agent',
    baseReleaseId: 'rel-base-1',
    baseVersion: '1.0.0',
    baseEvalImageDigest: 'e'.repeat(64),
    policyId: 'policy.paper-wikiskill',
    targetScope: { prompt: true, skills: ['citation-check'] },
    trainSuiteId: 'suite-train',
    valSuiteId: 'suite-val',
    testSuiteId: 'suite-test',
    budget: {
      maxRounds: 2,
      caseExecutionLimit: 100,
      evaluationRuns: 12,
      elapsedWallMs: 7200000,
      hardReserveTestCases: 4,
    },
    suites: {
      train: { benchmarkSuiteId: 'suite-train', suiteVersionNo: 1, corpusRev: 'corpus-1', benchmarkCaseIds: trainIds },
      val: { benchmarkSuiteId: 'suite-val', suiteVersionNo: 1, corpusRev: 'corpus-1', benchmarkCaseIds: valIds },
      test: { benchmarkSuiteId: 'suite-test', suiteVersionNo: 1, corpusRev: 'corpus-1', benchmarkCaseIds: testIds },
    },
    targetModel: {
      modelDeploymentId: 'md-1',
      modelId: 'model-1',
      parameters: { temperature: 0 },
      modelFingerprint: 'fp-1',
      revisionStatus: 'FROZEN',
    },
    runtimeProfileDigest: 'runtime-profile-digest',
    evaluatorVersionId: 'rules-v1',
    executionStatus: 'RUNNING',
  };
  const merged = { ...base, ...overrides };
  merged.suites = overrides.suites ?? base.suites;
  merged.budget = overrides.budget ?? base.budget;
  merged.targetModel = overrides.targetModel ?? base.targetModel;
  return merged;
}

/** Content-addressed in-memory artifact store implementing putJson/readJson. */
export class MemoryArtifacts {
  constructor() {
    this.store = new Map();
  }

  async putJson(value) {
    const text = JSON.stringify(value);
    const ref = 'artifact:' + sha256Hex(text).slice(0, 32);
    this.store.set(ref, text);
    return ref;
  }

  async readJson(ref) {
    if (!this.store.has(ref)) {
      const error = new Error('ENOENT: ' + ref);
      error.code = 'ENOENT';
      throw error;
    }
    return JSON.parse(this.store.get(ref));
  }

  allText() {
    return [...this.store.values()].join('\n');
  }

  entries() {
    return [...this.store.entries()];
  }
}

/** In-memory facts store with ENOENT semantics like ARSI FileFacts. */
export class MemoryFacts {
  constructor() {
    this.map = new Map();
  }

  key(kind, id) {
    return kind + '\u0000' + id;
  }

  async read(kind, id) {
    const key = this.key(kind, id);
    if (!this.map.has(key)) {
      const error = new Error('ENOENT: ' + kind + '/' + id);
      error.code = 'ENOENT';
      throw error;
    }
    return structuredClone(this.map.get(key));
  }

  async write(kind, id, value) {
    this.map.set(this.key(kind, id), structuredClone(value));
  }

  get(kind, id) {
    const value = this.map.get(this.key(kind, id));
    return value === undefined ? undefined : structuredClone(value);
  }

  dump() {
    return [...this.map.entries()];
  }
}

function resolveJsonPointer(root, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error('Unsupported JSON pointer ' + String(pointer));
  let current = root;
  for (const raw of pointer.slice(1).split('/')) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (current === null || typeof current !== 'object' || !(token in current)) return undefined;
    current = current[token];
  }
  return current;
}

function assertTypedArtifact(artifact, expectedSchema, expectedDigest, label) {
  if (!artifact || typeof artifact !== 'object') throw new Error(`${label}: missing typed artifact`);
  if (typeof artifact.schemaId !== 'string' || artifact.schemaId.length === 0) throw new Error(`${label}: missing schemaId`);
  if (typeof artifact.artifactRef !== 'string' || artifact.artifactRef.length === 0) throw new Error(`${label}: missing artifactRef`);
  if (!/^[a-f0-9]{64}$/.test(artifact.schemaDigest || '')) throw new Error(`${label}: invalid schemaDigest`);
  if (expectedDigest !== undefined && artifact.schemaDigest !== expectedDigest) {
    throw new Error(`${label}: schemaDigest mismatch (${artifact.schemaDigest} != ${expectedDigest})`);
  }
  if (expectedSchema !== undefined) validateSchema(expectedSchema, artifact);
}

async function validateMetrics(metrics, artifacts, label) {
  for (const [key, observation] of Object.entries(metrics)) {
    validateSchema(metricSchema, observation, `${label}.${key}`);
    if (typeof observation.definitionRef !== 'string' || observation.definitionRef.length === 0) {
      throw new Error(`${label}.${key}: missing definitionRef`);
    }
    const definition = await artifacts.readJson(observation.definitionRef);
    validateSchema(metricDefinitionSchema, definition, `${label}.${key} metric definition`);
    if (observation.source !== null) {
      if (typeof observation.source.artifactRef !== 'string' || observation.source.artifactRef.length === 0) {
        throw new Error(`${label}.${key}: source missing artifactRef`);
      }
      const source = await artifacts.readJson(observation.source.artifactRef);
      if (observation.status === 'available') {
        const pointed = resolveJsonPointer(source, observation.source.pointer);
        if (typeof pointed !== 'number' || pointed !== observation.value.value) {
          throw new Error(`${label}.${key}: source pointer ${observation.source.pointer} does not match metric value`);
        }
      }
    }
  }
}

async function validateEvidenceIndex(ref, artifacts, label) {
  const index = await artifacts.readJson(ref);
  validateSchema(measurementEvidenceSchema, index, label);
  const ids = new Set();
  for (const entry of index.entries) {
    validateSchema(evidenceEntrySchema, entry, `${label} entry`);
    if (ids.has(entry.id)) throw new Error(`${label}: duplicate evidence entry id ${entry.id}`);
    ids.add(entry.id);
    if (entry.artifactRef !== null) await artifacts.readJson(entry.artifactRef);
  }
  return index;
}

/**
 * Validate a Measurement against real upstream schemas + every referenced
 * artifact (mirrors RuntimeFacts.validateArtifacts).
 */
export async function validateMeasurementWithUpstream(measurement, artifacts, { experimentId, callId } = {}) {
  validateMeasurement(measurement);
  if (experimentId !== undefined && measurement.experimentId !== experimentId) {
    throw new Error('measurement.experimentId mismatch');
  }
  if (callId !== undefined && measurement.callId !== callId) {
    throw new Error('measurement.callId mismatch');
  }

  const conditions = await artifacts.readJson(measurement.conditions.artifactRef);
  validateSchema(paperConditionsSchema, conditions, 'conditions artifact');
  assertTypedArtifact(measurement.conditions, undefined, digest(paperConditionsSchema), 'conditions');
  const provenance = await artifacts.readJson(measurement.provenance.artifactRef);
  validateSchema(paperProvenanceSchema, provenance, 'provenance artifact');
  assertTypedArtifact(measurement.provenance, undefined, digest(paperProvenanceSchema), 'provenance');
  const profile = await artifacts.readJson(measurement.profile.artifactRef);
  validateSchema(paperProfileSchema, profile, 'profile artifact');
  assertTypedArtifact(measurement.profile, undefined, digest(paperProfileSchema), 'profile');

  if (measurement.diagnosticsRef !== null) await artifacts.readJson(measurement.diagnosticsRef);
  for (const extension of measurement.extensions) {
    await artifacts.readJson(extension.artifactRef);
    assertTypedArtifact(extension);
  }

  const itemsDoc = await artifacts.readJson(measurement.itemsRef);
  validateSchema(measurementItemsSchema, itemsDoc, 'Measurement items');
  if (!Array.isArray(itemsDoc.items)) throw new Error('Measurement items missing');
  for (const item of itemsDoc.items) {
    const details = await artifacts.readJson(item.details.artifactRef);
    validateSchema(paperItemDetailsSchema, details, 'item details artifact');
    assertTypedArtifact(item.details, undefined, digest(paperItemDetailsSchema), 'item details');
    if (item.evaluation !== null) {
      const feedback = await artifacts.readJson(item.evaluation.artifactRef);
      validateSchema(evaluationFeedbackSchema, feedback, 'evaluation feedback');
      assertTypedArtifact(item.evaluation, undefined, digest(evaluationFeedbackSchema), 'item evaluation');
    }
    if (item.subject.parameters !== null) {
      await artifacts.readJson(item.subject.parameters.artifactRef);
      assertTypedArtifact(item.subject.parameters);
    }
    await validateMetrics(item.metrics, artifacts, `item[${item.id}].metrics`);
    await validateEvidenceIndex(item.evidenceIndexRef, artifacts, `item[${item.id}] evidence`);
  }
  await validateMetrics(measurement.metrics, artifacts, 'measurement.metrics');
  await validateEvidenceIndex(measurement.evidenceIndexRef, artifacts, 'measurement evidence');

  return itemsDoc.items;
}

/**
 * In-memory ARSI evaluator context.
 * `recordMeasurement` validates with upstream schemas and rewrites `ref` like
 * RuntimeFacts.recordMeasurement does.
 */
export function createMockContext({
  callId,
  experimentId,
  artifacts = new MemoryArtifacts(),
  facts = new MemoryFacts(),
  candidates = new Map(),
  initialCandidateRef,
  signal,
  charge,
} = {}) {
  const measurements = new Map();
  const recordedMeasurements = [];
  const chargeCalls = [];

  const context = {
    callId,
    experimentId,
    signal: signal ?? new AbortController().signal,
    artifacts,
    facts,
    measurements,
    recordedMeasurements,
    chargeCalls,
    async readCandidate(ref) {
      const candidate = candidates.get(ref);
      if (!candidate) throw new Error('Unknown candidate ' + String(ref));
      return {
        ref,
        artifactRef: candidate.artifactRef,
        parentRef: candidate.parentRef ?? null,
        experimentId,
      };
    },
    async applicationMetadata() {
      return { initialCandidateRef, target: null, capabilities: [] };
    },
    async charge(metric, amount) {
      chargeCalls.push({ metric, amount });
      if (typeof charge === 'function') return charge(metric, amount);
    },
    async recordMeasurement(measurement) {
      const currentCallId = context.callId;
      await validateMeasurementWithUpstream(measurement, artifacts, { experimentId, callId: currentCallId });
      const { ref: _priorRef, ...content } = measurement;
      const ref = 'measurement-' + sha256Hex(JSON.stringify({ callId: currentCallId, content })).slice(0, 32);
      const stored = { ...structuredClone(measurement), ref };
      measurements.set(ref, stored);
      recordedMeasurements.push(stored);
      return ref;
    },
    async readMeasurement(ref) {
      const measurement = measurements.get(ref);
      if (!measurement) throw new Error('Unknown measurement ' + String(ref));
      return structuredClone(measurement);
    },
  };
  return context;
}

function parseMultipart(contentType, rawBody) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) return null;
  const boundary = '--' + (match[1] || match[2]);
  const latin = rawBody.toString('latin1');
  const parts = latin.split(boundary).slice(1, -1);
  const fields = {};
  const files = [];
  for (const part of parts) {
    const trimmed = part.startsWith('\r\n') ? part.slice(2) : part;
    const sep = trimmed.indexOf('\r\n\r\n');
    if (sep === -1) continue;
    const headerText = trimmed.slice(0, sep);
    let body = trimmed.slice(sep + 4);
    if (body.endsWith('\r\n')) body = body.slice(0, -2);
    const nameMatch = /name="([^"]+)"/.exec(headerText);
    if (!nameMatch) continue;
    const filenameMatch = /filename="([^"]*)"/.exec(headerText);
    const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
    if (filenameMatch) {
      files.push({
        name: nameMatch[1],
        filename: filenameMatch[1],
        contentType: typeMatch ? typeMatch[1].trim() : null,
        size: Buffer.byteLength(body, 'latin1'),
      });
    } else {
      fields[nameMatch[1]] = Buffer.from(body, 'latin1').toString('utf8');
    }
  }
  return { fields, files };
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Start an in-process mock of the platform R04 internal RSI endpoints.
 * Every request is recorded (method, pathname, headers, parsed JSON/multipart)
 * so tests can assert idempotency and that guard-rejected candidates never
 * trigger bundle uploads or run submissions.
 */
export async function startMockPlatform({ experiment, token = 'test-runner-token', options = {} } = {}) {
  const state = {
    experiment: structuredClone(experiment),
    token,
    requests: [],
    runs: new Map(),
    runsByIdem: new Map(),
    rounds: new Map(),
    uploads: [],
    nextRunSeq: 1,
    runStatusSequence: options.runStatusSequence ?? ['RUNNING', 'COMPLETED'],
    caseResults: options.caseResults ?? [],
    bundleDigestForUpload: options.bundleDigestForUpload ?? null,
    uploadResponse: options.uploadResponse ?? null,
    experimentStatusSequence: options.experimentStatusSequence ?? null,
    experimentPollCount: 0,
    failRules: options.failRules ?? [],
  };
  if (Array.isArray(options.preoccupiedRounds)) {
    for (const row of options.preoccupiedRounds) state.rounds.set(String(row.roundNo), { ...row });
  }

  function suiteFor(benchmarkSuiteId) {
    const suites = state.experiment.suites ?? {};
    for (const [key, purpose] of [['train', 'RSI_TRAIN'], ['val', 'RSI_VAL'], ['test', 'RSI_TEST']]) {
      if (suites[key] && suites[key].benchmarkSuiteId === benchmarkSuiteId) return { key, purpose, suite: suites[key] };
    }
    return null;
  }

  function resolveCaseResults(run) {
    const source = typeof state.caseResults === 'function' ? state.caseResults(run) : state.caseResults;
    return Array.isArray(source) ? structuredClone(source) : [];
  }

  function buildRunDetail(run) {
    const seq = state.runStatusSequence;
    const status = Array.isArray(seq) && seq.length > 0
      ? seq[Math.min(run.pollCount, seq.length - 1)]
      : 'COMPLETED';
    run.pollCount += 1;
    if (['COMPLETED', 'REVIEW_REQUIRED', 'FAILED', 'CANCELLED'].includes(status) && !run.finishedAt) {
      run.finishedAt = new Date().toISOString();
    }
    const results = Array.isArray(run.caseResults) ? run.caseResults : [];
    const counts = { PASSED: 0, FAILED: 0, PENDING_REVIEW: 0, INFRA_ERROR: 0, NOT_RUN: 0 };
    for (const row of results) {
      if (row && Object.prototype.hasOwnProperty.call(counts, row.verdict)) counts[row.verdict] += 1;
      else counts.NOT_RUN += 1;
    }
    const decidableCount = counts.PASSED + counts.FAILED;
    const suite = suiteFor(run.benchmarkSuiteId);
    const totalCount = Array.isArray(suite?.suite?.benchmarkCaseIds)
      ? suite.suite.benchmarkCaseIds.length
      : results.length;
    return {
      runId: run.runId,
      id: run.runId,
      status,
      runPurpose: run.runPurpose,
      rsiRoundNo: run.rsiRoundNo,
      rsiExperimentId: state.experiment.experimentId,
      benchmarkSuiteId: run.benchmarkSuiteId,
      suiteId: run.benchmarkSuiteId,
      agentReleaseId: run.agentReleaseId ?? null,
      candidateVersion: run.candidateVersion ?? null,
      bundleDigest: run.bundleDigest ?? null,
      modelDeploymentId: state.experiment.targetModel?.modelDeploymentId ?? null,
      corpusRev: suite?.suite?.corpusRev ?? null,
      runtimeProfileDigest: state.experiment.runtimeProfileDigest ?? null,
      evaluatorVersion: state.experiment.evaluatorVersion ?? state.experiment.evaluatorVersionId ?? null,
      comparisonScopeKey: 'scope-key-1',
      totalCount,
      executedCount: results.filter((row) => row && row.verdict !== 'NOT_RUN').length,
      decidableCount,
      passRate: decidableCount > 0 ? counts.PASSED / decidableCount : null,
      coverageRate: totalCount > 0 ? decidableCount / totalCount : null,
      outcomeCounts: counts,
      caseResults: results,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt ?? null,
    };
  }

  async function handler(req, res) {
    const rawBody = await readRequestBody(req);
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const contentType = req.headers['content-type'] || '';
    let parsedBody = null;
    let multipart = null;
    if (contentType.includes('application/json') && rawBody.length > 0) {
      try { parsedBody = JSON.parse(rawBody.toString('utf8')); } catch { parsedBody = null; }
    } else if (contentType.includes('multipart/form-data')) {
      multipart = parseMultipart(contentType, rawBody);
    }
    state.requests.push({
      method: req.method,
      pathname,
      headers: { ...req.headers },
      body: parsedBody,
      multipart,
      rawBody,
    });

    for (const rule of state.failRules) {
      if ((!rule.method || rule.method === req.method) && (!rule.pathIncludes || pathname.includes(rule.pathIncludes)) && (rule.remaining ?? 1) > 0) {
        rule.remaining = (rule.remaining ?? 1) - 1;
        sendJson(res, rule.status ?? 503, rule.body ?? { code: 'PLATFORM_TEST_FAILURE', detail: 'injected failure' });
        return;
      }
    }

    if (req.headers.authorization !== `Bearer ${state.token}`) {
      sendJson(res, 401, { code: 'UNAUTHENTICATED', detail: 'missing or invalid bearer token' });
      return;
    }

    const expMatch = /^\/internal\/v1\/rsi\/experiments\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && expMatch) {
      if (decodeURIComponent(expMatch[1]) !== state.experiment.experimentId) {
        sendJson(res, 403, { code: 'FORBIDDEN', detail: 'experiment mismatch' });
        return;
      }
      const response = structuredClone(state.experiment);
      if (Array.isArray(state.experimentStatusSequence) && state.experimentStatusSequence.length > 0) {
        response.executionStatus = state.experimentStatusSequence[Math.min(state.experimentPollCount, state.experimentStatusSequence.length - 1)];
      }
      state.experimentPollCount += 1;
      sendJson(res, 200, response);
      return;
    }

    if (req.method === 'POST' && pathname === '/internal/v1/rsi/bundles') {
      const digestValue = state.bundleDigestForUpload;
      if (state.uploadResponse) {
        sendJson(res, 201, state.uploadResponse);
        return;
      }
      if (typeof digestValue !== 'string' || digestValue.length === 0) {
        sendJson(res, 500, { code: 'MOCK_BUNDLE_DIGEST_NOT_CONFIGURED', detail: 'test server missing bundleDigestForUpload' });
        return;
      }
      state.uploads.push({ fields: multipart?.fields ?? {}, files: multipart?.files ?? [] });
      sendJson(res, 201, {
        bundleDigest: digestValue,
        objectKey: `rsi/bundles/${digestValue}.zip`,
        sizeBytes: rawBody.length,
        fileCount: state.experiment.suites ? 8 : 0,
      });
      return;
    }

    const roundsMatch = /^\/internal\/v1\/rsi\/experiments\/([^/]+)\/rounds$/.exec(pathname);
    if (req.method === 'POST' && roundsMatch) {
      if (decodeURIComponent(roundsMatch[1]) !== state.experiment.experimentId) {
        sendJson(res, 403, { code: 'FORBIDDEN', detail: 'experiment mismatch' });
        return;
      }
      const body = parsedBody ?? {};
      const key = String(body.roundNo);
      const existing = state.rounds.get(key);
      if (existing && existing.candidateVersion !== body.candidateVersion) {
        sendJson(res, 409, {
          code: 'ROUND_CANDIDATE_CONFLICT',
          detail: `round ${body.roundNo} is already assigned to ${existing.candidateVersion}`,
          candidateVersion: existing.candidateVersion,
          candidate_version: existing.candidateVersion,
          roundNo: body.roundNo,
        });
        return;
      }
      const row = existing
        ? { ...existing, ...body, candidateVersion: body.candidateVersion }
        : { ...body };
      state.rounds.set(key, row);
      sendJson(res, existing ? 200 : 201, row);
      return;
    }

    if (req.method === 'POST' && pathname === '/internal/v1/rsi/runs') {
      const body = parsedBody ?? {};
      const existingId = body.idempotencyKey ? state.runsByIdem.get(body.idempotencyKey) : undefined;
      if (existingId) {
        const existing = state.runs.get(existingId);
        if (JSON.stringify(existing.payload) === JSON.stringify(body)) {
          sendJson(res, 200, {
            runId: existing.runId,
            id: existing.runId,
            status: 'QUEUED',
            runPurpose: existing.runPurpose,
            rsiRoundNo: existing.rsiRoundNo,
          });
        } else {
          sendJson(res, 409, { code: 'IDEMPOTENCY_CONFLICT', detail: 'idempotency key reused with different payload' });
        }
        return;
      }
      const suiteInfo = suiteFor(body.benchmarkSuiteId);
      if (!suiteInfo) {
        sendJson(res, 422, { code: 'RSI_SUITE_MISMATCH', detail: 'suite is not part of this experiment' });
        return;
      }
      if (suiteInfo.purpose === 'RSI_TEST' && body.rsiRoundNo !== 0) {
        sendJson(res, 422, { code: 'INVALID_RSI_ROUND', detail: 'RSI_TEST rsiRoundNo must be 0' });
        return;
      }
      if (suiteInfo.purpose === 'RSI_TRAIN' && !(Number.isInteger(body.rsiRoundNo) && body.rsiRoundNo >= 1 && body.rsiRoundNo <= (state.experiment.budget?.maxRounds ?? 0))) {
        sendJson(res, 422, { code: 'INVALID_RSI_ROUND', detail: 'RSI_TRAIN rsiRoundNo out of range' });
        return;
      }
      if (body.candidateVersion) {
        if (body.agentReleaseId) {
          sendJson(res, 422, { code: 'RSI_SUBJECT_MISMATCH', detail: 'candidateVersion and agentReleaseId are mutually exclusive' });
          return;
        }
        const round = [...state.rounds.values()].find((row) => row.candidateVersion === body.candidateVersion);
        if (!round) {
          sendJson(res, 422, { code: 'RSI_CANDIDATE_UNREGISTERED', detail: 'candidate has no registered rsi_rounds row' });
          return;
        }
        if (round.bundleDigest && body.bundleDigest !== round.bundleDigest) {
          sendJson(res, 422, { code: 'BUNDLE_DIGEST_MISMATCH', detail: 'bundleDigest differs from registered round' });
          return;
        }
        if (!/^[a-f0-9]{64}$/.test(body.bundleDigest || '')) {
          sendJson(res, 422, { code: 'BUNDLE_DIGEST_MISMATCH', detail: 'candidate bundleDigest must be 64 lowercase hex' });
          return;
        }
      } else if (body.agentReleaseId) {
        if (body.agentReleaseId !== state.experiment.baseReleaseId) {
          sendJson(res, 422, { code: 'RSI_SUBJECT_MISMATCH', detail: 'agentReleaseId must equal baseReleaseId' });
          return;
        }
      } else {
        sendJson(res, 422, { code: 'RSI_SUBJECT_MISMATCH', detail: 'subject is missing' });
        return;
      }

      const runId = 'run-' + state.nextRunSeq;
      state.nextRunSeq += 1;
      const run = {
        runId,
        runPurpose: suiteInfo.purpose,
        rsiRoundNo: body.rsiRoundNo,
        benchmarkSuiteId: body.benchmarkSuiteId,
        agentReleaseId: body.agentReleaseId ?? null,
        candidateVersion: body.candidateVersion ?? null,
        bundleDigest: body.bundleDigest ?? null,
        idempotencyKey: body.idempotencyKey ?? null,
        payload: structuredClone(body),
        pollCount: 0,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        caseResults: [],
      };
      run.caseResults = resolveCaseResults(run);
      state.runs.set(runId, run);
      if (body.idempotencyKey) state.runsByIdem.set(body.idempotencyKey, runId);
      sendJson(res, 202, {
        runId,
        id: runId,
        status: 'QUEUED',
        runPurpose: run.runPurpose,
        rsiRoundNo: run.rsiRoundNo,
      });
      return;
    }

    const runMatch = /^\/internal\/v1\/rsi\/runs\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const run = state.runs.get(runId);
      if (!run) {
        sendJson(res, 404, { code: 'RSI_RUN_NOT_FOUND', detail: 'run not found' });
        return;
      }
      sendJson(res, 200, buildRunDetail(run));
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', detail: `unhandled ${req.method} ${pathname}` });
  }

  const server = http.createServer((req, res) => {
    handler(req, res).catch((error) => {
      if (!res.headersSent) sendJson(res, 500, { code: 'MOCK_SERVER_ERROR', detail: String(error?.message ?? error) });
      else res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  state.baseUrl = 'http://127.0.0.1:' + address.port;
  state.close = async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return state;
}

export function requestsOf(platform, method, pathnameOrSuffix) {
  return platform.requests.filter((request) => request.method === method
    && (pathnameOrSuffix === undefined || request.pathname === pathnameOrSuffix || request.pathname.endsWith(pathnameOrSuffix)));
}
