package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.paperagent.platform.domain.RunCaseRow;
import org.paperagent.platform.web.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
public class BenchmarkResultRepository {
    private static final String COLUMNS = """
            id, run_id, case_id, verdict, auto_verdict, score, duration_ms, reason,
            evidence_json, reviewed_by, reviewed_at, review_note, created_at, updated_at
            """;
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public BenchmarkResultRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public void insertNotRunRows(List<String> ids, String runId, List<String> caseIds, Instant now) {
        if (caseIds == null || caseIds.isEmpty()) return;
        Timestamp ts = Timestamp.from(now);
        List<Object[]> batch = new ArrayList<>();
        for (int i = 0; i < caseIds.size(); i++) {
            batch.add(new Object[]{ids.get(i), runId, caseIds.get(i), ts, ts});
        }
        jdbc.batchUpdate("""
                INSERT INTO benchmark_results
                (id, run_id, case_id, verdict, auto_verdict, score, duration_ms, reason, evidence_json,
                 reviewed_by, reviewed_at, review_note, created_at, updated_at, deleted_at)
                VALUES (?, ?, ?, 'NOT_RUN', 'NOT_RUN', NULL, NULL, NULL, '[]', NULL, NULL, NULL, ?, ?, NULL)
                """, batch);
    }

    public List<RunCaseRow> findByRunId(String runId, boolean includeEvidence) {
        String cols = includeEvidence ? COLUMNS : """
                id, run_id, case_id, verdict, auto_verdict, score, duration_ms, reason,
                NULL AS evidence_json, reviewed_by, reviewed_at, review_note, created_at, updated_at
                """;
        return jdbc.query("SELECT " + cols + " FROM benchmark_results WHERE run_id = ? AND deleted_at IS NULL"
                + " ORDER BY created_at ASC, id ASC", this::map, runId);
    }

    public RunCaseRow findById(String resultId) {
        List<RunCaseRow> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_results WHERE id = ? AND deleted_at IS NULL", this::map, resultId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RunCaseRow findByRunAndCase(String runId, String caseId) {
        List<RunCaseRow> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_results WHERE run_id = ? AND case_id = ? AND deleted_at IS NULL",
                this::map, runId, caseId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /** Single grouped query for a page of runs: run_id -> verdict -> count. No N+1. */
    public Map<String, Map<String, Integer>> countByRunIds(List<String> runIds) {
        Map<String, Map<String, Integer>> out = new LinkedHashMap<>();
        if (runIds == null || runIds.isEmpty()) return out;
        String placeholders = String.join(",", Collections.nCopies(runIds.size(), "?"));
        jdbc.query("SELECT run_id, verdict, COUNT(*) AS cnt FROM benchmark_results"
                + " WHERE deleted_at IS NULL AND run_id IN (" + placeholders + ")"
                + " GROUP BY run_id, verdict", rs -> {
            String runId = rs.getString("run_id");
            String verdict = rs.getString("verdict");
            int cnt = rs.getInt("cnt");
            out.computeIfAbsent(runId, k -> new HashMap<>()).merge(verdict, cnt, Integer::sum);
        }, runIds.toArray());
        return out;
    }

    public Map<String, Integer> countByRunId(String runId) {
        Map<String, Integer> counts = new HashMap<>();
        jdbc.query("SELECT verdict, COUNT(*) AS cnt FROM benchmark_results"
                + " WHERE deleted_at IS NULL AND run_id = ? GROUP BY verdict", rs -> {
            counts.put(rs.getString("verdict"), rs.getInt("cnt"));
        }, runId);
        return counts;
    }

    public int countPendingReview(String runId) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM benchmark_results
                WHERE run_id = ? AND deleted_at IS NULL AND verdict = 'PENDING_REVIEW'
                """, Integer.class, runId);
        return count == null ? 0 : count;
    }

    /** Writes one automatic result only when the row is still NOT_RUN and not human-locked. */
    public int writeAutoResult(String resultId, String runId, String caseId, String verdict, Double score,
                               Long durationMs, String reason, String evidenceJson, Instant now) {
        return jdbc.update("""
                UPDATE benchmark_results
                SET verdict = ?, auto_verdict = CASE WHEN auto_verdict = 'NOT_RUN' THEN ? ELSE auto_verdict END,
                    score = ?, duration_ms = ?, reason = ?, evidence_json = ?, updated_at = ?
                WHERE id = ? AND run_id = ? AND case_id = ? AND deleted_at IS NULL
                  AND verdict = 'NOT_RUN' AND reviewed_at IS NULL
                """, verdict, verdict, score, durationMs, reason, evidenceJson, Timestamp.from(now),
                resultId, runId, caseId);
    }

    public int markRemainingNotRunAsInfra(String runId, String reasonPrefix, String reasonText, Instant now) {
        return jdbc.update("""
                UPDATE benchmark_results
                SET verdict = 'INFRA_ERROR',
                    auto_verdict = CASE WHEN auto_verdict = 'NOT_RUN' THEN 'INFRA_ERROR' ELSE auto_verdict END,
                    reason = ?, updated_at = ?
                WHERE run_id = ? AND verdict = 'NOT_RUN' AND reviewed_at IS NULL AND deleted_at IS NULL
                """, reasonText == null ? reasonPrefix : reasonText, Timestamp.from(now), runId);
    }

    /** Conditional human review: exactly one concurrent reviewer can win. */
    public int reviewConditional(String resultId, String runId, String verdict, String reviewer,
                                 String reviewNote, Instant now) {
        return jdbc.update("""
                UPDATE benchmark_results
                SET verdict = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
                WHERE id = ? AND run_id = ? AND verdict = 'PENDING_REVIEW' AND reviewed_at IS NULL AND deleted_at IS NULL
                """, verdict, reviewer, Timestamp.from(now), reviewNote, Timestamp.from(now), resultId, runId);
    }

    public JsonNode parseEvidence(String raw) {
        if (raw == null || raw.isBlank()) return mapper.createArrayNode();
        try {
            JsonNode parsed = mapper.readTree(raw);
            if (parsed != null && parsed.isTextual()) {
                String inner = parsed.asText();
                if (inner.startsWith("[") || inner.startsWith("{")) return mapper.readTree(inner);
            }
            if (parsed == null || parsed.isNull()) return mapper.createArrayNode();
            return parsed;
        } catch (Exception ex) {
            throw new ApiException(500, "INVALID_STORED_RESULT", "已存结果证据 JSON 损坏");
        }
    }

    private RunCaseRow map(ResultSet rs, int rowNum) throws SQLException {
        Object scoreRaw = rs.getObject("score");
        Double score = scoreRaw == null ? null : ((Number) scoreRaw).doubleValue();
        long dur = rs.getLong("duration_ms");
        Long durationMs = rs.wasNull() ? null : dur;
        return new RunCaseRow(
                rs.getString("id"), rs.getString("run_id"), rs.getString("case_id"),
                rs.getString("verdict"), rs.getString("auto_verdict"), score, durationMs,
                rs.getString("reason"), rs.getString("evidence_json"),
                rs.getString("reviewed_by"), BenchmarkRunRepository.instant(rs, "reviewed_at"),
                rs.getString("review_note"), BenchmarkRunRepository.instant(rs, "created_at"),
                BenchmarkRunRepository.instant(rs, "updated_at"));
    }
}
