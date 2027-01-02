# Implementation Plan: Benchmark 云端离线评测运行闭环（R16）

**Branch**: `feature/shenan`（Spec Kit 隔离目录 `specs/008-benchmark-run-execution`，不改变当前工作分支）
**Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/008-benchmark-run-execution/spec.md`
**前置规格**: [005 MySQL/Compose](../005-mysql-compose-deploy/spec.md)、[006 Docker 沙箱](../006-docker-sandbox-isolation/spec.md)、[007 模型部署与端口](../007-model-deployment-scope/spec.md)
**关联设计**: [02-benchmark-evaluation-execution-detailed-design.md](../../docs/design/02-benchmark-evaluation-execution-detailed-design.md)（冲突以 `spec.md` 为准，取舍见 [research.md](./research.md)）

> **本轮定位（Wave 1）**：只产出规划与设计产物；本计划中的源码路径均为 Wave 2b `$speckit-implement` 的落盘目标，本轮**未**创建或修改任何 Java/SQL/前端实现代码。

## Summary

把维护台「评测运行」从浏览器内存模拟改造成真实云端离线评测闭环：管理员选择已发布 `REGRESSION` 评测集、签名 Agent 发布与 `LOCAL_ENDPOINT` 模型快照提交运行 → `platform-app` 在同事务内冻结清单并预插 `NOT_RUN` 逐例行 → 独立 `benchmark-worker` 通过受 Bearer Token 保护的 `/internal/v1/executor/**` 按租约/代次领取，内嵌 `model-relay` 调 006 `SandboxRunner` 跑 DSH 沙箱 → `RuleBasedEvaluator` 零 LLM 规则判分并把大证据传 SeaweedFS S3、逐例回写 MySQL → 维护台轮询进度、查看证据、取消/复跑、最小人工复核至 `COMPLETED`，刷新后从 MySQL 完整恢复。

## Technical Context

| 项 | 锁定值 |
| --- | --- |
| Language/Version | Java 21（Temurin `21.0.13.1+2`）、Node `v24.22.1`（nvm），Spring Boot `4.0.0`，Maven `3.9.16` |
| Primary Dependencies | `platform-app`：Spring WebMVC/JDBC/Flyway + Jackson 3（`tools.jackson.databind`）+ `org.paperagent:model-channel:0.1.0-SNAPSHOT` + AWS SDK v2 `s3`/`url-connection-client:2.40.0`；`benchmark-worker`：`model-channel`、`sandbox-runner`、Jackson 3、AWS SDK v2 S3 2.40.0、JUnit 5 + AssertJ（**禁止** JDBC/MySQL/HikariCP/Spring Web） |
| Storage | MySQL 8.4（12 张业务表、0 FK、Flyway `V001`→`V002`→`V003`）；H2 `MODE=MySQL` 仅 JUnit；SeaweedFS `chrislusf/seaweedfs` S3 端点 `http://s3:8333`、桶 `paper-agent-evidence`、`forcePathStyle(true)`；Redis 7 只做唤醒通知，不作账本 |
| Testing | JUnit 5 + MockMvc（`@SpringBootTest(classes=BenchmarkPlatformApplication.class)` + `@ActiveProfiles("test")`，身份头 `X-Paper-Agent-User: admin` / `X-Paper-Agent-Role: ADMIN`）；真实 MySQL 8.4 集成测试；`benchmark-worker` JUnit 5 单元测试；插件 `npm run build` / `npm run check` / `node --test tests/plugin.test.mjs`（`node:test` + `createMockReact` + `vm.runInNewContext`） |
| Target Platform | WSL `Ubuntu-24.04` 原生 Docker `29.10.0` + Compose `v5.7.2`（项目名 `paper-agent-bench`），平台宿主 `127.0.0.1:18080` |
| Project Type | 多模块 Maven 后端 + 独立 Java 21 后台 Worker + DSH Web Cordis 前端插件 |
| Performance Goals | SC-005：10 并发运行/20 沙箱用例、20 并发管理员查询下列表与 `includeResults=false` 详情 P95 ≤ 1s、5xx = 0；Worker 启动 < 1s、`-Xmx256m` |
| Constraints | 12 业务表/0 FK；`frozen_manifest_json` 创建后永不 UPDATE；Worker 不直连 MySQL；正式判分 0 次 LLM-as-Judge；双网络隔离（`paper-agent-platform-net` + `internal:true` 的 `paper-agent-sandbox-net`）；不碰 `grokcli-2api*` 容器 |
| Scale/Scope | 首期几十至一百余题/运行；Worker 默认 2 并发沙箱；列表 keyset 分页 `limit` 默认 50、最大 200 |

## Constitution Check

| 章程原则 | 核对结论 | 落实方式 |
| --- | --- | --- |
| I. 需求可验收 | PASS | 12 项 FR + 5 项 SC + UC-01～UC-07 全部映射到具体任务与 `verification-plan.md` 的可观察验收命令。 |
| II. 改动围绕需求 | PASS | 复用既有 `AdminAuthorizationInterceptor`、`CanonicalJson`、`AgentRepository`、`BenchmarkSuiteRepository`、`model-channel` 与 `packages/dsh-benchmark` 组件；只新增 1 张 Flyway 增量脚本（不增表）与 1 个 Maven 模块。 |
| III. 验证覆盖受影响的行为 | PASS | H2 状态机/并发复核/清单不可变单测 + 真实 MySQL 8.4 并发与迁移场景 A 测试 + Worker 租约/判分单测 + 插件 `node --test` + DSH Web 真实入口 E2E。 |

*Gates*: Phase 0 与 Phase 1 后均 PASS，无违规项，Complexity Tracking 无需填写。

## User Stories 与 FR 覆盖映射

`spec.md` 按 FR 组织；本计划将其归并为 6 个用户故事（P1 为 MVP，P2 为闭环增强）：

| Story | 名称 | 优先级 | 覆盖 FR | 独立可测标准 |
| --- | --- | --- | --- | --- |
| US1 | 管理员提交并冻结一次真实评测运行 | P1 | FR-001, FR-002, FR-003 | `POST /benchmark-runs` 202/200/409/422 + 同事务预插 `NOT_RUN` + 清单哈希冻结；无 Worker 停在 `QUEUED` |
| US2 | Worker 领取租约、受限沙箱执行与规则判分归档 | P1 | FR-006, FR-007, FR-008, FR-011（判分与 S3 上传） | `/internal/v1/executor/**` 领取/心跳/结果/完成 + `epoch` 拒旧 + `RuleBasedEvaluator` 五态 + S3 SHA-256 校验 |
| US3 | 列表、详情、进度与派生指标查询 | P1 | FR-004, FR-005 | keyset 游标、单次 `GROUP BY` 聚合、五态口径、`passRate: null` |
| US4 | 取消、部分结果保留与按原配置复跑 | P2 | FR-009, FR-010 | `QUEUED→CANCELLED`、`RUNNING→CANCELLING→CANCELLED`、兜底超时、复跑复制清单与依赖失效 409 |
| US5 | 最小人工复核与证据原文查看 | P2 | FR-011（证据读取）, FR-012（复核） | `PENDING_REVIEW` 一次锁定、并发恰一成功、`REVIEW_REQUIRED→COMPLETED`、证据归属校验 |
| US6 | 维护台「评测运行」真实数据流接入 | P2 | FR-012, FR-006（代理白名单） | 真实下拉与空态、无假编号、3s 条件轮询与 timer 清理、复核草稿保留、代理防穿越 |

## Architecture & Key Decisions

完整决策、取舍与已核实源码事实见 [research.md](./research.md)。核心契约索引：
- [contracts/benchmark-runs-api.md](./contracts/benchmark-runs-api.md) — 管理接口字段、状态码、错误码对照表
- [contracts/internal-executor-api.md](./contracts/internal-executor-api.md) — Worker 内部接口、租约/代次序列与并发事务
- [contracts/frozen-manifest.schema.json](./contracts/frozen-manifest.schema.json) — `frozen_manifest_json` JSON Schema draft 2020-12
- [contracts/rule-schema.md](./contracts/rule-schema.md) — `expectation` 规则 Schema 与 `RuleBasedEvaluator` 分流
- [contracts/s3-evidence-layout.md](./contracts/s3-evidence-layout.md) — S3 key 模板与 SHA-256 核对
- [contracts/frontend-run-contract.md](./contracts/frontend-run-contract.md) — 前端真实函数名、改动点与测试设计
- [contracts/compose-eval.md](./contracts/compose-eval.md) — Compose override、`model-stub`、Worker Dockerfile、fixture
- [data-model.md](./data-model.md) — 实体字段约束表、`V003` 完整 DDL、状态机
- [quickstart.md](./quickstart.md) / [verification-plan.md](./verification-plan.md) — 快速验证与端到端验收清单

### 1. Maven 模块与依赖边界

```text
services/benchmark-platform/                        # 父 POM（Wave 1 末由 lead 补 model-channel、sandbox-runner）
├── pom.xml                                         # Wave 2b 任务检查并补齐 <modules>，再加 benchmark-worker
├── platform-app/                                   # Spring Boot 4.0.0 Web/JDBC/Flyway，追加 model-channel 依赖
├── model-channel/                                  # 007 已交付：RuntimeProfileSupport / ChannelTokenRegistry / ModelRelayServer
├── sandbox-runner/                                 # 006 Wave 2b 交付：SandboxRunner
└── benchmark-worker/                               # 008 新增：org.paperagent:benchmark-worker:0.1.0-SNAPSHOT
    ├── pom.xml                                     # shade fat jar，Main-Class=org.paperagent.worker.BenchmarkWorkerMain
    ├── Dockerfile                                  # maven 构建 + eclipse-temurin:21-jre + COPY --from=docker:28-cli
    └── src/main/java/org/paperagent/worker/
        ├── BenchmarkWorkerMain.java                # 纯 Java 21 main，无 Spring 容器，无 Web 端口，-Xmx256m
        ├── config/WorkerConfig.java                # 环境变量解析与校验
        ├── executor/RunCoordinator.java            # claim/心跳/结果/complete 客户端与 ActiveRunLease 集合
        ├── executor/OrphanJanitor.java             # 启动 + 每 15s cleanupOrphans（保护集见下）
        ├── judge/RuleBasedEvaluator.java           # 纯确定性规则判分，0 次 LLM 调用
        └── evidence/S3EvidenceArchiver.java        # 直传 S3 + headObject 校验 sha256/sizeBytes
```

**Wave 2b 首要检查**：父 POM `<modules>` 须包含 `platform-app`、`model-channel`、`sandbox-runner`，缺哪个补哪个（不重复），再加入 `benchmark-worker`；`platform-app/pom.xml` 须包含 `org.paperagent:model-channel:0.1.0-SNAPSHOT`（先查 007 Wave 2a 是否已加）。`benchmark-worker` 的 pom 必须做依赖断言测试，保证传递依赖中无 `mysql-connector-j`、`spring-boot-starter-jdbc`、HikariCP。

**Wave 2b 源码对齐提示**：实施 `benchmark-worker` 与 `platform-app` 调用 006/007/005 组件时，先读 `services/benchmark-platform/sandbox-runner`、`specs/006-docker-sandbox-isolation/contracts/sandbox-runner-api.md`、`services/benchmark-platform/model-channel` 与 `specs/007-model-deployment-scope/contracts/model-channel-api.md`、以及 005 落盘后的 `org.paperagent.platform.storage.S3ObjectStore` 与 `specs/005-mysql-compose-deploy/contracts/storage-api.md` 的精确签名。008 证据读取通过 `ObjectProvider<S3ObjectStore>` 可选注入，避免 H2 单测因 `platform.storage.s3.enabled=false` 缺少 bean 而启动失败。

### 2. `platform-app` 新增/修改类职责

| 层 | 类（Wave 2b 落地） | 职责 |
| --- | --- | --- |
| `security` | `WorkerAuthorizationInterceptor` | 仅挂 `/internal/v1/executor/**`；token 空 → `503 WORKER_API_DISABLED`；`Authorization: Bearer <token>` 常量时间比对（`MessageDigest.isEqual`）→ 否则 `401 UNAUTHENTICATED`；绝不接受 `X-Paper-Agent-User` |
| `config` | `WebConfig`（改） | 保留 `adminInterceptor` 挂 `/api/v1/admin/**`，追加 `workerInterceptor` 挂 `/internal/v1/executor/**`；两路径不相交 |
| `config` | `RunCoordinationConfiguration` | `@EnableScheduling`，`@Scheduled(fixedDelayString="${paper-agent.run.cancel-fallback-scan-ms:5000}")` 触发 `CANCELLING` 兜底 |
| `web` | `ApiException`（改）、`GlobalExceptionHandler`（改） | `ApiException` 增可选 `Map<String,Object> extensions`（保留原 3 参构造器）；`GlobalExceptionHandler` 增 `MethodArgumentTypeMismatchException`、`HttpMessageNotReadableException` → `422`，返回体保持 `status/code/title/detail/requestId` 并合并 `extensions`（如 `missingDependencies`） |
| `web` | `BenchmarkRunController` | `/api/v1/admin/benchmark-runs` 全部管理员接口 |
| `web` | `InternalExecutorController` | `/internal/v1/executor/runs/**` 四个内部接口 |
| `service` | `BenchmarkRunService` | 准入校验、冻结清单构造、幂等创建、列表/详情聚合组装、取消、复跑、人工复核、证据读取 |
| `service` | `RunLeaseService` | claim/heartbeat/results/complete 事务裁决与 `CANCELLING` 兜底 |
| `repository` | `BenchmarkRunRepository`、`BenchmarkResultRepository` | 参数化 SQL：`SELECT ... FOR UPDATE`、条件更新、keyset 分页、单次 `GROUP BY run_id, verdict` 聚合 |
| `domain` | `RunView`、`CaseResult`、`RunOutcomeCounts`、`FrozenManifest`、`EvidenceItem` 等 DTO record | 统一响应对象（字段见 `data-model.md`） |

### 3. 并发与状态一致性（摘要，完整 SQL 语义见 `contracts/internal-executor-api.md`）

- 7 态：`QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`CANCELLING`、`CANCELLED`、`FAILED`。
- 运行状态变更统一 `@Transactional` + `SELECT ... FROM benchmark_runs WHERE id=? AND deleted_at IS NULL FOR UPDATE`。
- `epoch`/`attempt` 序列：初始 `(1,0)` → 首次 claim `(1,1)` → 第一次失联重领 `(2,2)` → 第二次重领 `(3,3)` → `(3,3)` 再过期时因 `attempt >= maxAttempts(3)` 走超限收尾，剩余 `NOT_RUN` 转 `INFRA_ERROR`（`WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），不再重领。
- `results` 仅允许从 `NOT_RUN` 单向写入一次；已复核（`reviewed_at IS NOT NULL`）或非 `NOT_RUN` 行一律 `skipped++`；`epoch` 落后或终态整批 `409 STALE_EXECUTION_EPOCH` 零写入。
- `review` 条件更新 `WHERE id=? AND run_id=? AND verdict='PENDING_REVIEW' AND reviewed_at IS NULL AND deleted_at IS NULL`，影响行数必须 `== 1`；`REVIEW_REQUIRED` 下最后一条复核后同事务转 `COMPLETED`。
- `frozen_manifest_json` 只在 `INSERT` 出现，所有 `UPDATE` SQL 禁止含此列；测试直接比对待 `SELECT frozen_manifest_json` 的 SHA-256。

### 4. `benchmark-worker` 进程与防自杀孤儿巡检

- **配置 env**（完整表见 `contracts/compose-eval.md`）：`PAPER_AGENT_PLATFORM_URL`（默认 `http://127.0.0.1:18080`）、`PAPER_AGENT_WORKER_TOKEN`（必填非空否则退出并清晰报错）、`WORKER_ID`（默认 `worker-<hostname>`）、`WORKER_POLL_INTERVAL_MS=3000`、`WORKER_LEASE_SECONDS=60`、`WORKER_HEARTBEAT_INTERVAL_SECONDS=15`、`WORKER_MAX_CONCURRENT_SANDBOXES=2`、`MODEL_RELAY_ENDPOINT=http://model-relay:8317/v1`、`MODEL_RELAY_BIND_HOST=0.0.0.0`、`MODEL_RELAY_PORT=8317`、`PAPER_AGENT_MODEL_ALLOWED_HOSTS`、`CORPUS_STORE_DIR`、`CORPUS_STORE_HOST_DIR`、`S3_*`、`SANDBOX_IMAGE_REF`。
- **内嵌 relay**：`ModelRelayServer` 共享 `ChannelTokenRegistry`；`activeCheck = () -> !cancelling.get() && !leaseLost.get()`，租约失效/取消立即撤销 token。
- **调度**：主循环仅在活跃 `ActiveRunLease` 数 < 容量时调 `claim(maxRuns = 剩余容量, leaseSeconds)`；`executionId = "ex-" + 32位随机hex`（**绝不**把含 `@` 的 `caseId` 拼进 `executionId`）；`channelToken` `ttl = wallTimeoutSeconds + 60`、`upstreamTimeout = min(120, max(10, wallTimeoutSeconds - 5))`；`finally` 先取 `ChannelGrant.usageSnapshot()` 再 `revoke(token)`。
- **心跳/取消**：每 15s 发 `heartbeat`；`status == "CANCELLING"` → 停派新题并 `SandboxRunner.cancel(executionId)`；`409`/`403` 或本地租约到期 → `leaseLost=true` 并取消沙箱、停止回写。全部 `pendingCaseIds` 完成且非取消/丢租约 → `complete FINISHED`；取消提前结束 → `complete CANCELLED`；清单损坏等控制面致命错误 → `complete FAILED`；`leaseLost` 不调 complete。空 `pendingCaseIds` 直接 `complete FINISHED` 自愈。
- **孤儿巡检防自杀**：启动和每 15s 调 `SandboxRunner.cleanupOrphans(activeExecutionIds)`；**在提交 `SandboxRunner.execute` 之前**先把 `executionId` 放入并发集合 `activeExecutionIds`，`execute` 返回后在 `finally` 移除；只按 `paper-agent.sandbox=true` 标签精确匹配，禁用任何 prune。Worker 重启后集合为空，由 006 回收遗留孤儿。

### 5. E2E 环境（`model-stub` + Compose override + 签名发布 fixture + DSH Web）

- `model-stub`：`deploy/compose/model-stub/server.mjs`（Node 24 无依赖），监听 `18099`，只接 `paper-agent-platform-net`（绝不接 `sandbox-net`），`GET /v1/models`、`POST /v1/chat/completions`（`stream:false` JSON 与 `stream:true` SSE 均兼容，主服务 007 relay 的 `stream:false`）、`POST /__admin/behavior`、`GET /__admin/behavior`、`GET /__admin/requests`、`POST /__admin/reset`，宿主绑 `127.0.0.1:18099:18099`。
- `deploy/compose/docker-compose.eval.yml`：仅 override，不改 005 的 `docker-compose.yml`；`name: paper-agent-bench`；平台内部网 `paper-agent-platform-net`、隔离网 `paper-agent-sandbox-net`（`internal:true`）；`benchmark-worker` 双网接入（`sandbox-net` 别名 `model-relay`）、挂 `/var/run/docker.sock` 与 `${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}:/corpora:ro`、`group_add: ["${DOCKER_GID:-1001}"]`、**无 `ports:`**；`Dockerfile` 用 `COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker` 提供 docker CLI。
- 签名发布与数据 fixture：ES384 P-384 公钥经 `PAPER_AGENT_RELEASE_KEY_2026` 注入；`CanonicalJson` + `SHA384withECDSAinP1363Format` base64url 签名；登记 `LOCAL_ENDPOINT` 模型快照（`baseUrl=http://model-stub:18099/v1`）与 4 类已审核用例（PASS/FAIL/REVIEW/TASK）组成已发布 `REGRESSION` 评测集。
- DSH Web 验收：持久安装 `/home/shenan/.local/tools/dsh-0.2.2-rc.5` + Node24 `/home/shenan/.nvm/versions/node/v24.22.1/bin` + `DSH_HOME=/home/shenan/.local/share/pa-dsh-home-008-e2e`；`profiles/web/cordis.patch.yml` 与 eval Compose `PAPER_AGENT_DEV_HEADER_AUTH=true` 对齐；浏览器 `/snap/bin/chromium --headless --no-sandbox --disable-gpu` 或 `/usr/bin/chromium-browser`。无 GPU 端点时上游用 `model-stub` 按 `LOCAL_ENDPOINT` 快照登记（规格 007 明确允许），判分全程 0 次 LLM Judge 调用。

### 6. 前端真实改造入口（详见 `contracts/frontend-run-contract.md`）

`packages/dsh-benchmark/index.js` 白名单加 `'/benchmark-runs'` 并拒编码穿越；`src/client/benchmark-data.js` 增 `adaptPlatformRun`/`adaptPlatformResult`/`formatResultVerdict` 并校准 `computeRunMetrics`；`src/client/benchmark-console.js` 改 `refreshPlatformData`、`NewRunModal`、`handleCreateRun`、`handleCancelRun`、`handleRerun`、`handleManualReview`、`renderModal` 的 `modal.type === 'run'`，新增 `loadRuns()`、条件轮询 effect、证据查看与复核草稿 state map；改完必须 `npm run build` 更新 `dist/client.js`。

## Project Structure

### Documentation (this feature)

```text
specs/008-benchmark-run-execution/
├── spec.md                       # 已有：需求与验收场景（最高依据）
├── plan.md                       # 本文件（$speckit-plan）
├── research.md                   # Phase 0：决策与冲突取舍
├── data-model.md                 # Phase 1：实体字段约束 + V003 完整 DDL
├── quickstart.md                 # Phase 1：快速验证指南
├── verification-plan.md          # Wave 2b 与 lead 端到端验收清单
├── tasks.md                      # $speckit-tasks 产出
└── contracts/
    ├── benchmark-runs-api.md
    ├── internal-executor-api.md
    ├── frozen-manifest.schema.json
    ├── rule-schema.md
    ├── s3-evidence-layout.md
    ├── frontend-run-contract.md
    └── compose-eval.md
```

### Source Code (repository root，Wave 2b 目标布局，本轮不创建)

```text
db/schema/
├── V001__initial_schema.sql                       # 已有
├── V002__seed_bootstrap.sql                       # 已有
└── V003__benchmark_run_coordination.sql           # 008 Wave 2b 从 data-model.md 落盘
services/benchmark-platform/
├── pom.xml                                        # 已有，Wave 2b 补齐 modules
├── platform-app/src/main/java/org/paperagent/platform/
│   ├── config/WebConfig.java                      # 改
│   ├── config/RunCoordinationConfiguration.java   # 新增
│   ├── security/WorkerAuthorizationInterceptor.java # 新增
│   ├── web/ApiException.java / GlobalExceptionHandler.java # 改
│   ├── web/BenchmarkRunController.java            # 新增
│   ├── web/InternalExecutorController.java        # 新增
│   ├── service/BenchmarkRunService.java           # 新增
│   ├── service/RunLeaseService.java               # 新增
│   ├── repository/BenchmarkRunRepository.java     # 新增
│   ├── repository/BenchmarkResultRepository.java  # 新增
│   └── domain/...                                 # RunView / CaseResult / FrozenManifest 等
├── platform-app/src/test/java/org/paperagent/platform/... # 新增契约/状态机/并发测试
└── benchmark-worker/                              # 新增 Maven 模块 + Dockerfile
deploy/compose/
├── docker-compose.yml                             # 005 落盘（不改）
├── docker-compose.eval.yml                        # 008 新增 override
├── seaweedfs-s3.json                              # 005 落盘
├── .env.example                                   # 005 落盘
└── model-stub/server.mjs                          # 008 新增
deploy/scripts/seed-eval-fixtures.py               # 008 新增
packages/dsh-benchmark/
├── index.js / src/client/benchmark-console.js / src/client/benchmark-data.js # 改
├── dist/client.js                                 # npm run build 重生成
└── tests/plugin.test.mjs                          # 新增/更新用例
```

**Structure Decision**: 沿用现有 Maven 多模块 + Spring JDBC `platform-app` + DSH Cordis 插件结构；新增独立 `benchmark-worker` 作为唯一沙箱调度与判分进程，不引入第 13 张表、不引入新框架或 ORM。

## Complexity Tracking

无 Constitution Check 违规项，本节留空。

## Implementation Phases（Wave 2b 执行顺序）

1. **Phase 1 Setup**：父 POM modules 检查补齐 + `benchmark-worker` 模块/Dockerfile + `V003` DDL 落盘 + `application.yml` 新增属性映射。
2. **Phase 2 Foundational**：Worker 拦截器 + `WebConfig` + `ApiException`/`GlobalExceptionHandler` + `SchemaContractTest` V003 断言 + 真实 MySQL 8.4 集成测试基座。
3. **Phase 3 US1**：准入校验、冻结清单、幂等创建、预插 `NOT_RUN`。
4. **Phase 4 US2**：内部接口、租约/epoch、RuleBasedEvaluator、S3 归档、Worker 调度/心跳/取消/孤儿巡检。
5. **Phase 5 US3**：列表 keyset 分页、批量五态聚合、详情与派生指标。
6. **Phase 6 US4**：取消与兜底、复跑与依赖检查。
7. **Phase 7 US5**：人工复核、证据原文读取。
8. **Phase 8 US6**：前端维护台真实化、代理白名单、`npm run build`/`check`/`node --test`。
9. **Phase 9 Polish**：Compose eval、model-stub、fixture、迁移场景 A、UC-01～UC-07 与 SC-001～SC-005 全量验收（`verification-plan.md`）。
