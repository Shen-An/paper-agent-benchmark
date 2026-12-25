package org.paperagent.platform.web;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

class RsiInternalPermissionAndClaimTest extends AbstractRsiTestSupport {
    private static final String NODE_RSITOK_VECTOR = "rsitok.eyJleHBlcmltZW50SWQiOiJSU0ktTk9ERVZFQzAxIiwicm9sZSI6IlJTSV9SVU5ORVIiLCJleHAiOjQxMDI0NDQ4MDAsImp0aSI6Im5vZGUtZml4ZWQtanRpLTAwMDEifQ.StNmMfUN-l_Dzp7-E60kXtCUh1pcD1zqTzRk_I_9yPI";

    @Test
    void nodeIssuedRsitokVerifiesInJavaPlatform() throws Exception {
        JsonNode out = parse(rsiGet("/internal/v1/rsi/queue", NODE_RSITOK_VECTOR, 200));
        assertThat(out.path("items").isArray()).isTrue();
        // Tamper one character in signature -> 401
        String tampered = NODE_RSITOK_VECTOR.substring(0, NODE_RSITOK_VECTOR.length() - 3)
                + (NODE_RSITOK_VECTOR.endsWith("AAA") ? "BBB" : "AAA");
        assertThat(parse(rsiGet("/internal/v1/rsi/queue", tampered, 401)).path("code").asText()).isEqualTo("UNAUTHENTICATED");
    }

    @Test
    void uc04PermissionMatrixAndEvidenceIsolationAcrossRoles() throws Exception {
        ExpContext e1 = newExperiment("perm-e1");
        ExpContext e2 = newExperiment("perm-e2");
        String r1 = mintToken(e1.id(), "RSI_RUNNER");
        String r2 = mintToken(e2.id(), "RSI_RUNNER");
        String opt1 = mintToken(e1.id(), "RSI_OPTIMIZER");

        // E2 briefly RUNNING to register an RSI_TRAIN run, then cancelled (frees single active slot)
        rsiPost("/internal/v1/rsi/experiments/" + e2.id() + "/status", Map.of("targetStatus", "RUNNING"), r2, 200);
        String runTr2 = acceptBaselineRun(e2.id(), e2.train().suiteId(), 1, e2.baseReleaseId(), "run-tr2-idem", r2, 202);
        String cancelledE2 = adminPost("/api/v1/admin/rsi-experiments/" + e2.id() + "/cancel", Map.of("reason", "释放活跃槽位给 E1"), 200);
        assertThat(parse(cancelledE2).path("executionStatus").asText()).isEqualTo("CANCELLED");

        rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/status", Map.of("targetStatus", "RUNNING"), r1, 200);
        String runTr1 = acceptBaselineRun(e1.id(), e1.train().suiteId(), 1, e1.baseReleaseId(), "run-tr1-idem", r1, 202);
        String runVal1 = acceptBaselineRun(e1.id(), e1.val().suiteId(), 0, e1.baseReleaseId(), "run-val1-idem", r1, 202);

        rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), r1, 200);
        String runTe1 = acceptBaselineRun(e1.id(), e1.test().suiteId(), 0, e1.baseReleaseId(), "run-te1-idem", r1, 202);

        // Inline evidence for train / val / test runs
        String resTr1 = putInlineEvidence(runTr1, "ev-train-1", "TRAIN_SECRET_ANSWER_OK");
        String resVal1 = putInlineEvidence(runVal1, "ev-val-1", "VAL_HIDDEN_ANSWER_XYZ");
        String resTe1 = putInlineEvidence(runTe1, "ev-test-1", "TEST_HIDDEN_ANSWER_QQQ");
        String resTr2 = putInlineEvidence(runTr2, "ev-train2-1", "OTHER_EXP_TRAIN_TEXT");

        // Optimizer own experiment trimmed context: no suite/case structure
        String optViewStr = rsiGet("/internal/v1/rsi/experiments/" + e1.id(), opt1, 200);
        JsonNode optView = parse(optViewStr);
        assertThat(optView.path("policyId").asText()).isEqualTo("policy.paper-wikiskill");
        assertThat(optView.path("experimentId").asText()).isEqualTo(e1.id());
        assertThat(optView.has("trainSuiteId")).isFalse();
        assertThat(optView.has("valSuiteId")).isFalse();
        assertThat(optView.has("suites")).isFalse();
        assertThat(optViewStr).doesNotContain("caseIds").doesNotContain("expectation").doesNotContain("rubric")
                .doesNotContain("VAL_HIDDEN_ANSWER_XYZ");
        rsiGet("/internal/v1/rsi/experiments/" + e2.id(), opt1, 403);

        // Optimizer allowed: own RSI_TRAIN run + evidence -> 200
        rsiGet("/internal/v1/rsi/runs/" + runTr1, opt1, 200);
        String trainEvidence = rsiGet("/internal/v1/rsi/runs/" + runTr1 + "/results/" + resTr1 + "/evidence/ev-train-1", opt1, 200);
        assertThat(trainEvidence).contains("TRAIN_SECRET_ANSWER_OK");

        // Optimizer denied: own VAL / TEST / comparison / other-exp TRAIN -> 403 FORBIDDEN
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runVal1, opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTe1, opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runVal1 + "/results/" + resVal1 + "/evidence/ev-val-1", opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTe1 + "/results/" + resTe1 + "/evidence/ev-test-1", opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTr1 + "/comparison", opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runVal1 + "/comparison", opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTr2, opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTr2 + "/results/" + resTr2 + "/evidence/ev-train2-1", opt1, 403));

        // Optimizer denied on internal writes / queue / run lists
        assertForbidden(rsiPost("/internal/v1/rsi/runs", Map.of("experimentId", e1.id()), opt1, 403));
        assertForbidden(rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/status", Map.of("targetStatus", "RUNNING"), opt1, 403));
        assertForbidden(rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/rounds", Map.of("roundNo", 1), opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/queue", opt1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/experiments/" + e1.id() + "/runs", opt1, 403));

        // rsitok on /api/v1/admin/** with forged admin headers -> always 403
        Map<String, String> forged = new LinkedHashMap<>();
        forged.put("Authorization", "Bearer " + opt1);
        forged.put("X-Paper-Agent-User", "admin");
        forged.put("X-Paper-Agent-Role", "ADMIN");
        String f1 = bodyWithAuth(get("/api/v1/admin/rsi-experiments"), null, 403, forged);
        assertForbidden(f1);
        bodyWithAuth(get("/api/v1/admin/rsi-experiments/" + e1.id()), null, 403, forged);
        bodyWithAuth(get("/api/v1/admin/benchmark-runs"), null, 403, forged);
        bodyWithAuth(get("/api/v1/admin/benchmark-runs/" + runTr1 + "/results/" + resTr1 + "/evidence/ev-train-1"), null, 403, forged);
        bodyWithAuth(post("/api/v1/admin/rsi-experiments/" + e1.id() + "/tokens"), "{}", 403, forged);
        // Also valid RUNNER rsitok on admin path -> 403
        Map<String, String> forgedRunner = new LinkedHashMap<>(forged);
        forgedRunner.put("Authorization", "Bearer " + r1);
        bodyWithAuth(get("/api/v1/admin/rsi-experiments/" + e1.id()), null, 403, forgedRunner);

        // Worker token / bare headers / bad format on internal -> 401
        assertThat(parse(rsiGet("/internal/v1/rsi/queue", WORKER_TOKEN, 401)).path("code").asText()).isEqualTo("UNAUTHENTICATED");
        bodyWithAuth(get("/internal/v1/rsi/queue"), null, 401, adminHeaders());
        assertThat(parse(rsiGet("/internal/v1/rsi/queue", "rsitok.bad.segment", 401)).path("code").asText()).isEqualTo("UNAUTHENTICATED");

        // RSI_RUNNER boundaries and queue projection
        ExpContext queuedE3 = newExperiment("perm-e3-queued");
        JsonNode queueOut = parse(rsiGet("/internal/v1/rsi/queue", r1, 200));
        assertThat(queueOut.path("items").size()).isGreaterThanOrEqualTo(1);
        JsonNode firstItem = queueOut.path("items").get(0);
        assertThat(firstItem.size()).isEqualTo(2);
        assertThat(firstItem.has("id") && firstItem.has("createdAt")).isTrue();
        assertForbidden(rsiGet("/internal/v1/rsi/experiments/" + e2.id(), r1, 403));
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTr2, r1, 403));
        String r3 = mintToken(queuedE3.id(), "RSI_RUNNER");
        assertForbidden(rsiGet("/internal/v1/rsi/runs/" + runTr1, r3, 403));

        // Runner comparison view has modelParametersHash & 5-state counts and no reason/expectation/case text
        String compStr = rsiGet("/internal/v1/rsi/runs/" + runVal1 + "/comparison", r1, 200);
        JsonNode comp = parse(compStr);
        assertThat(comp.path("runPurpose").asText()).isEqualTo("RSI_VAL");
        assertThat(comp.path("modelParametersHash").asText()).hasSize(64);
        assertThat(comp.path("modelFingerprint").asText()).hasSize(64);
        assertThat(comp.path("outcomeCounts").size()).isEqualTo(5);
        assertThat(comp.has("cases") || comp.has("caseResults")).isTrue();
        assertThat(comp.has("reason")).isFalse();
        JsonNode caseArr = comp.has("cases") ? comp.path("cases") : comp.path("caseResults");
        for (JsonNode c : caseArr) {
            assertThat(c.has("reason")).isFalse();
            assertThat(c.has("expectation")).isFalse();
        }
        assertThat(compStr).doesNotContain("VAL_HIDDEN_ANSWER_XYZ");
    }

    private void assertForbidden(String body) throws Exception {
        JsonNode n = parse(body);
        assertThat(n.path("code").asText()).isEqualTo("FORBIDDEN");
    }

    private String acceptBaselineRun(String expId, String suiteId, int roundNo, String releaseId, String idem, String token, int expect) throws Exception {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("experimentId", expId);
        b.put("benchmarkSuiteId", suiteId);
        b.put("rsiRoundNo", roundNo);
        b.put("agentReleaseId", releaseId);
        b.put("idempotencyKey", idem);
        String res = rsiPost("/internal/v1/rsi/runs", b, token, expect);
        JsonNode n = parse(res);
        return n.path("runId").asText(n.path("id").asText());
    }

    private String putInlineEvidence(String runId, String evId, String text) {
        String resultId = jdbc.queryForObject("SELECT id FROM benchmark_results WHERE run_id=? ORDER BY id LIMIT 1", String.class, runId);
        jdbc.update("UPDATE benchmark_results SET evidence_json = ? WHERE id = ?",
                "[{\"evidenceId\":\"" + evId + "\",\"type\":\"LOG\",\"summary\":\"" + text + "\"}]", resultId);
        return resultId;
    }

    @Test
    void workerClaimPurposesIsolateRegularAndRsiQueuesAndRunPurposeFilter() throws Exception {
        ExpContext ctx = newExperiment("claim-ctx");
        String runner = mintToken(ctx.id(), "RSI_RUNNER");
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);
        String trRun = acceptBaselineRun(ctx.id(), ctx.train().suiteId(), 1, ctx.baseReleaseId(), "claim-tr-1", runner, 202);
        String vaRun = acceptBaselineRun(ctx.id(), ctx.val().suiteId(), 0, ctx.baseReleaseId(), "claim-va-1", runner, 202);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), runner, 200);
        String teRun = acceptBaselineRun(ctx.id(), ctx.test().suiteId(), 0, ctx.baseReleaseId(), "claim-te-1", runner, 202);

        // Public REGRESSION run
        SuiteFixture regSuite = defaultRsiSuite("REGRESSION", "REG", 2);
        String regCreated = adminPost("/api/v1/admin/benchmark-runs", Map.of("agentReleaseId", ctx.baseReleaseId(), "modelDeploymentId", ctx.modelId(), "benchmarkSuiteId", regSuite.suiteId(), "idempotencyKey", "reg-claim-1"), 202);
        String regRun = parse(regCreated).path("runId").asText();

        // Empty array and illegal values rejected 422 INVALID_RUN_PURPOSE
        assertThat(parse(workerPost("/internal/v1/executor/runs/claim", Map.of("workerId", "w-bad", "claimPurposes", List.of()), WORKER_TOKEN, 422)).path("code").asText()).isEqualTo("INVALID_RUN_PURPOSE");
        assertThat(parse(workerPost("/internal/v1/executor/runs/claim", Map.of("workerId", "w-bad", "claimPurposes", List.of("PAPER_TRAIN")), WORKER_TOKEN, 422)).path("code").asText()).isEqualTo("INVALID_RUN_PURPOSE");

        // Regular worker default (omitted claimPurposes) only claims REGRESSION
        String regClaim = workerPost("/internal/v1/executor/runs/claim", Map.of("workerId", "w-reg", "maxRuns", 10, "leaseSeconds", 60), WORKER_TOKEN, 200);
        JsonNode regItems = parse(regClaim).path("items");
        assertThat(regItems.size()).isEqualTo(1);
        assertThat(regItems.get(0).path("id").asText(regItems.get(0).path("runId").asText())).isEqualTo(regRun);

        // RSI worker claims all RSI_TRAIN/RSI_VAL/RSI_TEST and nothing else
        String rsiClaim = workerPost("/internal/v1/executor/runs/claim",
                Map.of("workerId", "w-rsi", "maxRuns", 10, "leaseSeconds", 60, "claimPurposes", List.of("RSI_TRAIN", "RSI_VAL", "RSI_TEST")), WORKER_TOKEN, 200);
        JsonNode rsiItems = parse(rsiClaim).path("items");
        assertThat(rsiItems.size()).isEqualTo(3);
        for (JsonNode item : rsiItems) {
            String rid = item.path("id").asText(item.path("runId").asText());
            assertThat(List.of(trRun, vaRun, teRun)).contains(rid);
            assertThat(jdbc.queryForObject("SELECT lease_owner FROM benchmark_runs WHERE id=?", String.class, rid)).isEqualTo("w-rsi");
        }
        assertThat(jdbc.queryForObject("SELECT lease_owner FROM benchmark_runs WHERE id=?", String.class, regRun)).isEqualTo("w-reg");

        // Non-RSI worker cannot steal RSI runs via narrow claimPurposes mixing when already claimed; queue query filter verified
        String regOnlyList = adminGet("/api/v1/admin/benchmark-runs?runPurpose=REGRESSION", 200);
        assertThat(regOnlyList).contains(regRun).doesNotContain(trRun).doesNotContain(vaRun).doesNotContain(teRun);
        String rsiTrainList = adminGet("/api/v1/admin/benchmark-runs?runPurpose=RSI_TRAIN", 200);
        assertThat(rsiTrainList).contains(trRun).doesNotContain(regRun);
    }
}
