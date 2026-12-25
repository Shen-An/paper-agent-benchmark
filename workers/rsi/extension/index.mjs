// Public entry point for the paper-agent RSI extension.
//
// Exports:
//   - paperBenchmarkDefinition(agentbenchContract?)  -> OperationDefinition for evaluator.paper-benchmark
//   - registerPaperEvaluators(runtime, { agentbenchContract }?) -> disposer[]
//   - token-store helpers for injecting the per-experiment RSI_RUNNER bearer token
//   - measurement/upstream helpers (useful for tests and integration code)

export {
  PAPER_BENCHMARK_EVALUATOR_ID,
  PAPER_BENCHMARK_CONFIG_SCHEMA,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_RUN_TIMEOUT_MS,
  DEFAULT_RUNNER_TOKEN_ENV,
  BRIDGE_FACT_KIND,
  bridgeFactId,
  matchRunPurpose,
  paperBenchmarkDefinition,
  registerPaperEvaluators,
} from './evaluator.mjs';

export {
  setExperimentRunnerToken,
  getExperimentRunnerToken,
  clearExperimentRunnerToken,
  clearExperimentRunnerTokens,
  setRunnerTokenProvider,
  getRunnerTokenProvider,
  resolveRunnerToken,
} from './token-store.mjs';

export {
  assembleMeasurement,
  assembleGuardRejectedMeasurement,
  VERDICT_TO_ITEM,
  VERDICT_ORDER,
  normalizeVerdict,
  paperItemDetailsSchema,
  paperConditionsSchema,
  paperProvenanceSchema,
  paperProfileSchema,
  PAPER_ITEM_DETAILS_SCHEMA_ID,
  PAPER_CONDITIONS_SCHEMA_ID,
  PAPER_PROVENANCE_SCHEMA_ID,
  PAPER_PROFILE_SCHEMA_ID,
} from './measurement.mjs';

export {
  createPlatformClient,
  PlatformHttpError,
  PlatformUnavailableError,
} from './platform-client.mjs';

export {
  agentbenchContract,
  parseFileTree,
  validateMeasurement,
  typedArtifact,
  digest,
} from './upstream.mjs';
