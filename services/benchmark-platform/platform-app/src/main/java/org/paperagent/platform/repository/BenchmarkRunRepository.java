package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.paperagent.platform.domain.RunRecord;
import org.paperagent.platform.web.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Repository
public class BenchmarkRunRepository {
    public static final List<String> RUN_PURPOSES = List.of("REGRESSION", "RSI_TRAIN", "RSI_VAL", "RSI_TEST");
    private static final String COLUMNS = """
            id, agent_key, agent_release_id, suite_id, model_deployment_id, corpus_rev,
            runtime_profile_digest, evaluator_version, status, created_by, rerun_of_run_id,
            frozen_manifest_json, epoch, attempt, lease_owner, lease_expires_at,
            idempotency_key, request_digest, created_at, started_at, finished_at, updated_at,
            candidate_version, rsi_experiment_id, rsi_round_no, run_purpose
            """;
    private static final String LIST_COLUMNS = COLUMNS.replace("frozen_manifest_json,", "NULL AS frozen_manifest_json,");
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public BenchmarkRunRepository(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public RunRecord findById(String id) {
        List<RunRecord> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_runs WHERE id = ? AND deleted_at IS NULL", this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RunRecord lockById(String id) {
        List<RunRecord> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_runs WHERE id = ? AND deleted_at IS NULL FOR UPDATE", this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RunRecord findByIdempotencyKey(String createdBy, String idempotencyKey) {
        List<RunRecord> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_runs WHERE created_by = ? AND idempotency_key = ? AND deleted_at IS NULL",
                this::map, createdBy, idempotencyKey);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RunRecord findLatestByRequestDigest(String createdBy, String requestDigest) {
        List<RunRecord> rows = jdbc.query("SELECT " + COLUMNS
                + " FROM benchmark_runs WHERE created_by = ? AND request_digest = ? AND deleted_at IS NULL"
                + " ORDER BY created_at DESC, id DESC LIMIT 1", this::map, createdBy, requestDigest);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void insert(RunRecord r, Instant now) {
        jdbc.update("""
                INSERT INTO benchmark_runs
                (id, agent_key, agent_release_id, candidate_version, rsi_experiment_id, rsi_round_no,
                 run_purpose, suite_id, model_deployment_id, corpus_rev, runtime_profile_digest,
                 evaluator_version, frozen_manifest_json, status, created_by, rerun_of_run_id,
                 epoch, attempt, lease_owner, lease_expires_at, idempotency_key, request_digest,
                 created_at, started_at, finished_at, updated_at, deleted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                """,
                r.id(), r.agentKey(), r.agentReleaseId(), r.candidateVersion(), r.rsiExperimentId(),
                r.rsiRoundNo(), r.runPurpose() == null ? "REGRESSION" : r.runPurpose(),
                r.suiteId(), r.modelDeploymentId(), r.corpusRev(),
                r.runtimeProfileDigest(), r.evaluatorVersion(), r.frozenManifestJson(), r.status(), r.createdBy(),
                r.rerunOfRunId(), r.epoch(), r.attempt(), r.leaseOwner(), ts(r.leaseExpiresAt()),
                r.idempotencyKey(), r.requestDigest(), ts(now), ts(r.startedAt()), ts(r.finishedAt()), ts(now));
    }

    /** Keyset page: created_at DESC, id DESC; never selects frozen_manifest_json. */
    public List<RunRecord> listPage(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                    String status, Instant cursorCreatedAt, String cursorId, int limit) {
        return listPage(agentKey, benchmarkSuiteId, modelDeploymentId, status, null,
                cursorCreatedAt, cursorId, limit);
    }

    public List<RunRecord> listPage(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                    String status, String runPurpose, Instant cursorCreatedAt, String cursorId,
                                    int limit) {
        StringBuilder sql = new StringBuilder("SELECT " + LIST_COLUMNS + " FROM benchmark_runs WHERE deleted_at IS NULL");
        List<Object> args = new ArrayList<>();
        if (agentKey != null && !agentKey.isBlank()) { sql.append(" AND agent_key = ?"); args.add(agentKey.trim()); }
        if (benchmarkSuiteId != null && !benchmarkSuiteId.isBlank()) { sql.append(" AND suite_id = ?"); args.add(benchmarkSuiteId.trim()); }
        if (modelDeploymentId != null && !modelDeploymentId.isBlank()) { sql.append(" AND model_deployment_id = ?"); args.add(modelDeploymentId.trim()); }
        if (status != null && !status.isBlank()) { sql.append(" AND status = ?"); args.add(status.trim()); }
        if (runPurpose != null && !runPurpose.isBlank()) { sql.append(" AND run_purpose = ?"); args.add(runPurpose.trim()); }
        if (cursorCreatedAt != null && cursorId != null) {
            sql.append(" AND (created_at < ? OR (created_at = ? AND id < ?))");
            Timestamp c = Timestamp.from(cursorCreatedAt);
            args.add(c);
            args.add(c);
            args.add(cursorId);
        }
        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
        args.add(limit);
        return jdbc.query(sql.toString(), this::map, args.toArray());
    }

    /** Child runs of one RSI experiment, keyset by created_at DESC, id DESC. */
    public List<RunRecord> listByExperiment(String experimentId, String runPurpose, Integer rsiRoundNo,
                                            Instant cursorCreatedAt, String cursorId, int limit) {
        StringBuilder sql = new StringBuilder("SELECT " + LIST_COLUMNS
                + " FROM benchmark_runs WHERE deleted_at IS NULL AND rsi_experiment_id = ?");
        List<Object> args = new ArrayList<>();
        args.add(experimentId);
        if (runPurpose != null && !runPurpose.isBlank()) { sql.append(" AND run_purpose = ?"); args.add(runPurpose.trim()); }
        if (rsiRoundNo != null) { sql.append(" AND rsi_round_no = ?"); args.add(rsiRoundNo); }
        if (cursorCreatedAt != null && cursorId != null) {
            sql.append(" AND (created_at < ? OR (created_at = ? AND id < ?))");
            Timestamp c = Timestamp.from(cursorCreatedAt);
            args.add(c); args.add(c); args.add(cursorId);
        }
        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
        args.add(limit);
        return jdbc.query(sql.toString(), this::map, args.toArray());
    }

    /** Non-locking candidate ID scan (avoids InnoDB next-key gap locks on OR predicates). */
    public List<String> findClaimCandidateIds(Instant now, int maxAttempts, int limit) {
        return findClaimCandidateIds(now, maxAttempts, limit, List.of("REGRESSION"));
    }

    public List<String> findClaimCandidateIds(Instant now, int maxAttempts, int limit, List<String> purposes) {
        List<String> allowed = normalizePurposes(purposes);
        String in = placeholders(allowed.size());
        List<Object> args = new ArrayList<>();
        args.add(Timestamp.from(now));
        args.add(maxAttempts);
        args.addAll(allowed);
        args.add(limit);
        return jdbc.queryForList("""
                SELECT id FROM benchmark_runs
                WHERE deleted_at IS NULL
                  AND (status = 'QUEUED'
                       OR (status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < ? AND attempt < ?))
                  AND run_purpose IN (%s)
                ORDER BY created_at ASC, id ASC
                LIMIT ?
                """.formatted(in), String.class, args.toArray());
    }

    public List<String> findExhaustedCandidateIds(Instant now, int maxAttempts, int limit) {
        return findExhaustedCandidateIds(now, maxAttempts, limit, List.of("REGRESSION"));
    }

    public List<String> findExhaustedCandidateIds(Instant now, int maxAttempts, int limit, List<String> purposes) {
        List<String> allowed = normalizePurposes(purposes);
        String in = placeholders(allowed.size());
        List<Object> args = new ArrayList<>();
        args.add(Timestamp.from(now));
        args.add(maxAttempts);
        args.addAll(allowed);
        args.add(limit);
        return jdbc.queryForList("""
                SELECT id FROM benchmark_runs
                WHERE deleted_at IS NULL AND status = 'RUNNING'
                  AND lease_expires_at IS NOT NULL AND lease_expires_at < ? AND attempt >= ?
                  AND run_purpose IN (%s)
                ORDER BY lease_expires_at ASC, id ASC
                LIMIT ?
                """.formatted(in), String.class, args.toArray());
    }

    private static List<String> normalizePurposes(List<String> purposes) {
        if (purposes == null || purposes.isEmpty()) return List.of("REGRESSION");
        return purposes.stream().distinct().toList();
    }

    private static String placeholders(int count) {
        return String.join(",", Collections.nCopies(count, "?"));
    }

    /** Lock specific primary keys in deterministic ascending ID order (pure PK row locks, no gap locks). */
    public Map<String, RunRecord> lockByIdsOrdered(Collection<String> ids) {
        Map<String, RunRecord> out = new LinkedHashMap<>();
        if (ids == null || ids.isEmpty()) return out;
        List<String> sorted = ids.stream().distinct().sorted().toList();
        String placeholders = placeholders(sorted.size());
        for (RunRecord r : jdbc.query("SELECT " + COLUMNS + " FROM benchmark_runs WHERE id IN (" + placeholders + ") AND deleted_at IS NULL ORDER BY id ASC FOR UPDATE",
                this::map, sorted.toArray())) {
            out.put(r.id(), r);
        }
        return out;
    }

    public int markClaimed(String id, String workerId, long epoch, int attempt, Instant now, Instant leaseExpiresAt) {
        return markClaimed(id, workerId, epoch, attempt, now, leaseExpiresAt, List.of("REGRESSION"));
    }

    /** Atomic claim update guarded by the same run_purpose filter used for candidate scanning. */
    public int markClaimed(String id, String workerId, long epoch, int attempt, Instant now, Instant leaseExpiresAt,
                           List<String> purposes) {
        List<String> allowed = normalizePurposes(purposes);
        String in = placeholders(allowed.size());
        List<Object> args = new ArrayList<>();
        args.add(Timestamp.from(now));
        args.add(epoch);
        args.add(attempt);
        args.add(workerId);
        args.add(Timestamp.from(leaseExpiresAt));
        args.add(Timestamp.from(now));
        args.add(id);
        args.addAll(allowed);
        return jdbc.update("""
                UPDATE benchmark_runs
                SET status = 'RUNNING', started_at = COALESCE(started_at, ?), epoch = ?, attempt = ?,
                    lease_owner = ?, lease_expires_at = ?, finished_at = NULL, updated_at = ?
                WHERE id = ? AND deleted_at IS NULL AND (status = 'QUEUED' OR status = 'RUNNING')
                  AND run_purpose IN (%s)
                """.formatted(in), args.toArray());
    }

    public int renewLease(String id, Instant now, Instant leaseExpiresAt) {
        return jdbc.update("""
                UPDATE benchmark_runs SET lease_expires_at = ?, updated_at = ?
                WHERE id = ? AND status = 'RUNNING' AND deleted_at IS NULL
                """, ts(leaseExpiresAt), ts(now), id);
    }

    public int setStatus(String id, String status, Instant finishedAt, boolean clearLease, Instant now) {
        StringBuilder sql = new StringBuilder("UPDATE benchmark_runs SET status = ?, updated_at = ?");
        List<Object> args = new ArrayList<>();
        args.add(status);
        args.add(ts(now));
        if (finishedAt != null) { sql.append(", finished_at = ?"); args.add(ts(finishedAt)); }
        if (clearLease) { sql.append(", lease_owner = NULL, lease_expires_at = NULL"); }
        sql.append(" WHERE id = ? AND deleted_at IS NULL");
        args.add(id);
        return jdbc.update(sql.toString(), args.toArray());
    }

    /** Conditionally moves a CANCELLING run to CANCELLED (no result rows touched). */
    public int fallbackCancelIfExpired(String id, Instant now, Instant cutoff) {
        return jdbc.update("""
                UPDATE benchmark_runs
                SET status = 'CANCELLED', finished_at = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
                WHERE id = ? AND status = 'CANCELLING' AND deleted_at IS NULL
                  AND (updated_at < ? OR lease_owner IS NULL)
                """, ts(now), ts(now), id, ts(cutoff));
    }

    /** Scans all CANCELLING runs past the fallback window or without a lease owner. */
    public int fallbackCancelExpiredRuns(Instant now, Instant cutoff) {
        return jdbc.update("""
                UPDATE benchmark_runs
                SET status = 'CANCELLED', finished_at = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
                WHERE status = 'CANCELLING' AND deleted_at IS NULL
                  AND (updated_at < ? OR lease_owner IS NULL)
                """, ts(now), ts(now), ts(cutoff));
    }

    /** Number of child runs of an experiment that are still non-terminal. */
    public int countActiveByExperiment(String experimentId) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM benchmark_runs
                WHERE rsi_experiment_id = ? AND deleted_at IS NULL
                  AND status IN ('QUEUED', 'RUNNING', 'CANCELLING')
                """, Integer.class, experimentId);
        return count == null ? 0 : count;
    }

    public List<RunRecord> findActiveByExperiment(String experimentId) {
        return jdbc.query("SELECT " + COLUMNS + """
                 FROM benchmark_runs
                WHERE rsi_experiment_id = ? AND deleted_at IS NULL
                  AND status IN ('QUEUED', 'RUNNING')
                ORDER BY created_at ASC, id ASC
                """, this::map, experimentId);
    }

    /** Real executed case count: results with verdict <> NOT_RUN under non-deleted runs of the experiment. */
    public int countExecutedCasesByExperiment(String experimentId) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM benchmark_results br
                JOIN benchmark_runs r ON br.run_id = r.id
                WHERE r.rsi_experiment_id = ? AND r.deleted_at IS NULL
                  AND br.deleted_at IS NULL AND br.verdict <> 'NOT_RUN'
                """, Integer.class, experimentId);
        return count == null ? 0 : count;
    }

    public JsonNode parseJson(String raw) {
        if (raw == null) return null;
        try {
            JsonNode parsed = mapper.readTree(raw);
            if (parsed != null && parsed.isTextual()) {
                String inner = parsed.asText();
                if (inner.startsWith("{") || inner.startsWith("[")) return mapper.readTree(inner);
            }
            return parsed;
        } catch (Exception ex) {
            throw new ApiException(500, "INVALID_STORED_RUN", "已存运行 JSON 损坏");
        }
    }

    private RunRecord map(ResultSet rs, int rowNum) throws SQLException {
        int roundRaw = rs.getInt("rsi_round_no");
        Integer rsiRoundNo = rs.wasNull() ? null : roundRaw;
        return new RunRecord(
                rs.getString("id"), rs.getString("agent_key"), rs.getString("agent_release_id"),
                rs.getString("suite_id"), rs.getString("model_deployment_id"), rs.getString("corpus_rev"),
                rs.getString("runtime_profile_digest"), rs.getString("evaluator_version"), rs.getString("status"),
                rs.getString("created_by"), rs.getString("rerun_of_run_id"), rs.getString("frozen_manifest_json"),
                rs.getLong("epoch"), rs.getInt("attempt"), rs.getString("lease_owner"),
                instant(rs, "lease_expires_at"), rs.getString("idempotency_key"), rs.getString("request_digest"),
                instant(rs, "created_at"), instant(rs, "started_at"), instant(rs, "finished_at"), instant(rs, "updated_at"),
                rs.getString("candidate_version"), rs.getString("rsi_experiment_id"), rsiRoundNo,
                rs.getString("run_purpose"));
    }

    public static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp value = rs.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    public static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
