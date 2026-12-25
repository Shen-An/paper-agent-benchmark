package org.paperagent.platform.domain;

import java.time.Instant;

/** Row mapping of rsi_rounds including V004 audit columns. */
public record RsiRound(
        String experimentId,
        int roundNo,
        String status,
        String parentVersion,
        String candidateVersion,
        String candidateDiff,
        String selectorReason,
        String summary,
        Instant createdAt,
        Instant updatedAt,
        Instant deletedAt,
        String bundleDigest,
        String memoryVersion,
        String reflectionVersion,
        String selectorReasonCode
) {
}
