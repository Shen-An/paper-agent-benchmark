package org.paperagent.platform.domain;

import java.time.Instant;

/** Row mapping of benchmark_runs including the V003 coordination columns. */
public record RunRecord(
        String id,
        String agentKey,
        String agentReleaseId,
        String suiteId,
        String modelDeploymentId,
        String corpusRev,
        String runtimeProfileDigest,
        String evaluatorVersion,
        String status,
        String createdBy,
        String rerunOfRunId,
        String frozenManifestJson,
        long epoch,
        int attempt,
        String leaseOwner,
        Instant leaseExpiresAt,
        String idempotencyKey,
        String requestDigest,
        Instant createdAt,
        Instant startedAt,
        Instant finishedAt,
        Instant updatedAt
) {
}
