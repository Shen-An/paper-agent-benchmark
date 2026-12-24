package org.paperagent.model;

import java.util.LinkedHashMap;
import java.util.Map;
import tools.jackson.databind.ObjectMapper;

/** Deterministic configuration-snapshot fingerprint (data-model.md ModelSnapshot.modelFingerprint). */
public final class ModelFingerprint {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ModelFingerprint() {}

    public static String compute(String modelMode, String provider, String modelId,
                                 String revisionLabel, Object parameters, Object endpointPolicy) {
        String normalizedLabel = (revisionLabel == null || revisionLabel.isBlank())
                ? "UNPINNED" : revisionLabel.trim();
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("modelMode", modelMode);
        input.put("provider", provider);
        input.put("modelId", modelId);
        input.put("revisionLabel", normalizedLabel);
        input.put("parameters", parameters == null ? Map.of() : parameters);
        input.put("endpointPolicy", endpointPolicy == null ? Map.of() : endpointPolicy);
        return CanonicalJson.sha256(CanonicalJson.canonicalize(MAPPER.valueToTree(input)));
    }
}
