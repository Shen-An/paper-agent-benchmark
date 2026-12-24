#!/usr/bin/env python3
"""Runnable acceptance suite for specs/005-mysql-compose-deploy (UC-01/02/03/04/06).

Runs in WSL inside the repository root. It manages ONLY the Compose project
`paper-agent-bench` (containers/volumes prefixed with that project) and never touches any
other container/network/volume. Verifies the grokcli-2api* containers before/after and aborts
if their state changed.

Usage:
    python3 deploy/scripts/verify-compose-acceptance.py --phase all
    python3 deploy/scripts/verify-compose-acceptance.py --phase uc01
    python3 deploy/scripts/verify-compose-acceptance.py --phase uc02
    python3 deploy/scripts/verify-compose-acceptance.py --phase uc03
    python3 deploy/scripts/verify-compose-acceptance.py --phase uc04
    python3 deploy/scripts/verify-compose-acceptance.py --phase uc06
    python3 deploy/scripts/verify-compose-acceptance.py --prepare-env
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COMPOSE_DIR = ROOT / "deploy" / "compose"
ENV_FILE = COMPOSE_DIR / ".env"
ENV_EXAMPLE = COMPOSE_DIR / ".env.example"
BASE_FILE = COMPOSE_DIR / "docker-compose.yml"
LOCAL_FILE = COMPOSE_DIR / "docker-compose.local.yml"
S3_SCRIPT = ROOT / "deploy" / "scripts" / "verify-s3.py"
CACHE_DIR = Path.home() / ".cache" / "pa-005-verify"
PRIVATE_KEY = CACHE_DIR / "release-signing-key.pem"
REPORT_DIR = CACHE_DIR / "reports"
DOCKER = "/snap/bin/docker" if Path("/snap/bin/docker").exists() else "docker"
PLATFORM_URL = "http://127.0.0.1:18080"
BUCKET = "paper-agent-evidence"
EXPECTED_TABLES = [
    "agents", "agent_releases", "benchmark_baselines", "benchmark_cases", "benchmark_results",
    "benchmark_runs", "benchmark_suites", "feedback", "model_deployments", "rsi_experiments",
    "rsi_rounds", "users",
]
BUSINESS_TABLES = 12


class AcceptanceError(AssertionError):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AcceptanceError(message)


def run(cmd: list[str], cwd: Path | None = None, timeout: int = 300, env: dict | None = None, check_rc: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(cmd, cwd=cwd or ROOT, capture_output=True, text=True, timeout=timeout, env=env)
    if check_rc and result.returncode != 0:
        raise AcceptanceError(f"command failed ({result.returncode}): {' '.join(cmd)}\nSTDOUT: {result.stdout[-2000:]}\nSTDERR: {result.stderr[-2000:]}")
    return result


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip()
    return values


def set_env_value(key: str, value: str) -> None:
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    replaced = False
    out = []
    for line in lines:
        if line.strip().startswith(key + "="):
            out.append(f"{key}={value}")
            replaced = True
        else:
            out.append(line)
    if not replaced:
        out.append(f"{key}={value}")
    ENV_FILE.write_text("\n".join(out) + "\n", encoding="utf-8")


def ensure_env_files() -> None:
    if not ENV_FILE.exists():
        ENV_FILE.write_text(ENV_EXAMPLE.read_text(encoding="utf-8"), encoding="utf-8")
        print(f"[env] created {ENV_FILE.relative_to(ROOT)} from .env.example")


def ensure_signing_key() -> str:
    """Creates (once) a P-384 development signing key outside the repo and stores its
    Base64 DER public key in deploy/compose/.env. Returns the public key text."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if not PRIVATE_KEY.exists():
        run(["openssl", "ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", str(PRIVATE_KEY)], cwd=CACHE_DIR)
        os.chmod(PRIVATE_KEY, 0o600)
    der_file = CACHE_DIR / "release-signing-key.pub.der"
    run(["openssl", "pkey", "-in", str(PRIVATE_KEY), "-pubout", "-outform", "DER", "-out", str(der_file)])
    public_b64 = base64.b64encode(der_file.read_bytes()).decode("ascii")
    set_env_value("PAPER_AGENT_RELEASE_KEY_2026", public_b64)
    return public_b64


def canonical_json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def der_ecdsa_to_p1363(der: bytes) -> bytes:
    idx = 0
    assert der[idx] == 0x30, "ECDSA signature is not a DER sequence"
    idx += 1
    if der[idx] & 0x80:
        length_len = der[idx] & 0x7F
        idx += 1 + length_len
    else:
        idx += 1
    parts = []
    for _ in range(2):
        assert der[idx] == 0x02, "expected DER INTEGER"
        idx += 1
        length = der[idx]
        idx += 1
        val = der[idx:idx + length]
        idx += length
        val = val.lstrip(b"\x00")
        parts.append(val.rjust(48, b"\x00"))
    return b"".join(parts)


def es384_sign(manifest: dict) -> str:
    payload = canonical_json(manifest).encode("utf-8")
    tmp = CACHE_DIR / "manifest-to-sign.json"
    tmp.write_bytes(payload)
    der = CACHE_DIR / "manifest.sig.der"
    run(["openssl", "dgst", "-sha384", "-sign", str(PRIVATE_KEY), "-out", str(der), str(tmp)], cwd=CACHE_DIR)
    p1363 = der_ecdsa_to_p1363(der.read_bytes())
    assert len(p1363) == 96
    return base64.urlsafe_b64encode(p1363).decode("ascii").rstrip("=")


def compose(*args: str, local: bool = False, timeout: int = 300) -> subprocess.CompletedProcess:
    cmd = [DOCKER, "compose", "-p", "paper-agent-bench", "--env-file", str(ENV_FILE), "-f", str(BASE_FILE)]
    if local:
        cmd += ["-f", str(LOCAL_FILE)]
    cmd += list(args)
    return run(cmd, cwd=ROOT, timeout=timeout)


def docker(*args: str, timeout: int = 60, input_text: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run([DOCKER, *args], capture_output=True, text=True, timeout=timeout, cwd=ROOT, input=input_text)


def wait_healthy(timeout: int = 180) -> dict:
    services = ["mysql", "redis", "s3", "platform-app"]
    deadline = time.time() + timeout
    last = {}
    while time.time() < deadline:
        states = {}
        ok = True
        for svc in services:
            r = docker("inspect", "-f", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", "paper-agent-bench-" + svc + "-1")
            state = r.stdout.strip() if r.returncode == 0 else "missing"
            states[svc] = state
            if state != "healthy":
                ok = False
        last = states
        if ok:
            try:
                health = http_get("/actuator/health")
                if health[0] == 200 and health[1].get("status") == "UP":
                    return states
            except Exception:
                pass
        time.sleep(1.5)
    raise AcceptanceError(f"stack did not become healthy within {timeout}s: {last}")


def http_request(method: str, path: str, body: object | None = None, headers: dict | None = None, timeout: int = 15) -> tuple[int, object, float]:
    url = PLATFORM_URL + path
    data = None
    req_headers = {"Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            elapsed = time.time() - started
            parsed = json.loads(raw) if raw.strip() else None
            return resp.status, parsed, elapsed
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", "replace")
        elapsed = time.time() - started
        try:
            parsed = json.loads(raw) if raw.strip() else None
        except Exception:
            parsed = raw
        return err.code, parsed, elapsed


def http_get(path: str, timeout: int = 15) -> tuple[int, dict]:
    status, parsed, _ = http_request("GET", path, None, None, timeout)
    return status, parsed


def admin_request(method: str, path: str, body: object | None = None, expect: int | None = None) -> tuple[int, object]:
    headers = {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}
    status, parsed, _ = http_request(method, path, body, headers)
    if expect is not None:
        check(status == expect, f"{method} {path} expected {expect}, got {status}: {parsed}")
    return status, parsed


def mysql_query(sql: str, database: str = "paper_agent") -> list[list[str]]:
    env = load_env()
    password = env.get("MYSQL_ROOT_PASSWORD") or "paper-agent-dev-root-pass-2026"
    result = docker("exec", "-i", "paper-agent-bench-mysql-1", "mysql", "-uroot", f"-p{password}", "--default-character-set=utf8mb4",
                    "-N", "-B", database, input_text=sql)
    if result.returncode != 0:
        raise AcceptanceError(f"mysql query failed: {result.stderr[-500:]}")
    return [line.split("\t") for line in result.stdout.splitlines() if line != ""]


def mysql_scalar(sql: str) -> str:
    rows = mysql_query(sql)
    return rows[0][0] if rows else ""


def s3_bucket_exists() -> bool:
    env = load_env()
    access = env.get("S3_ACCESS_KEY") or "paper-agent-dev-access-key"
    secret = env.get("S3_SECRET_KEY") or "paper-agent-dev-secret-key-2026"
    port = env.get("S3_HOST_PORT") or "18333"
    r = subprocess.run(["curl", "-sS", "-m", "10", "-o", "/dev/null", "-w", "%{http_code}", "-I",
                        "--aws-sigv4", "aws:amz:us-east-1:s3", "--user", f"{access}:{secret}",
                        f"http://127.0.0.1:{port}/{BUCKET}"], capture_output=True, text=True)
    return r.returncode == 0 and r.stdout.strip() == "200"


def snapshot_foreign_containers() -> dict[str, str]:
    r = docker("ps", "-a", "--format", "{{.Names}}|{{.Status}}|{{.Image}}")
    result = {}
    for line in r.stdout.splitlines():
        name = line.split("|")[0]
        if name.startswith("grokcli-2api"):
            parts = line.split("|")
            result[name] = parts[1] + "|" + parts[2]
    return result


def assert_foreign_unchanged(before: dict[str, str], when: str) -> None:
    after = snapshot_foreign_containers()
    check(before == after, f"foreign grokcli-2api containers changed during {when}: before={before} after={after}")


def meta_checks() -> dict:
    rows = mysql_query("SELECT LOWER(table_name) FROM information_schema.tables WHERE table_schema='paper_agent' ORDER BY table_name")
    tables = [r[0] for r in rows]
    business = [t for t in tables if t != "flyway_schema_history"]
    check(sorted(business) == sorted(EXPECTED_TABLES), f"unexpected business tables: {business}")
    check("flyway_schema_history" in tables, "flyway_schema_history missing")
    fk = int(mysql_scalar("SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema='paper_agent' AND constraint_type='FOREIGN KEY'"))
    check(fk == 0, f"physical foreign keys found: {fk}")
    users = int(mysql_scalar("SELECT COUNT(*) FROM users"))
    agents = int(mysql_scalar("SELECT COUNT(*) FROM agents"))
    check(users == 2, f"users seed rows expected 2, got {users}")
    check(agents == 1, f"agents seed rows expected 1, got {agents}")
    flyway = mysql_query("SELECT version, success FROM flyway_schema_history ORDER BY installed_rank")
    redis_ping = docker("exec", "paper-agent-bench-redis-1", "redis-cli", "PING")
    check(redis_ping.returncode == 0 and redis_ping.stdout.strip() == "PONG", f"redis ping failed: {redis_ping.stdout} {redis_ping.stderr}")
    check(s3_bucket_exists(), f"S3 bucket {BUCKET} not reachable/existing")
    version = mysql_scalar("SELECT VERSION()")
    return {
        "mysqlVersion": version, "businessTableCount": len(business), "businessTables": business,
        "foreignKeyCount": fk, "usersSeedRows": users, "agentsSeedRows": agents,
        "flywayVersions": [[r[0], r[1]] for r in flyway],
        "redisPing": redis_ping.stdout.strip(), "s3Bucket": BUCKET, "s3BucketExists": True,
    }


def platform_instance() -> dict:
    r = docker("inspect", "-f", "{{.State.StartedAt}}|{{.RestartCount}}|{{.State.Running}}|{{.Id}}", "paper-agent-bench-platform-app-1")
    started_at, restarts, running, cid = r.stdout.strip().split("|")
    return {"startedAt": started_at, "restartCount": int(restarts), "running": running == "true", "containerId": cid}


# ---------------------------------------------------------------------------------------------
# UC-01: clean one-command startup (3x down/up without -v, 1x down -v + up)
# ---------------------------------------------------------------------------------------------
def phase_uc01() -> dict:
    ensure_env_files()
    ensure_signing_key()
    before_foreign = snapshot_foreign_containers()
    result: dict = {"phase": "uc01", "cycles": [], "volumesClearedCycle": {}}
    compose("down", local=False, timeout=120)
    compose("up", "-d", "--build", timeout=900)
    state = wait_healthy()
    result["cycles"].append({"cycle": 0, "action": "up -d --build (initial build)", "healthy": state, "checks": meta_checks()})

    for cycle in range(1, 4):
        down_out = compose("down", local=False, timeout=120)
        check(down_out.returncode == 0, "compose down failed")
        compose("up", "-d", timeout=300)
        state = wait_healthy()
        checks = meta_checks()
        result["cycles"].append({"cycle": cycle, "action": "down (no -v) -> up -d", "healthy": state, "checks": checks})

    compose("down", "-v", local=False, timeout=180)
    vol = docker("volume", "ls", "--format", "{{.Name}}")
    leftover = [v for v in vol.stdout.splitlines() if v.startswith("paper-agent-bench_")]
    check(not leftover, f"project volumes not removed by down -v: {leftover}")
    compose("up", "-d", timeout=300)
    state = wait_healthy()
    checks = meta_checks()
    result["volumesClearedCycle"] = {"action": "down -v -> up -d (fresh volumes)", "healthy": state, "checks": checks}
    assert_foreign_unchanged(before_foreign, "UC-01")
    result["foreignContainersUnchanged"] = before_foreign
    return result


# ---------------------------------------------------------------------------------------------
# UC-02: real MySQL business flow + down/up persistence + SQL verification + 409 on duplicate
# ---------------------------------------------------------------------------------------------
def phase_uc02() -> dict:
    ensure_env_files()
    ensure_signing_key()
    before_foreign = snapshot_foreign_containers()
    result: dict = {"phase": "uc02"}
    compose("up", "-d", local=True, timeout=300)
    wait_healthy()
    health = http_get("/actuator/health")
    check(health[0] == 200 and health[1]["status"] == "UP", f"health not UP: {health}")

    suffix = time.strftime("%H%M%S", time.gmtime()) + os.urandom(2).hex()
    model_id = f"md-005-acc-{suffix}"
    release_id = f"paper-agent@0.4.4-005acc-{suffix[:8]}"
    case_key = f"C-005ACC-{suffix.upper()}"
    corpus_rev = "transferattack-wiki@706a2d4"

    model_body = {
        "id": model_id, "modelMode": "LOCAL_ENDPOINT", "provider": "local", "modelId": "local-005-acc",
        "displayName": "005 验收模型 🧪 中文", "revisionLabel": "UNPINNED", "enabled": True,
        "parameters": {"temperature": 0, "max_tokens": 1024, "note": "中文参数"},
        "endpointPolicy": {"loopback": True, "baseUrl": "http://127.0.0.1:18099/v1"},
    }
    status, created_model = admin_request("POST", "/api/v1/admin/model-deployments", model_body, expect=201)
    result["modelDeployment"] = {"status": status, "id": created_model.get("id"), "createdAt": created_model.get("createdAt")}

    manifest = {
        "agentKey": "paper-agent", "releaseId": release_id, "version": release_id.split("@")[1],
        "bundleDigest": "a" * 64, "evalImageDigest": "b" * 64, "capabilities": ["paper-qa", "citation-check"],
        "contractVersion": "1.0", "compatibility": {"dsh": ">=0.2.2-rc.5"}, "signingKeyId": "release-key-2026",
    }
    signature = es384_sign(manifest)
    status, created_release = admin_request("POST", "/api/v1/admin/agents/paper-agent/releases",
                                            {"manifest": manifest, "signature": signature, "notes": "005 验收签名发布 ✅"}, expect=201)
    result["agentRelease"] = {"status": status, "releaseId": created_release.get("releaseId"), "version": created_release.get("version")}
    status, activated = admin_request("PUT", "/api/v1/admin/agents/paper-agent/active-release",
                                      {"releaseId": release_id, "reason": "005 验收激活"}, expect=200)
    check(activated.get("activeReleaseId") == release_id, f"active release not set: {activated}")
    status, public_agents = admin_request("GET", "/api/v1/agents", None, expect=200)
    check(any(a.get("agentKey") == "paper-agent" and a.get("activeReleaseId") == release_id for a in public_agents.get("items", [])),
          "public agent catalog does not expose the active release")

    case_body = {
        "caseKey": case_key, "title": "005 验收用例：核对引用表格数值 🧪", "kind": "QA",
        "corpusRevisionId": corpus_rev, "sourceIds": ["paper-1#table-2", "paper-2#section-3"],
        "input": "请核对表 2 中的迁移率（中文 + emoji 🚀）",
        "expectation": {"points": ["16/255", "ResNet-50", "中文要点 ✅"], "strict": True},
        "rubric": "数值和表格位置均正确 ✅",
    }
    status, created_case = admin_request("POST", "/api/v1/admin/benchmark-cases", case_body, expect=201)
    case_id = created_case["benchmarkCaseId"]
    check(case_id == case_key + "@v1", f"unexpected case id {case_id}")
    check(created_case["status"] == "DRAFT", "new case not DRAFT")
    admin_request("POST", f"/api/v1/admin/benchmark-cases/{case_id}/submit", None, expect=200)
    status, approved = admin_request("PUT", f"/api/v1/admin/benchmark-cases/{case_id}/review",
                                     {"decision": "APPROVED", "reason": "005 验收审核通过 ✅"}, expect=200)
    check(approved["status"] == "APPROVED", "case not APPROVED")
    result["benchmarkCase"] = {"status": status, "id": case_id, "statusAfterReview": approved["status"], "title": approved["title"]}

    suite_name = f"005 验收评测集 {suffix} 🧪"
    status, draft_suite = admin_request("POST", "/api/v1/admin/benchmark-suites",
                                        {"name": suite_name, "description": "005 验收：中文描述 ✅"}, expect=201)
    draft_id = draft_suite["benchmarkSuiteId"]
    status, published = admin_request("POST", f"/api/v1/admin/benchmark-suites/{draft_id}/versions",
                                      {"purpose": "REGRESSION", "corpusRevisionId": corpus_rev, "caseIds": [case_id],
                                       "compatibleAgents": ["paper-agent"]}, expect=201)
    suite_id = published["benchmarkSuiteId"]
    check(published["status"] == "PUBLISHED" and published["versionNo"] == 1, f"suite not published v1: {published}")
    result["benchmarkSuite"] = {"status": status, "id": suite_id, "name": suite_name, "versionNo": published["versionNo"]}

    dup_status, dup_body, _ = http_request("POST", "/api/v1/admin/benchmark-cases", case_body,
                                           {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"})
    check(dup_status == 409 and dup_body.get("code") == "CASE_VERSION_EXISTS", f"duplicate case expected 409 CASE_VERSION_EXISTS, got {dup_status} {dup_body}")
    result["duplicateCase"] = {"status": dup_status, "code": dup_body.get("code")}
    dup_m_status, dup_m_body, _ = http_request("POST", "/api/v1/admin/model-deployments", model_body,
                                               {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"})
    check(dup_m_status == 409, f"duplicate model deployment expected 409, got {dup_m_status}")
    result["duplicateModelDeployment"] = {"status": dup_m_status, "code": dup_m_body.get("code")}

    def snapshots() -> dict:
        return {
            "model": admin_request("GET", f"/api/v1/admin/model-deployments/{model_id}", None, expect=200)[1],
            "case": admin_request("GET", f"/api/v1/admin/benchmark-cases/{case_id}", None, expect=200)[1],
            "suite": admin_request("GET", f"/api/v1/admin/benchmark-suites/{suite_id}", None, expect=200)[1],
            "agent": admin_request("GET", "/api/v1/admin/agents", None, expect=200)[1],
            "casesList": admin_request("GET", "/api/v1/admin/benchmark-cases", None, expect=200)[1],
            "suitesList": admin_request("GET", "/api/v1/admin/benchmark-suites", None, expect=200)[1],
            "modelsList": admin_request("GET", "/api/v1/admin/model-deployments", None, expect=200)[1],
        }

    def sql_rows() -> dict:
        return {
            "model_deployments": mysql_query(f"SELECT id, display_name, model_mode, revision_status, parameters, endpoint_policy FROM model_deployments WHERE id='{model_id}'"),
            "agent_releases": mysql_query(f"SELECT id, agent_key, version, contract_version, notes FROM agent_releases WHERE id='{release_id}'"),
            "benchmark_cases": mysql_query(f"SELECT id, case_key, version, status, title, corpus_rev, reviewed_by FROM benchmark_cases WHERE id='{case_id}'"),
            "benchmark_suites": mysql_query(f"SELECT id, suite_key, version_no, name, purpose, corpus_rev FROM benchmark_suites WHERE id='{suite_id}'"),
        }

    before_snapshots = snapshots()
    sql_before = sql_rows()
    check(all(len(v) == 1 for v in sql_before.values()), f"rows missing in MySQL before restart: {sql_before}")
    before_instance = platform_instance()
    before_foreign_restart = snapshot_foreign_containers()

    compose("down", local=False, timeout=120)
    compose("up", "-d", local=True, timeout=300)
    wait_healthy()
    after_instance = platform_instance()
    check(after_instance["containerId"] != before_instance["containerId"], "down/up should create a new platform container")
    after_snapshots = snapshots()
    diffs = [k for k in before_snapshots if before_snapshots[k] != after_snapshots[k]]
    check(not diffs, f"API snapshots differ after down/up: {diffs}")
    sql_after = sql_rows()
    check(sql_before == sql_after, f"direct SQL rows differ after down/up: before={sql_before} after={sql_after}")
    dup2_status, dup2_body, _ = http_request("POST", "/api/v1/admin/benchmark-cases", case_body,
                                             {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"})
    check(dup2_status == 409 and dup2_body.get("code") == "CASE_VERSION_EXISTS", f"duplicate after restart expected 409, got {dup2_status} {dup2_body}")
    assert_foreign_unchanged(before_foreign_restart, "UC-02 restart")
    result.update({
        "snapshotKeysCompared": sorted(before_snapshots.keys()), "snapshotDiffs": diffs,
        "sqlRowsBefore": sql_before, "sqlRowsAfter": sql_after, "sqlDiffs": 0 if sql_before == sql_after else 1,
        "duplicateAfterRestart": {"status": dup2_status, "code": dup2_body.get("code")},
        "platformContainerBeforeRestart": before_instance, "platformContainerAfterRestart": after_instance,
        "foreignContainersUnchanged": before_foreign,
    })
    return result


# ---------------------------------------------------------------------------------------------
# UC-03: Redis stop >= 60s -> no 5xx, health stays 200 UP, container not restarted; auto recovery
# ---------------------------------------------------------------------------------------------
def phase_uc03(hold_seconds: float = 65.0) -> dict:
    ensure_env_files()
    before_foreign = snapshot_foreign_containers()
    result: dict = {"phase": "uc03"}
    compose("up", "-d", local=True, timeout=300)
    wait_healthy()
    instance_before = platform_instance()
    check(instance_before["running"], "platform not running before UC-03")
    # Wait until the periodic probe has logged UP so the stop->recovery transition is observable.
    logs_before = ""
    deadline = time.time() + 30
    while time.time() < deadline:
        logs_before = docker("logs", "--tail", "120", "paper-agent-bench-platform-app-1").stdout
        if "Redis coordination probe UP" in logs_before:
            break
        time.sleep(1.0)
    check("Redis coordination probe UP" in logs_before, "Redis probe UP log not found before stop")
    result["platformBefore"] = instance_before

    compose("stop", "redis", timeout=60)
    stopped_at = time.time()
    requests = 0
    non_2xx = 0
    five_xx = 0
    health_ok = 0
    health_not_up = []
    failures = []
    iteration = 0
    model_ids_created = []
    suffix = os.urandom(3).hex()
    while True:
        elapsed = time.time() - stopped_at
        if elapsed >= hold_seconds:
            break
        iteration += 1
        calls = [
            ("GET", "/actuator/health", None, None, (200,)),
            ("GET", "/api/v1/admin/model-deployments", None, {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}, (200,)),
            ("POST", "/api/v1/admin/model-deployments", {
                "id": f"md-005-redis-{suffix}-{iteration}", "modelMode": "LOCAL_ENDPOINT", "provider": "local",
                "modelId": "local-redis-degrade", "displayName": "Redis 降级期间新增 🧪", "revisionLabel": "UNPINNED",
                "enabled": True, "parameters": {"temperature": 0}, "endpointPolicy": {"loopback": True},
            }, {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}, (201,)),
            ("GET", "/api/v1/admin/benchmark-cases", None, {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}, (200,)),
            ("GET", "/api/v1/admin/benchmark-suites", None, {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}, (200,)),
        ]
        for method, path, body, headers, expected in calls:
            status, parsed, elapsed_call = http_request(method, path, body, headers)
            requests += 1
            if status >= 500:
                five_xx += 1
            if status not in expected:
                non_2xx += 1
                failures.append({"method": method, "path": path, "status": status, "body": str(parsed)[:200], "elapsed": round(elapsed_call, 3)})
            if path == "/actuator/health":
                if status == 200 and isinstance(parsed, dict) and parsed.get("status") == "UP":
                    health_ok += 1
                else:
                    health_not_up.append({"status": status, "body": parsed})
            if method == "POST" and status == 201:
                model_ids_created.append(body["id"])
        time.sleep(0.25)
    stopped_for = time.time() - stopped_at
    check(stopped_for >= 60.0, f"Redis was stopped only {stopped_for:.2f}s")
    check(non_2xx == 0, f"non-2xx responses during Redis outage: {failures[:5]}")
    check(five_xx == 0, f"5xx responses during Redis outage: {five_xx}")
    check(not health_not_up, f"health was not 200 UP during Redis outage: {health_not_up[:3]}")
    instance_down = platform_instance()
    check(instance_down == instance_before, f"platform container changed/restarted during Redis outage: before={instance_before} after={instance_down}")
    check(len(model_ids_created) > 0, "no model deployments created during outage")
    persisted = 0
    for mid in model_ids_created:
        rows = mysql_query(f"SELECT id FROM model_deployments WHERE id='{mid}'")
        if len(rows) == 1:
            persisted += 1
    check(persisted == len(model_ids_created), f"model deployments created during outage not persisted in MySQL: {persisted}/{len(model_ids_created)}")

    compose("start", "redis", timeout=60)
    recovered = False
    recovery_observed = None
    recovery_started = time.time()
    deadline = time.time() + 90
    logs_after = ""
    while time.time() < deadline:
        logs_after = docker("logs", "--tail", "200", "paper-agent-bench-platform-app-1").stdout
        if "Redis coordination probe RECOVERED" in logs_after:
            recovered = True
            recovery_observed = time.time() - recovery_started
            break
        time.sleep(1.0)
    check(recovered, "platform did not log Redis coordination probe RECOVERED after redis start")
    instance_after = platform_instance()
    check(instance_after == instance_before, f"platform container changed/restarted across Redis stop/start: before={instance_before} after={instance_after}")
    redis_status = docker("exec", "paper-agent-bench-redis-1", "redis-cli", "PING")
    check(redis_status.stdout.strip() == "PONG", "redis not healthy after start")
    check("Redis coordination probe DOWN" in logs_after, "expected probe DOWN log during outage")
    check("Redis coordination probe RECOVERED" in logs_after, "expected probe RECOVERED log after restore")
    assert_foreign_unchanged(before_foreign, "UC-03")
    result.update({
        "redisStoppedSeconds": round(stopped_for, 2),
        "stopDurationAtLeast60s": stopped_for >= 60.0,
        "iterations": iteration,
        "requestsTotal": requests,
        "non2xxCount": non_2xx,
        "fiveXxCount": five_xx,
        "healthCheckCount": health_ok,
        "healthNotUp": health_not_up,
        "modelDeploymentsCreatedDuringOutage": len(model_ids_created),
        "modelDeploymentsPersistedInMySql": persisted,
        "modelDeploymentsPersistedSample": model_ids_created[:3],
        "platformDuringOutage": instance_down,
        "platformAfterRecovery": instance_after,
        "containerNotRestarted": instance_after == instance_before,
        "recovered": recovered,
        "recoveryObservedSeconds": round(recovery_observed, 2) if recovery_observed is not None else None,
        "probeDownLogged": "Redis coordination probe DOWN" in logs_after,
        "probeRecoveryLog": "Redis coordination probe RECOVERED",
        "redisPingAfter": redis_status.stdout.strip(),
        "foreignContainersUnchanged": before_foreign,
    })
    return result


# ---------------------------------------------------------------------------------------------
# UC-04: S3 independent client + platform component cross verification
# ---------------------------------------------------------------------------------------------
def phase_uc04() -> dict:
    ensure_env_files()
    before_foreign = snapshot_foreign_containers()
    compose("up", "-d", local=False, timeout=300)
    wait_healthy()
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    report_file = REPORT_DIR / f"s3-{time.strftime('%Y%m%d%H%M%S', time.gmtime())}.json"
    run(["python3", str(S3_SCRIPT), "--json-report", str(report_file)], cwd=ROOT, timeout=900)
    s3 = json.loads(report_file.read_text(encoding="utf-8"))
    assert_foreign_unchanged(before_foreign, "UC-04")
    return {"phase": "uc04", "s3": s3, "reportFile": str(report_file), "foreignContainersUnchanged": before_foreign}


# ---------------------------------------------------------------------------------------------
# UC-06: no Worker started -> platform stays UP, management APIs work, container not restarted
# ---------------------------------------------------------------------------------------------
def phase_uc06() -> dict:
    ensure_env_files()
    before_foreign = snapshot_foreign_containers()
    compose("up", "-d", local=True, timeout=300)
    wait_healthy()
    before = platform_instance()
    ps = docker("ps", "-a", "--format", "{{.Names}}|{{.Image}}|{{.Status}}")
    worker_like = []
    project_containers = []
    for line in ps.stdout.splitlines():
        name, image, status = (line.split("|") + ["", "", ""])[:3]
        if name.startswith("paper-agent-bench-"):
            project_containers.append({"name": name, "image": image, "status": status})
            if "worker" in name.lower():
                worker_like.append(name)
    check(not worker_like, f"unexpected worker container running: {worker_like}")
    check(len(project_containers) == 4, f"expected exactly 4 project containers (no worker): {project_containers}")

    suffix = os.urandom(2).hex()
    case_body = {
        "caseKey": f"C-005UC06-{suffix.upper()}", "title": "UC-06 无 Worker 编辑用例 🧪", "kind": "TASK",
        "corpusRevisionId": "transferattack-wiki@706a2d4", "sourceIds": ["paper-1"],
        "input": "无 Worker 环境编辑草稿", "expectation": {"artifact": "table.tex"}, "rubric": "表格完整 ✅",
    }
    status, draft = admin_request("POST", "/api/v1/admin/benchmark-cases", case_body, expect=201)
    draft_id = draft["benchmarkCaseId"]
    updated_body = dict(case_body)
    updated_body["title"] = "UC-06 无 Worker 编辑保存后标题 🧪"
    status, updated = admin_request("PUT", f"/api/v1/admin/benchmark-cases/{draft_id}", updated_body, expect=200)
    check(updated["title"] == updated_body["title"], "draft edit not persisted")
    checks = []
    for i in range(3):
        health = http_get("/actuator/health")
        check(health[0] == 200 and health[1]["status"] == "UP", f"health not UP in UC-06: {health}")
        _, agents = admin_request("GET", "/api/v1/agents", None, expect=200)
        _, models = admin_request("GET", "/api/v1/admin/model-deployments", None, expect=200)
        _, cases = admin_request("GET", "/api/v1/admin/benchmark-cases", None, expect=200)
        _, suites = admin_request("GET", "/api/v1/admin/benchmark-suites", None, expect=200)
        check(any(c.get("benchmarkCaseId") == draft_id for c in cases.get("items", [])), "edited draft case missing from list")
        checks.append({"iteration": i + 1, "health": 200, "agents": len(agents.get("items", [])),
                       "modelDeployments": len(models.get("items", [])), "cases": len(cases.get("items", [])),
                       "suites": len(suites.get("items", []))})
        time.sleep(1.0)
    after = platform_instance()
    check(after == before, f"platform container restarted/changed during UC-06: before={before} after={after}")
    assert_foreign_unchanged(before_foreign, "UC-06")
    return {"phase": "uc06", "platformBefore": before, "platformAfter": after, "containerNotRestarted": after == before,
            "checks": checks, "projectContainers": project_containers, "workerContainers": worker_like,
            "editedDraftCaseId": draft_id, "foreignContainersUnchanged": before_foreign}


PHASES = {"uc01": phase_uc01, "uc02": phase_uc02, "uc03": phase_uc03, "uc04": phase_uc04, "uc06": phase_uc06}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--phase", default="all", choices=["all", "prepare-env", *PHASES.keys()])
    parser.add_argument("--hold-seconds", type=float, default=65.0)
    parser.add_argument("--report", default="")
    args = parser.parse_args()
    ensure_env_files()
    if args.phase == "prepare-env":
        print("PAPER_AGENT_RELEASE_KEY_2026=" + ensure_signing_key())
        return 0
    names = list(PHASES.keys()) if args.phase == "all" else [args.phase]
    summary: dict = {"startedAtUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "phases": {}}
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    report_path = Path(args.report) if args.report else REPORT_DIR / f"acceptance-{time.strftime('%Y%m%d%H%M%S', time.gmtime())}.json"
    try:
        for name in names:
            print(f"=== running {name} ===", flush=True)
            started = time.time()
            if name == "uc03":
                result = phase_uc03(args.hold_seconds)
            else:
                result = PHASES[name]()
            result["elapsedSeconds"] = round(time.time() - started, 2)
            summary["phases"][name] = result
            print(f"=== {name} PASSED ({result['elapsedSeconds']}s) ===", flush=True)
        summary["ok"] = True
        report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"REPORT={report_path}")
        return 0
    except Exception as exc:
        summary["ok"] = False
        summary["error"] = f"{type(exc).__name__}: {exc}"
        report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"FAILED: {summary['error']}", file=sys.stderr)
        print(f"REPORT={report_path}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
