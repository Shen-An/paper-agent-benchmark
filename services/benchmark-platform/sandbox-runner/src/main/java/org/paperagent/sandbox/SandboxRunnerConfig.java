package org.paperagent.sandbox;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Configuration of one {@link SandboxRunner}. Build with {@link #builder()}:
 * all fields have production defaults; integration tests override network, label and af
 * artifact directories.
 */
public final class SandboxRunnerConfig {

    public static final String DEFAULT_SANDBOX_IMAGE_REF = "paper-agent-sandbox:0.4.0-rc.2";
    public static final String DEFAULT_SANDBOX_NETWORK = "paper-agent-sandbox-net";
    public static final String DEFAULT_CORPUS_STORE_DIR = "/var/lib/paper-agent/corpora";
    public static final String DEFAULT_ARTIFACT_COLLECT_DIR = "/var/lib/pa-sandbox/artifacts";
    public static final String DEFAULT_BUNDLE_STORE_DIR = "/opt/paper-agent-bundle";
    /** Host-Docker-side directory holding candidate bundle directories ({@code <bundleStoreHostDir>/<digest>}). */
    public static final String DEFAULT_BUNDLE_STORE_HOST_DIR = "/var/lib/paper-agent-bundles";
    public static final double DEFAULT_CPUS = 4.0;
    public static final long DEFAULT_MEMORY_MB = 4096L;
    public static final long HARD_MAX_MEMORY_MB = 8192L;
    public static final double HARD_MAX_CPUS = 4.0;
    public static final int DEFAULT_WALL_TIMEOUT_SECONDS = 600;
    public static final int DEFAULT_KILL_GRACE_SECONDS = 10;
    public static final int DEFAULT_TMPFS_SIZE_MB = 128;
    public static final int DEFAULT_MAX_CONCURRENT_SANDBOXES = 2;
    public static final int DEFAULT_MAX_LOG_BYTES = 256 * 1024;
    public static final int DEFAULT_PIDS_LIMIT = 512;
    public static final String DEFAULT_USER = "10001:10001";

    private static final Pattern PREFIX = Pattern.compile("[a-z0-9][a-z0-9-]{0,40}");
    private static final Set<String> RESERVED_LABELS = Set.of(
            "paper-agent.sandbox", "paper-agent.execution-id", "paper-agent.epoch");

    private final String sandboxImageRef;
    private final String sandboxNetwork;
    private final String corpusStoreDir;
    private final String corpusStoreHostDir;
    private final int maxConcurrentSandboxes;
    private final double maxCpus;
    private final long maxMemoryMb;
    private final int killGraceSeconds;
    private final int tmpfsSizeMb;
    private final String artifactCollectDir;
    private final String bundleStoreDir;
    private final String bundleStoreHostDir;
    private final String dockerBinary;
    private final Map<String, String> extraSandboxLabels;
    private final String containerNamePrefix;
    private final String volumeNamePrefix;
    private final int maxLogBytes;
    private final int pollIntervalMillis;
    private final String selfCheckPlatformHost;

    private static final Set<String> FORBIDDEN_NETWORKS = Set.of("host", "bridge", "default", "none");

    private SandboxRunnerConfig(Builder b) {
        this.sandboxImageRef = requireText("sandboxImageRef", b.sandboxImageRef);
        String network = requireText("sandboxNetwork", b.sandboxNetwork).trim();
        String lowerNet = network.toLowerCase(java.util.Locale.ROOT);
        if (FORBIDDEN_NETWORKS.contains(lowerNet) || lowerNet.startsWith("container:")) {
            throw new IllegalArgumentException("sandboxNetwork must be an isolated internal network, forbidden: " + network);
        }
        this.sandboxNetwork = network;
        this.corpusStoreDir = requireText("corpusStoreDir", b.corpusStoreDir);
        this.corpusStoreHostDir = b.corpusStoreHostDir == null || b.corpusStoreHostDir.isBlank()
                ? this.corpusStoreDir : requireText("corpusStoreHostDir", b.corpusStoreHostDir);
        if (b.maxConcurrentSandboxes < 1) {
            throw new IllegalArgumentException("maxConcurrentSandboxes must be >= 1");
        }
        this.maxConcurrentSandboxes = b.maxConcurrentSandboxes;
        if (!(b.maxCpus > 0 && b.maxCpus <= HARD_MAX_CPUS)) {
            throw new IllegalArgumentException("maxCpus must be in (0, " + HARD_MAX_CPUS + "]");
        }
        this.maxCpus = b.maxCpus;
        if (b.maxMemoryMb < 1 || b.maxMemoryMb > HARD_MAX_MEMORY_MB) {
            throw new IllegalArgumentException("maxMemoryMb must be in [1, " + HARD_MAX_MEMORY_MB + "]");
        }
        this.maxMemoryMb = b.maxMemoryMb;
        if (b.killGraceSeconds < 0 || b.killGraceSeconds > 300) {
            throw new IllegalArgumentException("killGraceSeconds must be in [0, 300]");
        }
        this.killGraceSeconds = b.killGraceSeconds;
        if (b.tmpfsSizeMb < 1 || b.tmpfsSizeMb > 4096) {
            throw new IllegalArgumentException("tmpfsSizeMb must be in [1, 4096]");
        }
        this.tmpfsSizeMb = b.tmpfsSizeMb;
        this.artifactCollectDir = requireText("artifactCollectDir", b.artifactCollectDir);
        String bundleDir = requireText("bundleStoreDir", b.bundleStoreDir);
        if (!bundleDir.startsWith("/") || bundleDir.equals("/") || bundleDir.chars().anyMatch(Character::isWhitespace)) {
            throw new IllegalArgumentException("bundleStoreDir must be a safe absolute container path");
        }
        this.bundleStoreDir = bundleDir.endsWith("/") ? bundleDir.substring(0, bundleDir.length() - 1) : bundleDir;
        this.bundleStoreHostDir = requireText("bundleStoreHostDir", b.bundleStoreHostDir);
        this.dockerBinary = b.dockerBinary == null || b.dockerBinary.isBlank() ? null : b.dockerBinary.trim();
        if (!PREFIX.matcher(b.containerNamePrefix).matches()) {
            throw new IllegalArgumentException("containerNamePrefix must match " + PREFIX.pattern());
        }
        this.containerNamePrefix = b.containerNamePrefix;
        if (!PREFIX.matcher(b.volumeNamePrefix).matches()) {
            throw new IllegalArgumentException("volumeNamePrefix must match " + PREFIX.pattern());
        }
        this.volumeNamePrefix = b.volumeNamePrefix;
        Map<String, String> labels = new LinkedHashMap<>();
        for (Map.Entry<String, String> e : b.extraSandboxLabels.entrySet()) {
            String k = requireText("extraSandboxLabels key", e.getKey());
            String v = requireText("extraSandboxLabels value", e.getValue());
            if (RESERVED_LABELS.contains(k)) {
                throw new IllegalArgumentException("extraSandboxLabels must not override reserved label " + k);
            }
            labels.put(k, v);
        }
        this.extraSandboxLabels = Map.copyOf(labels);
        if (b.maxLogBytes < 1024) {
            throw new IllegalArgumentException("maxLogBytes must be >= 1024");
        }
        this.maxLogBytes = b.maxLogBytes;
        if (b.pollIntervalMillis < 20 || b.pollIntervalMillis > 5000) {
            throw new IllegalArgumentException("pollIntervalMillis must be in [20, 5000]");
        }
        this.pollIntervalMillis = b.pollIntervalMillis;
        this.selfCheckPlatformHost = b.selfCheckPlatformHost == null || b.selfCheckPlatformHost.isBlank()
                ? null : b.selfCheckPlatformHost.trim();
    }

    private static String requireText(String name, String value) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(name + " must not be blank");
        }
        return value;
    }

    public static Builder builder() {
        return new Builder();
    }

    public String sandboxImageRef() { return sandboxImageRef; }
    public String sandboxNetwork() { return sandboxNetwork; }
    public String corpusStoreDir() { return corpusStoreDir; }
    public String corpusStoreHostDir() { return corpusStoreHostDir; }
    public int maxConcurrentSandboxes() { return maxConcurrentSandboxes; }
    public double maxCpus() { return maxCpus; }
    public long maxMemoryMb() { return maxMemoryMb; }
    public int killGraceSeconds() { return killGraceSeconds; }
    public int tmpfsSizeMb() { return tmpfsSizeMb; }
    public String artifactCollectDir() { return artifactCollectDir; }
    public String bundleStoreDir() { return bundleStoreDir; }
    /** Host-Docker-side root that must contain any candidate {@code hostBindSource} digest directory. */
    public String bundleStoreHostDir() { return bundleStoreHostDir; }
    public String dockerBinary() { return dockerBinary; }
    public Map<String, String> extraSandboxLabels() { return extraSandboxLabels; }
    public String containerNamePrefix() { return containerNamePrefix; }
    public String volumeNamePrefix() { return volumeNamePrefix; }
    public int maxLogBytes() { return maxLogBytes; }
    public int pollIntervalMillis() { return pollIntervalMillis; }
    public String selfCheckPlatformHost() { return selfCheckPlatformHost; }

    public static final class Builder {
        private String sandboxImageRef = DEFAULT_SANDBOX_IMAGE_REF;
        private String sandboxNetwork = DEFAULT_SANDBOX_NETWORK;
        private String corpusStoreDir = DEFAULT_CORPUS_STORE_DIR;
        private String corpusStoreHostDir;
        private int maxConcurrentSandboxes = DEFAULT_MAX_CONCURRENT_SANDBOXES;
        private double maxCpus = HARD_MAX_CPUS;
        private long maxMemoryMb = HARD_MAX_MEMORY_MB;
        private int killGraceSeconds = DEFAULT_KILL_GRACE_SECONDS;
        private int tmpfsSizeMb = DEFAULT_TMPFS_SIZE_MB;
        private String artifactCollectDir = DEFAULT_ARTIFACT_COLLECT_DIR;
        private String bundleStoreDir = DEFAULT_BUNDLE_STORE_DIR;
        private String bundleStoreHostDir = defaultBundleStoreHostDir();
        private String dockerBinary;
        private Map<String, String> extraSandboxLabels = Map.of();
        private String containerNamePrefix = "pa-sbx-";
        private String volumeNamePrefix = "pa-sbx-vol-";
        private int maxLogBytes = DEFAULT_MAX_LOG_BYTES;
        private int pollIntervalMillis = 150;
        private String selfCheckPlatformHost;

        private Builder() {}

        public Builder sandboxImageRef(String v) { this.sandboxImageRef = v; return this; }
        public Builder sandboxNetwork(String v) { this.sandboxNetwork = v; return this; }
        public Builder corpusStoreDir(String v) { this.corpusStoreDir = v; return this; }
        public Builder corpusStoreHostDir(String v) { this.corpusStoreHostDir = v; return this; }
        public Builder maxConcurrentSandboxes(int v) { this.maxConcurrentSandboxes = v; return this; }
        public Builder maxCpus(double v) { this.maxCpus = v; return this; }
        public Builder maxMemoryMb(long v) { this.maxMemoryMb = v; return this; }
        public Builder killGraceSeconds(int v) { this.killGraceSeconds = v; return this; }
        public Builder tmpfsSizeMb(int v) { this.tmpfsSizeMb = v; return this; }
        public Builder artifactCollectDir(String v) { this.artifactCollectDir = v; return this; }
        public Builder bundleStoreDir(String v) { this.bundleStoreDir = v; return this; }
        public Builder bundleStoreHostDir(String v) { this.bundleStoreHostDir = v; return this; }
        public Builder dockerBinary(String v) { this.dockerBinary = v; return this; }
        public Builder extraSandboxLabels(Map<String, String> v) { this.extraSandboxLabels = v == null ? Map.of() : Map.copyOf(v); return this; }
        public Builder containerNamePrefix(String v) { this.containerNamePrefix = v; return this; }
        public Builder volumeNamePrefix(String v) { this.volumeNamePrefix = v; return this; }
        public Builder maxLogBytes(int v) { this.maxLogBytes = v; return this; }
        public Builder pollIntervalMillis(int v) { this.pollIntervalMillis = v; return this; }
        public Builder selfCheckPlatformHost(String v) { this.selfCheckPlatformHost = v; return this; }

        public SandboxRunnerConfig build() {
            return new SandboxRunnerConfig(this);
        }

        private static String defaultBundleStoreHostDir() {
            String env = System.getenv("BUNDLE_STORE_HOST_DIR");
            return env == null || env.isBlank() ? DEFAULT_BUNDLE_STORE_HOST_DIR : env.trim();
        }
    }
}
