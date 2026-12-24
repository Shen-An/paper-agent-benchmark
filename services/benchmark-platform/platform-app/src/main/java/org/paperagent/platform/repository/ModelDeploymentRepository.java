package org.paperagent.platform.repository;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.ModelDeployment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class ModelDeploymentRepository {
    private final JdbcTemplate jdbc;
    private final boolean h2JsonLiteral;

    public ModelDeploymentRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.h2JsonLiteral = detectH2(jdbc);
    }

    private static boolean detectH2(JdbcTemplate jdbc) {
        try (Connection connection = jdbc.getDataSource().getConnection()) {
            return "H2".equalsIgnoreCase(connection.getMetaData().getDatabaseProductName());
        } catch (SQLException ex) {
            return false;
        }
    }

    public List<ModelDeployment> list(String modelMode, String provider, Boolean enabled, String revisionStatus) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, display_name, provider, model_id, model_mode, revision_label, revision_status,
                       fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at
                FROM model_deployments
                WHERE deleted_at IS NULL
                """);
        List<Object> args = new ArrayList<>();
        if (modelMode != null && !modelMode.isBlank()) { sql.append(" AND model_mode = ?"); args.add(modelMode); }
        if (provider != null && !provider.isBlank()) { sql.append(" AND provider = ?"); args.add(provider); }
        if (enabled != null) { sql.append(" AND enabled = ?"); args.add(enabled ? 1 : 0); }
        if (revisionStatus != null && !revisionStatus.isBlank()) { sql.append(" AND revision_status = ?"); args.add(revisionStatus); }
        sql.append(" ORDER BY created_at DESC, id DESC");
        return jdbc.query(sql.toString(), this::map, args.toArray());
    }

    public ModelDeployment findById(String id) {
        List<ModelDeployment> rows = jdbc.query("""
                SELECT id, display_name, provider, model_id, model_mode, revision_label, revision_status,
                       fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at
                FROM model_deployments WHERE id = ? AND deleted_at IS NULL
                """, this::map, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void insert(ModelDeployment value) {
        // H2 JSON columns treat a bound String as a JSON string scalar unless FORMAT JSON is used;
        // MySQL JSON columns parse bound JSON text directly.
        String jsonBind = h2JsonLiteral ? "? FORMAT JSON" : "?";
        String sql = "INSERT INTO model_deployments "
                + "(id, display_name, provider, model_id, model_mode, revision_label, revision_status, "
                + "fingerprint, parameters, endpoint_policy, enabled, created_at, updated_at, deleted_at) "
                + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, " + jsonBind + ", " + jsonBind
                + ", ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)";
        jdbc.update(sql, value.id(), value.displayName(), value.provider(), value.modelId(),
                value.modelMode(), value.revisionLabel(), value.revisionStatus(), value.modelFingerprint(),
                value.parametersJson(), value.endpointPolicyJson(), value.enabled() ? 1 : 0);
    }

    private ModelDeployment map(ResultSet rs, int rowNum) throws SQLException {
        return new ModelDeployment(
                rs.getString("id"), rs.getString("display_name"), rs.getString("provider"),
                rs.getString("model_id"), rs.getString("model_mode"), rs.getString("revision_label"),
                rs.getString("revision_status"), rs.getString("fingerprint"),
                rs.getString("parameters"), rs.getString("endpoint_policy"),
                rs.getInt("enabled") != 0,
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant());
    }
}
