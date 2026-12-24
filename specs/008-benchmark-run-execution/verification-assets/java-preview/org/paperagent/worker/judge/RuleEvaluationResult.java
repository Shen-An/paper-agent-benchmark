package org.paperagent.worker.judge;

import java.util.List;
import java.util.Map;

/** Structured verdict, score, reason and evidence items produced by rules-v1. */
public record RuleEvaluationResult(
        String verdict,
        Double score,
        String reason,
        List<Map<String, Object>> evidence,
        long durationMs
) {
    public RuleEvaluationResult {
        if (evidence == null) evidence = List.of();
    }
}
