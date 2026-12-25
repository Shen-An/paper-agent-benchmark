package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.RsiRound;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class RsiRoundRepository {
    private static final String COLUMNS = """
            experiment_id, round_no, status, parent_version, candidate_version, candidate_diff,
            selector_reason, summary, created_at, updated_at, deleted_at, bundle_digest,
            memory_version, reflection_version, selector_reason_code
            """;
    private final JdbcTemplate jdbc;

    public RsiRoundRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<RsiRound> listByExperiment(String experimentId) {
        return jdbc.query("SELECT " + COLUMNS + " FROM rsi_rounds"
                + " WHERE experiment_id = ? AND deleted_at IS NULL ORDER BY round_no ASC", this::map, experimentId);
    }

    public RsiRound find(String experimentId, int roundNo) {
        List<RsiRound> rows = jdbc.query("SELECT " + COLUMNS + " FROM rsi_rounds"
                + " WHERE experiment_id = ? AND round_no = ? AND deleted_at IS NULL", this::map, experimentId, roundNo);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RsiRound findIncludingDeleted(String experimentId, int roundNo) {
        List<RsiRound> rows = jdbc.query("SELECT " + COLUMNS + " FROM rsi_rounds"
                + " WHERE experiment_id = ? AND round_no = ?", this::map, experimentId, roundNo);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public RsiRound findByCandidate(String experimentId, String candidateVersion) {
        List<RsiRound> rows = jdbc.query("SELECT " + COLUMNS + " FROM rsi_rounds"
                + " WHERE experiment_id = ? AND candidate_version = ? AND deleted_at IS NULL"
                + " ORDER BY round_no ASC LIMIT 1", this::map, experimentId, candidateVersion);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void insert(RsiRound r, Instant now) {
        jdbc.update("""
                INSERT INTO rsi_rounds
                (experiment_id, round_no, status, parent_version, candidate_version, candidate_diff,
                 selector_reason, summary, created_at, updated_at, deleted_at, bundle_digest,
                 memory_version, reflection_version, selector_reason_code)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
                """, r.experimentId(), r.roundNo(), r.status(), r.parentVersion(), r.candidateVersion(),
                r.candidateDiff(), r.selectorReason(), r.summary(), ts(now), ts(now), r.bundleDigest(),
                r.memoryVersion(), r.reflectionVersion(), r.selectorReasonCode());
    }

    /** Updates only non-null non-identity fields; candidate_version is never changed by an idempotent replay. */
    public int updateNonIdentity(String experimentId, int roundNo, String status, String bundleDigest,
                                 String candidateDiff, String summary, String selectorReason,
                                 String memoryVersion, String reflectionVersion, String selectorReasonCode,
                                 Instant now) {
        StringBuilder sql = new StringBuilder("UPDATE rsi_rounds SET updated_at = ?");
        List<Object> args = new ArrayList<>();
        args.add(ts(now));
        if (status != null) { sql.append(", status = ?"); args.add(status); }
        if (bundleDigest != null) { sql.append(", bundle_digest = ?"); args.add(bundleDigest); }
        if (candidateDiff != null) { sql.append(", candidate_diff = ?"); args.add(candidateDiff); }
        if (summary != null) { sql.append(", summary = ?"); args.add(summary); }
        if (selectorReason != null) { sql.append(", selector_reason = ?"); args.add(selectorReason); }
        if (memoryVersion != null) { sql.append(", memory_version = ?"); args.add(memoryVersion); }
        if (reflectionVersion != null) { sql.append(", reflection_version = ?"); args.add(reflectionVersion); }
        if (selectorReasonCode != null) { sql.append(", selector_reason_code = ?"); args.add(selectorReasonCode); }
        sql.append(" WHERE experiment_id = ? AND round_no = ? AND deleted_at IS NULL");
        args.add(experimentId);
        args.add(roundNo);
        return jdbc.update(sql.toString(), args.toArray());
    }

    public RsiRound map(ResultSet rs, int rowNum) throws SQLException {
        return new RsiRound(
                rs.getString("experiment_id"), rs.getInt("round_no"), rs.getString("status"),
                rs.getString("parent_version"), rs.getString("candidate_version"),
                rs.getString("candidate_diff"), rs.getString("selector_reason"), rs.getString("summary"),
                BenchmarkRunRepository.instant(rs, "created_at"), BenchmarkRunRepository.instant(rs, "updated_at"),
                BenchmarkRunRepository.instant(rs, "deleted_at"), rs.getString("bundle_digest"),
                rs.getString("memory_version"), rs.getString("reflection_version"),
                rs.getString("selector_reason_code"));
    }

    private static Timestamp ts(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }
}
