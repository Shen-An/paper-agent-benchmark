// R06 rsi-runner supervisor: queue polling, single-active claims, forked child isolation, no-resume restart.
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signRsitok, sanitizeErrorText } from './rsitok.mjs';
import { createPlatformClient } from './platform-client.mjs';
import { prepareExperimentWorkspace, buildChildEnv } from './workspace.mjs';
import { handleChildFailure } from './rescue.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function buildOptimizerResourceLabel(env = process.env) {
  const model = String(env.OPTIMIZER_MODEL || 'local-optimizer-stub').slice(0, 64);
  let host = 'local';
  try { host = new URL(env.OPTIMIZER_ENDPOINT || '').host || 'local'; } catch { /* ignore */ }
  return ('optimizer=' + model + '@' + host + ';arsiconf=791be8e7fb9c').slice(0, 256);
}

function defaultSpawnChild(childScript, childEnv) {
  return fork(childScript, [], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    execArgv: [],
  });
}

export function createSupervisor(options = {}, deps = {}) {
  const platformBaseUrl = String(options.platformBaseUrl || process.env.PAPER_AGENT_PLATFORM_URL || 'http://platform-app:8080').replace(/\/+$/, '');
  const tokenSecret = String(options.tokenSecret || process.env.PAPER_AGENT_RSI_TOKEN_SECRET || '');
  if (!tokenSecret) throw new Error('PAPER_AGENT_RSI_TOKEN_SECRET is required');
  const workRoot = path.resolve(options.workRoot || process.env.RSI_WORK_ROOT || path.join(HERE, '../.work'));
  const pollIntervalMs = Number(options.pollIntervalMs || process.env.RSI_RUNNER_POLL_INTERVAL_MS || 5000);
  const concurrency = Math.max(1, Number(options.concurrency || process.env.RSI_RUNNER_CONCURRENCY || 1));
  const seedBaselineDir = options.seedBaselineDir || process.env.RSI_BASELINE_SEED_DIR;
  const childScriptPath = options.childScriptPath || path.join(HERE, 'child-runner.mjs');
  const stateFile = options.stateFile || path.join(workRoot, '.supervisor-state.json');
  const sleepImpl = deps.sleepImpl || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const spawnChildImpl = deps.spawnChildImpl || ((childEnv) => defaultSpawnChild(childScriptPath, childEnv));
  const prepareWorkspaceImpl = deps.prepareWorkspaceImpl || prepareExperimentWorkspace;
  const signRsitokImpl = deps.signRsitokImpl || signRsitok;
  const logger = deps.logger || ((level, message, detail) => {
    console.log(JSON.stringify({ ts: new Date().toISOString(), level, message, detail }));
  });

  fs.mkdirSync(workRoot, { recursive: true });

  const tokenFor = (experimentId) => signRsitokImpl({ experimentId, role: 'RSI_RUNNER', secret: tokenSecret, ttlSeconds: 7200 }).token;
  const daemonToken = () => signRsitokImpl({ experimentId: 'rsi-runner-daemon', role: 'RSI_RUNNER', secret: tokenSecret, ttlSeconds: 3600 }).token;
  const client = deps.client || createPlatformClient({ platformBaseUrl, tokenProvider: () => daemonToken() });

  const active = new Map(); // experimentId -> { child, startedAt, token, finished }
  let running = false;
  let loopPromise = null;

  function writeState() {
    const payload = { activeExperimentIds: [...active.keys()], updatedAt: new Date().toISOString() };
    fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2), 'utf8');
  }

  function readState() {
    if (!fs.existsSync(stateFile)) return { activeExperimentIds: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return { activeExperimentIds: Array.isArray(parsed.activeExperimentIds) ? parsed.activeExperimentIds : [] };
    } catch {
      return { activeExperimentIds: [] };
    }
  }

  async function cancelRestartOrphans() {
    const state = readState();
    for (const id of state.activeExperimentIds) {
      if (active.has(id)) continue;
      const expClient = createPlatformClient({ platformBaseUrl, tokenProvider: () => tokenFor(id) });
      try {
        await expClient.transitionStatus(id, { targetStatus: 'CANCELLING', reason: 'RSI_RUNNER_RESTART_NO_RESUME' });
        await expClient.transitionStatus(id, { targetStatus: 'CANCELLED', reason: 'RSI_RUNNER_RESTART_NO_RESUME' });
        logger('info', 'rsi-runner restart cancelled orphan experiment', { experimentId: id });
      } catch (err) {
        logger('warn', 'rsi-runner restart cancel failed', { experimentId: id, error: sanitizeErrorText(err?.message || err) });
      }
    }
    writeState();
  }

  function attachChild(experimentId, child, token) {
    const entry = { child, token, startedAt: Date.now(), finished: false };
    active.set(experimentId, entry);
    writeState();

    let gotDone = false;
    if (child && typeof child.on === 'function') {
      child.on('message', (msg) => {
        if (!msg) return;
        if (msg.type === 'done') {
          gotDone = true;
          active.delete(experimentId);
          writeState();
          logger(msg.ok ? 'info' : 'warn', 'rsi-runner child done', {
            experimentId, ok: msg.ok, outcome: msg.outcome, error: msg.error ? sanitizeErrorText(msg.error) : undefined,
          });
        }
      });
      child.on('exit', async (code) => {
        active.delete(experimentId);
        writeState();
        if (!gotDone && code !== 0) {
          const expClient = createPlatformClient({ platformBaseUrl, tokenProvider: () => tokenFor(experimentId) });
          const recovery = await handleChildFailure({ client: expClient, experimentId, error: 'CHILD_EXIT_' + code });
          logger('warn', 'rsi-runner child crashed; converged platform state', { experimentId, code, recovery });
        }
      });
      child.on('error', (err) => {
        logger('warn', 'rsi-runner child error', { experimentId, error: sanitizeErrorText(err?.message || err) });
      });
    }
    return entry;
  }

  async function launchExperiment(expId) {
    const expClient = createPlatformClient({ platformBaseUrl, tokenProvider: () => tokenFor(expId) });
    const exp = await expClient.getExperiment(expId);
    const ws = await prepareWorkspaceImpl({
      workRoot, exp: { ...exp, platformBaseUrl }, seedBaselineDir,
    });
    const token = tokenFor(expId);
    const childEnv = buildChildEnv(process.env);
    const child = await spawnChildImpl(childEnv);
    attachChild(expId, child, token);

    if (child && typeof child.send === 'function') {
      child.send({
        type: 'start', experimentId: expId, platformBaseUrl,
        workDir: ws.expDir, recipePath: ws.recipePath, policyYamlPath: ws.policyYamlPath,
        runnerToken: token,
      });
    }
    logger('info', 'rsi-runner launched experiment', { experimentId: expId, expDir: ws.expDir });
  }

  async function tick() {
    if (active.size < concurrency) {
      const q = await client.queue();
      const items = Array.isArray(q.items) ? q.items : [];
      items.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
      for (const item of items) {
        if (active.size >= concurrency) break;
        const id = item.id;
        if (!id || active.has(id)) continue;
        try {
          const expClient = createPlatformClient({ platformBaseUrl, tokenProvider: () => tokenFor(id) });
          const res = await expClient.transitionStatus(id, {
            targetStatus: 'RUNNING',
            reason: 'Runner claimed experiment',
            optimizerResource: buildOptimizerResourceLabel(process.env),
          });
          if (res && res.executionStatus === 'RUNNING') {
            await launchExperiment(id);
          }
        } catch (err) {
          const code = err?.code || '';
          if (code !== 'RSI_EXPERIMENT_SLOT_BUSY' && code !== 'INVALID_RSI_TRANSITION') {
            logger('warn', 'rsi-runner claim failed', { experimentId: id, code, error: sanitizeErrorText(err?.message || err) });
          }
        }
      }
    }
  }

  return {
    active,
    tick,
    async start() {
      if (running) return;
      running = true;
      await cancelRestartOrphans();
      loopPromise = (async () => {
        while (running) {
          try { await tick(); } catch (err) {
            logger('warn', 'rsi-runner tick error', { error: sanitizeErrorText(err?.message || err) });
          }
          await sleepImpl(pollIntervalMs);
        }
      })();
      logger('info', 'rsi-runner started', { platformBaseUrl, concurrency, pollIntervalMs });
    },
    async stop() {
      running = false;
      for (const [, entry] of active) {
        if (entry.child && typeof entry.child.kill === 'function') {
          try { entry.child.kill('SIGTERM'); } catch { /* ignore */ }
        }
      }
      if (loopPromise) await loopPromise;
      logger('info', 'rsi-runner stopped');
    },
    cancelRestartOrphans,
  };
}
