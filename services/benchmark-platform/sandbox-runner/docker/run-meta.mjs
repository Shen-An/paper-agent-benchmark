// Writes /workspace/run/run-meta.json on behalf of the sandbox entrypoint.
// Usage: node /opt/paper-agent/run-meta.mjs <kind> <phase>
// Kind is "dsh" or "probe"; phase is "start" or "end".
import { readFileSync, writeFileSync, existsSync, readdirSync, lstatSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const [, , kind = 'dsh', phase = 'start'] = process.argv;
const metaPath = '/workspace/run/run-meta.json';
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : { kind };

if (phase === 'start') {
  meta.kind = kind;
  meta.dshVersionExpected = process.env.DSH_VERSION_EXPECTED || null;
  meta.dshHome = process.env.DSH_HOME || null;
  meta.dshHomeSubdir = process.env.PAPER_AGENT_DSH_HOME_SUBDIR || null;
  meta.location = information();
  meta.startedAt = new Date().toISOString();
  try {
    const pkg = JSON.parse(readFileSync('/opt/dsh/node_modules/@deepseek-ai/dsh/package.json', 'utf8'));
    meta.dshPackageVersion = pkg.version;
  } catch {
    meta.dshPackageVersion = null;
  }
  meta.overlayWritten = existsSync('/workspace/run/sandbox.patch.yml');
  try {
    meta.bundleDigestLocal = hashDirManifest('/opt/paper-agent-bundle');
  } catch {
    meta.bundleDigestLocal = null;
  }
} else {
  meta.endedAt = new Date().toISOString();
  meta.finished = true;
  try {
    meta.bundleDigestLocal = hashDirManifest('/opt/paper-agent-bundle');
  } catch {
    // keep the start-phase value
  }
}
try {
  meta.bundleAttribution = JSON.parse(readFileSync('/workspace/run/bundle-attribution.json', 'utf8'));
} catch {
  meta.bundleAttribution = null;
}
meta.uid = typeof process.getuid === 'function' ? process.getuid() : null;
meta.gid = typeof process.getgid === 'function' ? process.getgid() : null;
meta.nodeVersion = process.version;
meta.workspaceRunWritable = isWritable('/workspace/run');
writeFileSync(metaPath, JSON.stringify(meta, null, 2));

function isWritable(dir) {
  const probe = `${dir}/.probe-${process.pid}`;
  const tmp = `${dir}/.probe-unlink-${process.pid}`;
  let ok = false;
  try {
    writeFileSync(probe, 'x');
    writeFileSync(tmp, 'x');
    unlinkSync(tmp);
    ok = true;
  } catch {
    ok = false;
  } finally {
    for (const f of [probe, tmp]) {
      try { unlinkSync(f); } catch { /* already gone */ }
    }
  }
  return ok;
}

function hashDirManifest(root) {
  // Mirrors the canonical bundleDigest algorithm over /opt/paper-agent-bundle.
  const files = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = path.join(d, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`bundle must not contain symbolic links: ${full}`);
      }
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) files.push(path.relative(root, full).split(path.sep).join('/'));
      else throw new Error(`bundle contains non-regular file: ${full}`);
    }
  };
  walk(root);
  files.sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  const h = createHash('sha256');
  for (const rel of files) {
    h.update(rel, 'utf8');
    h.update('\0', 'utf8');
    h.update(createHash('sha256').update(readFileSync(path.join(root, rel))).digest('hex'), 'ascii');
    h.update('\n', 'utf8');
  }
  return h.digest('hex');
}

function information() {
  return {
    cwd: process.cwd(),
    dockerSockPresent: existsSync('/var/run/docker.sock'),
    hostSshPresent: existsSync('/root/.ssh') || existsSync('/home/sandbox/.ssh'),
    hostHomeEntries: safeList('/home/sandbox'),
    workspaceTop: safeList('/workspace'),
  };
}

function safeList(dir) {
  try { return readdirSync(dir).sort(); } catch { return []; }
}
