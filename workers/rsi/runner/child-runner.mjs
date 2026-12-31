// Per-experiment child process: runs ARSI Runtime with token held only in memory.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '../.upstream/arsi-source/dist/src/index.js';
import { registerPaperEvaluators, clearExperimentRunnerToken } from '../extension/index.mjs';
import { registerPaperOperations } from '../operations/index.mjs';
import { createPlatformClient } from './platform-client.mjs';
import { sanitizeErrorText } from './rsitok.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function runExperimentInChild(options, deps = {}) {
  const {
    experimentId, platformBaseUrl, workDir, recipePath, policyYamlPath,
    runnerToken, signal, arsiExpId,
  } = options;
  const registerEvaluators = deps.registerEvaluators || registerPaperEvaluators;
  const registerOperations = deps.registerOperations || registerPaperOperations;
  const createRuntimeImpl = deps.createRuntime || createRuntime;
  const setToken = deps.setToken || ((id, tok) => {
    // token-store is injected through the extension entrypoint
    return import('../extension/token-store.mjs').then((m) => m.setExperimentRunnerToken(id, tok));
  });
  const clearToken = deps.clearToken || ((id) => {
    return import('../extension/token-store.mjs').then((m) => m.clearExperimentRunnerToken(id));
  });

  if (runnerToken) await setToken(experimentId, runnerToken);
  const client = deps.platformClient || createPlatformClient({
    platformBaseUrl,
    tokenProvider: () => runnerToken,
  });

  let runtime = null;
  try {
    runtime = await createRuntimeImpl({
      rootDirectory: workDir,
      directory: path.join(workDir, '.rsi-runtime'),
      homeDirectory: false,
    });
    registerEvaluators(runtime);
    registerOperations(runtime);
    runtime.registry.registerPolicy('policy.paper-wikiskill', policyYamlPath);

    const id = arsiExpId || ('arsi-' + String(experimentId).replace(/[^A-Za-z0-9._-]/g, '-'));
    const result = await runtime.manager.run(recipePath, { id, signal, resume: false });
    const exp = await client.getExperiment(experimentId, signal);
    const executionStatus = exp?.executionStatus;
    if (['COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED'].includes(executionStatus)) {
      return { ok: true, outcome: 'completed', executionStatus, arsiExpId: id, result };
    }
    // If Policy ended without calling /finalize, finalize with stop reason based on observed state
    const fin = await client.finalize(experimentId, { stopReason: 'PROPOSER_ERROR_STOPPED' }, signal);
    return { ok: true, outcome: 'finalized-fallback', finalized: fin, arsiExpId: id, result };
  } catch (err) {
    const { handleChildFailure } = deps.rescueModule || await import('./rescue.mjs');
    const recovery = await handleChildFailure({ client, experimentId, error: err, signal });
    return { ok: false, outcome: recovery.outcome, error: sanitizeErrorText(err?.message || err), recovery };
  } finally {
    if (runtime && typeof runtime.dispose === 'function') {
      try { await runtime.dispose(); } catch { /* ignore */ }
    }
    await clearToken(experimentId);
  }
}

// IPC main entry (child_process.fork)
if (process.send) {
  let running = false;
  let activeToken = '';
  const controller = new AbortController();
  const handleSignal = (sig) => {
    controller.abort(new Error('RSI_RUNNER_' + sig));
  };
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.send({ type: 'ready' });
  process.on('message', async (msg) => {
    if (!msg) return;
    if (msg.type === 'cancel') {
      controller.abort(new Error('RSI_RUNNER_CANCELLED'));
      return;
    }
    if (msg.type === 'renew-token' && typeof msg.runnerToken === 'string' && msg.runnerToken.length > 0) {
      activeToken = msg.runnerToken;
      if (msg.experimentId) {
        import('../extension/token-store.mjs').then((m) => m.setExperimentRunnerToken(msg.experimentId, activeToken)).catch(() => {});
      }
      return;
    }
    if (running || msg.type !== 'start') return;
    running = true;
    activeToken = msg.runnerToken || '';
    try {
      const result = await runExperimentInChild({
        experimentId: msg.experimentId,
        platformBaseUrl: msg.platformBaseUrl,
        workDir: msg.workDir,
        recipePath: msg.recipePath,
        policyYamlPath: msg.policyYamlPath,
        runnerToken: activeToken,
        signal: controller.signal,
      });
      process.send({ type: 'done', ...result });
      setTimeout(() => process.exit(result.ok ? 0 : 1), 50);
    } catch (err) {
      process.send({ type: 'done', ok: false, outcome: 'CHILD_FATAL', error: sanitizeErrorText(err?.message || err) });
      setTimeout(() => process.exit(1), 50);
    }
  });
}
