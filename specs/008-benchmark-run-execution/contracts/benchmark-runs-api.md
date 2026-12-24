# Contract · 管理员评测运行接口 `/api/v1/admin/benchmark-runs`

**鉴权**：全部继承 `AdminAuthorizationInterceptor`（`X-Paper-Agent-User` + `X-Paper-Agent-Role: ADMIN`，`paper-agent.security.dev-header-auth-enabled=true` 时），未认证 `401 UNAUTHENTICATED`，非 ADMIN `403 FORBIDDEN`。Worker Bearer Token 调本前缀一律拒绝；错误统一 `application/problem+json`（`status/code/title/detail/requestId`，可选 `missingDependencies`）。
**字段权威**：所有对象字段约束见 [data-model.md](../data-model.md)；冻结清单 schema 见 [frozen-manifest.schema.json](./frozen-manifest.schema.json)；证据读取见 [s3-evidence-layout.md](./s3-evidence-layout.md)。

## 1. 路由总表

| 方法 | 路径 | 成功状态 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/benchmark-runs` | `200` | 筛选 + keyset 游标分页，不 SELECT `frozen_manifest_json` |
| POST | `/api/v1/admin/benchmark-runs` | `202` 新建 / `200` 幂等命中 | 准入校验、冻结清单、同事务预插 `NOT_RUN` |
| GET | `/api/v1/admin/benchmark-runs/{id}` | `200` | 详情；`?includeResults=false` 轻量汇总 |
| POST | `/api/v1/admin/benchmark-runs/{id}/cancel` | `200` | 幂等取消，返回当前运行摘要 |
| POST | `/api/v1/admin/benchmark-runs/{id}/rerun` | `202` | 复制冻结清单生成新运行 |
| PUT | `/api/v1/admin/benchmark-runs/{id}/results/{resultId}/review` | `200` | 最小人工复核 |
| GET | `/api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` | `200` | 证据原文/内联摘要 |

## 2. `GET /benchmark-runs`

查询参数：`agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`status`、`limit`（默认 50，`1..200`）、`cursor`。

- `status` 必须属于 7 态（`QUEUED`/`RUNNING`/`REVIEW_REQUIRED`/`COMPLETED`/`CANCELLING`/`CANCELLED`/`FAILED`），否则 `422 INVALID_RUN_FILTER`。
- `limit` 越界 `422 INVALID_LIMIT`；非法 `cursor` `422 INVALID_RUN_CURSOR`。`cursor` 为 Base64URL 编码 JSON `{"createdAt":"2026-12-24T02:10:00.123456Z","id":"RUN-..."}`（解码后按 ISO-8601 UTC 解析）；SQL 条件 `(created_at < ?) OR (created_at = ? AND id < ?)` 配合 `ORDER BY created_at DESC, id DESC`。
- 列表用**一次** `SELECT r.<主表列>, COUNT(...)` 批量聚合当前页所有运行的五态计数（`LEFT JOIN benchmark_results res ON res.run_id = r.id AND res.deleted_at IS NULL GROUP BY r.id, res.verdict` 或先分页再单次 `GROUP BY run_id, verdict IN (...)`，**禁止 N+1**），Java 侧补齐五键并派生指标。
- 返回 `{"items": [RunView（不含 caseResults/frozenManifest）], "nextCursor": string|null}`。公共运行对象字段（list/detail 共用组装器）见 `data-model.md` `RunView.*`；模型展示字段取快照 `displayName`/`modelId`/`revisionLabel`/`revisionStatus`/`modelFingerprint`，`revisionStatus == 'UNPINNED'` 时 `unpinnedWarning=true` 且 `unpinnedWarningMessage="该模型未固定部署修订，评测结果可能无法完全复现（指纹仅代表配置快照）"`，否则两字段为 `false`/`null`。

**派生指标公式（全项目唯一口径，实现见 `verification-assets/java-preview/org/paperagent/platform/service/BenchmarkRunMetrics.java`）**：
`totalCount = n1+..+n5`、`executedCount = totalCount - NOT_RUN`、`decidableCount = PASSED + FAILED`、`passRate = decidableCount == 0 ? null : round4(PASSED / decidableCount)`、`coverageRate = totalCount == 0 ? null : round4(decidableCount / totalCount)`；比例使用 `BigDecimal.divide(..., 4, RoundingMode.HALF_UP).doubleValue()` 保留 4 位小数，计数统一 `long`（`spec.md:96` 明确 **`coverageRate = decidableCount / totalCount`，不是 `executedCount / totalCount`**；全 `INFRA_ERROR` 或全 `NOT_RUN` 时 `coverageRate=0.0` 而 `passRate=null`，前端按 `(x*100).toFixed(1)+'%'` 展示且 `null` 显示 `—`）。

## 3. `POST /benchmark-runs`

请求 DTO record **必须显式包含全部 11 个字段**（防止 Jackson 默认丢弃未知字段导致非空 `candidateVersion`/`rsiExperimentId`/`agentKey` 未触发 `422`）：`agentReleaseId`、`modelDeploymentId`、`benchmarkSuiteId`、`corpusRevisionId`、`runtimeProfile`、`evaluatorVersionId`、`changeDimension`、`idempotencyKey`、`candidateVersion`、`rsiExperimentId`、`agentKey`（约束见 `data-model.md` `CreateRunRequest.*`）。`Idempotency-Key` 请求头与 body 同传须完全相等，否则 `422 IDEMPOTENCY_KEY_MISMATCH`。

### 3.1 校验与错误码对照表（按此顺序执行，任一失败不插任何行）

| 顺序 | 校验 | HTTP | `code` | `detail` 要点 |
| --- | --- | --- | --- | --- |
| 1 | `idempotencyKey` 长度 1–128；body/头一致性 | `422` | `INVALID_IDEMPOTENCY_KEY` / `IDEMPOTENCY_KEY_MISMATCH` | 幂等键非法或不一致 |
| 2 | 按 `(created_by=actor, idempotency_key, deleted_at IS NULL)` 查已有运行，比对 `request_digest` | `200` 原运行 / `409 IDEMPOTENCY_CONFLICT` | `IDEMPOTENCY_CONFLICT` | 同摘要复用原 `runId` 不新建；异摘要冲突 |
| 3 | `agentReleaseId` 存在于 `agent_releases(deleted_at IS NULL)`；其 `agent_key` 对应 `agents` 存在、`enabled=1`、`deleted_at IS NULL`；非空 `agentKey` 与发布一致 | `422` | `AGENT_SUITE_INCOMPATIBLE` | Agent 已停用/发布不存在/agentKey 不一致 |
| 4 | `benchmarkSuiteId` 存在、`version_no > 0`、`published_at IS NOT NULL`、`deleted_at IS NULL`（`BenchmarkSuiteRepository.map` 派生 `status=PUBLISHED`）；`purpose == 'REGRESSION'`；`candidateVersion`/`rsiExperimentId` 均为空；`compatible_agents` 为空不限制，非空须包含发布推导的 `agentKey`；Agent `capabilities`/`contractVersion` 兼容 | `422` | `AGENT_SUITE_INCOMPATIBLE` | 说明草稿/未发布、非 REGRESSION 用途、夹带 RSI 字段或能力不兼容 |
| 5 | `corpusRev` 取评测集 `corpus_rev`；非空 `corpusRevisionId` 须与之相等；正则 `^[A-Za-z0-9._-]{1,128}$`；`<paper-agent.corpus.store-dir>/<corpusRev>/wiki` 目录存在、非空且含 `index.md` | `422` | `CORPUS_SOURCE_MISMATCH`（不一致）/ `AGENT_SUITE_INCOMPATIBLE`（快照缺失或非法） | 写明语料快照缺失/非法，**不创建运行行** |
| 6 | `modelDeploymentId` 存在、`enabled=true`、`modelMode='LOCAL_ENDPOINT'`，`endpointPolicy.baseUrl` 过 007 `ModelEndpointValidator.requireUsableForCloudRun`（SSRF 白名单） | `422` | `MODEL_DEPLOYMENT_UNAVAILABLE` | 模型快照不可用/非 LOCAL_ENDPOINT/端点不在白名单 |
| 7 | `runtimeProfile` 用 `RuntimeProfileSupport.normalize`；`runtimeProfileDigest` 用 `runtimeProfileDigest`；`evaluatorVersionId` 默认 `rules-v1` 且属于 `SUPPORTED_EVALUATOR_VERSIONS` | `422` | `INVALID_RUNTIME_PROFILE` / `INVALID_EVALUATOR_VERSION` | profile 越界或评分器版本不支持 |
| 8 | 缺少必填 `agentReleaseId`/`modelDeploymentId`/`benchmarkSuiteId` | `422` | `INVALID_BENCHMARK_RUN` | 必填字段说明 |

`MethodArgumentTypeMismatchException` 与 `HttpMessageNotReadableException` 在 `GlobalExceptionHandler` 统一映射 `422 INVALID_REQUEST_BODY`（**不得**落兜底 `500`；先检查 005 是否已加，避免重复 `@ExceptionHandler` Bean 冲突）。

### 3.2 冻结清单与原子插入

> **纯逻辑预验资产**：[verification-assets/java-preview/org/paperagent/platform/service/](../verification-assets/java-preview/org/paperagent/platform/service/) 已提供 `BenchmarkRunRequestSupport`（幂等键规范化 + 7 字段 canonical `request_digest`）、`RequestValidationException`（Wave 2b 转 `ApiException`）与 `FrozenManifestBuilder`（严格按 `frozen-manifest.schema.json` 输出 18 个顶层键、JsonNode 转纯 Java 对象防二次编码、endpointPolicy 递归脱敏），30/30 单测已通过；`suite`/`cases`/`agent`/`model` 因 schema 设 `additionalProperties:false` 不得添加额外兼容键。

- `request_digest`：规范化参数 Map（**不含 `idempotencyKey` 本身**）`{ agentReleaseId, modelDeploymentId, benchmarkSuiteId, corpusRevisionId: 实际语料修订, runtimeProfile: normalize 后对象, evaluatorVersionId, changeDimension: trim 后 }` 经 `CanonicalJson.canonicalize` → `CanonicalJson.sha256`。
- 冻结清单按 [frozen-manifest.schema.json](./frozen-manifest.schema.json) 构造；`endpointPolicy` 脱敏剔除键名（忽略大小写）含 `apikey`/`api_key`/`secret`/`token`/`password` 的字段；`suite.benchmarkCaseIds` 与 `suite.cases` 按 `benchmark_suites.case_ids` 顺序，每条 `expectation`/`sourceRefs` 保持原生 JSON 值不二次编码。
- **同事务**插入 `benchmark_runs`（`id="RUN-" + UUID去横线前12位`，`status='QUEUED'`、`epoch=1`、`attempt=0`、`lease_owner=NULL`、`lease_expires_at=NULL`）并按 `case_ids` 顺序预插 `benchmark_results`（`id="res-" + UUID去横线前24位`、`verdict='NOT_RUN'`、`auto_verdict='NOT_RUN'`、`score=NULL`、`evidence_json='[]'`）。
- 并发插入捕获 `DuplicateKeyException` 后按 `(created_by, idempotency_key)` 重查：digest 一致返回 `200` 原运行，否则 `409 IDEMPOTENCY_CONFLICT`。未传 `idempotencyKey` 时 `idempotency_key=NULL` 直接新建 `202`。
- 响应体：`RunView`（新建 `202`，幂等命中 `200`；含 `id`/`runId`、`comparisonScopeKey`、`comparisonScope`、`status`、`frozenManifest`）。

## 4. `GET /benchmark-runs/{id}`

- `?includeResults` 默认 `true`：返回完整 `caseResults` 且 `resultsIncluded: true`，并额外包含 `frozenManifest`、`runtimeProfile`、`comparisonScope`、`rerunOfRunId`、`epoch`、`unpinnedWarning`、`unpinnedWarningMessage`。
- `?includeResults=false`：返回 `caseResults: []`、`resultsIncluded: false`，不查 `evidence_json`，供 3s 轻量轮询。
- `caseResults` 每项含 `resultId`（及 `id` 别名）、`benchmarkCaseId`（及 `caseId` 别名）、`caseKey`、`title`、`caseType`、`verdict`、`autoVerdict`、`score`、`durationMs`、`reason`、`evidence`（默认 `[]`）、`reviewNote`、`reviewedBy`、`reviewedAt`，**按 `suite.benchmarkCaseIds` 顺序排序**。
- 未知 id 或 `deleted_at IS NOT NULL` → `404 BENCHMARK_RUN_NOT_FOUND`。查询列表/详情前触发轻量 `CANCELLING` 兜底检查（见 `internal-executor-api.md` §5）。

## 5. `POST /benchmark-runs/{id}/cancel`

可选 body `{ reason }`。锁运行行 `FOR UPDATE` 后按状态裁决：

| 当前状态 | 动作 | 响应 |
| --- | --- | --- |
| `QUEUED` | 置 `CANCELLED`，写 `finished_at=now`，清 `lease_owner`/`lease_expires_at`，结果全保持 `NOT_RUN` | `200` 运行摘要 |
| `RUNNING` | 置 `CANCELLING`，写 `updated_at=now`（兜底计时基准），其余不动 | `200` 运行摘要 |
| `CANCELLING` | 幂等，**不改 `updated_at`**、不改结果 | `200` 当前状态 |
| `COMPLETED`/`CANCELLED`/`FAILED`/`REVIEW_REQUIRED` | 幂等，不改状态与结果 | `200` 当前状态 |

未知 id → `404 BENCHMARK_RUN_NOT_FOUND`。

## 6. `POST /benchmark-runs/{id}/rerun`

可选 body `{ idempotencyKey }`；未知 id → `404 BENCHMARK_RUN_NOT_FOUND`。

**依赖预检**（缺任一即拒绝且不创建 `QUEUED` 行）：① 冻结 `corpusRev` 快照目录存在且含 `index.md`；② 冻结 `modelDeploymentId` 仍存在、`enabled=true`、`modelMode='LOCAL_ENDPOINT'` 且端点过 SSRF 白名单；③ 冻结 `agentReleaseId` 发布记录仍存在；④ `agent.evalImageDigest` 非空。缺失返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE`，problem+json 顶层含 `missingDependencies: [{type, id, reason}]`（通过 `ApiException` 的 `extensions` 输出）；`type` 取 `CORPUS_SNAPSHOT`/`MODEL_DEPLOYMENT`/`AGENT_RELEASE`/`EVAL_IMAGE`。

通过后同事务插入新 `benchmark_runs`：`id` 为新 `RUN-...`、`rerun_of_run_id=原 id`、`status='QUEUED'`、`epoch=1`、`attempt=0`、`frozen_manifest_json` **复制原值并仅把顶层 `runId` 改为新 runId**（其余清单字段完全原样复制，含 `createdAt`/`createdBy` 保持原冻结内容）、全新预插 `NOT_RUN` 结果行。若传 `idempotencyKey` 走与创建相同的幂等逻辑（复用返回 `200`，冲突 `409 IDEMPOTENCY_CONFLICT`）。成功返回 `202` 新 `RunView`。

## 7. `PUT /benchmark-runs/{id}/results/{resultId}/review`

body `{ verdict, reason }`：`verdict` 仅 `PASSED`/`FAILED`（否则 `422 INVALID_REVIEW_VERDICT`）；`reason` trim 后非空且 ≤1000（否则 `422 REVIEW_REASON_REQUIRED` / `INVALID_REVIEW_REASON`）。

1. 事务内 `SELECT ... FROM benchmark_runs WHERE id=? AND deleted_at IS NULL FOR UPDATE`；不存在或 `resultId` 不属于该 `runId` → `404 RESULT_NOT_FOUND`（不泄露其他运行结果存在性）。
2. `run.status` 不在 `('RUNNING','REVIEW_REQUIRED')` → `409 INVALID_REVIEW_STATE`。
3. 结果行 `verdict != 'PENDING_REVIEW'` 或 `reviewed_at IS NOT NULL` → `409 INVALID_REVIEW_STATE`。
4. 条件更新（影响行数必须 `== 1`，否则 `409 INVALID_REVIEW_STATE`，并发两人复核恰一成功）：
   `UPDATE benchmark_results SET verdict=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP(6), review_note=?, updated_at=CURRENT_TIMESTAMP(6) WHERE id=? AND run_id=? AND verdict='PENDING_REVIEW' AND reviewed_at IS NULL AND deleted_at IS NULL`
   **不动 `auto_verdict`、`reason`、`score`**。
5. 若 `run.status == 'REVIEW_REQUIRED'` 且剩余 `PENDING_REVIEW == 0` → 同事务置 `COMPLETED` 并写 `finished_at`；若 `RUNNING` 下提前复核，运行保持 `RUNNING`。

响应固定结构：`200 {"result": <CaseResult>, "run": {"id","runId","status","totalCount","executedCount","decidableCount","passRate","coverageRate","outcomeCounts"}}`。

## 8. `GET /benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`

- run 不存在、result 不属于 run、`evidenceId` 不在该结果 `evidence_json` 数组中 → `404 NOT_FOUND`。Worker Bearer Token 调此管理接口 → `401`/`403`。
- 有 `objectKey`：校验 `objectKey` 以 `"evidence/runs/" + runId + "/"` 开头（否则 `404`）；经 `ObjectProvider<S3ObjectStore>` 取 S3 组件读字节（H2 下无 bean 返回 `404`），校验大小/SHA-256，返回 `200` 字节流，`Content-Type` 用 evidence `contentType`（缺省 `application/octet-stream`），`Content-Disposition` 文本/JSON/Markdown 用 `inline; filename="..."`，其余用 `attachment; filename="..."`（文件名白名单清洗防存储型 XSS），并带 `X-Paper-Agent-Evidence-Sha256: <64hex>`；S3 不可用或对象不存在 → `404 NOT_FOUND`（不抛 `500`）。
- 无 `objectKey`（内联）：返回 `200 application/json` 该 `EvidenceItem` 对象并带 `X-Paper-Agent-Evidence-Sha256`（若有）。

## 9. `GlobalExceptionHandler` 与 `ApiException` 改法

- `ApiException` 增第 4 参 `Map<String,Object> extensions`（保留原 3 参构造器兼容所有既有调用），增 `extensions()` getter。
- `GlobalExceptionHandler` 对 `ApiException` 返回 `ResponseEntity<ObjectNode>`（或 `Map<String,Object>`），顶层保持 `status`/`code`/`title`/`detail`/`requestId` 不变并把 `extensions` 合并进顶层；`title` 用中文短标题，`detail` 可读原因；**不输出 SQL 异常原文或 Java 堆栈**。
- 005 已在 `GlobalExceptionHandler` 添加 `HttpMessageNotReadableException` → `422 INVALID_REQUEST_BODY` 与 `MethodArgumentTypeMismatchException`/`MissingServletRequestParameterException` → `422 INVALID_REQUEST`，以及 `DuplicateKeyException` → `409 RESOURCE_CONFLICT`。008 **不重复添加同类型 `@ExceptionHandler`**（避免重复映射冲突），只需扩展 `ApiException` 的 `extensions` 合并；若 005 尚未落盘则先核对再补。

## 10. 错误码速查（新增部分，原有码不变）

| HTTP | `code` | 场景 |
| --- | --- | --- |
| `422` | `INVALID_RUN_FILTER`、`INVALID_LIMIT`、`INVALID_RUN_CURSOR`、`INVALID_REQUEST_BODY` | 筛选/分页/请求体非法 |
| `422` | `AGENT_SUITE_INCOMPATIBLE`、`CORPUS_SOURCE_MISMATCH`、`MODEL_DEPLOYMENT_UNAVAILABLE`、`INVALID_RUNTIME_PROFILE`、`INVALID_EVALUATOR_VERSION`、`INVALID_BENCHMARK_RUN` | 准入拒收 |
| `422` | `INVALID_IDEMPOTENCY_KEY`、`IDEMPOTENCY_KEY_MISMATCH`、`INVALID_REVIEW_VERDICT`、`REVIEW_REASON_REQUIRED`、`INVALID_REVIEW_REASON` | 字段校验 |
| `409` | `IDEMPOTENCY_CONFLICT`、`REPLAY_DEPENDENCY_UNAVAILABLE`、`INVALID_REVIEW_STATE` | 冲突与状态守卫 |
| `404` | `BENCHMARK_RUN_NOT_FOUND`、`RESULT_NOT_FOUND`、`NOT_FOUND` | 资源不存在 |
| `503` | `WORKER_API_DISABLED` | 内部接口未配置 Worker Token（仅 `/internal/**`） |
