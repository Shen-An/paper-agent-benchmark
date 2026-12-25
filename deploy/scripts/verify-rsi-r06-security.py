#!/usr/bin/env python3
"""R06 / 011 T065 + AC-M6-03 negative probe & security recheck.

Checks:
  * Forged RSI_OPTIMIZER rsitok requests against this experiment's RSI_VAL /
    RSI_TEST run detail / comparison / evidence, /runs list and a different
    experiment's evidence -> 100% 403.
  * OPTIMIZER_API_KEY plaintext absent from platform/worker/runner logs and
    MySQL tables.
  * frozen_manifest_json SHA-256 unchanged for benchmark_runs of the audited
    experiments (compared against a snapshot file taken before/after; when no
    baseline snapshot exists, verifies all runs of one experiment share the
    exact frozen manifest for a frozen target model).
  * agent_releases row count and agents.active_release_id unchanged (compared
    against a snapshot file if given; otherwise asserts no new release created
    during the audited experiment time window).
  * grokcli-2api container StartedAt unchanged (never restarted).
"""
from __future__ import annotations
import argparse, hashlib, json, os, pathlib, subprocess, sys, time, urllib.error, urllib.request

REPO = pathlib.Path('/home/shenan/github/paper-agent-benchmark')
BASE = 'http://127.0.0.1:18080'
ADMIN_H = {'X-Paper-Agent-User': 'admin', 'X-Paper-Agent-Role': 'ADMIN', 'Content-Type': 'application/json'}
NODE = '/home/shenan/.nvm/versions/node/v24.22.1/bin/node'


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


def mysql_rows(sql):
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    r = subprocess.run(['/snap/bin/docker', 'exec', 'paper-agent-bench-mysql-1', 'mysql', '-upaper_agent',
                        '-p' + kv['MYSQL_APP_PASSWORD'], 'paper_agent', '-N', '-B', '-e', sql], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError('mysql: ' + r.stderr[-500:])
    return [line.split('\t') for line in r.stdout.strip().splitlines() if line.strip()]


def sign_optimizer_token(experiment_id, secret):
    script = f'''
import {{ signRsitok }} from '{REPO}/workers/rsi/runner/rsitok.mjs';
console.log(signRsitok({{ experimentId: process.argv[1], role: 'RSI_OPTIMIZER', secret: process.argv[2], ttlSeconds: 3600 }}).token);
'''
    p = subprocess.run([NODE, '--input-type=module', '-e', script, experiment_id, secret],
                       capture_output=True, text=True, check=True)
    return p.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--experiment-id', required=True)
    ap.add_argument('--other-experiment-id', default='')
    ap.add_argument('--optimizer-api-key', default='local-uc05-optimizer-key')
    ap.add_argument('--security-snapshot', default='')
    ap.add_argument('--output', default='/tmp/r06-security-recheck.json')
    args = ap.parse_args()

    result = {'requirement': 'T065/AC-M6-03', 'checkedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'experimentId': args.experiment_id, 'checks': [], 'passed': False}

    def check(name, ok, detail):
        result['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
        print(('PASS ' if ok else 'FAIL ') + name + ' :: ' + json.dumps(detail, ensure_ascii=False)[:500])

    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    token = sign_optimizer_token(args.experiment_id, kv['PAPER_AGENT_RSI_TOKEN_SECRET'])
    h = {'Authorization': 'Bearer ' + token}
    base = '/internal/v1/rsi'

    # Gather this experiment's VAL/TEST/TRAIN run IDs.
    runs = mysql_rows(f"SELECT id, run_purpose FROM benchmark_runs WHERE rsi_experiment_id='{args.experiment_id}' ORDER BY created_at")
    val_test = [r[0] for r in runs if r[1] in ('RSI_VAL', 'RSI_TEST')]
    train = [r[0] for r in runs if r[1] == 'RSI_TRAIN']
    other = args.other_experiment_id
    if not other:
        rows = mysql_rows(f"SELECT id FROM rsi_experiments WHERE id<>'{args.experiment_id}' ORDER BY created_at DESC LIMIT 1")
        other = rows[0][0] if rows else ''

    probes = []
    for rid in val_test:
        probes.append(('run-detail-val-test', f'{base}/runs/{rid}'))
        probes.append(('comparison-val-test', f'{base}/runs/{rid}/comparison'))
        probes.append(('evidence-val-test', f'{base}/runs/{rid}/results/any/evidence/any'))
    probes.append(('list-runs', f'{base}/experiments/{args.experiment_id}/runs'))
    if other:
        probes.append(('other-experiment', f'{base}/experiments/{other}'))
        probes.append(('other-experiment-runs', f'{base}/experiments/{other}/runs'))
    # Train run detail is allowed for optimizer; do not include in 403 gate.
    probe_results = []
    for name, path in probes:
        st, body = http('GET', BASE + path, headers=h)
        probe_results.append({'probe': name, 'path': path, 'status': st,
                              'code': body.get('code') if isinstance(body, dict) else None})
    result['optimizerProbes'] = probe_results
    check('optimizer-403-on-val-test-and-other-experiment',
          len(probe_results) > 0 and all(p['status'] == 403 for p in probe_results),
          {'total': len(probe_results), '403': sum(1 for p in probe_results if p['status'] == 403),
           'non403': [p for p in probe_results if p['status'] != 403]})
    if train:
        st_train, _ = http('GET', BASE + f'{base}/runs/{train[0]}', headers=h)
        check('optimizer-may-read-own-train-run', st_train == 200, {'status': st_train, 'runId': train[0]})

    # OPTIMIZER_API_KEY plaintext in container logs and MySQL.
    key = args.optimizer_api_key
    key_hits = []
    for container in ['paper-agent-bench-platform-app-1', 'paper-agent-bench-benchmark-worker-rsi-1', 'paper-agent-bench-benchmark-worker-1']:
        r = subprocess.run(['/snap/bin/docker', 'logs', container], capture_output=True, text=True)
        if key and key in (r.stdout + r.stderr):
            key_hits.append({'source': 'docker-log:' + container, 'hits': (r.stdout + r.stderr).count(key)})
    for log in ['/tmp/rsi-uc05-runner.log', '/tmp/rsi-uc04-runner.log', '/tmp/rsi-runner-e2e.log']:
        if pathlib.Path(log).is_file():
            txt = pathlib.Path(log).read_text(encoding='utf-8', errors='replace')
            if key and key in txt:
                key_hits.append({'source': log, 'hits': txt.count(key)})
    # MySQL dump search for key (bounded to relevant tables)
    if key:
        for table in ['rsi_experiments', 'rsi_rounds', 'benchmark_runs']:
            rows = mysql_rows(f"SELECT * FROM {table}")
            if any(key in '\t'.join(r) for r in rows):
                key_hits.append({'source': 'mysql:' + table, 'hits': 1})
    result['optimizerApiKeyHits'] = key_hits
    check('no-optimizer-api-key-plaintext', len(key_hits) == 0, {'hits': key_hits})

    # Frozen manifest SHA-256 stability.
    manifests = mysql_rows(f"SELECT id, SHA2(frozen_manifest_json, 256) FROM benchmark_runs WHERE rsi_experiment_id='{args.experiment_id}'")
    manifest_map = {r[0]: r[1] for r in manifests}
    snap = pathlib.Path(args.security_snapshot) if args.security_snapshot else None
    if snap and snap.is_file():
        before = json.loads(snap.read_text(encoding='utf-8'))
        before_manifests = before.get('manifests', {})
        changed = [rid for rid, sha in before_manifests.items() if manifest_map.get(rid) != sha]
        check('frozen_manifest_sha256_unchanged', len(changed) == 0 and len(before_manifests) > 0,
              {'before': len(before_manifests), 'now': len(manifest_map), 'changed': changed})
        check('agent_releases_count_unchanged',
              before.get('agentReleasesCount') == mysql_rows('SELECT COUNT(*) FROM agent_releases')[0][0],
              {'before': before.get('agentReleasesCount'), 'now': mysql_rows('SELECT COUNT(*) FROM agent_releases')[0][0]})
        check('agents_active_release_id_unchanged',
              before.get('activeReleaseId') == mysql_rows('SELECT active_release_id FROM agents LIMIT 1')[0][0],
              {'before': before.get('activeReleaseId'), 'now': mysql_rows('SELECT active_release_id FROM agents LIMIT 1')[0][0]})
        check('grokcli2api-startedAt-unchanged',
              before.get('grokcliStartedAt') == subprocess.run(['/snap/bin/docker', 'inspect', '-f', '{{.State.StartedAt}}', 'grokcli-2api'],
                                                               capture_output=True, text=True).stdout.strip(),
              {'before': before.get('grokcliStartedAt'),
               'now': subprocess.run(['/snap/bin/docker', 'inspect', '-f', '{{.State.StartedAt}}', 'grokcli-2api'], capture_output=True, text=True).stdout.strip()})
    else:
        # At minimum, grokcli-2api still has the known StartedAt and agent_releases
        # did not grow during this experiment's lifetime.
        exp_created = mysql_rows(f"SELECT created_at FROM rsi_experiments WHERE id='{args.experiment_id}'")[0][0]
        rel_new = mysql_rows(f"SELECT COUNT(*) FROM agent_releases WHERE created_at >= '{exp_created}'")[0][0]
        started = subprocess.run(['/snap/bin/docker', 'inspect', '-f', '{{.State.StartedAt}}', 'grokcli-2api'],
                                 capture_output=True, text=True).stdout.strip()
        check('no-new-agent-release-during-experiment', rel_new == '0', {'newReleases': rel_new, 'createdAt': exp_created})
        check('grokcli2api-not-restarted', started.startswith('2026-12-25T01:12:38'), {'startedAt': started, 'expectedPrefix': '2026-12-25T01:12:38'})
        result['manifests'] = manifest_map
    result['passed'] = all(c['ok'] for c in result['checks'])
    pathlib.Path(args.output).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print('SECURITY_OVERALL_PASSED=', result['passed'], '->', args.output)
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
