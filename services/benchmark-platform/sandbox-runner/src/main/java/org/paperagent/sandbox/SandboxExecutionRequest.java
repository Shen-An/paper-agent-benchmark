package org.paperagent.sandbox;

import tools.jackson.databind.JsonNode;

/**
 * Immutable description of one sandbox execution (spec section 3).
 *
 * <p>Validation is performed by {@link SandboxRunner#execute(SandboxExecutionRequest)}
 * before any Docker resource is created. See
 * {@code specs/006-docker-sandbox-isolation/contracts/sandbox-runner-api.md} for the
 * exact field semantics and constraints.</p>
 *
 * @param executionId unique id matching {@code [A-Za-z0-9._-]{1,128}}; also used for container/volume names
 * @param epoch       execution generation, {@code >= 1}
 * @param agentBundle frozen paper-agent bundle identity (digest of the baked bundle, optional bundleDir)
 * @param evalImageDigest expected local image digest ({@code sha256:<64hex>} or {@code <64hex>})
 * @param corpusRev   frozen corpus revision resolved under the corpus store
 * @param dshVersion  locked DSH version, must be {@code 0.2.2-rc.5}
 * @param model       controlled model channel description and per-execution token
 * @param runtime     resource limits, timeout, DSH_HOME subdir, tool policy and optional probe mode
 * @param input       original case snapshot
 */
public record SandboxExecutionRequest(
        String executionId,
        long epoch,
        AgentBundle agentBundle,
        String evalImageDigest,
        String corpusRev,
        String dshVersion,
        ModelSpec model,
        RuntimeSpec runtime,
        InputSpec input
) {

    /**
     * Frozen agent bundle identity. In this batch only the bundle baked into the sandbox image is
     * supported: {@code bundleDigest} must equal the image label {@code paper-agent.bundle-digest}.
     * When {@code bundleDir} is provided it is hashed with the same deterministic algorithm and must
     * also match; the directory is never bind-mounted into the sandbox.
     */
    public record AgentBundle(String sourceRef, String bundleDir, String bundleDigest) {}

    /**
     * Controlled model channel. {@code channelToken} is passed to the container only as an
     * environment variable and is never written to the overlay, archives or result fields.
     */
    public record ModelSpec(
            String modelDeploymentId,
            String channelEndpoint,
            String channelToken,
            String modelProvider,
            String modelId
    ) {}

    /**
     * Runtime profile for one execution.
     *
     * @param probeMode optional controlled self-check mode for R03 acceptance:
     *                  {@code NONE} (default, real DSH run), {@code SELF_CHECK}, {@code OOM_LOOP},
     *                  {@code HANG}, {@code CRASH_NONZERO}
     */
    public record RuntimeSpec(
            double cpus,
            long memoryMb,
            int wallTimeoutSeconds,
            String dshHomeSubdir,
            String toolPolicy,
            String probeMode
    ) {
        public static final String TOOL_POLICY_RESTRICTED = "restricted-tools-v1";

        /** Defaults: cpus=4.0, memoryMb=4096, wallTimeoutSeconds=600, dshHomeSubdir=dsh-home, toolPolicy=restricted-tools-v1, probeMode=NONE. */
        public static RuntimeSpec defaults() {
            return new RuntimeSpec(4.0, 4096L, 600, "dsh-home", TOOL_POLICY_RESTRICTED, "NONE");
        }
    }

    /** Original case snapshot; {@code expectation} and {@code sourceRefs} are kept verbatim for upper layers. */
    public record InputSpec(
            String caseId,
            String caseType,
            String prompt,
            JsonNode expectation,
            String rubric,
            JsonNode sourceRefs
    ) {}
}
