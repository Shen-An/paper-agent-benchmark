# Contract · Worker `claimPurposes`、RSI Worker 配置与 Compose relay 隔离

**Feature**: R04（`specs/009-rsi-splits-evidence-isolation`）
**Canonical 约束**: [data-model.md](../data-model.md) §6、§9.13；[research.md](../research.md) D6、D7、D8
**相关实现（落盘目标）**: `domain/RunSummary.java`、`service/BenchmarkRunService.java`、`repository/BenchmarkRunRepository.java`；`benchmark-worker` 的 `WorkerConfig`/`WorkerApiClient`/`PlatformGateway`/`WorkerScheduler`/`WorkerRunExecutor`；`deploy/compose/docker-compose.eval.yml`、`docker-compose.yml`、`docker-compose.local.yml`、`.env.example`

## 1. `POST /internal/v1/executor/runs/claim` 变更

- 认证不变：`Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`，token 空 → `503 WORKER_API_DISABLED`，不匹配 → `401 UNAUTHENTICATED`（`WorkerAuthorizationInterceptor` 不改）。
- 请求体 `ClaimRequest`（data-model §9.13）：
  ```json
  { "workerId": "worker-reg-1", "maxRuns": 2, "leaseSeconds": 60, "claimPurposes": ["REGRESSION"] }
  ```
  - `claimPurposes` 省略或 `null` → 默认 `["REGRESSION"]`（008 既有客户端/未升级 Worker 行为完全兼容）。
  - 显式 `[]` → `422 INVALID_RUN_PURPOSE`（不表示"领全部"）。
  - 含非字符串/null/空白/不在 `{REGRESSION, RSI_TRAIN, RSI_VAL, RSI_TEST}` 的元素（区分大小写）→ `422 INVALID_RUN_PURPOSE`（整批拒绝，不领取任何运行）。
  - 合法元素去重并保持首次出现顺序，作为 SQL 条件 `run_purpose IN (?, ...)`。
- 响应 `ClaimResponse` 不变：`{ "items": [ { runId, epoch, attempt, leaseExpiresAt, frozenManifest, pendingCaseIds } ] }`；`frozenManifest` 仍为完整清单（RSI 运行是 `schemaVersion:2` 清单，Worker 内部受信）；领取顺序仍按 `created_at ASC, id ASC` FIFO；租约/`epoch`/`attempt`/心跳/回写/完成规则完全沿用 008。
- 错误：`401/403`；`503 WORKER_API_DISABLED`；`422 INVALID_CLAIM_REQUEST`（既有 workerId/maxRuns/leaseSeconds 校验）；`422 INVALID_RUN_PURPOSE`（新）；`409 CLAIM_CONTENTION_RETRY`（既有）。

## 2. SQL 一致性要求（`BenchmarkRunRepository` + `BenchmarkRunService`）

三条 SQL 必须带**同一组** `run_purpose IN (?,...)` 条件（占位符数量 = 去重后 purposes 数量）：

```sql
-- 候选 ID 扫描（非锁定，避免 next-key gap lock）
SELECT id FROM benchmark_runs
WHERE deleted_at IS NULL
  AND (status = 'QUEUED'
       OR (status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < ? AND attempt < ?))
  AND run_purpose IN (?, ...)
ORDER BY created_at ASC, id ASC
LIMIT ?;

-- 失联耗尽扫描
SELECT id FROM benchmark_runs
WHERE deleted_at IS NULL AND status = 'RUNNING'
  AND lease_expires_at IS NOT NULL AND lease_expires_at < ? AND attempt >= ?
  AND run_purpose IN (?, ...)
ORDER BY lease_expires_at ASC, id ASC
LIMIT ?;

-- 原子领取条件更新（同时保留 008 的状态条件）
UPDATE benchmark_runs
SET status = 'RUNNING', started_at = COALESCE(started_at, ?), epoch = ?, attempt = ?,
    lease_owner = ?, lease_expires_at = ?, finished_at = NULL, updated_at = ?
WHERE id = ? AND deleted_at IS NULL AND (status = 'QUEUED' OR status = 'RUNNING')
  AND run_purpose IN (?, ...);
```

- `doClaimInTransaction` 在 `lockByIdsOrdered` 之后对耗尽收尾循环与候选循环都再次校验 `purposes.contains(row.runPurpose())`；`markClaimed` 影响行数必须 `== 1`，否则跳过（不重试、不误改）；任何 UPDATE 不得出现 `frozen_manifest_json`。
- 保留旧重载签名（`findClaimCandidateIds(now, maxAttempts, limit)`、`findExhaustedCandidateIds(now, maxAttempts, limit)`、`markClaimed(id, workerId, epoch, attempt, now, leaseExpiresAt)` 默认 `["REGRESSION"]`），避免破坏既有测试调用点。
- 行为验收：常规 Worker（`["REGRESSION"]`）不领取、不修改任何 `RSI_*` 运行的 `status`/`lease_owner`/`lease_expires_at`/`epoch`/`attempt`（含耗尽扫描）；RSI Worker（`["RSI_TRAIN","RSI_VAL","RSI_TEST"]`）只领取 RSI 运行；两类 Worker 可同时运行且常规 `REGRESSION` 运行不被 RSI 积压饿死（候选扫描 SQL 先按用途过滤，`LIMIT` 不被 RSI 占满）。

## 3. `benchmark-worker` 变更

### 3.1 `WorkerConfig`
- record 追加 `List<String> claimPurposes`（不可变列表）；`from(env)` 读取 `WORKER_CLAIM_PURPOSES`（默认 `"REGRESSION"`）：按 `,` 分隔、trim、忽略空段、去重保序；空值/未设 → `["REGRESSION"]`；含非法值（不在四枚举）→ 抛 `IllegalArgumentException`，`BenchmarkWorkerMain` 捕获后打印 `benchmark-worker: invalid WORKER_CLAIM_PURPOSES ...` 并 `System.exit(1)`。其余环境变量默认值与解析逻辑不变。

### 3.2 `WorkerApiClient` / `PlatformGateway` / `WorkerScheduler`
- `WorkerApiClient`：
  - 既有 `claim(String workerId, int maxRuns, int leaseSeconds)` 保留，委托 `claim(workerId, maxRuns, leaseSeconds, List.of("REGRESSION"))`。
  - 新增 `claim(String workerId, int maxRuns, int leaseSeconds, List<String> claimPurposes)`：请求体为 `{workerId, maxRuns, leaseSeconds, claimPurposes}`（始终包含 `claimPurposes` 数组；只允许调用 `/internal/v1/executor/**`，现有 `ADMIN_PREFIX` 断言不变）。
- `PlatformGateway`：
  - 保留 3 参抽象 `claim(String workerId, int maxRuns, int leaseSeconds)`。
  - 新增 `default ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds, List<String> claimPurposes) { return claim(workerId, maxRuns, leaseSeconds); }`（现有 `FakeGateway` 不改即可编译）。
  - `PlatformGateway.Http` 覆写 4 参，调用 `client.claim(workerId, maxRuns, leaseSeconds, claimPurposes)`。
- `WorkerScheduler.pollSafely`：`gateway.claim(config.workerId(), Math.min(20, room), config.leaseSeconds(), config.claimPurposes())`；其余心跳/取消/孤儿清理不变。

### 3.3 `WorkerRunExecutor` 候选占位分支
- 入口：清单校验通过后读取 `manifest.path("agent").path("candidateVersion")`；若为文本且非空（候选运行，候选 Bundle 挂载属 R05）：
  1) 不调用 `sandboxExecutor`、不签发 channel token、不判分、不访问语料/S3；
  2) 对 `claimed.pendingCaseIds()` 分批（每批 ≤100，`ResultsSubmission` 上限）调用 `gateway.submitResults(lease.runId(), lease.workerId(), lease.epoch(), batch)`，每项：
     ```json
     { "benchmarkCaseId": "<caseId>", "verdict": "INFRA_ERROR", "score": null, "durationMs": 0,
       "reason": "CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED: 候选 Bundle 只读挂载由 R05 交付", "evidence": [] }
     ```
     （`score` 可省略/`null`；`durationMs` 可省略或 0；`reason` 必须以 `CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED` 开头）；遇 `StaleExecutionEpochException` 或 `WorkerApiException` status 403/409 → `lease.markLeaseLost()` 并停止；遇 `lease.cancelling()` 停止；遇其他提交错误记录告警并继续/停止按 008 `executeOneCase` 语义处理（不无限重试）。
  3) 全部提交后 `safeComplete(lease, "FINISHED", null)`；`pendingCaseIds` 为空直接 `FINISHED`。
- 结果：平台 `complete FINISHED` 把剩余 `NOT_RUN` 标为 `INFRA_ERROR`（`EXECUTION_TERMINATED_BEFORE_RUN`），运行进入 `COMPLETED`/`REVIEW_REQUIRED`；逐例 `INFRA_ERROR` 不进入通过率分母（`decidableCount = PASSED + FAILED`），运行不被标成 `FAILED`。
- 基线分支（`candidateVersion == null`，含 `REGRESSION` 与 RSI 基线运行）：执行路径与 008 完全一致（`AgentBundle("baked", null, bundleDigest)`、`RuleBasedEvaluator`、S3 上传、五态回写）；`frozenManifest.runPurpose` 只作透传/日志，不改变执行逻辑。R05 落地后删除占位分支。

## 4. Compose 变更（`deploy/compose/`）

### 4.1 `docker-compose.eval.yml`
- 新增服务 `benchmark-worker-rsi`：
  - `build`/`image` 复用 `benchmark-worker` 的构建配置与镜像（同一 `Dockerfile`/`image: paper-agent-bench/benchmark-worker:0.1.0-SNAPSHOT`）；
  - `restart: unless-stopped`；`depends_on: platform-app(condition: service_healthy), model-stub(condition: service_healthy)`；
  - `environment`：`PAPER_AGENT_PLATFORM_URL=http://platform-app:8080`、`PAPER_AGENT_WORKER_TOKEN=${PAPER_AGENT_WORKER_TOKEN:?PAPER_AGENT_WORKER_TOKEN required}`、`WORKER_ID=${PAPER_AGENT_RSI_WORKER_ID:-worker-rsi-1}`、`WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST`、`WORKER_POLL_INTERVAL_MS=3000`、`WORKER_LEASE_SECONDS=${WORKER_LEASE_SECONDS:-60}`、`WORKER_HEARTBEAT_INTERVAL_SECONDS=15`、`WORKER_MAX_CONCURRENT_SANDBOXES=1`、`MODEL_RELAY_BIND_HOST=0.0.0.0`、`MODEL_RELAY_PORT=8317`、`MODEL_RELAY_ENDPOINT=http://model-relay-rsi:8317/v1`、`PAPER_AGENT_MODEL_ALLOWED_HOSTS=model-stub,127.0.0.1,localhost`、`CORPUS_STORE_DIR=/corpora`、`CORPUS_STORE_HOST_DIR=${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}`、`ARTIFACT_COLLECT_DIR=/var/lib/pa-worker/artifacts`、`S3_ENDPOINT=http://s3:8333`、`S3_REGION=us-east-1`、`S3_BUCKET=paper-agent-evidence`、`S3_ACCESS_KEY=${S3_ACCESS_KEY:-paper-agent-dev-access-key}`、`S3_SECRET_KEY=${S3_SECRET_KEY:-paper-agent-dev-secret-key-2026}`、`SANDBOX_IMAGE_REF=${SANDBOX_IMAGE_REF:-paper-agent-sandbox:0.2.2-rc.5}`、`SANDBOX_NETWORK=paper-agent-sandbox-net`、`DOCKER_HOST=unix:///var/run/docker.sock`；
  - `volumes`：`/var/run/docker.sock:/var/run/docker.sock`、`${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}:/corpora:ro`、`worker-artifacts-rsi:/var/lib/pa-worker/artifacts`；
  - `networks`：`platform-net: {}`；`sandbox-net: { aliases: [model-relay-rsi] }`（**只声明 `model-relay-rsi`，不得声明 `model-relay`**）；
  - **无 `ports`**。
- 常规 `benchmark-worker`（改）：
  - `environment` 追加 `WORKER_CLAIM_PURPOSES: "REGRESSION"`；`WORKER_ID: "${PAPER_AGENT_WORKER_ID:-worker-reg-1}"`（默认前缀改为 `worker-reg-`）；
  - 保留 `MODEL_RELAY_ENDPOINT: "http://model-relay:8317/v1"` 与 `sandbox-net.aliases: [model-relay]`（不声明 `model-relay-rsi`）；其余不变。
- `platform-app`（eval overlay）`environment` 追加 `PAPER_AGENT_RSI_TOKEN_SECRET: "${PAPER_AGENT_RSI_TOKEN_SECRET:-}"`（保留既有 `PAPER_AGENT_DEV_HEADER_AUTH: "true"` 等）。
- `volumes` 追加 `worker-artifacts-rsi:`（与 `worker-artifacts:` 并列）。

### 4.2 `docker-compose.yml`（基础）
- `platform-app.environment` 追加 `PAPER_AGENT_RSI_TOKEN_SECRET: "${PAPER_AGENT_RSI_TOKEN_SECRET:-}"`（默认空 → RSI 接口 fail-closed 503；不影响 008）。其余服务/网络/卷不变。

### 4.3 `docker-compose.local.yml`
- 既有 `platform-app.environment` 已由 `--env-file deploy/compose/.env` 解析 `${PAPER_AGENT_RSI_TOKEN_SECRET:-}`（基础 compose 已引用）；如需显式透传可追加同名行，不强制。不写真实密钥。

### 4.4 `.env.example`
- 追加：
  ```text
  # RSI HMAC signing secret for rsitok (local random value, never commit a real secret).
  # When empty, /internal/v1/rsi/** and POST /rsi-experiments/{id}/tokens are disabled (503 RSI_TOKEN_AUTH_DISABLED).
  PAPER_AGENT_RSI_TOKEN_SECRET=
  ```
- `deploy/compose/.env`（gitignored）由主控注入本地随机值；仓库文件不写真实密钥。

## 5. relay 别名隔离原理与验收

- 两个 Worker 都接入 `platform-net`（与平台通信）与 `sandbox-net`（`internal: true`，沙箱容器通过 `SANDBOX_NETWORK=paper-agent-sandbox-net` 加入）；每个 Worker 内嵌 `ModelRelayServer` 监听 `0.0.0.0:8317`，`ChannelTokenRegistry` 为进程内私有。
- 常规 Worker 的沙箱请求 `MODEL_RELAY_ENDPOINT=http://model-relay:8317/v1` → 在 `sandbox-net` 上解析到唯一带 `model-relay` 别名的常规 Worker；RSI Worker 的沙箱请求 `http://model-relay-rsi:8317/v1` → 只解析到 RSI Worker。若两者共享 `model-relay` 别名，DNS 会在两个容器间轮询/负载均衡，`channelToken` 命中错误进程的 registry 导致 401，故 RSI Worker 绝不声明 `model-relay`。
- 验收命令（WSL 原生）：
  ```bash
  docker inspect paper-agent-bench-benchmark-worker-rsi-1 \
    --format '{{json .NetworkSettings.Networks}}'   # 期望 aliases 仅含 model-relay-rsi（及容器自身名）
  docker inspect paper-agent-bench-benchmark-worker-1 \
    --format '{{json .NetworkSettings.Networks}}'   # 期望 aliases 含 model-relay，不含 model-relay-rsi
  docker compose -p paper-agent-bench --env-file deploy/compose/.env \
    -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
    -f deploy/compose/docker-compose.eval.yml ps
  ```
  期望两个 Worker 的 `workerId` 前缀分别为 `worker-reg-`/`worker-rsi-`，RSI Worker 并发上限 1，常规 Worker 2；同机 `grokcli-2api*` 等无关容器不受影响（不执行任何 `prune`/`down -v`/删除容器操作）。
