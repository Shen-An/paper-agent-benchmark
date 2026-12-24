#!/usr/bin/env python3
"""Replay 007 Wave 2a Part B onto the real workspace AFTER 005/005b finishes.

Usage (WSL):
    python3 specs/007-model-deployment-scope/scripts-wave2a/apply_part_b.py --check
    python3 specs/007-model-deployment-scope/scripts-wave2a/apply_part_b.py

Design:
- platform-app/pom.xml, application.yml, parent pom.xml, GlobalExceptionHandler.java and
  PlatformApiTest.java are patched IN PLACE with exact fragment matches, so 005 additions
  (Redis/S3/corpus deps and config, storage classes, tests) are preserved.
- ModelDeploymentService.java, ModelDeploymentController.java, ModelDeploymentRepository.java
  are copied verbatim from the verified preview copy, guarded by SHA-256 base hashes; abort if
  the real file changed since the base snapshot so nothing is blindly overwritten.
- --check is a dry run: prints planned operations and validates every match/guard without writing.
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

REPO = Path('/home/shenan/github/paper-agent-benchmark')
PREVIEW = Path('/home/shenan/.cache/pa-007-preview')
APP = 'services/benchmark-platform/platform-app'

# Base hashes captured from the real workspace right after the verified preview run.
BASE_HASHES = {
    f'{APP}/src/main/java/org/paperagent/platform/service/ModelDeploymentService.java':
        '75705c9c2346a2797f2647f80f271411ae25ef9b16cb436384443d11af9b33d0',
    f'{APP}/src/main/java/org/paperagent/platform/web/ModelDeploymentController.java':
        'fe3d5e926fded44247903227cc7da1bcf837860bb0a16034c84a19f583527367',
    f'{APP}/src/main/java/org/paperagent/platform/repository/ModelDeploymentRepository.java':
        '1dd6947292d4de30d42c9b91bd4116e34395eb6a8ee16ff0ba607bec084ef80e',
    f'{APP}/src/main/java/org/paperagent/platform/web/GlobalExceptionHandler.java':
        'b15a9713a5daacf18120bf92f9b95da7bdb078743291de5e890eecbee2fe090e',
    f'{APP}/src/test/java/org/paperagent/platform/web/PlatformApiTest.java':
        '11b425dd8c49927dca8b0aa5da507aa3e7bbdaac5751f77c3513a507e88887ab',
}

COPY_FROM_PREVIEW = [
    'src/main/java/org/paperagent/platform/service/ModelDeploymentService.java',
    'src/main/java/org/paperagent/platform/web/ModelDeploymentController.java',
    'src/main/java/org/paperagent/platform/repository/ModelDeploymentRepository.java',
    'src/test/java/org/paperagent/platform/web/ModelDeploymentScopeApiTest.java',
]

MODEL_CHANNEL_DEPENDENCY = '''        <dependency>
            <groupId>org.paperagent</groupId>
            <artifactId>model-channel</artifactId>
            <version>0.1.0-SNAPSHOT</version>
        </dependency>
'''

ALLOWED_HOSTS_CONFIG = '''  model:
    allowed-hosts: "${PAPER_AGENT_MODEL_ALLOWED_HOSTS:model-stub}"
'''

GLOBAL_HANDLER_IMPORT_OLD = 'import org.springframework.web.bind.annotation.RestControllerAdvice;'
GLOBAL_HANDLER_IMPORT_NEW = (
    'import org.springframework.web.bind.annotation.RestControllerAdvice;\n'
    'import org.springframework.web.servlet.resource.NoResourceFoundException;'
)
GLOBAL_HANDLER_METHOD_OLD = '    @ExceptionHandler(Exception.class)'
GLOBAL_HANDLER_METHOD_NEW = '''    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiError> notFound(NoResourceFoundException ex, HttpServletRequest request) {
        return problem(HttpStatus.NOT_FOUND, "NOT_FOUND", "资源不存在", "请求路径不存在");
    }

    @ExceptionHandler(Exception.class)'''

PLATFORM_API_TEST_REPLACEMENTS = [
    (
        '"parameters":{"temperature":0},"endpointPolicy":{"loopback":true}}',
        '"parameters":{"temperature":0},"endpointPolicy":{"loopback":true,"baseUrl":"http://127.0.0.1:11434/v1"}}',
    ),
    (
        '.andExpect(jsonPath("$.modelFingerprint").doesNotExist());',
        '.andExpect(jsonPath("$.modelFingerprint", org.hamcrest.Matchers.matchesPattern("[0-9a-f]{64}")));',
    ),
]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_base_hash(rel: str) -> bool:
    real = REPO / rel
    expected = BASE_HASHES.get(rel)
    if expected is None:
        return True
    if not real.is_file():
        print(f'[FAIL] missing real file: {rel}')
        return False
    actual = sha256(real)
    if actual != expected:
        print(f'[FAIL] base hash mismatch for {rel}\n  base={expected}\n  now ={actual}\n'
              f'  Someone modified this file after Wave 2a preview; STOP and merge manually.')
        return False
    print(f'[OK] base hash matches: {rel}')
    return True


def replace_once(text: str, old: str, new: str, label: str) -> str | None:
    count = text.count(old)
    if count != 1:
        print(f'[FAIL] expected exactly 1 match for {label}, found {count}')
        return None
    print(f'[OK] exact fragment matched once: {label}')
    return text.replace(old, new, 1)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true', help='dry run, no writes')
    args = parser.parse_args()
    check_only = args.check
    print(f'=== 007 Wave 2a Part B {"CHECK (dry-run)" if check_only else "APPLY"} ===')

    if not PREVIEW.is_dir():
        print(f'[FAIL] missing verified preview: {PREVIEW}')
        return 1

    # 1. Validate base hashes of guarded files before any write.
    for rel in BASE_HASHES:
        if not check_base_hash(rel):
            return 1

    # 2. Parent pom.xml: add <module>model-channel</module> if absent.
    parent_pom = REPO / 'services/benchmark-platform/pom.xml'
    parent_text = parent_pom.read_text(encoding='utf-8')
    if '<module>model-channel</module>' in parent_text:
        print('[SKIP] parent pom already has model-channel module')
    else:
        anchor = '        <module>platform-app</module>'
        if parent_text.count(anchor) != 1:
            print(f'[FAIL] parent pom anchor count={parent_text.count(anchor)}')
            return 1
        parent_text = parent_text.replace(anchor, anchor + '\n        <module>model-channel</module>', 1)
        print('[PLAN] parent pom: add <module>model-channel</module>')

    # 3. platform-app/pom.xml: insert dependency before main </dependencies> (never overwrite).
    app_pom = REPO / f'{APP}/pom.xml'
    app_pom_text = app_pom.read_text(encoding='utf-8')
    if '<artifactId>model-channel</artifactId>' in app_pom_text:
        print('[SKIP] platform-app/pom.xml already has model-channel dependency')
    else:
        anchor = '\n    </dependencies>'
        if app_pom_text.count(anchor) != 1:
            print(f'[FAIL] platform-app pom main </dependencies> anchor count={app_pom_text.count(anchor)}')
            return 1
        app_pom_text = app_pom_text.replace(anchor, '\n' + MODEL_CHANNEL_DEPENDENCY + '    </dependencies>', 1)
        print('[PLAN] platform-app/pom.xml: insert model-channel dependency')

    # 4. application.yml: merge paper-agent.model.allowed-hosts (never overwrite).
    yml = REPO / f'{APP}/src/main/resources/application.yml'
    yml_text = yml.read_text(encoding='utf-8')
    if 'allowed-hosts:' in yml_text:
        print('[SKIP] application.yml already has paper-agent.model.allowed-hosts')
    else:
        anchor = 'paper-agent:\n'
        if yml_text.count(anchor) != 1:
            print(f'[FAIL] application.yml paper-agent: anchor count={yml_text.count(anchor)}')
            return 1
        if '  model:\n' in yml_text:
            print('[FAIL] application.yml has a paper-agent.model block without allowed-hosts; merge manually')
            return 1
        yml_text = yml_text.replace(anchor, anchor + ALLOWED_HOSTS_CONFIG, 1)
        print('[PLAN] application.yml: add paper-agent.model.allowed-hosts')

    # 5. GlobalExceptionHandler.java: exact fragment insert for 404 (Boot 4 NoResourceFoundException).
    gh = REPO / f'{APP}/src/main/java/org/paperagent/platform/web/GlobalExceptionHandler.java'
    gh_text = gh.read_text(encoding='utf-8')
    gh_patched = False
    if 'NoResourceFoundException' in gh_text:
        print('[SKIP] GlobalExceptionHandler already handles NoResourceFoundException')
    else:
        updated = replace_once(gh_text, GLOBAL_HANDLER_IMPORT_OLD, GLOBAL_HANDLER_IMPORT_NEW,
                               'GlobalExceptionHandler import')
        if updated is None:
            return 1
        updated = replace_once(updated, GLOBAL_HANDLER_METHOD_OLD, GLOBAL_HANDLER_METHOD_NEW,
                               'GlobalExceptionHandler 404 handler')
        if updated is None:
            return 1
        gh_text = updated
        gh_patched = True

    # 6. PlatformApiTest.java: exact fragment replacements only.
    pat = REPO / f'{APP}/src/test/java/org/paperagent/platform/web/PlatformApiTest.java'
    pat_text = pat.read_text(encoding='utf-8')
    for old, new in PLATFORM_API_TEST_REPLACEMENTS:
        if new in pat_text:
            print(f'[SKIP] PlatformApiTest already updated: {old[:48]}')
            continue
        updated = replace_once(pat_text, old, new, f'PlatformApiTest {old[:48]}')
        if updated is None:
            return 1
        pat_text = updated

    # 7. Files copied verbatim from verified preview (guarded by base hashes above).
    pending_copies: list[tuple[Path, Path]] = []
    for rel in COPY_FROM_PREVIEW:
        src = PREVIEW / APP / rel
        dst = REPO / APP / rel
        if not src.is_file():
            print(f'[FAIL] missing preview file: {src}')
            return 1
        if dst.is_file() and rel != 'src/test/java/org/paperagent/platform/web/ModelDeploymentScopeApiTest.java':
            if sha256(dst) != sha256(src):
                print(f'[PLAN] copy preview -> real: {rel}')
                pending_copies.append((src, dst))
            else:
                print(f'[SKIP] already identical: {rel}')
        elif dst.exists():
            print(f'[SKIP] existing new test file (verify content manually): {dst}')
            continue
        else:
            print(f'[PLAN] copy preview -> real: {rel}')
            pending_copies.append((src, dst))

    if check_only:
        print('=== CHECK OK: all guards and exact fragments validated; no files written ===')
        return 0

    parent_pom.write_text(parent_text, encoding='utf-8')
    print('[DONE] parent pom.xml')
    app_pom.write_text(app_pom_text, encoding='utf-8')
    print('[DONE] platform-app/pom.xml')
    yml.write_text(yml_text, encoding='utf-8')
    print('[DONE] application.yml')
    if gh_patched:
        gh.write_text(gh_text, encoding='utf-8')
        print('[DONE] GlobalExceptionHandler.java')
    pat.write_text(pat_text, encoding='utf-8')
    print('[DONE] PlatformApiTest.java')
    for src, dst in pending_copies:
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(src.read_bytes())
        print(f'[DONE] copied {dst.relative_to(REPO)}')
    print('=== APPLY OK: run `flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/pom.xml verify` ===')
    return 0


if __name__ == '__main__':
    sys.exit(main())
