-- R16 / 008: run coordination columns and indexes.
-- Compatible with MySQL 8.4 and H2 MODE=MySQL; 12 business tables, 0 FOREIGN KEY.
-- Do not use IF NOT EXISTS or ALGORITHM= clauses (H2 incompatible).

ALTER TABLE benchmark_runs ADD COLUMN epoch BIGINT UNSIGNED NOT NULL DEFAULT 1;
ALTER TABLE benchmark_runs ADD COLUMN attempt INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE benchmark_runs ADD COLUMN lease_owner VARCHAR(128) NULL;
ALTER TABLE benchmark_runs ADD COLUMN lease_expires_at DATETIME(6) NULL;
ALTER TABLE benchmark_runs ADD COLUMN idempotency_key VARCHAR(128) NULL;
ALTER TABLE benchmark_runs ADD COLUMN request_digest CHAR(64) NULL;
CREATE UNIQUE INDEX uk_benchmark_runs_creator_idem ON benchmark_runs (created_by, idempotency_key);
CREATE INDEX idx_benchmark_runs_lease ON benchmark_runs (status, lease_expires_at);
