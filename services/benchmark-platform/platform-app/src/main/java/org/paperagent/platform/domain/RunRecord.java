package org.paperagent.platform.domain;

import java.time.Instant;

/** Row mapping of benchmark_runs including the V003 coordination columns and R04 RSI columns. */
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
        Instant updatedAt,
        String candidateVersion,
        String rsiExperimentId,
        Integer rsiRoundNo,
        String runPurpose
) {
    /** Backward-compatible constructor for REGRESSION runs (R16 / 008 call sites). */
    public RunRecord(String id, String agentKey, String agentReleaseId, String suiteId, String modelDeploymentId,
                     String corpusRev, String runtimeProfileDigest, String evaluatorVersion, String status,
                     String createdBy, String rerunOfRunId, String frozenManifestJson, long epoch, int attempt,
                     String leaseOwner, Instant leaseExpiresAt, String idempotencyKey, String requestDigest,
                     Instant createdAt, Instant startedAt, Instant finishedAt, Instant updatedAt) {
        this(id, agentKey, agentReleaseId, suiteId, modelDeploymentId, corpusRev, runtimeProfileDigest,
                evaluatorVersion, status, createdBy, rerunOfRunId, frozenManifestJson, epoch, attempt, leaseOwner,
                leaseExpiresAt, idempotencyKey, requestDigest, createdAt, startedAt, finishedAt, updatedAt,
                null, null, null, "REGRESSION");
    }
}
