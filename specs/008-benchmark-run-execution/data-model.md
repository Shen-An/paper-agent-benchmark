# Data Model · Benchmark 云端离线评测运行闭环（R16）

**Canonical Source**：本文件是所有 008 运行实体字段约束的唯一权威来源；`tasks.md` 的实现任务通过 `data-model.md` + `Entity.field` 显式引用约束，不重复抄写约束值。
**基准文档**：[database-design.md](../../docs/design/database-design.md) §4.7–4.9、§6、§7；[spec.md](./spec.md) §5；[frozen-manifest.schema.json](./contracts/frozen-manifest.schema.json)。

## 1. 关系与不变式

```text
benchmark_runs (1) ──< benchmark_results (N)       逻辑外键 run_id，无物理 FK
benchmark_runs.frozen_manifest_json                创建后永不 UPDATE（只在 INSERT 写入）
benchmark_runs.rerun_of_run_id                     逻辑自引用，复跑新行复制清单（仅顶层 runId 改新值）
benchmark_results.evidence_json                    结构化证据摘要数组；大对象存 S3 evidence/runs/{runId}/
```

- 业务表恒 **12 张**、`FOREIGN KEY` 恒 **0**；`V003` 只给 `benchmark_runs` 加 6 列 2 索引，不建第 13 张表。
- 所有表的审计列 `created_at`/`updated_at` 为 `DATETIME(6)` UTC、`deleted_at` 为 `DATETIME(6) NULL`，全部查询显式带 `deleted_at IS NULL`。
- 派生指标全部由 `benchmark_results` 实时聚合，不在 `benchmark_runs` 落冗余计数列。
- `frozen_manifest_json`、`evidence_json` 读回解析沿用既有 JSON 双编码兜底：先 `mapper.readTree`，若结果为 textual 且内容以 `{`/`[` 开头则二次解析；MySQL 8.4 与 H2 均不得出现双编码。

## 2. `V003__benchmark_run_coordination.sql` 完整 DDL（Wave 2b 原样落盘）

```sql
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
```

> 唯一索引 `(created_by, idempotency_key)` 依赖 MySQL 唯一索引允许多个 `NULL` 的特性；H2 `MODE=MySQL` 同样允许多个 `NULL`，由 `SchemaContractTest` 与真实 MySQL 8.4 集成测试双重验证。

## 3. 运行状态机（7 态）

| 当前状态 | 触发事件 | 目标状态 | 副作用与守卫 |
| --- | --- | --- | --- |
| （无） | `POST /benchmark-runs` | `QUEUED` | 同事务冻结清单、预插全部 `NOT_RUN` 结果行、`epoch=1`、`attempt=0` |
| `QUEUED` | `claim` | `RUNNING` | 首次 `started_at=now`、`epoch` 保持 1、`attempt=1`、写 `lease_owner`/`lease_expires_at` |
| `RUNNING` | 租约过期且 `attempt < maxAttempts` 后 `claim` | `RUNNING` | `epoch=epoch+1`、`attempt=attempt+1`、新 `lease_owner`/`lease_expires_at` |
| `RUNNING` | 租约过期且 `attempt >= maxAttempts` 后 `claim` | `REVIEW_REQUIRED` 或 `COMPLETED` | 剩余 `NOT_RUN`（未复核）→ `INFRA_ERROR`（`WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`）、清租约、写 `finished_at`；按剩余 `PENDING_REVIEW` > 0 定态，不返给 Worker |
| `RUNNING`/`CANCELLING` | `complete FINISHED` | `REVIEW_REQUIRED` 或 `COMPLETED` | 剩余 `NOT_RUN` → `INFRA_ERROR`（`EXECUTION_TERMINATED_BEFORE_RUN`）、清租约、写 `finished_at`；`PENDING_REVIEW > 0` 则 `REVIEW_REQUIRED`（不写 `finished_at`） |
| `QUEUED` | `cancel` | `CANCELLED` | 清租约、写 `finished_at`、结果全保持 `NOT_RUN` |
| `RUNNING` | `cancel` | `CANCELLING` | 写 `updated_at=now`（兜底计时基准）、不清租约 |
| `CANCELLING` | `complete CANCELLED` 或兜底超时/`lease_owner IS NULL` | `CANCELLED` | 写 `finished_at`、清租约；未跑保持 `NOT_RUN`，已提交结果保留 |
| `RUNNING`/`CANCELLING` | `complete FAILED` | `FAILED` | 写 `finished_at`、清租约；结果行不动；仅控制面致命错误使用 |
| `REVIEW_REQUIRED` | `PUT .../review` 清零最后一条 `PENDING_REVIEW` | `COMPLETED` | 同事务写 `finished_at`；保留 `auto_verdict`/`reason` |
| 终态（`COMPLETED`/`CANCELLED`/`FAILED`） | `cancel`/`review` | 不变 | `cancel` 幂等 `200` 返回当前状态；`review` 返回 `409 INVALID_REVIEW_STATE` |

## 4. 实体字段约束

### 4.1 `BenchmarkRun`（表 `benchmark_runs`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `BenchmarkRun.id` | `VARCHAR(64) NOT NULL PK` | 平台生成 `RUN-<hex>`，≤64 字符 |
| `BenchmarkRun.agentKey` | `VARCHAR(64) NOT NULL` | 从 `agent_releases.agent_key` 推导，禁止调用方伪造 |
| `BenchmarkRun.agentReleaseId` | `VARCHAR(64) NULL` | 常规运行必填且指向有效发布；与 `candidateVersion` 二选一 |
| `BenchmarkRun.candidateVersion` | `VARCHAR(64) NULL` | 本批普通运行必须 `NULL`，非空 → `422 AGENT_SUITE_INCOMPATIBLE` |
| `BenchmarkRun.rsiExperimentId` | `VARCHAR(64) NULL` | 本批普通运行必须 `NULL`，非空 → `422 AGENT_SUITE_INCOMPATIBLE` |
| `BenchmarkRun.rsiRoundNo` | `INT UNSIGNED NULL` | 本批普通运行固定 `NULL` |
| `BenchmarkRun.runPurpose` | `VARCHAR(24) NOT NULL` | 本批仅 `REGRESSION` |
| `BenchmarkRun.suiteId` | `VARCHAR(64) NOT NULL` | 指向已发布 `benchmark_suites.id`（`version_no > 0`） |
| `BenchmarkRun.modelDeploymentId` | `VARCHAR(64) NOT NULL` | 指向 `model_deployments.id`，须 `LOCAL_ENDPOINT` 且 `enabled=true` |
| `BenchmarkRun.corpusRev` | `VARCHAR(128) NOT NULL` | 复制评测集 `corpus_rev`，匹配 `^[A-Za-z0-9._-]{1,128}$` 且快照目录含 `index.md` |
| `BenchmarkRun.runtimeProfileDigest` | `VARCHAR(64) NOT NULL` | 64 位小写 SHA-256，与清单 `runtimeProfileDigest` 一致 |
| `BenchmarkRun.evaluatorVersion` | `VARCHAR(64) NOT NULL` | 007 `RuntimeProfileSupport.SUPPORTED_EVALUATOR_VERSIONS` 支持值，默认 `rules-v1` |
| `BenchmarkRun.frozenManifestJson` | `JSON NOT NULL` | **只在 INSERT 写入**，任何 UPDATE SQL 禁止包含此列；复跑复制原值仅改顶层 `runId` |
| `BenchmarkRun.status` | `VARCHAR(24) NOT NULL` | 7 态枚举：`QUEUED`/`RUNNING`/`REVIEW_REQUIRED`/`COMPLETED`/`CANCELLING`/`CANCELLED`/`FAILED` |
| `BenchmarkRun.createdBy` | `VARCHAR(64) NOT NULL` | 从 `ActorResolver.userId` 取，作为幂等唯一键左列 |
| `BenchmarkRun.rerunOfRunId` | `VARCHAR(64) NULL` | 复跑新行指向原 `runId`，非复跑为 `NULL` |
| `BenchmarkRun.epoch` | `BIGINT UNSIGNED NOT NULL DEFAULT 1` | 当前执行代次；首次 claim 保持 1，过期重领 `epoch+1` |
| `BenchmarkRun.attempt` | `INT UNSIGNED NOT NULL DEFAULT 0` | 累计领取次数，每次 claim +1；`maxAttempts` 默认 3 |
| `BenchmarkRun.leaseOwner` | `VARCHAR(128) NULL` | 当前租约 `workerId`，终态/兜底后置 `NULL` |
| `BenchmarkRun.leaseExpiresAt` | `DATETIME(6) NULL` | UTC 租约到期时间，`claim`/`heartbeat` 按 `leaseSeconds`（默认 60，10–300）计算 |
| `BenchmarkRun.idempotencyKey` | `VARCHAR(128) NULL` | 1–128 字符；与 `createdBy` 组成唯一索引；未传为 `NULL` |
| `BenchmarkRun.requestDigest` | `CHAR(64) NULL` | 规范化创建请求（不含 `idempotencyKey` 本身）的 SHA-256，同键异摘要 `409` |
| `BenchmarkRun.createdAt` | `DATETIME(6) NOT NULL` | UTC，列表排序 `created_at DESC, id DESC` |
| `BenchmarkRun.startedAt` | `DATETIME(6) NULL` | 首次 claim 写 `COALESCE(started_at, now)`，重领不覆盖 |
| `BenchmarkRun.finishedAt` | `DATETIME(6) NULL` | `COMPLETED`/`CANCELLED`/`FAILED` 写入，`REVIEW_REQUIRED` 不写 |
| `BenchmarkRun.updatedAt` | `DATETIME(6) NOT NULL` | 状态变更刷新；进入 `CANCELLING` 必刷新；`CANCELLING` 下心跳**不刷新** |
| `BenchmarkRun.deletedAt` | `DATETIME(6) NULL` | 软删除时间，查询过滤 `deleted_at IS NULL` |

### 4.2 `BenchmarkResult`（表 `benchmark_results`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `BenchmarkResult.id` | `VARCHAR(64) NOT NULL PK` | `"res-" + UUID去横线前24位`，≤64 |
| `BenchmarkResult.runId` | `VARCHAR(64) NOT NULL` | 与 `caseId` 组成 `UNIQUE(run_id, case_id)` |
| `BenchmarkResult.caseId` | `VARCHAR(64) NOT NULL` | 用例真实 `id`（如 `C-1001@v1`），顺序取 `suite.benchmarkCaseIds` |
| `BenchmarkResult.verdict` | `VARCHAR(24) NOT NULL` | 5 态：`NOT_RUN`/`PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`；Worker 只写 4 态（不含 `NOT_RUN`） |
| `BenchmarkResult.autoVerdict` | `VARCHAR(24) NOT NULL` | 创建时 `NOT_RUN`，仅首次自动判定写入；人工复核绝不覆盖 |
| `BenchmarkResult.score` | `DECIMAL(6,4) NULL` | `NULL` 或 `0.0..1.0`；`INFRA_ERROR` 固定 `NULL`；不参与通过率计算 |
| `BenchmarkResult.durationMs` | `INT UNSIGNED NULL` | `NULL` 或非负整数 |
| `BenchmarkResult.reason` | `TEXT NULL` | 自动判定中文说明；输入超 8000 字截断至 ≤8000；人工复核不覆盖 |
| `BenchmarkResult.evidenceJson` | `JSON NULL` | 结构化数组，默认 `'[]'`；每项遵循 `EvidenceItem`，大对象绝不内联 |
| `BenchmarkResult.reviewedBy` | `VARCHAR(64) NULL` | 人工复核人 `ActorResolver.userId`；非 NULL 后 Worker 不得覆盖 |
| `BenchmarkResult.reviewedAt` | `DATETIME(6) NULL` | 非 NULL 表示已复核锁定，条件更新守卫 `reviewed_at IS NULL` |
| `BenchmarkResult.reviewNote` | `VARCHAR(1000) NULL` | 人工复核理由，trim 后非空且 ≤1000 字符 |
| `BenchmarkResult.createdAt` | `DATETIME(6) NOT NULL` | 运行创建时预插 |
| `BenchmarkResult.updatedAt` | `DATETIME(6) NOT NULL` | 判定或复核刷新 |
| `BenchmarkResult.deletedAt` | `DATETIME(6) NULL` | 软删除时间，聚合过滤 `deleted_at IS NULL` |

### 4.3 `RunOutcomeCounts` 与 `RunMetrics`（实时派生，不落库）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `RunOutcomeCounts.PASSED` | `int` | ≥0，五键恒齐全，缺省补 `0` |
| `RunOutcomeCounts.FAILED` | `int` | ≥0 |
| `RunOutcomeCounts.PENDING_REVIEW` | `int` | ≥0 |
| `RunOutcomeCounts.INFRA_ERROR` | `int` | ≥0 |
| `RunOutcomeCounts.NOT_RUN` | `int` | ≥0；五键之和恒等于 `totalCount` |
| `RunMetrics.totalCount` | `int` | `n1+n2+n3+n4+n5` |
| `RunMetrics.executedCount` | `int` | `totalCount - NOT_RUN` |
| `RunMetrics.decidableCount` | `int` | `PASSED + FAILED`；凡「已判定用例数」均指此值 |
| `RunMetrics.passRate` | `Double NULL` | `decidableCount == 0 ? null : round4(PASSED / decidableCount)`，`0`–`1` 小数，4 位 HALF_UP |
| `RunMetrics.coverageRate` | `Double NULL` | `totalCount == 0 ? null : round4(decidableCount / totalCount)`（`spec.md:96`，不是 `executedCount/totalCount`），`0`–`1` 小数，4 位 HALF_UP |
| `RunMetrics.outcomeCounts` | `RunOutcomeCounts` | 由单次 `GROUP BY run_id, verdict`（过滤 `deleted_at IS NULL`）批量聚合 |

### 4.4 `FrozenManifest` 及其嵌套快照（JSON Schema 见 `contracts/frozen-manifest.schema.json`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `FrozenManifest.schemaVersion` | `int` | 固定 `1` |
| `FrozenManifest.runId` | `string` | 与 `BenchmarkRun.id` 一致；rerun 时仅改顶层本字段为新 `runId` |
| `FrozenManifest.runPurpose` | `string` | 固定 `REGRESSION` |
| `FrozenManifest.agent` | `FrozenAgentSnapshot` | 必填对象 |
| `FrozenManifest.model` | `FrozenModelSnapshot` | 必填对象，密钥字段脱敏 |
| `FrozenManifest.suite` | `FrozenSuiteSnapshot` | 必填对象，内嵌有序用例完整快照 |
| `FrozenManifest.runtimeProfile` | `RuntimeProfile` | 007 `RuntimeProfileSupport.normalize` 归一化对象 |
| `FrozenManifest.runtimeProfileDigest` | `string` | 64 位 SHA-256，与 `benchmark_runs.runtime_profile_digest` 一致 |
| `FrozenManifest.evaluatorVersion` | `string` | 默认 `rules-v1` |
| `FrozenManifest.evaluatorVersionId` | `string` | 与 `evaluatorVersion` 同值别名 |
| `FrozenManifest.comparisonScope` | `ComparisonScope` | 五字段对象 |
| `FrozenManifest.comparisonScopeKey` | `string` | `ComparisonScopeSupport.comparisonScopeKey` 产出 64 位 SHA-256 |
| `FrozenManifest.requestedChangeDimension` | `string NULL` | 可选，trim 后参与 `request_digest` |
| `FrozenManifest.scoringPolicy` | `string` | 固定 `"RULES_ONLY_DEC04"` |
| `FrozenManifest.llmJudgeEnabled` | `boolean` | 固定 `false` |
| `FrozenManifest.authorizationScope` | `object` | 含 `corpusRevs`、`bundleDigests` 白名单数组 |
| `FrozenManifest.createdBy` | `string` | 发起人 |
| `FrozenManifest.createdAt` | `string` | ISO-8601 UTC |

#### `FrozenAgentSnapshot`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `FrozenAgentSnapshot.agentKey` | `string` | 来自 `AgentRelease.agentKey` |
| `FrozenAgentSnapshot.agentReleaseId` | `string` | 来自 `AgentRelease.releaseId` |
| `FrozenAgentSnapshot.version` | `string` | 来自 `AgentRelease.version` |
| `FrozenAgentSnapshot.bundleDigest` | `string` | 64 位十六进制 |
| `FrozenAgentSnapshot.evalImageDigest` | `string` | 64 位十六进制（不带 `sha256:` 前缀，与 `agent_releases.eval_image_digest` 一致） |
| `FrozenAgentSnapshot.contractVersion` | `string` | 来自发布清单 |
| `FrozenAgentSnapshot.manifestSha256` | `string` | 来自 `AgentRelease.manifestSha256` |

#### `FrozenModelSnapshot`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `FrozenModelSnapshot.modelDeploymentId` | `string` | 来自 `ModelDeployment.id` |
| `FrozenModelSnapshot.displayName` | `string` | 展示名 |
| `FrozenModelSnapshot.provider` | `string` | 模型提供方 |
| `FrozenModelSnapshot.modelId` | `string` | 冻结模型标识 |
| `FrozenModelSnapshot.modelMode` | `string` | 固定 `LOCAL_ENDPOINT` |
| `FrozenModelSnapshot.revisionLabel` | `string` | 修订标签，缺省 `UNPINNED` |
| `FrozenModelSnapshot.revisionStatus` | `string` | `PINNED` 或 `UNPINNED` |
| `FrozenModelSnapshot.modelFingerprint` | `string` | 007 修正后非空的 64 位配置指纹 |
| `FrozenModelSnapshot.parameters` | `object` | 解析后的生成参数对象 |
| `FrozenModelSnapshot.endpointPolicy` | `object` | 非敏感端点策略；剔除键名（忽略大小写）含 `apikey`/`api_key`/`secret`/`token`/`password` 的字段 |

#### `FrozenSuiteSnapshot` 与 `FrozenCaseSnapshot`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `FrozenSuiteSnapshot.benchmarkSuiteId` | `string` | 已发布版本 ID |
| `FrozenSuiteSnapshot.suiteKey` | `string` | 评测集系列键 |
| `FrozenSuiteSnapshot.versionNo` | `int` | `> 0` |
| `FrozenSuiteSnapshot.purpose` | `string` | 固定 `REGRESSION` |
| `FrozenSuiteSnapshot.corpusRev` | `string` | 匹配 `^[A-Za-z0-9._-]{1,128}$` |
| `FrozenSuiteSnapshot.benchmarkCaseIds` | `string[]` | 有序用例 ID 列表，与预插结果行集合精确相等 |
| `FrozenSuiteSnapshot.cases` | `FrozenCaseSnapshot[]` | 每个 ID 对应一份完整原样快照 |
| `FrozenCaseSnapshot.id` | `string` | 用例版本 ID（≤64，如 `C-1001@v1`） |
| `FrozenCaseSnapshot.caseKey` | `string` | ≤32，不含 `@` |
| `FrozenCaseSnapshot.version` | `string` | 如 `v1` |
| `FrozenCaseSnapshot.title` | `string` | ≤256 |
| `FrozenCaseSnapshot.caseType` | `string` | `QA`/`CITATION_CHECK`/`TASK`（= 表列 `case_type` 原值） |
| `FrozenCaseSnapshot.corpusRev` | `string` | 与评测集 `corpusRev` 一致 |
| `FrozenCaseSnapshot.prompt` | `string` | 题面原文（= `benchmark_cases.prompt`） |
| `FrozenCaseSnapshot.expectation` | `JSON 值` | 原样对象或数组，**不二次编码成字符串**；规则字段见 `contracts/rule-schema.md` |
| `FrozenCaseSnapshot.rubric` | `string` | 自然语言评分标准（= `benchmark_cases.rubric`） |
| `FrozenCaseSnapshot.sourceRefs` | `JSON 值` | 原样数组或对象（= `benchmark_cases.source_refs`） |

### 4.5 `RuntimeProfile` 与 `ComparisonScope`（007 `model-channel` 已交付语义）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `RuntimeProfile.dshVersion` | `string` | `^[A-Za-z0-9._-]{1,64}$`，默认 `0.2.2-rc.5` |
| `RuntimeProfile.cpus` | `double` | `(0, 4.0]`，默认 4 |
| `RuntimeProfile.memoryMb` | `long` | `[256, 8192]`，默认 4096 |
| `RuntimeProfile.wallTimeoutSeconds` | `object` | 含 `default`（30–1800，默认 600）与 `byCaseType` |
| `RuntimeProfile.toolPolicyVersion` | `string` | 默认 `restricted-tools-v1` |
| `RuntimeProfile.networkPolicy` | `string` | 仅 `ISOLATED` |
| `RuntimeProfile.sandboxMaxConcurrent` | `int` | `[1, 8]`，默认 2 |
| `ComparisonScope.agentKey` | `string` | 非空，五元组主键之一 |
| `ComparisonScope.benchmarkSuiteId` | `string` | 非空 |
| `ComparisonScope.modelDeploymentId` | `string` | 非空 |
| `ComparisonScope.runtimeProfileDigest` | `string` | 非空 64 位 SHA-256 |
| `ComparisonScope.evaluatorVersion` | `string` | 非空 |

### 4.6 `EvidenceItem`、`S3EvidenceUpload` 与 `CaseResult`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `EvidenceItem.evidenceId` | `string` | `"ev-" + 12位hex`，同一结果内唯一，≤64 |
| `EvidenceItem.type` | `string` | 仅 `ANSWER`/`ARTIFACT`/`LOG`/`CITATION_CHECK`/`RULE_TRACE`/`ATTRIBUTION` |
| `EvidenceItem.summary` | `string` | ≤1000 字，超长截断 |
| `EvidenceItem.locator` | `string NULL` | 可选论文 slug/章节/表号/文件名/行号定位 |
| `EvidenceItem.objectKey` | `string NULL` | 非空时必须以 `"evidence/runs/" + runId + "/"` 开头，否则 `422` 整批拒绝 |
| `EvidenceItem.sha256` | `string NULL` | 64 位十六进制，S3 上传后 `headObject` 核准 |
| `EvidenceItem.sizeBytes` | `long NULL` | 对象字节数，与 `headObject().contentLength()` 一致 |
| `EvidenceItem.contentType` | `string NULL` | MIME 类型，文本预览或二进制 `attachment` |
| `S3EvidenceUpload.objectKey` | `string` | `evidence/runs/{runId}/{caseId}/{evidenceId}-<name>`，文件名清洗控制字符与分隔符 |
| `S3EvidenceUpload.sha256` | `string` | putObject metadata `sha256` 与 `headObject().metadata().get("sha256")` 一致 |
| `S3EvidenceUpload.sizeBytes` | `long` | `headObject().contentLength()` 一致 |
| `S3EvidenceUpload.contentType` | `string` | 写入 S3 对象与响应 `Content-Type` |
| `CaseResult.resultId` | `string` | 与 `id` 同值，指向 `benchmark_results.id` |
| `CaseResult.id` | `string` | `resultId` 兼容别名 |
| `CaseResult.benchmarkCaseId` | `string` | 与 `caseId` 同值，指向 `benchmark_cases.id` |
| `CaseResult.caseId` | `string` | `benchmarkCaseId` 兼容别名 |
| `CaseResult.caseKey` | `string` | 来自冻结用例快照 |
| `CaseResult.title` | `string` | 来自冻结用例快照 |
| `CaseResult.caseType` | `string` | `QA`/`CITATION_CHECK`/`TASK` |
| `CaseResult.verdict` | `string` | 5 态当前最终判定 |
| `CaseResult.autoVerdict` | `string` | 首次自动判定，复核后不变 |
| `CaseResult.score` | `Double NULL` | `0.0..1.0` 或 `null` |
| `CaseResult.durationMs` | `Long NULL` | 非负毫秒或 `null` |
| `CaseResult.reason` | `string NULL` | 自动判定理由 |
| `CaseResult.evidence` | `EvidenceItem[]` | 空数组 `[]` 表示无证据，非 `null` |
| `CaseResult.reviewNote` | `string NULL` | 人工复核理由 |
| `CaseResult.reviewedBy` | `string NULL` | 复核人 |
| `CaseResult.reviewedAt` | `string NULL` | ISO-8601 UTC 复核时间 |

### 4.7 `RunView`、`CreateRunRequest`、`CursorPage` 与 `ApiProblem`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `RunView.id` | `string` | 与 `runId` 同值 |
| `RunView.runId` | `string` | 与 `id` 同值 |
| `RunView.agentKey` | `string` | 来自发布推导 |
| `RunView.agentReleaseId` | `string` | 发布 ID |
| `RunView.agentVersion` | `string` | 发布版本 |
| `RunView.benchmarkSuiteId` | `string` | 已发布评测集 ID |
| `RunView.suiteVersionId` | `string` | `benchmarkSuiteId` 兼容别名 |
| `RunView.modelDeploymentId` | `string` | 模型部署 ID |
| `RunView.modelLabel` | `string` | `ModelDeployment.displayName` |
| `RunView.modelName` | `string` | `modelLabel` 兼容别名 |
| `RunView.modelId` | `string` | 冻结 `modelId` |
| `RunView.modelProvider` | `string` | 冻结 `provider` |
| `RunView.modelMode` | `string` | `LOCAL_ENDPOINT` |
| `RunView.revisionLabel` | `string` | 冻结修订标签 |
| `RunView.revisionStatus` | `string` | `PINNED`/`UNPINNED` |
| `RunView.modelFingerprint` | `string` | 64 位配置指纹 |
| `RunView.unpinnedWarning` | `boolean` | `revisionStatus == 'UNPINNED'` 为 `true` |
| `RunView.unpinnedWarningMessage` | `string NULL` | `UNPINNED` 中文不可完全复现提示，否则 `null` |
| `RunView.status` | `string` | 7 态之一 |
| `RunView.runPurpose` | `string` | `REGRESSION` |
| `RunView.corpusRev` | `string` | 冻结语料修订 |
| `RunView.comparisonScopeKey` | `string` | 五元组 SHA-256 |
| `RunView.evaluatorVersionId` | `string` | 评分器版本 |
| `RunView.runtimeProfileDigest` | `string` | 64 位 SHA-256 |
| `RunView.epoch` | `long` | 当前执行代次 |
| `RunView.createdAt` | `string NULL` | ISO-8601 UTC |
| `RunView.startedAt` | `string NULL` | ISO-8601 UTC |
| `RunView.finishedAt` | `string NULL` | ISO-8601 UTC |
| `RunView.totalCount` | `int` | 见 `RunMetrics.totalCount` |
| `RunView.executedCount` | `int` | 见 `RunMetrics.executedCount` |
| `RunView.decidableCount` | `int` | 见 `RunMetrics.decidableCount` |
| `RunView.passRate` | `Double NULL` | 见 `RunMetrics.passRate`，`null` 前端显示 `—` |
| `RunView.coverageRate` | `Double NULL` | 见 `RunMetrics.coverageRate` |
| `RunView.outcomeCounts` | `RunOutcomeCounts` | 五键齐全 |
| `RunView.caseResults` | `CaseResult[]` | 详情默认按 `benchmarkCaseIds` 顺序完整返回；`includeResults=false` 返回 `[]` |
| `RunView.resultsIncluded` | `boolean` | 详情默认 `true`，`includeResults=false` 为 `false` |
| `RunView.frozenManifest` | `FrozenManifest` | 仅详情返回；列表不 SELECT `frozen_manifest_json` |
| `RunView.runtimeProfile` | `RuntimeProfile` | 仅详情返回 |
| `RunView.comparisonScope` | `ComparisonScope` | 五字段对象 |
| `RunView.rerunOfRunId` | `string NULL` | 复跑来源 |
| `CreateRunRequest.agentReleaseId` | `string 必填` | 有效发布 ID |
| `CreateRunRequest.modelDeploymentId` | `string 必填` | 有效启用 `LOCAL_ENDPOINT` 快照 |
| `CreateRunRequest.benchmarkSuiteId` | `string 必填` | 已发布 `REGRESSION` 版本 |
| `CreateRunRequest.corpusRevisionId` | `string NULL` | 非空则须等于评测集 `corpus_rev`，否则 `422 CORPUS_SOURCE_MISMATCH` |
| `CreateRunRequest.runtimeProfile` | `object NULL` | 交给 `RuntimeProfileSupport.normalize` |
| `CreateRunRequest.evaluatorVersionId` | `string NULL` | 默认 `rules-v1`，不支持 → `422 INVALID_EVALUATOR_VERSION` |
| `CreateRunRequest.changeDimension` | `string NULL` | trim 后参与 `request_digest` |
| `CreateRunRequest.idempotencyKey` | `string NULL` | 1–128；与 `Idempotency-Key` 头同传须一致 |
| `CreateRunRequest.candidateVersion` | `string NULL` | **DTO 必须显式声明该字段**；非空 → `422 AGENT_SUITE_INCOMPATIBLE` |
| `CreateRunRequest.rsiExperimentId` | `string NULL` | **DTO 必须显式声明该字段**；非空 → `422 AGENT_SUITE_INCOMPATIBLE` |
| `CreateRunRequest.agentKey` | `string NULL` | **DTO 必须显式声明该字段**；非空且与发布不一致 → `422 AGENT_SUITE_INCOMPATIBLE` |
| `CursorPage.items` | `array` | 当前页对象数组，按 `created_at DESC, id DESC` |
| `CursorPage.nextCursor` | `string NULL` | Base64URL JSON `{"createdAt":"...","id":"..."}`，非法 → `422` |
| `ApiProblem.status` | `int` | HTTP 状态码 |
| `ApiProblem.code` | `string` | 稳定错误码，见 `contracts/benchmark-runs-api.md` |
| `ApiProblem.title` | `string` | 中文短标题 |
| `ApiProblem.detail` | `string` | 可读原因，不含 SQL 异常或堆栈 |
| `ApiProblem.requestId` | `string` | UUID |
| `ApiProblem.missingDependencies` | `MissingDependency[] NULL` | 仅 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 通过 `ApiException.extensions` 输出 |
| `MissingDependency.type` | `string` | `CORPUS_SNAPSHOT`/`MODEL_DEPLOYMENT`/`AGENT_RELEASE`/`EVAL_IMAGE` |
| `MissingDependency.id` | `string` | 缺失依赖标识 |
| `MissingDependency.reason` | `string` | 中文缺失原因 |

### 4.8 Worker 内部接口与判分实体

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ClaimRequest.workerId` | `string 必填` | 1–128 字符 |
| `ClaimRequest.maxRuns` | `int` | 默认 2，`1..20` |
| `ClaimRequest.leaseSeconds` | `int` | 默认 60，`10..300` |
| `ClaimedRun.runId` | `string` | 运行 ID |
| `ClaimedRun.epoch` | `long` | 当前代次，首次 1 |
| `ClaimedRun.attempt` | `int` | 本次领取后的累计尝试次数 |
| `ClaimedRun.leaseExpiresAt` | `string` | ISO-8601 UTC |
| `ClaimedRun.frozenManifest` | `FrozenManifest` | 完整冻结清单 JSON 对象 |
| `ClaimedRun.pendingCaseIds` | `string[]` | `NOT_RUN` 用例 ID，按 `suite.benchmarkCaseIds` 顺序；**允许为空** |
| `HeartbeatRequest.workerId` | `string 必填` | 1–128 字符 |
| `HeartbeatRequest.epoch` | `long 必填` | 与运行当前 `epoch` 比对 |
| `HeartbeatRequest.leaseSeconds` | `int` | 默认 60，`10..300`；`CANCELLING` 下不延长租约 |
| `HeartbeatResponse.runId` | `string` | 运行 ID |
| `HeartbeatResponse.epoch` | `long` | 当前代次 |
| `HeartbeatResponse.status` | `string` | `RUNNING`/`CANCELLING`/终态 |
| `HeartbeatResponse.leaseExpiresAt` | `string NULL` | 终态返回 `null` |
| `ResultsSubmission.workerId` | `string 必填` | 1–128 字符 |
| `ResultsSubmission.epoch` | `long 必填` | 代次守卫 |
| `ResultsSubmission.results` | `WorkerCaseResult[]` | 1..100 条，越界整批 `422` |
| `WorkerCaseResult.benchmarkCaseId` | `string 必填` | 必须属于该运行结果行集合 |
| `WorkerCaseResult.verdict` | `string 必填` | 仅 `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`，`NOT_RUN` 或非法整批 `422` |
| `WorkerCaseResult.score` | `Double NULL` | `NULL` 或 `0.0..1.0`，越界 `422` |
| `WorkerCaseResult.durationMs` | `Long NULL` | 非负整数 |
| `WorkerCaseResult.reason` | `string 必填` | 非空，>8000 字截断至 ≤8000 |
| `WorkerCaseResult.evidence` | `EvidenceItem[]` | 默认 `[]`；`objectKey` 越界整批 `422` |
| `ResultsResponse.accepted` | `int` | 本批实际写入行数 |
| `ResultsResponse.skipped` | `int` | 已复核或非 `NOT_RUN` 跳过行数 |
| `ResultsResponse.runStatus` | `string` | 写入后运行最新状态 |
| `CompleteRequest.workerId` | `string 必填` | 1–128 字符 |
| `CompleteRequest.epoch` | `long 必填` | 代次守卫 |
| `CompleteRequest.outcome` | `string 必填` | `FINISHED`/`CANCELLED`/`FAILED`，非法 `422` |
| `CompleteRequest.reason` | `string NULL` | 可选收尾原因 |
| `ReviewRequest.verdict` | `string 必填` | 仅 `PASSED`/`FAILED`，否则 `422` |
| `ReviewRequest.reason` | `string 必填` | trim 非空且 ≤1000，否则 `422` |
| `ReviewResponse.result` | `CaseResult` | 更新后的结果对象 |
| `ReviewResponse.run` | `object` | `{ id, runId, status, totalCount, executedCount, decidableCount, passRate, coverageRate, outcomeCounts }` |

### 4.9 `RuleExpectation`、`ExpectedArtifact`、`RuleTrace`、`RuleEvaluation`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `RuleExpectation.requiredKeywords` | `string[]` | 兼容别名 `keywords`；大小写不敏感子串匹配 |
| `RuleExpectation.patterns` | `string[]` | Java 正则；编译失败 → `INFRA_ERROR`（`RULE_EVALUATOR_ERROR`） |
| `RuleExpectation.forbiddenKeywords` | `string[]` | 出现任一 → `FAILED` |
| `RuleExpectation.forbiddenPatterns` | `string[]` | Java 正则，命中任一 → `FAILED` |
| `RuleExpectation.requiredCitations` | `string[]` | 答案须包含每个引用定位子串 |
| `RuleExpectation.requiredCorpusPaths` | `string[]` | 相对 `wiki` 根路径，禁止 `..` 与前导 `/`；须文件存在且答案提及文件名/路径标识 |
| `RuleExpectation.requiredNumbers` | `(string\|number)[]` | 精确数值/字符串匹配 |
| `RuleExpectation.refusalExpected` | `boolean` | 要求答案含固定拒答/证据不足标记词之一 |
| `RuleExpectation.minLength` | `int` | 默认 1；答案长度下限 |
| `RuleExpectation.expectedArtifact` | `ExpectedArtifact` | 产物硬规则对象，兼容 `expectedArtifactPath` 字符串 |
| `RuleExpectation.requiresHumanReview` | `boolean` | 兼容别名 `reviewRequired`；硬规则全过后转 `PENDING_REVIEW` |
| `RuleExpectation.expectedTaskStatus` | `string NULL` | 如 `SUCCEEDED`；Agent 明确声明失败时视为业务 `FAILED` |
| `RuleExpectation.taskSuccessRequired` | `boolean` | 为 `true` 时启用任务成功终态断言 |
| `ExpectedArtifact.path` | `string NULL` | 相对产物根路径，禁止 `..`/绝对路径 |
| `ExpectedArtifact.minBytes` | `int` | 默认 1 |
| `ExpectedArtifact.format` | `string NULL` | `markdown`/`json`/`text` |
| `ExpectedArtifact.requiredSections` | `string[]` | 必填 Markdown 章节标题 |
| `ExpectedArtifact.requiredFields` | `string[]` | 必填 JSON 字段名 |
| `RuleTrace.ruleKey` | `string` | 规则键名，用于 `reason` 与 `RULE_TRACE` 证据 |
| `RuleTrace.passed` | `boolean` | 单条规则通过与否 |
| `RuleTrace.detail` | `string` | 中文判定说明 |
| `RuleEvaluation.verdict` | `string` | `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR` |
| `RuleEvaluation.score` | `Double NULL` | `INFRA_ERROR` 为 `null`；`FAILED` 为 `0.0`；`PASSED` 为 `1.0`；`PENDING_REVIEW` 为硬规则通过比例（4 位小数）或无规则时 `null` |
| `RuleEvaluation.reason` | `string` | 中文可读规则说明，≤1000 字 |
| `RuleEvaluation.evidence` | `EvidenceItem[]` | 六项类型内的证据列表 |
| `RuleEvaluation.matchingRules` | `int` | 命中的硬规则数 |
| `RuleEvaluation.failedRules` | `string[]` | 失败的规则键名数组 |

### 4.10 `ChannelGrantSpec`、`ChannelUsage`、`ActiveRunLease`、`SandboxExecutionRequest`、`SandboxExecutionResult`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ChannelGrantSpec.executionId` | `string 必填` | `"ex-" + 32位随机hex`，不含 `@` 等危险字符，≤128 |
| `ChannelGrantSpec.runId` | `string 必填` | 运行 ID |
| `ChannelGrantSpec.epoch` | `long 必填` | 当前执行代次 |
| `ChannelGrantSpec.modelSnapshot` | `ModelSnapshot 必填` | 007 冻结模型快照对象 |
| `ChannelGrantSpec.allowedHosts` | `Set<String>` | 空集按 007 默认白名单处理 |
| `ChannelGrantSpec.ttl` | `Duration 正数` | `wallTimeoutSeconds + 60` 秒 |
| `ChannelGrantSpec.upstreamTimeout` | `Duration` | `min(120, max(10, wallTimeoutSeconds - 5))` 秒 |
| `ChannelGrantSpec.activeCheck` | `BooleanSupplier NULL` | 接入 Worker `() -> !cancelling && !leaseLost` |
| `ChannelUsage.calls` | `long` | 上游调用次数 |
| `ChannelUsage.errorCount` | `long` | 007 `ChannelGrant.usageSnapshot().errorCount()`；`> 0` → `INFRA_ERROR` |
| `ChannelUsage.promptTokens` | `long` | 输入 token 用量 |
| `ChannelUsage.completionTokens` | `long` | 输出 token 用量 |
| `ChannelUsage.totalTokens` | `long` | 总 token 用量 |
| `ChannelUsage.lastErrorCode` | `string NULL` | 最近上游错误码 |
| `ActiveRunLease.runId` | `string` | `activeRuns` map key |
| `ActiveRunLease.epoch` | `long` | 领取时代次 |
| `ActiveRunLease.workerId` | `string` | 当前 Worker 标识 |
| `ActiveRunLease.leaseExpiresAt` | `Instant` | 本地租约截止时刻 |
| `ActiveRunLease.cancelling` | `boolean` | 心跳返回 `CANCELLING` 置 `true` |
| `ActiveRunLease.leaseLost` | `boolean` | 心跳 `409`/`403` 或本地超时置 `true` |
| `SandboxExecutionRequest.executionId` | `string 必填` | 与 `ChannelGrantSpec.executionId` 一致 |
| `SandboxExecutionRequest.epoch` | `long 必填` | 执行代次 |
| `SandboxExecutionRequest.corpusRev` | `string 必填` | 冻结 `corpusRev`（006 语义字段） |
| `SandboxExecutionRequest.agentBundle` | `object 必填` | `{sourceRef 或 bundleDir, bundleDigest}` |
| `SandboxExecutionRequest.evalImageDigest` | `string 必填` | 兼容 64hex 或 `sha256:<64hex>`，与本地镜像严格比对 |
| `SandboxExecutionRequest.dshVersion` | `string 必填` | 固定 `0.2.2-rc.5` |
| `SandboxExecutionRequest.model` | `object 必填` | `{modelDeploymentId, channelEndpoint, channelToken, modelProvider, modelId}` |
| `SandboxExecutionRequest.runtime` | `object 必填` | `{cpus, memoryMb, wallTimeoutSeconds, dshHomeSubdir, toolPolicy}` |
| `SandboxExecutionRequest.input` | `object 必填` | `{caseId, caseType, prompt, expectation, rubric, sourceRefs}` 原样快照 |
| `SandboxExecutionResult.executionId` | `string` | 与请求一致 |
| `SandboxExecutionResult.status` | `string` | `SUCCEEDED`/`TIMED_OUT`/`OOM`/`START_FAILED`/`NON_ZERO_EXIT` |
| `SandboxExecutionResult.exitCode` | `int` | 容器退出码，`SUCCEEDED` 须为 0 |
| `SandboxExecutionResult.oomKilled` | `boolean` | `true` → `INFRA_ERROR` |
| `SandboxExecutionResult.answerText` | `string` | Agent 回答全文（上传 S3，不进 MySQL） |
| `SandboxExecutionResult.artifactPaths` | `string[]` | 采集产物路径 |
| `SandboxExecutionResult.logPath` | `string` | 沙箱日志路径 |
| `SandboxExecutionResult.durationMs` | `long` | 单题端到端耗时 |
| `SandboxExecutionResult.imageDigest` | `string` | 实际运行镜像完整 digest（`sha256:` 前缀） |

## 5. JSON 与对象存储结构

- `frozen_manifest_json`：完整 schema 见 [contracts/frozen-manifest.schema.json](./contracts/frozen-manifest.schema.json)，JSON Schema draft 2020-12；`suite.benchmarkCaseIds` 与 `benchmark_results.case_id` 集合精确相等。
- `evidence_json`：`EvidenceItem[]`，大对象全部由 Worker 上传 `evidence/runs/{runId}/{caseId}/{evidenceId}-<name>` 并 `headObject` 核对 `sha256`/`sizeBytes`，详情见 [contracts/s3-evidence-layout.md](./contracts/s3-evidence-layout.md)。
- 用例 `expectation` 规则字段与分流优先级见 [contracts/rule-schema.md](./contracts/rule-schema.md)。
