# Implementation Plan: RSI 三集划分与证据隔离（R04）

**Branch**: `feature/shenan`（Spec Kit 隔离目录 `specs/009-rsi-splits-evidence-isolation`，不改变当前工作分支；不创建分支、不提交）
**Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/009-rsi-splits-evidence-isolation/spec.md`
**前置规格**: [004 用例/评测集](../004-benchmark-cases-suites/spec.md)、[005 MySQL/Compose](../005-mysql-compose-deploy/spec.md)、[006 Docker 沙箱](../006-docker-sandbox-isolation/spec.md)、[007 模型部署与作用域](../007-model-deployment-scope/spec.md)、[008 运行闭环](../008-benchmark-run-execution/spec.md)
**关联设计**: [03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)（§4.2 构造 3、§5.3–5.4、§6.8、§8、§9、§10）、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)（RSI 段）、[database-design.md](../../docs/design/database-design.md)（§4.7/§4.11/§4.12/§7）

> **本轮定位**：只产出规划与设计产物（`plan.md`、`research.md`、`data-model.md`、`contracts/`、`quickstart.md`、`tasks.md`），**不写任何业务实现代码**，不改 `spec.md`、不改 `specs/008` 的冻结清单 schema、不写 `.specify/feature.json`、不改 `.specify/` 模板/脚本或 `checklists/`。下文源码路径均为后续 `$speckit-implement` 的落盘目标。

## Summary

R04 是 RSI 离线进化的**权限与归属底座**：它不跑 Proposer、不做多轮循环，只把「哪些题能进哪个集合、谁能看哪份证据、谁去领哪类运行」在平台层钉死。

交付面分七块：

1. **V004 增量迁移**（`db/schema/V004__rsi_experiment_policy_and_idempotency.sql`）：`rsi_experiments` 加 `policy_id`/`idempotency_key`/`request_digest` 与唯一索引 `uk_rsi_experiments_creator_idem (created_by, idempotency_key)`；`rsi_rounds` 加 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`。保持 12 张业务表、0 物理外键，兼容 MySQL 8.4 与 H2 `MODE=MySQL`。
2. **管理员实验接口**（`/api/v1/admin/rsi-experiments`）：创建（三集 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 严格准入、`caseKey` 跨集与同集互斥、目标模型与生成参数冻结、`targetScope`/预算/`2×testCount` 硬预留、幂等 `202/200/409`）、keyset 列表、详情（`rounds`/`selectedCandidate`/`status` 派生）、取消（级联子运行 + 惰性/定时收敛）、`RSI_RUNNER`/`RSI_OPTIMIZER` 令牌签发、实验子运行列表。
3. **RSI 内部运行受理**（`/internal/v1/rsi/**`）：`POST /runs` 由服务端按 `(experimentId, benchmarkSuiteId)` 反推 `runPurpose`，校验基线/候选主体归属、候选已登记轮次、`rsiRoundNo` 区间与实验状态门槛，同事务写入 `benchmark_runs` 四个 RSI 列并预插 `NOT_RUN`，冻结独立 `schemaVersion: 2` 清单（不可变）。公开 `POST /api/v1/admin/benchmark-runs` 与 008 的 `schemaVersion: 1` 契约零改动，公开 `rerun` 拒绝 RSI 源运行。
4. **`rsitok` 凭证与权限矩阵**：HMAC-SHA256 自包含令牌（`rsitok.<payload>.<sig>`），`WebConfig` 新增两个拦截器：`/internal/v1/rsi/**` 只认 `Authorization: Bearer rsitok...`（密钥未配置全量 `503 RSI_TOKEN_AUTH_DISABLED`）；`/api/v1/admin/**` 在 `AdminAuthorizationInterceptor` 之前拒绝任何有效 `rsitok`（即使同时伪造管理员头）。`RSI_OPTIMIZER` 仅能读本实验 `RSI_TRAIN` 的运行详情与证据，读 `RSI_VAL`/`RSI_TEST`/他实验/`/comparison`/任何内部写接口一律先判权限返回 `403 FORBIDDEN`；`/queue` 只对 `RSI_RUNNER` 开放。
5. **实验状态机与单活跃槽位**：9 态 `executionStatus`，统一迁移表；`QUEUED → RUNNING` 在事务内按「锁活跃集合 → 锁本实验行 → 计数 < `paper-agent.rsi.max-active-experiments`」判定，满员 `409 RSI_EXPERIMENT_SLOT_BUSY` 且保持 `QUEUED`；取消保留已完成轮次、候选、结果与 S3 证据；`CANCELLING → CANCELLED` 由子运行收尾 + Runner 确认或 `paper-agent.rsi.cancel-fallback-seconds`（默认 30s）兜底，查询/详情/定时任务惰性推进。
6. **Worker 领取隔离与 Compose**：`ClaimRequest.claimPurposes` 默认 `["REGRESSION"]`、显式空/非法 `422 INVALID_RUN_PURPOSE`，`run_purpose IN (...)` 同时作用于候选扫描、耗尽扫描与原子 `markClaimed`；`WORKER_CLAIM_PURPOSES` 配置；`benchmark-worker-rsi` 服务在 `sandbox-net` 只声明 `model-relay-rsi` 别名，常规 Worker 保留 `model-relay`，两个队列互不饿死；候选运行在 R05 挂载落地前以逐例 `INFRA_ERROR`（`CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED`）占位。
7. **维护台只读接入**：Host 代理白名单加 `/rsi-experiments`（不代理 `/internal/v1/rsi/**`）；「反馈与 RSI」页签去掉 `INITIAL_RSI_EXPERIMENTS` 假数据与「采用/回退/本地假创建」，改读真实列表/详情并 3s 条件轮询；「评测运行」页签固定 `runPurpose=REGRESSION`。

**MVP 范围**：US1（三集准入 + 幂等创建 + 查询）→ US2（内部受理 + schemaVersion 2 清单 + 公开零回归）→ US3（令牌与权限矩阵）→ US4（状态机/取消/轮次）→ US5（Worker 队列隔离 + Compose）→ US6（维护台只读）→ US7（V004 迁移与真实 MySQL 8.4 验证）。US1–US3 是本批安全底线的核心。

## Technical Context

| 项 | 锁定值（均为已核实源码事实，无 NEEDS CLARIFICATION） |
| --- | --- |
| Language/Version | Java 21（Temurin `21.0.13.1+2`）、Node `v24.22.1`（nvm）、Spring Boot `4.0.0`、Maven `3.9.16`、pnpm `11.22.0`（仅构建插件时按需） |
| Primary Dependencies | `platform-app`：Spring WebMVC / Spring JDBC（`JdbcTemplate` + `PlatformTransactionManager`）/ Flyway + `flyway-mysql` + `mysql-connector-j` + H2（test）/ Jackson 3（`tools.jackson.databind`）/ `org.paperagent:model-channel`（`RuntimeProfileSupport`、`ComparisonScopeSupport`）/ AWS SDK v2 S3 2.40.0；`benchmark-worker`：`model-channel`、`sandbox-runner`、Jackson 3、AWS SDK v2 S3、JUnit 5 + AssertJ（禁止 JDBC/MySQL/Spring）；插件：无运行时第三方依赖（Cordis Host `index.js` + 纯函数客户端 bundle，`scripts/build-client.mjs` 拼接 `dist/client.js`） |
| Storage | MySQL 8.4（12 张业务表、0 FK、Flyway `V001`→`V002`→`V003`→`V004`）；H2 `MODE=MySQL` 仅 JUnit；SeaweedFS S3（`http://s3:8333`，桶 `paper-agent-evidence`，`forcePathStyle(true)`）；Redis 7 仅作唤醒通知，不作事实源；本批**不新增表、不新增存储组件** |
| Testing | JUnit 5 + MockMvc（`@SpringBootTest(classes=BenchmarkPlatformApplication.class)` + `@ActiveProfiles("test")`，管理员头 `X-Paper-Agent-User: admin` / `X-Paper-Agent-Role: ADMIN`，Worker Token `Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`）；真实 MySQL 8.4 集成测试（默认自起临时 `mysql:8.4` 容器；支持 `PAPER_AGENT_IT_MYSQL_URL` 外部模式连 `127.0.0.1:13306`）；`benchmark-worker` JUnit 5；插件 `node --test tests/plugin.test.mjs`（`node:test` + `assert/strict` + 自研 `createMockReact` + `vm.runInNewContext` 加载 `dist/client.js` + `createPlatformFetchMock`） |
| Target Platform | WSL `Ubuntu-24.04` 原生 Docker `29.10.0`（`/snap/bin/docker`）+ Compose `v5.7.2`，项目名固定 `paper-agent-bench`；平台宿主 `127.0.0.1:18080`；MySQL 宿主 `127.0.0.1:13306`；S3 宿主 `127.0.0.1:18333`；DSH Web `0.2.2-rc.5`（`/home/shenan/.local/tools/dsh-0.2.2-rc.5`） |
| Project Type | 多模块 Maven 后端（`platform-app` + `model-channel` + `sandbox-runner` + `benchmark-worker`）+ DSH Web Cordis 插件（Host 代理 + 浏览器端维护台） |
| Performance Goals | SC-005：RSI 实验列表/详情与内部 `comparison` 接口在 20 并发管理员查询下 P95 ≤ 1s、`5xx = 0`；运行/实验列表单次分页查询，无 N+1；Worker 默认 2 并发沙箱、RSI Worker 1 并发 |
| Constraints | 12 业务表 / 0 物理 FK；`frozen_manifest_json` 创建后永不 UPDATE（含状态推进、结果回写、取消、轮次更新）；`specs/008` 的 `frozen-manifest.schema.json` 与 008 既有测试零改动；`target_scope` ≤ 512 字符；`rsi_rounds` 主键 `(experiment_id, round_no)`；`rsitok` 不落库、不进日志/清单/证据；`PAPER_AGENT_RSI_TOKEN_SECRET` 只经环境变量/gitignored `deploy/compose/.env` 注入；不执行 `down -v`/`prune`/删除容器，不碰 `grokcli-2api*`、`vendor/dsh/`、`workers/rsi/.upstream/` |
| Scale/Scope | 单活跃实验默认 1（可配）；三集几十至百余题；实验列表 `limit` 默认 50、最大 200；`rsi_rounds` 每实验 `1..maxRounds`；R04 不执行 Policy/多轮循环（R05/R06 范围） |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 章程原则 | 核对结论 | 落实方式 |
| --- | --- | --- |
| I. 需求可验收 | PASS | `spec.md` 的 12 项 FR、5 项 SC、UC-01～UC-07 全部映射到 `tasks.md` 的 US1–US7 与最终验证阶段；每条验收都有可执行命令/可观察响应（`quickstart.md`、`verification-report.md`）。 |
| II. 改动围绕需求 | PASS | 复用 008 的 `AdminAuthorizationInterceptor`、`WorkerAuthorizationInterceptor`、`ApiException`/`GlobalExceptionHandler`（已支持 `extensions`）、`CanonicalJson`、`BenchmarkRunMetrics`、`BenchmarkRunRequestSupport.normalizeIdempotencyKey`、`BenchmarkSuiteRepository`/`BenchmarkCaseRepository`/`AgentRepository`/`ModelDeploymentService.requireUsableForCloudRun`、`RuntimeProfileSupport`/`ComparisonScopeSupport`、`FrozenManifestBuilder.redactEndpointPolicy`、`BenchmarkRunService.evidence`、`BenchmarkRunRepository` 的租约/epoch/keyset 模式、`packages/dsh-benchmark` 既有代理与 `--dsw-*` 组件；只新增 1 个 Flyway 增量脚本与若干 RSI 专属类，不引入新框架、新表、新存储。 |
| III. 验证覆盖受影响的行为 | PASS | H2 API 契约/状态机/幂等/权限矩阵/并发测试 + 真实 MySQL 8.4 迁移（V001–V003 历史数据 → V004）与并发槽位测试 + Worker 单测（`claimPurposes`、候选占位）+ 插件 `node --test`（代理/只读/轮询/防混）+ Compose 全栈 UC-03/UC-06 + DSH Web 真实入口浏览器验收 + 20 并发性能检查；008 既有测试全量回归。 |

*Gates*: Phase 0 与 Phase 1 后均 PASS，无章程违规项，`Complexity Tracking` 无需填写。

## User Stories 与 FR / UC 覆盖映射

`spec.md` 按 FR 组织、§6 按 UC 组织；本计划归并为 7 个可独立验收的用户故事（P1 为安全底线与 MVP，P2 为隔离运行与真实入口）：

| Story | 名称 | 优先级 | 覆盖 FR | 覆盖 UC | 独立可测标准 |
| --- | --- | --- | --- | --- | --- |
| US1 | 管理员创建 RSI 实验：三集准入、`caseKey` 互斥、预算硬预留与幂等 | P1 | FR-001, FR-002, FR-003, FR-004（创建/查询部分） | UC-01 | `POST/GET /api/v1/admin/rsi-experiments` 的 `202/200/409/422`、`overlappingCaseKeys`、`hardReserveTestCases=2*testCount`、`minRequiredCaseExecutions`、幂等命中不新增行；非法请求 0 脏行；`status` 派生与 `selectedCandidate:null` |
| US2 | 内部受理 RSI 运行：用途推导、主体归属、`schemaVersion: 2` 清单与公开零回归 | P1 | FR-006, FR-007 | UC-02 | `POST /internal/v1/rsi/runs` 写全四列与派生 `runPurpose`（忽略客户端伪造）、候选登记/摘要校验、预插 `NOT_RUN`、清单 18 键且哈希不变；公开 `POST /benchmark-runs` 与 `rerun` 对 RSI 仍 `422 AGENT_SUITE_INCOMPATIBLE`；008 测试全绿 |
| US3 | `rsitok` 凭证签发、权限矩阵与优化器证据隔离 | P1 | FR-009, FR-010, FR-011（只读视图/队列） | UC-04 | 令牌签发/过期/篡改/密钥关闭；`RSI_OPTIMIZER` 越权（本实验 VAL/TEST、他实验、`/comparison`、内部写、`/api/v1/admin/**` 含伪造头）全部 `403 FORBIDDEN` 且 403 先于证据读取；优化器上下文无验证/测试 `caseIds`/`prompt`/`expectation`/`rubric`；审计日志 0 越权 200 |
| US4 | 9 态状态机、单活跃槽位、取消级联与惰性收敛、轮次登记 | P1 | FR-005, FR-011（queue/status/rounds） | UC-05 | 合法迁移与 `409 INVALID_RSI_TRANSITION`；满员 `409 RSI_EXPERIMENT_SLOT_BUSY` 保持 `QUEUED`；`QUEUED` 取消立即 `CANCELLED` 并级联；`RUNNING` 取消 → `CANCELLING` → 子运行收尾 + 确认/超时 → `CANCELLED`；终态重复取消 `200` 不改库；`summary` 合并保留 `frozen`；轮次 `201/200/409` |
| US5 | Worker `claimPurposes` 队列隔离、RSI Worker 配置与 Compose relay 别名隔离 | P2 | FR-008 | UC-03 | 省略/默认只领 `REGRESSION`；空/非法 `422 INVALID_RUN_PURPOSE`；常规 Worker 误领/改租约 RSI 数为 0；RSI Worker 只领 `RSI_*` 并跑完基线沙箱回写五态与 S3 证据；`benchmark-worker-rsi` 仅声明 `model-relay-rsi`；候选占位 `INFRA_ERROR` |
| US6 | 维护台代理白名单、RSI 页签去假数据与只读边界、「评测运行」防混 | P2 | FR-012 | UC-06 | 代理 `/rsi-experiments` 200、穿越/内部路径 404 且上游 0 次触达；RSI 列表/详情来自后端真实数据、无 `RSI-108/109`、无采用/回退/本地假创建；F5 恢复；非终态 3s 轮询并清理 timer；`benchmark-runs` 请求带 `runPurpose=REGRESSION` |
| US7 | V004 迁移与 V001–V004 历史数据兼容（真实 MySQL 8.4 + H2） | P2 | FR-001～FR-005 的数据层前提 | UC-07 | 升级库与空库均迁到 V004；12 表/0 FK；新列与唯一索引存在；迁移前普通运行四列与 `frozen_manifest_json` SHA-256 不变；`mvn verify` 全绿 |

## Architecture & Key Decisions

完整决策、已核实源码事实、规格 vs 代码差异见 [research.md](./research.md)。核心契约索引：

- [contracts/rsi-admin-api.md](./contracts/rsi-admin-api.md) — 管理员实验/取消/令牌/子运行接口字段、状态码、错误码
- [contracts/rsi-internal-api.md](./contracts/rsi-internal-api.md) — `/internal/v1/rsi/**` 全部端点、角色裁剪视图、权限矩阵、错误优先级
- [contracts/rsi-token-auth.md](./contracts/rsi-token-auth.md) — `rsitok` 格式/签名/校验/拦截器接入/审计日志
- [contracts/rsi-frozen-manifest.schema.json](./contracts/rsi-frozen-manifest.schema.json) — `schemaVersion: 2` RSI 冻结清单 JSON Schema（Draft 2020-12，`additionalProperties: false`）
- [contracts/rsi-worker-claim.md](./contracts/rsi-worker-claim.md) — `claimPurposes` 语义/SQL 条件、Worker 配置、候选占位、Compose 服务与 relay 别名
- [contracts/rsi-frontend.md](./contracts/rsi-frontend.md) — Host 代理、前端函数/状态/轮询/只读 UI 与测试设计
- [data-model.md](./data-model.md) — V004 精确 DDL、`rsi_experiments`/`rsi_rounds` 字段约束、`benchmark_runs` 合法组合矩阵、状态机与指针约束
- [quickstart.md](./quickstart.md) — WSL 原生终端验收命令与预期结果

### 1. 模块分工与实现顺序建议

依赖顺序（与 lead 指示一致，括号内为可并行窗口）：

```text
Phase 1 Setup：V004 DDL + application*.yml 属性 + .env.example（互不依赖，可并行）
  └─ Phase 2 Foundational：RunRecord/BenchmarkRunRepository 扩展、状态机纯类、请求校验纯类、
                              schemaVersion 2 清单构造器、rsitok 服务/拦截器/WebConfig、两个 RSI Repository、DTO records
       ├─ US1 管理员创建/查询（RsiExperimentService.create/list/get + RsiExperimentController POST/GET）
       ├─ US2 内部运行受理（RsiRunService.createRun + InternalRsiController POST /runs + 008 baseView/list/rerun 修正）
       ├─ US3 令牌签发 + 权限矩阵只读接口（依赖 US2 的 RunDetail 组装，可与 US1 并行）
       ├─ US4 状态机/取消/轮次/队列（依赖 US1 的 Service/Repository，可与 US2 并行开发，但 RsiExperimentService/Controller 串行合并）
       ├─ US5 Worker claimPurposes + Compose（Java 侧依赖 Foundational 的 Repository SQL；Worker/Compose 可与 US1–US4 并行）
       └─ US6 插件代理 + 前端只读（可与全部后端并行，契约见 contracts/rsi-admin-api.md + rsi-frontend.md）
  └─ US7 真实 MySQL 8.4 集成测试（依赖 US1/US2/US4 代码落盘）
  └─ Polish：verification-assets 脚本、Compose E2E、DSH Web 浏览器验收、性能、文档同步、verification-report.md
```

| 层 | 新增/修改类（实现落盘目标） | 职责 |
| --- | --- | --- |
| `db/schema` | `V004__rsi_experiment_policy_and_idempotency.sql`（新） | 8 列 + 1 唯一索引；不建表、不加 FK |
| `domain` | `CreateRsiExperimentRequest`、`RsiTargetScope`、`RsiBudget`、`RsiExperimentView`、`RsiRoundView`、`RsiRunSummary`、`RsiRunDetail`、`RsiCaseResult`、`RsiComparisonView`、`RsiRunnerExperimentView`、`RsiOptimizerExperimentView`、`RsiStatusRequest`、`RsiRoundUpsertRequest`、`RsiInternalRunRequest`、`RsiTokenRequest`、`RsiTokenResponse`（新 records）；`RunRecord`（改，追加 RSI 四列）；`RunSummary.ClaimRequest`（改，加 `claimPurposes`） | 请求/响应 DTO 与行映射 |
| `security` | `RsiPrincipal`（新 record）、`RsiTokenAuthorizationInterceptor`（新）、`RsiCredentialGuardInterceptor`（新）；`WebConfig`（改，注册两个拦截器）；`AdminAuthorizationInterceptor`/`WorkerAuthorizationInterceptor`（**不改**） | `rsitok` 认证与管理员路径凭证隔离 |
| `service` | `RsiTokenService`、`RsiExperimentStateMachine`、`RsiRequestSupport`、`RsiFrozenManifestBuilder`、`RsiExperimentService`、`RsiRunService`、`RsiAccessAudit`（新）；`BenchmarkRunService`（改：`baseView`/`list`/`rerun`/`claim`）；`BenchmarkRunRequestSupport`（复用 `normalizeIdempotencyKey`/`CanonicalJson`，不改签名） | 业务规则、状态机、清单构造、权限裁决、审计 |
| `repository` | `RsiExperimentRepository`、`RsiRoundRepository`（新）；`BenchmarkRunRepository`（改：四列读写、`insertRsi`、按实验查询、usage/未收尾计数、级联取消、claim `run_purpose IN`） | 参数化 SQL，禁止字符串拼接用户值；所有 UPDATE 不含 `frozen_manifest_json` |
| `web` | `RsiExperimentController`（新，`/api/v1/admin/rsi-experiments`）、`InternalRsiController`（新，`/internal/v1/rsi`）；`BenchmarkRunController`（改：list 增 `runPurpose` 参数）；`ApiException`/`GlobalExceptionHandler`（**不改**，已支持 `extensions`） | 路由、状态码、`application/problem+json` |
| `config` | `RsiCoordinationConfiguration`（新，`@Scheduled` 触发 `sweepCancellingExperiments`）；`application.yml`/`application-test.yml`（改，追加 `paper-agent.rsi.*`）；`RunCoordinationConfiguration`（不改） | 调度与配置映射 |
| `benchmark-worker` | `WorkerConfig`（改：`claimPurposes`）、`WorkerApiClient`（改：claim 重载）、`PlatformGateway`（改：default 4 参重载）、`WorkerScheduler`（改：透传 purposes）、`WorkerRunExecutor`（改：候选占位分支）；`SandboxRunner`/`model-channel`（不改） | 队列隔离、候选占位 |
| `deploy/compose` | `docker-compose.eval.yml`（改：`benchmark-worker-rsi`、常规 Worker 显式 `WORKER_CLAIM_PURPOSES=REGRESSION`、`WORKER_ID` 前缀、`platform-app` 增 `PAPER_AGENT_RSI_TOKEN_SECRET`）；`docker-compose.yml`（改：platform-app 传 `PAPER_AGENT_RSI_TOKEN_SECRET`）；`docker-compose.local.yml`（按需透传）；`.env.example`（改：占位说明） | 两个队列、relay 别名隔离、密钥注入 |
| `packages/dsh-benchmark` | `index.js`（改：白名单 +`/rsi-experiments`）、`src/client/benchmark-console.js`（改：RSI 真实加载/只读详情/轮询/去假逻辑/`runPurpose=REGRESSION`）、`src/client/benchmark-data.js`（改：RSI 适配纯函数）、`tests/plugin.test.mjs`（改：代理/RSI 测试）、`dist/client.js`（`npm run build` 重生成） | 维护台只读接入 |
| `specs/009.../verification-assets/` | `seed-rsi-fixtures.py`、`verify-rsi-e2e.py`、`verify-rsi-browser.mjs`、`evidence/`、`screenshots/`（新，验证资产，不进入生产代码） | 可复现验收证据 |

### 2. 后端关键实现点（细节见 research.md / contracts）

- **`rsitok` 接入不破坏 008**：新增 `RsiTokenAuthorizationInterceptor` 仅挂 `/internal/v1/rsi/**`；新增 `RsiCredentialGuardInterceptor` 挂在 `/api/v1/admin/**` 且注册顺序在 `adminInterceptor` 之前。它只对「`Authorization: Bearer rsitok...` 且 HMAC/过期/角色校验通过」的请求直接 `403 FORBIDDEN`；无 Authorization、非 `rsitok` 前缀、签名无效/过期时一律放行给原 `AdminAuthorizer`。因此 008 所有只带 `X-Paper-Agent-User/Role` 的管理员测试行为不变。`/internal/v1/executor/**` 与 `WorkerAuthorizationInterceptor` 完全不动。
- **`rsitok` 校验顺序（`/internal/v1/rsi/**`）**：密钥为空 → `503 RSI_TOKEN_AUTH_DISABLED`（优先于一切）；否则 `Authorization` 缺失/非 `Bearer rsitok...`/签名不匹配/篡改/过期/角色非法 → `401 UNAUTHENTICATED`；通过后把 `RsiPrincipal(experimentId, role, jti, exp)` 放入 request attribute；路径/运行归属与角色权限在服务层判定，越权 `403 FORBIDDEN`。`POST /api/v1/admin/rsi-experiments/{id}/tokens` 在密钥为空时同样 `503 RSI_TOKEN_AUTH_DISABLED`。
- **实验创建幂等**：`request_digest` = `CanonicalJson.sha256(canonical(规范化创建参数，不含幂等键))`；唯一索引 `(created_by, idempotency_key)`；`TransactionTemplate` 内先查后插，捕获 `DuplicateKeyException` 回滚后重查（复用 008 的 `resolveConcurrentCreateAfterRollback` 模式）；同摘要 `200` 原实验，异摘要 `409 IDEMPOTENCY_CONFLICT`。
- **单活跃槽位并发安全**：`transitionStatus` 事务内先 `SELECT id FROM rsi_experiments WHERE execution_status IN ('RUNNING','INDEPENDENT_TESTING') AND deleted_at IS NULL FOR UPDATE`（活跃集合锁定读，读最新已提交数据并串行化并发入槽），再 `SELECT ... WHERE id=? FOR UPDATE` 锁目标行；校验 `from==QUEUED && target==RUNNING` 且活跃数 `< maxActive` 后条件更新 `UPDATE ... WHERE id=? AND execution_status='QUEUED' AND deleted_at IS NULL`。满员 `409 RSI_EXPERIMENT_SLOT_BUSY` 且不改任何列。锁顺序在所有入槽事务中一致，避免「各自锁目标行再互等」死锁。
- **取消与收敛**：`cancel` 锁实验行后按当前状态执行；级联用两条条件 UPDATE（`QUEUED → CANCELLED` 写 `finished_at`、清租约；`RUNNING → CANCELLING` 只写 `updated_at`，保留租约），`REVIEW_REQUIRED`/终态子运行不动。`CANCELLING → CANCELLED` 条件：本实验所有未删除子运行均不在 `QUEUED/RUNNING/CANCELLING`（`REVIEW_REQUIRED` 视为已收尾）且（`summary.runnerCancelConfirmedAt` 非空 或 `now ≥ summary.cancelRequestedAt + paper-agent.rsi.cancel-fallback-seconds`）。惰性触发点：管理员列表/详情/取消、内部 `GET /experiments/{id}`、`RsiCoordinationConfiguration` 每 `paper-agent.rsi.cancel-fallback-scan-ms`（默认 5000ms）。收敛前先调 `BenchmarkRunService.sweepCancelFallbacks()` 让 008 自己的子运行兜底先跑。
- **`summary` 合并**：读取原 JSON 对象 → 合并指定键 → 写回；`frozen` 子对象只增不改；取消理由/时间、`runningSince`、`runnerCancelConfirmedAt`、`lastTransitionReason` 都是顶层键。`budget_json` 与 `summary` 写入均为服务端生成，不信客户端自报派生字段。
- **`frozen_manifest_json` 不可变**：只在 `insertRsi` 的 INSERT 出现；`RsiExperimentRepository`/`RsiRoundRepository`/`BenchmarkRunRepository` 的所有 UPDATE 不得出现该列；验收测试对原始列做前后 SHA-256 比对。
- **公开 `rerun` 拒绝 RSI 源运行**：`BenchmarkRunService.rerun` 在加载 `source` 后立即判 `"REGRESSION".equals(source.runPurpose())`，否则 `422 AGENT_SUITE_INCOMPATIBLE`；复制清单逻辑不变（仅 REGRESSION 的 `schemaVersion: 1` 清单会被复制）。
- **`baseView` 修正**：008 `BenchmarkRunService.baseView` 目前把 `runPurpose` 写死为 `"REGRESSION"`，`RunRecord` 也未映射 `candidate_version/rsi_experiment_id/rsi_round_no/run_purpose`。R04 必须把四列纳入 `RunRecord` 与 `COLUMNS`/`map`，`baseView` 输出真实 `runPurpose` 并补充 `candidateVersion`/`rsiExperimentId`/`rsiRoundNo`；008 普通运行四列为 `NULL`/`'REGRESSION'`，响应不变。

### 3. 并发安全边界

- **实验创建**：唯一索引 `(created_by, idempotency_key)` 兜底并发同键；异键并发均成功落 `QUEUED`；所有校验先于 INSERT，失败 0 脏行。
- **入槽（`QUEUED → RUNNING`）**：见上；活跃数 ≤ `max-active-experiments`（默认 1），多实验并发创建不受限、并发启动恰一成功。
- **状态迁移/取消**：所有实验状态写操作在事务内对目标行 `FOR UPDATE`；非法迁移不执行任何 UPDATE；终态外迁 `409`。
- **子运行取消**：条件 UPDATE 只命中 `QUEUED`/`RUNNING`，与 008 的 claim/complete/heartbeat 的 `FOR UPDATE` 行锁互斥；已回写结果与 `frozen_manifest_json` 不被触碰。
- **运行受理**：锁实验行串行化同一实验的 `POST /runs`；幂等键作用域 `rsi:<experimentId>` 由 `uk_benchmark_runs_creator_idem` 兜底并发同键；`request_digest` 比较区分同键异参。
- **Worker 领取**：候选扫描 → 按主键升序 `FOR UPDATE` 锁定 → 内存二次校验 `run_purpose` 与状态 → 条件 `markClaimed`（含 `run_purpose IN (...)`）；`run_purpose` 条件在三条 SQL 中完全一致。
- **令牌**：无状态 HMAC，不落库；校验纯函数常量时间比较；多实例部署共享同一密钥即可互认。
- **前端轮询**：`useEffect` 仅在 `activeTab==='rsi'` 且存在非终态实验（或打开非终态详情）时建立 3s `setInterval`，依赖变化/切页/卸载清理 timer；`loadRsiExperiments` 单飞，不叠加请求。

### 4. 文件互斥（单写者，避免并行冲突）

以下文件在实现阶段**只能由一个 agent 顺序修改**；其它 agent 需要变更时先消息协调或等该文件任务完成后接手：

| 文件/目录 | 唯一写者（建议） | 说明 |
| --- | --- | --- |
| `db/schema/V004__rsi_experiment_policy_and_idempotency.sql`、`SchemaContractTest.java` | 迁移/测试基座 agent | V004 先落盘；测试只追加 V004 断言，不改既有断言 |
| `domain/RunRecord.java`、`domain/RunSummary.java`、`repository/BenchmarkRunRepository.java`、`repository/BenchmarkResultRepository.java` | 后端数据层 agent | 008 共享面；四列映射、`insertRsi`、claim `run_purpose IN`、级联/计数 SQL 都在此；**任何 UPDATE 禁碰 `frozen_manifest_json`** |
| `service/BenchmarkRunService.java`、`web/BenchmarkRunController.java`、`service/FrozenManifestBuilder.java`、`specs/008.../contracts/frozen-manifest.schema.json` | 后端数据层 agent | `baseView` 修正、`list` 增 `runPurpose`、`rerun` 拒绝 RSI、`claim` 校验；`FrozenManifestBuilder` 与 008 schema **不改** |
| `service/RsiExperimentService.java`、`service/RsiRunService.java`、`service/RsiFrozenManifestBuilder.java`、`service/RsiRequestSupport.java`、`service/RsiExperimentStateMachine.java`、`web/RsiExperimentController.java`、`web/InternalRsiController.java` | 后端业务层 agent | 同一服务/控制器文件跨 US1/US2/US3/US4 被顺序追加方法，**不可按故事拆给不同 agent 并行写** |
| `security/RsiPrincipal.java`、`service/RsiTokenService.java`、`security/RsiTokenAuthorizationInterceptor.java`、`security/RsiCredentialGuardInterceptor.java`、`service/RsiAccessAudit.java`、`config/WebConfig.java` | 后端安全 agent | 拦截器顺序与 008 零回归在此；其它 agent 不改 `WebConfig` |
| `repository/RsiExperimentRepository.java`、`repository/RsiRoundRepository.java` | 后端数据层 agent | 与 `RsiExperimentService` 同属一个写者时最安全；若拆分，先冻结 SQL 契约再并行 |
| `benchmark-worker/**` | Worker agent | `WorkerConfig`/`WorkerApiClient`/`PlatformGateway`/`WorkerScheduler`/`WorkerRunExecutor` + 对应测试；不改 `SandboxRunner`/`model-channel` |
| `deploy/compose/**`、`.env.example` | Compose agent | `docker-compose.eval.yml`、`docker-compose.yml`、`docker-compose.local.yml`、`.env.example`；不改 `model-stub/server.mjs`、不碰 `deploy/compose/.env` 真实密钥 |
| `packages/dsh-benchmark/**`（`index.js`、`src/client/*`、`tests/plugin.test.mjs`、`dist/client.js`） | 前端 agent | 代理白名单 + 维护台；改完 `npm run build` 重生成 `dist/client.js` |
| `specs/009.../**`、`verification-report.md`、`docs/design/database-design.md`、`openspec/.../api.md` | lead / 文档 agent（验收阶段） | 本轮只写 `specs/009` 规划产物；文档同步在实现验收时做；**不改 `spec.md`** |

**可并行的安全分组（不同 agent 同时开工互不冲突）**：

- **组 A（后端核心，单 agent 串行）**：`RunRecord`/`RunSummary`/`BenchmarkRunRepository`/`BenchmarkRunService`/`BenchmarkRunController` + 全部 `Rsi*` 服务/控制器/Repository/安全类（文件重叠最多，建议一个 agent 按 US1→US2→US3→US4 顺序做；若必须拆分，先完成 Foundational 再按「数据层 vs 业务层」两写者并在接口冻结后合并）。
- **组 B（Worker，独立 agent，可并行）**：`benchmark-worker/**` + `WorkerConfigTest`/`WorkerApiClientTest`/`WorkerOrchestrationTest`；与组 A 仅通过 `contracts/rsi-worker-claim.md` 和 `ClaimRequest` JSON 契约耦合。
- **组 C（Compose，独立 agent，可并行）**：`deploy/compose/docker-compose.eval.yml`、`docker-compose.yml`、`.env.example`；与组 B 约定服务名/环境变量/别名（见契约）。
- **组 D（前端插件，独立 agent，可并行）**：`packages/dsh-benchmark/**`；只依赖 `contracts/rsi-admin-api.md` 的响应字段与 `rsi-frontend.md`。
- **组 E（真实 MySQL 集成测试 + 验证资产，独立 agent，可在组 A 落盘后并行）**：`src/test/java/.../integration/RsiMySqlIntegrationTest.java`、`specs/009.../verification-assets/**`；不改生产代码（发现缺陷回报给组 A/组 B 修复）。
- **组 F（文档同步，验收阶段）**：`docs/design/database-design.md`、`openspec/changes/.../api.md`、`verification-report.md`；不碰源码。

> 注意：`application.yml`/`application-test.yml`（Setup，组 A）与 `SchemaContractTest`（组 A）在 Foundational 前完成；`RsiExperimentController`/`InternalRsiController` 的方法按 US1→US2→US3→US4 顺序追加，不能由多个 agent 同时编辑。

## Project Structure

### Documentation (this feature)

```text
specs/009-rsi-splits-evidence-isolation/
├── spec.md                                   # 已有（最高依据；本轮不改）
├── plan.md                                   # 本文件
├── research.md                               # Phase 0：已核实源码事实、规格 vs 代码差异、技术决策
├── data-model.md                             # Phase 1：V004 DDL、字段约束、组合矩阵、状态机/指针约束
├── quickstart.md                             # Phase 1：WSL 原生验收命令与预期结果
├── contracts/
│   ├── rsi-admin-api.md                      # 管理员接口契约
│   ├── rsi-internal-api.md                   # /internal/v1/rsi/** 接口与权限矩阵
│   ├── rsi-token-auth.md                     # rsitok 格式/签名/拦截器/审计
│   ├── rsi-frozen-manifest.schema.json       # schemaVersion: 2 冻结清单 JSON Schema（Draft 2020-12）
│   ├── rsi-worker-claim.md                   # claimPurposes、Worker 配置、候选占位、Compose 隔离
│   └── rsi-frontend.md                       # Host 代理、维护台只读接入与测试
├── tasks.md                                  # $speckit-tasks 产出（全部未勾选）
├── verification-assets/                      # 实现/验收阶段产出（本规划阶段不创建）
│   ├── seed-rsi-fixtures.py
│   ├── verify-rsi-e2e.py
│   ├── verify-rsi-browser.mjs
│   ├── evidence/
│   └── screenshots/
└── verification-report.md                    # 实现验收后产出
```

### Source Code (repository root，实现落盘目标，本轮不创建/不修改)

```text
db/schema/
├── V001__initial_schema.sql                  # 已有（不改）
├── V002__seed_bootstrap.sql                  # 已有（不改）
├── V003__benchmark_run_coordination.sql      # 已有（不改）
└── V004__rsi_experiment_policy_and_idempotency.sql   # 新增

services/benchmark-platform/
├── pom.xml                                   # 已有（不改；无新模块/新依赖）
├── platform-app/src/main/java/org/paperagent/platform/
│   ├── config/WebConfig.java                 # 改：注册 rsiTokenInterceptor 与 rsiCredentialGuard
│   ├── config/RsiCoordinationConfiguration.java   # 新增：@Scheduled 触发 sweepCancellingExperiments
│   ├── config/RunCoordinationConfiguration.java   # 不改
│   ├── security/RsiPrincipal.java            # 新增
│   ├── security/RsiTokenAuthorizationInterceptor.java   # 新增
│   ├── security/RsiCredentialGuardInterceptor.java      # 新增
│   ├── security/AdminAuthorizationInterceptor.java / WorkerAuthorizationInterceptor.java # 不改
│   ├── domain/RunRecord.java                 # 改：追加 candidateVersion/rsiExperimentId/rsiRoundNo/runPurpose
│   ├── domain/RunSummary.java                # 改：ClaimRequest 增 claimPurposes
│   ├── domain/CreateRsiExperimentRequest.java、RsiTargetScope.java、RsiBudget.java、RsiExperimentView.java、
│   │   RsiRoundView.java、RsiRunSummary.java、RsiRunDetail.java、RsiCaseResult.java、RsiComparisonView.java、
│   │   RsiRunnerExperimentView.java、RsiOptimizerExperimentView.java、RsiStatusRequest.java、
│   │   RsiRoundUpsertRequest.java、RsiInternalRunRequest.java、RsiTokenRequest.java、RsiTokenResponse.java   # 新增
│   ├── repository/BenchmarkRunRepository.java     # 改：四列映射、insertRsi、按实验查询、usage/未收尾计数、级联取消、claim purposes SQL
│   ├── repository/RsiExperimentRepository.java    # 新增
│   ├── repository/RsiRoundRepository.java         # 新增
│   ├── service/RsiTokenService.java               # 新增
│   ├── service/RsiAccessAudit.java                # 新增
│   ├── service/RsiExperimentStateMachine.java     # 新增（纯类）
│   ├── service/RsiRequestSupport.java             # 新增（纯类）
│   ├── service/RsiFrozenManifestBuilder.java      # 新增（纯类）
│   ├── service/RsiExperimentService.java          # 新增
│   ├── service/RsiRunService.java                 # 新增
│   ├── service/BenchmarkRunService.java           # 改：baseView/list/rerun/claim
│   ├── web/RsiExperimentController.java           # 新增（/api/v1/admin/rsi-experiments）
│   ├── web/InternalRsiController.java             # 新增（/internal/v1/rsi）
│   ├── web/BenchmarkRunController.java            # 改：list 增 runPurpose 参数
│   └── web/ApiException.java / GlobalExceptionHandler.java / ProblemJsonWriter.java  # 不改（已支持 extensions / problem+json）
├── platform-app/src/main/resources/application.yml、application-test.yml   # 改：追加 paper-agent.rsi.*
├── platform-app/src/test/java/org/paperagent/platform/
│   ├── config/SchemaContractTest.java             # 改：追加 V004 断言
│   ├── web/RsiApiTestSupport.java                 # 新增：测试夹具（发布/模型/用例/三集/令牌）
│   ├── web/RsiExperimentCreateApiTest.java        # 新增（US1）
│   ├── web/RsiExperimentQueryApiTest.java         # 新增（US1）
│   ├── web/RsiRunAdmissionApiTest.java            # 新增（US2）
│   ├── web/RsiAuthorizationApiTest.java           # 新增（US3）
│   ├── web/RsiTokenDisabledApiTest.java           # 新增（US3）
│   ├── web/RsiExperimentLifecycleApiTest.java     # 新增（US4）
│   ├── web/ClaimPurposesApiTest.java              # 新增（US5）
│   ├── service/RsiExperimentStateMachineTest.java # 新增
│   ├── service/RsiRequestSupportTest.java         # 新增
│   ├── service/RsiFrozenManifestBuilderTest.java  # 新增
│   ├── service/RsiTokenServiceTest.java           # 新增
│   └── integration/RsiMySqlIntegrationTest.java   # 新增（US7）
├── benchmark-worker/src/main/java/org/paperagent/worker/
│   ├── WorkerConfig.java                     # 改：claimPurposes
│   ├── WorkerApiClient.java                  # 改：claim(..., claimPurposes) 重载
│   ├── PlatformGateway.java                  # 改：4 参 default 重载
│   ├── WorkerScheduler.java                  # 改：透传 claimPurposes
│   └── WorkerRunExecutor.java                # 改：候选占位 INFRA_ERROR 分支
└── benchmark-worker/src/test/java/org/paperagent/worker/
    ├── WorkerConfigTest.java                 # 新增
    ├── WorkerApiClientTest.java              # 改：claimPurposes 请求体断言
    └── WorkerOrchestrationTest.java          # 改：候选占位、透传断言

deploy/compose/
├── docker-compose.yml                        # 改：platform-app environment 增 PAPER_AGENT_RSI_TOKEN_SECRET
├── docker-compose.eval.yml                   # 改：benchmark-worker-rsi、两个 Worker 的 claimPurposes/WORKER_ID、platform-app 密钥
├── docker-compose.local.yml                  # 按需：透传 PAPER_AGENT_RSI_TOKEN_SECRET
├── .env.example                              # 改：PAPER_AGENT_RSI_TOKEN_SECRET= 占位与说明
└── .env                                      # 已有 gitignored；验收时由主控注入本地随机密钥（不提交、不在文档写真实值）

packages/dsh-benchmark/
├── index.js                                  # 改：PLATFORM_PROXY_PATHS + '/rsi-experiments'
├── src/client/benchmark-console.js           # 改：RSI 真实加载/只读详情/轮询/去假逻辑/runPurpose=REGRESSION
├── src/client/benchmark-data.js              # 改：adaptPlatformRsiExperiment 等纯函数
├── tests/plugin.test.mjs                     # 改：代理/RSI/防混测试
└── dist/client.js                            # 由 npm run build 重生成

docs/design/database-design.md                 # 验收时同步 §4.7/§4.11/§4.12/§7（实现阶段任务）
openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md  # 验收时同步 RSI 段
```

**Structure Decision**: 沿用现有「单 Spring Boot 多模块 Maven 后端（Spring JDBC，无 ORM）+ 独立 `benchmark-worker` 普通 Java 进程 + DSH Cordis 插件」结构。RSI 能力全部作为 `platform-app` 内的新类 + `benchmark-worker` 的配置/分支扩展落地；不新增 Maven 模块、不新增数据库表、不新增框架或 ORM，不修改 `vendor/dsh/`、`workers/rsi/.upstream/`、`SandboxRunner`、`model-channel` 与 008 契约。

## Complexity Tracking

无 Constitution Check 违规项，本节留空。
