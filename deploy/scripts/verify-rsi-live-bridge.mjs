// Live integration driver for R05 `evaluator.paper-benchmark` bridge against real platform & sandboxes.
// Run with Node 24.22.1: node verify-rsi-live-bridge.mjs /tmp/r05-bridge-live-input.json
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = '/home/shenan/github/paper-agent-benchmark';
const inputPath = process.argv[2];
const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

const extUrl = pathToFileURL(path.join(repoRoot, 'workers/rsi/extension/index.mjs')).href;
const upstreamUrl = pathToFileURL(path.join(repoRoot, 'workers/rsi/extension/upstream.mjs')).href;
const digestUrl = pathToFileURL(path.join(repoRoot, 'workers/rsi/.upstream/arsi-source/dist/src/shared/json.js')).href;
const measUrl = pathToFileURL(path.join(repoRoot, 'workers/rsi/.upstream/arsi-source/dist/src/contracts/models/measurement.js')).href;

const ext = await import(extUrl);
const upstream = await import(upstreamUrl);
const { digest } = await import(digestUrl);
const measMod = await import(measUrl);
const validate = (await import(pathToFileURL(path.join(repoRoot, 'workers/rsi/.upstream/arsi-source/dist/src/shared/schema.js')).href)).validate;
const evaluationFeedbackSchema = measMod.evaluationFeedbackSchema;

const report = { ok: false, checks: [] };

function record(name, ok, detail) {
  report.checks.push({ name, ok: Boolean(ok), detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + ' :: ' + JSON.stringify(detail).slice(0, 600));
}

async function platformGet(pathname, token) {
  const r = await fetch(input.platformBaseUrl + pathname, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {} };
}

function loadDirToFileTree(rootDir) {
  const out = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const rel = path.relative(rootDir, full).split(path.sep).join('/');
        out.push({ path: rel, mode: 0o644, base64: fs.readFileSync(full).toString('base64') });
      }
    }
  }
  walk(rootDir);
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { kind: 'file-tree', files: out };
}

function createContext({ experimentId, callId, initialTree, candidateTrees }) {
  const artifacts = new Map();
  const facts = new Map();
  const measurements = new Map();
  let chargeCalls = 0;
  const candidateRecords = new Map();
  artifacts.set('tree-base', initialTree);
  candidateRecords.set('base-candidate', { ref: 'base-candidate', artifactRef: 'tree-base', parentRef: null, experimentId });
  for (const [ref, tree] of candidateTrees.entries()) {
    const tRef = 'tree-' + ref;
    artifacts.set(tRef, tree);
    candidateRecords.set(ref, { ref, artifactRef: tRef, parentRef: 'base-candidate', experimentId });
  }

  return {
    experimentId,
    callId,
    signal: new AbortController().signal,
    artifacts: {
      async putJson(value) {
        const ref = 'art-' + digest(value);
        artifacts.set(ref, value);
        return ref;
      },
      async readJson(ref) {
        if (!artifacts.has(ref)) throw new Error('artifact not found ' + ref);
        return artifacts.get(ref);
      },
    },
    facts: {
      async read(kind, id) {
        const key = `${kind}:${id}`;
        if (!facts.has(key)) {
          const err = new Error('not found');
          err.code = 'ENOENT';
          throw err;
        }
        return facts.get(key);
      },
      async write(kind, id, value) {
        facts.set(`${kind}:${id}`, value);
      },
    },
    async readCandidate(ref) {
      const rec = candidateRecords.get(ref);
      if (!rec) throw new Error('candidate not found ' + ref);
      return rec;
    },
    async applicationMetadata() {
      return { initialCandidateRef: 'base-candidate' };
    },
    async charge(kind, amount) {
      chargeCalls += amount || 1;
      return { charged: true };
    },
    async recordMeasurement(m) {
      upstream.validateMeasurement(m);
      const ref = 'mref-' + digest(m);
      measurements.set(ref, m);
      return ref;
    },
    _internal: { artifacts, facts, measurements, getChargeCalls: () => chargeCalls },
  };
}

try {
  const token = process.env.RSI_LIVE_RUNNER_TOKEN;
  ext.setExperimentRunnerToken(input.experimentId, token);

  const expResp = await platformGet(`/internal/v1/rsi/experiments/${input.experimentId}`, token);
  const exp = expResp.body;
  const valTaskIds = exp.suites.val.benchmarkCaseIds;
  const trainTaskIds = exp.suites.train.benchmarkCaseIds;
  record('bridge-load-experiment-context', expResp.status === 200 && Array.isArray(valTaskIds) && valTaskIds.length > 0,
    { status: expResp.status, valCount: valTaskIds?.length, trainCount: trainTaskIds?.length });

  const baseTree = loadDirToFileTree(input.baseBundleDir);
  const promptFile = baseTree.files.find((f) => f.path === 'plugins/paper-instructions/prompts/paper-behavior.md');
  const basePromptText = Buffer.from(promptFile.base64, 'base64').toString('utf8');

  // Candidate: pure Prompt modification with directive marker
  const candTreeFiles = baseTree.files.map((f) => (f.path === 'plugins/paper-instructions/prompts/paper-behavior.md'
    ? { ...f, base64: Buffer.from(basePromptText + '\n\n规则 BEHAVIOR_DIRECTIVE_ALPHA_9：桥接驱动新增，引用表格前核对表号与实验条件。\n', 'utf8').toString('base64') }
    : { ...f }));
  const candTree = { kind: 'file-tree', files: candTreeFiles };

  // Guard-rejected candidate: modifies protected index.js
  const badTreeFiles = baseTree.files.map((f) => (f.path === 'plugins/paper-instructions/index.js'
    ? { ...f, base64: Buffer.from('export const bridgeTampered = true;\n', 'utf8').toString('base64') }
    : { ...f }));
  const badTree = { kind: 'file-tree', files: badTreeFiles };

  async function platformRunCount() {
    const r = await platformGet(`/internal/v1/rsi/experiments/${input.experimentId}/runs?limit=200`, token);
    if (r.status !== 200) throw new Error('list runs failed ' + r.status + ' ' + JSON.stringify(r.body));
    return r.body.items.length;
  }

  const def = ext.paperBenchmarkDefinition(ext.agentbenchContract);
  const plugin = await def.create({
    platformBaseUrl: input.platformBaseUrl,
    experimentId: input.experimentId,
    pollIntervalMs: 2000,
    runTimeoutMs: 600000,
  });

  // Shared context so facts cursor advances across calls like a real Policy loop
  const ctx = createContext({
    experimentId: input.experimentId,
    callId: 'bridge-baseline-val-' + Date.now(),
    initialTree: baseTree,
    candidateTrees: new Map([['cand-bridge-r1', candTree]]),
  });

  // Path A: RSI_VAL baselineVal (round-0 cursor) evaluates baseline H0 regardless of input candidateRef
  const outVal = await plugin.execute({ candidateRef: 'cand-bridge-r1', taskIds: valTaskIds }, ctx);
  const mVal = ctx._internal.measurements.get(outVal.measurementRef);
  const mValItems = (await ctx.artifacts.readJson(mVal.itemsRef)).items;
  const profileVal = await ctx.artifacts.readJson(mVal.profile.artifactRef);
  const cmpVal = await platformGet(`/internal/v1/rsi/runs/${profileVal.platformRunId}/comparison`, token);

  record('bridge-pathA-baselineVal-runs-H0-val-with-complete-decidable-coverage',
    mVal.status === 'succeeded' && mVal.coverage === 'complete'
      && mVal.metrics?.successRate?.status === 'available' && mVal.metrics.successRate.value?.value === 0
      && mValItems.length === valTaskIds.length
      && mValItems.every((it) => it.evaluation === null)
      && cmpVal.body.runPurpose === 'RSI_VAL' && cmpVal.body.passRate === 0 && cmpVal.body.bundleDigest === exp.baseBundleDigest,
    {
      measurementStatus: mVal.status, coverage: mVal.coverage, successRate: mVal.metrics?.successRate,
      platformRunId: profileVal.platformRunId, platformPassRate: cmpVal.body.passRate,
      bundleDigest: cmpVal.body.bundleDigest, baseBundleDigest: exp.baseBundleDigest,
    });

  const allValArtifactsText = Array.from(ctx._internal.artifacts.values()).map((v) => JSON.stringify(v)).join('\n');
  record('bridge-baselineVal-artifacts-zero-validation-answer-leak',
    !allValArtifactsText.includes('基线回答：尚未应用行为约束。') && !allValArtifactsText.includes('已按要求核对表号与实验条件。'),
    { artifactCount: ctx._internal.artifacts.size });

  // Path B: Candidate RSI_TRAIN evaluation with fresh callId (rsiRoundNo becomes 1, candidate subject)
  ctx.callId = 'bridge-candidate-train-' + Date.now();
  const outTr = await plugin.execute({ candidateRef: 'cand-bridge-r1', taskIds: trainTaskIds }, ctx);
  const mTr = ctx._internal.measurements.get(outTr.measurementRef);
  const mTrItems = (await ctx.artifacts.readJson(mTr.itemsRef)).items;
  const profileTr = await ctx.artifacts.readJson(mTr.profile.artifactRef);
  const cmpTr = await platformGet(`/internal/v1/rsi/runs/${profileTr.platformRunId}/comparison`, token);

  let feedbackValid = true;
  for (const it of mTrItems) {
    if (!it.evaluation || !it.evaluation.artifactRef) { feedbackValid = false; break; }
    const fb = await ctx.artifacts.readJson(it.evaluation.artifactRef);
    validate(evaluationFeedbackSchema, fb, 'itemFeedback');
  }

  record('bridge-pathB-candidate-train-uploads-registers-runs-and-scores-1',
    mTr.status === 'succeeded' && mTr.coverage === 'complete'
      && mTr.metrics?.successRate?.status === 'available' && mTr.metrics.successRate.value?.value === 1
      && mTrItems.length === trainTaskIds.length && feedbackValid
      && cmpTr.body.runPurpose === 'RSI_TRAIN' && cmpTr.body.passRate === 1
      && cmpTr.body.bundleDigest !== exp.baseBundleDigest
      && cmpTr.body.evalImageDigest === exp.baseEvalImageDigest,
    {
      measurementStatus: mTr.status, successRate: mTr.metrics?.successRate?.value,
      feedbackAllPresentAndSchemaValid: feedbackValid,
      platformRunId: profileTr.platformRunId, platformRunPurpose: cmpTr.body.runPurpose,
      platformPassRate: cmpTr.body.passRate, candidateBundleDigest: cmpTr.body.bundleDigest,
      evalImageDigestSame: cmpTr.body.evalImageDigest === exp.baseEvalImageDigest,
      chargeCalls: ctx._internal.getChargeCalls(),
    });

  // Path C: Guard-rejected candidate on RSI_TRAIN (modifies index.js): returns failed Measurement, zero new runs
  const countBeforeBad = await platformRunCount();
  const ctxBad = createContext({
    experimentId: input.experimentId,
    callId: 'bridge-guard-rej-' + Date.now(),
    initialTree: baseTree,
    candidateTrees: new Map([['cand-bridge-bad', badTree]]),
  });
  const outBad = await plugin.execute({ candidateRef: 'cand-bridge-bad', taskIds: trainTaskIds }, ctxBad);
  const mBad = ctxBad._internal.measurements.get(outBad.measurementRef);
  const countAfterBad = await platformRunCount();

  record('bridge-pathC-guard-rejected-candidate-failed-measurement-with-zero-platform-runs',
    Boolean(outBad.measurementRef) && mBad.status === 'failed' && mBad.coverage === 'none'
      && countBeforeBad === countAfterBad && ctxBad._internal.getChargeCalls() === 0,
    {
      measurementStatus: mBad.status, coverage: mBad.coverage,
      runsBefore: countBeforeBad, runsAfter: countAfterBad,
      chargeCalls: ctxBad._internal.getChargeCalls(),
    });

  report.ok = report.checks.every((c) => c.ok);
} catch (err) {
  report.error = String(err && err.stack ? err.stack : err);
  console.error('BRIDGE SCRIPT ERROR:', report.error);
} finally {
  ext.clearExperimentRunnerToken(input.experimentId);
}

fs.writeFileSync('/tmp/r05-bridge-live-report.json', JSON.stringify(report, null, 2), 'utf8');
process.exit(report.ok ? 0 : 1);
