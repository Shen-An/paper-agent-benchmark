package org.paperagent.platform.service;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.paperagent.model.ComparisonScope;
import org.paperagent.model.ComparisonScopeSupport;
import org.paperagent.model.ModelChannelException;
import org.paperagent.model.RuntimeProfileSupport;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.CreateRunRequest;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.domain.RunCaseRow;
import org.paperagent.platform.domain.RunJson;
import org.paperagent.platform.domain.RunRecord;
import org.paperagent.platform.domain.RunSummary;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.repository.BenchmarkCaseRepository;
import org.paperagent.platform.repository.BenchmarkResultRepository;
import org.paperagent.platform.repository.BenchmarkRunRepository;
import org.paperagent.platform.repository.BenchmarkSuiteRepository;
import org.paperagent.platform.storage.InvalidObjectKeyException;
import org.paperagent.platform.storage.S3ObjectStore;
import org.paperagent.platform.storage.StorageException;
import org.paperagent.platform.storage.StoredObject;
import org.paperagent.platform.web.ApiException;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
public class BenchmarkRunService {
    public static final String UNPINNED_WARNING_MESSAGE =
            "该模型未固定部署修订，评测结果可能无法完全复现（指纹仅代表配置快照）";
    private static final Pattern CORPUS_REV = Pattern.compile("^[A-Za-z0-9._-]{1,128}$");
    private static final Set<String> REVIEW_VERDICTS = Set.of("PASSED", "FAILED");
    private static final Set<String> INLINE_TYPES = Set.of(
            "text/plain", "text/markdown", "application/json");

    private final BenchmarkRunRepository runs;
    private final BenchmarkResultRepository results;
    private final AgentRepository agents;
    private final BenchmarkSuiteRepository suites;
    private final BenchmarkCaseRepository cases;
    private final ModelDeploymentService modelDeployments;
    private final ObjectProvider<S3ObjectStore> s3Provider;
    private final ObjectMapper mapper;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final String corpusStoreDir;
    private final int cancelFallbackSeconds;
    private final int maxAttempts;
    private final int defaultLeaseSeconds;
    private final PlatformTransactionManager txManager;

    public BenchmarkRunService(BenchmarkRunRepository runs, BenchmarkResultRepository results,
                               AgentRepository agents, BenchmarkSuiteRepository suites,
                               BenchmarkCaseRepository cases, ModelDeploymentService modelDeployments,
                               ObjectProvider<S3ObjectStore> s3Provider, ObjectMapper mapper, JdbcTemplate jdbc,
                               Clock clock, PlatformTransactionManager txManager,
                               @Value("${paper-agent.corpus.store-dir:/var/lib/paper-agent/corpora}") String corpusStoreDir,
                               @Value("${paper-agent.run.cancel-fallback-seconds:30}") int cancelFallbackSeconds,
                               @Value("${paper-agent.worker.max-attempts:3}") int maxAttempts,
                               @Value("${paper-agent.worker.lease-seconds:60}") int defaultLeaseSeconds) {
        this.runs = runs;
        this.results = results;
        this.agents = agents;
        this.suites = suites;
        this.cases = cases;
        this.modelDeployments = modelDeployments;
        this.s3Provider = s3Provider;
        this.mapper = mapper;
        this.jdbc = jdbc;
        this.clock = clock;
        this.txManager = txManager;
        this.corpusStoreDir = corpusStoreDir;
        this.cancelFallbackSeconds = cancelFallbackSeconds;
        this.maxAttempts = maxAttempts;
        this.defaultLeaseSeconds = defaultLeaseSeconds;
    }

    public record CreateOutcome(boolean created, Map<String, Object> view) {}

    // ------------------------------------------------------------------
    // Create (UC-01)
    // ------------------------------------------------------------------

    public CreateOutcome create(CreateRunRequest req, String headerIdempotencyKey, String actor) {
        TransactionTemplate tx = new TransactionTemplate(txManager);
        try {
            return tx.execute(status -> doCreateInTransaction(req, headerIdempotencyKey, actor));
        } catch (DuplicateKeyException ex) {
            return resolveConcurrentCreateAfterRollback(req, headerIdempotencyKey, actor);
        }
    }

    private CreateOutcome doCreateInTransaction(CreateRunRequest req, String headerIdempotencyKey, String actor) {
        if (req == null) throw new ApiException(422, "INVALID_REQUEST_BODY", "请求体必填");
        try {
            String idemKey = BenchmarkRunRequestSupport.normalizeIdempotencyKey(req.idempotencyKey(), headerIdempotencyKey);
            if (blank(req.agentReleaseId()) || blank(req.modelDeploymentId()) || blank(req.benchmarkSuiteId())) {
                throw new ApiException(422, "INVALID_BENCHMARK_RUN",
                        "缺少必填字段：agentReleaseId、modelDeploymentId、benchmarkSuiteId 均为必填");
            }
            BenchmarkSuite suite = suites.findById(req.benchmarkSuiteId().trim());
            String effectiveCorpusRev = !blank(req.corpusRevisionId())
                    ? req.corpusRevisionId().trim()
                    : (suite == null ? null : suite.corpusRevisionId());

            Map<String, Object> normalizedRuntime;
            try {
                normalizedRuntime = RuntimeProfileSupport.normalize(req.runtimeProfile());
            } catch (ModelChannelException ex) {
                throw new ApiException(ex.httpStatus(), ex.code(), ex.getMessage());
            }
            String evaluatorVersionId;
            try {
                evaluatorVersionId = RuntimeProfileSupport.evaluatorVersionId(req.evaluatorVersionId());
            } catch (ModelChannelException ex) {
                throw new ApiException(ex.httpStatus(), ex.code(), ex.getMessage());
            }
            String digest = BenchmarkRunRequestSupport.requestDigest(req.agentReleaseId().trim(),
                    req.modelDeploymentId().trim(), req.benchmarkSuiteId().trim(), effectiveCorpusRev,
                    normalizedRuntime, evaluatorVersionId, req.changeDimension());

            // Step 2: idempotency replay / conflict
            if (idemKey != null) {
                RunRecord existing = runs.findByIdempotencyKey(actor, idemKey);
                if (existing != null) {
                    if (digest.equals(existing.requestDigest())) {
                        return new CreateOutcome(false, detailView(existing, true));
                    }
                    throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的创建请求参数");
                }
            }

            // Step 3: release + agent
            AgentRelease release = agents.findRelease(req.agentReleaseId().trim());
            if (release == null) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "Agent 发布版本不存在: " + req.agentReleaseId());
            }
            AgentRepository.AgentRecord agent = agents.findAgent(release.agentKey());
            if (agent == null || !agent.enabled()) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "Agent 不存在或已停用: " + release.agentKey());
            }
            if (!blank(req.agentKey()) && !req.agentKey().trim().equals(release.agentKey())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                        "请求中的 agentKey 与发布版本所属 Agent 不一致");
            }

            // Step 4: suite admissibility
            if (suite == null || suite.versionNo() <= 0 || suite.publishedAt() == null
                    || !"PUBLISHED".equals(suite.status())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "评测集不存在或尚未发布已冻结版本");
            }
            if (!"REGRESSION".equals(suite.purpose())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "普通评测运行仅接受 purpose=REGRESSION 的评测集");
            }
            if (!blank(req.candidateVersion()) || !blank(req.rsiExperimentId())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                        "普通评测运行不接受 candidateVersion 或 rsiExperimentId 字段");
            }
            if (suite.compatibleAgents() != null && !suite.compatibleAgents().isEmpty()
                    && !suite.compatibleAgents().contains(release.agentKey())) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                        "评测集不兼容该 Agent: " + release.agentKey());
            }

            // Step 5: corpus snapshot
            String corpusRev = suite.corpusRevisionId();
            if (!blank(req.corpusRevisionId()) && !req.corpusRevisionId().trim().equals(corpusRev)) {
                throw new ApiException(422, "CORPUS_SOURCE_MISMATCH",
                        "corpusRevisionId 与评测集冻结的语料修订不一致");
            }
            String corpusProblem = corpusSnapshotProblem(corpusRev);
            if (corpusProblem != null) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", corpusProblem);
            }
            List<BenchmarkCase> orderedCases = loadOrderedCases(suite);
            if (orderedCases == null) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "评测集用例快照缺失或未全部发布");
            }
            String capabilityProblem = capabilityProblem(release, orderedCases);
            if (capabilityProblem != null) {
                throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", capabilityProblem);
            }

            // Step 6: model deployment (007 SSRF whitelist + LOCAL_ENDPOINT + enabled)
            ModelDeployment model;
            try {
                model = modelDeployments.requireUsableForCloudRun(req.modelDeploymentId().trim(), Set.of());
            } catch (ApiException ex) {
                throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", ex.getMessage());
            }

            // Step 7: runtime profile digest + comparison scope
            String runtimeProfileDigest = RuntimeProfileSupport.runtimeProfileDigest(normalizedRuntime);
            ComparisonScope scope = ComparisonScopeSupport.scope(release.agentKey(),
                    suite.benchmarkSuiteId(), model.id(), runtimeProfileDigest, evaluatorVersionId);
            String scopeKey = ComparisonScopeSupport.comparisonScopeKey(scope);

            Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
            String runId = newRunId();
            Map<String, Object> manifest;
            try {
                manifest = FrozenManifestBuilder.build(new FrozenManifestBuilder.Input(
                        runId, actor, "REGRESSION", release, model, suite, orderedCases,
                        normalizedRuntime, runtimeProfileDigest, evaluatorVersionId,
                        scope.toMap(), scopeKey, trimToNull(req.changeDimension()),
                        RunJson.iso(now)));
            } catch (RequestValidationException ex) {
                throw new ApiException(ex.status(), ex.code(), ex.getMessage());
            }
            String manifestJson = FrozenManifestBuilder.toJson(manifest);
            RunRecord row = new RunRecord(runId, release.agentKey(), release.releaseId(), suite.benchmarkSuiteId(),
                    model.id(), corpusRev, runtimeProfileDigest, evaluatorVersionId, "QUEUED", actor, null,
                    manifestJson, 1L, 0, null, null, idemKey, digest, now, null, null, now);
            runs.insert(row, now);
            results.insertNotRunRows(newResultIds(orderedCases.size()), runId,
                    orderedCases.stream().map(BenchmarkCase::benchmarkCaseId).toList(), now);
            RunRecord saved = runs.findById(runId);
            return new CreateOutcome(true, detailView(saved, true));
        } catch (RequestValidationException ex) {
            throw new ApiException(ex.status(), ex.code(), ex.getMessage());
        }
    }

    /** Runs AFTER the failed transaction has rolled back so InnoDB reads use a fresh committed snapshot. */
    private CreateOutcome resolveConcurrentCreateAfterRollback(CreateRunRequest req, String headerKey, String actor) {
        String idemKey = BenchmarkRunRequestSupport.normalizeIdempotencyKey(
                req == null ? null : req.idempotencyKey(), headerKey);
        if (idemKey != null) {
            for (int attempt = 0; attempt < 20; attempt++) {
                RunRecord existing = runs.findByIdempotencyKey(actor, idemKey);
                if (existing != null) {
                    Map<String, Object> normRuntime = RuntimeProfileSupport.normalize(req.runtimeProfile());
                    String ev = RuntimeProfileSupport.evaluatorVersionId(req.evaluatorVersionId());
                    String digest = BenchmarkRunRequestSupport.requestDigest(
                            req.agentReleaseId().trim(), req.modelDeploymentId().trim(), req.benchmarkSuiteId().trim(),
                            existing.corpusRev(), normRuntime, ev, req.changeDimension());
                    if (digest.equals(existing.requestDigest())) {
                        return new CreateOutcome(false, detailView(existing, true));
                    }
                    throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的创建请求参数");
                }
                try { Thread.sleep(50); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
            }
        }
        throw new ApiException(409, "RESOURCE_CONFLICT", "运行创建发生并发冲突，请稍后重试");
    }

    // ------------------------------------------------------------------
    // Query (list / detail)
    // ------------------------------------------------------------------

    public Map<String, Object> list(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                    String status, Integer limit, String cursor) {
        return list(agentKey, benchmarkSuiteId, modelDeploymentId, status, null, limit, cursor);
    }

    public Map<String, Object> list(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                    String status, String runPurpose, Integer limit, String cursor) {
        int size = limit == null ? 50 : limit;
        if (size < 1 || size > 200) throw new ApiException(422, "INVALID_LIMIT", "limit 必须在 1 到 200 之间");
        String statusFilter = blank(status) ? null : status.trim();
        if (statusFilter != null && !BenchmarkRunMetrics.RUN_STATUSES.contains(statusFilter)) {
            throw new ApiException(422, "INVALID_RUN_FILTER", "status 必须为七态之一: " + statusFilter);
        }
        String purposeFilter = blank(runPurpose) ? null : runPurpose.trim();
        if (purposeFilter != null && !BenchmarkRunRepository.RUN_PURPOSES.contains(purposeFilter)) {
            throw new ApiException(422, "INVALID_RUN_PURPOSE", "runPurpose 必须为 REGRESSION/RSI_TRAIN/RSI_VAL/RSI_TEST 之一");
        }
        Cursor decoded = decodeCursor(cursor);
        sweepCancelFallbacks();
        List<RunRecord> rows = runs.listPage(agentKey, benchmarkSuiteId, modelDeploymentId, statusFilter,
                purposeFilter, decoded == null ? null : decoded.createdAt(), decoded == null ? null : decoded.id(),
                size + 1);
        boolean hasMore = rows.size() > size;
        List<RunRecord> page = hasMore ? rows.subList(0, size) : rows;
        Map<String, Map<String, Integer>> counts = results.countByRunIds(page.stream().map(RunRecord::id).toList());
        List<Map<String, Object>> items = new ArrayList<>();
        Map<String, ModelDeployment> models = loadModelsForList(page);
        Map<String, String> releaseVersions = loadReleaseVersionsForList(page);
        for (RunRecord row : page) {
            items.add(listView(row, counts.getOrDefault(row.id(), Map.of()), models, releaseVersions));
        }
        String nextCursor = null;
        if (hasMore) {
            RunRecord last = page.get(page.size() - 1);
            nextCursor = encodeCursor(last.createdAt(), last.id());
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        out.put("nextCursor", nextCursor);
        return out;
    }

    public Map<String, Object> get(String id, boolean includeResults) {
        sweepCancelFallbacks();
        RunRecord row = runs.findById(id);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + id);
        return detailView(row, includeResults);
    }

    @SuppressWarnings("unchecked")
    Map<String, Object> detailView(RunRecord row, boolean includeResults) {
        Map<String, Object> manifest = parseManifest(row.frozenManifestJson());
        Map<String, Map<String, Integer>> counts = new HashMap<>();
        counts.put(row.id(), results.countByRunId(row.id()));
        Map<String, Object> view = baseView(row, counts.get(row.id()), manifest, true);
        view.put("frozenManifest", manifest);
        view.put("runtimeProfile", manifest.get("runtimeProfile"));
        view.put("comparisonScope", manifest.get("comparisonScope"));
        List<Map<String, Object>> caseResults = new ArrayList<>();
        if (includeResults) {
            List<RunCaseRow> rows = results.findByRunId(row.id(), true);
            List<String> order = manifestCaseIds(manifest);
            Map<String, Map<String, Object>> snapshots = manifestCaseSnapshots(manifest);
            Map<String, RunCaseRow> byCase = new LinkedHashMap<>();
            for (RunCaseRow r : rows) byCase.put(r.caseId(), r);
            List<String> sorted = new ArrayList<>(order);
            for (RunCaseRow r : rows) if (!sorted.contains(r.caseId())) sorted.add(r.caseId());
            for (String caseId : sorted) {
                RunCaseRow r = byCase.get(caseId);
                if (r == null) continue;
                caseResults.add(caseResult(r, snapshots.get(caseId)));
            }
        }
        view.put("caseResults", caseResults);
        view.put("resultsIncluded", includeResults);
        return view;
    }

    private Map<String, Object> listView(RunRecord row, Map<String, Integer> counts,
                                         Map<String, ModelDeployment> models, Map<String, String> releaseVersions) {
        Map<String, Object> manifest = new LinkedHashMap<>();
        ModelDeployment m = models.get(row.modelDeploymentId());
        Map<String, Object> modelMap = new LinkedHashMap<>();
        if (m != null) {
            modelMap.put("displayName", m.displayName());
            modelMap.put("modelId", m.modelId());
            modelMap.put("provider", m.provider());
            modelMap.put("modelMode", m.modelMode());
            modelMap.put("revisionLabel", m.revisionLabel());
            modelMap.put("revisionStatus", m.revisionStatus());
            modelMap.put("modelFingerprint", m.modelFingerprint());
        }
        manifest.put("model", modelMap);
        Map<String, Object> agentMap = new LinkedHashMap<>();
        String ver = releaseVersions.get(row.agentReleaseId());
        if (ver == null && row.agentReleaseId() == null) ver = row.candidateVersion();
        agentMap.put("version", ver);
        manifest.put("agent", agentMap);
        manifest.put("comparisonScopeKey", ComparisonScopeSupport.comparisonScopeKey(
                row.agentKey(), row.suiteId(), row.modelDeploymentId(), row.runtimeProfileDigest(), row.evaluatorVersion()));
        return baseView(row, counts, manifest, false);
    }

    private Map<String, ModelDeployment> loadModelsForList(List<RunRecord> page) {
        Set<String> ids = new java.util.LinkedHashSet<>();
        for (RunRecord r : page) if (r.modelDeploymentId() != null) ids.add(r.modelDeploymentId());
        if (ids.isEmpty()) return Map.of();
        String placeholders = String.join(",", java.util.Collections.nCopies(ids.size(), "?"));
        Map<String, ModelDeployment> out = new HashMap<>();
        jdbc.query("SELECT id, display_name, provider, model_id, model_mode, revision_label, revision_status, fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at FROM model_deployments WHERE id IN (" + placeholders + ")",
                rs -> {
                    out.put(rs.getString("id"), new ModelDeployment(rs.getString("id"), rs.getString("display_name"),
                            rs.getString("provider"), rs.getString("model_id"), rs.getString("model_mode"),
                            rs.getString("revision_label"), rs.getString("revision_status"), rs.getString("fingerprint"),
                            rs.getString("parameters"), rs.getString("endpoint_policy"), rs.getInt("enabled") != 0,
                            BenchmarkRunRepository.instant(rs, "created_at"), BenchmarkRunRepository.instant(rs, "updated_at")));
                }, ids.toArray());
        return out;
    }

    private Map<String, String> loadReleaseVersionsForList(List<RunRecord> page) {
        Set<String> ids = new java.util.LinkedHashSet<>();
        for (RunRecord r : page) if (r.agentReleaseId() != null) ids.add(r.agentReleaseId());
        if (ids.isEmpty()) return Map.of();
        String placeholders = String.join(",", java.util.Collections.nCopies(ids.size(), "?"));
        Map<String, String> out = new HashMap<>();
        jdbc.query("SELECT id, version FROM agent_releases WHERE id IN (" + placeholders + ")",
                rs -> { out.put(rs.getString("id"), rs.getString("version")); }, ids.toArray());
        return out;
    }

    // ------------------------------------------------------------------
    // Create helpers
    // ------------------------------------------------------------------

    private static String newRunId() {
        return "RUN-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    }

    private static List<String> newResultIds(int count) {
        List<String> ids = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            ids.add("res-" + UUID.randomUUID().toString().replace("-", "").substring(0, 24));
        }
        return ids;
    }

    /** Null when the corpus snapshot is present with a non-empty index.md; otherwise a reason string. */
    String corpusSnapshotProblem(String corpusRev) {
        if (corpusRev == null || !CORPUS_REV.matcher(corpusRev).matches()
                || corpusRev.equals(".") || corpusRev.equals("..") || corpusRev.contains("..")) {
            return "语料修订标识非法: " + corpusRev;
        }
        Path store = Path.of(corpusStoreDir).toAbsolutePath().normalize();
        Path revDir = store.resolve(corpusRev).normalize();
        if (!revDir.startsWith(store) || !Files.isDirectory(revDir)) {
            return "语料快照目录缺失: " + corpusRev;
        }
        Path wiki = revDir.resolve("wiki");
        if (!Files.isDirectory(wiki)) return "语料快照 wiki 目录缺失: " + corpusRev;
        Path index = wiki.resolve("index.md");
        if (!Files.isRegularFile(index)) return "语料快照缺少 index.md: " + corpusRev;
        try {
            if (Files.size(index) <= 0) return "语料快照 index.md 为空: " + corpusRev;
        } catch (Exception ex) {
            return "语料快照不可读: " + corpusRev;
        }
        return null;
    }

    /** Cases ordered exactly by suite.caseIds; null when any member is missing. */
    List<BenchmarkCase> loadOrderedCases(BenchmarkSuite suite) {
        List<String> ids = suite.caseIds();
        if (ids == null || ids.isEmpty()) return null;
        List<BenchmarkCase> ordered = cases.findAllByIds(ids);
        if (ordered.size() != ids.size()) return null;
        List<String> actual = ordered.stream().map(BenchmarkCase::benchmarkCaseId).toList();
        return actual.equals(ids) ? ordered : null;
    }

    static String capabilityProblem(AgentRelease release, List<BenchmarkCase> orderedCases) {
        if (release.contractVersion() == null || release.contractVersion().isBlank()) {
            return "Agent 发布缺少 contractVersion";
        }
        JsonNode caps;
        try {
            caps = new ObjectMapper().readTree(release.capabilitiesJson() == null ? "[]" : release.capabilitiesJson());
        } catch (Exception ex) {
            return "Agent 发布 capabilities 无法解析";
        }
        for (BenchmarkCase c : orderedCases) {
            if (c.input() == null || c.input().isBlank()) {
                return "评测集用例缺少题面: " + c.benchmarkCaseId();
            }
            String kind = c.kind();
            if (caps != null && caps.isArray() && !caps.isEmpty()) {
                boolean ok = false;
                for (JsonNode cap : caps) {
                    String v = cap.asText("");
                    if (v.equalsIgnoreCase(kind) || v.equalsIgnoreCase(kind.replace('_', '-'))
                            || "all".equalsIgnoreCase(v) || "paper-qa".equalsIgnoreCase(v) && "QA".equalsIgnoreCase(kind)
                            || "citation-check".equalsIgnoreCase(v) && "CITATION_CHECK".equalsIgnoreCase(kind)) {
                        ok = true;
                        break;
                    }
                }
                if (!ok) return "Agent 发布能力不覆盖用例类型 " + kind + ": " + c.benchmarkCaseId();
            }
        }
        return null;
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    private static String trimToNull(String value) {
        if (value == null) return null;
        String t = value.trim();
        return t.isEmpty() ? null : t;
    }

    // ------------------------------------------------------------------
    // Assemblers
    // ------------------------------------------------------------------

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseManifest(String raw) {
        JsonNode node = runs.parseJson(raw);
        if (node == null || !node.isObject()) {
            throw new ApiException(500, "INVALID_STORED_RUN", "冻结清单损坏");
        }
        return mapper.convertValue(node, LinkedHashMap.class);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> subMap(Map<String, Object> manifest, String key) {
        Object v = manifest == null ? null : manifest.get(key);
        return v instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    private static List<String> manifestCaseIds(Map<String, Object> manifest) {
        Object suite = manifest.get("suite");
        if (suite instanceof Map<?, ?> s && s.get("benchmarkCaseIds") instanceof List<?> list) {
            List<String> out = new ArrayList<>();
            for (Object o : list) out.add(String.valueOf(o));
            return out;
        }
        return List.of();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Map<String, Object>> manifestCaseSnapshots(Map<String, Object> manifest) {
        Map<String, Map<String, Object>> out = new LinkedHashMap<>();
        Object suite = manifest.get("suite");
        if (suite instanceof Map<?, ?> s && s.get("cases") instanceof List<?> list) {
            for (Object c : list) {
                if (c instanceof Map<?, ?> m) {
                    Map<String, Object> caseMap = (Map<String, Object>) m;
                    Object id = caseMap.get("id");
                    if (id != null) out.put(String.valueOf(id), caseMap);
                }
            }
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> baseView(RunRecord row, Map<String, Integer> counts,
                                         Map<String, Object> manifest, boolean detail) {
        Map<String, Object> model = subMap(manifest, "model");
        Map<String, Object> agent = subMap(manifest, "agent");
        Map<String, Object> suite = subMap(manifest, "suite");
        Map<String, Object> metrics = BenchmarkRunMetrics.compute(counts);
        String revisionStatus = text(model.get("revisionStatus"));
        String modelId = text(model.get("modelId"));
        String modelLabel = text(model.get("displayName"));
        if (modelLabel == null) modelLabel = modelId;
        String agentVersion = text(agent.get("version"));
        if (agentVersion == null) {
            AgentRelease release = row.agentReleaseId() == null ? null : agents.findRelease(row.agentReleaseId());
            agentVersion = release == null ? null : release.version();
        }
        String modelIdOut = modelId;
        if (modelIdOut == null) {
            ModelDeployment md = null;
            try { md = modelDeployments.get(row.modelDeploymentId()); } catch (RuntimeException ignored) { }
            if (md != null) {
                modelIdOut = md.modelId();
                if (modelLabel == null) modelLabel = md.displayName();
            }
        }
        boolean unpinned = "UNPINNED".equals(revisionStatus);
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("id", row.id());
        v.put("runId", row.id());
        v.put("agentKey", row.agentKey());
        v.put("agentReleaseId", row.agentReleaseId());
        v.put("agentVersion", agentVersion);
        v.put("benchmarkSuiteId", row.suiteId());
        v.put("suiteVersionId", row.suiteId());
        v.put("modelDeploymentId", row.modelDeploymentId());
        v.put("modelLabel", modelLabel);
        v.put("modelName", modelLabel);
        v.put("modelId", modelIdOut);
        v.put("modelProvider", text(model.get("provider")));
        v.put("modelMode", text(model.get("modelMode")));
        v.put("revisionLabel", text(model.get("revisionLabel")));
        v.put("revisionStatus", revisionStatus);
        v.put("modelFingerprint", text(model.get("modelFingerprint")));
        v.put("unpinnedWarning", unpinned);
        v.put("unpinnedWarningMessage", unpinned ? UNPINNED_WARNING_MESSAGE : null);
        v.put("status", row.status());
        v.put("runPurpose", row.runPurpose() == null ? "REGRESSION" : row.runPurpose());
        v.put("rsiExperimentId", row.rsiExperimentId());
        v.put("rsiRoundNo", row.rsiRoundNo());
        v.put("candidateVersion", row.candidateVersion());
        v.put("bundleDigest", text(agent.get("bundleDigest")));
        v.put("evalImageDigest", text(agent.get("evalImageDigest")));
        v.put("suiteId", row.suiteId());
        v.put("evaluatorVersion", row.evaluatorVersion());
        v.put("corpusRev", row.corpusRev());
        v.put("comparisonScopeKey", text(manifest.get("comparisonScopeKey")));
        v.put("evaluatorVersionId", row.evaluatorVersion());
        v.put("runtimeProfileDigest", row.runtimeProfileDigest());
        v.put("epoch", row.epoch());
        v.put("attempt", row.attempt());
        v.put("createdBy", row.createdBy());
        v.put("createdAt", RunJson.iso(row.createdAt()));
        v.put("startedAt", RunJson.iso(row.startedAt()));
        v.put("finishedAt", RunJson.iso(row.finishedAt()));
        v.put("updatedAt", RunJson.iso(row.updatedAt()));
        v.put("rerunOfRunId", row.rerunOfRunId());
        v.putAll(metrics);
        if (!detail) {
            v.put("caseResults", List.of());
            v.put("resultsIncluded", false);
        }
        return v;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> caseResult(RunCaseRow r, Map<String, Object> snapshot) {
        Map<String, Object> m = new LinkedHashMap<>();
        String caseKey = snapshot == null ? null : text(snapshot.get("caseKey"));
        String title = snapshot == null ? null : text(snapshot.get("title"));
        String caseType = snapshot == null ? null : text(snapshot.get("caseType"));
        m.put("resultId", r.id());
        m.put("id", r.id());
        m.put("benchmarkCaseId", r.caseId());
        m.put("caseId", r.caseId());
        m.put("caseKey", caseKey);
        m.put("title", title);
        m.put("caseType", caseType);
        m.put("verdict", r.verdict());
        m.put("autoVerdict", r.autoVerdict());
        m.put("score", r.score());
        m.put("durationMs", r.durationMs());
        m.put("reason", r.reason());
        List<Object> evidence = new ArrayList<>();
        JsonNode ev = results.parseEvidence(r.evidenceJson());
        if (ev != null && ev.isArray()) {
            ev.forEach(item -> evidence.add(mapper.convertValue(item, LinkedHashMap.class)));
        }
        m.put("evidence", evidence);
        m.put("reviewNote", r.reviewNote());
        m.put("reviewedBy", r.reviewedBy());
        m.put("reviewedAt", RunJson.iso(r.reviewedAt()));
        return m;
    }

    private static String text(Object value) { return value == null ? null : String.valueOf(value); }

    private record Cursor(Instant createdAt, String id) {}

    private static String encodeCursor(Instant createdAt, String id) {
        try {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("createdAt", RunJson.iso(createdAt));
            map.put("id", id);
            byte[] bytes = new ObjectMapper().writeValueAsString(map).getBytes(StandardCharsets.UTF_8);
            return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        } catch (Exception ex) {
            throw new ApiException(500, "INVALID_RUN_CURSOR", "无法生成运行游标");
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
            Instant instant = Instant.parse(at);
            return new Cursor(instant, id);
        } catch (Exception ex) {
            throw new ApiException(422, "INVALID_RUN_CURSOR", "cursor 非法");
        }
    }

    // ------------------------------------------------------------------
    // Cancel / Rerun / Review / Evidence (admin API)
    // ------------------------------------------------------------------

    @Transactional
    public Map<String, Object> cancel(String id) {
        sweepCancelFallbacks();
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RunRecord row = runs.lockById(id);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + id);
        String status = row.status();
        if ("QUEUED".equals(status)) {
            runs.setStatus(id, "CANCELLED", now, true, now);
        } else if ("RUNNING".equals(status)) {
            runs.setStatus(id, "CANCELLING", null, false, now);
        }
        RunRecord saved = runs.findById(id);
        return detailView(saved, false);
    }

    public CreateOutcome rerun(String id, String bodyIdempotencyKey, String headerIdempotencyKey, String actor) {
        String idemKey;
        try {
            idemKey = BenchmarkRunRequestSupport.normalizeIdempotencyKey(bodyIdempotencyKey, headerIdempotencyKey);
        } catch (RequestValidationException ex) {
            throw new ApiException(ex.status(), ex.code(), ex.getMessage());
        }
        TransactionTemplate tx = new TransactionTemplate(txManager);
        try {
            return tx.execute(txStatus -> doRerunInTransaction(id, idemKey, actor));
        } catch (DuplicateKeyException ex) {
            if (idemKey != null) {
                RunRecord existing = runs.findByIdempotencyKey(actor, idemKey);
                if (existing != null && id.equals(existing.rerunOfRunId())) {
                    return new CreateOutcome(false, detailView(existing, true));
                }
            }
            throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的创建请求参数");
        }
    }

    private CreateOutcome doRerunInTransaction(String id, String idemKey, String actor) {
        if (idemKey != null) {
            RunRecord existing = runs.findByIdempotencyKey(actor, idemKey);
            if (existing != null && id.equals(existing.rerunOfRunId())) {
                return new CreateOutcome(false, detailView(existing, true));
            }
            if (existing != null) {
                throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "相同幂等键对应了不同的创建请求参数");
            }
        }
        RunRecord source = runs.findById(id);
        if (source == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + id);
        if (!"REGRESSION".equals(source.runPurpose()) || source.rsiExperimentId() != null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE",
                    "RSI 运行不可通过公开复跑接口复制，请走 POST /internal/v1/rsi/runs");
        }
        Map<String, Object> manifest = parseManifest(source.frozenManifestJson());
        List<RunSummary.MissingDependency> missing = new ArrayList<>();
        String corpusRev = source.corpusRev();
        if (corpusSnapshotProblem(corpusRev) != null) {
            missing.add(new RunSummary.MissingDependency("CORPUS_SNAPSHOT", corpusRev, "冻结语料快照目录缺失或 index.md 为空"));
        }
        try {
            modelDeployments.requireUsableForCloudRun(source.modelDeploymentId(), Set.of());
        } catch (RuntimeException ex) {
            missing.add(new RunSummary.MissingDependency("MODEL_DEPLOYMENT", source.modelDeploymentId(),
                    "冻结模型部署不可用或端点不在白名单"));
        }
        AgentRelease release = agents.findRelease(source.agentReleaseId());
        if (release == null) {
            missing.add(new RunSummary.MissingDependency("AGENT_RELEASE", source.agentReleaseId(), "冻结 Agent 发布不存在"));
        } else if (blank(release.evalImageDigest())) {
            missing.add(new RunSummary.MissingDependency("EVAL_IMAGE", source.agentReleaseId(), "冻结发布缺少镜像 digest"));
        }
        if (!missing.isEmpty()) {
            Map<String, Object> extensions = Map.of("missingDependencies", missing);
            throw new ApiException(409, "REPLAY_DEPENDENCY_UNAVAILABLE", "复跑依赖不可用", extensions);
        }
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        String newId = newRunId();
        @SuppressWarnings("unchecked")
        Map<String, Object> copied = (Map<String, Object>) mapper.convertValue(manifest, LinkedHashMap.class);
        copied.put("runId", newId);
        String manifestJson = FrozenManifestBuilder.toJson(copied);
        List<String> caseIds = manifestCaseIds(copied);
        RunRecord row = new RunRecord(newId, source.agentKey(), source.agentReleaseId(), source.suiteId(),
                source.modelDeploymentId(), corpusRev, source.runtimeProfileDigest(), source.evaluatorVersion(),
                "QUEUED", actor, source.id(), manifestJson, 1L, 0, null, null, idemKey, source.requestDigest(),
                now, null, null, now);
        runs.insert(row, now);
        results.insertNotRunRows(newResultIds(caseIds.size()), newId, caseIds, now);
        return new CreateOutcome(true, detailView(runs.findById(newId), true));
    }

    @Transactional
    public Map<String, Object> review(String runId, String resultId, String verdict, String reason, String reviewer) {
        if (!REVIEW_VERDICTS.contains(verdict)) {
            throw new ApiException(422, "INVALID_REVIEW_VERDICT", "复核 verdict 仅允许 PASSED 或 FAILED");
        }
        String note = reason == null ? "" : reason.trim();
        if (note.isEmpty()) throw new ApiException(422, "REVIEW_REASON_REQUIRED", "复核理由不能为空");
        if (note.length() > 1000) throw new ApiException(422, "INVALID_REVIEW_REASON", "复核理由长度不能超过 1000 字");
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RunRecord row = runs.lockById(runId);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        RunCaseRow result = results.findById(resultId);
        if (result == null || !runId.equals(result.runId())) {
            throw new ApiException(404, "RESULT_NOT_FOUND", "结果不存在或不属于该运行");
        }
        if (!"RUNNING".equals(row.status()) && !"REVIEW_REQUIRED".equals(row.status())) {
            throw new ApiException(409, "INVALID_REVIEW_STATE", "当前运行状态不允许人工复核: " + row.status());
        }
        if (!"PENDING_REVIEW".equals(result.verdict()) || result.reviewedAt() != null) {
            throw new ApiException(409, "INVALID_REVIEW_STATE", "该结果不处于待复核状态或已被复核");
        }
        int updated = results.reviewConditional(resultId, runId, verdict, reviewer, note, now);
        if (updated != 1) throw new ApiException(409, "INVALID_REVIEW_STATE", "并发复核冲突，请刷新后重试");
        if ("REVIEW_REQUIRED".equals(row.status()) && results.countPendingReview(runId) == 0) {
            runs.setStatus(runId, "COMPLETED", now, false, now);
        }
        RunCaseRow saved = results.findById(resultId);
        RunRecord savedRun = runs.findById(runId);
        Map<String, Object> manifest = parseManifest(savedRun.frozenManifestJson());
        Map<String, Object> caseView = caseResult(saved, manifestCaseSnapshots(manifest).get(saved.caseId()));
        Map<String, Object> runSummary = new LinkedHashMap<>();
        runSummary.put("id", savedRun.id());
        runSummary.put("runId", savedRun.id());
        runSummary.put("status", savedRun.status());
        runSummary.putAll(BenchmarkRunMetrics.compute(results.countByRunId(runId)));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("result", caseView);
        out.put("run", runSummary);
        return out;
    }

    public ResponseEntity<byte[]> evidence(String runId, String resultId, String evidenceId) {
        RunRecord run = runs.findById(runId);
        if (run == null) throw new ApiException(404, "NOT_FOUND", "评测运行不存在");
        RunCaseRow result = results.findById(resultId);
        if (result == null || !runId.equals(result.runId())) {
            throw new ApiException(404, "NOT_FOUND", "结果不存在或不属于该运行");
        }
        JsonNode array = results.parseEvidence(result.evidenceJson());
        JsonNode item = null;
        if (array != null && array.isArray()) {
            for (JsonNode candidate : array) {
                if (evidenceId.equals(candidate.path("evidenceId").asText(""))) { item = candidate; break; }
            }
        }
        if (item == null) throw new ApiException(404, "NOT_FOUND", "证据项不存在");
        String sha = item.path("sha256").asText("");
        String objectKey = item.path("objectKey").asText("");
        String contentType = item.path("contentType").asText("application/octet-stream");
        if (!objectKey.isEmpty()) {
            String expectedPrefix = "evidence/runs/" + runId + "/";
            if (!objectKey.startsWith(expectedPrefix)) throw new ApiException(404, "NOT_FOUND", "证据对象键非法");
            S3ObjectStore store = s3Provider.getIfAvailable();
            if (store == null) throw new ApiException(404, "NOT_FOUND", "S3 证据存储未启用");
            try {
                StoredObject stored = store.get(objectKey);
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(stored.sha256())) {
                    throw new ApiException(404, "NOT_FOUND", "证据摘要校验失败");
                }
                String safeName = sanitizeFilename(evidenceId);
                String disposition = INLINE_TYPES.contains(contentType) ? "inline" : "attachment";
                return ResponseEntity.ok()
                        .header(HttpHeaders.CONTENT_TYPE, contentType)
                        .header("X-Content-Type-Options", "nosniff")
                        .header(HttpHeaders.CONTENT_DISPOSITION, disposition + "; filename=\"" + safeName + "\"")
                        .header("X-Paper-Agent-Evidence-Sha256", stored.sha256())
                        .body(stored.bytes());
            } catch (ApiException ex) {
                throw ex;
            } catch (StorageException ex) {
                throw new ApiException(404, "NOT_FOUND", "证据对象不存在或不可读");
            }
        }
        byte[] bytes;
        try {
            bytes = mapper.writeValueAsBytes(item);
        } catch (Exception ex) {
            throw new ApiException(500, "INTERNAL_ERROR", "证据序列化失败");
        }
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + sanitizeFilename(evidenceId) + ".json\"")
                .header("X-Paper-Agent-Evidence-Sha256", sha)
                .body(bytes);
    }

    private static String sanitizeFilename(String value) {
        String cleaned = value == null ? "evidence" : value.replaceAll("[^A-Za-z0-9._-]", "_");
        return cleaned.isEmpty() ? "evidence" : cleaned.substring(0, Math.min(cleaned.length(), 80));
    }

    public void sweepCancelFallbacks() {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        Instant cutoff = now.minusSeconds(cancelFallbackSeconds);
        runs.fallbackCancelExpiredRuns(now, cutoff);
    }

    // ------------------------------------------------------------------
    // Internal executor API (Worker)

    @SuppressWarnings("unchecked")
    private Map<String, Object> outcomeCountsOnly(String runId) {
        return (Map<String, Object>) BenchmarkRunMetrics.compute(results.countByRunId(runId)).get("outcomeCounts");
    }

    // ------------------------------------------------------------------

    public RunSummary.ClaimResponse claim(RunSummary.ClaimRequest req) {
        if (req == null || blank(req.workerId()) || req.workerId().trim().length() > 128) {
            throw new ApiException(422, "INVALID_CLAIM_REQUEST", "workerId 必填且长度不超过 128");
        }
        int maxRuns = req.maxRuns() == null ? 2 : req.maxRuns();
        int leaseSeconds = req.leaseSeconds() == null ? defaultLeaseSeconds : req.leaseSeconds();
        if (maxRuns < 1 || maxRuns > 20) {
            throw new ApiException(422, "INVALID_CLAIM_REQUEST", "maxRuns 必须在 1 到 20 之间");
        }
        if (leaseSeconds < 10 || leaseSeconds > 300) {
            throw new ApiException(422, "INVALID_CLAIM_REQUEST", "leaseSeconds 必须在 10 到 300 之间");
        }
        List<String> claimPurposes = normalizeClaimPurposes(req.claimPurposes());
        TransactionTemplate tx = new TransactionTemplate(txManager);
        RuntimeException lastConflict = null;
        for (int attemptNo = 0; attemptNo < 3; attemptNo++) {
            try {
                return tx.execute(status -> doClaimInTransaction(req, maxRuns, leaseSeconds, claimPurposes));
            } catch (org.springframework.dao.ConcurrencyFailureException ex) {
                lastConflict = ex; // deadlock victim or lock-wait timeout -> rollback complete, retry cleanly
            }
        }
        throw new ApiException(409, "CLAIM_CONTENTION_RETRY", "领取运行存在并发争用，请稍后重试（" + (lastConflict != null ? lastConflict.getClass().getSimpleName() : "") + "）");
    }

    /** null -> REGRESSION; [] or unknown/blank entries -> 422 INVALID_RUN_PURPOSE; dedupe preserving order. */
    static List<String> normalizeClaimPurposes(List<String> raw) {
        if (raw == null) return List.of("REGRESSION");
        if (raw.isEmpty()) {
            throw new ApiException(422, "INVALID_RUN_PURPOSE", "claimPurposes 不能为空数组（不表示领取全部）");
        }
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        for (String value : raw) {
            if (value == null || value.isBlank() || !BenchmarkRunRepository.RUN_PURPOSES.contains(value.trim())) {
                throw new ApiException(422, "INVALID_RUN_PURPOSE",
                        "claimPurposes 仅允许 REGRESSION/RSI_TRAIN/RSI_VAL/RSI_TEST: " + value);
            }
            out.add(value.trim());
        }
        return List.copyOf(out);
    }

    private RunSummary.ClaimResponse doClaimInTransaction(RunSummary.ClaimRequest req, int maxRuns,
                                                          int leaseSeconds, List<String> claimPurposes) {
        String workerId = req.workerId().trim();
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        Instant leaseUntil = now.plusSeconds(leaseSeconds);

        List<String> exhaustedIds = runs.findExhaustedCandidateIds(now, maxAttempts, 100, claimPurposes);
        List<String> candidateIds = runs.findClaimCandidateIds(now, maxAttempts, maxRuns, claimPurposes);
        java.util.Set<String> allIds = new java.util.TreeSet<>();
        allIds.addAll(exhaustedIds);
        allIds.addAll(candidateIds);
        // Lock all involved rows once in ascending primary-key order (deadlock-free ordering)
        Map<String, RunRecord> locked = runs.lockByIdsOrdered(allIds);

        for (String id : exhaustedIds) {
            RunRecord row = locked.get(id);
            if (row == null || !claimPurposes.contains(row.runPurpose())
                    || !"RUNNING".equals(row.status())
                    || row.leaseExpiresAt() == null || !row.leaseExpiresAt().isBefore(now)
                    || row.attempt() < maxAttempts) {
                continue; // state/purpose changed since candidate scan -> skip safely
            }
            results.markRemainingNotRunAsInfra(row.id(), "WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS",
                    "WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS: 租约过期且已达到最大尝试次数 " + maxAttempts, now);
            String finalStatus = results.countPendingReview(row.id()) > 0 ? "REVIEW_REQUIRED" : "COMPLETED";
            runs.setStatus(row.id(), finalStatus, now, true, now);
        }

        List<RunSummary.ClaimedRun> items = new ArrayList<>();
        for (String id : candidateIds) {
            if (items.size() >= maxRuns) break;
            RunRecord row = locked.get(id);
            if (row == null || !claimPurposes.contains(row.runPurpose())) continue;
            boolean stillClaimable = "QUEUED".equals(row.status())
                    || ("RUNNING".equals(row.status()) && row.leaseExpiresAt() != null
                        && row.leaseExpiresAt().isBefore(now) && row.attempt() < maxAttempts);
            if (!stillClaimable) continue; // already claimed by a concurrent worker while we waited
            boolean firstClaim = "QUEUED".equals(row.status());
            long epoch = firstClaim ? row.epoch() : row.epoch() + 1;
            int attempt = row.attempt() + 1;
            int claimed = runs.markClaimed(row.id(), workerId, epoch, attempt, now, leaseUntil, claimPurposes);
            if (claimed != 1) continue; // purpose/state guard rejected the update
            Map<String, Object> manifest = parseManifest(row.frozenManifestJson());
            injectModelSecretForWorker(row, manifest);
            List<String> order = manifestCaseIds(manifest);
            Map<String, RunCaseRow> byCase = new LinkedHashMap<>();
            for (RunCaseRow r : results.findByRunId(row.id(), false)) byCase.put(r.caseId(), r);
            List<String> pending = new ArrayList<>();
            for (String caseId : order) {
                RunCaseRow r = byCase.get(caseId);
                if (r != null && "NOT_RUN".equals(r.verdict())) pending.add(caseId);
            }
            for (RunCaseRow r : byCase.values()) {
                if ("NOT_RUN".equals(r.verdict()) && !pending.contains(r.caseId())) pending.add(r.caseId());
            }
            items.add(new RunSummary.ClaimedRun(row.id(), epoch, attempt, RunJson.iso(leaseUntil), manifest, pending));
        }
        return new RunSummary.ClaimResponse(items);
    }

    /**
     * The persisted frozen manifest is always redacted. Only the authenticated worker claim
     * response receives the model endpoint secret in memory so its local relay can authenticate
     * upstream; admin run detail, reruns and stored manifests never contain the plaintext key.
     */
    @SuppressWarnings("unchecked")
    private void injectModelSecretForWorker(RunRecord row, Map<String, Object> manifest) {
        if (row == null || blank(row.modelDeploymentId()) || manifest == null) return;
        ModelDeployment deployment;
        try {
            deployment = modelDeployments.get(row.modelDeploymentId());
        } catch (RuntimeException ignored) {
            return;
        }
        if (deployment == null || blank(deployment.endpointPolicyJson())) return;
        try {
            JsonNode policy = mapper.readTree(deployment.endpointPolicyJson());
            if (policy == null || !policy.isObject()) return;
            String apiKey = policy.path("apiKey").asText("");
            if (apiKey.isBlank()) return;
            Object modelValue = manifest.get("model");
            if (!(modelValue instanceof Map<?, ?> modelRaw)) return;
            Map<String, Object> model = (Map<String, Object>) modelRaw;
            Map<String, Object> endpointPolicy = new LinkedHashMap<>();
            Object existing = model.get("endpointPolicy");
            if (existing instanceof Map<?, ?> existingMap) {
                endpointPolicy.putAll((Map<String, Object>) existingMap);
            }
            endpointPolicy.put("apiKey", apiKey.trim());
            model.put("endpointPolicy", endpointPolicy);
        } catch (RuntimeException ignored) {
            // Missing/malformed model metadata is handled by the worker's existing validation.
        }
    }

    @Transactional
    public RunSummary.HeartbeatResponse heartbeat(String runId, RunSummary.HeartbeatRequest req) {
        if (req == null || blank(req.workerId()) || req.epoch() == null) {
            throw new ApiException(422, "INVALID_REQUEST_BODY", "workerId 与 epoch 必填");
        }
        int leaseSeconds = req.leaseSeconds() == null ? defaultLeaseSeconds : req.leaseSeconds();
        if (leaseSeconds < 10 || leaseSeconds > 300) {
            throw new ApiException(422, "INVALID_REQUEST_BODY", "leaseSeconds 必须在 10 到 300 之间");
        }
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RunRecord row = runs.lockById(runId);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        if (req.epoch() != row.epoch()) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "执行代次已失效");
        }
        if (!req.workerId().trim().equals(row.leaseOwner())) {
            throw new ApiException(403, "FORBIDDEN", "当前 Worker 不持有该运行租约");
        }
        String status = row.status();
        if ("COMPLETED".equals(status) || "CANCELLED".equals(status) || "FAILED".equals(status)) {
            return new RunSummary.HeartbeatResponse(runId, row.epoch(), status, null);
        }
        if ("CANCELLING".equals(status)) {
            return new RunSummary.HeartbeatResponse(runId, row.epoch(), status, RunJson.iso(row.leaseExpiresAt()));
        }
        if (row.leaseExpiresAt() == null || row.leaseExpiresAt().isBefore(now)) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "租约已过期，不得复活执行");
        }
        Instant leaseUntil = now.plusSeconds(leaseSeconds);
        runs.renewLease(runId, now, leaseUntil);
        return new RunSummary.HeartbeatResponse(runId, row.epoch(), "RUNNING", RunJson.iso(leaseUntil));
    }

    private static final Set<String> WORKER_VERDICTS = Set.of(
            "PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR");
    private static final Set<String> EVIDENCE_TYPES = Set.of(
            "ANSWER", "ARTIFACT", "LOG", "CITATION_CHECK", "RULE_TRACE", "ATTRIBUTION");

    @SuppressWarnings("unchecked")
    @Transactional
    public RunSummary.ResultsResponse submitResults(String runId, RunSummary.ResultsSubmission req) {
        if (req == null || blank(req.workerId()) || req.epoch() == null || req.results() == null
                || req.results().isEmpty() || req.results().size() > 100) {
            throw new ApiException(422, "INVALID_REQUEST_BODY", "workerId、epoch 与 1..100 条 results 必填");
        }
        List<Map<String, Object>> validated = new ArrayList<>();
        for (RunSummary.WorkerCaseResult item : req.results()) {
            if (item == null || blank(item.benchmarkCaseId()) || !WORKER_VERDICTS.contains(item.verdict())) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "caseId 或 verdict 非法");
            }
            if (item.score() != null && (item.score() < 0.0 || item.score() > 1.0)) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "score 必须在 0.0 到 1.0 之间");
            }
            if (item.durationMs() != null && item.durationMs() < 0) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "durationMs 不能为负");
            }
            String reason = item.reason() == null ? "" : item.reason().trim();
            if (reason.isEmpty()) throw new ApiException(422, "INVALID_REQUEST_BODY", "reason 不能为空");
            if (reason.length() > 8000) reason = reason.substring(0, 8000);
            List<Map<String, Object>> evidence = new ArrayList<>();
            if (item.evidence() != null) {
                for (RunSummary.EvidenceItem e : item.evidence()) {
                    if (e == null || blank(e.evidenceId()) || e.evidenceId().length() > 64
                            || !EVIDENCE_TYPES.contains(e.type())) {
                        throw new ApiException(422, "INVALID_REQUEST_BODY", "证据项 evidenceId 或 type 非法");
                    }
                    String objectKey = e.objectKey() == null ? "" : e.objectKey().trim();
                    if (!objectKey.isEmpty()) {
                        try {
                            org.paperagent.platform.storage.S3ObjectStoreImpl.validateKey(objectKey);
                        } catch (RuntimeException ex) {
                            throw new ApiException(422, "INVALID_REQUEST_BODY", "证据 objectKey 非法");
                        }
                        if (!objectKey.startsWith("evidence/runs/" + runId + "/")) {
                            throw new ApiException(422, "INVALID_REQUEST_BODY", "证据 objectKey 不属于该运行");
                        }
                    }
                    String summary = e.summary() == null ? "" : e.summary();
                    if (summary.length() > 1000) summary = summary.substring(0, 1000);
                    Map<String, Object> ev = new LinkedHashMap<>();
                    ev.put("evidenceId", e.evidenceId());
                    ev.put("type", e.type());
                    ev.put("summary", summary);
                    ev.put("locator", e.locator());
                    if (!objectKey.isEmpty()) {
                        ev.put("objectKey", objectKey);
                        ev.put("sha256", e.sha256());
                        ev.put("sizeBytes", e.sizeBytes());
                        ev.put("contentType", e.contentType());
                    }
                    evidence.add(ev);
                }
            }
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("caseId", item.benchmarkCaseId());
            m.put("verdict", item.verdict());
            m.put("score", item.score());
            m.put("durationMs", item.durationMs());
            m.put("reason", reason);
            m.put("evidence", evidence);
            validated.add(m);
        }
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RunRecord row = runs.lockById(runId);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        if (req.epoch() != row.epoch() || !("RUNNING".equals(row.status()) || "CANCELLING".equals(row.status()))) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "执行代次已失效或运行已终态");
        }
        if (!req.workerId().trim().equals(row.leaseOwner())) {
            throw new ApiException(403, "FORBIDDEN", "当前 Worker 不持有该运行租约");
        }
        if ("RUNNING".equals(row.status()) && (row.leaseExpiresAt() == null || row.leaseExpiresAt().isBefore(now))) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "租约已过期，不得继续提交结果");
        }
        int accepted = 0;
        int skipped = 0;
        for (Map<String, Object> item : validated) {
            RunCaseRow existing = results.findByRunAndCase(runId, String.valueOf(item.get("caseId")));
            if (existing == null) {
                throw new ApiException(422, "INVALID_REQUEST_BODY", "用例结果不属于该运行: " + item.get("caseId"));
            }
            String evidenceJson;
            try { evidenceJson = mapper.writeValueAsString(item.get("evidence")); }
            catch (Exception ex) { throw new ApiException(422, "INVALID_REQUEST_BODY", "证据序列化失败"); }
            int changed = results.writeAutoResult(existing.id(), runId, existing.caseId(),
                    String.valueOf(item.get("verdict")), (Double) item.get("score"),
                    (Long) item.get("durationMs"), String.valueOf(item.get("reason")), evidenceJson, now);
            if (changed == 1) accepted++; else skipped++;
        }
        return new RunSummary.ResultsResponse(accepted, skipped, row.status());
    }

    @Transactional
    public RunSummary.CompleteResponse complete(String runId, RunSummary.CompleteRequest req) {
        if (req == null || blank(req.workerId()) || req.epoch() == null
                || req.outcome() == null || !Set.of("FINISHED", "CANCELLED", "FAILED").contains(req.outcome())) {
            throw new ApiException(422, "INVALID_REQUEST_BODY", "workerId、epoch 与 outcome(FINISHED/CANCELLED/FAILED) 必填");
        }
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        RunRecord row = runs.lockById(runId);
        if (row == null) throw new ApiException(404, "BENCHMARK_RUN_NOT_FOUND", "评测运行不存在: " + runId);
        if (req.epoch() != row.epoch()) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "执行代次已失效");
        }
        if ("CANCELLED".equals(req.outcome()) && "CANCELLED".equals(row.status())
                && (row.leaseOwner() == null || req.workerId().trim().equals(row.leaseOwner()))) {
            return new RunSummary.CompleteResponse(runId, "CANCELLED",
                    outcomeCountsOnly(row.id()), RunJson.iso(row.finishedAt()));
        }
        if (!("RUNNING".equals(row.status()) || "CANCELLING".equals(row.status()))) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "运行已终态");
        }
        if (!req.workerId().trim().equals(row.leaseOwner())) {
            throw new ApiException(403, "FORBIDDEN", "当前 Worker 不持有该运行租约");
        }
        if ("RUNNING".equals(row.status()) && (row.leaseExpiresAt() == null || row.leaseExpiresAt().isBefore(now))) {
            throw new ApiException(409, "STALE_EXECUTION_EPOCH", "租约已过期，不得完成运行");
        }
        String target;
        switch (req.outcome()) {
            case "FINISHED" -> {
                results.markRemainingNotRunAsInfra(runId, "EXECUTION_TERMINATED_BEFORE_RUN",
                        "EXECUTION_TERMINATED_BEFORE_RUN: 终止前未执行完成的用例", now);
                target = results.countPendingReview(runId) > 0 ? "REVIEW_REQUIRED" : "COMPLETED";
            }
            case "CANCELLED" -> target = "CANCELLED";
            default -> target = "FAILED";
        }
        runs.setStatus(runId, target, now, true, now);
        return new RunSummary.CompleteResponse(runId, target,
                outcomeCountsOnly(runId), RunJson.iso(now));
    }
}
