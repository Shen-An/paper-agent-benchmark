package org.paperagent.platform.domain;

import java.util.List;

public record AgentSummary(
        String agentKey,
        String name,
        String description,
        boolean enabled,
        String disabledReason,
        String activeReleaseId,
        String activeRelease,
        List<ReleaseView> releases
) {
    public record ReleaseView(String releaseId, String version, String contractVersion, List<String> capabilities,
                              String bundleDigest, String evalImageDigest, boolean runnable) {
    }
}
