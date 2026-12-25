package org.paperagent.sandbox;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Pure JVM tests for R05 candidate bundle support (no Docker calls): canonical digest reuse,
 * AgentBundle compatibility, candidate validation/mount arguments, config and attribution helpers.
 */
class SandboxRunnerCandidateBundleTest {

    private static final String IMAGE_LABEL = "f".repeat(64);
    private static final String PAPER_BEHAVIOR = "plugins/paper-instructions/prompts/paper-behavior.md";
    private static final String INDEX_JS = "plugins/paper-instructions/index.js";

    @TempDir
    Path tmp;

    private static void write(Path dir, String rel, String content) throws IOException {
        Path file = dir.resolve(rel);
        Files.createDirectories(file.getParent());
        Files.writeString(file, content, StandardCharsets.UTF_8);
    }

    private static String sha256(String text) {
        return BundleDigests.sha256Hex(text.getBytes(StandardCharsets.UTF_8));
    }

    private static void assertValidation(Runnable action, SandboxErrorCode code) {
        assertThatThrownBy(action::run)
                .isInstanceOfSatisfying(SandboxValidationException.class,
                        e -> assertThat(e.code()).isEqualTo(code));
    }

    // ------------------------------------------------------------------
    // 1. Canonical digest: in-memory == filesystem == Python reference
    // ------------------------------------------------------------------

    @Test
    void bundleDigestForFilesMatchesPathDigestAndPythonReference() throws Exception {
        Path dir = tmp.resolve("bundle");
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("bundle.yaml", "name: demo\n".getBytes(StandardCharsets.UTF_8));
        files.put(PAPER_BEHAVIOR, "# behavior\n".getBytes(StandardCharsets.UTF_8));
        files.put(INDEX_JS, "export default {};\n".getBytes(StandardCharsets.UTF_8));
        files.put("z-last.txt", "z".getBytes(StandardCharsets.UTF_8));
        files.put("Z-upper.txt", "upper".getBytes(StandardCharsets.UTF_8));
        files.put("中文/说明.txt", "utf8".getBytes(StandardCharsets.UTF_8));
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            Path file = dir.resolve(e.getKey());
            Files.createDirectories(file.getParent());
            Files.write(file, e.getValue());
        }

        String pathDigest = BundleDigests.computeBundleDigest(dir);
        String forFilesDigest = BundleDigests.computeBundleDigestForFiles(files);
        assertThat(pathDigest).matches("[0-9a-f]{64}");
        assertThat(forFilesDigest).isEqualTo(pathDigest);
        // SandboxRunner.computeBundleDigest(Path) keeps its public signature and delegates to BundleDigests.
        assertThat(SandboxRunner.computeBundleDigest(dir)).isEqualTo(pathDigest);

        // Cross-language check against the Python reference implementation.
        Path script = R03TestSupport.repoRoot()
                .resolve("services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py");
        Process python = new ProcessBuilder("python3", script.toString(), "--bundle-dir", dir.toString(), "--digest-only")
                .redirectErrorStream(true)
                .start();
        String pythonOut = new String(python.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
        int exit = python.waitFor();
        assertThat(exit).as("python output: %s", pythonOut).isZero();
        assertThat(pythonOut).isEqualTo(pathDigest);

        // Map insertion order must not matter, and content changes must change the digest.
        Map<String, byte[]> reversed = new LinkedHashMap<>();
        List<String> keys = List.copyOf(files.keySet());
        for (int i = keys.size() - 1; i >= 0; i--) {
            reversed.put(keys.get(i), files.get(keys.get(i)));
        }
        assertThat(BundleDigests.computeBundleDigestForFiles(reversed)).isEqualTo(pathDigest);
        reversed.put("z-last.txt", "changed".getBytes(StandardCharsets.UTF_8));
        assertThat(BundleDigests.computeBundleDigestForFiles(reversed)).isNotEqualTo(pathDigest);
    }

    @Test
    void bundleDigestForFilesRejectsUnsafePathsAndSha256HexMatchesKnownVectors() {
        for (String bad : List.of("", "/abs.txt", "../escape.txt", "a/../b.txt", "a\\b.txt", "a//b.txt",
                "./a.txt", "a/./b.txt", "C:/win.txt")) {
            assertThatThrownBy(() -> BundleDigests.computeBundleDigestForFiles(Map.of(bad, new byte[]{1})))
                    .as("path %s", bad)
                    .isInstanceOf(IllegalArgumentException.class);
        }
        assertThatThrownBy(() -> BundleDigests.computeBundleDigestForFiles(null))
                .isInstanceOf(IllegalArgumentException.class);
        Map<String, byte[]> withNullValue = new HashMap<>();
        withNullValue.put("a.txt", null);
        assertThatThrownBy(() -> BundleDigests.computeBundleDigestForFiles(withNullValue))
                .isInstanceOf(IllegalArgumentException.class);

        assertThat(BundleDigests.sha256Hex("abc".getBytes(StandardCharsets.UTF_8)))
                .isEqualTo("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assertThat(BundleDigests.sha256Hex(new byte[0]))
                .isEqualTo("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    }

    // ------------------------------------------------------------------
    // 2. AgentBundle backward compatibility
    // ------------------------------------------------------------------

    @Test
    void agentBundleThreeArgConstructorLeavesHostBindSourceNull() {
        SandboxExecutionRequest.AgentBundle three =
                new SandboxExecutionRequest.AgentBundle("baked", "/worker/bundles/abc", "a".repeat(64));
        assertThat(three.sourceRef()).isEqualTo("baked");
        assertThat(three.bundleDir()).isEqualTo("/worker/bundles/abc");
        assertThat(three.bundleDigest()).isEqualTo("a".repeat(64));
        assertThat(three.hostBindSource()).isNull();

        String host = "/var/lib/paper-agent-bundles/" + "a".repeat(64);
        SandboxExecutionRequest.AgentBundle four =
                new SandboxExecutionRequest.AgentBundle("baked-candidate", "/worker/bundles/abc", "a".repeat(64), host);
        assertThat(four.hostBindSource()).isEqualTo(host);
    }

    // ------------------------------------------------------------------
    // 3. Candidate validation and mount arguments (pure JVM, no Docker)
    // ------------------------------------------------------------------

    private Path candidateAt(Path store, String paperBehaviorContent, String indexJsContent) throws IOException {
        Path staging = tmp.resolve("staging-" + System.nanoTime());
        write(staging, PAPER_BEHAVIOR, paperBehaviorContent);
        write(staging, INDEX_JS, indexJsContent);
        String digest = BundleDigests.computeBundleDigest(staging);
        Files.createDirectories(store);
        Path candidate = store.resolve(digest);
        Files.move(staging, candidate);
        return candidate;
    }

    @Test
    void candidateModeAcceptsDigestDirectoryAndBuildsReadonlyMountArgs() throws Exception {
        Path store = tmp.resolve("host-bundles");
        Path candidate = candidateAt(store, "# candidate behavior\n", "export default 1;\n");
        String digest = candidate.getFileName().toString();
        assertThat(digest).isNotEqualTo(IMAGE_LABEL);

        SandboxExecutionRequest.AgentBundle bundle =
                new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), digest, candidate.toString());
        SandboxRunner.ResolvedBundle resolved = SandboxRunner.resolveBundle(IMAGE_LABEL, bundle, store.toString());

        assertThat(resolved.bundleDigest()).isEqualTo(digest).isNotEqualTo(IMAGE_LABEL);
        Path hostNorm = candidate.toAbsolutePath().normalize();
        assertThat(resolved.hostBindSource()).isEqualTo(hostNorm.toString());
        assertThat(resolved.paperBehaviorSha256()).isEqualTo(sha256("# candidate behavior\n"));
        assertThat(resolved.indexJsSha256()).isEqualTo(sha256("export default 1;\n"));

        List<String> mountArgs = SandboxRunner.bundleMountArgs(resolved.hostBindSource());
        assertThat(mountArgs).containsExactly(
                "--mount",
                "type=bind,source=" + hostNorm + ",target=/opt/paper-agent-bundle,readonly");
        // Baked mode adds no bundle mount arguments at all.
        assertThat(SandboxRunner.bundleMountArgs(null)).isEmpty();
        assertThat(SandboxRunner.bundleMountArgs("   ")).isEmpty();
    }

    @Test
    void candidateHostBindSourceIsValidatedByPathStringsOnlyAndNeedNotExistLocally() throws Exception {
        Path staging = tmp.resolve("worker-local-bundle");
        write(staging, PAPER_BEHAVIOR, "# behavior\n");
        write(staging, INDEX_JS, "export default {};\n");
        String digest = BundleDigests.computeBundleDigest(staging);
        Path hostStore = tmp.resolve("host-store-not-created");
        String hostBind = hostStore.resolve(digest).toString();

        SandboxExecutionRequest.AgentBundle bundle =
                new SandboxExecutionRequest.AgentBundle("baked-candidate", staging.toString(), digest, hostBind);
        SandboxRunner.ResolvedBundle resolved = SandboxRunner.resolveBundle(IMAGE_LABEL, bundle, hostStore.toString());

        assertThat(resolved.hostBindSource()).isEqualTo(Paths.get(hostBind).toAbsolutePath().normalize().toString());
        assertThat(Files.exists(hostStore)).isFalse();
        assertThat(Files.exists(Paths.get(hostBind))).isFalse();
    }

    @Test
    void candidateModeRejectsHostBindSourceOutsideOrEqualToStoreOrWrongLeafName() throws Exception {
        Path store = tmp.resolve("host-bundles");
        Path candidate = candidateAt(store, "# behavior\n", "export default {};\n");
        String digest = candidate.getFileName().toString();

        String outside = tmp.resolve("other-store").resolve(digest).toString();
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), digest, outside),
                        store.toString()),
                SandboxErrorCode.INVALID_BUNDLE);

        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), digest, store.toString()),
                        store.toString()),
                SandboxErrorCode.INVALID_BUNDLE);

        String wrongLeaf = store.resolve("not-the-digest").toString();
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), digest, wrongLeaf),
                        store.toString()),
                SandboxErrorCode.INVALID_BUNDLE);

        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), digest,
                                store.resolve(digest).resolve("..").resolve("elsewhere").toString()),
                        store.toString()),
                SandboxErrorCode.INVALID_BUNDLE);
    }

    @Test
    void candidateModeRejectsLocalBundleDirDigestMismatchAndMissingInputs() throws Exception {
        Path store = tmp.resolve("host-bundles");
        Path candidate = candidateAt(store, "# behavior\n", "export default {};\n");
        String digest = candidate.getFileName().toString();
        String wrongDigest = "1".repeat(64);
        assertThat(wrongDigest).isNotEqualTo(digest);

        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), wrongDigest,
                                store.resolve(wrongDigest).toString()),
                        store.toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);

        // Candidate branch requires a non-blank declared digest and a Worker-local bundleDir.
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", candidate.toString(), " ", candidate.toString()),
                        store.toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", null, digest, candidate.toString()),
                        store.toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked-candidate", tmp.resolve("missing").toString(), digest,
                                candidate.toString()),
                        store.toString()),
                SandboxErrorCode.INVALID_BUNDLE);
    }

    @Test
    void bakedModeStillRequiresImageLabelEqualityForNullOrBlankHostBindSource() throws Exception {
        Path dir = tmp.resolve("baked-bundle");
        write(dir, PAPER_BEHAVIOR, "# baked behavior\n");
        write(dir, INDEX_JS, "export default {};\n");
        String digest = BundleDigests.computeBundleDigest(dir);
        assertThat(digest).isNotEqualTo(IMAGE_LABEL);

        // Three-arg constructor (hostBindSource == null): original BUNDLE_DIGEST_MISMATCH is preserved.
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked", dir.toString(), digest),
                        tmp.resolve("host-bundles").toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);
        // Blank hostBindSource is treated as baked (not candidate).
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked", dir.toString(), digest, "   "),
                        tmp.resolve("host-bundles").toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);
        // Without bundleDir, the declared digest must still equal the image label.
        assertValidation(() -> SandboxRunner.resolveBundle(IMAGE_LABEL,
                        new SandboxExecutionRequest.AgentBundle("baked", null, digest),
                        tmp.resolve("host-bundles").toString()),
                SandboxErrorCode.BUNDLE_DIGEST_MISMATCH);

        // Matching label succeeds and records host-side file hashes when bundleDir is supplied.
        SandboxRunner.ResolvedBundle ok = SandboxRunner.resolveBundle(digest,
                new SandboxExecutionRequest.AgentBundle("baked", dir.toString(), digest),
                tmp.resolve("host-bundles").toString());
        assertThat(ok.bundleDigest()).isEqualTo(digest);
        assertThat(ok.hostBindSource()).isNull();
        assertThat(ok.paperBehaviorSha256()).isEqualTo(sha256("# baked behavior\n"));
        assertThat(ok.indexJsSha256()).isEqualTo(sha256("export default {};\n"));

        // Without bundleDir the effective digest is the image label and host hashes are absent.
        SandboxRunner.ResolvedBundle labelOnly = SandboxRunner.resolveBundle(IMAGE_LABEL,
                new SandboxExecutionRequest.AgentBundle("baked", null, IMAGE_LABEL),
                tmp.resolve("host-bundles").toString());
        assertThat(labelOnly.bundleDigest()).isEqualTo(IMAGE_LABEL);
        assertThat(labelOnly.paperBehaviorSha256()).isNull();
        assertThat(labelOnly.indexJsSha256()).isNull();
    }

    // ------------------------------------------------------------------
    // 4. Config, attribution map and compatibility constructor
    // ------------------------------------------------------------------

    @Test
    void configExposesBundleStoreHostDirWithDefaultAndOverride() {
        assertThat(SandboxRunnerConfig.DEFAULT_BUNDLE_STORE_HOST_DIR).isEqualTo("/var/lib/paper-agent-bundles");
        String env = System.getenv("BUNDLE_STORE_HOST_DIR");
        String expectedDefault = env == null || env.isBlank() ? SandboxRunnerConfig.DEFAULT_BUNDLE_STORE_HOST_DIR : env.trim();
        SandboxRunnerConfig defaults = SandboxRunnerConfig.builder().build();
        assertThat(defaults.bundleStoreHostDir()).isEqualTo(expectedDefault);

        SandboxRunnerConfig custom = SandboxRunnerConfig.builder()
                .bundleStoreHostDir("/var/lib/custom-bundles")
                .build();
        assertThat(custom.bundleStoreHostDir()).isEqualTo("/var/lib/custom-bundles");
        // Existing container-side setting remains independent.
        assertThat(custom.bundleStoreDir()).isEqualTo(SandboxRunnerConfig.DEFAULT_BUNDLE_STORE_DIR);
    }

    @Test
    void bundleAttributionContainsAllKeysAndBakedModeFallsBackToContainerHash() {
        String containerHash = "c".repeat(64);
        Map<String, Object> bind = SandboxRunner.buildBundleAttribution("d".repeat(64), "sha256:" + "i".repeat(64),
                true, "p".repeat(64), "j".repeat(64), containerHash);
        assertThat(bind).containsOnlyKeys("bundleDigest", "evalImageDigest", "bundleMountMode",
                "paperBehaviorSha256", "indexJsSha256", "containerPaperBehaviorSha256");
        assertThat(bind.get("bundleDigest")).isEqualTo("d".repeat(64));
        assertThat(bind.get("evalImageDigest")).isEqualTo("sha256:" + "i".repeat(64));
        assertThat(bind.get("bundleMountMode")).isEqualTo("bind-readonly");
        assertThat(bind.get("paperBehaviorSha256")).isEqualTo("p".repeat(64));
        assertThat(bind.get("indexJsSha256")).isEqualTo("j".repeat(64));
        assertThat(bind.get("containerPaperBehaviorSha256")).isEqualTo(containerHash);

        Map<String, Object> baked = SandboxRunner.buildBundleAttribution("d".repeat(64), "img", false, null, null, containerHash);
        assertThat(baked.get("bundleMountMode")).isEqualTo("baked");
        assertThat(baked.get("paperBehaviorSha256")).isEqualTo(containerHash);
        assertThat(baked.get("indexJsSha256")).isNull();
        assertThat(baked.get("containerPaperBehaviorSha256")).isEqualTo(containerHash);
        assertThatThrownBy(() -> baked.put("x", "y")).isInstanceOf(UnsupportedOperationException.class);
    }

    @Test
    void attributionMismatchOnlyFailsCandidateBindMode() {
        String hash = "a".repeat(64);
        assertThat(SandboxRunner.attributionMismatch(false, null, null)).isFalse();
        assertThat(SandboxRunner.attributionMismatch(false, hash, "b".repeat(64))).isFalse();
        assertThat(SandboxRunner.attributionMismatch(true, hash, hash)).isFalse();
        assertThat(SandboxRunner.attributionMismatch(true, hash, "b".repeat(64))).isTrue();
        assertThat(SandboxRunner.attributionMismatch(true, hash, null)).isTrue();
        assertThat(SandboxRunner.attributionMismatch(true, hash, "")).isTrue();
        assertThat(SandboxRunner.attributionMismatch(true, null, hash)).isTrue();
    }

    @Test
    void executionResultCompatibilityConstructorDefaultsBundleAttributionToEmptyMap() {
        SandboxExecutionResult legacy = new SandboxExecutionResult(
                "ex", 1L, SandboxStatus.SUCCEEDED, 0, 1L, "", "", "", List.of(), null,
                "sha256:" + "0".repeat(64), "b".repeat(64), "rev", "md", "sid", false, List.of(), List.of(),
                false, false, false, true, true, "/tmp/archive", null, null);
        assertThat(legacy.bundleAttribution()).isEmpty();

        Map<String, Object> attr = new LinkedHashMap<>();
        attr.put("bundleDigest", "b".repeat(64));
        attr.put("indexJsSha256", null);
        SandboxExecutionResult current = new SandboxExecutionResult(
                "ex", 1L, SandboxStatus.SUCCEEDED, 0, 1L, "", "", "", List.of(), null,
                "sha256:" + "0".repeat(64), "b".repeat(64), "rev", "md", "sid", false, List.of(), List.of(),
                false, false, false, true, true, "/tmp/archive", null, null, attr);
        assertThat(current.bundleAttribution()).containsEntry("bundleDigest", "b".repeat(64))
                .containsKey("indexJsSha256");
    }
}
