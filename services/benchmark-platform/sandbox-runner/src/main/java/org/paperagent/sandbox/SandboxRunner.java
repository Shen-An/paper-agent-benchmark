package org.paperagent.sandbox;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Pattern;

/**
 * Docker-isolated single-container DSH execution runner (R03 / specs/006-docker-sandbox-isolation).
 *
 * <p>Thread-safe: multiple threads may call {@link #execute(SandboxExecutionRequest)} concurrently;
 * at most {@link SandboxRunnerConfig#maxConcurrentSandboxes()} executions run at once and the rest
 * wait for a slot. Every Docker invocation uses a fixed argument vector passed to
 * {@link ProcessBuilder} (never a shell), with bounded timeouts and fully consumed stdout/stderr.</p>
 *
 * <p>The public contract is documented in
 * {@code specs/006-docker-sandbox-isolation/contracts/sandbox-runner-api.md}.</p>
 */
public final class SandboxRunner {

    public static final String LOCKED_DSH_VERSION = "0.4.0-rc.2";
    public static final String LABEL_SANDBOX = "paper-agent.sandbox";
    public static final String LABEL_EXECUTION_ID = "paper-agent.execution-id";
    public static final String LABEL_EPOCH = "paper-agent.epoch";
    public static final String LABEL_BUNDLE_DIGEST = "paper-agent.bundle-digest";
    public static final String LABEL_DSH_VERSION = "paper-agent.dsh-version";
    public static final String CONTAINER_CORPUS_MOUNT = "/workspace/wiki/read";
    public static final String CONTAINER_RUN_DIR = "/workspace/run";
    public static final String CONTAINER_BUNDLE_MOUNT = "/opt/paper-agent-bundle";
    static final String PAPER_BEHAVIOR_RELATIVE_PATH = "plugins/paper-instructions/prompts/paper-behavior.md";
    static final String INDEX_JS_RELATIVE_PATH = "plugins/paper-instructions/index.js";
    static final String BUNDLE_ATTRIBUTION_FILE = "bundle-attribution.json";

    private static final Pattern SAFE_ID = Pattern.compile("[A-Za-z0-9._-]{1,128}");
    /** R2/I-T: 允许 corpusRev 指向 store 下的嵌套快照目录（如 <rev>/snapshots/t1-2019），仍禁止 ".."。 */
    private static final Pattern CORPUS_REV = Pattern.compile("[A-Za-z0-9._-]{1,128}(/[A-Za-z0-9._-]{1,128}){0,4}");
    private static final Pattern MODEL_ID = Pattern.compile("[A-Za-z0-9._:-]{1,128}");
    private static final Pattern DSH_HOME_SUBDIR = Pattern.compile("[A-Za-z0-9._-]{1,128}");
    private static final Pattern SHA256_HEX = Pattern.compile("[0-9a-f]{64}");
    private static final Set<String> CASE_TYPES = Set.of("QA", "CITATION_CHECK", "TASK");
    private static final Set<String> PROBE_MODES = Set.of("NONE", "SELF_CHECK", "OOM", "HANG", "CRASH_NONZERO");
    private static final Set<String> SYSTEM_FILES = Set.of("prompt.txt", "sandbox.patch.yml", "run-meta.json", BUNDLE_ATTRIBUTION_FILE);
    private static final Set<String> SYSTEM_DIRS = Set.of(".tmp");
    private static final List<String> DISABLED_PLUGINS = List.of(
            "tool-bash", "tool-pwsh", "tool-web", "web", "web-deepseek-api", "web-search-deepseek",
            "web-fetch-http", "session-log-deepseek", "session-telemetry-otel", "otel",
            "agent-team", "tool-agent-team",
            "tool-subagent", "tool-subagent-fork", "tool-subagent-control",
            "subagent-spawn-in-process", "subagent-fork-in-process", "session-title-llm",
            "command-feedback", "plugin-manager", "tool-plugin-manager"
    );

    private final SandboxRunnerConfig config;
    private final ObjectMapper mapper = new ObjectMapper();
    private final Semaphore slots;
    private final ConcurrentMap<String, ActiveExecution> active = new ConcurrentHashMap<>();
    private final String dockerBinary;

    public SandboxRunner(SandboxRunnerConfig config) {
        this.config = Objects.requireNonNull(config, "config");
        this.slots = new Semaphore(config.maxConcurrentSandboxes(), true);
        this.dockerBinary = resolveDockerBinary(config);
    }

    /** Configuration this runner was created with. */
    public SandboxRunnerConfig config() {
        return config;
    }

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /**
     * Runs one sandbox execution to a terminal state and cleans up its container and named volume.
     *
     * @throws SandboxValidationException before creating any Docker resource when the request,
     *         corpus snapshot, image digest, bundle digest, model spec or runtime profile is invalid
     */
    public SandboxExecutionResult execute(SandboxExecutionRequest request) {
        Objects.requireNonNull(request, "request");
        Validated validated = validate(request);
        String executionId = request.executionId();
        ActiveExecution ctx = new ActiveExecution(executionId, request.epoch());
        ActiveExecution existing = active.putIfAbsent(executionId, ctx);
        if (existing != null) {
            throw new SandboxValidationException(SandboxErrorCode.DUPLICATE_ACTIVE_EXECUTION,
                    "executionId is already running: " + executionId);
        }
        boolean acquired = false;
        try {
            try {
                slots.acquire();
                acquired = true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("interrupted while waiting for a sandbox slot", e);
            }
            return runWithSlot(request, validated, ctx);
        } finally {
            if (acquired) {
                slots.release();
            }
            active.remove(executionId, ctx);
        }
    }

    /**
     * Cancels the active execution with this id (idempotent). Marks the execution cancelled and
     * gracefully stops its container ({@code docker stop -t killGraceSeconds}), escalating to
     * {@code docker kill} if it is still running. Returns false when no such execution is active.
     */
    public boolean cancel(String executionId) {
        if (executionId == null) {
            return false;
        }
        ActiveExecution ctx = active.get(executionId);
        if (ctx == null) {
            return false;
        }
        ctx.cancelled.set(true);
        String cid = ctx.containerId;
        if (cid == null) {
            return true;
        }
        ctx.terminalLock.lock();
        try {
            if (ctx.containerRemoved.get()) {
                return true;
            }
            performStopThenKill(cid);
        } finally {
            ctx.terminalLock.unlock();
        }
        return true;
    }

    /**
     * Removes every container labelled {@code paper-agent.sandbox=true} whose
     * {@code paper-agent.execution-id} is not contained in {@code activeExecutionIds}.
     *
     * @return number of containers removed
     */
    public int cleanupOrphans(Set<String> activeExecutionIds) {
        Objects.requireNonNull(activeExecutionIds, "activeExecutionIds");
        Set<String> activeIds = Set.copyOf(activeExecutionIds);
        return cleanupInternal((executionId, epoch) -> activeIds.contains(executionId));
    }

    /**
     * Epoch-aware orphan cleanup: a container is active only when
     * {@code activeExecutionEpochs.get(executionId)} equals its {@code paper-agent.epoch} label.
     *
     * @return number of containers removed
     */
    public int cleanupOrphans(Map<String, Long> activeExecutionEpochs) {
        Objects.requireNonNull(activeExecutionEpochs, "activeExecutionEpochs");
        Map<String, Long> activeEpochs = Map.copyOf(activeExecutionEpochs);
        return cleanupInternal((executionId, epoch) -> {
            Long activeEpoch = activeEpochs.get(executionId);
            return activeEpoch != null && activeEpoch.longValue() == epoch;
        });
    }

    /** Number of containers (running or stopped) currently carrying {@code paper-agent.sandbox=true}. */
    public int countResidualSandboxes() {
        CmdResult r = docker(List.of("ps", "-aq", "--filter", "label=" + LABEL_SANDBOX + "=true"), null, 30, null, null, 0);
        if (r.exitCode != 0) {
            throw new IllegalStateException("docker ps failed: " + r.stderr.trim());
        }
        int count = 0;
        for (String line : r.stdout.split("\\R")) {
            if (!line.isBlank()) {
                count++;
            }
        }
        return count;
    }

    // ------------------------------------------------------------------
    // Validation (no Docker resources are created here; only read-only image inspect)
    // ------------------------------------------------------------------

    private record Validated(
            String imageId,
            String imageDigestHex,
            String bundleDigest,
            Path corpusWikiReal,
            String corpusBindSource,
            String overlayYaml,
            String prompt,
            String mode,
            String bundleHostBindSource,
            String hostPaperBehaviorSha256,
            String hostIndexJsSha256
    ) {}

    /** Result of bundle identity validation: effective digest, optional candidate host mount, host-side file hashes. */
    record ResolvedBundle(String bundleDigest, String hostBindSource, String paperBehaviorSha256, String indexJsSha256) {}

    /**
     * Resolves and validates the effective bundle identity without touching Docker.
     *
     * <p>When {@code bundle.hostBindSource()} is null/blank this reproduces the original
     * image-baked validation verbatim (including the image-label equality check). When it is
     * non-blank, the candidate branch requires a Worker-local {@code bundleDir} whose canonical
     * digest equals the declared {@code bundleDigest}, skips only the image-label equality check,
     * and validates the host bind path purely by string normalization/containment: it is a path
     * for the host Docker daemon and may not exist inside this Worker container, so
     * {@code Files.exists(hostBindSource)} is deliberately NOT called. File existence is proven
     * via {@code bundleDir}.</p>
     */
    static ResolvedBundle resolveBundle(String imageBundleDigestLabel,
                                        SandboxExecutionRequest.AgentBundle bundle,
                                        String bundleStoreHostDir) {
        if (bundle == null) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE, "agentBundle is required");
        }
        String hostRaw = bundle.hostBindSource();
        boolean candidate = hostRaw != null && !hostRaw.isBlank();
        if (candidate) {
            String declared = bundle.bundleDigest();
            if (declared == null || declared.isBlank()) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDigest is required when hostBindSource is set");
            }
            if (bundle.bundleDir() == null || bundle.bundleDir().isBlank()) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDir is required when hostBindSource is set");
            }
            Path bundleDir = Paths.get(bundle.bundleDir()).toAbsolutePath().normalize();
            if (!Files.isDirectory(bundleDir)) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE, "agentBundle.bundleDir not found: " + bundleDir);
            }
            String computed = computeBundleDigest(bundleDir);
            if (!declared.equals(computed)) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDigest does not match the files in bundleDir");
            }
            if (bundleStoreHostDir == null || bundleStoreHostDir.isBlank()) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE,
                        "agentBundle.hostBindSource must be a digest directory directly inside bundleStoreHostDir");
            }
            Path hostNorm;
            Path storeNorm;
            try {
                hostNorm = Paths.get(hostRaw).toAbsolutePath().normalize();
                storeNorm = Paths.get(bundleStoreHostDir).toAbsolutePath().normalize();
            } catch (InvalidPathException e) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE,
                        "agentBundle.hostBindSource must be a digest directory directly inside bundleStoreHostDir", e);
            }
            if (!hostNorm.equals(storeNorm.resolve(declared).normalize())) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE,
                        "agentBundle.hostBindSource must be a digest directory directly inside bundleStoreHostDir");
            }
            validateBindPath(hostNorm.toString(), SandboxErrorCode.INVALID_BUNDLE, "agentBundle.hostBindSource");
            return new ResolvedBundle(declared, hostNorm.toString(),
                    sha256IfRegularFile(bundleDir.resolve(PAPER_BEHAVIOR_RELATIVE_PATH)),
                    sha256IfRegularFile(bundleDir.resolve(INDEX_JS_RELATIVE_PATH)));
        }

        // Original image-baked branch: keep behavior byte-for-byte compatible.
        String effectiveBundleDigest = imageBundleDigestLabel;
        Path bundleDir = null;
        if (bundle.bundleDir() != null && !bundle.bundleDir().isBlank()) {
            bundleDir = Paths.get(bundle.bundleDir()).toAbsolutePath().normalize();
            if (!Files.isDirectory(bundleDir)) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE, "agentBundle.bundleDir not found: " + bundleDir);
            }
            String computed = computeBundleDigest(bundleDir);
            if (bundle.bundleDigest() != null && !bundle.bundleDigest().isBlank() && !bundle.bundleDigest().equals(computed)) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDigest does not match the files in bundleDir");
            }
            if (effectiveBundleDigest != null && !effectiveBundleDigest.equals(computed)) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDir digest " + computed + " does not match the image-baked bundle " + effectiveBundleDigest);
            }
            effectiveBundleDigest = computed;
        } else if (bundle.bundleDigest() != null && !bundle.bundleDigest().isBlank()) {
            if (effectiveBundleDigest != null && !effectiveBundleDigest.equals(bundle.bundleDigest())) {
                throw new SandboxValidationException(SandboxErrorCode.BUNDLE_DIGEST_MISMATCH,
                        "agentBundle.bundleDigest does not match the image-baked bundle " + effectiveBundleDigest);
            }
            effectiveBundleDigest = bundle.bundleDigest();
        }
        if (effectiveBundleDigest == null || effectiveBundleDigest.isBlank()) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_BUNDLE,
                    "bundleDigest is required when the sandbox image does not declare " + LABEL_BUNDLE_DIGEST);
        }
        String paperBehavior = bundleDir == null ? null : sha256IfRegularFile(bundleDir.resolve(PAPER_BEHAVIOR_RELATIVE_PATH));
        String indexJs = bundleDir == null ? null : sha256IfRegularFile(bundleDir.resolve(INDEX_JS_RELATIVE_PATH));
        return new ResolvedBundle(effectiveBundleDigest, null, paperBehavior, indexJs);
    }

    private static String sha256IfRegularFile(Path file) {
        try {
            if (!Files.isRegularFile(file) || Files.isSymbolicLink(file)) {
                return null;
            }
            return sha256File(file);
        } catch (Exception e) {
            return null;
        }
    }

    private Validated validate(SandboxExecutionRequest request) {
        String executionId = request.executionId();
        if (executionId == null || !SAFE_ID.matcher(executionId).matches() || executionId.equals(".") || executionId.equals("..")) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_EXECUTION_ID,
                    "executionId must match [A-Za-z0-9._-]{1,128} and must not be '.' or '..'");
        }
        if (request.epoch() < 1) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_EPOCH, "epoch must be >= 1");
        }
        if (!LOCKED_DSH_VERSION.equals(request.dshVersion())) {
            throw new SandboxValidationException(SandboxErrorCode.UNSUPPORTED_DSH_VERSION,
                    "dshVersion must be " + LOCKED_DSH_VERSION + " but was " + request.dshVersion());
        }
        SandboxExecutionRequest.ModelSpec model = request.model();
        if (model == null) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC, "model is required");
        }
        requireText(model.modelDeploymentId(), 128, SandboxErrorCode.INVALID_MODEL_SPEC, "model.modelDeploymentId");
        requireText(model.modelProvider(), 128, SandboxErrorCode.INVALID_MODEL_SPEC, "model.modelProvider");
        if (model.modelId() == null || !MODEL_ID.matcher(model.modelId()).matches()) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC,
                    "model.modelId must match [A-Za-z0-9._:-]{1,128}");
        }
        if (model.channelToken() == null || model.channelToken().isEmpty() || model.channelToken().length() > 4096
                || model.channelToken().chars().anyMatch(c -> c < 0x20 || c == 0x7f)) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC,
                    "model.channelToken must be non-empty without control characters");
        }
        validateEndpoint(model.channelEndpoint());

        SandboxExecutionRequest.RuntimeSpec runtime = request.runtime();
        if (runtime == null) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME, "runtime is required");
        }
        double maxCpus = Math.min(config.maxCpus(), SandboxRunnerConfig.HARD_MAX_CPUS);
        if (!(runtime.cpus() > 0.0) || Double.isNaN(runtime.cpus()) || Double.isInfinite(runtime.cpus()) || runtime.cpus() > maxCpus) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                    "runtime.cpus must be in (0, " + maxCpus + "]");
        }
        long maxMemoryMb = Math.min(config.maxMemoryMb(), SandboxRunnerConfig.HARD_MAX_MEMORY_MB);
        long availableGuardMb = availableMemoryProtectionMb();
        if (runtime.memoryMb() < 16 || runtime.memoryMb() > maxMemoryMb) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                    "runtime.memoryMb must be in [16, " + maxMemoryMb + "]");
        }
        if (runtime.memoryMb() > availableGuardMb) {
            throw new SandboxValidationException(SandboxErrorCode.RESOURCE_BUDGET_EXCEEDED,
                    "runtime.memoryMb=" + runtime.memoryMb() + " exceeds host-protected budget " + availableGuardMb + " MiB");
        }
        if (runtime.wallTimeoutSeconds() < 1 || runtime.wallTimeoutSeconds() > 86_400) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                    "runtime.wallTimeoutSeconds must be in [1, 86400]");
        }
        String subdir = runtime.dshHomeSubdir();
        if (subdir == null || !DSH_HOME_SUBDIR.matcher(subdir).matches() || subdir.equals(".") || subdir.equals("..")
                || subdir.contains("..")) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_DSH_HOME_SUBDIR,
                    "runtime.dshHomeSubdir must match [A-Za-z0-9._-]{1,128} without '..'");
        }
        if (!SandboxExecutionRequest.RuntimeSpec.TOOL_POLICY_RESTRICTED.equals(runtime.toolPolicy())) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_TOOL_POLICY,
                    "runtime.toolPolicy must be " + SandboxExecutionRequest.RuntimeSpec.TOOL_POLICY_RESTRICTED);
        }
        String probeMode = runtime.probeMode() == null || runtime.probeMode().isBlank() ? "NONE" : runtime.probeMode();
        if (!PROBE_MODES.contains(probeMode)) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                    "runtime.probeMode must be one of " + PROBE_MODES);
        }

        SandboxExecutionRequest.InputSpec input = request.input();
        if (input == null) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_INPUT, "input is required");
        }
        String caseId = input.caseId();
        if (caseId == null || !SAFE_ID.matcher(caseId).matches() || caseId.equals(".") || caseId.equals("..")
                || caseId.contains("..")) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_INPUT,
                    "input.caseId must match [A-Za-z0-9._-]{1,128} without '..'");
        }
        if (input.caseType() == null || !CASE_TYPES.contains(input.caseType())) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_INPUT,
                    "input.caseType must be one of QA, CITATION_CHECK, TASK");
        }
        if (input.prompt() == null || input.prompt().isBlank()) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_INPUT, "input.prompt must not be blank");
        }

        String corpusRev = request.corpusRev();
        if (corpusRev == null || corpusRev.isBlank() || !CORPUS_REV.matcher(corpusRev).matches()
                || corpusRev.equals(".") || corpusRev.equals("..") || corpusRev.contains("..")) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_CORPUS_REV,
                    "corpusRev must match [A-Za-z0-9._-]{1,128}(/[A-Za-z0-9._-]{1,128}){0,4} without '..' or control characters");
        }
        Path store = Paths.get(config.corpusStoreDir()).toAbsolutePath().normalize();
        Path wikiReal;
        try {
            Path revDir = store.resolve(corpusRev).normalize();
            if (!revDir.startsWith(store) || !Files.isDirectory(revDir)) {
                throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                        "corpus snapshot not found: " + revDir + "/wiki");
            }
            if (Files.isSymbolicLink(revDir) || Files.isSymbolicLink(revDir.resolve("wiki"))) {
                throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                        "corpus snapshot directory must not be a symbolic link: " + revDir);
            }
            Path storeReal = store.toRealPath();
            wikiReal = revDir.resolve("wiki").toRealPath();
            if (!wikiReal.startsWith(storeReal)) {
                throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                        "corpus snapshot escapes the configured corpus store: " + wikiReal);
            }
            if (!Files.isDirectory(wikiReal)) {
                throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                        "corpus snapshot wiki directory missing: " + wikiReal);
            }
            Path index = wikiReal.resolve("index.md");
            if (!Files.isRegularFile(index) || Files.size(index) == 0) {
                throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                        "corpus snapshot must contain a non-empty index.md: " + wikiReal);
            }
        } catch (IOException e) {
            throw new SandboxValidationException(SandboxErrorCode.CORPUS_SNAPSHOT_MISSING,
                    "corpus snapshot cannot be resolved under " + config.corpusStoreDir(), e);
        }
        Path hostStore = Paths.get(config.corpusStoreHostDir()).normalize();
        Path hostBind = hostStore.resolve(corpusRev).resolve("wiki").normalize();
        if (!hostBind.startsWith(hostStore)) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_CORPUS_REV, "corpus bind path escapes host store");
        }
        validateBindPath(hostBind.toString(), SandboxErrorCode.INVALID_CORPUS_REV, "corpus bind path");

        String requestedDigest = normalizeDigest(request.evalImageDigest());
        inspectNetwork();
        ImageInfo image = inspectImage();
        if (!requestedDigest.equals(image.idHex) && !image.repoDigestHexes.contains(requestedDigest)) {
            throw new SandboxValidationException(SandboxErrorCode.IMAGE_DIGEST_MISMATCH,
                    "evalImageDigest " + request.evalImageDigest() + " does not match local image " + config.sandboxImageRef()
                            + " (id " + image.id + ")");
        }
        if (image.dshVersionLabel != null && !LOCKED_DSH_VERSION.equals(image.dshVersionLabel)) {
            throw new SandboxValidationException(SandboxErrorCode.UNSUPPORTED_DSH_VERSION,
                    "sandbox image labels DSH version " + image.dshVersionLabel + " but " + LOCKED_DSH_VERSION + " is required");
        }
        ResolvedBundle resolvedBundle = resolveBundle(image.bundleDigestLabel, request.agentBundle(), config.bundleStoreHostDir());
        String effectiveBundleDigest = resolvedBundle.bundleDigest();

        String mode = switch (probeMode) {
            case "NONE" -> "dsh";
            case "SELF_CHECK" -> "probe-selfcheck";
            case "OOM" -> "probe-oom";
            case "HANG" -> "probe-hang";
            case "CRASH_NONZERO" -> "probe-crash";
            default -> throw new IllegalStateException("unreachable probe mode " + probeMode);
        };
        String overlay = buildOverlay(model);
        String prompt = "dsh".equals(mode) ? buildPrompt(request, input) : "";
        return new Validated(image.id, image.idHex, effectiveBundleDigest, wikiReal, hostBind.toString(), overlay, prompt, mode,
                resolvedBundle.hostBindSource(), resolvedBundle.paperBehaviorSha256(), resolvedBundle.indexJsSha256());
    }

    private static void validateBindPath(String path, SandboxErrorCode code, String field) {
        if (path == null || path.isBlank()
                || path.indexOf(',') >= 0 || path.indexOf('"') >= 0
                || path.chars().anyMatch(c -> c < 0x20 || c == 0x7f)) {
            throw new SandboxValidationException(code, field + " contains illegal mount characters");
        }
    }

    private void inspectNetwork() {
        CmdResult r = docker(List.of("network", "inspect", config.sandboxNetwork()), null, 30, null, null, 0);
        if (r.exitCode != 0) {
            throw new SandboxValidationException(SandboxErrorCode.DOCKER_UNAVAILABLE,
                    "sandbox network inspect failed for " + config.sandboxNetwork() + ": " + r.stderr.trim());
        }
        try {
            JsonNode root = mapper.readTree(r.stdout);
            if (!root.isArray() || root.isEmpty()) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                        "sandbox network not found: " + config.sandboxNetwork());
            }
            boolean internal = root.get(0).path("Internal").asBoolean(false);
            if (!internal) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_RUNTIME,
                        "sandbox network must be configured with --internal: " + config.sandboxNetwork());
            }
        } catch (SandboxValidationException e) {
            throw e;
        } catch (Exception e) {
            throw new SandboxValidationException(SandboxErrorCode.DOCKER_UNAVAILABLE,
                    "cannot parse docker network inspect output", e);
        }
    }

    private static void requireText(String value, int maxLen, SandboxErrorCode code, String field) {
        if (value == null || value.isBlank() || value.length() > maxLen || value.chars().anyMatch(c -> c < 0x20 || c == 0x7f)) {
            throw new SandboxValidationException(code, field + " must be non-blank, <= " + maxLen + " chars without control characters");
        }
    }

    private static void validateEndpoint(String endpoint) {
        if (endpoint == null || endpoint.isBlank() || endpoint.chars().anyMatch(c -> c <= 0x20 || c == '"' || c == '\'' || c == '\\')) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC, "model.channelEndpoint is invalid");
        }
        try {
            URI uri = URI.create(endpoint);
            String scheme = uri.getScheme();
            if (scheme == null || !(scheme.equals("http") || scheme.equals("https")) || uri.getHost() == null || uri.getHost().isBlank()
                    || uri.getRawUserInfo() != null) {
                throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC,
                        "model.channelEndpoint must be an http/https URL with a host and no userinfo");
            }
        } catch (IllegalArgumentException e) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_MODEL_SPEC, "model.channelEndpoint is not a valid URI", e);
        }
    }

    private static String normalizeDigest(String value) {
        if (value == null || value.isBlank()) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_IMAGE_DIGEST, "evalImageDigest is required");
        }
        String s = value.trim().toLowerCase(Locale.ROOT);
        if (s.startsWith("sha256:")) {
            s = s.substring("sha256:".length());
        }
        if (!SHA256_HEX.matcher(s).matches()) {
            throw new SandboxValidationException(SandboxErrorCode.INVALID_IMAGE_DIGEST,
                    "evalImageDigest must be 64 hex characters, optionally prefixed with sha256:");
        }
        return s;
    }

    private static long availableMemoryProtectionMb() {
        try {
            for (String line : Files.readAllLines(Paths.get("/proc/meminfo"))) {
                if (line.startsWith("MemAvailable:")) {
                    String[] parts = line.trim().split("\\s+");
                    long kb = Long.parseLong(parts[1]);
                    long availableMb = kb / 1024L;
                    return Math.max(0L, (long) Math.floor(availableMb * 0.8));
                }
            }
        } catch (Exception ignored) {
            // fall through to no extra guard beyond the configured hard limit
        }
        return SandboxRunnerConfig.HARD_MAX_MEMORY_MB;
    }

    private record ImageInfo(String id, String idHex, List<String> repoDigestHexes, String bundleDigestLabel, String dshVersionLabel) {}

    private ImageInfo inspectImage() {
        CmdResult r = docker(List.of("image", "inspect", config.sandboxImageRef()), null, 30, null, null, 0);
        if (r.exitCode != 0) {
            String err = r.stderr.trim();
            if (err.contains("No such image") || err.contains("No such object")) {
                throw new SandboxValidationException(SandboxErrorCode.IMAGE_NOT_FOUND,
                        "sandbox image not found: " + config.sandboxImageRef() + " (" + err + ")");
            }
            throw new SandboxValidationException(SandboxErrorCode.DOCKER_UNAVAILABLE,
                    "docker image inspect failed: " + err);
        }
        try {
            JsonNode root = mapper.readTree(r.stdout);
            if (!root.isArray() || root.isEmpty()) {
                throw new SandboxValidationException(SandboxErrorCode.IMAGE_NOT_FOUND, "image inspect returned no image");
            }
            JsonNode img = root.get(0);
            String id = img.path("Id").asText();
            String idHex = id.startsWith("sha256:") ? id.substring("sha256:".length()) : id;
            List<String> digests = new ArrayList<>();
            for (JsonNode d : img.path("RepoDigests")) {
                String text = d.asText("");
                int at = text.indexOf("@sha256:");
                if (at >= 0) {
                    digests.add(text.substring(at + "@sha256:".length()));
                }
            }
            JsonNode labels = img.path("Config").path("Labels");
            String bundle = labels.path(LABEL_BUNDLE_DIGEST).isString() ? labels.path(LABEL_BUNDLE_DIGEST).asText() : null;
            String dsh = labels.path(LABEL_DSH_VERSION).isString() ? labels.path(LABEL_DSH_VERSION).asText() : null;
            return new ImageInfo(id, idHex, List.copyOf(digests), bundle, dsh);
        } catch (SandboxValidationException e) {
            throw e;
        } catch (Exception e) {
            throw new SandboxValidationException(SandboxErrorCode.DOCKER_UNAVAILABLE, "cannot parse docker image inspect output", e);
        }
    }

    // ------------------------------------------------------------------
    // Prompt / overlay templates
    // ------------------------------------------------------------------

    private static String buildPrompt(SandboxExecutionRequest request, SandboxExecutionRequest.InputSpec input) {
        StringBuilder sb = new StringBuilder();
        sb.append("【评测任务上下文】\n");
        sb.append("题型：").append(input.caseType()).append("\n");
        sb.append("用例编号：").append(input.caseId()).append("\n");
        sb.append("冻结语料修订：").append(request.corpusRev()).append("\n");
        sb.append("你只能使用只读目录 ").append(CONTAINER_CORPUS_MOUNT)
                .append(" 中的冻结语料回答问题，引用时注明来源路径与标题；可在 ")
                .append(CONTAINER_RUN_DIR).append("/artifacts/").append(input.caseId())
                .append(" 写入任务要求的产物文件；不要尝试联网或执行 shell 命令。\n");
        sb.append("【题目】\n");
        sb.append(input.prompt());
        if (!input.prompt().endsWith("\n")) {
            sb.append("\n");
        }
        return sb.toString();
    }

    /** Generates the DSH headless overlay patch (no credentials are placed in the overlay text). */
    public static String buildOverlay(SandboxExecutionRequest.ModelSpec model) {
        String e = model.channelEndpoint();
        String m = model.modelId();
        StringBuilder sb = new StringBuilder();
        sb.append("- id: llm-pi-ai\n");
        sb.append("  config:\n");
        sb.append("    providers:\n");
        sb.append("      paper-agent-relay:\n");
        sb.append("        displayName: Paper Agent Relay\n");
        sb.append("        apiKeyEnv: PAPER_AGENT_CHANNEL_TOKEN\n");
        sb.append("        api: openai-completions\n");
        sb.append("        baseURL: \"").append(e).append("\"\n");
        sb.append("        defaultContextWindow: 131072\n");
        sb.append("        defaultMaxTokens: 4096\n");
        sb.append("        compat:\n");
        sb.append("          maxTokensField: max_tokens\n");
        sb.append("        retryPolicy:\n");
        sb.append("          mode: normal\n");
        sb.append("          maxRetries: 0\n");
        sb.append("        models:\n");
        sb.append("          - id: \"").append(m).append("\"\n");
        sb.append("            name: \"").append(m).append("\"\n");
        sb.append("            reasoningEfforts: false\n");
        sb.append("- id: agent-default-model\n");
        sb.append("  config:\n");
        sb.append("    provider: paper-agent-relay\n");
        sb.append("    model: \"").append(m).append("\"\n");
        sb.append("- id: skill-filesystem\n");
        sb.append("  config:\n");
        sb.append("    providerName: paper-agent-bundle\n");
        sb.append("    includeDefaultRoots: false\n");
        sb.append("    customSkillDirs:\n");
        sb.append("      - /opt/paper-agent-bundle/plugins/paper-instructions/skills\n");
        sb.append("    watch: false\n");
        sb.append("- insert:\n");
        sb.append("    - id: paper-instructions\n");
        sb.append("      name: /opt/paper-agent-bundle/plugins/paper-instructions/index.js\n");
        for (String id : DISABLED_PLUGINS) {
            sb.append("- id: ").append(id).append("\n");
            sb.append("  disabled: true\n");
        }
        return sb.toString();
    }

    // ------------------------------------------------------------------
    // Execution with an acquired concurrency slot
    // ------------------------------------------------------------------

    private SandboxExecutionResult runWithSlot(SandboxExecutionRequest request, Validated v, ActiveExecution ctx) {
        long started = System.nanoTime();
        String executionId = request.executionId();
        Path archiveDir = Paths.get(config.artifactCollectDir()).resolve(executionId).toAbsolutePath().normalize();
        String volumeName = config.volumeNamePrefix() + executionId;
        String containerName = config.containerNamePrefix() + executionId;
        String imageDigest = v.imageId();
        String token = request.model().channelToken();
        String stdout = "";
        String stderr = "";
        boolean volumeCreated = false;
        boolean containerCreated = false;
        String containerId = null;
        boolean timedOut = false;
        boolean oomKilled = false;
        boolean containerRemoved = false;
        boolean volumeRemoved = false;
        Integer exitCode = null;
        String errorCode = null;
        String errorMessage = null;
        List<SandboxExecutionResult.SandboxArtifact> artifacts = List.of();
        String answerText = "";
        String sessionId = null;
        boolean skillToolCalled = false;
        List<String> skillsLoaded = List.of();
        List<SandboxExecutionResult.SandboxToolCall> toolCalls = List.of();
        String observedDshVersion = null;
        String containerPaperBehaviorSha256 = null;
        SandboxStatus status = SandboxStatus.START_FAILED;

        try {
            Files.createDirectories(archiveDir);
            if (ctx.cancelled.get()) {
                status = SandboxStatus.CANCELLED;
                return finish(request, status, null, started, "", "", List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, true, true, true, null, null, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }

            // 1. Per-execution named volume (labels allow orphan cleanup to recognise our own volumes).
            List<String> volumeCreate = new ArrayList<>(List.of("volume", "create",
                    "--label", LABEL_SANDBOX + "=true",
                    "--label", LABEL_EXECUTION_ID + "=" + executionId,
                    "--label", LABEL_EPOCH + "=" + request.epoch()));
            addExtraLabels(volumeCreate);
            volumeCreate.add(volumeName);
            CmdResult vc = docker(volumeCreate, null, 60, null, null, 0);
            if (vc.exitCode != 0) {
                errorCode = "VOLUME_CREATE_FAILED";
                errorMessage = redact(vc.stderr.trim(), token);
                return finish(request, SandboxStatus.START_FAILED, null, started, "", errorMessage, List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, false, true, true, errorCode, errorMessage, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }
            volumeCreated = true;

            // 2. Create the container with the full isolation argument vector.
            List<String> args = buildCreateArgs(request, v, containerName, volumeName);
            Map<String, String> env = Map.of("PAPER_AGENT_CHANNEL_TOKEN", token);
            Path createOut = archiveDir.resolve("docker-create.stdout.log");
            Path createErr = archiveDir.resolve("docker-create.stderr.log");
            CmdResult created = docker(args, env, 120, createOut, createErr, 64 * 1024);
            redactFileIfExists(createOut, token);
            redactFileIfExists(createErr, token);
            if (created.exitCode != 0) {
                errorCode = "CONTAINER_CREATE_FAILED";
                errorMessage = redact(created.stderr.trim(), token);
                boolean[] removed = cleanupContainerAndVolume(null, volumeName, executionId, ctx);
                containerRemoved = removed[0];
                volumeRemoved = removed[1];
                return finish(request, SandboxStatus.START_FAILED, null, started, "", errorMessage, List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, false, containerRemoved, volumeRemoved, errorCode, errorMessage, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }
            containerId = created.stdout.trim().split("\\R")[0].trim();
            if (containerId.isEmpty()) {
                errorCode = "CONTAINER_CREATE_FAILED";
                errorMessage = "docker create returned no container id";
                boolean[] removed = cleanupContainerAndVolume(null, volumeName, executionId, ctx);
                containerRemoved = removed[0];
                volumeRemoved = removed[1];
                return finish(request, SandboxStatus.START_FAILED, null, started, "", errorMessage, List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, false, containerRemoved, volumeRemoved, errorCode, errorMessage, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }
            containerCreated = true;
            ctx.containerId = containerId;

            if (ctx.cancelled.get()) {
                status = SandboxStatus.CANCELLED;
                boolean[] removed = cleanupContainerAndVolume(containerId, volumeName, executionId, ctx);
                containerRemoved = removed[0];
                volumeRemoved = removed[1];
                return finish(request, status, null, started, "", "", List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, true, containerRemoved, volumeRemoved, null, null, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }

            // 3. Start it.
            Path startOut = archiveDir.resolve("docker-start.stdout.log");
            Path startErr = archiveDir.resolve("docker-start.stderr.log");
            CmdResult startCmd = docker(List.of("start", containerId), null, 60, startOut, startErr, 64 * 1024);
            redactFileIfExists(startOut, token);
            redactFileIfExists(startErr, token);
            if (startCmd.exitCode != 0) {
                errorCode = "CONTAINER_START_FAILED";
                errorMessage = redact(startCmd.stderr.trim(), token);
                boolean[] removed = cleanupContainerAndVolume(containerId, volumeName, executionId, ctx);
                containerRemoved = removed[0];
                volumeRemoved = removed[1];
                return finish(request, SandboxStatus.START_FAILED, null, started, "", errorMessage, List.of(), null, imageDigest,
                        null, false, List.of(), List.of(), false, false, false, containerRemoved, volumeRemoved, errorCode, errorMessage, token, v.bundleDigest(), "",
                        attributionFor(request, v, null));
            }

            // 4. Poll state until exit, handling wall-clock timeout and cancellation.
            long deadlineNanos = started + Duration.ofSeconds(request.runtime().wallTimeoutSeconds()).toNanos();
            boolean stopIssued = false;
            DockerState state = inspectContainerState(containerId);
            while (state.running) {
                if (ctx.cancelled.get() || System.nanoTime() - deadlineNanos >= 0L) {
                    if (!ctx.cancelled.get()) {
                        timedOut = true;
                    }
                    if (!stopIssued) {
                        stopIssued = true;
                        ctx.terminalLock.lock();
                        try {
                            if (!ctx.containerRemoved.get()) {
                                performStopThenKill(containerId);
                            }
                        } finally {
                            ctx.terminalLock.unlock();
                        }
                    }
                }
                try {
                    Thread.sleep(config.pollIntervalMillis());
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    ctx.cancelled.set(true);
                }
                state = inspectContainerState(containerId);
            }
            exitCode = state.exitCode;
            oomKilled = state.oomKilled;

            // 5. Capture logs (bounded archive + tails) and inspect metadata before removal.
            Path stdoutFile = archiveDir.resolve("stdout.log");
            Path stderrFile = archiveDir.resolve("stderr.log");
            int maxArchiveBytes = SandboxRunnerConfig.DEFAULT_MAX_LOG_BYTES * 16; // 4 MiB
            docker(List.of("logs", containerId), null, 60, stdoutFile, stderrFile, maxArchiveBytes);
            String fullStdout = readBoundedUtf8(stdoutFile, maxArchiveBytes, token);
            String fullStderr = readBoundedUtf8(stderrFile, maxArchiveBytes, token);
            writeRedacted(stdoutFile, fullStdout, token);
            writeRedacted(stderrFile, fullStderr, token);
            stdout = tail(fullStdout, config.maxLogBytes());
            stderr = tail(fullStderr, config.maxLogBytes());
            CmdResult inspect = docker(List.of("inspect", containerId), null, 30, null, null, 8 * 1024 * 1024);
            if (inspect.exitCode == 0) {
                writeRedacted(archiveDir.resolve("container-inspect.json"), inspect.stdout, token);
            }

            // 6. Collect files from the per-execution volume before deleting anything.
            Path stage = archiveDir.resolve("workspace-run");
            deleteRecursively(stage);
            Files.createDirectories(stage);
            CmdResult cp = docker(List.of("cp", containerId + ":" + CONTAINER_RUN_DIR + "/.", stage.toString()), null, 120, null, null, 0);
            if (cp.exitCode != 0) {
                System.err.println("[SandboxRunner] artifact collection failed executionId=" + executionId
                        + " stderr=" + redact(cp.stderr.trim(), token));
            }
            artifacts = collectArtifacts(stage, request.runtime().dshHomeSubdir());
            Path meta = stage.resolve("run-meta.json");
            JsonNode metaNode = null;
            String metaJson = readSmallRegularFile(meta, 64 * 1024);
            if (metaJson != null) {
                try {
                    metaNode = mapper.readTree(metaJson);
                    JsonNode pkg = metaNode.path("dshPackageVersion");
                    if (pkg.isString() && !pkg.asText().isBlank()) {
                        observedDshVersion = pkg.asText();
                    }
                } catch (Exception ignored) {
                    // keep null; archived run-meta.json still available
                }
            }
            containerPaperBehaviorSha256 = readContainerPaperBehaviorSha256(stage, metaNode);
            String containerIndexJsSha256 = readContainerAttributionField(stage, metaNode, "indexJsPath");
            String containerBundleDigest = metaNode != null && metaNode.path("bundleDigestLocal").isString()
                    ? metaNode.path("bundleDigestLocal").asText() : null;

            // 7. Parse DSH NDJSON from the already-loaded redacted stdout.
            List<String> skillNames = new ArrayList<>();
            List<SandboxExecutionResult.SandboxToolCall> calls = new ArrayList<>();
            boolean[] skillCalled = new boolean[]{false};
            NdjsonSummary nd = parseNdjson(fullStdout, skillCalled, skillNames, calls);
            answerText = nd.answerText;
            sessionId = nd.sessionId;
            skillToolCalled = skillCalled[0];
            skillsLoaded = List.copyOf(skillNames);
            toolCalls = List.copyOf(calls);

            // 8. Terminal status classification.
            if (ctx.cancelled.get()) {
                status = SandboxStatus.CANCELLED;
            } else if (timedOut) {
                status = SandboxStatus.TIMED_OUT;
            } else if (oomKilled || (exitCode != null && exitCode == 137 && !"probe-crash".equals(v.mode()))) {
                status = SandboxStatus.OOM;
            } else if (exitCode != null && exitCode == 0) {
                status = SandboxStatus.SUCCEEDED;
            } else {
                status = SandboxStatus.NON_ZERO_EXIT;
            }
            // R05 attribution gate: candidate bind mount must expose exactly the host-verified
            // paper-behavior.md (and index.js / bundleDigestLocal when reported). Fail closed while preserving logs.
            boolean paperMismatch = attributionMismatch(true, v.hostPaperBehaviorSha256(), containerPaperBehaviorSha256);
            boolean indexMismatch = v.hostIndexJsSha256() != null && containerIndexJsSha256 != null
                    && !v.hostIndexJsSha256().equals(containerIndexJsSha256);
            boolean digestMismatch = containerBundleDigest != null && !containerBundleDigest.isBlank()
                    && !v.bundleDigest().equals(containerBundleDigest);
            if (v.bundleHostBindSource() != null && status != SandboxStatus.CANCELLED
                    && (paperMismatch || indexMismatch || digestMismatch)) {
                status = SandboxStatus.START_FAILED;
                errorCode = "BUNDLE_DIGEST_MISMATCH";
                errorMessage = "BUNDLE_ATTRIBUTION_MISMATCH: container paper-behavior.md sha256="
                        + (containerPaperBehaviorSha256 == null ? "missing" : containerPaperBehaviorSha256)
                        + " expected=" + (v.hostPaperBehaviorSha256() == null ? "missing" : v.hostPaperBehaviorSha256())
                        + " bundleDigest=" + v.bundleDigest()
                        + (indexMismatch ? " indexJsMismatch=true" : "")
                        + (digestMismatch ? " containerBundleDigest=" + containerBundleDigest : "");
            }
        } catch (Exception e) {
            errorCode = "RUNNER_INTERNAL_ERROR";
            errorMessage = redact(String.valueOf(e.getMessage()), token);
            if (status == SandboxStatus.START_FAILED) {
                System.err.println("[SandboxRunner] execution failed executionId=" + executionId + " error=" + errorMessage);
            }
        } finally {
            if (containerCreated || volumeCreated) {
                boolean[] removed = cleanupContainerAndVolume(containerCreated ? containerId : null, volumeName, executionId, ctx);
                containerRemoved = removed[0];
                volumeRemoved = removed[1];
            } else {
                containerRemoved = true;
                volumeRemoved = true;
            }
        }
        return finish(request, status, exitCode, started, stdout, stderr, artifacts, observedDshVersion, imageDigest,
                sessionId, skillToolCalled, skillsLoaded, toolCalls, oomKilled, timedOut, ctx.cancelled.get(),
                containerRemoved, volumeRemoved, errorCode, errorMessage, token, v.bundleDigest(), answerText,
                attributionFor(request, v, containerPaperBehaviorSha256));
    }

    private void addExtraLabels(List<String> args) {
        for (Map.Entry<String, String> e : config.extraSandboxLabels().entrySet()) {
            args.add("--label");
            args.add(e.getKey() + "=" + e.getValue());
        }
    }

    private List<String> buildCreateArgs(SandboxExecutionRequest request, Validated v, String containerName, String volumeName) {
        SandboxExecutionRequest.RuntimeSpec rt = request.runtime();
        SandboxExecutionRequest.ModelSpec model = request.model();
        SandboxExecutionRequest.InputSpec input = request.input();
        List<String> a = new ArrayList<>();
        a.add("create");
        a.add("--name"); a.add(containerName);
        a.add("--network"); a.add(config.sandboxNetwork());
        a.add("--read-only");
        a.add("--tmpfs"); a.add("/tmp:rw,noexec,nosuid,size=" + config.tmpfsSizeMb() + "m");
        a.add("--cap-drop=ALL");
        a.add("--security-opt=no-new-privileges");
        a.add("--cpus"); a.add(formatCpus(rt.cpus()));
        a.add("--memory"); a.add(rt.memoryMb() + "m");
        a.add("--memory-swap"); a.add(rt.memoryMb() + "m");
        a.add("--pids-limit"); a.add(Integer.toString(SandboxRunnerConfig.DEFAULT_PIDS_LIMIT));
        a.add("--user"); a.add(SandboxRunnerConfig.DEFAULT_USER);
        a.add("--workdir"); a.add("/workspace");
        a.add("--mount"); a.add("type=volume,source=" + volumeName + ",target=" + CONTAINER_RUN_DIR);
        a.add("--mount"); a.add("type=bind,source=" + v.corpusBindSource() + ",target=" + CONTAINER_CORPUS_MOUNT + ",readonly");
        a.addAll(bundleMountArgs(v.bundleHostBindSource()));
        a.add("--label"); a.add(LABEL_SANDBOX + "=true");
        a.add("--label"); a.add(LABEL_EXECUTION_ID + "=" + request.executionId());
        a.add("--label"); a.add(LABEL_EPOCH + "=" + request.epoch());
        addExtraLabels(a);
        a.add("--env"); a.add("DSH_HOME=" + CONTAINER_RUN_DIR + "/" + rt.dshHomeSubdir());
        a.add("--env"); a.add("TMPDIR=" + CONTAINER_RUN_DIR + "/.tmp");
        a.add("--env"); a.add("DSH_TELEMETRY_MODE=OFF");
        a.add("--env"); a.add("DSH_VERSION_EXPECTED=" + LOCKED_DSH_VERSION);
        a.add("--env"); a.add("PAPER_AGENT_MODE=" + v.mode());
        a.add("--env"); a.add("PAPER_AGENT_CASE_ID=" + input.caseId());
        a.add("--env"); a.add("PAPER_AGENT_DSH_HOME_SUBDIR=" + rt.dshHomeSubdir());
        a.add("--env"); a.add("PAPER_AGENT_MODEL_ID=" + model.modelId());
        a.add("--env"); a.add("PAPER_AGENT_CHANNEL_ENDPOINT=" + model.channelEndpoint());
        a.add("--env"); a.add("PAPER_AGENT_PROMPT=" + v.prompt());
        a.add("--env"); a.add("PAPER_AGENT_OVERLAY_YML=" + v.overlayYaml());
        a.add("--env"); a.add("PAPER_AGENT_PROBE_INDEX_SHA256=" + sha256File(v.corpusWikiReal().resolve("index.md")));
        // Token is never placed in argv or overlay text: docker CLI inherits it from the environment.
        a.add("--env"); a.add("PAPER_AGENT_CHANNEL_TOKEN");
        a.add(config.sandboxImageRef());
        return a;
    }

    /**
     * Builds the extra {@code --mount} arguments that overlay the image-baked bundle with a
     * read-only candidate bind mount. Returns an empty list for baked runs (no behavior change).
     */
    static List<String> bundleMountArgs(String hostBindSourceNormalized) {
        if (hostBindSourceNormalized == null || hostBindSourceNormalized.isBlank()) {
            return List.of();
        }
        return List.of("--mount", "type=bind,source=" + hostBindSourceNormalized
                + ",target=" + CONTAINER_BUNDLE_MOUNT + ",readonly");
    }

    private static String formatCpus(double cpus) {
        if (cpus == Math.rint(cpus)) {
            return Long.toString((long) cpus);
        }
        return Double.toString(cpus);
    }

    private static String tail(String value, int maxBytes) {
        if (value == null) {
            return "";
        }
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length <= maxBytes) {
            return value;
        }
        int start = bytes.length - maxBytes;
        while (start < bytes.length && (bytes[start] & 0xC0) == 0x80) {
            start++;
        }
        return new String(bytes, start, bytes.length - start, StandardCharsets.UTF_8);
    }

    private SandboxExecutionResult finish(SandboxExecutionRequest request, SandboxStatus status, Integer exitCode,
                                          long startedNanos, String stdout, String stderr,
                                          List<SandboxExecutionResult.SandboxArtifact> artifacts, String dshVersion,
                                          String imageDigest, String sessionId, boolean skillToolCalled,
                                          List<String> skillsLoaded, List<SandboxExecutionResult.SandboxToolCall> toolCalls,
                                          boolean oomKilled, boolean timedOut, boolean cancelled, boolean containerRemoved,
                                          boolean volumeRemoved, String errorCode, String errorMessage, String token,
                                          String bundleDigest, String answerText, Map<String, Object> bundleAttribution) {
        long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedNanos);
        SandboxExecutionResult result = new SandboxExecutionResult(
                request.executionId(), request.epoch(), status, exitCode, durationMs, answerText == null ? "" : answerText,
                stdout, stderr, List.copyOf(artifacts), dshVersion, imageDigest, bundleDigest, request.corpusRev(),
                request.model().modelDeploymentId(), sessionId, skillToolCalled, List.copyOf(skillsLoaded),
                List.copyOf(toolCalls), oomKilled, timedOut, cancelled, containerRemoved, volumeRemoved,
                Paths.get(config.artifactCollectDir()).resolve(request.executionId()).toAbsolutePath().normalize().toString(),
                errorCode, errorMessage, bundleAttribution);
        Path archiveDir = Paths.get(config.artifactCollectDir()).resolve(request.executionId()).toAbsolutePath().normalize();
        try {
            Files.createDirectories(archiveDir);
            String json = mapper.writerWithDefaultPrettyPrinter().writeValueAsString(result);
            writeRedacted(archiveDir.resolve("result.json"), json, token);
        } catch (Exception e) {
            System.err.println("[SandboxRunner] failed to archive result for executionId=" + request.executionId() + ": " + e.getMessage());
        }
        return result;
    }

    private record NdjsonSummary(String answerText, String sessionId) {}

    private NdjsonSummary parseNdjson(String source, boolean[] skillCalled, List<String> skillNames,
                                      List<SandboxExecutionResult.SandboxToolCall> calls) {
        String answer = "";
        String session = null;
        String lastText = "";
        for (String line : source.split("\\R")) {
            String trimmed = line.trim();
            if (trimmed.isEmpty() || !trimmed.startsWith("{")) {
                continue;
            }
            try {
                JsonNode node = mapper.readTree(trimmed);
                String type = node.path("type").asText("");
                switch (type) {
                    case "session" -> {
                        String sid = node.path("sessionId").asText("");
                        if (!sid.isEmpty()) {
                            session = sid;
                        }
                    }
                    case "text" -> {
                        String text = node.path("text").asText("");
                        if (!text.isEmpty()) {
                            lastText = text;
                        }
                    }
                    case "tool_call" -> {
                        String tool = node.path("tool").asText("");
                        JsonNode input = node.path("input");
                        String inputJson = input.isMissingNode() ? "{}" : mapper.writeValueAsString(input);
                        calls.add(new SandboxExecutionResult.SandboxToolCall(tool, inputJson));
                        if ("skill".equals(tool)) {
                            skillCalled[0] = true;
                            String name = input.path("name").asText("");
                            if (!name.isEmpty() && !skillNames.contains(name)) {
                                skillNames.add(name);
                            }
                        }
                    }
                    case "final" -> {
                        String sid = node.path("sessionId").asText("");
                        if (!sid.isEmpty()) {
                            session = sid;
                        }
                        String text = node.path("text").asText("");
                        if (!text.isEmpty()) {
                            answer = text;
                        }
                    }
                    default -> { }
                }
            } catch (Exception ignored) {
                // non-JSON lines (diagnostics) are ignored
            }
        }
        if (answer.isEmpty() && !lastText.isEmpty()) {
            answer = lastText;
        }
        return new NdjsonSummary(answer, session);
    }

    // ------------------------------------------------------------------
    // Container state / cleanup
    // ------------------------------------------------------------------

    private record DockerState(boolean running, Integer exitCode, boolean oomKilled, String status) {}

    private DockerState inspectContainerState(String containerId) {
        CmdResult r = docker(List.of("inspect", "--format", "{{json .State}}", containerId), null, 30, null, null, 0);
        if (r.exitCode != 0) {
            return new DockerState(false, null, false, "missing");
        }
        try {
            JsonNode s = mapper.readTree(r.stdout.trim());
            boolean running = s.path("Running").asBoolean(false);
            Integer code = s.path("ExitCode").isNumber() ? s.path("ExitCode").asInt() : null;
            boolean oom = s.path("OOMKilled").asBoolean(false);
            return new DockerState(running, code, oom, s.path("Status").asText(""));
        } catch (Exception e) {
            return new DockerState(false, null, false, "unparseable");
        }
    }

    private void performStopThenKill(String containerId) {
        docker(List.of("stop", "-t", Integer.toString(config.killGraceSeconds()), containerId), null,
                config.killGraceSeconds() + 30, null, null, 0);
        for (int attempt = 1; attempt <= 2; attempt++) {
            DockerState state = inspectContainerState(containerId);
            if (!state.running) {
                break;
            }
            docker(List.of("kill", containerId), null, 20, null, null, 0);
            if (attempt == 1) sleepQuietly(200L);
        }
    }

    /**
     * Removes the container (if any) then the volume, with bounded retries and error logs that
     * carry the executionId and never contain credentials.
     */
    private boolean[] cleanupContainerAndVolume(String containerId, String volumeName, String executionId, ActiveExecution ctx) {
        boolean containerRemoved = false;
        boolean volumeRemoved = false;
        if (containerId != null && !containerId.isBlank()) {
            ctx.terminalLock.lock();
            try {
                if (!ctx.containerRemoved.get()) {
                    for (int attempt = 1; attempt <= 3; attempt++) {
                        docker(List.of("rm", "-f", containerId), null, 30, null, null, 0);
                        CmdResult check = docker(List.of("inspect", "--format", "{{.Id}}", containerId), null, 15, null, null, 0);
                        if (check.exitCode != 0) {
                            containerRemoved = true;
                            ctx.containerRemoved.set(true);
                            break;
                        }
                        System.err.println("[SandboxRunner] container removal attempt " + attempt + " failed executionId=" + executionId);
                        sleepQuietly(200L * attempt);
                    }
                } else {
                    containerRemoved = true;
                }
            } finally {
                ctx.terminalLock.unlock();
            }
        } else {
            containerRemoved = true;
        }
        if (containerRemoved && volumeName != null) {
            for (int attempt = 1; attempt <= 3; attempt++) {
                CmdResult check = docker(List.of("volume", "inspect", "--format", "{{.Name}}", volumeName), null, 15, null, null, 0);
                if (check.exitCode != 0) {
                    volumeRemoved = true;
                    break;
                }
                CmdResult rm = docker(List.of("volume", "rm", volumeName), null, 30, null, null, 0);
                CmdResult after = docker(List.of("volume", "inspect", "--format", "{{.Name}}", volumeName), null, 15, null, null, 0);
                if (after.exitCode != 0) {
                    volumeRemoved = true;
                    break;
                }
                System.err.println("[SandboxRunner] volume removal attempt " + attempt + " failed executionId=" + executionId
                        + " stderr=" + rm.stderr.trim());
                sleepQuietly(200L * attempt);
            }
        }
        return new boolean[]{containerRemoved, volumeRemoved};
    }

    private interface ActiveMatcher {
        boolean isActive(String executionId, long epoch);
    }

    private int cleanupInternal(ActiveMatcher matcher) {
        CmdResult list = docker(List.of("ps", "-aq", "--filter", "label=" + LABEL_SANDBOX + "=true"), null, 30, null, null, 0);
        if (list.exitCode != 0) {
            throw new IllegalStateException("docker ps failed during orphan cleanup: " + list.stderr.trim());
        }
        int removed = 0;
        List<String> failures = new ArrayList<>();
        for (String line : list.stdout.split("\\R")) {
            String id = line.trim();
            if (id.isEmpty()) {
                continue;
            }
            CmdResult inspect = docker(List.of("inspect", "--format", "{{json .Config.Labels}}", id), null, 20, null, null, 0);
            if (inspect.exitCode != 0) {
                continue;
            }
            JsonNode labels;
            try {
                labels = mapper.readTree(inspect.stdout.trim());
            } catch (Exception e) {
                continue;
            }
            if (!labels.isObject() || !"true".equals(labels.path(LABEL_SANDBOX).asText(""))
                    || !labels.has(LABEL_EXECUTION_ID) || !labels.has(LABEL_EPOCH)) {
                continue;
            }
            String executionId = labels.path(LABEL_EXECUTION_ID).asText("");
            long epoch;
            try {
                epoch = Long.parseLong(labels.path(LABEL_EPOCH).asText(""));
            } catch (NumberFormatException e) {
                continue;
            }
            if (executionId.isBlank() || !SAFE_ID.matcher(executionId).matches() || matcher.isActive(executionId, epoch)) {
                continue;
            }
            docker(List.of("stop", "-t", Integer.toString(config.killGraceSeconds()), id), null, config.killGraceSeconds() + 30, null, null, 0);
            boolean gone = false;
            for (int attempt = 1; attempt <= 3; attempt++) {
                docker(List.of("rm", "-f", id), null, 30, null, null, 0);
                CmdResult check = docker(List.of("inspect", "--format", "{{.Id}}", id), null, 15, null, null, 0);
                if (check.exitCode != 0) {
                    gone = true;
                    break;
                }
                System.err.println("[SandboxRunner] orphan container removal attempt " + attempt + " failed executionId=" + executionId);
                sleepQuietly(200L * attempt);
            }
            if (gone) {
                removed++;
                cleanupOrphanVolume(executionId, epoch);
            } else {
                failures.add(executionId);
                System.err.println("[SandboxRunner] orphan container could not be removed executionId=" + executionId);
            }
        }
        if (!failures.isEmpty()) {
            throw new IllegalStateException("failed to remove orphan sandbox containers for executionIds=" + failures);
        }
        return removed;
    }

    private void cleanupOrphanVolume(String executionId, long epoch) {
        String volumeName = config.volumeNamePrefix() + executionId;
        CmdResult inspect = docker(List.of("volume", "inspect", volumeName), null, 15, null, null, 0);
        if (inspect.exitCode != 0) {
            return;
        }
        try {
            JsonNode root = mapper.readTree(inspect.stdout);
            if (!root.isArray() || root.isEmpty()) {
                return;
            }
            JsonNode labels = root.get(0).path("Labels");
            if (!"true".equals(labels.path(LABEL_SANDBOX).asText(""))
                    || !executionId.equals(labels.path(LABEL_EXECUTION_ID).asText(""))
                    || !Long.toString(epoch).equals(labels.path(LABEL_EPOCH).asText(""))) {
                return;
            }
        } catch (Exception e) {
            return;
        }
        CmdResult rm = docker(List.of("volume", "rm", volumeName), null, 30, null, null, 0);
        if (rm.exitCode != 0) {
            System.err.println("[SandboxRunner] orphan volume removal failed executionId=" + executionId + " stderr=" + rm.stderr.trim());
        }
    }

    // ------------------------------------------------------------------
    // Artifacts
    // ------------------------------------------------------------------

    private List<SandboxExecutionResult.SandboxArtifact> collectArtifacts(Path stage, String dshHomeSubdir) {
        List<SandboxExecutionResult.SandboxArtifact> out = new ArrayList<>();
        if (!Files.isDirectory(stage)) {
            return out;
        }
        try {
            Files.walkFileTree(stage, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                    String rel = stage.relativize(file).toString().replace('\\', '/');
                    if (!attrs.isRegularFile() || Files.isSymbolicLink(file)) {
                        return FileVisitResult.CONTINUE;
                    }
                    String first = rel.contains("/") ? rel.substring(0, rel.indexOf('/')) : rel;
                    if (first.equals(dshHomeSubdir) || SYSTEM_DIRS.contains(first) || SYSTEM_FILES.contains(rel)) {
                        return FileVisitResult.CONTINUE;
                    }
                    out.add(new SandboxExecutionResult.SandboxArtifact(rel, attrs.size(), sha256File(file),
                            file.toAbsolutePath().toString()));
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (IOException e) {
            System.err.println("[SandboxRunner] artifact walk failed for " + stage + ": " + e.getMessage());
        }
        out.sort((a, b) -> a.relativePath().compareTo(b.relativePath()));
        return out;
    }

    private static void deleteRecursively(Path path) {
        if (path == null || !Files.exists(path)) {
            return;
        }
        try {
            Files.walkFileTree(path, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                    Files.deleteIfExists(file);
                    return FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult postVisitDirectory(Path dir, IOException exc) throws IOException {
                    Files.deleteIfExists(dir);
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (IOException e) {
            System.err.println("[SandboxRunner] could not clear staging dir " + path + ": " + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Bundle digest (canonical algorithm shared with scripts/prepare-bundle.py)
    // ------------------------------------------------------------------

    /**
     * Computes the deterministic bundle digest: regular files under {@code bundleDir} sorted by
     * relative POSIX path (UTF-8 bytewise); SHA-256 over each
     * {@code relativePath + "\0" + sha256hex(file) + "\n"}. Delegates to the shared
     * {@link BundleDigests#computeBundleDigest(Path)} implementation.
     */
    public static String computeBundleDigest(Path bundleDir) {
        return BundleDigests.computeBundleDigest(bundleDir);
    }

    private static String sha256File(Path file) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = Files.newInputStream(file)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    md.update(buf, 0, n);
                }
            }
            return HexFormat.of().formatHex(md.digest());
        } catch (IOException | NoSuchAlgorithmException e) {
            throw new IllegalStateException("cannot hash " + file, e);
        }
    }

    /**
     * Builds the immutable attribution map stored in {@link SandboxExecutionResult#bundleAttribution()}.
     * In baked mode without a Worker-local {@code bundleDir} the host-side paper-behavior hash falls
     * back to the hash measured inside the container.
     */
    static Map<String, Object> buildBundleAttribution(String bundleDigest, String evalImageDigest, boolean bindReadonly,
                                                      String hostPaperBehaviorSha256, String hostIndexJsSha256,
                                                      String containerPaperBehaviorSha256) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("bundleDigest", bundleDigest);
        m.put("evalImageDigest", evalImageDigest);
        m.put("bundleMountMode", bindReadonly ? "bind-readonly" : "baked");
        String paper = hostPaperBehaviorSha256;
        if (!bindReadonly && (paper == null || paper.isBlank())) {
            paper = containerPaperBehaviorSha256;
        }
        m.put("paperBehaviorSha256", paper);
        m.put("indexJsSha256", hostIndexJsSha256);
        m.put("containerPaperBehaviorSha256", containerPaperBehaviorSha256);
        return Collections.unmodifiableMap(m);
    }

    /** True when candidate bind-readonly mode lacks a matching container-measured paper-behavior.md hash. */
    static boolean attributionMismatch(boolean bindReadonly, String expectedPaperBehaviorSha256,
                                       String containerPaperBehaviorSha256) {
        if (!bindReadonly) {
            return false;
        }
        return containerPaperBehaviorSha256 == null || containerPaperBehaviorSha256.isBlank()
                || expectedPaperBehaviorSha256 == null
                || !expectedPaperBehaviorSha256.equals(containerPaperBehaviorSha256);
    }

    private static Map<String, Object> attributionFor(SandboxExecutionRequest request, Validated v,
                                                       String containerPaperBehaviorSha256) {
        return buildBundleAttribution(v.bundleDigest(), request.evalImageDigest(), v.bundleHostBindSource() != null,
                v.hostPaperBehaviorSha256(), v.hostIndexJsSha256(), containerPaperBehaviorSha256);
    }

    /**
     * Reads the container-measured paper-behavior.md sha256 from run-meta.json (preferred) or from
     * the standalone {@code bundle-attribution.json} copied from {@code /workspace/run}.
     */
    private String readContainerPaperBehaviorSha256(Path stage, JsonNode metaNode) {
        return readContainerAttributionField(stage, metaNode, "paperBehaviorPath");
    }

    private String readContainerAttributionField(Path stage, JsonNode metaNode, String fieldName) {
        if (metaNode != null) {
            JsonNode attr = metaNode.path("bundleAttribution");
            if (attr.isObject()) {
                JsonNode value = attr.path(fieldName);
                if (value.isString() && !value.asText().isBlank()) {
                    return value.asText();
                }
            }
        }
        Path file = stage.resolve(BUNDLE_ATTRIBUTION_FILE);
        String json = readSmallRegularFile(file, 64 * 1024);
        if (json != null) {
            try {
                JsonNode attr = mapper.readTree(json);
                JsonNode value = attr.path(fieldName);
                if (value.isString() && !value.asText().isBlank()) {
                    return value.asText();
                }
            } catch (Exception ignored) {
                // attribution missing/unparseable; candidate mode fails closed below
            }
        }
        return null;
    }

    private static String readSmallRegularFile(Path file, int maxBytes) {
        try {
            if (file == null || Files.isSymbolicLink(file) || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
                return null;
            }
            if (Files.size(file) > maxBytes) {
                return null;
            }
            try (InputStream in = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                byte[] bytes = in.readNBytes(maxBytes + 1);
                if (bytes.length > maxBytes) return null;
                return new String(bytes, StandardCharsets.UTF_8);
            }
        } catch (IOException ignored) {
            return null;
        }
    }

    private static String readBoundedUtf8(Path file, int maxBytes, String token) {
        if (file == null || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            return "";
        }
        try (InputStream in = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
            byte[] bytes = in.readNBytes(maxBytes);
            return redact(new String(bytes, StandardCharsets.UTF_8), token);
        } catch (IOException e) {
            return "";
        }
    }

    private static void redactFileIfExists(Path file, String token) {
        if (file == null || token == null || token.isEmpty() || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        try {
            String text = readBoundedUtf8(file, 256 * 1024, token);
            Files.writeString(file, text, StandardCharsets.UTF_8);
        } catch (IOException ignored) {
            // best-effort archive redaction
        }
    }

    private static void writeRedacted(Path file, String content, String token) {
        try {
            Files.writeString(file, redact(content, token), StandardCharsets.UTF_8);
        } catch (IOException e) {
            System.err.println("[SandboxRunner] failed to write archive " + file + ": " + e.getMessage());
        }
    }

    private static String redact(String value, String token) {
        if (value == null) {
            return "";
        }
        if (token == null || token.isEmpty()) {
            return value;
        }
        return value.replace(token, "***REDACTED***");
    }

    // ------------------------------------------------------------------
    // Docker CLI process helper
    // ------------------------------------------------------------------

    private record CmdResult(int exitCode, String stdout, String stderr, boolean timedOut) {}

    private String resolveDockerBinary(SandboxRunnerConfig cfg) {
        if (cfg.dockerBinary() != null) {
            return cfg.dockerBinary();
        }
        String env = System.getenv("PA_DOCKER_BINARY");
        if (env != null && !env.isBlank()) {
            return env.trim();
        }
        for (String candidate : List.of("/snap/bin/docker", "/usr/bin/docker", "/usr/local/bin/docker")) {
            if (Files.isExecutable(Paths.get(candidate))) {
                return candidate;
            }
        }
        return "docker";
    }

    private CmdResult docker(List<String> args, Map<String, String> extraEnv, int timeoutSeconds,
                             Path stdoutArchive, Path stderrArchive, int tailBytes) {
        List<String> cmd = new ArrayList<>(args.size() + 1);
        cmd.add(dockerBinary);
        cmd.addAll(args);
        ProcessBuilder pb = new ProcessBuilder(cmd);
        Map<String, String> env = pb.environment();
        String path = env.getOrDefault("PATH", "/usr/local/bin:/usr/bin:/bin");
        if (!path.contains("/snap/bin")) {
            env.put("PATH", "/snap/bin:/usr/local/bin:/usr/bin:/bin:" + path);
        }
        if (extraEnv != null) {
            for (Map.Entry<String, String> e : extraEnv.entrySet()) {
                if (e.getValue() != null) {
                    env.put(e.getKey(), e.getValue());
                }
            }
        }
        Process process;
        try {
            process = pb.start();
        } catch (IOException e) {
            return new CmdResult(127, "", "cannot start docker CLI (" + dockerBinary + "): " + e.getMessage(), false);
        }
        int effectiveTail = tailBytes > 0 ? tailBytes : 8 * 1024 * 1024;
        TailCollector outCollector = new TailCollector(effectiveTail);
        TailCollector errCollector = new TailCollector(effectiveTail);
        Thread tOut = new Thread(() -> pump(process.getInputStream(), outCollector, stdoutArchive), "docker-stdout");
        Thread tErr = new Thread(() -> pump(process.getErrorStream(), errCollector, stderrArchive), "docker-stderr");
        tOut.setDaemon(true);
        tErr.setDaemon(true);
        tOut.start();
        tErr.start();
        boolean finished;
        try {
            finished = process.waitFor(Math.max(1, timeoutSeconds), TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            finished = false;
        }
        if (!finished) {
            process.destroyForcibly();
            try {
                process.waitFor(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        try {
            tOut.join(5000);
            tErr.join(5000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        int exit = finished && !process.isAlive() ? process.exitValue() : -1;
        return new CmdResult(exit, outCollector.text(), errCollector.text(), !finished);
    }

    private static void pump(InputStream in, TailCollector collector, Path archive) {
        OutputStream fileOut = null;
        try {
            if (archive != null) {
                try {
                    Files.createDirectories(archive.getParent());
                    fileOut = Files.newOutputStream(archive);
                } catch (IOException e) {
                    System.err.println("[SandboxRunner] cannot open command archive " + archive + ": " + e.getMessage());
                }
            }
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                collector.append(buf, 0, n);
                if (fileOut != null) {
                    fileOut.write(buf, 0, n);
                }
            }
        } catch (IOException ignored) {
            // process ended
        } finally {
            if (fileOut != null) {
                try {
                    fileOut.close();
                } catch (IOException ignored) {
                    // ignore
                }
            }
        }
    }

    /** Bounded tail buffer for process output. */
    private static final class TailCollector {
        private final int maxBytes;
        private final ArrayDeque<byte[]> chunks = new ArrayDeque<>();
        private int total;

        TailCollector(int maxBytes) {
            this.maxBytes = Math.max(0, maxBytes);
        }

        synchronized void append(byte[] data, int off, int len) {
            if (maxBytes == 0 || len <= 0) {
                return;
            }
            if (len >= maxBytes) {
                chunks.clear();
                chunks.addLast(Arrays.copyOfRange(data, off + len - maxBytes, off + len));
                total = maxBytes;
                return;
            }
            chunks.addLast(Arrays.copyOfRange(data, off, off + len));
            total += len;
            while (total > maxBytes) {
                byte[] head = chunks.peekFirst();
                int excess = total - maxBytes;
                if (head.length <= excess) {
                    chunks.removeFirst();
                    total -= head.length;
                } else {
                    chunks.removeFirst();
                    chunks.addFirst(Arrays.copyOfRange(head, excess, head.length));
                    total -= excess;
                }
            }
        }

        synchronized String text() {
            byte[] joined = new byte[total];
            int pos = 0;
            for (byte[] c : chunks) {
                System.arraycopy(c, 0, joined, pos, c.length);
                pos += c.length;
            }
            int start = 0;
            while (start < joined.length && (joined[start] & 0xC0) == 0x80) {
                start++;
            }
            return new String(joined, start, joined.length - start, StandardCharsets.UTF_8);
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static final class ActiveExecution {
        final String executionId;
        final long epoch;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final AtomicBoolean containerRemoved = new AtomicBoolean(false);
        final ReentrantLock terminalLock = new ReentrantLock();
        volatile String containerId;

        ActiveExecution(String executionId, long epoch) {
            this.executionId = executionId;
            this.epoch = epoch;
        }
    }
}
