# Contract · RSI 管理员接口（`/api/v1/admin/rsi-experiments`）

**Feature**: R04（`specs/009-rsi-splits-evidence-isolation`）
**Canonical 约束**: [data-model.md](../data-model.md) §3、§4、§7、§9.1–§9.11；[research.md](../research.md) D11–D14、D17
**身份**: 沿用 008 `AdminAuthorizer`（`X-Paper-Agent-User` + `X-Paper-Agent-Role: ADMIN`，`paper-agent.security.dev-header-auth-enabled=true`）；Host 代理注入。**携带任何有效 `rsitok`（`RSI_RUNNER`/`RSI_OPTIMIZER`）的请求一律 `403 FORBIDDEN`**（即使同时伪造管理员头），见 [rsi-token-auth.md](./rsi-token-auth.md)。
**错误体**: `application/problem+json` `{status, code, title, detail, requestId, ...extensions}`（`ApiException.extensions` 合并到顶层）。

## 1. 端点总览

| 方法与路径 | 说明 | 成功 | 关键错误 |
| --- | --- | --- | --- |
| `POST /api/v1/admin/rsi-experiments` | 创建实验（幂等） | 新建 `202` / 幂等命中 `200`，体为 `RsiExperimentView` | `401/403`；`409 IDEMPOTENCY_CONFLICT`/`RESOURCE_CONFLICT`；`422` 见 §2 |
| `GET /api/v1/admin/rsi-experiments` | 列表（keyset） | `200 {items:[RsiExperimentView], nextCursor}` | `401/403`；`422 INVALID_LIMIT`/`INVALID_RSI_FILTER`/`INVALID_RSI_CURSOR` |
| `GET /api/v1/admin/rsi-experiments/{id}` | 详情 | `200 RsiExperimentView` | `404 RSI_EXPERIMENT_NOT_FOUND`；`401/403` |
| `GET /api/v1/admin/rsi-experiments/{id}/runs` | 子运行列表 | `200 {items:[RsiRunSummary], nextCursor}` | `404`；`422`；`401/403` |
| `POST /api/v1/admin/rsi-experiments/{id}/cancel` | 取消（可选 `{reason}`） | `200 RsiExperimentView`（`CANCELLED`/`CANCELLING`/原终态） | `404`；`422 INVALID_REQUEST_BODY`；`401/403` |
| `POST /api/v1/admin/rsi-experiments/{id}/tokens` | 签发 `rsitok` | `200 {token, role, experimentId, expiresAt}` | `404`；`422 INVALID_RSI_EXPERIMENT`；`503 RSI_TOKEN_AUTH_DISABLED`；`401/403` |
| `GET /api/v1/admin/benchmark-runs`（既有，扩展） | 新增可选 `runPurpose` | `200` 原结构 | `422 INVALID_RUN_FILTER`（非法 `runPurpose`） |
| `POST /api/v1/admin/benchmark-runs`（既有） | 行为不变 | 原 202/200 | 非 `REGRESSION` 或带 `candidateVersion`/`rsiExperimentId` 仍 `422 AGENT_SUITE_INCOMPATIBLE` |
| `POST /api/v1/admin/benchmark-runs/{id}/rerun`（既有） | 行为不变，但拒绝 RSI 源运行 | 原 202/200 | 源运行 `runPurpose != REGRESSION` → `422 AGENT_SUITE_INCOMPATIBLE` |
| `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`（既有） | 管理员可读 RSI 运行的证据（含 `RSI_VAL`/`RSI_TEST`） | 原 200 | 原 404 |

> 说明：`GET /benchmark-runs/{id}` 等既有接口对 RSI 运行返回真实 `runPurpose` 与 `candidateVersion`/`rsiExperimentId`/`rsiRoundNo`（修 `baseView` 后）；公开 `POST /benchmark-runs` 不用于创建 RSI 运行。

## 2. `POST /api/v1/admin/rsi-experiments`

**请求体**（`CreateRsiExperimentRequest`，字段约束见 data-model §9.1–§9.3）：
```json
{
  "baseReleaseId": "paper-agent@0.4.4",
  "targetModelDeploymentId": "md-local-1",
  "runtimeProfile": { "...": "可选，007 RuntimeProfile" },
  "evaluatorVersionId": "rules-v1",
  "trainSuiteId": "SV-...-v1",
  "valSuiteId": "SV-...-v2",
  "testSuiteId": "SV-...-v3",
  "targetScope": { "prompt": true, "skills": ["citation-check"] },
  "budget": { "maxRounds": 2, "caseExecutionLimit": 32, "evaluationRuns": 12, "elapsedWallMs": 7200000 },
  "policyId": "policy.paper-wikiskill",
  "reflectionEnabled": true,
  "regressionTolerance": 0,
  "guardCaseIds": [],
  "generationParameters": { "temperature": 0 },
  "idempotencyKey": "r04-k1"
}
```
- `Idempotency-Key` 请求头与体 `idempotencyKey` 同传须一致；不传幂等键则每次新建。
- 响应 `202`（新建）/`200`（幂等命中）体为 `RsiExperimentView`（data-model §9.6）：含 `id, agentKey, baseReleaseId, targetModelDeploymentId, runtimeProfileDigest, evaluatorVersion, targetScope(object), policyId, optimizerResource(null), budget(RsiBudgetStored), trainSuiteId, valSuiteId, testSuiteId, selectedRoundNo(null), summary(object), executionStatus:"QUEUED", adoptionStatus:"NONE", status:"QUEUED", rounds:[], selectedCandidate:null, createdAt, updatedAt, createdBy`。
- 幂等：`created_by=actor` + `idempotency_key`；`request_digest` 相同 → `200` 原实验（不新增行）；不同 → `409 IDEMPOTENCY_CONFLICT`；并发同键由 `uk_rsi_experiments_creator_idem` 兜底（`DuplicateKeyException` 回滚后重查：同摘要 `200`、异摘要 `409 IDEMPOTENCY_CONFLICT`、仍冲突 `409 RESOURCE_CONFLICT`）。
- `budget_json` 服务端重写（含 `trainCount/valCount/testCount/hardReserveTestCases/minRequiredCaseExecutions`）；`summary.frozen` 按 data-model §4.3 写入。

**校验顺序与错误码**（research D11）：

| 顺序 | 条件 | 状态码 / code |
| --- | --- | --- |
| 1 | 请求体/类型非法、必填缺失、`maxRounds<1`、`caseExecutionLimit<=0`、`evaluationRuns<=0`、`elapsedWallMs<=0`、`policyId` 非法、`reflectionEnabled` 非布尔、`regressionTolerance` 非整数、`guardCaseIds` 非字符串数组、`regressionTolerance` 超出 `0..valCount` | `422 INVALID_RSI_EXPERIMENT`（请求体非 JSON → `422 INVALID_REQUEST_BODY`） |
| 2 | 幂等键同传不一致 / 长度或控制字符非法 | `422 IDEMPOTENCY_KEY_MISMATCH` / `422 INVALID_IDEMPOTENCY_KEY` |
| 3 | `targetScope` 结构/重复技能/正则/`..`/空范围/序列化长度 >512 | `422 INVALID_TARGET_SCOPE` |
| 4 | `baseReleaseId` 不存在或对应 Agent 停用 | `422 AGENT_SUITE_INCOMPATIBLE` |
| 5 | 三集不存在/未发布/`version_no<=0`/`published_at IS NULL`/用途不严格匹配/`compatibleAgents` 不含基线 Agent/用例缺失或未审核/能力不兼容/语料快照缺失/空集 | `422 AGENT_SUITE_INCOMPATIBLE` |
| 6 | 三集 `suiteId` 相同，或 `caseKey` 同集重复/跨集重复（含同 `caseKey` 不同版本跨集） | `422 RSI_SUITE_OVERLAP`，`extensions.overlappingCaseKeys=[{caseKey,suites:["train","val"],benchmarkCaseIds:[...]}]`、`extensions.duplicateSuiteIds`（若有）；`detail` 列明 |
| 7 | 目标模型不可用 | `422 MODEL_DEPLOYMENT_UNAVAILABLE` |
| 8 | 显式 `generationParameters` 与模型快照 `parameters` 不相等 | `422 INVALID_BENCHMARK_RUN` |
| 9 | `guardCaseIds` 含不属于验证集的元素 | `422 AGENT_SUITE_INCOMPATIBLE`（`detail` 指明） |
| 10 | `caseExecutionLimit < valCount + (trainCount + valCount) + 2*testCount` 或显式 `evaluationRuns < 5` | `422 RSI_BUDGET_INSUFFICIENT`，`extensions.requiredCaseExecutions`、`providedCaseExecutions`、`hardReserveCases:2*testCount`（`evaluationRuns<5` 时另带 `requiredEvaluationRuns:5`、`providedEvaluationRuns`） |
| 11 | 幂等键已存在但摘要不同 | `409 IDEMPOTENCY_CONFLICT` |

> 除成功（202/200）外，任何拒绝都不得新增 `rsi_experiments` 行（事务回滚）。

## 3. `GET /api/v1/admin/rsi-experiments`

- 查询参数：`agentKey?`（精确匹配 `agent_key`）、`executionStatus?`（9 态之一）、`status?`（兼容别名：当且仅当值是合法 `executionStatus` 时按 `execution_status` 过滤；否则 `422 INVALID_RSI_FILTER`）、`adoptionStatus?`（`NONE/CANDIDATE_READY/ADOPTED/ROLLED_BACK/SUPERSEDED`）、`limit?`（默认 50，1..200，否则 `422 INVALID_LIMIT`）、`cursor?`（base64url `{"createdAt":"ISO","id":"..."}`，非法 `422 INVALID_RSI_CURSOR`）。
- 排序：`created_at DESC, id DESC`；keyset 条件 `(created_at < ? OR (created_at = ? AND id < ?))`；取 `limit+1` 判断 `hasMore`；`nextCursor` 为当页最后一条的编码，无更多为 `null`。
- 响应 `200 {items:[RsiExperimentView], nextCursor}`；`items` 含 `rounds`（当页实验一次 `IN` 批量查询，`round_no ASC`）与 `selectedCandidate`。
- 每次列表请求前先执行惰性收敛 `sweepCancellingExperiments()`（research D4）。

## 4. `GET /api/v1/admin/rsi-experiments/{id}`

- `200 RsiExperimentView`；不存在或已软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`。
- 先执行惰性收敛；`rounds` 按 `round_no ASC`；`selectedCandidate` 生成规则见 data-model §9.6；`status` 派生 `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`。

## 5. `GET /api/v1/admin/rsi-experiments/{id}/runs`

- 查询参数：`runPurpose?`（`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`；非法 `422 INVALID_RSI_FILTER`）、`rsiRoundNo?`（非负整数；类型错 `422 INVALID_REQUEST`）、`limit?`（默认 50，1..200，否则 `422 INVALID_LIMIT`）、`cursor?`（base64url `{"createdAt":"ISO","id":"..."}`，非法 `422 INVALID_RSI_CURSOR`）。
- 排序 `created_at ASC, id ASC`；keyset 条件 `(created_at > ? OR (created_at = ? AND id > ?))`；响应 `200 {items:[RsiRunSummary], nextCursor}`（字段见 data-model §9.8；`bundleDigest` 从清单解析、计数/比率实时聚合）。
- 实验不存在/已软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`。

## 6. `POST /api/v1/admin/rsi-experiments/{id}/cancel`

- 请求体可选 `{"reason":"..."}`（可为空体）；`reason` trim 后 ≤1000，超出 `422 INVALID_REQUEST_BODY`。
- 行为（data-model §7.2）：
  - `QUEUED` → `CANCELLED`，级联子运行 `QUEUED→CANCELLED`、`RUNNING→CANCELLING`；写 `summary.cancelReason`（若有）/`cancelledAt`。
  - `RUNNING`/`INDEPENDENT_TESTING` → `CANCELLING`，同样级联；写 `summary.cancelReason`（若有）/`cancelRequestedAt`；200 返回当前详情（`executionStatus:"CANCELLING"`）。
  - `CANCELLING` → 先惰性收敛（子运行已全部收尾且已确认或超 `paper-agent.rsi.cancel-fallback-seconds` → `CANCELLED`），否则保持 `CANCELLING`；200。
  - 任意终态（`COMPLETED`/`COMPLETED_INCOMPLETE_TEST`/`BUDGET_EXHAUSTED`/`CANCELLED`/`FAILED`）→ 幂等 `200` 返回当前详情，不改写任何数据。
- 不存在/已软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`。
- 取消不改写 `frozen_manifest_json`、已回写 `benchmark_results`、已完成轮次/候选/`selected_round_no`。

## 7. `POST /api/v1/admin/rsi-experiments/{id}/tokens`

- 请求 `{ "role": "RSI_RUNNER" | "RSI_OPTIMIZER", "ttlSeconds": 3600 }`（`ttlSeconds` 可选，1..86400，默认 3600）。
- 顺序：先查密钥是否配置（`paper-agent.rsi.token-secret` 为空 → `503 RSI_TOKEN_AUTH_DISABLED`，不查库）；再校验 `role`/`ttlSeconds`（非法 `422 INVALID_RSI_EXPERIMENT`）；再查实验存在且未软删除（否则 `404 RSI_EXPERIMENT_NOT_FOUND`）。
- 响应 `200 {token, role, experimentId, expiresAt}`（`token` 仅本次返回；不写库、不写日志；日志只记 `jti`/`experimentId`/`role`）。令牌格式与校验见 [rsi-token-auth.md](./rsi-token-auth.md)。

## 8. 既有 `benchmark-runs` 接口的扩展点

- `GET /api/v1/admin/benchmark-runs`：新增可选 `runPurpose`（`REGRESSION`/`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`）；不传 → 全部（008 兼容）；非法 → `422 INVALID_RUN_FILTER`；响应结构不变，但 RSI 运行的项返回真实 `runPurpose`、`candidateVersion`、`rsiExperimentId`、`rsiRoundNo`。
- `POST /api/v1/admin/benchmark-runs`：完全不变（RSI 参数/非 REGRESSION 仍 `422 AGENT_SUITE_INCOMPATIBLE`；清单 `schemaVersion:1`）。
- `POST /api/v1/admin/benchmark-runs/{id}/rerun`：源运行 `runPurpose != REGRESSION` → `422 AGENT_SUITE_INCOMPATIBLE`（`detail` 提示 RSI 复跑走 `POST /internal/v1/rsi/runs`）；其余不变。
- `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`：管理员可读取 RSI 运行的任意用途证据（含 `RSI_VAL`/`RSI_TEST`）；响应格式不变（S3 原文/内联 JSON + `X-Paper-Agent-Evidence-Sha256`）。

## 9. 统一错误码表（管理员 RSI 接口）

| HTTP | code | 触发 |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | 无管理员身份头/非管理员且非有效 rsitok |
| 403 | `FORBIDDEN` | 非 ADMIN 角色；或携带有效 `rsitok`（含伪造管理员头） |
| 404 | `RSI_EXPERIMENT_NOT_FOUND` | 实验不存在/软删除（详情、取消、令牌、runs 列表） |
| 409 | `IDEMPOTENCY_CONFLICT` | 同幂等键不同创建参数 |
| 409 | `RESOURCE_CONFLICT` | 并发创建重查后仍冲突（极少数） |
| 422 | `INVALID_REQUEST_BODY` / `INVALID_REQUEST` | 非法 JSON / 查询参数类型错 |
| 422 | `INVALID_RSI_EXPERIMENT` | 创建/令牌请求字段类型或范围非法 |
| 422 | `INVALID_TARGET_SCOPE` | `targetScope` 非法 |
| 422 | `INVALID_BENCHMARK_RUN` | `generationParameters` 与模型快照不一致 |
| 422 | `AGENT_SUITE_INCOMPATIBLE` | 基线发布/Agent/三集用途/发布/兼容/语料/能力/空集/守卫用例不属于验证集 |
| 422 | `RSI_SUITE_OVERLAP` | suiteId 相同或 `caseKey` 同集/跨集重复 |
| 422 | `RSI_BUDGET_INSUFFICIENT` | 用例执行预算或 `evaluationRuns` 低于硬下限 |
| 422 | `MODEL_DEPLOYMENT_UNAVAILABLE` | 目标模型不可用 |
| 422 | `INVALID_LIMIT` / `INVALID_RSI_FILTER` / `INVALID_RSI_CURSOR` / `INVALID_IDEMPOTENCY_KEY` / `IDEMPOTENCY_KEY_MISMATCH` | 分页/过滤/幂等键非法 |
| 503 | `RSI_TOKEN_AUTH_DISABLED` | `paper-agent.rsi.token-secret` 未配置（仅 `POST /tokens`；`/api/v1/admin/**` 其它接口不返回该码） |
