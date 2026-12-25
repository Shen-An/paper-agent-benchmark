#!/bin/sh
# Paper-agent sandbox entrypoint (runs as non-root UID 10001).
# Modes are selected by PAPER_AGENT_MODE:
#   dsh                : real DSH headless run (default, FR-001)
#   probe-selfcheck    : read-only corpus / rootfs / credentials / network probes (UC-02)
#   probe-oom          : allocate beyond the cgroup memory limit (UC-04 OOM)
#   probe-hang         : ignore SIGTERM and loop forever (UC-04 timeout -> grace -> kill)
#   probe-crash        : write an artifact then exit 137 (UC-03 injected crash)
set -eu

MODE="${PAPER_AGENT_MODE:-dsh}"
RUN_DIR=/workspace/run
DSH_BIN=/opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js

if [ -n "${DSH_HOME:-}" ]; then
  mkdir -p "$DSH_HOME"
else
  DSH_HOME="$RUN_DIR/dsh-home"
  export DSH_HOME
  mkdir -p "$DSH_HOME"
fi
mkdir -p "$RUN_DIR/artifacts"
if [ -n "${PAPER_AGENT_CASE_ID:-}" ]; then
  mkdir -p "$RUN_DIR/artifacts/$PAPER_AGENT_CASE_ID"
fi

# DSH's native addon loader copies its prebuilt .node into os.tmpdir() and dlopens it.
# /tmp is a noexec tmpfs, so point TMPDIR at this execution's writable named volume.
export TMPDIR="$RUN_DIR/.tmp"
mkdir -p "$TMPDIR"

# Materialise the per-execution prompt and overlay from environment variables
# (token is passed separately in PAPER_AGENT_CHANNEL_TOKEN and never written to disk).
node -e '
const fs = require("node:fs");
const w = (p, v) => { if (typeof v === "string" && v.length > 0) fs.writeFileSync(p, v, { encoding: "utf8", mode: 0o600 }); };
w("/workspace/run/prompt.txt", process.env.PAPER_AGENT_PROMPT);
w("/workspace/run/sandbox.patch.yml", process.env.PAPER_AGENT_OVERLAY_YML);
'

# R05 bundle attribution: hash the bundle files actually visible inside this container
# (image-baked bundle or read-only candidate bind mount) before DSH/probes start.
node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const root = "/opt/paper-agent-bundle";
const rels = {
  paperBehaviorPath: "plugins/paper-instructions/prompts/paper-behavior.md",
  indexJsPath: "plugins/paper-instructions/index.js",
};
const out = {};
for (const key of Object.keys(rels)) {
  try {
    out[key] = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, rels[key]))).digest("hex");
  } catch {
    out[key] = null;
  }
}
try {
  fs.writeFileSync("/workspace/run/bundle-attribution.json", JSON.stringify(out, null, 2), { encoding: "utf8", mode: 0o600 });
} catch {
  // attribution is best-effort here; candidate mode fails closed in SandboxRunner
}
' || true

if [ "$MODE" = "dsh" ]; then
  node /opt/paper-agent/run-meta.mjs dsh start || true
  if [ ! -s "$RUN_DIR/prompt.txt" ]; then
    echo "PROMPT_MISSING: /workspace/run/prompt.txt is empty" >&2
    exit 78
  fi
  if [ ! -s "$RUN_DIR/sandbox.patch.yml" ]; then
    echo "OVERLAY_MISSING: /workspace/run/sandbox.patch.yml is empty" >&2
    exit 78
  fi
  DSH_VERSION="$(node "$DSH_BIN" --version 2>/dev/null || true)"
  export PAPER_AGENT_DSH_VERSION="$DSH_VERSION"
  export DSH_TELEMETRY_MODE=OFF
  set +e
  node "$DSH_BIN" --profile headless --patch /workspace/run/sandbox.patch.yml --approval-policy never --json - < "$RUN_DIR/prompt.txt"
  RC=$?
  set -e
  node /opt/paper-agent/run-meta.mjs dsh end || true
  exit "$RC"
fi

if [ "$MODE" = "probe-selfcheck" ]; then
  node /opt/paper-agent/run-meta.mjs probe start || true
  node /opt/paper-agent/probe-selfcheck.mjs
  exit $?
fi

if [ "$MODE" = "probe-oom" ]; then
  # Allocate and touch memory in 8 MiB chunks until the cgroup limit kills us.
  exec node -e '
    const chunks = [];
    const size = 8 * 1024 * 1024;
    for (;;) {
      const b = Buffer.allocUnsafe(size);
      b.fill(0x5a);
      chunks.push(b);
      if (chunks.length % 32 === 0) process.stderr.write("allocatedMB=" + (chunks.length * 8) + "\n");
    }
  '
fi

if [ "$MODE" = "probe-hang" ]; then
  # Ignore SIGTERM so the runner must escalate from graceful stop to docker kill after the grace period.
  trap '' TERM INT
  echo "PROBE_HANG_STARTED"
  while true; do
    sleep 1
  done
fi

if [ "$MODE" = "probe-crash" ]; then
  case_id="${PAPER_AGENT_CASE_ID:-case}"
  mkdir -p "$RUN_DIR/artifacts/$case_id"
  printf '%s\n' "${PAPER_AGENT_CRASH_MARKER:-CRASH_ARTIFACT_PARTIAL}" > "$RUN_DIR/artifacts/$case_id/answer.md"
  echo "INJECTED_CRASH_BEFORE_EXIT"
  exit 137
fi

echo "UNKNOWN_MODE: $MODE" >&2
exit 78
