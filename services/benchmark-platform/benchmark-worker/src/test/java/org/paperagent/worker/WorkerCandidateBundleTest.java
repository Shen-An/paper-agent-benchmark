package org.paperagent.worker;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;
import org.paperagent.model.ChannelTokenRegistry;
import org.paperagent.sandbox.BundleDigests;
import org.paperagent.sandbox.SandboxExecutionRequest;
import org.paperagent.sandbox.SandboxExecutionResult;
import org.paperagent.worker.judge.EvidenceUploader;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkerCandidateBundleTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static WorkerConfig cfg(Path storeDir, String hostDir) {
        Map<String, String> env = new HashMap<>();
        env.put("PAPER_AGENT_WORKER_TOKEN", "unit-worker-token");
        env.put("WORKER_ID", "worker-rsi-test");
        env.put("CORPUS_STORE_DIR", "/nonexistent-unit-corpus");
        env.put("ARTIFACT_COLLECT_DIR", storeDir.resolve("artifacts").toString());
        env.put("BUNDLE_STORE_DIR", storeDir.resolve("bundles").toString());
        env.put("BUNDLE_STORE_HOST_DIR", hostDir);
        env.put("WORKER_BUNDLE_CACHE_MAX", "8");
        env.put("WORKER_CLAIM_PURPOSES", "RSI_TRAIN,RSI_VAL,RSI_TEST");
        env.put("WORKER_EXECUTION_ID_PREFIX", "ex-rsi-");
        env.put("PAPER_AGENT_MODEL_ALLOWED_HOSTS", "model-stub");
        return WorkerConfig.from(env::get);
    }

    private static Path makeBundleFiles(Path dir, String behaviorExtra) throws Exception {
        write(dir, "bundle.yaml", "bundle: candidate\n");
        write(dir, "agent.yaml", "agent: paper-agent\n");
        write(dir, "dependencies.lock", "lock: 1\n");
        write(dir, "plugins/paper-instructions/index.js", "export const name = 'paper-instructions'\n");
        write(dir, "plugins/paper-instructions/package.json", "{\"name\":\"paper-instructions\"}\n");
        write(dir, "plugins/paper-instructions/AGENTS.md", "# Agents\n");
        write(dir, "plugins/paper-instructions/prompts/paper-behavior.md", "# Behavior\n" + behaviorExtra + "\n");
        return dir;
    }

    private static void write(Path root, String rel, String text) throws Exception {
        Path f = root.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text, StandardCharsets.UTF_8);
    }

    private static byte[] zipDir(Path dir) throws Exception {
        List<String> rels = new ArrayList<>();
        try (var w = Files.walk(dir)) {
            w.filter(Files::isRegularFile).forEach(p -> rels.add(dir.relativize(p).toString().replace('\\', '/')));
        }
        rels.sort(String::compareTo);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
            for (String r : rels) {
                zos.putNextEntry(new ZipEntry(r));
                zos.write(Files.readAllBytes(dir.resolve(r)));
                zos.closeEntry();
            }
        }
        return bos.toByteArray();
    }

    @Test
    void bundleStoreVerifiesDigestCachesAndRejectsTamperedOrTraversalZip() throws Exception {
        Path base = Files.createTempDirectory("wb-test-");
        Path src = makeBundleFiles(base.resolve("src"), "规则A");
        String digest = BundleDigests.computeBundleDigest(src);
        byte[] zip = zipDir(src);

        Path localStore = base.resolve("local-store");
        AtomicInteger downloads = new AtomicInteger();
        Map<String, byte[]> remote = new HashMap<>();
        remote.put("rsi/bundles/" + digest + ".zip", zip);
        WorkerBundleStore store = new WorkerBundleStore(localStore.toString(), "/host/bundles", 8, key -> {
            downloads.incrementAndGet();
            byte[] b = remote.get(key);
            if (b == null) throw new IllegalStateException("404 Not Found: " + key);
            return b;
        });

        WorkerBundleStore.PreparedBundle p1 = store.prepare("rsi/bundles/" + digest + ".zip", digest);
        assertThat(p1.bundleDigest()).isEqualTo(digest);
        assertThat(p1.hostBindSource()).isEqualTo("/host/bundles/" + digest);
        assertThat(p1.localDir().getFileName().toString()).isEqualTo(digest);
        assertThat(Files.readString(p1.localDir().resolve("plugins/paper-instructions/prompts/paper-behavior.md"))).contains("规则A");
        assertThat(BundleDigests.computeBundleDigest(p1.localDir())).isEqualTo(digest);
        assertThat(downloads.get()).isEqualTo(1);

        WorkerBundleStore.PreparedBundle p2 = store.prepare("rsi/bundles/" + digest + ".zip", digest);
        assertThat(p2.localDir()).isEqualTo(p1.localDir());
        assertThat(downloads.get()).as("cache hit must not re-download").isEqualTo(1);

        // Wrong expected digest -> BUNDLE_DIGEST_MISMATCH and nothing left at target path
        String wrongDigest = "e".repeat(64);
        assertThatThrownBy(() -> store.prepare("rsi/bundles/" + digest + ".zip", wrongDigest))
                .isInstanceOf(WorkerBundleStore.BundlePreparationException.class)
                .extracting(ex -> ((WorkerBundleStore.BundlePreparationException) ex).code())
                .isEqualTo("BUNDLE_DIGEST_MISMATCH");
        assertThat(Files.exists(localStore.resolve(wrongDigest))).isFalse();

        // Traversal zip -> INVALID_BUNDLE_ARCHIVE and nothing outside store
        byte[] badZip = zipWithExtra(zip, "../evil-outside.txt", "bad");
        assertThatThrownBy(() -> store.prepare("rsi/bundles/" + digest + ".zip", "f".repeat(64)))
                .isInstanceOf(WorkerBundleStore.BundlePreparationException.class);
        String keyBad = "rsi/bundles/" + "d".repeat(64) + ".zip";
        remote.put(keyBad, badZip);
        assertThatThrownBy(() -> store.prepare(keyBad, "d".repeat(64)))
                .isInstanceOf(WorkerBundleStore.BundlePreparationException.class)
                .extracting(ex -> ((WorkerBundleStore.BundlePreparationException) ex).code())
                .isEqualTo("INVALID_BUNDLE_ARCHIVE");
        assertThat(Files.exists(localStore.getParent().resolve("evil-outside.txt"))).isFalse();
    }

    private static byte[] zipWithExtra(byte[] baseZip, String name, String content) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
            try (var zin = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(baseZip))) {
                ZipEntry e;
                while ((e = zin.getNextEntry()) != null) {
                    if (e.isDirectory()) continue;
                    zos.putNextEntry(new ZipEntry(e.getName()));
                    zin.transferTo(zos);
                    zos.closeEntry();
                }
            }
            zos.putNextEntry(new ZipEntry(name));
            zos.write(content.getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
        }
        return bos.toByteArray();
    }

    private static SandboxExecutionResult fakeSandbox(String status, String answer, String bundleDigest, String behaviorSha) {
        Map<String, Object> m = new HashMap<>();
        m.put("executionId", "ex-unit"); m.put("epoch", 1L); m.put("status", status);
        m.put("exitCode", 0); m.put("durationMs", 125L); m.put("answerText", answer);
        m.put("stderr", ""); m.put("stdout", "raw stdout");
        m.put("artifacts", List.of()); m.put("dshVersion", "0.2.2-rc.5");
        m.put("oomKilled", false); m.put("timedOut", false); m.put("cancelled", false);
        m.put("skillsLoaded", List.of()); m.put("toolCalls", List.of()); m.put("skillToolCalled", false);
        m.put("containerRemoved", true); m.put("volumeRemoved", true);
        Map<String, Object> attr = new HashMap<>();
        attr.put("bundleDigest", bundleDigest);
        attr.put("evalImageDigest", "c".repeat(64));
        attr.put("bundleMountMode", "bind-readonly");
        attr.put("paperBehaviorSha256", behaviorSha);
        attr.put("indexJsSha256", "d".repeat(64));
        attr.put("containerPaperBehaviorSha256", behaviorSha);
        m.put("bundleAttribution", attr);
        return MAPPER.convertValue(m, SandboxExecutionResult.class);
    }

    private static JsonNode candidateManifest(String bundleDigest, String objectKey) {
        Map<String, Object> m = new HashMap<>();
        Map<String, Object> model = new HashMap<>();
        model.put("modelDeploymentId", "md-1"); model.put("displayName", "测试模型"); model.put("provider", "local-openai");
        model.put("modelId", "frozen-model"); model.put("modelMode", "LOCAL_ENDPOINT"); model.put("revisionLabel", "rev-1");
        model.put("revisionStatus", "PINNED"); model.put("modelFingerprint", "a".repeat(64));
        model.put("parameters", Map.of("temperature", 0)); model.put("endpointPolicy", Map.of("baseUrl", "http://127.0.0.1:19999/v1"));
        m.put("model", model);
        Map<String, Object> agent = new HashMap<>();
        agent.put("bundleDigest", bundleDigest);
        agent.put("evalImageDigest", "c".repeat(64));
        agent.put("candidateVersion", "cand-" + bundleDigest.substring(0, 16));
        agent.put("bundleArtifact", Map.of("objectKey", objectKey, "sizeBytes", 1234));
        m.put("agent", agent);
        Map<String, Object> suite = new HashMap<>();
        List<String> ids = List.of("case-0@v1", "case-1@v1");
        List<Map<String, Object>> cases = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            Map<String, Object> cs = new HashMap<>();
            cs.put("id", "case-" + i + "@v1"); cs.put("caseType", "QA"); cs.put("corpusRev", "revT");
            cs.put("prompt", "问题 " + i); cs.put("rubric", "规则"); cs.put("expectation", Map.of("requiredKeywords", List.of("答案")));
            cases.add(cs);
        }
        suite.put("corpusRev", "revT"); suite.put("benchmarkCaseIds", ids); suite.put("cases", cases);
        m.put("suite", suite);
        m.put("runtimeProfile", Map.of("cpus", 2.0, "memoryMb", 2048, "wallTimeoutSeconds", 60));
        return MAPPER.valueToTree(m);
    }

    private static final class FakeGateway implements PlatformGateway {
        final List<Map<String, Object>> rows = new CopyOnWriteArrayList<>();
        final List<String> completes = new CopyOnWriteArrayList<>();
        @Override public WorkerApiClient.ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds) {
            return new WorkerApiClient.ClaimResponse(List.of());
        }
        @Override public WorkerApiClient.HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds) {
            return new WorkerApiClient.HeartbeatResponse(runId, epoch, "RUNNING", Instant.now().plusSeconds(60).toString());
        }
        @Override public WorkerApiClient.ResultSubmitResponse submitResults(String runId, String workerId, long epoch, List<Map<String, Object>> results) {
            rows.addAll(results);
            return new WorkerApiClient.ResultSubmitResponse(results.size(), 0, "RUNNING");
        }
        @Override public WorkerApiClient.CompleteResponse complete(String runId, String workerId, long epoch, String outcome, String reason) {
            completes.add(outcome);
            return new WorkerApiClient.CompleteResponse(runId, "COMPLETED", Map.of(), Instant.now().toString());
        }
    }

    private static EvidenceUploader memUploader() {
        Map<String, byte[]> store = new ConcurrentHashMap<>();
        return (objectKey, content, contentType) -> {
            store.put(objectKey, content);
            try {
                String sha = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(content));
                return new EvidenceUploader.UploadedEvidence(sha, content.length, contentType);
            } catch (Exception e) { throw new IllegalStateException(e); }
        };
    }

    @Test
    void workerExecutorMountsCandidateBundleAndSubmitsInlineAttributionEvidence() throws Exception {
        Path base = Files.createTempDirectory("wr-cand-");
        Path src = makeBundleFiles(base.resolve("src"), "候选提示词");
        String digest = BundleDigests.computeBundleDigest(src);
        byte[] zip = zipDir(src);
        String objectKey = "rsi/bundles/" + digest + ".zip";

        WorkerConfig cfg = cfg(base, "/host/bundles");
        FakeGateway gw = new FakeGateway();
        List<SandboxExecutionRequest> seenReqs = new CopyOnWriteArrayList<>();
        String behaviorSha = BundleDigests.sha256Hex(Files.readAllBytes(src.resolve("plugins/paper-instructions/prompts/paper-behavior.md")));

        WorkerRunExecutor exec = new WorkerRunExecutor(cfg, gw, req -> {
            seenReqs.add(req);
            return fakeSandbox("SUCCEEDED", "答案正确", digest, behaviorSha);
        }, id -> {}, memUploader(), new ChannelTokenRegistry(), key -> zip);

        JsonNode manifest = candidateManifest(digest, objectKey);
        exec.executeRun(new ActiveRunLease("run-c1", "worker-rsi-test", 1L, System.currentTimeMillis() + 60_000L),
                new WorkerApiClient.ClaimedRun("run-c1", 1L, 1, Instant.now().plusSeconds(60).toString(), manifest, List.of("case-0@v1", "case-1@v1")));

        assertThat(seenReqs).hasSize(2);
        for (SandboxExecutionRequest r : seenReqs) {
            assertThat(r.agentBundle().bundleDigest()).isEqualTo(digest);
            assertThat(r.agentBundle().hostBindSource()).isEqualTo("/host/bundles/" + digest);
            assertThat(r.agentBundle().bundleDir()).endsWith(digest);
        }
        assertThat(gw.rows).hasSize(2);
        for (Map<String, Object> row : gw.rows) {
            assertThat(row.get("verdict")).as(String.valueOf(row.get("reason"))).isEqualTo("PASSED");
            List<?> ev = (List<?>) row.get("evidence");
            boolean found = false;
            for (Object o : ev) {
                Map<?, ?> m = (Map<?, ?>) o;
                if ("ev-bundle-attribution".equals(m.get("evidenceId"))) {
                    assertThat(m.get("type")).isEqualTo("ATTRIBUTION");
                    String s = String.valueOf(m.get("summary"));
                    assertThat(s).contains(digest).contains("bind-readonly").contains(behaviorSha);
                    found = true;
                }
            }
            assertThat(found).isTrue();
        }
        assertThat(gw.completes).containsExactly("FINISHED");
    }

    @Test
    void workerExecutorCandidateDownloadOrDigestFailureReportsInfraErrorWithoutSandbox() throws Exception {
        Path base = Files.createTempDirectory("wr-cand-fail-");
        Path src = makeBundleFiles(base.resolve("src"), "候选提示词");
        String digest = BundleDigests.computeBundleDigest(src);
        byte[] tamperedZip = zipDir(makeBundleFiles(base.resolve("src2"), "被篡改的其他内容"));

        WorkerConfig cfg = cfg(base, "/host/bundles");
        FakeGateway gw = new FakeGateway();
        AtomicInteger sandboxCalls = new AtomicInteger();

        // Digest mismatch zip
        WorkerRunExecutor exec = new WorkerRunExecutor(cfg, gw, req -> {
            sandboxCalls.incrementAndGet();
            return fakeSandbox("SUCCEEDED", "答案", digest, digest);
        }, id -> {}, memUploader(), new ChannelTokenRegistry(), key -> tamperedZip);

        JsonNode manifest = candidateManifest(digest, "rsi/bundles/" + digest + ".zip");
        exec.executeRun(new ActiveRunLease("run-c2", "worker-rsi-test", 1L, System.currentTimeMillis() + 60_000L),
                new WorkerApiClient.ClaimedRun("run-c2", 1L, 1, Instant.now().plusSeconds(60).toString(), manifest, List.of("case-0@v1", "case-1@v1")));

        assertThat(sandboxCalls.get()).isZero();
        assertThat(gw.rows).hasSize(2);
        assertThat(gw.rows).allSatisfy(r -> {
            assertThat(r.get("verdict")).isEqualTo("INFRA_ERROR");
            assertThat(String.valueOf(r.get("reason"))).contains("BUNDLE_DIGEST_MISMATCH");
        });
        assertThat(gw.completes).containsExactly("FINISHED");
    }

    @Test
    void baselineRunsStillUseBakedAgentBundleWithoutAttributionInlineEvidence() throws Exception {
        Path base = Files.createTempDirectory("wr-base-");
        WorkerConfig cfg = cfg(base, "/host/bundles");
        FakeGateway gw = new FakeGateway();
        List<SandboxExecutionRequest> seen = new CopyOnWriteArrayList<>();
        WorkerRunExecutor exec = new WorkerRunExecutor(cfg, gw, req -> {
            seen.add(req);
            return fakeSandbox("SUCCEEDED", "答案", "b".repeat(64), "d".repeat(64));
        }, id -> {}, memUploader(), new ChannelTokenRegistry(), key -> { throw new IllegalStateException("must not download for baseline"); });

        JsonNode manifest = candidateManifest("b".repeat(64), "");
        ((tools.jackson.databind.node.ObjectNode) manifest.get("agent")).remove("candidateVersion");
        exec.executeRun(new ActiveRunLease("run-base", "worker-rsi-test", 1L, System.currentTimeMillis() + 60_000L),
                new WorkerApiClient.ClaimedRun("run-base", 1L, 1, Instant.now().plusSeconds(60).toString(), manifest, List.of("case-0@v1", "case-1@v1")));

        assertThat(seen).hasSize(2);
        for (SandboxExecutionRequest r : seen) {
            assertThat(r.agentBundle().hostBindSource()).isNull();
            assertThat(r.agentBundle().bundleDir()).isNull();
        }
        for (Map<String, Object> row : gw.rows) {
            for (Object o : (List<?>) row.get("evidence")) {
                assertThat(((Map<?, ?>) o).get("evidenceId")).isNotEqualTo("ev-bundle-attribution");
            }
        }
    }
}
