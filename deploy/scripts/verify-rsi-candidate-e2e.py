#!/usr/bin/env python3
"""R05 (010) real environment E2E: platform /bundles, S3 candidate store, Worker candidate mount,
container attribution sha256, marker-based behavior flip in real Docker sandbox, and live ARSI bridge."""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile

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
BEHAVIOR_REL = "plugins/paper-instructions/prompts/paper-behavior.md"
MARKER_DIRECTIVE = "BEHAVIOR_DIRECTIVE_ALPHA_9"

report = {
    "requirement": "R05 / 010",
    "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "checks": [],
    "passed": False,
    "artifacts": {},
}


def record(name, ok, detail):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + " :: " + json.dumps(detail, ensure_ascii=False)[:600], flush=True)
    return ok


def http(method, path, body=None, token=None, extra_headers=None, raw_body=None, content_type="application/json",
         timeout=60, expect_json=True):
    headers = {}
    if raw_body is not None:
        headers["Content-Type"] = content_type
        data = raw_body
    else:
        headers["Content-Type"] = content_type
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    if token is not None:
        headers["Authorization"] = "Bearer " + token
    else:
        headers.update(ADMIN_H)
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            if not expect_json:
                return r.status, raw
            return r.status, (json.loads(raw.decode("utf-8")) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        if not expect_json:
            return e.code, raw
        try:
            return e.code, json.loads(raw.decode("utf-8"))
        except Exception:
            return e.code, {"raw": raw.decode("utf-8", errors="replace")}


def sh(cmd, timeout=60):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout, r.stderr


def mysql_scalar(sql):
    kv = dict(l.split("=", 1) for l in (REPO / "deploy/compose/.env").read_text().splitlines()
              if "=" in l and not l.startswith("#"))
    rc, out, err = sh(["/snap/bin/docker", "exec", "paper-agent-bench-mysql-1", "mysql", "-upaper_agent",
                       "-p" + kv["MYSQL_APP_PASSWORD"], "paper_agent", "-N", "-B", "-e", sql])
    if rc != 0:
        raise RuntimeError("mysql failed: " + err)
    return out.strip()


def multipart_body(fields, file_field, filename, file_bytes):
    boundary = "----paRsiBoundary" + uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").encode("utf-8"))
    parts.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"{file_field}\"; filename=\"{filename}\"\r\n"
                  f"Content-Type: application/zip\r\n\r\n").encode("utf-8") + file_bytes + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def zip_dir_canonical(src_dir: pathlib.Path) -> bytes:
    files = sorted([p for p in src_dir.rglob("*") if p.is_file()], key=lambda p: str(p.relative_to(src_dir)).encode("utf-8"))
    import io
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for p in files:
            rel = str(p.relative_to(src_dir)).replace(os.sep, "/")
            zi = zipfile.ZipInfo(rel, date_time=(1980, 1, 1, 0, 0, 0))
            zi.create_system = 3
            zi.external_attr = (0o100644 << 16)
            zf.writestr(zi, p.read_bytes())
    return buf.getvalue()


def publish_suite(purpose, prefix, count):
    ids = []
    for i in range(count):
        ckey = f"{prefix}-{uuid.uuid4().hex[:8]}"
        st, c = http("POST", "/api/v1/admin/benchmark-cases", {
            "caseKey": ckey, "title": f"{prefix} {i}", "kind": "QA", "corpusRevisionId": CORPUS_REV,
            "input": f"请核对实验组与表格编号并给出结论（题目编号 {prefix}-{i}）",
            "expectation": {"requiredKeywords": ["ALPHA_9_APPLIED"]},
            "rubric": "回答包含行为核对标记",
        })
        assert st == 201, (st, c)
        cid = c.get("benchmarkCaseId") or c.get("id")
        http("POST", f"/api/v1/admin/benchmark-cases/{cid}/submit", {})
        req = urllib.request.Request(BASE + f"/api/v1/admin/benchmark-cases/{cid}/review",
                                     data=json.dumps({"decision": "APPROVED"}).encode(), method="PUT",
                                     headers={**ADMIN_H, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            assert r.status == 200
        ids.append(cid)
    st, d = http("POST", "/api/v1/admin/benchmark-suites", {"name": f"R05-{prefix}-" + uuid.uuid4().hex[:5]})
    sid = d.get("benchmarkSuiteId") or d.get("id")
    st, p = http("POST", f"/api/v1/admin/benchmark-suites/{sid}/versions", {
        "purpose": purpose, "corpusRevisionId": CORPUS_REV, "caseIds": ids, "compatibleAgents": ["paper-agent"],
    })
    assert st == 201, (st, p)
    return p.get("benchmarkSuiteId") or sid, ids


def compute_dir_digest(d: pathlib.Path) -> str:
    out = subprocess.run(["python3", str(REPO / "services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py"),
                          "--bundle-dir", str(d), "--digest-only"], capture_output=True, text=True, check=True).stdout.strip()
    return out.splitlines()[-1].strip()


def wait_runs_terminal(run_ids, timeout_s=360):
    result = {}
    deadline = time.time() + timeout_s
    while time.time() < deadline and len(result) < len(run_ids):
        for rid in run_ids:
            if rid in result:
                continue
            s, r = http("GET", f"/api/v1/admin/benchmark-runs/{rid}")
            if s == 200 and r.get("status") in ("COMPLETED", "REVIEW_REQUIRED", "FAILED", "CANCELLED"):
                result[rid] = r
        if len(result) < len(run_ids):
            time.sleep(3)
    return result


def main():
    seed_p = pathlib.Path("/home/shenan/.cache/pa-rsi-baseline/seed.json")
    seed = json.loads(seed_p.read_text(encoding="utf-8"))
    base_release = seed["baseReleaseId"]
    base_digest = seed["baseBundleDigest"]
    base_image_digest = seed["evalImageDigest"]
    report["artifacts"].update({"baseReleaseId": base_release, "baseBundleDigest": base_digest, "evalImageDigest": base_image_digest})

    rc, img_id, _ = sh(["/snap/bin/docker", "image", "inspect", seed["imageRef"], "--format", "{{.Id}}"])
    actual_img_hex = img_id.strip().replace("sha256:", "")
    record("baseline-image-and-s3-reference-present",
           actual_img_hex == base_image_digest and base_release in mysql_scalar(f"SELECT id FROM agent_releases WHERE id='{base_release}'"),
           {"imageIdMatch": actual_img_hex == base_image_digest, "baseReleaseId": base_release})

    # Probe model deployment using rsi-behavior-probe
    model_id = "md-r05-probe-" + uuid.uuid4().hex[:6]
    st, mout = http("POST", "/api/v1/admin/model-deployments", {
        "id": model_id, "modelMode": "LOCAL_ENDPOINT", "provider": "local-openai", "modelId": "rsi-behavior-probe",
        "displayName": "R05 行为探针桩模型", "revisionLabel": "probe-v1", "enabled": True,
        "parameters": {"temperature": 0}, "endpointPolicy": {"baseUrl": "http://model-stub:18099/v1"},
    })
    assert st == 201, (st, mout)
    model_id = mout.get("modelDeploymentId") or mout.get("id")

    tr_suite, tr_ids = publish_suite("RSI_TRAIN", "R05TR", 2)
    va_suite, va_ids = publish_suite("RSI_VAL", "R05VA", 4)
    te_suite, te_ids = publish_suite("RSI_TEST", "R05TE", 4)

    eb = {
        "baseReleaseId": base_release, "targetModelDeploymentId": model_id,
        "trainSuiteId": tr_suite, "valSuiteId": va_suite, "testSuiteId": te_suite,
        "targetScope": {"prompt": True, "skills": ["citation-check"]}, "policyId": "policy.paper-wikiskill",
        "budget": {"maxRounds": 3, "caseExecutionLimit": 200}, "idempotencyKey": "r05-e2e-" + uuid.uuid4().hex[:10],
    }
    st, e = http("POST", "/api/v1/admin/rsi-experiments", eb)
    exp_id = e.get("id")
    report["artifacts"]["experimentId"] = exp_id
    assert st == 202, (st, e)
    _, rt = http("POST", f"/api/v1/admin/rsi-experiments/{exp_id}/tokens", {"role": "RSI_RUNNER", "ttlSeconds": 7200})
    runner_tok = rt["token"]
    _, ot = http("POST", f"/api/v1/admin/rsi-experiments/{exp_id}/tokens", {"role": "RSI_OPTIMIZER", "ttlSeconds": 3600})
    opt_tok = ot["token"]
    http("POST", f"/internal/v1/rsi/experiments/{exp_id}/status", {"targetStatus": "RUNNING"}, token=runner_tok)

    # 1. H0 baseline runs
    def submit_internal(suite_id, round_no, agent_release_id=None, candidate_version=None, bundle_digest=None, idem=None):
        b = {"experimentId": exp_id, "benchmarkSuiteId": suite_id, "rsiRoundNo": round_no,
             "idempotencyKey": idem or ("r05-" + uuid.uuid4().hex[:10])}
        if agent_release_id:
            b["agentReleaseId"] = agent_release_id
        if candidate_version:
            b["candidateVersion"] = candidate_version
        if bundle_digest:
            b["bundleDigest"] = bundle_digest
        return http("POST", "/internal/v1/rsi/runs", b, token=runner_tok)

    st_tr, h0_tr = submit_internal(tr_suite, 1, agent_release_id=base_release)
    st_va, h0_va = submit_internal(va_suite, 0, agent_release_id=base_release)
    h0_tr_id, h0_va_id = h0_tr.get("runId"), h0_va.get("runId")
    report["artifacts"]["h0TrainRun"] = h0_tr_id
    report["artifacts"]["h0ValRun"] = h0_va_id

    h0_done = wait_runs_terminal([h0_tr_id, h0_va_id])
    h0tr = h0_done.get(h0_tr_id, {})
    h0va = h0_done.get(h0_va_id, {})
    record("H0-baseline-runs-complete-and-fail-deterministically",
           h0tr.get("status") == "COMPLETED" and h0va.get("status") == "COMPLETED"
           and h0tr.get("passRate") == 0.0 and h0va.get("passRate") == 0.0
           and (h0tr.get("outcomeCounts") or {}).get("INFRA_ERROR", 1) == 0
           and (h0va.get("outcomeCounts") or {}).get("INFRA_ERROR", 1) == 0,
           {"h0Train": {"status": h0tr.get("status"), "passRate": h0tr.get("passRate"), "oc": h0tr.get("outcomeCounts")},
            "h0Val": {"status": h0va.get("status"), "passRate": h0va.get("passRate"), "oc": h0va.get("outcomeCounts")}})

    # 2. Build pure-Prompt candidate C1 with marker directive
    base_assembled = pathlib.Path("/home/shenan/.cache/pa-rsi-baseline/assemble/bundle")
    c1_dir = pathlib.Path("/tmp/rsi-c1-bundle-" + uuid.uuid4().hex[:6])
    shutil.copytree(base_assembled, c1_dir)
    behavior_file = c1_dir / BEHAVIOR_REL
    original_prompt_bytes = behavior_file.read_bytes()
    new_prompt_text = behavior_file.read_text(encoding="utf-8") + f"\n\n规则 {MARKER_DIRECTIVE}：引用任何表格结论前先核对表号与实验条件是否对应。\n"
    behavior_file.write_text(new_prompt_text, encoding="utf-8")

    c1_digest = compute_dir_digest(c1_dir)
    c1_paper_sha = hashlib.sha256(behavior_file.read_bytes()).hexdigest()
    c1_index_sha = hashlib.sha256((c1_dir / "plugins/paper-instructions/index.js").read_bytes()).hexdigest()
    base_index_sha = hashlib.sha256((base_assembled / "plugins/paper-instructions/index.js").read_bytes()).hexdigest()
    c1_zip = zip_dir_canonical(c1_dir)
    report["artifacts"].update({"candidateBundleDigest": c1_digest, "candidatePaperBehaviorSha256": c1_paper_sha})

    body_bytes, ct = multipart_body({"experimentId": exp_id, "parentCandidateVersion": base_release}, "bundle", "bundle.zip", c1_zip)
    st_u, up = http("POST", "/internal/v1/rsi/bundles", raw_body=body_bytes, content_type=ct, token=runner_tok)
    record("candidate-upload-201-and-canonical-digest-match",
           st_u in (200, 201) and up.get("bundleDigest") == c1_digest and up.get("objectKey") == f"rsi/bundles/{c1_digest}.zip",
           {"status": st_u, "resp": up, "expectedDigest": c1_digest})

    cand_version = "cand-" + c1_digest[:16]
    http("POST", f"/internal/v1/rsi/experiments/{exp_id}/rounds",
         {"roundNo": 1, "candidateVersion": cand_version, "parentVersion": base_release, "bundleDigest": c1_digest,
          "candidateDiff": [{"path": BEHAVIOR_REL, "change": "modify"}]}, token=runner_tok)

    st_cva, cva = submit_internal(va_suite, 1, candidate_version=cand_version, bundle_digest=c1_digest)
    st_ctr, ctr = submit_internal(tr_suite, 1, candidate_version=cand_version, bundle_digest=c1_digest)
    cva_id, ctr_id = cva.get("runId"), ctr.get("runId")
    report["artifacts"]["candValRun"] = cva_id
    report["artifacts"]["candTrainRun"] = ctr_id
    manifest_row = mysql_scalar(f"SELECT frozen_manifest_json FROM benchmark_runs WHERE id='{cva_id}'")
    manifest_obj = json.loads(manifest_row)
    record("candidate-runs-accepted-with-bundleArtifact-manifest",
           st_cva == 202 and st_ctr == 202 and manifest_obj["schemaVersion"] == 2
           and manifest_obj["agent"]["bundleArtifact"]["objectKey"] == f"rsi/bundles/{c1_digest}.zip"
           and manifest_obj["agent"]["candidateVersion"] == cand_version,
           {"stVal": st_cva, "stTrain": st_ctr, "bundleArtifact": manifest_obj["agent"].get("bundleArtifact")})

    c_done = wait_runs_terminal([cva_id, ctr_id], timeout_s=360)
    cva_r, ctr_r = c_done.get(cva_id, {}), c_done.get(ctr_id, {})
    record("candidate-runs-complete-on-same-image-and-improve-passRate",
           cva_r.get("status") == "COMPLETED" and ctr_r.get("status") == "COMPLETED"
           and cva_r.get("passRate") == 1.0 and ctr_r.get("passRate") == 1.0
           and cva_r.get("bundleDigest") == c1_digest and cva_r.get("bundleDigest") != h0va.get("bundleDigest")
           and cva_r.get("evalImageDigest") == h0va.get("evalImageDigest"),
           {"candVal": {"status": cva_r.get("status"), "passRate": cva_r.get("passRate"), "oc": cva_r.get("outcomeCounts"),
                        "bundleDigest": cva_r.get("bundleDigest"), "evalImageDigest": cva_r.get("evalImageDigest")},
            "candTrain": {"status": ctr_r.get("status"), "passRate": ctr_r.get("passRate"), "oc": ctr_r.get("outcomeCounts")},
            "h0BundleDigest": h0va.get("bundleDigest"), "h0EvalImageDigest": h0va.get("evalImageDigest")})

    # Attribution evidence check on candidate cases
    attr_rows = []
    for row in (cva_r.get("caseResults") or [])[:2]:
        evs = [e for e in (row.get("evidence") or []) if e.get("evidenceId") == "ev-bundle-attribution"]
        if evs:
            ev_id = evs[0]["evidenceId"]
            res_id = row.get("resultId") or row.get("id")
            s_ev, ev_obj = http("GET", f"/internal/v1/rsi/runs/{cva_id}/results/{res_id}/evidence/{ev_id}", token=runner_tok)
            attr_rows.append({"httpStatus": s_ev, "type": evs[0].get("type"), "evidenceObj": ev_obj})
    parsed_attrs = []
    for item in attr_rows:
        eo = item["evidenceObj"]
        summ = eo.get("summary") if isinstance(eo, dict) else None
        if isinstance(summ, str):
            try:
                summ = json.loads(summ)
            except Exception:
                pass
        elif isinstance(eo, dict) and "paperBehaviorSha256" in eo:
            summ = eo
        parsed_attrs.append(summ)
    record("candidate-container-sha256-attribution-matches-and-mount-mode-bind-readonly",
           len(parsed_attrs) >= 1 and all(isinstance(a, dict) and a.get("paperBehaviorSha256") == c1_paper_sha
                                        and a.get("containerPaperBehaviorSha256") == c1_paper_sha
                                        and a.get("bundleDigest") == c1_digest
                                        and a.get("bundleMountMode") == "bind-readonly"
                                        for a in parsed_attrs),
           {"parsedAttributionSample": parsed_attrs[:1], "expectedPaperSha": c1_paper_sha, "indexJsMatchesBase": c1_index_sha == base_index_sha})

    # Optimizer still cannot read candidate VAL runs/evidence (R04 boundary preserved on RSI_VAL runs)
    sov, _ = http("GET", f"/internal/v1/rsi/runs/{cva_id}", token=opt_tok)
    record("optimizer-denied-on-RSI_VAL-candidate-run-403", sov == 403, {"status": sov})

    # 3. Negative / guard tests on real platform /bundles and /runs
    def upload_dir(d):
        zb = zip_dir_canonical(d)
        bb, cct = multipart_body({"experimentId": exp_id}, "bundle", "bundle.zip", zb)
        s, r = http("POST", "/internal/v1/rsi/bundles", raw_body=bb, content_type=cct, token=runner_tok)
        return s, r, compute_dir_digest(d)

    bad_index_dir = pathlib.Path("/tmp/rsi-bad-index-" + uuid.uuid4().hex[:6])
    shutil.copytree(base_assembled, bad_index_dir)
    (bad_index_dir / "plugins/paper-instructions/index.js").write_text("export const tampered = true\n")
    s_bi, r_bi, d_bi = upload_dir(bad_index_dir)
    record("tampered-index-js-upload-rejected-422-target-violation",
           s_bi == 422 and r_bi.get("code") == "RSI_TARGET_VIOLATION"
           and "plugins/paper-instructions/index.js" in (r_bi.get("violatedPaths") or []),
           {"status": s_bi, "code": r_bi.get("code"), "violatedPaths": r_bi.get("violatedPaths")})

    # Even after pre-registering a round for the missing bundle digest, /runs rejects with BUNDLE_ARTIFACT_MISSING and creates no run row
    bad_ver = "cand-" + d_bi[:16]
    http("POST", f"/internal/v1/rsi/experiments/{exp_id}/rounds",
         {"roundNo": 2, "candidateVersion": bad_ver, "parentVersion": base_release, "bundleDigest": d_bi}, token=runner_tok)
    runs_before_sql = int(mysql_scalar(f"SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='{exp_id}' AND deleted_at IS NULL"))
    s_missing, r_missing = submit_internal(va_suite, 2, candidate_version=bad_ver, bundle_digest=d_bi, idem="r05-missing-bundle-" + uuid.uuid4().hex[:6])
    runs_after_sql = int(mysql_scalar(f"SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='{exp_id}' AND deleted_at IS NULL"))
    record("missing-s3-bundle-run-intake-422-BUNDLE_ARTIFACT_MISSING-no-run-row",
           s_missing == 422 and r_missing.get("code") == "BUNDLE_ARTIFACT_MISSING" and runs_before_sql == runs_after_sql,
           {"status": s_missing, "code": r_missing.get("code"), "runsBefore": runs_before_sql, "runsAfter": runs_after_sql})

    bad_skill_dir = pathlib.Path("/tmp/rsi-bad-skill-" + uuid.uuid4().hex[:6])
    shutil.copytree(base_assembled, bad_skill_dir)
    other_skill = bad_skill_dir / "plugins/paper-instructions/skills/claim-evidence/SKILL.md"
    if not other_skill.exists():
        other_skill = next(bad_skill_dir.glob("plugins/paper-instructions/skills/*/SKILL.md"))
        if other_skill.parent.name == "citation-check":
            other_skill = next(p for p in bad_skill_dir.glob("plugins/paper-instructions/skills/*/SKILL.md") if p.parent.name != "citation-check")
    other_skill.write_text(other_skill.read_text(encoding="utf-8") + "\n越权改动未授权 Skill\n", encoding="utf-8")
    s_bs, r_bs, _ = upload_dir(bad_skill_dir)
    record("unauthorized-skill-modification-rejected-422", s_bs == 422 and r_bs.get("code") == "RSI_TARGET_VIOLATION",
           {"status": s_bs, "code": r_bs.get("code"), "violatedPaths": r_bs.get("violatedPaths")})

    # 4. Live evaluator.paper-benchmark bridge integration against real platform & real sandboxes
    bridge_input = {
        "platformBaseUrl": BASE,
        "experimentId": exp_id,
        "baseBundleDir": str(base_assembled),
        "baselinePromptBase64": __import__("base64").b64encode(original_prompt_bytes).decode("ascii"),
        "expectedSuccessMetricPath": "metrics.successRate.value.value",
    }
    bridge_input_path = pathlib.Path("/tmp/r05-bridge-live-input.json")
    bridge_input_path.write_text(json.dumps(bridge_input, ensure_ascii=False, indent=2), encoding="utf-8")
    env_bridge = dict(os.environ, RSI_LIVE_RUNNER_TOKEN=runner_tok)
    node_bin = "/home/shenan/.nvm/versions/node/v24.22.1/bin/node"
    rb = subprocess.run([node_bin, str(REPO / "deploy/scripts/verify-rsi-live-bridge.mjs"), str(bridge_input_path)],
                        capture_output=True, text=True, timeout=900, env=env_bridge)
    print("BRIDGE LIVE STDOUT:\n", rb.stdout[-4000:])
    if rb.returncode != 0:
        print("BRIDGE LIVE STDERR:\n", rb.stderr[-3000:])
    br_report_p = pathlib.Path("/tmp/r05-bridge-live-report.json")
    br_report = json.loads(br_report_p.read_text(encoding="utf-8")) if br_report_p.exists() else {"ok": False, "error": "no report"}
    report["bridgeLive"] = br_report
    record("live-evaluator-bridge-candidate-and-guard-rejection-end-to-end", br_report.get("ok") is True, br_report)

    report["passed"] = all(c["ok"] for c in report["checks"])
    report["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    pathlib.Path("/tmp/r05-verification-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    bt = chr(96)
    lines = ["# R05（010）候选评测与 Target 双检真实环境验证记录（自动生成）", "",
             f"- 总体结果：**{'PASS' if report['passed'] else 'FAIL'}**",
             f"- 开始：{report['startedAt']}　结束：{report['finishedAt']}",
             f"- 基线发布 {bt}{base_release}{bt}，基线 bundleDigest {bt}{base_digest}{bt}，沙箱镜像 digest {bt}{base_image_digest}{bt}；候选与 H0 使用完全相同的镜像 ID，仅通过只读 bind mount 覆盖 Bundle 目录。", "",
             "## 逐项检查结果", ""]
    for c in report["checks"]:
        lines.append(f"- [{'x' if c['ok'] else ' '}] **{c['name']}**：{bt}{json.dumps(c['detail'], ensure_ascii=False)}{bt}")
    lines += ["", "## 真实对象 ID", "", bt*3 + "json", json.dumps(report["artifacts"], ensure_ascii=False, indent=2), bt*3]
    pathlib.Path("/tmp/r05-verification-notes.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("R05_OVERALL_PASSED=", report["passed"], flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        import traceback
        traceback.print_exc()
        report["exception"] = repr(exc)
        pathlib.Path("/tmp/r05-verification-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        sys.exit(2)
