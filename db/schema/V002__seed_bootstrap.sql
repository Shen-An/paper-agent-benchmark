-- Minimal business identities and the first Agent catalog entry.
-- Authentication sessions/passwords are intentionally not stored here.

INSERT INTO users (id, display_name, role, created_at, updated_at, deleted_at)
SELECT 'admin', '管理员', 'ADMIN', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL
WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = 'admin');

INSERT INTO users (id, display_name, role, created_at, updated_at, deleted_at)
SELECT 'researcher-li', '李研究员', 'USER', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL
WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = 'researcher-li');

INSERT INTO agents (agent_key, name, description, enabled, disabled_reason, active_release_id, created_at, updated_at, deleted_at)
SELECT 'paper-agent', '论文 Agent', '论文阅读、引用核对、实验追溯与写作改进 Agent', 1, NULL, NULL, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL
WHERE NOT EXISTS (SELECT 1 FROM agents WHERE agent_key = 'paper-agent');
