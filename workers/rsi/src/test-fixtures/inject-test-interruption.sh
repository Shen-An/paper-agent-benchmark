#!/usr/bin/env bash
# T058 / UC-04 scenario B: repeatable fault injection for the independent test phase.
#
# Strategy (no destructive compose operations, never touches grokcli-2api*):
#   1. Wait for --experiment <id> to enter INDEPENDENT_TESTING with at least one
#      RSI_TEST run started.
#   2. Kill the host rsi-runner child-runner process for that experiment
#      (SIGKILL). The supervisor's exit handler calls handleChildFailure() ->
#      /finalize with stopReason TEST_INTERRUPTED, converging to
#      COMPLETED_INCOMPLETE_TEST with adoptionStatus=NONE, testDelta=null,
#      testIncomplete=true and warning containing 「独立测试验证未完成」.
#   3. --restore: ensure no leftover injection state and verify the supervisor
#      and benchmark-worker-rsi are healthy; restart benchmark-worker-rsi only
#      if it was explicitly stopped by this script (never down -v/prune).
#
# Usage:
#   inject-test-interruption.sh --experiment RSI-xxxx          # inject & wait for terminal
#   inject-test-interruption.sh --experiment RSI-xxxx --restore
#   inject-test-interruption.sh --restore                     # restore only
set -euo pipefail

REPO="/home/shenan/github/paper-agent-benchmark"
BASE="http://127.0.0.1:18080"
ADMIN_H=('-H' 'X-Paper-Agent-User: admin' '-H' 'X-Paper-Agent-Role: ADMIN' '-H' 'Content-Type: application/json')
STATE_FILE="/tmp/rsi-uc04b-injection.state"
WORKER_CONTAINER="paper-agent-bench-benchmark-worker-rsi-1"

EXP_ID=""
DO_RESTORE=0
WAIT_TIMEOUT=900

while [ "$#" -gt 0 ]; do
  case "$1" in
    --experiment) EXP_ID="${2:-}"; shift 2 ;;
    --restore) DO_RESTORE=1; shift ;;
    --timeout) WAIT_TIMEOUT="${2:-900}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

http_get() {
  curl -fsS "$BASE$1" "${ADMIN_H[@]}" 2>/dev/null || true
}

mysql_scalar() {
  local kv
  kv="$(grep '^MYSQL_APP_PASSWORD=' "$REPO/deploy/compose/.env" | cut -d= -f2)"
  docker exec paper-agent-bench-mysql-1 mysql -upaper_agent -p"$kv" paper_agent -N -B -e "$1" 2>/dev/null | head -n 1
}

restore() {
  echo "[restore] checking supervisor / worker health"
  if [ -f "$STATE_FILE" ]; then
    local worker_stopped
    worker_stopped="$(grep -c '^worker_stopped=1$' "$STATE_FILE" || true)"
    if [ "$worker_stopped" != "0" ]; then
      echo "[restore] restarting $WORKER_CONTAINER"
      docker start "$WORKER_CONTAINER" >/dev/null
    fi
    rm -f "$STATE_FILE"
  fi
  if ! docker ps --format '{{.Names}}' | grep -qx "$WORKER_CONTAINER"; then
    echo "[restore] starting $WORKER_CONTAINER"
    docker start "$WORKER_CONTAINER" >/dev/null
  fi
  echo "[restore] done (grokcli-2api* untouched)"
}

if [ "$DO_RESTORE" = "1" ]; then
  restore
  [ -n "$EXP_ID" ] || exit 0
fi

[ -n "$EXP_ID" ] || { echo "--experiment is required unless --restore is used alone" >&2; exit 2; }

echo "[inject] waiting for $EXP_ID to enter INDEPENDENT_TESTING (timeout ${WAIT_TIMEOUT}s)"
deadline=$(( $(date +%s) + WAIT_TIMEOUT ))
child_pid=""
while [ "$(date +%s)" -lt "$deadline" ]; do
  status="$(http_get "/api/v1/admin/rsi-experiments/$EXP_ID" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("executionStatus",""))' 2>/dev/null || true)"
  if [ "$status" = "INDEPENDENT_TESTING" ]; then
    started="$(mysql_scalar "SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='$EXP_ID' AND run_purpose='RSI_TEST' AND status IN ('QUEUED','RUNNING','COMPLETED','FAILED')")"
    if [ "${started:-0}" -gt 0 ]; then
      echo "[inject] $EXP_ID is INDEPENDENT_TESTING with $started test run(s)"
      break
    fi
  fi
  case "$status" in
    COMPLETED|COMPLETED_INCOMPLETE_TEST|BUDGET_EXHAUSTED|CANCELLED|FAILED)
      echo "[inject] experiment reached terminal $status before injection point" >&2
      exit 1 ;;
  esac
  sleep 2
done

# Locate the host child-runner process. fork() keeps the parent argv, so match
# the supervisor's direct child via /proc/<pid>/stat (parsing ppid after the
# closing parenthesis of comm) and confirm the supervisor owns this experiment
# via .supervisor-state.json.
child_pid=""
for sup in $(pgrep -f "workers/rsi/runner/index.mjs" || true); do
  work_root="$(tr '\0' '\n' < "/proc/$sup/environ" 2>/dev/null | sed -n 's/^RSI_WORK_ROOT=//p' | head -n 1 || true)"
  state_file="${work_root:-/tmp}/.supervisor-state.json"
  if [ -f "$state_file" ] && ! python3 -c 'import json,sys;sys.exit(0 if sys.argv[1] in (json.load(open(sys.argv[2])).get("activeExperimentIds") or []) else 1)' "$EXP_ID" "$state_file"; then
    continue
  fi
  for p in $(pgrep -f "child-runner.mjs" || true); do
    ppid="$(sed -n 's/^.*) [A-Z] \([0-9]*\).*/\1/p' "/proc/$p/stat" 2>/dev/null || true)"
    if [ "$ppid" = "$sup" ]; then child_pid="$p"; break 2; fi
  done
done

if [ -z "$child_pid" ]; then
  echo "[inject] could not find child-runner pid for $EXP_ID" >&2
  exit 1
fi

echo "[inject] killing child-runner pid=$child_pid for $EXP_ID"
echo "worker_stopped=0" > "$STATE_FILE"
kill -9 "$child_pid" 2>/dev/null || true

# Wait for supervisor rescue to converge to COMPLETED_INCOMPLETE_TEST.
deadline=$(( $(date +%s) + 120 ))
final_status=""
while [ "$(date +%s)" -lt "$deadline" ]; do
  final_status="$(http_get "/api/v1/admin/rsi-experiments/$EXP_ID" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("executionStatus",""))' 2>/dev/null || true)"
  case "$final_status" in
    COMPLETED_INCOMPLETE_TEST|BUDGET_EXHAUSTED|COMPLETED|CANCELLED|FAILED) break ;;
  esac
  sleep 2
done
echo "[inject] $EXP_ID final status: $final_status"
[ "$final_status" = "COMPLETED_INCOMPLETE_TEST" ]
