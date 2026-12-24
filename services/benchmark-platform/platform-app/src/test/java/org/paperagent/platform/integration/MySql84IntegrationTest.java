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
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.CanonicalJson;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Real MySQL 8.4 integration test (runs during mvn verify). Starts a throwaway mysql:8.4
 * container labelled paper-agent.test=005-mysql-it bound to a random loopback port and
 * removes only that container afterwards. Disable explicitly with -DpaperAgent.it.mysql=false.
 */
@SpringBootTest(classes = BenchmarkPlatformApplication.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MySql84IntegrationTest {
    private static final String TEST_LABEL = "paper-agent.test=005-mysql-it";
    private static final KeyPair SIGNING_KEY = generateP384();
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
            registry.add("spring.flyway.enabled", () -> "true");
            registry.add("spring.flyway.locations", () -> "classpath:db/schema");
            registry.add("spring.flyway.baseline-on-migrate", () -> "true");
            registry.add("spring.flyway.validate-on-migrate", () -> "true");
        } else {
            registry.add("spring.datasource.url", () -> "jdbc:h2:mem:paper_agent_it_skipped;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE");
            registry.add("spring.datasource.driver-class-name", () -> "org.h2.Driver");
            registry.add("spring.datasource.username", () -> "sa");
            registry.add("spring.datasource.password", () -> "");
        }
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(SIGNING_KEY.getPublic().getEncoded()));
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
            run(List.of(docker(), "rm", "-f", containerName), 60, "docker rm");
            containerName = null;
        }
    }

    private static synchronized void ensureContainer() {
        if (containerName != null) return;
        String name = "pa-005-mysql-it-" + UUID.randomUUID().toString().substring(0, 8);
        int port;
        try (ServerSocket socket = new ServerSocket(0)) { port = socket.getLocalPort(); }
        catch (IOException ex) { throw new IllegalStateException("No free local port for MySQL container", ex); }
        String password = "it-" + UUID.randomUUID().toString().substring(0, 12);
        List<String> command = new ArrayList<>(List.of(
                docker(), "run", "-d", "--name", name, "--label", TEST_LABEL,
                "-e", "MYSQL_ROOT_PASSWORD=" + password,
                "-e", "MYSQL_DATABASE=paper_agent",
                "-e", "MYSQL_USER=paper_agent",
                "-e", "MYSQL_PASSWORD=" + password,
                "-p", "127.0.0.1:" + port + ":3306",
                "mysql:8.4", "--character-set-server=utf8mb4", "--collation-server=utf8mb4_unicode_ci", "--default-time-zone=+00:00"));
        String id = run(command, 120, "docker run mysql:8.4").trim();
        if (id.isEmpty() || id.contains(" ")) throw new IllegalStateException("Unexpected docker run output: " + id);
        long deadline = System.currentTimeMillis() + Duration.ofSeconds(120).toMillis();
        Exception last = null;
        while (System.currentTimeMillis() < deadline) {
            try (Connection connection = DriverManager.getConnection(
                    "jdbc:mysql://127.0.0.1:" + port + "/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false",
                    "paper_agent", password); Statement statement = connection.createStatement()) {
                statement.executeQuery("SELECT 1").close();
                containerName = name; mysqlPort = port; dbPassword = password;
                return;
            } catch (Exception ex) {
                last = ex;
                try { Thread.sleep(1000); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); break; }
            }
        }
        String logs = "";
        try { logs = run(List.of(docker(), "logs", "--tail", "40", name), 20, "docker logs"); } catch (Exception ignored) { }
        try { run(List.of(docker(), "rm", "-f", name), 30, "docker rm"); } catch (Exception ignored) { }
        throw new IllegalStateException("MySQL 8.4 test container did not become ready: " + last + "\n" + logs, last);
    }

    private static String docker() {
        Path snap = Path.of("/snap/bin/docker");
        return Files.isExecutable(snap) ? snap.toString() : "docker";
    }

    private static String run(List<String> command, int timeoutSeconds, String label) {
        try {
            Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
            byte[] output = process.getInputStream().readAllBytes();
            if (!process.waitFor(timeoutSeconds, java.util.concurrent.TimeUnit.SECONDS)) {
                process.destroyForcibly();
                throw new IllegalStateException(label + " timed out");
            }
            String text = new String(output, StandardCharsets.UTF_8);
            if (process.exitValue() != 0) throw new IllegalStateException(label + " failed (" + process.exitValue() + "): " + text);
            return text;
        } catch (IOException ex) {
            throw new IllegalStateException("Unable to execute " + label + " (is Docker available?): " + ex.getMessage(), ex);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(label + " interrupted", ex);
        }
    }

    @Test
    void realMySqlSchemaAndFullBusinessFlowRoundTripAndConstraints() throws Exception {
        if (!ENABLED) {
            System.out.println("MySql84IntegrationTest skipped because paperAgent.it.mysql=false");
            return;
        }
        // --- Schema contract on real MySQL 8.4 ---
        String version = jdbc.queryForObject("SELECT VERSION()", String.class);
        assertThat(version).startsWith("8.4");
        assertThat(jdbc.queryForObject("SELECT @@global.time_zone", String.class)).isIn("+00:00", "UTC");
        Map<String, Object> charset = jdbc.queryForMap("SELECT @@character_set_database AS cs, @@collation_database AS col");
        assertThat(String.valueOf(charset.get("cs"))).startsWith("utf8mb4");
        assertThat(String.valueOf(charset.get("col"))).isEqualTo("utf8mb4_unicode_ci");

        Set<String> tables = new HashSet<>(jdbc.queryForList(
                "SELECT LOWER(table_name) FROM information_schema.tables WHERE table_schema = 'paper_agent'", String.class));
        assertThat(tables).containsOnly(
                "users", "agents", "agent_releases", "model_deployments",
                "benchmark_cases", "benchmark_suites", "benchmark_runs", "benchmark_results",
                "benchmark_baselines", "feedback", "rsi_experiments", "rsi_rounds",
                "flyway_schema_history");
        Integer foreignKeys = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = 'paper_agent' AND constraint_type = 'FOREIGN KEY'",
                Integer.class);
        assertThat(foreignKeys).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM users", Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM agents", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM agents WHERE agent_key = 'paper-agent' AND enabled = 1 AND deleted_at IS NULL", Integer.class)).isEqualTo(1);

        // --- Signed agent release ---
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", "paper-agent@0.4.4-mysql-it");
        manifest.put("version", "0.4.4-mysql-it");
        manifest.put("bundleDigest", "a".repeat(64));
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", new String[]{"paper-qa", "citation-check"});
        manifest.put("contractVersion", "1.0");
        manifest.put("compatibility", Map.of("dsh", ">=0.2.2-rc.5"));
        manifest.put("signingKeyId", "release-key-2026");
        String signature = signP384(CanonicalJson.canonicalize(mapper.valueToTree(manifest)));

        ApiResponse release = api("POST", "/api/v1/admin/agents/paper-agent/releases",
                Map.of("manifest", manifest, "signature", signature, "notes", "真实 MySQL 8.4 集成测试 ✅"));
        assertThat(release.status()).as(release.body()).isEqualTo(201);
        assertThat(release.json().path("releaseId").asText()).isEqualTo("paper-agent@0.4.4-mysql-it");
        assertThat(release.json().path("runnable").asBoolean()).isTrue();

        ApiResponse active = api("PUT", "/api/v1/admin/agents/paper-agent/active-release",
                Map.of("releaseId", "paper-agent@0.4.4-mysql-it", "reason", "集成测试激活"));
        assertThat(active.status()).as(active.body()).isEqualTo(200);
        assertThat(active.json().path("activeReleaseId").asText()).isEqualTo("paper-agent@0.4.4-mysql-it");

        ApiResponse publicAgents = api("GET", "/api/v1/agents", null);
        assertThat(publicAgents.status()).isEqualTo(200);
        assertThat(publicAgents.json().path("items")).hasSize(1);
        assertThat(publicAgents.json().path("items").get(0).path("activeRelease").asText()).isEqualTo("0.4.4-mysql-it");
        assertThat(publicAgents.json().path("items").get(0).path("capabilities").toString()).contains("paper-qa");

        Map<String, Object> releaseRow = jdbc.queryForMap(
                "SELECT id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest, contract_version, signature, signing_key_id, notes, published_at FROM agent_releases WHERE id = ?",
                "paper-agent@0.4.4-mysql-it");
        assertThat(releaseRow.get("agent_key")).isEqualTo("paper-agent");
        assertThat(String.valueOf(releaseRow.get("manifest_sha256"))).hasSize(64);
        assertThat(String.valueOf(releaseRow.get("notes"))).isEqualTo("真实 MySQL 8.4 集成测试 ✅");
        assertThat(jdbc.queryForObject("SELECT JSON_VALID(manifest_json) FROM agent_releases WHERE id = ?", Integer.class,
                "paper-agent@0.4.4-mysql-it")).isEqualTo(1);
        assertThat(mapper.readTree(String.valueOf(releaseRow.get("manifest_json"))).path("releaseId").asText()).isEqualTo("paper-agent@0.4.4-mysql-it");

        ApiResponse duplicateRelease = api("POST", "/api/v1/admin/agents/paper-agent/releases",
                Map.of("manifest", manifest, "signature", signature));
        assertThat(duplicateRelease.status()).isEqualTo(409);
        assertThat(duplicateRelease.json().path("code").asText()).isEqualTo("RELEASE_ALREADY_EXISTS");

        // --- Model deployment on LOCAL_ENDPOINT ---
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("id", "md-mysql-it-1");
        model.put("modelMode", "LOCAL_ENDPOINT");
        model.put("provider", "local");
        model.put("modelId", "local-test-model");
        model.put("displayName", "本地模型部署 🧪 中文名称");
        model.put("revisionLabel", "UNPINNED");
        model.put("enabled", true);
        model.put("parameters", Map.of("temperature", 0, "max_tokens", 2048, "note", "中文参数 🧪"));
        model.put("endpointPolicy", Map.of("loopback", true, "baseUrl", "http://127.0.0.1:18099/v1"));
        ApiResponse createdModel = api("POST", "/api/v1/admin/model-deployments", model);
        assertThat(createdModel.status()).as(createdModel.body()).isEqualTo(201);
        assertThat(createdModel.json().path("revisionStatus").asText()).isEqualTo("UNPINNED");
        assertThat(createdModel.json().path("modelFingerprint").asText()).matches("[0-9a-f]{64}");
        String modelCreatedAt = createdModel.json().path("createdAt").asText();

        Map<String, Object> modelRow = jdbc.queryForMap(
                "SELECT id, display_name, provider, model_id, model_mode, revision_status, fingerprint, parameters, endpoint_policy, created_at FROM model_deployments WHERE id = ?", "md-mysql-it-1");
        assertThat(modelRow.get("display_name")).isEqualTo("本地模型部署 🧪 中文名称");
        assertThat(modelRow.get("model_mode")).isEqualTo("LOCAL_ENDPOINT");
        assertThat(modelRow.get("revision_status")).isEqualTo("UNPINNED");
        assertThat(String.valueOf(modelRow.get("fingerprint"))).matches("[0-9a-f]{64}");
        JsonNode params = mapper.readTree(String.valueOf(modelRow.get("parameters")));
        assertThat(params.path("max_tokens").asInt()).isEqualTo(2048);
        assertThat(params.path("note").asText()).isEqualTo("中文参数 🧪");
        assertThat(mapper.readTree(String.valueOf(modelRow.get("endpoint_policy"))).path("baseUrl").asText()).isEqualTo("http://127.0.0.1:18099/v1");
        assertUtcMicros(Instant.parse(modelCreatedAt), jdbc.queryForObject("SELECT created_at FROM model_deployments WHERE id = 'md-mysql-it-1'", java.sql.Timestamp.class).toInstant());

        ApiResponse duplicateModel = api("POST", "/api/v1/admin/model-deployments", model);
        assertThat(duplicateModel.status()).isEqualTo(409);
        assertThat(duplicateModel.json().path("code").asText()).isEqualTo("MODEL_DEPLOYMENT_ALREADY_EXISTS");

        // --- Case lifecycle with Chinese + emoji + JSON columns ---
        String title = "核对引用表格数值 🧪 — 中文标题";
        String input = "请核对表 2 中的迁移率（含 emoji 🚀 与标点：，。！）";
        String rubric = "数值和表格位置均正确 ✅";
        Map<String, Object> caseBody = new LinkedHashMap<>();
        caseBody.put("caseKey", "C-MYSQL-IT-1");
        caseBody.put("title", title);
        caseBody.put("kind", "QA");
        caseBody.put("corpusRevisionId", "transferattack-wiki@706a2d4");
        caseBody.put("sourceIds", List.of("paper-1#table-2", "paper-2#section-3"));
        caseBody.put("input", input);
        caseBody.put("expectation", Map.of("points", List.of("16/255", "ResNet-50", "准确率 98.7% 🧪"), "strict", true));
        caseBody.put("rubric", rubric);

        ApiResponse createdCase = api("POST", "/api/v1/admin/benchmark-cases", caseBody);
        assertThat(createdCase.status()).as(createdCase.body()).isEqualTo(201);
        assertThat(createdCase.json().path("benchmarkCaseId").asText()).isEqualTo("C-MYSQL-IT-1@v1");
        assertThat(createdCase.json().path("status").asText()).isEqualTo("DRAFT");
        assertThat(createdCase.json().path("title").asText()).isEqualTo(title);

        ApiResponse duplicateCase = api("POST", "/api/v1/admin/benchmark-cases", caseBody);
        assertThat(duplicateCase.status()).isEqualTo(409);
        assertThat(duplicateCase.json().path("code").asText()).isEqualTo("CASE_VERSION_EXISTS");

        ApiResponse submitted = api("POST", "/api/v1/admin/benchmark-cases/C-MYSQL-IT-1@v1/submit", null);
        assertThat(submitted.status()).as(submitted.body()).isEqualTo(200);
        assertThat(submitted.json().path("status").asText()).isEqualTo("IN_REVIEW");

        ApiResponse reviewed = api("PUT", "/api/v1/admin/benchmark-cases/C-MYSQL-IT-1@v1/review",
                Map.of("decision", "APPROVED", "reason", "审核通过 ✅ 中文理由"));
        assertThat(reviewed.status()).as(reviewed.body()).isEqualTo(200);
        assertThat(reviewed.json().path("status").asText()).isEqualTo("APPROVED");
        assertThat(reviewed.json().path("reviewedBy").asText()).isEqualTo("admin");
        assertThat(reviewed.json().path("reviewReason").asText()).isEqualTo("审核通过 ✅ 中文理由");
        assertThat(reviewed.json().path("title").asText()).isEqualTo(title);
        assertThat(reviewed.json().path("input").asText()).isEqualTo(input);
        assertThat(reviewed.json().path("expectation").path("points").get(0).asText()).isEqualTo("16/255");
        assertThat(reviewed.json().path("sourceIds")).hasSize(2);

        Map<String, Object> caseRow = jdbc.queryForMap(
                "SELECT id, case_key, version, title, case_type, status, corpus_rev, source_refs, prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason, created_at, updated_at, deleted_at FROM benchmark_cases WHERE id = ?",
                "C-MYSQL-IT-1@v1");
        assertThat(caseRow.get("title")).isEqualTo(title);
        assertThat(caseRow.get("prompt")).isEqualTo(input);
        assertThat(caseRow.get("rubric")).isEqualTo(rubric);
        assertThat(caseRow.get("case_type")).isEqualTo("QA");
        assertThat(caseRow.get("status")).isEqualTo("APPROVED");
        assertThat(caseRow.get("corpus_rev")).isEqualTo("transferattack-wiki@706a2d4");
        assertThat(caseRow.get("reviewed_by")).isEqualTo("admin");
        assertThat(caseRow.get("review_reason")).isEqualTo("审核通过 ✅ 中文理由");
        assertThat(caseRow.get("deleted_at")).isNull();
        assertThat(jdbc.queryForObject("SELECT JSON_VALID(source_refs) FROM benchmark_cases WHERE id = ?", Integer.class, "C-MYSQL-IT-1@v1")).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT JSON_VALID(expectation) FROM benchmark_cases WHERE id = ?", Integer.class, "C-MYSQL-IT-1@v1")).isEqualTo(1);
        assertThat(mapper.readTree(String.valueOf(caseRow.get("source_refs"))).get(0).asText()).isEqualTo("paper-1#table-2");
        assertThat(mapper.readTree(String.valueOf(caseRow.get("expectation"))).path("points").get(2).asText()).isEqualTo("准确率 98.7% 🧪");
        assertUtcMicros(Instant.parse(reviewed.json().path("createdAt").asText()), jdbc.queryForObject("SELECT created_at FROM benchmark_cases WHERE id = 'C-MYSQL-IT-1@v1'", java.sql.Timestamp.class).toInstant());
        assertUtcMicros(Instant.parse(reviewed.json().path("updatedAt").asText()), jdbc.queryForObject("SELECT updated_at FROM benchmark_cases WHERE id = 'C-MYSQL-IT-1@v1'", java.sql.Timestamp.class).toInstant());
        assertUtcMicros(Instant.parse(reviewed.json().path("reviewedAt").asText()), jdbc.queryForObject("SELECT reviewed_at FROM benchmark_cases WHERE id = 'C-MYSQL-IT-1@v1'", java.sql.Timestamp.class).toInstant());

        // Soft-delete filter: rows with deleted_at must be hidden from API reads and listings.
        caseBody.put("caseKey", "C-MYSQL-IT-SOFTDEL");
        caseBody.put("title", "软删除过滤用例");
        assertThat(api("POST", "/api/v1/admin/benchmark-cases", caseBody).status()).isEqualTo(201);
        jdbc.update("UPDATE benchmark_cases SET deleted_at = CURRENT_TIMESTAMP(6) WHERE id = 'C-MYSQL-IT-SOFTDEL@v1'");
        assertThat(api("GET", "/api/v1/admin/benchmark-cases/C-MYSQL-IT-SOFTDEL@v1", null).status()).isEqualTo(404);
        ApiResponse list = api("GET", "/api/v1/admin/benchmark-cases", null);
        assertThat(list.status()).isEqualTo(200);
        assertThat(list.json().path("items").toString()).doesNotContain("C-MYSQL-IT-SOFTDEL@v1").contains("C-MYSQL-IT-1@v1");

        // --- Suite draft -> publish frozen version ---
        String suiteName = "MySQL 回归评测集 🧪";
        ApiResponse draft = api("POST", "/api/v1/admin/benchmark-suites", Map.of("name", suiteName, "description", "中文描述：首期回归 ✅"));
        assertThat(draft.status()).as(draft.body()).isEqualTo(201);
        assertThat(draft.json().path("status").asText()).isEqualTo("DRAFT");
        assertThat(draft.json().path("versionNo").asInt()).isZero();
        String draftId = draft.json().path("benchmarkSuiteId").asText();

        Map<String, Object> publishBody = new LinkedHashMap<>();
        publishBody.put("purpose", "REGRESSION");
        publishBody.put("corpusRevisionId", "transferattack-wiki@706a2d4");
        publishBody.put("caseIds", List.of("C-MYSQL-IT-1@v1"));
        publishBody.put("compatibleAgents", List.of("paper-agent"));
        ApiResponse published = api("POST", "/api/v1/admin/benchmark-suites/" + draftId + "/versions", publishBody);
        assertThat(published.status()).as(published.body()).isEqualTo(201);
        assertThat(published.json().path("status").asText()).isEqualTo("PUBLISHED");
        assertThat(published.json().path("versionNo").asInt()).isEqualTo(1);
        assertThat(published.json().path("cases")).hasSize(1);
        assertThat(published.json().path("cases").get(0).path("benchmarkCaseId").asText()).isEqualTo("C-MYSQL-IT-1@v1");
        assertThat(published.json().path("name").asText()).isEqualTo(suiteName);
        assertThat(published.json().path("purpose").asText()).isEqualTo("REGRESSION");
        String suiteId = published.json().path("benchmarkSuiteId").asText();

        Map<String, Object> suiteRow = jdbc.queryForMap(
                "SELECT id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids, compatible_agents, published_by, published_at FROM benchmark_suites WHERE id = ?", suiteId);
        assertThat(((Number) suiteRow.get("version_no")).intValue()).isEqualTo(1);
        assertThat(suiteRow.get("name")).isEqualTo(suiteName);
        assertThat(suiteRow.get("description")).isEqualTo("中文描述：首期回归 ✅");
        assertThat(mapper.readTree(String.valueOf(suiteRow.get("case_ids"))).get(0).asText()).isEqualTo("C-MYSQL-IT-1@v1");
        assertThat(mapper.readTree(String.valueOf(suiteRow.get("compatible_agents"))).get(0).asText()).isEqualTo("paper-agent");
        assertUtcMicros(Instant.parse(published.json().path("publishedAt").asText()), jdbc.queryForObject("SELECT published_at FROM benchmark_suites WHERE id = ?", java.sql.Timestamp.class, suiteId).toInstant());

        ApiResponse second = api("POST", "/api/v1/admin/benchmark-suites/" + draftId + "/versions", publishBody);
        assertThat(second.status()).as(second.body()).isEqualTo(201);
        assertThat(second.json().path("versionNo").asInt()).isEqualTo(2);
        ApiResponse getFirst = api("GET", "/api/v1/admin/benchmark-suites/" + suiteId, null);
        assertThat(getFirst.status()).isEqualTo(200);
        assertThat(getFirst.json().path("cases")).hasSize(1);

        // Real SQL duplicate on (suite_key, version_no) raises DuplicateKeyException (mapped to 409 by handler).
        Map<String, Object> suiteRow2 = jdbc.queryForMap("SELECT suite_key, version_no FROM benchmark_suites WHERE id = ?", suiteId);
        assertThatThrownBy(() -> jdbc.update("""
                INSERT INTO benchmark_suites (id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                    compatible_agents, published_by, published_at, created_at, updated_at, deleted_at)
                VALUES ('dup-suite-id', ?, ?, 'dup', NULL, 'REGRESSION', 'c', '[]', '[]', 'admin', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)
                """, suiteRow2.get("suite_key"), suiteRow2.get("version_no")))
                .isInstanceOf(DuplicateKeyException.class);

        // DATETIME(6) fixed microsecond literal round-trip through MySQL.
        jdbc.update("UPDATE benchmark_cases SET deleted_at = NULL WHERE id = 'C-MYSQL-IT-SOFTDEL@v1'");
        assertThat(api("GET", "/api/v1/admin/benchmark-cases/C-MYSQL-IT-SOFTDEL@v1", null).status()).isEqualTo(200);
        jdbc.update("INSERT INTO benchmark_runs (id, agent_key, run_purpose, suite_id, model_deployment_id, corpus_rev, runtime_profile_digest, evaluator_version, frozen_manifest_json, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                "run-it-fixed", "paper-agent", "REGRESSION", suiteId, "md-mysql-it-1", "transferattack-wiki@706a2d4", "d".repeat(64), "eval-v1", "{\"frozen\":true}", "QUEUED", "admin",
                java.sql.Timestamp.from(Instant.parse("2026-01-02T03:04:05.123456Z")),
                java.sql.Timestamp.from(Instant.parse("2026-01-02T03:04:05.654321Z")));
        Instant readBackCreated = jdbc.queryForObject("SELECT created_at FROM benchmark_runs WHERE id = 'run-it-fixed'", java.sql.Timestamp.class).toInstant();
        Instant readBackUpdated = jdbc.queryForObject("SELECT updated_at FROM benchmark_runs WHERE id = 'run-it-fixed'", java.sql.Timestamp.class).toInstant();
        assertThat(readBackCreated).isEqualTo(Instant.parse("2026-01-02T03:04:05.123456Z"));
        assertThat(readBackUpdated).isEqualTo(Instant.parse("2026-01-02T03:04:05.654321Z"));
        assertThat(jdbc.queryForObject("SELECT JSON_EXTRACT(frozen_manifest_json, '$.frozen') FROM benchmark_runs WHERE id = 'run-it-fixed'", String.class)).isEqualTo("true");

        System.out.println("MYSQL84_IT_OK version=" + version + " tables=" + (tables.size() - 1) + " fks=" + foreignKeys);
    }

    private static void assertUtcMicros(Instant apiInstant, Instant dbInstant) {
        assertThat(dbInstant.truncatedTo(java.time.temporal.ChronoUnit.MICROS)).isEqualTo(apiInstant.truncatedTo(java.time.temporal.ChronoUnit.MICROS));
    }

    private ApiResponse api(String method, String path, Object body) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + serverPort + path))
                .timeout(Duration.ofSeconds(20))
                .header("X-Paper-Agent-User", "admin")
                .header("X-Paper-Agent-Role", "ADMIN");
        if (body != null) {
            builder.header("Content-Type", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body), StandardCharsets.UTF_8));
        } else {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        }
        HttpResponse<String> response = http.send(builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        return new ApiResponse(response.statusCode(), response.body(), mapper.readTree(response.body()));
    }

    private record ApiResponse(int status, String body, JsonNode json) {}

    private static KeyPair generateP384() {
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp384r1"));
            return generator.generateKeyPair();
        } catch (Exception ex) { throw new ExceptionInInitializerError(ex); }
    }

    private static String signP384(String canonical) throws Exception {
        Signature signer = Signature.getInstance("SHA384withECDSAinP1363Format");
        signer.initSign(SIGNING_KEY.getPrivate());
        signer.update(canonical.getBytes(StandardCharsets.UTF_8));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign());
    }
}
