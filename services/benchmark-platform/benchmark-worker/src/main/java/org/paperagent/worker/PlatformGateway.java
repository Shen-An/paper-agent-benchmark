package org.paperagent.worker;

import java.util.List;
import java.util.Map;

/** Narrow gateway abstraction so worker orchestration is unit-testable without real HTTP. */
public interface PlatformGateway {
    WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds);

    /** R04: purpose-scoped claim; legacy test gateways default to their 3-arg implementation. */
    default WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds, List<String> claimPurposes) {
        return claim(workerId, maxRuns, leaseSeconds);
    }

    WorkerApiClient.HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds);
    WorkerApiClient.ResultSubmitResponse submitResults(String runId, String workerId, long epoch, List<Map<String, Object>> results);
    WorkerApiClient.CompleteResponse complete(String runId, String workerId, long epoch, String outcome, String reason);

    final class Http implements PlatformGateway {
        private final WorkerApiClient client;
        public Http(WorkerApiClient client) { this.client = client; }
        @Override public WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds) {
            return client.claim(workerId, maxRuns, leaseSeconds);
        }
        @Override public WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds, List<String> claimPurposes) {
            return client.claim(workerId, maxRuns, leaseSeconds, claimPurposes);
        }
        @Override public WorkerApiClient.HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds) {
            return client.heartbeat(runId, workerId, epoch, leaseSeconds);
        }
        @Override public WorkerApiClient.ResultSubmitResponse submitResults(String runId, String workerId, long epoch, List<Map<String, Object>> results) {
            return client.submitResults(runId, workerId, epoch, results);
        }
        @Override public WorkerApiClient.CompleteResponse complete(String runId, String workerId, long epoch, String outcome, String reason) {
            return client.complete(runId, workerId, epoch, outcome, reason);
        }
    }
}
