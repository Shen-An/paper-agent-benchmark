package org.paperagent.platform.service;

import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class BenchmarkRunMetricsTest {

    @Test
    void allNotRunGivesZeroDecidableAndNullPassRate() {
        Map<String, Object> m = BenchmarkRunMetrics.compute(Map.of("NOT_RUN", 3));
        assertThat(m.get("totalCount")).isEqualTo(3L);
        assertThat(m.get("executedCount")).isEqualTo(0L);
        assertThat(m.get("decidableCount")).isEqualTo(0L);
        assertThat(m.get("passRate")).isNull();
        assertThat(m.get("coverageRate")).isEqualTo(0.0);
        assertThat(m.keySet()).containsExactly(
                "totalCount", "executedCount", "decidableCount", "passRate", "coverageRate", "outcomeCounts");
        assertFiveKeysSum(m, 3L);
    }

    @Test
    void allInfraErrorGivesZeroDecidableAndNullPassRate() {
        Map<String, Object> m = BenchmarkRunMetrics.compute(Map.of("INFRA_ERROR", 3));
        assertThat(m.get("totalCount")).isEqualTo(3L);
        assertThat(m.get("executedCount")).isEqualTo(3L);
        assertThat(m.get("decidableCount")).isEqualTo(0L);
        assertThat(m.get("passRate")).isNull();
        assertThat(m.get("coverageRate")).isEqualTo(0.0);
        assertFiveKeysSum(m, 3L);
    }

    @Test
    void mixedCountsFollowSpecFormulaDecidableOverTotal() {
        Map<String, Object> m = BenchmarkRunMetrics.compute(Map.of(
                "PASSED", 3, "FAILED", 1, "INFRA_ERROR", 1, "PENDING_REVIEW", 2, "NOT_RUN", 3));
        assertThat(m.get("totalCount")).isEqualTo(10L);
        assertThat(m.get("executedCount")).isEqualTo(7L);
        assertThat(m.get("decidableCount")).isEqualTo(4L);
        assertThat(m.get("passRate")).isEqualTo(0.75);
        // spec.md:96 coverageRate = decidableCount / totalCount = 4/10 = 0.4 (NOT executedCount/totalCount)
        assertThat(m.get("coverageRate")).isEqualTo(0.4);
        @SuppressWarnings("unchecked")
        Map<String, Long> counts = (Map<String, Long>) m.get("outcomeCounts");
        assertThat(counts).containsExactly(
                Map.entry("PASSED", 3L), Map.entry("FAILED", 1L), Map.entry("PENDING_REVIEW", 2L),
                Map.entry("INFRA_ERROR", 1L), Map.entry("NOT_RUN", 3L));
        assertFiveKeysSum(m, 10L);
    }

    @Test
    void emptyCountsReturnNullRatesAndFiveZeroKeys() {
        Map<String, Object> m = BenchmarkRunMetrics.compute(Map.of());
        assertThat(m.get("totalCount")).isEqualTo(0L);
        assertThat(m.get("passRate")).isNull();
        assertThat(m.get("coverageRate")).isNull();
        assertFiveKeysSum(m, 0L);
    }

    @Test
    void passRateRoundsHalfUpToFourDecimalsAndIgnoresUnknownKeys() {
        Map<String, Object> m = BenchmarkRunMetrics.compute(Map.of("PASSED", 2, "FAILED", 3, "UNKNOWN", 99));
        assertThat(m.get("totalCount")).isEqualTo(5L);
        assertThat(m.get("passRate")).isEqualTo(0.4);
        assertThat(m.get("coverageRate")).isEqualTo(1.0);
        assertFiveKeysSum(m, 5L);
        assertThat(BenchmarkRunMetrics.CASE_VERDICTS).containsExactlyInAnyOrder(
                "PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR", "NOT_RUN");
        assertThat(BenchmarkRunMetrics.RUN_STATUSES).containsExactlyInAnyOrder(
                "QUEUED", "RUNNING", "REVIEW_REQUIRED", "COMPLETED", "CANCELLING", "CANCELLED", "FAILED");
    }

    @SuppressWarnings("unchecked")
    private static void assertFiveKeysSum(Map<String, Object> metrics, long expected) {
        Map<String, Long> counts = (Map<String, Long>) metrics.get("outcomeCounts");
        assertThat(counts.keySet()).containsExactly(
                "PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR", "NOT_RUN");
        assertThat(counts.values().stream().mapToLong(Long::longValue).sum()).isEqualTo(expected);
    }
}
