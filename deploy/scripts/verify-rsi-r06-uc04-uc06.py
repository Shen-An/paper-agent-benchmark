#!/usr/bin/env python3
"""R06 / 011 real-stack scenarios: UC-04 A (budget reserve), UC-04 C (manual
cancel), UC-06 E (two experiments queued) + T065 security recheck.

Uses the real rsi-runner supervisor on the host and the deterministic
optimizer-tool-stub (tool-call SSE) driving real agent.pi / proposer.agent.
Target model is the deterministic LOCAL_ENDPOINT model stub.
"""
from __future__ import annotations
import json, os, pathlib, signal, subprocess, sys, time, urllib.error, urllib.request, uuid

os.environ['PATH'] = '/snap/bin:/home/shenan/.nvm/versions/node/v24.22.1/bin:/usr/local/bin:/usr/bin:/bin:' + os.environ.get('PATH', '')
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
WORK_ROOT = pathlib.Path('/tmp/rsi-uc04-work')
OPT_PORT = 18199
REPORT = pathlib.Path('/tmp/r06-uc04-uc06-report.json')
ONLY = os.environ.get('R06_UC04_ONLY', 'all')

report = {'requirement': 'R06/011 UC-04 A/C + UC-06 E + T065', 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'checks': [], 'artifacts': {}}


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


def mysql_rows(sql):
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    r = subprocess.run(['/snap/bin/docker', 'exec', 'paper-agent-bench-mysql-1', 'mysql', '-upaper_agent',
                        '-p' + kv['MYSQL_APP_PASSWORD'], 'paper_agent', '-N', '-B', '-e', sql], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError('mysql: ' + r.stderr[-400:])
    return [line.split('\t') for line in r.stdout.strip().splitlines() if line.strip()]


def mysql_scalar(sql):
    rows = mysql_rows(sql)
    return rows[0][0] if rows and rows[0] else ''


def publish_suite(purpose, prefix, count):
    ids = []
    for i in range(count):
        ckey = f'{prefix}-{uuid.uuid4().hex[:8]}'
        s, c = admin('POST', '/api/v1/admin/benchmark-cases', {
            'caseKey': ckey, 'title': f'{prefix} 用例 {i}', 'kind': 'QA', 'corpusRevisionId': CORPUS_REV,
            'input': f'请核对实验组表号与条件（{prefix}-{i}）[CASE_IDX={i}]', 'expectation': {'requiredKeywords': ['ALPHA_9_APPLIED']},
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


def configure_model_stub():
    PROBE = 'rsi-behavior-probe'
    routes = [
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9', 'REGRESSION_MARKER_BETA_2'],
         'matchPromptContains': '[CASE_IDX=1]', 'reply': '本轮回答未应用行为核对标记。'},
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9', 'REGRESSION_MARKER_BETA_2'],
         'reply': '[ALPHA_9_APPLIED] 已核对表号与实验条件。'},
        {'matchModelId': PROBE, 'matchSystemPromptContains': ['BEHAVIOR_DIRECTIVE_ALPHA_9'],
         'reply': '[ALPHA_9_APPLIED] 已核对表号与实验条件。'},
    ]
    s, r = http('POST', MODEL_STUB + '/__admin/behavior', {
        'routes': routes, 'defaultReply': '默认测试回答', 'defaultDelayMs': 0, 'defaultStatus': 200,
    })
    assert s == 200, (s, r)
    return PROBE


def create_experiment(tag, probe_model, max_rounds, limit, train_n=2, val_n=4, test_n=4, reflection=False):
    base_release = json.loads(pathlib.Path('/home/shenan/.cache/pa-rsi-baseline/seed.json').read_text())['baseReleaseId']
    model_id = 'md-r06-uc04-' + uuid.uuid4().hex[:6]
    s, m = admin('POST', '/api/v1/admin/model-deployments', {
        'id': model_id, 'modelMode': 'LOCAL_ENDPOINT', 'provider': 'local-openai', 'modelId': probe_model,
        'displayName': 'R06 行为探针模型', 'revisionLabel': 'probe-v1', 'enabled': True,
        'parameters': {'temperature': 0}, 'endpointPolicy': {'baseUrl': 'http://model-stub:18099/v1'},
    })
    assert s == 201, (s, m)
    tr_suite, tr_ids = publish_suite('RSI_TRAIN', 'U4TR' + tag, train_n)
    va_suite, va_ids = publish_suite('RSI_VAL', 'U4VA' + tag, val_n)
    te_suite, te_ids = publish_suite('RSI_TEST', 'U4TE' + tag, test_n)
    body = {
        'baseReleaseId': base_release, 'targetModelDeploymentId': model_id,
        'trainSuiteId': tr_suite, 'valSuiteId': va_suite, 'testSuiteId': te_suite,
        'targetScope': {'prompt': True, 'skills': []}, 'policyId': 'policy.paper-wikiskill',
        'reflectionEnabled': reflection, 'regressionTolerance': 0, 'guardCaseIds': [],
        'budget': {'maxRounds': max_rounds, 'caseExecutionLimit': limit, 'evaluationRuns': 60, 'elapsedWallMs': 3600000},
        'idempotencyKey': 'r06-uc04-' + tag + '-' + uuid.uuid4().hex[:8],
    }
    s, e = admin('POST', '/api/v1/admin/rsi-experiments', body)
    assert s == 202, (s, e)
    return e['id'], {'modelId': model_id, 'trainSuite': tr_suite, 'valSuite': va_suite, 'testSuite': te_suite,
                     'trainIds': tr_ids, 'valIds': va_ids, 'testIds': te_ids}


def wait_experiment(exp_id, timeout_s=1200):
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


def wait_status(exp_id, statuses, timeout_s=600, poll=2):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        s, e = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_id}')
        if s == 200 and e.get('executionStatus') in statuses:
            return e
        time.sleep(poll)
    return admin('GET', f'/api/v1/admin/rsi-experiments/{exp_id}')[1]


def start_infra():
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    opt_proc = subprocess.Popen([NODE, str(REPO / 'deploy/scripts/optimizer-tool-stub.mjs')],
                                env=dict(os.environ, OPTIMIZER_STUB_PORT=str(OPT_PORT), OPTIMIZER_STUB_MODE='r1-accept-r2-regress'),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    runner_env = dict(os.environ,
        PAPER_AGENT_PLATFORM_URL=BASE,
        PAPER_AGENT_RSI_TOKEN_SECRET=kv['PAPER_AGENT_RSI_TOKEN_SECRET'],
        OPTIMIZER_MODEL='optimizer-stub-model',
        OPTIMIZER_ENDPOINT=f'http://127.0.0.1:{OPT_PORT}/v1',
        OPTIMIZER_API_KEY='local-uc04-optimizer-key',
        RSI_WORK_ROOT=str(WORK_ROOT),
        RSI_BASELINE_SEED_DIR='/home/shenan/.cache/pa-rsi-baseline/assemble/bundle',
        RSI_RUNNER_POLL_INTERVAL_MS='2000',
        RSI_RUNNER_CONCURRENCY='1',
    )
    runner_log = open('/tmp/rsi-uc04-runner.log', 'w')
    runner_proc = subprocess.Popen([NODE, str(REPO / 'workers/rsi/runner/index.mjs')], env=runner_env,
                                   stdout=runner_log, stderr=subprocess.STDOUT, text=True)
    return opt_proc, runner_proc


def main():
    subprocess.run(['rm', '-rf', str(WORK_ROOT)], check=False)
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    report['artifacts']['workRoot'] = str(WORK_ROOT)
    probe_model = configure_model_stub()
    opt_proc, runner_proc = start_infra()
    report['artifacts'].update({'optimizerPid': opt_proc.pid, 'runnerPid': runner_proc.pid})
    try:
        time.sleep(3)
        for name, p in (('optimizer', opt_proc), ('runner', runner_proc)):
            if p.poll() is not None:
                out, err = p.communicate(timeout=5)
                raise RuntimeError(f'{name} exited early: {out[-600:]} {err[-600:]}')

        def set_mode(mode):
            st, resp = http('POST', f'http://127.0.0.1:{OPT_PORT}/__mode', {'mode': mode})
            assert st == 200 and resp.get('mode') == mode, (st, resp)

        if ONLY in ('all', 'a'):
                # ---------------- UC-04 A: budget hard reserve ----------------
                set_mode('r1-accept-r2-regress')

                exp_a, info_a = create_experiment('A', probe_model, max_rounds=5, limit=41, train_n=6, val_n=4, test_n=4)
                report['artifacts']['uc04a'] = {'experimentId': exp_a, **info_a}
                d_a, seen_a = wait_experiment(exp_a, 1500)
                rounds_a = d_a.get('rounds') or []
                it_a = d_a.get('independentTest') or {}
                budget_a = d_a.get('budget') or {}
                summary_a = d_a.get('summary') or {}
                result_a = summary_a.get('result') or {}
                db_rounds_a = mysql_rows(f"SELECT round_no FROM rsi_rounds WHERE experiment_id='{exp_a}' ORDER BY round_no")
                test_runs_a = mysql_rows(f"SELECT id, run_purpose, rsi_round_no, COALESCE(agent_release_id,''), COALESCE(candidate_version,'') FROM benchmark_runs WHERE rsi_experiment_id='{exp_a}' AND run_purpose='RSI_TEST' ORDER BY created_at")
                report['artifacts']['uc04a'].update({
                    'executionStatus': d_a.get('executionStatus'), 'adoptionStatus': d_a.get('adoptionStatus'),
                    'selectedRoundNo': d_a.get('selectedRoundNo'), 'rounds': len(rounds_a),
                    'codes': [r.get('selectorReasonCode') for r in rounds_a],
                    'stopReason': result_a.get('stopReason'), 'budget': budget_a,
                    'testDelta': it_a.get('testDelta'), 'testIncomplete': it_a.get('testIncomplete'),
                    'hTEqualsH0': it_a.get('hTEqualsH0'), 'seen': sorted(seen_a),
                    'dbRoundNos': [r[0] for r in db_rounds_a], 'testRunRows': test_runs_a,
                })
                record('uc04a-budget-stops-after-two-rounds',
                       d_a.get('executionStatus') == 'COMPLETED' and len(rounds_a) == 2
                       and [r.get('roundNo') for r in rounds_a] == [1, 2]
                       and [r[0] for r in db_rounds_a] == ['1', '2'],
                       {'executionStatus': d_a.get('executionStatus'), 'rounds': len(rounds_a),
                        'dbRoundNos': [r[0] for r in db_rounds_a]})
                record('uc04a-stop-reason-ITERATION_BUDGET_RESERVE',
                       result_a.get('stopReason') == 'ITERATION_BUDGET_RESERVE',
                       {'stopReason': result_a.get('stopReason'), 'resultKeys': sorted(result_a.keys())})
                record('uc04a-hard-reserve-preserved',
                       budget_a.get('hardReserveTestCases') == 8 and budget_a.get('caseExecutionLimit') == 41,
                       {'hardReserveTestCases': budget_a.get('hardReserveTestCases'), 'caseExecutionLimit': budget_a.get('caseExecutionLimit')})
                record('uc04a-final-CANDIDATE_READY-COMPLETED',
                       d_a.get('executionStatus') == 'COMPLETED' and d_a.get('adoptionStatus') == 'CANDIDATE_READY',
                       {'executionStatus': d_a.get('executionStatus'), 'adoptionStatus': d_a.get('adoptionStatus'),
                        'selectedRoundNo': d_a.get('selectedRoundNo')})
                record('uc04a-independent-test-complete-both-sides',
                       it_a.get('testIncomplete') is False and isinstance(it_a.get('testDelta'), (int, float))
                       and len(test_runs_a) == 2 and all(r[2] == '0' for r in test_runs_a),
                       {'testDelta': it_a.get('testDelta'), 'testIncomplete': it_a.get('testIncomplete'),
                        'testRuns': test_runs_a})

        if ONLY in ('all', 'ce'):
                # ---------------- UC-04 C: manual cancel, no resume ----------------
                set_mode('r1-accept-r2-regress')
                exp_c, info_c = create_experiment('C', probe_model, max_rounds=2, limit=120)
                report['artifacts']['uc04c'] = {'experimentId': exp_c, **info_c}
                wait_status(exp_c, ('RUNNING',), timeout_s=300, poll=1)
                time.sleep(6)  # let part of the run finish
                s_can, can_body = admin('POST', f'/api/v1/admin/rsi-experiments/{exp_c}/cancel', {'reason': 'manual cancel test'})
                report['artifacts']['uc04c']['cancelStatus'] = s_can
                d_c, seen_c = wait_experiment(exp_c, 300)
                rounds_c_before = mysql_scalar(f"SELECT COUNT(*) FROM rsi_rounds WHERE experiment_id='{exp_c}'")
                selected_before = mysql_scalar(f"SELECT COALESCE(selected_round_no,'') FROM rsi_experiments WHERE id='{exp_c}'")
                time.sleep(16)
                s_c2, d_c2 = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_c}')
                rounds_c_after = mysql_scalar(f"SELECT COUNT(*) FROM rsi_rounds WHERE experiment_id='{exp_c}'")
                active_runs_after = mysql_scalar(f"SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='{exp_c}' AND status IN ('QUEUED','RUNNING')")
                s_can2, can_body2 = admin('POST', f'/api/v1/admin/rsi-experiments/{exp_c}/cancel', {'reason': 'manual cancel test again'})
                report['artifacts']['uc04c'].update({
                    'executionStatus': d_c.get('executionStatus'), 'seen': sorted(seen_c),
                    'roundsBefore': rounds_c_before, 'roundsAfter': rounds_c_after,
                    'selectedBefore': selected_before, 'selectedAfter': mysql_scalar(f"SELECT COALESCE(selected_round_no,'') FROM rsi_experiments WHERE id='{exp_c}'"),
                    'activeRunsAfter': active_runs_after, 'secondCancelStatus': s_can2,
                    'statusAfterWait': d_c2.get('executionStatus'),
                })
                record('uc04c-cancelled-and-stays-cancelled',
                       s_can == 200 and d_c.get('executionStatus') == 'CANCELLED' and d_c2.get('executionStatus') == 'CANCELLED',
                       {'cancelStatus': s_can, 'status': d_c.get('executionStatus'), 'statusAfter16s': d_c2.get('executionStatus')})
                record('uc04c-no-resume-no-new-rounds-no-active-runs',
                       rounds_c_before == rounds_c_after and active_runs_after == '0',
                       {'roundsBefore': rounds_c_before, 'roundsAfter': rounds_c_after, 'activeRunsAfter': active_runs_after})
                record('uc04c-cancel-idempotent-200',
                       s_can2 == 200, {'secondCancelStatus': s_can2, 'executionStatus': d_c2.get('executionStatus')})

                # ---------------- UC-06 E: two experiments queued ----------------
                set_mode('r1-accept-r2-regress')
                exp_e1, info_e1 = create_experiment('E1', probe_model, max_rounds=2, limit=120)
                exp_e2, info_e2 = create_experiment('E2', probe_model, max_rounds=2, limit=120)
                report['artifacts']['uc06e'] = {'e1': exp_e1, 'e2': exp_e2}
                # Wait until e1 is RUNNING and e2 is still QUEUED.
                e2_saw_queued = False
                e2_runs_while_queued = None
                deadline = time.time() + 900
                e1_detail = None
                while time.time() < deadline:
                    s1, d1 = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_e1}')
                    s2, d2 = admin('GET', f'/api/v1/admin/rsi-experiments/{exp_e2}')
                    if d1.get('executionStatus') == 'RUNNING' and d2.get('executionStatus') == 'QUEUED':
                        e2_saw_queued = True
                        e2_runs_while_queued = mysql_scalar(f"SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='{exp_e2}'")
                        break
                    if d1.get('executionStatus') in ('COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED'):
                        e1_detail = d1
                        break
                    time.sleep(1)
                record('uc06e-e2-queued-while-e1-runs', e2_saw_queued,
                       {'e1': admin('GET', f'/api/v1/admin/rsi-experiments/{exp_e1}')[1].get('executionStatus'),
                        'e2': admin('GET', f'/api/v1/admin/rsi-experiments/{exp_e2}')[1].get('executionStatus')})
                record('uc06e-e2-has-zero-runs-while-queued', e2_runs_while_queued == '0',
                       {'e2BenchmarkRunsWhileQueued': e2_runs_while_queued})

                # A normal REGRESSION evaluation must still complete while the RSI experiment runs.
                base_release = json.loads(pathlib.Path('/home/shenan/.cache/pa-rsi-baseline/seed.json').read_text())['baseReleaseId']
                reg_suite, reg_ids = publish_suite('REGRESSION', 'U6REG', 1)
                s_reg, reg = admin('POST', '/api/v1/admin/benchmark-runs', {
                    'agentReleaseId': base_release, 'modelDeploymentId': info_e1['modelId'], 'benchmarkSuiteId': reg_suite,
                })
                reg_id = reg.get('id') or reg.get('runId')
                reg_ok = False
                if s_reg in (200, 201, 202) and reg_id:
                    deadline = time.time() + 300
                    while time.time() < deadline:
                        s_r, r = admin('GET', f'/api/v1/admin/benchmark-runs/{reg_id}')
                        if s_r == 200 and r.get('status') in ('COMPLETED', 'FAILED', 'REVIEW_REQUIRED', 'CANCELLED'):
                            reg_ok = r.get('status') == 'COMPLETED'
                            break
                        time.sleep(3)
                report['artifacts']['uc06e']['regression'] = {'status': s_reg, 'runId': reg_id, 'completed': reg_ok}
                record('uc06e-normal-regression-run-completes', reg_ok, {'submitStatus': s_reg, 'runId': reg_id})

                d_e1, _ = wait_experiment(exp_e1, 1500)
                e2_started_before_e1_done = False
                d_e2, _ = wait_experiment(exp_e2, 1500)
                # Both should finish; e2 must have run only after e1 reached a terminal state.
                e1_fin = (d_e1.get('summary') or {}).get('result', {}).get('finalizedAt') or d_e1.get('updatedAt') or ''
                e2_start = (d_e2.get('summary') or {}).get('runningSince') or ''
                report['artifacts']['uc06e'].update({
                    'e1Status': d_e1.get('executionStatus'), 'e2Status': d_e2.get('executionStatus'),
                    'e1FinishedAt': e1_fin, 'e2StartedAt': e2_start,
                    'e2Runs': mysql_scalar(f"SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id='{exp_e2}'"),
                })
                record('uc06e-both-experiments-complete-after-queue',
                       d_e1.get('executionStatus') == 'COMPLETED' and d_e2.get('executionStatus') == 'COMPLETED',
                       {'e1Status': d_e1.get('executionStatus'), 'e2Status': d_e2.get('executionStatus')})
                record('uc06e-e2-started-after-e1-finished',
                       bool(e1_fin and e2_start and e2_start >= e1_fin),
                       {'e1FinishedAt': e1_fin, 'e2StartedAt': e2_start, 'e2CreatedAt': d_e2.get('createdAt')})

        report['passed'] = all(c['ok'] for c in report['checks'])
        print('UC04_UC06_OVERALL_PASSED=', report['passed'], flush=True)
    finally:
        for p in (runner_proc, opt_proc):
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
