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
 * Pure frozen-manifest builder.
 * build(...) keeps R16 / 008 schemaVersion 1 (REGRESSION) unchanged.
 * buildRsi(...) emits R04 / 009 schemaVersion 2 (RSI_TRAIN / RSI_VAL / RSI_TEST).
 */
public final class FrozenManifestBuilder {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SCORING_POLICY = "RULES_ONLY_DEC04";
    private static final Set<String> RSI_PURPOSES = Set.of("RSI_TRAIN", "RSI_VAL", "RSI_TEST");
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

    /** R04 / 009 RSI frozen manifest input (schemaVersion 2). */
    public record RsiInput(
            String runId,
            String actor,
            String experimentId,
            String policyId,
            String runPurpose,
            int roundNo,
            AgentRelease baseRelease,
            String agentReleaseId,
            String candidateVersion,
            String bundleDigest,
            ModelDeployment model,
            BenchmarkSuite suite,
            List<BenchmarkCase> orderedCases,
            Map<String, Object> normalizedRuntimeProfile,
            String runtimeProfileDigest,
            String evaluatorVersionId,
            Map<String, Object> comparisonScope,
            String comparisonScopeKey,
            String createdAtIso
    ) {}

    public static Map<String, Object> build(Input in) {
        if (in == null || in.runId() == null || in.runId().isBlank()) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "runId 必填");
        }
        if (!"REGRESSION".equals(in.runPurpose())) {
            throw new RequestValidationException(422, "AGENT_SUITE_INCOMPATIBLE", "普通运行仅接受 REGRESSION 用途");
        }
        validateCore(in.release(), in.model(), in.suite(), in.orderedCases());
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

        LinkedHashMap<String, Object> agent = new LinkedHashMap<>();
        agent.put("agentKey", release.agentKey());
        agent.put("agentReleaseId", release.releaseId());
        agent.put("version", release.version());
        agent.put("bundleDigest", release.bundleDigest());
        agent.put("evalImageDigest", release.evalImageDigest());
        agent.put("contractVersion", release.contractVersion());
        agent.put("manifestSha256", release.manifestSha256());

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
        manifest.put("model", buildModelMap(model));
        manifest.put("suite", buildSuiteMap(suite, in.orderedCases(), corpusRev, suite.purpose()));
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

    /** R04 / 009 schemaVersion 2 manifest for RSI_TRAIN / RSI_VAL / RSI_TEST runs. */
    public static Map<String, Object> buildRsi(RsiInput in) {
        return buildRsi(in, null);
    }

    public static Map<String, Object> buildRsi(RsiInput in, Map<String, Object> bundleArtifact) {
        if (in == null || in.runId() == null || in.runId().isBlank()) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "runId 必填");
        }
        if (in.runPurpose() == null || !RSI_PURPOSES.contains(in.runPurpose())) {
            throw new RequestValidationException(422, "INVALID_RUN_PURPOSE",
                    "RSI 冻结清单仅接受 RSI_TRAIN/RSI_VAL/RSI_TEST");
        }
        validateCore(in.baseRelease(), in.model(), in.suite(), in.orderedCases());
        if (in.experimentId() == null || in.experimentId().isBlank()) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "experimentId 必填");
        }
        if (in.suite().caseIds() != null) {
            List<String> expected = List.copyOf(in.suite().caseIds());
            List<String> actual = in.orderedCases().stream().map(BenchmarkCase::benchmarkCaseId).toList();
            if (!expected.equals(actual)) {
                throw new RequestValidationException(422, "SUITE_CASE_ORDER_MISMATCH",
                        "orderedCases 顺序与 suite.caseIds 不一致");
            }
        }
        boolean candidateBranch = in.candidateVersion() != null && !in.candidateVersion().isBlank();
        if (candidateBranch && in.agentReleaseId() != null && !in.agentReleaseId().isBlank()) {
            throw new RequestValidationException(422, "RSI_SUBJECT_MISMATCH",
                    "candidateVersion 与 agentReleaseId 只能二选一");
        }
        if (candidateBranch && (in.bundleDigest() == null || in.bundleDigest().isBlank())) {
            throw new RequestValidationException(422, "BUNDLE_DIGEST_MISMATCH", "候选分支 bundleDigest 必填");
        }
        AgentRelease base = in.baseRelease();
        String bundleDigest = in.bundleDigest() == null || in.bundleDigest().isBlank()
                ? base.bundleDigest() : in.bundleDigest();
        String version = candidateBranch ? in.candidateVersion() : base.version();

        LinkedHashMap<String, Object> agent = new LinkedHashMap<>();
        agent.put("agentKey", base.agentKey());
        agent.put("baseReleaseId", base.releaseId());
        agent.put("agentReleaseId", candidateBranch ? null : (in.agentReleaseId() == null ? base.releaseId() : in.agentReleaseId()));
        agent.put("candidateVersion", candidateBranch ? in.candidateVersion() : null);
        agent.put("version", version);
        agent.put("bundleDigest", bundleDigest);
        agent.put("evalImageDigest", base.evalImageDigest());
        agent.put("contractVersion", base.contractVersion());
        agent.put("manifestSha256", base.manifestSha256());
        agent.put("bundleArtifact", bundleArtifact);

        List<String> benchmarkCaseIds = in.orderedCases().stream().map(BenchmarkCase::benchmarkCaseId).toList();
        String corpusRev = in.suite().corpusRevisionId();

        LinkedHashMap<String, Object> authorizationScope = new LinkedHashMap<>();
        authorizationScope.put("purpose", in.runPurpose());
        authorizationScope.put("corpusRevs", corpusRev == null ? List.of() : List.of(corpusRev));
        authorizationScope.put("bundleDigests", bundleDigest == null ? List.of() : List.of(bundleDigest));
        authorizationScope.put("allowedCaseIds", benchmarkCaseIds);
        authorizationScope.put("network", "ISOLATED");

        LinkedHashMap<String, Object> rsi = new LinkedHashMap<>();
        rsi.put("experimentId", in.experimentId());
        rsi.put("roundNo", in.roundNo());
        rsi.put("runPurpose", in.runPurpose());
        rsi.put("policyId", in.policyId());

        LinkedHashMap<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("schemaVersion", 2);
        manifest.put("runId", in.runId());
        manifest.put("runPurpose", in.runPurpose());
        manifest.put("agent", agent);
        manifest.put("model", buildModelMap(in.model()));
        manifest.put("suite", buildSuiteMap(in.suite(), in.orderedCases(), corpusRev, in.runPurpose()));
        manifest.put("runtimeProfile", plainMap(in.normalizedRuntimeProfile()));
        manifest.put("runtimeProfileDigest", in.runtimeProfileDigest());
        manifest.put("evaluatorVersion", in.evaluatorVersionId());
        manifest.put("evaluatorVersionId", in.evaluatorVersionId());
        manifest.put("comparisonScope", plainMap(in.comparisonScope()));
        manifest.put("comparisonScopeKey", in.comparisonScopeKey());
        manifest.put("scoringPolicy", SCORING_POLICY);
        manifest.put("llmJudgeEnabled", false);
        manifest.put("rsi", rsi);
        manifest.put("authorizationScope", authorizationScope);
        manifest.put("createdBy", in.actor());
        manifest.put("createdAt", in.createdAtIso());
        return manifest;
    }

    private static void validateCore(AgentRelease release, ModelDeployment model, BenchmarkSuite suite,
                                     List<BenchmarkCase> orderedCases) {
        if (release == null || model == null || suite == null) {
            throw new RequestValidationException(422, "INVALID_BENCHMARK_RUN", "发布、模型快照与评测集必填");
        }
        if (orderedCases == null || orderedCases.isEmpty()) {
            throw new RequestValidationException(422, "EMPTY_SUITE", "冻结清单至少包含一个用例快照");
        }
    }

    private static LinkedHashMap<String, Object> buildModelMap(ModelDeployment model) {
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
        return modelMap;
    }

    private static LinkedHashMap<String, Object> buildSuiteMap(BenchmarkSuite suite, List<BenchmarkCase> orderedCases,
                                                              String corpusRev, String purpose) {
        List<String> benchmarkCaseIds = orderedCases.stream().map(BenchmarkCase::benchmarkCaseId).toList();
        List<Map<String, Object>> cases = new ArrayList<>();
        for (BenchmarkCase c : orderedCases) {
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
        LinkedHashMap<String, Object> suiteMap = new LinkedHashMap<>();
        suiteMap.put("benchmarkSuiteId", suite.benchmarkSuiteId());
        suiteMap.put("suiteKey", suite.suiteKey());
        suiteMap.put("versionNo", suite.versionNo());
        suiteMap.put("purpose", purpose);
        suiteMap.put("corpusRev", corpusRev);
        suiteMap.put("benchmarkCaseIds", benchmarkCaseIds);
        suiteMap.put("cases", cases);
        return suiteMap;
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
