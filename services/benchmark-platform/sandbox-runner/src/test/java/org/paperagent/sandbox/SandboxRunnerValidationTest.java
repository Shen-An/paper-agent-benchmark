package org.paperagent.sandbox;

import org.junit.jupiter.api.Test;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Pure unit tests (no Docker): request validation, digest format and the canonical bundle digest. */
class SandboxRunnerValidationTest {

    private final SandboxRunner runner = new SandboxRunner(R03TestSupport.testConfig());

    @Test
    void rejectsIllegalExecutionId() {
        for (String bad : new String[]{null, "", "a/b", "../x", "a b", "x".repeat(129), "a\u0001b", "."}) {
            SandboxExecutionRequest r = new SandboxExecutionRequest(bad, 1, new SandboxExecutionRequest.AgentBundle("s", null, "d"),
                    "sha256:" + "0".repeat(64), R03TestSupport.CORPUS_REV, R03TestSupport.DSH_VERSION,
                    new SandboxExecutionRequest.ModelSpec("md", "http://model-relay:8317/v1", "tok", "p", "m"),
                    R03TestSupport.runtime(1, 128, 10, "NONE"),
                    new SandboxExecutionRequest.InputSpec("case1", "QA", "prompt", null, null, null));
            assertThatThrownBy(() -> runner.execute(r)).isInstanceOf(SandboxValidationException.class);
        }
    }

    @Test
    void rejectsIllegalCorpusRevBeforeAnyDockerCall() {
        for (String bad : new String[]{"", "..", "../x", "../../etc", "a//b", "a\u0001b", "x".repeat(129), "abc..def"}) {
            SandboxExecutionRequest good = R03TestSupport.request("pa-r03-u-valid", "case1", "probe prompt", R03TestSupport.runtime(1, 128, 10, "NONE"));
            SandboxExecutionRequest r = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), bad,
                    good.dshVersion(), good.model(), good.runtime(), good.input());
            assertThatThrownBy(() -> runner.execute(r))
                    .isInstanceOfSatisfying(SandboxValidationException.class,
                            e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_CORPUS_REV));
        }
    }

    @Test
    void rejectsMissingCorpusSnapshot() {
        SandboxExecutionRequest good = R03TestSupport.request("pa-r03-u-valid", "case1", "probe prompt", R03TestSupport.runtime(1, 128, 10, "NONE"));
        SandboxExecutionRequest r = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(),
                "no-such-corpus-rev-xyz", good.dshVersion(), good.model(), good.runtime(), good.input());
        assertThatThrownBy(() -> runner.execute(r))
                .isInstanceOfSatisfying(SandboxValidationException.class,
                        e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING));
    }

    @Test
    void rejectsInvalidRuntimeAndVersions() {
        SandboxExecutionRequest good = R03TestSupport.request("pa-r03-u-valid", "case1", "probe prompt", R03TestSupport.runtime(1, 128, 10, "NONE"));
        // DSH version mismatch
        SandboxExecutionRequest badDsh = new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), good.corpusRev(),
                "0.2.1", good.model(), good.runtime(), good.input());
        assertThatThrownBy(() -> runner.execute(badDsh)).isInstanceOfSatisfying(SandboxValidationException.class,
                e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.UNSUPPORTED_DSH_VERSION));
        // cpus over hard limit
        assertThatThrownBy(() -> runner.execute(new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), good.corpusRev(),
                good.dshVersion(), good.model(), R03TestSupport.runtime(4.5, 128, 10, "NONE"), good.input())))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_RUNTIME));
        // memory over hard limit
        assertThatThrownBy(() -> runner.execute(new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), good.corpusRev(),
                good.dshVersion(), good.model(), R03TestSupport.runtime(1, 8193, 10, "NONE"), good.input())))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_RUNTIME));
        // tool policy not restricted
        assertThatThrownBy(() -> runner.execute(new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), good.corpusRev(),
                good.dshVersion(), good.model(), new SandboxExecutionRequest.RuntimeSpec(1, 128, 10, "dsh-home", "unrestricted", "NONE"), good.input())))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_TOOL_POLICY));
        // unsafe dshHomeSubdir
        assertThatThrownBy(() -> runner.execute(new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), good.evalImageDigest(), good.corpusRev(),
                good.dshVersion(), good.model(), new SandboxExecutionRequest.RuntimeSpec(1, 128, 10, "../escape", "restricted-tools-v1", "NONE"), good.input())))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_DSH_HOME_SUBDIR));
        // digest format
        assertThatThrownBy(() -> runner.execute(new SandboxExecutionRequest(good.executionId(), 1, good.agentBundle(), "sha256:zz", good.corpusRev(),
                good.dshVersion(), good.model(), good.runtime(), good.input())))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_IMAGE_DIGEST));
        // missing token
        assertThatThrownBy(() -> runner.execute(R03TestSupport.withModel(good, "frozen-model", "bad\ntoken")))
                .isInstanceOfSatisfying(SandboxValidationException.class, e -> assertThat(e.code()).isEqualTo(SandboxErrorCode.INVALID_MODEL_SPEC));
    }

    @Test
    void overlayContainsLockedPluginsAndNoToken() {
        SandboxExecutionRequest good = R03TestSupport.withModel(
                R03TestSupport.request("pa-r03-u-valid", "case1", "probe prompt", R03TestSupport.runtime(1, 128, 10, "NONE")),
                "frozen-model", "super-secret-token-value");
        String overlay = SandboxRunner.buildOverlay(good.model());
        assertThat(overlay).contains("apiKeyEnv: PAPER_AGENT_CHANNEL_TOKEN", "api: openai-completions", "maxTokensField: max_tokens",
                "maxRetries: 0", "defaultMaxTokens: 4096", "reasoningEfforts: false", "providerName: paper-agent-bundle", "includeDefaultRoots: false",
                "/opt/paper-agent-bundle/plugins/paper-instructions/skills", "/opt/paper-agent-bundle/plugins/paper-instructions/index.js",
                "id: tool-bash", "id: tool-plugin-manager", "id: subagent-spawn-in-process", "id: web-deepseek-api",
                "id: agent-team", "id: tool-agent-team");
        assertThat(overlay).doesNotContain("reasoning: false");
        assertThat(overlay).doesNotContain("super-secret-token-value");
    }

    @Test
    void bundleDigestIsDeterministicAndMatchesPythonContract() {
        Path bundle = Path.of(R03TestSupport.repoRoot().toString(), "services/benchmark-platform/sandbox-runner/target/docker-build-context/bundle");
        if (!java.nio.file.Files.isDirectory(bundle)) {
            // Dry computation on a tiny synthetic dir also validates the algorithm shape.
            try {
                Path dir = java.nio.file.Files.createTempDirectory("pa-r03-bundle-unit");
                java.nio.file.Files.writeString(dir.resolve("a.txt"), "hello\n");
                java.nio.file.Files.createDirectories(dir.resolve("sub"));
                java.nio.file.Files.writeString(dir.resolve("sub/b.txt"), "world");
                String d1 = SandboxRunner.computeBundleDigest(dir);
                String d2 = SandboxRunner.computeBundleDigest(dir);
                assertThat(d1).matches("[0-9a-f]{64}").isEqualTo(d2);
                // must differ when content changes
                java.nio.file.Files.writeString(dir.resolve("sub/b.txt"), "world!");
                assertThat(SandboxRunner.computeBundleDigest(dir)).isNotEqualTo(d1);
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
            return;
        }
        String dockerDigest = R03TestSupport.imageLabel("paper-agent.bundle-digest");
        assertThat(SandboxRunner.computeBundleDigest(bundle)).isEqualTo(dockerDigest);
    }
}
