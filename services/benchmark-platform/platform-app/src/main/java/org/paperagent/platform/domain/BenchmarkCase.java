package org.paperagent.platform.domain;

import java.time.Instant;
import java.util.List;
import tools.jackson.databind.JsonNode;

public record BenchmarkCase(
        String benchmarkCaseId,
        String caseKey,
        String version,
        String title,
        String kind,
        String status,
        String corpusRevisionId,
        JsonNode sourceIds,
        String input,
        JsonNode expectation,
        String rubric,
        String author,
        String reviewedBy,
        Instant reviewedAt,
        String reviewReason,
        Instant createdAt,
        Instant updatedAt
) {
}
