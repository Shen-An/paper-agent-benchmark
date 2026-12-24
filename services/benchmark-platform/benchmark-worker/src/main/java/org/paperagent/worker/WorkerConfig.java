package org.paperagent.worker;

import java.net.InetAddress;
import java.util.Arrays;
import java.util.LinkedHashSet;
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
        String sandboxNetwork
) {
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
                defaultStr(env.apply("CORPUS_STORE_HOST_DIR"), "/home/shenan/paper-agent-corpora"),
                defaultStr(env.apply("ARTIFACT_COLLECT_DIR"), "/var/lib/pa-worker/artifacts"),
                defaultStr(env.apply("S3_ENDPOINT"), "http://s3:8333"),
                defaultStr(env.apply("S3_REGION"), "us-east-1"),
                defaultStr(env.apply("S3_BUCKET"), "paper-agent-evidence"),
                defaultStr(env.apply("S3_ACCESS_KEY"), ""),
                defaultStr(env.apply("S3_SECRET_KEY"), ""),
                defaultStr(env.apply("SANDBOX_IMAGE_REF"), "paper-agent-sandbox:0.2.2-rc.5"),
                defaultStr(env.apply("SANDBOX_NETWORK"), "paper-agent-sandbox-net")
        );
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
