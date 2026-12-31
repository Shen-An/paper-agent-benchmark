// R06 supervisor/child failure recovery via real platform internal endpoints.
import { sanitizeErrorText } from './rsitok.mjs';

const TERMINAL_RUN = new Set(['COMPLETED', 'REVIEW_REQUIRED', 'FAILED', 'CANCELLED']);
const TERMINAL_EXP = new Set(['COMPLETED', 'COMPLETED_INCOMPLETE_TEST', 'BUDGET_EXHAUSTED', 'CANCELLED', 'FAILED']);

function isBudgetError(err) {
  const code = String(err?.code || '');
  const text = String(err?.message || '');
  return /^(BUDGET_EXHAUSTED|ROUND_LIMIT_EXCEEDED|ExperimentBudgetExceeded)$/.test(code)
    || /\b(ExperimentBudgetExceeded|BUDGET_EXHAUSTED|BUDGET_HARD_CAP|ROUND_LIMIT_EXCEEDED)\b/.test(text);
}

async function waitRunTerminal(client, runId, signal, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await client.getRun(runId, signal);
    if (TERMINAL_RUN.has(r.status)) return r;
    await new Promise((res) => setTimeout(res, 2000));
  }
  return null;
}

/** Rescue independent test from RUNNING (hard budget cap) by idempotently running H0/HT and calling /finalize. */
export async function attemptRescueIndependentTest({ client, experimentId, stopReason = 'BUDGET_HARD_CAP', signal, pollTimeoutMs = 240000 }) {
  const exp = await client.getExperiment(experimentId, signal);
  if (!exp || exp.experimentId !== experimentId) throw new Error('RESCUE_EXPERIMENT_NOT_FOUND');
  const testSuiteId = exp.testSuiteId || exp.suites?.test?.benchmarkSuiteId;
  if (!testSuiteId) throw new Error('RESCUE_TEST_SUITE_MISSING');

  if (exp.executionStatus === 'RUNNING') {
    await client.transitionStatus(experimentId, {
      targetStatus: 'INDEPENDENT_TESTING',
      reason: stopReason,
    }, signal);
  }

  const h0Body = {
    experimentId, benchmarkSuiteId: testSuiteId, rsiRoundNo: 0,
    agentReleaseId: exp.baseReleaseId,
    idempotencyKey: 'rsi-rescue-test-h0-' + experimentId,
  };
  const h0Created = await client.submitRun(h0Body, signal);
  const h0RunId = h0Created.runId || h0Created.id;
  const h0Run = await waitRunTerminal(client, h0RunId, signal, pollTimeoutMs);

  let htBody = h0Body;
  const selectedRoundNo = exp.selectedRoundNo;
  if (selectedRoundNo != null && selectedRoundNo > 0) {
    const selectedRound = Array.isArray(exp.rounds)
      ? exp.rounds.find((r) => r && r.roundNo === selectedRoundNo && r.candidateVersion)
      : null;
    if (selectedRound && selectedRound.candidateVersion && selectedRound.bundleDigest) {
      htBody = {
        experimentId, benchmarkSuiteId: testSuiteId, rsiRoundNo: 0,
        candidateVersion: selectedRound.candidateVersion,
        bundleDigest: selectedRound.bundleDigest,
        idempotencyKey: 'rsi-rescue-test-ht-' + selectedRound.candidateVersion,
      };
    } else {
      const runsList = await client.listRuns(experimentId, signal);
      const valCandidate = (runsList.items || []).find((r) => r.runPurpose === 'RSI_VAL'
        && r.rsiRoundNo === selectedRoundNo && r.candidateVersion);
      if (valCandidate) {
        htBody = {
          experimentId, benchmarkSuiteId: testSuiteId, rsiRoundNo: 0,
          candidateVersion: valCandidate.candidateVersion,
          bundleDigest: valCandidate.bundleDigest,
          idempotencyKey: 'rsi-rescue-test-ht-' + valCandidate.candidateVersion,
        };
      }
    }
  }
  const htCreated = await client.submitRun(htBody, signal);
  const htRunId = htCreated.runId || htCreated.id;
  const htRun = await waitRunTerminal(client, htRunId, signal, pollTimeoutMs);

  const finalized = await client.finalize(experimentId, {
    stopReason, allowFromRunning: true,
    testH0RunId: h0RunId, testHtRunId: htRunId,
  }, signal);
  return { ok: true, h0RunId, htRunId, h0Status: h0Run?.status, htStatus: htRun?.status, finalized };
}

/** Classify child failure and converge platform experiment state honestly. */
export async function handleChildFailure({ client, experimentId, error, signal, allowRescue = true }) {
  const reason = sanitizeErrorText(String(error?.message || error || 'UNKNOWN'));
  let current;
  try {
    current = await client.getExperiment(experimentId, signal);
  } catch {
    return { ok: false, outcome: 'STATUS_UNAVAILABLE', error: reason };
  }
  const status = current?.executionStatus;
  if (status && (TERMINAL_EXP.has(status) || status === 'CANCELLING')) {
    return { ok: false, outcome: 'ALREADY_TERMINAL_OR_CANCELLING', status, error: reason };
  }
  if (status === 'INDEPENDENT_TESTING') {
    try {
      const fin = await client.finalize(experimentId, { stopReason: 'TEST_INTERRUPTED' }, signal);
      return { ok: true, outcome: 'FINALIZED_INCOMPLETE', finalized: fin, error: reason };
    } catch {
      try {
        await client.transitionStatus(experimentId, { targetStatus: 'COMPLETED_INCOMPLETE_TEST', reason: 'TEST_INTERRUPTED: ' + reason }, signal);
        return { ok: true, outcome: 'COMPLETED_INCOMPLETE_TEST', error: reason };
      } catch (e2) {
        return { ok: false, outcome: 'CONVERGENCE_FAILED', error: reason + ' | ' + sanitizeErrorText(String(e2?.message || e2)) };
      }
    }
  }
  if (status === 'RUNNING' && allowRescue) {
    try {
      const rescued = await attemptRescueIndependentTest({
        client, experimentId,
        stopReason: isBudgetError(error) ? 'BUDGET_HARD_CAP' : 'PROPOSER_ERROR_STOPPED',
        signal,
      });
      return { ok: true, outcome: 'RESCUED_INDEPENDENT_TEST', ...rescued, error: reason };
    } catch {
      // fall through to terminal failure
    }
  }
  try {
    await client.transitionStatus(experimentId, {
      targetStatus: isBudgetError(error) ? 'BUDGET_EXHAUSTED' : 'FAILED',
      reason: (isBudgetError(error) ? 'BUDGET_HARD_CAP: ' : 'FATAL: ') + reason,
    }, signal);
    return { ok: false, outcome: isBudgetError(error) ? 'BUDGET_EXHAUSTED' : 'FAILED', error: reason };
  } catch (e3) {
    return { ok: false, outcome: 'FAILURE_CONVERGENCE_FAILED', error: reason + ' | ' + sanitizeErrorText(String(e3?.message || e3)) };
  }
}
