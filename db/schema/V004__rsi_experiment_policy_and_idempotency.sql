-- R04 / 009: RSI experiment policy, idempotency and round audit columns.
-- Compatible with MySQL 8.4 and H2 MODE=MySQL; 12 business tables, 0 FOREIGN KEY.
-- Do not use IF NOT EXISTS or ALGORITHM= clauses (H2 incompatible).

ALTER TABLE rsi_experiments ADD COLUMN policy_id VARCHAR(64) NOT NULL DEFAULT 'policy.paper-wikiskill';
ALTER TABLE rsi_experiments ADD COLUMN idempotency_key VARCHAR(128) NULL;
ALTER TABLE rsi_experiments ADD COLUMN request_digest CHAR(64) NULL;
CREATE UNIQUE INDEX uk_rsi_experiments_creator_idem ON rsi_experiments (created_by, idempotency_key);
ALTER TABLE rsi_rounds ADD COLUMN bundle_digest CHAR(64) NULL;
ALTER TABLE rsi_rounds ADD COLUMN memory_version VARCHAR(64) NULL;
ALTER TABLE rsi_rounds ADD COLUMN reflection_version VARCHAR(64) NULL;
ALTER TABLE rsi_rounds ADD COLUMN selector_reason_code VARCHAR(64) NULL;
