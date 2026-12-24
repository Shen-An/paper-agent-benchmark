package org.paperagent.worker;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.paperagent.model.ChannelGrantSpec;
import org.paperagent.model.ChannelTokenRegistry;
import org.paperagent.sandbox.SandboxExecutionRequest;
import org.paperagent.sandbox.SandboxExecutionResult;
import org.paperagent.worker.judge.EvidenceUploader;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

class WorkerOrchestrationTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static WorkerConfig cfg() throws Exception {
        Path dir = Files.createTempDirectory("pa-worker-unit-art-");
        Map<String, String> env = new HashMap<>();
        env.put("PAPER_AGENT_WORKER_TOKEN", "unit-worker-token");
        env.put("WORKER_ID", "unit-worker");
        env.put("CORPUS_STORE_DIR", "/nonexistent-unit-corpus");
        env.put("ARTIFACT_COLLECT_DIR", dir.toString());
        env.put("PAPER_AGENT_MODEL_ALLOWED_HOSTS", "model-stub");
        return WorkerConfig.from(env::get);
    }

    private static JsonNode manifestJson(int caseCount) {
        Map<String, Object> m = new HashMap<>();
        Map<String, Object> model = new HashMap<>();
        model.put("modelDeploymentId", "md-1"); model.put("displayName", "测试模型"); model.put("provider", "local-openai");
        model.put("modelId", "frozen-model"); model.put("modelMode", "LOCAL_ENDPOINT"); model.put("revisionLabel", "rev-1");
        model.put("revisionStatus", "PINNED"); model.put("modelFingerprint", "a".repeat(64));
        model.put("parameters", Map.of("temperature", 0)); model.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:19999/v1"));
        m.put("model", model);
        m.put("agent", Map.of("bundleDigest", "b".repeat(64), "evalImageDigest", "c".repeat(64)));
        Map<String, Object> suite = new HashMap<>();
        List<String> ids = new ArrayList<>();
        List<Map<String, Object>> cases = new ArrayList<>();
        for (int i = 0; i < caseCount; i++) {
            String cid = "case-" + i + "@v1";
            ids.add(cid);
            Map<String, Object> cs = new HashMap<>();
            cs.put("id", cid); cs.put("caseType", "QA"); cs.put("corpusRev", "revT");
            cs.put("prompt", "问题 " + i); cs.put("rubric", "规则"); cs.put("expectation", Map.of("requiredKeywords", List.of("答案" + i)));
            cases.add(cs);
        }
        suite.put("corpusRev", "revT"); suite.put("benchmarkCaseIds", ids); suite.put("cases", cases);
        m.put("suite", suite);
        m.put("runtimeProfile", Map.of("cpus", 2.0, "memoryMb", 2048, "wallTimeoutSeconds", 60));
        return MAPPER.valueToTree(m);
    }

    private static SandboxExecutionResult fakeSandbox(String status, Integer exitCode, String answer, boolean oom) {
        Map<String, Object> m = new HashMap<>();
        m.put("executionId", "ex-unit"); m.put("epoch", 1L); m.put("status", status);
        m.put("exitCode", exitCode); m.put("durationMs", 125L); m.put("answerText", answer);
        m.put("stderr", "sandbox log"); m.put("stdout", "raw stdout");
        m.put("artifacts", List.of()); m.put("dshVersion", "0.2.2-rc.5");
        m.put("oomKilled", oom); m.put("timedOut", "TIMED_OUT".equals(status)); m.put("cancelled", "CANCELLED".equals(status));
        m.put("skillsLoaded", List.of()); m.put("toolCalls", List.of()); m.put("skillToolCalled", false); m.put("containerRemoved", true); m.put("volumeRemoved", true);
        return MAPPER.convertValue(m, SandboxExecutionResult.class);
    }

    private static final class FakeGateway implements PlatformGateway {
        final List<List<Map<String, Object>>> submitted = new CopyOnWriteArrayList<>();
        final List<String> completes = new CopyOnWriteArrayList<>();
        volatile boolean cancelOnFirstResult = false;
        volatile boolean throwStaleOnSubmit = false;

        @Override public WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds) {
            return new WorkerApiClient.ClaimResponse(List.of());
        }
        @Override public WorkerApiClient.HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds) {
            return new WorkerApiClient.HeartbeatResponse(runId, epoch, "RUNNING", Instant.now().plusSeconds(60).toString());
        }
        @Override public WorkerApiClient.ResultSubmitResponse submitResults(String runId, String workerId, long epoch, List<Map<String, Object>> results) {
            if (throwStaleOnSubmit) throw new StaleExecutionEpochException(409, "STALE_EXECUTION_EPOCH", "stale");
            submitted.add(results);
            boolean c = cancelOnFirstResult && submitted.size() == 1;
            return new WorkerApiClient.ResultSubmitResponse(results.size(), 0, c ? "CANCELLING" : "RUNNING");
        }
        @Override public WorkerApiClient.CompleteResponse complete(String runId, String workerId, long epoch, String outcome, String reason) {
            completes.add(outcome);
            return new WorkerApiClient.CompleteResponse(runId, "CANCELLED".equals(outcome) ? "CANCELLED" : "COMPLETED", Map.of(), Instant.now().toString());
        }
    }

    private static final class MemUploader implements EvidenceUploader {
        final Map<String, byte[]> store = new ConcurrentHashMap<>();
        @Override public UploadedEvidence upload(String objectKey, byte[] content, String contentType) {
            store.put(objectKey, content);
            String sha;
            try {
                sha = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(content));
            } catch (Exception ex) { throw new IllegalStateException(ex); }
            return new UploadedEvidence(sha, content.length, contentType);
        }
    }

    private static WorkerApiClient.ClaimedRun claimOf(JsonNode manifest, List<String> pending) {
        return new WorkerApiClient.ClaimedRun("run-u1", 1L, 1, Instant.now().plusSeconds(60).toString(), manifest, pending);
    }

    private static ActiveRunLease leaseOf() {
        return new ActiveRunLease("run-u1", "unit-worker", 1L, System.currentTimeMillis() + 60_000L);
    }

    @Test
    void normalRunSubmitsAllJudgedCasesAndCompletesFinished() throws Exception {
        WorkerConfig config = cfg();
        FakeGateway gw = new FakeGateway();
        MemUploader up = new MemUploader();
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        AtomicInteger seq = new AtomicInteger();
        List<String> expectedKeywords = List.of("答案0", "答案1", "答案2");

        var exec = new WorkerRunExecutor(config, gw, req -> {
            int i = seq.getAndIncrement();
            // Token is passed in ModelSpec and non-blank
            assertThat(req.model().channelToken()).isNotBlank();
            assertThat(req.input().caseId()).matches("[A-Za-z0-9._-]{1,128}").doesNotContain("@");
            return fakeSandbox("SUCCEEDED", 0, "这是回答包含 " + expectedKeywords.get(i), false);
        }, id -> {}, up, registry);

        JsonNode manifest = manifestJson(3);
        exec.executeRun(leaseOf(), claimOf(manifest, List.of("case-0@v1", "case-1@v1", "case-2@v1")));

        assertThat(gw.submitted).hasSize(3);
        assertThat(gw.submitted.get(0).get(0).get("verdict")).as(String.valueOf(gw.submitted.get(0).get(0).get("reason"))).isEqualTo("PASSED");
        assertThat(gw.completes).containsExactly("FINISHED");
        assertThat(up.store.keySet()).isNotEmpty();
        assertThat(up.store.keySet()).allMatch(k -> k.startsWith("evidence/runs/run-u1/"));
    }

    @Test
    void cancelFromPlatformKeepsCompletedCaseAndLeavesRemainingUnsubmitted() throws Exception {
        WorkerConfig config = cfg();
        FakeGateway gw = new FakeGateway();
        gw.cancelOnFirstResult = true;
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        AtomicInteger calls = new AtomicInteger();

        var exec = new WorkerRunExecutor(config, gw, req -> {
            calls.incrementAndGet();
            return fakeSandbox("SUCCEEDED", 0, "答案0 已完成", false);
        }, id -> {}, new MemUploader(), registry);

        exec.executeRun(leaseOf(), claimOf(manifestJson(4), List.of("case-0@v1", "case-1@v1", "case-2@v1", "case-3@v1")));
        assertThat(calls.get()).isEqualTo(1); // stopped dispatching after first case
        assertThat(gw.submitted).hasSize(1);
        assertThat(gw.submitted.get(0).get(0).get("benchmarkCaseId")).isEqualTo("case-0@v1");
        assertThat(gw.completes).containsExactly("CANCELLED");
    }

    @Test
    void staleEpochOnResultsStopsWritesWithoutCallingComplete() throws Exception {
        WorkerConfig config = cfg();
        FakeGateway gw = new FakeGateway();
        gw.throwStaleOnSubmit = true;
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        AtomicInteger sandboxCalls = new AtomicInteger();

        var exec = new WorkerRunExecutor(config, gw, req -> {
            sandboxCalls.incrementAndGet();
            return fakeSandbox("SUCCEEDED", 0, "答案0", false);
        }, id -> {}, new MemUploader(), registry);

        ActiveRunLease lease = leaseOf();
        exec.executeRun(lease, claimOf(manifestJson(3), List.of("case-0@v1", "case-1@v1", "case-2@v1")));
        assertThat(sandboxCalls.get()).isEqualTo(1);
        assertThat(lease.isLeaseLost()).isTrue();
        assertThat(gw.completes).isEmpty();
    }

    @Test
    void infraSandboxFailuresAreJudgedInfraErrorAndStillFinishRun() throws Exception {
        WorkerConfig config = cfg();
        FakeGateway gw = new FakeGateway();
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        List<String> statuses = List.of("TIMED_OUT", "OOM", "START_FAILED");
        AtomicInteger idx = new AtomicInteger();

        var exec = new WorkerRunExecutor(config, gw, req -> {
            String st = statuses.get(idx.getAndIncrement());
            return fakeSandbox(st, st.equals("TIMED_OUT") ? 137 : 1, "部分输出 答案0", st.equals("OOM"));
        }, id -> {}, new MemUploader(), registry);

        exec.executeRun(leaseOf(), claimOf(manifestJson(3), List.of("case-0@v1", "case-1@v1", "case-2@v1")));
        assertThat(gw.submitted).hasSize(3);
        for (List<Map<String, Object>> batch : gw.submitted) {
            assertThat(batch.get(0).get("verdict")).isEqualTo("INFRA_ERROR");
        }
        assertThat(gw.completes).containsExactly("FINISHED");
    }

    @Test
    void schedulerHeartbeatCancelsActiveSandboxAndOrphanSweepProtectsRunningIds() throws Exception {
        WorkerConfig config = cfg();
        PlatformGateway gw = new PlatformGateway() {
            @Override public WorkerApiClient.ClaimResponse claim(String w, int m, int l) { return new WorkerApiClient.ClaimResponse(List.of()); }
            @Override public WorkerApiClient.HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds) {
                return new WorkerApiClient.HeartbeatResponse(runId, epoch, "CANCELLING", null);
            }
            @Override public WorkerApiClient.ResultSubmitResponse submitResults(String r, String w, long e, List<Map<String, Object>> res) { return new WorkerApiClient.ResultSubmitResponse(0, 0, "CANCELLING"); }
            @Override public WorkerApiClient.CompleteResponse complete(String r, String w, long e, String o, String why) { return new WorkerApiClient.CompleteResponse(r, "CANCELLED", Map.of(), null); }
        };
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        List<String> cancelledIds = new ArrayList<>();
        List<Set<String>> sweptSets = new ArrayList<>();
        var sched = new WorkerScheduler(config, gw, req -> null, cancelledIds::add, new MemUploader(), registry, ids -> {
            sweptSets.add(ids);
            return 0;
        });

        var field = WorkerScheduler.class.getDeclaredField("activeLeases");
        field.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, ActiveRunLease> leases = (Map<String, ActiveRunLease>) field.get(sched);
        ActiveRunLease lease = new ActiveRunLease("r-live", config.workerId(), 1L, System.currentTimeMillis() + 60000);
        lease.registerExecution("ex-live-1");
        leases.put("r-live", lease);

        sched.heartbeatSafely();
        assertThat(lease.cancelling()).isTrue();
        assertThat(cancelledIds).contains("ex-live-1");

        sched.sweepOrphansSafely();
        assertThat(sweptSets.get(sweptSets.size() - 1)).contains("ex-live-1");

        sched.close();
    }

    @Test
    void s3UploaderRejectsUnsafeKeyBeforeTouchingS3() throws Exception {
        var up = new WorkerS3EvidenceUploader(null, "bucket");
        try {
            up.upload("other-prefix/file.txt", "x".getBytes(), "text/plain");
            throw new AssertionError("expected rejection");
        } catch (IllegalArgumentException expected) {
            // pass
        }
    }

    @Test
    void schedulerPollsRepeatedlyAfterStart() throws Exception {
        Map<String, String> env = new HashMap<>();
        env.put("PAPER_AGENT_WORKER_TOKEN", "unit-worker-token");
        env.put("WORKER_POLL_INTERVAL_MS", "120");
        env.put("ARTIFACT_COLLECT_DIR", Files.createTempDirectory("pa-poll-test-art").toString());
        WorkerConfig fastConfig = WorkerConfig.from(env::get);
        AtomicInteger claimCalls = new AtomicInteger();
        PlatformGateway gw = new PlatformGateway() {
            @Override public WorkerApiClient.ClaimResponse claim(String w, int m, int l) {
                claimCalls.incrementAndGet();
                return new WorkerApiClient.ClaimResponse(List.of());
            }
            @Override public WorkerApiClient.HeartbeatResponse heartbeat(String r, String w, long e, int l) {
                return new WorkerApiClient.HeartbeatResponse(r, e, "RUNNING", null);
            }
            @Override public WorkerApiClient.ResultSubmitResponse submitResults(String r, String w, long e, List<Map<String, Object>> res) {
                return new WorkerApiClient.ResultSubmitResponse(0, 0, "RUNNING");
            }
            @Override public WorkerApiClient.CompleteResponse complete(String r, String w, long e, String o, String why) {
                return new WorkerApiClient.CompleteResponse(r, "COMPLETED", Map.of(), null);
            }
        };
        ChannelTokenRegistry reg = new ChannelTokenRegistry();
        WorkerScheduler sched = new WorkerScheduler(fastConfig, gw, req -> null, id -> {}, new MemUploader(), reg, ids -> 0);
        sched.start();
        try {
            Thread.sleep(450);
            assertThat(claimCalls.get()).as("claim must be polled repeatedly, not just once at startup").isGreaterThanOrEqualTo(3);
        } finally {
            sched.close();
        }
    }

    @Test
    void workerClasspathHasNoJdbcDriverMysqlOrHikariDependencies() {
        for (String cls : List.of("com.mysql.cj.jdbc.Driver", "com.zaxxer.hikari.HikariDataSource", "org.apache.tomcat.jdbc.pool.DataSource")) {
            try {
                Class.forName(cls, false, WorkerOrchestrationTest.class.getClassLoader());
                throw new AssertionError("Worker must not have JDBC/MySQL/Hikari dependency on classpath: " + cls);
            } catch (ClassNotFoundException expected) {
                // expected: worker talks to platform only via HTTP
            }
        }
    }
}
