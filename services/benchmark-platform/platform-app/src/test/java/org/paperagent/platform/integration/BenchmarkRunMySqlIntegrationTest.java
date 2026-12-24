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
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

/** Real MySQL 8.4 verification for R16 / 008 V003 migration, transactional claim lock and idempotency. */
@SpringBootTest(classes = BenchmarkPlatformApplication.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class BenchmarkRunMySqlIntegrationTest {
    private static final String TEST_LABEL = "paper-agent.test=008-mysql-it";
    private static final String WORKER_TOKEN = "mysql-it-worker-token-8";
    private static final Path CORPUS_DIR = createCorpus();
    private static final boolean ENABLED = !"false".equalsIgnoreCase(
            System.getProperty("paperAgent.it.mysql", System.getenv().getOrDefault("PAPER_AGENT_IT_MYSQL", "true")));

    private static volatile String containerName;
    private static volatile int mysqlPort = -1;
    private static volatile String dbPassword;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        if (ENABLED) {
            ensureContainer();
            registry.add("spring.datasource.url", () -> "jdbc:mysql://127.0.0.1:" + mysqlPort
                    + "/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false");
            registry.add("spring.datasource.username", () -> "paper_agent");
            registry.add("spring.datasource.password", () -> dbPassword);
            registry.add("spring.datasource.driver-class-name", () -> "com.mysql.cj.jdbc.Driver");
        } else {
            registry.add("spring.datasource.url", () -> "jdbc:h2:mem:paper_agent_008_it_skip;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE");
            registry.add("spring.datasource.driver-class-name", () -> "org.h2.Driver");
            registry.add("spring.datasource.username", () -> "sa");
            registry.add("spring.datasource.password", () -> "");
        }
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.flyway.locations", () -> "classpath:db/schema");
        registry.add("paper-agent.worker.token", () -> WORKER_TOKEN);
        registry.add("paper-agent.corpus.store-dir", CORPUS_DIR::toString);
        registry.add("paper-agent.security.dev-header-auth-enabled", () -> "true");
        registry.add("platform.storage.s3.enabled", () -> "false");
        registry.add("management.health.redis.enabled", () -> "false");
        registry.add("paper-agent.redis.probe-enabled", () -> "false");
    }

    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper mapper;
    @Value("${local.server.port}") int serverPort;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    @AfterAll
    static void stopContainer() {
        if (containerName != null) {
            try { run(List.of(docker(), "rm", "-f", containerName), 60); } catch (Exception ignored) { }
            containerName = null;
        }
    }

    private static Path createCorpus() {
        try {
            Path dir = Files.createTempDirectory(Path.of(System.getProperty("user.home"), ".cache"), "pa-008-mysql-corpus-");
            Path wiki = dir.resolve("revMysql8").resolve("wiki");
            Files.createDirectories(wiki);
            Files.writeString(wiki.resolve("index.md"), "# MySQL IT corpus\n", StandardCharsets.UTF_8);
            return dir.toAbsolutePath().normalize();
        } catch (IOException e) { throw new IllegalStateException(e); }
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
        String name = "pa-008-mysql-it-" + UUID.randomUUID().toString().substring(0, 8);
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
        JsonNode json(ObjectMapper m) { try { return m.readTree(body); } catch (Exception e) { return null; } }
    }

    private Resp api(String method, String path, Object body, boolean worker) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder()
                .uri(URI.create("http://127.0.0.1:" + serverPort + path))
                .timeout(Duration.ofSeconds(20));
        if (worker) b.header("Authorization", "Bearer " + WORKER_TOKEN);
        else { b.header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"); }
        if (body != null) b.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body), StandardCharsets.UTF_8));
        else b.method(method, HttpRequest.BodyPublishers.noBody());
        HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        return new Resp(r.statusCode(), r.body());
    }

    @Test
    void realMySqlV003SchemaConcurrentClaimAndIdempotency() throws Exception {
        if (!ENABLED) return;
        assertThat(jdbc.queryForObject("SELECT VERSION()", String.class)).startsWith("8.4");
        Integer tables = jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='paper_agent' AND table_name <> 'flyway_schema_history'", Integer.class);
        assertThat(tables).isEqualTo(12);
        Integer fks = jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema='paper_agent' AND constraint_type='FOREIGN KEY'", Integer.class);
        assertThat(fks).isZero();
        Integer v3 = jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history WHERE version IN ('3','003') AND success=1", Integer.class);
        assertThat(v3).isEqualTo(1);
        Integer cols = jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='paper_agent' AND table_name='benchmark_runs' AND column_name IN ('epoch','attempt','lease_owner','lease_expires_at','idempotency_key','request_digest')", Integer.class);
        assertThat(cols).isEqualTo(6);
        Integer uk = jdbc.queryForObject("SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics WHERE table_schema='paper_agent' AND table_name='benchmark_runs' AND index_name='uk_benchmark_runs_creator_idem' AND non_unique=0", Integer.class);
                assertThat(uk).isEqualTo(1);
        Integer idxLease = jdbc.queryForObject("SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics WHERE table_schema='paper_agent' AND table_name='benchmark_runs' AND index_name='idx_benchmark_runs_lease' AND non_unique=1", Integer.class);
        assertThat(idxLease).isEqualTo(1);

        // Insert test fixtures directly in SQL (only for schema-level concurrency tests)
        String now = java.sql.Timestamp.from(Instant.now()).toString();
        jdbc.update("INSERT INTO model_deployments (id, display_name, provider, model_id, model_mode, revision_label, revision_status, fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at, deleted_at) VALUES ('md-mysql-1','本地模型','local','frozen-model','LOCAL_ENDPOINT','rev1','PINNED',?,'{}',?,1,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6),NULL)",
                "c".repeat(64), "{\"baseUrl\":\"http://127.0.0.1:18099/v1\"}");
        List<String> caseIds = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            String cid = "C-MYIT-" + i + "@v1";
            caseIds.add(cid);
            jdbc.update("INSERT INTO benchmark_cases (id, case_key, version, title, case_type, status, corpus_rev, source_refs, prompt, expectation, rubric, author_id, created_at, updated_at, deleted_at) VALUES (?, ?, 'v1', 't', 'QA', 'APPROVED', 'revMysql8', '[]', 'q', '{}', 'r', 'admin', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), NULL)",
                    cid, "C-MYIT-" + i);
        }
        jdbc.update("INSERT INTO benchmark_suites (id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids, compatible_agents, published_by, published_at, created_at, updated_at, deleted_at) VALUES ('SV-MYIT-1','SV-MYIT',1,'回归集','','REGRESSION','revMysql8',?, ?, 'admin', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), NULL)",
                mapper.writeValueAsString(caseIds), mapper.writeValueAsString(List.of("paper-agent")));

        // Concurrent idempotent creation with same key -> exactly 1 row in benchmark_runs
        Map<String, Object> createReq = Map.of("agentReleaseId", "rel-mysql-dummy", "modelDeploymentId", "md-mysql-1", "benchmarkSuiteId", "SV-MYIT-1", "idempotencyKey", "mysql-idem-race-1");
        // agentReleaseId doesn't exist -> 422 expected, so insert a minimal agent_release row for FK-free schema
        jdbc.update("INSERT INTO agent_releases (id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest, contract_version, capabilities_json, signature, signing_key_id, published_by, published_at, notes, created_at, updated_at, deleted_at) VALUES ('rel-mysql-1','paper-agent','1.0.0',?, ?, ?, ?, '1.0', '[\"QA\"]', 'sig', 'release-key-2026', 'admin', UTC_TIMESTAMP(6), NULL, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), NULL)",
                "{}", "d".repeat(64), "e".repeat(64), "f".repeat(64));
        createReq = Map.of("agentReleaseId", "rel-mysql-1", "modelDeploymentId", "md-mysql-1", "benchmarkSuiteId", "SV-MYIT-1", "idempotencyKey", "mysql-idem-race-1");

        ExecutorService pool = Executors.newFixedThreadPool(4);
        CountDownLatch start = new CountDownLatch(1);
        Map<String, Object> reqFinal = createReq;
        List<Future<Resp>> futures = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            futures.add(pool.submit(() -> { start.await(5, TimeUnit.SECONDS); return api("POST", "/api/v1/admin/benchmark-runs", reqFinal, false); }));
        }
        start.countDown();
        int s1 = futures.get(0).get(20, TimeUnit.SECONDS).status();
        int s2 = futures.get(1).get(20, TimeUnit.SECONDS).status();
        assertThat(List.of(s1, s2)).containsExactlyInAnyOrder(202, 200);
        Integer runCount = jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs WHERE idempotency_key='mysql-idem-race-1'", Integer.class);
        assertThat(runCount).isEqualTo(1);
        String runId = jdbc.queryForObject("SELECT id FROM benchmark_runs WHERE idempotency_key='mysql-idem-race-1'", String.class);

        // Concurrent claim of same run: exactly one worker wins on InnoDB row lock
        List<Future<Resp>> claims = new ArrayList<>();
        for (String w : List.of("mysql-w1", "mysql-w2")) {
            claims.add(pool.submit(() -> { return api("POST", "/internal/v1/executor/runs/claim", Map.of("workerId", w, "maxRuns", 1, "leaseSeconds", 60), true); }));
        }
        Resp c1 = claims.get(0).get(20, TimeUnit.SECONDS);
        Resp c2 = claims.get(1).get(20, TimeUnit.SECONDS);
        assertThat(c1.status()).isEqualTo(200);
        assertThat(c2.status()).isEqualTo(200);
        long c1Got = countRunId(c1.json(mapper).path("items"), runId);
        long c2Got = countRunId(c2.json(mapper).path("items"), runId);
        assertThat(c1Got + c2Got).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT attempt FROM benchmark_runs WHERE id=?", Integer.class, runId)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT epoch FROM benchmark_runs WHERE id=?", Long.class, runId)).isEqualTo(1L);
        pool.shutdownNow();
    }

    private static long countRunId(JsonNode items, String runId) {
        long n = 0;
        if (items != null && items.isArray()) {
            for (JsonNode item : items) if (runId.equals(item.path("runId").asText())) n++;
        }
        return n;
    }
}
