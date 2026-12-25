package org.paperagent.platform.web;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.service.RsiBundleService;
import org.paperagent.sandbox.BundleDigests;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import tools.jackson.databind.JsonNode;

import static org.assertj.core.api.Assertions.assertThat;

class RsiRoundPersistFinalizeTest extends AbstractRsiTestSupport {
    private static final Set<String> ALL_FILES = Set.of(
            "bundle.yaml", "agent.yaml", "dependencies.lock", "plugins/paper-instructions/index.js",
            "plugins/paper-instructions/package.json", "plugins/paper-instructions/AGENTS.md",
            "plugins/paper-instructions/prompts/paper-behavior.md");

    @Autowired RsiBundleService bundleService;

    private Map<String, Object> persistBody(int roundNo, String parentV, String candV, boolean accepted, String reasonCode) throws Exception {
        Map<String, Object> sr = new LinkedHashMap<>();
        sr.put("version", 1);
        sr.put("comparable", true);
        sr.put("coverageNotDecreased", true);
        sr.put("zeroRegression", accepted);
        sr.put("passRateImproved", accepted);
        sr.put("candidateFeasible", true);
        sr.put("accepted", accepted);
        sr.put("reasonCode", reasonCode);
        sr.put("executed", true);

        Map<String, Object> d = new LinkedHashMap<>();
        d.put("path", "plugins/paper-instructions/prompts/paper-behavior.md");
        d.put("change", "modify");
        d.put("beforeSha256", "a".repeat(64));
        d.put("afterSha256", "b".repeat(64));
        d.put("beforeBytes", 120);
        d.put("afterBytes", 165);
        d.put("summary", "modify prompt");

        Map<String, Object> b = new LinkedHashMap<>();
        b.put("roundNo", roundNo);
        b.put("parentVersion", parentV);
        b.put("candidateVersion", candV);
        b.put("candidateDiff", accepted ? List.of(d) : List.of());
        b.put("selectorReason", json(sr));
        b.put("selectorReasonCode", reasonCode);
        b.put("status", "COMPLETED");
        b.put("memoryVersion", "mem-" + roundNo);
        b.put("reflectionVersion", "ref-" + roundNo);
        b.put("summary", "round " + roundNo + " persisted");
        b.put("accepted", accepted);
        return b;
    }

    @Test
    void persistRoundValidationUpsertSelectedPointerAndTerminalGuard() throws Exception {
        ExpContext ctx = newExperiment("pr1");
        String runner = mintToken(ctx.id(), "RSI_RUNNER");
        String optimizer = mintToken(ctx.id(), "RSI_OPTIMIZER");
        String baseRel = ctx.baseReleaseId();

        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(1, baseRel, "cand-a", true, "ACCEPTED"), optimizer, 403);

        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);

        Map<String, Object> bad = persistBody(1, baseRel, "cand-a", true, "ACCEPTED");
        bad.put("accepted", false);
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist", bad, runner, 422)).path("code").asText())
                .isEqualTo("INVALID_SELECTOR_REASON");

        Map<String, Object> badJson = persistBody(1, baseRel, "cand-a", true, "ACCEPTED");
        badJson.put("selectorReason", "not-json{");
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist", badJson, runner, 422)).path("code").asText())
                .isEqualTo("INVALID_SELECTOR_REASON");

        String r1 = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(1, baseRel, "cand-111122223333", true, "ACCEPTED"), runner, 200);
        assertThat(parse(r1).path("accepted").asBoolean()).isTrue();
        assertThat(parse(r1).path("selectedRoundNo").asInt()).isEqualTo(1);
        assertThat(parse(r1).path("recorded").asBoolean()).isTrue();

        String r2 = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(2, "cand-111122223333", "cand-444455556666", false, "REGRESSION_ON_PASSED_CASES"), runner, 200);
        assertThat(parse(r2).path("accepted").asBoolean()).isFalse();
        assertThat(parse(r2).path("selectedRoundNo").asInt()).isEqualTo(1);

        String cand3 = "cand-777788889999";
        Map<String, Object> preReg = new LinkedHashMap<>();
        preReg.put("roundNo", 3);
        preReg.put("candidateVersion", cand3);
        preReg.put("parentVersion", "cand-111122223333");
        preReg.put("bundleDigest", "d".repeat(64));
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds", preReg, runner, 201);

        String r3 = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(3, "cand-111122223333", cand3, true, "ACCEPTED"), runner, 200);
        assertThat(parse(r3).path("selectedRoundNo").asInt()).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT bundle_digest FROM rsi_rounds WHERE experiment_id=? AND round_no=3", String.class, ctx.id()))
                .isEqualTo("d".repeat(64));
        assertThat(jdbc.queryForObject("SELECT status FROM rsi_rounds WHERE experiment_id=? AND round_no=3", String.class, ctx.id()))
                .isEqualTo("COMPLETED");

        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(3, "cand-111122223333", "cand-DIFFERENT123", true, "ACCEPTED"), runner, 409)).path("code").asText())
                .isEqualTo("ROUND_CANDIDATE_CONFLICT");

        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist", persistBody(99, baseRel, "c", true, "ACCEPTED"), runner, 422);

        adminPost("/api/v1/admin/rsi-experiments/" + ctx.id() + "/cancel", Map.of("reason", "stop"), 200);
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(1, baseRel, "cand-111122223333", true, "ACCEPTED"), runner, 409)).path("code").asText())
                .isEqualTo("INVALID_RSI_TRANSITION");
    }

    private String acceptRunGeneric(ExpContext ctx, String suiteId, int roundNo, String candidateVersion, String bundleDigest, String runner, String idem) throws Exception {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("experimentId", ctx.id());
        b.put("benchmarkSuiteId", suiteId);
        b.put("rsiRoundNo", roundNo);
        b.put("idempotencyKey", idem);
        if (candidateVersion == null) b.put("agentReleaseId", ctx.baseReleaseId());
        else { b.put("candidateVersion", candidateVersion); b.put("bundleDigest", bundleDigest); }
        return parse(rsiPost("/internal/v1/rsi/runs", b, runner, 202)).path("runId").asText();
    }

    private String uploadCandidateZipAndGetDigest(String expId, String runner, String extraText) throws Exception {
        Path dir = Files.createTempDirectory("r06-cand-tree-");
        writeFile(dir, "bundle.yaml", "bundle: b\n");
        writeFile(dir, "agent.yaml", "agent: a\n");
        writeFile(dir, "dependencies.lock", "lock\n");
        writeFile(dir, "plugins/paper-instructions/index.js", "export const n = 1;\n");
        writeFile(dir, "plugins/paper-instructions/package.json", "{}\n");
        writeFile(dir, "plugins/paper-instructions/AGENTS.md", "# A\n");
        writeFile(dir, "plugins/paper-instructions/prompts/paper-behavior.md", "初始行为 " + extraText + "\n");
        String digest = BundleDigests.computeBundleDigest(dir);
        byte[] zip = RsiBundleService.buildCanonicalZipFromDir(dir, ALL_FILES);
        var req = MockMvcRequestBuilders.multipart("/internal/v1/rsi/bundles")
                .file(new MockMultipartFile("bundle", "b.zip", "application/zip", zip))
                .param("experimentId", expId)
                .header("Authorization", "Bearer " + runner);
        var res = mvc.perform(req).andReturn().getResponse();
        assertThat(res.getStatus()).as("bundle upload: %s", res.getContentAsString()).isEqualTo(201);
        return digest;
    }

    private ExpContext newExperimentWithSyntheticBase(String tag) throws Exception {
        Path dir = Files.createTempDirectory("r06-realbase-" + tag);
        writeFile(dir, "bundle.yaml", "bundle: b\n");
        writeFile(dir, "agent.yaml", "agent: a\n");
        writeFile(dir, "dependencies.lock", "lock\n");
        writeFile(dir, "plugins/paper-instructions/index.js", "export const n = 1;\n");
        writeFile(dir, "plugins/paper-instructions/package.json", "{}\n");
        writeFile(dir, "plugins/paper-instructions/AGENTS.md", "# A\n");
        writeFile(dir, "plugins/paper-instructions/prompts/paper-behavior.md", "初始行为\n");
        String realBaseDigest = BundleDigests.computeBundleDigest(dir);
        byte[] baseZip = RsiBundleService.buildCanonicalZipFromDir(dir, ALL_FILES);

        String rid = "rel-r06b-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", rid);
        manifest.put("version", "0.9.0-" + UUID.randomUUID().toString().substring(0, 6));
        manifest.put("bundleDigest", realBaseDigest);
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", List.of("QA", "CITATION_CHECK", "TASK"));
        manifest.put("contractVersion", "1.0");
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = org.paperagent.platform.service.CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        java.security.Signature sig = java.security.Signature.getInstance("SHA384withECDSAinP1363Format");
        sig.initSign(TEST_KEY.getPrivate());
        sig.update(canonical.getBytes(StandardCharsets.UTF_8));
        String signature = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(sig.sign());
        adminPost("/api/v1/admin/agents/paper-agent/releases", Map.of("manifest", manifest, "signature", signature), 201);
        bundleService.seedBaselineBundle(realBaseDigest, baseZip);

        String md = modelId();
        SuiteFixture tr = defaultRsiSuite("RSI_TRAIN", "FTR", 2);
        SuiteFixture va = defaultRsiSuite("RSI_VAL", "FVA", 4);
        SuiteFixture te = defaultRsiSuite("RSI_TEST", "FTE", 4);
        String res = adminPost("/api/v1/admin/rsi-experiments",
                defaultExpBody(rid, md, tr.suiteId(), va.suiteId(), te.suiteId()), 202);
        String expId = parse(res).path("id").asText();
        return new ExpContext(expId, rid, md, tr, va, te);
    }

    private void seedSyntheticBaselineRef() throws Exception {
        Path dir = Files.createTempDirectory("r06-base-tree-");
        writeFile(dir, "bundle.yaml", "bundle: b\n");
        writeFile(dir, "agent.yaml", "agent: a\n");
        writeFile(dir, "dependencies.lock", "lock\n");
        writeFile(dir, "plugins/paper-instructions/index.js", "export const n = 1;\n");
        writeFile(dir, "plugins/paper-instructions/package.json", "{}\n");
        writeFile(dir, "plugins/paper-instructions/AGENTS.md", "# A\n");
        writeFile(dir, "plugins/paper-instructions/prompts/paper-behavior.md", "初始行为\n");
        byte[] baseZip = RsiBundleService.buildCanonicalZipFromDir(dir, ALL_FILES);
        bundleService.seedBaselineBundle("a".repeat(64), baseZip);
    }

    private static void writeFile(Path root, String rel, String content) throws Exception {
        Path p = root.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, content, StandardCharsets.UTF_8);
    }

    private void setRunOutcomes(String runId, String status, int passed, int failed, int pending, int notRun) {
        List<String> ids = jdbc.queryForList("SELECT id FROM benchmark_results WHERE run_id=? ORDER BY id LIMIT " + (passed + failed + pending + notRun), String.class, runId);
        int idx = 0;
        for (int i = 0; i < passed; i++) jdbc.update("UPDATE benchmark_results SET verdict='PASSED', auto_verdict='PASSED' WHERE id=?", ids.get(idx++));
        for (int i = 0; i < failed; i++) jdbc.update("UPDATE benchmark_results SET verdict='FAILED', auto_verdict='FAILED' WHERE id=?", ids.get(idx++));
        for (int i = 0; i < pending; i++) jdbc.update("UPDATE benchmark_results SET verdict='PENDING_REVIEW', auto_verdict='PENDING_REVIEW' WHERE id=?", ids.get(idx++));
        for (int i = 0; i < notRun; i++) jdbc.update("UPDATE benchmark_results SET verdict='NOT_RUN', auto_verdict='NOT_RUN' WHERE id=?", ids.get(idx++));
        jdbc.update("UPDATE benchmark_runs SET status=?, finished_at=CASE WHEN ? IN ('COMPLETED','FAILED','CANCELLED') THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id=?",
                status, status, runId);
    }

    @SuppressWarnings("unchecked")
    private String cloneTestRunAsCandidate(String srcBaselineRunId, String newRunId, String candidateVersion, String bundleDigest) {
        Map<String, Object> src = new LinkedHashMap<>(jdbc.queryForMap("SELECT * FROM benchmark_runs WHERE id=?", srcBaselineRunId));
        Map<String, Object> row = new LinkedHashMap<>(src);
        row.put("id", newRunId);
        row.put("agent_release_id", null);
        row.put("candidate_version", candidateVersion);
        row.put("lease_owner", null);
        row.put("lease_expires_at", null);
        row.put("idempotency_key", "clone-" + newRunId);
        row.put("request_digest", null);
        // Recompute manifest bundleDigest & candidateVersion for consistency? Keep manifest untouched for outcome aggregation only.
        StringBuilder cols = new StringBuilder();
        StringBuilder qs = new StringBuilder();
        List<Object> args = new ArrayList<>();
        for (Map.Entry<String, Object> e : row.entrySet()) {
            if (cols.length() > 0) { cols.append(", "); qs.append(", "); }
            cols.append(e.getKey());
            qs.append("?");
            args.add(e.getValue());
        }
        jdbc.update("INSERT INTO benchmark_runs (" + cols + ") VALUES (" + qs + ")", args.toArray());
        // Clone results rows from source baseline run using full column maps
        List<Map<String, Object>> srcResults = jdbc.queryForList("SELECT * FROM benchmark_results WHERE run_id=?", srcBaselineRunId);
        for (Map<String, Object> sr : srcResults) {
            Map<String, Object> rrow = new LinkedHashMap<>(sr);
            rrow.put("id", "res-" + UUID.randomUUID().toString().replace("-", "").substring(0, 24));
            rrow.put("run_id", newRunId);
            StringBuilder c2 = new StringBuilder(), q2 = new StringBuilder();
            List<Object> a2 = new ArrayList<>();
            for (Map.Entry<String, Object> e : rrow.entrySet()) {
                if (c2.length() > 0) { c2.append(", "); q2.append(", "); }
                c2.append(e.getKey());
                q2.append("?");
                a2.add(e.getValue());
            }
            jdbc.update("INSERT INTO benchmark_results (" + c2 + ") VALUES (" + q2 + ")", a2.toArray());
        }
        return newRunId;
    }

    @Test
    void finalizeCompleteBranchComputesRealTestDeltaValDeltaAndLiveIndependentTest() throws Exception {
        ExpContext ctx = newExperimentWithSyntheticBase("fin1");
        jdbc.update("UPDATE rsi_experiments SET target_scope='{\"prompt\":true,\"skills\":[]}' WHERE id=?", ctx.id());
        String runner = mintToken(ctx.id(), "RSI_RUNNER");
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);

        String cand1Digest = uploadCandidateZipAndGetDigest(ctx.id(), runner, "R1晋级改动");
        String cand1Version = "cand-" + cand1Digest.substring(0, 16);
        Map<String, Object> rb = new LinkedHashMap<>();
        rb.put("roundNo", 1); rb.put("candidateVersion", cand1Version); rb.put("parentVersion", ctx.baseReleaseId()); rb.put("bundleDigest", cand1Digest);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds", rb, runner, 201);

        String baseValRun = acceptRunGeneric(ctx, ctx.val().suiteId(), 0, null, null, runner, "fv-base");
        setRunOutcomes(baseValRun, "COMPLETED", 2, 2, 0, 0);
        String candValRun = acceptRunGeneric(ctx, ctx.val().suiteId(), 1, cand1Version, cand1Digest, runner, "fv-cand1");
        setRunOutcomes(candValRun, "COMPLETED", 3, 1, 0, 0);

        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(1, ctx.baseReleaseId(), cand1Version, true, "ACCEPTED"), runner, 200);

        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), runner, 200);

        JsonNode beforeDetail = parse(adminGet("/api/v1/admin/rsi-experiments/" + ctx.id(), 200));
        assertThat(beforeDetail.path("independentTest").path("testDelta").isNull()).isTrue();

        String h0TestRun = acceptRunGeneric(ctx, ctx.test().suiteId(), 0, null, null, runner, "ft-h0");
        String htTestRun = cloneTestRunAsCandidate(h0TestRun, "RUN-HTCAND000001", cand1Version, cand1Digest);
        // Persist candidate manifest properly via real internal intake on a separate suite id? Use acceptRun with registered round on candidate test run via direct service insert:
        setRunOutcomes(h0TestRun, "COMPLETED", 1, 3, 0, 0);
        setRunOutcomes(htTestRun, "COMPLETED", 3, 1, 0, 0);

        // Wrong runId purpose (val run id) -> 422 RSI_RUN_PURPOSE_MISMATCH
        assertThat(parse(rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/finalize",
                Map.of("stopReason", "MAX_ROUNDS", "testH0RunId", candValRun), runner, 422)).path("code").asText())
                .isEqualTo("RSI_RUN_PURPOSE_MISMATCH");

        String finRes = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/finalize", Map.of(
                "stopReason", "MAX_ROUNDS", "testH0RunId", h0TestRun, "testHtRunId", htTestRun), runner, 200);
        JsonNode fj = parse(finRes);
        assertThat(fj.path("executionStatus").asText()).isEqualTo("COMPLETED");
        assertThat(fj.path("adoptionStatus").asText()).isEqualTo("CANDIDATE_READY");
        assertThat(fj.path("status").asText()).isEqualTo("CANDIDATE_READY");
        assertThat(fj.path("testDelta").asDouble()).isEqualTo(50.0);
        assertThat(fj.path("valDelta").asDouble()).isEqualTo(25.0);
        assertThat(fj.path("testCompleted").asBoolean()).isTrue();
        assertThat(fj.path("selectedRoundNo").asInt()).isEqualTo(1);

        JsonNode detail = parse(adminGet("/api/v1/admin/rsi-experiments/" + ctx.id(), 200));
        JsonNode it = detail.path("independentTest");
        assertThat(it.path("testDelta").asDouble()).isEqualTo(50.0);
        assertThat(it.path("valDelta").asDouble()).isEqualTo(25.0);
        assertThat(it.path("hTEqualsH0").asBoolean()).isFalse();
        assertThat(it.path("h0").path("runId").asText()).isEqualTo(h0TestRun);
        assertThat(it.path("ht").path("runId").asText()).isEqualTo(htTestRun);
        assertThat(it.path("cases").size()).isEqualTo(ctx.test().caseIds().size());
        assertThat(detail.path("adoptionStatus").asText()).isEqualTo("CANDIDATE_READY");
        assertThat(detail.path("status").asText()).isEqualTo("CANDIDATE_READY");
        assertThat(detail.path("usage").path("usedCaseExecutions").asInt()).isGreaterThan(0);

        Path specSchema = Path.of("..", "..", "..", "specs", "011-rsi-multiround-independent-test", "contracts", "independent-test.schema.json");
        String specSchemaText = Files.readString(specSchema, StandardCharsets.UTF_8);
        List<String> errors = new ArrayList<>();
        JsonSchemaAssert.validate(it, parse(specSchemaText), "$", errors);
        assertThat(errors).as("independentTest schema errors: %s", errors).isEmpty();

        String finAgain = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/finalize", Map.of(
                "stopReason", "MAX_ROUNDS", "testH0RunId", h0TestRun, "testHtRunId", htTestRun), runner, 200);
        assertThat(parse(finAgain).path("testDelta").asDouble()).isEqualTo(50.0);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(2, cand1Version, "cand-xxx", false, "PASS_RATE_NOT_IMPROVED"), runner, 409);
    }

    @Test
    void finalizeIncompleteBranchAndH0EqualsH0ScenarioAndAllowFromRunning() throws Exception {
        ExpContext ctx = newExperiment("inc1");
        String runner = mintToken(ctx.id(), "RSI_RUNNER");
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), runner, 200);
        String h0Run = acceptRunGeneric(ctx, ctx.test().suiteId(), 0, null, null, runner, "inc-h0");
        setRunOutcomes(h0Run, "COMPLETED", 2, 2, 0, 0);
        rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/rounds/persist",
                persistBody(1, ctx.baseReleaseId(), "cand-selected-1", true, "ACCEPTED"), runner, 200);
        String htRunId = cloneTestRunAsCandidate(h0Run, "RUN-HTPENDING0001", "cand-selected-1", "c".repeat(64));
        List<String> copyRes = jdbc.queryForList("SELECT id FROM benchmark_results WHERE run_id=? ORDER BY id", String.class, htRunId);
        setRunOutcomes(htRunId, "COMPLETED", 1, 2, 1, 0);

        String resInc = rsiPost("/internal/v1/rsi/experiments/" + ctx.id() + "/finalize", Map.of(
                "stopReason", "MAX_ROUNDS", "testH0RunId", h0Run, "testHtRunId", htRunId), runner, 200);
        JsonNode ij = parse(resInc);
        assertThat(ij.path("executionStatus").asText()).isEqualTo("COMPLETED_INCOMPLETE_TEST");
        assertThat(ij.path("adoptionStatus").asText()).isEqualTo("NONE");
        assertThat(ij.path("testDelta").isNull()).isTrue();
        assertThat(ij.path("testCompleted").asBoolean()).isFalse();

        JsonNode detailInc = parse(adminGet("/api/v1/admin/rsi-experiments/" + ctx.id(), 200));
        assertThat(detailInc.path("independentTest").path("testIncomplete").asBoolean()).isTrue();
        assertThat(detailInc.path("independentTest").path("testDelta").isNull()).isTrue();
        assertThat(detailInc.path("independentTest").path("warning").asText()).contains("独立测试验证未完成");

        ExpContext ctx2 = newExperiment("eqh0");
        String r2 = mintToken(ctx2.id(), "RSI_RUNNER");
        rsiPost("/internal/v1/rsi/experiments/" + ctx2.id() + "/status", Map.of("targetStatus", "RUNNING"), r2, 200);
        rsiPost("/internal/v1/rsi/experiments/" + ctx2.id() + "/rounds/persist",
                persistBody(1, ctx2.baseReleaseId(), ctx2.baseReleaseId(), false, "NO_EFFECTIVE_CHANGE"), r2, 200);
        rsiPost("/internal/v1/rsi/experiments/" + ctx2.id() + "/status", Map.of("targetStatus", "INDEPENDENT_TESTING"), r2, 200);
        String sameTestRun = acceptRunGeneric(ctx2, ctx2.test().suiteId(), 0, null, null, r2, "same-test-run");
        setRunOutcomes(sameTestRun, "COMPLETED", 2, 2, 0, 0);
        jdbc.update("UPDATE rsi_experiments SET execution_status='RUNNING' WHERE id=?", ctx2.id());
        String fin2 = rsiPost("/internal/v1/rsi/experiments/" + ctx2.id() + "/finalize", Map.of(
                "stopReason", "ITERATION_BUDGET_RESERVE", "allowFromRunning", true, "testH0RunId", sameTestRun), r2, 200);
        JsonNode f2 = parse(fin2);
        assertThat(f2.path("executionStatus").asText()).isEqualTo("COMPLETED");
        assertThat(f2.path("adoptionStatus").asText()).isEqualTo("CANDIDATE_READY");
        assertThat(f2.path("testDelta").asDouble()).isEqualTo(0.0);
        assertThat(f2.path("selectedRoundNo").isNull()).isTrue();

        JsonNode det2 = parse(adminGet("/api/v1/admin/rsi-experiments/" + ctx2.id(), 200));
        assertThat(det2.path("independentTest").path("hTEqualsH0").asBoolean()).isTrue();
        assertThat(det2.path("independentTest").path("h0").path("runId").asText()).isEqualTo(sameTestRun);
        assertThat(det2.path("independentTest").path("ht").path("runId").asText()).isEqualTo(sameTestRun);
        assertThat(det2.path("independentTest").path("testDelta").asDouble()).isEqualTo(0.0);
        assertThat(det2.path("selectedCandidate").isNull()).isTrue();

        String opt3 = mintToken(ctx.id(), "RSI_OPTIMIZER");
        // Optimizer finalize on completed experiment -> 403 role check
        rsiPost("/internal/v1/rsi/experiments/" + ctx2.id() + "/finalize", Map.of("stopReason", "MAX_ROUNDS"), opt3, 403);
    }
}
