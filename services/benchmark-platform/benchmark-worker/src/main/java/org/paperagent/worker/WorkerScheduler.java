package org.paperagent.worker;

import java.time.Instant;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Function;
import org.paperagent.sandbox.SandboxExecutionRequest;
import org.paperagent.sandbox.SandboxExecutionResult;

/** Polls runs from platform via /internal/v1/executor, heartbeats leases and reaps orphans. */
public final class WorkerScheduler implements AutoCloseable {
    private static final System.Logger LOG = System.getLogger(WorkerScheduler.class.getName());

    private final WorkerConfig config;
    private final PlatformGateway gateway;
    private final Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor;
    private final Consumer<String> sandboxCanceller;
    private final org.paperagent.worker.judge.EvidenceUploader uploader;
    private final org.paperagent.model.ChannelTokenRegistry registry;
    private final Function<Set<String>, Integer> orphanCleaner;
    private final WorkerBundleStore sharedBundleStore;

    private final ConcurrentMap<String, ActiveRunLease> activeLeases = new ConcurrentHashMap<>();
    private final Set<String> trackedRunIds = ConcurrentHashMap.newKeySet();
    private final AtomicBoolean started = new AtomicBoolean();
    private ScheduledExecutorService scheduled;
    private ExecutorService runPool;

    public WorkerScheduler(WorkerConfig config, PlatformGateway gateway,
                           Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor,
                           Consumer<String> sandboxCanceller,
                           org.paperagent.worker.judge.EvidenceUploader uploader,
                           org.paperagent.model.ChannelTokenRegistry registry,
                           Function<Set<String>, Integer> orphanCleaner) {
        this.config = config;
        this.gateway = gateway;
        this.sandboxExecutor = sandboxExecutor;
        this.sandboxCanceller = sandboxCanceller;
        this.uploader = uploader;
        this.registry = registry;
        this.orphanCleaner = orphanCleaner;
        this.sharedBundleStore = new WorkerBundleStore(config.bundleStoreDir(), config.bundleStoreHostDir(),
                config.bundleCacheMax(), WorkerRunExecutor.defaultBundleDownloader(uploader));
    }

    public synchronized void start() {
        if (!started.compareAndSet(false, true)) return;
        scheduled = Executors.newScheduledThreadPool(2, r -> daemon(r, "pa-worker-timer"));
        runPool = Executors.newFixedThreadPool(Math.max(1, config.maxConcurrentSandboxes()), r -> daemon(r, "pa-worker-run"));
        scheduled.scheduleWithFixedDelay(this::pollSafely, 0, Math.max(200, config.pollIntervalMs()), TimeUnit.MILLISECONDS);
        scheduled.scheduleWithFixedDelay(this::heartbeatSafely, config.heartbeatSeconds(), config.heartbeatSeconds(), TimeUnit.SECONDS);
        scheduled.scheduleWithFixedDelay(this::sweepOrphansSafely, 15, 15, TimeUnit.SECONDS);
        scheduled.scheduleWithFixedDelay(this::cleanupTokensSafely, 60, 60, TimeUnit.SECONDS);
        // Initial orphan sweep for containers left by a previously SIGKILLed worker.
        scheduled.schedule(this::sweepOrphansSafely, 2, TimeUnit.SECONDS);
    }

    public int activeRunCount() { return activeLeases.size(); }

    void pollSafely() {
        try {
            int capacity = Math.max(1, config.maxConcurrentSandboxes());
            int room = capacity - activeLeases.size();
            if (room <= 0) return;
            WorkerApiClient.ClaimResponse resp = gateway.claim(config.workerId(), Math.min(20, room), config.leaseSeconds(), config.claimPurposes());
            if (resp == null || resp.items() == null) return;
            for (WorkerApiClient.ClaimedRun item : resp.items()) {
                if (item == null || item.runId() == null) continue;
                if (activeLeases.size() >= capacity) break;
                if (!trackedRunIds.add(item.runId())) continue;
                long expiresMs = WorkerRunExecutor.parseLeaseExpiresAt(item.leaseExpiresAt(),
                        System.currentTimeMillis(), config.leaseSeconds());
                ActiveRunLease lease = new ActiveRunLease(item.runId(), config.workerId(), item.epoch(), expiresMs);
                activeLeases.put(item.runId(), lease);
                runPool.submit(() -> {
                    try {
                        new WorkerRunExecutor(config, gateway, sandboxExecutor, sandboxCanceller, uploader, registry, sharedBundleStore)
                                .executeRun(lease, item);
                    } catch (Throwable t) {
                        LOG.log(System.Logger.Level.WARNING, "Unexpected run failure {0}: {1}", item.runId(), t.toString());
                    } finally {
                        activeLeases.remove(item.runId());
                        trackedRunIds.remove(item.runId());
                    }
                });
            }
        } catch (RuntimeException ex) {
            LOG.log(System.Logger.Level.WARNING, "claim poll failed: {0}", ex.getMessage());
        } catch (Throwable t) {
            LOG.log(System.Logger.Level.WARNING, "claim poll unexpected error: {0}", t.toString());
        }
    }

    void heartbeatSafely() {
        for (ActiveRunLease lease : activeLeases.values()) {
            if (lease.isLeaseLost() && lease.leaseLostFlag()) continue;
            try {
                WorkerApiClient.HeartbeatResponse hb = gateway.heartbeat(
                        lease.runId(), lease.workerId(), lease.epoch(), config.leaseSeconds());
                if (hb != null && hb.leaseExpiresAt() != null && !hb.leaseExpiresAt().isBlank()) {
                    try {
                        long expMs = Instant.parse(hb.leaseExpiresAt()).toEpochMilli();
                        lease.updateLease(lease.epoch(), expMs);
                    } catch (Exception ignored) { }
                }
                String st = hb == null ? null : hb.status();
                if ("CANCELLING".equals(st)) {
                    lease.markCancelling();
                    cancelSandboxes(lease);
                } else if ("COMPLETED".equals(st) || "CANCELLED".equals(st) || "FAILED".equals(st)) {
                    lease.markLeaseLost();
                    cancelSandboxes(lease);
                }
            } catch (StaleExecutionEpochException ex) {
                cancelAndStop(lease);
            } catch (WorkerApiException ex) {
                if (ex.status() == 403 || ex.status() == 409) cancelAndStop(lease);
                else LOG.log(System.Logger.Level.DEBUG, "heartbeat transient error: {0}", ex.getMessage());
            } catch (RuntimeException ex) {
                LOG.log(System.Logger.Level.DEBUG, "heartbeat error: {0}", ex.getMessage());
            }
        }
    }

    void sweepOrphansSafely() {
        try {
            Set<String> activeIds = ConcurrentHashMap.newKeySet();
            for (ActiveRunLease lease : activeLeases.values()) activeIds.addAll(lease.activeExecutionIdsSnapshot());
            orphanCleaner.apply(Set.copyOf(activeIds));
        } catch (RuntimeException ex) {
            LOG.log(System.Logger.Level.WARNING, "orphan sweep failed: {0}", ex.getMessage());
        }
    }

    private void cleanupTokensSafely() {
        try {
            if (registry != null) registry.cleanupExpired();
        } catch (RuntimeException ex) {
            LOG.log(System.Logger.Level.DEBUG, "token cleanup error: {0}", ex.getMessage());
        }
    }

    private void cancelAndStop(ActiveRunLease lease) {
        lease.markCancelling();
        lease.markLeaseLost();
        cancelSandboxes(lease);
    }

    private void cancelSandboxes(ActiveRunLease lease) {
        for (String executionId : lease.activeExecutionIdsSnapshot()) {
            try { sandboxCanceller.accept(executionId); } catch (RuntimeException ignored) { }
        }
    }

    @Override public synchronized void close() {
        if (!started.compareAndSet(true, false)) return;
        if (scheduled != null) scheduled.shutdownNow();
        for (ActiveRunLease lease : activeLeases.values()) cancelSandboxes(lease);
        if (runPool != null) {
            runPool.shutdownNow();
            try { runPool.awaitTermination(5, TimeUnit.SECONDS); } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
        }
    }

    private static Thread daemon(Runnable r, String name) {
        Thread t = new Thread(r, name + "-" + System.nanoTime());
        t.setDaemon(true);
        return t;
    }
}
