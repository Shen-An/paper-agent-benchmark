package org.paperagent.platform.web;

import tools.jackson.databind.ObjectMapper;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(classes = BenchmarkPlatformApplication.class)
@ActiveProfiles("test")
class BenchmarkCaseSuiteApiTest {
    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired JdbcTemplate jdbc;
    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    @Test
    void caseLifecycleLocksApprovedVersionAndCreatesNewVersion() throws Exception {
        String caseId = "C-TEST-1@v1";
        Map<String, Object> create = new LinkedHashMap<>();
        create.put("caseKey", "C-TEST-1");
        create.put("title", "核对引用表格数值");
        create.put("kind", "QA");
        create.put("corpusRevisionId", "transferattack-wiki@706a2d4");
        create.put("sourceIds", new String[]{"paper-1#table-2"});
        create.put("input", "请核对表格中的迁移率");
        create.put("expectation", Map.of("points", new String[]{"16/255", "ResNet-50"}));
        create.put("rubric", "数值和表格位置均正确");

        mvc.perform(post("/api/v1/admin/benchmark-cases")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(create)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.benchmarkCaseId").value(caseId))
                .andExpect(jsonPath("$.status").value("DRAFT"));

        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVED\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_NOT_IN_REVIEW"));

        mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/submit")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("IN_REVIEW"));

        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"CHANGES_REQUESTED\",\"reason\":\"补充边界条件\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CHANGES_REQUESTED"))
                .andExpect(jsonPath("$.reviewReason").value("补充边界条件"));

        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(create)))
                .andExpect(status().isOk());

        mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/submit")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVED\",\"reason\":\"通过\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("APPROVED"))
                .andExpect(jsonPath("$.reviewedBy").value("admin"));

        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(create)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_VERSION_LOCKED"));

        mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.benchmarkCaseId").value("C-TEST-1@v2"))
                .andExpect(jsonPath("$.status").value("DRAFT"));
    }

    @Test
    void suitePublishValidatesMembersAndFreezesVersion() throws Exception {
        String caseId = "C-TEST-2@v1";
        Map<String, Object> caseBody = new LinkedHashMap<>();
        caseBody.put("caseKey", "C-TEST-2");
        caseBody.put("title", "执行任务用例");
        caseBody.put("kind", "TASK");
        caseBody.put("corpusRevisionId", "transferattack-wiki@706a2d4");
        caseBody.put("sourceIds", new String[]{"paper-2"});
        caseBody.put("input", "生成对比表");
        caseBody.put("expectation", Map.of("artifact", "table.tex"));
        caseBody.put("rubric", "表格完整");
        mvc.perform(post("/api/v1/admin/benchmark-cases")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsString(caseBody)))
                .andExpect(status().isCreated());
        mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/submit")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVED\"}"))
                .andExpect(status().isOk());

        String createdSuiteJson = mvc.perform(post("/api/v1/admin/benchmark-suites")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"回归评测集\",\"description\":\"首期回归\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.versionNo").value(0))
                .andReturn().getResponse().getContentAsString();
        String draftId = mapper.readTree(createdSuiteJson).path("benchmarkSuiteId").asText();

        mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("EMPTY_SUITE"));

        String publishJson = mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[\"" + caseId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("PUBLISHED"))
                .andExpect(jsonPath("$.versionNo").value(1))
                .andExpect(jsonPath("$.cases[0].benchmarkCaseId").value(caseId))
                .andReturn().getResponse().getContentAsString();
        String publishedId = mapper.readTree(publishJson).path("benchmarkSuiteId").asText();

        mvc.perform(put("/api/v1/admin/benchmark-suites/" + draftId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"不应覆盖\",\"description\":\"x\",\"caseIds\":[],\"compatibleAgents\":[]}"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/benchmark-suites/" + publishedId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"不应覆盖\",\"description\":\"x\",\"caseIds\":[],\"compatibleAgents\":[]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SUITE_VERSION_LOCKED"));
    }

    @Test
    void suiteRejectsDuplicateUnapprovedAndCrossCorpusMembers() throws Exception {
        String caseId = "C-TEST-3@v1";
        createCase(caseId, "TASK", "transferattack-wiki@706a2d4");
        approveCase(caseId);

        String draftId = createSuiteDraft("校验评测集");

        mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[\"" + caseId + "\",\"" + caseId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("DUPLICATE_SUITE_CASE"));

        String unapprovedId = "C-TEST-4@v1";
        createCase(unapprovedId, "QA", "transferattack-wiki@706a2d4");
        mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[\"" + unapprovedId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("SUITE_CASE_NOT_APPROVED"));

        String otherCorpusId = "C-TEST-5@v1";
        createCase(otherCorpusId, "QA", "other-wiki@1111111");
        approveCase(otherCorpusId);
        mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[\"" + otherCorpusId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("SUITE_CASE_CORPUS_MISMATCH"));
    }

    @Test
    void caseRejectsInvalidKindAndKeepsHistoryOnNewSuiteVersion() throws Exception {
        mvc.perform(post("/api/v1/admin/benchmark-cases")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"非法类型\",\"kind\":\"UNKNOWN\",\"corpusRevisionId\":\"c\",\"input\":\"x\",\"rubric\":\"y\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_BENCHMARK_CASE"));

        String caseId = "C-TEST-6@v1";
        createCase(caseId, "QA", "transferattack-wiki@706a2d4");
        approveCase(caseId);
        String draftId = createSuiteDraft("历史版本");
        String firstSuiteId = publishSuite(draftId, caseId);
        String secondSuiteId = publishSuite(draftId, caseId);
        mvc.perform(get("/api/v1/admin/benchmark-suites/" + firstSuiteId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.benchmarkSuiteId").value(firstSuiteId))
                .andExpect(jsonPath("$.cases[0].benchmarkCaseId").value(caseId));
        mvc.perform(get("/api/v1/admin/benchmark-suites/" + secondSuiteId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.benchmarkSuiteId").value(secondSuiteId));
    }

    @Test
    void suiteDraftCanBeEditedAndDeletedWhileBaselineReferenceBlocksDeletion() throws Exception {
        String caseId = "C-TEST-7@v1";
        createCase(caseId, "QA", "transferattack-wiki@706a2d4");
        approveCase(caseId);
        String draftId = createSuiteDraft("待编辑草稿");
        mvc.perform(put("/api/v1/admin/benchmark-suites/" + draftId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"已编辑草稿\",\"description\":\"更新说明\",\"caseIds\":[\"" + caseId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("已编辑草稿"))
                .andExpect(jsonPath("$.description").value("更新说明"))
                .andExpect(jsonPath("$.caseIds[0]").value(caseId));

        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/v1/admin/benchmark-suites/" + draftId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/v1/admin/benchmark-suites/" + draftId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound());

        String draftWithPublished = createSuiteDraft("基线保护评测集");
        String publishedId = publishSuite(draftWithPublished, caseId);
        String editedJson = mvc.perform(post("/api/v1/admin/benchmark-suites/" + publishedId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\","
                                + "\"caseIds\":[\"" + caseId + "\"],\"compatibleAgents\":[\"paper-agent\"],"
                                + "\"name\":\"基线保护评测集（编辑）\",\"description\":\"新说明\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.name").value("基线保护评测集（编辑）"))
                .andExpect(jsonPath("$.description").value("新说明"))
                .andExpect(jsonPath("$.versionNo").value(2))
                .andReturn().getResponse().getContentAsString();
        String editedId = mapper.readTree(editedJson).path("benchmarkSuiteId").asText();
        mvc.perform(get("/api/v1/admin/benchmark-suites/" + publishedId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("基线保护评测集"))
                .andExpect(jsonPath("$.versionNo").value(1));

        jdbc.update("""
                INSERT INTO benchmark_baselines
                (agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version,
                 run_id, set_by, set_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "paper-agent", editedId, "md-test", "r".repeat(64), "rules-v1",
                "RUN-TEST-BASELINE", "admin");
        try {
            mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                            .delete("/api/v1/admin/benchmark-suites/" + editedId)
                            .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("SUITE_IN_USE"));
        } finally {
            jdbc.update("DELETE FROM benchmark_baselines WHERE suite_id = ?", editedId);
        }
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/v1/admin/benchmark-suites/" + editedId)
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNoContent());
    }

    private void createCase(String caseId, String kind, String corpusRevisionId) throws Exception {
        String caseKey = caseId.substring(0, caseId.indexOf('@'));
        String body = "{\"caseKey\":\"" + caseKey + "\",\"title\":\"测试用例\",\"kind\":\"" + kind
                + "\",\"corpusRevisionId\":\"" + corpusRevisionId
                + "\",\"sourceIds\":[\"paper-1\"],\"input\":\"问题\",\"expectation\":{\"points\":[\"要点\"]},\"rubric\":\"通过条件\"}";
        mvc.perform(post("/api/v1/admin/benchmark-cases")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated());
    }

    private void approveCase(String caseId) throws Exception {
        mvc.perform(post("/api/v1/admin/benchmark-cases/" + caseId + "/submit")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/admin/benchmark-cases/" + caseId + "/review")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"decision\":\"APPROVED\"}"))
                .andExpect(status().isOk());
    }

    private String createSuiteDraft(String name) throws Exception {
        String response = mvc.perform(post("/api/v1/admin/benchmark-suites")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"description\":\"测试\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return mapper.readTree(response).path("benchmarkSuiteId").asText();
    }

    private String publishSuite(String draftId, String caseId) throws Exception {
        String response = mvc.perform(post("/api/v1/admin/benchmark-suites/" + draftId + "/versions")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"purpose\":\"REGRESSION\",\"corpusRevisionId\":\"transferattack-wiki@706a2d4\",\"caseIds\":[\"" + caseId + "\"],\"compatibleAgents\":[\"paper-agent\"]}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return mapper.readTree(response).path("benchmarkSuiteId").asText();
    }

}
