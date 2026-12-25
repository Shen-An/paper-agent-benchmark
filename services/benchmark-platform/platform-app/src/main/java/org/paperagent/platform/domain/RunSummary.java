package org.paperagent.platform.domain;

import java.util.List;
import java.util.Map;

/** Response records for the internal executor API and run/review responses. */
public final class RunSummary {
    private RunSummary() {}

    public record ClaimRequest(String workerId, Integer maxRuns, Integer leaseSeconds, List<String> claimPurposes) {
        /** Backward-compatible constructor: omitted claimPurposes defaults to REGRESSION on the server. */
        public ClaimRequest(String workerId, Integer maxRuns, Integer leaseSeconds) {
            this(workerId, maxRuns, leaseSeconds, null);
        }
    }

    public record ClaimedRun(String runId, long epoch, int attempt, String leaseExpiresAt,
                             Object frozenManifest, List<String> pendingCaseIds) {}

    public record ClaimResponse(List<ClaimedRun> items) {}

    public record HeartbeatRequest(String workerId, Long epoch, Integer leaseSeconds) {}

    public record HeartbeatResponse(String runId, long epoch, String status, String leaseExpiresAt) {}

    public record EvidenceItem(String evidenceId, String type, String summary, String locator,
                               String objectKey, String sha256, Long sizeBytes, String contentType) {}

    public record WorkerCaseResult(String benchmarkCaseId, String verdict, Double score, Long durationMs,
                                   String reason, List<EvidenceItem> evidence) {}

    public record ResultsSubmission(String workerId, Long epoch, List<WorkerCaseResult> results) {}

    public record ResultsResponse(int accepted, int skipped, String runStatus) {}

    public record CompleteRequest(String workerId, Long epoch, String outcome, String reason) {}

    public record CompleteResponse(String runId, String status, Map<String, Object> outcomeCounts, String finishedAt) {}

    public record ReviewRequest(String verdict, String reason) {}

    public record MissingDependency(String type, String id, String reason) {}
}
