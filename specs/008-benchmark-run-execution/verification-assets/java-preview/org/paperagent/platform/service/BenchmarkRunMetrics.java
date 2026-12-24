package org.paperagent.platform.service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * Pure derived run metrics calculator (R16 / 008, spec.md §4 FR-005 and §2.1 lines 93-96).
 * No Spring/JDBC dependencies; Wave 2b copies into platform-app org.paperagent.platform.service.
 *
 * Canonical formulas (spec.md:96):
 *   totalCount    = sum of five verdict counts
 *   executedCount = totalCount - NOT_RUN
 *   decidableCount= PASSED + FAILED
 *   passRate      = decidableCount == 0 ? null : round4(PASSED / decidableCount)
 *   coverageRate  = totalCount == 0 ? null : round4(decidableCount / totalCount)
 *   outcomeCounts = five keys, always present, missing keys filled with 0
 */
public final class BenchmarkRunMetrics {
    public static final Set<String> CASE_VERDICTS = Set.of(
            "PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR", "NOT_RUN");
    public static final Set<String> RUN_STATUSES = Set.of(
            "QUEUED", "RUNNING", "REVIEW_REQUIRED", "COMPLETED", "CANCELLING", "CANCELLED", "FAILED");

    private static final String PASSED = "PASSED";
    private static final String FAILED = "FAILED";
    private static final String NOT_RUN = "NOT_RUN";

    private BenchmarkRunMetrics() {}

    public static Map<String, Object> compute(Map<String, Integer> verdictCounts) {
        Map<String, Integer> source = verdictCounts == null ? Collections.emptyMap() : verdictCounts;
        LinkedHashMap<String, Long> outcomeCounts = new LinkedHashMap<>();
        long total = 0L;
        for (String verdict : new String[]{"PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR", "NOT_RUN"}) {
            Integer raw = source.get(verdict);
            long count = raw == null ? 0L : Math.max(0L, raw.longValue());
            outcomeCounts.put(verdict, count);
            total += count;
        }
        long passed = outcomeCounts.get(PASSED);
        long failed = outcomeCounts.get(FAILED);
        long notRun = outcomeCounts.get(NOT_RUN);
        long executed = total - notRun;
        long decidable = passed + failed;

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("totalCount", total);
        result.put("executedCount", executed);
        result.put("decidableCount", decidable);
        result.put("passRate", decidable == 0L ? null : round4(passed, decidable));
        result.put("coverageRate", total == 0L ? null : round4(decidable, total));
        result.put("outcomeCounts", outcomeCounts);
        return result;
    }

    private static double round4(long numerator, long denominator) {
        return BigDecimal.valueOf(numerator)
                .divide(BigDecimal.valueOf(denominator), 4, RoundingMode.HALF_UP)
                .doubleValue();
    }
}
