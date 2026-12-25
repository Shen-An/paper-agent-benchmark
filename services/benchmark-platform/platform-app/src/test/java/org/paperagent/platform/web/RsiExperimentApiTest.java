package org.paperagent.platform.web;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import tools.jackson.databind.JsonNode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

class RsiExperimentApiTest extends AbstractRsiTestSupport {

    @Test
    void uc01AdmissionMatrixAndIdempotency() throws Exception {
        String rel = releaseId();
        String md = modelId();
        SuiteFixture tr = defaultRsiSuite("RSI_TRAIN", "TR", 2);
        SuiteFixture va = defaultRsiSuite("RSI_VAL", "VA", 4);
        SuiteFixture te = defaultRsiSuite("RSI_TEST", "TE", 4);

        Map<String, Object> body = defaultExpBody(rel, md, tr.suiteId(), va.suiteId(), te.suiteId());
        body.put("idempotencyKey", "exp-idem-001");
        String created = adminPost("/api/v1/admin/rsi-experiments", body, 202);
        JsonNode cj = parse(created);
        String expId = cj.path("id").asText();
        assertThat(expId).startsWith("RSI-");
        assertThat(cj.path("executionStatus").asText()).isEqualTo("QUEUED");
        assertThat(cj.path("adoptionStatus").asText()).isEqualTo("NONE");
        assertThat(cj.path("status").asText()).isEqualTo("QUEUED");
        assertThat(cj.path("selectedRoundNo").isNull()).isTrue();
        assertThat(cj.path("policyId").asText()).isEqualTo("policy.paper-wikiskill");
        assertThat(cj.path("budget").path("hardReserveTestCases").asInt()).isEqualTo(8);
        assertThat(cj.path("budget").path("maxRounds").asInt()).isEqualTo(3);

        String again = adminPost("/api/v1/admin/rsi-experiments", body, 200);
        assertThat(parse(again).path("id").asText()).isEqualTo(expId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM rsi_experiments WHERE deleted_at IS NULL", Integer.class)).isEqualTo(1);

        Map<String, Object> changed = new LinkedHashMap<>(body);
        changed.put("policyId", "policy.other");
        String conflict = adminPost("/api/v1/admin/rsi-experiments", changed, 409);
        assertThat(parse(conflict).path("code").asText()).isEqualTo("IDEMPOTENCY_CONFLICT");

        // Same suiteId reused across two slots
        Map<String, Object> dupSlot = new LinkedHashMap<>(body);
        dupSlot.remove("idempotencyKey");
        dupSlot.put("valSuiteId", tr.suiteId());
        String dupRes = adminPost("/api/v1/admin/rsi-experiments", dupSlot, 422);
        assertThat(parse(dupRes).path("code").asText()).isEqualTo("RSI_SUITE_OVERLAP");
        assertThat(parse(dupRes).path("overlappingCaseKeys").size()).isEqualTo(2);

        // Cross-set same caseKey different version / ID (create a second APPROVED version row v2 sharing case_key)
        String sharedKey = tr.caseKeys().get(0);
        String srcId = tr.caseIds().get(0);
        String v2Id = sharedKey + "@v2";
        jdbc.update("INSERT INTO benchmark_cases (id, case_key, version, title, case_type, status, corpus_rev, source_refs, prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason, created_at, updated_at, deleted_at) SELECT ?, case_key, 'v2', title, case_type, 'APPROVED', corpus_rev, source_refs, prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL FROM benchmark_cases WHERE id = ?",
                v2Id, srcId);
        String otherFresh = "VA-other-" + java.util.UUID.randomUUID().toString().substring(0, 8);
        String otherCaseBody = adminPost("/api/v1/admin/benchmark-cases", Map.of("caseKey", otherFresh, "title", "other", "kind", "QA", "corpusRevisionId", REV, "input", "q", "expectation", Map.of("requiredKeywords", List.of("答案")), "rubric", "r"), 201);
        String otherId = parse(otherCaseBody).path("benchmarkCaseId").asText();
        adminPost("/api/v1/admin/benchmark-cases/" + otherId + "/submit", Map.of(), 200);
        bodyWithAuth(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/v1/admin/benchmark-cases/" + otherId + "/review"), "{\"decision\":\"APPROVED\"}", 200, adminHeaders());
        String draftV = parse(adminPost("/api/v1/admin/benchmark-suites", Map.of("name", "va-overlap-" + java.util.UUID.randomUUID().toString().substring(0, 5)), 201)).path("benchmarkSuiteId").asText();
        String pubV = parse(adminPost("/api/v1/admin/benchmark-suites/" + draftV + "/versions", Map.of("purpose", "RSI_VAL", "corpusRevisionId", REV, "caseIds", List.of(v2Id, otherId), "compatibleAgents", List.of("paper-agent")), 201)).path("benchmarkSuiteId").asText();
        Map<String, Object> overlapBody = new LinkedHashMap<>(body);
        overlapBody.put("valSuiteId", pubV);
        String ovRes = adminPost("/api/v1/admin/rsi-experiments", overlapBody, 422);
        assertThat(parse(ovRes).path("code").asText()).isEqualTo("RSI_SUITE_OVERLAP");
        assertThat(parse(ovRes).path("overlappingCaseKeys").toString()).contains(sharedKey);

        // Wrong purpose TRAIN rejected (regression purpose too)
        SuiteFixture wrongPurpose = publishSuite("TRAIN", "TP", keys("TP", 2));
        Map<String, Object> wp = new LinkedHashMap<>(body);
        wp.put("trainSuiteId", wrongPurpose.suiteId());
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", wp, 422)).path("code").asText()).isEqualTo("AGENT_SUITE_INCOMPATIBLE");

        // Bad base release
        Map<String, Object> badRel = new LinkedHashMap<>(body);
        badRel.put("baseReleaseId", "rel-missing");
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", badRel, 422)).path("code").asText()).isEqualTo("AGENT_SUITE_INCOMPATIBLE");

        // targetScope validation
        Map<String, Object> badScope = new LinkedHashMap<>(body);
        badScope.put("targetScope", Map.of("prompt", false, "skills", List.of()));
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", badScope, 422)).path("code").asText()).isEqualTo("INVALID_TARGET_SCOPE");
        badScope.put("targetScope", Map.of("prompt", true, "skills", List.of("bad/../skill")));
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", badScope, 422)).path("code").asText()).isEqualTo("INVALID_TARGET_SCOPE");
        badScope.put("targetScope", Map.of("prompt", true, "skills", List.of("dup-skill", "dup-skill")));
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", badScope, 422)).path("code").asText()).isEqualTo("INVALID_TARGET_SCOPE");

        // guardCaseIds outside validation set
        Map<String, Object> badGuard = new LinkedHashMap<>(body);
        badGuard.put("guardCaseIds", List.of(tr.caseIds().get(0)));
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", badGuard, 422)).path("code").asText()).isEqualTo("AGENT_SUITE_INCOMPATIBLE");
        Map<String, Object> goodGuard = new LinkedHashMap<>(body);
        goodGuard.remove("idempotencyKey");
        goodGuard.put("guardCaseIds", List.of(va.caseIds().get(0)));
        goodGuard.put("regressionTolerance", 0);
        adminPost("/api/v1/admin/rsi-experiments", goodGuard, 202);

        // Budget insufficient + extensions surfaced
        Map<String, Object> lowBudget = new LinkedHashMap<>(body);
        lowBudget.put("budget", Map.of("maxRounds", 2, "caseExecutionLimit", 10));
        String bRes = adminPost("/api/v1/admin/rsi-experiments", lowBudget, 422);
        assertThat(parse(bRes).path("code").asText()).isEqualTo("RSI_BUDGET_INSUFFICIENT");
        assertThat(parse(bRes).path("hardReserveCases").asInt()).isEqualTo(8);
        assertThat(parse(bRes).path("requiredCaseExecutions").asInt()).isEqualTo(4 + (2 + 4) + 8);
        lowBudget.put("budget", Map.of("maxRounds", 2, "caseExecutionLimit", 100, "evaluationRuns", 2));
        assertThat(parse(adminPost("/api/v1/admin/rsi-experiments", lowBudget, 422)).path("code").asText()).isEqualTo("RSI_BUDGET_INSUFFICIENT");

        // Public unauthenticated creation rejected
        String unauth = bodyWithAuth(post("/api/v1/admin/rsi-experiments"), json(body), 401, Map.of());
        assertThat(parse(unauth).path("code").asText()).isEqualTo("UNAUTHENTICATED");
    }

    @Test
    void uc02InternalRunIntakeManifestSchemaIdempotencyAndPublicGuards() throws Exception {
        ExpContext ctx = newExperiment("exp-intake-01");
        String runner = mintToken(ctx.id(), "RSI_RUNNER");

        // QUEUED experiment rejects new runs
        Map<String, Object> trainReq = new LinkedHashMap<>();
        trainReq.put("experimentId", ctx.id());
        trainReq.put("benchmarkSuiteId", ctx.train().suiteId());
        trainReq.put("rsiRoundNo", 1);
        trainReq.put("agentReleaseId", ctx.baseReleaseId());
        trainReq.put("runPurpose", "RSI_TEST"); // spoofed purpose must be ignored
        trainReq.put("idempotencyKey", "run-idem-1");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", trainReq, runner, 409)).path("code").asText()).isEqualTo("INVALID_RSI_TRANSITION");

        // Start experiment
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);

        String createdRun = rsiPost("/internal/v1/rsi/runs", trainReq, runner, 202);
        JsonNode runNode = parse(createdRun);
        String runId = runNode.path("runId").asText(runNode.path("id").asText());
        assertThat(runId).isNotBlank();
        assertThat(jdbc.queryForObject("SELECT run_purpose FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo("RSI_TRAIN");
        assertThat(jdbc.queryForObject("SELECT rsi_round_no FROM benchmark_runs WHERE id=?", Integer.class, runId)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT rsi_experiment_id FROM benchmark_runs WHERE id=?", String.class, runId)).isEqualTo(ctx.id());

        String manifestRaw = jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId);
        String hashBefore = sha256Hex(manifestRaw);
        JsonNode manifest = parseJsonColumn(manifestRaw);
        assertThat(manifest.path("schemaVersion").asInt()).isEqualTo(2);
        assertThat(manifest.path("runPurpose").asText()).isEqualTo("RSI_TRAIN");
        assertThat(manifest.path("agent").path("agentReleaseId").asText()).isEqualTo(ctx.baseReleaseId());

        ClassPathResource schemaRes = new ClassPathResource("schemas/rsi-frozen-manifest.schema.json");
        String schemaText = new String(schemaRes.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        List<String> schemaErrors = new ArrayList<>();
        JsonSchemaAssert.validate(manifest, parse(schemaText), "$", schemaErrors);
        assertThat(schemaErrors).as("schema v2 validation errors: %s", schemaErrors).isEmpty();

        // Idempotent retry returns 200 and same runId; different params with same key -> 409
        String again = rsiPost("/internal/v1/rsi/runs", trainReq, runner, 200);
        assertThat(parse(again).path("runId").asText(parse(again).path("id").asText())).isEqualTo(runId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id=?", Integer.class, ctx.id())).isEqualTo(1);
        Map<String, Object> diffReq = new LinkedHashMap<>(trainReq);
        diffReq.put("rsiRoundNo", 2);
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", diffReq, runner, 409)).path("code").asText()).isEqualTo("IDEMPOTENCY_CONFLICT");

        // Subject / round / candidate rules
        Map<String, Object> bothSubject = new LinkedHashMap<>(trainReq);
        bothSubject.put("candidateVersion", "cand-unregistered");
        bothSubject.put("idempotencyKey", "run-idem-both");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", bothSubject, runner, 422)).path("code").asText()).isEqualTo("RSI_SUBJECT_MISMATCH");

        Map<String, Object> candReq = new LinkedHashMap<>();
        candReq.put("experimentId", ctx.id());
        candReq.put("benchmarkSuiteId", ctx.val().suiteId());
        candReq.put("rsiRoundNo", 1);
        candReq.put("candidateVersion", "cand-111122223333");
        candReq.put("bundleDigest", "c".repeat(64));
        candReq.put("idempotencyKey", "run-cand-1");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", candReq, runner, 422)).path("code").asText()).isEqualTo("RSI_CANDIDATE_UNREGISTERED");

        // Register round pre-authorization
        Map<String, Object> roundBody = new LinkedHashMap<>();
        roundBody.put("roundNo", 1);
        roundBody.put("candidateVersion", "cand-111122223333");
        roundBody.put("parentVersion", "v0");
        roundBody.put("bundleDigest", "c".repeat(64));
        roundBody.put("candidateDiff", List.of(Map.of("path", "plugins/paper-instructions/prompts/paper-behavior.md", "change", "modify")));
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds", roundBody, runner, 201);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds", roundBody, runner, 200);
        roundBody.put("candidateVersion", "cand-999999999999");
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds", roundBody, runner, 409)).path("code").asText()).isEqualTo("ROUND_CANDIDATE_CONFLICT");

        // R05: candidate run without uploaded bundle zip returns 422 BUNDLE_ARTIFACT_MISSING and creates no run row
        int runCountBeforeMissing = jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id=?", Integer.class, ctx.id());
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", candReq, runner, 422)).path("code").asText()).isEqualTo("BUNDLE_ARTIFACT_MISSING");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_runs WHERE rsi_experiment_id=?", Integer.class, ctx.id())).isEqualTo(runCountBeforeMissing);

        // Wrong bundleDigest vs round
        Map<String, Object> badDigest = new LinkedHashMap<>(candReq);
        badDigest.put("bundleDigest", "d".repeat(64));
        badDigest.put("idempotencyKey", "run-cand-bad-digest");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", badDigest, runner, 422)).path("code").asText()).isEqualTo("BUNDLE_DIGEST_MISMATCH");

        // Invalid rsiRoundNo and RSI_TEST in RUNNING experiment
        Map<String, Object> testInRunning = new LinkedHashMap<>();
        testInRunning.put("experimentId", ctx.id());
        testInRunning.put("benchmarkSuiteId", ctx.test().suiteId());
        testInRunning.put("rsiRoundNo", 0);
        testInRunning.put("agentReleaseId", ctx.baseReleaseId());
        testInRunning.put("idempotencyKey", "run-test-early");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", testInRunning, runner, 409)).path("code").asText()).isEqualTo("INVALID_RSI_TRANSITION");
        Map<String, Object> badRound = new LinkedHashMap<>(trainReq);
        badRound.put("rsiRoundNo", 0);
        badRound.put("idempotencyKey", "run-bad-round");
        assertThat(parse(rsiPost("/internal/v1/rsi/runs", badRound, runner, 422)).path("code").asText()).isEqualTo("INVALID_RSI_ROUND");

        // Public REGRESSION run list excludes RSI runs; rerun of RSI run rejected
        String publicList = adminGet("/api/v1/admin/benchmark-runs?runPurpose=REGRESSION", 200);
        assertThat(publicList).doesNotContain(runId);
        String listAll = adminGet("/api/v1/admin/benchmark-runs", 200);
        assertThat(listAll).contains(runId);
        assertThat(parse(adminPost("/api/v1/admin/benchmark-runs/" + runId + "/rerun", Map.of(), 422)).path("code").asText()).isEqualTo("AGENT_SUITE_INCOMPATIBLE");
        assertThat(parse(adminPost("/api/v1/admin/benchmark-runs", Map.of("agentReleaseId", ctx.baseReleaseId(), "modelDeploymentId", ctx.modelId(), "benchmarkSuiteId", ctx.train().suiteId()), 422)).path("code").asText()).isEqualTo("AGENT_SUITE_INCOMPATIBLE");

        String afterManifestRaw = jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId);
        assertThat(sha256Hex(afterManifestRaw)).isEqualTo(hashBefore);
        rsiGet("/internal/v1/rsi/runs/" + runId, runner, 200);
        assertThat(sha256Hex(jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId))).isEqualTo(hashBefore);
    }

    @Test
    void uc04AndUc05TransitionsConcurrencyAndCancelCascade() throws Exception {
        ExpContext e1 = newExperiment("exp-conc-1");
        ExpContext e2 = newExperiment("exp-conc-2");
        String t1 = mintToken(e1.id(), "RSI_RUNNER");
        String t2 = mintToken(e2.id(), "RSI_RUNNER");

        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/status", Map.of("targetStatus", "COMPLETED"), t1, 409)).path("code").asText()).isEqualTo("INVALID_RSI_TRANSITION");
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + e1.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), t1, 409)).path("code").asText()).isEqualTo("INVALID_RSI_TRANSITION");

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        List<Integer> codes = java.util.Collections.synchronizedList(new ArrayList<>());
        Future<?> f1 = pool.submit(() -> {
            try { start.await(); codes.add(mvc.perform(post("/internal/v1/rsi/experiments/" + e1.id() + "/status")
                    .header("Authorization", "Bearer " + t1).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                    .content("{\"targetStatus\":\"RUNNING\"}")).andReturn().getResponse().getStatus()); } catch (Exception ex) { codes.add(-1); }
        });
        Future<?> f2 = pool.submit(() -> {
            try { start.await(); codes.add(mvc.perform(post("/internal/v1/rsi/experiments/" + e2.id() + "/status")
                    .header("Authorization", "Bearer " + t2).contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                    .content("{\"targetStatus\":\"RUNNING\"}")).andReturn().getResponse().getStatus()); } catch (Exception ex) { codes.add(-1); }
        });
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        pool.shutdownNow();
        assertThat(codes).containsExactlyInAnyOrder(200, 409);
        String busyCode = jdbc.queryForObject("SELECT id FROM rsi_experiments WHERE execution_status='QUEUED'", String.class);
        assertThat(busyCode).isIn(e1.id(), e2.id());

        // Cancel QUEUED experiment -> immediate CANCELLED, status follows executionStatus
        String qRunner = busyCode.equals(e1.id()) ? t1 : t2;
        rsiPost("/internal/v1/rsi/experiments/" + busyCode + "/status", Map.of("targetStatus", "RUNNING"), qRunner, 409);
        String c1 = adminPost("/api/v1/admin/rsi-experiments/" + busyCode + "/cancel", Map.of("reason", "手动取消排队"), 200);
        assertThat(parse(c1).path("executionStatus").asText()).isEqualTo("CANCELLED");
        assertThat(parse(c1).path("status").asText()).isEqualTo("CANCELLED");
        adminPost("/api/v1/admin/rsi-experiments/" + busyCode + "/cancel", Map.of(), 200);
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + busyCode + "/status", Map.of("targetStatus", "RUNNING"), qRunner, 409)).path("code").asText()).isEqualTo("INVALID_RSI_TRANSITION");

        // Cancel RUNNING experiment with a QUEUED child -> cascade CANCELLED immediately and results kept
        String runningId = busyCode.equals(e1.id()) ? e2.id() : e1.id();
        String runningToken = runningId.equals(e1.id()) ? t1 : t2;
        ExpContext activeCtx = runningId.equals(e1.id()) ? e1 : e2;
        Map<String, Object> runReq = new LinkedHashMap<>();
        runReq.put("experimentId", activeCtx.id());
        runReq.put("benchmarkSuiteId", activeCtx.train().suiteId());
        runReq.put("rsiRoundNo", 1);
        runReq.put("agentReleaseId", activeCtx.baseReleaseId());
        runReq.put("idempotencyKey", "cancel-cascade-run-1");
        String runCreated = rsiPost("/internal/v1/rsi/runs", runReq, runningToken, 202);
        String childRunId = parse(runCreated).path("runId").asText(parse(runCreated).path("id").asText());
        jdbc.update("UPDATE benchmark_results SET verdict='PASSED' WHERE run_id=?", childRunId);
        String resCountBefore = String.valueOf(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_results WHERE run_id=? AND verdict='PASSED'", Integer.class, childRunId));

        String cancelled = adminPost("/api/v1/admin/rsi-experiments/" + activeCtx.id() + "/cancel", Map.of("reason", "手动取消"), 200);
        JsonNode cj = parse(cancelled);
        assertThat(cj.path("executionStatus").asText()).isEqualTo("CANCELLED");
        assertThat(cj.path("adoptionStatus").asText()).isEqualTo("NONE");
        assertThat(cj.path("summary").path("cancelReason").asText()).isEqualTo("手动取消");
        assertThat(jdbc.queryForObject("SELECT status FROM benchmark_runs WHERE id=?", String.class, childRunId)).isEqualTo("CANCELLED");
        assertThat(String.valueOf(jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_results WHERE run_id=? AND verdict='PASSED'", Integer.class, childRunId))).isEqualTo(resCountBefore);
    }

    private static String sha256Hex(String s) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
    }
}
