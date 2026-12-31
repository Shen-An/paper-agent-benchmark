package org.paperagent.worker;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Function;

/** Immutable environment-backed configuration for the standalone benchmark worker. */
public record WorkerConfig(
        String platformBaseUrl,
        String workerToken,
        String workerId,
        long pollIntervalMs,
        int leaseSeconds,
        int heartbeatSeconds,
        int maxConcurrentSandboxes,
        String modelRelayEndpoint,
        String modelRelayBindHost,
        int modelRelayPort,
        Set<String> modelAllowedHosts,
        String corpusStoreDir,
        String corpusStoreHostDir,
        String artifactCollectDir,
        String s3Endpoint,
        String s3Region,
        String s3Bucket,
        String s3AccessKey,
        String s3SecretKey,
        String sandboxImageRef,
        String sandboxNetwork,
        List<String> claimPurposes,
        String executionIdPrefix,
        boolean orphanCleanupEnabled,
        String bundleStoreDir,
        String bundleStoreHostDir,
        int bundleCacheMax
) {
    /** R04 25-arg constructor compatibility overload. */
    public WorkerConfig(String platformBaseUrl, String workerToken, String workerId, long pollIntervalMs,
                        int leaseSeconds, int heartbeatSeconds, int maxConcurrentSandboxes,
                        String modelRelayEndpoint, String modelRelayBindHost, int modelRelayPort,
                        Set<String> modelAllowedHosts, String corpusStoreDir, String corpusStoreHostDir,
                        String artifactCollectDir, String s3Endpoint, String s3Region, String s3Bucket,
                        String s3AccessKey, String s3SecretKey, String sandboxImageRef, String sandboxNetwork,
                        List<String> claimPurposes, String executionIdPrefix, boolean orphanCleanupEnabled) {
        this(platformBaseUrl, workerToken, workerId, pollIntervalMs, leaseSeconds, heartbeatSeconds,
                maxConcurrentSandboxes, modelRelayEndpoint, modelRelayBindHost, modelRelayPort, modelAllowedHosts,
                corpusStoreDir, corpusStoreHostDir, artifactCollectDir, s3Endpoint, s3Region, s3Bucket,
                s3AccessKey, s3SecretKey, sandboxImageRef, sandboxNetwork,
                claimPurposes, executionIdPrefix, orphanCleanupEnabled,
                "/var/lib/pa-worker/bundles", "/var/lib/paper-agent/bundles", 64);
    }
    /** Backward-compatible constructor for pre-R04 callers/tests: REGRESSION only, default prefix, cleanup on. */
    public WorkerConfig(String platformBaseUrl, String workerToken, String workerId, long pollIntervalMs,
                        int leaseSeconds, int heartbeatSeconds, int maxConcurrentSandboxes,
                        String modelRelayEndpoint, String modelRelayBindHost, int modelRelayPort,
                        Set<String> modelAllowedHosts, String corpusStoreDir, String corpusStoreHostDir,
                        String artifactCollectDir, String s3Endpoint, String s3Region, String s3Bucket,
                        String s3AccessKey, String s3SecretKey, String sandboxImageRef, String sandboxNetwork) {
        this(platformBaseUrl, workerToken, workerId, pollIntervalMs, leaseSeconds, heartbeatSeconds,
                maxConcurrentSandboxes, modelRelayEndpoint, modelRelayBindHost, modelRelayPort, modelAllowedHosts,
                corpusStoreDir, corpusStoreHostDir, artifactCollectDir, s3Endpoint, s3Region, s3Bucket,
                s3AccessKey, s3SecretKey, sandboxImageRef, sandboxNetwork,
                List.of("REGRESSION"), "ex-", true);
    }

    public static WorkerConfig fromEnvironment() {
        return from(System::getenv);
    }

    public static WorkerConfig from(Function<String, String> env) {
        String token = trim(env.apply("PAPER_AGENT_WORKER_TOKEN"));
        String host;
        try { host = InetAddress.getLocalHost().getHostName(); }
        catch (Exception ex) { host = "local"; }
        String hostsRaw = defaultStr(env.apply("PAPER_AGENT_MODEL_ALLOWED_HOSTS"),
                "model-stub,127.0.0.1,localhost,host.docker.internal");
        Set<String> hosts = new LinkedHashSet<>();
        Arrays.stream(hostsRaw.split(",")).map(String::trim).filter(s -> !s.isEmpty()).forEach(hosts::add);
        return new WorkerConfig(
                defaultStr(env.apply("PAPER_AGENT_PLATFORM_URL"), "http://127.0.0.1:18080").replaceAll("/+$", ""),
                token,
                defaultStr(env.apply("WORKER_ID"), "worker-" + host),
                parseLong(env.apply("WORKER_POLL_INTERVAL_MS"), 3000L),
                (int) parseLong(env.apply("WORKER_LEASE_SECONDS"), 60L),
                (int) parseLong(env.apply("WORKER_HEARTBEAT_INTERVAL_SECONDS"), 15L),
                (int) parseLong(env.apply("WORKER_MAX_CONCURRENT_SANDBOXES"), 2L),
                defaultStr(env.apply("MODEL_RELAY_ENDPOINT"), "http://model-relay:8317/v1"),
                defaultStr(env.apply("MODEL_RELAY_BIND_HOST"), "0.0.0.0"),
                (int) parseLong(env.apply("MODEL_RELAY_PORT"), 8317L),
                Set.copyOf(hosts),
                defaultStr(env.apply("CORPUS_STORE_DIR"), "/corpora"),
                defaultStr(env.apply("CORPUS_STORE_HOST_DIR"), "/var/lib/paper-agent/corpora"),
                defaultStr(env.apply("ARTIFACT_COLLECT_DIR"), "/var/lib/pa-worker/artifacts"),
                defaultStr(env.apply("S3_ENDPOINT"), "http://s3:8333"),
                defaultStr(env.apply("S3_REGION"), "us-east-1"),
                defaultStr(env.apply("S3_BUCKET"), "paper-agent-evidence"),
                defaultStr(env.apply("S3_ACCESS_KEY"), ""),
                defaultStr(env.apply("S3_SECRET_KEY"), ""),
                defaultStr(env.apply("SANDBOX_IMAGE_REF"), "paper-agent-sandbox:0.2.2-rc.5"),
                defaultStr(env.apply("SANDBOX_NETWORK"), "paper-agent-sandbox-net"),
                parsePurposes(env.apply("WORKER_CLAIM_PURPOSES")),
                parseExecutionIdPrefix(env.apply("WORKER_EXECUTION_ID_PREFIX")),
                parseBoolean(env.apply("WORKER_ORPHAN_CLEANUP_ENABLED"), true),
                defaultStr(env.apply("BUNDLE_STORE_DIR"), "/var/lib/pa-worker/bundles"),
                defaultStr(env.apply("BUNDLE_STORE_HOST_DIR"), "/var/lib/paper-agent/bundles"),
                (int) parseLong(env.apply("WORKER_BUNDLE_CACHE_MAX"), 64L)
        );
    }

    private static final Set<String> VALID_PURPOSES = Set.of("REGRESSION", "RSI_TRAIN", "RSI_VAL", "RSI_TEST");

    public static List<String> parsePurposes(String raw) {
        if (raw == null || raw.isBlank()) return List.of("REGRESSION");
        List<String> out = new ArrayList<>();
        for (String part : raw.split(",")) {
            String v = part.trim();
            if (v.isEmpty()) continue;
            if (!VALID_PURPOSES.contains(v)) {
                throw new IllegalArgumentException("Invalid WORKER_CLAIM_PURPOSES entry: " + v
                        + " (allowed: " + VALID_PURPOSES + ")");
            }
            if (!out.contains(v)) out.add(v);
        }
        return out.isEmpty() ? List.of("REGRESSION") : List.copyOf(out);
    }

    public static String parseExecutionIdPrefix(String raw) {
        if (raw == null || raw.isBlank()) return "ex-";
        String v = raw.trim();
        if (!v.matches("[a-z0-9][a-z0-9-]{1,30}-")) {
            throw new IllegalArgumentException("WORKER_EXECUTION_ID_PREFIX must match [a-z0-9][a-z0-9-]{1,30}-");
        }
        return v;
    }

    private static boolean parseBoolean(String raw, boolean fallback) {
        if (raw == null || raw.isBlank()) return fallback;
        String v = raw.trim().toLowerCase();
        if ("true".equals(v) || "1".equals(v) || "yes".equals(v)) return true;
        if ("false".equals(v) || "0".equals(v) || "no".equals(v)) return false;
        return fallback;
    }

    private static long parseLong(String v, long fallback) {
        if (v == null || v.isBlank()) return fallback;
        try { return Long.parseLong(v.trim()); } catch (NumberFormatException ex) { return fallback; }
    }

    private static String defaultStr(String v, String fallback) {
        return v == null || v.isBlank() ? fallback : v.trim();
    }

    private static String trim(String v) { return v == null ? "" : v.trim(); }
}
