#!/usr/bin/env python3
"""UC-04 / FR-006: cross-verify the Compose SeaweedFS S3 endpoint with an independent
curl SigV4 client and the platform Java S3ObjectStore component.

Run from WSL inside the repository root (Compose stack healthy, S3 loopback port published):
    python3 deploy/scripts/verify-s3.py
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import random
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / "deploy" / "compose" / ".env"
ENV_EXAMPLE = ROOT / "deploy" / "compose" / ".env.example"
MAVEN_SETTINGS = ROOT / "deploy" / "compose" / "maven-settings.xml"
APP_POM = ROOT / "services" / "benchmark-platform" / "platform-app" / "pom.xml"
REGION = "us-east-1"
BUCKET = "paper-agent-evidence"


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    source = ENV_FILE if ENV_FILE.exists() else ENV_EXAMPLE
    if source.exists():
        for line in source.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def curl(args: list[str], timeout: int = 120) -> subprocess.CompletedProcess:
    return subprocess.run(["curl", "-sS", "--max-time", str(timeout), *args], capture_output=True)


def sigv4_args(access: str, secret: str, method: str, url: str, extra: list[str], output: Path | None = None) -> tuple[int, str]:
    args = ["--aws-sigv4", "aws:amz:us-east-1:s3", "--user", f"{access}:{secret}", "-X", method, url, "-w", "%{http_code}"]
    if output is not None:
        args += ["-o", str(output)]
    else:
        args += ["-o", "/dev/null"]
    result = curl(args + extra)
    text = result.stdout.decode("utf-8", "replace").strip()
    code = int(text[-3:]) if len(text) >= 3 and text[-3:].isdigit() else 0
    return code, text


def head_info(access: str, secret: str, url: str) -> tuple[int, dict[str, str]]:
    result = curl(["-I", "--aws-sigv4", "aws:amz:us-east-1:s3", "--user", f"{access}:{secret}", url])
    text = result.stdout.decode("utf-8", "replace")
    status = 0
    headers: dict[str, str] = {}
    for line in text.splitlines():
        if line.startswith("HTTP/"):
            parts = line.split()
            if len(parts) >= 2 and parts[1].isdigit():
                status = int(parts[1])
        elif ":" in line:
            name, value = line.split(":", 1)
            headers[name.strip().lower()] = value.strip()
    return status, headers


def list_keys(access: str, secret: str, endpoint: str, prefix: str) -> list[str]:
    url = f"{endpoint}/{BUCKET}?list-type=2&prefix={urllib.parse.quote(prefix, safe='')}"
    import re
    args = ["--aws-sigv4", "aws:amz:us-east-1:s3", "--user", f"{access}:{secret}", "-X", "GET", url]
    result = curl(args)
    body = result.stdout.decode("utf-8", "replace")
    if result.returncode != 0 or "<ListBucketResult" not in body:
        raise AssertionError(f"S3 list failed for prefix {prefix}: {body[:300]}")
    return re.findall(r"<Key>(.*?)</Key>", body)


def build_payload(size: int, seed: int) -> bytes:
    rng = random.Random(seed)
    header = "评测日志 evidence payload 🧪📄 — 中文+emoji+二进制 ".encode("utf-8")
    body = header + rng.randbytes(size - len(header))
    return body


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json-report", default="")
    args = parser.parse_args()

    env = load_env()
    access = env.get("S3_ACCESS_KEY") or "paper-agent-dev-access-key"
    secret = env.get("S3_SECRET_KEY") or "paper-agent-dev-secret-key-2026"
    host_port = env.get("S3_HOST_PORT") or "18333"
    endpoint = f"http://127.0.0.1:{host_port}"
    run_id = "verify-" + time.strftime("%Y%m%d%H%M%S", time.gmtime()) + "-" + os.urandom(3).hex()
    report: dict[str, object] = {"endpoint": endpoint, "bucket": BUCKET, "runId": run_id, "steps": []}

    with tempfile.TemporaryDirectory(prefix="pa-005-s3-") as tmp:
        tmpdir = Path(tmp)
        # 1. Ensure bucket exists (independent client, idempotent).
        code, code_text = sigv4_args(access, secret, "PUT", f"{endpoint}/{BUCKET}", [])
        if code not in (200, 409):
            raise AssertionError(f"independent bucket create returned {code}: {code_text[:200]}")
        head_status, _ = head_info(access, secret, f"{endpoint}/{BUCKET}")
        assert head_status == 200, f"head bucket status {head_status}"
        report["bucketExists"] = True
        report["steps"].append({"step": "ensure-bucket", "putStatus": code, "headStatus": head_status})

        # 2. Independent client uploads a >1 MiB multilingual binary object.
        payload = build_payload(1_310_720, 20261224)
        payload_sha = hashlib.sha256(payload).hexdigest()
        local_file = tmpdir / "independent-upload.bin"
        local_file.write_bytes(payload)
        independent_key = f"evidence/runs/{run_id}/independent-upload.bin"
        independent_url = f"{endpoint}/{BUCKET}/{urllib.parse.quote(independent_key, safe='/')}"
        put_code, put_text = sigv4_args(access, secret, "PUT", independent_url, [
            "-H", f"x-amz-meta-sha256: {payload_sha}",
            "-H", "Content-Type: application/vnd.paper-agent.evidence+bin",
            "--data-binary", f"@{local_file}",
        ])
        assert put_code == 200, f"independent PUT returned {put_code}: {put_text[:200]}"
        h_status, headers = head_info(access, secret, independent_url)
        assert h_status == 200
        assert headers.get("x-amz-meta-sha256") == payload_sha, f"head metadata sha256 mismatch: {headers.get('x-amz-meta-sha256')}"
        assert int(headers.get("content-length", "-1")) == len(payload)
        downloaded = tmpdir / "independent-download.bin"
        get_code, _ = sigv4_args(access, secret, "GET", independent_url, [], output=downloaded)
        assert get_code == 200
        got = downloaded.read_bytes()
        got_sha = hashlib.sha256(got).hexdigest()
        assert len(got) == len(payload) and got_sha == payload_sha and got == payload
        report["independent"] = {
            "key": independent_key, "size": len(payload), "sha256": payload_sha,
            "putStatus": put_code, "headStatus": h_status, "headContentLength": int(headers.get("content-length", "-1")),
            "headMetadataSha256": headers.get("x-amz-meta-sha256"), "getStatus": get_code,
            "downloadedSize": len(got), "downloadedSha256": got_sha, "bytesEqual": got == payload,
        }
        report["steps"].append({"step": "independent-upload-download", "size": len(payload), "sha256": payload_sha})

        # 3. Platform S3ObjectStore (Java, real Compose SeaweedFS) uploads >1 MiB object.
        platform_report = tmpdir / "platform-s3-report.json"
        mvn_cmd = [
            "flock", "-w", "1800", "/tmp/pa-mvn-global.lock",
            "mvn", "-B", "-q", "-s", str(MAVEN_SETTINGS), "-f", str(APP_POM),
            "test", "-Dtest=S3ObjectStoreComposeIT", "-DfailIfNoTests=true", "-DpaperAgent.it.mysql=false",
            f"-DpaperAgent.s3.compose.endpoint={endpoint}",
            f"-DpaperAgent.s3.compose.accessKey={access}",
            f"-DpaperAgent.s3.compose.secretKey={secret}",
            f"-DpaperAgent.s3.compose.bucket={BUCKET}",
            f"-DpaperAgent.s3.compose.report={platform_report}",
        ]
        mvn = subprocess.run(mvn_cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
        if mvn.returncode != 0 or not platform_report.exists():
            sys.stderr.write(mvn.stdout[-3000:] + "\n" + mvn.stderr[-3000:] + "\n")
            raise AssertionError(f"platform S3ObjectStoreComposeIT failed (exit {mvn.returncode})")
        if not platform_report.exists():
            raise AssertionError("platform S3 compose report was not written")
        platform = json.loads(platform_report.read_text(encoding="utf-8"))
        pkey = platform["key"]
        psha = platform["sha256"]
        psize = platform["size"]
        assert psize > 1_048_576 and len(psha) == 64
        # 4. Independent client downloads the platform-uploaded object and compares bytes.
        platform_url = f"{endpoint}/{BUCKET}/{urllib.parse.quote(pkey, safe='/')}"
        p_head_status, p_headers = head_info(access, secret, platform_url)
        assert p_head_status == 200, f"platform object head {p_head_status}"
        assert p_headers.get("x-amz-meta-sha256") == psha, f"platform object metadata mismatch: {p_headers.get('x-amz-meta-sha256')}"
        assert int(p_headers.get("content-length", "-1")) == psize
        platform_download = tmpdir / "platform-download.bin"
        p_get_code, _ = sigv4_args(access, secret, "GET", platform_url, [], output=platform_download)
        assert p_get_code == 200
        p_got = platform_download.read_bytes()
        p_got_sha = hashlib.sha256(p_got).hexdigest()
        assert len(p_got) == psize and p_got_sha == psha
        report["platformUpload"] = {
            "key": pkey, "size": psize, "sha256": psha, "contentType": platform.get("contentType"),
            "independentHeadStatus": p_head_status, "independentHeadContentLength": int(p_headers.get("content-length", "-1")),
            "independentHeadMetadataSha256": p_headers.get("x-amz-meta-sha256"),
            "independentGetStatus": p_get_code, "independentDownloadedSize": len(p_got),
            "independentDownloadedSha256": p_got_sha, "bytesEqualSha256": p_got_sha == psha,
        }
        report["steps"].append({"step": "platform-upload-independent-download", "key": pkey, "size": psize, "sha256": psha})

        # 5. Delete objects and verify HEAD 404 / list absence from the independent client.
        del_code, _ = sigv4_args(access, secret, "DELETE", independent_url, [])
        assert del_code in (204, 200), f"delete independent object returned {del_code}"
        after_status, _ = head_info(access, secret, independent_url)
        assert after_status == 404, f"deleted independent object still head {after_status}"
        assert list_keys(access, secret, endpoint, f"evidence/runs/{run_id}/independent-upload.bin") == []

        p_del_code, _ = sigv4_args(access, secret, "DELETE", platform_url, [])
        assert p_del_code in (204, 200), f"delete platform object returned {p_del_code}"
        p_after_status, _ = head_info(access, secret, platform_url)
        assert p_after_status == 404, f"deleted platform object still head {p_after_status}"
        assert list_keys(access, secret, endpoint, pkey) == []
        remaining = list_keys(access, secret, endpoint, f"evidence/runs/{run_id}/")
        assert remaining == [], f"prefix not empty after deletes: {remaining}"
        report["deletion"] = {
            "independentKeyDeleteStatus": del_code, "independentKeyHeadAfterDelete": after_status,
            "platformKeyDeleteStatus": p_del_code, "platformKeyHeadAfterDelete": p_after_status,
            "prefixRemainingKeys": remaining,
        }
        report["steps"].append({"step": "delete-and-confirm-absent"})

        # 6. Optional: platform deleteByPrefix on real SeaweedFS (3 objects under its own run prefix).
        del_report = tmpdir / "platform-s3-delete-report.json"
        mvn_del = subprocess.run([
            "flock", "-w", "1800", "/tmp/pa-mvn-global.lock",
            "mvn", "-B", "-q", "-s", str(MAVEN_SETTINGS), "-f", str(APP_POM),
            "test", "-Dtest=S3ObjectStoreComposeIT#deletesBatchByPrefixOnRealComposeS3", "-DfailIfNoTests=true", "-DpaperAgent.it.mysql=false",
            f"-DpaperAgent.s3.compose.endpoint={endpoint}",
            f"-DpaperAgent.s3.compose.accessKey={access}",
            f"-DpaperAgent.s3.compose.secretKey={secret}",
            f"-DpaperAgent.s3.compose.bucket={BUCKET}",
            f"-DpaperAgent.s3.compose.report={del_report}",
        ], cwd=ROOT, capture_output=True, text=True, timeout=600)
        del_report = Path(str(del_report) + ".delete.json")
        if mvn_del.returncode != 0 or not del_report.exists():
            sys.stderr.write(mvn_del.stdout[-3000:] + "\n" + mvn_del.stderr[-3000:] + "\n")
            raise AssertionError(f"platform deleteByPrefix IT failed (exit {mvn_del.returncode})")
        delete_check = json.loads(del_report.read_text(encoding="utf-8"))
        remaining_after_platform_delete = list_keys(access, secret, endpoint, delete_check["prefix"])
        assert remaining_after_platform_delete == [], f"platform deleteByPrefix left keys: {remaining_after_platform_delete}"
        report["platformDeleteByPrefix"] = {**delete_check, "remainingKeysAfterIndependentList": remaining_after_platform_delete}
        report["steps"].append({"step": "platform-deleteByPrefix-independent-list-empty"})

    report["ok"] = True
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.json_report:
        Path(args.json_report).write_text(text, encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
