#!/usr/bin/env python3
"""Standalone fixture seeder for 008 (R16) Compose evaluation runs (T048).

Generates (or reuses) an ES384 P-384 signing key pair outside the repository, optionally writes
the public key into gitignored deploy/compose/.env (--write-env-key), then uses real admin APIs to:
  1. sign and register a paper-agent release (bundleDigest + current sandbox image .Id hex);
  2. register a LOCAL_ENDPOINT model deployment pointing at model-stub;
  3. create, submit, approve benchmark cases and publish REGRESSION suite versions.

Outputs a JSON seed file (default /home/shenan/.cache/pa-008-e2e/seed.json) reusable by
verify-benchmark-runs-e2e.py and verify-benchmark-runs-browser.mjs.

Usage:
  python3 deploy/scripts/seed-eval-fixtures.py --write-env-key --restart-platform
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

REPO = pathlib.Path(__file__).resolve().parents[2]
FIXTURE_TOOL = REPO / "specs/008-benchmark-run-execution/verification-assets/ReleaseFixtureTool.java"
def sandbox_bundle_digest(image_ref):
    value = docker("image", "inspect", image_ref, "--format",
                   '{{index .Config.Labels "paper-agent.bundle-digest"}}')
    if not value or value == "<no value>" or len(value) != 64:
        raise SystemExit(f"sandbox image missing paper-agent.bundle-digest label: {image_ref} -> {value}")
    return value
def _default_corpus_rev():
    """默认跟随 vendor/transferattack-wiki.lock.json 的语料修订（服务器快照目录需同名存在）；可用 E2E_CORPUS_REV 覆盖。"""
    try:
        lock = json.loads((REPO / "vendor/transferattack-wiki.lock.json").read_text(encoding="utf-8"))
        return lock["commit"]
    except Exception:
        return "d34620c9b4553320dbc8cdff7209536d16b19d33"


CORPUS_REV = os.environ.get("E2E_CORPUS_REV") or _default_corpus_rev()


def request_json(method, url, body=None, admin=True):
    headers = {"Content-Type": "application/json"}
    if admin:
        headers.update({"X-Paper-Agent-User": "admin", "X-Paper-Agent-Role": "ADMIN"})
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp:
        text = resp.read().decode("utf-8")
        return resp.status, json.loads(text) if text else {}


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True).stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://127.0.0.1:18080")
    ap.add_argument("--model-base-url", default="http://model-stub:18099/v1")
    ap.add_argument("--sandbox-image", default="paper-agent-sandbox:0.4.0-rc.2")
    ap.add_argument("--key-dir", default="/home/shenan/.cache/pa-008-e2e-keys")
    ap.add_argument("--out", default="/home/shenan/.cache/pa-008-e2e/seed.json")
    ap.add_argument("--write-env-key", action="store_true")
    ap.add_argument("--restart-platform", action="store_true")
    args = ap.parse_args()

    base = args.base_url.rstrip("/")
    key_dir = pathlib.Path(args.key_dir)
    key_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(["java", str(FIXTURE_TOOL), "keygen", str(key_dir)], check=True, capture_output=True, text=True)
    priv_file = key_dir / "release-p384-private.pk8.b64"
    pub_file = key_dir / "release-p384-public.x509.b64"
    priv_file.chmod(0o600)
    pub_b64 = pub_file.read_text(encoding="utf-8").strip()

    if args.write_env_key:
        env_path = REPO / "deploy/compose/.env"
        lines = env_path.read_text(encoding="utf-8").splitlines()
        replaced = False
        out_lines = []
        for l in lines:
            if l.startswith("PAPER_AGENT_RELEASE_KEY_2026="):
                out_lines.append(f"PAPER_AGENT_RELEASE_KEY_2026={pub_b64}")
                replaced = True
            else:
                out_lines.append(l)
        if not replaced:
            out_lines.append(f"PAPER_AGENT_RELEASE_KEY_2026={pub_b64}")
        env_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
        print("Wrote PAPER_AGENT_RELEASE_KEY_2026 to deploy/compose/.env (gitignored)")
    if args.restart_platform:
        docker("restart", "paper-agent-bench-platform-app-1")
    for _ in range(60):
        try:
            r = urllib.request.urlopen(f"{base}/actuator/health", timeout=5)
            if r.status == 200:
                break
        except Exception:
            pass
        time.sleep(2)

    raw_id = docker("image", "inspect", args.sandbox_image, "--format", "{{.Id}}")
    image_hex = raw_id.split(":", 1)[1] if raw_id.startswith("sha256:") else raw_id
    bundle_digest = sandbox_bundle_digest(args.sandbox_image)
    tag = uuid.uuid4().hex[:6]
    release_id = f"paper-agent@0.4.3-e2e-{tag}"
    version = f"0.4.3-e2e-{tag}"
    manifest_path = key_dir / f"manifest-{release_id}.json"
    subprocess.run(["java", str(FIXTURE_TOOL), "write-manifest", str(manifest_path), release_id, version,
                    bundle_digest, image_hex, "1.0"], check=True, capture_output=True, text=True)
    sig = subprocess.run(["java", str(FIXTURE_TOOL), "sign", str(priv_file), str(manifest_path)],
                         check=True, capture_output=True, text=True).stdout.strip()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    st, out = request_json("POST", f"{base}/api/v1/admin/agents/paper-agent/releases",
                           {"manifest": manifest, "signature": sig})
    assert st == 201, (st, out)
    actual_release_id = out.get("releaseId") or release_id

    model_dep_id = f"md-e2e-{uuid.uuid4().hex[:8]}"
    st, mout = request_json("POST", f"{base}/api/v1/admin/model-deployments", {
        "id": model_dep_id, "modelMode": "LOCAL_ENDPOINT", "provider": "local-openai", "modelId": "frozen-model",
        "displayName": f"E2E 冻结桩模型 {model_dep_id[-4:]}", "revisionLabel": "stub-v1", "enabled": True,
        "parameters": {"temperature": 0}, "endpointPolicy": {"baseUrl": args.model_base_url},
    })
    assert st == 201, (st, mout)
    model_dep_id = mout.get("modelDeploymentId") or model_dep_id

    def make_suite(specs):
        case_ids = []
        for idx, spec in enumerate(specs):
            _, c = request_json("POST", f"{base}/api/v1/admin/benchmark-cases", {
                "caseKey": "CE2E-" + uuid.uuid4().hex[:8], "title": spec["title"], "kind": "QA",
                "corpusRevisionId": CORPUS_REV, "input": spec["prompt"], "expectation": spec["expectation"],
                "rubric": "按正确性与事实一致性评分",
            })
            cid = c["benchmarkCaseId"]
            request_json("POST", f"{base}/api/v1/admin/benchmark-cases/{cid}/submit", {})
            request_json("PUT", f"{base}/api/v1/admin/benchmark-cases/{cid}/review", {"decision": "APPROVED"})
            case_ids.append(cid)
        _, draft = request_json("POST", f"{base}/api/v1/admin/benchmark-suites", {"name": "E2E种子集-" + uuid.uuid4().hex[:6]})
        draft_id = draft["benchmarkSuiteId"]
        _, ver = request_json("POST", f"{base}/api/v1/admin/benchmark-suites/{draft_id}/versions", {
            "purpose": "REGRESSION", "corpusRevisionId": CORPUS_REV, "caseIds": case_ids,
            "compatibleAgents": ["paper-agent"],
        })
        return ver.get("benchmarkSuiteId") or draft_id

    uc02_suite = make_suite([
        {"title": "PASS-A", "prompt": "E2EMK_PASS_A 请说明迁移学习方法论要点", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"title": "PASS-B", "prompt": "E2EMK_PASS_B 请解释对抗样本的基本定义", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"title": "FAIL-C", "prompt": "E2EMK_FAIL_C 请给出错误的结论", "expectation": {"requiredKeywords": ["正确结论"]}},
        {"title": "PEND-D", "prompt": "E2EMK_PEND_D 开放讨论论文贡献", "expectation": {"requiredKeywords": ["正确结论"], "requiresHumanReview": True}},
    ])
    uc03_suite = make_suite([
        {"title": f"SLOW-{i}", "prompt": f"E2ESLOW{i} 慢速推理题", "expectation": {"requiredKeywords": ["正确结论"]}}
        for i in range(6)
    ])

    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    prev = {}
    if out_path.exists():
        try:
            prev = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            prev = {}
    seed = {
        "releaseId": actual_release_id,
        "modelDeploymentId": model_dep_id,
        "imageDigest": image_hex,
        "bundleDigest": bundle_digest,
        "uc02SuiteId": uc02_suite,
        "uc03SuiteId": uc03_suite,
        "corpusRevisionId": CORPUS_REV,
        "publicKeyX509Base64": pub_b64,
    }
    for keep in ("verifiedRunId", "verifiedBrowserRunId"):
        if prev.get(keep):
            seed[keep] = prev[keep]
    out_path.write_text(json.dumps(seed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"SEED_OK wrote {out_path} releaseId={actual_release_id} modelDeploymentId={model_dep_id} uc02Suite={uc02_suite}")


if __name__ == "__main__":
    main()
