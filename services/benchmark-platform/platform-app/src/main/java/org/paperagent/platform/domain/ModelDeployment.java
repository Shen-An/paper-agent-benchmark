package org.paperagent.platform.domain;

import java.time.Instant;

public record ModelDeployment(
        String id,
        String displayName,
        String provider,
        String modelId,
        String modelMode,
        String revisionLabel,
        String revisionStatus,
        String modelFingerprint,
        String parametersJson,
        String endpointPolicyJson,
        boolean enabled,
        Instant createdAt,
        Instant updatedAt
) {
}
