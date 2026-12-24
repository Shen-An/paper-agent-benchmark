package org.paperagent.platform.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.ModelDeployment;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Pure frozen-manifest builder for R16 / 008.
 * Output conforms strictly to contracts/frozen-manifest.schema.json (18 top-level keys, additionalProperties=false).
 * No Spring/JDBC dependencies; JsonNode values are converted to plain Java objects to prevent double encoding.
 */
public final class FrozenManifestBuilder {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SCORING_POLICY = "RULES_ONLY_DEC04";
    private static final Set<String> SENSITIVE_KEY_PARTS = Set.of(
            "apikey", "api_key", "secret", "token", "password", "authorization");

    private FrozenManifestBuilder() {}

    public record Input(
            String runId,
            String actor,
            String runPurpose,
            AgentRelease release,
            ModelDeployment model,
            BenchmarkSuite suite,
            List<BenchmarkCase> orderedCases,
            Map<String, Object> normalizedRuntimeProfile,
            String runtimeProfileDigest,
            String evaluatorVersionId,
            Map<String, Object> comparisonScope,
            String comparisonScopeKey,
            String requestedChangeDimension,
            String createdAtIso
    ) {}

    public static Map<String, Object> build(Input in) {
        if (in == null || in.runId() == null || in.runId().isBlank()) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "runId 必填");
        }
        if (!"REGRESSION".equals(in.runPurpose())) {
            throw new RequestValidationException(422, "AGENT_SUITE_INCOMPATIBLE", "普通运行仅接受 REGRESSION 用途");
        }
        if (in.release() == null || in.model() == null || in.suite() == null) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "发布、模型快照与评测集必填");
        }
        if (in.orderedCases() == null || in.orderedCases().isEmpty()) {
            throw new RequestValidationException(422, "EMPTY_SUITE", "冻结清单至少包含一个用例快照");
        }
        if (in.suite().caseIds() != null) {
            List<String> expected = List.copyOf(in.suite().caseIds());
            List<String> actual = in.orderedCases().stream().map(BenchmarkCase::benchmarkCaseId).toList();
            if (!expected.equals(actual)) {
                throw new RequestValidationException(422, "SUITE_CASE_ORDER_MISMATCH",
                        "orderedCases 顺序与 suite.caseIds 不一致");
            }
        }

        AgentRelease release = in.release();
        ModelDeployment model = in.model();
        BenchmarkSuite suite = in.suite();
        String corpusRev = suite.corpusRevisionId();
        List<String> benchmarkCaseIds = in.orderedCases().stream().map(BenchmarkCase::benchmarkCaseId).toList();
        List<Map<String, Object>> cases = new ArrayList<>();
        for (BenchmarkCase c : in.orderedCases()) {
            LinkedHashMap<String, Object> snapshot = new LinkedHashMap<>();
            snapshot.put("id", c.benchmarkCaseId());
            snapshot.put("caseKey", c.caseKey());
            snapshot.put("version", c.version());
            snapshot.put("title", c.title());
            snapshot.put("caseType", c.kind());
            snapshot.put("corpusRev", c.corpusRevisionId());
            snapshot.put("prompt", c.input());
            snapshot.put("expectation", toPlainValue(c.expectation()));
            snapshot.put("rubric", c.rubric());
            snapshot.put("sourceRefs", toPlainValue(c.sourceIds()));
            cases.add(snapshot);
        }

        LinkedHashMap<String, Object> agent = new LinkedHashMap<>();
        agent.put("agentKey", release.agentKey());
        agent.put("agentReleaseId", release.releaseId());
        agent.put("version", release.version());
        agent.put("bundleDigest", release.bundleDigest());
        agent.put("evalImageDigest", release.evalImageDigest());
        agent.put("contractVersion", release.contractVersion());
        agent.put("manifestSha256", release.manifestSha256());

        LinkedHashMap<String, Object> modelMap = new LinkedHashMap<>();
        modelMap.put("modelDeploymentId", model.id());
        modelMap.put("displayName", model.displayName());
        modelMap.put("provider", model.provider());
        modelMap.put("modelId", model.modelId());
        modelMap.put("modelMode", model.modelMode());
        modelMap.put("revisionLabel", model.revisionLabel());
        modelMap.put("revisionStatus", model.revisionStatus());
        modelMap.put("modelFingerprint", model.modelFingerprint());
        modelMap.put("parameters", parseObjectMap(model.parametersJson(), false));
        modelMap.put("endpointPolicy", redactEndpointPolicy(parseObjectMap(model.endpointPolicyJson(), false)));

        LinkedHashMap<String, Object> suiteMap = new LinkedHashMap<>();
        suiteMap.put("benchmarkSuiteId", suite.benchmarkSuiteId());
        suiteMap.put("suiteKey", suite.suiteKey());
        suiteMap.put("versionNo", suite.versionNo());
        suiteMap.put("purpose", suite.purpose());
        suiteMap.put("corpusRev", corpusRev);
        suiteMap.put("benchmarkCaseIds", benchmarkCaseIds);
        suiteMap.put("cases", cases);

        LinkedHashMap<String, Object> authorizationScope = new LinkedHashMap<>();
        authorizationScope.put("corpusRevs", corpusRev == null ? List.of() : List.of(corpusRev));
        authorizationScope.put("bundleDigests", release.bundleDigest() == null
                ? List.of() : List.of(release.bundleDigest()));
        authorizationScope.put("allowedCaseIds", benchmarkCaseIds);
        authorizationScope.put("purpose", in.runPurpose());
        authorizationScope.put("network", "ISOLATED");

        LinkedHashMap<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("schemaVersion", 1);
        manifest.put("runId", in.runId());
        manifest.put("runPurpose", in.runPurpose());
        manifest.put("agent", agent);
        manifest.put("model", modelMap);
        manifest.put("suite", suiteMap);
        manifest.put("runtimeProfile", plainMap(in.normalizedRuntimeProfile()));
        manifest.put("runtimeProfileDigest", in.runtimeProfileDigest());
        manifest.put("evaluatorVersion", in.evaluatorVersionId());
        manifest.put("evaluatorVersionId", in.evaluatorVersionId());
        manifest.put("comparisonScope", plainMap(in.comparisonScope()));
        manifest.put("comparisonScopeKey", in.comparisonScopeKey());
        manifest.put("requestedChangeDimension", in.requestedChangeDimension());
        manifest.put("scoringPolicy", SCORING_POLICY);
        manifest.put("llmJudgeEnabled", false);
        manifest.put("authorizationScope", authorizationScope);
        manifest.put("createdBy", in.actor());
        manifest.put("createdAt", in.createdAtIso());
        return manifest;
    }

    /** Recursively removes sensitive keys from endpointPolicy maps (including nested maps/lists). */
    public static Map<String, Object> redactEndpointPolicy(Map<String, Object> raw) {
        if (raw == null) return new LinkedHashMap<>();
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : raw.entrySet()) {
            String key = entry.getKey();
            if (key == null || isSensitive(key)) continue;
            out.put(key, redactValue(entry.getValue()));
        }
        return out;
    }

    private static Object redactValue(Object value) {
        if (value instanceof Map<?, ?> map) {
            LinkedHashMap<String, Object> nested = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                String key = entry.getKey() == null ? null : String.valueOf(entry.getKey());
                if (key == null || isSensitive(key)) continue;
                nested.put(key, redactValue(entry.getValue()));
            }
            return nested;
        }
        if (value instanceof List<?> list) {
            List<Object> nested = new ArrayList<>(list.size());
            for (Object item : list) nested.add(redactValue(item));
            return nested;
        }
        return value;
    }

    private static boolean isSensitive(String key) {
        String lower = key.toLowerCase(Locale.ROOT);
        for (String part : SENSITIVE_KEY_PARTS) {
            if (lower.contains(part)) return true;
        }
        return false;
    }

    private static Map<String, Object> parseObjectMap(String json, boolean redact) {
        if (json == null || json.isBlank()) return new LinkedHashMap<>();
        try {
            JsonNode node = MAPPER.readTree(json);
            if (node == null || !node.isObject()) return new LinkedHashMap<>();
            Map<String, Object> map = MAPPER.convertValue(node, LinkedHashMap.class);
            return redact ? redactEndpointPolicy(map) : map;
        } catch (RuntimeException ex) {
            return new LinkedHashMap<>();
        }
    }

    private static Object toPlainValue(JsonNode node) {
        if (node == null || node.isNull()) return null;
        return MAPPER.convertValue(node, Object.class);
    }

    private static Map<String, Object> plainMap(Map<String, Object> raw) {
        if (raw == null) return new LinkedHashMap<>();
        return MAPPER.convertValue(raw, LinkedHashMap.class);
    }

    public static String toJson(Map<String, Object> manifest) {
        try {
            return MAPPER.writeValueAsString(manifest);
        } catch (RuntimeException ex) {
            throw new IllegalStateException("frozen manifest serialization failed", ex);
        }
    }
}
