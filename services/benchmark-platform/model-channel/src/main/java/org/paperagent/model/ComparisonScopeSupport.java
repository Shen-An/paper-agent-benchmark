package org.paperagent.model;

import java.util.Map;
import tools.jackson.databind.ObjectMapper;

/** Stable comparisonScopeKey over the five canonical scope fields. */
public final class ComparisonScopeSupport {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ComparisonScopeSupport() {}

    public static ComparisonScope scope(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                        String runtimeProfileDigest, String evaluatorVersion) {
        return new ComparisonScope(agentKey, benchmarkSuiteId, modelDeploymentId,
                runtimeProfileDigest, evaluatorVersion);
    }

    public static String comparisonScopeKey(ComparisonScope scope) {
        if (scope == null) throw new IllegalArgumentException("ComparisonScope 不能为空");
        return CanonicalJson.sha256(CanonicalJson.canonicalize(MAPPER.valueToTree(scope.toMap())));
    }

    public static String comparisonScopeKey(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                            String runtimeProfileDigest, String evaluatorVersion) {
        return comparisonScopeKey(scope(agentKey, benchmarkSuiteId, modelDeploymentId,
                runtimeProfileDigest, evaluatorVersion));
    }

    public static String comparisonScopeKey(Map<String, ?> scopeMap) {
        if (scopeMap == null) throw new IllegalArgumentException("scopeMap 不能为空");
        Object evaluator = scopeMap.get("evaluatorVersion");
        if (evaluator == null) evaluator = scopeMap.get("evaluator_version");
        return comparisonScopeKey(
                string(scopeMap.get("agentKey"), "agentKey"),
                string(scopeMap.get("benchmarkSuiteId") != null
                        ? scopeMap.get("benchmarkSuiteId") : scopeMap.get("suite_id"), "benchmarkSuiteId"),
                string(scopeMap.get("modelDeploymentId"), "modelDeploymentId"),
                string(scopeMap.get("runtimeProfileDigest"), "runtimeProfileDigest"),
                string(evaluator, "evaluatorVersion"));
    }

    private static String string(Object value, String name) {
        return value == null ? null : value.toString();
    }
}
