// `selector.paper-dec05` — DEC-05 four-guard selector operation.
//
// Reads both Measurements and their `profile` TypedArtifacts to obtain platform
// run IDs, fetches `/runs/{runId}/comparison` for each, and delegates the pure
// DEC-05 decision to `lib/dec05.mjs`. The `contract` is the upstream
// `metricSelectorContract` object itself so registry digests stay identical.

import { metricSelectorContract } from '../.upstream/arsi-source/dist/src/index.js';
import { evaluateDec05, toSelectorOutput } from '../lib/dec05.mjs';
import { platformRequest, readProfilePlatformRunId } from './http.mjs';

const FAILED_RUN_VIEW = Object.freeze({
  runId: '',
  status: 'FAILED',
  outcomeCounts: {},
  cases: [],
});

export const paperSelectorDefinition = {
  id: 'selector.paper-dec05',
  description: 'DEC-05 four-guard validation selector for paper-agent RSI',
  contract: metricSelectorContract,
  configSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['platformBaseUrl', 'experimentId'],
    properties: {
      platformBaseUrl: { type: 'string', minLength: 1 },
      experimentId: { type: 'string', minLength: 1 },
      runnerTokenEnv: {
        type: 'string',
        default: 'PAPER_AGENT_RSI_RUNNER_TOKEN',
      },
      regressionTolerance: {
        type: 'integer',
        minimum: 0,
        default: 0,
      },
      guardCaseIds: {
        type: 'array',
        items: { type: 'string' },
        default: [],
      },
    },
  },
  async create(config) {
    const regressionTolerance = config.regressionTolerance ?? 0;
    const guardCaseIds = config.guardCaseIds ?? [];

    return {
      async execute(input, context) {
        context.signal?.throwIfAborted?.();

        const parentMeasurement = await context.readMeasurement(input.incumbentMeasurementRef);
        const candidateMeasurement = await context.readMeasurement(input.candidateMeasurementRef);

        const parentRunId = await readProfilePlatformRunId(context, parentMeasurement);
        const candidateRunId = await readProfilePlatformRunId(context, candidateMeasurement);

        let parentRun = null;
        let candidateRun = null;
        if (parentRunId) {
          parentRun = await platformRequest(config, {
            method: 'GET',
            path: `/internal/v1/rsi/runs/${encodeURIComponent(parentRunId)}/comparison`,
            signal: context.signal,
          });
        }
        if (candidateRunId) {
          candidateRun = await platformRequest(config, {
            method: 'GET',
            path: `/internal/v1/rsi/runs/${encodeURIComponent(candidateRunId)}/comparison`,
            signal: context.signal,
          });
        }

        const parentCandidateRef = parentMeasurement?.candidateRef || '';
        const candidateCandidateRef = candidateMeasurement?.candidateRef || '';

        const decision = evaluateDec05({
          parentRun: parentRun ?? FAILED_RUN_VIEW,
          candidateRun: candidateRun ?? FAILED_RUN_VIEW,
          regressionTolerance,
          guardCaseIds,
          parentMeasurement,
          candidateMeasurement,
          valSuiteId: parentRun?.benchmarkSuiteId || null,
          incumbentMeasurementRef: input.incumbentMeasurementRef,
          candidateMeasurementRef: input.candidateMeasurementRef,
          parentCandidateRef,
          candidateCandidateRef,
        });

        const decisionRef = await context.artifacts.putJson(decision);
        return toSelectorOutput(decision, {
          decisionRef,
          incumbentMeasurementRef: input.incumbentMeasurementRef,
          candidateMeasurementRef: input.candidateMeasurementRef,
          parentCandidateRef,
          candidateCandidateRef,
        });
      },
    };
  },
};
