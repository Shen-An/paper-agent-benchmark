package org.paperagent.platform.domain;

import java.time.Instant;
import java.util.List;

public record BenchmarkSuite(
        String benchmarkSuiteId,
        String suiteKey,
        int versionNo,
        String name,
        String description,
        String purpose,
        String corpusRevisionId,
        String status,
        List<String> caseIds,
        List<BenchmarkCase> cases,
        List<String> compatibleAgents,
        String publishedBy,
        Instant publishedAt,
        Instant createdAt,
        Instant updatedAt
) {
}
