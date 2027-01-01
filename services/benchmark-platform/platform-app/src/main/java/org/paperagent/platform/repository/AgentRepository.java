package org.paperagent.platform.repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import org.paperagent.platform.domain.AgentRelease;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class AgentRepository {
    private final JdbcTemplate jdbc;

    public AgentRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public AgentRecord findAgent(String agentKey) {
        List<AgentRecord> rows = jdbc.query("""
                SELECT agent_key, name, description, enabled, disabled_reason, active_release_id, created_at, updated_at
                FROM agents WHERE agent_key = ? AND deleted_at IS NULL
                """, this::mapAgent, agentKey);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public List<AgentRecord> listAgents() {
        return jdbc.query("""
                SELECT agent_key, name, description, enabled, disabled_reason, active_release_id, created_at, updated_at
                FROM agents WHERE deleted_at IS NULL ORDER BY agent_key
                """, this::mapAgent);
    }

    public List<AgentRelease> listReleases(String agentKey) {
        return jdbc.query("""
                SELECT id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest,
                       contract_version, capabilities_json, signature, signing_key_id, published_by, published_at, notes
                FROM agent_releases WHERE agent_key = ? AND deleted_at IS NULL
                ORDER BY published_at DESC, id DESC
                """, this::mapRelease, agentKey);
    }

    public AgentRelease findRelease(String releaseId) {
        List<AgentRelease> rows = jdbc.query("""
                SELECT id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest,
                       contract_version, capabilities_json, signature, signing_key_id, published_by, published_at, notes
                FROM agent_releases WHERE id = ? AND deleted_at IS NULL
                """, this::mapRelease, releaseId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public void insertRelease(AgentRelease value) {
        jdbc.update("""
                INSERT INTO agent_releases
                (id, agent_key, version, manifest_json, manifest_sha256, bundle_digest, eval_image_digest,
                 contract_version, capabilities_json, signature, signing_key_id, published_by, published_at,
                 notes, created_at, updated_at, deleted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)
                """, value.releaseId(), value.agentKey(), value.version(), value.manifestJson(),
                value.manifestSha256(), value.bundleDigest(), value.evalImageDigest(), value.contractVersion(),
                value.capabilitiesJson(), value.signature(), value.signingKeyId(), value.publishedBy(),
                value.notes());
    }

    /** Refreshes a platform-owned built-in release when the evaluation image or bundle was rebuilt. */
    public int updateRelease(AgentRelease value) {
        return jdbc.update("""
                UPDATE agent_releases SET version = ?, manifest_json = ?, manifest_sha256 = ?,
                       bundle_digest = ?, eval_image_digest = ?, contract_version = ?, capabilities_json = ?,
                       signature = ?, signing_key_id = ?, published_by = ?, notes = ?,
                       updated_at = CURRENT_TIMESTAMP(6)
                WHERE id = ? AND deleted_at IS NULL
                """, value.version(), value.manifestJson(), value.manifestSha256(), value.bundleDigest(),
                value.evalImageDigest(), value.contractVersion(), value.capabilitiesJson(), value.signature(),
                value.signingKeyId(), value.publishedBy(), value.notes(), value.releaseId());
    }

    public void setAvailability(String agentKey, boolean enabled, String reason) {
        jdbc.update("""
                UPDATE agents SET enabled = ?, disabled_reason = ?, updated_at = CURRENT_TIMESTAMP(6)
                WHERE agent_key = ? AND deleted_at IS NULL
                """, enabled ? 1 : 0, enabled ? null : reason, agentKey);
    }

    public int setActiveRelease(String agentKey, String releaseId) {
        return jdbc.update("""
                UPDATE agents SET active_release_id = ?, updated_at = CURRENT_TIMESTAMP(6)
                WHERE agent_key = ? AND deleted_at IS NULL
                """, releaseId, agentKey);
    }

    public void insertAgentIfMissing(String agentKey, String name, String description) {
        jdbc.update("""
                INSERT INTO agents (agent_key, name, description, enabled, disabled_reason, active_release_id, created_at, updated_at, deleted_at)
                SELECT ?, ?, ?, 1, NULL, NULL, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL
                WHERE NOT EXISTS (SELECT 1 FROM agents WHERE agent_key = ?)
                """, agentKey, name, description, agentKey);
    }

    private AgentRecord mapAgent(ResultSet rs, int rowNum) throws SQLException {
        return new AgentRecord(rs.getString("agent_key"), rs.getString("name"), rs.getString("description"),
                rs.getInt("enabled") != 0, rs.getString("disabled_reason"), rs.getString("active_release_id"),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant());
    }

    private AgentRelease mapRelease(ResultSet rs, int rowNum) throws SQLException {
        return new AgentRelease(rs.getString("id"), rs.getString("agent_key"), rs.getString("version"),
                rs.getString("manifest_json"), rs.getString("manifest_sha256"), rs.getString("bundle_digest"),
                rs.getString("eval_image_digest"), rs.getString("contract_version"), rs.getString("capabilities_json"),
                rs.getString("signature"), rs.getString("signing_key_id"), rs.getString("published_by"),
                rs.getTimestamp("published_at").toInstant(), rs.getString("notes"));
    }

    public record AgentRecord(String agentKey, String name, String description, boolean enabled,
                              String disabledReason, String activeReleaseId, Instant createdAt, Instant updatedAt) {
    }
}
