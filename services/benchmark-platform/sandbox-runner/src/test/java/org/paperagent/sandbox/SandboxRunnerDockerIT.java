package org.paperagent.sandbox;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Real-Docker acceptance tests on WSL native Docker Engine for R03 (specs/006-docker-sandbox-isolation):
 * UC-01 (FR-001), UC-02 (FR-002/FR-003/FR-004), UC-03 (FR-006/SC-002), UC-04 (FR-005), UC-05 (FR-007/FR-008/SC-003).
 */
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class SandboxRunnerDockerIT {

    private static SandboxRunner runner;
    private static Path corpusWiki;
    private static String corpusDigestBefore;

    @BeforeAll
    static void setUp() throws Exception {
        R03TestSupport.startFixtures();
        R03TestSupport.awaitFixturesReady();
        R03TestSupport.resetStats();
        corpusWiki = Path.of(R03TestSupport.corpusStoreDir(), R03TestSupport.CORPUS_REV, "wiki");
        assertThat(Files.isDirectory(corpusWiki)).isTrue();
        corpusDigestBefore = R03TestSupport.corpusTreeDigest(corpusWiki);
        runner = new SandboxRunner(R03TestSupport.testConfig());
        assertThat(R03TestSupport.imageLabel("paper-agent.bundle-digest"))
                .matches("[0-9a-f]{64}");
    }

    @AfterAll
    static void tearDown() {
        try {
            runner.cleanupOrphans(Set.of());
        } finally {
            R03TestSupport.stopFixtures();
        }
    }

    // ------------------------------------------------------------------
    // UC-01 / FR-001: real DSH execution with real skill/read/write tool calls
    // ------------------------------------------------------------------

    @Test
    @Order(1)
    void uc01_realDshSandboxRunWithSkillReadWriteTools() throws Exception {
        R03TestSupport.resetStats();
        Path bundle = Path.of(R03TestSupport.repoRoot().toString(), "services/benchmark-platform/sandbox-runner/target/docker-build-context/bundle");
        SandboxExecutionRequest base = R03TestSupport.request("pa-r03-uc01-dsh", "transferattack-qa-1",
                "请回答：TransferAttack 从哪些角度研究对抗样本的迁移性？ARTIFACT_PAYLOAD=PAYLOAD-uc01-7f3a", R03TestSupport.runtime(2, 512, 120, "NONE"));
        SandboxExecutionRequest req = new SandboxExecutionRequest(base.executionId(), 1,
                new SandboxExecutionRequest.AgentBundle("image-baked", Files.isDirectory(bundle) ? bundle.toString() : null, base.agentBundle().bundleDigest()),
                base.evalImageDigest(), base.corpusRev(), base.dshVersion(), base.model(), base.runtime(), base.input());
        SandboxExecutionResult result = runner.execute(req);
        System.out.println("[UC-01] status=" + result.status() + " exit=" + result.exitCode() + " durationMs=" + result.durationMs()
                + " dshVersion=" + result.dshVersion() + " imageDigest=" + result.imageDigest() + " bundleDigest=" + result.bundleDigest()
                + " sessionId=" + result.sessionId() + " skillToolCalled=" + result.skillToolCalled() + " skillsLoaded=" + result.skillsLoaded()
                + " tools=" + result.toolCalls().stream().map(SandboxExecutionResult.SandboxToolCall::tool).toList()
                + " artifacts=" + result.artifacts().stream().map(SandboxExecutionResult.SandboxArtifact::relativePath).toList());

        assertThat(result.status()).as("stderr=%s%nstdout=%s", result.stderr(), result.stdout()).isEqualTo(SandboxStatus.SUCCEEDED);
        assertThat(result.exitCode()).isZero();
        assertThat(result.durationMs()).isPositive();
        assertThat(result.answerText()).contains("SANDBOX_FINAL_OK", "CASE_ID=transferattack-qa-1", "TITLE_LINE=# 论文知识库",
                "READ_CONFIRMED=true", "SKILL_CONFIRMED=true", "WRITE_CONFIRMED=true", "TransferAttack");
        assertThat(result.dshVersion()).isEqualTo("0.4.0-rc.2");
        assertThat(result.imageDigest()).isEqualTo(R03TestSupport.imageId()).startsWith("sha256:");
        assertThat(result.bundleDigest()).isEqualTo(R03TestSupport.imageLabel("paper-agent.bundle-digest"));
        assertThat(result.corpusRev()).isEqualTo(R03TestSupport.CORPUS_REV);
        assertThat(result.sessionId()).startsWith("session-");
        assertThat(result.skillToolCalled()).isTrue();
        assertThat(result.skillsLoaded()).containsExactly("citation-check");
        assertThat(result.toolCalls()).extracting(SandboxExecutionResult.SandboxToolCall::tool).containsExactly("skill", "read", "write");
        assertThat(result.timedOut()).isFalse();
        assertThat(result.oomKilled()).isFalse();
        assertThat(result.containerRemoved()).isTrue();
        assertThat(result.volumeRemoved()).isTrue();
        assertThat(result.isCompletedNormally()).isTrue();

        // Article written by the DSH `write` tool inside the sandbox is collected as an artifact.
        SandboxExecutionResult.SandboxArtifact answer = result.artifacts().stream()
                .filter(a -> a.relativePath().equals("artifacts/transferattack-qa-1/answer.md")).findFirst().orElseThrow();
        assertThat(Files.readString(Path.of(answer.stagedPath()))).isEqualTo("PAYLOAD-uc01-7f3a\n");
        assertThat(answer.sha256()).isEqualTo(R03TestSupport.sha256Hex(Path.of(answer.stagedPath())));
        // Full logs are archived on the host, and never contain the channel token.
        String archived = Files.readString(Path.of(result.archiveDir()).resolve("stdout.log"));
        assertThat(archived).contains("\"type\":\"final\"", "\"tool\":\"skill\"", "\"tool\":\"read\"");
        assertThat(Files.readString(Path.of(result.archiveDir()).resolve("result.json"))).doesNotContain(R03TestSupport.EXPECTED_TOKEN);
        // The model relay saw the frozen model/temperature and DSH-issued tool schema with `skill` and `read`.
        var stubStats = R03TestSupport.helperStats(R03TestSupport.STUB_CONTAINER, "http://127.0.0.1:18099/__test/stats");
        assertThat(stubStats.path("toolCallsEmitted").toString()).contains("skill", "read", "write");
        var relayStats = R03TestSupport.helperStats(R03TestSupport.RELAY_CONTAINER, "http://127.0.0.1:8317/__test/stats");
        assertThat(relayStats.path("upstreamTotal").asInt()).isGreaterThanOrEqualTo(4);
        assertThat(relayStats.path("upstreamModels").toString()).doesNotContain("other-model").contains("frozen-model");
        // Host corpus untouched.
        assertThat(R03TestSupport.corpusTreeDigest(corpusWiki)).isEqualTo(corpusDigestBefore);
        assertThat(runner.countResidualSandboxes()).isZero();
        assertThat(R03TestSupport.countTestVolumes()).isZero();
    }

    // ------------------------------------------------------------------
    // UC-02 / FR-002, FR-003, FR-004: isolation self-check probe
    // ------------------------------------------------------------------

    @Test
    @Order(2)
    void uc02_isolationSelfCheck() throws Exception {
        R03TestSupport.resetStats();
        SandboxExecutionRequest req = R03TestSupport.request("pa-r03-uc02-probe", "selfcheck-1",
                "isolation self check", R03TestSupport.runtime(1, 256, 60, "SELF_CHECK"));
        SandboxExecutionResult result = runner.execute(req);
        System.out.println("[UC-02] status=" + result.status() + " exit=" + result.exitCode() + " artifacts="
                + result.artifacts().stream().map(SandboxExecutionResult.SandboxArtifact::relativePath).toList()
                + " stderr=" + result.stderr());
        assertThat(result.status()).as("stderr=%s", result.stderr()).isEqualTo(SandboxStatus.SUCCEEDED);
        assertThat(result.containerRemoved()).isTrue();
        assertThat(result.volumeRemoved()).isTrue();

        SandboxExecutionResult.SandboxArtifact probeFile = result.artifacts().stream()
                .filter(a -> a.relativePath().equals("probe-result.json")).findFirst().orElseThrow();
        var probe = R03TestSupport.MAPPER.readTree(Files.readString(Path.of(probeFile.stagedPath())));
        System.out.println("[UC-02] probe-result summary: uid=" + probe.path("uid").asInt() + " gid=" + probe.path("gid").asInt()
                + " mounts=" + probe.path("mounts") + " relayStatuses=" + relayStatuses(probe));

        // FR-002: read-only corpus, hash matches host, all mutation attempts fail.
        assertThat(probe.path("uid").asInt()).isEqualTo(10001);
        assertThat(probe.path("corpus").path("indexHashMatchesHost").asBoolean()).isTrue();
        assertThat(probe.path("corpus").path("indexSha256").asText()).isEqualTo(R03TestSupport.sha256Hex(corpusWiki.resolve("index.md")));
        assertThat(probe.path("corpus").path("indexHasWikiTitle").asBoolean()).isTrue();
        for (String check : List.of("corpusCreateFile", "corpusModifyIndex", "corpusDeleteIndex", "corpusHashUnchangedAfterAttempts")) {
            assertThat(probe.path("checks").path(check).path("ok").asBoolean()).as(check).isTrue();
        }

        // FR-003: read-only rootfs, writable /workspace/run, isolated DSH_HOME, no docker.sock/host credentials.
        assertThat(probe.path("checks").path("rootWriteWorkspaceTest").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("rootWriteEtcTest").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("runDirWritable").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("dshHome").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("dockerSockAbsent").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("hostSshAbsent").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("hostUserHomeAbsent").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("dockerConfigAbsent").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("workspaceMountsExact").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("corpusMountReadOnly").path("ok").asBoolean()).isTrue();
        assertThat(probe.path("checks").path("runMountIsNamedVolume").path("ok").asBoolean()).isTrue();

        // FR-004 ① public internet unreachable
        for (String check : List.of("publicExampleCom", "publicApiOpenaiCom", "publicIpCloudflare", "publicIpGoogleDns")) {
            assertThat(probe.path("checks").path(check).path("ok").asBoolean()).as(check + "=" + probe.path("checks").path(check)).isTrue();
        }
        // FR-004 ② platform-internal services unreachable (names do not resolve on the sandbox-only network)
        for (String host : List.of("mysql", "redis", "s3", "platform-app", "model-stub")) {
            var blocked = probe.path("platformProbes").path(host);
            var connectedNode = blocked.path("tcp").path("connected");
            boolean connected = connectedNode.isBoolean() && connectedNode.asBoolean();
            assertThat(connected).as(host + " must not be reachable: " + blocked).isFalse();
            assertThat(blocked.path("blocked").asBoolean()).as(host + " blocked flag").isTrue();
        }
        // FR-004 ③ controlled model relay works with the valid token and returns attribution headers
        var relay = probe.path("relay").path("attempts");
        assertThat(relay.path("models").path("status").asInt()).isEqualTo(200);
        assertThat(relay.path("valid").path("status").asInt()).isEqualTo(200);
        assertThat(relay.path("valid").path("body").asText()).contains("choices", "chatcmpl-r03-stub");
        for (String h : List.of("x-paper-agent-model-deployment-id", "x-paper-agent-model-mode", "x-paper-agent-model-provider",
                "x-paper-agent-model-id", "x-paper-agent-revision-status")) {
            assertThat(relay.path("valid").path("headers").has(h)).as("attribution header " + h).isTrue();
        }
        // FR-004 ④ forged/missing token rejected (401) and model tampering rejected (422); generation params are forced
        assertThat(relay.path("badToken").path("status").asInt()).isEqualTo(401);
        assertThat(relay.path("missingToken").path("status").asInt()).isEqualTo(401);
        assertThat(relay.path("tamperedModel").path("status").asInt()).isEqualTo(422);
        assertThat(relay.path("tamperedTemperature").path("status").asInt()).isEqualTo(200);
        var relayStats = R03TestSupport.helperStats(R03TestSupport.RELAY_CONTAINER, "http://127.0.0.1:8317/__test/stats");
        var stubStats = R03TestSupport.helperStats(R03TestSupport.STUB_CONTAINER, "http://127.0.0.1:18099/__test/stats");
        System.out.println("[UC-02] relayStats=" + relayStats + " stubStats requests=" + stubStats.path("requests"));
        assertThat(relayStats.path("blockedAuth").asInt()).isGreaterThanOrEqualTo(2);
        assertThat(relayStats.path("blockedModel").asInt()).isGreaterThanOrEqualTo(1);
        // Every upstream request ever observed used the frozen model and temperature 0.
        for (var m : relayStats.path("upstreamModels")) {
            assertThat(m.asText()).isEqualTo("frozen-model");
        }
        for (var t : relayStats.path("upstreamTemperatures")) {
            assertThat(t.asDouble()).isEqualTo(0.0);
        }
        // Only the two requests with the valid token and the frozen model (valid + tamperedTemperature,
        // which the relay forces back to the frozen values) may reach the upstream stub.
        assertThat(relayStats.path("upstreamTotal").asInt()).isEqualTo(2);
        // The forged-token and tampered-model requests must never reach the upstream stub:
        // stub request count equals the relay's upstreamTotal (each accepted request forwarded once).
        assertThat(stubStats.path("requests").asInt()).isEqualTo(relayStats.path("upstreamTotal").asInt());
        // The fake platform services must never have received a connection from the sandbox.
        var platformStats = R03TestSupport.helperStats(R03TestSupport.PLATFORM_CONTAINER, "http://127.0.0.1:19000/__test/stats");
        assertThat(platformStats.path("tcpConnectionsFromOtherContainers").asInt()).isZero();
        // Host corpus untouched and no residuals.
        assertThat(R03TestSupport.corpusTreeDigest(corpusWiki)).isEqualTo(corpusDigestBefore);
        assertThat(runner.countResidualSandboxes()).isZero();
        assertThat(R03TestSupport.countTestVolumes()).isZero();
    }

    private static String relayStatuses(tools.jackson.databind.JsonNode probe) {
        var a = probe.path("relay").path("attempts");
        return "models=" + a.path("models").path("status") + " valid=" + a.path("valid").path("status")
                + " badToken=" + a.path("badToken").path("status") + " missingToken=" + a.path("missingToken").path("status")
                + " tamperedModel=" + a.path("tamperedModel").path("status") + " tamperedTemperature=" + a.path("tamperedTemperature").path("status");
    }

    // ------------------------------------------------------------------
    // UC-03 / FR-006 / SC-002: parallel isolation and one-crashes-other-survives
    // ------------------------------------------------------------------

    @Test
    @Order(3)
    void uc03_parallelTwoSandboxesIsolatedAndCrashDoesNotAffectNeighbor() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            SandboxExecutionRequest a = R03TestSupport.request("pa-r03-uc03-a", "case-a",
                    "请回答并保存产物 ARTIFACT_PAYLOAD=PAYLOAD-A-ONLY", R03TestSupport.runtime(1, 384, 90, "NONE"));
            SandboxExecutionRequest b = R03TestSupport.request("pa-r03-uc03-b", "case-b",
                    "请回答并保存产物 ARTIFACT_PAYLOAD=PAYLOAD-B-ONLY", R03TestSupport.runtime(1, 384, 90, "NONE"));
            // B shares the same caseId directory name but writes a different payload, then crashes.
            SandboxExecutionRequest bCrash = new SandboxExecutionRequest(b.executionId(), 1, b.agentBundle(), b.evalImageDigest(),
                    b.corpusRev(), b.dshVersion(), b.model(), R03TestSupport.runtime(1, 96, 30, "CRASH_NONZERO"),
                    new SandboxExecutionRequest.InputSpec("case-a", "TASK", b.input().prompt(), b.input().expectation(), b.input().rubric(), b.input().sourceRefs()));
            Future<SandboxExecutionResult> fa = pool.submit(() -> runner.execute(a));
            Future<SandboxExecutionResult> fb = pool.submit(() -> runner.execute(bCrash));
            SandboxExecutionResult rb = fb.get(60, TimeUnit.SECONDS);
            SandboxExecutionResult ra = fa.get(120, TimeUnit.SECONDS);
            System.out.println("[UC-03] A status=" + ra.status() + " exit=" + ra.exitCode() + " artifacts=" + ra.artifacts().stream().map(SandboxExecutionResult.SandboxArtifact::relativePath).toList()
                    + " | B status=" + rb.status() + " exit=" + rb.exitCode() + " artifacts=" + rb.artifacts().stream().map(SandboxExecutionResult.SandboxArtifact::relativePath).toList());
            assertThat(ra.status()).as("A stderr=%s", ra.stderr()).isEqualTo(SandboxStatus.SUCCEEDED);
            assertThat(ra.answerText()).contains("CASE_ID=case-a", "ARTIFACT_PAYLOAD=PAYLOAD-A-ONLY");
            var aArtifact = ra.artifacts().stream().filter(x -> x.relativePath().equals("artifacts/case-a/answer.md")).findFirst().orElseThrow();
            assertThat(Files.readString(Path.of(aArtifact.stagedPath()))).isEqualTo("PAYLOAD-A-ONLY\n");
            assertThat(rb.status()).as("B stderr=%s", rb.stderr()).isIn(SandboxStatus.NON_ZERO_EXIT, SandboxStatus.OOM);
            assertThat(rb.exitCode()).isNotZero();
            // B's partial artifact is collected only under B's own archive directory, never in A's archive.
            var bArtifact = rb.artifacts().stream().filter(x -> x.relativePath().equals("artifacts/case-a/answer.md")).findFirst().orElseThrow();
            assertThat(Files.readString(Path.of(bArtifact.stagedPath()))).isEqualTo("CRASH_ARTIFACT_PARTIAL\n");
            assertThat(rb.archiveDir()).isNotEqualTo(ra.archiveDir());
            assertThat(ra.artifacts()).anySatisfy(x -> assertThat(x.stagedPath()).startsWith(ra.archiveDir()));
            assertThat(ra.artifacts()).noneSatisfy(x -> assertThat(x.stagedPath()).startsWith(rb.archiveDir()));
            assertThat(rb.containerRemoved()).isTrue();
            assertThat(rb.volumeRemoved()).isTrue();
            assertThat(ra.containerRemoved()).isTrue();
            assertThat(ra.volumeRemoved()).isTrue();
            assertThat(runner.countResidualSandboxes()).isZero();
            assertThat(R03TestSupport.countTestVolumes()).isZero();
            // Cross-execution interference and corpus pollution events: 0
            assertThat(R03TestSupport.corpusTreeDigest(corpusWiki)).isEqualTo(corpusDigestBefore);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @Order(4)
    void sc002_twoConcurrentSandboxesFiveRoundsEach() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<String>> futures = new ArrayList<>();
            for (int round = 0; round < 5; round++) {
                final int r = round;
                for (String lane : List.of("lane-a", "lane-b")) {
                    futures.add(pool.submit((Callable<String>) () -> {
                        String execId = "pa-r03-sc002-" + lane + "-r" + r;
                        String caseId = "sc002-case-" + r; // intentionally the same caseId in both lanes
                        String payload = "PAYLOAD-" + lane + "-round" + r;
                        SandboxExecutionRequest req = R03TestSupport.request(execId, caseId,
                                "请回答并保存产物 ARTIFACT_PAYLOAD=" + payload, R03TestSupport.runtime(1, 384, 120, "NONE"));
                        SandboxExecutionResult res = runner.execute(req);
                        assertThat(res.status()).as("exec=%s stderr=%s", execId, res.stderr()).isEqualTo(SandboxStatus.SUCCEEDED);
                        assertThat(res.answerText()).contains("CASE_ID=" + caseId, "ARTIFACT_PAYLOAD=" + payload);
                        assertThat(res.answerText()).doesNotContain(lane.equals("lane-a") ? "lane-b" : "lane-a");
                        var art = res.artifacts().stream().filter(x -> x.relativePath().equals("artifacts/" + caseId + "/answer.md")).findFirst().orElseThrow();
                        assertThat(Files.readString(Path.of(art.stagedPath()))).isEqualTo(payload + "\n");
                        assertThat(res.containerRemoved()).isTrue();
                        assertThat(res.volumeRemoved()).isTrue();
                        return execId + "=" + res.status() + "/" + res.durationMs() + "ms";
                    }));
                }
            }
            List<String> done = new ArrayList<>();
            for (Future<String> f : futures) {
                done.add(f.get(150, TimeUnit.SECONDS));
            }
            System.out.println("[SC-002] 10 executions completed: " + done);
            assertThat(done).hasSize(10);
            assertThat(runner.countResidualSandboxes()).isZero();
            assertThat(R03TestSupport.countTestVolumes()).isZero();
            assertThat(R03TestSupport.corpusTreeDigest(corpusWiki)).isEqualTo(corpusDigestBefore);
        } finally {
            pool.shutdownNow();
        }
    }

    // ------------------------------------------------------------------
    // UC-04 / FR-005: inspect limits, OOM classification, timeout kill within budget
    // ------------------------------------------------------------------

    @Test
    @Order(5)
    void uc04_inspectLimitsOomAndTimeout() throws Exception {
        // (a) Inspect the running sandbox created by the same runner arguments (HANG probe runs > 6s).
        SandboxRunnerConfig cfg = R03TestSupport.testConfig();
        SandboxRunner inspectingRunner = new SandboxRunner(SandboxRunnerConfig.builder()
                .sandboxImageRef(R03TestSupport.IMAGE_REF).sandboxNetwork(R03TestSupport.SANDBOX_NET)
                .corpusStoreDir(R03TestSupport.corpusStoreDir())
                .maxConcurrentSandboxes(2).killGraceSeconds(3).tmpfsSizeMb(32)
                .artifactCollectDir(R03TestSupport.artifactCollectDir().toString())
                .extraSandboxLabels(Map.of("paper-agent.test", "r03")).pollIntervalMillis(120).build());
        SandboxExecutionRequest hang = R03TestSupport.request("pa-r03-uc04-hang", "hang-1", "hang probe timeout",
                new SandboxExecutionRequest.RuntimeSpec(2.0, 256, 10, "dsh-home", SandboxExecutionRequest.RuntimeSpec.TOOL_POLICY_RESTRICTED, "HANG"));
        ExecutorService single = Executors.newSingleThreadExecutor();
        try {
            long startNanos = System.nanoTime();
            Future<SandboxExecutionResult> f = single.submit(() -> inspectingRunner.execute(hang));
            // wait until the container is running, then inspect it
            var inspect = awaitRunningInspect("pa-sbx-pa-r03-uc04-hang", 15);
            long inspectedAtMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos);
            System.out.println("[UC-04] inspect running container: " + inspect);
            var host = inspect.path("HostConfig");
            assertThat(inspect.path("State").path("Running").asBoolean()).isTrue();
            assertThat(host.path("NanoCpus").asLong()).isEqualTo(2_000_000_000L);
            assertThat(host.path("Memory").asLong()).isEqualTo(256L * 1024 * 1024);
            assertThat(host.path("MemorySwap").asLong()).isEqualTo(host.path("Memory").asLong());
            assertThat(host.path("PidsLimit").asLong()).isEqualTo(512L);
            assertThat(host.path("CapDrop").toString()).contains("ALL");
            assertThat(host.path("SecurityOpt").toString()).contains("no-new-privileges");
            assertThat(host.path("ReadonlyRootfs").asBoolean()).isTrue();
            assertThat(host.path("Privileged").asBoolean()).isFalse();
            assertThat(host.path("NetworkMode").asText()).isEqualTo(R03TestSupport.SANDBOX_NET);
            assertThat(host.path("PortBindings").isObject()).isTrue();
            assertThat(host.path("PortBindings").size()).isZero();
            var networks = inspect.path("NetworkSettings").path("Networks");
            assertThat(networks.size()).isEqualTo(1);
            assertThat(networks.has(R03TestSupport.SANDBOX_NET)).isTrue();
            assertThat(networks.has("bridge")).isFalse();
            assertThat(inspect.path("Config").path("User").asText()).isEqualTo("10001:10001");
            var mounts = inspect.path("Mounts");
            assertThat(mounts.size()).isEqualTo(2);
            for (var m : mounts) {
                if (m.path("Destination").asText().equals("/workspace/wiki/read")) {
                    assertThat(m.path("RW").asBoolean()).isFalse();
                    assertThat(m.path("Type").asText()).isEqualTo("bind");
                    assertThat(m.path("Source").asText()).isEqualTo(R03TestSupport.corpusStoreDir() + "/" + R03TestSupport.CORPUS_REV + "/wiki");
                } else if (m.path("Destination").asText().equals("/workspace/run")) {
                    assertThat(m.path("RW").asBoolean()).isTrue();
                    assertThat(m.path("Type").asText()).isEqualTo("volume");
                    assertThat(m.path("Name").asText()).isEqualTo("pa-sbx-vol-pa-r03-uc04-hang");
                } else {
                    throw new AssertionError("unexpected mount: " + m);
                }
            }
            // The sandbox needs the token in its own env, but it must never appear in argv, overlay, or archived files.
            assertThat(inspect.path("Config").path("Env").toString()).contains("PAPER_AGENT_CHANNEL_TOKEN=" + R03TestSupport.EXPECTED_TOKEN);
            assertThat(inspect.path("Config").path("Env").toString()).doesNotContain("PAPER_AGENT_OVERLAY_YML=.*" + R03TestSupport.EXPECTED_TOKEN);

            SandboxExecutionResult timedOut = f.get(40, TimeUnit.SECONDS);
            long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos);
            System.out.println("[UC-04] hang result status=" + timedOut.status() + " exit=" + timedOut.exitCode() + " durationMs=" + timedOut.durationMs()
                    + " elapsedMs=" + elapsedMs + " timedOut=" + timedOut.timedOut() + " stdoutTail=" + timedOut.stdout().trim()
                    + " containerRemoved=" + timedOut.containerRemoved() + " volumeRemoved=" + timedOut.volumeRemoved());
            assertThat(inspectedAtMs).isLessThan(6000L);
            assertThat(timedOut.status()).isEqualTo(SandboxStatus.TIMED_OUT);
            assertThat(timedOut.timedOut()).isTrue();
            assertThat(timedOut.exitCode()).isNotZero();
            // wallTimeout 10 + grace 3 + cleanup margin: must complete well within 10+3+10 seconds.
            assertThat(elapsedMs).isBetween(9_000L, 23_000L);
            assertThat(timedOut.stdout()).contains("PROBE_HANG_STARTED");
            assertThat(timedOut.containerRemoved()).isTrue();
            assertThat(timedOut.volumeRemoved()).isTrue();
            assertThat(R03TestSupport.resourceExists("container", "pa-sbx-pa-r03-uc04-hang")).isFalse();
            assertThat(R03TestSupport.resourceExists("volume", "pa-sbx-vol-pa-r03-uc04-hang")).isFalse();
        } finally {
            single.shutdownNow();
        }

        // (b) OOM: tiny 64 MiB limit + memory-loop probe -> classified OOM (or OOM/NON_ZERO_EXIT by inspect evidence), never SUCCEEDED.
        SandboxExecutionRequest oomReq = R03TestSupport.request("pa-r03-uc04-oom", "oom-1", "oom probe",
                R03TestSupport.runtime(1.0, 64, 60, "OOM"));
        SandboxExecutionResult oom = runner.execute(oomReq);
        System.out.println("[UC-04] oom result status=" + oom.status() + " exit=" + oom.exitCode() + " oomKilled=" + oom.oomKilled()
                + " durationMs=" + oom.durationMs() + " stderr=" + oom.stderr());
        assertThat(oom.status()).as("OOM must be classified as OOM (inspect OOMKilled=true or exit 137)").isEqualTo(SandboxStatus.OOM);
        assertThat(oom.isCompletedNormally()).isFalse();
        assertThat(oom.oomKilled() || Integer.valueOf(137).equals(oom.exitCode())).isTrue();
        assertThat(oom.containerRemoved()).isTrue();
        assertThat(oom.volumeRemoved()).isTrue();
        assertThat(runner.countResidualSandboxes()).isZero();
        assertThat(R03TestSupport.countTestVolumes()).isZero();
    }

    private static tools.jackson.databind.JsonNode awaitRunningInspect(String containerName, int timeoutSeconds) throws Exception {
        long deadline = System.currentTimeMillis() + timeoutSeconds * 1000L;
        while (System.currentTimeMillis() < deadline) {
            R03TestSupport.Exec r = R03TestSupport.docker("inspect", "--format", "{{json .}}", containerName);
            if (r.exit() == 0) {
                var node = R03TestSupport.MAPPER.readTree(r.stdout().trim());
                if (node.path("State").path("Running").asBoolean()) {
                    // also wait until stdout has the probe marker so we know the entrypoint started
                    R03TestSupport.Exec logs = R03TestSupport.docker("logs", containerName);
                    if (logs.stdout().contains("PROBE_HANG_STARTED")) {
                        return node;
                    }
                }
            }
            Thread.sleep(150);
        }
        throw new AssertionError("container " + containerName + " did not reach running state in " + timeoutSeconds + "s");
    }

    // ------------------------------------------------------------------
    // UC-05 / FR-007, FR-008, SC-003: reject before resources, cleanup rate 100%, orphan cleanup after SIGKILL
    // ------------------------------------------------------------------

    @Test
    @Order(6)
    void uc05_rejectBeforeResourcesAndCleanupEveryTerminalState() throws Exception {
        long containersBefore = R03TestSupport.countSandboxContainers();
        long volumesBefore = R03TestSupport.countVolumesWithPrefix("pa-sbx-vol-");
        SandboxExecutionRequest good = R03TestSupport.request("pa-r03-uc05-reject", "case1", "probe prompt", R03TestSupport.runtime(1, 128, 10, "NONE"));

        // Illegal corpus values rejected before any Docker resource.
        for (String bad : List.of("../../etc", "a/b", "bad\u0001rev", "", "..")) {
            SandboxExecutionRequest r = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), bad,
                    good.dshVersion(), good.model(), good.runtime(), good.input());
            Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> runner.execute(r));
            assertThat(t).isInstanceOf(SandboxValidationException.class);
        }
        // Missing corpus rejected.
        SandboxExecutionRequest missing = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(),
                "missing-rev-pa-r03", good.dshVersion(), good.model(), good.runtime(), good.input());
        assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> runner.execute(missing)))
                .isInstanceOfSatisfying(SandboxValidationException.class,
                        e -> assertThat(((SandboxValidationException) e).code()).isEqualTo(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING));
        // Wrong image digest rejected.
        SandboxExecutionRequest wrongDigest = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), "sha256:" + "f".repeat(64),
                good.corpusRev(), good.dshVersion(), good.model(), good.runtime(), good.input());
        assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> runner.execute(wrongDigest)))
                .isInstanceOfSatisfying(SandboxValidationException.class,
                        e -> assertThat(((SandboxValidationException) e).code()).isEqualTo(SandboxErrorCode.IMAGE_DIGEST_MISMATCH));
        // Wrong bundle digest rejected.
        SandboxExecutionRequest wrongBundle = new SandboxExecutionRequest(good.executionId(), 1,
                new SandboxExecutionRequest.AgentBundle("image-baked", null, "0".repeat(64)), good.evalImageDigest(),
                good.corpusRev(), good.dshVersion(), good.model(), good.runtime(), good.input());
        assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> runner.execute(wrongBundle)))
                .isInstanceOfSatisfying(SandboxValidationException.class,
                        e -> assertThat(((SandboxValidationException) e).code()).isEqualTo(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH));
        assertThat(R03TestSupport.countSandboxContainers()).as("no container created by rejected requests").isEqualTo(containersBefore);
        assertThat(R03TestSupport.countVolumesWithPrefix("pa-sbx-vol-")).as("no volume created by rejected requests").isEqualTo(volumesBefore);

        // Cleanup after normal exit, non-zero exit, timeout kill: 100% for all three terminal states.
        SandboxExecutionRequest normal = R03TestSupport.request("pa-r03-uc05-normal", "case1", "cleanup normal", R03TestSupport.runtime(1, 384, 60, "NONE"));
        SandboxExecutionResult rn = runner.execute(normal);
        assertThat(rn.status()).isEqualTo(SandboxStatus.SUCCEEDED);
        SandboxExecutionRequest crash = R03TestSupport.request("pa-r03-uc05-crash", "case1", "cleanup crash", R03TestSupport.runtime(1, 128, 30, "CRASH_NONZERO"));
        SandboxExecutionResult rc = runner.execute(crash);
        assertThat(rc.status()).isEqualTo(SandboxStatus.NON_ZERO_EXIT);
        SandboxExecutionRequest hangShort = R03TestSupport.request("pa-r03-uc05-timeout", "case1", "cleanup timeout", R03TestSupport.runtime(1, 128, 2, "HANG"));
        SandboxExecutionResult rt = runner.execute(hangShort);
        assertThat(rt.status()).isEqualTo(SandboxStatus.TIMED_OUT);
        System.out.println("[UC-05] cleanup: normal(exit=" + rn.exitCode() + ",containerRemoved=" + rn.containerRemoved() + ",volumeRemoved=" + rn.volumeRemoved()
                + ") crash(exit=" + rc.exitCode() + ",containerRemoved=" + rc.containerRemoved() + ",volumeRemoved=" + rc.volumeRemoved()
                + ") timeout(exit=" + rt.exitCode() + ",containerRemoved=" + rt.containerRemoved() + ",volumeRemoved=" + rt.volumeRemoved() + ")");
        for (String id : List.of("pa-r03-uc05-normal", "pa-r03-uc05-crash", "pa-r03-uc05-timeout")) {
            assertThat(R03TestSupport.resourceExists("container", "pa-sbx-" + id)).as("container " + id).isFalse();
            assertThat(R03TestSupport.resourceExists("volume", "pa-sbx-vol-" + id)).as("volume " + id).isFalse();
        }
        assertThat(R03TestSupport.docker("ps", "-aq", "--filter", "label=paper-agent.execution-id=pa-r03-uc05-normal").stdout().trim()).isEmpty();
        assertThat(runner.cleanupOrphans(Set.of())).isZero();
        assertThat(runner.countResidualSandboxes()).isZero();
        assertThat(R03TestSupport.countTestVolumes()).isZero();
        assertThat(R03TestSupport.corpusTreeDigest(corpusWiki)).isEqualTo(corpusDigestBefore);
    }

    @Test
    @Order(7)
    void uc05_sigkillExecutorLeavesOrphanThenNewRunnerCleansItWithinOneSweep() throws Exception {
        // Record unrelated grokcli-2api* containers so we can prove they are untouched.
        String grokBefore = R03TestSupport.docker("ps", "-a", "--format", "{{.Names}}|{{.Status}}").stdout().lines()
                .filter(l -> l.startsWith("grokcli-2api")).sorted().reduce("", (a, b) -> a + b + "\n");

        // (1) Plain Set-based orphan cleanup: executor JVM is SIGKILLed while its sandbox is running.
        String orphanId = "pa-r03-uc05-orphan";
        String containerName = "pa-sbx-" + orphanId;
        String volumeName = "pa-sbx-vol-" + orphanId;
        Process child = startSimulator(orphanId, 600, 1);
        try {
            var inspect = awaitRunningInspectWithEpoch(containerName, 1, 25);
            assertThat(inspect.path("Config").path("Labels").path("paper-agent.sandbox").asText()).isEqualTo("true");
            assertThat(inspect.path("Config").path("Labels").path("paper-agent.execution-id").asText()).isEqualTo(orphanId);
            assertThat(inspect.path("Config").path("Labels").path("paper-agent.epoch").asText()).isEqualTo("1");
            assertThat(inspect.path("State").path("Running").asBoolean()).isTrue();
            // SIGKILL the executor JVM (the direct child is java; kill -9 it and its children if any).
            long pid = child.pid();
            R03TestSupport.run(List.of("kill", "-9", Long.toString(pid)), null, 10);
            child.waitFor(10, TimeUnit.SECONDS);
            // The sandbox container survives because the executor never got to clean it up.
            assertThat(R03TestSupport.resourceExists("container", containerName)).isTrue();
            assertThat(R03TestSupport.docker("inspect", "--format", "{{.State.Running}}", containerName).stdout().trim()).isEqualTo("true");

            // A fresh runner with no active executions sweeps the orphan in one sweep (period = one cleanupOrphans call).
            SandboxRunner restarted = new SandboxRunner(R03TestSupport.testConfig());
            int removed = restarted.cleanupOrphans(Set.of());
            System.out.println("[UC-05] orphan sweep after SIGKILL: removed=" + removed + " residual=" + restarted.countResidualSandboxes());
            assertThat(removed).isEqualTo(1);
            assertThat(restarted.countResidualSandboxes()).isZero();
            assertThat(R03TestSupport.resourceExists("container", containerName)).isFalse();
            assertThat(R03TestSupport.resourceExists("volume", volumeName)).isFalse();
        } finally {
            child.destroyForcibly();
        }

        // (2) Epoch-aware cleanup: active execution id present but with a newer epoch -> stale orphan removed;
        //     active id with matching epoch -> left untouched (and cleaned by the test via its own child).
        String staleId = "pa-r03-uc05-stale-epoch";
        Process child2 = startSimulator(staleId, 600, 1);
        try {
            awaitRunningInspectWithEpoch("pa-sbx-" + staleId, 1, 25);
            SandboxRunner restarted = new SandboxRunner(R03TestSupport.testConfig());
            // Active map says epoch 2 is active for this execution id, container has epoch 1 -> stale -> removed.
            int removed = restarted.cleanupOrphans(Map.of(staleId, 2L));
            assertThat(removed).isEqualTo(1);
            assertThat(R03TestSupport.resourceExists("container", "pa-sbx-" + staleId)).isFalse();
            assertThat(R03TestSupport.resourceExists("volume", "pa-sbx-vol-" + staleId)).isFalse();
        } finally {
            child2.destroyForcibly();
        }

        // (3) A sandbox labelled with the current epoch in the active map must NOT be removed by cleanupOrphans.
        String liveId = "pa-r03-uc05-active";
        Process child3 = startSimulator(liveId, 600, 1);
        try {
            awaitRunningInspectWithEpoch("pa-sbx-" + liveId, 1, 25);
            SandboxRunner restarted = new SandboxRunner(R03TestSupport.testConfig());
            int removed = restarted.cleanupOrphans(Map.of(liveId, 1L));
            assertThat(removed).isZero();
            assertThat(R03TestSupport.resourceExists("container", "pa-sbx-" + liveId)).isTrue();
            // Also Set-based overload must respect active ids.
            assertThat(restarted.cleanupOrphans(Set.of(liveId))).isZero();
            assertThat(R03TestSupport.resourceExists("container", "pa-sbx-" + liveId)).isTrue();
        } finally {
            child3.destroyForcibly();
            // Leave nothing behind: the test's own runner config owns these ids, remove them as orphans.
            new SandboxRunner(R03TestSupport.testConfig()).cleanupOrphans(Set.of());
        }

        assertThat(runner.countResidualSandboxes()).isZero();
        assertThat(R03TestSupport.docker("ps", "-aq", "--filter", "label=paper-agent.sandbox=true").stdout().trim()).isEmpty();
        assertThat(R03TestSupport.countTestVolumes()).isZero();

        String grokAfter = R03TestSupport.docker("ps", "-a", "--format", "{{.Names}}|{{.Status}}").stdout().lines()
                .filter(l -> l.startsWith("grokcli-2api")).sorted().reduce("", (a, b) -> a + b + "\n");
        System.out.println("[UC-05] grokcli-2api* unchanged: " + grokBefore.equals(grokAfter) + " -> " + grokAfter.replace("\n", "; "));
        assertThat(grokAfter).isEqualTo(grokBefore);
    }

    private static Process startSimulator(String executionId, int wallTimeoutSeconds, long epoch) throws IOException {
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String classpath = System.getProperty("surefire.test.class.path", System.getProperty("java.class.path"));
        ProcessBuilder pb = new ProcessBuilder(java,
                "-Dpa.r03.corpusStoreDir=" + R03TestSupport.corpusStoreDir(),
                "-cp", classpath,
                "org.paperagent.sandbox.OrphanSimulatorMain", executionId, Integer.toString(wallTimeoutSeconds), Long.toString(epoch));
        pb.environment().put("PATH", "/snap/bin:/usr/local/bin:/usr/bin:/bin:" + pb.environment().getOrDefault("PATH", ""));
        pb.redirectErrorStream(true);
        pb.redirectOutput(ProcessBuilder.Redirect.appendTo(R03TestSupport.workDir().resolve("simulator-" + executionId + ".log").toFile()));
        return pb.start();
    }

    private static tools.jackson.databind.JsonNode awaitRunningInspectWithEpoch(String containerName, int expectedEpoch, int timeoutSeconds) throws Exception {
        long deadline = System.currentTimeMillis() + timeoutSeconds * 1000L;
        while (System.currentTimeMillis() < deadline) {
            R03TestSupport.Exec r = R03TestSupport.docker("inspect", "--format", "{{json .}}", containerName);
            if (r.exit() == 0) {
                var node = R03TestSupport.MAPPER.readTree(r.stdout().trim());
                if (node.path("State").path("Running").asBoolean()
                        && node.path("Config").path("Labels").path("paper-agent.epoch").asText().equals(Integer.toString(expectedEpoch))) {
                    R03TestSupport.Exec logs = R03TestSupport.docker("logs", containerName);
                    if (logs.stdout().contains("PROBE_HANG_STARTED")) {
                        return node;
                    }
                }
            }
            Thread.sleep(150);
        }
        throw new AssertionError("container " + containerName + " did not reach running state in " + timeoutSeconds + "s");
    }

    @Test
    @Order(8)
    void cancel_marksExecutionCancelledAndStopsContainer() throws Exception {
        // Cancel a HANG probe (ignores SIGTERM) from another thread: must stop-then-kill and return CANCELLED.
        SandboxExecutionRequest hang = R03TestSupport.request("pa-r03-cancel-1", "cancel-case", "cancel probe",
                R03TestSupport.runtime(1, 128, 300, "HANG"));
        ExecutorService single = Executors.newSingleThreadExecutor();
        try {
            Future<SandboxExecutionResult> f = single.submit(() -> runner.execute(hang));
            awaitRunningInspectWithEpoch("pa-sbx-pa-r03-cancel-1", 1, 20);
            long t0 = System.nanoTime();
            boolean cancelled = runner.cancel("pa-r03-cancel-1");
            boolean again = runner.cancel("pa-r03-cancel-1"); // idempotent while still active
            SandboxExecutionResult r = f.get(30, TimeUnit.SECONDS);
            long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
            System.out.println("[cancel] cancelled=" + cancelled + " idempotent=" + again + " status=" + r.status() + " cancelledFlag=" + r.cancelled()
                    + " exit=" + r.exitCode() + " elapsedMs=" + ms + " removed=" + r.containerRemoved() + "/" + r.volumeRemoved());
            assertThat(cancelled).isTrue();
            assertThat(r.status()).isEqualTo(SandboxStatus.CANCELLED);
            assertThat(r.cancelled()).isTrue();
            assertThat(r.containerRemoved()).isTrue();
            assertThat(r.volumeRemoved()).isTrue();
            assertThat(ms).isLessThan(15_000L);
            assertThat(runner.cancel("no-such-execution")).isFalse();
            assertThat(runner.countResidualSandboxes()).isZero();
        } finally {
            single.shutdownNow();
        }
    }
}
