package org.paperagent.model;

import java.time.Duration;
import java.util.Set;
import java.util.function.BooleanSupplier;

/** Per-sandbox-execution channel grant specification (data-model.md ChannelGrantSpec.*). */
public record ChannelGrantSpec(
        String executionId,
        String runId,
        long epoch,
        ModelSnapshot modelSnapshot,
        Set<String> allowedHosts,
        Duration ttl,
        Duration upstreamTimeout,
        BooleanSupplier activeCheck
) {
    public ChannelGrantSpec {
        if (allowedHosts == null) allowedHosts = Set.of();
        else allowedHosts = Set.copyOf(allowedHosts);
    }

    public ChannelGrantSpec(String executionId, String runId, long epoch, ModelSnapshot modelSnapshot,
                            Set<String> allowedHosts, Duration ttl, Duration upstreamTimeout) {
        this(executionId, runId, epoch, modelSnapshot, allowedHosts, ttl, upstreamTimeout, null);
    }
}
