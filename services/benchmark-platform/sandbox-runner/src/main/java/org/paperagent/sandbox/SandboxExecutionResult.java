package org.paperagent.sandbox;

import java.util.List;

/**
 * Result of one sandbox execution. Lists are immutable copies.
 *
 * @param executionId       request execution id
 * @param epoch             request epoch
 * @param status            terminal status
 * @param exitCode          docker container exit code (may be null when the container never started)
 * @param durationMs        wall-clock duration measured by the runner
 * @param answerText        final assistant answer extracted from the NDJSON {@code final} event (or last text)
 * @param stdout            tail of the raw container stdout (NDJSON), capped at {@code maxLogBytes}
 * @param stderr            tail of the raw container stderr, capped at {@code maxLogBytes}
 * @param artifacts         files collected from {@code /workspace/run} before cleanup
 * @param dshVersion        DSH version recorded in run-meta.json inside the container
 * @param imageDigest       immutable image id ({@code sha256:...}) used to create the container
 * @param bundleDigest      verified deterministic digest of the loaded paper-agent bundle
 * @param corpusRev         mounted corpus revision
 * @param modelDeploymentId requested model deployment id
 * @param sessionId         DSH session id observed in the NDJSON stream
 * @param skillToolCalled   true when the DSH transcript contains a {@code skill} tool call
 * @param skillsLoaded      skill names requested through the {@code skill} tool
 * @param toolCalls         all DSH tool calls observed in the NDJSON stream
 * @param oomKilled         docker inspect {@code State.OOMKilled}
 * @param timedOut          wall-clock timeout elapsed
 * @param cancelled         execution was cancelled
 * @param containerRemoved  container was removed by the runner
 * @param volumeRemoved     execution named volume was removed by the runner
 * @param archiveDir        local archive directory ({@code artifactCollectDir/<executionId>})
 * @param errorCode         error code for START_FAILED (null otherwise)
 * @param errorMessage      diagnostic message for START_FAILED (null otherwise)
 */
public record SandboxExecutionResult(
        String executionId,
        long epoch,
        SandboxStatus status,
        Integer exitCode,
        long durationMs,
        String answerText,
        String stdout,
        String stderr,
        List<SandboxArtifact> artifacts,
        String dshVersion,
        String imageDigest,
        String bundleDigest,
        String corpusRev,
        String modelDeploymentId,
        String sessionId,
        boolean skillToolCalled,
        List<String> skillsLoaded,
        List<SandboxToolCall> toolCalls,
        boolean oomKilled,
        boolean timedOut,
        boolean cancelled,
        boolean containerRemoved,
        boolean volumeRemoved,
        String archiveDir,
        String errorCode,
        String errorMessage
) {
    /** True only for {@link SandboxStatus#SUCCEEDED}. */
    public boolean isCompletedNormally() {
        return status == SandboxStatus.SUCCEEDED;
    }

    /** One collected artifact file. {@code relativePath} is POSIX relative to {@code /workspace/run}. */
    public record SandboxArtifact(String relativePath, long sizeBytes, String sha256, String stagedPath) {}

    /** One DSH tool call projected from the NDJSON stream. {@code inputJson} is the JSON encoding of its input. */
    public record SandboxToolCall(String tool, String inputJson) {}
}
