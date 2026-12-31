package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.web.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
public class BenchmarkSuiteRepository {
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public BenchmarkSuiteRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public List<BenchmarkSuite> list(String agentKey, String purpose, String name, int limit, String cursor) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                       compatible_agents, published_by, published_at, created_at, updated_at
                FROM benchmark_suites WHERE deleted_at IS NULL
                """);
        List<Object> args = new ArrayList<>();
        if (purpose != null && !purpose.isBlank()) { sql.append(" AND purpose = ?"); args.add(purpose); }
        if (name != null && !name.isBlank()) { sql.append(" AND LOWER(name) LIKE ?"); args.add("%" + name.toLowerCase() + "%"); }
        if (cursor != null && !cursor.isBlank()) { sql.append(" AND id > ?"); args.add(cursor); }
        boolean filterByAgent = agentKey != null && !agentKey.isBlank();
        sql.append(" ORDER BY id");
        if (!filterByAgent) {
            sql.append(" LIMIT ?");
            args.add(limit);
        }
        List<BenchmarkSuite> result = jdbc.query(sql.toString(), this::map, args.toArray());
        if (filterByAgent) {
            // compatible_agents is a JSON snapshot. Filter before pagination so an Agent
            // filter cannot produce short pages or a cursor that skips matching rows.
            result = result.stream()
                    .filter(s -> s.compatibleAgents().contains(agentKey))
                    .limit(limit)
                    .toList();
        }
        return result;
    }

    public BenchmarkSuite findById(String id) {
        List<BenchmarkSuite> rows = jdbc.query("""
                SELECT id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                       compatible_agents, published_by, published_at, created_at, updated_at
                FROM benchmark_suites WHERE id = ? AND deleted_at IS NULL
                """, this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public BenchmarkSuite findByKey(String suiteKey) {
        List<BenchmarkSuite> rows = jdbc.query("""
                SELECT id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                       compatible_agents, published_by, published_at, created_at, updated_at
                FROM benchmark_suites WHERE suite_key = ? AND deleted_at IS NULL ORDER BY version_no DESC LIMIT 1
                """, this::map, suiteKey);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public List<BenchmarkSuite> listAll() {
        return jdbc.query("""
                SELECT id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                       compatible_agents, published_by, published_at, created_at, updated_at
                FROM benchmark_suites WHERE deleted_at IS NULL
                """, this::map);
    }

    public int nextVersion(String suiteKey) {
        Integer max = jdbc.queryForObject("SELECT COALESCE(MAX(version_no), 0) FROM benchmark_suites WHERE suite_key = ?", Integer.class, suiteKey);
        return (max == null ? 0 : max) + 1;
    }

    public void insert(BenchmarkSuite value) {
        jdbc.update("""
                INSERT INTO benchmark_suites
                (id, suite_key, version_no, name, description, purpose, corpus_rev, case_ids,
                 compatible_agents, published_by, published_at, created_at, updated_at, deleted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)
                """, value.benchmarkSuiteId(), value.suiteKey(), value.versionNo(), value.name(), value.description(),
                value.purpose(), value.corpusRevisionId(), json(value.caseIds()), json(value.compatibleAgents()),
                value.publishedBy(), value.publishedAt() == null ? null : value.publishedAt());
    }

    public int updateDraft(String id, String name, String description, List<String> caseIds, List<String> agents) {
        return jdbc.update("""
                UPDATE benchmark_suites SET name = ?, description = ?, case_ids = ?,
                    compatible_agents = ?, updated_at = CURRENT_TIMESTAMP(6)
                WHERE id = ? AND version_no = 0 AND deleted_at IS NULL
                """, name, description, json(caseIds), json(agents), id);
    }

    public int deleteById(String id) {
        return jdbc.update("DELETE FROM benchmark_suites WHERE id = ? AND deleted_at IS NULL", id);
    }

    /** Returns a human-readable reason when the suite is referenced by a run, baseline, or RSI experiment. */
    public String findBlockingReference(String suiteId) {
        Integer runs = jdbc.queryForObject(
                "SELECT COUNT(*) FROM benchmark_runs WHERE suite_id = ? AND deleted_at IS NULL",
                Integer.class, suiteId);
        if (runs != null && runs > 0) return "已有 " + runs + " 条评测运行引用";
        Integer baselines = jdbc.queryForObject(
                "SELECT COUNT(*) FROM benchmark_baselines WHERE suite_id = ? AND deleted_at IS NULL",
                Integer.class, suiteId);
        if (baselines != null && baselines > 0) return "已设为评测基线";
        Integer rsi = jdbc.queryForObject("""
                SELECT COUNT(*) FROM rsi_experiments
                WHERE deleted_at IS NULL AND (train_suite_id = ? OR val_suite_id = ? OR test_suite_id = ?)
                """, Integer.class, suiteId, suiteId, suiteId);
        if (rsi != null && rsi > 0) return "已被 RSI 实验引用";
        return null;
    }

    private BenchmarkSuite map(ResultSet rs, int rowNum) throws SQLException {
        return new BenchmarkSuite(rs.getString("id"), rs.getString("suite_key"), rs.getInt("version_no"),
                rs.getString("name"), rs.getString("description"), rs.getString("purpose"),
                rs.getString("corpus_rev"), rs.getInt("version_no") == 0 ? "DRAFT" : "PUBLISHED",
                stringList(parse(rs.getString("case_ids"))), List.of(), stringList(parse(rs.getString("compatible_agents"))),
                rs.getString("published_by"), toInstant(rs, "published_at"), toInstant(rs, "created_at"), toInstant(rs, "updated_at"));
    }

    private JsonNode parse(String value) {
        if (value == null) return null;
        try {
            JsonNode parsed = mapper.readTree(value);
            // H2 binds a JSON parameter as a JSON string value; MySQL returns the parsed value.
            // Unwrap only when the string itself contains an object or array.
            if (parsed != null && parsed.isTextual()) {
                String inner = parsed.asText();
                if (inner.startsWith("[") || inner.startsWith("{")) {
                    return mapper.readTree(inner);
                }
            }
            return parsed;
        } catch (Exception ex) { throw new ApiException(500, "INVALID_STORED_SUITE", "已存评测集 JSON 损坏"); }
    }

    private List<String> stringList(JsonNode node) {
        List<String> result = new ArrayList<>();
        if (node != null && node.isArray()) node.forEach(item -> result.add(item.asText()));
        return result;
    }

    private String json(Object value) {
        if (value == null) return null;
        try { return mapper.writeValueAsString(value); }
        catch (Exception ex) { throw new ApiException(500, "INVALID_SUITE_JSON", "评测集 JSON 序列化失败"); }
    }

    private static Instant toInstant(ResultSet rs, String column) throws SQLException {
        return rs.getTimestamp(column) == null ? null : rs.getTimestamp(column).toInstant();
    }
}
