-- Paper Agent Benchmark platform schema (MySQL 8.4).
-- Cross-table references are logical only: no FOREIGN KEY or ON DELETE CASCADE.

CREATE TABLE users (
    id VARCHAR(64) NOT NULL,
    display_name VARCHAR(128) NOT NULL,
    role VARCHAR(16) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id)
);

CREATE TABLE agents (
    agent_key VARCHAR(64) NOT NULL,
    name VARCHAR(128) NOT NULL,
    description VARCHAR(512) NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    disabled_reason VARCHAR(512) NULL,
    active_release_id VARCHAR(64) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (agent_key)
);

CREATE TABLE agent_releases (
    id VARCHAR(64) NOT NULL,
    agent_key VARCHAR(64) NOT NULL,
    version VARCHAR(32) NOT NULL,
    manifest_json JSON NOT NULL,
    manifest_sha256 CHAR(64) NOT NULL,
    bundle_digest CHAR(64) NOT NULL,
    eval_image_digest CHAR(64) NOT NULL,
    contract_version VARCHAR(32) NOT NULL,
    capabilities_json JSON NOT NULL,
    signature TEXT NOT NULL,
    signing_key_id VARCHAR(128) NOT NULL,
    published_by VARCHAR(64) NOT NULL,
    published_at DATETIME(6) NOT NULL,
    notes VARCHAR(512) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_agent_releases_agent_version UNIQUE (agent_key, version)
);
CREATE INDEX idx_agent_releases_agent_published ON agent_releases (agent_key, published_at);

CREATE TABLE model_deployments (
    id VARCHAR(64) NOT NULL,
    display_name VARCHAR(128) NOT NULL,
    provider VARCHAR(64) NOT NULL,
    model_id VARCHAR(128) NOT NULL,
    model_mode VARCHAR(24) NOT NULL,
    revision_label VARCHAR(64) NOT NULL,
    revision_status VARCHAR(16) NOT NULL,
    fingerprint CHAR(64) NULL,
    parameters JSON NULL,
    endpoint_policy JSON NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id)
);
CREATE INDEX idx_model_deployments_filter ON model_deployments (model_mode, provider, enabled, revision_status);

CREATE TABLE benchmark_cases (
    id VARCHAR(64) NOT NULL,
    case_key VARCHAR(32) NOT NULL,
    version VARCHAR(16) NOT NULL,
    title VARCHAR(256) NOT NULL,
    case_type VARCHAR(24) NOT NULL,
    status VARCHAR(24) NOT NULL,
    corpus_rev VARCHAR(128) NOT NULL,
    source_refs JSON NULL,
    prompt TEXT NOT NULL,
    expectation JSON NULL,
    rubric TEXT NOT NULL,
    author_id VARCHAR(64) NOT NULL,
    reviewed_by VARCHAR(64) NULL,
    reviewed_at DATETIME(6) NULL,
    review_reason VARCHAR(1000) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_benchmark_cases_key_version UNIQUE (case_key, version)
);
CREATE INDEX idx_benchmark_cases_status ON benchmark_cases (status);

CREATE TABLE benchmark_suites (
    id VARCHAR(64) NOT NULL,
    suite_key VARCHAR(64) NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    name VARCHAR(256) NOT NULL,
    description VARCHAR(512) NULL,
    purpose VARCHAR(16) NOT NULL,
    corpus_rev VARCHAR(128) NOT NULL,
    case_ids JSON NOT NULL,
    compatible_agents JSON NOT NULL,
    published_by VARCHAR(64) NOT NULL,
    published_at DATETIME(6) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_benchmark_suites_key_version UNIQUE (suite_key, version_no)
);
CREATE INDEX idx_benchmark_suites_purpose_published ON benchmark_suites (purpose, published_at);

CREATE TABLE benchmark_runs (
    id VARCHAR(64) NOT NULL,
    agent_key VARCHAR(64) NOT NULL,
    agent_release_id VARCHAR(64) NULL,
    candidate_version VARCHAR(64) NULL,
    rsi_experiment_id VARCHAR(64) NULL,
    rsi_round_no INT UNSIGNED NULL,
    run_purpose VARCHAR(24) NOT NULL,
    suite_id VARCHAR(64) NOT NULL,
    model_deployment_id VARCHAR(64) NOT NULL,
    corpus_rev VARCHAR(128) NOT NULL,
    runtime_profile_digest VARCHAR(64) NOT NULL,
    evaluator_version VARCHAR(64) NOT NULL,
    frozen_manifest_json JSON NOT NULL,
    status VARCHAR(24) NOT NULL,
    created_by VARCHAR(64) NOT NULL,
    rerun_of_run_id VARCHAR(64) NULL,
    created_at DATETIME(6) NOT NULL,
    started_at DATETIME(6) NULL,
    finished_at DATETIME(6) NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id)
);
CREATE INDEX idx_benchmark_runs_scope ON benchmark_runs (agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version, created_at);
CREATE INDEX idx_benchmark_runs_rsi ON benchmark_runs (rsi_experiment_id, rsi_round_no, run_purpose);
CREATE INDEX idx_benchmark_runs_status ON benchmark_runs (status);

CREATE TABLE benchmark_results (
    id VARCHAR(64) NOT NULL,
    run_id VARCHAR(64) NOT NULL,
    case_id VARCHAR(64) NOT NULL,
    verdict VARCHAR(24) NOT NULL,
    auto_verdict VARCHAR(24) NOT NULL,
    score DECIMAL(6,4) NULL,
    duration_ms INT UNSIGNED NULL,
    reason TEXT NULL,
    evidence_json JSON NULL,
    reviewed_by VARCHAR(64) NULL,
    reviewed_at DATETIME(6) NULL,
    review_note VARCHAR(1000) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_benchmark_results_run_case UNIQUE (run_id, case_id)
);
CREATE INDEX idx_benchmark_results_verdict ON benchmark_results (verdict);

CREATE TABLE benchmark_baselines (
    agent_key VARCHAR(64) NOT NULL,
    suite_id VARCHAR(64) NOT NULL,
    model_deployment_id VARCHAR(64) NOT NULL,
    runtime_profile_digest VARCHAR(64) NOT NULL,
    evaluator_version VARCHAR(64) NOT NULL,
    run_id VARCHAR(64) NOT NULL,
    set_by VARCHAR(64) NOT NULL,
    set_at DATETIME(6) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version)
);
CREATE INDEX idx_benchmark_baselines_run ON benchmark_baselines (run_id);

CREATE TABLE feedback (
    id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    agent_key VARCHAR(64) NOT NULL,
    agent_release_id VARCHAR(64) NULL,
    agent_version VARCHAR(32) NOT NULL,
    corpus_rev VARCHAR(128) NOT NULL,
    model_deployment_id VARCHAR(64) NULL,
    model_mode VARCHAR(24) NOT NULL,
    model_provider VARCHAR(64) NOT NULL,
    model_id VARCHAR(128) NOT NULL,
    rating VARCHAR(8) NOT NULL,
    status VARCHAR(16) NOT NULL,
    summary VARCHAR(512) NOT NULL,
    question TEXT NOT NULL,
    evidence_excerpt TEXT NOT NULL,
    consent_scope JSON NULL,
    source_device_id VARCHAR(64) NULL,
    source_message_id VARCHAR(128) NULL,
    client_op_id VARCHAR(128) NULL,
    converted_case_id VARCHAR(64) NULL,
    revoked_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_feedback_account_message UNIQUE (user_id, source_device_id, source_message_id),
    CONSTRAINT uk_feedback_device_op UNIQUE (source_device_id, client_op_id)
);
CREATE INDEX idx_feedback_status ON feedback (status, revoked_at, created_at);

CREATE TABLE rsi_experiments (
    id VARCHAR(64) NOT NULL,
    agent_key VARCHAR(64) NOT NULL,
    base_release_id VARCHAR(64) NOT NULL,
    selected_round_no INT UNSIGNED NULL,
    target_scope VARCHAR(512) NOT NULL,
    target_model_deployment_id VARCHAR(64) NOT NULL,
    runtime_profile_digest VARCHAR(64) NOT NULL,
    evaluator_version VARCHAR(64) NOT NULL,
    optimizer_resource VARCHAR(256) NULL,
    train_suite_id VARCHAR(64) NOT NULL,
    val_suite_id VARCHAR(64) NOT NULL,
    test_suite_id VARCHAR(64) NOT NULL,
    budget_json JSON NULL,
    execution_status VARCHAR(32) NOT NULL,
    adoption_status VARCHAR(24) NOT NULL,
    summary TEXT NULL,
    created_by VARCHAR(64) NOT NULL,
    adopted_by VARCHAR(64) NULL,
    adopted_at DATETIME(6) NULL,
    rolled_back_by VARCHAR(64) NULL,
    rolled_back_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (id)
);
CREATE INDEX idx_rsi_experiments_status ON rsi_experiments (agent_key, adoption_status, execution_status);

CREATE TABLE rsi_rounds (
    experiment_id VARCHAR(64) NOT NULL,
    round_no INT UNSIGNED NOT NULL,
    status VARCHAR(24) NOT NULL,
    parent_version VARCHAR(64) NOT NULL,
    candidate_version VARCHAR(64) NOT NULL,
    candidate_diff JSON NULL,
    selector_reason TEXT NULL,
    summary TEXT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    deleted_at DATETIME(6) NULL,
    PRIMARY KEY (experiment_id, round_no)
);
CREATE INDEX idx_rsi_rounds_status ON rsi_rounds (status);
