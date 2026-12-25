package org.paperagent.platform.web;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.CanonicalJson;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

@SpringBootTest(classes = BenchmarkPlatformApplication.class,
        properties = {"paper-agent.worker.token=test-worker-token-1", "paper-agent.rsi.token-secret="})
@ActiveProfiles("test")
class RsiTokenDisabledTest {
    private static final KeyPair KEY = genKey();
    private static final Path CORPUS = corpusDir();
    private static final String REV = "rev009disabled";

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    MockMvc mvc;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.signing.public-keys.release-key-2026", () -> Base64.getEncoder().encodeToString(KEY.getPublic().getEncoded()));
        registry.add("paper-agent.corpus.store-dir", CORPUS::toString);
    }

    @BeforeEach
    void setup() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
        jdbc.update("DELETE FROM benchmark_results");
        jdbc.update("DELETE FROM benchmark_runs");
        jdbc.update("DELETE FROM rsi_rounds");
        jdbc.update("DELETE FROM rsi_experiments");
    }

    @Test
    void secretUnsetReturns503OnInternalEndpointsAndTokenMinting() throws Exception {
        mvc.perform(get("/internal/v1/rsi/queue").header("Authorization", "Bearer rsitok.a.b"))
                .andExpect(r -> assertThat(r.getResponse().getStatus()).isEqualTo(503))
                .andExpect(r -> assertThat(r.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("RSI_TOKEN_AUTH_DISABLED"));

        String relId = createRelease();
        String md = createModel();
        String s1 = suite("RSI_TRAIN", "DTR", 2), s2 = suite("RSI_VAL", "DVA", 4), s3 = suite("RSI_TEST", "DTE", 4);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseReleaseId", relId);
        body.put("targetModelDeploymentId", md);
        body.put("trainSuiteId", s1);
        body.put("valSuiteId", s2);
        body.put("testSuiteId", s3);
        body.put("targetScope", Map.of("prompt", true, "skills", List.of("citation-check")));
        body.put("budget", Map.of("maxRounds", 2, "caseExecutionLimit", 100));
        String created = mvc.perform(post("/api/v1/admin/rsi-experiments")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body)))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String expId = mapper.readTree(created).path("id").asText();

        mvc.perform(post("/api/v1/admin/rsi-experiments/" + expId + "/tokens")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"role\":\"RSI_RUNNER\"}"))
                .andExpect(r -> assertThat(r.getResponse().getStatus()).isEqualTo(503))
                .andExpect(r -> assertThat(r.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("RSI_TOKEN_AUTH_DISABLED"));
    }

    private String adminPost(String path, Object body, int expect) throws Exception {
        var r = mvc.perform(post(path).header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body))).andReturn().getResponse();
        assertThat(r.getStatus()).isEqualTo(expect);
        return r.getContentAsString(StandardCharsets.UTF_8);
    }

    private String createRelease() throws Exception {
        String rid = "rel-dis-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", rid);
        manifest.put("version", "1.0.0-" + UUID.randomUUID().toString().substring(0, 6));
        manifest.put("bundleDigest", "a".repeat(64));
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", List.of("QA", "CITATION_CHECK", "TASK"));
        manifest.put("contractVersion", "1.0");
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        Signature sig = Signature.getInstance("SHA384withECDSAinP1363Format");
        sig.initSign(KEY.getPrivate());
        sig.update(canonical.getBytes(StandardCharsets.UTF_8));
        String signature = Base64.getUrlEncoder().withoutPadding().encodeToString(sig.sign());
        adminPost("/api/v1/admin/agents/paper-agent/releases", Map.of("manifest", manifest, "signature", signature), 201);
        return rid;
    }

    private String createModel() throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("modelMode", "LOCAL_ENDPOINT");
        body.put("provider", "local-openai");
        body.put("modelId", "frozen-model");
        body.put("displayName", "本地模型");
        body.put("revisionLabel", "stub-v1");
        body.put("enabled", true);
        body.put("parameters", Map.of("temperature", 0));
        body.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        String res = adminPost("/api/v1/admin/model-deployments", body, 201);
        return mapper.readTree(res).path("id").asText(mapper.readTree(res).path("modelDeploymentId").asText());
    }

    private String suite(String purpose, String prefix, int n) throws Exception {
        List<String> ids = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            String c = adminPost("/api/v1/admin/benchmark-cases", Map.of("caseKey", prefix + "-k-" + UUID.randomUUID().toString().substring(0, 8), "title", "t" + i, "kind", "QA", "corpusRevisionId", REV, "input", "q" + i, "expectation", Map.of("requiredKeywords", List.of("答案")), "rubric", "r"), 201);
            String id = mapper.readTree(c).path("benchmarkCaseId").asText();
            adminPost("/api/v1/admin/benchmark-cases/" + id + "/submit", Map.of(), 200);
            mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/v1/admin/benchmark-cases/" + id + "/review").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN").contentType(MediaType.APPLICATION_JSON).content("{\"decision\":\"APPROVED\"}"))
                    .andExpect(r -> assertThat(r.getResponse().getStatus()).isEqualTo(200));
            ids.add(id);
        }
        String draft = mapper.readTree(adminPost("/api/v1/admin/benchmark-suites", Map.of("name", prefix + UUID.randomUUID().toString().substring(0, 5)), 201)).path("benchmarkSuiteId").asText();
        String pub = adminPost("/api/v1/admin/benchmark-suites/" + draft + "/versions", Map.of("purpose", purpose, "corpusRevisionId", REV, "caseIds", ids, "compatibleAgents", List.of("paper-agent")), 201);
        return mapper.readTree(pub).path("benchmarkSuiteId").asText();
    }

    private static KeyPair genKey() {
        try { KeyPairGenerator g = KeyPairGenerator.getInstance("EC"); g.initialize(new ECGenParameterSpec("secp384r1")); return g.generateKeyPair(); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    private static Path corpusDir() {
        try {
            Path d = Files.createTempDirectory("pa-rsi-dis-corpus");
            Path w = d.resolve(REV).resolve("wiki");
            Files.createDirectories(w);
            Files.writeString(w.resolve("index.md"), "# corpus");
            return d.toAbsolutePath().normalize();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
}
