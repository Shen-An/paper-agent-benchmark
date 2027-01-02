#!/usr/bin/env python3
"""R06 (011) real multi-round E2E via real rsi-runner supervisor + ARSI Runtime + Docker sandboxes."""
from __future__ import annotations
import json, os, pathlib, signal, subprocess, sys, time, urllib.error, urllib.request, uuid

os.environ['PATH'] = '/snap/bin:/home/shenan/.local/tools/jdk-21.0.13.1+2/bin:/home/shenan/.local/tools/apache-maven-3.9.16/bin:/home/shenan/.nvm/versions/node/v24.22.1/bin:/usr/local/bin:/usr/bin:/bin:' + os.environ.get('PATH', '')
os.environ['JAVA_HOME'] = '/home/shenan/.local/tools/jdk-21.0.13.1+2'
REPO = pathlib.Path('/home/shenan/github/paper-agent-benchmark')
BASE = 'http://127.0.0.1:18080'
MODEL_STUB = 'http://127.0.0.1:18099'
OPTIMIZER_PORT = 18199
ADMIN_H = {'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN', 'Content-Type': 'application/json'}
def _default_corpus_rev():
    """默认跟随 vendor/transferattack-wiki.lock.json 的语料修订（服务器快照目录需同名存在）；可用 E2E_CORPUS_REV 覆盖。"""
    try:
        lock = json.loads((REPO / "vendor/transferattack-wiki.lock.json").read_text(encoding="utf-8"))
        return lock["commit"]
    except Exception:
        return "d34620c9b4553320dbc8cdff7209536d16b19d33"


CORPUS_REV = os.environ.get("E2E_CORPUS_REV") or _default_corpus_rev()
NODE = '/home/shenan/.nvm/versions/node/v24.22.1/bin/node'

ONLY = os.environ.get('R06_E2E_ONLY', 'all')
REPORT_FILE = pathlib.Path('/tmp/r06-verification-report.json')
if REPORT_FILE.exists() and os.environ.get('R06_E2E_MERGE') == '1':
    report = json.loads(REPORT_FILE.read_text(encoding='utf-8'))
    report['checks'] = [c for c in report['checks'] if not c['name'].startswith(('UC03-', 'UC06-', 'UC04-', 'R21-', 'frozen-target'))]
else:
    report = {'requirement': 'R06 / 011', 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'checks': [], 'passed': False, 'artifacts': {}}


def record(name, ok, detail):
    report['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + ' :: ' + json.dumps(detail, ensure_ascii=False)[:700], flush=True)
    return ok


def http(method, url, body=None, headers=None, timeout=60):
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


def mysql_scalar(sql):
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    r = subprocess.run(['/snap/bin/docker', 'exec', 'paper-agent-bench-mysql-1', 'mysql', '-upaper_agent', '-p' + kv['MYSQL_APP_PASSWORD'],
                        'paper_agent', '-N', '-B', '-e', sql], capture_output=True, text=True)
    return r.stdout.strip()


def deploy_latest_platform_jar():
    r = subprocess.run(['flock', '/tmp/paper-agent-mvn.lock', '/home/shenan/.local/tools/apache-maven-3.9.16/bin/mvn', '-B',
                        '-f', 'services/benchmark-platform/pom.xml', '-pl', 'platform-app', '-am', 'package', '-DskipTests'],
                       cwd=REPO, capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stdout[-2000:]
    jar = REPO / 'services/benchmark-platform/platform-app/target/platform-app-0.1.0-SNAPSHOT.jar'
    subprocess.run(['/snap/bin/docker', 'cp', str(jar), 'paper-agent-bench-platform-app-1:/app/app.jar'], check=True)
    subprocess.run(['/snap/bin/docker', 'exec', '-u', 'root', 'paper-agent-bench-platform-app-1', 'chmod', '0644', '/app/app.jar'], check=True)
    subprocess.run(['/snap/bin/docker', 'exec', '-u', 'root', 'paper-agent-bench-platform-app-1', 'chown', 'paperagent:paperagent', '/app/app.jar'], check=True)
    subprocess.run(['/snap/bin/docker', 'restart', 'paper-agent-bench-platform-app-1'], check=True)
    for i in range(60):
        try:
            s, h = http('GET', BASE + '/actuator/health')
            if s == 200 and h.get('status') == 'UP':
                return True
        except Exception:
            pass
        time.sleep(2)
    raise RuntimeError('platform did not become healthy')


def publish_suite(purpose, prefix, count, requires_review=False):
    ids = []
    for i in range(count):
        ckey = f'{prefix}-{uuid.uuid4().hex[:8]}'
        expectation = {'requiredKeywords': ['ALPHA_9_APPLIED']}
        if requires_review:
            expectation['requiresHumanReview'] = True
        s, c = admin('POST', '/api/v1/admin/benchmark-cases', {
            'caseKey': ckey, 'title': f'{prefix} 用例 {i}', 'kind': 'QA', 'corpusRevisionId': CORPUS_REV,
            'input': f'请核对实验组表号与条件（{prefix}-{i}）[CASE_IDX={i}]', 'expectation': expectation,
            'rubric': '包含行为核对标记',
        })
        assert s == 201, (s, c)
        cid = c.get('benchmarkCaseId')
        admin('POST', f'/api/v1/admin/benchmark-cases/{cid}/submit', {})
        s2, _ = http('PUT', BASE + f'/api/v1/admin/benchmark-cases/{cid}/review', {'decision': 'APPROVED'}, ADMIN_H)
        assert s2 == 200, s2
        ids.append(cid)
    s, d = admin('POST', '/api/v1/admin/benchmark-suites', {'name': f'R06-{prefix}-' + uuid.uuid4().hex[:5]})
    sid = d.get('benchmarkSuiteId')
    s, p = admin('POST', f'/api/v1/admin/benchmark-suites/{sid}/versions', {
        'purpose': purpose, 'corpusRevisionId': CORPUS_REV, 'caseIds': ids, 'compatibleAgents': ['paper-agent'],
    })
    assert s == 201, (s, p)
    return p.get('benchmarkSuiteId'), ids


def create_experiment(tag, mode='r1-accept-r2-regress', max_rounds=2, test_requires_review=False):
    s_mode, mode_resp = http('POST', f'http://127.0.0.1:{OPTIMIZER_PORT}/__mode', {'mode': mode})
    assert s_mode == 200 and mode_resp.get('mode') == mode, (s_mode, mode_resp)
    base_release = json.loads(pathlib.Path('/home/shenan/.cache/pa-rsi-baseline/seed.json').read_text())['baseReleaseId']
    model_id = 'md-r06-probe-' + uuid.uuid4().hex[:6]
    s, m = admin('POST', '/api/v1/admin/model-deployments', {
        'id': model_id, 'modelMode': 'LOCAL_ENDPOINT', 'provider': 'local-openai', 'modelId': 'rsi-behavior-probe',
        'displayName': 'R06 行为探针模型', 'revisionLabel': 'probe-v1', 'enabled': True,
        'parameters': {'temperature': 0}, 'endpointPolicy': {'baseUrl': 'http://model-stub:18099/v1'},
    })
    assert s == 201, (s, m)
    tr_suite, tr_ids = publish_suite('RSI_TRAIN', 'R6TR' + tag, 2)
    va_suite, va_ids = publish_suite('RSI_VAL', 'R6VA' + tag, 4)
    te_suite, te_ids = publish_suite('RSI_TEST', 'R6TE' + tag, 4, requires_review=test_requires_review)
    body = {
        'baseReleaseId': base_release, 'targetModelDeploymentId': model_id,
        'trainSuiteId': tr_suite, 'valSuiteId': va_suite, 'testSuiteId': te_suite,
        'targetScope': {'prompt': True, 'skills': []}, 'policyId': 'policy.paper-wikiskill',
        'reflectionEnabled': False, 'regressionTolerance': 0, 'guardCaseIds': [],
        'budget': {'maxRounds': max_rounds, 'caseExecutionLimit': 120, 'evaluationRuns': 40, 'elapsedWallMs': 3600000},
        'idempotencyKey': 'r06-e2e-' + tag + '-' + uuid.uuid4().hex[:8],
    }
    s, e = admin('POST', '/api/v1/admin/rsi-experiments', body)
    assert s == 202, (s, e)
    return e['id'], {'baseReleaseId': base_release, 'modelId': model_id, 'trainSuite': tr_suite, 'valSuite': va_suite, 'testSuite': te_suite}


def wait_experiment(exp_id, timeout_s=900):
    deadline = time.time() + timeout_s
    seen = set()
    while time.time() < deadline:
        s, e = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_id}')
        if s == 200:
            seen.add(e.get('executionStatus'))
            if e.get('executionStatus') in ('COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED'):
                return e, seen
        time.sleep(4)
    return admin('GET', f'/api/v1/admin/rsi-experiments/{exp_id}')[1], seen


def main():
    # 0. Deploy latest platform jar & configure model-stub regression route for R2 candidate
    assert deploy_latest_platform_jar(), 'platform health'
    record('platform-R06-endpoints-deployed', True, {'base': BASE})

    http('POST', MODEL_STUB + '/__admin/reset')
    # Deterministic UC-03 probe matrix (all cases expect keyword ALPHA_9_APPLIED):
    #   H0 (no markers): 0/4 val, 0/4 test
    #   R1 (ALPHA_9 only): val v1,v2 pass (2/4 -> ACCEPTED); test t1,t2 pass (2/4 -> testDelta 50.0)
    #   R2 (ALPHA_9 + BETA_2): val v1,v3,v4 pass but v2 (previously PASSED) regresses -> 3/4,
    #      passRate improved (0.75 > 0.50) yet zeroRegression=false -> REGRESSION_ON_PASSED_CASES
    R1_SYS = ['BEHAVIOR_DIRECTIVE_ALPHA_9']
    R2_SYS = ['BEHAVIOR_DIRECTIVE_ALPHA_9', 'REGRESSION_MARKER_BETA_2']
    PROBE_MODEL = 'rsi-behavior-probe'
    # Routes are keyed on the per-case index marker [CASE_IDX=i] (tag-agnostic),
    # so the same deterministic matrix applies to UC03, UC06-D and UC04-B.
    routes = [
        {'matchModelId': PROBE_MODEL, 'matchSystemPromptContains': R2_SYS, 'matchPromptContains': '[CASE_IDX=1]',
         'reply': '本轮回答未应用行为核对标记。'},
        {'matchModelId': PROBE_MODEL, 'matchSystemPromptContains': R2_SYS,
         'reply': '[ALPHA_9_APPLIED] 已核对表号与实验条件。'},
        {'matchModelId': PROBE_MODEL, 'matchSystemPromptContains': R1_SYS, 'matchPromptContains': '[CASE_IDX=0]',
         'reply': '[ALPHA_9_APPLIED] 已核对表号与实验条件。'},
        {'matchModelId': PROBE_MODEL, 'matchSystemPromptContains': R1_SYS, 'matchPromptContains': '[CASE_IDX=1]',
         'reply': '[ALPHA_9_APPLIED] 已核对表号与实验条件。'},
    ]
    s_route, route_resp = http('POST', MODEL_STUB + '/__admin/behavior', {
        'routes': routes,
        'defaultReply': '默认测试回答', 'defaultDelayMs': 0, 'defaultStatus': 200,
    })
    assert s_route == 200, (s_route, route_resp)
    record('model-stub-regression-route-configured', True, {'mode': 'r1-accept-r2-regress'})

    # Start optimizer stub and rsi-runner supervisor on host
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    work_root = pathlib.Path('/tmp/rsi-runner-e2e-work')
    work_root.mkdir(parents=True, exist_ok=True)
    opt_env = dict(os.environ, OPTIMIZER_STUB_PORT=str(OPTIMIZER_PORT), OPTIMIZER_STUB_MODE='r1-accept-r2-regress')
    opt_proc = subprocess.Popen([NODE, str(REPO / 'deploy/scripts/optimizer-tool-stub.mjs')], env=opt_env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    runner_env = dict(os.environ,
        PAPER_AGENT_PLATFORM_URL=BASE,
        PAPER_AGENT_RSI_TOKEN_SECRET=kv['PAPER_AGENT_RSI_TOKEN_SECRET'],
        OPTIMIZER_MODEL='optimizer-stub-model',
        OPTIMIZER_ENDPOINT=f'http://127.0.0.1:{OPTIMIZER_PORT}/v1',
        OPTIMIZER_API_KEY='local-e2e-optimizer-key',
        RSI_WORK_ROOT=str(work_root),
        RSI_BASELINE_SEED_DIR='/home/shenan/.cache/pa-rsi-baseline/assemble/bundle',
        RSI_RUNNER_POLL_INTERVAL_MS='2000',
        RSI_RUNNER_CONCURRENCY='1',
    )
    runner_log = open('/tmp/rsi-runner-e2e.log', 'w')
    runner_proc = subprocess.Popen([NODE, str(REPO / 'workers/rsi/runner/index.mjs')], env=runner_env,
                                   stdout=runner_log, stderr=subprocess.STDOUT, text=True)
    try:
        time.sleep(2)
        if opt_proc.poll() is not None or runner_proc.poll() is not None:
            raise RuntimeError('stub or runner exited early')
        record('rsi-runner-supervisor-running', True, {'pid': runner_proc.pid, 'optimizerPid': opt_proc.pid, 'workRoot': str(work_root)})

        # Cancel leftover non-terminal experiments from previous runs
        out = mysql_scalar("SELECT id FROM rsi_experiments WHERE execution_status IN ('QUEUED','RUNNING','CANCELLING','INDEPENDENT_TESTING')")
        for eid in [x.strip() for x in out.splitlines() if x.strip()]:
            admin('POST', f'/api/v1/admin/rsi-experiments/{eid}/cancel', {'reason': 'cleanup before R06 E2E'})

        if ONLY in ('all', 'uc03'):
            # UC-03: R1 accept, R2 regression rejected, independent test complete
            e1, info1 = create_experiment('UC03', 'r1-accept-r2-regress', max_rounds=2)
            report['artifacts']['uc03ExperimentId'] = e1
            d1, seen1 = wait_experiment(e1, 900)
            rounds1 = d1.get('rounds') or []
            it1 = d1.get('independentTest') or {}
            codes1 = [r.get('selectorReasonCode') for r in rounds1]
            record('UC03-two-rounds-R1-accept-R2-regression-rejected',
                   len(rounds1) == 2 and all(r.get('status') == 'COMPLETED' for r in rounds1)
                   and codes1 == ['ACCEPTED', 'REGRESSION_ON_PASSED_CASES']
                   and d1.get('selectedRoundNo') == 1
                   and d1.get('executionStatus') == 'COMPLETED' and d1.get('adoptionStatus') == 'CANDIDATE_READY',
                   {'rounds': len(rounds1), 'codes': codes1, 'selectedRoundNo': d1.get('selectedRoundNo'),
                    'executionStatus': d1.get('executionStatus'), 'adoptionStatus': d1.get('adoptionStatus'), 'seen': sorted(seen1),
                    'roundPaths': [[c.get('path') for c in (r.get('candidateDiff') or [])] for r in rounds1]})
            record('UC03-independent-test-completed-with-real-testDelta',
                   d1.get('executionStatus') == 'COMPLETED' and it1.get('testIncomplete') is False
                   and isinstance(it1.get('testDelta'), (int, float)) and it1.get('testDelta', 0) > 0
                   and it1.get('h0') and it1.get('ht') and it1['h0']['runId'] != it1['ht']['runId']
                   and it1.get('hTEqualsH0') is False,
                   {'testDelta': it1.get('testDelta'), 'valDelta': it1.get('valDelta'),
                    'h0RunId': (it1.get('h0') or {}).get('runId'), 'htRunId': (it1.get('ht') or {}).get('runId'),
                    'casesCount': len(it1.get('cases') or []), 'selectionChecks': [r.get('memoryVersion') for r in rounds1]})
            # R21 boundary: adopted_by / adopted_at NULL
            adoption_cols = mysql_scalar(f"SELECT adopted_by, adopted_at FROM rsi_experiments WHERE id='{e1}'")
            record('R21-adoption-boundary-not-crossed', 'NULL' in adoption_cols and adoption_cols.count('NULL') >= 2,
                   {'adopted_by/adopted_at': adoption_cols})

        if ONLY in ('all', 'ucd'):
            # UC-06 Scenario D: no round accepted -> H_T = H_0, testDelta 0.0, h0.runId == ht.runId
            e2, info2 = create_experiment('UCD', 'r1-nochange-r2-tie', max_rounds=2)
            report['artifacts']['ucdExperimentId'] = e2
            d2, seen2 = wait_experiment(e2, 900)
            rounds2 = d2.get('rounds') or []
            it2 = d2.get('independentTest') or {}
            record('UC06-scenario-D-no-promotion-H_T-equals-H_0',
                   len(rounds2) == 2 and [r.get('selectorReasonCode') for r in rounds2] == ['NO_EFFECTIVE_CHANGE', 'PASS_RATE_NOT_IMPROVED']
                   and d2.get('selectedRoundNo') is None and d2.get('selectedCandidate') is None
                   and d2.get('executionStatus') == 'COMPLETED' and d2.get('adoptionStatus') == 'CANDIDATE_READY'
                   and it2.get('hTEqualsH0') is True and it2.get('testDelta') == 0.0
                   and (it2.get('h0') or {}).get('runId') == (it2.get('ht') or {}).get('runId'),
                   {'rounds': len(rounds2), 'codes': [r.get('selectorReasonCode') for r in rounds2],
                    'selectedRoundNo': d2.get('selectedRoundNo'), 'hTEqualsH0': it2.get('hTEqualsH0'),
                    'testDelta': it2.get('testDelta'), 'h0RunId': (it2.get('h0') or {}).get('runId'),
                    'htRunId': (it2.get('ht') or {}).get('runId'), 'seen': sorted(seen2)})

        if ONLY in ('all', 'ucb'):
            # UC-04 Scenario B: incomplete independent test -> COMPLETED_INCOMPLETE_TEST, testDelta null, warning
            e3, info3 = create_experiment('UCB', 'r1-accept-r2-regress', max_rounds=1, test_requires_review=True)
            report['artifacts']['ucbExperimentId'] = e3
            d3, seen3 = wait_experiment(e3, 900)
            it3 = d3.get('independentTest') or {}
            record('UC04-scenario-B-incomplete-test-warning-and-null-delta',
                   d3.get('executionStatus') == 'COMPLETED_INCOMPLETE_TEST' and d3.get('adoptionStatus') == 'NONE'
                   and it3.get('testIncomplete') is True and it3.get('testDelta') is None
                   and '独立测试验证未完成' in (it3.get('warning') or ''),
                   {'executionStatus': d3.get('executionStatus'), 'adoptionStatus': d3.get('adoptionStatus'),
                    'testIncomplete': it3.get('testIncomplete'), 'testDelta': it3.get('testDelta'),
                    'warning': it3.get('warning'), 'seen': sorted(seen3)})

        if ONLY == 'all':
            # Frozen target model check across all RSI runs of these experiments
            frozen_models = mysql_scalar(f"SELECT DISTINCT model_deployment_id FROM benchmark_runs WHERE rsi_experiment_id IN ('{e1}','{e2}','{e3}')")
            expected_models = '\n'.join([info1['modelId'], info2['modelId'], info3['modelId']])
            record('frozen-target-model-used-throughout-all-rounds',
                   all(line.strip() in expected_models for line in frozen_models.splitlines() if line.strip()),
                   {'distinctModelDeployments': frozen_models.splitlines()})

        report['passed'] = all(c['ok'] for c in report['checks'])
        report['finishedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    finally:
        runner_proc.terminate()
        opt_proc.terminate()
        try: runner_proc.wait(timeout=10)
        except Exception: runner_proc.kill()
        try: opt_proc.wait(timeout=10)
        except Exception: opt_proc.kill()
        runner_log.close()

    REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    bt = chr(96)
    lines = ["# R06（011）多轮 RSI 与独立测试真实环境验证记录", "",
             f"- 总体结果：**{'PASS' if report['passed'] else 'FAIL'}**",
             f"- 开始：{report['startedAt']}　结束：{report.get('finishedAt')}",
             "- 真实入口：宿主 `rsi-runner` 监督进程 + 每实验 fork 子进程 + 真实 ARSI `runtime.manager.run`（Recipe `watchdog:false`）+ 真实 Docker 沙箱 + 真实平台 `/rounds/persist` 与 `/finalize`。", "",
             "## 逐项检查结果", ""]
    for c in report['checks']:
        lines.append(f"- [{'x' if c['ok'] else ' '}] **{c['name']}**：{bt}{json.dumps(c['detail'], ensure_ascii=False)}{bt}")
    lines += ["", "## 真实对象 ID", "", bt*3 + "json", json.dumps(report['artifacts'], ensure_ascii=False, indent=2), bt*3]
    pathlib.Path('/tmp/r06-verification-notes.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print('R06_OVERALL_PASSED=', report['passed'], flush=True)
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    try: sys.exit(main())
    except Exception as exc:
        import traceback
        traceback.print_exc()
        report['exception'] = repr(exc)
        REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        sys.exit(2)
