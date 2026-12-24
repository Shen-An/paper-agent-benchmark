package org.paperagent.model;

/** Snapshot of channel usage for an execution/token (data-model.md ChannelUsage).
 *  {@code errorCount} counts upstream invocation failures ONLY (timeout, unreachable endpoint,
 *  non-2xx HTTP, invalid upstream response). Authentication 401 and model-lock tampering 422
 *  are NOT counted, so downstream 008 can use {@code errorCount > 0} to classify INFRA_ERROR. */
public record ChannelUsage(
        long calls,
        long errorCount,
        long promptTokens,
        long completionTokens,
        long totalTokens,
        String lastErrorCode
) {
    public static final ChannelUsage EMPTY = new ChannelUsage(0, 0, 0, 0, 0, null);
}
