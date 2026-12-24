# Contract · Worker 内部执行器接口 `/internal/v1/executor`

**鉴权**：`WorkerAuthorizationInterceptor` 只挂 `/internal/v1/executor/**`（`WebConfig` 现有 `adminInterceptor` 保持 `/api/v1/admin/**` 不变，路径不相交）。从 `paper-agent.worker.token`（env `PAPER_AGENT_WORKER_TOKEN`）注入：token 空 → `503 WORKER_API_DISABLED`；`Authorization` 不等于 `"Bearer " + token`（`MessageDigest.isEqual` 常量时间比对）→ `401 UNAUTHENTICATED`；**绝不**接受 `X-Paper-Agent-User` 身份头。Worker Token 调 `/api/v1/admin/**` 同样 `401`/`403`。所有响应与错误均为 `application/problem+json`。
**事务规则**：所有涉及运行状态/`epoch`/`lease` 变更的服务方法 `@Transactional`，事务内先 `SELECT ... FROM benchmark_runs WHERE id = ? AND deleted_at IS NULL FOR UPDATE` 锁定运行行，再校验与更新（MySQL 8.4 与 H2 `MODE=MySQL` 均支持）。
**字段权威**：见 [data-model.md](../data-model.md) §4.8。

## 1. `POST /internal/v1/executor/runs/claim`

请求 `{ workerId: string(1..128 必填), maxRuns?: int(默认 2, 1..20), leaseSeconds?: int(默认 60, 10..300) }`；非法参数 → `422 INVALID_CLAIM_REQUEST`。

配置 `paper-agent.worker.max-attempts`（env `PAPER_AGENT_WORKER_MAX_ATTEMPTS`）默认 `3` =「首次 1 次 + 失联重试最多 2 次」。

### 1.1 事务内先处理超限失联运行（不返回给 Worker）

选取并锁定 `status='RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < :now AND attempt >= :maxAttempts` 的运行（扫描到或限量的这类行 `FOR UPDATE`）：
1. 把该运行剩余 `verdict='NOT_RUN' AND reviewed_at IS NULL AND deleted_at IS NULL` 的 `benchmark_results` 条件更新为 `verdict='INFRA_ERROR', auto_verdict='INFRA_ERROR', reason='WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS: 租约过期且已达到最大尝试次数 ' + maxAttempts, updated_at=now`（已人工复核的行绝不覆盖）。
2. 运行置 `lease_owner=NULL, lease_expires_at=NULL, finished_at=now, updated_at=now`；按剩余 `PENDING_REVIEW` 计数决定 `REVIEW_REQUIRED`（>0）或 `COMPLETED`（=0）。
3. 这些运行**不**包含在 `claim` 返回的 `items` 中。

### 1.2 再领取可领运行

候选条件：`deleted_at IS NULL AND (status='QUEUED' OR (status='RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < :now AND attempt < :maxAttempts))`，按 `created_at ASC, id ASC` 排序，最多取 `maxRuns` 条（`FOR UPDATE` 锁定后逐条更新）。`CANCELLING` 永不发给新 Worker。

- 从 `QUEUED` 首次领取：`epoch` 保持 `1`（默认）；从 `RUNNING` 过期重领：`epoch = epoch + 1`。每次领取 `attempt = attempt + 1`。
- 领取字段更新：`status='RUNNING'`、`started_at = COALESCE(started_at, :now)`、`epoch=...`、`attempt=attempt+1`、`lease_owner=:workerId`、`lease_expires_at=:now + leaseSeconds`、`finished_at=NULL`、`updated_at=:now`。
- `pendingCaseIds`：`benchmark_results` 中 `verdict='NOT_RUN' AND deleted_at IS NULL` 的 `case_id`，按 `frozen_manifest_json.suite.benchmarkCaseIds` 顺序排列（不在列表里的追加末尾按 id 排）。**即使 `pendingCaseIds` 为空也允许领取返回**（前次 Worker 写完最后一条结果但崩在 `complete` 前时，重领后可立即调 `complete` 自愈收尾）。

**`epoch`/`attempt` 数值序列（契约固定，测试固定断言）**：

| 事件 | `epoch` | `attempt` | 说明 |
| --- | --- | --- | --- |
| 创建 `QUEUED` | `1` | `0` | 默认值 |
| 首次 claim | `1` | `1` | Worker-1（UC-05） |
| 第一次失联重领 | `2` | `2` | Worker-2（UC-05） |
| 第二次失联重领 | `3` | `3` | 最后一次允许重试 |
| `(3,3)` 租约再过期 | 不再重领 | `3 >= maxAttempts(3)` | 走 §1.1 超限收尾，剩余 `NOT_RUN` 转 `INFRA_ERROR` |

响应 `200 {"items": [ { runId, epoch, attempt, leaseExpiresAt, frozenManifest, pendingCaseIds } ]}`；无候选返回 `{"items": []}`。`frozenManifest` 为完整解析对象（结构见 `frozen-manifest.schema.json`）。

## 2. `POST /internal/v1/executor/runs/{runId}/heartbeat`

请求 `{ workerId, epoch, leaseSeconds? }`。锁运行行：

| 条件 | 响应 | 副作用 |
| --- | --- | --- |
| 运行不存在 | `404 BENCHMARK_RUN_NOT_FOUND` | 无 |
| `epoch != run.epoch` | `409 STALE_EXECUTION_EPOCH` | 无 |
| `epoch == run.epoch` 但 `workerId != lease_owner`（含 `lease_owner == null`） | `403 FORBIDDEN` | 无（UC-07⑥） |
| `run.status` 为终态（`COMPLETED`/`CANCELLED`/`FAILED`） | `200 {runId, epoch, status, leaseExpiresAt: null}` | 告知 Worker 停止（不刷新租约） |
| `run.status == 'RUNNING'` 且 `lease_expires_at < now` | `409 STALE_EXECUTION_EPOCH` | 防过期租约复活脑裂 |
| `run.status == 'RUNNING'` 且租约有效 | `200 {runId, epoch, status:"RUNNING", leaseExpiresAt}` | `lease_expires_at = now + leaseSeconds`、`updated_at = now` |
| `run.status == 'CANCELLING'` | `200 {runId, epoch, status:"CANCELLING", leaseExpiresAt}` | **不刷新 `updated_at`、不延长 `lease_expires_at`**，保住进入 `CANCELLING` 的时间供平台兜底判断 |

## 3. `POST /internal/v1/executor/runs/{runId}/results`

请求 `{ workerId, epoch, results: [...] }`（1..100 条，越界 `422` 整批回滚）。每条 `WorkerCaseResult` 字段见 `data-model.md` §4.8：
- `verdict` 仅 `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`；传 `NOT_RUN` 或未知值 → `422` 整批一行不改。
- `score` 为 `null` 或 `0.0..1.0`（越界 `422`）；`durationMs` 为 `null` 或非负整数；`reason` 非空，>8000 字截断至 ≤8000 并写契约。
- `evidence` 默认 `[]`；元素 `evidenceId`（非空 ≤64）、`type`（6 枚举）、`summary`（≤1000 字，超长截断）、可选 `locator`、`objectKey`/`sha256`/`sizeBytes`/`contentType`。`objectKey` 非空时必须以 `"evidence/runs/" + runId + "/"` 开头，否则 `422` 整批拒绝。

锁运行行守卫：
- 不存在 → `404`；`epoch != run.epoch` 或 `run.status` 为终态 → **`409 STALE_EXECUTION_EPOCH` 一行不改**；`epoch == run.epoch` 但 `workerId != lease_owner` → `403` 一行不改。
- 只在 `RUNNING` 或 `CANCELLING` 下接收（`CANCELLING` 下保留已实际跑完的结果）。

**行级条件更新**（`WHERE id=? AND run_id=? AND case_id=? AND deleted_at IS NULL`）：
1. `reviewed_at IS NOT NULL`（已人工复核锁定）→ `skipped++`，绝不覆盖。
2. 当前 `verdict != 'NOT_RUN'`（同 verdict 幂等重复或异 verdict 乱序）→ `skipped++`，**只从 `NOT_RUN` 单向写入一次自动结果**，防乱序覆盖。
3. 当前 `verdict == 'NOT_RUN'` 且未复核 → 更新 `verdict`、`auto_verdict`（仅当当前 `auto_verdict='NOT_RUN'` 时设为本次 `verdict`，否则保留原值）、`score`、`duration_ms`、`reason`、`evidence_json`（JSON 字符串，默认 `'[]'`）、`updated_at=now` → `accepted++`。

响应 `200 { accepted, skipped, runStatus }`。

## 4. `POST /internal/v1/executor/runs/{runId}/complete`

请求 `{ workerId, epoch, outcome: "FINISHED"|"CANCELLED"|"FAILED", reason? }`；非法 `outcome` → `422`。锁运行行：不存在 `404`；`epoch != run.epoch` 或运行已终态 → `409 STALE_EXECUTION_EPOCH` 不改库（同 `epoch` 迟到 `CANCELLED` 且平台兜底已置 `CANCELLED` 的幂等分支见下）；`epoch == run.epoch` 但 `workerId != lease_owner` → `403`。

| `outcome` | 结果行处理 | 运行裁决 |
| --- | --- | --- |
| `FINISHED` | 剩余 `verdict='NOT_RUN' AND reviewed_at IS NULL AND deleted_at IS NULL` 批量置 `verdict='INFRA_ERROR', auto_verdict='INFRA_ERROR', reason='EXECUTION_TERMINATED_BEFORE_RUN', updated_at=now` | 按剩余 `PENDING_REVIEW` 数置 `REVIEW_REQUIRED`（>0）或 `COMPLETED`（=0）；写 `finished_at`、`lease_owner=NULL`、`lease_expires_at=NULL`、`updated_at=now` |
| `CANCELLED` | 未跑保持 `NOT_RUN` 不动；已提交结果保留 | 置 `CANCELLED`、写 `finished_at`、清租约与 `updated_at`；若已因兜底为 `CANCELLED` 且同 `epoch` 则幂等 `200` |
| `FAILED` | 结果行不动 | 置 `FAILED`、写 `finished_at`、清租约与 `updated_at` |

响应 `200 { runId, status, outcomeCounts, finishedAt }`。

## 5. 取消与平台兜底

- `cancel`（管理接口，`benchmark-runs-api.md` §5）：`QUEUED → CANCELLED`；`RUNNING → CANCELLING` 并设 `updated_at=now`；`CANCELLING` 重复取消幂等 `200` 不改 `updated_at`；终态幂等 `200` 返回当前状态。
- 兜底条件：`(status='CANCELLING' AND updated_at < now - cancelFallbackSeconds)`（默认 `30s`，可配 `paper-agent.run.cancel-fallback-seconds` / env `PAPER_AGENT_RUN_CANCEL_FALLBACK_SECONDS`）**或** `(status='CANCELLING' AND lease_owner IS NULL)`。命中则条件更新运行为 `CANCELLED`、写 `finished_at`、清租约（结果行不动，`NOT_RUN` 保持 `NOT_RUN`）。
- 触发方式：查询列表/详情前做轻量惰性触发 + `@Scheduled`（`RunCoordinationConfiguration` 标 `@EnableScheduling`，`@Scheduled(fixedDelayString="${paper-agent.run.cancel-fallback-scan-ms:5000}")`）。默认每 5s；确认 `@Scheduled` 不影响既有 `SchemaContractTest`/`PlatformApiTest` 上下文启动。

## 6. 应用配置映射（`application.yml` 新增）

005 已在 `application.yml` 落盘 `paper-agent.worker.token`、`paper-agent.corpus.store-dir`、`platform.storage.s3.*`、`spring.data.redis.*` 与 `management.health.redis.enabled: false`。008 **只追加**下列键，不覆盖既有键：

```yaml
paper-agent:
  worker:
    max-attempts: "${PAPER_AGENT_WORKER_MAX_ATTEMPTS:3}"
    lease-seconds: "${WORKER_LEASE_SECONDS:60}"
  run:
    cancel-fallback-seconds: "${PAPER_AGENT_RUN_CANCEL_FALLBACK_SECONDS:30}"
    cancel-fallback-scan-ms: "${PAPER_AGENT_RUN_CANCEL_FALLBACK_SCAN_MS:5000}"
  model:
    allowed-hosts: "${PAPER_AGENT_MODEL_ALLOWED_HOSTS:}"
```

## 7. Worker 侧客户端行为约定（已预写预验）

纯 Java 21 `HttpClient` + Jackson 3 客户端与租约登记簿已预写预验于 [verification-assets/java-preview/org/paperagent/worker](../verification-assets/java-preview/org/paperagent/worker)：`WorkerApiClient`、`WorkerApiException`、`StaleExecutionEpochException`、`ActiveRunLease`（含 `ActiveRunLeaseTest` 3 与 `WorkerApiClientTest` 7）。Wave 2b 拷入 `benchmark-worker` 的 `org.paperagent.worker` 包即可使用。

- **身份隔离由构造期锁死**：`WorkerApiClient` 构造器拒绝 `platformBaseUrl` 含 `/api/v1/admin` 或空 `workerToken`（抛 `IllegalArgumentException`）；所有请求固定发往 `/internal/v1/executor/**` 并带 `Authorization: Bearer <workerToken>`；`runId` 做 RFC 3986 path segment percent-encoding（空格、`/`、`@` 转 `%XX`）；异常 message 绝不包含 token。
- **409 与 403/503 严格区分**：
  - 任何 HTTP `409`（含 `STALE_EXECUTION_EPOCH` 与终态冲突）在 `heartbeat`/`submitResults`/`complete` 路径抛 `StaleExecutionEpochException extends WorkerApiException`（`status()==409`、`code()` 取 problem+json `code`，缺省 `HTTP_409`）。Worker 捕获后立刻 `lease.markLeaseLost()`、取消在跑沙箱、停止回写与 complete。
  - `401`/`403`/`404`/`422`/`503` 等抛普通 `WorkerApiException(status, code, message)`（`code` 取 problem+json `code`，缺省 `HTTP_<status>`；`message` 取 `detail`→`title`→状态描述）。
  - `IOException`/`HttpTimeoutException` 统一封装为 `WorkerApiException(0, "PLATFORM_UNREACHABLE", "平台不可达或超时", cause)`；`InterruptedException` 恢复中断标志并抛 `WorkerApiException(0, "INTERRUPTED", ...)`，绝不裸抛让调度循环退出。
- **`CANCELLING` 处理**：`heartbeat` 返回 `status="CANCELLING"` 时 Worker 调 `lease.markCancelling()`，停止派发新用例并 `SandboxRunner.cancel(executionId)`；已实际跑完的结果仍可经 `submitResults` 回写，`runStatus` 为 `CANCELLING` 时不派新题。
- **`complete` 的 `reason` 省略规则**：`reason == null` 时请求体不包含 `reason` 键；非 null 时原样放入。响应 `outcomeCounts` 若缺失按 `Map.of()` 兼容处理。
- **`ActiveRunLease` 防自杀约定**：`executionId = ActiveRunLease.newExecutionId()`（`ex-` + 32 位 hex，不含 `@`）；在提交 `SandboxRunner.execute` **之前**先 `registerExecution(executionId)`，`finally` 中 `unregisterExecution`；`OrphanJanitor` 仅按 `activeExecutionIdsSnapshot()` 保护集排除在跑沙箱；`isLeaseLost()` 在过期 +2s 宽限后自动置 `leaseLost=true`；`canStartNewCase()` 同时校验 `!isLeaseLost() && !cancelling && now < leaseExpiresAtEpochMs`。
