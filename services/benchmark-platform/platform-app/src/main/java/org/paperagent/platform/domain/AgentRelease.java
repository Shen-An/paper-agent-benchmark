package org.paperagent.platform.domain;

import java.time.Instant;

public record AgentRelease(
        String releaseId,
        String agentKey,
        String version,
        String manifestJson,
        String manifestSha256,
        String bundleDigest,
        String evalImageDigest,
        String contractVersion,
        String capabilitiesJson,
        String signature,
        String signingKeyId,
        String publishedBy,
        Instant publishedAt,
        String notes
) {
}
