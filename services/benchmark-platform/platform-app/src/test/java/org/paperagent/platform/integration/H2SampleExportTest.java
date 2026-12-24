package org.paperagent.platform.integration;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.CanonicalJson;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.ObjectMapper;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Scenario B export fixture for verify-migrations.py. Boots the real platform on H2 (MySQL mode)
 * and creates R15-shaped sample data through the public admin API, then dumps all 12 business
 * tables (sorted by primary key) into a JSON file at -DpaperAgent.export.dir/sample.json.
 * Enabled only when -DpaperAgent.export.dir is set so regular mvn verify stays unaffected.
 */
@SpringBootTest(classes = BenchmarkPlatformApplication.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@EnabledIfSystemProperty(named = "paperAgent.export.dir", matches = ".+")
class H2SampleExportTest {
    private static final KeyPair KEY = generateP384();
    private static final List<String> TABLES = List.of(
            "users", "agents", "agent_releases", "model_deployments", "benchmark_cases", "benchmark_suites",
            "benchmark_runs", "benchmark_results", "benchmark_baselines", "feedback", "rsi_experiments", "rsi_rounds");

    @DynamicPropertySource
    static void releaseKey(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(KEY.getPublic().getEncoded()));
    }

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired org.springframework.jdbc.core.JdbcTemplate jdbc;
    @LocalServerPort int port;

    @Test
    void createsSampleDataThroughApiAndDumpsTables() throws Exception {
        MockMvc mvc = MockMvcBuilders.webAppContextSetup(context).build();
        String releaseId = "paper-agent@0.4.4-h2-sample";
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", releaseId);
        manifest.put("version", "0.4.4-h2-sample");
        manifest.put("bundleDigest", "1".repeat(64));
        manifest.put("evalImageDigest", "2".repeat(64));
        manifest.put("capabilities", new String[]{"paper-qa"});
        manifest.put("contractVersion", "1.0");
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        Signature signer = Signature.getInstance("SHA384withECDSAinP1363Format");
        signer.initSign(KEY.getPrivate());
        signer.update(canonical.getBytes(StandardCharsets.UTF_8));
        String signature = Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign());

        mvc.perform(post("/api/v1/admin/agents/paper-agent/releases")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(Map.of("manifest", manifest, "signature", signature, "notes", "H2 样本发布"))))
                .andExpect(status().isCreated());
        mvc.perform(put("/api/v1/admin/agents/paper-agent/active-release")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(Map.of("releaseId", releaseId, "reason", "样本激活"))))
                .andExpect(status().isOk());

        Map<String, Object> model = new LinkedHashMap<>();
        model.put("id", "md-h2-sample-1");
        model.put("modelMode", "LOCAL_ENDPOINT");
        model.put("provider", "local");
        model.put("modelId", "local-sample-model");
        model.put("displayName", "H2 样本模型 🧪");
        model.put("revisionLabel", "UNPINNED");
        model.put("enabled", true);
        model.put("parameters", Map.of("temperature", 0, "max_tokens", 1024, "note", "中文参数"));
        model.put("endpointPolicy", Map.of("loopback", true, "baseUrl", "http://127.0.0.1:18099/v1"));
        mvc.perform(post("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(model)))
                .andExpect(status().isCreated());

        for (int i = 1; i <= 2; i++) {
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("caseKey", "C-H2-SAMPLE-" + i);
            c.put("title", "H2 样本用例 " + i + " 🧪");
            c.put("kind", i == 1 ? "QA" : "CITATION_CHECK");
            c.put("corpusRevisionId", "transferattack-wiki@706a2d4");
            c.put("sourceIds", List.of("paper-" + i + "#table-2"));
            c.put("input", "请核对表 " + i + " 的数值（中文+emoji 🚀）");
            c.put("expectation", Map.of("points", List.of("16/255", "ResNet-50"), "index", i));
            c.put("rubric", "数值正确 ✅");
            mvc.perform(post("/api/v1/admin/benchmark-cases")
                            .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                            .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(c)))
                    .andExpect(status().isCreated());
            String caseId = "C-H2-SAMPLE-" + i + "@v1";
            mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/submit")
                            .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                    .andExpect(status().isOk());
            mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                            .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"decision\":\"APPROVED\",\"reason\":\"样本通过 ✅\"}"))
                    .andExpect(status().isOk());
        }

        String draftJson = mvc.perform(post("/api/v1/admin/benchmark-suites")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(Map.of("name", "H2 样本评测集 🧪", "description", "样本导入专用"))))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        String draftId = mapper.readTree(draftJson).path("benchmarkSuiteId").asText();
        String publishBody = mapper.writeValueAsString(Map.of(
                "purpose", "REGRESSION",
                "corpusRevisionId", "transferattack-wiki@706a2d4",
                "caseIds", List.of("C-H2-SAMPLE-1@v1", "C-H2-SAMPLE-2@v1"),
                "compatibleAgents", List.of("paper-agent")));
        mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(publishBody))
                .andExpect(status().isCreated());

        // ---- Dump all 12 business tables in deterministic order ----
        Map<String, Object> dump = new LinkedHashMap<>();
        dump.put("source", "H2 MODE=MySQL (R15 sample shape)");
        dump.put("tables", dumpTables());
        Path dir = Path.of(System.getProperty("paperAgent.export.dir"));
        Files.createDirectories(dir);
        Path target = dir.resolve("h2-sample.json");
        Files.writeString(target, mapper.writeValueAsString(dump), StandardCharsets.UTF_8);
        System.out.println("H2_SAMPLE_EXPORT_OK file=" + target + " tables=" + TABLES.size());
    }

    private Map<String, List<Map<String, Object>>> dumpTables() throws Exception {
        Map<String, List<Map<String, Object>>> result = new LinkedHashMap<>();
        for (String table : TABLES) {
            List<String> pk = jdbc.queryForList("""
                    SELECT kcu.column_name FROM information_schema.table_constraints tc
                    JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name
                    WHERE LOWER(tc.table_schema) = 'public' AND LOWER(tc.table_name) = ? AND tc.constraint_type = 'PRIMARY KEY'
                    ORDER BY kcu.ordinal_position
                    """, String.class, table);
            String order = pk.isEmpty() ? "1" : String.join(", ", pk);
            List<Map<String, Object>> rows = new ArrayList<>();
            jdbc.query("SELECT * FROM " + table + " ORDER BY " + order, rs -> {
                rows.add(rowToMap(rs));
            });
            result.put(table, rows);
        }
        return result;
    }

    private Map<String, Object> rowToMap(ResultSet rs) throws java.sql.SQLException {
        ResultSetMetaData meta = rs.getMetaData();
        Map<String, Object> row = new LinkedHashMap<>();
        for (int i = 1; i <= meta.getColumnCount(); i++) {
            String column = meta.getColumnLabel(i).toLowerCase();
            Object value = rs.getObject(i);
            if (value instanceof java.sql.Timestamp ts) {
                row.put(column, ts.toInstant().toString());
            } else if (value instanceof byte[] bytes) {
                row.put(column, Base64.getEncoder().encodeToString(bytes));
            } else if (value instanceof Number number) {
                row.put(column, number);
            } else if (value instanceof Boolean bool) {
                row.put(column, bool ? 1 : 0);
            } else if (value == null) {
                row.put(column, null);
            } else {
                row.put(column, value.toString());
            }
        }
        return row;
    }

    private static KeyPair generateP384() {
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp384r1"));
            return generator.generateKeyPair();
        } catch (Exception ex) { throw new ExceptionInInitializerError(ex); }
    }
}
