package org.paperagent.platform.domain;

import java.time.Instant;

/** Row mapping of rsi_experiments including V004 policy/idempotency columns. */
public record RsiExperiment(
        String id,
        String agentKey,
        String baseReleaseId,
        Integer selectedRoundNo,
        String targetScope,
        String targetModelDeploymentId,
        String runtimeProfileDigest,
        String evaluatorVersion,
        String optimizerResource,
        String trainSuiteId,
        String valSuiteId,
        String testSuiteId,
        String budgetJson,
        String executionStatus,
        String adoptionStatus,
        String summary,
        String createdBy,
        String adoptedBy,
        Instant adoptedAt,
        String rolledBackBy,
        Instant rolledBackAt,
        Instant createdAt,
        Instant updatedAt,
        String policyId,
        String idempotencyKey,
        String requestDigest,
        Instant deletedAt
) {
}
