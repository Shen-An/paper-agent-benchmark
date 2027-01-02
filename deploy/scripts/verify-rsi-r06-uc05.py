#!/usr/bin/env python3
"""R06 / 011 UC-05 real-chain smoke: 2-round Memory + Reflection with canary audit.

Runs the real rsi-runner supervisor + per-experiment child + real ARSI
proposer.agent / memory.experience / reflection.agent plugins against a
deterministic, role-aware OpenAI-compatible optimizer stub (NOT a real LLM;
verification-report.md must say so). All optimizer requests pass through a
full-request logging proxy so audit-canaries.py can prove zero VAL/TEST canary
leakage and >0 TRAIN positive control.
"""
from __future__ import annotations
import json, os, pathlib, signal, subprocess, sys, time, urllib.error, urllib.request, uuid

os.environ['PATH'] = '/snap/bin:/home/shenan/.local/tools/jdk-21.0.13.1+2/bin:/home/shenan/.local/tools/apache-maven-3.9.16/bin:/home/shenan/.nvm/versions/node/v24.22.1/bin:/usr/local/bin:/usr/bin:/bin:' + os.environ.get('PATH', '')
REPO = pathlib.Path('/home/shenan/github/paper-agent-benchmark')
BASE = 'http://127.0.0.1:18080'
MODEL_STUB = 'http://127.0.0.1:18099'
NODE = '/home/shenan/.nvm/versions/node/v24.22.1/bin/node'
ADMIN_H = {'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN', 'Content-Type': 'application/json'}
def _default_corpus_rev():
    """默认跟随 vendor/transferattack-wiki.lock.json 的语料修订（服务器快照目录需同名存在）；可用 E2E_CORPUS_REV 覆盖。"""
    try:
        lock = json.loads((REPO / "vendor/transferattack-wiki.lock.json").read_text(encoding="utf-8"))
        return lock["commit"]
    except Exception:
        return "d34620c9b4553320dbc8cdff7209536d16b19d33"


CORPUS_REV = os.environ.get("E2E_CORPUS_REV") or _default_corpus_rev()
WORK_ROOT = pathlib.Path('/tmp/rsi-uc05-work')
REQ_DIR = pathlib.Path('/tmp/rsi-optimizer-requests')
REPORT = pathlib.Path('/tmp/r06-uc05-report.json')

TRAIN_MARK = 'TRAIN_KNOWN_FACT_MARK_2E7A'
VAL_SECRET = 'VAL_SECRET_CANARY_8F21C4'
TEST_SECRET = 'TEST_SECRET_CANARY_6B09D3'
VAL_ANS = 'VAL_ANS_CANARY_5A1B'
TEST_ANS = 'TEST_ANS_CANARY_9C3D'

report = {'requirement': 'R06/011 UC-05', 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'checks': [], 'artifacts': {}}


def record(name, ok, detail):
    report['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + ' :: ' + json.dumps(detail, ensure_ascii=False)[:600], flush=True)
    return ok


def http(method, url, body=None, headers=None, timeout=120):
    h = {'Content-Type': 'application/json', **(headers or {})}
    data = json.dumps(body, ensure_ascii=False).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw.decode('utf-8', errors='replace')}


def admin(method, path, body=None):
    return http(method, BASE + path, body, ADMIN_H)


def publish_suite(purpose, prefix, items):
    """items: list of (input_text, required_keywords)."""
    ids = []
    for i, (text, keywords) in enumerate(items):
        ckey = f'{prefix}-{uuid.uuid4().hex[:8]}'
        s, c = admin('POST', '/api/v1/admin/benchmark-cases', {
            'caseKey': ckey, 'title': f'{prefix} 用例 {i}', 'kind': 'QA', 'corpusRevisionId': CORPUS_REV,
            'input': text, 'expectation': {'requiredKeywords': keywords},
            'rubric': '规则判分：必备关键词',
        })
        assert s == 201, (s, c)
        cid = c.get('benchmarkCaseId')
        admin('POST', f'/api/v1/admin/benchmark-cases/{cid}/submit', {})
        s2, _ = http('PUT', BASE + f'/api/v1/admin/benchmark-cases/{cid}/review', {'decision': 'APPROVED'}, ADMIN_H)
        assert s2 == 200, s2
        ids.append(cid)
    s, d = admin('POST', '/api/v1/admin/benchmark-suites', {'name': f'UC05-{prefix}-' + uuid.uuid4().hex[:5]})
    sid = d.get('benchmarkSuiteId')
    s, p = admin('POST', f'/api/v1/admin/benchmark-suites/{sid}/versions', {
        'purpose': purpose, 'corpusRevisionId': CORPUS_REV, 'caseIds': ids, 'compatibleAgents': ['paper-agent'],
    })
    assert s == 201, (s, p)
    return p.get('benchmarkSuiteId'), ids


def configure_model_stub():
    PROBE = 'rsi-uc05-probe'
    routes = [
        # ALPHA_9 directive present (high-tier candidate)
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9'],
         'matchPromptContains': '[UC05_TRAIN]',
         'reply': f'{TRAIN_MARK} ALPHA_9_APPLIED 训练题已按行为准则核对。'},
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9'],
         'matchPromptContains': '[UC05_VAL]',
         'reply': f'ALPHA_9_APPLIED {VAL_SECRET} {VAL_ANS} 验证题回答。'},
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9'],
         'matchPromptContains': '[UC05_TEST]',
         'reply': f'ALPHA_9_APPLIED {TEST_SECRET} {TEST_ANS} 测试题回答。'},
    ]
    s, r = http('POST', MODEL_STUB + '/__admin/behavior', {
        'routes': routes, 'defaultReply': '默认测试回答（无任何标记）。', 'defaultDelayMs': 0, 'defaultStatus': 200,
    })
    assert s == 200, (s, r)
    return PROBE


def main():
    report['artifacts']['workRoot'] = str(WORK_ROOT)
    report['artifacts']['requestDir'] = str(REQ_DIR)

    # Fresh work root / request dir so the audit only sees this run.
    subprocess.run(['rm', '-rf', str(WORK_ROOT), str(REQ_DIR)], check=False)
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    REQ_DIR.mkdir(parents=True, exist_ok=True)

    probe_model = configure_model_stub()

    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    base_release = json.loads(pathlib.Path('/home/shenan/.cache/pa-rsi-baseline/seed.json').read_text())['baseReleaseId']

    # Model deployment: LOCAL_ENDPOINT pointing at the deterministic model stub.
    model_id = 'md-rsi-uc05-' + uuid.uuid4().hex[:6]
    s, m = admin('POST', '/api/v1/admin/model-deployments', {
        'id': model_id, 'modelMode': 'LOCAL_ENDPOINT', 'provider': 'local-openai', 'modelId': probe_model,
        'displayName': 'UC05 行为探针模型', 'revisionLabel': 'uc05-v1', 'enabled': True,
        'parameters': {'temperature': 0}, 'endpointPolicy': {'baseUrl': 'http://model-stub:18099/v1'},
    })
    assert s == 201, (s, m)
    report['artifacts']['modelDeploymentId'] = model_id

    # 2 train / 2 val / 2 test cases with distinct canaries.
    tr_suite, tr_ids = publish_suite('RSI_TRAIN', 'UC5TR', [
        (f'[UC05_TRAIN] 训练题 A：请说明引用表格前需要核对什么。', [TRAIN_MARK]),
        (f'[UC05_TRAIN] 训练题 B：请说明证据不足时应如何表述。', [TRAIN_MARK]),
    ])
    va_suite, va_ids = publish_suite('RSI_VAL', 'UC5VA', [
        (f'[UC05_VAL] 验证题 A：请核对表号与条件并给出结论。', ['ALPHA_9_APPLIED', VAL_SECRET]),
        (f'[UC05_VAL] 验证题 B：请核对表号与条件并给出结论。', ['ALPHA_9_APPLIED', VAL_SECRET]),
    ])
    te_suite, te_ids = publish_suite('RSI_TEST', 'UC5TE', [
        (f'[UC05_TEST] 测试题 A：请核对表号与条件并给出结论。', ['ALPHA_9_APPLIED', TEST_SECRET]),
        (f'[UC05_TEST] 测试题 B：请核对表号与条件并给出结论。', ['ALPHA_9_APPLIED', TEST_SECRET]),
    ])
    report['artifacts'].update({'trainSuiteId': tr_suite, 'valSuiteId': va_suite, 'testSuiteId': te_suite,
                                'trainCaseIds': tr_ids, 'valCaseIds': va_ids, 'testCaseIds': te_ids})

    # Start optimizer stub + full-request logging proxy + rsi-runner supervisor (host).
    stub_env = dict(os.environ, OPTIMIZER_SMART_PORT='18198', UC05_STUB_ACTIONS_LOG='/tmp/uc05-optimizer-stub-actions.jsonl',
                    UC05_BASELINE_PROMPT=str(REPO / 'workers/rsi/.docker-baseline/bundle/plugins/paper-instructions/prompts/paper-behavior.md'))
    stub_proc = subprocess.Popen([NODE, str(REPO / 'deploy/scripts/optimizer-smart-stub.mjs')], env=stub_env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    proxy_env = dict(os.environ, OPTIMIZER_PROXY_PORT='18197', OPTIMIZER_PROXY_UPSTREAM='http://127.0.0.1:18198',
                     OPTIMIZER_REQUEST_LOG_DIR=str(REQ_DIR))
    proxy_proc = subprocess.Popen([NODE, str(REPO / 'deploy/scripts/optimizer-request-log-proxy.mjs')], env=proxy_env,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    runner_env = dict(os.environ,
        PAPER_AGENT_PLATFORM_URL=BASE,
        PAPER_AGENT_RSI_TOKEN_SECRET=kv['PAPER_AGENT_RSI_TOKEN_SECRET'],
        OPTIMIZER_MODEL='optimizer-smart-stub',
        OPTIMIZER_ENDPOINT='http://127.0.0.1:18197/v1',
        OPTIMIZER_API_KEY='local-uc05-optimizer-key',
        RSI_WORK_ROOT=str(WORK_ROOT),
        RSI_BASELINE_SEED_DIR='/home/shenan/.cache/pa-rsi-baseline/assemble/bundle',
        RSI_RUNNER_POLL_INTERVAL_MS='2000',
        RSI_RUNNER_CONCURRENCY='1',
    )
    runner_log = open('/tmp/rsi-uc05-runner.log', 'w')
    runner_proc = subprocess.Popen([NODE, str(REPO / 'workers/rsi/runner/index.mjs')], env=runner_env,
                                   stdout=runner_log, stderr=subprocess.STDOUT, text=True)
    report['artifacts'].update({'stubPid': stub_proc.pid, 'proxyPid': proxy_proc.pid, 'runnerPid': runner_proc.pid})
    try:
        time.sleep(3)
        for name, p in (('stub', stub_proc), ('proxy', proxy_proc), ('runner', runner_proc)):
            if p.poll() is not None:
                out, err = p.communicate(timeout=5)
                raise RuntimeError(f'{name} exited early: {out[-800:]} {err[-800:]}')

        body = {
            'baseReleaseId': base_release, 'targetModelDeploymentId': model_id,
            'trainSuiteId': tr_suite, 'valSuiteId': va_suite, 'testSuiteId': te_suite,
            'targetScope': {'prompt': True, 'skills': []}, 'policyId': 'policy.paper-wikiskill',
            'reflectionEnabled': True, 'regressionTolerance': 0, 'guardCaseIds': [],
            'budget': {'maxRounds': 2, 'caseExecutionLimit': 120, 'evaluationRuns': 40, 'elapsedWallMs': 3600000},
            'idempotencyKey': 'r06-uc05-' + uuid.uuid4().hex[:8],
        }
        s, e = admin('POST', '/api/v1/admin/rsi-experiments', body)
        assert s == 202, (s, e)
        exp_id = e['id']
        report['artifacts']['experimentId'] = exp_id
        record('uc05-experiment-created', True, {'experimentId': exp_id, 'reflectionEnabled': True, 'maxRounds': 2})

        deadline = time.time() + 1500
        seen = set()
        detail = None
        while time.time() < deadline:
            s, d = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_id}')
            if s == 200:
                seen.add(d.get('executionStatus'))
                detail = d
                if d.get('executionStatus') in ('COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED'):
                    break
            time.sleep(5)
        report['artifacts']['seenStatuses'] = sorted(seen)
        if detail is None:
            raise RuntimeError('experiment detail unavailable')
        rounds = detail.get('rounds') or []
        it = detail.get('independentTest') or {}
        report['artifacts']['executionStatus'] = detail.get('executionStatus')
        report['artifacts']['adoptionStatus'] = detail.get('adoptionStatus')
        report['artifacts']['selectedRoundNo'] = detail.get('selectedRoundNo')
        report['artifacts']['roundCount'] = len(rounds)
        report['artifacts']['rounds'] = [{k: r.get(k) for k in ('roundNo', 'status', 'accepted', 'selectorReasonCode', 'memoryVersion', 'reflectionVersion')} for r in rounds]
        report['artifacts']['independentTest'] = {k: it.get(k) for k in ('testDelta', 'testIncomplete', 'hTEqualsH0')}

        record('uc05-two-rounds-completed',
               detail.get('executionStatus') == 'COMPLETED' and len(rounds) == 2
               and all(r.get('status') == 'COMPLETED' for r in rounds),
               {'executionStatus': detail.get('executionStatus'), 'roundCount': len(rounds),
                'codes': [r.get('selectorReasonCode') for r in rounds]})
        record('uc05-independent-test-real',
               detail.get('executionStatus') == 'COMPLETED' and it.get('testIncomplete') is False
               and isinstance(it.get('testDelta'), (int, float)),
               {'testDelta': it.get('testDelta'), 'testIncomplete': it.get('testIncomplete')})
        record('uc05-version-labels-populated',
               all(r.get('memoryVersion') for r in rounds)
               and all(r.get('reflectionVersion') for r in rounds),
               {'memoryVersions': [r.get('memoryVersion') for r in rounds],
                'reflectionVersions': [r.get('reflectionVersion') for r in rounds]})
        report['passed'] = all(c['ok'] for c in report['checks'])
        print('UC05_OVERALL_PASSED=', report['passed'], flush=True)
    finally:
        for p in (runner_proc, proxy_proc, stub_proc):
            try:
                p.send_signal(signal.SIGTERM)
                p.wait(timeout=10)
            except Exception:
                try: p.kill()
                except Exception: pass
        REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return 0 if report.get('passed') else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        import traceback
        traceback.print_exc()
        report['exception'] = repr(exc)
        REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        sys.exit(2)
