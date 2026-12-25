package org.paperagent.worker;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Worker-scoped orphan sandbox cleanup (R04 queue isolation).
 *
 * The shared SandboxRunner.cleanupOrphans scans every container labelled paper-agent.sandbox=true and
 * removes those not in the caller's active set, which would kill the other worker's live sandboxes when
 * two workers run side by side. This cleaner applies the same container/volume label checks but only
 * considers execution ids owned by this worker (derived from its executionIdPrefix).
 */
final class WorkerOrphanCleaner {
    private static final System.Logger LOG = System.getLogger(WorkerOrphanCleaner.class.getName());
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String LABEL_SANDBOX = "paper-agent.sandbox";
    private static final String LABEL_EXECUTION_ID = "paper-agent.execution-id";
    private static final String LABEL_EPOCH = "paper-agent.epoch";
    private static final String VOLUME_PREFIX = "pa-sbx-vol-";

    private final WorkerConfig config;

    WorkerOrphanCleaner(WorkerConfig config) {
        this.config = config;
    }

    int cleanup(Set<String> activeExecutionIds) {
        if (!config.orphanCleanupEnabled()) return 0;
        Set<String> active = activeExecutionIds == null ? Set.of() : Set.copyOf(activeExecutionIds);
        CmdResult list = docker(List.of("ps", "-aq", "--filter", "label=" + LABEL_SANDBOX + "=true"), 30);
        if (list.exitCode != 0) {
            LOG.log(System.Logger.Level.WARNING, "docker ps failed during orphan cleanup: {0}", list.stderr.trim());
            return 0;
        }
        int removed = 0;
        for (String line : list.stdout.split("\\R")) {
            String containerId = line.trim();
            if (containerId.isEmpty()) continue;
            CmdResult inspect = docker(List.of("inspect", "--format", "{{json .Config.Labels}}", containerId), 20);
            if (inspect.exitCode != 0) continue;
            JsonNode labels;
            try {
                labels = MAPPER.readTree(inspect.stdout.trim());
            } catch (RuntimeException ex) {
                continue;
            }
            if (labels == null || !labels.isObject()
                    || !"true".equals(labels.path(LABEL_SANDBOX).asText(""))
                    || !labels.has(LABEL_EXECUTION_ID) || !labels.has(LABEL_EPOCH)) {
                continue;
            }
            String executionId = labels.path(LABEL_EXECUTION_ID).asText("");
            if (executionId.isBlank() || !ownedByThisWorker(executionId) || active.contains(executionId)) continue;
            if (!SAFE_ID(executionId)) continue;
            long epoch;
            try {
                epoch = Long.parseLong(labels.path(LABEL_EPOCH).asText(""));
            } catch (NumberFormatException ex) {
                continue;
            }
            CmdResult rm = docker(List.of("rm", "-f", containerId), 30);
            if (rm.exitCode == 0) {
                removed++;
                removeOrphanVolume(executionId, epoch);
            }
        }
        return removed;
    }

    private boolean ownedByThisWorker(String executionId) {
        String prefix = config.executionIdPrefix();
        if ("ex-".equals(prefix)) {
            // Generic default worker owns legacy/regular ex-<32hex> containers only; never ex-rsi-*.
            return executionId.matches("ex-[0-9a-f]{32}");
        }
        return executionId.startsWith(prefix);
    }

    private static boolean SAFE_ID(String value) {
        return value.length() <= 128 && value.matches("[A-Za-z0-9._-]+");
    }

    private void removeOrphanVolume(String executionId, long epoch) {
        String volumeName = VOLUME_PREFIX + executionId;
        CmdResult inspect = docker(List.of("volume", "inspect", volumeName), 15);
        if (inspect.exitCode != 0) return;
        try {
            JsonNode root = MAPPER.readTree(inspect.stdout);
            if (root == null || !root.isArray() || root.isEmpty()) return;
            JsonNode labels = root.get(0).path("Labels");
            if (!"true".equals(labels.path(LABEL_SANDBOX).asText(""))
                    || !executionId.equals(labels.path(LABEL_EXECUTION_ID).asText(""))
                    || !Long.toString(epoch).equals(labels.path(LABEL_EPOCH).asText(""))) {
                return;
            }
        } catch (RuntimeException ex) {
            return;
        }
        docker(List.of("volume", "rm", volumeName), 30);
    }

    private record CmdResult(int exitCode, String stdout, String stderr) {}

    private static CmdResult docker(List<String> args, int timeoutSeconds) {
        List<String> cmd = new ArrayList<>();
        cmd.add("docker");
        cmd.addAll(args);
        Process p = null;
        try {
            p = new ProcessBuilder(cmd).redirectErrorStream(false).start();
            byte[] out = p.getInputStream().readAllBytes();
            byte[] err = p.getErrorStream().readAllBytes();
            if (!p.waitFor(timeoutSeconds, TimeUnit.SECONDS)) {
                p.destroyForcibly();
                return new CmdResult(1, "", "docker timeout");
            }
            return new CmdResult(p.exitValue(), new String(out, StandardCharsets.UTF_8),
                    new String(err, StandardCharsets.UTF_8));
        } catch (IOException ex) {
            return new CmdResult(1, "", ex.getMessage());
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return new CmdResult(1, "", "interrupted");
        } finally {
            if (p != null && p.isAlive()) p.destroyForcibly();
        }
    }
}
