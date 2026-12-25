#!/usr/bin/env python3
'''Prepare and publish the RSI baseline bundle (R05/R06).

Steps (non --dry-run):
  1. Assemble baseline bundle via sandbox-runner/scripts/prepare-bundle.py and compute bundleDigest.
  2. Build (or reuse with --skip-build) the sandbox image via build-image.sh using locked DSH
     install source, then verify image label paper-agent.bundle-digest == bundleDigest and read
     the 64-hex image ID as evalImageDigest.
  3. Write a canonical deterministic zip (sorted POSIX paths, fixed mtime 1980-01-01T00:00:00Z,
     mode 0644, ZIP_STORED) and re-verify the digest after unpacking.
  4. Upload to SeaweedFS S3 at rsi/base-bundles/<bundleDigest>.zip using SigV4 path-style PUT,
     skipping duplicate PUT when the existing object sha256 matches, and verifying GET back.
  5. Generate/reuse an ES384 (P-384) key pair with ReleaseFixtureTool.java, optionally write the
     public key to deploy/compose/.env (--write-env-key / --no-write-env-key, default: enabled),
     restart platform-app when requested or when signature verification rejects the key (auto),
     sign the manifest and POST /api/v1/admin/agents/paper-agent/releases expecting 201.
  6. Write the seed JSON to --out and print it to stdout.

Recommended integration-window command (WSL Ubuntu-24.04):
  python3 deploy/scripts/prepare-rsi-baseline.py --write-env-key --restart-platform
  python3 deploy/scripts/prepare-rsi-baseline.py --skip-build --write-env-key

Preflight / local check without touching Docker, S3, .env or the platform:
  python3 deploy/scripts/prepare-rsi-baseline.py --dry-run
'''
from __future__ import annotations

import argparse
import datetime
import hashlib
import hmac
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
sys.dont_write_bytecode = True
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

SCRIPT = pathlib.Path(__file__).resolve()
REPO = SCRIPT.parents[2]
COMPOSE_DIR = REPO / 'deploy/compose'
ENV_FILE = COMPOSE_DIR / '.env'
BUNDLE_SCRIPTS = REPO / 'services/benchmark-platform/sandbox-runner/scripts'
PREPARE_BUNDLE = BUNDLE_SCRIPTS / 'prepare-bundle.py'
BUILD_IMAGE = BUNDLE_SCRIPTS / 'build-image.sh'
FIXTURE_TOOL = REPO / 'specs/008-benchmark-run-execution/verification-assets/ReleaseFixtureTool.java'

DEFAULT_IMAGE_REF = 'paper-agent-sandbox:0.2.2-rc.5-rsi'
DEFAULT_S3_BUCKET = 'paper-agent-evidence'
DEFAULT_S3_ACCESS_KEY = 'paper-agent-dev-access-key'
DEFAULT_S3_SECRET_KEY = 'paper-agent-dev-secret-key-2026'
DEFAULT_S3_HOST_PORT = '18333'
DEFAULT_KEY_DIR = '/home/shenan/.cache/pa-rsi-baseline-keys'
DEFAULT_OUT = '/home/shenan/.cache/pa-rsi-baseline/seed.json'
DSH_INSTALL_SOURCE = '/home/shenan/.local/tools/dsh-0.2.2-rc.5'
PLATFORM_CONTAINER = 'paper-agent-bench-platform-app-1'
CONTRACT_VERSION = '1.0'
REQUIRED_BUNDLE_FILES = (
    'plugins/paper-instructions/prompts/paper-behavior.md',
    'plugins/paper-instructions/AGENTS.md',
)
TOOL_PATH = (
    '/home/shenan/.local/tools/jdk-21.0.13.1+2/bin:'
    '/home/shenan/.nvm/versions/node/v24.22.1/bin:/snap/bin:'
    + os.environ.get('PATH', '') + ':/usr/local/bin:/usr/bin:/bin'
)


class ReleaseRegistrationError(RuntimeError):
    def __init__(self, status: int, body):
        super().__init__(f'release registration failed with HTTP {status}: {body}')
        self.status = status
        self.body = body


def tool_env(extra: dict | None = None) -> dict:
    env = os.environ.copy()
    env['PATH'] = TOOL_PATH
    if extra:
        env.update(extra)
    return env


def run(cmd: list[str], *, env: dict | None = None, cwd: pathlib.Path | None = None, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(cmd, env=env or tool_env(), cwd=str(cwd) if cwd else None,
                            capture_output=True, text=True)
    if check and result.returncode != 0:
        raise RuntimeError(
            f'command failed ({result.returncode}): {cmd}\nstdout: {result.stdout}\nstderr: {result.stderr}'
        )
    return result


def load_env_file(path: pathlib.Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for line in path.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        values[key.strip()] = value.strip()
    return values


def set_env_value(path: pathlib.Path, key: str, value: str) -> bool:
    '''Replace or append KEY=VALUE in a dotenv file; return True if changed.'''
    lines = path.read_text(encoding='utf-8').splitlines() if path.is_file() else []
    prefix = key + '='
    out: list[str] = []
    replaced = False
    changed = False
    for line in lines:
        if line.startswith(prefix):
            if not replaced:
                out.append(prefix + value)
                changed = changed or line != prefix + value
                replaced = True
            else:
                out.append(line)
        else:
            out.append(line)
    if not replaced:
        out.append(prefix + value)
        changed = True
    if changed:
        path.write_text('\n'.join(out) + '\n', encoding='utf-8', newline='\n')
    return changed


def load_prepare_bundle_module():
    spec = importlib.util.spec_from_file_location('pa_prepare_bundle', PREPARE_BUNDLE)
    if spec is None or spec.loader is None:
        raise RuntimeError(f'cannot load {PREPARE_BUNDLE}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def compute_bundle_digest(bundle_dir: pathlib.Path) -> str:
    '''Exact same canonical algorithm as prepare-bundle.py / SandboxRunner.computeBundleDigest.'''
    return str(load_prepare_bundle_module().compute_bundle_digest(bundle_dir))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def assemble_bundle(repo_root: pathlib.Path, work_dir: pathlib.Path) -> dict:
    out_dir = work_dir / 'assemble'
    result = run([
        sys.executable, str(PREPARE_BUNDLE),
        '--repo-root', str(repo_root), '--out', str(out_dir),
    ])
    info: dict[str, str] = {}
    for line in result.stdout.splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            info[k.strip()] = v.strip()
    bundle_dir = pathlib.Path(info.get('bundleDir') or (out_dir / 'bundle'))
    bundle_digest = info.get('bundleDigest') or compute_bundle_digest(bundle_dir)
    missing = [rel for rel in REQUIRED_BUNDLE_FILES if not (bundle_dir / rel).is_file()]
    if missing:
        raise RuntimeError(
            'assembled baseline bundle is missing required file(s): ' + ', '.join(missing)
            + '; finish the R05 baseline behavior prompt files before publishing the baseline'
        )
    recomputed = compute_bundle_digest(bundle_dir)
    if recomputed != bundle_digest:
        raise RuntimeError(f'bundleDigest mismatch after assembly: {bundle_digest} != {recomputed}')
    return {
        'bundleDir': str(bundle_dir),
        'bundleDigest': bundle_digest,
        'fileCount': int(info.get('fileCount', '0')),
        'skillCount': int(info.get('skillCount', '0')),
    }


def canonical_zip(bundle_dir: pathlib.Path, zip_path: pathlib.Path) -> dict:
    root = bundle_dir.resolve()
    rels = []
    for p in root.rglob('*'):
        if p.is_symlink():
            raise RuntimeError(f'bundle contains symlink, refusing: {p}')
        if p.is_file():
            rels.append(p.relative_to(root).as_posix())
    rels.sort(key=lambda s: s.encode('utf-8'))
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_STORED) as zf:
        for rel in rels:
            zi = zipfile.ZipInfo(filename=rel, date_time=(1980, 1, 1, 0, 0, 0))
            zi.create_system = 3
            zi.external_attr = 0o100644 << 16
            zi.compress_type = zipfile.ZIP_STORED
            zf.writestr(zi, (root / rel).read_bytes())
    return {'fileCount': len(rels), 'zipPath': str(zip_path), 'sizeBytes': zip_path.stat().st_size}


def verify_zip_digest(zip_path: pathlib.Path, expected_digest: str) -> int:
    with tempfile.TemporaryDirectory(prefix='pa-rsi-zip-verify-') as tmp:
        target = pathlib.Path(tmp)
        with zipfile.ZipFile(zip_path, 'r') as zf:
            for info in zf.infolist():
                rel = info.filename
                mode = (info.external_attr >> 16) & 0o170000
                if (
                    rel.startswith('/') or '\\' in rel
                    or any(part in ('', '.', '..') for part in rel.split('/'))
                    or mode not in (0, 0o100000)
                ):
                    raise RuntimeError(f'unsafe zip entry: {rel}')
                dest = target / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(zf.read(info))
        actual = compute_bundle_digest(target)
        if actual != expected_digest:
            raise RuntimeError(f'canonical zip unpack digest mismatch: {actual} != {expected_digest}')
        return sum(1 for p in target.rglob('*') if p.is_file())


def sigv4_headers(
    method: str,
    url: str,
    access_key: str,
    secret_key: str,
    payload: bytes = b'',
    *,
    region: str = 'us-east-1',
    service: str = 's3',
    extra_headers: dict[str, str] | None = None,
    now: datetime.datetime | None = None,
) -> dict[str, str]:
    '''AWS SigV4 headers for path-style S3 requests (SeaweedFS S3 compatible).'''
    parsed = urllib.parse.urlsplit(url)
    canonical_uri = urllib.parse.quote(parsed.path or '/', safe='/')
    query = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    canonical_query = '&'.join(
        urllib.parse.quote(k, safe='~') + '=' + urllib.parse.quote(v, safe='~')
        for k, v in sorted(query)
    )
    payload_hash = sha256_bytes(payload)
    stamp = now or datetime.datetime.now(datetime.timezone.utc)
    amz_date = stamp.strftime('%Y%m%dT%H%M%SZ')
    datestamp = stamp.strftime('%Y%m%d')
    headers = {
        'host': parsed.netloc,
        'x-amz-content-sha256': payload_hash,
        'x-amz-date': amz_date,
    }
    if extra_headers:
        headers.update({k.lower(): str(v).strip() for k, v in extra_headers.items()})
    signed_headers = ';'.join(sorted(headers))
    canonical_headers = ''.join(f'{k}:{headers[k]}\n' for k in sorted(headers))
    canonical_request = '\n'.join([
        method.upper(), canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash,
    ])
    scope = f'{datestamp}/{region}/{service}/aws4_request'
    string_to_sign = '\n'.join([
        'AWS4-HMAC-SHA256', amz_date, scope, sha256_bytes(canonical_request.encode('utf-8')),
    ])
    def sign(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode('utf-8'), hashlib.sha256).digest()
    signing_key = sign(sign(sign(sign(('AWS4' + secret_key).encode('utf-8'), datestamp), region), service), 'aws4_request')
    signature = hmac.new(signing_key, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()
    headers['Authorization'] = (
        f'AWS4-HMAC-SHA256 Credential={access_key}/{scope}, '
        f'SignedHeaders={signed_headers}, Signature={signature}'
    )
    return headers


def s3_request(
    method: str,
    url: str,
    access_key: str,
    secret_key: str,
    payload: bytes = b'',
    *,
    region: str = 'us-east-1',
    extra_headers: dict[str, str] | None = None,
) -> tuple[int, dict, bytes]:
    body = payload if method.upper() == 'PUT' else None
    headers = sigv4_headers(
        method, url, access_key, secret_key, payload,
        region=region, extra_headers=extra_headers,
    )
    req = urllib.request.Request(url, data=body, method=method.upper(), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as err:
        detail = err.read()
        if err.code == 404 and method.upper() in ('HEAD', 'GET'):
            return 404, dict(err.headers), detail
        raise RuntimeError(f'S3 {method} {url} failed: HTTP {err.code} {detail[:400]!r}') from err


def ensure_bucket(
    endpoint: str, bucket: str, access_key: str, secret_key: str, *, region: str = 'us-east-1',
) -> None:
    base = endpoint.rstrip('/')
    url = f'{base}/{bucket}'
    status, _, _ = s3_request('HEAD', url, access_key, secret_key, region=region)
    if status == 200:
        return
    put_status, _, _ = s3_request('PUT', url, access_key, secret_key, region=region)
    if put_status not in (200, 201, 204):
        raise RuntimeError(f'cannot create S3 bucket {bucket}: HTTP {put_status}')


def upload_bundle_to_s3(
    endpoint: str,
    bucket: str,
    key: str,
    payload: bytes,
    access_key: str,
    secret_key: str,
    *,
    region: str = 'us-east-1',
) -> dict:
    base = endpoint.rstrip('/')
    url = f'{base}/{bucket}/{key}'
    expected_sha = sha256_bytes(payload)
    try:
        status, headers, _ = s3_request('HEAD', url, access_key, secret_key, region=region)
    except RuntimeError as err:
        if 'NoSuchBucket' in str(err):
            ensure_bucket(endpoint, bucket, access_key, secret_key, region=region)
            status, headers, _ = s3_request('HEAD', url, access_key, secret_key, region=region)
        else:
            raise
    if status == 200:
        content_length = headers.get('Content-Length') or headers.get('content-length')
        if content_length is None or int(content_length) == len(payload):
            _, _, existing = s3_request('GET', url, access_key, secret_key, region=region)
            if sha256_bytes(existing) == expected_sha:
                return {'uploaded': False, 'sizeBytes': len(payload), 'sha256': expected_sha, 'url': url}
    put_status, _, _ = s3_request(
        'PUT', url, access_key, secret_key, payload,
        region=region, extra_headers={'Content-Type': 'application/zip'},
    )
    if put_status not in (200, 201, 204):
        raise RuntimeError(f'S3 PUT failed: HTTP {put_status}')
    _, _, readback = s3_request('GET', url, access_key, secret_key, region=region)
    if sha256_bytes(readback) != expected_sha:
        raise RuntimeError('S3 GET readback sha256 mismatch after upload')
    return {'uploaded': True, 'sizeBytes': len(payload), 'sha256': expected_sha, 'url': url}


def docker(*args: str) -> str:
    return run(['docker', *args]).stdout.strip()


def read_image_metadata(image_ref: str, expected_bundle_digest: str) -> str:
    label = docker('image', 'inspect', '-f', '{{index .Config.Labels "paper-agent.bundle-digest"}}', image_ref)
    if label != expected_bundle_digest:
        raise RuntimeError(
            f'sandbox image {image_ref} bundle-digest label ({label}) != assembled bundleDigest ({expected_bundle_digest}); '
            'the image was not built from the current source tree'
        )
    raw_id = docker('image', 'inspect', '-f', '{{.Id}}', image_ref)
    image_hex = raw_id.split(':', 1)[1] if raw_id.startswith('sha256:') else raw_id
    if not re.fullmatch(r'[0-9a-fA-F]{64}', image_hex):
        raise RuntimeError(f'unexpected image ID digest: {raw_id!r}')
    return image_hex.lower()


def build_image(image_ref: str, expected_bundle_digest: str) -> str:
    if pathlib.Path(DSH_INSTALL_SOURCE).is_dir() is False:
        raise RuntimeError(f'locked DSH install source not found: {DSH_INSTALL_SOURCE}')
    build_repo_root = BUILD_IMAGE.parents[4].resolve()
    if build_repo_root != REPO.resolve():
        raise RuntimeError(
            f'build-image.sh uses repo root {build_repo_root}, which differs from {REPO}; '
            'pass the checkout repo root to --repo-root'
        )
    env = tool_env({'DSH_INSTALL_SOURCE': DSH_INSTALL_SOURCE})
    subprocess.run(['bash', str(BUILD_IMAGE), image_ref], env=env, check=True, text=True)
    return read_image_metadata(image_ref, expected_bundle_digest)


def request_json(method: str, url: str, body=None, *, admin: bool = True) -> tuple[int, dict]:
    headers = {'Content-Type': 'application/json'}
    if admin:
        headers.update({'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN'})
    data = json.dumps(body, ensure_ascii=False).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            text = resp.read().decode('utf-8')
            return resp.status, (json.loads(text) if text else {})
    except urllib.error.HTTPError as err:
        text = err.read().decode('utf-8', errors='replace')
        try:
            parsed = json.loads(text) if text else {}
        except json.JSONDecodeError:
            parsed = {'raw': text}
        raise ReleaseRegistrationError(err.code, parsed) from err


def wait_health(base_url: str, timeout_sec: int = 120) -> None:
    deadline = time.time() + timeout_sec
    last_error = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f'{base_url}/actuator/health', timeout=5) as resp:
                if resp.status == 200:
                    return
        except Exception as err:  # noqa: BLE001 - platform may still be starting
            last_error = err
        time.sleep(2)
    raise RuntimeError(f'platform not healthy at {base_url}/actuator/health: {last_error}')


def ensure_signing_keys(key_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path, str]:
    key_dir.mkdir(parents=True, exist_ok=True)
    priv_file = key_dir / 'release-p384-private.pk8.b64'
    pub_file = key_dir / 'release-p384-public.x509.b64'
    if not (priv_file.is_file() and pub_file.is_file()):
        run(['java', str(FIXTURE_TOOL), 'keygen', str(key_dir)])
    priv_file.chmod(0o600)
    pub_b64 = pub_file.read_text(encoding='utf-8').strip()
    return priv_file, pub_file, pub_b64


def restart_platform(base_url: str) -> None:
    docker('restart', PLATFORM_CONTAINER)
    wait_health(base_url)


def register_release(
    args,
    bundle_digest: str,
    image_hex: str,
    *,
    allow_auto_restart: bool = True,
) -> dict:
    key_dir = pathlib.Path(args.key_dir)
    priv_file, _, pub_b64 = ensure_signing_keys(key_dir)
    env_values = load_env_file(ENV_FILE)
    env_key = env_values.get('PAPER_AGENT_RELEASE_KEY_2026', '')
    if args.write_env_key:
        changed = set_env_value(ENV_FILE, 'PAPER_AGENT_RELEASE_KEY_2026', pub_b64)
        if changed:
            print('Wrote PAPER_AGENT_RELEASE_KEY_2026 to deploy/compose/.env (gitignored)', file=sys.stderr)
    elif env_key != pub_b64:
        raise RuntimeError(
            'signing public key in .env does not match --key-dir; pass --write-env-key or update '
            'PAPER_AGENT_RELEASE_KEY_2026 manually'
        )
    restarted = False
    if args.restart_platform:
        restart_platform(args.platform_base_url)
        restarted = True
    else:
        wait_health(args.platform_base_url)

    version = args.version or f'0.5.0-rsi-{uuid.uuid4().hex[:6]}'
    release_id = f'paper-agent@{version}'
    manifest_path = key_dir / f'manifest-{release_id}.json'
    run(['java', str(FIXTURE_TOOL), 'write-manifest', str(manifest_path), release_id,
         version, bundle_digest, image_hex, CONTRACT_VERSION])
    sig = run(['java', str(FIXTURE_TOOL), 'sign', str(priv_file), str(manifest_path)]).stdout.strip()
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    base_url = args.platform_base_url.rstrip('/')
    url = f'{base_url}/api/v1/admin/agents/paper-agent/releases'
    payload = {'manifest': manifest, 'signature': sig}
    try:
        status, out = request_json('POST', url, payload)
    except ReleaseRegistrationError as err:
        body = err.body if isinstance(err.body, dict) else {}
        code = str(body.get('code', ''))
        key_rejected = err.status == 422 and ('SIGNATURE' in code or 'KEY' in code)
        if not (allow_auto_restart and key_rejected and not restarted and args.write_env_key):
            raise
        print(f'platform rejected signing key ({code}); restarting {PLATFORM_CONTAINER} and retrying', file=sys.stderr)
        restart_platform(args.platform_base_url)
        restarted = True
        status, out = request_json('POST', url, payload)
    if status != 201:
        raise ReleaseRegistrationError(status, out)
    return {
        'baseReleaseId': out.get('releaseId') or release_id,
        'baseVersion': version,
        'manifest': manifest,
        'publicKeyX509Base64': pub_b64,
    }


def parse_args(argv: list[str] | None = None):
    ap = argparse.ArgumentParser(
        description='Prepare, sign and publish the RSI baseline bundle (R05/R06).',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    ap.add_argument('--repo-root', type=pathlib.Path, default=REPO, help='repository root (default: two levels above this script)')
    ap.add_argument('--image-ref', default=DEFAULT_IMAGE_REF, help='new sandbox image tag; never overwrites paper-agent-sandbox:0.2.2-rc.5')
    ap.add_argument('--platform-base-url', default='http://127.0.0.1:18080')
    ap.add_argument('--s3-endpoint', default=None, help='default: http://127.0.0.1:<S3_HOST_PORT from .env, 18333>')
    ap.add_argument('--s3-bucket', default=DEFAULT_S3_BUCKET)
    ap.add_argument('--s3-access-key', default=None, help='default: S3_ACCESS_KEY from .env, else dev default')
    ap.add_argument('--s3-secret-key', default=None, help='default: S3_SECRET_KEY from .env, else dev default')
    ap.add_argument('--s3-region', default='us-east-1')
    ap.add_argument('--key-dir', default=DEFAULT_KEY_DIR)
    ap.add_argument('--out', type=pathlib.Path, default=pathlib.Path(DEFAULT_OUT))
    ap.add_argument('--write-env-key', action=argparse.BooleanOptionalAction, default=True,
                    help='write the ES384 public key into deploy/compose/.env (default: enabled; use --no-write-env-key to disable)')
    ap.add_argument('--restart-platform', action='store_true', help='restart platform-app before signing registration')
    ap.add_argument('--skip-build', action='store_true', help='reuse an existing --image-ref image instead of building')
    ap.add_argument('--dry-run', action='store_true', help='only assemble, canonical-zip and verify digest; no Docker/S3/.env/platform changes')
    ap.add_argument('--version', default=None, help='release version (default: 0.5.0-rsi-<6hex>)')
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo_root = args.repo_root.resolve()
    env_values = load_env_file(ENV_FILE)
    s3_endpoint = args.s3_endpoint or f'http://127.0.0.1:{env_values.get("S3_HOST_PORT", DEFAULT_S3_HOST_PORT)}'
    s3_access_key = args.s3_access_key or env_values.get('S3_ACCESS_KEY') or DEFAULT_S3_ACCESS_KEY
    s3_secret_key = args.s3_secret_key or env_values.get('S3_SECRET_KEY') or DEFAULT_S3_SECRET_KEY

    with tempfile.TemporaryDirectory(prefix='pa-rsi-baseline-') as tmp:
        work_dir = pathlib.Path(tmp)
        assembled = assemble_bundle(repo_root, work_dir)
        bundle_dir = pathlib.Path(assembled['bundleDir'])
        bundle_digest = assembled['bundleDigest']
        print(f'assembled bundleDigest={bundle_digest} fileCount={assembled["fileCount"]} bundleDir={bundle_dir}', file=sys.stderr)

        if args.dry_run:
            dry_dir = pathlib.Path(tempfile.mkdtemp(prefix='pa-rsi-baseline-dryrun-'))
            zip_path = dry_dir / f'{bundle_digest}.zip'
            zip_info = canonical_zip(bundle_dir, zip_path)
            verified_files = verify_zip_digest(zip_path, bundle_digest)
            print(json.dumps({
                'bundleDigest': bundle_digest,
                'fileCount': zip_info['fileCount'],
                'zipPath': zip_info['zipPath'],
                'verifiedUnpackFileCount': verified_files,
            }, ensure_ascii=False, indent=2))
            return 0

        if args.skip_build:
            image_hex = read_image_metadata(args.image_ref, bundle_digest)
        else:
            image_hex = build_image(args.image_ref, bundle_digest)
        print(f'evalImageDigest={image_hex} imageRef={args.image_ref}', file=sys.stderr)

        zip_path = work_dir / f'{bundle_digest}.zip'
        zip_info = canonical_zip(bundle_dir, zip_path)
        unpack_files = verify_zip_digest(zip_path, bundle_digest)
        if unpack_files != assembled['fileCount']:
            raise RuntimeError(f'unpacked file count {unpack_files} != assembled {assembled["fileCount"]}')

        s3_key = f'rsi/base-bundles/{bundle_digest}.zip'
        upload = upload_bundle_to_s3(
            s3_endpoint, args.s3_bucket, s3_key, zip_path.read_bytes(),
            s3_access_key, s3_secret_key, region=args.s3_region,
        )
        uploaded = upload['uploaded']
        upload_sha = upload['sha256']
        print(f'S3 {s3_key} uploaded={uploaded} sha256={upload_sha}', file=sys.stderr)

        registration = register_release(args, bundle_digest, image_hex)
        seed = {
            'baseReleaseId': registration['baseReleaseId'],
            'baseVersion': registration['baseVersion'],
            'baseBundleDigest': bundle_digest,
            'evalImageDigest': image_hex,
            'imageRef': args.image_ref,
            's3Key': s3_key,
            'bundleDir': str(bundle_dir),
            'publicKeyX509Base64': registration['publicKeyX509Base64'],
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(seed, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
        print(json.dumps(seed, ensure_ascii=False, indent=2))
        return 0


if __name__ == '__main__':
    sys.exit(main())
