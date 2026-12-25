// `rsi.finalize` — close out an RSI experiment after independent testing.
//
// Extracts exact `RSI_TEST` platform run IDs from the H0/HT Measurement profile
// artifacts and calls `POST /internal/v1/rsi/experiments/{id}/finalize`.
// When `testCompleted` is false the platform reports `testDelta: null`; the
// plugin contract requires a number, so `0` is used as a placeholder and
// `testCompleted: false` marks the value as invalid.

import { finalizeContract } from '../lib/custom-contracts.mjs';
import { platformRequest, readProfilePlatformRunId } from './http.mjs';

export const finalizeDefinition = {
  id: 'rsi.finalize',
  description: 'Finalize RSI experiment with exact H0/HT platform test run IDs',
  contract: finalizeContract,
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
    },
  },
  async create(config) {
    const path = `/internal/v1/rsi/experiments/${encodeURIComponent(config.experimentId)}/finalize`;

    return {
      async execute(input, context) {
        context.signal?.throwIfAborted?.();

        const body = { stopReason: input.stopReason };
        if (typeof input.testH0MeasurementRef === 'string' && input.testH0MeasurementRef) {
          const h0 = await context.readMeasurement(input.testH0MeasurementRef);
          const testH0RunId = await readProfilePlatformRunId(context, h0);
          if (testH0RunId) body.testH0RunId = testH0RunId;
        }
        if (typeof input.testHtMeasurementRef === 'string' && input.testHtMeasurementRef) {
          const ht = await context.readMeasurement(input.testHtMeasurementRef);
          const testHtRunId = await readProfilePlatformRunId(context, ht);
          if (testHtRunId) body.testHtRunId = testHtRunId;
        }

        const resp = await platformRequest(config, {
          method: 'POST',
          path,
          body,
          signal: context.signal,
        });

        return {
          finalized: true,
          executionStatus: resp?.executionStatus,
          adoptionStatus: resp?.adoptionStatus,
          testDelta: resp?.testDelta === null || resp?.testDelta === undefined ? 0 : resp.testDelta,
          testCompleted: Boolean(resp?.testCompleted),
        };
      },
    };
  },
};
