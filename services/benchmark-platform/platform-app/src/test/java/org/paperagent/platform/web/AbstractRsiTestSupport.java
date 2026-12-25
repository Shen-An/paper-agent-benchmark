package org.paperagent.platform.web;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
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
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

@SpringBootTest(classes = BenchmarkPlatformApplication.class,
        properties = {"paper-agent.worker.token=test-worker-token-1"})
@ActiveProfiles("test")
abstract class AbstractRsiTestSupport {
    protected static final KeyPair TEST_KEY = generateKey();
    protected static final Path CORPUS_STORE = createCorpusStore();
    protected static final String REV = "rev009test";
    protected static final String WORKER_TOKEN = "test-worker-token-1";

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    protected MockMvc mvc;

    @DynamicPropertySource
    static void rsiBaseProps(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(TEST_KEY.getPublic().getEncoded()));
        registry.add("paper-agent.corpus.store-dir", CORPUS_STORE::toString);
    }

    @BeforeEach
    void baseSetUp() throws Exception {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
        jdbc.update("DELETE FROM benchmark_results");
        jdbc.update("DELETE FROM benchmark_runs");
        jdbc.update("DELETE FROM rsi_rounds");
        jdbc.update("DELETE FROM rsi_experiments");
    }

    private static KeyPair generateKey() {
        try {
            KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
            g.initialize(new ECGenParameterSpec("secp384r1"));
            return g.generateKeyPair();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    private static Path createCorpusStore() {
        try {
            Path dir = Files.createTempDirectory(Path.of(System.getProperty("user.home"), ".cache"), "pa-009-corpus-");
            Path wiki = dir.resolve(REV).resolve("wiki");
            Files.createDirectories(wiki);
            Files.writeString(wiki.resolve("index.md"), "# RSI frozen test corpus\nTable 2 experiment conditions.\n", StandardCharsets.UTF_8);
            return dir.toAbsolutePath().normalize();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    protected String json(Object o) throws Exception { return mapper.writeValueAsString(o); }

    protected String bodyWithAuth(MockHttpServletRequestBuilder req, String content, int expect, Map<String, String> headers) throws Exception {
        req = req.contentType(MediaType.APPLICATION_JSON);
        if (content != null) req = req.content(content);
        if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) req = req.header(e.getKey(), e.getValue());
        MvcResult r = mvc.perform(req).andReturn();
        String body = r.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(r.getResponse().getStatus()).as("expected HTTP %d, got %d body=%s", expect, r.getResponse().getStatus(), body).isEqualTo(expect);
        return body;
    }

    protected static Map<String, String> adminHeaders() {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("X-Paper-Agent-User", "admin");
        h.put("X-Paper-Agent-Role", "ADMIN");
        return h;
    }

    protected static Map<String, String> bearer(String token) {
        Map<String, String> h = new LinkedHashMap<>();
        if (token != null) h.put("Authorization", "Bearer " + token);
        return h;
    }

    protected String adminPost(String path, Object body, int expect) throws Exception {
        return bodyWithAuth(post(path), body == null ? "{}" : json(body), expect, adminHeaders());
    }

    protected String adminGet(String path, int expect) throws Exception {
        return bodyWithAuth(get(path), null, expect, adminHeaders());
    }

    protected String workerPost(String path, Object body, String token, int expect) throws Exception {
        return bodyWithAuth(post(path), json(body), expect, bearer(token));
    }

    protected String rsiGet(String path, String token, int expect) throws Exception {
        return bodyWithAuth(get(path), null, expect, bearer(token));
    }

    protected String rsiPost(String path, Object body, String token, int expect) throws Exception {
        return bodyWithAuth(post(path), json(body), expect, bearer(token));
    }

    protected String releaseId() throws Exception {
        String rid = "rel-rsi-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", rid);
        manifest.put("version", "0.9.0-" + UUID.randomUUID().toString().substring(0, 6));
        manifest.put("bundleDigest", "a".repeat(64));
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", List.of("QA", "CITATION_CHECK", "TASK"));
        manifest.put("contractVersion", "1.0");
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        Signature sig = Signature.getInstance("SHA384withECDSAinP1363Format");
        sig.initSign(TEST_KEY.getPrivate());
        sig.update(canonical.getBytes(StandardCharsets.UTF_8));
        String signature = Base64.getUrlEncoder().withoutPadding().encodeToString(sig.sign());
        adminPost("/api/v1/admin/agents/paper-agent/releases", Map.of("manifest", manifest, "signature", signature), 201);
        return rid;
    }

    protected String modelId() throws Exception {
        String id = "md-rsi-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", id);
        body.put("modelMode", "LOCAL_ENDPOINT");
        body.put("provider", "local-openai");
        body.put("modelId", "frozen-model");
        body.put("displayName", "RSI 本地冻结模型");
        body.put("revisionLabel", "stub-v1");
        body.put("enabled", true);
        body.put("parameters", Map.of("temperature", 0));
        body.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        adminPost("/api/v1/admin/model-deployments", body, 201);
        return id;
    }

    protected record SuiteFixture(String suiteId, List<String> caseIds, List<String> caseKeys) {}

    protected SuiteFixture publishSuite(String purpose, String keyPrefix, List<String> explicitCaseKeys) throws Exception {
        List<String> caseIds = new ArrayList<>();
        List<String> keys = new ArrayList<>();
        for (int i = 0; i < explicitCaseKeys.size(); i++) {
            String caseKey = explicitCaseKeys.get(i);
            String uniqueKey = caseKey.contains("DUPLICATE_LITERAL") ? caseKey : caseKey;
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("caseKey", caseKey);
            body.put("title", "测试用例 " + caseKey);
            body.put("kind", "QA");
            body.put("corpusRevisionId", REV);
            body.put("input", "请核对实验组表号 " + i);
            body.put("expectation", Map.of("requiredKeywords", List.of("答案")));
            body.put("rubric", "包含正确答案");
            String created = adminPost("/api/v1/admin/benchmark-cases", body, 201);
            String id = mapper.readTree(created).path("benchmarkCaseId").asText();
            adminPost("/api/v1/admin/benchmark-cases/" + id + "/submit", Map.of(), 200);
            bodyWithAuth(put("/api/v1/admin/benchmark-cases/" + id + "/review"),
                    "{\"decision\":\"APPROVED\"}", 200, adminHeaders());
            caseIds.add(id);
            keys.add(caseKey);
        }
        String draft = adminPost("/api/v1/admin/benchmark-suites", Map.of("name", keyPrefix + "-suite-" + UUID.randomUUID().toString().substring(0, 6)), 201);
        String draftId = mapper.readTree(draft).path("benchmarkSuiteId").asText();
        Map<String, Object> ver = new LinkedHashMap<>();
        ver.put("purpose", purpose);
        ver.put("corpusRevisionId", REV);
        ver.put("caseIds", caseIds);
        ver.put("compatibleAgents", List.of("paper-agent"));
        String pub = adminPost("/api/v1/admin/benchmark-suites/" + draftId + "/versions", ver, 201);
        return new SuiteFixture(mapper.readTree(pub).path("benchmarkSuiteId").asText(), caseIds, keys);
    }

    protected List<String> keys(String prefix, int n) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(prefix + "-" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "-" + i);
        return out;
    }

    protected SuiteFixture defaultRsiSuite(String purpose, String prefix, int count) throws Exception {
        return publishSuite(purpose, prefix, keys(prefix, count));
    }

    protected record ExpContext(String id, String baseReleaseId, String modelId, SuiteFixture train, SuiteFixture val, SuiteFixture test) {}

    protected ExpContext newExperiment(String idemKey) throws Exception {
        String rel = releaseId();
        String md = modelId();
        SuiteFixture tr = defaultRsiSuite("RSI_TRAIN", "TR", 2);
        SuiteFixture va = defaultRsiSuite("RSI_VAL", "VA", 4);
        SuiteFixture te = defaultRsiSuite("RSI_TEST", "TE", 4);
        Map<String, Object> body = defaultExpBody(rel, md, tr.suiteId(), va.suiteId(), te.suiteId());
        if (idemKey != null) body.put("idempotencyKey", idemKey);
        String res = adminPost("/api/v1/admin/rsi-experiments", body, 202);
        return new ExpContext(mapper.readTree(res).path("id").asText(), rel, md, tr, va, te);
    }

    protected Map<String, Object> defaultExpBody(String rel, String md, String tr, String va, String te) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseReleaseId", rel);
        body.put("targetModelDeploymentId", md);
        body.put("trainSuiteId", tr);
        body.put("valSuiteId", va);
        body.put("testSuiteId", te);
        body.put("targetScope", Map.of("prompt", true, "skills", List.of("citation-check")));
        body.put("policyId", "policy.paper-wikiskill");
        Map<String, Object> budget = new LinkedHashMap<>();
        budget.put("maxRounds", 3);
        budget.put("caseExecutionLimit", 120);
        body.put("budget", budget);
        return body;
    }

    protected String mintToken(String expId, String role) throws Exception {
        String res = adminPost("/api/v1/admin/rsi-experiments/" + expId + "/tokens", Map.of("role", role, "ttlSeconds", 3600), 200);
        return mapper.readTree(res).path("token").asText();
    }

    protected JsonNode parse(String s) throws Exception { return mapper.readTree(s); }

    protected JsonNode parseJsonColumn(String s) throws Exception {
        JsonNode n = mapper.readTree(s);
        if (n != null && n.isTextual()) {
            String inner = n.asText().trim();
            if (inner.startsWith("{") || inner.startsWith("[")) return mapper.readTree(inner);
        }
        return n;
    }
}
