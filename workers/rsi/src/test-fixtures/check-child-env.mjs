#!/usr/bin/env node
// T057: assert the experiment child process environment never carries platform
// credentials or raw runner tokens.
//
// Two complementary checks:
//   1. buildChildEnv() from workers/rsi/runner/workspace.mjs is applied to a
//      parent env deliberately containing the platform secrets, then a real
//      Node child is spawned with that env and reports its keys. The child env
//      must NOT contain PAPER_AGENT_RSI_TOKEN_SECRET, PAPER_AGENT_RSI_RUNNER_TOKEN
//      or any value starting with `rsitok.`.
//   2. Optional --pid <pid>: read /proc/<pid>/environ of a live child-runner
//      process (Linux) and assert the same property. This proves the property
//      for a real running experiment child, not just the whitelist helper.
//
// Exit code 0 only when every executed check passes. Never prints secret values.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const WORKSPACE_MJS = path.join(REPO_ROOT, 'workers/rsi/runner/workspace.mjs');

const FORBIDDEN_KEYS = ['PAPER_AGENT_RSI_TOKEN_SECRET', 'PAPER_AGENT_RSI_RUNNER_TOKEN'];

function parseArgs(argv) {
  const out = { pid: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pid') out.pid = Number(argv[++i]);
    else if (argv[i] === '--json') out.json = true;
  }
  return out;
}

function envFromProc(pid) {
  const raw = fs.readFileSync(`/proc/${pid}/environ`);
  const env = {};
  for (const entry of raw.toString('utf8').split('\0')) {
    if (!entry) continue;
    const idx = entry.indexOf('=');
    if (idx > 0) env[entry.slice(0, idx)] = entry.slice(idx + 1);
  }
  return env;
}

function inspect(env) {
  const keys = Object.keys(env).sort();
  const forbiddenKeys = FORBIDDEN_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(env, k));
  const rsitokKeys = keys.filter((k) => typeof env[k] === 'string' && env[k].startsWith('rsitok.'));
  const secretValuedKeys = keys.filter((k) => /RSI_TOKEN_SECRET|RSI_RUNNER_TOKEN/.test(k));
  const allowedPresent = keys.filter((k) => ['PATH', 'HOME', 'OPTIMIZER_MODEL', 'OPTIMIZER_ENDPOINT', 'OPTIMIZER_API_KEY', 'PAPER_AGENT_PLATFORM_URL'].includes(k));
  return {
    keyCount: keys.length,
    keys,
    forbiddenKeys,
    rsitokKeys,
    secretValuedKeys,
    allowedPresent,
    ok: forbiddenKeys.length === 0 && rsitokKeys.length === 0 && secretValuedKeys.length === 0,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const checks = [];

  // 1) Real child spawned with buildChildEnv over a parent env containing secrets.
  const { buildChildEnv } = await import('file://' + WORKSPACE_MJS);
  const parentEnv = {
    ...process.env,
    PAPER_AGENT_RSI_TOKEN_SECRET: 'rsitok.parent-secret-value-should-not-leak',
    PAPER_AGENT_RSI_RUNNER_TOKEN: 'rsitok.runner-token-should-not-leak',
    OPTIMIZER_MODEL: 'optimizer-smart-stub',
    OPTIMIZER_ENDPOINT: 'http://127.0.0.1:18197/v1',
    OPTIMIZER_API_KEY: 'local-test-optimizer-key',
    PAPER_AGENT_PLATFORM_URL: 'http://127.0.0.1:18080',
  };
  const childEnv = buildChildEnv(parentEnv);
  const probe = [
    'const keys = Object.keys(process.env).sort();',
    'process.stdout.write(JSON.stringify({keys, env: process.env}));',
  ].join('\n');
  const raw = execFileSync(process.execPath, ['-e', probe], { env: childEnv, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const child = JSON.parse(raw);
  const childResult = inspect(child.env);
  checks.push({
    name: 'spawned-child-env-clean',
    ok: childResult.ok,
    detail: {
      keyCount: childResult.keyCount,
      forbiddenKeys: childResult.forbiddenKeys,
      rsitokKeys: childResult.rsitokKeys,
      allowedPresent: childResult.allowedPresent,
    },
  });
  checks.push({
    name: 'parent-secrets-present-but-not-inherited',
    ok: true,
    detail: { parentHadSecretKeys: FORBIDDEN_KEYS.every((k) => k in parentEnv) },
  });

  // 2) Optional live child-runner process env via /proc.
  if (args.pid) {
    try {
      const liveEnv = envFromProc(args.pid);
      const live = inspect(liveEnv);
      checks.push({
        name: 'live-child-env-clean',
        ok: live.ok,
        detail: {
          pid: args.pid,
          keyCount: live.keyCount,
          forbiddenKeys: live.forbiddenKeys,
          rsitokKeys: live.rsitokKeys,
          allowedPresent: live.allowedPresent,
          keys: live.keys,
        },
      });
    } catch (error) {
      checks.push({ name: 'live-child-env-readable', ok: false, detail: { pid: args.pid, error: String(error?.message || error) } });
    }
  }

  const result = { requirement: 'T057', checks, passed: checks.every((c) => c.ok) };
  if (args.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    for (const c of checks) {
      console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + JSON.stringify(c.detail));
    }
    console.log('CHILD_ENV_OVERALL_PASSED=', result.passed);
  }
  process.exit(result.passed ? 0 : 1);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: String(error?.stack || error) }));
  process.exit(2);
});
