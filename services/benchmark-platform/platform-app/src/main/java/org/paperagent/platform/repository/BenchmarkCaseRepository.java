package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.web.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

@Repository
public class BenchmarkCaseRepository {
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public BenchmarkCaseRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public List<BenchmarkCase> list(String status, int limit, String cursor) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, case_key, version, title, case_type, status, corpus_rev, source_refs,
                       prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason,
                       created_at, updated_at
                FROM benchmark_cases WHERE deleted_at IS NULL
                """);
        List<Object> args = new ArrayList<>();
        if (status != null && !status.isBlank()) {
            sql.append(" AND status = ?");
            args.add(status);
        }
        if (cursor != null && !cursor.isBlank()) {
            sql.append(" AND id > ?");
            args.add(cursor);
        }
        sql.append(" ORDER BY id LIMIT ?");
        args.add(limit);
        return jdbc.query(sql.toString(), this::map, args.toArray());
    }

    public BenchmarkCase findById(String id) {
        List<BenchmarkCase> rows = jdbc.query("""
                SELECT id, case_key, version, title, case_type, status, corpus_rev, source_refs,
                       prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason,
                       created_at, updated_at
                FROM benchmark_cases WHERE id = ? AND deleted_at IS NULL
                """, this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public boolean exists(String id) {
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM benchmark_cases WHERE id = ?", Integer.class, id);
        return count != null && count > 0;
    }

    public List<BenchmarkCase> findAllByIds(List<String> ids) {
        if (ids == null || ids.isEmpty()) return List.of();
        String placeholders = String.join(",", java.util.Collections.nCopies(ids.size(), "?"));
        List<BenchmarkCase> found = jdbc.query("""
                SELECT id, case_key, version, title, case_type, status, corpus_rev, source_refs,
                       prompt, expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason,
                       created_at, updated_at
                FROM benchmark_cases WHERE deleted_at IS NULL AND id IN (%s)
                """.formatted(placeholders), this::map, ids.toArray());
        java.util.Map<String, BenchmarkCase> byId = new java.util.HashMap<>();
        found.forEach(item -> byId.put(item.benchmarkCaseId(), item));
        return ids.stream().map(byId::get).filter(java.util.Objects::nonNull).toList();
    }

    public int nextVersion(String caseKey) {
        List<String> versions = jdbc.queryForList(
                "SELECT version FROM benchmark_cases WHERE case_key = ?", String.class, caseKey);
        int max = 0;
        for (String v : versions) {
            if (v != null && v.length() > 1 && (v.charAt(0) == 'v' || v.charAt(0) == 'V')) {
                try {
                    int parsed = Integer.parseInt(v.substring(1));
                    if (parsed > max) max = parsed;
                } catch (NumberFormatException ignored) { }
            }
        }
        return max + 1;
    }

    public void insert(BenchmarkCase value) {
        jdbc.update("""
                INSERT INTO benchmark_cases
                (id, case_key, version, title, case_type, status, corpus_rev, source_refs, prompt,
                 expectation, rubric, author_id, reviewed_by, reviewed_at, review_reason,
                 created_at, updated_at, deleted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)
                """, value.benchmarkCaseId(), value.caseKey(), value.version(), value.title(), value.kind(),
                value.status(), value.corpusRevisionId(), json(value.sourceIds()), value.input(),
                json(value.expectation()), value.rubric(), value.author(), value.reviewedBy(),
                value.reviewedAt(), value.reviewReason());
    }

    public int updateDraft(String id, String title, String kind, String corpusRev, String sourceIds,
                           String input, String expectation, String rubric) {
        return jdbc.update("""
                UPDATE benchmark_cases
                SET title = ?, case_type = ?, corpus_rev = ?, source_refs = ?, prompt = ?,
                    expectation = ?, rubric = ?, status = 'DRAFT', review_reason = NULL,
                    updated_at = CURRENT_TIMESTAMP(6)
                WHERE id = ? AND deleted_at IS NULL AND status IN ('DRAFT', 'CHANGES_REQUESTED')
                """, title, kind, corpusRev, sourceIds, input, expectation, rubric, id);
    }

    public int submit(String id) {
        return jdbc.update("""
                UPDATE benchmark_cases SET status = 'IN_REVIEW', updated_at = CURRENT_TIMESTAMP(6)
                WHERE id = ? AND deleted_at IS NULL AND status IN ('DRAFT', 'CHANGES_REQUESTED')
                """, id);
    }

    public int review(String id, String status, String reviewer, String reason) {
        return jdbc.update("""
                UPDATE benchmark_cases
                SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP(6),
                    review_reason = ?, updated_at = CURRENT_TIMESTAMP(6)
                WHERE id = ? AND deleted_at IS NULL AND status = 'IN_REVIEW'
                """, status, reviewer, reason, id);
    }

    public int deleteById(String id) {
        return jdbc.update("DELETE FROM benchmark_cases WHERE id = ? AND deleted_at IS NULL", id);
    }

    private BenchmarkCase map(ResultSet rs, int rowNum) throws SQLException {
        return new BenchmarkCase(
                rs.getString("id"), rs.getString("case_key"), rs.getString("version"),
                rs.getString("title"), rs.getString("case_type"), rs.getString("status"),
                rs.getString("corpus_rev"), parse(rs.getString("source_refs")), rs.getString("prompt"),
                parse(rs.getString("expectation")), rs.getString("rubric"), rs.getString("author_id"),
                rs.getString("reviewed_by"),
                rs.getTimestamp("reviewed_at") == null ? null : rs.getTimestamp("reviewed_at").toInstant(),
                rs.getString("review_reason"),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant());
    }

    private tools.jackson.databind.JsonNode parse(String value) {
        if (value == null) return null;
        try {
            tools.jackson.databind.JsonNode parsed = mapper.readTree(value);
            // H2 binds a JSON parameter as a JSON string value; MySQL returns the parsed value.
            // Unwrap only when the string itself contains an object or array.
            if (parsed != null && parsed.isTextual()) {
                String inner = parsed.asText();
                if (inner.startsWith("[") || inner.startsWith("{")) {
                    return mapper.readTree(inner);
                }
            }
            return parsed;
        } catch (Exception ex) { throw new ApiException(500, "INVALID_STORED_CASE", "已存用例 JSON 损坏"); }
    }

    private String json(tools.jackson.databind.JsonNode node) {
        if (node == null || node.isNull()) return null;
        return node.toString();
    }
}
