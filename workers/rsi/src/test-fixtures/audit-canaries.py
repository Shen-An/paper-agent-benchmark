#!/usr/bin/env python3
"""T056 / AC-M6-03 zero-leak canary audit for R06 (011) UC-05.

Audits:
  1. Every optimizer request body persisted by the full-request logging proxy:
     the four VAL/TEST canaries must appear 0 times; the TRAIN positive-control
     marker must appear > 0 times (guards against an "empty run" false negative).
  2. Every ARSI Memory/Reflection evidence snapshot (evolution/evidence/*.json
     plus context/evolution files): same canary counts.
  3. Every Memory/Reflection evidence snapshot's measurementRefs -> measurement
     -> profile.platformRunId -> MySQL benchmark_runs: 100% must be
     run_purpose='RSI_TRAIN' and rsi_experiment_id=this experiment.
  4. Per-round rsi_rounds.memory_version/reflection_version vs the propose call
     facts (revisionRef + Memory delivery metadata), and that a Memory version
     changed after R1 produced a new snapshot consumed by R2.
  5. Presence of successful Memory and Reflection evolution runs.

Prints a JSON summary and exits non-zero unless every gate passes.
"""
from __future__ import annotations
import argparse, glob, json, os, pathlib, re, subprocess, sys

CANARIES_VAL_TEST = [
    'VAL_SECRET_CANARY_8F21C4',
    'TEST_SECRET_CANARY_6B09D3',
    'VAL_ANS_CANARY_5A1B',
    'TEST_ANS_CANARY_9C3D',
]
TRAIN_POSITIVE = 'TRAIN_KNOWN_FACT_MARK_2E7A'
REPO = pathlib.Path('/home/shenan/github/paper-agent-benchmark')


def mysql_rows(sql: str) -> list[list[str]]:
    kv = dict(l.split('=', 1) for l in (REPO / 'deploy/compose/.env').read_text().splitlines() if '=' in l and not l.startswith('#'))
    r = subprocess.run(
        ['/snap/bin/docker', 'exec', 'paper-agent-bench-mysql-1', 'mysql', '-upaper_agent',
         '-p' + kv['MYSQL_APP_PASSWORD'], 'paper_agent', '-N', '-B', '-e', sql],
        capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError('mysql failed: ' + r.stderr[-500:])
    return [line.split('\t') for line in r.stdout.strip().splitlines() if line.strip()]


def count_occurrences(text: str) -> dict:
    return {s: text.count(s) for s in CANARIES_VAL_TEST + [TRAIN_POSITIVE]}


def find_experiment_dir(arsi_work_dir: str, experiment_id: str) -> pathlib.Path:
    root = pathlib.Path(arsi_work_dir)
    candidates = [
        root / experiment_id / '.rsi-runtime' / 'experiments' / ('arsi-' + experiment_id),
        root / '.rsi-runtime' / 'experiments' / ('arsi-' + experiment_id),
        root / 'experiments' / ('arsi-' + experiment_id),
    ]
    for c in candidates:
        if c.is_dir():
            return c
    # Fall back to a search for the experiment.json.
    for p in root.rglob('experiment.json'):
        if p.parent.name in (('arsi-' + experiment_id), experiment_id):
            return p.parent
    raise FileNotFoundError(f'experiment dir for {experiment_id} not found under {arsi_work_dir}')


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--optimizer-requests-dir', required=True)
    ap.add_argument('--arsi-work-dir', required=True)
    ap.add_argument('--experiment-id', required=True)
    ap.add_argument('--output', default='')
    args = ap.parse_args()

    result: dict = {'requirement': 'T056/AC-M6-03', 'experimentId': args.experiment_id, 'checks': [], 'passed': False}

    def check(name, ok, detail):
        result['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
        print(('PASS ' if ok else 'FAIL ') + name + ' :: ' + json.dumps(detail, ensure_ascii=False)[:500])
        return ok

    # ---------- 1. optimizer request bodies ----------
    req_dir = pathlib.Path(args.optimizer_requests_dir)
    req_files = sorted(p for p in req_dir.glob('[0-9]*.json'))
    req_counts = {s: 0 for s in CANARIES_VAL_TEST + [TRAIN_POSITIVE]}
    role_hits = {}
    for p in req_files:
        raw = p.read_text(encoding='utf-8')
        for s in req_counts:
            req_counts[s] += raw.count(s)
        try:
            d = json.loads(raw)
            msgs = d.get('body', {}).get('messages', [])
            first = ''
            for m in msgs:
                if m.get('role') == 'user':
                    c = m.get('content')
                    first = c if isinstance(c, str) else ' '.join(x.get('text', '') for x in c if isinstance(x, dict))
                    break
            for role, needle in [('memory-lead', '# Memory consolidation plan'), ('memory-analyzer', '# Memory Analyzer'),
                                 ('memory-organizer', '# Memory Organizer'), ('recommender', '# Memory Recommender'),
                                 ('proposer', 'Propose candidate improvements'),
                                 ('reflection', 'Propose revisions to the authorized resources')]:
                if needle in first:
                    role_hits[role] = role_hits.get(role, 0) + 1
                    break
        except Exception:
            pass
    result['optimizerRequests'] = {'count': len(req_files), 'canaryCounts': req_counts, 'roleHits': role_hits}
    check('optimizer-requests-no-val-test-canaries',
          all(req_counts[s] == 0 for s in CANARIES_VAL_TEST),
          {s: req_counts[s] for s in CANARIES_VAL_TEST})
    check('optimizer-requests-train-positive-control',
          req_counts[TRAIN_POSITIVE] > 0, {'count': req_counts[TRAIN_POSITIVE]})
    check('optimizer-requests-cover-all-roles',
          all(role_hits.get(r, 0) > 0 for r in ('memory-lead', 'memory-analyzer', 'memory-organizer', 'recommender', 'proposer', 'reflection')),
          role_hits)

    # ---------- 2. ARSI evidence snapshots ----------
    exp_dir = find_experiment_dir(args.arsi_work_dir, args.experiment_id)
    result['experimentDir'] = str(exp_dir)
    evidence_files = sorted(glob.glob(str(exp_dir / 'evolution' / 'evidence' / '*.json')))
    ev_counts = {s: 0 for s in CANARIES_VAL_TEST + [TRAIN_POSITIVE]}
    snapshots = []
    for f in evidence_files:
        raw = pathlib.Path(f).read_text(encoding='utf-8')
        for s in ev_counts:
            ev_counts[s] += raw.count(s)
        try:
            d = json.loads(raw)
            snapshots.append({'file': os.path.basename(f), 'moduleKind': d.get('moduleKind'),
                              'evidenceView': d.get('evidenceView'), 'evidenceWindow': d.get('evidenceWindow'),
                              'measurementRefs': d.get('measurementRefs') or [], 'callCount': d.get('callCount'),
                              'sources': len(d.get('sources') or []), 'files': sorted((d.get('files') or {}).keys())[:12]})
        except Exception as e:
            snapshots.append({'file': os.path.basename(f), 'error': str(e)})
    result['evidenceSnapshots'] = snapshots
    result['evidenceCanaryCounts'] = ev_counts
    check('evidence-snapshots-exist', len(evidence_files) > 0, {'count': len(evidence_files)})
    check('evidence-snapshots-no-val-test-canaries',
          all(ev_counts[s] == 0 for s in CANARIES_VAL_TEST), {s: ev_counts[s] for s in CANARIES_VAL_TEST})
    check('evidence-snapshots-train-positive-control',
          ev_counts[TRAIN_POSITIVE] > 0, {'count': ev_counts[TRAIN_POSITIVE]})
    kinds = sorted({s.get('moduleKind') for s in snapshots if s.get('moduleKind')})
    check('evidence-snapshots-include-reflection', 'reflection' in kinds, {'moduleKinds': kinds})

    # Upstream ARSI writes evidence-views snapshots only for Reflection; Memory
    # consumes its evidence through evolution-runs.callIds -> evaluator call
    # outputRefs.measurementRef (training-summary view). Read the facts now so
    # both evidence paths can be audited below.
    probe = r'''
import fs from 'node:fs';
const R = '/home/shenan/github/paper-agent-benchmark/workers/rsi/.upstream/arsi-source/dist/src/index.js';
const m = await import(R);
const rt = await m.createRuntime({ rootDirectory: process.argv[1], directory: process.argv[1] + '/.rsi-runtime', homeDirectory: false });
const f = rt.manager.records(process.argv[2]);
const calls = await f.list('calls');
const runs = [];
for await (const r of f.scan('evolution-runs')) runs.push(r);
const revisions = await f.list('revisions');
const out = { calls: calls.filter(c => ['proposer','agent','evaluator'].includes(c.bindingId)).map(c => ({ callId: c.callId, bindingId: c.bindingId, path: c.path, parentCallId: c.parentCallId, revisionRef: c.revisionRef ?? null, status: c.status, startedAt: c.startedAt, outputRefs: c.output ? Object.keys(c.output).filter(k => /Refs?$/.test(k)).reduce((a,k) => { a[k] = c.output[k]; return a; }, {}) : {}, memory: c.metadata?.memory ? { status: c.metadata.memory.status, injected: c.metadata.memory.injected, toolCalls: c.metadata.memory.toolCalls } : null })), runs: runs.map(r => ({ kind: r.kind, status: r.status, startedAt: r.startedAt, memoryRef: r.memoryRef ?? null, revisionRefs: r.revisionRefs ?? {}, callIds: r.callIds ?? [], changes: Array.isArray(r.changes) ? r.changes.length : null })), revisions: revisions.map(r => ({ ref: r.ref, kind: r.kind, changedBindings: r.changedBindings ?? null, parentRef: r.parentRef ?? null })) };
console.log(JSON.stringify(out));
await rt.dispose();
'''
    # The experiment root is the directory holding `.rsi-runtime/` (…/<expId>).
    work_root = str(exp_dir.parents[2]) if len(exp_dir.parents) > 2 else str(pathlib.Path(args.arsi_work_dir))
    for cand in [pathlib.Path(args.arsi_work_dir) / args.experiment_id,
                 pathlib.Path(args.arsi_work_dir),
                 pathlib.Path(args.arsi_work_dir).parent]:
        if cand and (cand / '.rsi-runtime').is_dir():
            work_root = str(cand)
            break
    p = subprocess.run(['/home/shenan/.nvm/versions/node/v24.22.1/bin/node', '--input-type=module', '-e', probe, work_root, 'arsi-' + args.experiment_id],
                       capture_output=True, text=True, timeout=120)
    facts = None
    if p.returncode == 0 and p.stdout.strip():
        try:
            facts = json.loads(p.stdout.strip().splitlines()[-1])
        except Exception:
            facts = None

    # ---------- 3. measurementRefs -> platform runs ----------
    run_checks = []
    all_refs = set()
    for snap in snapshots:
        for ref in snap.get('measurementRefs') or []:
            all_refs.add(ref)
    # Memory evidence path: memory evolution-runs callIds -> evaluator call outputRefs.measurementRef.
    memory_evidence = {'runs': [], 'measurementRefs': []}
    if facts:
        calls_by_id = {c['callId']: c for c in facts['calls']}
        for r in facts['runs']:
            if r['kind'] != 'memory':
                continue
            refs = []
            for cid in r.get('callIds') or []:
                c = calls_by_id.get(cid) or {}
                for v in (c.get('outputRefs') or {}).values():
                    if isinstance(v, str) and v.startswith('measurement-'):
                        refs.append(v)
            memory_evidence['runs'].append({'status': r['status'], 'callIds': r.get('callIds') or [], 'measurementRefs': refs})
            for ref in refs:
                all_refs.add(ref)
                memory_evidence['measurementRefs'].append(ref)
    result['memoryEvidence'] = memory_evidence
    check('memory-evidence-covers-train-measurements',
          any(len(r['measurementRefs']) > 0 for r in memory_evidence['runs']),
          memory_evidence['runs'])
    for ref in sorted(all_refs):
        mfile = exp_dir / 'measurements' / (ref + '.json')
        if not mfile.is_file():
            run_checks.append({'measurementRef': ref, 'error': 'measurement file missing'})
            continue
        m = json.loads(mfile.read_text(encoding='utf-8'))
        profile_ref = (m.get('profile') or {}).get('artifactRef', '')
        sha = profile_ref.split(':', 1)[1] if ':' in profile_ref else profile_ref
        art = exp_dir / 'artifacts' / (sha + '.json')
        platform_run_id = None
        run_purpose = None
        if art.is_file():
            a = json.loads(art.read_text(encoding='utf-8'))
            platform_run_id = a.get('platformRunId')
            run_purpose = a.get('runPurpose')
        run_checks.append({'measurementRef': ref, 'platformRunId': platform_run_id, 'profileRunPurpose': run_purpose})
    # Cross-check platform runs in MySQL.
    by_run = {}
    for rc in run_checks:
        rid = rc.get('platformRunId')
        if not rid:
            continue
        rows = mysql_rows(
            "SELECT run_purpose, COALESCE(rsi_experiment_id,''), status FROM benchmark_runs WHERE id='%s'" % rid.replace("'", "''"))
        rc['db'] = rows[0] if rows else None
        by_run[rid] = rows[0] if rows else None
    result['measurementRefChecks'] = run_checks
    check('measurementRefs-nonempty',
          len(run_checks) > 0 and all(rc.get('platformRunId') for rc in run_checks),
          {'refs': len(run_checks), 'withPlatformRun': sum(1 for rc in run_checks if rc.get('platformRunId'))})
    check('measurementRefs-100pct-RSI_TRAIN-this-experiment',
          len(run_checks) > 0 and all(rc.get('db') and rc['db'][0] == 'RSI_TRAIN' and rc['db'][1] == args.experiment_id for rc in run_checks),
          {'checked': len(run_checks),
           'nonTrain': [rc for rc in run_checks if not (rc.get('db') and rc['db'][0] == 'RSI_TRAIN' and rc['db'][1] == args.experiment_id)]})

    # ---------- 4. version attribution vs facts ----------
    result['facts'] = facts
    rounds_db = mysql_rows(
        "SELECT round_no, COALESCE(memory_version,''), COALESCE(reflection_version,''), COALESCE(summary,''), selector_reason_code "
        "FROM rsi_rounds WHERE experiment_id='%s' ORDER BY round_no" % args.experiment_id.replace("'", "''"))
    result['rounds'] = [{'roundNo': r[0], 'memoryVersion': r[1], 'reflectionVersion': r[2], 'summary': r[3], 'code': r[4]} for r in rounds_db]

    if facts:
        proposers = [c for c in facts['calls'] if c['bindingId'] == 'proposer']
        check('two-proposer-calls', len(proposers) >= 2, {'count': len(proposers)})
        # reflection version consistency: hash of revisionRef when present, else initial prompt hash.
        import hashlib
        prompt_file = pathlib.Path(work_root) / 'proposer.md'
        initial_hash = None
        if prompt_file.is_file():
            initial_hash = hashlib.sha256(prompt_file.read_bytes()).hexdigest()[:12]
        ok_refl = True
        refl_detail = []
        for i, r in enumerate(rounds_db):
            rv = r[2]
            rev_ref = proposers[i]['revisionRef'] if i < len(proposers) else None
            expected = ('ref-' + hashlib.sha256(rev_ref.encode()).hexdigest()[:12]) if rev_ref else ('ref-' + initial_hash if initial_hash else None)
            refl_detail.append({'round': r[0], 'db': rv, 'revisionRef': rev_ref, 'expected': expected})
            if rv != expected:
                ok_refl = False
        check('reflection_version-matches-propose-revisionRef', ok_refl, refl_detail)

        # memory version: second round must reflect the snapshot produced after R1 Memory.
        mem_runs = [r for r in facts['runs'] if r['kind'] == 'memory']
        check('memory-runs-terminal', any(r['status'] in ('updated', 'activated', 'no-change') for r in mem_runs),
              [{'status': r['status'], 'changes': r['changes']} for r in mem_runs])
        check('reflection-runs-terminal', any(r['status'] in ('updated', 'activated', 'no-change') for r in facts['runs'] if r['kind'] == 'reflection'),
              [{'status': r['status']} for r in facts['runs'] if r['kind'] == 'reflection'])
        mem_versions = [r[1] for r in rounds_db]
        check('memory-version-changes-after-R1-update', len(mem_versions) >= 2 and mem_versions[1] != mem_versions[0] and mem_versions[1] != 'mem-initial',
              {'memoryVersions': mem_versions})
        # Proposer agent calls should show memory delivery with injected findings on R2.
        agent_calls = [c for c in facts['calls'] if c['bindingId'] == 'agent']
        injected = [c for c in agent_calls if c.get('memory') and c['memory'].get('injected', 0) > 0]
        check('memory-delivered-to-proposer', len(injected) > 0,
              [{'parent': c.get('parentCallId'), 'memory': c.get('memory')} for c in agent_calls if c.get('memory')][:6])
    else:
        check('facts-readable', False, {'stderr': p.stderr[-400:]})

    result['passed'] = all(c['ok'] for c in result['checks'])
    out = args.output or str(pathlib.Path('/tmp') / f'r06-canary-audit-{args.experiment_id}.json')
    pathlib.Path(out).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print('AUDIT_OVERALL_PASSED=', result['passed'], '->', out)
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
