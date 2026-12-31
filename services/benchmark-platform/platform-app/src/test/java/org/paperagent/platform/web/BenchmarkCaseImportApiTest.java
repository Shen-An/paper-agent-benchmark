package org.paperagent.platform.web;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

@SpringBootTest(classes = BenchmarkPlatformApplication.class,
        properties = "paper-agent.bench-docs.dir=src/test/resources/bench-docs")
@ActiveProfiles("test")
class BenchmarkCaseImportApiTest {
    @Autowired WebApplicationContext context;
    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    private org.springframework.test.web.servlet.ResultActions importCases(String body) throws Exception {
        return mvc.perform(post("/api/v1/admin/benchmark-cases/import")
                .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                .contentType(MediaType.APPLICATION_JSON).content(body));
    }

    @Test
    void listsAndImportsDocsJsonlCasesWithNormalizedCorpusRevisionAndDefaultRubric() throws Exception {
        mvc.perform(get("/api/v1/admin/benchmark-cases/import-sources")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].source").value("sample.jsonl"))
                .andExpect(jsonPath("$.items[0].count").value(2));

        importCases("{\"source\":\"sample.jsonl\",\"targetStatus\":\"APPROVED\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2))
                .andExpect(jsonPath("$.imported").value(2))
                .andExpect(jsonPath("$.skipped").value(0))
                .andExpect(jsonPath("$.status").value("APPROVED"));

        mvc.perform(get("/api/v1/admin/benchmark-cases/DOC-TEST-1@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("APPROVED"))
                .andExpect(jsonPath("$.kind").value("CITATION_CHECK"))
                .andExpect(jsonPath("$.corpusRevisionId").value("d34620c9b4553320dbc8cdff7209536d16b19d33"))
                .andExpect(jsonPath("$.rubric").isNotEmpty())
                .andExpect(jsonPath("$.sourceIds[0]").value("adversarial-examples/foo/digest.md"))
                .andExpect(jsonPath("$.expectation.requiredKeywords", org.hamcrest.Matchers.hasItems("迁移性", "PIA")))
                .andExpect(jsonPath("$.expectation.requiredCitations[0]").value("sec-1"))
                .andExpect(jsonPath("$.expectation.requiredCorpusPaths[0]").value("adversarial-examples/foo/digest.md"))
                .andExpect(jsonPath("$.expectation.gate.bib_entry_exists[0]").value("arXiv:1"));

        mvc.perform(get("/api/v1/admin/benchmark-cases/DOC-TEST-2@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rubric").isNotEmpty())
                .andExpect(jsonPath("$.expectation.requiresHumanReview").value(true))
                .andExpect(jsonPath("$.expectation.refusalExpected").value(true));

        importCases("{\"source\":\"sample.jsonl\",\"targetStatus\":\"APPROVED\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imported").value(0))
                .andExpect(jsonPath("$.skipped").value(2));

        importCases("{\"source\":\"../pom.xml\",\"targetStatus\":\"APPROVED\"}")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_BENCH_IMPORT_SOURCE"));
        importCases("{\"source\":\"sample.jsonl\",\"targetStatus\":\"UNKNOWN\"}")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_BENCH_IMPORT"));

        // Unreferenced cases can be deleted; once a suite references one, deletion is refused.
        mvc.perform(delete("/api/v1/admin/benchmark-cases/DOC-TEST-2@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/v1/admin/benchmark-cases/DOC-TEST-2@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());

        mvc.perform(post("/api/v1/admin/benchmark-suites")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"删除保护测试集\"}"))
                .andExpect(status().isCreated());
        String suites = mvc.perform(get("/api/v1/admin/benchmark-suites?limit=200")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String draftId = null;
        for (var node : new tools.jackson.databind.ObjectMapper().readTree(suites).get("items")) {
            if ("删除保护测试集".equals(node.path("name").asText())
                    && node.path("benchmarkSuiteId").asText().endsWith("-v0")) {
                draftId = node.path("benchmarkSuiteId").asText();
            }
        }
        if (draftId == null) throw new AssertionError("draft suite not found after creation");
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/v1/admin/benchmark-suites/" + draftId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"删除保护测试集\",\"description\":\"\",\"caseIds\":[\"DOC-TEST-1@v1\"],\"compatibleAgents\":[]}"))
                .andExpect(status().isOk());
        mvc.perform(delete("/api/v1/admin/benchmark-cases/DOC-TEST-1@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_IN_USE"));
        mvc.perform(delete("/api/v1/admin/benchmark-cases/DOES-NOT-EXIST@v1")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());
    }
}
