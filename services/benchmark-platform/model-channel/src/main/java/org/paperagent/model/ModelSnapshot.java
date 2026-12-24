package org.paperagent.model;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** Immutable model configuration snapshot (data-model.md ModelSnapshot.*). */
public record ModelSnapshot(
        String id,
        String displayName,
        String provider,
        String modelId,
        String modelMode,
        String revisionLabel,
        String revisionStatus,
        String modelFingerprint,
        Map<String, Object> parameters,
        Map<String, Object> endpointPolicy,
        boolean enabled
) {
    public ModelSnapshot {
        if (revisionLabel == null || revisionLabel.isBlank()) {
            revisionLabel = "UNPINNED";
        } else {
            revisionLabel = revisionLabel.trim();
        }
        parameters = parameters == null ? Map.of() : Map.copyOf(parameters);
        endpointPolicy = endpointPolicy == null ? Map.of() : Map.copyOf(endpointPolicy);
    }

    public String modelDeploymentId() {
        return id;
    }

    public String baseUrl() {
        Object value = endpointPolicy.get("baseUrl");
        return value == null ? null : value.toString();
    }

    public Map<String, Object> attribution() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("modelDeploymentId", id);
        out.put("modelMode", modelMode);
        out.put("modelProvider", provider);
        out.put("modelId", modelId);
        out.put("revisionLabel", revisionLabel);
        out.put("revisionStatus", revisionStatus);
        out.put("modelFingerprint", modelFingerprint);
        return Collections.unmodifiableMap(out);
    }
}
