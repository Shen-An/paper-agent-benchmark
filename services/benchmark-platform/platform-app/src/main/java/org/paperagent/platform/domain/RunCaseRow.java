package org.paperagent.platform.domain;

import java.time.Instant;

/** Row mapping of one benchmark_results row. */
public record RunCaseRow(
        String id,
        String runId,
        String caseId,
        String verdict,
        String autoVerdict,
        Double score,
        Long durationMs,
        String reason,
        String evidenceJson,
        String reviewedBy,
        Instant reviewedAt,
        String reviewNote,
        Instant createdAt,
        Instant updatedAt
) {
}
