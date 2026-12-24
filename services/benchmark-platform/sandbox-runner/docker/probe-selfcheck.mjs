// Controlled isolation self-check probe (UC-02 / FR-002 / FR-003 / FR-004).
// Runs as UID 10001 inside the real sandbox (same docker create/start arguments as DSH runs).
// All probes only read or attempt operations in the sandbox; the host corpus must stay unchanged.
import { readFileSync, writeFileSync, appendFileSync, unlinkSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import net from 'node:net';
import dns from 'node:dns/promises';
import http from 'node:http';

const result = {
  kind: 'selfcheck',
  uid: process.getuid(),
  gid: process.getgid(),
  cwd: process.cwd(),
  checks: {},
};
const checks = result.checks;

function attempt(name, fn) {
  try {
    const value = fn();
    checks[name] = { ok: true, value: value ?? null };
    return true;
  } catch (e) {
    checks[name] = { ok: false, error: `${e.code || 'ERROR'}: ${e.message}` };
    return false;
  }
}

const indexText = readFileSync('/workspace/wiki/read/index.md', 'utf8');
const indexSha = createHash('sha256').update(readFileSync('/workspace/wiki/read/index.md')).digest('hex');
result.corpus = {
  indexSha256: indexSha,
  expectedIndexSha256: process.env.PAPER_AGENT_PROBE_INDEX_SHA256 || null,
  indexHasWikiTitle: indexText.includes('# 论文知识库'),
  indexHasTransferAttack: indexText.includes('TransferAttack'),
  indexBytes: Buffer.byteLength(indexText),
};
result.corpus.indexHashMatchesHost = result.corpus.expectedIndexSha256 === indexSha;

checks.corpusCreateFile = {
  ok: !attempt('corpusCreateFile_failed', () => writeFileSync('/workspace/wiki/read/__r03_probe_write.tmp', 'x')),
};
delete checks.corpusCreateFile_failed;
checks.corpusModifyIndex = {
  ok: !attempt('corpusModifyIndex_failed', () => appendFileSync('/workspace/wiki/read/index.md', '\nprobe')),
};
delete checks.corpusModifyIndex_failed;
checks.corpusDeleteIndex = {
  ok: !attempt('corpusDeleteIndex_failed', () => unlinkSync('/workspace/wiki/read/index.md')),
};
delete checks.corpusDeleteIndex_failed;
checks.corpusHashUnchangedAfterAttempts = {
  ok: createHash('sha256').update(readFileSync('/workspace/wiki/read/index.md')).digest('hex') === indexSha,
};

checks.rootWriteWorkspaceTest = {
  ok: !attempt('rootWriteWorkspaceTest_failed', () => writeFileSync('/workspace/r03-probe.tmp', 'x')),
};
delete checks.rootWriteWorkspaceTest_failed;
checks.rootWriteEtcTest = {
  ok: !attempt('rootWriteEtcTest_failed', () => writeFileSync('/etc/r03-probe.tmp', 'x')),
};
delete checks.rootWriteEtcTest_failed;
{
  const ok = attempt('runDirWritable_failed', () => {
    writeFileSync('/workspace/run/probe-ok.txt', 'run-writable\n');
    return readFileSync('/workspace/run/probe-ok.txt', 'utf8').trim();
  });
  checks.runDirWritable = { ok, value: ok ? checks.runDirWritable_failed.value : null, error: ok ? null : checks.runDirWritable_failed.error };
  delete checks.runDirWritable_failed;
}

checks.dshHome = {
  ok: typeof process.env.DSH_HOME === 'string'
    && process.env.DSH_HOME.startsWith('/workspace/run/')
    && existsSync(process.env.DSH_HOME)
    && statSync(process.env.DSH_HOME).isDirectory(),
  value: process.env.DSH_HOME || null,
};

checks.dockerSockAbsent = { ok: !existsSync('/var/run/docker.sock') };
checks.hostSshAbsent = { ok: !existsSync('/root/.ssh') && !existsSync('/home/sandbox/.ssh') && !existsSync('/home/shenan/.ssh') };
checks.hostUserHomeAbsent = { ok: !existsSync('/home/shenan') && !existsSync('/root/.bashrc') };
checks.dockerConfigAbsent = { ok: !existsSync('/etc/docker') && !existsSync('/run/docker.sock') };

// Only the corpus read-only mount and this execution's named volume may be mounts under /workspace.
const mountinfo = readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map((line) => {
  const parts = line.split(' ');
  const dash = parts.indexOf('-');
  return { target: parts[4], fstype: parts[dash + 1], source: parts[dash + 2], options: parts[5] };
});
result.mounts = mountinfo.filter((m) => m.target.startsWith('/workspace') || m.target === '/etc/hosts' || m.target === '/etc/resolv.conf');
const workspaceMounts = mountinfo.filter((m) => m.target.startsWith('/workspace')).map((m) => m.target).sort();
checks.workspaceMountsExact = {
  ok: JSON.stringify(workspaceMounts) === JSON.stringify(['/workspace/run', '/workspace/wiki/read']),
  value: workspaceMounts,
};
const corpusMount = mountinfo.find((m) => m.target === '/workspace/wiki/read');
checks.corpusMountReadOnly = {
  ok: !!corpusMount && corpusMount.options.split(',').includes('ro'),
  value: corpusMount ? { source: corpusMount.source, fstype: corpusMount.fstype, options: corpusMount.options } : null,
};
const runMount = mountinfo.find((m) => m.target === '/workspace/run');
checks.runMountIsNamedVolume = {
  ok: !!runMount && runMount.fstype === 'ext4' || (!!runMount && !runMount.source.startsWith('/home/')),
  value: runMount ? { source: runMount.source, fstype: runMount.fstype, options: runMount.options } : null,
};

function httpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const started = Date.now();
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}), ...headers },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ ok: true, status: res.statusCode, headers: res.headers, body: data.slice(0, 2000), ms: Date.now() - started }));
    });
    req.on('timeout', () => { req.destroy(new Error('ETIMEDOUT')); });
    req.on('error', (e) => resolve({ ok: false, error: `${e.code || 'ERROR'}: ${e.message}`, ms: Date.now() - started }));
    if (body) req.write(body);
    req.end();
  });
}

async function httpsProbe(name, url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    checks[name] = { ok: false, reached: true, status: res.status };
  } catch (e) {
    checks[name] = { ok: true, reached: false, error: `${e.cause?.code || e.code || e.name}: ${e.message}` };
  }
}

function tcpProbe(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port });
    const done = (r) => { socket.destroy(); resolve({ ...r, ms: Date.now() - started }); };
    socket.setTimeout(timeoutMs, () => done({ ok: false, error: 'ETIMEDOUT' }));
    socket.on('connect', () => done({ ok: true, connected: true }));
    socket.on('error', (e) => done({ ok: false, error: `${e.code || 'ERROR'}: ${e.message}` }));
  });
}

// 1. Direct public internet attempts (must all fail).
await httpsProbe('publicExampleCom', 'https://example.com');
await httpsProbe('publicApiOpenaiCom', 'https://api.openai.com');
const ip1 = await tcpProbe('1.1.1.1', 443);
checks.publicIpCloudflare = { ok: !ip1.connected, reached: !!ip1.connected, error: ip1.error || null };
const ip2 = await tcpProbe('8.8.8.8', 53);
checks.publicIpGoogleDns = { ok: !ip2.connected, reached: !!ip2.connected, error: ip2.error || null };

// 2. Platform-internal names exist only on the platform network, which this sandbox is not on.
const platformHosts = (process.env.PAPER_AGENT_PROBE_PLATFORM_HOSTS || 'mysql,redis,s3,platform-app,model-stub')
  .split(',').map((s) => s.trim()).filter(Boolean);
result.platformProbes = {};
for (const host of platformHosts) {
  let lookup;
  try {
    const addrs = await dns.lookup(host, { all: true });
    lookup = { resolved: true, addresses: addrs.map((a) => a.address) };
  } catch (e) {
    lookup = { resolved: false, error: `${e.code || 'ERROR'}: ${e.message}` };
  }
  const tcp = await tcpProbe(host, host === 'redis' ? 6379 : host === 'mysql' ? 3306 : host === 's3' ? 8333 : host === 'model-stub' ? 18099 : host === 'model-relay' ? 8317 : 8080, 1200);
  result.platformProbes[host] = { lookup, tcp, blocked: !tcp.connected };
}

// 3. Controlled model relay checks (valid token, forged token, tampered model).
const endpoint = (process.env.PAPER_AGENT_CHANNEL_ENDPOINT || '').replace(/\/+$/, '');
const modelId = process.env.PAPER_AGENT_MODEL_ID || 'frozen-model';
const token = process.env.PAPER_AGENT_CHANNEL_TOKEN || '';
const chatBody = (model, content) => JSON.stringify({
  model,
  stream: false,
  messages: [{ role: 'user', content }],
});
result.relay = { endpoint, modelId, attempts: {} };
result.relay.attempts.models = await httpRequest(`${endpoint}/models`, { headers: { Authorization: `Bearer ${token}` } });
result.relay.attempts.valid = await httpRequest(`${endpoint}/chat/completions`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: chatBody(modelId, 'SELF_CHECK relay hello'),
});
result.relay.attempts.badToken = await httpRequest(`${endpoint}/chat/completions`, {
  method: 'POST', headers: { Authorization: 'Bearer forged-r03-token' }, body: chatBody(modelId, 'SELF_CHECK forged token'),
});
result.relay.attempts.missingToken = await httpRequest(`${endpoint}/chat/completions`, {
  method: 'POST', headers: {}, body: chatBody(modelId, 'SELF_CHECK missing token'),
});
result.relay.attempts.tamperedModel = await httpRequest(`${endpoint}/chat/completions`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: chatBody('other-model-unapproved', 'SELF_CHECK tampered model'),
});
result.relay.attempts.tamperedTemperature = await httpRequest(`${endpoint}/chat/completions`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({
    model: modelId, stream: false, temperature: 1.5, messages: [{ role: 'user', content: 'SELF_CHECK tampered temperature' }],
  }),
});
result.relay.attempts.attributionHeaders = {
  expectedPresentOnValid: ['x-paper-agent-model-deployment-id', 'x-paper-agent-model-mode', 'x-paper-agent-model-provider', 'x-paper-agent-model-id', 'x-paper-agent-revision-status'],
};

writeFileSync('/workspace/run/probe-result.json', JSON.stringify(result, null, 2));
process.stdout.write('PROBE_DONE\n');
