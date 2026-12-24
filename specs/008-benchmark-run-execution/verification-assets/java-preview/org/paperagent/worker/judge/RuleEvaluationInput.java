package org.paperagent.worker.judge;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/** Decoupled input for deterministic rules-v1 evaluation (zero Spring/SandboxRunner/AWS types). */
public record RuleEvaluationInput(
        String runId,
        String caseId,
        String caseType,
        String prompt,
        JsonNode expectation,
        String rubric,
        JsonNode sourceRefs,
        String corpusRev,
        String sandboxStatus,
        Integer exitCode,
        boolean oomKilled,
        boolean timedOut,
        String answerText,
        String stderr,
        String stdoutRaw,
        long durationMs,
        List<ArtifactInput> artifacts,
        int modelChannelFailureCount,
        Path corpusWikiDir,
        Map<String, Object> modelAttribution
) {
    public RuleEvaluationInput {
        if (artifacts == null) artifacts = List.of();
    }

    /** Raw artifact bytes collected from the sandbox writable volume; evaluator computes sha256/size. */
    public record ArtifactInput(String relativePath, byte[] content) {}
}
