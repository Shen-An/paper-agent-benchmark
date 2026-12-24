package org.paperagent.sandbox;

/**
 * Stable error codes for validation failures raised by {@link SandboxRunner#execute}.
 * All of them are reported through {@link SandboxValidationException}.
 */
public enum SandboxErrorCode {
    INVALID_REQUEST,
    INVALID_EXECUTION_ID,
    INVALID_EPOCH,
    DUPLICATE_ACTIVE_EXECUTION,
    INVALID_CORPUS_REV,
    CORPUS_SNAPSHOT_MISSING,
    INVALID_IMAGE_DIGEST,
    IMAGE_NOT_FOUND,
    IMAGE_DIGEST_MISMATCH,
    UNSUPPORTED_DSH_VERSION,
    INVALID_BUNDLE,
    BUNDLE_DIGEST_MISMATCH,
    INVALID_MODEL_SPEC,
    INVALID_RUNTIME,
    INVALID_TOOL_POLICY,
    INVALID_DSH_HOME_SUBDIR,
    INVALID_INPUT,
    RESOURCE_BUDGET_EXCEEDED,
    DOCKER_UNAVAILABLE
}
