package org.paperagent.platform.web;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.BenchmarkRunService;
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
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(classes = BenchmarkPlatformApplication.class,
        properties = {"paper-agent.worker.token=test-worker-token-1"})
@ActiveProfiles("test")
class BenchmarkRunApiTest {
    private static final KeyPair TEST_KEY = generateKey();
    private static final Path CORPUS_STORE = createCorpusStore();
    private static final String REV = "rev008test";
    private static final String WORKER_TOKEN = "test-worker-token-1";

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(TEST_KEY.getPublic().getEncoded()));
        registry.add("paper-agent.corpus.store-dir", CORPUS_STORE::toString);
    }

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    @Autowired BenchmarkRunService runService;
    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
        jdbc.update("DELETE FROM benchmark_results");
        jdbc.update("DELETE FROM benchmark_runs");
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
            Path dir = Files.createTempDirectory(Path.of(System.getProperty("user.home"), ".cache"), "pa-008-corpus-");
            Path wiki = dir.resolve(REV).resolve("wiki");
            Files.createDirectories(wiki);
            Files.writeString(wiki.resolve("index.md"), "# Frozen test corpus\nTransferAttack wiki index.\n", StandardCharsets.UTF_8);
            return dir.toAbsolutePath().normalize();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    private String adminPost(String path, Object body, int expect) throws Exception {
        return mvc.perform(post(path).header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body)))
                .andExpect(status().is(expect)).andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private String releaseId() throws Exception {
        String rid = "rel-008-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", rid);
        manifest.put("version", "1.0.0-" + UUID.randomUUID().toString().substring(0, 8));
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

    private String modelId(String mode, boolean enabled) throws Exception {
        String id = "md-008-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", id);
        body.put("modelMode", mode);
        body.put("provider", "local-openai");
        body.put("modelId", "frozen-model");
        body.put("displayName", "本地测试模型");
        body.put("revisionLabel", "stub-v1");
        body.put("enabled", enabled);
        body.put("parameters", Map.of("temperature", 0));
        body.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        adminPost("/api/v1/admin/model-deployments", body, 201);
        return id;
    }

    private String publishSuite(String purpose, String corpusRev, int count) throws Exception {
        List<String> caseIds = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            String caseKey = "C-8" + UUID.randomUUID().toString().replace("-", "").substring(0, 6);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("caseKey", caseKey);
            body.put("title", "测试用例 " + i);
            body.put("kind", "QA");
            body.put("corpusRevisionId", corpusRev);
            body.put("input", "请回答关于 TransferAttack 的问题 " + i);
            body.put("expectation", Map.of("requiredKeywords", List.of("答案")));
            body.put("rubric", "包含正确答案");
            String created = adminPost("/api/v1/admin/benchmark-cases", body, 201);
            String id = mapper.readTree(created).path("benchmarkCaseId").asText();
            adminPost("/api/v1/admin/benchmark-cases/" + id + "/submit", Map.of(), 200);
            mvc.perform(put("/api/v1/admin/benchmark-cases/" + id + "/review")
                            .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                            .contentType(MediaType.APPLICATION_JSON).content("{\"decision\":\"APPROVED\"}"))
                    .andExpect(status().isOk());
            caseIds.add(id);
        }
        String draft = adminPost("/api/v1/admin/benchmark-suites", Map.of("name", "回归集" + UUID.randomUUID().toString().substring(0, 6)), 201);
        String draftId = mapper.readTree(draft).path("benchmarkSuiteId").asText();
        Map<String, Object> ver = new LinkedHashMap<>();
        ver.put("purpose", purpose);
        ver.put("corpusRevisionId", corpusRev);
        ver.put("caseIds", caseIds);
        ver.put("compatibleAgents", List.of("paper-agent"));
        String pub = adminPost("/api/v1/admin/benchmark-suites/" + draftId + "/versions", ver, 201);
        return mapper.readTree(pub).path("benchmarkSuiteId").asText();
    }

    private String createRun(String releaseId, String modelId, String suiteId, String idemKey, int expectStatus) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("agentReleaseId", releaseId);
        body.put("modelDeploymentId", modelId);
        body.put("benchmarkSuiteId", suiteId);
        if (idemKey != null) body.put("idempotencyKey", idemKey);
        String res = adminPost("/api/v1/admin/benchmark-runs", body, expectStatus);
        if (expectStatus != 202 && expectStatus != 200) return res;
        return mapper.readTree(res).path("runId").asText();
    }

    private String postWorker(String path, Object body, String bearer, int expectStatus) throws Exception {
        var req = post(path).contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body));
        if (bearer != null) req = req.header("Authorization", "Bearer " + bearer);
        return mvc.perform(req).andExpect(status().is(expectStatus)).andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private void claim(String workerId, long expectEpoch, int expectCount) throws Exception {
        String res = postWorker("/internal/v1/executor/runs/claim", Map.of("workerId", workerId, "leaseSeconds", 60), WORKER_TOKEN, 200);
        JsonNode arr = mapper.readTree(res).path("items");
        assertThat(arr.size()).isEqualTo(expectCount);
        if (expectCount > 0) assertThat(arr.get(0).path("epoch").asLong()).isEqualTo(expectEpoch);
    }

    private void expireLease(String runId) {
        jdbc.update("UPDATE benchmark_runs SET lease_expires_at = ? WHERE id = ?",
                Timestamp.from(Instant.now().minusSeconds(30)), runId);
    }

    @Test
    void uc01CreateIdempotencyAdmissionAndNoWorkerAutonomy() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 3);
        String runId = createRun(rel, md, suite, "idem-k-001", 202);

        MvcResult detail = mvc.perform(get("/api/v1/admin/benchmark-runs/" + runId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("QUEUED"))
                .andExpect(jsonPath("$.totalCount").value(3))
                .andExpect(jsonPath("$.decidableCount").value(0))
                .andExpect(jsonPath("$.outcomeCounts.NOT_RUN").value(3))
                .andExpect(jsonPath("$.caseResults.length()").value(3))
                .andExpect(jsonPath("$.comparisonScopeKey").isNotEmpty())
                .andReturn();
        assertThat(detail.getResponse().getContentAsString()).contains("\"passRate\":null");
        Integer rows = jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_results WHERE run_id = ? AND verdict='NOT_RUN'", Integer.class, runId);
        assertThat(rows).isEqualTo(3);

        String again = createRun(rel, md, suite, "idem-k-001", 200);
        assertThat(again).isEqualTo(runId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs", Integer.class)).isEqualTo(1);

        String md2 = modelId("LOCAL_ENDPOINT", true);
        mvc.perform(post("/api/v1/admin/benchmark-runs")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(Map.of("agentReleaseId", rel, "modelDeploymentId", md2, "benchmarkSuiteId", suite, "idempotencyKey", "idem-k-001"))))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));

        String trainSuite = publishSuite("TRAIN", REV, 1);
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", trainSuite), "AGENT_SUITE_INCOMPATIBLE");
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", suite, "candidateVersion", "cand-1"), "AGENT_SUITE_INCOMPATIBLE");
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", suite, "rsiExperimentId", "rsi-1"), "AGENT_SUITE_INCOMPATIBLE");
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", suite, "corpusRevisionId", "wrong-rev"), "CORPUS_SOURCE_MISMATCH");
        String disabledModel = modelId("LOCAL_ENDPOINT", false);
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", disabledModel, "benchmarkSuiteId", suite), "MODEL_DEPLOYMENT_UNAVAILABLE");
        String byokModel = modelId("BYOK", true);
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", byokModel, "benchmarkSuiteId", suite), "MODEL_DEPLOYMENT_UNAVAILABLE");
        String missingCorpusSuite = publishSuite("REGRESSION", "revMissing008", 1);
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", missingCorpusSuite), "AGENT_SUITE_INCOMPATIBLE");
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", suite, "runtimeProfile", Map.of("cpus", 99)), "INVALID_RUNTIME_PROFILE");
        expectCreate422(Map.of("agentReleaseId", "no-such-release", "modelDeploymentId", md, "benchmarkSuiteId", suite), "AGENT_SUITE_INCOMPATIBLE");
        String draftContainer = adminPost("/api/v1/admin/benchmark-suites", Map.of("name", "草稿容器"), 201);
        String draftId = mapper.readTree(draftContainer).path("benchmarkSuiteId").asText();
        expectCreate422(Map.of("agentReleaseId", rel, "modelDeploymentId", md, "benchmarkSuiteId", draftId), "AGENT_SUITE_INCOMPATIBLE");

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs", Integer.class)).isEqualTo(1);
        mvc.perform(get("/api/v1/admin/benchmark-cases").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk());
    }

    private void expectCreate422(Map<String, Object> body, String code) throws Exception {
        String payload = mvc.perform(post("/api/v1/admin/benchmark-runs")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(body)))
                .andExpect(status().isUnprocessableEntity()).andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(mapper.readTree(payload).path("code").asText()).isEqualTo(code);
    }

    @Test
    void uc05LeaseEpochStaleWriteRejectionAndMaxAttempts() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 3);
        String runId = createRun(rel, md, suite, null, 202);

        claim("w1", 1L, 1);
        assertThat(jdbc.queryForObject("SELECT attempt FROM benchmark_runs WHERE id=?", Integer.class, runId)).isEqualTo(1);
        String secondClaim = postWorker("/internal/v1/executor/runs/claim", Map.of("workerId", "w2"), WORKER_TOKEN, 200);
        assertThat(secondClaim).doesNotContain(runId);

        postWorker("/internal/v1/executor/runs/" + runId + "/heartbeat", Map.of("workerId", "w1", "epoch", 1), WORKER_TOKEN, 200);
        String case0 = jdbc.queryForObject("SELECT case_id FROM benchmark_results WHERE run_id=? ORDER BY created_at ASC LIMIT 1", String.class, runId);
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("benchmarkCaseId", case0); item.put("verdict", "PASSED"); item.put("score", 1.0);
        item.put("durationMs", 120); item.put("reason", "规则通过");
        item.put("evidence", List.of(Map.of("evidenceId", "ev-1", "type", "ANSWER", "summary", "答案摘要")));
        Map<String, Object> submit = Map.of("workerId", "w1", "epoch", 1, "results", List.of(item));
        String okRes = postWorker("/internal/v1/executor/runs/" + runId + "/results", submit, WORKER_TOKEN, 200);
        assertThat(mapper.readTree(okRes).path("accepted").asInt()).isEqualTo(1);
        String dupRes = postWorker("/internal/v1/executor/runs/" + runId + "/results", submit, WORKER_TOKEN, 200);
        assertThat(mapper.readTree(dupRes).path("accepted").asInt()).isEqualTo(0);
        assertThat(mapper.readTree(dupRes).path("skipped").asInt()).isEqualTo(1);

        expireLease(runId);
        claim("w2", 2L, 1);
        assertThat(jdbc.queryForObject("SELECT attempt FROM benchmark_runs WHERE id=?", Integer.class, runId)).isEqualTo(2);

        String manifestBefore = jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId);
        postWorker("/internal/v1/executor/runs/" + runId + "/results",
                Map.of("workerId", "w1", "epoch", 1, "results", List.of(item)), WORKER_TOKEN, 409);
        postWorker("/internal/v1/executor/runs/" + runId + "/complete",
                Map.of("workerId", "w1", "epoch", 1, "outcome", "FINISHED"), WORKER_TOKEN, 409);
        assertThat(jdbc.queryForObject("SELECT epoch FROM benchmark_runs WHERE id=?", Long.class, runId)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT status FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo("RUNNING");
        assertThat(jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo(manifestBefore);

        // Exhaust maxAttempts=3: run isolated (finish run1 first via cancel) so claim only touches run2
        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runId + "/cancel")
                .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isOk());
        jdbc.update("UPDATE benchmark_runs SET status='CANCELLED' WHERE id=?", runId);

        String run2 = createRun(rel, md, suite, null, 202);
        for (int attempt = 1; attempt <= 3; attempt++) {
            claim("wx", attempt, 1);
            int att = jdbc.queryForObject("SELECT attempt FROM benchmark_runs WHERE id=?", Integer.class, run2);
            assertThat(att).isEqualTo(attempt);
            expireLease(run2);
        }
        postWorker("/internal/v1/executor/runs/claim", Map.of("workerId", "w3"), WORKER_TOKEN, 200);
        String r2Status = jdbc.queryForObject("SELECT status FROM benchmark_runs WHERE id=?", String.class, run2);
        assertThat(r2Status).isEqualTo("COMPLETED");
        String reasons = String.join(" ", jdbc.queryForList("SELECT reason FROM benchmark_results WHERE run_id=? AND verdict='INFRA_ERROR'", String.class, run2));
        assertThat(reasons).contains("WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS");
        MvcResult detail = mvc.perform(get("/api/v1/admin/benchmark-runs/" + run2)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(jsonPath("$.decidableCount").value(0)).andExpect(jsonPath("$.totalCount").value(3)).andReturn();
        assertThat(detail.getResponse().getContentAsString()).contains("\"passRate\":null");
    }

    @Test
    void uc06ReviewGuardConcurrencyAndImmutableManifest() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 3);
        String runId = createRun(rel, md, suite, null, 202);
        claim("w1", 1L, 1);
        List<String> caseIds = jdbc.queryForList("SELECT case_id FROM benchmark_results WHERE run_id=? ORDER BY id", String.class, runId);
        List<Map<String, Object>> res = new ArrayList<>();
        String[] verdicts = {"PASSED", "PENDING_REVIEW", "PENDING_REVIEW"};
        for (int i = 0; i < 3; i++) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("benchmarkCaseId", caseIds.get(i)); m.put("verdict", verdicts[i]); m.put("reason", "自动规则判定");
            res.add(m);
        }
        postWorker("/internal/v1/executor/runs/" + runId + "/results", Map.of("workerId", "w1", "epoch", 1, "results", res), WORKER_TOKEN, 200);
        postWorker("/internal/v1/executor/runs/" + runId + "/complete", Map.of("workerId", "w1", "epoch", 1, "outcome", "FINISHED"), WORKER_TOKEN, 200);
        assertThat(jdbc.queryForObject("SELECT status FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo("REVIEW_REQUIRED");
        String manifestHash = jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId);

        List<String> rids = jdbc.queryForList("SELECT id FROM benchmark_results WHERE run_id=? ORDER BY case_id", String.class, runId);
        Map<String, String> vById = new LinkedHashMap<>();
        for (String id : rids) vById.put(id, jdbc.queryForObject("SELECT verdict FROM benchmark_results WHERE id=?", String.class, id));
        String passedId = rids.stream().filter(id -> "PASSED".equals(vById.get(id))).findFirst().orElseThrow();
        List<String> pendIds = rids.stream().filter(id -> "PENDING_REVIEW".equals(vById.get(id))).toList();

        mvc.perform(put("/api/v1/admin/benchmark-runs/" + runId + "/results/" + passedId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"verdict\":\"FAILED\",\"reason\":\"改判\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("INVALID_REVIEW_STATE"));

        String targetId = pendIds.get(0);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        List<Integer> codes = java.util.Collections.synchronizedList(new ArrayList<>());
        Future<?> f1 = pool.submit(() -> {
            await(start);
            try {
                runService.review(runId, targetId, "PASSED", "并发A", "admin");
                codes.add(200);
            } catch (ApiException e) { codes.add(e.status()); }
        });
        Future<?> f2 = pool.submit(() -> {
            await(start);
            try {
                runService.review(runId, targetId, "FAILED", "并发B", "admin2");
                codes.add(200);
            } catch (ApiException e) { codes.add(e.status()); }
        });
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        pool.shutdownNow();
        assertThat(codes).containsExactlyInAnyOrder(200, 409);

        mvc.perform(put("/api/v1/admin/benchmark-runs/" + runId + "/results/" + targetId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"verdict\":\"FAILED\",\"reason\":\"再次\"}"))
                .andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT auto_verdict FROM benchmark_results WHERE id=?", String.class, targetId)).isEqualTo("PENDING_REVIEW");
        assertThat(jdbc.queryForObject("SELECT reason FROM benchmark_results WHERE id=?", String.class, targetId)).isEqualTo("自动规则判定");

        String lastPending = pendIds.get(1);
        mvc.perform(put("/api/v1/admin/benchmark-runs/" + runId + "/results/" + lastPending + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"verdict\":\"PASSED\",\"reason\":\"原文一致\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.result.verdict").value("PASSED"))
                .andExpect(jsonPath("$.result.autoVerdict").value("PENDING_REVIEW"))
                .andExpect(jsonPath("$.run.status").value("COMPLETED"));
        assertThat(jdbc.queryForObject("SELECT finished_at FROM benchmark_runs WHERE id=?", Timestamp.class, runId)).isNotNull();

        mvc.perform(put("/api/v1/admin/benchmark-runs/" + runId + "/results/" + lastPending + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"verdict\":\"FAILED\",\"reason\":\"x\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("INVALID_REVIEW_STATE"));
        assertThat(jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo(manifestHash);
    }

    private static void await(CountDownLatch latch) {
        try { latch.await(5, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    @Test
    void uc03CancelPartialMetricsRerunAndDependencies() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 4);
        String runId = createRun(rel, md, suite, null, 202);
        claim("w1", 1L, 1);
        List<String> caseIds = jdbc.queryForList("SELECT case_id FROM benchmark_results WHERE run_id=? ORDER BY id LIMIT 2", String.class, runId);
        List<Map<String, Object>> results = List.of(
                Map.of("benchmarkCaseId", caseIds.get(0), "verdict", "PASSED", "reason", "ok"),
                Map.of("benchmarkCaseId", caseIds.get(1), "verdict", "INFRA_ERROR", "reason", "sandbox OOM"));
        postWorker("/internal/v1/executor/runs/" + runId + "/results", Map.of("workerId", "w1", "epoch", 1, "results", results), WORKER_TOKEN, 200);

        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runId + "/cancel")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CANCELLING"));
        String compRes = postWorker("/internal/v1/executor/runs/" + runId + "/complete",
                Map.of("workerId", "w1", "epoch", 1, "outcome", "CANCELLED"), WORKER_TOKEN, 200);
        assertThat(mapper.readTree(compRes).path("outcomeCounts").path("NOT_RUN").asInt()).isEqualTo(2);
        assertThat(mapper.readTree(compRes).path("outcomeCounts").has("totalCount")).isFalse();

        mvc.perform(get("/api/v1/admin/benchmark-runs/" + runId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CANCELLED"))
                .andExpect(jsonPath("$.totalCount").value(4)).andExpect(jsonPath("$.executedCount").value(2))
                .andExpect(jsonPath("$.decidableCount").value(1)).andExpect(jsonPath("$.passRate").value(1.0))
                .andExpect(jsonPath("$.coverageRate").value(0.25)).andExpect(jsonPath("$.outcomeCounts.NOT_RUN").value(2));

        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runId + "/cancel")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CANCELLED"));

        String rerunBody = mvc.perform(post("/api/v1/admin/benchmark-runs/" + runId + "/rerun")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isAccepted()).andExpect(jsonPath("$.status").value("QUEUED"))
                .andExpect(jsonPath("$.rerunOfRunId").value(runId)).andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String newRunId = mapper.readTree(rerunBody).path("runId").asText();
        assertThat(newRunId).isNotEqualTo(runId);

        String mdExtra = modelId("LOCAL_ENDPOINT", true);
        String runDep = createRun(rel, mdExtra, suite, null, 202);
        jdbc.update("UPDATE model_deployments SET enabled = 0 WHERE id = ?", mdExtra);
        int beforeCount = jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs", Integer.class);
        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runDep + "/rerun")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("REPLAY_DEPENDENCY_UNAVAILABLE"))
                .andExpect(jsonPath("$.missingDependencies").isArray())
                .andExpect(jsonPath("$.missingDependencies.length()").value(org.hamcrest.Matchers.greaterThanOrEqualTo(1)));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs", Integer.class)).isEqualTo(beforeCount);
        jdbc.update("UPDATE model_deployments SET enabled = 1 WHERE id = ?", mdExtra);
    }

    @Test
    void listPaginationInvalidParamsAndUc07AuthIsolation() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 1);
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < 3; i++) ids.add(createRun(rel, md, suite, null, 202));

        String p1 = mvc.perform(get("/api/v1/admin/benchmark-runs?limit=2")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(2))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode p1Json = mapper.readTree(p1);
        String cursor = p1Json.path("nextCursor").asText();
        assertThat(cursor).isNotBlank();
        String p2 = mvc.perform(get("/api/v1/admin/benchmark-runs").param("limit", "2").param("cursor", cursor)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        Set<String> seen = new HashSet<>();
        p1Json.path("items").forEach(n -> seen.add(n.path("id").asText()));
        mapper.readTree(p2).path("items").forEach(n -> {
            assertThat(seen).doesNotContain(n.path("id").asText());
            seen.add(n.path("id").asText());
        });
        assertThat(seen).isEqualTo(ids);

        mvc.perform(get("/api/v1/admin/benchmark-runs?status=NOT_A_STATUS").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isUnprocessableEntity());
        mvc.perform(get("/api/v1/admin/benchmark-runs?limit=0").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isUnprocessableEntity());
        mvc.perform(get("/api/v1/admin/benchmark-runs").param("limit", "abc").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isUnprocessableEntity());
        mvc.perform(get("/api/v1/admin/benchmark-runs").param("cursor", "!!bad-cursor!!").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isUnprocessableEntity());

        mvc.perform(get("/api/v1/admin/benchmark-runs")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/v1/admin/benchmark-runs").header("X-Paper-Agent-User", "researcher-li").header("X-Paper-Agent-Role", "USER")).andExpect(status().isForbidden());
        mvc.perform(get("/api/v1/admin/benchmark-runs").header("Authorization", "Bearer " + WORKER_TOKEN)).andExpect(status().is4xxClientError());
        mvc.perform(post("/internal/v1/executor/runs/claim").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN").contentType(MediaType.APPLICATION_JSON).content("{\"workerId\":\"w1\"}")).andExpect(status().isUnauthorized());

        jdbc.update("UPDATE benchmark_runs SET status='CANCELLED' WHERE status='QUEUED'");
        String runId = createRun(rel, md, suite, null, 202);
        claim("w1", 1L, 1);
        postWorker("/internal/v1/executor/runs/" + runId + "/heartbeat", Map.of("workerId", "wrong-worker", "epoch", 1), WORKER_TOKEN, 403);
        assertThat(jdbc.queryForObject("SELECT lease_owner FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo("w1");
        mvc.perform(get("/api/v1/admin/benchmark-runs/run-does-not-exist").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isNotFound());
    }

    @Test
    void claimResponseCarriesModelSecretButStoredManifestAndAdminViewsDoNot() throws Exception {
        String rel = releaseId();
        String secret = "sk-worker-only-secret-9876";
        String mid = "md-008-key-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("id", mid);
        model.put("modelMode", "LOCAL_ENDPOINT");
        model.put("provider", "openai-compatible");
        model.put("modelId", "frozen-model");
        model.put("displayName", "带密钥模型");
        model.put("revisionLabel", "stub-v1");
        model.put("enabled", true);
        model.put("parameters", Map.of("temperature", 0));
        model.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:18099/v1", "apiKey", secret));
        adminPost("/api/v1/admin/model-deployments", model, 201);
        String suite = publishSuite("REGRESSION", REV, 1);
        String runId = createRun(rel, mid, suite, null, 202);

        String claimRes = postWorker("/internal/v1/executor/runs/claim",
                Map.of("workerId", "w-key", "leaseSeconds", 60), WORKER_TOKEN, 200);
        JsonNode claimed = mapper.readTree(claimRes).path("items");
        assertThat(claimed.size()).isEqualTo(1);
        assertThat(claimed.get(0).path("frozenManifest").path("model").path("endpointPolicy").path("apiKey").asText())
                .isEqualTo(secret);

        String detail = mvc.perform(get("/api/v1/admin/benchmark-runs/" + runId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(detail).doesNotContain(secret);
        assertThat(mapper.readTree(detail).path("frozenManifest").path("model").path("endpointPolicy").has("apiKey"))
                .isFalse();
        String stored = jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id = ?", String.class, runId);
        assertThat(stored).doesNotContain(secret);
    }

    @Test
    void evidenceEndpointOwnershipInlineReadbackAndKeyPrefixGuard() throws Exception {
        String rel = releaseId();
        String md = modelId("LOCAL_ENDPOINT", true);
        String suite = publishSuite("REGRESSION", REV, 1);
        String runA = createRun(rel, md, suite, null, 202);
        String runB = createRun(rel, md, suite, null, 202);
        String resultA = jdbc.queryForObject("SELECT id FROM benchmark_results WHERE run_id=? LIMIT 1", String.class, runA);
        jdbc.update("UPDATE benchmark_results SET evidence_json = ? WHERE id = ?",
                "[{\"evidenceId\":\"ev-inline-1\",\"type\":\"LOG\",\"summary\":\"内联测试证据\"}]", resultA);

        mvc.perform(get("/api/v1/admin/benchmark-runs/" + runA + "/results/" + resultA + "/evidence/ev-inline-1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.evidenceId").value("ev-inline-1"))
                .andExpect(jsonPath("$.summary").value("内联测试证据"));
        mvc.perform(get("/api/v1/admin/benchmark-runs/" + runB + "/results/" + resultA + "/evidence/ev-inline-1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/v1/admin/benchmark-runs/" + runA + "/results/" + resultA + "/evidence/ev-nonexistent")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());

        jdbc.update("UPDATE benchmark_results SET evidence_json = ? WHERE id = ?",
                "[{\"evidenceId\":\"ev-badkey\",\"type\":\"LOG\",\"objectKey\":\"evidence/runs/" + runB + "/stolen.md\"}]", resultA);
        mvc.perform(get("/api/v1/admin/benchmark-runs/" + runA + "/results/" + resultA + "/evidence/ev-badkey")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());
        // Cancel queued runs so no leftover state
        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runA + "/cancel").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isOk());
        mvc.perform(post("/api/v1/admin/benchmark-runs/" + runB + "/cancel").header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")).andExpect(status().isOk());
    }
}
