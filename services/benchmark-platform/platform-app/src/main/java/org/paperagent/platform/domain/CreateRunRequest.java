package org.paperagent.platform.domain;

import java.util.Map;

/**
 * Create-run request DTO. All 11 fields are declared explicitly so Jackson does not silently
 * drop non-null candidateVersion / rsiExperimentId / agentKey (which must be rejected with 422).
 */
public record CreateRunRequest(
        String agentReleaseId,
        String modelDeploymentId,
        String benchmarkSuiteId,
        String corpusRevisionId,
        Map<String, Object> runtimeProfile,
        String evaluatorVersionId,
        String changeDimension,
        String idempotencyKey,
        String candidateVersion,
        String rsiExperimentId,
        String agentKey
) {
}
