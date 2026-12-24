package org.paperagent.sandbox;

/**
 * Terminal state of one sandbox execution (FR-005/FR-006).
 */
public enum SandboxStatus {
    /** Container exited with code 0 within the wall-clock budget and was not cancelled. */
    SUCCEEDED,
    /** Container exited with a non-zero code that is neither an OOM kill nor a timeout/cancel. */
    NON_ZERO_EXIT,
    /** Wall-clock timeout elapsed; the container was gracefully stopped and then killed after the grace period. */
    TIMED_OUT,
    /** Container was killed by the kernel OOM killer (docker inspect reports OOMKilled=true). */
    OOM,
    /** Docker could not create or start the sandbox container (missing network, daemon error, ...). */
    START_FAILED,
    /** Execution was cancelled through {@link SandboxRunner#cancel(String)}. */
    CANCELLED
}
