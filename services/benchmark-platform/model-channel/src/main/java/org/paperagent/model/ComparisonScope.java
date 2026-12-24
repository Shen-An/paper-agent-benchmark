package org.paperagent.model;

import java.util.LinkedHashMap;
import java.util.Map;

/** Five-dimension comparison scope (data-model.md ComparisonScope.*). */
public record ComparisonScope(
        String agentKey,
        String benchmarkSuiteId,
        String modelDeploymentId,
        String runtimeProfileDigest,
        String evaluatorVersion
) {
    public ComparisonScope {
        require(agentKey, "agentKey");
        require(benchmarkSuiteId, "benchmarkSuiteId");
        require(modelDeploymentId, "modelDeploymentId");
        require(runtimeProfileDigest, "runtimeProfileDigest");
        require(evaluatorVersion, "evaluatorVersion");
    }

    private static void require(String value, String name) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("ComparisonScope." + name + " 不能为空");
        }
    }

    public Map<String, Object> toMap() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("agentKey", agentKey);
        map.put("benchmarkSuiteId", benchmarkSuiteId);
        map.put("modelDeploymentId", modelDeploymentId);
        map.put("runtimeProfileDigest", runtimeProfileDigest);
        map.put("evaluatorVersion", evaluatorVersion);
        return map;
    }
}
