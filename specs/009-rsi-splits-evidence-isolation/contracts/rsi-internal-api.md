# Contract · RSI 内部接口（`/internal/v1/rsi/**`）

**Feature**: R04（`specs/009-rsi-splits-evidence-isolation`）
**Canonical 约束**: [data-model.md](../data-model.md) §6、§7、§8、§9.4、§9.5、§9.9–§9.12；[research.md](../research.md) D12–D13、D17–D18
**认证**: 仅 `Authorization: Bearer rsitok.<payload>.<sig>`；`X-Paper-Agent-*` 开发头、Worker Token、缺失凭证一律 `401 UNAUTHENTICATED`；密钥未配置一律 `503 RSI_TOKEN_AUTH_DISABLED`。详见 [rsi-token-auth.md](./rsi-token-auth.md)。
**错误体**: `application/problem+json` `{status, code, title, detail, requestId, ...}`；不返回堆栈/密钥/令牌/证据正文。所有拒绝不改数据。

## 1. 角色与权限矩阵

| 端点（均在 `/internal/v1/rsi` 下） | `RSI_RUNNER` | `RSI_OPTIMIZER` |
| --- | --- | --- |
| `GET /queue` | 任意有效 Runner 令牌 → `200` | `403 FORBIDDEN` |
| `GET /experiments/{id}` | `id == token.experimentId` → `200 RsiRunnerExperimentView`，否则 `403` | `id == token.experimentId` → `200 RsiOptimizerExperimentView`，否则 `403` |
| `GET /experiments/{id}/runs` | 本实验 → `200 {items:[RsiRunSummary]}`，否则 `403` | `403 FORBIDDEN` |
| `POST /experiments/{id}/status` | 本实验 → 合法迁移 `200`，否则 `403` | `403 FORBIDDEN` |
| `POST /experiments/{id}/rounds` | 本实验 → 新建 `201` / 幂等更新 `200`，否则 `403` | `403 FORBIDDEN` |
| `POST /runs` | 本实验（`body.experimentId == token.experimentId`）→ `202`/`200`，否则 `403` | `403 FORBIDDEN` |
| `GET /runs/{runId}` | 本实验任意用途运行 → `200 RsiRunDetail`；跨实验 `403`；不存在 `404` | 本实验且 `runPurpose == RSI_TRAIN` → `200`；本实验 `RSI_VAL`/`RSI_TEST`、他实验任意运行 → `403`；不存在 `404` |
| `GET /runs/{runId}/comparison` | 本实验任意用途运行 → `200 RsiComparisonView`；跨实验 `403`；不存在 `404` | 一律 `403 FORBIDDEN`（先判角色，不泄露 runId 是否存在） |
| `GET /runs/{runId}/results/{resultId}/evidence/{evidenceId}` | 本实验任意运行 → 权限通过后按 008 证据逻辑返回 `200`/`404`；跨实验 `403` | 本实验且 `runPurpose == RSI_TRAIN` → 权限通过后 `200`/`404`；本实验 `RSI_VAL`/`RSI_TEST`、他实验任意运行 → `403`（先判权限，再查证据内容） |

**判定顺序（统一）**：① 拦截器：密钥空 `503` → 凭证缺失/非 `rsitok`/签名/过期/角色非法 `401`；② 角色是否允许该路由（`RSI_OPTIMIZER` 写接口/`/queue`/`/comparison` → `403`）；③ 路径 `{id}` 或 body `experimentId` 是否等于 `token.experimentId`（不等 → `403`，不查库）；④ 资源存在性（不存在 → `404`；运行不存在 → `404 BENCHMARK_RUN_NOT_FOUND`；`/comparison` 对优化器已在 ② 返回 403）；⑤ 业务校验（`409`/`422`）。`403` 永远先于 `404` 与证据内容读取（对跨实验运行）。

## 2. `POST /runs` — 内部运行受理

**请求**（`RsiInternalRunRequest`，约束见 data-model §9.4）：
```json
{
  "experimentId": "RSI-0123456789ab",
  "benchmarkSuiteId": "SV-...-v1",
  "rsiRoundNo": 1,
  "agentReleaseId": "paper-agent@0.4.4",
  "candidateVersion": null,
  "bundleDigest": null,
  "idempotencyKey": "run-1",
  "rerunOfRunId": null
}
```
- `runPurpose` 字段若出现**一律忽略**；用途由服务端按 `(experimentId, benchmarkSuiteId)` 映射：`train_suite_id→RSI_TRAIN`、`val_suite_id→RSI_VAL`、`test_suite_id→RSI_TEST`，均不等 `422 RSI_SUITE_MISMATCH`。
- 状态门槛：实验 `RUNNING` 只受理 `RSI_TRAIN`/`RSI_VAL`；`INDEPENDENT_TESTING` 只受理 `RSI_TEST`；`QUEUED`/`CANCELLING`/终态 → `409 INVALID_RSI_TRANSITION`；状态允许但用途不匹配（`RUNNING`+`RSI_TEST`、`INDEPENDENT_TESTING`+`RSI_TRAIN/RSI_VAL`）→ `409 INVALID_RSI_TRANSITION`。
- 主体：基线分支 `agentReleaseId == experiment.base_release_id`、`candidateVersion` 空、`bundleDigest` 省略或等于基线发布 `bundle_digest`；候选分支 `candidateVersion` 非空且在本实验 `rsi_rounds`（未删除）已登记、`agentReleaseId` 空、`bundleDigest` 必填 `^[0-9a-f]{64}$` 且与候选轮次全部非空 `bundle_digest` 一致；否则 `422 RSI_SUBJECT_MISMATCH` / `RSI_CANDIDATE_UNREGISTERED` / `BUNDLE_DIGEST_MISMATCH`。
- `rsiRoundNo`：`RSI_TRAIN` `1..maxRounds`；`RSI_VAL` `0..maxRounds`；`RSI_TEST` 仅 `0`；否则 `422 INVALID_RSI_ROUND`。
- `rerunOfRunId` 非空须为本实验未删除运行，否则 `422 INVALID_RSI_EXPERIMENT`。
- 幂等：`created_by = "rsi:<experimentId>"`；`idempotencyKey` 必填 1..128；`request_digest = SHA-256(canonical({experimentId, benchmarkSuiteId, runPurpose, rsiRoundNo, agentReleaseId(有效值/null), candidateVersion(有效值/null), bundleDigest(有效值)}))`；同键同摘要 `200` 原运行详情，同键异摘要 `409 IDEMPOTENCY_CONFLICT`；`DuplicateKeyException` 回滚后重查（同摘要 `200`，异摘要 `409`）。
- 同事务：写 `benchmark_runs` 全部列（`run_purpose`、`rsi_experiment_id`、`rsi_round_no`、二选一主体、`agent_key`、`suite_id`、`model_deployment_id=experiment.target_model_deployment_id`、`corpus_rev=suite.corpus_rev`、`runtime_profile_digest`/`evaluator_version` 取实验、`status='QUEUED'`、`epoch=1`、`attempt=0`、`created_by="rsi:<experimentId>"`、`idempotency_key`、`request_digest`、`rerun_of_run_id`、时间戳）并 `insertNotRunRows` 按 `suite.caseIds` 顺序预插 `NOT_RUN`。
- 清单：`schemaVersion:2`，见 [rsi-frozen-manifest.schema.json](./rsi-frozen-manifest.schema.json)；`frozen_manifest_json` 创建后不可变。
- 响应：新建 `202` / 幂等命中 `200`，体为 `RsiRunDetail`（data-model §9.9；至少含 `runId`、`id`、`runPurpose`、`status:"QUEUED"`、`rsiExperimentId`、`rsiRoundNo`、`agentReleaseId`、`candidateVersion`、`bundleDigest`、`benchmarkSuiteId`、`suiteId`、`frozenManifest` 可选）。
- 错误：`401/403`；`404 RSI_EXPERIMENT_NOT_FOUND`；`409 INVALID_RSI_TRANSITION`/`IDEMPOTENCY_CONFLICT`；`422 INVALID_REQUEST_BODY`/`INVALID_IDEMPOTENCY_KEY`/`RSI_SUITE_MISMATCH`/`RSI_SUBJECT_MISMATCH`/`RSI_CANDIDATE_UNREGISTERED`/`BUNDLE_DIGEST_MISMATCH`/`INVALID_RSI_ROUND`/`INVALID_RSI_EXPERIMENT`/`MODEL_DEPLOYMENT_UNAVAILABLE`（若冻结模型缺失）/`AGENT_SUITE_INCOMPATIBLE`（若冻结发布/评测集缺失）。

**校验顺序**（research D12）：认证/归属 → 必填/格式 → 锁实验（404）→ 状态门槛（409）→ 用途映射（422 `RSI_SUITE_MISMATCH`）→ 状态×用途（409）→ 主体/候选/摘要 → 轮次区间 → `rerunOfRunId` → 幂等预查（200/409）→ 构造清单/插入（`DuplicateKeyException` 重查）。

## 3. `GET /queue`

- 任意有效 `RSI_RUNNER` 令牌（不绑定实验）；`RSI_OPTIMIZER` → `403 FORBIDDEN`。
- 响应 `200 { "items": [ { "id": "RSI-...", "createdAt": "ISO-8601" } ] }`：`rsi_experiments` 中 `execution_status='QUEUED' AND deleted_at IS NULL`，按 `created_at ASC, id ASC`；**不返回**评测集、题目、模型、预算等细节。
- 无分页参数；`createdAt` 为 UTC ISO 微秒。

## 4. `GET /experiments/{id}`

- `RSI_RUNNER` 本实验 → `RsiRunnerExperimentView`（data-model §9.11）：
  `experimentId, agentKey, baseReleaseId, baseVersion, baseBundleDigest, baseEvalImageDigest, policyId, targetScope(object), trainSuiteId, valSuiteId, testSuiteId, runtimeProfile(object), runtimeProfileDigest, evaluatorVersionId, targetModel{modelDeploymentId, modelId, parameters, modelFingerprint, revisionStatus}, optimizerResource, budget(RsiBudgetStored), usage{usedCaseExecutions}, runningSince, reflectionEnabled, regressionTolerance, guardCaseIds, executionStatus, adoptionStatus, selectedRoundNo, summary(object), suites{train{benchmarkSuiteId, corpusRev, benchmarkCaseIds}, val{...}, test{...}}`。
  - `usage.usedCaseExecutions` = 本实验未删除运行下 `verdict <> 'NOT_RUN'` 且未删除的 `benchmark_results` 行数（SQL 实时统计）。
  - `runningSince` = `summary.runningSince`（未进入过 `null`）。
  - `reflectionEnabled`/`regressionTolerance`/`guardCaseIds` 取 `summary.frozen`。
  - `suites.*.benchmarkCaseIds` 取对应 `benchmark_suites.case_ids`（带版本 ID）；**不含** `expectation`/`rubric`/`prompt` 正文。
- `RSI_OPTIMIZER` 本实验 → `RsiOptimizerExperimentView`（data-model §9.11）：仅 `experimentId, baseReleaseId, baseVersion, policyId, targetScope, budget{maxRounds, hardReserveTestCases}, executionStatus, optimizerResource`；**不含**三集 ID、任何 `caseIds`、`prompt`/`expectation`/`rubric`、`summary`、密钥/令牌。
- 先执行惰性收敛；不存在/软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`；`id != token.experimentId` → `403 FORBIDDEN`。

## 5. `GET /experiments/{id}/runs`

- 仅 `RSI_RUNNER` 本实验；`RSI_OPTIMIZER` → `403`。
- 查询参数：`runPurpose?`（`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`，非法 `422 INVALID_RSI_FILTER`）、`rsiRoundNo?`（非负整数，类型错 `422 INVALID_REQUEST`）。
- 响应 `200 { "items": [ RsiRunSummary... ] }`（字段见 data-model §9.8），按 `created_at ASC, id ASC`；不含 `expectation`/`rubric` 或证据正文。
- 实验不存在/软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`。

## 6. `POST /experiments/{id}/status`

- 仅 `RSI_RUNNER` 本实验；`RSI_OPTIMIZER` → `403`。
- 请求 `{ "targetStatus": "...", "reason": "...", "optimizerResource": "..." }`（`RsiStatusRequest`，约束见 data-model §9.12）。
- 迁移合法性见 data-model §7.1：未知 `targetStatus` → `422 INVALID_RSI_STATUS`；非法迁移/终态外迁 → `409 INVALID_RSI_TRANSITION` 且不改库；`QUEUED→RUNNING` 满员 → `409 RSI_EXPERIMENT_SLOT_BUSY` 且保持 `QUEUED`；`CANCELLING→CANCELLED` 仅当子运行全部收尾（否则 `409 INVALID_RSI_TRANSITION`）。
- 副作用：入 `RUNNING` 可写 `optimizer_resource`（仅非空 ≤256，否则 `422 INVALID_REQUEST_BODY`）、`summary.runningSince=now`；入 `CANCELLING` 级联子运行并写 `summary.cancelRequestedAt`；入 `CANCELLED` 写 `summary.cancelledAt`/`runnerCancelConfirmedAt`；`reason` 非空（≤500，否则 `422 INVALID_REQUEST_BODY`）写 `summary.lastTransitionReason`。
- 响应 `200 { "experimentId": "...", "executionStatus": "...", "updatedAt": "ISO-8601" }`。
- 错误：`401/403`；`404 RSI_EXPERIMENT_NOT_FOUND`；`409 INVALID_RSI_TRANSITION`/`RSI_EXPERIMENT_SLOT_BUSY`；`422 INVALID_REQUEST_BODY`/`INVALID_RSI_STATUS`。

## 7. `POST /experiments/{id}/rounds`

- 仅 `RSI_RUNNER` 本实验；`RSI_OPTIMIZER` → `403`。
- 请求 `RsiRoundUpsertRequest`（data-model §9.12）：`{ roundNo, candidateVersion, parentVersion, bundleDigest?, candidateDiff?, status?, selectorReason?, summary? }`。
- 规则（research D17）：`roundNo` `1..maxRounds`（否则 `422 INVALID_RSI_ROUND`）；`candidateVersion`/`parentVersion` 非空 ≤64；`status` 缺省 `RUNNING`，仅 `RUNNING`/`COMPLETED`；`bundleDigest` 若提供须 64 位小写 hex（否则 `422 BUNDLE_DIGEST_MISMATCH`）。
- `(experiment_id, round_no)` 已存在（含软删除行）：软删除 → `409 ROUND_CANDIDATE_CONFLICT`；`candidate_version` 相同 → 更新提供的非空字段（`parentVersion`、`bundleDigest`、`candidateDiff`、`selectorReason`、`summary` 浅合并、`status`）并刷新 `updated_at`，返回 `200` 轮次对象；`candidate_version` 不同 → `409 ROUND_CANDIDATE_CONFLICT`。不存在 → 插入，返回 `201` 轮次对象（`RsiRoundView`，data-model §9.7）。
- 不写 `selected_round_no`、`memory_version`/`reflection_version`/`selector_reason_code`（R04 恒 `NULL`）。
- 错误：`401/403`；`404 RSI_EXPERIMENT_NOT_FOUND`；`409 ROUND_CANDIDATE_CONFLICT`；`422 INVALID_RSI_ROUND`/`INVALID_RSI_EXPERIMENT`/`BUNDLE_DIGEST_MISMATCH`。

## 8. `GET /runs/{runId}`

- 先按 `runId` 查 `benchmark_runs`（`deleted_at IS NULL`）：不存在 → `404 BENCHMARK_RUN_NOT_FOUND`。
- 权限：`RSI_RUNNER` 要求 `run.rsi_experiment_id == token.experimentId`，否则 `403 FORBIDDEN`（含 `REGRESSION` 运行与跨实验运行）；`RSI_OPTIMIZER` 要求 `run.rsi_experiment_id == token.experimentId && run.run_purpose == 'RSI_TRAIN'`，否则 `403 FORBIDDEN`。
- 响应 `200 RsiRunDetail`（data-model §9.9）：`runId`/`id`、`status`、`runPurpose`、`rsiRoundNo`、`rsiExperimentId`、`benchmarkSuiteId`/`suiteId`、`agentReleaseId`、`candidateVersion`、`bundleDigest`（清单 `agent.bundleDigest`）、`modelDeploymentId`、`corpusRev`、`runtimeProfileDigest`、`evaluatorVersion`、`comparisonScopeKey`（清单值）、`totalCount`、`executedCount`、`decidableCount`、`passRate`、`coverageRate`、`outcomeCounts`（五键齐全）、`caseResults`（每项 `resultId, benchmarkCaseId, caseKey, verdict, autoVerdict, score, durationMs, reason, evidence`；`evidence` 为元数据数组，不含正文）。
- `RSI_RUNNER` 对本实验任意用途运行可读全部字段；`RSI_OPTIMIZER` 仅本实验 `RSI_TRAIN` 返回同一结构。

## 9. `GET /runs/{runId}/comparison`

- 仅 `RSI_RUNNER` 本实验；`RSI_OPTIMIZER` 一律 `403 FORBIDDEN`；跨实验 Runner `403`；不存在 `404 BENCHMARK_RUN_NOT_FOUND`。
- 响应 `200 RsiComparisonView`（data-model §9.10）：`runId, status, runPurpose, corpusRev, evaluatorVersion, modelDeploymentId, modelFingerprint, modelParametersHash, runtimeProfileDigest, evalImageDigest, bundleDigest, candidateVersion, agentReleaseId, outcomeCounts, decidableCount, totalCount, passRate, coverageRate, cases:[{benchmarkCaseId, caseKey, verdict}]`。
- **不返回** `reason` 文本、`expectation`、`rubric`、模型回答、`evidence`；`cases` 按清单 `suite.benchmarkCaseIds` 顺序，`verdict` 取 `benchmark_results`（缺失行按 `NOT_RUN`）。

## 10. `GET /runs/{runId}/results/{resultId}/evidence/{evidenceId}`

- 权限与 `GET /runs/{runId}` 完全一致（先判角色/归属/用途，越权 `403 FORBIDDEN`；跨实验、`RSI_OPTIMIZER` 读 `RSI_VAL`/`RSI_TEST` 均在查证据前 403）。
- 权限通过后复用 008 `BenchmarkRunService.evidence(runId, resultId, evidenceId)`：`resultId` 不属于 `runId`、`evidenceId` 不存在、S3 对象键前缀不符、S3 对象缺失/摘要不符 → `404 NOT_FOUND`；成功返回 008 相同响应（`Content-Type` 为证据 contentType 或 `application/json`、`Content-Disposition` inline/attachment、`X-Paper-Agent-Evidence-Sha256`）。
- 不存在运行 → `404 BENCHMARK_RUN_NOT_FOUND`。

## 11. 内部错误码表

| HTTP | code | 触发 |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | 无凭证、非 `Bearer rsitok...`、Worker Token、开发头、签名篡改、过期、payload 缺字段、角色非法 |
| 403 | `FORBIDDEN` | 角色不允许（优化器访问写接口/`/queue`/`/comparison`）；`experimentId`/路径 `{id}`/运行归属不匹配；优化器读本实验 `RSI_VAL`/`RSI_TEST`；Runner 读跨实验运行/证据 |
| 404 | `RSI_EXPERIMENT_NOT_FOUND` / `BENCHMARK_RUN_NOT_FOUND` / `NOT_FOUND` | 实验不存在/软删除；运行不存在；证据对象/归属不存在（权限通过后） |
| 409 | `INVALID_RSI_TRANSITION` | 非法状态迁移、状态门槛拒绝、终态外迁、`CANCELLED` 时子运行未收尾 |
| 409 | `RSI_EXPERIMENT_SLOT_BUSY` | 入 `RUNNING` 时活跃实验数已达上限 |
| 409 | `ROUND_CANDIDATE_CONFLICT` | 同轮次号不同候选/软删除行冲突 |
| 409 | `IDEMPOTENCY_CONFLICT` | 同幂等键不同运行参数 |
| 422 | `INVALID_REQUEST_BODY` / `INVALID_RSI_STATUS` / `INVALID_RSI_FILTER` / `INVALID_RSI_EXPERIMENT` | JSON/字段类型/枚举非法、查询参数非法、请求体字段范围非法 |
| 422 | `INVALID_RSI_ROUND` | 轮次号越界/非整数 |
| 422 | `RSI_SUITE_MISMATCH` | `benchmarkSuiteId` 不属于本实验三集 |
| 422 | `RSI_SUBJECT_MISMATCH` | `agentReleaseId`/`candidateVersion` 非二选一或基线发布不等于 `base_release_id` |
| 422 | `RSI_CANDIDATE_UNREGISTERED` | 候选 `candidateVersion` 未在本实验 `rsi_rounds` 登记 |
| 422 | `BUNDLE_DIGEST_MISMATCH` | 候选摘要缺失/格式错/与登记不一致；基线摘要与发布不一致 |
| 422 | `INVALID_IDEMPOTENCY_KEY` | 运行幂等键缺失/长度/控制字符非法 |
| 422 | `MODEL_DEPLOYMENT_UNAVAILABLE` / `AGENT_SUITE_INCOMPATIBLE` | 实验冻结的模型/发布/评测集已不可用（构造清单时复核） |
| 503 | `RSI_TOKEN_AUTH_DISABLED` | 密钥未配置（拦截器最先判定，优先于 401） |
