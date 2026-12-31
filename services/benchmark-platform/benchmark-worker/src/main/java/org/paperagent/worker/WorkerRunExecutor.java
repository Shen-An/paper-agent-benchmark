package org.paperagent.worker;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import org.paperagent.model.ChannelGrantSpec;
import org.paperagent.model.ChannelTokenRegistry;
import org.paperagent.model.ChannelUsage;
import org.paperagent.model.ModelSnapshot;
import org.paperagent.model.RuntimeProfileSupport;
import org.paperagent.sandbox.SandboxExecutionRequest;
import org.paperagent.sandbox.SandboxExecutionResult;
import org.paperagent.sandbox.SandboxStatus;
import org.paperagent.worker.judge.BenchBridgeJudge;
import org.paperagent.worker.judge.EvidenceUploader;
import org.paperagent.worker.judge.RuleBasedEvaluator;
import org.paperagent.worker.judge.RuleEvaluationInput;
import org.paperagent.worker.judge.RuleEvaluationResult;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.NullNode;

/** Executes one claimed run's pending cases, judges deterministically and writes back results. */
public final class WorkerRunExecutor {
    private static final System.Logger LOG = System.getLogger(WorkerRunExecutor.class.getName());
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final WorkerConfig config;
    private final PlatformGateway gateway;
    private final Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor;
    private final Consumer<String> sandboxCanceller;
    private final EvidenceUploader uploader;
    private final ChannelTokenRegistry registry;
    private final WorkerBundleStore bundleStore;

    public WorkerRunExecutor(WorkerConfig config, PlatformGateway gateway,
                             Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor,
                             Consumer<String> sandboxCanceller, EvidenceUploader uploader,
                             ChannelTokenRegistry registry) {
        this(config, gateway, sandboxExecutor, sandboxCanceller, uploader, registry, (Function<String, byte[]>) null);
    }

    /** R05 constructor allowing candidate bundle downloader injection for tests / custom backends. */
    public WorkerRunExecutor(WorkerConfig config, PlatformGateway gateway,
                             Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor,
                             Consumer<String> sandboxCanceller, EvidenceUploader uploader,
                             ChannelTokenRegistry registry, Function<String, byte[]> bundleDownloader) {
        this(config, gateway, sandboxExecutor, sandboxCanceller, uploader, registry,
                new WorkerBundleStore(config.bundleStoreDir(), config.bundleStoreHostDir(),
                        config.bundleCacheMax(),
                        bundleDownloader != null ? bundleDownloader : defaultBundleDownloader(uploader)));
    }

    /** Shared-store constructor used by WorkerScheduler so LRU/refcounts are shared across concurrent runs. */
    WorkerRunExecutor(WorkerConfig config, PlatformGateway gateway,
                      Function<SandboxExecutionRequest, SandboxExecutionResult> sandboxExecutor,
                      Consumer<String> sandboxCanceller, EvidenceUploader uploader,
                      ChannelTokenRegistry registry, WorkerBundleStore bundleStore) {
        this.config = config;
        this.gateway = gateway;
        this.sandboxExecutor = sandboxExecutor;
        this.sandboxCanceller = sandboxCanceller;
        this.uploader = uploader;
        this.registry = registry;
        this.bundleStore = bundleStore;
    }

    static Function<String, byte[]> defaultBundleDownloader(EvidenceUploader uploader) {
        return key -> {
            if (uploader instanceof WorkerS3EvidenceUploader s3Uploader) return s3Uploader.download(key);
            throw new WorkerBundleStore.BundlePreparationException("BUNDLE_DOWNLOAD_UNAVAILABLE",
                    "当前 EvidenceUploader 不支持 S3 候选包下载", null);
        };
    }

    public static long parseLeaseExpiresAt(String iso, long fallbackEpochMs, long leaseSeconds) {
        if (iso != null && !iso.isBlank()) {
            try { return Instant.parse(iso).toEpochMilli(); } catch (Exception ignored) { }
        }
        return fallbackEpochMs + leaseSeconds * 1000L;
    }

    public void executeRun(ActiveRunLease lease, WorkerApiClient.ClaimedRun claimed) {
        String runId = claimed.runId();
        WorkerBundleStore.PreparedBundle preparedCandidate = null;
        try {
            JsonNode manifest = claimed.frozenManifest();
            if (manifest == null || !manifest.isObject() || manifest.path("suite").path("cases").isMissingNode()
                    || manifest.path("model").isMissingNode()) {
                safeComplete(lease, "FAILED", "FATAL_MANIFEST_INVALID: frozen manifest missing suite/model");
                return;
            }
            String candidateVersion = manifest.path("agent").path("candidateVersion").asText("");
            if (!candidateVersion.isBlank()) {
                String candidateBundleDigest = manifest.path("agent").path("bundleDigest").asText("");
                String objectKey = manifest.path("agent").path("bundleArtifact").path("objectKey")
                        .asText("rsi/bundles/" + candidateBundleDigest + ".zip");
                try {
                    preparedCandidate = bundleStore.prepare(objectKey, candidateBundleDigest);
                    bundleStore.retain(preparedCandidate.bundleDigest());
                } catch (RuntimeException ex) {
                    String code = ex instanceof WorkerBundleStore.BundlePreparationException bpe
                            ? bpe.code() : "BUNDLE_DOWNLOAD_FAILED";
                    LOG.log(System.Logger.Level.WARNING, "Candidate bundle preparation failed for {0}: {1}",
                            runId, ex.getMessage());
                    List<String> todoCandidate = new ArrayList<>(claimed.pendingCaseIds() == null ? List.of() : claimed.pendingCaseIds());
                    for (String caseId : todoCandidate) {
                        if (!lease.canStartNewCase()) break;
                        Map<String, Object> row = new LinkedHashMap<>();
                        row.put("benchmarkCaseId", caseId);
                        row.put("verdict", "INFRA_ERROR");
                        row.put("score", null);
                        row.put("durationMs", 0L);
                        row.put("reason", code + ": " + safeMsg(ex));
                        Map<String, Object> ev = new LinkedHashMap<>();
                        ev.put("evidenceId", "ev-bundle-attribution");
                        ev.put("type", "ATTRIBUTION");
                        ev.put("locator", objectKey);
                        ev.put("summary", truncate(jsonSafe(Map.of(
                                "bundleDigest", candidateBundleDigest,
                                "bundleMountMode", "bind-readonly",
                                "errorCode", code)), 1000));
                        row.put("evidence", List.of(ev));
                        try {
                            gateway.submitResults(lease.runId(), lease.workerId(), lease.epoch(), List.of(row));
                        } catch (StaleExecutionEpochException ex2) {
                            lease.markLeaseLost();
                            break;
                        } catch (WorkerApiException ex2) {
                            if (ex2.status() == 403 || ex2.status() == 409) { lease.markLeaseLost(); break; }
                            LOG.log(System.Logger.Level.WARNING, "Candidate INFRA_ERROR submit failed for {0}: {1}", caseId, ex2.getMessage());
                        }
                    }
                    if (lease.isLeaseLost()) return;
                    safeComplete(lease, lease.cancelling() ? "CANCELLED" : "FINISHED", lease.cancelling() ? "Cancelled by operator" : null);
                    return;
                }
            }
            ModelSnapshot model = toModelSnapshot(manifest.get("model"));
            Map<String, Object> runtime = RuntimeProfileSupport.normalize(manifest.get("runtimeProfile"));
            Map<String, JsonNode> snapshots = indexCases(manifest.path("suite").path("cases"));
            List<String> todo = new ArrayList<>(claimed.pendingCaseIds() == null ? List.of() : claimed.pendingCaseIds());

            for (String caseId : todo) {
                if (!lease.canStartNewCase()) break;
                JsonNode caseSnap = snapshots.get(caseId);
                if (caseSnap == null) continue; // case snapshot absent -> left NOT_RUN; platform close-out handles it
                boolean keepGoing = executeOneCase(lease, model, runtime, manifest, caseSnap, caseId, preparedCandidate);
                if (!keepGoing) break;
            }

            if (lease.isLeaseLost()) {
                LOG.log(System.Logger.Level.WARNING, "Lease lost for run {0}; skipping complete", runId);
                return;
            }
            if (lease.cancelling()) {
                safeComplete(lease, "CANCELLED", "Cancelled by operator");
            } else {
                safeComplete(lease, "FINISHED", null);
            }
        } catch (RuntimeException ex) {
            LOG.log(System.Logger.Level.WARNING, "Run orchestration failed for {0}: {1}", runId, ex.getMessage());
            if (!lease.isLeaseLost() && !lease.cancelling()) {
                safeComplete(lease, "FAILED", "WORKER_ORCHESTRATION_FATAL: " + safeMsg(ex));
            }
        } finally {
            if (preparedCandidate != null) bundleStore.release(preparedCandidate.bundleDigest());
            registry.revokeByRunId(runId);
        }
    }

    /** @return true to continue to next case, false to stop dispatching for this run. */
    private boolean executeOneCase(ActiveRunLease lease, ModelSnapshot model, Map<String, Object> runtime,
                                   JsonNode manifest, JsonNode caseSnap, String caseId,
                                   WorkerBundleStore.PreparedBundle candidateBundle) {
        String executionId = ActiveRunLease.newExecutionId(config.executionIdPrefix());
        String caseType = caseSnap.path("caseType").asText("QA");
        String corpusRev = caseSnap.path("corpusRev").asText(manifest.path("suite").path("corpusRev").asText(""));
        int wallTimeout = RuntimeProfileSupport.resolveWallTimeoutSeconds(runtime, caseType);
        double cpusDouble = Math.min(4.0, ((Number) runtime.getOrDefault("cpus", 2.0)).doubleValue());
        long memoryMb = ((Number) runtime.getOrDefault("memoryMb", 4096L)).longValue();
        long upstreamTimeoutSec = Math.min(120L, Math.max(10L, (long) wallTimeout - 5L));

        String token = registry.issue(new ChannelGrantSpec(executionId, lease.runId(), lease.epoch(), model,
                config.modelAllowedHosts(), Duration.ofSeconds((long) wallTimeout + 60L),
                Duration.ofSeconds(upstreamTimeoutSec), lease::canStartNewCase));
        lease.registerExecution(executionId);
        SandboxExecutionResult result = null;
        RuntimeException sandboxFailure = null;
        int channelFailures;
        try {
            SandboxExecutionRequest req = buildSandboxRequest(executionId, lease.epoch(), config.modelRelayEndpoint(), manifest, caseSnap,
                    model, caseType, corpusRev, cpusDouble, memoryMb, wallTimeout, token, candidateBundle);
            result = sandboxExecutor.apply(req);
        } catch (RuntimeException ex) {
            sandboxFailure = ex;
            LOG.log(System.Logger.Level.WARNING, "Sandbox execution threw exception for {0}: {1}", caseId, ex.toString());
        } finally {
            ChannelUsage usage = registry.usageByExecutionId(executionId);
            channelFailures = usage == null ? 0 : (int) usage.errorCount();
            registry.revoke(token);
            lease.unregisterExecution(executionId);
        }

        if (sandboxFailure == null && result != null
                && (result.status() == SandboxStatus.CANCELLED || lease.cancelling())
                && lease.cancelling() && !isNormalFinished(result)) {
            LOG.log(System.Logger.Level.INFO, "Skipping interrupted case {0} on cancelled run {1}; left NOT_RUN",
                    caseId, lease.runId());
            cleanupArchive(result.archiveDir());
            return false;
        }

        RuleEvaluationResult judged = judgeAndUpload(lease, caseSnap, model, caseId, caseType, corpusRev,
                result, sandboxFailure, channelFailures);
        if (lease.isLeaseLost()) {
            cleanupArchive(result == null ? null : result.archiveDir());
            return false;
        }
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("benchmarkCaseId", caseId);
        row.put("verdict", judged.verdict());
        row.put("score", judged.score());
        row.put("durationMs", result != null ? result.durationMs() : judged.durationMs());
        row.put("reason", judged.reason());
        List<Map<String, Object>> evidenceList = new ArrayList<>(judged.evidence() == null ? List.of() : judged.evidence());
        if (candidateBundle != null) {
            Map<String, Object> attrEv = new LinkedHashMap<>();
            attrEv.put("evidenceId", "ev-bundle-attribution");
            attrEv.put("type", "ATTRIBUTION");
            attrEv.put("locator", "rsi/bundles/" + candidateBundle.bundleDigest() + ".zip");
            Object rawAttr = result != null && result.bundleAttribution() != null && !result.bundleAttribution().isEmpty()
                    ? result.bundleAttribution()
                    : Map.of("bundleDigest", candidateBundle.bundleDigest(), "bundleMountMode", "bind-readonly");
            attrEv.put("summary", truncate(jsonSafe(rawAttr), 1000));
            evidenceList.add(attrEv);
        }
        row.put("evidence", evidenceList);
        try {
            WorkerApiClient.ResultSubmitResponse sr = submitResultsWithRetry(lease, List.of(row));
            if (sr != null && "CANCELLING".equals(sr.runStatus())) lease.markCancelling();
        } catch (StaleExecutionEpochException ex) {
            lease.markLeaseLost();
            cancelActiveSandboxes(lease);
            cleanupArchive(result == null ? null : result.archiveDir());
            return false;
        } catch (WorkerApiException ex) {
            if (ex.status() == 403 || ex.status() == 409) {
                lease.markLeaseLost();
                cancelActiveSandboxes(lease);
                cleanupArchive(result == null ? null : result.archiveDir());
                return false;
            }
            LOG.log(System.Logger.Level.WARNING, "Result submit failed for {0}: {1}", caseId, ex.getMessage());
        }
        cleanupArchive(result == null ? null : result.archiveDir());
        return lease.canStartNewCase();
    }

    private RuleEvaluationResult judgeAndUpload(ActiveRunLease lease, JsonNode caseSnap, ModelSnapshot model,
                                                String caseId, String caseType, String corpusRev,
                                                SandboxExecutionResult r, RuntimeException failure, int channelFailures) {
        List<RuleEvaluationInput.ArtifactInput> artifacts = new ArrayList<>();
        long totalArtifactBytes = 0L;
        final long maxSingleArtifactBytes = 16L * 1024 * 1024;
        final long maxTotalArtifactBytes = 32L * 1024 * 1024;
        if (r != null && r.artifacts() != null) {
            for (SandboxExecutionResult.SandboxArtifact a : r.artifacts()) {
                if (a == null || a.stagedPath() == null) continue;
                try {
                    Path p = Path.of(a.stagedPath());
                    if (Files.isSymbolicLink(p) || !Files.isRegularFile(p)) continue;
                    long sz = Files.size(p);
                    if (sz > maxSingleArtifactBytes || totalArtifactBytes + sz > maxTotalArtifactBytes) {
                        LOG.log(System.Logger.Level.WARNING, "Artifact skipped (size cap) {0}: {1} bytes", a.relativePath(), sz);
                        continue;
                    }
                    byte[] bytes = Files.readAllBytes(p);
                    totalArtifactBytes += bytes.length;
                    artifacts.add(new RuleEvaluationInput.ArtifactInput(a.relativePath(), bytes));
                } catch (Exception ex) {
                    LOG.log(System.Logger.Level.WARNING, "Artifact read failed {0}: {1}", a.relativePath(), ex.getMessage());
                }
            }
        }
        Map<String, Object> attribution = new LinkedHashMap<>(model.attribution());
        if (r != null) {
            attribution.put("dshVersion", r.dshVersion());
            attribution.put("sessionId", r.sessionId());
            attribution.put("skillToolCalled", r.skillToolCalled());
            attribution.put("skillsLoaded", r.skillsLoaded());
            if (r.bundleAttribution() != null && !r.bundleAttribution().isEmpty()) {
                attribution.put("bundleAttribution", r.bundleAttribution());
            }
        }
        JsonNode expectation = caseSnap.get("expectation") == null ? NullNode.getInstance() : caseSnap.get("expectation");
        JsonNode sourceRefs = caseSnap.get("sourceRefs") == null ? NullNode.getInstance() : caseSnap.get("sourceRefs");
        String status = r != null && r.status() != null ? r.status().name() : SandboxStatus.START_FAILED.name();
        Integer exitCode = r != null ? r.exitCode() : null;
        boolean oom = r != null && r.oomKilled();
        boolean timedOut = r != null && r.timedOut();
        String stderr = r != null ? ((r.errorMessage() != null && !r.errorMessage().isBlank() ? r.errorMessage() + "\n" : "") + (r.stderr() != null ? r.stderr() : "")) : (failure != null ? failure.getClass().getSimpleName() + ": " + safeMsg(failure) : "");
        String answer = r != null ? r.answerText() : null;
        String stdout = r != null ? r.stdout() : null;
        long durationMs = r != null ? r.durationMs() : 0L;

        RuleEvaluationInput input = new RuleEvaluationInput(lease.runId(), caseId, caseType,
                caseSnap.path("prompt").asText(""), expectation, caseSnap.path("rubric").asText(""),
                sourceRefs, corpusRev, status, exitCode, oom, timedOut, answer, stderr, stdout, durationMs,
                artifacts, channelFailures, Path.of(config.corpusStoreDir()).resolve(corpusRev).resolve("wiki"), attribution);
        if (BenchBridgeJudge.isBenchExpectation(expectation)) {
            // R2: bench v6 用例走 bench_runner_bridge.js（run_gates.js 确定性 gate，RULES_ONLY_DEC04）
            try {
                return BenchBridgeJudge.evaluate(expectation, answer,
                        Path.of(config.corpusStoreDir()).resolve(corpusRev));
            } catch (RuntimeException ex) {
                Map<String, Object> inline = new LinkedHashMap<>();
                inline.put("evidenceId", "ev-bench-gates");
                inline.put("type", "RULE_TRACE");
                inline.put("summary", "bench 判分桥接异常（已降级 INFRA_ERROR）");
                return new RuleEvaluationResult("INFRA_ERROR", null, "BENCH_BRIDGE_ERROR: " + safeMsg(ex),
                        List.of(inline), durationMs);
            }
        }
        try {
            return RuleBasedEvaluator.evaluate(input, uploader);
        } catch (RuntimeException ex) {
            Map<String, Object> inline = new LinkedHashMap<>();
            inline.put("evidenceId", "ev-judge-fallback");
            inline.put("type", "RULE_TRACE");
            inline.put("summary", "判分执行异常（已降级 INFRA_ERROR）");
            List<Map<String, Object>> ev = new ArrayList<>();
            ev.add(inline);
            return new RuleEvaluationResult("INFRA_ERROR", null, "RULE_EVALUATOR_ERROR: " + safeMsg(ex), ev, durationMs);
        }
    }

    private static SandboxExecutionRequest buildSandboxRequest(String executionId, long epoch, String relayEndpoint, JsonNode manifest,
                                                               JsonNode caseSnap, ModelSnapshot model,
                                                               String caseType, String corpusRev,
                                                               double cpus, long memoryMb, int wallTimeout,
                                                               String token, WorkerBundleStore.PreparedBundle candidateBundle) {
        JsonNode agent = manifest.path("agent");
        String bundleDigest = agent.path("bundleDigest").asText(null);
        String imageDigest = agent.path("evalImageDigest").asText(null);
        String modelId = caseSnap.path("modelId").asText(model.modelId());
        JsonNode expectation = caseSnap.get("expectation") == null ? NullNode.getInstance() : caseSnap.get("expectation");
        JsonNode sourceRefs = caseSnap.get("sourceRefs") == null ? NullNode.getInstance() : caseSnap.get("sourceRefs");
        // R2/I-T: 若用例声明了 cutoff 快照，只挂载 <rev>/snapshots/<snapshotId>/wiki 的隔离语料
        String effectiveCorpusRev = effectiveCorpusRev(corpusRev, expectation);
        return new SandboxExecutionRequest(
                executionId, epoch,
                candidateBundle != null
                        ? new SandboxExecutionRequest.AgentBundle("candidate", candidateBundle.localDir().toString(),
                                bundleDigest, candidateBundle.hostBindSource())
                        : new SandboxExecutionRequest.AgentBundle("baked", null, bundleDigest),
                imageDigest, effectiveCorpusRev, "0.2.2-rc.5",
                new SandboxExecutionRequest.ModelSpec(model.modelDeploymentId(),
                        relayEndpoint,
                        token, model.provider(), model.modelId()),
                new SandboxExecutionRequest.RuntimeSpec(cpus, memoryMb, wallTimeout, "dsh-home",
                        "restricted-tools-v1", "NONE"),
                new SandboxExecutionRequest.InputSpec(sandboxCaseId(caseSnap), caseType,
                        caseSnap.path("prompt").asText(""), expectation,
                        caseSnap.path("rubric").asText(""), sourceRefs));
    }

    /** I-T 快照隔离：expectation.bench.corpusSnapshot 非空时，把语料修订解析到 <rev>/snapshots/<snapshotId>。 */
    static String effectiveCorpusRev(String corpusRev, JsonNode expectation) {
        JsonNode bench = expectation == null ? null : expectation.get("bench");
        if (bench == null || !bench.isObject()) return corpusRev;
        String snap = bench.path("corpusSnapshot").asText("").trim();
        if (snap.isEmpty()) return corpusRev;
        if (snap.startsWith("snapshots/")) snap = snap.substring("snapshots/".length());
        snap = snap.replaceAll("/+$", "");
        if (snap.isEmpty() || snap.contains("..") || snap.contains("\\") || snap.contains("/")) return corpusRev;
        return corpusRev + "/snapshots/" + snap;
    }

    private static String caseIdOf(JsonNode caseSnap) { return caseSnap.path("id").asText(""); }

    /** Sandbox InputSpec.caseId must match [A-Za-z0-9._-]{1,128} without '..' (DB IDs often end in @v1). */
    static String sandboxCaseId(JsonNode caseSnap) {
        String raw = caseIdOf(caseSnap);
        if (raw.isBlank()) raw = caseSnap.path("caseKey").asText("case");
        String clean = raw.replaceAll("[^A-Za-z0-9._-]", "-").replaceAll("\\.{2,}", "-");
        clean = clean.replaceAll("^[.]+", "").replaceAll("[.]+$", "");
        if (clean.isBlank()) clean = "case";
        if (clean.length() > 128) clean = clean.substring(0, 128);
        return clean;
    }

    @SuppressWarnings("unchecked")
    static ModelSnapshot toModelSnapshot(JsonNode m) {
        Map<String, Object> params = m.get("parameters") == null || m.get("parameters").isNull()
                ? Map.of() : MAPPER.convertValue(m.get("parameters"), new TypeReference<Map<String, Object>>() {});
        Map<String, Object> ep = m.get("endpointPolicy") == null || m.get("endpointPolicy").isNull()
                ? Map.of() : MAPPER.convertValue(m.get("endpointPolicy"), new TypeReference<Map<String, Object>>() {});
        String id = m.path("modelDeploymentId").asText(m.path("id").asText(""));
        return new ModelSnapshot(id, m.path("displayName").asText(id), m.path("provider").asText(""),
                m.path("modelId").asText(""), m.path("modelMode").asText("LOCAL_ENDPOINT"),
                m.path("revisionLabel").asText("UNPINNED"), m.path("revisionStatus").asText("UNPINNED"),
                m.path("modelFingerprint").asText(null), params, ep, true);
    }

    private static Map<String, JsonNode> indexCases(JsonNode cases) {
        Map<String, JsonNode> map = new LinkedHashMap<>();
        if (cases != null && cases.isArray()) cases.forEach(c -> map.put(c.path("id").asText(""), c));
        return map;
    }

    private WorkerApiClient.ResultSubmitResponse submitResultsWithRetry(ActiveRunLease lease, List<Map<String, Object>> rows) {
        RuntimeException last = null;
        for (int attempt = 1; attempt <= 3; attempt++) {
            try {
                return gateway.submitResults(lease.runId(), lease.workerId(), lease.epoch(), rows);
            } catch (StaleExecutionEpochException ex) {
                throw ex;
            } catch (WorkerApiException ex) {
                if (ex.status() >= 400 && ex.status() < 500 && ex.status() != 429) throw ex;
                last = ex;
            } catch (RuntimeException ex) {
                last = ex;
            }
            if (attempt < 3) sleepBackoff(200L * attempt);
        }
        throw last;
    }

    private void safeComplete(ActiveRunLease lease, String outcome, String reason) {
        for (int attempt = 1; attempt <= 3; attempt++) {
            try {
                gateway.complete(lease.runId(), lease.workerId(), lease.epoch(), outcome, reason);
                return;
            } catch (StaleExecutionEpochException ex) {
                LOG.log(System.Logger.Level.WARNING, "complete({0}) stale epoch for {1}", outcome, lease.runId());
                return;
            } catch (WorkerApiException ex) {
                if (ex.status() >= 400 && ex.status() < 500 && ex.status() != 429) {
                    LOG.log(System.Logger.Level.WARNING, "complete({0}) rejected ({1}) for {2}: {3}",
                            outcome, ex.status(), lease.runId(), ex.getMessage());
                    return;
                }
                LOG.log(System.Logger.Level.WARNING, "complete({0}) transient failure (attempt {1}) for {2}: {3}",
                        outcome, attempt, lease.runId(), ex.getMessage());
            } catch (RuntimeException ex) {
                LOG.log(System.Logger.Level.WARNING, "complete({0}) failed (attempt {1}) for {2}: {3}",
                        outcome, attempt, lease.runId(), ex.getMessage());
            }
            if (attempt < 3) sleepBackoff(250L * attempt);
        }
    }

    private static void sleepBackoff(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
    }

    private static String truncate(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }

    private void cancelActiveSandboxes(ActiveRunLease lease) {
        for (String executionId : lease.activeExecutionIdsSnapshot()) {
            try { sandboxCanceller.accept(executionId); } catch (RuntimeException ignored) { }
        }
    }

    private void cleanupArchive(String archiveDir) {
        if (archiveDir == null || archiveDir.isBlank()) return;
        try {
            Path root = Path.of(config.artifactCollectDir()).toAbsolutePath().normalize();
            Path target = Path.of(archiveDir).toAbsolutePath().normalize();
            if (target.equals(root) || !target.startsWith(root) || !Files.exists(target)) return;
            List<Path> paths = new ArrayList<>();
            try (var stream = Files.walk(target)) {
                stream.sorted(Comparator.reverseOrder()).forEach(paths::add);
            }
            for (Path p : paths) Files.deleteIfExists(p);
        } catch (Exception ex) {
            LOG.log(System.Logger.Level.DEBUG, "Archive cleanup skipped: {0}", ex.getMessage());
        }
    }

    private static boolean isNormalFinished(SandboxExecutionResult r) {
        return r.status() == SandboxStatus.SUCCEEDED;
    }

        private static String jsonSafe(Object value) {
        try { return MAPPER.writeValueAsString(value); }
        catch (Exception ex) { return "{\"error\":\"serialize-failed\"}"; }
    }

private static String safeMsg(Throwable t) {
        String m = t.getMessage();
        return m == null ? t.getClass().getSimpleName() : m.substring(0, Math.min(m.length(), 300));
    }
}
