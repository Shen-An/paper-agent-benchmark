package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.RsiExperiment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class RsiExperimentRepository {
    private static final String COLUMNS = """
            id, agent_key, base_release_id, selected_round_no, target_scope, target_model_deployment_id,
            runtime_profile_digest, evaluator_version, optimizer_resource, train_suite_id, val_suite_id,
            test_suite_id, budget_json, execution_status, adoption_status, summary, created_by, adopted_by,
            adopted_at, rolled_back_by, rolled_back_at, created_at, updated_at, policy_id, idempotency_key,
            request_digest, deleted_at
            """;
    private final JdbcTemplate jdbc;

    public RsiExperimentRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public RsiExperiment findById(String id) {
        List<RsiExperiment> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM rsi_experiments WHERE id = ? AND deleted_at IS NULL", this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RsiExperiment lockById(String id) {
        List<RsiExperiment> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM rsi_experiments WHERE id = ? AND deleted_at IS NULL FOR UPDATE", this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RsiExperiment findByIdempotencyKey(String createdBy, String idempotencyKey) {
        List<RsiExperiment> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM rsi_experiments WHERE created_by = ? AND idempotency_key = ? AND deleted_at IS NULL",
                this::map, createdBy, idempotencyKey);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void insert(RsiExperiment e, Instant now) {
        jdbc.update("""
                INSERT INTO rsi_experiments
                (id, agent_key, base_release_id, selected_round_no, target_scope, target_model_deployment_id,
                 runtime_profile_digest, evaluator_version, optimizer_resource, train_suite_id, val_suite_id,
                 test_suite_id, budget_json, execution_status, adoption_status, summary, created_by, adopted_by,
                 adopted_at, rolled_back_by, rolled_back_at, created_at, updated_at, deleted_at,
                 policy_id, idempotency_key, request_digest)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
                """,
                e.id(), e.agentKey(), e.baseReleaseId(), e.selectedRoundNo(), e.targetScope(),
                e.targetModelDeploymentId(), e.runtimeProfileDigest(), e.evaluatorVersion(), e.optimizerResource(),
                e.trainSuiteId(), e.valSuiteId(), e.testSuiteId(), e.budgetJson(), e.executionStatus(),
                e.adoptionStatus(), e.summary(), e.createdBy(), e.adoptedBy(), ts(e.adoptedAt()),
                e.rolledBackBy(), ts(e.rolledBackAt()), ts(now), ts(now), e.policyId(), e.idempotencyKey(),
                e.requestDigest());
    }

    public int updateStatus(String id, String status, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET execution_status = ?, updated_at = ?"
                + " WHERE id = ? AND deleted_at IS NULL", status, ts(now), id);
    }

    public int updateStatusAndResource(String id, String status, String optimizerResource, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET execution_status = ?, optimizer_resource = ?, updated_at = ?"
                + " WHERE id = ? AND deleted_at IS NULL", status, optimizerResource, ts(now), id);
    }

    public int updateSummary(String id, String summary, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET summary = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
                summary, ts(now), id);
    }

    public int updateStatusAndSummary(String id, String status, String summary, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET execution_status = ?, summary = ?, updated_at = ?"
                + " WHERE id = ? AND deleted_at IS NULL", status, summary, ts(now), id);
    }

    public int updateStatusAndSummaryIfStatus(String id, String expectedStatus, String status, String summary, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET execution_status = ?, summary = ?, updated_at = ?"
                + " WHERE id = ? AND deleted_at IS NULL AND execution_status = ?", status, summary, ts(now), id, expectedStatus);
    }

    public int updateStatusResourceAndSummary(String id, String status, String optimizerResource, String summary,
                                              Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET execution_status = ?, optimizer_resource = ?, summary = ?,"
                + " updated_at = ? WHERE id = ? AND deleted_at IS NULL",
                status, optimizerResource, summary, ts(now), id);
    }

    public int updateSelectedRound(String id, Integer selectedRoundNo, Instant now) {
        return jdbc.update("UPDATE rsi_experiments SET selected_round_no = ?, updated_at = ?"
                + " WHERE id = ? AND deleted_at IS NULL", selectedRoundNo, ts(now), id);
    }

    public int countActive() {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM rsi_experiments
                WHERE deleted_at IS NULL AND execution_status IN ('RUNNING', 'INDEPENDENT_TESTING')
                """, Integer.class);
        return count == null ? 0 : count;
    }

    public List<RsiExperiment> list(String agentKey, String executionStatus, String adoptionStatus,
                                    Instant cursorCreatedAt, String cursorId, int limit) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM rsi_experiments WHERE deleted_at IS NULL");
        List<Object> args = new ArrayList<>();
        if (agentKey != null && !agentKey.isBlank()) { sql.append(" AND agent_key = ?"); args.add(agentKey.trim()); }
        if (executionStatus != null && !executionStatus.isBlank()) {
            sql.append(" AND execution_status = ?"); args.add(executionStatus.trim());
        }
        if (adoptionStatus != null && !adoptionStatus.isBlank()) {
            sql.append(" AND adoption_status = ?"); args.add(adoptionStatus.trim());
        }
        if (cursorCreatedAt != null && cursorId != null) {
            sql.append(" AND (created_at < ? OR (created_at = ? AND id < ?))");
            Timestamp c = Timestamp.from(cursorCreatedAt);
            args.add(c); args.add(c); args.add(cursorId);
        }
        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
        args.add(limit);
        return jdbc.query(sql.toString(), this::map, args.toArray());
    }

    public List<RsiExperiment> listQueued() {
        return jdbc.query("SELECT " + COLUMNS + """
                 FROM rsi_experiments
                WHERE deleted_at IS NULL AND execution_status = 'QUEUED'
                ORDER BY created_at ASC, id ASC
                """, this::map);
    }

    public List<String> listCancellingIds() {
        return jdbc.queryForList("""
                SELECT id FROM rsi_experiments
                WHERE deleted_at IS NULL AND execution_status = 'CANCELLING'
                ORDER BY updated_at ASC, id ASC
                """, String.class);
    }

    public RsiExperiment map(ResultSet rs, int rowNum) throws SQLException {
        int selected = rs.getInt("selected_round_no");
        Integer selectedRoundNo = rs.wasNull() ? null : selected;
        return new RsiExperiment(
                rs.getString("id"), rs.getString("agent_key"), rs.getString("base_release_id"),
                selectedRoundNo, rs.getString("target_scope"), rs.getString("target_model_deployment_id"),
                rs.getString("runtime_profile_digest"), rs.getString("evaluator_version"),
                rs.getString("optimizer_resource"), rs.getString("train_suite_id"), rs.getString("val_suite_id"),
                rs.getString("test_suite_id"), rs.getString("budget_json"), rs.getString("execution_status"),
                rs.getString("adoption_status"), rs.getString("summary"), rs.getString("created_by"),
                rs.getString("adopted_by"), BenchmarkRunRepository.instant(rs, "adopted_at"),
                rs.getString("rolled_back_by"), BenchmarkRunRepository.instant(rs, "rolled_back_at"),
                BenchmarkRunRepository.instant(rs, "created_at"), BenchmarkRunRepository.instant(rs, "updated_at"),
                rs.getString("policy_id"), rs.getString("idempotency_key"), rs.getString("request_digest"),
                BenchmarkRunRepository.instant(rs, "deleted_at"));
    }

    private static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
