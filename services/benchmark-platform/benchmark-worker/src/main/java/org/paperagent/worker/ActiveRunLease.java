package org.paperagent.worker;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/** In-memory concurrency-safe lease and active-sandbox registry for one claimed run. */
public final class ActiveRunLease {
    private static final long LOCAL_LEASE_GRACE_MS = 2000L;

    private final String runId;
    private final String workerId;
    private volatile long epoch;
    private volatile long leaseExpiresAtEpochMs;
    private final AtomicBoolean cancelling = new AtomicBoolean(false);
    private final AtomicBoolean leaseLost = new AtomicBoolean(false);
    /** executionIds that are executing or about to start; registered BEFORE submitting to the sandbox pool. */
    private final Set<String> activeExecutionIds = ConcurrentHashMap.newKeySet();

    public ActiveRunLease(String runId, String workerId, long epoch, long leaseExpiresAtEpochMs) {
        if (runId == null || runId.isBlank()) throw new IllegalArgumentException("runId must not be blank");
        if (workerId == null || workerId.isBlank()) throw new IllegalArgumentException("workerId must not be blank");
        this.runId = runId;
        this.workerId = workerId;
        this.epoch = epoch;
        this.leaseExpiresAtEpochMs = leaseExpiresAtEpochMs;
    }

    public String runId() { return runId; }
    public String workerId() { return workerId; }
    public long epoch() { return epoch; }
    public long leaseExpiresAtEpochMs() { return leaseExpiresAtEpochMs; }
    public boolean isCancelling() { return cancelling.get(); }
    public boolean cancelling() { return cancelling.get(); }
    public boolean leaseLostFlag() { return leaseLost.get(); }

    public void updateLease(long newEpoch, long newLeaseExpiresAtEpochMs) {
        this.epoch = newEpoch;
        this.leaseExpiresAtEpochMs = newLeaseExpiresAtEpochMs;
    }

    public boolean canStartNewCase() {
        return !isLeaseLost() && !cancelling.get() && System.currentTimeMillis() < leaseExpiresAtEpochMs;
    }

    public void markCancelling() { cancelling.set(true); }

    public void markLeaseLost() { leaseLost.set(true); }

    /** Auto-marks leaseLost after expiry + 2s grace to prevent a stale local loop from continuing. */
    public boolean isLeaseLost() {
        if (leaseLost.get()) return true;
        if (System.currentTimeMillis() > leaseExpiresAtEpochMs + LOCAL_LEASE_GRACE_MS) {
            leaseLost.set(true);
            return true;
        }
        return false;
    }

    /** Must be called BEFORE submitting the sandbox execution to the worker pool. */
    public void registerExecution(String executionId) {
        if (executionId != null && !executionId.isBlank()) activeExecutionIds.add(executionId);
    }

    /** Must be called in a finally block after the sandbox execution finishes or is cancelled. */
    public void unregisterExecution(String executionId) {
        if (executionId != null) activeExecutionIds.remove(executionId);
    }

    public boolean isActiveExecution(String executionId) {
        return executionId != null && activeExecutionIds.contains(executionId);
    }

    public Set<String> activeExecutionIdsSnapshot() {
        return Set.copyOf(activeExecutionIds);
    }

    /** Safe executionId: "ex-" + 32 lowercase hex chars, never contains '@' or path separators. */
    public static String newExecutionId() {
        return newExecutionId("ex-");
    }

    /** Worker-scoped executionId: <prefix> + 32 lowercase hex chars (prefix e.g. "ex-" or "ex-rsi-"). */
    public static String newExecutionId(String prefix) {
        String safePrefix = prefix == null || prefix.isBlank() ? "ex-" : prefix;
        return safePrefix + UUID.randomUUID().toString().replace("-", "");
    }

    public String executionIdFor(String benchmarkCaseId) {
        return newExecutionId();
    }
}
