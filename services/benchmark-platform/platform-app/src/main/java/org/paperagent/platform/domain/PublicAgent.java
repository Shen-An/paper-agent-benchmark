package org.paperagent.platform.domain;

import java.util.List;

public record PublicAgent(
        String agentKey,
        String name,
        String description,
        String activeReleaseId,
        String activeRelease,
        String contractVersion,
        List<String> capabilities
) {
}
