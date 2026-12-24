package org.paperagent.model;

import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Mutable grant state behind a channel token; only token hash/index is kept in memory. */
public final class ChannelGrant {
    private final String executionId;
    private final String runId;
    private final long epoch;
    private final ModelSnapshot modelSnapshot;
    private final Set<String> allowedHosts;
    private final Instant expiresAt;
    private final Duration upstreamTimeout;
    private final BooleanSupplier activeCheck;
    private final Consumer<ChannelUsage> usageListener;
    private final AtomicLong calls = new AtomicLong();
    private final AtomicLong upstreamFailureCount = new AtomicLong();
    private final AtomicLong promptTokens = new AtomicLong();
    private final AtomicLong completionTokens = new AtomicLong();
    private final AtomicLong totalTokens = new AtomicLong();
    private volatile String lastUpstreamErrorCode;
    private volatile boolean revoked;

    ChannelGrant(String executionId, String runId, long epoch, ModelSnapshot modelSnapshot,
                 Set<String> allowedHosts, Instant expiresAt, Duration upstreamTimeout,
                 BooleanSupplier activeCheck, Consumer<ChannelUsage> usageListener) {
        this.executionId = executionId;
        this.runId = runId;
        this.epoch = epoch;
        this.modelSnapshot = modelSnapshot;
        this.allowedHosts = Set.copyOf(allowedHosts);
        this.expiresAt = expiresAt;
        this.upstreamTimeout = upstreamTimeout;
        this.activeCheck = activeCheck;
        this.usageListener = usageListener;
    }

    public String executionId() { return executionId; }
    public String runId() { return runId; }
    public long epoch() { return epoch; }
    public ModelSnapshot modelSnapshot() { return modelSnapshot; }
    public Set<String> allowedHosts() { return allowedHosts; }
    public Instant expiresAt() { return expiresAt; }
    public Duration upstreamTimeout() { return upstreamTimeout; }
    public BooleanSupplier activeCheck() { return activeCheck; }

    public boolean isValidAt(Instant now) {
        return !revoked && now.isBefore(expiresAt);
    }

    public ChannelUsage usageSnapshot() {
        return new ChannelUsage(calls.get(), upstreamFailureCount.get(),
                promptTokens.get(), completionTokens.get(), totalTokens.get(), lastUpstreamErrorCode);
    }

    void recordSuccess(Usage usage) {
        calls.incrementAndGet();
        if (usage != null) {
            promptTokens.addAndGet(usage.promptTokens());
            completionTokens.addAndGet(usage.completionTokens());
            totalTokens.addAndGet(usage.totalTokens());
        }
        notifyUsage();
    }

    void recordUpstreamFailure(String code) {
        upstreamFailureCount.incrementAndGet();
        lastUpstreamErrorCode = code;
        notifyUsage();
    }

    void markRevoked() {
        revoked = true;
        notifyUsage();
    }

    private void notifyUsage() {
        if (usageListener != null) usageListener.accept(usageSnapshot());
    }
}
