#!/usr/bin/env python3
"""Reusable end-to-end verification for 008 (R16 benchmark run execution) on the real Compose eval stack.

Usage (from repo root inside WSL with tools env sourced):
  python3 deploy/scripts/verify-benchmark-runs-e2e.py

Prerequisites:
  - Compose stack started with docker-compose.yml + docker-compose.local.yml + docker-compose.eval.yml
  - deploy/compose/.env contains PAPER_AGENT_WORKER_TOKEN and PAPER_AGENT_RELEASE_KEY_2026 matching
    /home/shenan/.cache/pa-008-e2e-keys/release-p384-private.pk8.b64
  - /corpora host directory contains snapshot <vendor/transferattack-wiki.lock.json commit>/wiki/index.md
"""
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

REPO = pathlib.Path(__file__).resolve().parents[2]
BASE_URL = os.environ.get("E2E_PLATFORM_URL", "http://127.0.0.1:18080").rstrip("/")
STUB_URL = os.environ.get("E2E_MODEL_STUB_URL", "http://127.0.0.1:18099").rstrip("/")
def _default_corpus_rev():
    """默认跟随 vendor/transferattack-wiki.lock.json 的语料修订（服务器快照目录需同名存在）；可用 E2E_CORPUS_REV 覆盖。"""
    try:
        lock = json.loads((REPO / "vendor/transferattack-wiki.lock.json").read_text(encoding="utf-8"))
        return lock["commit"]
    except Exception:
        return "d34620c9b4553320dbc8cdff7209536d16b19d33"


CORPUS_REV = os.environ.get("E2E_CORPUS_REV") or _default_corpus_rev()
CORPUS_HOST_DIR = pathlib.Path(os.environ.get("E2E_CORPUS_HOST_DIR", "/home/shenan/paper-agent-corpora"))
def _default_worker_token():
    if os.environ.get("PAPER_AGENT_WORKER_TOKEN"):
        return os.environ["PAPER_AGENT_WORKER_TOKEN"]
    env_file = REPO / "deploy/compose/.env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith("PAPER_AGENT_WORKER_TOKEN="):
                val = line.split("=", 1)[1].strip()
                if val:
                    return val
    raise RuntimeError("PAPER_AGENT_WORKER_TOKEN not set in environment or deploy/compose/.env")


WORKER_TOKEN = _default_worker_token()
KEY_DIR = pathlib.Path(os.environ.get("E2E_KEY_DIR", "/home/shenan/.cache/pa-008-e2e-keys"))
PRIV_KEY_FILE = KEY_DIR / "release-p384-private.pk8.b64"
FIXTURE_TOOL = REPO / "specs/008-benchmark-run-execution/verification-assets/ReleaseFixtureTool.java"
SEED_OUT = pathlib.Path("/home/shenan/.cache/pa-008-e2e/seed.json")

WORKER_CONTAINER = "paper-agent-bench-benchmark-worker-1"
PLATFORM_CONTAINER = "paper-agent-bench-platform-app-1"
BUNDLE_DIGEST = None

ADMIN_HEADERS = {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}

results_log = []


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    results_log.append(line)


def ok(name, detail=""):
    msg = f"PASS {name}" + (f" — {detail}" if detail else "")
    print(msg, flush=True)
    results_log.append(msg)


def req(method, url, body=None, headers=None, timeout=30):
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
        else:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
    r = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read()
            ct = resp.headers.get("content-type", "")
            parsed = json.loads(raw.decode("utf-8")) if raw and "json" in ct else raw
            return resp.status, dict(resp.headers), parsed
    except urllib.error.HTTPError as e:
        raw = e.read()
        ct = e.headers.get("content-type", "") if e.headers else ""
        try:
            parsed = json.loads(raw.decode("utf-8")) if raw and ("json" in ct or raw[:1] in (b"{", b"[")) else raw
        except Exception:
            parsed = raw
        return e.code, dict(e.headers or {}), parsed
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as net_exc:
        return 0, {"x-e2e-net-error": str(net_exc)}, None


def api(method, path, body=None, expect=None, who="admin", bearer=None):
    hdrs = {}
    if bearer:
        hdrs["Authorization"] = f"Bearer {bearer}"
    elif who == "admin":
        hdrs.update(ADMIN_HEADERS)
    elif who == "user":
        hdrs.update({"X-Paper-Agent-User": "researcher-e2e", "X-Paper-Agent-Role": "USER"})
    for attempt in range(8 if method == "GET" else 1):
        st, headers, payload = req(method, BASE_URL + path, body=body, headers=hdrs)
        if st != 0:
            break
        time.sleep(1)
    if expect is not None:
        allowed = expect if isinstance(expected := expect, (list, tuple, set)) else [expect]
        assert st in allowed, f"{method} {path} expected {expect} got {st}: {str(payload)[:800]}"
    return st, headers, payload


def stub(method, path, body=None, expect=200):
    st, _, payload = req(method, STUB_URL + path, body=body)
    assert st == expect, f"stub {method} {path} expected {expect} got {st}: {payload}"
    return payload


def docker(*args, check=True):
    r = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=120)
    if check and r.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args)} failed: {r.stderr}\n{r.stdout}")
    return r.stdout.strip()


def compose_worker_container():
    out = docker("ps", "-aq", "--filter", "name=paper-agent-bench-benchmark-worker")
    cid = out.splitlines()[0] if out else ""
    return cid or WORKER_CONTAINER


def image_id_hex(ref="paper-agent-sandbox:0.4.0-rc.2"):
    raw = docker("image", "inspect", ref, "--format", "{{.Id}}")
    return raw.split(":", 1)[1] if raw.startswith("sha256:") else raw


def sandbox_bundle_digest(ref="paper-agent-sandbox:0.4.0-rc.2"):
    value = docker("image", "inspect", ref, "--format",
                   '{{index .Config.Labels "paper-agent.bundle-digest"}}')
    if not value or value == "<no value>" or len(value) != 64:
        raise AssertionError(f"sandbox image missing paper-agent.bundle-digest label: {ref} -> {value}")
    return value


def register_release(image_digest_hex):
    tag = uuid.uuid4().hex[:6]
    rid = f"paper-agent@0.4.3-e2e-{tag}"
    ver = f"0.4.3-e2e-{tag}"
    work = pathlib.Path("/home/shenan/.cache/pa-008-e2e")
    work.mkdir(parents=True, exist_ok=True)
    manifest_file = work / f"manifest-{rid}.json"
    subprocess.run(["java", str(FIXTURE_TOOL), "write-manifest", str(manifest_file), rid, ver,
                    BUNDLE_DIGEST, image_digest_hex, "1.0"], check=True, capture_output=True, text=True)
    sig = subprocess.run(["java", str(FIXTURE_TOOL), "sign", str(PRIV_KEY_FILE), str(manifest_file)],
                         check=True, capture_output=True, text=True).stdout.strip()
    manifest = json.loads(manifest_file.read_text())
    _, _, out = api("POST", "/api/v1/admin/agents/paper-agent/releases",
                    {"manifest": manifest, "signature": sig}, expect=201)
    assert out.get("runnable") is not False, f"release not runnable: {out}"
    ok("seed signed agent release", f"releaseId={out.get('releaseId', rid)}")
    return out.get("releaseId") or manifest.get("releaseId")


def create_model(endpoint_base="http://model-stub:18099/v1", enabled=True, model_mode="LOCAL_ENDPOINT"):
    mid = "md-e2e-" + uuid.uuid4().hex[:8]
    _, _, out = api("POST", "/api/v1/admin/model-deployments", {
        "id": mid, "modelMode": model_mode, "provider": "local-openai", "modelId": "frozen-model",
        "displayName": f"E2E 冻结桩模型 {mid[-4:]}", "revisionLabel": "stub-v1", "enabled": enabled,
        "parameters": {"temperature": 0}, "endpointPolicy": {"baseUrl": endpoint_base},
    }, expect=201)
    return mid, (out.get("modelDeploymentId") or mid)


def publish_suite(cases_spec, corpus_rev=CORPUS_REV, purpose="REGRESSION", publish=True):
    case_ids = []
    for idx, c in enumerate(cases_spec):
        prompt = c["prompt"]
        body = {
            "caseKey": "CE2E-" + uuid.uuid4().hex[:8],
            "title": c.get("title", f"E2E 用例 {idx}"),
            "kind": "QA",
            "corpusRevisionId": corpus_rev,
            "input": prompt,
            "expectation": c.get("expectation", {}),
            "rubric": c.get("rubric", "按正确性与事实一致性评分"),
        }
        _, _, created = api("POST", "/api/v1/admin/benchmark-cases", body, expect=201)
        cid = created["benchmarkCaseId"]
        api("POST", f"/api/v1/admin/benchmark-cases/{cid}/submit", {}, expect=200)
        api("PUT", f"/api/v1/admin/benchmark-cases/{cid}/review", {"decision": "APPROVED"}, expect=200)
        case_ids.append(cid)
    _, _, draft = api("POST", "/api/v1/admin/benchmark-suites", {"name": "E2E集-" + uuid.uuid4().hex[:6]}, expect=201)
    draft_id = draft["benchmarkSuiteId"]
    if not publish:
        return draft_id, case_ids
    _, _, ver = api("POST", f"/api/v1/admin/benchmark-suites/{draft_id}/versions", {
        "purpose": purpose, "corpusRevisionId": corpus_rev, "caseIds": case_ids, "compatibleAgents": ["paper-agent"],
    }, expect=201)
    sid = ver.get("benchmarkSuiteId") or ver.get("id") or draft_id
    return sid, case_ids


def create_run(rel_id, model_id, suite_id, idem=None, extra=None, expect=202):
    body = {"agentReleaseId": rel_id, "modelDeploymentId": model_id, "benchmarkSuiteId": suite_id}
    if idem:
        body["idempotencyKey"] = idem
    if extra:
        body.update(extra)
    return api("POST", "/api/v1/admin/benchmark-runs", body, expect=expect)


def get_run(run_id):
    return api("GET", f"/api/v1/admin/benchmark-runs/{run_id}", expect=200)[2]


def all_run_ids():
    _, _, page = api("GET", "/api/v1/admin/benchmark-runs?limit=200", expect=200)
    return {x.get("runId") or x.get("id") for x in page.get("items", [])}


def wait_run_status(run_id, targets, timeout_s=360):
    if isinstance(targets, str):
        targets = {targets}
    else:
        targets = set(targets)
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        last = get_run(run_id)
        if last.get("status") in targets:
            return last
        time.sleep(2)
    raise AssertionError(f"run {run_id} did not reach {targets} within {timeout_s}s (last status={last.get('status')}, counts={last.get('outcomeCounts')})")


def sandbox_containers():
    out = docker("ps", "-a", "--filter", "label=paper-agent.sandbox=true", "--format", "{{.ID}} {{.Names}}")
    return [l for l in out.splitlines() if l.strip()]


def jdbc_attempt(run_id):
    import subprocess
    env_map = dict(l.split("=", 1) for l in (REPO / "deploy/compose/.env").read_text().splitlines() if "=" in l and not l.startswith("#"))
    pw = env_map.get("MYSQL_APP_PASSWORD", "")
    out = subprocess.run(["docker", "exec", "paper-agent-bench-mysql-1", "mysql", "-upaper_agent", f"-p{pw}", "-N", "-e",
                          f"SELECT attempt FROM paper_agent.benchmark_runs WHERE id='{run_id}';"], capture_output=True, text=True, check=True).stdout.strip()
    return int(out)


def verdict_counts(items):
    c = {"PASSED": 0, "FAILED": 0, "PENDING_REVIEW": 0, "INFRA_ERROR": 0, "NOT_RUN": 0}
    for it in items:
        v = it.get("verdict")
        if v in c:
            c[v] += 1
    return c


def main():
    global BUNDLE_DIGEST
    started = time.time()
    BUNDLE_DIGEST = sandbox_bundle_digest()
    assert PRIV_KEY_FILE.exists(), f"Missing signing private key {PRIV_KEY_FILE}"
    for _ in range(40):
        st, _, h = req("GET", f"{BASE_URL}/actuator/health")
        if st == 200 and isinstance(h, dict) and h.get("status") == "UP":
            break
        time.sleep(2)
    else:
        raise AssertionError("platform-app health never became UP")

    # Network topology check
    net = json.loads(docker("network", "inspect", "paper-agent-sandbox-net"))[0]
    assert net.get("Internal") is True, f"sandbox-net must be internal: true, got {net.get('Internal')}"
    containers = net.get("Containers") or {}
    attached = {v.get("Name") for v in containers.values() if v.get("Name")}
    forbidden_on_sandbox = {"paper-agent-bench-mysql-1", "paper-agent-bench-redis-1", "paper-agent-bench-s3-1",
                            "paper-agent-bench-platform-app-1", "paper-agent-bench-model-stub-1"}
    assert not (attached & forbidden_on_sandbox), f"non-sandbox services must NOT be on sandbox-net: {attached & forbidden_on_sandbox}"
    assert any("benchmark-worker" in n for n in attached), f"benchmark-worker must be on sandbox-net: {attached}"
    ok("sandbox-net topology isolated & internal", f"attached non-sandbox={sorted(n for n in attached if not n.startswith('pa-') and 'sandbox' not in n)}")

    image_hex = image_id_hex()
    log(f"sandbox image .Id hex = {image_hex[:16]}…")
    rel_id = register_release(image_hex)
    model_id, model_id = create_model()

    # UC-07 Auth & isolation basics
    api("GET", "/api/v1/admin/benchmark-runs", who="none", expect=401)
    api("GET", "/api/v1/admin/benchmark-runs", who="user", expect=403)
    st, _, _ = api("GET", "/api/v1/admin/benchmark-runs", bearer=WORKER_TOKEN, expect=None)
    assert st in (401, 403), f"worker bearer must not access admin API, got {st}"
    st, _, _ = req("POST", f"{BASE_URL}/internal/v1/executor/runs/claim",
                   body={"workerId": "x"}, headers={**ADMIN_HEADERS, "Content-Type": "application/json"})
    assert st in (401, 403), f"admin header must not access internal API, got {st}"
    ok("UC-07 auth isolation (401/403, worker/admin cross-access rejected)")

    # UC-01 Create, idempotency, admission rejections
    s_uc1, _ = publish_suite([{"prompt": f"E2E基础准入题{i} E2EPASS", "expectation": {"requiredKeywords": ["正确结论"]}} for i in range(3)])
    idem1 = "e2e-idem-" + uuid.uuid4().hex[:10]
    _, _, r202 = create_run(rel_id, model_id, s_uc1, idem=idem1, expect=202)
    run1 = r202.get("runId")
    assert run1 and r202["status"] == "QUEUED"
    assert r202["totalCount"] == 3 and r202.get("passRate") is None
    _, _, r200 = create_run(rel_id, model_id, s_uc1, idem=idem1, expect=200)
    assert r200.get("runId") == run1, "idempotent replay must return original runId"
    _, model_b_id = create_model()
    _, _, e409 = create_run(rel_id, model_b_id, s_uc1, idem=idem1, expect=409)
    assert e409.get("code") == "IDEMPOTENCY_CONFLICT", e409
    before_ids = all_run_ids()
    train_suite, _ = publish_suite([{"prompt": "训练题", "expectation": {"requiredKeywords": ["正确结论"]}}], purpose="TRAIN")
    _, model_off = create_model(enabled=False)
    s_bad_corpus, _ = publish_suite([{"prompt": "语料检查", "expectation": {}}], corpus_rev="rev-missing-e2e")
    draft_unpub, _ = publish_suite([{"prompt": "草稿检查", "expectation": {}}], publish=False)
    bad_bodies = [
        ({"candidateVersion": "cand-1"}, "AGENT_SUITE_INCOMPATIBLE"),
        ({"rsiExperimentId": "rsi-1"}, "AGENT_SUITE_INCOMPATIBLE"),
        ({"corpusRevisionId": "wrong-rev"}, "CORPUS_SOURCE_MISMATCH"),
        ({"runtimeProfile": {"cpus": 99}}, "INVALID_RUNTIME_PROFILE"),
    ]
    for extra, code in bad_bodies:
        _, _, eb = create_run(rel_id, model_id, s_uc1, extra=extra, expect=422)
        assert eb.get("code") == code, f"expected {code}, got {eb}"
    for sid_bad in (train_suite, draft_unpub):
        _, _, eb = create_run(rel_id, model_id, sid_bad, expect=422)
        assert eb.get("code") == "AGENT_SUITE_INCOMPATIBLE", eb
    create_run(rel_id, model_off, s_uc1, expect=422)
    create_run("rel-not-exist-e2e", model_id, s_uc1, expect=422)
    assert all_run_ids() == before_ids, "422 rejections must not create benchmark_runs rows"
    api("POST", f"/api/v1/admin/benchmark-runs/{run1}/cancel", {}, expect=200)
    ok("UC-01 admission + idempotency (202/200/409/422, zero side-effect rows)")

    # UC-02 Full execution with real sandboxes, relay, rules, S3 evidence, review, restart persistence
    s_uc2, uc2_case_ids = publish_suite([
        {"prompt": "E2EMK_PASS_A 请说明迁移学习方法论要点", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"prompt": "E2EMK_PASS_B 请解释对抗样本的基本定义", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"prompt": "E2EMK_FAIL_C 请给出错误的结论", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"prompt": "E2EMK_PEND_D 开放讨论论文贡献", "expectation": {"requiredKeywords": ["正确结论"], "requiresHumanReview": True}},
    ])
    stub("POST", "/__admin/reset")
    stub("POST", "/__admin/behavior", {
        "defaultReply": "正确结论：默认本地模型输出", "defaultStatus": 200, "defaultDelayMs": 0,
        "routes": [
            {"matchPromptContains": "E2EMK_PASS", "reply": "正确结论：模型给出的准确要点", "status": 200},
            {"matchPromptContains": "E2EMK_FAIL", "reply": "偏离主题的回答，没有关键词", "status": 200},
            {"matchPromptContains": "E2EMK_PEND", "reply": "正确结论：观点性回答，建议复核语义", "status": 200},
        ],
    })
    stub("POST", "/__admin/requests/clear")
    run_uc2 = create_run(rel_id, model_id, s_uc2, idem="uc2-" + uuid.uuid4().hex[:8], expect=202)[2]["runId"]
    log(f"UC-02 created run {run_uc2}, waiting for REVIEW_REQUIRED...")
    detail = wait_run_status(run_uc2, "REVIEW_REQUIRED", timeout_s=420)
    oc = detail["outcomeCounts"]
    assert oc.get("PASSED") == 2 and oc.get("FAILED") == 1 and oc.get("PENDING_REVIEW") == 1, f"unexpected outcomeCounts: {oc} detail={detail}"
    assert oc.get("INFRA_ERROR") == 0 and oc.get("NOT_RUN") == 0, oc
    assert detail["decidableCount"] == 3 and detail["totalCount"] == 4, detail
    pr = detail["passRate"]
    assert pr is not None and abs(pr - 2 / 3) < 0.001, f"passRate must be ~2/3 (0-1 scale), got {pr}"
    fm = detail.get("frozenManifest") or {}
    assert fm.get("model", {}).get("modelId") == "frozen-model", f"frozen model mismatch: {fm.get('model')}"
    assert fm.get("agent", {}).get("bundleDigest") == BUNDLE_DIGEST, f"frozen bundleDigest mismatch"

    # Verify stub saw frozen model and temperature=0
    sreqs = stub("GET", "/__admin/requests")["items"]
    assert len(sreqs) > 0, "model-stub received zero model calls"
    for r in sreqs:
        assert r.get("model") == "frozen-model", f"relay did not force frozen model: {r}"
        assert r.get("temperature") in (0, 0.0), f"relay did not force temperature=0: {r}"
    ok("UC-02 sandbox execution + frozen model/temperature enforced via relay", f"model-stub calls={len(sreqs)}")

    # Verify S3 evidence download and hash integrity
    ev_item = None
    ev_rid = None
    for it in detail["caseResults"]:
        for e in it.get("evidence") or []:
            if e.get("objectKey") and e.get("evidenceId"):
                ev_item, ev_rid = e, (it.get("resultId") or it.get("id"))
                break
        if ev_item:
            break
    assert ev_item is not None, f"no objectKey evidence found in results: {detail['caseResults'][0]}"
    assert str(ev_item["objectKey"]).startswith(f"evidence/runs/{run_uc2}/"), ev_item
    st, headers, ev_body = req("GET", f"{BASE_URL}/api/v1/admin/benchmark-runs/{run_uc2}/results/{ev_rid}/evidence/{ev_item['evidenceId']}",
                               headers=ADMIN_HEADERS)
    assert st == 200 and isinstance(ev_body, (bytes, bytearray)) and len(ev_body) > 0, f"evidence fetch failed: {st} {ev_body}"
    if ev_item.get("sha256"):
        assert hashlib.sha256(ev_body).hexdigest() == ev_item["sha256"].lower(), "S3 evidence body sha256 mismatch"
    ok("UC-02 S3 evidence uploaded and downloaded byte-identical", f"key={ev_item['objectKey']}, bytes={len(ev_body)}")

    # Residual sandboxes must be cleaned
    residual = sandbox_containers()
    assert len(residual) == 0, f"residual sandbox containers found: {residual}"
    ok("UC-02 zero residual sandbox containers")

    # Review PENDING_REVIEW row
    pend_rows = [r for r in detail["caseResults"] if r["verdict"] == "PENDING_REVIEW"]
    prid = pend_rows[0].get("resultId") or pend_rows[0].get("id")
    _, _, rev = api("PUT", f"/api/v1/admin/benchmark-runs/{run_uc2}/results/{prid}/review",
                    {"verdict": "PASSED", "reason": "E2E 人工复核确认"}, expect=200)
    assert rev["result"]["verdict"] == "PASSED" and rev["result"]["autoVerdict"] == "PENDING_REVIEW", rev
    assert rev["run"]["status"] == "COMPLETED", rev["run"]["status"]
    api("PUT", f"/api/v1/admin/benchmark-runs/{run_uc2}/results/{prid}/review",
        {"verdict": "FAILED", "reason": "重复复核"}, expect=409)
    api("PUT", f"/api/v1/admin/benchmark-runs/{run_uc2}/results/{rev['result'].get('benchmarkCaseId', 'x')}/review",
        {"verdict": "FAILED", "reason": "非PENDING"}, expect=[404, 409])
    ok("UC-02 manual review transitions run to COMPLETED, repeat review 409")

    # Restart platform-app -> persisted state survives
    docker("restart", PLATFORM_CONTAINER)
    healthy = False
    for _ in range(90):
        st, _, h = req("GET", f"{BASE_URL}/actuator/health", timeout=5)
        if st == 200 and isinstance(h, dict) and h.get("status") == "UP":
            healthy = True
            break
        time.sleep(2)
    assert healthy, "platform-app did not become healthy after restart"
    after_restart = get_run(run_uc2)
    assert after_restart["status"] == "COMPLETED" and after_restart["outcomeCounts"]["PASSED"] == 3, after_restart
    ok("UC-02 data persists after platform-app restart")

    # UC-04 Model upstream failure isolation & passRate denominator semantics
    s_uc4_all_err, _ = publish_suite([{"prompt": f"E2EALL500 异常用例{i}", "expectation": {"requiredKeywords": ["正确结论"]}} for i in range(3)])
    s_uc4_mix, _ = publish_suite([
        {"prompt": "E2EMIXOK 正常题", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"prompt": "E2EMIX500 异常题A", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"prompt": "E2EMIX500 异常题B", "expectation": {"requiredKeywords": ["正确结论"]}},
    ])
    stub("POST", "/__admin/behavior", {
        "defaultReply": "正确结论：正常返回", "defaultStatus": 200,
        "routes": [
            {"matchPromptContains": "E2EALL500", "status": 500, "delayMs": 0},
            {"matchPromptContains": "E2EMIX500", "status": 500, "delayMs": 0},
        ],
    })
    r_all_err = create_run(rel_id, model_id, s_uc4_all_err, expect=202)[2]["runId"]
    log(f"UC-04 all-error run {r_all_err} created...")
    d_err = wait_run_status(r_all_err, ["COMPLETED", "REVIEW_REQUIRED"], timeout_s=300)
    assert d_err["status"] == "COMPLETED" and d_err["outcomeCounts"]["INFRA_ERROR"] == 3, d_err
    assert d_err["decidableCount"] == 0 and d_err["passRate"] is None, d_err
    r_mix = create_run(rel_id, model_id, s_uc4_mix, expect=202)[2]["runId"]
    log(f"UC-04 mixed run {r_mix} created...")
    d_mix = wait_run_status(r_mix, ["COMPLETED", "REVIEW_REQUIRED"], timeout_s=300)
    assert d_mix["outcomeCounts"]["PASSED"] == 1 and d_mix["outcomeCounts"]["INFRA_ERROR"] == 2, d_mix
    assert d_mix["decidableCount"] == 1 and abs(d_mix["passRate"] - 1.0) < 1e-9, d_mix
    st, _, h = req("GET", f"{BASE_URL}/actuator/health")
    assert st == 200 and h.get("status") == "UP"
    ok("UC-04 upstream 500 -> INFRA_ERROR excluded from denominator, passRate null for zero decidable")

    # UC-03 Cancel partial + metrics + rerun + missing dependencies
    s_uc3, _ = publish_suite([{"prompt": f"E2ESLOW{i} 慢速推理题", "expectation": {"requiredKeywords": ["正确结论"]}} for i in range(6)])
    stub("POST", "/__admin/behavior", {
        "defaultReply": "正确结论：慢速回答", "defaultStatus": 200, "defaultDelayMs": 0,
        "routes": [{"matchPromptContains": "E2ESLOW", "reply": "正确结论：慢速完成", "delayMs": 12000, "status": 200}],
    })
    r_uc3 = create_run(rel_id, model_id, s_uc3, expect=202)[2]["runId"]
    log(f"UC-03 run {r_uc3} started, waiting for at least 1 executed case before cancel...")
    deadline = time.time() + 240
    d_c = None
    while time.time() < deadline:
        d_c = get_run(r_uc3)
        if d_c.get("executedCount", 0) >= 1 and (d_c["outcomeCounts"]["PASSED"] + d_c["outcomeCounts"]["FAILED"]) >= 1:
            break
        time.sleep(2)
    api("POST", f"/api/v1/admin/benchmark-runs/{r_uc3}/cancel", {}, expect=200)
    d_cancel = wait_run_status(r_uc3, "CANCELLED", timeout_s=240)
    oc_c = d_cancel["outcomeCounts"]
    assert d_cancel["executedCount"] == (oc_c["PASSED"] + oc_c["FAILED"] + oc_c["PENDING_REVIEW"] + oc_c["INFRA_ERROR"])
    assert oc_c["NOT_RUN"] >= 1, f"expected unexecuted NOT_RUN rows after mid-run cancel: {oc_c}"
    assert d_cancel["executedCount"] < d_cancel["totalCount"], d_cancel
    exp_cov = d_cancel["decidableCount"] / d_cancel["totalCount"]
    assert abs(d_cancel["coverageRate"] - exp_cov) < 0.001, f"coverageRate {d_cancel['coverageRate']} != {exp_cov}"
    api("POST", f"/api/v1/admin/benchmark-runs/{r_uc3}/cancel", {}, expect=200)
    ok("UC-03 mid-run cancel preserves completed results, leaves remaining NOT_RUN, metrics consistent", f"counts={oc_c}")

    run_count_before_rerun = all_run_ids()
    _, _, rr = api("POST", f"/api/v1/admin/benchmark-runs/{r_uc3}/rerun", {}, expect=202)
    rerun_id = rr["runId"]
    assert rerun_id != r_uc3 and rr.get("rerunOfRunId") == r_uc3 and rr["status"] == "QUEUED", rr
    # Cross-run evidence access must return 404
    st, _, _ = req("GET", f"{BASE_URL}/api/v1/admin/benchmark-runs/{rerun_id}/results/{ev_rid}/evidence/{ev_item['evidenceId']}", headers=ADMIN_HEADERS)
    assert st == 404, f"cross-run evidence access must 404, got {st}"
    ok("UC-03 rerun creates new QUEUED run linked via rerunOfRunId; cross-run evidence 404")

    # Missing corpus dependency rerun check (use isolated temporary corpus dir only)
    tmp_rev = "revE2Edep" + uuid.uuid4().hex[:6]
    tmp_corpus_path = CORPUS_HOST_DIR / tmp_rev
    (tmp_corpus_path / "wiki").mkdir(parents=True, exist_ok=True)
    (tmp_corpus_path / "wiki/index.md").write_text("# Temporary E2E corpus\n", encoding="utf-8")
    moved_to = pathlib.Path(str(tmp_corpus_path) + ".moved-away")
    try:
        s_dep, _ = publish_suite([{"prompt": "依赖检查用例", "expectation": {}}], corpus_rev=tmp_rev)
        r_dep = create_run(rel_id, model_id, s_dep, expect=202)[2]["runId"]
        api("POST", f"/api/v1/admin/benchmark-runs/{r_dep}/cancel", {}, expect=200)
        ids_before = all_run_ids()
        os.rename(tmp_corpus_path, moved_to)
        _, _, ed = api("POST", f"/api/v1/admin/benchmark-runs/{r_dep}/rerun", {}, expect=409)
        assert ed.get("code") == "REPLAY_DEPENDENCY_UNAVAILABLE", ed
        assert isinstance(ed.get("missingDependencies"), list) and len(ed["missingDependencies"]) >= 1, ed
        assert all_run_ids() == ids_before
    finally:
        if moved_to.exists():
            os.rename(moved_to, tmp_corpus_path)
        shutil.rmtree(tmp_corpus_path, ignore_errors=True)
    ok("UC-03 missing replay dependency -> 409 REPLAY_DEPENDENCY_UNAVAILABLE with missingDependencies")

    # Cancel rerun queued run so it doesn't keep sandboxes busy
    api("POST", f"/api/v1/admin/benchmark-runs/{rerun_id}/cancel", {}, expect=200)
    stub("POST", "/__admin/behavior", {"routes": [], "defaultReply": "正确结论", "defaultStatus": 200, "defaultDelayMs": 0})

    # UC-05 Lease expiry epoch increment & stale write rejection on live platform (Worker stopped)
    wcid = compose_worker_container()
    docker("stop", wcid)
    s_uc5, _ = publish_suite([{"prompt": f"租约并发测试 {i}", "expectation": {}} for i in range(2)])
    r_uc5 = create_run(rel_id, model_id, s_uc5, expect=202)[2]["runId"]
    e1 = None
    for _ in range(15):
        _, _, cl = api("POST", "/internal/v1/executor/runs/claim",
                       {"workerId": "e2e-w1", "maxRuns": 10, "leaseSeconds": 10}, bearer=WORKER_TOKEN, expect=200)
        mine = [it for it in cl["items"] if it["runId"] == r_uc5]
        if mine:
            e1 = mine[0]["epoch"]
            break
        time.sleep(1)
    assert e1 is not None, "e2e-w1 failed to claim UC-05 run"
    _, _, cl_w2_early = api("POST", "/internal/v1/executor/runs/claim",
                            {"workerId": "e2e-w2", "maxRuns": 10, "leaseSeconds": 10}, bearer=WORKER_TOKEN, expect=200)
    assert all(it["runId"] != r_uc5 for it in cl_w2_early["items"]), "run must not be re-claimed while lease valid"
    time.sleep(11)
    _, _, cl_w2 = api("POST", "/internal/v1/executor/runs/claim",
                      {"workerId": "e2e-w2", "maxRuns": 10, "leaseSeconds": 60}, bearer=WORKER_TOKEN, expect=200)
    mine2 = [it for it in cl_w2["items"] if it["runId"] == r_uc5]
    assert mine2 and mine2[0]["epoch"] == e1 + 1, f"expected epoch {e1 + 1}, got {mine2}"
    e2 = mine2[0]["epoch"]
    # Stale worker e2e-w1 writes rejected and do not change results
    api("POST", f"/internal/v1/executor/runs/{r_uc5}/results",
        {"workerId": "e2e-w1", "epoch": e1, "results": [{"benchmarkCaseId": s_uc5 and get_run(r_uc5)["caseResults"][0]["benchmarkCaseId"], "verdict": "PASSED", "reason": "stale"}]},
        bearer=WORKER_TOKEN, expect=409)
    api("POST", f"/internal/v1/executor/runs/{r_uc5}/complete",
        {"workerId": "e2e-w1", "epoch": e1, "outcome": "FINISHED"}, bearer=WORKER_TOKEN, expect=409)
    api("POST", f"/internal/v1/executor/runs/{r_uc5}/heartbeat",
        {"workerId": "wrong-owner", "epoch": e2}, bearer=WORKER_TOKEN, expect=[403, 409])
    d_uc5 = get_run(r_uc5)
    assert d_uc5["epoch"] == e2 and d_uc5["outcomeCounts"]["NOT_RUN"] == 2, d_uc5
    api("POST", f"/internal/v1/executor/runs/{r_uc5}/complete",
        {"workerId": "e2e-w2", "epoch": e2, "outcome": "FINISHED"}, bearer=WORKER_TOKEN, expect=200)
    docker("start", wcid)
    ok("UC-05 lease expiry re-claim increments epoch, stale epoch writes 409 with zero side effects")

    # SC-004: Real kill -9 (SIGKILL) Worker fault injection, platform resilience, orphan cleanup & lease recovery
    def inspect_state(name):
        return docker("inspect", "-f", "{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}} {{.RestartCount}}", name)

    plat_restart_before = docker("inspect", "-f", "{{.RestartCount}}", PLATFORM_CONTAINER)
    grok_states_before = {n: inspect_state(n) for n in ("grokcli-2api", "grokcli-2api-postgres", "grokcli-2api-redis")}

    s_k9, _ = publish_suite([{"prompt": f"E2EK9{i} K9恢复测试题", "expectation": {"requiredKeywords": ["正确结论"]}} for i in range(5)])
    stub("POST", "/__admin/behavior", {
        "defaultReply": "正确结论：K9 完成", "defaultStatus": 200,
        "routes": [{"matchPromptContains": "E2EK9", "reply": "正确结论：K9 完成", "delayMs": 8000, "status": 200}],
    })
    r_k9 = create_run(rel_id, model_id, s_k9, expect=202)[2]["runId"]
    log(f"SC-004 run {r_k9} created, waiting for at least 1 case PASSED before SIGKILL...")
    deadline = time.time() + 240
    pre_kill = None
    while time.time() < deadline:
        pre_kill = get_run(r_k9)
        if pre_kill["status"] == "RUNNING" and pre_kill["outcomeCounts"]["PASSED"] >= 1:
            break
        time.sleep(1.5)
    assert pre_kill and pre_kill["outcomeCounts"]["PASSED"] >= 1, f"run never got PASSED case before KILL: {pre_kill}"
    epoch_before_kill = pre_kill["epoch"]
    attempt_before_kill = jdbc_attempt(r_k9)
    passed_case_before = next(r["benchmarkCaseId"] for r in pre_kill["caseResults"] if r["verdict"] == "PASSED")

    # Hard SIGKILL (no shutdown hook, no graceful lease release)
    docker("kill", "--signal", "KILL", wcid)
    time.sleep(1)
    exit_code = docker("inspect", "-f", "{{.State.ExitCode}}", wcid)
    assert exit_code == "137", f"expected SIGKILL exit code 137, got {exit_code}"

    # Platform must stay healthy and available with zero restarts while Worker is dead
    for _ in range(10):
        st, _, h = req("GET", f"{BASE_URL}/actuator/health")
        assert st == 200 and h.get("status") == "UP", f"platform unhealthy during worker kill: {st} {h}"
        api("GET", "/api/v1/admin/benchmark-cases?limit=5", expect=200)
        api("GET", "/api/v1/admin/benchmark-runs?limit=20", expect=200)
        api("GET", f"/api/v1/admin/benchmark-runs/{r_k9}", expect=200)
        time.sleep(0.3)
    assert docker("inspect", "-f", "{{.RestartCount}}", PLATFORM_CONTAINER) == plat_restart_before
    assert {n: inspect_state(n) for n in grok_states_before} == grok_states_before, "grokcli containers changed state"

    orphan_after_kill = len(sandbox_containers())
    # Shorten ONLY this test run's lease so restart reclaims immediately without 60s wait
    import subprocess as _sp
    env_map = dict(l.split("=", 1) for l in (REPO / "deploy/compose/.env").read_text().splitlines() if "=" in l and not l.startswith("#"))
    pw = env_map.get("MYSQL_APP_PASSWORD", "")
    _sp.run(["docker", "exec", "paper-agent-bench-mysql-1", "mysql", "-upaper_agent", f"-p{pw}", "-e",
             f"UPDATE paper_agent.benchmark_runs SET lease_expires_at = DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 2 SECOND) WHERE id = '{r_k9}';"],
            check=True, capture_output=True)

    docker("start", wcid)
    d_k9_final = wait_run_status(r_k9, ["COMPLETED", "REVIEW_REQUIRED"], timeout_s=360)
    assert d_k9_final["epoch"] == epoch_before_kill + 1, f"expected epoch {epoch_before_kill + 1}, got {d_k9_final['epoch']}"
    assert jdbc_attempt(r_k9) == attempt_before_kill + 1, "attempt must increment by exactly 1 on recovery"
    assert d_k9_final["outcomeCounts"]["NOT_RUN"] == 0, d_k9_final["outcomeCounts"]
    assert d_k9_final["outcomeCounts"]["PASSED"] == 5, f"completed case must be kept and remaining recovered to PASSED: {d_k9_final['outcomeCounts']}"
    final_passed_row = next(r for r in d_k9_final["caseResults"] if r["benchmarkCaseId"] == passed_case_before)
    assert final_passed_row["verdict"] == "PASSED"
    assert docker("inspect", "-f", "{{.RestartCount}}", PLATFORM_CONTAINER) == plat_restart_before
    assert {n: inspect_state(n) for n in grok_states_before} == grok_states_before
    assert len(sandbox_containers()) == 0, f"residual sandboxes after KILL recovery: {sandbox_containers()}"
    ok("SC-004 SIGKILL(137) Worker recovery: platform 0 restarts, orphans reaped, epoch/attempt +1, completed case kept, 0 residual sandboxes",
       f"exitCode={exit_code}, orphansAfterKill={orphan_after_kill}, finalCounts={d_k9_final['outcomeCounts']}")

    # SC-005: Load test — 10 concurrent runs queued/running, 20 concurrent admin queries (list + lightweight detail), P95 <= 1s, 5xx=0
    import concurrent.futures
    import math
    import threading

    s_load, _ = publish_suite([{"prompt": f"E2ELOAD{i} 负载测试题", "expectation": {"requiredKeywords": ["正确结论"]}} for i in range(3)])
    stub("POST", "/__admin/behavior", {
        "defaultReply": "正确结论：负载完成", "defaultStatus": 200,
        "routes": [{"matchPromptContains": "E2ELOAD", "reply": "正确结论：负载完成", "delayMs": 1500, "status": 200}],
    })
    load_run_ids = [create_run(rel_id, model_id, s_load, expect=202)[2]["runId"] for _ in range(10)]
    time.sleep(4)  # let Worker start claiming / running sandboxes

    peak_sandboxes = [0]
    stop_sampling = threading.Event()
    def sample_sandboxes():
        while not stop_sampling.is_set():
            cnt = len(sandbox_containers())
            if cnt > peak_sandboxes[0]:
                peak_sandboxes[0] = cnt
            time.sleep(0.4)
    sampler = threading.Thread(target=sample_sandboxes, daemon=True)
    sampler.start()

    def do_queries(n):
        out = []
        for i in range(n):
            path = "/api/v1/admin/benchmark-runs?limit=50" if i % 2 == 0 else f"/api/v1/admin/benchmark-runs/{load_run_ids[i % len(load_run_ids)]}?includeResults=false"
            t0 = time.perf_counter()
            try:
                st, _, payload = api("GET", path, expect=None)
            except Exception:
                st = -1
            dt = time.perf_counter() - t0
            out.append((st, dt, isinstance(payload, dict) and ("totalCount" in payload or "items" in payload)))
        return out

    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as pool:
        futs = [pool.submit(do_queries, 15) for _ in range(20)]
        all_results = [x for f in futs for x in f.result()]
    stop_sampling.set()
    sampler.join(timeout=5)

    latencies = sorted(r[1] for r in all_results)
    s5xx = sum(1 for r in all_results if r[0] >= 500 or r[0] == -1)
    non2xx = sum(1 for r in all_results if r[0] < 200 or r[0] >= 300)
    p50 = latencies[int(len(latencies) * 0.50)]
    p95 = latencies[min(len(latencies) - 1, math.ceil(0.95 * len(latencies)) - 1)]
    pmax = max(latencies)
    assert s5xx == 0 and non2xx == 0, f"SC-005 saw non-2xx={non2xx}, 5xx={s5xx}"
    assert p95 <= 1.0, f"SC-005 P95 {p95:.3f}s > 1.0s"

    for rid_load in load_run_ids:
        api("POST", f"/api/v1/admin/benchmark-runs/{rid_load}/cancel", {}, expect=200)
    stub("POST", "/__admin/behavior", {"routes": [], "defaultReply": "正确结论", "defaultStatus": 200, "defaultDelayMs": 0})
    time.sleep(10)
    ok("SC-005 load query latency (10 runs active/queued, 20 concurrent admin readers, list + lightweight detail)",
       f"requests={len(all_results)}, P50={p50*1000:.1f}ms, P95={p95*1000:.1f}ms, max={pmax*1000:.1f}ms, 5xx={s5xx}, non2xx={non2xx}, peakSandboxes={peak_sandboxes[0]} (WORKER_MAX_CONCURRENT_SANDBOXES=2 default)")

    # Save reusable seed metadata for browser E2E
    SEED_OUT.parent.mkdir(parents=True, exist_ok=True)
    prev_seed = {}
    if SEED_OUT.exists():
        try:
            prev_seed = json.loads(SEED_OUT.read_text(encoding="utf-8"))
        except Exception:
            prev_seed = {}
    seed_obj = {
        "releaseId": rel_id, "modelDeploymentId": model_id, "imageDigest": image_hex, "bundleDigest": BUNDLE_DIGEST,
        "uc02SuiteId": s_uc2, "uc03SuiteId": s_uc3, "corpusRevisionId": CORPUS_REV,
        "verifiedRunId": run_uc2, "verifiedRunCancelExample": r_uc3, "kill9RecoveredRunId": r_k9,
    }
    if prev_seed.get("verifiedBrowserRunId"):
        seed_obj["verifiedBrowserRunId"] = prev_seed["verifiedBrowserRunId"]
    SEED_OUT.write_text(json.dumps(seed_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    elapsed = time.time() - started
    ok(f"ALL 008 E2E CHECKS PASSED in {elapsed:.1f}s", f"seed saved to {SEED_OUT}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"E2E FAILED: {exc}", file=sys.stderr)
        try:
            wcid = compose_worker_container()
            logs = docker("logs", "--tail", "60", wcid, check=False)
            print("=== benchmark-worker logs tail ===\n" + logs, file=sys.stderr)
        except Exception as log_exc:
            print(f"could not read worker logs: {log_exc}", file=sys.stderr)
        sys.exit(1)
