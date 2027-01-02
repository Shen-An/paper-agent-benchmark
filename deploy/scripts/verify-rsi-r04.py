#!/usr/bin/env python3
"""R04 (009) real Compose + MySQL 8.4 + Docker sandbox end-to-end verification."""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

os.environ["PATH"] = "/snap/bin:" + os.environ.get("PATH", "")
REPO = pathlib.Path(__file__).resolve().parents[2]
BASE = os.environ.get("PAPER_AGENT_PLATFORM_BASE_URL", "http://127.0.0.1:18080").rstrip("/")
def _default_corpus_rev():
    """默认跟随 vendor/transferattack-wiki.lock.json 的语料修订（服务器快照目录需同名存在）；可用 E2E_CORPUS_REV 覆盖。"""
    try:
        lock = json.loads((REPO / "vendor/transferattack-wiki.lock.json").read_text(encoding="utf-8"))
        return lock["commit"]
    except Exception:
        return "d34620c9b4553320dbc8cdff7209536d16b19d33"


CORPUS_REV = os.environ.get("E2E_CORPUS_REV") or _default_corpus_rev()
ADMIN_H = {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"}

report = {"requirement": "R04 / 009", "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
          "checks": [], "passed": False, "artifacts": {}}


def record(name, ok, detail):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + " :: " + json.dumps(detail, ensure_ascii=False)[:400], flush=True)
    return ok


def http(method, path, body=None, token=None, extra_headers=None, timeout=60, expect_json=True):
    headers = {"Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = "Bearer " + token
    else:
        headers.update(ADMIN_H)
    if extra_headers:
        headers.update(extra_headers)
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw.decode("utf-8")) if expect_json and raw else ({} if expect_json else raw))
    except urllib.error.HTTPError as e:
        raw = e.read()
        if expect_json:
            try:
                return e.code, json.loads(raw.decode("utf-8"))
            except Exception:
                return e.code, {"raw": raw.decode("utf-8", errors="replace")}
        return e.code, raw


def sh(cmd, timeout=60):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout, r.stderr


def mysql_scalar(sql):
    env_text = (REPO / "deploy/compose/.env").read_text(encoding="utf-8")
    kv = dict(l.split("=", 1) for l in env_text.splitlines() if "=" in l and not l.startswith("#"))
    pw = kv.get("MYSQL_APP_PASSWORD", "")
    rc, out, err = sh(["docker", "exec", "paper-agent-bench-mysql-1", "mysql", "-upaper_agent", "-p" + pw,
                       "paper_agent", "-N", "-B", "-e", sql])
    if rc != 0:
        raise RuntimeError("mysql query failed: " + err)
    return out.strip()


def compose_container_id(service):
    rc, out, _ = sh(["docker", "ps", "--filter", "label=com.docker.compose.project=paper-agent-bench",
                     "--filter", "label=com.docker.compose.service=" + service, "--format", "{{.ID}}"])
    ids = out.strip().splitlines()
    return ids[0] if ids else None


def docker_logs_since(container_id, since_iso):
    rc, out, err = sh(["docker", "logs", "--since", since_iso, container_id], timeout=60)
    return out + "\n" + err


def publish_suite(purpose, prefix, count):
    ids = []
    for i in range(count):
        ckey = f"{prefix}-{uuid.uuid4().hex[:10]}"
        st, c = http("POST", "/api/v1/admin/benchmark-cases", {
            "caseKey": ckey, "title": f"{prefix} 用例 {i}", "kind": "QA", "corpusRevisionId": CORPUS_REV,
            "input": f"根据语料回答关于表格与实验条件的问题 {prefix} {i}",
            "expectation": {"requiredKeywords": ["测试"]}, "rubric": "回答包含测试关键词",
        })
        assert st == 201, (st, c)
        cid = c.get("benchmarkCaseId") or c.get("id")
        st, _ = http("POST", f"/api/v1/admin/benchmark-cases/{cid}/submit", {})
        assert st == 200, st
        req = urllib.request.Request(BASE + f"/api/v1/admin/benchmark-cases/{cid}/review",
                                     data=json.dumps({"decision": "APPROVED"}).encode("utf-8"),
                                     method="PUT", headers={**ADMIN_H, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            assert r.status == 200, r.status
        ids.append(cid)
    st, d = http("POST", "/api/v1/admin/benchmark-suites", {"name": f"R04-{prefix}-" + uuid.uuid4().hex[:6]})
    assert st == 201, (st, d)
    sid = d.get("benchmarkSuiteId") or d.get("id")
    st, p = http("POST", f"/api/v1/admin/benchmark-suites/{sid}/versions", {
        "purpose": purpose, "corpusRevisionId": CORPUS_REV, "caseIds": ids, "compatibleAgents": ["paper-agent"],
    })
    assert st == 201, (st, p)
    return p.get("benchmarkSuiteId") or sid, ids


def main():
    st, health = http("GET", "/actuator/health")
    if not record("platform-health-up", st == 200 and health.get("status") == "UP", health):
        raise SystemExit(1)
    fly = mysql_scalar("SELECT CONCAT(version, ':', success) FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 1")
    suite_cnt = int(mysql_scalar("SELECT COUNT(*) FROM benchmark_suites"))
    tbl_cnt = int(mysql_scalar("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='paper_agent'"))
    fk_cnt = int(mysql_scalar("SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema='paper_agent'"))
    record("mysql84-flyway-v004-online-preserved", fly.startswith("004:") and suite_cnt >= 79 and tbl_cnt == 13 and fk_cnt == 0,
           {"latestFlyway": fly, "suiteCountPreserved": suite_cnt, "tableCountInclHistory": tbl_cnt, "foreignKeys": fk_cnt})

    rel_id = mysql_scalar("SELECT id FROM agent_releases WHERE bundle_digest='1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1")
    report["artifacts"]["baseReleaseId"] = rel_id

    model_id = f"md-r04-e2e-{uuid.uuid4().hex[:8]}"
    st, mout = http("POST", "/api/v1/admin/model-deployments", {
        "id": model_id, "modelMode": "LOCAL_ENDPOINT", "provider": "local-openai", "modelId": "frozen-model",
        "displayName": "R04 E2E 模型", "revisionLabel": "stub-v1", "enabled": True,
        "parameters": {"temperature": 0}, "endpointPolicy": {"baseUrl": "http://model-stub:18099/v1"},
    })
    assert st == 201, (st, mout)
    model_id = mout.get("modelDeploymentId") or mout.get("id") or model_id

    st_tr, tr_ids = publish_suite("RSI_TRAIN", "R04TR", 2)
    st_va, va_ids = publish_suite("RSI_VAL", "R04VA", 4)
    st_te, te_ids = publish_suite("RSI_TEST", "R04TE", 4)
    reg_suite, _reg_ids = publish_suite("REGRESSION", "R04REG", 2)

    exp_body = {
        "baseReleaseId": rel_id, "targetModelDeploymentId": model_id,
        "trainSuiteId": st_tr, "valSuiteId": st_va, "testSuiteId": st_te,
        "targetScope": {"prompt": True, "skills": ["citation-check"]}, "policyId": "policy.paper-wikiskill",
        "budget": {"maxRounds": 2, "caseExecutionLimit": 64}, "idempotencyKey": "r04-e2e-create-" + uuid.uuid4().hex[:10],
    }
    st, e1 = http("POST", "/api/v1/admin/rsi-experiments", exp_body)
    e1_id = e1.get("id") or e1.get("experimentId")
    record("create-experiment-202-QUEUED", st == 202 and e1.get("executionStatus") == "QUEUED" and e1.get("adoptionStatus") == "NONE",
           {"status": st, "experimentId": e1_id, "executionStatus": e1.get("executionStatus")})
    st2, e1b = http("POST", "/api/v1/admin/rsi-experiments", exp_body)
    exp_body_mod = dict(exp_body, budget={"maxRounds": 3, "caseExecutionLimit": 64})
    stc, _ = http("POST", "/api/v1/admin/rsi-experiments", exp_body_mod)
    record("create-idempotency-on-mysql", st2 == 200 and (e1b.get("id") or e1b.get("experimentId")) == e1_id and stc == 409,
           {"repeatStatus": st2, "conflictStatus": stc})

    st, rtok_body = http("POST", f"/api/v1/admin/rsi-experiments/{e1_id}/tokens", {"role": "RSI_RUNNER", "ttlSeconds": 3600})
    r_tok = rtok_body.get("token", "")
    st_o, otok_body = http("POST", f"/api/v1/admin/rsi-experiments/{e1_id}/tokens", {"role": "RSI_OPTIMIZER", "ttlSeconds": 3600})
    o_tok = otok_body.get("token", "")
    record("mint-rsitok-tokens", st == 200 and r_tok.startswith("rsitok.") and st_o == 200 and o_tok.startswith("rsitok."),
           {"runnerPrefix": r_tok[:6], "optimizerPrefix": o_tok[:6]})

    kv_env = dict(l.split("=", 1) for l in (REPO / "deploy/compose/.env").read_text().splitlines() if "=" in l and not l.startswith("#"))
    worker_tok = kv_env.get("PAPER_AGENT_WORKER_TOKEN", "")
    wst, _ = http("GET", "/internal/v1/rsi/queue", token=worker_tok)
    devst, _ = http("GET", "/internal/v1/rsi/queue", token=None, extra_headers=ADMIN_H)
    record("internal-rejects-worker-token-and-dev-headers", wst == 401 and devst == 401, {"workerTokenStatus": wst, "devHeaderStatus": devst})

    st, qbody = http("GET", "/internal/v1/rsi/queue", token=r_tok)
    record("queue-returns-queued-experiments-only", st == 200 and any(i.get("id") == e1_id for i in qbody.get("items", []))
           and all(set(i.keys()) == {"id", "createdAt"} for i in qbody.get("items", [])), {"queueSize": len(qbody.get("items", []))})

    since_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    st, _ = http("POST", f"/internal/v1/rsi/experiments/{e1_id}/status", {"targetStatus": "RUNNING", "optimizerResource": "r04-e2e-optimizer"}, token=r_tok)
    record("runner-transitions-QUEUED-to-RUNNING", st == 200, {"status": st})

    st, rg = http("POST", "/api/v1/admin/benchmark-runs", {
        "agentReleaseId": rel_id, "modelDeploymentId": model_id, "benchmarkSuiteId": reg_suite,
        "idempotencyKey": "r04-reg-" + uuid.uuid4().hex[:10],
    })
    assert st == 202, ("public REGRESSION run create failed", st, rg)
    reg_run = rg.get("runId") or rg.get("id")
    assert reg_run, ("no runId in public REGRESSION create", st, rg)

    def internal_run(suite_id, round_no, idem, spoof_purpose=None):
        b = {"experimentId": e1_id, "benchmarkSuiteId": suite_id, "rsiRoundNo": round_no,
             "agentReleaseId": rel_id, "idempotencyKey": idem}
        if spoof_purpose:
            b["runPurpose"] = spoof_purpose
        s, r = http("POST", "/internal/v1/rsi/runs", b, token=r_tok)
        return s, (r.get("runId") or r.get("id"))

    stt, train_run = internal_run(st_tr, 1, "r04-tr-" + uuid.uuid4().hex[:8], spoof_purpose="RSI_TEST")
    stv, val_run = internal_run(st_va, 0, "r04-va-" + uuid.uuid4().hex[:8], spoof_purpose="RSI_TRAIN")
    report["artifacts"].update({"regRun": reg_run, "trainRun": train_run, "valRun": val_run})
    db_purposes = mysql_scalar(f"SELECT GROUP_CONCAT(CONCAT(id, ':', run_purpose, ':', rsi_round_no) ORDER BY run_purpose SEPARATOR ', ') FROM benchmark_runs WHERE id IN ('{train_run}','{val_run}')")
    record("internal-intake-derives-runPurpose-server-side", stt == 202 and stv == 202 and f"{train_run}:RSI_TRAIN:1" in db_purposes and f"{val_run}:RSI_VAL:0" in db_purposes, db_purposes)

    rst, rbody = http("POST", f"/api/v1/admin/benchmark-runs/{train_run}/rerun", {})
    record("public-rerun-rejects-rsi-run", rst == 422, {"status": rst, "code": rbody.get("code")})

    targets = {reg_run: None, train_run: None, val_run: None}
    deadline = time.time() + 360
    while time.time() < deadline and any(v is None for v in targets.values()):
        for rid in list(targets.keys()):
            if targets[rid] is not None:
                continue
            s, r = http("GET", f"/api/v1/admin/benchmark-runs/{rid}")
            if s == 200 and r.get("status") in ("COMPLETED", "REVIEW_REQUIRED", "FAILED", "CANCELLED"):
                targets[rid] = r
        time.sleep(3)

    for name, rid in [("reg", reg_run), ("rsi-train", train_run), ("rsi-val", val_run)]:
        r = targets[rid] or {}
        oc = r.get("outcomeCounts") or {}
        decidable = oc.get("PASSED", 0) + oc.get("FAILED", 0)
        record(f"sandbox-execution-terminal-{name}", r.get("status") == "COMPLETED" and oc.get("INFRA_ERROR", 0) == 0
               and oc.get("PENDING_REVIEW", 0) == 0 and decidable == r.get("totalCount"),
               {"status": r.get("status"), "total": r.get("totalCount"), "outcomeCounts": oc, "passRate": r.get("passRate")})

    reg_w_id = compose_container_id("benchmark-worker")
    rsi_w_id = compose_container_id("benchmark-worker-rsi")
    reg_logs = docker_logs_since(reg_w_id, since_iso) if reg_w_id else ""
    rsi_logs = docker_logs_since(rsi_w_id, since_iso) if rsi_w_id else ""
    record("dual-worker-queue-isolation",
           bool(reg_w_id and rsi_w_id) and reg_run in reg_logs and train_run not in reg_logs and val_run not in reg_logs
           and train_run in rsi_logs and val_run in rsi_logs and reg_run not in rsi_logs,
           {"regularWorkerId": reg_w_id, "rsiWorkerId": rsi_w_id,
            "regSeenByRegular": reg_run in reg_logs, "trainSeenByRegular": train_run in reg_logs, "valSeenByRegular": val_run in reg_logs,
            "trainSeenByRsi": train_run in rsi_logs, "valSeenByRsi": val_run in rsi_logs, "regSeenByRsi": reg_run in rsi_logs})

    s_tr_d, tr_detail = http("GET", f"/internal/v1/rsi/runs/{train_run}", token=o_tok)
    record("optimizer-reads-own-RSI_TRAIN-detail", s_tr_d == 200 and tr_detail.get("runPurpose") == "RSI_TRAIN", {"status": s_tr_d})

    def first_evidence(detail):
        for row in detail.get("caseResults", []):
            for ev in row.get("evidence") or []:
                if ev.get("evidenceId"):
                    return row.get("resultId") or row.get("id"), ev["evidenceId"]
        return None, None

    tr_res_id, tr_ev_id = first_evidence(tr_detail)
    _, val_detail_admin = http("GET", f"/api/v1/admin/benchmark-runs/{val_run}")
    va_res_id, va_ev_id = first_evidence(val_detail_admin)
    record("runs-have-evidence-entries", tr_ev_id is not None and va_ev_id is not None, {"trEv": tr_ev_id, "vaEv": va_ev_id})

    if tr_ev_id and va_ev_id:
        s_ev, ev_raw = http("GET", f"/internal/v1/rsi/runs/{train_run}/results/{tr_res_id}/evidence/{tr_ev_id}", token=o_tok, expect_json=False)
        record("optimizer-reads-own-train-evidence-200", s_ev == 200 and len(ev_raw) > 0, {"status": s_ev, "bytes": len(ev_raw)})
        s_val_ev, _ = http("GET", f"/internal/v1/rsi/runs/{val_run}/results/{va_res_id}/evidence/{va_ev_id}", token=o_tok)
        record("optimizer-denied-val-evidence-403", s_val_ev == 403, {"status": s_val_ev})

    s_val_run, vrb = http("GET", f"/internal/v1/rsi/runs/{val_run}", token=o_tok)
    s_comp, cb = http("GET", f"/internal/v1/rsi/runs/{val_run}/comparison", token=o_tok)
    record("optimizer-denied-val-run-and-comparison-403",
           s_val_run == 403 and vrb.get("code") == "FORBIDDEN" and s_comp == 403 and cb.get("code") == "FORBIDDEN",
           {"valRunStatus": s_val_run, "valCode": vrb.get("code"), "compStatus": s_comp, "compCode": cb.get("code")})

    forged = {"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN", "Authorization": "Bearer " + o_tok}
    forged_codes = []
    for method, path in [("GET", "/api/v1/admin/rsi-experiments"), ("GET", "/api/v1/admin/rsi-experiments/" + e1_id),
                         ("GET", "/api/v1/admin/benchmark-runs"),
                         ("GET", f"/api/v1/admin/benchmark-runs/{train_run}/results/{tr_res_id}/evidence/{tr_ev_id}" if tr_ev_id else "/api/v1/admin/benchmark-runs"),
                         ("POST", f"/api/v1/admin/rsi-experiments/{e1_id}/tokens")]:
        fs, fb = http(method, path, {} if method == "POST" else None, token=o_tok, extra_headers=forged)
        forged_codes.append((fs, fb.get("code")))
    record("forged-admin-headers-with-rsitok-all-403", all(c == 403 and code == "FORBIDDEN" for c, code in forged_codes), forged_codes)

    so, oview = http("GET", f"/internal/v1/rsi/experiments/{e1_id}", token=o_tok)
    oview_str = json.dumps(oview, ensure_ascii=False)
    record("optimizer-experiment-view-hides-suites-and-case-ids",
           so == 200 and "trainSuiteId" not in oview and "caseIds" not in oview_str and "expectation" not in oview_str, {"status": so})

    sl, pub_reg = http("GET", "/api/v1/admin/benchmark-runs?runPurpose=REGRESSION&limit=50")
    pub_ids = [i.get("id") or i.get("runId") for i in pub_reg.get("items", [])]
    record("public-run-list-runPurpose-REGRESSION-filter", sl == 200 and reg_run in pub_ids and train_run not in pub_ids and val_run not in pub_ids,
           {"count": len(pub_ids), "hasReg": reg_run in pub_ids, "hasTrain": train_run in pub_ids})

    sc, c1 = http("POST", f"/api/v1/admin/rsi-experiments/{e1_id}/cancel", {"reason": "R04 E2E 验证手动取消"})
    record("cancel-experiment-initial-response", sc == 200 and c1.get("adoptionStatus") == "NONE",
           {"executionStatus": c1.get("executionStatus")})
    deadline2 = time.time() + 60
    while time.time() < deadline2 and c1.get("executionStatus") != "CANCELLED":
        time.sleep(3)
        _, c1 = http("GET", f"/api/v1/admin/rsi-experiments/{e1_id}")
    record("E1-converges-to-CANCELLED-with-adoption-NONE", c1.get("executionStatus") == "CANCELLED" and c1.get("adoptionStatus") == "NONE" and c1.get("status") == "CANCELLED",
           {"executionStatus": c1.get("executionStatus"), "adoptionStatus": c1.get("adoptionStatus"), "status": c1.get("status")})

    eb2 = dict(exp_body, idempotencyKey="r04-e2e-e2-" + uuid.uuid4().hex[:10])
    _, e2 = http("POST", "/api/v1/admin/rsi-experiments", eb2)
    e2_id = e2.get("id")
    _, et2 = http("POST", f"/api/v1/admin/rsi-experiments/{e2_id}/tokens", {"role": "RSI_RUNNER"})
    r2_tok = et2.get("token")
    _, c2s = http("POST", f"/internal/v1/rsi/experiments/{e2_id}/status", {"targetStatus": "RUNNING"}, token=r2_tok)
    record("E2-runner-starts-after-E1-slot-freed", c2s.get("executionStatus") == "RUNNING", c2s)
    s_rt2, r2run = http("POST", "/internal/v1/rsi/runs", {
        "experimentId": e2_id, "benchmarkSuiteId": st_tr, "rsiRoundNo": 1, "agentReleaseId": rel_id,
        "idempotencyKey": "r04-e2-tr-" + uuid.uuid4().hex[:8],
    }, token=r2_tok)
    run2_id = r2run.get("runId") or r2run.get("id")
    report["artifacts"]["crossExpTrainRun"] = run2_id
    sx, xb = http("GET", f"/internal/v1/rsi/runs/{run2_id}", token=o_tok)
    record("cross-experiment-train-run-optimizer-403", sx == 403 and xb.get("code") == "FORBIDDEN", {"status": sx, "code": xb.get("code")})

    http("POST", f"/api/v1/admin/rsi-experiments/{e2_id}/cancel", {"reason": "E2 运行中取消测试"})
    deadline3 = time.time() + 60
    while time.time() < deadline3:
        _, cur = http("GET", f"/api/v1/admin/rsi-experiments/{e2_id}")
        if cur.get("executionStatus") == "CANCELLED":
            break
        time.sleep(3)
    _, c2 = http("GET", f"/api/v1/admin/rsi-experiments/{e2_id}")
    _, r2after = http("GET", f"/api/v1/admin/benchmark-runs/{run2_id}")
    time.sleep(5)
    _, r2later = http("GET", f"/api/v1/admin/benchmark-runs/{run2_id}")
    s_bad_after, _ = http("POST", f"/internal/v1/rsi/experiments/{e2_id}/status", {"targetStatus": "RUNNING"}, token=r2_tok)
    record("E2-cancel-cascades-and-no-auto-resume",
           c2.get("executionStatus") == "CANCELLED" and r2after.get("status") == "CANCELLED" and r2later.get("status") == "CANCELLED" and s_bad_after == 409,
           {"expStatus": c2.get("executionStatus"), "childStatusAfter": r2after.get("status"), "childStatusLater": r2later.get("status"), "restartTransitionStatus": s_bad_after})

    report["passed"] = all(c["ok"] for c in report["checks"])
    report["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    pathlib.Path("/tmp/r04-verification-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    bt = chr(96)
    lines = ["# R04（009）真实环境验证记录（自动生成）", "", f"- 总体结果：**{'PASS' if report['passed'] else 'FAIL'}**",
             f"- 开始：{report['startedAt']}　结束：{report['finishedAt']}",
             f"- 平台：{bt}{BASE}{bt}，MySQL 8.4 容器 {bt}paper-agent-bench-mysql-1{bt}（保留原数据卷在线迁移至 V004）", "",
             "## 逐项检查结果", ""]
    for c in report["checks"]:
        lines.append(f"- [{'x' if c['ok'] else ' '}] **{c['name']}**：{bt}{json.dumps(c['detail'], ensure_ascii=False)}{bt}")
    lines += ["", "## 真实对象 ID", "", bt*3 + "json", json.dumps(report["artifacts"], ensure_ascii=False, indent=2), bt*3]
    pathlib.Path("/tmp/r04-verification-notes.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("OVERALL_PASSED=", report["passed"], flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        import traceback
        traceback.print_exc()
        report["exception"] = repr(exc)
        pathlib.Path("/tmp/r04-verification-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        sys.exit(2)
