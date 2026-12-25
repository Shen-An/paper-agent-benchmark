package org.paperagent.platform.integration;

import java.io.IOException;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.CanonicalJson;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

/** Real MySQL 8.4 verification for R04 / 009 V004 online migration, zero FKs and concurrent idempotency. */
@SpringBootTest(classes = BenchmarkPlatformApplication.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class RsiMySqlIntegrationTest {
    private static final String TEST_LABEL = "paper-agent.test=009-mysql-it";
    private static final String RSI_SECRET = "mysql-it-rsi-secret-009";
    private static final String REV = "revMysqlRsi009";
    private static final Path CORPUS_DIR = createCorpus();
    private static final KeyPair KEY = genKey();
    private static final boolean ENABLED = !"false".equalsIgnoreCase(
            System.getProperty("paperAgent.it.mysql", System.getenv().getOrDefault("PAPER_AGENT_IT_MYSQL", "true")));

    private static volatile String containerName;
    private static volatile int mysqlPort = -1;
    private static volatile String dbPassword;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        if (ENABLED) {
            ensureContainer();
            String url = "jdbc:mysql://127.0.0.1:" + mysqlPort
                    + "/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false";
            Flyway.configure().dataSource(url, "paper_agent", dbPassword).locations("classpath:db/schema")
                    .target("3").load().migrate();
            registry.add("spring.datasource.url", () -> url);
            registry.add("spring.datasource.username", () -> "paper_agent");
            registry.add("spring.datasource.password", () -> dbPassword);
            registry.add("spring.datasource.driver-class-name", () -> "com.mysql.cj.jdbc.Driver");
        } else {
            registry.add("spring.datasource.url", () -> "jdbc:h2:mem:paper_agent_009_it_skip;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE");
            registry.add("spring.datasource.driver-class-name", () -> "org.h2.Driver");
            registry.add("spring.datasource.username", () -> "sa");
            registry.add("spring.datasource.password", () -> "");
        }
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.flyway.locations", () -> "classpath:db/schema");
        registry.add("paper-agent.worker.token", () -> "mysql-it-worker-token-9");
        registry.add("paper-agent.rsi.token-secret", () -> RSI_SECRET);
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(KEY.getPublic().getEncoded()));
        registry.add("paper-agent.corpus.store-dir", CORPUS_DIR::toString);
        registry.add("paper-agent.security.dev-header-auth-enabled", () -> "true");
        registry.add("platform.storage.s3.enabled", () -> "false");
        registry.add("management.health.redis.enabled", () -> "false");
        registry.add("paper-agent.redis.probe-enabled", () -> "false");
    }

    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper mapper;
    @Value("${local.server.port}") int serverPort;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    @AfterAll
    static void stopContainer() {
        if (containerName != null) {
            try { run(List.of(docker(), "rm", "-f", containerName), 60); } catch (Exception ignored) { }
            containerName = null;
        }
    }

    private static Path createCorpus() {
        try {
            Path dir = Files.createTempDirectory(Path.of(System.getProperty("user.home"), ".cache"), "pa-009-mysql-corpus-");
            Path wiki = dir.resolve(REV).resolve("wiki");
            Files.createDirectories(wiki);
            Files.writeString(wiki.resolve("index.md"), "# MySQL RSI IT corpus\n", StandardCharsets.UTF_8);
            return dir.toAbsolutePath().normalize();
        } catch (IOException e) { throw new IllegalStateException(e); }
    }

    private static KeyPair genKey() {
        try { KeyPairGenerator g = KeyPairGenerator.getInstance("EC"); g.initialize(new ECGenParameterSpec("secp384r1")); return g.generateKeyPair(); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    private static String docker() {
        Path snap = Path.of("/snap/bin/docker");
        return Files.isExecutable(snap) ? snap.toString() : "docker";
    }

    private static String run(List<String> command, int timeoutSeconds) {
        try {
            Process p = new ProcessBuilder(command).redirectErrorStream(true).start();
            byte[] out = p.getInputStream().readAllBytes();
            if (!p.waitFor(timeoutSeconds, TimeUnit.SECONDS)) { p.destroyForcibly(); throw new IllegalStateException("timeout"); }
            String text = new String(out, StandardCharsets.UTF_8);
            if (p.exitValue() != 0) throw new IllegalStateException("command failed: " + text);
            return text;
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    private static synchronized void ensureContainer() {
        if (containerName != null) return;
        String name = "pa-009-mysql-it-" + UUID.randomUUID().toString().substring(0, 8);
        int port;
        try (ServerSocket s = new ServerSocket(0)) { port = s.getLocalPort(); } catch (IOException e) { throw new IllegalStateException(e); }
        String pw = "it-" + UUID.randomUUID().toString().substring(0, 12);
        run(List.of(docker(), "run", "-d", "--name", name, "--label", TEST_LABEL,
                "-e", "MYSQL_ROOT_PASSWORD=" + pw, "-e", "MYSQL_DATABASE=paper_agent",
                "-e", "MYSQL_USER=paper_agent", "-e", "MYSQL_PASSWORD=" + pw,
                "-p", "127.0.0.1:" + port + ":3306", "mysql:8.4",
                "--character-set-server=utf8mb4", "--default-time-zone=+00:00"), 120);
        long deadline = System.currentTimeMillis() + 120_000L;
        Exception last = null;
        while (System.currentTimeMillis() < deadline) {
            try (Connection c = DriverManager.getConnection(
                    "jdbc:mysql://127.0.0.1:" + port + "/paper_agent?allowPublicKeyRetrieval=true&useSSL=false&serverTimezone=UTC",
                    "paper_agent", pw); Statement st = c.createStatement()) {
                st.executeQuery("SELECT 1").close();
                containerName = name; mysqlPort = port; dbPassword = pw;
                return;
            } catch (Exception ex) {
                last = ex;
                try { Thread.sleep(1000); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
        }
        try { run(List.of(docker(), "rm", "-f", name), 30); } catch (Exception ignored) { }
        throw new IllegalStateException("MySQL 8.4 did not become ready", last);
    }

    private record Resp(int status, String body) {
        JsonNode json(ObjectMapper m) throws Exception { return m.readTree(body); }
    }

    private Resp call(String method, String path, Object body, String bearerOrNull) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder()
                .uri(URI.create("http://127.0.0.1:" + serverPort + path))
                .timeout(Duration.ofSeconds(30));
        if (bearerOrNull != null) b.header("Authorization", "Bearer " + bearerOrNull);
        else { b.header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"); }
        if (body != null) b.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body), StandardCharsets.UTF_8));
        else b.method(method, HttpRequest.BodyPublishers.noBody());
        HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        return new Resp(r.statusCode(), r.body());
    }

    @Test
    void mysql84OnlineMigrationZeroForeignKeysConcurrentIdempotencyAndSlotGuard() throws Exception {
        if (!ENABLED) return;

        Integer v4 = jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history WHERE version='004' AND success=1", Integer.class);
        assertThat(v4).isEqualTo(1);
        Integer tblCount = jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()", Integer.class);
        assertThat(tblCount).isEqualTo(13);
        Integer fkCount = jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE()", Integer.class);
        assertThat(fkCount).isZero();
        List<String> cols = jdbc.queryForList("SELECT column_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='rsi_experiments'", String.class);
        assertThat(cols).contains("policy_id", "idempotency_key", "request_digest");
        List<String> roundCols = jdbc.queryForList("SELECT column_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='rsi_rounds'", String.class);
        assertThat(roundCols).contains("bundle_digest", "memory_version", "reflection_version", "selector_reason_code");

        String relId = createRelease();
        String md = createModel();
        String tr = suite("RSI_TRAIN", "MT", 2), va = suite("RSI_VAL", "MV", 4), te = suite("RSI_TEST", "MS", 4);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("baseReleaseId", relId);
        body.put("targetModelDeploymentId", md);
        body.put("trainSuiteId", tr);
        body.put("valSuiteId", va);
        body.put("testSuiteId", te);
        body.put("targetScope", Map.of("prompt", true, "skills", List.of("citation-check")));
        body.put("budget", Map.of("maxRounds", 3, "caseExecutionLimit", 120));
        Resp created = call("POST", "/api/v1/admin/rsi-experiments", body, null);
        assertThat(created.status()).isEqualTo(202);
        String exp1 = created.json(mapper).path("id").asText();
        String runner = call("POST", "/api/v1/admin/rsi-experiments/" + exp1 + "/tokens", Map.of("role", "RSI_RUNNER"), null)
                .json(mapper).path("token").asText();

        assertThat(call("POST", "/internal/v1/rsi/experiments/" + exp1 + "/status", Map.of("targetStatus", "RUNNING"), runner).status()).isEqualTo(200);

        Map<String, Object> runBody = new LinkedHashMap<>();
        runBody.put("experimentId", exp1);
        runBody.put("benchmarkSuiteId", tr);
        runBody.put("rsiRoundNo", 1);
        runBody.put("agentReleaseId", relId);
        runBody.put("idempotencyKey", "mysql-conc-idem-001");

        ExecutorService pool = Executors.newFixedThreadPool(8);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<Resp>> futures = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            futures.add(pool.submit(() -> {
                start.await();
                return call("POST", "/internal/v1/rsi/runs", runBody, runner);
            }));
        }
        start.countDown();
        List<String> runIds = new ArrayList<>();
        for (Future<Resp> f : futures) {
            Resp r = f.get(60, TimeUnit.SECONDS);
            assertThat(r.status()).as("concurrent accept response: %s", r.body()).isIn(200, 202);
            JsonNode j = r.json(mapper);
            runIds.add(j.path("runId").asText(j.path("id").asText()));
        }
        pool.shutdownNow();
        assertThat(runIds).allSatisfy(id -> assertThat(id).isEqualTo(runIds.get(0)));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id=?", Integer.class, exp1)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_results WHERE run_id=?", Integer.class, runIds.get(0))).isEqualTo(2);

        String exp2 = createExperimentId(body);
        String exp3 = createExperimentId(body);
        String r2 = call("POST", "/api/v1/admin/rsi-experiments/" + exp2 + "/tokens", Map.of("role", "RSI_RUNNER"), null).json(mapper).path("token").asText();
        String r3 = call("POST", "/api/v1/admin/rsi-experiments/" + exp3 + "/tokens", Map.of("role", "RSI_RUNNER"), null).json(mapper).path("token").asText();
        ExecutorService p2 = Executors.newFixedThreadPool(2);
        CountDownLatch s2 = new CountDownLatch(1);
        Future<Resp> fa = p2.submit(() -> { s2.await(); return call("POST", "/internal/v1/rsi/experiments/" + exp2 + "/status", Map.of("targetStatus", "RUNNING"), r2); });
        Future<Resp> fb = p2.submit(() -> { s2.await(); return call("POST", "/internal/v1/rsi/experiments/" + exp3 + "/status", Map.of("targetStatus", "RUNNING"), r3); });
        s2.countDown();
        Resp ra = fa.get(30, TimeUnit.SECONDS), rb = fb.get(30, TimeUnit.SECONDS);
        p2.shutdownNow();
        assertThat(List.of(ra.status(), rb.status())).containsExactlyInAnyOrder(409, 409);

        Resp cancel = call("POST", "/api/v1/admin/rsi-experiments/" + exp1 + "/cancel", Map.of("reason", "IT cleanup"), null);
        assertThat(cancel.status()).isEqualTo(200);
        assertThat(cancel.json(mapper).path("executionStatus").asText()).isEqualTo("CANCELLED");
    }

    private String createExperimentId(Map<String, Object> body) throws Exception {
        Resp r = call("POST", "/api/v1/admin/rsi-experiments", body, null);
        assertThat(r.status()).isEqualTo(202);
        return r.json(mapper).path("id").asText();
    }

    private String createRelease() throws Exception {
        String rid = "rel-my-" + UUID.randomUUID().toString().substring(0, 8);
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
        Resp r = call("POST", "/api/v1/admin/agents/paper-agent/releases", Map.of("manifest", manifest, "signature", signature), null);
        assertThat(r.status()).isEqualTo(201);
        return rid;
    }

    private String createModel() throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("modelMode", "LOCAL_ENDPOINT");
        body.put("provider", "local-openai");
        body.put("modelId", "frozen-model");
        body.put("displayName", "MySQL IT 模型");
        body.put("revisionLabel", "stub-v1");
        body.put("enabled", true);
        body.put("parameters", Map.of("temperature", 0));
        body.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        Resp r = call("POST", "/api/v1/admin/model-deployments", body, null);
        assertThat(r.status()).isEqualTo(201);
        JsonNode j = r.json(mapper);
        return j.path("id").asText(j.path("modelDeploymentId").asText());
    }

    private String suite(String purpose, String prefix, int n) throws Exception {
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String c = call("POST", "/api/v1/admin/benchmark-cases", Map.of("caseKey", prefix + UUID.randomUUID().toString().replace("-", "").substring(0, 10), "title", "t" + i, "kind", "QA", "corpusRevisionId", REV, "input", "q" + i, "expectation", Map.of("requiredKeywords", List.of("答案")), "rubric", "r"), null).json(mapper).path("benchmarkCaseId").asText();
            call("POST", "/api/v1/admin/benchmark-cases/" + c + "/submit", Map.of(), null);
            HttpRequest req = HttpRequest.newBuilder().uri(URI.create("http://127.0.0.1:" + serverPort + "/api/v1/admin/benchmark-cases/" + c + "/review"))
                    .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN").header("Content-Type", "application/json")
                    .method("PUT", HttpRequest.BodyPublishers.ofString("{\"decision\":\"APPROVED\"}")).build();
            assertThat(http.send(req, HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(200);
            ids.add(c);
        }
        String draft = call("POST", "/api/v1/admin/benchmark-suites", Map.of("name", prefix + UUID.randomUUID().toString().substring(0, 5)), null).json(mapper).path("benchmarkSuiteId").asText();
        String pub = call("POST", "/api/v1/admin/benchmark-suites/" + draft + "/versions", Map.of("purpose", purpose, "corpusRevisionId", REV, "caseIds", ids, "compatibleAgents", List.of("paper-agent")), null).json(mapper).path("benchmarkSuiteId").asText();
        return pub;
    }
}
