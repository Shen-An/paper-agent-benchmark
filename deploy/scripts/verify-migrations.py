#!/usr/bin/env python3
"""UC-05 / FR-007 / SC-005 migration verification for specs/005-mysql-compose-deploy.

Scenario A: start a throwaway MySQL 8.4 (pa-005-mig-a-*), migrate to V2 using the packaged
platform JAR with SPRING_FLYWAY_TARGET=2, seed representative legacy rows, snapshot all 12
tables, then boot the full JAR to apply whatever migrations db/schema currently contains.
Asserts Flyway V1/V2 history unchanged, only the dynamically discovered later versions added,
12 tables / 0 foreign keys, zero field-level diff on old data, and HTTP reads of old records.

Scenario B: export an R15-shaped H2 sample (through the real admin API) with H2SampleExportTest,
import it into a fresh MySQL 8.4 (pa-005-mig-b-*), compare row counts/fields/JSON, and publish
a new suite version through the admin API.

Run in WSL from the repository root:
    python3 deploy/scripts/verify-migrations.py
    python3 deploy/scripts/verify-migrations.py --scenario a|b|all
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_DIR = ROOT / "db" / "schema"
APP_DIR = ROOT / "services" / "benchmark-platform" / "platform-app"
APP_JAR = APP_DIR / "target" / "platform-app-0.1.0-SNAPSHOT.jar"
APP_POM = APP_DIR / "pom.xml"
MAVEN_SETTINGS = ROOT / "deploy" / "compose" / "maven-settings.xml"
DOCKER = "/snap/bin/docker" if Path("/snap/bin/docker").exists() else "docker"
JAVA = shutil.which("java") or str(Path.home() / ".local/tools" / "jdk-21.0.13.1+2" / "bin" / "java")
TABLES = [
    "users", "agents", "agent_releases", "model_deployments", "benchmark_cases", "benchmark_suites",
    "benchmark_runs", "benchmark_results", "benchmark_baselines", "feedback", "rsi_experiments", "rsi_rounds",
]
IMPORT_ORDER = ["users", "agents", "agent_releases", "model_deployments", "benchmark_cases", "benchmark_suites"]
JSON_COLUMNS = {
    "agent_releases": ["manifest_json", "capabilities_json"],
    "model_deployments": ["parameters", "endpoint_policy"],
    "benchmark_cases": ["source_refs", "expectation"],
    "benchmark_suites": ["case_ids", "compatible_agents"],
    "benchmark_runs": ["frozen_manifest_json"],
    "benchmark_results": ["evidence_json"],
    "feedback": ["consent_scope"],
    "rsi_experiments": ["budget_json"],
    "rsi_rounds": ["candidate_diff"],
}


class MigrationCheckError(AssertionError):
    pass


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise MigrationCheckError(msg)


def run(cmd, timeout=300, cwd=None, env=None, check_rc=True, input_text=None):
    res = subprocess.run(cmd, cwd=cwd or ROOT, capture_output=True, text=True, timeout=timeout, env=env, input=input_text)
    if check_rc and res.returncode != 0:
        raise MigrationCheckError(f"command failed ({res.returncode}): {' '.join(map(str, cmd))}\nSTDOUT: {res.stdout[-2000:]}\nSTDERR: {res.stderr[-2000:]}")
    return res


def docker(*args, timeout=120, input_text=None):
    args = list(args)
    if input_text is not None and args and args[0] == "exec" and "-i" not in args:
        args.insert(1, "-i")
    return run([DOCKER, *args], timeout=timeout, input_text=input_text)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_port(port: int, timeout: float = 30.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket() as s:
            s.settimeout(0.5)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.3)
    raise MigrationCheckError(f"port {port} did not open within {timeout}s")


class MySqlContainer:
    def __init__(self, prefix: str, label: str):
        self.name = f"{prefix}{os.urandom(3).hex()}"
        self.label = label
        self.password = "mig-" + os.urandom(6).hex()
        self.host_port = free_port()

    def start(self) -> None:
        docker("run", "-d", "--name", self.name, "--label", self.label,
               "-e", f"MYSQL_ROOT_PASSWORD={self.password}",
               "-e", "MYSQL_DATABASE=paper_agent",
               "-e", "MYSQL_USER=paper_agent",
               "-e", f"MYSQL_PASSWORD={self.password}",
               "-p", f"127.0.0.1:{self.host_port}:3306",
               "mysql:8.4", "--character-set-server=utf8mb4", "--collation-server=utf8mb4_unicode_ci",
               "--default-time-zone=+00:00", "--innodb-buffer-pool-size=256M", timeout=120)
        deadline = time.time() + 120
        while time.time() < deadline:
            r = run([DOCKER, "exec", self.name, "mysqladmin", "ping", "-h", "127.0.0.1", "-uroot", f"-p{self.password}", "--silent"], timeout=15, check_rc=False)
            if r.returncode == 0:
                return
            time.sleep(1.0)
        raise MigrationCheckError("temporary MySQL container did not become ready")

    def stop(self) -> None:
        docker("rm", "-f", self.name, timeout=60)

    def jdbc_url(self, database: str = "paper_agent") -> str:
        return (f"jdbc:mysql://127.0.0.1:{self.host_port}/{database}"
                "?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false")

    def query_json_rows(self, table: str, columns: list[str], order_by: list[str]) -> list[dict]:
        expr = ", ".join(f"'{c}', {c}" for c in columns)
        sql = f"SELECT JSON_OBJECT({expr}) FROM {table} ORDER BY {', '.join(order_by)};\n"
        out = docker("exec", "-i", self.name, "mysql", "-uroot", f"-p{self.password}", "--default-character-set=utf8mb4", "-N", "-B", "--raw", "paper_agent", input_text=sql, timeout=60)
        check(out.returncode == 0, f"JSON row query failed for {table}: {out.stderr[-500:]}")
        rows = []
        for line in out.stdout.splitlines():
            if line.strip():
                rows.append(json.loads(line))
        return rows

    def columns(self, table: str) -> list[str]:
        out = docker("exec", "-i", self.name, "mysql", "-uroot", f"-p{self.password}", "-N", "-B", "information_schema",
                     input_text=f"SELECT column_name FROM columns WHERE table_schema='paper_agent' AND table_name='{table}' ORDER BY ordinal_position;\n")
        return [l.strip() for l in out.stdout.splitlines() if l.strip()]

    def pk_columns(self, table: str) -> list[str]:
        sql = ("SELECT k.column_name FROM information_schema.table_constraints c "
               "JOIN information_schema.key_column_usage k ON c.constraint_name=k.constraint_name AND c.table_schema=k.table_schema AND c.table_name=k.table_name "
               f"WHERE c.table_schema='paper_agent' AND c.table_name='{table}' AND c.constraint_type='PRIMARY KEY' ORDER BY k.ordinal_position;\n")
        out = docker("exec", "-i", self.name, "mysql", "-uroot", f"-p{self.password}", "-N", "-B", "information_schema", input_text=sql)
        return [l.strip() for l in out.stdout.splitlines() if l.strip()]

    def execute_sql(self, sql: str) -> None:
        out = docker("exec", "-i", self.name, "mysql", "-uroot", f"-p{self.password}", "--default-character-set=utf8mb4", "paper_agent", input_text=sql, timeout=60)
        check(out.returncode == 0, f"SQL execution failed: {out.stderr[-1000:]}")


class PlatformProcess:
    def __init__(self, container: MySqlContainer, spring_target: str | None, public_key_b64: str, flyway_enabled: bool = True):
        self.container = container
        self.spring_target = spring_target
        self.public_key_b64 = public_key_b64
        self.port = free_port()
        self.proc = None
        self.log_file = None
        self.flyway_enabled = flyway_enabled

    def start(self, wait_up: bool = True) -> None:
        env = os.environ.copy()
        env.update({
            "JAVA_TOOL_OPTIONS": "-Xmx384m",
            "DB_URL": self.container.jdbc_url(),
            "DB_USERNAME": "paper_agent",
            "DB_PASSWORD": self.container.password,
            "DB_DRIVER": "com.mysql.cj.jdbc.Driver",
            "FLYWAY_ENABLED": "true" if self.flyway_enabled else "false",
            "SERVER_ADDRESS": "127.0.0.1",
            "SERVER_PORT": str(self.port),
            "REDIS_HOST": "127.0.0.1",
            "REDIS_PORT": str(free_port()),
            "S3_ENABLED": "false",
            "PAPER_AGENT_DEV_HEADER_AUTH": "true",
            "PAPER_AGENT_RELEASE_KEY_2026": self.public_key_b64,
            "PAPER_AGENT_CORPUS_STORE_DIR": "/home/shenan/paper-agent-corpora",
        })
        if self.spring_target is not None:
            env["SPRING_FLYWAY_TARGET"] = self.spring_target
        self.log_file = tempfile.NamedTemporaryFile(prefix="pa-005-mig-jar-", suffix=".log", delete=False)
        self.proc = subprocess.Popen([JAVA, "-jar", str(APP_JAR)], cwd=ROOT, env=env, stdout=self.log_file, stderr=subprocess.STDOUT, text=True)
        if wait_up:
            self.wait_health(timeout=90)

    def wait_health(self, timeout: float = 90.0) -> None:
        deadline = time.time() + timeout
        last = ""
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise MigrationCheckError(f"platform JAR exited early ({self.proc.returncode}):\n{self.logs()[-3000:]}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/actuator/health", timeout=3) as resp:
                    body = resp.read().decode("utf-8")
                    last = body
                    if resp.status == 200 and json.loads(body).get("status") == "UP":
                        return
            except Exception as ex:
                last = str(ex)
            time.sleep(0.5)
        raise MigrationCheckError(f"platform JAR did not become healthy: {last}\n{self.logs()[-3000:]}")

    def logs(self) -> str:
        if self.log_file is None:
            return ""
        try:
            return Path(self.log_file.name).read_text(encoding="utf-8", errors="replace")
        except Exception:
            return ""

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        if self.log_file is not None:
            self.log_file.close()
            try:
                os.unlink(self.log_file.name)
            except Exception:
                pass

    def request(self, method: str, path: str, body=None, headers=None, timeout=15):
        req_headers = {"Accept": "application/json", "X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}
        if headers:
            req_headers.update(headers)
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method, headers=req_headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, json.loads(raw) if raw.strip() else None
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", "replace")
            try:
                return err.code, json.loads(raw)
            except Exception:
                return err.code, raw


def discover_migrations() -> list[tuple[int, str]]:
    """Dynamically discovers db/schema/V*.sql so a later V003 is validated without edits."""
    found = []
    for path in sorted(SCHEMA_DIR.glob("V*.sql")):
        m = re.match(r"V(\d+)__", path.name)
        if m:
            found.append((int(m.group(1)), path.name))
    return sorted(found)


def schema_columns_from_v001() -> dict[str, list[str]]:
    text = (SCHEMA_DIR / "V001__initial_schema.sql").read_text(encoding="utf-8")
    result: dict[str, list[str]] = {}
    for match in re.finditer(r"CREATE TABLE (\w+) \((.*?)\n\);", text, re.S):
        table = match.group(1)
        cols = []
        for line in match.group(2).splitlines():
            line = line.strip()
            if not line or line.startswith("--"):
                continue
            m = re.match(r"(\w+)\s+(VARCHAR|CHAR|TEXT|JSON|DATETIME|TINYINT|INT|DECIMAL)", line)
            if m:
                cols.append(m.group(1))
        result[table] = cols
    return result


def generate_signing_key() -> tuple[Path, str]:
    d = Path(tempfile.mkdtemp(prefix="pa-005-mig-key-"))
    priv = d / "key.pem"
    der = d / "pub.der"
    run(["openssl", "ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", str(priv)])
    run(["openssl", "pkey", "-in", str(priv), "-pubout", "-outform", "DER", "-out", str(der)])
    return priv, base64.b64encode(der.read_bytes()).decode("ascii")


def der_to_p1363(der: bytes) -> bytes:
    idx = 1
    if der[idx] & 0x80:
        idx += 1 + (der[idx] & 0x7F)
    else:
        idx += 1
    parts = []
    for _ in range(2):
        idx += 1
        length = der[idx]
        idx += 1
        val = der[idx:idx + length].lstrip(b"\x00")
        idx += length
        parts.append(val.rjust(48, b"\x00"))
    return b"".join(parts)


def sign_manifest(priv: Path, manifest: dict) -> str:
    canonical = json.dumps(manifest, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    canonical_file = priv.parent / "manifest.json"
    sig_file = priv.parent / "manifest.sig"
    canonical_file.write_bytes(canonical)
    run(["openssl", "dgst", "-sha384", "-sign", str(priv), "-out", str(sig_file), str(canonical_file)])
    p1363 = der_to_p1363(sig_file.read_bytes())
    check(len(p1363) == 96, "unexpected ECDSA signature length")
    return base64.urlsafe_b64encode(p1363).decode("ascii").rstrip("=")


def sql_literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value).replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "\\r").replace("\x00", "")
    return "'" + text + "'"


def escape_sql_value(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value).replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "\\r").replace("\x1a", "")
    return "'" + text + "'"


def ensure_jar() -> None:
    if APP_JAR.exists() and APP_JAR.stat().st_size > 1_000_000:
        return
    print("[build] packaged platform-app JAR missing; running mvn package -DskipTests ...", flush=True)
    run(["flock", "-w", "1800", "/tmp/pa-mvn-global.lock", "mvn", "-B", "-q", "-s", str(MAVEN_SETTINGS),
         "-f", str(APP_POM), "package", "-DskipTests"], timeout=900)


def scenario_a() -> dict:
    ensure_jar()
    migrations = discover_migrations()
    later = [(v, n) for v, n in migrations if v > 2]
    print(f"[scenario A] discovered migrations: {migrations}; expected later versions: {later}", flush=True)
    container = MySqlContainer("pa-005-mig-a-", "paper-agent.test=005-mig-a")
    priv, pub = generate_signing_key()
    result: dict = {"scenario": "A", "migrationFiles": [n for _, n in migrations], "expectedLaterVersions": [v for v, _ in later]}
    proc1 = proc2 = None
    try:
        container.start()
        result["mysqlVersion"] = docker("exec", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "-e", "SELECT VERSION();").stdout.strip()

        # 1. Migrate to V2 only using packaged JAR with SPRING_FLYWAY_TARGET=2.
        proc1 = PlatformProcess(container, "2", pub)
        proc1.start()
        health1 = proc1.request("GET", "/actuator/health", headers={"X-Paper-Agent-User": "", "X-Paper-Agent-Role": ""})
        result["step1Health"] = health1
        flyway_v2 = container.query_json_rows("flyway_schema_history", ["installed_rank", "version", "description", "type", "script", "checksum", "success"], ["installed_rank"])
        check([r["version"] for r in flyway_v2] == ["001", "002"], f"expected only V001/V002 in flyway history after target=2, got {flyway_v2}")
        proc1.stop(); proc1 = None

        # 2. Seed representative legacy data directly with SQL (signed release manifest is canonical JSON).
        manifest = {
            "agentKey": "paper-agent", "releaseId": "paper-agent@0.4.3-legacy", "version": "0.4.3-legacy",
            "bundleDigest": "a" * 64, "evalImageDigest": "b" * 64, "capabilities": ["paper-qa"],
            "contractVersion": "1.0", "compatibility": {"dsh": ">=0.2.2-rc.5"}, "signingKeyId": "release-key-2026",
        }
        canonical = json.dumps(manifest, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        manifest_sha = __import__("hashlib").sha256(canonical.encode("utf-8")).hexdigest()
        signature = sign_manifest(priv, manifest)
        legacy_sql = f"""
INSERT INTO agent_releases (id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest, contract_version, capabilities_json, signature, signing_key_id, published_by, published_at, notes, created_at, updated_at, deleted_at)
VALUES ('paper-agent@0.4.3-legacy', 'paper-agent', '0.4.3-legacy', {escape_sql_value(canonical)}, '{manifest_sha}', '{'a' * 64}', '{'b' * 64}', '1.0', '["paper-qa"]', {escape_sql_value(signature)}, 'release-key-2026', 'admin', '2026-01-02 03:04:05.123456', '旧版本发布 ✅', '2026-01-02 03:04:05.123456', '2026-01-02 03:04:05.123456', NULL);
UPDATE agents SET active_release_id = 'paper-agent@0.4.3-legacy', updated_at = '2026-01-02 03:04:05.123456' WHERE agent_key = 'paper-agent';
INSERT INTO model_deployments (id, display_name, provider, model_id, model_mode, revision_label, revision_status, fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at, deleted_at)
VALUES ('md-legacy-1', '旧模型部署 🧪 中文', 'local', 'local-legacy', 'LOCAL_ENDPOINT', 'UNPINNED', 'UNPINNED', NULL, '{{"temperature":0,"max_tokens":1024,"note":"中文参数"}}', '{{"baseUrl":"http://127.0.0.1:18099/v1","loopback":true}}', 1, '2026-01-02 03:04:05.234567', '2026-01-02 03:04:05.234567', NULL);
INSERT INTO benchmark_cases (id, case_key, version, title, case_type, status, corpus_rev, source_refs, prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason, created_at, updated_at, deleted_at)
VALUES ('C-LEGACY-1@v1', 'C-LEGACY-1', 'v1', '旧用例一 🧪', 'QA', 'APPROVED', 'transferattack-wiki@706a2d4', '["paper-1#table-2"]', '请核对表格数值（中文 🚀）', '{{"points":["16/255","ResNet-50"]}}', '数值正确 ✅', 'admin', 'admin', '2026-01-02 03:04:05.345678', '旧审核通过', '2026-01-02 03:04:05.300000', '2026-01-02 03:04:05.345678', NULL),
       ('C-LEGACY-2@v1', 'C-LEGACY-2', 'v1', '旧用例二 🔬', 'CITATION_CHECK', 'APPROVED', 'transferattack-wiki@706a2d4', '["paper-2#section-3"]', '核对引用是否支持该主张', '{{"citations":["paper-2"]}}', '引用成立 ✅', 'admin', 'admin', '2026-01-02 03:04:05.456789', '旧审核通过二', '2026-01-02 03:04:05.400000', '2026-01-02 03:04:05.456789', NULL);
INSERT INTO benchmark_suites (id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids, compatible_agents, published_by, published_at, created_at, updated_at, deleted_at)
VALUES ('SV-2026-01-02-v1', 'SV-2026-01-02', 1, '旧评测集 🧪', '旧数据回归', 'REGRESSION', 'transferattack-wiki@706a2d4', '["C-LEGACY-1@v1","C-LEGACY-2@v1"]', '["paper-agent"]', 'admin', '2026-01-02 03:04:05.567890', '2026-01-02 03:04:05.567890', '2026-01-02 03:04:05.567890', NULL);
INSERT INTO benchmark_runs (id, agent_key, agent_release_id, run_purpose, suite_id, model_deployment_id, corpus_rev, runtime_profile_digest, evaluator_version, frozen_manifest_json, status, created_by, created_at, started_at, finished_at, updated_at, deleted_at)
VALUES ('run-legacy-1', 'paper-agent', 'paper-agent@0.4.3-legacy', 'REGRESSION', 'SV-2026-01-02-v1', 'md-legacy-1', 'transferattack-wiki@706a2d4', '{'d' * 64}', 'eval-v1', '{{"suiteId":"SV-2026-01-02-v1","frozen":true}}', 'QUEUED', 'admin', '2026-01-02 03:04:05.678901', NULL, NULL, '2026-01-02 03:04:05.678901', NULL);
"""
        container.execute_sql(legacy_sql)

        # 3. Snapshot legacy rows field-by-field (old columns only, all 12 tables).
        old_columns = schema_columns_from_v001()
        pk_map = {t: container.pk_columns(t) for t in TABLES}
        before = {}
        for table in TABLES:
            cols = [c for c in old_columns.get(table, []) if c in container.columns(table)]
            check(bool(cols), f"V001 column list missing for {table}")
            before[table] = container.query_json_rows(table, cols, pk_map[table])
        result["rowCountsBefore"] = {t: len(rows) for t, rows in before.items()}

        # 4. Boot full JAR without target limit so Flyway applies whatever later migrations exist.
        proc2 = PlatformProcess(container, None, pub)
        proc2.start()
        flyway_after = container.query_json_rows("flyway_schema_history", ["installed_rank", "version", "description", "type", "script", "checksum", "success"], ["installed_rank"])
        result["flywayBefore"] = flyway_v2
        result["flywayAfter"] = flyway_after
        history_v12_after = [r for r in flyway_after if r["version"] in ("001", "002")]
        check(len(history_v12_after) == 2, f"V1/V2 history rows changed: {flyway_after}")
        for old_row, new_row in zip(flyway_v2, history_v12_after):
            check(old_row["version"] == new_row["version"] and old_row["checksum"] == new_row["checksum"]
                  and old_row["success"] == new_row["success"] and old_row["script"] == new_row["script"],
                  f"V1/V2 history changed: before={old_row} after={new_row}")
        expected_versions = ["001", "002"] + [f"{v:03d}" for v, _ in later]
        check([r["version"] for r in flyway_after] == expected_versions, f"unexpected flyway versions after upgrade: {[r['version'] for r in flyway_after]} expected {expected_versions}")
        for r in flyway_after:
            check(r["success"] == 1, f"flyway migration not successful: {r}")
        if later:
            added = [r for r in flyway_after if r["version"] not in ("001", "002")]
            check([r["version"] for r in added] == [f"{v:03d}" for v, _ in later], f"unexpected added migrations: {added}")
            result["addedMigrations"] = [{"version": r["version"], "script": r["script"], "success": r["success"]} for r in added]
        else:
            result["addedMigrations"] = []
            result["note"] = "db/schema currently only contains V001/V002; Flyway history keeps 1,2 unchanged and validates. Script will auto-assert V003 when 008 adds it."

        # 5. Metadata, row counts, field-by-field diff (old columns), new-column defaults.
        table_rows = docker("exec", "-i", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "information_schema",
                            input_text="SELECT LOWER(table_name) FROM tables WHERE table_schema='paper_agent' ORDER BY table_name;\n").stdout.split()
        business = sorted(t for t in table_rows if t != "flyway_schema_history")
        check(business == sorted(TABLES), f"business tables after upgrade mismatch: {business}")
        fk = int(docker("exec", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "information_schema",
                        input_text="SELECT COUNT(*) FROM table_constraints WHERE table_schema='paper_agent' AND constraint_type='FOREIGN KEY';\n").stdout.strip())
        check(fk == 0, f"foreign keys found after upgrade: {fk}")
        diffs = []
        compared_fields = 0
        new_columns_report = {}
        for table in TABLES:
            cols_before = [c for c in old_columns.get(table, []) if c in container.columns(table)]
            rows_after = container.query_json_rows(table, cols_before, pk_map[table])
            check(len(rows_after) == len(before[table]), f"row count changed for {table}: before={len(before[table])} after={len(rows_after)}")
            for rb, ra in zip(before[table], rows_after):
                for col in cols_before:
                    compared_fields += 1
                    if rb.get(col) != ra.get(col):
                        diffs.append({"table": table, "column": col, "key": {pk: rb.get(pk) for pk in pk_map[table]}, "before": rb.get(col), "after": ra.get(col)})
            extra_cols = [c for c in container.columns(table) if c not in old_columns.get(table, [])]
            if extra_cols:
                extra_report = []
                for c in extra_cols:
                    val_rows = docker("exec", "-i", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "paper_agent",
                                      input_text=f"SELECT JSON_ARRAY({c}) FROM {table} ORDER BY {', '.join(pk_map[table])};\n").stdout.splitlines()
                    col_meta = docker("exec", "-i", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "information_schema",
                                      input_text=f"SELECT column_default, is_nullable, data_type FROM columns WHERE table_schema='paper_agent' AND table_name='{table}' AND column_name='{c}';\n").stdout.strip()
                    extra_report.append({"column": c, "definition": col_meta, "valuesPerRow": [json.loads(v) for v in val_rows if v.strip()]})
                new_columns_report[table] = extra_report
        check(not diffs, f"legacy field diff not zero: {diffs[:5]}")
        result.update({
            "businessTableCount": len(business), "foreignKeyCount": fk,
            "comparedFields": compared_fields, "fieldDiffs": len(diffs),
            "rowCountsAfter": {t: len(container.query_json_rows(t, pk_map[t], pk_map[t])) for t in TABLES},
            "newColumnsReport": new_columns_report,
        })

        # 6. HTTP reads of legacy records through the full JAR.
        checks_http = {}
        for name, method, path, expected in [
            ("model", "GET", "/api/v1/admin/model-deployments/md-legacy-1", 200),
            ("case1", "GET", "/api/v1/admin/benchmark-cases/C-LEGACY-1@v1", 200),
            ("case2", "GET", "/api/v1/admin/benchmark-cases/C-LEGACY-2@v1", 200),
            ("suite", "GET", "/api/v1/admin/benchmark-suites/SV-2026-01-02-v1", 200),
            ("agent", "GET", "/api/v1/admin/agents", 200),
            ("publicAgents", "GET", "/api/v1/agents", 200),
            ("casesList", "GET", "/api/v1/admin/benchmark-cases", 200),
            ("suitesList", "GET", "/api/v1/admin/benchmark-suites", 200),
        ]:
            status, body = proc2.request(method, path)
            check(status == expected, f"HTTP {path} expected {expected}, got {status}: {str(body)[:300]}")
            checks_http[name] = {"status": status}
            if name == "model":
                check(body["id"] == "md-legacy-1" and body["displayName"] == "旧模型部署 🧪 中文", f"legacy model mismatch: {body}")
                check(body["parametersJson"] and json.loads(body["parametersJson"])["note"] == "中文参数", f"legacy parameters JSON mismatch: {body}")
            if name == "case1":
                check(body["title"] == "旧用例一 🧪" and body["status"] == "APPROVED" and body["expectation"]["points"][0] == "16/255", f"legacy case1 mismatch: {body}")
            if name == "case2":
                check(body["title"] == "旧用例二 🔬" and body["status"] == "APPROVED", f"legacy case2 mismatch: {body}")
            if name == "suite":
                check(body["name"] == "旧评测集 🧪" and len(body["cases"]) == 2 and body["versionNo"] == 1, f"legacy suite mismatch: {body}")
            if name == "publicAgents":
                check(any(a.get("agentKey") == "paper-agent" and a.get("activeReleaseId") == "paper-agent@0.4.3-legacy" for a in body.get("items", [])), f"legacy public agent mismatch: {body}")
        result["httpChecks"] = checks_http
        result["ok"] = True
        return result
    finally:
        if proc1 is not None:
            proc1.stop()
        if proc2 is not None:
            proc2.stop()
        container.stop()
        shutil.rmtree(priv.parent, ignore_errors=True)


def decode_sample_value(table: str, column: str, value):
    """H2 JSON columns were bound as quoted strings and come back Base64 encoded in the export;
    decode them to plain JSON text so MySQL JSON columns receive a JSON document."""
    if value is None:
        return None
    if table in JSON_COLUMNS and column in JSON_COLUMNS[table] and isinstance(value, str):
        try:
            decoded_text = base64.b64decode(value, validate=True).decode("utf-8")
            inner = json.loads(decoded_text)
            if isinstance(inner, str):
                inner = json.loads(inner)
            return json.dumps(inner, ensure_ascii=False, separators=(", ", ": "))
        except Exception:
            return value
    return value


def scenario_b() -> dict:
    ensure_jar()
    result: dict = {"scenario": "B"}
    workdir = Path(tempfile.mkdtemp(prefix="pa-005-mig-h2-"))
    container = MySqlContainer("pa-005-mig-b-", "paper-agent.test=005-mig-b")
    priv, pub = generate_signing_key()
    proc = PlatformProcess(container, None, pub)
    try:
        # 1. Export R15-shaped sample from H2 (in-memory, MySQL mode) through the real admin API.
        run(["flock", "-w", "1800", "/tmp/pa-mvn-global.lock", "mvn", "-B", "-q", "-s", str(MAVEN_SETTINGS),
             "-f", str(APP_POM), "test", "-Dtest=H2SampleExportTest", "-DfailIfNoTests=true", "-DpaperAgent.it.mysql=false",
             f"-DpaperAgent.export.dir={workdir}"], timeout=600)
        sample_file = workdir / "h2-sample.json"
        check(sample_file.exists(), "H2 sample export was not produced")
        sample = json.loads(sample_file.read_text(encoding="utf-8"))
        tables = sample["tables"]
        result["h2SampleFile"] = str(sample_file)
        result["h2RowCounts"] = {t: len(rows) for t, rows in tables.items()}

        # 2. Fresh MySQL 8.4 with Flyway applied by the packaged JAR (V001+V002+later).
        container.start()
        result["mysqlVersion"] = docker("exec", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "-e", "SELECT VERSION();").stdout.strip()
        proc.start()
        proc.stop()
        check(int(docker("exec", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "paper_agent",
                         input_text="SELECT COUNT(*) FROM users;\n").stdout.strip()) == 2, "target MySQL seed users missing")
        # Remove seed rows for tables we are about to import so the imported H2 rows are compared exactly.
        # agents is seeded with the same paper-agent row; delete it and re-import from the H2 export.
        container.execute_sql("SET FOREIGN_KEY_CHECKS=0; DELETE FROM users; DELETE FROM agents; SET FOREIGN_KEY_CHECKS=1;")

        # 3. Import in logical dependency order: users -> agents -> agent_releases -> model_deployments -> benchmark_cases -> benchmark_suites.
        imported_counts = {}
        typed_timestamp = {"created_at", "updated_at", "deleted_at", "published_at", "reviewed_at", "started_at", "finished_at",
                           "set_at", "revoked_at", "adopted_at", "rolled_back_at"}
        statements = []
        for table in IMPORT_ORDER:
            rows = tables.get(table, [])
            columns = container.columns(table)
            for row in rows:
                values = []
                for col in columns:
                    value = row.get(col)
                    decoded = decode_sample_value(table, col, value)
                    if value is None:
                        values.append("NULL")
                    elif col in typed_timestamp:
                        values.append(f"'{str(value).replace('T', ' ').replace('Z', '')}'")
                    else:
                        values.append(escape_sql_value(decoded))
                statements.append(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join(values)});")
            imported_counts[table] = len(rows)
        sql_file = workdir / "import.sql"
        sql_file.write_text("SET NAMES utf8mb4;\n" + "\n".join(statements) + "\n", encoding="utf-8")
        out = docker("exec", "-i", container.name, "mysql", "-uroot", f"-p{container.password}", "--default-character-set=utf8mb4", "paper_agent", input_text=sql_file.read_text(encoding="utf-8"), timeout=120)
        check(out.returncode == 0, f"scenario B import failed: {out.stderr[-1500:]}")
        result["importedCounts"] = imported_counts

        # 4. Field-level comparison for all 12 tables (imported table rows vs H2 export).
        diff_rows = []
        compared_fields = 0
        compared_rows = 0
        for table in TABLES:
            rows_expected = tables.get(table, [])
            if not rows_expected:
                count = int(docker("exec", container.name, "mysql", "-uroot", f"-p{container.password}", "-N", "-B", "paper_agent",
                                   input_text=f"SELECT COUNT(*) FROM {table};\n").stdout.strip())
                check(count == 0, f"unexpected rows in {table}: expected 0 got {count}")
                continue
            pk = container.pk_columns(table)
            cols = container.columns(table)
            actual_rows = container.query_json_rows(table, cols, pk)
            check(len(actual_rows) == len(rows_expected), f"row count mismatch for {table}: expected {len(rows_expected)} actual {len(actual_rows)}")
            expected_by_pk = {tuple(str(r.get(c)) for c in pk): r for r in rows_expected}
            for actual in actual_rows:
                key = tuple(str(actual.get(c)) for c in pk)
                expected = expected_by_pk.get(key)
                compared_rows += 1
                if expected is None:
                    diff_rows.append({"table": table, "pk": key, "issue": "unexpected row"})
                    continue
                for col in cols:
                    compared_fields += 1
                    exp = expected.get(col)
                    act = actual.get(col)
                    if col in ("created_at", "updated_at", "deleted_at", "published_at", "reviewed_at", "started_at", "finished_at"):
                        exp_norm = str(exp).replace("T", " ").replace("Z", "") if exp is not None else None
                        act_norm = str(act).replace("T", " ").replace("Z", "") if act is not None else None
                        if exp_norm != act_norm:
                            diff_rows.append({"table": table, "pk": key, "column": col, "expected": exp_norm, "actual": act_norm})
                    elif table in JSON_COLUMNS and col in JSON_COLUMNS[table]:
                        exp_json = json.loads(decode_sample_value(table, col, exp)) if isinstance(exp, str) else exp
                        act_json = json.loads(act) if isinstance(act, str) else act
                        if exp_json != act_json:
                            diff_rows.append({"table": table, "pk": key, "column": col, "expected": exp_json, "actual": act_json})
                    else:
                        exp_val = exp
                        act_val = act
                        if isinstance(act_val, (int, float)) and isinstance(exp_val, (int, float)):
                            if float(act_val) != float(exp_val):
                                diff_rows.append({"table": table, "pk": key, "column": col, "expected": exp_val, "actual": act_val})
                        elif str(exp_val) != str(act_val):
                            diff_rows.append({"table": table, "pk": key, "column": col, "expected": exp_val, "actual": act_val})
        check(not diff_rows, f"scenario B field/JSON diffs: {diff_rows[:5]}")
        result.update({"comparedRows": compared_rows, "comparedFields": compared_fields, "fieldDiffs": len(diff_rows)})

        # 5. Post-import API checks + publishing a new frozen suite version on MySQL.
        proc = PlatformProcess(container, None, pub)
        proc.start()
        api_checks = {}
        for name, path, expected in [
            ("model", "/api/v1/admin/model-deployments/md-h2-sample-1", 200),
            ("case1", "/api/v1/admin/benchmark-cases/C-H2-SAMPLE-1@v1", 200),
            ("case2", "/api/v1/admin/benchmark-cases/C-H2-SAMPLE-2@v1", 200),
            ("suite", "/api/v1/admin/benchmark-suites/SV-2026-12-24-v0", 200),
            ("suiteV1", "/api/v1/admin/benchmark-suites/SV-2026-12-24-v1", 200),
            ("agent", "/api/v1/admin/agents", 200),
            ("publicAgents", "/api/v1/agents", 200),
            ("casesList", "/api/v1/admin/benchmark-cases", 200),
            ("suitesList", "/api/v1/admin/benchmark-suites", 200),
            ("modelsList", "/api/v1/admin/model-deployments", 200),
        ]:
            status, body = proc.request("GET", path)
            check(status == expected, f"scenario B HTTP {path} expected {expected}, got {status}: {str(body)[:300]}")
            api_checks[name] = status
            if name == "model":
                check(body["displayName"] == "H2 样本模型 🧪" and json.loads(body["parametersJson"])["note"] == "中文参数", f"scenario B model mismatch: {body}")
            if name == "case1":
                check(body["title"] == "H2 样本用例 1 🧪" and body["status"] == "APPROVED" and body["expectation"]["points"][1] == "ResNet-50", f"scenario B case1 mismatch: {body}")
            if name == "suite":
                check(body["name"] == "H2 样本评测集 🧪" and body["status"] == "DRAFT" and len(body["cases"]) == 0, f"scenario B draft suite mismatch: {body}")
            if name == "suiteV1":
                check(body["name"] == "H2 样本评测集 🧪" and body["status"] == "PUBLISHED" and len(body["cases"]) == 2 and body["versionNo"] == 1, f"scenario B published suite mismatch: {body}")
            if name == "publicAgents":
                check(any(a.get("agentKey") == "paper-agent" and a.get("activeReleaseId") == "paper-agent@0.4.4-h2-sample" for a in body.get("items", [])), f"scenario B public agent mismatch: {body}")

        # Publish a new frozen version of the imported suite (v0 -> v2? next max version + 1).
        status, published = proc.request("POST", "/api/v1/admin/benchmark-suites/SV-2026-12-24-v0/versions", {
            "purpose": "REGRESSION", "corpusRevisionId": "transferattack-wiki@706a2d4",
            "caseIds": ["C-H2-SAMPLE-1@v1", "C-H2-SAMPLE-2@v1"], "compatibleAgents": ["paper-agent"],
        })
        check(status == 201 and published["status"] == "PUBLISHED", f"scenario B new suite version publish failed: {status} {published}")
        api_checks["publishNewSuiteVersion"] = {"status": status, "id": published["benchmarkSuiteId"], "versionNo": published["versionNo"]}
        result["apiChecks"] = api_checks
        result["newSuiteVersionId"] = published["benchmarkSuiteId"]
        result["ok"] = True
        return result
    finally:
        # proc may be the same variable reused; stopping twice is harmless.
        try:
            proc.stop()
        except Exception:
            pass
        container.stop()
        shutil.rmtree(workdir, ignore_errors=True)
        shutil.rmtree(priv.parent, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scenario", default="all", choices=["all", "a", "b"])
    parser.add_argument("--report", default="")
    args = parser.parse_args()
    out: dict = {"startedAtUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    report_path = Path(args.report) if args.report else Path.home() / ".cache" / "pa-005-verify" / f"migrations-{time.strftime('%Y%m%d%H%M%S', time.gmtime())}.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        if args.scenario in ("all", "a"):
            out["scenarioA"] = scenario_a()
        if args.scenario in ("all", "b"):
            out["scenarioB"] = scenario_b()
        out["ok"] = True
    except Exception as exc:
        out["ok"] = False
        out["error"] = f"{type(exc).__name__}: {exc}"
        import traceback
        out["traceback"] = traceback.format_exc()
        print(f"FAILED: {out['error']}", file=sys.stderr)
        print(out["traceback"], file=sys.stderr)
    report_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"REPORT={report_path}")
    print(json.dumps({k: v for k, v in out.items() if k not in ("scenarioA", "scenarioB")}, ensure_ascii=False))
    if out.get("scenarioA"):
        a = out["scenarioA"]
        print(json.dumps({"scenarioA": {k: a.get(k) for k in ["ok", "mysqlVersion", "migrationFiles", "expectedLaterVersions", "addedMigrations", "businessTableCount", "foreignKeyCount", "comparedFields", "fieldDiffs", "rowCountsBefore", "rowCountsAfter", "httpChecks"]}}, ensure_ascii=False))
    if out.get("scenarioB"):
        b = out["scenarioB"]
        print(json.dumps({"scenarioB": {k: b.get(k) for k in ["ok", "mysqlVersion", "h2RowCounts", "importedCounts", "comparedRows", "comparedFields", "fieldDiffs", "apiChecks", "newSuiteVersionId"]}}, ensure_ascii=False))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
