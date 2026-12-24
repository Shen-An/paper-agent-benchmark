package org.paperagent.platform.service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.ModelDeployment;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class FrozenManifestBuilderTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SCHEMA_PATH = locateSchemaPath();

    private static String locateSchemaPath() {
        String rel = "specs/008-benchmark-run-execution/contracts/frozen-manifest.schema.json";
        java.nio.file.Path direct = java.nio.file.Path.of(rel);
        if (java.nio.file.Files.isRegularFile(direct)) return direct.toAbsolutePath().normalize().toString();
        java.nio.file.Path fromModule = java.nio.file.Path.of("..", "..", "..").resolve(rel);
        if (java.nio.file.Files.isRegularFile(fromModule)) return fromModule.toAbsolutePath().normalize().toString();
        return direct.toAbsolutePath().normalize().toString();
    }
    private static final String CORPUS = "706a2d470bbd97b020012b603d1b82994de0d2ca";

    private static BenchmarkCase caseAt(String id, String key, String kind, JsonNode expectation) {
        return new BenchmarkCase(id, key, "v1", "测试标题 " + key, kind, "APPROVED", CORPUS,
                MAPPER.createArrayNode().add("paper-1#table-2"), "请核对 " + key, expectation,
                "核对表 2 与实验条件", "admin", "admin", Instant.parse("2026-12-24T00:00:00Z"), null,
                Instant.parse("2026-12-24T00:00:00Z"), Instant.parse("2026-12-24T00:00:00Z"));
    }

    private static FrozenManifestBuilder.Input sampleInput(List<BenchmarkCase> cases, String endpointPolicyJson) {
        AgentRelease release = new AgentRelease(
                "paper-agent@0.4.2-e2e", "paper-agent", "0.4.2-e2e",
                "{\"agentKey\":\"paper-agent\"}", "a".repeat(64), "b".repeat(64), "c".repeat(64),
                "1.0", "[\"QA\",\"CITATION_CHECK\",\"TASK\"]", "sig", "release-key-2026",
                "admin", Instant.parse("2026-12-24T00:00:00Z"), null);
        ModelDeployment model = new ModelDeployment(
                "md-local-stub", "本地测试桩", "local-openai", "frozen-model", "LOCAL_ENDPOINT",
                "stub-v1", "PINNED", "d".repeat(64), "{\"temperature\":0}", endpointPolicyJson,
                true, Instant.parse("2026-12-24T00:00:00Z"), Instant.parse("2026-12-24T00:00:00Z"));
        BenchmarkSuite suite = new BenchmarkSuite(
                "SV-2026.12-24-v1", "SV-2026.12-24", 1, "引用核对回归集", null, "REGRESSION", CORPUS,
                "PUBLISHED", cases.stream().map(BenchmarkCase::benchmarkCaseId).toList(), List.copyOf(cases),
                List.of("paper-agent"), "admin", Instant.parse("2026-12-24T00:00:00Z"),
                Instant.parse("2026-12-24T00:00:00Z"), Instant.parse("2026-12-24T00:00:00Z"));
        Map<String, Object> runtime = new LinkedHashMap<>();
        runtime.put("dshVersion", "0.2.2-rc.5");
        runtime.put("cpus", 4.0);
        runtime.put("memoryMb", 4096);
        Map<String, Object> wall = new LinkedHashMap<>();
        wall.put("default", 600);
        runtime.put("wallTimeoutSeconds", wall);
        runtime.put("toolPolicyVersion", "restricted-tools-v1");
        runtime.put("networkPolicy", "ISOLATED");
        runtime.put("sandboxMaxConcurrent", 2);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("agentKey", "paper-agent");
        scope.put("benchmarkSuiteId", suite.benchmarkSuiteId());
        scope.put("modelDeploymentId", model.id());
        scope.put("runtimeProfileDigest", "e".repeat(64));
        scope.put("evaluatorVersion", "rules-v1");
        return new FrozenManifestBuilder.Input(
                "RUN-8f3c2a91d4e5", "admin", "REGRESSION", release, model, suite, cases,
                runtime, "e".repeat(64), "rules-v1", scope, "f".repeat(64), null,
                "2026-12-24T02:10:00.123456Z");
    }

    @Test
    void builderOutputMatchesSchemaExactlyPreservesOrderAndNeverDoubleEncodesExpectation() throws Exception {
        ObjectNode exp1 = MAPPER.createObjectNode();
        exp1.put("minLength", 1);
        exp1.putArray("requiredKeywords").add("扰动预算").add("ResNet-50");
        exp1.putObject("nested").put("note", "中文嵌套对象");
        ArrayNode exp2 = MAPPER.createArrayNode().add("别名一").add("别名二");
        ObjectNode exp3 = MAPPER.createObjectNode();
        exp3.put("requiresHumanReview", true);
        List<BenchmarkCase> cases = List.of(
                caseAt("C-1003@v1", "C-1003", "TASK", exp3),
                caseAt("C-1001@v1", "C-1001", "QA", exp1),
                caseAt("C-1002@v1", "C-1002", "CITATION_CHECK", exp2));

        String endpointPolicy = """
                {"baseUrl":"http://model-stub:18099/v1","apiKey":"sk-secret-123",
                 "nested":{"accessToken":"tok","keep":"yes"},
                 "headers":[{"Authorization":"Bearer secret-header"},{"X-Trace":"ok"}]}
                """;
        Map<String, Object> manifest = FrozenManifestBuilder.build(sampleInput(cases, endpointPolicy));
        String json = FrozenManifestBuilder.toJson(manifest);
        JsonNode tree = MAPPER.readTree(json);

        // No secrets anywhere in serialized frozen manifest.
        assertThat(json).doesNotContain("sk-secret-123").doesNotContain("tok")
                .doesNotContain("secret-header");
        assertThat(tree.at("/model/endpointPolicy/baseUrl").asText()).isEqualTo("http://model-stub:18099/v1");
        assertThat(tree.at("/model/endpointPolicy/nested/keep").asText()).isEqualTo("yes");
        assertThat(tree.at("/model/endpointPolicy/nested").has("accessToken")).isFalse();
        assertThat(tree.at("/model/endpointPolicy/headers").get(1).get("X-Trace").asText()).isEqualTo("ok");

        // Exact ordered cases and expectations as native JSON objects/arrays (never quoted string).
        assertThat(tree.at("/suite/benchmarkCaseIds")).hasSize(3);
        assertThat(tree.at("/suite/benchmarkCaseIds").get(0).asText()).isEqualTo("C-1003@v1");
        assertThat(tree.at("/suite/benchmarkCaseIds").get(1).asText()).isEqualTo("C-1001@v1");
        assertThat(tree.at("/suite/benchmarkCaseIds").get(2).asText()).isEqualTo("C-1002@v1");
        assertThat(tree.at("/suite/cases").get(0).get("id").asText()).isEqualTo("C-1003@v1");
        assertThat(tree.at("/suite/cases").get(1).get("caseType").asText()).isEqualTo("QA");
        assertThat(tree.at("/suite/cases").get(1).get("prompt").asText()).isEqualTo("请核对 C-1001");
        assertThat(tree.at("/suite/cases").get(1).get("expectation").isObject()).isTrue();
        assertThat(tree.at("/suite/cases").get(1).get("expectation").isTextual()).isFalse();
        assertThat(tree.at("/suite/cases/1/expectation/nested/note").asText()).isEqualTo("中文嵌套对象");
        assertThat(tree.at("/suite/cases").get(2).get("expectation").isArray()).isTrue();
        assertThat(tree.at("/suite/cases").get(0).get("sourceRefs").isArray()).isTrue();
        assertThat(tree.at("/model/parameters/temperature").asDouble()).isEqualTo(0.0);

        assertThat(tree.get("scoringPolicy").asText()).isEqualTo("RULES_ONLY_DEC04");
        assertThat(tree.get("llmJudgeEnabled").booleanValue()).isFalse();
        assertThat(tree.get("evaluatorVersion").asText()).isEqualTo("rules-v1");
        assertThat(tree.get("evaluatorVersionId").asText()).isEqualTo("rules-v1");
        assertThat(tree.at("/authorizationScope/corpusRevs").get(0).asText()).isEqualTo(CORPUS);
        assertThat(tree.at("/authorizationScope/bundleDigests").get(0).asText()).hasSize(64);

        // Validate against the real frozen-manifest.schema.json required keys + additionalProperties=false.
        JsonNode schema = MAPPER.readTree(Files.readString(Path.of(SCHEMA_PATH)));
        List<String> required = new ArrayList<>();
        schema.get("required").forEach(n -> required.add(n.asText()));
        assertThat(manifest.keySet()).containsExactlyInAnyOrderElementsOf(required);
        assertThat(schema.get("additionalProperties").booleanValue()).isFalse();
        assertThat(tree.get("suite").propertyNames()).containsExactlyInAnyOrderElementsOf(
                toList(schema.at("/properties/suite/required")));
        assertThat(tree.get("agent").propertyNames()).containsExactlyInAnyOrderElementsOf(
                toList(schema.at("/properties/agent/required")));
        assertThat(tree.get("model").propertyNames()).containsExactlyInAnyOrderElementsOf(
                toList(schema.at("/properties/model/required")));
        for (JsonNode c : tree.at("/suite/cases")) {
            assertThat(c.propertyNames()).containsExactlyInAnyOrderElementsOf(
                    toList(schema.at("/properties/suite/properties/cases/items/required")));
        }
    }

    @Test
    void redactEndpointPolicyRecursivelyRemovesSensitiveKeys() {
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("baseUrl", "http://model-stub:18099/v1");
        raw.put("apiKey", "sk-1");
        raw.put("my_api_key_field", "sk-2");
        raw.put("password", "p");
        raw.put("nested", Map.of("accessToken", "tok", "keep", "yes"));
        raw.put("list", List.of(Map.of("client_secret", "s3"), "plain"));
        Map<String, Object> clean = FrozenManifestBuilder.redactEndpointPolicy(raw);
        assertThat(clean).containsEntry("baseUrl", "http://model-stub:18099/v1");
        assertThat(clean.toString()).doesNotContain("sk-1", "sk-2", "tok", "s3", "client_secret", "password");
        @SuppressWarnings("unchecked") Map<String, Object> nested = (Map<String, Object>) clean.get("nested");
        assertThat(nested).containsEntry("keep", "yes");
        assertThat((List<?>) clean.get("list")).hasSize(2);
    }

    @Test
    void invalidPurposeOrCaseOrderIsRejected() {
        List<BenchmarkCase> cases = List.of(caseAt("C-1001@v1", "C-1001", "QA", MAPPER.createObjectNode()));
        assertThatThrownBy(() -> FrozenManifestBuilder.build(
                new FrozenManifestBuilder.Input(
                        "RUN-1", "admin", "RSI_TRAIN",
                        sampleInput(cases, "{}").release(), sampleInput(cases, "{}").model(),
                        sampleInput(cases, "{}").suite(), cases, Map.of(), "d".repeat(64), "rules-v1",
                        Map.of(), "e".repeat(64), null, "2026-12-24T02:10:00Z")))
                .isInstanceOf(RequestValidationException.class)
                .satisfies(ex -> assertThat(((RequestValidationException) ex).code())
                        .isEqualTo("AGENT_SUITE_INCOMPATIBLE"));
    }

    private static List<String> toList(JsonNode array) {
        List<String> out = new ArrayList<>();
        array.forEach(n -> out.add(n.asText()));
        return out;
    }
}
