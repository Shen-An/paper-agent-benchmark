package org.paperagent.platform.service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Pattern;
import org.paperagent.model.ComparisonScope;
import org.paperagent.model.ComparisonScopeSupport;
import org.paperagent.model.ModelChannelException;
import org.paperagent.model.RuntimeProfileSupport;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.domain.RsiExperiment;
import org.paperagent.platform.domain.RsiRound;
import org.paperagent.platform.domain.RunCaseRow;
import org.paperagent.platform.domain.RunJson;
import org.paperagent.platform.domain.RunRecord;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.repository.BenchmarkCaseRepository;
import org.paperagent.platform.repository.BenchmarkResultRepository;
import org.paperagent.platform.repository.BenchmarkRunRepository;
import org.paperagent.platform.repository.BenchmarkSuiteRepository;
import org.paperagent.platform.repository.RsiExperimentRepository;
import org.paperagent.platform.repository.RsiRoundRepository;
import org.paperagent.platform.security.RsiTokenService;
import org.paperagent.platform.web.ApiException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * R04 / 009: RSI experiment admission, state machine, internal run acceptance, queue isolation,
 * rounds pre-registration and role-scoped read models (RSI_RUNNER vs RSI_OPTIMIZER).
 */
@Service
public class RsiExperimentService {
    private static final Logger log = LoggerFactory.getLogger(RsiExperimentService.class);
    private static final Pattern SKILL_NAME = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");
    private static final Pattern POLICY_ID = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");
    private static final Pattern BUNDLE_DIGEST = Pattern.compile("^[0-9a-f]{64}$");
    private static final Set<String> EXECUTION_STATUSES = Set.of(
            "QUEUED", "RUNNING", "INDEPENDENT_TESTING", "COMPLETED", "COMPLETED_INCOMPLETE_TEST",
            "BUDGET_EXHAUSTED", "CANCELLING", "CANCELLED", "FAILED");
    private static final Set<String> ADOPTION_STATUSES = Set.of(
            "NONE", "CANDIDATE_READY", "ADOPTED", "ROLLED_BACK", "SUPERSEDED");
    private static final Set<String> TERMINAL_STATUSES = Set.of(
            "COMPLETED", "COMPLETED_INCOMPLETE_TEST", "BUDGET_EXHAUSTED", "CANCELLED", "FAILED");
    private static final String DEFAULT_POLICY = "policy.paper-wikiskill";

    private final RsiExperimentRepository rsi;
    private final RsiRoundRepository rounds;
    private final BenchmarkRunRepository runs;
    private final BenchmarkResultRepository results;
    private final BenchmarkRunService runService;
    private final AgentRepository agents;
    private final BenchmarkSuiteRepository suites;
    private final ModelDeploymentService modelDeployments;
    private final RsiTokenService tokens;
    private final RsiBundleService bundleService;
    private final ObjectMapper mapper;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final PlatformTransactionManager txManager;
    private final String corpusStoreDir;
    private final int maxActiveExperiments;
    private final int cancelFallbackSeconds;
    private final ReentrantLock slotLock = new ReentrantLock();

    public RsiExperimentService(RsiExperimentRepository rsi, RsiRoundRepository rounds,
                                BenchmarkRunRepository runs, BenchmarkResultRepository results,
                                BenchmarkRunService runService, AgentRepository agents,
                                BenchmarkSuiteRepository suites, BenchmarkCaseRepository cases,
                                ModelDeploymentService modelDeployments, RsiTokenService tokens, RsiBundleService bundleService,
                                ObjectMapper mapper, JdbcTemplate jdbc, Clock clock,
                                PlatformTransactionManager txManager,
                                @Value("${paper-agent.corpus.store-dir:/var/lib/paper-agent/corpora}") String corpusStoreDir,
                                @Value("${paper-agent.rsi.max-active-experiments:1}") int maxActiveExperiments,
                                @Value("${paper-agent.rsi.cancel-fallback-seconds:30}") int cancelFallbackSeconds) {
        this.rsi = rsi;
        this.rounds = rounds;
        this.runs = runs;
        this.results = results;
        this.runService = runService;
        this.agents = agents;
        this.suites = suites;
        this.modelDeployments = modelDeployments;
        this.tokens = tokens;
        this.bundleService = bundleService;
        this.mapper = mapper;
        this.jdbc = jdbc;
        this.clock = clock;
        this.txManager = txManager;
        this.corpusStoreDir = corpusStoreDir;
        this.maxActiveExperiments = Math.max(1, maxActiveExperiments);
        this.cancelFallbackSeconds = Math.max(0, cancelFallbackSeconds);
    }

    public record CreateOutcome(boolean created, Map<String, Object> view) {}
    public record RunCreateOutcome(boolean created, Map<String, Object> view) {}
    public record RoundOutcome(boolean created, Map<String, Object> view) {}

    private static ApiException forbidden() {
        return new ApiException(403, "FORBIDDEN", "无权访问该 RSI 资源");
    }

    private static boolean blank(String v) { return v == null || v.isBlank(); }

    private static String trimToNull(String v) {
        if (v == null) return null;
        String t = v.trim();
        return t.isEmpty() ? null : t;
    }

    private static String str(Map<String, Object> body, String key) {
        if (body == null) return null;
        Object v = body.get(key);
        if (v == null) return null;
        String s = String.valueOf(v).trim();
        return s.isEmpty() ? null : s;
    }

    private static Integer intValue(Object v) {
        if (v == null) return null;
        if (v instanceof Number n) {
            double d = n.doubleValue();
            if (d != Math.rint(d)) return null;
            return n.intValue();
        }
        if (v instanceof String s && !s.isBlank()) {
            try { return Integer.parseInt(s.trim()); } catch (NumberFormatException ex) { return null; }
        }
        return null;
    }

    private static boolean hasValue(Map<String, Object> body, String key) {
        return body != null && body.containsKey(key) && body.get(key) != null;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> asMap(Object value) {
        if (value == null) return null;
        if (value instanceof Map<?, ?> m) return (Map<String, Object>) m;
        if (value instanceof String s && s.trim().startsWith("{")) {
            try {
                JsonNode node = mapper.readTree(s);
                if (node != null && node.isObject()) return mapper.convertValue(node, LinkedHashMap.class);
            } catch (RuntimeException ignored) { }
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    private List<Object> asList(Object value) {
        if (value == null) return null;
        if (value instanceof List<?> list) return (List<Object>) list;
        if (value instanceof String s && s.trim().startsWith("[")) {
            try {
                JsonNode node = mapper.readTree(s);
                if (node != null && node.isArray()) return mapper.convertValue(node, ArrayList.class);
            } catch (RuntimeException ignored) { }
        }
        return null;
    }

    private Map<String, Object> parseObject(String json) {
        if (json == null || json.isBlank()) return new LinkedHashMap<>();
        try {
            JsonNode node = mapper.readTree(json);
            if (node != null && node.isTextual()) {
                String inner = node.asText();
                if (inner.startsWith("{") || inner.startsWith("[")) node = mapper.readTree(inner);
            }
            if (node != null && node.isObject()) return mapper.convertValue(node, LinkedHashMap.class);
        } catch (RuntimeException ignored) { }
        return new LinkedHashMap<>();
    }

    private String json(Object value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (Exception ex) {
            throw new ApiException(500, "INTERNAL_ERROR", "JSON 序列化失败");
        }
    }

    // ------------------------------------------------------------------
    // R06 (011): /rounds/persist, /finalize and live independentTest derivation
    // ------------------------------------------------------------------

    public Map<String, Object> persistRound(String id, Map<String, Object> body, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");

        Integer roundNo = intValue(body.get("roundNo"));
        String parentVersion = str(body, "parentVersion");
        String candidateVersion = str(body, "candidateVersion");
        String selectorReason = body.get("selectorReason") instanceof String s ? s : null;
        String selectorReasonCode = str(body, "selectorReasonCode");
        String status = str(body, "status");
        if (status == null) status = "COMPLETED";

        if (!(body.get("accepted") instanceof Boolean acceptedObj)) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "accepted 必须为布尔值");
        }
        boolean accepted = acceptedObj;

        JsonNode srNode = null;
        if (selectorReason == null || selectorReason.isBlank()) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReason 必须为非空 JSON 字符串");
        }
        try {
            srNode = mapper.readTree(selectorReason);
        } catch (Exception ex) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReason 不是合法 JSON");
        }
        if (srNode == null || !srNode.isObject() || !srNode.has("accepted") || !srNode.get("accepted").isBoolean()) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReason 解析后必须是含布尔 accepted 的对象");
        }
        if (srNode.get("accepted").asBoolean() != accepted) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReason.accepted 与 body.accepted 不一致");
        }
        if (selectorReasonCode == null || selectorReasonCode.isBlank() || selectorReasonCode.length() > 64) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReasonCode 必填且不超过 64 字符");
        }
        if (srNode.has("reasonCode") && srNode.get("reasonCode").isTextual()
                && !selectorReasonCode.equals(srNode.get("reasonCode").asText())) {
            throw new ApiException(422, "INVALID_SELECTOR_REASON", "selectorReasonCode 与 selectorReason.reasonCode 不一致");
        }
        if (roundNo == null || parentVersion == null || candidateVersion == null
                || parentVersion.length() > 64 || candidateVersion.length() > 64
                || !"COMPLETED".equals(status)) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST", "roundNo/parentVersion/candidateVersion/status 参数非法");
        }

        List<Object> diffList = asList(body.get("candidateDiff"));
        if (body.get("candidateDiff") != null && diffList == null) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST", "candidateDiff 必须为 JSON 数组");
        }
        if (diffList == null) diffList = List.of();
        String candidateDiffJson = json(diffList);
        String memoryVersion = trimToNull(str(body, "memoryVersion"));
        if (memoryVersion != null && memoryVersion.length() > 64) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST", "memoryVersion 长度不能超过 64");
        }
        String reflectionVersion = trimToNull(str(body, "reflectionVersion"));
        if (reflectionVersion != null && reflectionVersion.length() > 64) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST", "reflectionVersion 长度不能超过 64");
        }
        String summaryText;
        Object rawSummary = body.get("summary");
        if (rawSummary == null) summaryText = null;
        else if (rawSummary instanceof String s) summaryText = s;
        else summaryText = json(rawSummary);

        final String fStatus = status;
        final String fSummary = summaryText;
        final String fDiff = candidateDiffJson;
        final List<Object> noArgs = List.of();

        TransactionTemplate tx = new TransactionTemplate(txManager);
        Map<String, Object> out = tx.execute(st -> {
            RsiExperiment e = rsi.lockById(id);
            if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
            String exec = e.executionStatus();
            if (!"RUNNING".equals(exec) && !"INDEPENDENT_TESTING".equals(exec)) {
                throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验状态 " + exec + " 不接受轮次持久化");
            }
            Map<String, Object> budget = parseObject(e.budgetJson());
            Integer maxRounds = intValue(budget.get("maxRounds"));
            if (maxRounds != null && roundNo < 1 || roundNo < 1 || (maxRounds != null && roundNo > maxRounds)) {
                throw new ApiException(422, "INVALID_RSI_ROUND", "roundNo 必须在 1.." + maxRounds + " 之间");
            }
            Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
            RsiRound existing = rounds.find(id, roundNo);
            if (existing != null) {
                if (!candidateVersion.equals(existing.candidateVersion())) {
                    throw new ApiException(409, "ROUND_CANDIDATE_CONFLICT",
                            "轮次 " + roundNo + " 已登记不同候选: " + existing.candidateVersion());
                }
                String mem = memoryVersion != null ? memoryVersion : existing.memoryVersion();
                String refl = reflectionVersion != null ? reflectionVersion : existing.reflectionVersion();
                jdbc.update("""
                        UPDATE rsi_rounds SET status='COMPLETED', parent_version=?, candidate_diff=?, summary=?,
                            selector_reason=?, selector_reason_code=?, memory_version=?, reflection_version=?, updated_at=?
                        WHERE experiment_id=? AND round_no=? AND deleted_at IS NULL
                        """, parentVersion, fDiff, fSummary, selectorReason, selectorReasonCode, mem, refl,
                        java.sql.Timestamp.from(now), id, roundNo);
            } else {
                RsiRound row = new RsiRound(id, roundNo, "COMPLETED", parentVersion, candidateVersion, fDiff,
                        selectorReason, fSummary, now, now, null, null, memoryVersion, reflectionVersion, selectorReasonCode);
                rounds.insert(row, now);
            }
            if (accepted) {
                Integer currentSel = rsi.findById(id).selectedRoundNo();
                if (currentSel == null || roundNo >= currentSel) {
                    rsi.updateSelectedRound(id, roundNo, now);
                }
            }
            Integer sel = rsi.findById(id).selectedRoundNo();
            Map<String, Object> resp = new LinkedHashMap<>();
            resp.put("recorded", true);
            resp.put("accepted", accepted);
            resp.put("selectedRoundNo", sel == null ? 0 : sel);
            resp.put("roundStatus", fStatus);
            return resp;
        });
        return out;
    }

    public Map<String, Object> finalizeExperiment(String id, Map<String, Object> body, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        String stopReason = str(body, "stopReason");
        if (stopReason == null) throw new ApiException(422, "INVALID_FINALIZE_REQUEST", "stopReason 必填且非空");
        String h0RunId = trimToNull(str(body, "testH0RunId"));
        String htRunId = trimToNull(str(body, "testHtRunId"));
        boolean allowFromRunning = Boolean.TRUE.equals(body.get("allowFromRunning"));

        TransactionTemplate tx = new TransactionTemplate(txManager);
        return tx.execute(st -> {
            RsiExperiment e = rsi.lockById(id);
            if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
            String current = e.executionStatus();
            if (Set.of("COMPLETED", "COMPLETED_INCOMPLETE_TEST", "BUDGET_EXHAUSTED").contains(current)) {
                return finalizeResponseMap(e, buildIndependentTest(e), stopReason);
            }
            if (!"INDEPENDENT_TESTING".equals(current) && !("RUNNING".equals(current) && allowFromRunning)) {
                throw new ApiException(409, "INVALID_RSI_TRANSITION",
                        "实验状态 " + current + " 不允许执行 /finalize（需 INDEPENDENT_TESTING 或 RUNNING + allowFromRunning=true）");
            }

            Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
            if ("RUNNING".equals(current)) {
                jdbc.update("UPDATE rsi_experiments SET execution_status='INDEPENDENT_TESTING', updated_at=? WHERE id=?",
                        java.sql.Timestamp.from(now), id);
            }

            RunRecord h0Run = resolveFinalizeTestRun(h0RunId, e, true);
            RunRecord htRun = resolveFinalizeTestRun(htRunId, e, false);
            Integer selectedRoundNo = e.selectedRoundNo();
            boolean hTEqualsH0 = selectedRoundNo == null;
            if (hTEqualsH0 && htRun == null) htRun = h0Run;

            boolean bothComplete = testOneComplete(h0Run) && testOneComplete(htRun);
            Map<String, Object> itForVal = buildIndependentTest(e);
            Object liveValDelta = itForVal.get("valDelta");
            String finalCandidateVersion = finalCandidateVersionOf(e, selectedRoundNo);

            Double testDelta;
            boolean testIncomplete;
            String warning;
            String newExec;
            String newAdopt;
            if (bothComplete) {
                newExec = "COMPLETED";
                newAdopt = "CANDIDATE_READY";
                testIncomplete = false;
                warning = null;
                if (hTEqualsH0 || (h0Run != null && htRun != null && h0Run.id().equals(htRun.id()))) {
                    testDelta = 0.0;
                } else {
                    testDelta = diffPp(passRateOf(htRun), passRateOf(h0Run));
                }
            } else {
                newExec = "COMPLETED_INCOMPLETE_TEST";
                newAdopt = "NONE";
                testIncomplete = true;
                testDelta = null;
                warning = "独立测试验证未完成：H_0 与 H_T 的独立测试未全部完整完成，不计算 testDelta";
            }

            Map<String, Object> resultSnap = new LinkedHashMap<>();
            resultSnap.put("stopReason", stopReason);
            resultSnap.put("selectedRoundNo", selectedRoundNo);
            resultSnap.put("finalCandidateVersion", finalCandidateVersion);
            resultSnap.put("hTEqualsH0", hTEqualsH0);
            resultSnap.put("valDelta", liveValDelta);
            resultSnap.put("testDelta", testDelta);
            resultSnap.put("testH0RunId", h0Run == null ? null : h0Run.id());
            resultSnap.put("testHtRunId", htRun == null ? null : htRun.id());
            resultSnap.put("testIncomplete", testIncomplete);
            resultSnap.put("warning", warning);
            resultSnap.put("finalizedAt", RunJson.iso(now));

            Map<String, Object> summary = parseSummary(e.summary());
            summary.put("result", resultSnap);
            String summaryJson = json(summary);
            jdbc.update("UPDATE rsi_experiments SET execution_status=?, adoption_status=?, summary=?, updated_at=? WHERE id=?",
                    newExec, newAdopt, summaryJson, java.sql.Timestamp.from(now), id);

            Map<String, Object> resp = new LinkedHashMap<>();
            resp.put("executionStatus", newExec);
            resp.put("adoptionStatus", newAdopt);
            resp.put("status", "NONE".equals(newAdopt) ? newExec : newAdopt);
            resp.put("testDelta", testDelta);
            resp.put("valDelta", liveValDelta);
            resp.put("testCompleted", !testIncomplete);
            resp.put("selectedRoundNo", selectedRoundNo);
            resp.put("summary", summary);
            return resp;
        });
    }

    private Map<String, Object> finalizeResponseMap(RsiExperiment e, Map<String, Object> liveIt, String fallbackReason) {
        Map<String, Object> summary = parseSummary(e.summary());
        Map<String, Object> snap = asMap(summary.get("result"));
        String exec = e.executionStatus();
        String adopt = e.adoptionStatus();
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("executionStatus", exec);
        resp.put("adoptionStatus", adopt);
        resp.put("status", "NONE".equals(adopt) ? exec : adopt);
        resp.put("testDelta", liveIt.get("testDelta"));
        resp.put("valDelta", liveIt.get("valDelta"));
        boolean testIncomplete = snap != null && snap.get("testIncomplete") instanceof Boolean b ? b : (Boolean) liveIt.get("testIncomplete");
        resp.put("testCompleted", !testIncomplete);
        resp.put("selectedRoundNo", e.selectedRoundNo());
        resp.put("summary", summary);
        return resp;
    }

    private RunRecord resolveFinalizeTestRun(String runId, RsiExperiment e, boolean baseline) {
        if (runId != null && !runId.isBlank()) {
            RunRecord r = runs.findById(runId);
            if (r == null || !e.id().equals(r.rsiExperimentId()) || !"RSI_TEST".equals(r.runPurpose())) {
                throw new ApiException(422, "RSI_RUN_PURPOSE_MISMATCH",
                        "指定的 runId 不属于本实验独立测试 (RSI_TEST): " + runId);
            }
            return r;
        }
        if (baseline) {
            return latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND agent_release_id = ?",
                    List.of(e.id(), e.baseReleaseId()));
        }
        Integer sr = e.selectedRoundNo();
        if (sr != null) {
            String cv = finalCandidateVersionOf(e, sr);
            if (cv != null) {
                RunRecord byCand = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND candidate_version = ?",
                        List.of(e.id(), cv));
                if (byCand != null) return byCand;
            }
        }
        RunRecord base = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND agent_release_id = ?",
                List.of(e.id(), e.baseReleaseId()));
        return base != null ? base : latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST'", List.of(e.id()));
    }

    private RunRecord latestRunWhere(String whereSql, List<Object> args) {
        List<Object> full = new ArrayList<>(args);
        List<String> ids = jdbc.query("SELECT id FROM benchmark_runs WHERE deleted_at IS NULL AND " + whereSql
                        + " ORDER BY created_at DESC, id DESC LIMIT 1",
                (rs, i) -> rs.getString(1), full.toArray());
        return ids.isEmpty() ? null : runs.findById(ids.get(0));
    }

    private String finalCandidateVersionOf(RsiExperiment e, Integer selectedRoundNo) {
        if (selectedRoundNo == null) return null;
        RsiRound r = rounds.find(e.id(), selectedRoundNo);
        return r == null ? null : r.candidateVersion();
    }

    private boolean testOneComplete(RunRecord r) {
        if (r == null || !"COMPLETED".equals(r.status())) return false;
        Map<String, Integer> oc = results.countByRunId(r.id());
        int pending = oc.getOrDefault("PENDING_REVIEW", 0);
        int notRun = oc.getOrDefault("NOT_RUN", 0);
        return pending == 0 && notRun == 0;
    }

    private Double passRateOf(RunRecord r) {
        if (r == null) return null;
        Object v = BenchmarkRunMetrics.compute(results.countByRunId(r.id())).get("passRate");
        return v instanceof Number n ? n.doubleValue() : null;
    }

    private Double diffPp(Double candidatePass, Double basePass) {
        if (candidatePass == null || basePass == null) return null;
        return java.math.BigDecimal.valueOf(candidatePass)
                .subtract(java.math.BigDecimal.valueOf(basePass))
                .multiply(java.math.BigDecimal.valueOf(100))
                .setScale(2, java.math.RoundingMode.HALF_UP)
                .doubleValue();
    }

    private Map<String, Object> runSummaryView(RunRecord r) {
        if (r == null) return null;
        Map<String, Object> m = BenchmarkRunMetrics.compute(results.countByRunId(r.id()));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("runId", r.id());
        out.put("status", r.status());
        out.put("passRate", m.get("passRate"));
        out.put("coverageRate", m.get("coverageRate"));
        out.put("outcomeCounts", m.get("outcomeCounts"));
        out.put("modelDeploymentId", r.modelDeploymentId());
        out.put("corpusRev", r.corpusRev());
        out.put("evaluatorVersion", r.evaluatorVersion());
        return out;
    }

    private Map<String, Object> buildBaselineValidationSummary(RsiExperiment e) {
        RunRecord baseVal = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_VAL' AND rsi_round_no = 0",
                List.of(e.id()));
        return runSummaryView(baseVal);
    }

    private Map<String, Object> buildIndependentTest(RsiExperiment e) {
        Integer selectedRoundNo = e.selectedRoundNo();
        boolean hTEqualsH0 = selectedRoundNo == null;
        String finalCandidateVersion = finalCandidateVersionOf(e, selectedRoundNo);

        RunRecord h0 = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND agent_release_id = ?",
                List.of(e.id(), e.baseReleaseId()));
        RunRecord ht;
        if (hTEqualsH0) {
            ht = h0;
        } else {
            ht = finalCandidateVersion != null
                    ? latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND candidate_version = ?",
                            List.of(e.id(), finalCandidateVersion)) : null;
            if (ht == null) {
                ht = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_TEST' AND rsi_round_no = ?",
                        List.of(e.id(), selectedRoundNo));
            }
        }

        RunRecord baseVal = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_VAL' AND rsi_round_no = 0",
                List.of(e.id()));
        RunRecord finalVal = null;
        if (selectedRoundNo != null && finalCandidateVersion != null) {
            finalVal = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_VAL' AND candidate_version = ?",
                    List.of(e.id(), finalCandidateVersion));
        }
        if (finalVal == null && selectedRoundNo != null) {
            finalVal = latestRunWhere("rsi_experiment_id = ? AND run_purpose='RSI_VAL' AND rsi_round_no = ?",
                    List.of(e.id(), selectedRoundNo));
        }
        if (finalVal == null) finalVal = baseVal;

        boolean bothComplete = testOneComplete(h0) && testOneComplete(ht);
        Double testDelta = null;
        if (bothComplete) {
            testDelta = (hTEqualsH0 || h0.id().equals(ht.id())) ? 0.0 : diffPp(passRateOf(ht), passRateOf(h0));
        }
        Double valDelta = diffPp(passRateOf(finalVal), passRateOf(baseVal));

        boolean activeUnfinished = Set.of("QUEUED", "RUNNING", "INDEPENDENT_TESTING", "CANCELLING").contains(e.executionStatus());
        boolean testIncomplete = "COMPLETED_INCOMPLETE_TEST".equals(e.executionStatus()) || (!activeUnfinished && !bothComplete);
        String warning = testIncomplete ? "独立测试验证未完成：H_0 与 H_T 的独立测试未全部完整完成，不计算 testDelta" : null;

        List<Map<String, Object>> cases = new ArrayList<>();
        if (h0 != null && ht != null) {
            Map<String, String> v0 = new LinkedHashMap<>();
            for (RunCaseRow row : results.findByRunId(h0.id(), false)) v0.put(row.caseId(), row.verdict());
            Map<String, String> vt = new LinkedHashMap<>();
            for (RunCaseRow row : results.findByRunId(ht.id(), false)) vt.put(row.caseId(), row.verdict());
            Map<String, String> keysMap = new HashMap<>();
            Map<String, Object> m0 = parseObject(h0.frozenManifestJson());
            Map<String, Object> suiteMap = subMap(m0, "suite");
            Object rawCases = suiteMap.get("cases");
            if (rawCases instanceof List<?> list) {
                for (Object o : list) {
                    if (o instanceof Map<?, ?> cm) {
                        Object idv = cm.get("id") != null ? cm.get("id") : cm.get("benchmarkCaseId");
                        Object kv = cm.get("caseKey");
                        if (idv != null) keysMap.put(String.valueOf(idv), kv == null ? null : String.valueOf(kv));
                    }
                }
            }
            TreeSet<String> ids = new TreeSet<>(v0.keySet());
            ids.retainAll(vt.keySet());
            for (String cid : ids) {
                String a = v0.get(cid);
                String b = vt.get(cid);
                String change = !"PASSED".equals(a) && "PASSED".equals(b) ? "improved"
                        : ("PASSED".equals(a) && !"PASSED".equals(b) ? "regressed" : "unchanged");
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("benchmarkCaseId", cid);
                item.put("caseKey", keysMap.getOrDefault(cid, cid));
                item.put("h0Verdict", a);
                item.put("htVerdict", b);
                item.put("change", change);
                cases.add(item);
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("h0", runSummaryView(h0));
        out.put("ht", runSummaryView(ht));
        out.put("hTEqualsH0", hTEqualsH0);
        out.put("selectedRoundNo", selectedRoundNo);
        out.put("finalCandidateVersion", finalCandidateVersion);
        out.put("testDelta", testDelta);
        out.put("valDelta", valDelta);
        out.put("testIncomplete", testIncomplete);
        out.put("warning", warning);
        out.put("cases", cases);
        out.put("snapshot", parseSummary(e.summary()).get("result"));
        return out;
    }

    private static String sha256Hex(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    // ------------------------------------------------------------------
    // Admin: create experiment (UC-01)
    // ------------------------------------------------------------------

    public CreateOutcome create(Map<String, Object> body, String headerIdempotencyKey, String actor) {
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        try {
            return doCreate(body, headerIdempotencyKey, actor);
        } catch (RequestValidationException ex) {
            throw new ApiException(ex.status(), ex.code(), ex.getMessage());
        }
    }

    private CreateOutcome doCreate(Map<String, Object> body, String headerIdempotencyKey, String actor) {
        String idemKey = BenchmarkRunRequestSupport.normalizeIdempotencyKey(str(body, "idempotencyKey"), headerIdempotencyKey);

        String baseReleaseId = str(body, "baseReleaseId");
        if (baseReleaseId == null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "baseReleaseId 必填");
        }
        AgentRelease release = agents.findRelease(baseReleaseId);
        if (release == null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "Agent 发布版本不存在: " + baseReleaseId);
        }
        AgentRepository.AgentRecord agent = agents.findAgent(release.agentKey());
        if (agent == null || !agent.enabled()) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "Agent 不存在或已停用: " + release.agentKey());
        }

        String targetModelId = str(body, "targetModelDeploymentId");
        if (targetModelId == null) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "targetModelDeploymentId 必填");
        }
        ModelDeployment model;
        try {
            model = modelDeployments.requireUsableForCloudRun(targetModelId, Set.of());
        } catch (ApiException ex) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", ex.getMessage());
        }
        Map<String, Object> modelParams = parseObject(model.parametersJson());
        if (hasValue(body, "generationParameters")) {
            Map<String, Object> requested = asMap(body.get("generationParameters"));
            if (requested == null) {
                throw new ApiException(422, "INVALID_BENCHMARK_RUN", "generationParameters 必须为对象");
            }
            String requestedCanonical = BenchmarkRunRequestSupport.canonicalize(mapper.valueToTree(requested));
            String frozenCanonical = BenchmarkRunRequestSupport.canonicalize(mapper.valueToTree(modelParams));
            if (!requestedCanonical.equals(frozenCanonical)) {
                throw new ApiException(422, "INVALID_BENCHMARK_RUN",
                        "generationParameters 与模型快照冻结的 parameters 不一致，拒绝静默覆盖");
            }
        }

        Map<String, Object> normalizedRuntime;
        String evaluatorVersionId;
        try {
            normalizedRuntime = RuntimeProfileSupport.normalize(asMap(body.get("runtimeProfile")));
            evaluatorVersionId = RuntimeProfileSupport.evaluatorVersionId(str(body, "evaluatorVersionId"));
        } catch (ModelChannelException ex) {
            throw new ApiException(ex.httpStatus(), ex.code(), ex.getMessage());
        }

        String trainId = str(body, "trainSuiteId");
        String valId = str(body, "valSuiteId");
        String testId = str(body, "testSuiteId");
        if (trainId == null || valId == null || testId == null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "trainSuiteId、valSuiteId、testSuiteId 均必填");
        }
        BenchmarkSuite trainSuite = suites.findById(trainId);
        BenchmarkSuite valSuite = suites.findById(valId);
        BenchmarkSuite testSuite = suites.findById(testId);
        if (trainSuite == null || valSuite == null || testSuite == null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "评测集不存在或已删除");
        }
        if (trainId.equals(valId) || trainId.equals(testId) || valId.equals(testId)) {
            List<String> dupIds = new ArrayList<>();
            if (trainId.equals(valId)) dupIds.add(trainId);
            if (trainId.equals(testId) && !dupIds.contains(trainId)) dupIds.add(trainId);
            if (valId.equals(testId) && !dupIds.contains(valId)) dupIds.add(valId);
            List<String> keys = new ArrayList<>();
            for (String id : dupIds) {
                BenchmarkSuite dup = suites.findById(id);
                List<BenchmarkCase> members = dup == null ? List.of() : safeLoadCases(dup);
                for (BenchmarkCase c : members) if (!keys.contains(c.caseKey())) keys.add(c.caseKey());
            }
            List<Map<String, Object>> overlapping = new ArrayList<>();
            for (String key : keys) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("caseKey", key);
                List<String> sets = new ArrayList<>();
                for (BenchmarkCase c : safeLoadCases(trainSuite)) if (key.equals(c.caseKey()) && !sets.contains("train")) sets.add("train");
                for (BenchmarkCase c : safeLoadCases(valSuite)) if (key.equals(c.caseKey()) && !sets.contains("val")) sets.add("val");
                for (BenchmarkCase c : safeLoadCases(testSuite)) if (key.equals(c.caseKey()) && !sets.contains("test")) sets.add("test");
                if (sets.size() <= 1) sets = List.of("train", "val", "test");
                item.put("suites", sets);
                overlapping.add(item);
            }
            Map<String, Object> ext = new LinkedHashMap<>();
            ext.put("overlappingCaseKeys", keys);
            ext.put("overlappingCases", overlapping);
            ext.put("overlappingSuiteIds", dupIds);
            throw new ApiException(422, "RSI_SUITE_OVERLAP",
                    "三个评测集 suiteId 必须两两不同，重复: " + String.join(",", dupIds), ext);
        }
        List<BenchmarkCase> trainCases = validateRsiSuite(trainSuite, "RSI_TRAIN", "train", release);
        List<BenchmarkCase> valCases = validateRsiSuite(valSuite, "RSI_VAL", "val", release);
        List<BenchmarkCase> testCases = validateRsiSuite(testSuite, "RSI_TEST", "test", release);
        int trainCount = trainCases.size();
        int valCount = valCases.size();
        int testCount = testCases.size();

        // caseKey mutual exclusion across all three sets (logical caseKey, not versioned id).
        LinkedHashMap<String, LinkedHashSet<String>> keySets = new LinkedHashMap<>();
        HashMap<String, Integer> keyCounts = new HashMap<>();
        addCaseKeys(trainCases, "train", keySets, keyCounts);
        addCaseKeys(valCases, "val", keySets, keyCounts);
        addCaseKeys(testCases, "test", keySets, keyCounts);
        List<String> overlappingKeys = new ArrayList<>();
        List<Map<String, Object>> overlapping = new ArrayList<>();
        for (Map.Entry<String, LinkedHashSet<String>> e : keySets.entrySet()) {
            int count = keyCounts.getOrDefault(e.getKey(), 0);
            if (e.getValue().size() > 1 || count > e.getValue().size()) {
                overlappingKeys.add(e.getKey());
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("caseKey", e.getKey());
                item.put("suites", new ArrayList<>(e.getValue()));
                if (count > e.getValue().size()) item.put("duplicateWithinSet", true);
                overlapping.add(item);
            }
        }
        if (!overlappingKeys.isEmpty()) {
            Map<String, Object> ext = new LinkedHashMap<>();
            ext.put("overlappingCaseKeys", overlappingKeys);
            ext.put("overlappingCases", overlapping);
            throw new ApiException(422, "RSI_SUITE_OVERLAP",
                    "训练/验证/独立测试集存在重叠 caseKey: " + String.join(",", overlappingKeys), ext);
        }

        // targetScope
        Map<String, Object> scopeRaw = asMap(body.get("targetScope"));
        if (scopeRaw == null) throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope 必填且必须为对象");
        Object promptRaw = scopeRaw.get("prompt");
        if (!(promptRaw instanceof Boolean prompt)) {
            throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope.prompt 必须为 boolean");
        }
        List<Object> skillsRaw = asList(scopeRaw.get("skills"));
        if (skillsRaw == null) throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope.skills 必须为字符串数组");
        LinkedHashSet<String> skills = new LinkedHashSet<>();
        for (Object s : skillsRaw) {
            if (!(s instanceof String skill) || skill.isBlank() || !SKILL_NAME.matcher(skill).matches()
                    || skill.contains("..")) {
                throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope.skills 元素非法: " + s);
            }
            if (!skills.add(skill)) {
                throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope.skills 不允许重复元素: " + skill);
            }
        }
        if (!prompt && skills.isEmpty()) {
            throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope 至少要求 prompt=true 或非空 skills");
        }
        Map<String, Object> normalizedScope = new LinkedHashMap<>();
        normalizedScope.put("prompt", prompt);
        normalizedScope.put("skills", new ArrayList<>(skills));
        String targetScopeJson = json(normalizedScope);
        if (targetScopeJson.length() > 512) {
            throw new ApiException(422, "INVALID_TARGET_SCOPE", "targetScope 紧凑 JSON 长度不能超过 512");
        }

        String policyId = str(body, "policyId");
        if (policyId == null) policyId = DEFAULT_POLICY;
        if (!POLICY_ID.matcher(policyId).matches()) {
            throw new ApiException(422, "INVALID_RSI_POLICY", "policyId 非法: " + policyId);
        }

        boolean reflectionEnabled = true;
        if (hasValue(body, "reflectionEnabled")) {
            Object v = body.get("reflectionEnabled");
            if (!(v instanceof Boolean b)) {
                throw new ApiException(422, "INVALID_RSI_REQUEST", "reflectionEnabled 必须为 boolean");
            }
            reflectionEnabled = b;
        }

        int regressionTolerance = 0;
        if (hasValue(body, "regressionTolerance")) {
            Integer t = intValue(body.get("regressionTolerance"));
            if (t == null || t < 0 || t > valCount) {
                throw new ApiException(422, "INVALID_RSI_REQUEST", "regressionTolerance 必须在 0.." + valCount + " 之间");
            }
            regressionTolerance = t;
        }

        List<String> guardCaseIds = new ArrayList<>();
        if (hasValue(body, "guardCaseIds")) {
            List<Object> rawGuards = asList(body.get("guardCaseIds"));
            if (rawGuards == null) {
                throw new ApiException(422, "INVALID_RSI_REQUEST", "guardCaseIds 必须为字符串数组");
            }
            LinkedHashSet<String> valIdentifiers = new LinkedHashSet<>();
            for (BenchmarkCase c : valCases) {
                valIdentifiers.add(c.benchmarkCaseId());
                valIdentifiers.add(c.caseKey());
            }
            List<String> invalid = new ArrayList<>();
            for (Object g : rawGuards) {
                if (!(g instanceof String guard) || guard.isBlank() || !valIdentifiers.contains(guard.trim())) {
                    invalid.add(String.valueOf(g));
                } else if (!guardCaseIds.contains(guard.trim())) {
                    guardCaseIds.add(guard.trim());
                }
            }
            if (!invalid.isEmpty()) {
                Map<String, Object> ext = new LinkedHashMap<>();
                ext.put("invalidGuardCaseIds", invalid);
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                        "guardCaseIds 中以下用例不属于验证集: " + String.join(",", invalid), ext);
            }
        }

        // budget + hard reserve
        Map<String, Object> budgetRaw = asMap(body.get("budget"));
        if (budgetRaw == null) throw new ApiException(422, "INVALID_RSI_BUDGET", "budget 必填且必须为对象");
        Integer maxRounds = intValue(budgetRaw.get("maxRounds"));
        if (maxRounds == null || maxRounds < 1) {
            throw new ApiException(422, "INVALID_RSI_BUDGET", "budget.maxRounds 必须为 >=1 的整数");
        }
        Integer caseExecutionLimit = intValue(budgetRaw.get("caseExecutionLimit"));
        if (caseExecutionLimit == null || caseExecutionLimit <= 0) {
            throw new ApiException(422, "INVALID_RSI_BUDGET", "budget.caseExecutionLimit 必须为正整数");
        }
        Integer requestedEvaluationRuns = null;
        if (hasValue(budgetRaw, "evaluationRuns")) {
            requestedEvaluationRuns = intValue(budgetRaw.get("evaluationRuns"));
            if (requestedEvaluationRuns == null || requestedEvaluationRuns <= 0) {
                throw new ApiException(422, "INVALID_RSI_BUDGET", "budget.evaluationRuns 必须为正整数");
            }
        }
        Integer elapsedWallMs = null;
        if (hasValue(budgetRaw, "elapsedWallMs")) {
            elapsedWallMs = intValue(budgetRaw.get("elapsedWallMs"));
            if (elapsedWallMs == null || elapsedWallMs <= 0) {
                throw new ApiException(422, "INVALID_RSI_BUDGET", "budget.elapsedWallMs 必须为正整数");
            }
        }
        int evaluationRuns = requestedEvaluationRuns == null
                ? Math.max(12, 5 + 2 * (maxRounds - 1)) : requestedEvaluationRuns;
        int elapsed = elapsedWallMs == null ? 7_200_000 : elapsedWallMs;
        int minCases = valCount + (trainCount + valCount) + 2 * testCount;
        int hardReserveCases = 2 * testCount;
        boolean budgetInsufficient = caseExecutionLimit < minCases
                || (requestedEvaluationRuns != null && requestedEvaluationRuns < 5);
        if (budgetInsufficient) {
            Map<String, Object> ext = new LinkedHashMap<>();
            ext.put("requiredCaseExecutions", minCases);
            ext.put("providedCaseExecutions", caseExecutionLimit);
            ext.put("hardReserveCases", hardReserveCases);
            ext.put("requiredEvaluationRuns", 5);
            ext.put("providedEvaluationRuns", requestedEvaluationRuns);
            throw new ApiException(422, "RSI_BUDGET_INSUFFICIENT",
                    "预算不足：需要至少 " + minCases + " 次用例执行（其中独立测试硬预留 " + hardReserveCases
                            + " 次），当前为 " + caseExecutionLimit, ext);
        }
        Map<String, Object> budget = new LinkedHashMap<>();
        budget.put("maxRounds", maxRounds);
        budget.put("caseExecutionLimit", caseExecutionLimit);
        budget.put("evaluationRuns", evaluationRuns);
        budget.put("elapsedWallMs", elapsed);
        budget.put("trainCount", trainCount);
        budget.put("valCount", valCount);
        budget.put("testCount", testCount);
        budget.put("hardReserveTestCases", hardReserveCases);
        budget.put("minRequiredCaseExecutions", minCases);
        String budgetJson = json(budget);

        String runtimeProfileDigest = RuntimeProfileSupport.runtimeProfileDigest(normalizedRuntime);

        // normalized creation digest (excludes idempotencyKey)
        Map<String, Object> digestFields = new LinkedHashMap<>();
        digestFields.put("baseReleaseId", baseReleaseId);
        digestFields.put("targetModelDeploymentId", model.id());
        digestFields.put("trainSuiteId", trainId);
        digestFields.put("valSuiteId", valId);
        digestFields.put("testSuiteId", testId);
        digestFields.put("targetScope", normalizedScope);
        digestFields.put("policyId", policyId);
        digestFields.put("reflectionEnabled", reflectionEnabled);
        digestFields.put("regressionTolerance", regressionTolerance);
        digestFields.put("guardCaseIds", guardCaseIds);
        digestFields.put("budget", budget);
        digestFields.put("runtimeProfile", normalizedRuntime);
        digestFields.put("evaluatorVersionId", evaluatorVersionId);
        String digest = sha256Hex(BenchmarkRunRequestSupport.canonicalize(mapper.valueToTree(digestFields)));

        if (idemKey != null) {
            RsiExperiment existing = rsi.findByIdempotencyKey(actor, idemKey);
            if (existing != null) {
                if (digest.equals(existing.requestDigest())) return new CreateOutcome(false, detailView(existing));
                throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的实验创建参数");
            }
        }

        Map<String, Object> suitesSnapshot = new LinkedHashMap<>();
        suitesSnapshot.put("train", suiteSnapshot(trainSuite, trainCases));
        suitesSnapshot.put("val", suiteSnapshot(valSuite, valCases));
        suitesSnapshot.put("test", suiteSnapshot(testSuite, testCases));
        Map<String, Object> targetModel = new LinkedHashMap<>();
        targetModel.put("modelDeploymentId", model.id());
        targetModel.put("modelId", model.modelId());
        targetModel.put("parameters", modelParams);
        targetModel.put("modelFingerprint", model.modelFingerprint());
        targetModel.put("revisionStatus", model.revisionStatus());

        Map<String, Object> frozen = new LinkedHashMap<>();
        frozen.put("baseReleaseId", release.releaseId());
        frozen.put("baseVersion", release.version());
        frozen.put("bundleDigest", release.bundleDigest());
        frozen.put("evalImageDigest", release.evalImageDigest());
        frozen.put("modelParameters", modelParams);
        frozen.put("modelFingerprint", model.modelFingerprint());
        frozen.put("targetModelDeploymentId", model.id());
        frozen.put("targetModel", targetModel);
        frozen.put("runtimeProfileDigest", runtimeProfileDigest);
        frozen.put("evaluatorVersion", evaluatorVersionId);
        frozen.put("policyId", policyId);
        frozen.put("reflectionEnabled", reflectionEnabled);
        frozen.put("regressionTolerance", regressionTolerance);
        frozen.put("guardCaseIds", guardCaseIds);
        frozen.put("runtimeProfile", normalizedRuntime);
        Map<String, Object> caseCounts = new LinkedHashMap<>();
        caseCounts.put("train", trainCount);
        caseCounts.put("val", valCount);
        caseCounts.put("test", testCount);
        frozen.put("caseCounts", caseCounts);
        frozen.put("suites", suitesSnapshot);
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("frozen", frozen);
        String summaryJson = json(summary);

        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        String id = "RSI-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        RsiExperiment row = new RsiExperiment(id, release.agentKey(), release.releaseId(), null, targetScopeJson,
                model.id(), runtimeProfileDigest, evaluatorVersionId, null, trainId, valId, testId, budgetJson,
                "QUEUED", "NONE", summaryJson, actor, null, null, null, null, now, now, policyId, idemKey, digest, null);
        try {
            TransactionTemplate tx = new TransactionTemplate(txManager);
            tx.executeWithoutResult(status -> rsi.insert(row, now));
        } catch (DuplicateKeyException ex) {
            return resolveConcurrentCreate(actor, idemKey, digest);
        }
        return new CreateOutcome(true, detailView(rsi.findById(id)));
    }

    private CreateOutcome resolveConcurrentCreate(String actor, String idemKey, String digest) {
        if (idemKey != null) {
            for (int i = 0; i < 20; i++) {
                RsiExperiment existing = rsi.findByIdempotencyKey(actor, idemKey);
                if (existing != null) {
                    if (digest.equals(existing.requestDigest())) return new CreateOutcome(false, detailView(existing));
                    throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的实验创建参数");
                }
                try { Thread.sleep(50); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
        }
        throw new ApiException(409, "RESOURCE_CONFLICT", "实验创建发生并发冲突，请稍后重试");
    }

    private Map<String, Object> suiteSnapshot(BenchmarkSuite suite, List<BenchmarkCase> members) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("benchmarkSuiteId", suite.benchmarkSuiteId());
        out.put("corpusRev", suite.corpusRevisionId());
        out.put("benchmarkCaseIds", members.stream().map(BenchmarkCase::benchmarkCaseId).toList());
        return out;
    }

    private static void addCaseKeys(List<BenchmarkCase> list, String setName,
                                    LinkedHashMap<String, LinkedHashSet<String>> keySets,
                                    Map<String, Integer> keyCounts) {
        for (BenchmarkCase c : list) {
            keySets.computeIfAbsent(c.caseKey(), k -> new LinkedHashSet<>()).add(setName);
            keyCounts.merge(c.caseKey(), 1, Integer::sum);
        }
    }

    private List<BenchmarkCase> safeLoadCases(BenchmarkSuite suite) {
        try {
            List<BenchmarkCase> loaded = runService.loadOrderedCases(suite);
            return loaded == null ? List.of() : loaded;
        } catch (RuntimeException ex) {
            return List.of();
        }
    }

    private List<BenchmarkCase> validateRsiSuite(BenchmarkSuite suite, String expectedPurpose, String setLabel,
                                                 AgentRelease release) {
        if (suite == null || suite.versionNo() <= 0 || suite.publishedAt() == null
                || !"PUBLISHED".equals(suite.status())) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                    setLabel + " 评测集不存在或尚未发布已冻结版本");
        }
        if (!expectedPurpose.equals(suite.purpose())) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                    setLabel + " 评测集用途必须为 " + expectedPurpose + "，当前为 " + suite.purpose());
        }
        if (suite.compatibleAgents() != null && !suite.compatibleAgents().isEmpty()
                && !suite.compatibleAgents().contains(release.agentKey())) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                    setLabel + " 评测集不兼容该 Agent: " + release.agentKey());
        }
        String corpusProblem = runService.corpusSnapshotProblem(suite.corpusRevisionId());
        if (corpusProblem != null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", setLabel + " " + corpusProblem);
        }
        List<BenchmarkCase> ordered = runService.loadOrderedCases(suite);
        if (ordered == null || ordered.isEmpty()) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                    setLabel + " 评测集成员缺失或为空");
        }
        for (BenchmarkCase c : ordered) {
            if (!"APPROVED".equals(c.status())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                        setLabel + " 评测集成员未处于已审核冻结状态: " + c.benchmarkCaseId());
            }
        }
        String capability = BenchmarkRunService.capabilityProblem(release, ordered);
        if (capability != null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", setLabel + " " + capability);
        }
        return ordered;
    }

    // ------------------------------------------------------------------
    // Admin: list / detail / cancel / tokens / runs
    // ------------------------------------------------------------------

    public Map<String, Object> list(String agentKey, String executionStatusParam, String statusParam,
                                    String adoptionStatus, Integer limit, String cursor) {
        int size = limit == null ? 50 : limit;
        if (size < 1 || size > 200) throw new ApiException(422, "INVALID_LIMIT", "limit 必须在 1 到 200 之间");
        String executionStatus = trimToNull(executionStatusParam);
        if (executionStatus == null) {
            String legacy = trimToNull(statusParam);
            if (legacy != null) {
                if (!EXECUTION_STATUSES.contains(legacy)) {
                    throw new ApiException(422, "INVALID_RSI_FILTER", "status 必须为合法 executionStatus 值: " + legacy);
                }
                executionStatus = legacy;
            }
        }
        if (executionStatus != null && !EXECUTION_STATUSES.contains(executionStatus)) {
            throw new ApiException(422, "INVALID_RSI_FILTER", "executionStatus 非法: " + executionStatus);
        }
        String adoption = trimToNull(adoptionStatus);
        if (adoption != null && !ADOPTION_STATUSES.contains(adoption)) {
            throw new ApiException(422, "INVALID_RSI_FILTER", "adoptionStatus 非法: " + adoption);
        }
        Cursor decoded = decodeCursor(cursor);
        sweepCancelling();
        List<RsiExperiment> rows = rsi.list(agentKey, executionStatus, adoption,
                decoded == null ? null : decoded.createdAt(), decoded == null ? null : decoded.id(), size + 1);
        boolean hasMore = rows.size() > size;
        List<RsiExperiment> page = hasMore ? rows.subList(0, size) : rows;
        List<Map<String, Object>> items = new ArrayList<>();
        for (RsiExperiment row : page) items.add(detailView(row));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        out.put("nextCursor", hasMore ? encodeCursor(page.get(page.size() - 1).createdAt(),
                page.get(page.size() - 1).id()) : null);
        return out;
    }

    public Map<String, Object> get(String id) {
        reconcileCancelling(id);
        RsiExperiment e = rsi.findById(id);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
        return detailView(e);
    }

    public Map<String, Object> cancel(String id, String reason) {
        TransactionTemplate tx = new TransactionTemplate(txManager);
        String targetStatus = tx.execute(txStatus -> {
            RsiExperiment e = rsi.lockById(id);
            if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
            String current = e.executionStatus();
            if ("CANCELLING".equals(current)) {
                return "CANCELLING";
            }
            if (TERMINAL_STATUSES.contains(current)) {
                return current;
            }
            Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
            Map<String, Object> summary = parseSummary(e.summary());
            String trimmedReason = trimToNull(reason);
            if (trimmedReason != null) summary.put("cancelReason", trimmedReason);
            summary.put("cancelledAt", RunJson.iso(now));
            String summaryJson = json(summary);
            String next = "QUEUED".equals(current) ? "CANCELLED" : "CANCELLING";
            rsi.updateStatusAndSummaryIfStatus(id, current, next, summaryJson, now);
            return next;
        });
        if (!TERMINAL_STATUSES.contains(targetStatus) || "CANCELLED".equals(targetStatus)) {
            for (RunRecord child : runs.findActiveByExperiment(id)) {
                try {
                    runService.cancel(child.id());
                } catch (ApiException ex) {
                    log.warn("RSI cancel child run {} failed: {} {}", child.id(), ex.code(), ex.getMessage());
                }
            }
        }
        if ("CANCELLING".equals(targetStatus)) {
            reconcileCancelling(id);
        }
        return detailView(rsi.findById(id));
    }

    public Map<String, Object> issueToken(String id, Map<String, Object> body) {
        if (!tokens.enabled()) {
            throw new ApiException(503, "RSI_TOKEN_AUTH_DISABLED", "未配置 paper-agent.rsi.token-secret，RSI 令牌签发已关闭");
        }
        RsiExperiment e = rsi.findById(id);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
        String role = body == null ? null : str(body, "role");
        int ttl = 3600;
        if (body != null && hasValue(body, "ttlSeconds")) {
            Integer raw = intValue(body.get("ttlSeconds"));
            if (raw == null) throw new ApiException(422, "INVALID_RSI_TOKEN_TTL", "ttlSeconds 必须为整数");
            ttl = raw;
        }
        RsiTokenService.IssuedToken issued = tokens.issue(id, role, ttl);
        log.info("RSI token issued experimentId={} role={} jti={}", issued.experimentId(), issued.role(), issued.jti());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("token", issued.token());
        out.put("role", issued.role());
        out.put("experimentId", issued.experimentId());
        out.put("expiresAt", issued.expiresAt());
        return out;
    }

    public Map<String, Object> listExperimentRuns(String experimentId, String runPurpose, Integer rsiRoundNo,
                                                   Integer limit, String cursor) {
        RsiExperiment e = rsi.findById(experimentId);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + experimentId);
        return runList(experimentId, runPurpose, rsiRoundNo, limit, cursor);
    }

    private Map<String, Object> runList(String experimentId, String runPurpose, Integer rsiRoundNo,
                                        Integer limit, String cursor) {
        int size = limit == null ? 50 : limit;
        if (size < 1 || size > 200) throw new ApiException(422, "INVALID_LIMIT", "limit 必须在 1 到 200 之间");
        String purpose = trimToNull(runPurpose);
        if (purpose != null && !BenchmarkRunRepository.RUN_PURPOSES.contains(purpose)) {
            throw new ApiException(422, "INVALID_RUN_PURPOSE",
                    "runPurpose 必须为 REGRESSION/RSI_TRAIN/RSI_VAL/RSI_TEST 之一");
        }
        if (rsiRoundNo != null && rsiRoundNo < 0) {
            throw new ApiException(422, "INVALID_RSI_ROUND", "rsiRoundNo 不能为负");
        }
        Cursor decoded = decodeCursor(cursor);
        List<RunRecord> rows = runs.listByExperiment(experimentId, purpose, rsiRoundNo,
                decoded == null ? null : decoded.createdAt(), decoded == null ? null : decoded.id(), size + 1);
        boolean hasMore = rows.size() > size;
        List<RunRecord> page = hasMore ? rows.subList(0, size) : rows;
        List<String> pageRunIds = page.stream().map(RunRecord::id).toList();
        Map<String, Map<String, Integer>> countsByRun = results.countByRunIds(pageRunIds);
        Map<String, String> releaseDigests = new HashMap<>();
        Set<String> releaseIds = new java.util.LinkedHashSet<>();
        for (RunRecord r : page) if (r.agentReleaseId() != null) releaseIds.add(r.agentReleaseId());
        for (String relId : releaseIds) {
            AgentRelease rel = agents.findRelease(relId);
            if (rel != null && rel.bundleDigest() != null) releaseDigests.put(relId, rel.bundleDigest());
        }
        Map<String, String> candidateDigests = new HashMap<>();
        for (RsiRound rd : rounds.listByExperiment(experimentId)) {
            if (rd.candidateVersion() != null && rd.bundleDigest() != null) {
                candidateDigests.put(rd.candidateVersion(), rd.bundleDigest());
            }
        }
        List<Map<String, Object>> items = new ArrayList<>();
        for (RunRecord row : page) {
            Map<String, Integer> counts = countsByRun.getOrDefault(row.id(), Map.of());
            Map<String, Object> metrics = BenchmarkRunMetrics.compute(counts);
            String digest = row.agentReleaseId() != null
                    ? releaseDigests.get(row.agentReleaseId())
                    : candidateDigests.get(row.candidateVersion());
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("runId", row.id());
            item.put("id", row.id());
            item.put("status", row.status());
            item.put("runPurpose", row.runPurpose());
            item.put("rsiRoundNo", row.rsiRoundNo());
            item.put("agentReleaseId", row.agentReleaseId());
            item.put("candidateVersion", row.candidateVersion());
            item.put("bundleDigest", digest);
            item.put("outcomeCounts", metrics.get("outcomeCounts"));
            item.put("passRate", metrics.get("passRate"));
            item.put("coverageRate", metrics.get("coverageRate"));
            item.put("createdAt", RunJson.iso(row.createdAt()));
            item.put("startedAt", RunJson.iso(row.startedAt()));
            item.put("finishedAt", RunJson.iso(row.finishedAt()));
            items.add(item);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        out.put("nextCursor", hasMore ? encodeCursor(page.get(page.size() - 1).createdAt(),
                page.get(page.size() - 1).id()) : null);
        return out;
    }

    // ------------------------------------------------------------------
    // Internal: experiment context / queue / rounds / status / runs
    // ------------------------------------------------------------------

    public Map<String, Object> internalGetExperiment(String id, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER, RsiTokenService.ROLE_OPTIMIZER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        reconcileCancelling(id);
        RsiExperiment e = rsi.findById(id);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
        Map<String, Object> summary = parseSummary(e.summary());
        Map<String, Object> frozen = subMap(summary, "frozen");
        Map<String, Object> budget = parseObject(e.budgetJson());
        Map<String, Object> scope = parseObject(e.targetScope());
        AgentRelease release = agents.findRelease(e.baseReleaseId());
        if (RsiTokenService.ROLE_OPTIMIZER.equals(auth.role())) {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("experimentId", e.id());
            out.put("baseReleaseId", e.baseReleaseId());
            out.put("baseVersion", release == null ? frozen.get("baseVersion") : release.version());
            out.put("policyId", e.policyId());
            out.put("targetScope", scope);
            Map<String, Object> budgetView = new LinkedHashMap<>();
            budgetView.put("maxRounds", budget.get("maxRounds"));
            budgetView.put("hardReserveTestCases", budget.get("hardReserveTestCases"));
            out.put("budget", budgetView);
            out.put("executionStatus", e.executionStatus());
            out.put("optimizerResource", e.optimizerResource());
            return out;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("experimentId", e.id());
        out.put("agentKey", e.agentKey());
        out.put("baseReleaseId", e.baseReleaseId());
        out.put("baseVersion", release == null ? frozen.get("baseVersion") : release.version());
        out.put("baseBundleDigest", release == null ? frozen.get("bundleDigest") : release.bundleDigest());
        out.put("baseEvalImageDigest", release == null ? frozen.get("evalImageDigest") : release.evalImageDigest());
        out.put("policyId", e.policyId());
        out.put("targetScope", scope);
        out.put("trainSuiteId", e.trainSuiteId());
        out.put("valSuiteId", e.valSuiteId());
        out.put("testSuiteId", e.testSuiteId());
        out.put("runtimeProfile", frozen.get("runtimeProfile"));
        out.put("runtimeProfileDigest", e.runtimeProfileDigest());
        out.put("evaluatorVersionId", e.evaluatorVersion());
        Map<String, Object> targetModel = subMap(frozen, "targetModel");
        if (targetModel.isEmpty()) {
            targetModel = new LinkedHashMap<>();
            try {
                ModelDeployment md = modelDeployments.get(e.targetModelDeploymentId());
                targetModel.put("modelDeploymentId", md.id());
                targetModel.put("modelId", md.modelId());
                targetModel.put("parameters", parseObject(md.parametersJson()));
                targetModel.put("modelFingerprint", md.modelFingerprint());
                targetModel.put("revisionStatus", md.revisionStatus());
            } catch (RuntimeException ignored) { }
        }
        out.put("targetModel", targetModel);
        out.put("optimizerResource", e.optimizerResource());
        out.put("budget", budget);
        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("usedCaseExecutions", runs.countExecutedCasesByExperiment(e.id()));
        out.put("usage", usage);
        out.put("runningSince", summary.get("runningSince"));
        out.put("reflectionEnabled", frozen.getOrDefault("reflectionEnabled", true));
        out.put("regressionTolerance", frozen.getOrDefault("regressionTolerance", 0));
        out.put("guardCaseIds", frozen.getOrDefault("guardCaseIds", List.of()));
        out.put("executionStatus", e.executionStatus());
        out.put("adoptionStatus", e.adoptionStatus());
        out.put("selectedRoundNo", e.selectedRoundNo());
        out.put("summary", summary);
        out.put("suites", frozen.getOrDefault("suites", buildSuitesSnapshot(e)));
        // R06: runner-side evaluator reuses an existing round row by content-addressed
        // candidateVersion (spec 010 line 148) so a training run of the incumbent
        // candidate does not pre-register a second row for the same content.
        List<Map<String, Object>> internalRounds = new ArrayList<>();
        for (RsiRound r : rounds.listByExperiment(e.id())) internalRounds.add(roundView(r));
        out.put("rounds", internalRounds);
        return out;
    }

    private Map<String, Object> buildSuitesSnapshot(RsiExperiment e) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (String[] pair : new String[][]{{"train", e.trainSuiteId()}, {"val", e.valSuiteId()}, {"test", e.testSuiteId()}}) {
            BenchmarkSuite suite = suites.findById(pair[1]);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("benchmarkSuiteId", pair[1]);
            m.put("corpusRev", suite == null ? null : suite.corpusRevisionId());
            List<BenchmarkCase> members = suite == null ? List.of() : safeLoadCases(suite);
            m.put("benchmarkCaseIds", members.stream().map(BenchmarkCase::benchmarkCaseId).toList());
            out.put(pair[0], m);
        }
        return out;
    }

    public Map<String, Object> queue(RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        List<Map<String, Object>> items = new ArrayList<>();
        for (RsiExperiment e : rsi.listQueued()) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", e.id());
            item.put("createdAt", RunJson.iso(e.createdAt()));
            items.add(item);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        return out;
    }

    public Map<String, Object> internalListRuns(String id, String runPurpose, Integer rsiRoundNo,
                                                Integer limit, String cursor, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        RsiExperiment e = rsi.findById(id);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
        return runList(id, runPurpose, rsiRoundNo, limit, cursor);
    }

    public RoundOutcome registerRound(String id, Map<String, Object> body, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        RsiExperiment e = rsi.findById(id);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
        if (TERMINAL_STATUSES.contains(e.executionStatus()) || "CANCELLING".equals(e.executionStatus())) {
            throw new ApiException(409, "INVALID_RSI_TRANSITION",
                    "实验当前状态 " + e.executionStatus() + " 不能登记或修改轮次");
        }
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        Map<String, Object> budget = parseObject(e.budgetJson());
        Integer maxRounds = intValue(budget.get("maxRounds"));
        Integer roundNo = intValue(body.get("roundNo"));
        if (roundNo == null || roundNo < 1 || (maxRounds != null && roundNo > maxRounds)) {
            throw new ApiException(422, "INVALID_RSI_ROUND", "roundNo 必须在 1.." + maxRounds + " 之间");
        }
        String candidateVersion = str(body, "candidateVersion");
        String parentVersion = str(body, "parentVersion");
        if (candidateVersion == null || candidateVersion.length() > 64
                || parentVersion == null || parentVersion.length() > 64) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST", "candidateVersion 与 parentVersion 必填且长度不超过 64");
        }
        String bundleDigest = trimToNull(str(body, "bundleDigest"));
        if (bundleDigest != null && !BUNDLE_DIGEST.matcher(bundleDigest).matches()) {
            throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "bundleDigest 必须为 64 位小写 hex");
        }
        String status = trimToNull(str(body, "status"));
        if (status == null) status = "RUNNING";
        if (!Set.of("RUNNING", "COMPLETED").contains(status)) {
            throw new ApiException(422, "INVALID_ROUND_STATUS", "status 仅允许 RUNNING 或 COMPLETED");
        }
        String candidateDiff = null;
        if (hasValue(body, "candidateDiff")) {
            candidateDiff = json(body.get("candidateDiff"));
        }
        String summary = null;
        if (hasValue(body, "summary")) {
            Object raw = body.get("summary");
            summary = raw instanceof String s ? s : json(raw);
        }
        String selectorReason = trimToNull(str(body, "selectorReason"));
        String memoryVersion = trimToNull(str(body, "memoryVersion"));
        String reflectionVersion = trimToNull(str(body, "reflectionVersion"));
        String selectorReasonCode = trimToNull(str(body, "selectorReasonCode"));
        if ((memoryVersion != null && memoryVersion.length() > 64)
                || (reflectionVersion != null && reflectionVersion.length() > 64)
                || (selectorReasonCode != null && selectorReasonCode.length() > 64)) {
            throw new ApiException(422, "INVALID_ROUND_REQUEST",
                    "memoryVersion、reflectionVersion、selectorReasonCode 长度不能超过 64");
        }

        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RsiRound existing = rounds.find(id, roundNo);
        if (existing != null) {
            if (!candidateVersion.equals(existing.candidateVersion())) {
                throw new ApiException(409, "ROUND_CANDIDATE_CONFLICT",
                        "轮次 " + roundNo + " 已登记不同候选: " + existing.candidateVersion());
            }
            rounds.updateNonIdentity(id, roundNo, status, bundleDigest, candidateDiff, summary,
                    selectorReason, memoryVersion, reflectionVersion, selectorReasonCode, now);
            return new RoundOutcome(false, roundView(rounds.find(id, roundNo)));
        }
        RsiRound row = new RsiRound(id, roundNo, status, parentVersion, candidateVersion, candidateDiff,
                selectorReason, summary, now, now, null, bundleDigest, memoryVersion, reflectionVersion,
                selectorReasonCode);
        try {
            rounds.insert(row, now);
            return new RoundOutcome(true, roundView(rounds.find(id, roundNo)));
        } catch (DuplicateKeyException ex) {
            RsiRound raced = rounds.find(id, roundNo);
            if (raced != null && candidateVersion.equals(raced.candidateVersion())) {
                rounds.updateNonIdentity(id, roundNo, status, bundleDigest, candidateDiff, summary,
                        selectorReason, memoryVersion, reflectionVersion, selectorReasonCode, now);
                return new RoundOutcome(false, roundView(rounds.find(id, roundNo)));
            }
            throw new ApiException(409, "ROUND_CANDIDATE_CONFLICT", "轮次 " + roundNo + " 已登记不同候选");
        }
    }

    private static final Map<String, Set<String>> ALLOWED_TRANSITIONS = Map.of(
            "QUEUED", Set.of("RUNNING", "CANCELLED", "FAILED"),
            "RUNNING", Set.of("INDEPENDENT_TESTING", "BUDGET_EXHAUSTED", "CANCELLING", "FAILED"),
            "INDEPENDENT_TESTING", Set.of("COMPLETED", "COMPLETED_INCOMPLETE_TEST", "BUDGET_EXHAUSTED", "CANCELLING", "FAILED"),
            "CANCELLING", Set.of("CANCELLED"));

    public Map<String, Object> transitionStatus(String id, Map<String, Object> body, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (id == null || !id.equals(auth.experimentId())) throw forbidden();
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        String target = trimToNull(str(body, "targetStatus"));
        if (target == null || !EXECUTION_STATUSES.contains(target)) {
            throw new ApiException(422, "INVALID_RSI_STATUS", "targetStatus 非法: " + target);
        }
        String reason = trimToNull(str(body, "reason"));
        String optimizerResource = null;
        if (hasValue(body, "optimizerResource")) {
            Object raw = body.get("optimizerResource");
            if (!(raw instanceof String s)) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "optimizerResource 必须为字符串");
            }
            if (!s.isBlank()) {
                if (s.length() > 256) {
                    throw new ApiException(422, "INVALID_REQUEST_BODY", "optimizerResource 长度不能超过 256");
                }
                optimizerResource = s;
            }
        }
        final String resource = optimizerResource;
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);

        slotLock.lock();
        try {
            TransactionTemplate tx = new TransactionTemplate(txManager);
            RsiExperiment updated = tx.execute(status -> {
                RsiExperiment e = rsi.lockById(id);
                if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + id);
                String current = e.executionStatus();
                if (target.equals(current)) return e;
                Set<String> allowed = ALLOWED_TRANSITIONS.getOrDefault(current, Set.of());
                if (!allowed.contains(target)) {
                    throw new ApiException(409, "INVALID_RSI_TRANSITION",
                            "非法实验状态迁移: " + current + " -> " + target);
                }
                if ("RUNNING".equals(target)) {
                    // Serialize with other experiments of the same agent on MySQL; JVM slotLock covers single instance.
                    jdbc.queryForList("SELECT agent_key FROM agents WHERE agent_key = ? AND deleted_at IS NULL FOR UPDATE",
                            String.class, e.agentKey());
                    if (rsi.countActive() >= maxActiveExperiments) {
                        throw new ApiException(409, "RSI_EXPERIMENT_SLOT_BUSY",
                                "已达最大并发活跃实验数 " + maxActiveExperiments + "，请稍后再试");
                    }
                }
                if ("CANCELLED".equals(target) && "CANCELLING".equals(current)) {
                    if (runs.countActiveByExperiment(id) > 0) {
                        throw new ApiException(409, "INVALID_RSI_TRANSITION", "子运行尚未全部收尾，不能置为 CANCELLED");
                    }
                }
                Map<String, Object> summary = parseSummary(e.summary());
                boolean summaryChanged = false;
                if ("RUNNING".equals(target)) {
                    summary.put("runningSince", RunJson.iso(now));
                    summaryChanged = true;
                }
                if (reason != null) {
                    summary.put("statusReason", reason);
                    summaryChanged = true;
                }
                if ("CANCELLED".equals(target)) {
                    summary.put("cancelConfirmedAt", RunJson.iso(now));
                    summaryChanged = true;
                }
                String summaryJson = summaryChanged ? json(summary) : e.summary();
                String newResource = e.optimizerResource();
                boolean setResource = "RUNNING".equals(target) && resource != null;
                if (setResource) newResource = resource;
                if (setResource) {
                    rsi.updateStatusResourceAndSummary(id, target, newResource, summaryJson, now);
                } else if (summaryChanged) {
                    rsi.updateStatusAndSummary(id, target, summaryJson, now);
                } else {
                    rsi.updateStatus(id, target, now);
                }
                return rsi.findById(id);
            });
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("experimentId", updated.id());
            out.put("executionStatus", updated.executionStatus());
            out.put("updatedAt", RunJson.iso(updated.updatedAt()));
            return out;
        } finally {
            slotLock.unlock();
        }
    }

    public RunCreateOutcome acceptRun(Map<String, Object> body, RsiTokenService.RsiAuth auth) {
        requireRole(auth, RsiTokenService.ROLE_RUNNER);
        if (body == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        String experimentId = str(body, "experimentId");
        if (experimentId == null || !experimentId.equals(auth.experimentId())) throw forbidden();
        RsiExperiment e = rsi.findById(experimentId);
        if (e == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + experimentId);

        String suiteId = str(body, "benchmarkSuiteId");
        String purpose = null;
        if (suiteId != null) {
            if (suiteId.equals(e.trainSuiteId())) purpose = "RSI_TRAIN";
            else if (suiteId.equals(e.valSuiteId())) purpose = "RSI_VAL";
            else if (suiteId.equals(e.testSuiteId())) purpose = "RSI_TEST";
        }
        if (purpose == null) {
            throw new ApiException(422, "RSI_SUITE_MISMATCH", "benchmarkSuiteId 不属于本实验的三集");
        }
        Integer rsiRoundNo = intValue(body.get("rsiRoundNo"));
        if (rsiRoundNo == null) {
            throw new ApiException(422, "INVALID_RSI_ROUND", "rsiRoundNo 必填且为整数");
        }
        String agentReleaseId = trimToNull(str(body, "agentReleaseId"));
        String candidateVersion = trimToNull(str(body, "candidateVersion"));
        String bundleDigestInput = trimToNull(str(body, "bundleDigest"));
        String idemKey = trimToNull(str(body, "idempotencyKey"));
        if (idemKey == null || idemKey.length() > 128 || hasControlChar(idemKey)) {
            throw new ApiException(422, "INVALID_IDEMPOTENCY_KEY", "idempotencyKey 必填且长度 1..128");
        }
        String rerunOfRunId = trimToNull(str(body, "rerunOfRunId"));
        if (rerunOfRunId != null) {
            if (rerunOfRunId.length() > 64) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "rerunOfRunId 长度不能超过 64");
            }
            RunRecord rerunSource = runs.findById(rerunOfRunId);
            if (rerunSource == null || !experimentId.equals(rerunSource.rsiExperimentId())) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "rerunOfRunId 不属于本实验: " + rerunOfRunId);
            }
        }

        Map<String, Object> budget = parseObject(e.budgetJson());
        Integer maxRounds = intValue(budget.get("maxRounds"));
        if (maxRounds == null || maxRounds < 1) maxRounds = 1;

        boolean candidateBranch = candidateVersion != null;
        if (candidateBranch == (agentReleaseId != null)) {
            throw new ApiException(422, "RSI_SUBJECT_MISMATCH",
                    "agentReleaseId 与 candidateVersion 必须二选一（不能同时为空或同时非空）");
        }
        AgentRelease baseRelease = agents.findRelease(e.baseReleaseId());
        if (baseRelease == null) {
            throw new ApiException(422, "RSI_SUBJECT_MISMATCH", "实验基线发布不存在: " + e.baseReleaseId());
        }
        String effectiveBundleDigest;
        String storedAgentReleaseId;
        String storedCandidateVersion;
        if (!candidateBranch) {
            if (!agentReleaseId.equals(e.baseReleaseId())) {
                throw new ApiException(422, "RSI_SUBJECT_MISMATCH",
                        "基线分支 agentReleaseId 必须等于实验 baseReleaseId: " + e.baseReleaseId());
            }
            if (bundleDigestInput != null && !bundleDigestInput.equals(baseRelease.bundleDigest())) {
                throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "基线分支 bundleDigest 与基线发布不一致");
            }
            effectiveBundleDigest = baseRelease.bundleDigest();
            storedAgentReleaseId = agentReleaseId;
            storedCandidateVersion = null;
        } else {
            RsiRound round = rounds.findByCandidate(experimentId, candidateVersion);
            if (round == null) {
                throw new ApiException(422, "RSI_CANDIDATE_UNREGISTERED",
                        "候选未在本实验轮次中登记: " + candidateVersion);
            }
            if (bundleDigestInput == null || !BUNDLE_DIGEST.matcher(bundleDigestInput).matches()) {
                throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "候选分支 bundleDigest 必填为 64 位小写 hex");
            }
            if (round.bundleDigest() != null && !round.bundleDigest().isBlank()
                    && !round.bundleDigest().equals(bundleDigestInput)) {
                throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "bundleDigest 与已登记轮次不一致");
            }
            effectiveBundleDigest = bundleDigestInput;
            storedAgentReleaseId = null;
            storedCandidateVersion = candidateVersion;
        }
        Map<String, Object> bundleArtifact = candidateBranch
                ? bundleService.requireCandidateArtifact(effectiveBundleDigest) : null;

        if ("RSI_TRAIN".equals(purpose)) {
            if (rsiRoundNo < 1 || rsiRoundNo > maxRounds) {
                throw new ApiException(422, "INVALID_RSI_ROUND", "RSI_TRAIN 轮次必须在 1.." + maxRounds);
            }
        } else if ("RSI_VAL".equals(purpose)) {
            if (rsiRoundNo < 0 || rsiRoundNo > maxRounds) {
                throw new ApiException(422, "INVALID_RSI_ROUND", "RSI_VAL 轮次必须在 0.." + maxRounds);
            }
        } else if (rsiRoundNo != 0) {
            throw new ApiException(422, "INVALID_RSI_ROUND", "RSI_TEST 轮次固定为 0");
        }

        BenchmarkSuite suite = suites.findById(suiteId);
        List<BenchmarkCase> orderedCases = validateRsiSuite(suite, purpose, purpose, baseRelease);
        ModelDeployment model;
        try {
            model = modelDeployments.requireUsableForCloudRun(e.targetModelDeploymentId(), Set.of());
        } catch (ApiException ex) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", ex.getMessage());
        }

        Map<String, Object> summary = parseSummary(e.summary());
        Map<String, Object> frozen = subMap(summary, "frozen");
        Map<String, Object> runtimeProfile = asMap(frozen.get("runtimeProfile"));
        if (runtimeProfile == null) runtimeProfile = RuntimeProfileSupport.normalize(null);
        ComparisonScope scope = ComparisonScopeSupport.scope(e.agentKey(), suite.benchmarkSuiteId(), model.id(),
                e.runtimeProfileDigest(), e.evaluatorVersion());
        String scopeKey = ComparisonScopeSupport.comparisonScopeKey(scope);

        Map<String, Object> digestFields = new LinkedHashMap<>();
        digestFields.put("experimentId", experimentId);
        digestFields.put("benchmarkSuiteId", suiteId);
        digestFields.put("runPurpose", purpose);
        digestFields.put("rsiRoundNo", rsiRoundNo);
        digestFields.put("agentReleaseId", storedAgentReleaseId);
        digestFields.put("candidateVersion", storedCandidateVersion);
        digestFields.put("bundleDigest", effectiveBundleDigest);
        String digest = sha256Hex(BenchmarkRunRequestSupport.canonicalize(mapper.valueToTree(digestFields)));

        String createdBy = "rsi:" + experimentId;
        RunRecord existing = runs.findByIdempotencyKey(createdBy, idemKey);
        if (existing != null) {
            if (digest.equals(existing.requestDigest())) {
                return new RunCreateOutcome(false, runService.detailView(existing, true));
            }
            throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的运行创建参数");
        }

        String execStatus = e.executionStatus();
        if ("RUNNING".equals(execStatus)) {
            if ("RSI_TEST".equals(purpose)) {
                throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验处于 RUNNING，尚不能受理 RSI_TEST");
            }
        } else if ("INDEPENDENT_TESTING".equals(execStatus)) {
            if (!"RSI_TEST".equals(purpose)) {
                throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验处于 INDEPENDENT_TESTING，仅受理 RSI_TEST");
            }
        } else {
            throw new ApiException(409, "INVALID_RSI_TRANSITION",
                    "实验当前状态 " + execStatus + " 不受理新运行");
        }

        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        String runId = "RUN-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        Map<String, Object> manifest;
        try {
            manifest = FrozenManifestBuilder.buildRsi(new FrozenManifestBuilder.RsiInput(
                    runId, createdBy, experimentId, e.policyId(), purpose, rsiRoundNo, baseRelease,
                    storedAgentReleaseId, storedCandidateVersion, effectiveBundleDigest, model, suite, orderedCases,
                    runtimeProfile, e.runtimeProfileDigest(), e.evaluatorVersion(), scope.toMap(), scopeKey,
                    RunJson.iso(now)), bundleArtifact);
        } catch (RequestValidationException ex) {
            throw new ApiException(ex.status(), ex.code(), ex.getMessage());
        }
        String manifestJson = FrozenManifestBuilder.toJson(manifest);
        final String finalPurpose = purpose;
        RunRecord row = new RunRecord(runId, e.agentKey(), storedAgentReleaseId, suite.benchmarkSuiteId(),
                model.id(), suite.corpusRevisionId(), e.runtimeProfileDigest(), e.evaluatorVersion(), "QUEUED",
                createdBy, rerunOfRunId, manifestJson, 1L, 0, null, null, idemKey, digest, now, null, null, now,
                storedCandidateVersion, experimentId, rsiRoundNo, finalPurpose);
        List<String> caseIds = orderedCases.stream().map(BenchmarkCase::benchmarkCaseId).toList();
        try {
            TransactionTemplate tx = new TransactionTemplate(txManager);
            tx.executeWithoutResult(status -> {
                RsiExperiment locked = rsi.lockById(experimentId);
                if (locked == null) {
                    throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + experimentId);
                }
                String lockedStatus = locked.executionStatus();
                if ("RUNNING".equals(lockedStatus)) {
                    if ("RSI_TEST".equals(finalPurpose)) {
                        throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验处于 RUNNING，尚不能受理 RSI_TEST");
                    }
                } else if ("INDEPENDENT_TESTING".equals(lockedStatus)) {
                    if (!"RSI_TEST".equals(finalPurpose)) {
                        throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验处于 INDEPENDENT_TESTING，仅受理 RSI_TEST");
                    }
                } else {
                    throw new ApiException(409, "INVALID_RSI_TRANSITION",
                            "实验当前状态 " + lockedStatus + " 不受理新运行");
                }
                runs.insert(row, now);
                results.insertNotRunRows(newResultIds(caseIds.size()), runId, caseIds, now);
            });
        } catch (DuplicateKeyException ex) {
            for (int i = 0; i < 20; i++) {
                RunRecord raced = runs.findByIdempotencyKey(createdBy, idemKey);
                if (raced != null) {
                    if (digest.equals(raced.requestDigest())) {
                        return new RunCreateOutcome(false, runService.detailView(raced, true));
                    }
                    throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的运行创建参数");
                }
                try { Thread.sleep(50); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
            throw new ApiException(409, "RESOURCE_CONFLICT", "运行创建发生并发冲突，请稍后重试");
        }
        return new RunCreateOutcome(true, runService.detailView(runs.findById(runId), true));
    }

    private static boolean hasControlChar(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f) return true;
        }
        return false;
    }

    private static List<String> newResultIds(int count) {
        List<String> ids = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            ids.add("res-" + UUID.randomUUID().toString().replace("-", "").substring(0, 24));
        }
        return ids;
    }

    // ------------------------------------------------------------------
    // Internal: run detail / comparison / evidence
    // ------------------------------------------------------------------

    public Map<String, Object> internalRunDetail(String runId, RsiTokenService.RsiAuth auth) {
        RunRecord run = runs.findById(runId);
        if (run == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        if (auth.experimentId() == null || !auth.experimentId().equals(run.rsiExperimentId())) throw forbidden();
        if (RsiTokenService.ROLE_OPTIMIZER.equals(auth.role()) && !"RSI_TRAIN".equals(run.runPurpose())) {
            throw forbidden();
        }
        return runService.detailView(run, true);
    }

    public Map<String, Object> comparison(String runId, RsiTokenService.RsiAuth auth) {
        if (!RsiTokenService.ROLE_RUNNER.equals(auth.role())) throw forbidden();
        RunRecord run = runs.findById(runId);
        if (run == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        if (!auth.experimentId().equals(run.rsiExperimentId())) throw forbidden();
        Map<String, Object> manifest = parseObject(run.frozenManifestJson());
        Map<String, Object> model = subMap(manifest, "model");
        Map<String, Object> agent = subMap(manifest, "agent");
        Map<String, Integer> counts = results.countByRunId(runId);
        Map<String, Object> metrics = BenchmarkRunMetrics.compute(counts);
        Object params = model.get("parameters");
        String parametersHash;
        try {
            parametersHash = sha256Hex(CanonicalJson.canonicalize(mapper.valueToTree(params == null ? Map.of() : params)));
        } catch (RuntimeException ex) {
            parametersHash = null;
        }
        Map<String, String> caseKeys = new HashMap<>();
        Object suiteObj = manifest.get("suite");
        if (suiteObj instanceof Map<?, ?> suiteMap && suiteMap.get("cases") instanceof List<?> list) {
            for (Object c : list) {
                if (c instanceof Map<?, ?> m) {
                    Object id = m.get("id");
                    Object key = m.get("caseKey");
                    if (id != null) caseKeys.put(String.valueOf(id), key == null ? null : String.valueOf(key));
                }
            }
        }
        List<Map<String, Object>> caseRows = new ArrayList<>();
        for (RunCaseRow r : results.findByRunId(runId, false)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("benchmarkCaseId", r.caseId());
            item.put("caseKey", caseKeys.get(r.caseId()));
            item.put("verdict", r.verdict());
            caseRows.add(item);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("runId", run.id());
        out.put("id", run.id());
        out.put("benchmarkSuiteId", run.suiteId());
        out.put("status", run.status());
        out.put("runPurpose", run.runPurpose());
        out.put("corpusRev", run.corpusRev());
        out.put("evaluatorVersion", run.evaluatorVersion());
        out.put("modelDeploymentId", run.modelDeploymentId());
        out.put("modelFingerprint", text(model.get("modelFingerprint")));
        out.put("modelParametersHash", parametersHash);
        out.put("runtimeProfileDigest", run.runtimeProfileDigest());
        out.put("evalImageDigest", text(agent.get("evalImageDigest")));
        out.put("bundleDigest", text(agent.get("bundleDigest")));
        out.put("candidateVersion", run.candidateVersion());
        out.put("agentReleaseId", run.agentReleaseId());
        out.put("outcomeCounts", metrics.get("outcomeCounts"));
        out.put("decidableCount", metrics.get("decidableCount"));
        out.put("totalCount", metrics.get("totalCount"));
        out.put("passRate", metrics.get("passRate"));
        out.put("coverageRate", metrics.get("coverageRate"));
        out.put("cases", caseRows);
        return out;
    }

    public ResponseEntity<byte[]> evidence(String runId, String resultId, String evidenceId,
                                           RsiTokenService.RsiAuth auth) {
        RunRecord run = runs.findById(runId);
        if (run == null) throw new ApiException(404, "NOT_FOUND", "评测运行不存在");
        if (!auth.experimentId().equals(run.rsiExperimentId())) throw forbidden();
        if (RsiTokenService.ROLE_OPTIMIZER.equals(auth.role()) && !"RSI_TRAIN".equals(run.runPurpose())) {
            throw forbidden();
        }
        return runService.evidence(runId, resultId, evidenceId);
    }

    private static void requireRole(RsiTokenService.RsiAuth auth, String... roles) {
        if (auth == null || auth.role() == null) throw new ApiException(401, "UNAUTHENTICATED", "缺少 RSI 认证上下文");
        for (String role : roles) if (role.equals(auth.role())) return;
        throw forbidden();
    }

    // ------------------------------------------------------------------
    // Cancelling reconciliation + views
    // ------------------------------------------------------------------

    public void sweepCancelling() {
        for (String id : rsi.listCancellingIds()) reconcileCancelling(id);
    }

    private void reconcileCancelling(String id) {
        TransactionTemplate tx = new TransactionTemplate(txManager);
        tx.executeWithoutResult(txStatus -> {
            RsiExperiment e = rsi.lockById(id);
            if (e == null || !"CANCELLING".equals(e.executionStatus())) return;
            Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
            Instant updated = e.updatedAt() == null ? e.createdAt() : e.updatedAt();
            boolean fallbackExpired = updated != null && !now.isBefore(updated.plusSeconds(cancelFallbackSeconds));
            boolean noActiveChildren = runs.countActiveByExperiment(id) == 0;
            if (noActiveChildren || fallbackExpired) {
                Map<String, Object> summary = parseSummary(e.summary());
                summary.put("cancelConfirmedAt", RunJson.iso(now));
                if (!noActiveChildren) summary.put("cancelFallback", true);
                rsi.updateStatusAndSummaryIfStatus(id, "CANCELLING", "CANCELLED", json(summary), now);
            }
        });
    }

    private Map<String, Object> parseSummary(String raw) {
        Map<String, Object> summary = parseObject(raw);
        if (summary == null) summary = new LinkedHashMap<>();
        return summary;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> subMap(Map<String, Object> map, String key) {
        Object v = map == null ? null : map.get(key);
        return v instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    private static String text(Object v) { return v == null ? null : String.valueOf(v); }

    private Map<String, Object> detailView(RsiExperiment e) {
        Map<String, Object> summary = parseSummary(e.summary());
        Map<String, Object> frozen = subMap(summary, "frozen");
        Map<String, Object> scope = parseObject(e.targetScope());
        Map<String, Object> budget = parseObject(e.budgetJson());
        AgentRelease release = agents.findRelease(e.baseReleaseId());
        List<Map<String, Object>> roundViews = new ArrayList<>();
        RsiRound selectedRound = null;
        for (RsiRound r : rounds.listByExperiment(e.id())) {
            roundViews.add(roundView(r));
            if (e.selectedRoundNo() != null && e.selectedRoundNo() == r.roundNo()) selectedRound = r;
        }
        Map<String, Object> selectedCandidate = null;
        if (e.selectedRoundNo() != null && selectedRound != null) {
            selectedCandidate = new LinkedHashMap<>();
            selectedCandidate.put("roundNo", selectedRound.roundNo());
            selectedCandidate.put("candidateVersion", selectedRound.candidateVersion());
            selectedCandidate.put("parentVersion", selectedRound.parentVersion());
            selectedCandidate.put("bundleDigest", selectedRound.bundleDigest());
            selectedCandidate.put("selectorReason", selectedRound.selectorReason());
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", e.id());
        out.put("experimentId", e.id());
        out.put("agentKey", e.agentKey());
        out.put("baseReleaseId", e.baseReleaseId());
        out.put("baseVersion", release == null ? frozen.get("baseVersion") : release.version());
        out.put("baseBundleDigest", release == null ? frozen.get("bundleDigest") : release.bundleDigest());
        out.put("baseEvalImageDigest", release == null ? frozen.get("evalImageDigest") : release.evalImageDigest());
        out.put("targetModelDeploymentId", e.targetModelDeploymentId());
        out.put("runtimeProfileDigest", e.runtimeProfileDigest());
        out.put("evaluatorVersion", e.evaluatorVersion());
        out.put("evaluatorVersionId", e.evaluatorVersion());
        out.put("runtimeProfile", frozen.get("runtimeProfile"));
        out.put("targetScope", scope);
        out.put("policyId", e.policyId());
        out.put("optimizerResource", e.optimizerResource());
        out.put("budget", budget);
        out.put("trainSuiteId", e.trainSuiteId());
        out.put("valSuiteId", e.valSuiteId());
        out.put("testSuiteId", e.testSuiteId());
        out.put("selectedRoundNo", e.selectedRoundNo());
        out.put("summary", summary);
        out.put("executionStatus", e.executionStatus());
        out.put("adoptionStatus", e.adoptionStatus());
        out.put("status", "NONE".equals(e.adoptionStatus()) ? e.executionStatus() : e.adoptionStatus());
        out.put("reflectionEnabled", frozen.getOrDefault("reflectionEnabled", true));
        out.put("regressionTolerance", frozen.getOrDefault("regressionTolerance", 0));
        out.put("guardCaseIds", frozen.getOrDefault("guardCaseIds", List.of()));
        out.put("rounds", roundViews);
        out.put("usage", Map.of("usedCaseExecutions", runs.countExecutedCasesByExperiment(e.id())));
        out.put("baselineValidation", buildBaselineValidationSummary(e));
        out.put("independentTest", buildIndependentTest(e));
        out.put("selectedCandidate", selectedCandidate);
        out.put("createdAt", RunJson.iso(e.createdAt()));
        out.put("updatedAt", RunJson.iso(e.updatedAt()));
        out.put("createdBy", e.createdBy());
        return out;
    }

    private Map<String, Object> roundView(RsiRound r) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("roundNo", r.roundNo());
        out.put("candidateVersion", r.candidateVersion());
        out.put("parentVersion", r.parentVersion());
        out.put("status", r.status());
        out.put("bundleDigest", r.bundleDigest());
        out.put("candidateDiff", parseLoose(r.candidateDiff()));
        out.put("selectorReason", r.selectorReason());
        out.put("summary", parseLoose(r.summary()));
        out.put("memoryVersion", r.memoryVersion());
        out.put("reflectionVersion", r.reflectionVersion());
        out.put("selectorReasonCode", r.selectorReasonCode());
        out.put("createdAt", RunJson.iso(r.createdAt()));
        out.put("updatedAt", RunJson.iso(r.updatedAt()));
        return out;
    }

    private Object parseLoose(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            JsonNode node = mapper.readTree(raw);
            if (node != null && node.isTextual()) {
                String inner = node.asText();
                if (inner.startsWith("{") || inner.startsWith("[")) return mapper.convertValue(mapper.readTree(inner), Object.class);
                return inner;
            }
            return mapper.convertValue(node, Object.class);
        } catch (RuntimeException ex) {
            return raw;
        }
    }

    private record Cursor(Instant createdAt, String id) {}

    private static String encodeCursor(Instant createdAt, String id) {
        try {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("createdAt", RunJson.iso(createdAt));
            map.put("id", id);
            byte[] bytes = new ObjectMapper().writeValueAsString(map).getBytes(StandardCharsets.UTF_8);
            return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        } catch (Exception ex) {
            throw new ApiException(500, "INVALID_RSI_CURSOR", "无法生成游标");
        }
    }

    private static Cursor decodeCursor(String cursor) {
        if (blank(cursor)) return null;
        try {
            byte[] bytes = Base64.getUrlDecoder().decode(cursor.trim());
            JsonNode node = new ObjectMapper().readTree(new String(bytes, StandardCharsets.UTF_8));
            if (node == null || !node.isObject()) throw new IllegalArgumentException("not object");
            String at = node.path("createdAt").asText("");
            String id = node.path("id").asText("");
            if (at.isBlank() || id.isBlank()) throw new IllegalArgumentException("missing fields");
            return new Cursor(Instant.parse(at), id);
        } catch (Exception ex) {
            throw new ApiException(422, "INVALID_RSI_CURSOR", "cursor 非法");
        }
    }
}
