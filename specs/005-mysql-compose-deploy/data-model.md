# Data Model · 005 MySQL Compose Deploy

本需求**不新增业务表、不写迁移 SQL**（`V003` 归 008）。持久化结构以既有 `db/schema/V001__initial_schema.sql`（12 张业务表）与 `V002__seed_bootstrap.sql` 为准，`flyway_schema_history` 由 Flyway 管理。本文件列出与 005 验收直接相关的实体/字段约束，供 `tasks.md` 引用；`S3ObjectStat` 为 005 新增的领域值对象（不落库）。

## 1. 数据库实体（既有，只读复用）

### User
- `User.id`: `VARCHAR(64)` 主键，非空；`V002` 种子 `admin`（`ADMIN`）与 `researcher-li`（`USER`）。
- `User.display_name`: `VARCHAR(128)` 非空，含中文（`管理员`、`李研究员`）。
- `User.role`: `VARCHAR(16)` 非空。

### Agent
- `Agent.agent_key`: `VARCHAR(64)` 主键，非空；`V002` 种子 `paper-agent`（`enabled=1`）。
- `Agent.enabled`: `TINYINT(1)` 非空默认 1。
- `Agent.active_release_id`: `VARCHAR(64)` 可空，逻辑指向 `AgentRelease.releaseId`（无物理外键）。
- `Agent.name`/`Agent.description`: `VARCHAR(128)`/`VARCHAR(512)`，含中文与 emoji。

### AgentRelease
- `AgentRelease.releaseId`（列 `id`）: `VARCHAR(64)` 主键，非空，ES384 签名 manifest 的 `releaseId`。
- `AgentRelease.agentKey`（列 `agent_key`）: `VARCHAR(64)` 非空，逻辑指向 `Agent.agent_key`。
- `AgentRelease.version`: `VARCHAR(32)` 非空；`(agent_key, version)` 唯一约束 `uk_agent_releases_agent_version`。
- `AgentRelease.manifestJson`（列 `manifest_json`）: `JSON` 非空，存 RFC 8785 规范化后的 manifest 文本；`AgentRelease.manifestSha256`（列 `manifest_sha256`）: `CHAR(64)` 非空。
- `AgentRelease.signature`: `TEXT` 非空，Base64URL（无 padding）96 字节 P1363 签名；`AgentRelease.signingKeyId`: `VARCHAR(128)` 非空（`release-key-2026`）。
- `AgentRelease.publishedAt`: `DATETIME(6)` 非空 UTC。

### ModelDeployment
- `ModelDeployment.id`: `VARCHAR(64)` 主键，非空（可客户端指定，重复时服务层返回 409 `MODEL_DEPLOYMENT_ALREADY_EXISTS`；并发插入漏出 `DuplicateKeyException` 由全局处理器映射 409 `RESOURCE_CONFLICT`）。
- `ModelDeployment.modelMode`: `VARCHAR(24)` 非空，本批使用合法值 `LOCAL_ENDPOINT`（枚举校验归 007）。
- `ModelDeployment.provider`: `VARCHAR(64)` 非空；`ModelDeployment.modelId`: `VARCHAR(128)` 非空。
- `ModelDeployment.revisionLabel`: `VARCHAR(64)` 非空，缺省 `UNPINNED`；`ModelDeployment.revisionStatus`: `VARCHAR(16)` 非空（`UNPINNED`/`PINNED`）。
- `ModelDeployment.modelFingerprint`（列 `fingerprint`）: `CHAR(64)` 可空，`UNPINNED` 时为 `NULL`。
- `ModelDeployment.parametersJson`（列 `parameters`）/ `ModelDeployment.endpointPolicyJson`（列 `endpoint_policy`）: `JSON` 可空。

### BenchmarkCase
- `BenchmarkCase.benchmarkCaseId`（列 `id`）: `VARCHAR(64)` 主键，格式 `{caseKey}@{version}`。
- `BenchmarkCase.caseKey`（列 `case_key`）: `VARCHAR(32)` 非空，不含 `@`；`BenchmarkCase.version`（列 `version`）: `VARCHAR(16)` 非空（`v1`…）；`(case_key, version)` 唯一约束 `uk_benchmark_cases_key_version`，冲突映射 `409 CASE_VERSION_EXISTS`。
- `BenchmarkCase.title`: `VARCHAR(256)` 非空；`BenchmarkCase.kind`（列 `case_type`）: `VARCHAR(24)` 非空，合法值 `QA`/`CITATION_CHECK`/`TASK`。
- `BenchmarkCase.status`: `VARCHAR(24)` 非空，生命周期 `DRAFT → IN_REVIEW → APPROVED / CHANGES_REQUESTED`。
- `BenchmarkCase.corpusRevisionId`（列 `corpus_rev`）: `VARCHAR(128)` 非空；`BenchmarkCase.sourceIds`（列 `source_refs`）/ `BenchmarkCase.expectation`: `JSON` 可空；`BenchmarkCase.input`（列 `prompt`）/ `BenchmarkCase.rubric`: `TEXT` 非空。
- `BenchmarkCase.reviewedAt`: `DATETIME(6)` 可空 UTC；`BenchmarkCase.reviewReason`: `VARCHAR(1000)` 可空。
- `BenchmarkCase.deletedAt`（列 `deleted_at`）: `DATETIME(6)` 可空，所有查询过滤 `deleted_at IS NULL`（软删除）。

### BenchmarkSuite
- `BenchmarkSuite.benchmarkSuiteId`（列 `id`）: `VARCHAR(64)` 主键，格式 `{suiteKey}-v{versionNo}`。
- `BenchmarkSuite.suiteKey`（列 `suite_key`）: `VARCHAR(64)` 非空；`BenchmarkSuite.versionNo`（列 `version_no`）: `INT UNSIGNED` 非空，`0` 为草稿，`(suite_key, version_no)` 唯一约束 `uk_benchmark_suites_key_version`，冲突返回 `409 SUITE_CONCURRENT_MODIFICATION` 或 `BENCHMARK_SUITE_ALREADY_EXISTS`。
- `BenchmarkSuite.name`: `VARCHAR(256)` 非空；`BenchmarkSuite.description`: `VARCHAR(512)` 可空；`BenchmarkSuite.purpose`: `VARCHAR(16)` 非空，枚举 `REGRESSION/TRAIN/VAL/TEST/RSI_TRAIN/RSI_VAL/RSI_TEST`；`BenchmarkSuite.corpusRevisionId`（列 `corpus_rev`）: `VARCHAR(128)` 非空。
- `BenchmarkSuite.caseIds`（列 `case_ids`）: `JSON` 非空，成员用例 ID 数组，发布时校验全部 `APPROVED` 且语料一致；`BenchmarkSuite.compatibleAgents`（列 `compatible_agents`）: `JSON` 非空。
- `BenchmarkSuite.publishedAt`: `DATETIME(6)` 非空 UTC。

### BenchmarkRun（005 仅验证持久化与迁移保真，不实现运行 API）
- `BenchmarkRun.id`: `VARCHAR(64)` 主键；`BenchmarkRun.agentKey`、`BenchmarkRun.runPurpose`（`VARCHAR(24)`）、`BenchmarkRun.suiteId`、`BenchmarkRun.modelDeploymentId`、`BenchmarkRun.corpusRev`（`VARCHAR(128)`）、`BenchmarkRun.runtimeProfileDigest`、`BenchmarkRun.evaluatorVersion`、`BenchmarkRun.frozenManifestJson`（`JSON` 非空）、`BenchmarkRun.status`（`VARCHAR(24)`）、`BenchmarkRun.createdBy` 均非空。
- `BenchmarkRun.createdAt`/`startedAt`/`finishedAt`/`updatedAt`: `DATETIME(6)` UTC（后两者可空）。
- 008 的 `V003` 预期给该表新增可空/带默认值的协调列；005 迁移脚本必须把 `V003` 后新增列排除在旧字段值比对之外，并单独校验新增列默认值/空值，且业务表数量仍为 12、外键 0。

### 其余业务表（Feedback / BenchmarkResult / BenchmarkBaseline / RsiExperiment / RsiRound）
- 005 不做业务 API 操作；迁移脚本按 `db/schema/V*.sql` 动态对全部 12 张表做行数与旧字段快照比对（含 NULL），确保 V003 后旧数据零差异。

### 通用约束
- 所有表 `created_at`/`updated_at`/`deleted_at` 均为 `DATETIME(6)`（`deleted_at` 可空）；连接串固定 `serverTimezone=UTC`、`connectionTimeZone=UTC`（JDBC URL `serverTimezone=UTC` 已足够），应用层 `TimeZone.setDefault(UTC)`，写入 `CURRENT_TIMESTAMP(6)` 与 `Instant` 参数，读出 `rs.getTimestamp(...).toInstant()`。
- 字符串列默认继承库级 `utf8mb4` / `utf8mb4_unicode_ci`；中文、emoji（4 字节 UTF-8）写入/读取一致、不截断。
- 全部跨表引用为逻辑引用：无 `FOREIGN KEY`、无 `ON DELETE CASCADE`；`information_schema.table_constraints` 中 `FOREIGN KEY` 计数恒为 0。
- Flyway `flyway_schema_history` 不纳入业务表计数（12 张业务表 + 1 张 Flyway 历史表）。

## 2. 005 新增领域值对象（不落库）

### StoredObject（`org.paperagent.platform.storage.StoredObject`）
- `key`: String，规范化后的对象 key（必须以 `evidence/` 或 `artifacts/` 开头）。
- `bytes`: `byte[]`，对象原始字节。
- `contentType`: String，写入时的 Content-Type（可为 null/缺省 `application/octet-stream`）。
- `sha256`: String，64 位小写十六进制 SHA-256，`get` 返回对象已通过校验的摘要（优先 metadata，缺失时由实现回读重算）。
- `size`: long，字节数，等于 `bytes.length`；>1 MiB 的对象须完整读写。

### ObjectStat（`org.paperagent.platform.storage.ObjectStat`）
- `key`: String；`size`: long（`headObject.contentLength()`）；`contentType`: String；`sha256`: String（64 位小写 hex，来自 metadata `sha256`；缺失时由 `stat` 回读字节重算，保证非空且正确）。

### S3StorageProperties（`org.paperagent.platform.storage.S3StorageProperties`，前缀 `platform.storage.s3`）
- `enabled`: boolean，默认 `false`（env `S3_ENABLED`）。`false` 时不创建 `S3Client`/`S3ObjectStore` Bean。
- `endpoint`: String，默认 `http://127.0.0.1:18333`（env `S3_ENDPOINT`，Compose 为 `http://s3:8333`）。
- `region`: String，默认 `us-east-1`（env `S3_REGION`）。
- `bucket`: String，默认 `paper-agent-evidence`（env `S3_BUCKET`）。
- `accessKey`/`secretKey`: String，默认空（env `S3_ACCESS_KEY`/`S3_SECRET_KEY`）；`enabled=true` 时必须非空，否则启动失败给出清晰错误（不打印密钥本身）。

### Redis 探针状态（不落库，仅在内存）
- `RedisCoordinationProbe.available`: boolean，探针最近一次结果；`lastSuccessAt`/`lastFailureAt`: Instant（可空）；`consecutiveFailures`: int。仅用于诊断日志与自检，不参与业务决策。
