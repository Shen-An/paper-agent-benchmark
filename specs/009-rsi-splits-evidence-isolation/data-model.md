# Data Model · RSI 三集划分与证据隔离（R04）

**Canonical Source**：本文件是 R04 所有实体字段约束的唯一权威来源；`tasks.md` 的实现任务通过 `data-model.md` + `Entity.field` 显式引用约束，不重复抄写约束值。
**基准文档**：[spec.md](./spec.md) §2、§5；[database-design.md](../../docs/design/database-design.md) §4.7、§4.11、§4.12、§7；[rsi-frozen-manifest.schema.json](./contracts/rsi-frozen-manifest.schema.json)；[research.md](./research.md)。

## 1. 关系与不变式

```text
rsi_experiments (1) ──< rsi_rounds (N)                逻辑外键 experiment_id，无物理 FK
rsi_experiments (1) ──< benchmark_runs (N)            逻辑外键 rsi_experiment_id，无物理 FK
benchmark_runs (1)  ──< benchmark_results (N)         008 既有逻辑外键 run_id
rsi_rounds (experiment_id, candidate_version)         候选运行归属校验（不要求 rsi_round_no == rsi_rounds.round_no）
rsi_experiments.selected_round_no                     逻辑指向本实验 rsi_rounds.round_no（NULL = 未选中，H_T = H_0）
```

- 业务表恒 **12 张**、`FOREIGN KEY` 恒 **0**；`V004` 只加 8 列 + 1 个唯一索引，不建第 13 张表、不加物理外键。
- `frozen_manifest_json` 只在 `benchmark_runs` 的 INSERT 写入；任何 UPDATE（状态推进、结果回写、取消、轮次更新、复跑复制新行）都不得修改已有行的 `frozen_manifest_json`。
- `rsi_experiments` 只存冻结配置与指针；轮次数、候选、选择理由以 `rsi_rounds` 为准；通过率/覆盖率/五态计数全部由 `benchmark_results` 实时聚合，不在 `rsi_experiments`/`rsi_rounds`/`benchmark_runs` 缓存派生计数或 delta。
- 所有表 `created_at`/`updated_at` 为 `DATETIME(6)` UTC、`deleted_at` 为 `DATETIME(6) NULL`，所有查询显式带 `deleted_at IS NULL`（软删除行仍占用主键/唯一键）。
- `summary`/`budget_json`/`evidence_json`/`candidate_diff` 读回解析沿用 JSON 双编码兜底（先 `readTree`，若为 textual 且内容以 `{`/`[` 开头则二次解析）；MySQL 8.4 与 H2 `MODE=MySQL` 均不得双编码。

## 2. `V004__rsi_experiment_policy_and_idempotency.sql` 完整 DDL（实现原样落盘）

```sql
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
```

> 唯一索引 `(created_by, idempotency_key)` 依赖 MySQL 与 H2 `MODE=MySQL` 唯一索引允许多个 `NULL`；`idempotency_key`/`request_digest` 可空以兼容 V001–V003 已有实验行；新创建实验两列同时非空或同时为空（不传幂等键时均为 `NULL`）。V004 不新增任何普通索引（规格固定 DDL；列表 keyset 走 `created_at,id`，数据量级见 research D19/G20）。

## 3. `rsi_experiments` 字段约束

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 新实验固定 `RSI-` + 12 位小写 hex（`^RSI-[0-9a-f]{12}$`，16 字符）；平台生成，不接收客户端指定 |
| `agent_key` | `VARCHAR(64)` NOT NULL | 由 `baseReleaseId` 对应发布的 `agent_key` 推导写入；与 `benchmark_runs.agent_key`、`agents.agent_key` 一致 |
| `base_release_id` | `VARCHAR(64)` NOT NULL | 必填；`agent_releases.id` 存在（未软删除）且其 Agent `enabled=true`；发布 `bundle_digest`/`eval_image_digest`/`version`/`contract_version`/`manifest_sha256` 有效 |
| `selected_round_no` | `INT UNSIGNED` NULL | 初始 `NULL`；非空时必须指向本实验未软删除的 `rsi_rounds.round_no`，且仅当该轮 `status='COMPLETED'` 且 `selector_reason.accepted=true` 才允许设置（R04 不提供写接口；R06 更新指针时在事务内校验） |
| `target_scope` | `VARCHAR(512)` NOT NULL | 紧凑 JSON（`CanonicalJson` 键排序、无空白）`{"prompt":bool,"skills":[...]}`；`prompt===true \|\| skills.length>=1`；`skills` 字符串数组、元素去重（重复直接 `422 INVALID_TARGET_SCOPE`）、每个匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 且不含 `..`；序列化长度 ≤512 |
| `target_model_deployment_id` | `VARCHAR(64)` NOT NULL | 必填；`model_deployments.id` 存在、`model_mode='LOCAL_ENDPOINT'`、`enabled=1`、SSRF 白名单通过（`requireUsableForCloudRun`）；不可用 `422 MODEL_DEPLOYMENT_UNAVAILABLE`；实验中途不切换 |
| `runtime_profile_digest` | `VARCHAR(64)` NOT NULL | `RuntimeProfileSupport.runtimeProfileDigest(RuntimeProfileSupport.normalize(request.runtimeProfile))` 的 64 位小写 hex；`runtimeProfile` 缺省时用 normalize 默认值；完整规范化对象冻结在 `summary.frozen.runtimeProfile` |
| `evaluator_version` | `VARCHAR(64)` NOT NULL | `RuntimeProfileSupport.evaluatorVersionId(request.evaluatorVersionId)`（缺省 `rules-v1`）；评分口径固定 `RULES_ONLY_DEC04`、`llmJudgeEnabled=false`（不存列，清单/详情固定输出） |
| `optimizer_resource` | `VARCHAR(256)` NULL | 初始 `NULL`；仅内部状态接口 `targetStatus=RUNNING` 且传入非空 ≤256 字符串时写入；其他迁移忽略 `optimizerResource`；>256 或非字符串 `422 INVALID_REQUEST_BODY` |
| `train_suite_id` / `val_suite_id` / `test_suite_id` | `VARCHAR(64)` NOT NULL | 必填且两两不同（相同 → `422 RSI_SUITE_OVERLAP`）；分别严格匹配 `purpose='RSI_TRAIN'`/`'RSI_VAL'`/`'RSI_TEST'`、`version_no>0`、`published_at IS NOT NULL`、`status` 派生 `PUBLISHED`；`compatible_agents` 非空须含基线 `agent_key`；用例全部存在且已审核冻结（`status='APPROVED'`，由发布时校验）；各自 `corpus_rev` 的语料快照目录含非空 `wiki/index.md`；能力要求与基线发布 `capabilities`/`contract_version` 兼容；任一不满足 `422 AGENT_SUITE_INCOMPATIBLE`（不落行） |
| `budget_json` | `JSON` NULL（新行恒非 NULL） | 服务端重写对象 `RsiBudgetStored`（见 §4.2）；不信任客户端自报派生字段；`caseExecutionLimit`/`evaluationRuns` 不足 `422 RSI_BUDGET_INSUFFICIENT` |
| `execution_status` | `VARCHAR(32)` NOT NULL | 9 态枚举（见 §7）；初始 `QUEUED`；仅经 `RsiExperimentStateMachine` 合法迁移更新 |
| `adoption_status` | `VARCHAR(24)` NOT NULL | 初始 `NONE`；R04 恒为 `NONE`（不提供采用/回退/候选就绪写入）；枚举 `NONE/CANDIDATE_READY/ADOPTED/ROLLED_BACK/SUPERSEDED` 为后续预留 |
| `summary` | `TEXT` NULL（新行恒非 NULL） | JSON 文本对象 `RsiExperimentSummary`（见 §4.1）；`frozen` 子对象创建后只增不改；取消/状态信息在顶层合并写入，不覆盖 `frozen` |
| `created_by` | `VARCHAR(64)` NOT NULL | 管理员 actor（`ActorResolver.userId`，即 `X-Paper-Agent-User`，缺省 `admin`）；幂等唯一键左列 |
| `policy_id` | `VARCHAR(64)` NOT NULL DEFAULT `'policy.paper-wikiskill'` | 请求可选；匹配 `^[A-Za-z0-9._-]{1,64}$`，否则 `422 INVALID_RSI_EXPERIMENT`；原样写入并回传 |
| `idempotency_key` | `VARCHAR(128)` NULL | 来自请求体 `idempotencyKey` 或请求头 `Idempotency-Key`（同传须一致），trim 后 1..128、无控制字符；不传则 `NULL`（每次创建新实验） |
| `request_digest` | `CHAR(64)` NULL | 规范化创建参数（不含幂等键本身）的 SHA-256 hex（字段见 research D11 / §4.3）；与幂等键同生同灭 |
| `adopted_by` / `adopted_at` / `rolled_back_by` / `rolled_back_at` | 既有列 | R04 恒 `NULL`（R21 采用/回退使用） |
| `created_at` / `updated_at` | `DATETIME(6)` NOT NULL | UTC 微秒；创建时同值；每次状态/摘要更新刷新 `updated_at` |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；R04 无删除接口，查询均带 `deleted_at IS NULL` |

**索引**：既有 `idx_rsi_experiments_status (agent_key, adoption_status, execution_status)` 保留；新增唯一索引 `uk_rsi_experiments_creator_idem (created_by, idempotency_key)`。列表 keyset 按 `(created_at DESC, id DESC)`，排序/游标在应用层完成（无新索引）。

## 4. `rsi_experiments` JSON 列结构

### 4.1 `RsiExperimentSummary`（`summary` TEXT，JSON 对象）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `frozen` | `RsiFrozenExperiment` | 创建时写入，之后只读；任何合并更新不得删除/改写其中已有键 |
| `runningSince` | string(ISO-8601 UTC) | 最近一次进入 `RUNNING` 的时间；仅 `QUEUED→RUNNING` 成功时写入；未进入过不存在（视图返回 `null`） |
| `cancelReason` | string | 取消请求的非空 `reason`（trim ≤1000）；空/未传不写；后续取消请求不得清空已有值 |
| `cancelRequestedAt` | string(ISO-8601 UTC) | 进入 `CANCELLING` 的时间（兜底计时基准）；`QUEUED` 直接取消不写 |
| `cancelledAt` | string(ISO-8601 UTC) | 实验最终进入 `CANCELLED` 的时间（Runner 确认或兜底收敛/直接取消时写） |
| `runnerCancelConfirmedAt` | string(ISO-8601 UTC) | `RSI_RUNNER` 通过内部状态接口把 `CANCELLING` 收敛为 `CANCELLED` 时写入 |
| `lastTransitionReason` | string | 内部状态接口传入的非空 `reason`（trim ≤500），每次状态迁移覆盖；仅审计用 |
| 其他键 | any | 保留（R06 可追加 `stopReason`/`result` 等，不删除既有键） |

### 4.2 `RsiBudgetStored`（`budget_json` JSON 对象）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `maxRounds` | integer | ≥1；来自请求 `budget.maxRounds`（必填） |
| `caseExecutionLimit` | integer | >0；来自请求（必填）；必须 ≥ `minRequiredCaseExecutions`，否则 `422 RSI_BUDGET_INSUFFICIENT` |
| `evaluationRuns` | integer | 请求可选；未传默认 `max(12, 5 + 2*(maxRounds-1))`；显式传入必须 ≥5，否则 `422 RSI_BUDGET_INSUFFICIENT` |
| `elapsedWallMs` | integer | 请求可选；未传默认 `7200000`；必须 >0 |
| `trainCount` / `valCount` / `testCount` | integer | 三个评测集展开后的成员数，各 ≥1（空集 `422 AGENT_SUITE_INCOMPATIBLE`） |
| `hardReserveTestCases` | integer | 固定 `2 * testCount`（独立测试硬预留） |
| `minRequiredCaseExecutions` | integer | 固定 `valCount + (trainCount + valCount) + 2*testCount` |

### 4.3 `RsiFrozenExperiment`（`summary.frozen`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `baseReleaseId` | string | 等于 `rsi_experiments.base_release_id` |
| `bundleDigest` / `evalImageDigest` | string(64 hex) | 创建时基线发布的 `bundle_digest`/`eval_image_digest` |
| `parameters` | object | 目标模型快照 `parameters` 解析后的对象（缺失按 `{}`）；与请求 `generationParameters`（若传）规范化比较相等 |
| `modelFingerprint` | string(64 hex) | 目标模型快照 `fingerprint` |
| `modelId` / `displayName` / `provider` / `modelMode` / `revisionLabel` / `revisionStatus` | string | 目标模型快照字段；`modelMode` 恒 `LOCAL_ENDPOINT`；`revisionStatus` ∈ `PINNED`/`UNPINNED` |
| `endpointPolicy` | object | 目标模型 `endpoint_policy` 解析后经 `FrozenManifestBuilder.redactEndpointPolicy` 脱敏（去除含 `apikey/api_key/secret/token/password/authorization` 的键，递归） |
| `runtimeProfile` | object | `RuntimeProfileSupport.normalize(request.runtimeProfile)` 的规范化对象 |
| `runtimeProfileDigest` | string(64 hex) | 等于 `rsi_experiments.runtime_profile_digest` |
| `evaluatorVersion` | string | 等于 `rsi_experiments.evaluator_version`（默认 `rules-v1`） |
| `policyId` | string | 等于 `rsi_experiments.policy_id` |
| `reflectionEnabled` | boolean | 请求可选，默认 `true` |
| `regressionTolerance` | integer | 请求可选，默认 `0`，范围 `0..valCount` |
| `guardCaseIds` | string[] | 请求可选，默认 `[]`；每个元素必须匹配 `val` 某成员的 `benchmarkCaseId` 或 `caseKey`，否则 `422 AGENT_SUITE_INCOMPATIBLE` |
| `caseCounts` | object | `{train,val,test}` 三个整数，等于 `trainCount/valCount/testCount` |

## 5. `rsi_rounds` 字段约束

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `experiment_id` | `VARCHAR(64)` PK | 逻辑引用 `rsi_experiments.id`；必须存在且未软删除（内部登记接口先锁实验行，缺失 `404`） |
| `round_no` | `INT UNSIGNED` PK | 从 1 递增；预登记仅接受 `1..budget_json.maxRounds`，否则 `422 INVALID_RSI_ROUND`；`0` 保留给轮前基线运行，不建 `round_no=0` 的行 |
| `status` | `VARCHAR(24)` NOT NULL | 预登记只接受 `RUNNING`（省略默认）或 `COMPLETED`，否则 `422 INVALID_RSI_EXPERIMENT`；设计预留 `FAILED`/`CANCELLED` 由 R06 写入；本批无 `REJECTED`（未晋级用 `selector_reason.accepted=false` 表达） |
| `parent_version` | `VARCHAR(64)` NOT NULL | 非空 ≤64；幂等更新时提供非空值才覆盖 |
| `candidate_version` | `VARCHAR(64)` NOT NULL | 非空 ≤64；本轮候选身份唯一来源；`(experiment_id, round_no)` 已存在时不同 `candidate_version` → `409 ROUND_CANDIDATE_CONFLICT`；同一 `candidate_version` 可出现在多轮（no-change 轮存父标签），按 `(experiment_id, candidate_version)` 查候选归属 |
| `candidate_diff` | `JSON` NULL | 若提供必须为 JSON object/array/null（其他类型 `422 INVALID_RSI_EXPERIMENT`）；原样序列化写入；幂等更新时提供非空才覆盖 |
| `selector_reason` | `TEXT` NULL | 规范 JSON 字符串（R06 写四项判定）；本批只存请求提供的字符串，trim ≤8000（超出 `422 INVALID_RSI_EXPERIMENT`）；幂等更新时提供非空才覆盖 |
| `summary` | `TEXT` NULL | JSON 对象文本（R06/测试回填）；若提供必须为 object/null；幂等更新时与既有对象浅合并（新键覆盖同名旧键，未提供的旧键保留；既有非对象则替换） |
| `bundle_digest` | `CHAR(64)` NULL | 若提供必须匹配 `^[0-9a-f]{64}$`，否则 `422 BUNDLE_DIGEST_MISMATCH`；候选运行受理时若该候选匹配轮次存在非空 `bundle_digest`，请求摘要必须与全部非空值一致，否则 `422 BUNDLE_DIGEST_MISMATCH`；基线/无新内容轮次可为 `NULL` |
| `memory_version` / `reflection_version` / `selector_reason_code` | `VARCHAR(64)` NULL | V004 预建审计列；R04 一律 `NULL`，R06 写入；不接收本批请求写入 |
| `created_at` / `updated_at` | `DATETIME(6)` NOT NULL | 创建/更新 UTC 微秒；幂等更新刷新 `updated_at` |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；R04 无删除接口；查询带 `deleted_at IS NULL`；软删除行仍占 PK，同 `(experiment_id, round_no)` 再登记返回 `409 ROUND_CANDIDATE_CONFLICT` |

**主键**：`(experiment_id, round_no)`；**既有索引** `idx_rsi_rounds_status (status)` 保留；V004 不新增轮次索引。

## 6. `benchmark_runs` RSI 四列 + `run_purpose` 合法组合矩阵

`benchmark_runs` 既有列（V001/V003）不变；R04 仅通过服务端写入与校验约束以下组合：

| `run_purpose` | `agent_release_id` | `candidate_version` | `rsi_experiment_id` | `rsi_round_no` | `created_by` | 入口 / 主体 |
| --- | --- | --- | --- | --- | --- | --- |
| `REGRESSION` | 非空（`agent_releases.id`） | `NULL` | `NULL` | `NULL` | 管理员 actor（`X-Paper-Agent-User`，缺省 `admin`） | 008 公开 `POST /api/v1/admin/benchmark-runs`（行为不变）；公开 `rerun` 仅此用途 |
| `RSI_TRAIN` | 基线分支：非空且 `= rsi_experiments.base_release_id`；候选分支：`NULL` | 基线分支：`NULL`；候选分支：非空且在本实验 `rsi_rounds` 已登记 | 非空（实验存在且未软删除） | `1..maxRounds`（`maxRounds` 取实验 `budget_json.maxRounds`） | `rsi:<experimentId>` | 内部 `POST /internal/v1/rsi/runs`；实验 `execution_status='RUNNING'` 才受理 |
| `RSI_VAL` | 同上二选一 | 同上二选一 | 非空 | `0..maxRounds`（`0` = 轮前基线验证） | `rsi:<experimentId>` | 同上；`RUNNING` 受理 |
| `RSI_TEST` | 同上二选一 | 同上二选一 | 非空 | 固定 `0`（独立测试非迭代锚点） | `rsi:<experimentId>` | 内部 `POST /runs`；仅实验 `INDEPENDENT_TESTING` 受理 |

**矩阵不变式（实现与测试都必须守住）**：

1. `agent_release_id` 与 `candidate_version` 严格二选一：`candidate_version IS NULL ⇒ agent_release_id IS NOT NULL`；`candidate_version IS NOT NULL ⇒ agent_release_id IS NULL`（内部受理 `422 RSI_SUBJECT_MISMATCH`）。
2. `run_purpose` 为 `RSI_*` 时 `rsi_experiment_id` 与 `rsi_round_no` 均非空；`run_purpose='REGRESSION'` 时四列（`agent_release_id` 外的三个 RSI 列）保持 `NULL` 且 `candidate_version IS NULL`。
3. `agent_key` 等于实验 `agent_key`；`suite_id` 等于实验对应用途的 `train_suite_id`/`val_suite_id`/`test_suite_id`；`model_deployment_id` 等于实验 `target_model_deployment_id`；`corpus_rev`/`runtime_profile_digest`/`evaluator_version` 等于对应评测集 `corpus_rev` / 实验两列，并与冻结清单一致。
4. 候选归属按 `(rsi_experiment_id, candidate_version)` 在 `rsi_rounds`（未软删除）查找，不要求 `benchmark_runs.rsi_round_no` 等于 `rsi_rounds.round_no`；无匹配行 → `422 RSI_CANDIDATE_UNREGISTERED`。
5. `bundleDigest`：基线分支有效值 = 基线发布 `bundle_digest`（请求传了不同非空值 → `422 BUNDLE_DIGEST_MISMATCH`）；候选分支请求必须为 64 位小写 hex（否则 `422 BUNDLE_DIGEST_MISMATCH`），并与候选匹配轮次所有非空 `bundle_digest` 一致。
6. 幂等键作用域 `created_by='rsi:<experimentId>'` + `idempotency_key`（`uk_benchmark_runs_creator_idem`）；`request_digest` 覆盖有效值（见 §9.4 `RsiInternalRunRequest` 说明）；同键同摘要 `200`，同键异摘要 `409 IDEMPOTENCY_CONFLICT`。
7. `frozen_manifest_json` 为 `schemaVersion: 2` 清单（见 §9.5 与 JSON Schema），`additionalProperties:false` 的 18 个顶层键；创建后永不 UPDATE。
8. 同事务按 `suite.caseIds` 顺序预插 `benchmark_results`：`verdict='NOT_RUN'`、`auto_verdict='NOT_RUN'`、`score/duration_ms/reason/reviewed_*` 为 `NULL`、`evidence_json='[]'`、`deleted_at=NULL`。
9. `epoch=1`、`attempt=0`、`lease_owner/lease_expires_at/started_at/finished_at` 初始 `NULL`、`status='QUEUED'`；领取/心跳/回写/完成/取消沿用 008 规则。
10. 内部受理 `rerunOfRunId` 若非空必须为本实验未删除运行（否则 `422 INVALID_RSI_EXPERIMENT`），写入 `rerun_of_run_id`；不复制源清单（每次受理都重新构造并冻结 v2 清单）。

## 7. 实验状态机与指针约束

### 7.1 `execution_status`（9 态）合法迁移表

| 当前状态 | 允许的目标状态 | 守卫 / 副作用 |
| --- | --- | --- |
| `QUEUED` | `RUNNING`、`CANCELLED`、`FAILED` | 入 `RUNNING`：锁活跃集合 + 目标行，`活跃数 < paper-agent.rsi.max-active-experiments`（默认 1）否则 `409 RSI_EXPERIMENT_SLOT_BUSY` 保持 `QUEUED`；可写 `optimizer_resource`（非空 ≤256）；合并 `summary.runningSince=now`、`lastTransitionReason`。入 `CANCELLED`：级联子运行；写 `summary.cancelledAt`、`lastTransitionReason` |
| `RUNNING` | `INDEPENDENT_TESTING`、`BUDGET_EXHAUSTED`、`CANCELLING`、`FAILED` | 入 `CANCELLING`：级联子运行（`QUEUED→CANCELLED`、`RUNNING→CANCELLING`），写 `summary.cancelRequestedAt=now`（及 `cancelReason` 若提供），不清子运行已回写结果 |
| `INDEPENDENT_TESTING` | `COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`FAILED` | 入 `CANCELLING` 同上；其余只改状态/时间/`lastTransitionReason` |
| `CANCELLING` | `CANCELLED` | 仅当本实验未删除子运行全部不在 `QUEUED/RUNNING/CANCELLING`（`REVIEW_REQUIRED` 视为已收尾）且（Runner 通过状态接口确认 或 `now ≥ summary.cancelRequestedAt + paper-agent.rsi.cancel-fallback-seconds`）；否则 `409 INVALID_RSI_TRANSITION`；写 `summary.cancelledAt`、`runnerCancelConfirmedAt`（确认路径） |
| `COMPLETED` / `COMPLETED_INCOMPLETE_TEST` / `BUDGET_EXHAUSTED` / `CANCELLED` / `FAILED` | 无（终态） | 任何迁移尝试（含重复取消、尝试复活）→ `409 INVALID_RSI_TRANSITION` 且不改库；重复取消接口幂等 `200` 返回当前状态（见下） |

- 其余一切迁移（含 `QUEUED→COMPLETED` 跳态、`RUNNING→CANCELLED` 跳过 `CANCELLING`、终态外迁）→ `409 INVALID_RSI_TRANSITION`，不修改数据库。
- 迁移入口只有两个：`POST /internal/v1/rsi/experiments/{id}/status`（`RSI_RUNNER` 本实验）与 `POST /api/v1/admin/rsi-experiments/{id}/cancel`（管理员，按 §7.2 规则）；两者共用 `RsiExperimentStateMachine`。
- `status` 派生（响应同时返回三者）：`status = adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`；R04 `adoptionStatus` 恒 `NONE`，故 `status == executionStatus`。

### 7.2 取消与级联规则

| 调用时当前状态 | 实验变化 | 子运行级联（本实验 `rsi_experiment_id = id AND deleted_at IS NULL`） | 备注 |
| --- | --- | --- | --- |
| `QUEUED` | `→ CANCELLED`（`summary.cancelledAt=now`；有 `reason` 写 `cancelReason`） | `QUEUED → CANCELLED`（写 `finished_at=now`、清租约）；`RUNNING → CANCELLING`（仅 `updated_at=now`，保留租约）；其余不变 | 立即终态，200 返回详情 |
| `RUNNING` / `INDEPENDENT_TESTING` | `→ CANCELLING`（`summary.cancelRequestedAt=now`；有 `reason` 写 `cancelReason`） | 同上级联 | 200 返回详情；之后由 Runner 确认或兜底超时收敛到 `CANCELLED` |
| `CANCELLING` | 先跑惰性收敛；若满足条件则 `→ CANCELLED`，否则保持 `CANCELLING` | 再次执行级联条件更新（幂等） | 200 返回当前状态 |
| `COMPLETED` / `COMPLETED_INCOMPLETE_TEST` / `BUDGET_EXHAUSTED` / `CANCELLED` / `FAILED` | 不变 | 不变 | 幂等 `200` 返回当前详情；不改写已完成轮次、候选、`selected_round_no` 与已有结果 |

- 子运行级联只改 `status/updated_at/finished_at/lease_owner/lease_expires_at`，**不改** `benchmark_results` 已回写行、**不改** `frozen_manifest_json`；`REVIEW_REQUIRED` 子运行不强行改 `CANCELLED`（保留 008 复核入口）。
- 收敛条件与惰性触发点见 research D4；`summary` 合并保留 `frozen` 与已有键。
- 取消理由：`reason` 可选；trim 后 ≤1000，超出 `422 INVALID_REQUEST_BODY`；空/未传不写 `cancelReason`。

### 7.3 `adoption_status`

R04 只使用 `NONE`；枚举 `NONE`/`CANDIDATE_READY`/`ADOPTED`/`ROLLED_BACK`/`SUPERSEDED` 为 R06/R21 预留。R04 不写 `adopted_*`/`rolled_back_*` 列、不切换 `agents.active_release_id`。

### 7.4 `selected_round_no` 指针约束

- 初始 `NULL`（`selectedCandidate` 返回 `null`，UI 不得渲染为错误；此时 `H_T = H_0`）。
- 非空时必须指向本实验 `rsi_rounds` 中 `deleted_at IS NULL` 的 `round_no`；更新指针必须在事务内锁实验行并校验目标轮次存在且未软删除且 `status='COMPLETED'` 且 `selector_reason`（JSON）`accepted == true`；否则拒绝（`409 INVALID_RSI_TRANSITION`）。R04 无写接口，R06 实现 `persist_round` 时遵守；R04 测试夹具显式回填时同样遵守。
- 取消/终态不改写 `selected_round_no`。

## 8. 派生口径（不落列）

| 派生项 | 口径 |
| --- | --- |
| `outcomeCounts` | 五键齐全 `PASSED/FAILED/PENDING_REVIEW/INFRA_ERROR/NOT_RUN`，由 `benchmark_results` 按 `run_id` 实时 `GROUP BY verdict`（`BenchmarkRunMetrics.compute`） |
| `totalCount` / `executedCount` | `totalCount = Σ五态`；`executedCount = totalCount - NOT_RUN` |
| `decidableCount` | `PASSED + FAILED` |
| `passRate` | `decidableCount == 0 ? null : round4(PASSED / decidableCount)`（4 位小数 HALF_UP） |
| `coverageRate` | `totalCount == 0 ? null : round4(decidableCount / totalCount)` |
| `usage.usedCaseExecutions` | `SELECT COUNT(*) FROM benchmark_results br JOIN benchmark_runs r ON br.run_id = r.id WHERE r.rsi_experiment_id = ? AND r.deleted_at IS NULL AND br.deleted_at IS NULL AND br.verdict <> 'NOT_RUN'`（真实已执行用例次数，覆盖本实验全部用途/全部未删除运行） |
| `modelParametersHash` | `CanonicalJson.sha256(CanonicalJson.canonicalize(mapper.valueToTree(frozen.model.parameters)))` |
| `bundleDigest`（运行视图） | 解析 `benchmark_runs.frozen_manifest_json` 的 `agent.bundleDigest` |
| `evalImageDigest`（comparison 视图） | 解析 `frozen_manifest_json` 的 `agent.evalImageDigest` |
| `modelFingerprint`（comparison 视图） | 解析 `frozen_manifest_json` 的 `model.modelFingerprint` |
| `comparisonScopeKey`（运行视图） | 解析 `frozen_manifest_json` 的 `comparisonScopeKey` |
| `runningSince` | `summary.runningSince`（未进入过 `RUNNING` 为 `null`） |
| `selectedCandidate` | `selectedRoundNo != null` 且对应轮次存在 → `{roundNo, candidateVersion, parentVersion, bundleDigest, selectorReason}`；否则 `null` |

## 9. 请求/响应与清单实体字段约束

### 9.1 `CreateRsiExperimentRequest`（`POST /api/v1/admin/rsi-experiments`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `baseReleaseId` | string | 必填；trim 后非空；`agent_releases.id` 存在且其 Agent `enabled=true`，否则 `422 AGENT_SUITE_INCOMPATIBLE` |
| `targetModelDeploymentId` | string | 必填；trim 后非空；`requireUsableForCloudRun` 通过，否则 `422 MODEL_DEPLOYMENT_UNAVAILABLE` |
| `generationParameters` | object（可选） | 若显式传入，必须与目标模型快照 `parameters`（缺失按 `{}`）规范化 JSON 相等，否则 `422 INVALID_BENCHMARK_RUN` |
| `runtimeProfile` | object（可选） | 走 `RuntimeProfileSupport.normalize`，异常按 007 的 `httpStatus/code` 透传 |
| `evaluatorVersionId` | string（可选） | 走 `RuntimeProfileSupport.evaluatorVersionId`，默认 `rules-v1` |
| `trainSuiteId` / `valSuiteId` / `testSuiteId` | string | 必填；分别严格对应 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`；两两不同；见 §3 行与 research D11 |
| `targetScope` | `RsiTargetScope` | 必填对象；见 §9.2 |
| `budget` | `RsiBudget` | 必填对象；见 §9.3 |
| `policyId` | string（可选） | 默认 `policy.paper-wikiskill`；匹配 `^[A-Za-z0-9._-]{1,64}$`，否则 `422 INVALID_RSI_EXPERIMENT` |
| `reflectionEnabled` | boolean（可选） | 默认 `true`；非布尔 `422 INVALID_RSI_EXPERIMENT` |
| `regressionTolerance` | integer（可选） | 默认 `0`；范围 `0..valCount`，否则 `422 INVALID_RSI_EXPERIMENT` |
| `guardCaseIds` | string[]（可选） | 默认 `[]`；每个元素须匹配 `val` 某成员的 `benchmarkCaseId` 或 `caseKey`，否则 `422 AGENT_SUITE_INCOMPATIBLE` |
| `idempotencyKey` | string（可选） | 与请求头 `Idempotency-Key` 同传须一致（`422 IDEMPOTENCY_KEY_MISMATCH`）；trim 后 1..128 且无控制字符（`422 INVALID_IDEMPOTENCY_KEY`）；不传则每次新建 |

### 9.2 `RsiTargetScope`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `prompt` | boolean | 必填；`prompt===true \|\| skills 非空` 至少一项成立，否则 `422 INVALID_TARGET_SCOPE` |
| `skills` | string[] | 必填数组；元素为字符串；去重后不得改变含义（存在重复 → `422 INVALID_TARGET_SCOPE`）；每个匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 且不含 `..`；规范化紧凑 JSON 长度 ≤512，否则 `422 INVALID_TARGET_SCOPE` |

### 9.3 `RsiBudget`

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `maxRounds` | integer | 必填；≥1，否则 `422 INVALID_RSI_EXPERIMENT` |
| `caseExecutionLimit` | integer | 必填；>0；必须 ≥ `valCount + (trainCount + valCount) + 2*testCount`，否则 `422 RSI_BUDGET_INSUFFICIENT`（`extensions` 带 `requiredCaseExecutions`/`providedCaseExecutions`/`hardReserveCases`） |
| `evaluationRuns` | integer（可选） | 未传默认 `max(12, 5 + 2*(maxRounds-1))`；显式传入必须 >0 且 ≥5，否则 `422 RSI_BUDGET_INSUFFICIENT`（附 `requiredEvaluationRuns=5`/`providedEvaluationRuns`） |
| `elapsedWallMs` | integer（可选） | 未传默认 `7200000`；必须 >0，否则 `422 INVALID_RSI_EXPERIMENT` |

### 9.4 `RsiInternalRunRequest`（`POST /internal/v1/rsi/runs`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `experimentId` | string | 必填；必须等于令牌 `experimentId`，否则 `403 FORBIDDEN` |
| `benchmarkSuiteId` | string | 必填；必须等于实验 `train_suite_id`/`val_suite_id`/`test_suite_id` 之一，否则 `422 RSI_SUITE_MISMATCH`；用途由服务端按映射推导 |
| `rsiRoundNo` | integer | 必填非 null；`RSI_TRAIN` `1..maxRounds`、`RSI_VAL` `0..maxRounds`、`RSI_TEST` 仅 `0`，否则 `422 INVALID_RSI_ROUND` |
| `agentReleaseId` | string（可选） | 与 `candidateVersion` 恰一非空，否则 `422 RSI_SUBJECT_MISMATCH`；基线分支必须 `= experiment.base_release_id`，否则 `422 RSI_SUBJECT_MISMATCH` |
| `candidateVersion` | string（可选） | 候选分支必须非空且在本实验 `rsi_rounds`（未删除）已登记，否则 `422 RSI_CANDIDATE_UNREGISTERED`；基线分支必须为空 |
| `bundleDigest` | string（可选） | 基线：可选，非空时须等于基线发布 `bundle_digest`，否则 `422 BUNDLE_DIGEST_MISMATCH`；候选：必填且 `^[0-9a-f]{64}$`，与候选轮次全部非空 `bundle_digest` 一致，否则 `422 BUNDLE_DIGEST_MISMATCH` |
| `idempotencyKey` | string | 必填；1..128 无控制字符；作用域 `created_by='rsi:<experimentId>'`；`request_digest` 覆盖 `(experimentId, benchmarkSuiteId, runPurpose(derived), rsiRoundNo, agentReleaseId(有效值/null), candidateVersion(有效值/null), bundleDigest(有效值))` 的规范化 JSON SHA-256 |
| `rerunOfRunId` | string（可选） | 非空时必须为本实验未删除运行，否则 `422 INVALID_RSI_EXPERIMENT`；写入 `rerun_of_run_id` |
| `runPurpose` | string（可选，忽略） | 若出现一律忽略，不参与任何校验/落库/摘要（固定由服务端推导） |

### 9.5 `RsiFrozenManifestV2`（`frozen_manifest_json`，见 `contracts/rsi-frozen-manifest.schema.json`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `schemaVersion` | const `2` | 固定 2；与 008 v1 区分 |
| `runId` | string | 新运行 ID（`RUN-` + 12 hex），1..64 |
| `runPurpose` | enum | `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`；与 `suite.purpose`、`rsi.runPurpose` 三者相等（schema `allOf` if/then 约束） |
| `agent` | `RsiFrozenAgent` | 见下 |
| `model` | `FrozenModelSnapshot` | 同 008 形状：`modelDeploymentId, displayName, provider, modelId, modelMode(LOCAL_ENDPOINT), revisionLabel, revisionStatus(PINNED/UNPINNED), modelFingerprint(64hex), parameters(object), endpointPolicy(object，脱敏)`；取自实验 `summary.frozen`，`endpointPolicy` 已脱敏 |
| `suite` | `FrozenSuiteSnapshot` | 同 008 形状：`benchmarkSuiteId, suiteKey, versionNo(≥1), purpose(RSI_*), corpusRev, benchmarkCaseIds(非空、唯一), cases(非空，每项 id/caseKey/version/title/caseType/corpusRev/prompt/expectation/rubric/sourceRefs，内嵌冻结快照)` |
| `runtimeProfile` | object | 同 008 形状（`dshVersion, cpus, memoryMb, wallTimeoutSeconds, toolPolicyVersion, networkPolicy:"ISOLATED", sandboxMaxConcurrent`）；取实验 `summary.frozen.runtimeProfile` |
| `runtimeProfileDigest` | string(64hex) | 等于实验列 |
| `evaluatorVersion` / `evaluatorVersionId` | string | 同值，等于实验 `evaluator_version`（默认 `rules-v1`） |
| `comparisonScope` | object | 五元组 `{agentKey, benchmarkSuiteId, modelDeploymentId, runtimeProfileDigest, evaluatorVersion}`，`benchmarkSuiteId` 为本次用途对应的真实评测集 ID |
| `comparisonScopeKey` | string(64hex) | `ComparisonScopeSupport.comparisonScopeKey(scope)` |
| `scoringPolicy` | const `RULES_ONLY_DEC04` | 固定 |
| `llmJudgeEnabled` | const `false` | 固定 |
| `rsi` | `RsiBlock` | `{experimentId(^RSI-[0-9a-f]{12}$), roundNo(≥0), runPurpose(enum), policyId(^[A-Za-z0-9._-]{1,64}$)}` |
| `authorizationScope` | object | `{corpusRevs:[suite.corpusRev], bundleDigests:[有效 bundleDigest], allowedCaseIds:[...benchmarkCaseIds], purpose:runPurpose, network:"ISOLATED"}` |
| `createdBy` | string | `"rsi:<experimentId>"`（= `benchmark_runs.created_by`） |
| `createdAt` | string(date-time) | 创建时刻 ISO-8601 UTC |
| 顶层其他键 | — | 不允许（`additionalProperties: false`；不含 `requestedChangeDimension`） |

**`RsiFrozenAgent`**：

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `agentKey` | string | 基线发布 `agent_key`（= 实验 `agent_key`） |
| `baseReleaseId` | string | 等于实验 `base_release_id` |
| `agentReleaseId` | string \| null | 基线分支：等于 `baseReleaseId`；候选分支：`null`（schema `if/then/else`） |
| `candidateVersion` | string \| null | 基线分支：`null`；候选分支：非空（= 请求 `candidateVersion` = 清单 `agent.version`） |
| `version` | string | 基线分支：基线发布 `version`；候选分支：`candidateVersion` |
| `bundleDigest` | string(64hex) | 基线分支：基线发布 `bundle_digest`；候选分支：请求 `bundleDigest` |
| `evalImageDigest` | string(64hex) | 继承基线发布 `eval_image_digest`（候选不重建镜像） |
| `contractVersion` | string | 继承基线发布 `contract_version` |
| `manifestSha256` | string(64hex) | 继承基线发布 `manifest_sha256` |

### 9.6 `RsiExperimentView`（创建 `202/200`、`GET /rsi-experiments` items、`GET /rsi-experiments/{id}`、取消 `200`）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | `RSI-`+12hex |
| `agentKey` / `baseReleaseId` | string | 实验列 |
| `targetModelDeploymentId` | string | 实验列 |
| `runtimeProfileDigest` / `evaluatorVersion` | string | 实验列 |
| `targetScope` | object | 解析后的 JSON 对象（`{prompt, skills}`） |
| `policyId` | string | 实验列，原样回传 |
| `optimizerResource` | string \| null | 实验列 |
| `budget` | `RsiBudgetStored` | 解析 `budget_json` |
| `trainSuiteId` / `valSuiteId` / `testSuiteId` | string | 实验列 |
| `selectedRoundNo` | integer \| null | 实验列 |
| `summary` | object \| null | 解析 `summary` JSON（含 `frozen` 等）；损坏 `500 INVALID_STORED_EXPERIMENT` |
| `executionStatus` | enum(9) | 实验列 |
| `adoptionStatus` | enum | 实验列（R04 恒 `NONE`） |
| `status` | string | `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus` |
| `rounds` | `RsiRoundView[]` | 本实验未软删除轮次，`round_no ASC`；R04 通常空数组或仅有预登记行 |
| `selectedCandidate` | object \| null | `selectedRoundNo` 非空且对应轮次存在 → `{roundNo, candidateVersion, parentVersion, bundleDigest, selectorReason}`；否则 `null` |
| `createdAt` / `updatedAt` / `createdBy` | string / string / string | ISO-8601 UTC / ISO-8601 UTC / actor |

### 9.7 `RsiRoundView`（详情 `rounds[]` 与轮次登记 `201/200` 响应）

`experimentId`（仅轮次登记响应含；详情 rounds 项可不含）、`roundNo`、`status`（`RUNNING`/`COMPLETED`，R04 可见值）、`parentVersion`、`candidateVersion`、`bundleDigest`（string \| null）、`candidateDiff`（解析后的 JSON 或 null）、`selectorReason`（string \| null）、`summary`（解析后的 JSON 对象或原始字符串或 null）、`memoryVersion`/`reflectionVersion`/`selectorReasonCode`（R04 恒 null）、`createdAt`、`updatedAt`。

### 9.8 `RsiRunSummary`（`GET /rsi-experiments/{id}/runs` 与内部 `GET /experiments/{id}/runs` items）

`runId`、`id`（同 `runId`）、`status`（008 七态）、`runPurpose`（`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`）、`rsiRoundNo`、`agentReleaseId`（string \| null）、`candidateVersion`（string \| null）、`bundleDigest`（从清单 `agent.bundleDigest` 解析）、`outcomeCounts`（五键齐全）、`passRate`（0–1 四位小数或 null）、`coverageRate`（同）、`createdAt`。

### 9.9 `RsiRunDetail`（内部 `POST /runs` 的 `202/200`、`GET /runs/{runId}` 的 `200`）

`runId`、`id`（同值）、`status`、`runPurpose`、`rsiRoundNo`、`rsiExperimentId`、`benchmarkSuiteId`、`suiteId`（同 `benchmarkSuiteId`）、`agentReleaseId`（string \| null）、`candidateVersion`（string \| null）、`bundleDigest`（清单 `agent.bundleDigest`）、`modelDeploymentId`、`corpusRev`、`runtimeProfileDigest`、`evaluatorVersion`、`comparisonScopeKey`（清单值）、`totalCount`、`executedCount`、`decidableCount`、`passRate`、`coverageRate`、`outcomeCounts`（五键齐全）、`caseResults: RsiCaseResult[]`（按清单 `suite.benchmarkCaseIds` 顺序；缺失结果行跳过）。**`RsiCaseResult`**：`resultId`、`benchmarkCaseId`、`caseKey`（清单用例快照）、`verdict`、`autoVerdict`、`score`（number \| null）、`durationMs`（integer \| null）、`reason`（string \| null）、`evidence`（数组：`evidenceId/type/summary/locator/objectKey/sha256/sizeBytes/contentType` 元数据，不含正文）。`RSI_RUNNER` 与本实验 `RSI_TRAIN` 的 `RSI_OPTIMIZER` 返回同一结构；权限失败不返回任何字段。

### 9.10 `RsiComparisonView`（`GET /runs/{runId}/comparison`，仅本实验 `RSI_RUNNER`）

`runId`、`status`、`runPurpose`、`corpusRev`、`evaluatorVersion`、`modelDeploymentId`、`modelFingerprint`（清单 `model.modelFingerprint`）、`modelParametersHash`（§8 口径）、`runtimeProfileDigest`、`evalImageDigest`（清单 `agent.evalImageDigest`）、`bundleDigest`（清单 `agent.bundleDigest`）、`candidateVersion`（string \| null）、`agentReleaseId`（string \| null）、`outcomeCounts`（五键齐全）、`decidableCount`、`totalCount`、`passRate`、`coverageRate`、`cases: RsiComparisonCase[]`（按清单顺序，每项仅 `{benchmarkCaseId, caseKey, verdict}`；无 `reason`/`expectation`/`rubric`/回答/`evidence`）。

### 9.11 内部实验上下文视图

**`RsiRunnerExperimentView`**（`GET /internal/v1/rsi/experiments/{id}`，`RSI_RUNNER` 本实验）：`experimentId, agentKey, baseReleaseId, baseVersion, baseBundleDigest, baseEvalImageDigest, policyId, targetScope(object), trainSuiteId, valSuiteId, testSuiteId, runtimeProfile(object), runtimeProfileDigest, evaluatorVersionId, targetModel{modelDeploymentId, modelId, parameters, modelFingerprint, revisionStatus}, optimizerResource, budget(RsiBudgetStored), usage{usedCaseExecutions}, runningSince(string|null), reflectionEnabled, regressionTolerance, guardCaseIds, executionStatus, adoptionStatus, selectedRoundNo, summary(object), suites{train{benchmarkSuiteId, corpusRev, benchmarkCaseIds[]}, val{...}, test{...}}`。`baseVersion/baseBundleDigest/baseEvalImageDigest` 取基线发布；`targetModel` 取 `summary.frozen`（`modelDeploymentId` = 实验列）；`runtimeProfile` 取 `summary.frozen.runtimeProfile`；`suites.*.benchmarkCaseIds` 取对应 `benchmark_suites.case_ids`（带版本的 `benchmark_cases.id`）；不含 `expectation`/`rubric`/`prompt` 快照正文。

**`RsiOptimizerExperimentView`**（同路由，`RSI_OPTIMIZER` 本实验）：仅 `experimentId, baseReleaseId, baseVersion, policyId, targetScope(object), budget{maxRounds, hardReserveTestCases}, executionStatus, optimizerResource`。不含三集 ID、任何 `caseIds`、`prompt`/`expectation`/`rubric`、模型密钥、`rsitok`、`summary`。

### 9.12 内部状态/轮次/令牌请求

| 实体 | 字段 | 约束 |
| --- | --- | --- |
| `RsiStatusRequest` | `targetStatus` | 必填；9 态枚举之一，未知值 `422 INVALID_RSI_STATUS`；合法迁移见 §7.1 |
| | `reason` | 可选；trim ≤500（超出 `422 INVALID_REQUEST_BODY`）；非空合并写入 `summary.lastTransitionReason` |
| | `optimizerResource` | 可选；仅 `targetStatus=RUNNING` 且为非空 ≤256 字符串时写入 `optimizer_resource`；>256 或非字符串 `422 INVALID_REQUEST_BODY`；其他目标状态忽略 |
| `RsiRoundUpsertRequest` | `roundNo` | 必填整数 `1..maxRounds`，否则 `422 INVALID_RSI_ROUND` |
| | `candidateVersion` / `parentVersion` | 必填非空 ≤64，否则 `422 INVALID_RSI_EXPERIMENT` |
| | `bundleDigest` | 可选；若提供必须 `^[0-9a-f]{64}$`，否则 `422 BUNDLE_DIGEST_MISMATCH` |
| | `candidateDiff` | 可选 JSON object/array/null；其他类型 `422 INVALID_RSI_EXPERIMENT` |
| | `status` | 可选；缺省 `RUNNING`；仅 `RUNNING`/`COMPLETED`，否则 `422 INVALID_RSI_EXPERIMENT` |
| | `selectorReason` | 可选字符串 trim ≤8000，超出 `422 INVALID_RSI_EXPERIMENT` |
| | `summary` | 可选 JSON object/null；其他类型 `422 INVALID_RSI_EXPERIMENT`；更新时与既有对象浅合并 |
| `RsiTokenRequest` | `role` | 必填；仅 `RSI_RUNNER`/`RSI_OPTIMIZER`，否则 `422 INVALID_RSI_EXPERIMENT` |
| | `ttlSeconds` | 可选整数 1..86400，默认 3600；越界/非整数 `422 INVALID_RSI_EXPERIMENT` |
| `RsiTokenResponse` | `token` | `rsitok.<payloadB64url>.<sigB64url>`；仅本次响应返回，不落库/不写日志 |
| | `role` / `experimentId` | 回显 |
| | `expiresAt` | ISO-8601 UTC（`Instant.ofEpochSecond(exp)`） |
| `RsiTokenClaims` | `experimentId` | 非空 ≤64（实验 `RSI-`+12hex） |
| | `role` | `RSI_RUNNER`/`RSI_OPTIMIZER` |
| | `exp` | epoch 秒数值；`exp <= now` 即过期 → `401 UNAUTHENTICATED` |
| | `jti` | 非空（签发时 UUID） |

### 9.13 Worker 侧

| 实体 | 字段 | 约束 |
| --- | --- | --- |
| `ClaimRequest`（`RunSummary`） | `workerId` | 必填非空 ≤128（既有） |
| | `maxRuns` | 1..20，默认 2（既有） |
| | `leaseSeconds` | 10..300，默认 60（既有） |
| | `claimPurposes` | 可选 `List<String>`；`null`/省略 → `["REGRESSION"]`；空数组 → `422 INVALID_RUN_PURPOSE`；元素仅允许 `REGRESSION`/`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`（区分大小写），否则 `422 INVALID_RUN_PURPOSE`；去重保序后作为 `run_purpose IN (...)` 条件 |
| `WorkerConfig` | `claimPurposes` | `List<String>`；环境变量 `WORKER_CLAIM_PURPOSES` 逗号分隔，默认 `["REGRESSION"]`；空值→默认；非法值 → 启动失败（`IllegalArgumentException` 由 `BenchmarkWorkerMain` 打印并退出 1） |

## 10. 迁移与 Schema 契约

- `V004` 在 `SchemaContractTest`（H2）与 `RsiMySqlIntegrationTest`（真实 MySQL 8.4）中验证：业务表 12 张、FK 0；`rsi_experiments` 含 `policy_id`/`idempotency_key`/`request_digest` 且 `uk_rsi_experiments_creator_idem` 为 UNIQUE；`rsi_rounds` 含 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`。
- 迁移前已存在的 `rsi_experiments` 行：`policy_id` 取默认 `'policy.paper-wikiskill'`，`idempotency_key`/`request_digest` 为 `NULL`；`rsi_rounds` 行新列均为 `NULL`；`benchmark_runs` 历史行四列与 `frozen_manifest_json` 不变（哈希比对）。
- 迁移只前向执行；`V001`–`V003` 与 `V004` 文件一旦验收不改写；不写 `IF NOT EXISTS`/`ALGORITHM=`；不建第 13 张表。
- 验收通过前不改 `openspec/specs/`、`openspec/design/`、根目录 `openspec/development/`；`docs/design/database-design.md` 与 `openspec/changes/.../api.md` 在实现验收时同步（research D20）。
