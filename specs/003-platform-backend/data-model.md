# Data Model · R07 平台后端基础

权威来源：[数据库设计](../../docs/design/database-design.md)。本文件只记录本批实现必须遵守的实体约束和 SQL 映射决策。

## 表集合

必须创建 12 张表：`users`、`agents`、`agent_releases`、`model_deployments`、`benchmark_cases`、`benchmark_suites`、`benchmark_runs`、`benchmark_results`、`benchmark_baselines`、`feedback`、`rsi_experiments`、`rsi_rounds`。

## 通用约束

- 所有表包含 `created_at DATETIME(6) NOT NULL`、`updated_at DATETIME(6) NOT NULL`、`deleted_at DATETIME(6) NULL`。
- 不创建物理 `FOREIGN KEY`、`ON DELETE CASCADE`；逻辑引用列按 `docs/design/database-design.md` 命名。
- ID 为应用生成的 `VARCHAR(64)` 或 `VARCHAR(128)`，不使用数据库自增主键。
- 时间使用 UTC `DATETIME(6)`。
- JSON 字段保存冻结清单、数组、参数和证据；查询、聚合和独立权限控制字段使用普通列。

## 本批读写实体

### `model_deployments`

不可变快照，`id` 为 `modelDeploymentId`。写入时计算 `fingerprint`（规范化快照的 SHA-256）；`revision_status=UNPINNED` 时允许 `fingerprint` 为空，但 API 必须返回风险状态。修改快照字段创建新 ID，`enabled` 可单独启停。

### `agents`

`agent_key` 为主键；`active_release_id` 为逻辑引用，切换前必须校验发布属于同一 `agent_key` 且未删除。停用时写入 `disabled_reason`，启用时清空或保留上次原因由 API 明确返回。

### `agent_releases`

`id` 为 `releaseId`，`agent_key + version` 唯一。`manifest_json` 保存去除 `signature` 的规范化清单，`manifest_sha256`、`bundle_digest`、`eval_image_digest`、`contract_version`、`capabilities_json`、`signature`、`signing_key_id` 原子写入。发布后快照字段不可更新。

### `users`

业务身份表，密码/会话/设备凭据由认证层管理。本批种子和测试使用 `id`、`display_name`、`role`；不新增密码列。

### `benchmark_*`、`feedback`、`rsi_*`

本批只创建 schema 与必要索引，不实现业务写接口；字段和约束以数据库设计为准。`rsi_experiments` 不创建派生 `rounds`、`val_delta_pp`、`test_delta_pp`、`candidate_version`、`selector_reason` 列；最终选择使用 `selected_round_no`。
