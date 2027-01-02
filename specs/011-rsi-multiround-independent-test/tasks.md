# Tasks: 多轮 RSI 与独立测试（R06 / paper-agent-benchmark-platform）

**Input**: Design documents from `/specs/011-rsi-multiround-independent-test/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)
**Tests**: 本规格明确要求 ARSI Runtime Policy/契约加载测试、DEC-05 八种组合单测、JUnit 5 + H2 + 真实 MySQL 8.4 集成测试、Node 单测、插件 `npm run check` / `node --test`、AC-M6-03 哨兵审计与 DSH Web 浏览器验收，故各阶段均含测试任务。

## User Story 与 FR 映射（与 [plan.md](./plan.md) 一致）

| Story | 名称 | 优先级 | 覆盖 FR / UC |
| --- | --- | --- | --- |
| US1 | Policy 结构、DEC-05 选择器与纯函数判定 | P1 | FR-004, FR-006；UC-01, UC-02 |
| US2 | 平台 /rounds/persist 与 /finalize 单事务收尾及实时对照查询 | P1 | FR-004, FR-005, FR-010, FR-011；UC-03, UC-04 |
| US3 | rsi-runner 队列调度、实验工作区与环境隔离执行 | P1 | FR-001, FR-002, FR-003, FR-006, FR-007, FR-008, FR-009；UC-03, UC-04, UC-06 |
| US4 | 维护台「反馈与 RSI」只读多轮与独立测试视图 | P2 | FR-012；UC-07 |
| US5 | 完整验收、防泄漏审计与 verification-report.md | P2 | SC-001～SC-006；UC-03～UC-07 |

**字段约束引用规则**：所有 [data-model.md](./data-model.md) 中的 Entity.field 约束均在至少一个实现任务（非纯测试任务）中显式引用；任务描述不重复抄写约束值，以 [data-model.md](./data-model.md) 为唯一权威。

**前置依赖（R04 / R05）**：R04（[009](../009-rsi-splits-evidence-isolation/spec.md)）的 `GET /internal/v1/rsi/queue`、`usage.usedCaseExecutions`、`/comparison` 字段、`rsitok` 权限矩阵与管理员接口，以及 R05（[010](../010-rsi-candidate-evaluation/spec.md)）的 `evaluator.paper-benchmark`、`buildTargetSchema`、`verifyCandidateDiff`、Bundle 上传/挂载与 `context.facts` 游标必须先完成；Phase 2 的「纯函数先行分组」不依赖 R05，可并行开发。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 新增 rsi-runner 构建/部署骨架与配置占位，不改根 .dockerignore、不动上游只读目录

- [x] T001 [P] 创建 workers/rsi/Dockerfile（以 workers/rsi 为 build context 的多阶段构建：node:24.22.1-bookworm-slim，COPY .upstream/arsi-source/dist + package.json + pnpm-lock.yaml + pnpm-workspace.yaml + node_modules 到 /app/arsi，构建期 import 自检与 arsi.version 校验，运行阶段 COPY src/lib/proposer.md/package.json 到 /app/rsi-runner，建 /app/.work 与非 root 用户；细节见 plan.md §4）
- [x] T002 [P] 创建 workers/rsi/.dockerignore（排除 .work、.upstream/arsi-source/.git/src/tests/web/examples/docs/.github、*.log；放行 .upstream/arsi-source/dist、package.json、pnpm-lock.yaml、pnpm-workspace.yaml、node_modules）
- [x] T003 [P] 创建 workers/rsi/package.json（type=module、engines.node >=24.22.1 <25、scripts.test = node --test tests/*.test.mjs、scripts.validate = node validate.mjs；不安装新依赖，复用 .upstream/arsi-source/node_modules）
- [x] T004 [P] 创建 deploy/compose/docker-compose.rsi.yml（服务 rsi-runner：build.context ../../workers/rsi、restart unless-stopped、仅 platform-net、无 docker.sock、无 PAPER_AGENT_WORKER_TOKEN/管理员头、挂命名卷 rsi-runner-work 到 /app/.work、环境变量 PAPER_AGENT_PLATFORM_URL/PAPER_AGENT_RSI_TOKEN_SECRET/OPTIMIZER_MODEL/OPTIMIZER_ENDPOINT/OPTIMIZER_API_KEY/RSI_RUNNER_POLL_INTERVAL_MS=5000/RSI_RUNNER_CONCURRENCY=1；platform-app 透传 PAPER_AGENT_RSI_TOKEN_SECRET）
- [x] T005 [P] 在 deploy/compose/.env.example 追加 PAPER_AGENT_RSI_TOKEN_SECRET、OPTIMIZER_MODEL、OPTIMIZER_ENDPOINT、OPTIMIZER_API_KEY、RSI_RUNNER_POLL_INTERVAL_MS、RSI_RUNNER_CONCURRENCY 占位说明（真实值只放 gitignore 的 .env）
- [x] T006 [P] 核对 R04 已在 deploy/compose/docker-compose.eval.yml 配置 benchmark-worker-rsi（WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST、沙箱并发 1、model-relay-rsi 别名），缺失则按 009 §2.1 补齐且不改常规 benchmark-worker 的 model-relay 别名

**Checkpoint**: 构建上下文与 Compose 覆盖文件就绪，可按 quickstart.md §3 构建 rsi-runner 镜像

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 纯函数先行分组（可先于 R05 并行开发）+ Java/Node 基座；**所有用户故事开始前必须完成**

### 纯函数先行分组（不依赖 R05，安全文件集，可并行开发）

- [x] T007 [P] 创建 workers/rsi/lib/token-store.mjs（每实验 worker 进程内 Map：setRunnerToken/getRunnerToken/deleteRunnerToken，不落盘不打印日志，仅按 config.experimentId 返回）
- [x] T008 [P] 创建 workers/rsi/src/rsitok.mjs（按 R04 HMAC 格式在本地为指定 experimentId 签发 RSI_RUNNER/RSI_OPTIMIZER 短期令牌与过半续签，令牌不落盘不打印；仅监督进程持有 PAPER_AGENT_RSI_TOKEN_SECRET）
- [x] T009 [P] 创建 workers/rsi/src/core/contracts.mjs（从 contracts/contract-rsi-*.json 直接构造 defineContract 对象，注册顺序辅助 registerCustomOperations，复用 R05 evaluator.paper-benchmark 与上游 metricSelectorContract）
- [x] T010 [P] 创建 workers/rsi/src/core/selector-decision.mjs 纯函数（DEC-05 四项守卫、整数交叉相乘、reasonCode 优先级、regressionTolerance/guardCaseIds、规范 selector_reason 对象；字段约束见 data-model.md 的 selector_reason.reasonCode、selector_reason.accepted、selector_reason.comparisonChecks）
- [x] T011 [P] 创建 workers/rsi/src/core/budget-decision.mjs 纯函数（used + trainCount + valCount + 2×testCount <= caseExecutionLimit 与墙钟预估 2×baselineDurationMs，输出 budgetOk/reason/usedCaseExecutions/neededThisRound/hardReserveCases/remainingCases；字段约束见 contracts/contract-rsi-budget-guard.json）
- [x] T012 [P] 创建 workers/rsi/src/policy/policy.yaml（严格照 spec.md §2.1 第 3 节权威骨架，watchdog 在 recipe 顶层而非 policy；state_schema additionalProperties:false 且全部 state 键 required；步骤 ID 唯一、use 全部在 require 声明）
- [x] T013 [P] 创建 workers/rsi/src/policy/memory.yaml 与 workers/rsi/src/policy/reflection.yaml（includeSteps/excludeSteps、view: training-summary、maxMaterialBytes、targets.include、budget；四项字段约束见 spec.md §2.1 第 5 节）
- [x] T014 [P] 创建 workers/rsi/tests/selector-decision.test.mjs（覆盖 UC-02 八种组合，断言 accepted/reasonCode/regressedCaseIds/四项布尔与 10 键输出契约）
- [x] T015 [P] 创建 workers/rsi/tests/budget-decision.test.mjs（覆盖 UC-04 场景 A 的 41 预算边界与墙钟预留）
- [x] T016 [P] 创建 workers/rsi/tests/policy-structure.test.mjs（遍历 policy.yaml 全部步骤 ID 断言 memory/reflection 的 includeSteps ∪ excludeSteps 恰为全集且交集仅 train；故意改坏 use 名验证上游 undeclared dependency）

### Java / Node 基座（依赖 R04 已落盘的内部接口与状态机）

- [x] T017 核对 R04 接口与字段（GET /queue、/experiments/{id} 的 usage.usedCaseExecutions/runningSince、/runs/{runId}/comparison 的 modelFingerprint/modelParametersHash/evalImageDigest、/status、管理员创建/详情/取消）及 R05 桥接 context.facts 游标 baselineValRunId/baselineDurationMs；列出缺口并在 R04/R05 规格同步补充，不改其验收口径
- [x] T018 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/RsiExperimentRepository.java（实验行 FOR UPDATE、selected_round_no/execution_status/adoption_status/optimizer_resource/summary 条件更新；约束见 data-model.md 的 rsi_experiments.selected_round_no、rsi_experiments.execution_status、rsi_experiments.adoption_status、rsi_experiments.optimizer_resource、rsi_experiments.summary）
- [x] T019 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/RsiRoundRepository.java（按 (experiment_id, round_no) 读取与 upsert；约束见 data-model.md 的 rsi_rounds.status、rsi_rounds.parent_version、rsi_rounds.candidate_version、rsi_rounds.bundle_digest、rsi_rounds.candidate_diff、rsi_rounds.selector_reason、rsi_rounds.selector_reason_code、rsi_rounds.memory_version、rsi_rounds.reflection_version、rsi_rounds.summary）
- [x] T020 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiExperimentLifecycleService.java 骨架（注入 RsiExperimentRepository、RsiRoundRepository、BenchmarkRunRepository、BenchmarkResultRepository、BenchmarkRunMetrics；声明 persistRound/finalize 单事务方法，绝不动 agent_releases/agents 与 frozen_manifest_json）
- [x] T021 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiIndependentTestQueryService.java 骨架（实时派生 independentTest/baselineValidation/valComparison/trainRun/usage；复用 BenchmarkRunMetrics.compute）
- [x] T022 创建 workers/rsi/src/platform-client.mjs（RSI_RUNNER 令牌注入的 /internal/v1/rsi HTTP 客户端，单次超时 15s、网络瞬断重试 3 次、错误码透传、不打印令牌；覆盖 queue/experiment/status/runs/comparison/rounds/persist/finalize）

**Checkpoint**: 纯函数与基座就绪；R05 完成后可开始 US1 集成与 US2/US3 实现

---

## Phase 3: User Story 1 - Policy 结构、DEC-05 选择器与纯函数判定 (Priority: P1) 🎯 MVP

**Goal**: 锁定 ARSI 791be8e7 上 policy.paper-wikiskill 可被 Recipe.load 完整加载、五个自定义契约 digest 一致、selector.paper-dec05 精确实现 DEC-05 四项守卫与防分母投机。

**Independent Test**: 运行 node --test workers/rsi/tests/*.test.mjs 与 node workers/rsi/validate.mjs 的 UC-01/UC-02 用例，无需先跑沙箱。

### Tests for User Story 1

- [x] T023 [P] [US1] 创建 workers/rsi/tests/policy-load.test.mjs（调用 createRuntime + registerOperation + registerPolicy + Recipe.load，断言 UC-01 全部正向与负向条件、无 try/catch 步骤、契约 digest 一致；验证 watchdog:false 时宿主进程执行）
- [x] T024 [P] [US1] 创建 workers/rsi/tests/selector-paper-dec05.test.mjs（mock /comparison 返回 UC-02 八种组合，断言 10 键 output_schema、decisionRef JSON 与 reasonCode 优先级）

### Implementation for User Story 1

- [x] T025 [US1] 创建 workers/rsi/src/plugins/selector-paper-dec05.mjs（id=selector.paper-dec05，contract 直接使用上游 metricSelectorContract，configSchema additionalProperties:false；execute 读两份 Measurement 的 profile.platformRunId → /comparison → 调 core/selector-decision.mjs → context.artifacts.putJson(decision) 得 decisionRef → 返回 10 键）
- [x] T026 [P] [US1] 创建 workers/rsi/src/plugins/rsi-budget-guard.mjs（契约 contract-rsi-budget-guard.json；读 /experiments/{id} 的 usage.usedCaseExecutions 与 context.facts 游标 baselineValRunId/baselineDurationMs，调 core/budget-decision.mjs；字段约束见 data-model.md 的 rsi_experiments.budget_json）
- [x] T027 [P] [US1] 创建 workers/rsi/src/plugins/rsi-target-guard.mjs（契约 contract-rsi-target-guard.json；复用 R05 verifyCandidateDiff 与 buildTargetSchema，区分 no-change/越界/合规三分支，输出 hasEffectiveChange/candidateVersion/guardDetailCode/skipOutcomeKind/diffJson）
- [x] T028 [P] [US1] 创建 workers/rsi/src/plugins/rsi-experiment-status.mjs（契约 contract-rsi-experiment-status.json；从 token-store 取 RSI_RUNNER 令牌调 POST /status，映射 ok/executionStatus）
- [x] T029 [US1] 更新 workers/rsi/validate.mjs（按 R05 改造后使用 application.harness + evaluator.paper-benchmark，追加自定义契约注册与 policy.paper-wikiskill 加载校验；依赖 T023 通过）

**Checkpoint**: US1 独立通过（Policy 可加载、选择器 8 组合确定性通过）

---

## Phase 4: User Story 2 - 平台 /rounds/persist、/finalize 与实时对照查询 (Priority: P1)

**Goal**: 平台单事务写轮次与终态，按数据库实时判定 test_h0/test_ht 完整性与百分点差值，管理员详情返回实时 independentTest，绝不自动采用。

**Independent Test**: JUnit 5 + H2 与真实 MySQL 8.4 集成测试覆盖 UC-03/UC-04 的状态、预算、差值与零自动采用断言（contracts/rounds-persist.*.schema.json、contracts/finalize.*.schema.json、contracts/independent-test.schema.json）。

### Tests for User Story 2

- [x] T030 [P] [US2] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/service/RsiPersistRoundTest.java（覆盖 SELECTED accepted=true/false、NO_CHANGE、GUARD_REJECTED 四分支写入矩阵、422 INVALID_SELECTOR_REASON、409 ROUND_CANDIDATE_CONFLICT、终态 409；字段约束见 data-model.md §2）
- [x] T031 [P] [US2] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/service/RsiFinalizeTest.java（覆盖 bothComplete 四条件、COMPLETED/CANDIDATE_READY、COMPLETED_INCOMPLETE_TEST/NONE/testDelta=null、BUDGET_EXHAUSTED、allowFromRunning、H_T=H_0 的 0.0、零 agent_releases 写入；字段约束见 data-model.md §3、§5）
- [x] T032 [P] [US2] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/service/RsiIndependentTestQueryTest.java（覆盖实时 testDelta/valDelta、逐例 change、COMPLETED_INCOMPLETE_TEST 终态不回退警示、snapshot 与实时值分离；字段约束见 data-model.md §6）

### Implementation for User Story 2

- [x] T033 [US2] 实现 RsiExperimentLifecycleService.persistRound（注入 RsiExperimentRepository/RsiRoundRepository；按 contracts/rounds-persist.request.schema.json 校验，单事务 upsert rsi_rounds 并在 accepted=true 时更新 selected_round_no；字段约束见 data-model.md 的 rsi_rounds.status、rsi_rounds.candidate_version、rsi_rounds.selector_reason、rsi_rounds.selector_reason_code、rsi_experiments.selected_round_no）
- [x] T034 [US2] 实现 RsiExperimentLifecycleService.finalize（按 testH0RunId/testHtRunId 精确核对 RSI_TEST 归属，testOneComplete 四条件，复用 BenchmarkRunMetrics.compute 计算 valDelta/testDelta 百分点 2 位小数，写 summary.result 与 executionStatus/adoptionStatus，allowFromRunning 同事务先迁 INDEPENDENT_TESTING；字段约束见 data-model.md 的 rsi_experiments.execution_status、rsi_experiments.adoption_status、rsi_experiments.summary）
- [x] T035 [US2] 在 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/InternalRsiController.java 追加 /experiments/{id}/rounds/persist 与 /experiments/{id}/finalize 路由（仅 RSI_RUNNER 本实验令牌，application/problem+json 错误体，契约见 contracts/）
- [x] T036 [US2] 实现 RsiIndependentTestQueryService（实时派生 h0/ht/cases/testDelta/valDelta/testIncomplete/warning/snapshot；testIncomplete 时 testDelta 严格 null；字段约束见 data-model.md §6）
- [x] T037 [US2] 在 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/AdminRsiExperimentController.java 扩展 GET /rsi-experiments/{id} 详情（baselineValidation、rounds[i].valComparison/trainRun、independentTest、usage；status 派生规则不变）
- [x] T038 [US2] 在 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/config/SchemaContractTest.java 追加断言（业务表仍 12 张、FOREIGN KEY 仍 0、无 V005 迁移、frozen_manifest_json 未改）
- [x] T039 [US2] 运行 mvn -s /home/shenan/.local/tools/mvn-settings-mirror.xml -f services/benchmark-platform/pom.xml verify 并修复所有失败

**Checkpoint**: US2 独立通过（persist/finalize/详情实时派生与零自动采用均通过测试）

---

## Phase 5: User Story 3 - rsi-runner 队列调度、工作区与环境隔离执行 (Priority: P1)

**Goal**: 监督进程按 FIFO 抢占单活跃实验，为每场实验生成私有工作区与 Recipe（watchdog:false），以白名单 env 派生子进程并通过 IPC 注入内存令牌，调用 runtime.manager.run 驱动多轮循环与独立测试，处理取消/预算/孤儿收敛。

**Independent Test**: 真实 Compose（MySQL 8.4、S3、platform、benchmark-worker-rsi、rsi-runner）跑 UC-03/UC-04/UC-06，核对状态路径、轮次表、预算账本与子进程环境快照。

### Tests for User Story 3

- [x] T040 [P] [US3] 创建 workers/rsi/tests/recipe-generation.test.mjs（断言 watchdog:false、safeId 格式、三集 taskIds 为 benchmarkCaseId、allowedPaths 来自 target.yaml、runnerTokenEnv 仅键名无令牌、memory/reflection configFile 或 false）
- [x] T041 [P] [US3] 创建 workers/rsi/tests/child-env-isolation.test.mjs（断言 fork 子进程 env 白名单不含 PAPER_AGENT_RSI_TOKEN_SECRET/PAPER_AGENT_RSI_RUNNER_TOKEN/PAPER_AGENT_WORKER_TOKEN，令牌仅存在 token-store Map）

### Implementation for User Story 3

- [x] T042 [US3] 创建 workers/rsi/src/experiment-workspace.mjs（读取 /experiments/{id} 冻结上下文并二次自检三集非空两两互斥、policyId 已注册、targetScope 文件存在且 baseline bundleDigest == baseBundleDigest；生成 target.yaml/proposer.md 私有副本/memory.yaml/reflection.yaml/policy.yaml/recipe.yaml/baseline/；watchdog:false 与 watchdog 宿主执行见 plan.md §1）
- [x] T043 [US3] 创建 workers/rsi/src/plugins/rsi-persist-round.mjs（契约 contract-rsi-persist-round.json；按 SELECTED/NO_CHANGE/GUARD_REJECTED 三分支合成 selectorReason、读 context.facts 计算 memory_version/reflection_version 与 summary JSON、调 POST /rounds/persist、返回 nextIncumbentRef/nextMeasurementRef/selectedRoundNo；字段约束见 data-model.md §2、§4）
- [x] T044 [US3] 创建 workers/rsi/src/plugins/rsi-finalize.mjs（契约 contract-rsi-finalize.json；从测试 Measurement profile.platformRunId 提取 testH0RunId/testHtRunId 调 POST /finalize，映射插件输出，testDelta 用 0+testCompleted:false 标明无效；字段约束见 contracts/contract-rsi-finalize.json、data-model.md §5）
- [x] T045 [US3] 创建 workers/rsi/src/run-experiment.mjs（fork 子进程入口：接收 IPC runner-token 写入 token-store，createRuntime({ rootDirectory, homeDirectory: false, directory })，按序 registerOperation 全自定义插件 + registerPolicy + Recipe.load，调用 runtime.manager.run(recipePath, { id: 'arsi-' + platformExperimentId, signal: abortController.signal })，捕获硬预算/取消/致命异常并映射平台状态，最后 dispose）
- [x] T046 [US3] 创建 workers/rsi/src/main.mjs（监督进程：每 RSI_RUNNER_POLL_INTERVAL_MS 拉 GET /queue 按 FIFO 调 /status 抢占；200 则生成工作区并 fork run-experiment.mjs（白名单 env + IPC 令牌）；409 SLOT_BUSY/INVALID_RSI_TRANSITION 跳过；SIGTERM/管理员取消转发 IPC cancel；启动孤儿 RUNNING/INDEPENDENT_TESTING 实验级联收敛到 CANCELLED 并标 RSI_RUNNER_RESTART_NO_RESUME；不自动续跑终态；长实验过半续签内存令牌）
- [x] T047 [US3] 修改 workers/rsi/extension/index.mjs 或 R05 evaluator 模块，使 evaluator.paper-benchmark 令牌来源优先走 workers/rsi/lib/token-store.mjs（回退 process.env[runnerTokenEnv] 仅单测），与 R05 契约保持兼容
- [x] T048 [US3] 确定性候选由 `deploy/scripts/optimizer-tool-stub.mjs` 的 OpenAI SSE `tool_calls` 提议桩提供（按 `RSI_TEST_SCRIPTED_PROPOSER` 语义仅在验收启用、生产默认关闭；驱动真实 `agent.pi`/`proposer.agent` 产出 UC-03/UC-04/UC-06 脚本候选，未另建独立 `scripted-proposer.mjs`）
- [x] T049 [US3] 运行 node --test workers/rsi/tests/*.test.mjs 与 docker compose ... build rsi-runner，确认镜像构建期导出自检与 Policy 加载通过
- [x] T050 [US3] 在真实 Compose 上执行 quickstart.md §6 UC-03 主流程，验证 R1 晋级、R2 零退化拒绝、H_T=R1、testDelta 与零自动采用

**Checkpoint**: US3 独立通过（单活跃排队、多轮循环、环境隔离、独立测试与状态收尾全部打通）

---

## Phase 6: User Story 4 - 维护台「反馈与 RSI」只读多轮与独立测试视图 (Priority: P2)

**Goal**: 在 DSH Web 0.2.2-rc.5 的「反馈与 RSI」页签真实呈现多轮明细、四项判定、Memory/Reflection 版本与 H_0 vs H_T 对照，测试未完成时显示警示，不提供采用/回退按钮。

**Independent Test**: packages/dsh-benchmark 的 npm run check / node --test 与 quickstart.md §9 Chromium/Playwright 实机验收 UC-07（F5 刷新一致、控制台 0 报错、明暗主题可读）。

### Tests for User Story 4

- [x] T051 [P] [US4] 在 packages/dsh-benchmark/tests/plugin.test.mjs 追加 RSI 视图渲染单测（UC-03 两轮判定、UC-04 场景 B 警示与「未完成」、UC-06 场景 D 的 H_T=H_0 与 0.00 pt、无采用/回退按钮）

### Implementation for User Story 4

- [x] T052 [US4] 在 packages/dsh-benchmark/src/client/benchmark-console.js 的 RSI 实验列表增加展示列/徽标（policyId、轮次进度、selectedRoundNo、executionStatus 与 adoptionStatus「候选待审批（未上线）」），去掉假数据与本地假创建/采用/回退按钮
- [x] T053 [US4] 在 packages/dsh-benchmark/src/client/benchmark-console.js 的实验详情弹窗增加冻结条件与预算区、迭代记录表（parentVersion→candidateVersion、candidate_diff 路径、selector_reason 四项判定徽标与 reasonCode、memoryVersion/reflectionVersion、训练/验证 runId 摘要）
- [x] T054 [US4] 在 packages/dsh-benchmark/src/client/benchmark-console.js 增加独立测试对照区（H_0/H_T 通过率、覆盖率、五态计数、testDelta 带符号百分点或「未完成」、顶部警示「独立测试验证未完成」、H_T=H_0 提示、逐例变化表），沿用 --dsw-* 主题、非终态 3s 轮询并清理定时器、F5 从后端恢复
- [x] T055 [US4] 运行 npm --prefix packages/dsh-benchmark run check && npm --prefix packages/dsh-benchmark test，并在浏览器完成 UC-07 截图归档到 specs/011-rsi-multiround-independent-test/verification-assets/

**Checkpoint**: US4 独立通过（维护台只读视图与浏览器验收一致）

---

## Phase 7: User Story 5 - 完整验收、防泄漏审计与 verification-report.md (Priority: P2)

**Goal**: 在真实 Compose 上完成 UC-03/UC-04/UC-05/UC-06/UC-07 与 SC-001～SC-006，产出可追溯验收报告。

**Independent Test**: 按 [quickstart.md](./quickstart.md) §5～§10 逐项执行并断言。

### Tests & Implementation for User Story 5

- [x] T056 [P] [US5] 创建 workers/rsi/src/test-fixtures/audit-canaries.py（全文检索优化器请求日志与 ARSI 证据快照中的四个 VAL/TEST 哨兵串须为 0、训练阳性对照 > 0，核对 measurementRefs 100% RSI_TRAIN 且属本实验，核对 memory_version/reflection_version 与 calls 事实一致）
- [x] T057 [P] [US5] 创建 workers/rsi/src/test-fixtures/check-child-env.mjs（断言实验子进程 process.env 键集合不含 PAPER_AGENT_RSI_TOKEN_SECRET、PAPER_AGENT_RSI_RUNNER_TOKEN 与任何 rsitok 值）
- [x] T058 [P] [US5] 创建 workers/rsi/src/test-fixtures/inject-test-interruption.sh（可重复的场景 B 故障注入与 --restore 恢复，禁止 down -v/prune 与触碰 grokcli-2api*）
- [x] T059 [US5] 执行 quickstart.md §7 UC-04 场景 A/B/C（预算硬预留 41 边界、独立测试中断 COMPLETED_INCOMPLETE_TEST/testDelta=null/警示、手动取消 CANCELLED 不续跑）
- [x] T060 [US5] 执行 quickstart.md §8 UC-05（优化器请求日志代理 + 哨兵审计 + 子进程环境快照 + RSI_OPTIMIZER 越权 403 负向探测 + 模型归因与密钥明文检查）
- [x] T061 [US5] 执行 quickstart.md §9 UC-06 场景 D/E（无晋级 H_T=H_0/0.0/同 runId；两场并发排队 E_b 保持 QUEUED 且无子运行、常规 REGRESSION 不被饿死）
- [x] T062 [US5] 创建 specs/011-rsi-multiround-independent-test/verification-report.md（记录实际命令、各项 SC 结果、哨兵/权限计数、截图清单、构建与兼容性核对、待验证项与 R21 边界声明；按 SC-006 在 breakdown.md 回填证据，5.5 保持未勾选）

**Checkpoint**: 全部 UC/SC 通过，报告归档

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: 文档、安全与整体复验

- [x] T063 [P] 更新 workers/rsi/README.md（补充 rsi-runner 构建上下文、PAPER_AGENT_RSI_TOKEN_SECRET 与 OPTIMIZER_* 环境变量、watchdog:false 与 fork 子进程隔离说明、UC 运行命令）
- [x] T064 [P] 复查 contracts/ 所有 JSON Schema 与 [data-model.md](./data-model.md) 常量一致性（reasonCode 枚举、10 键选择器输出、五个 defineContract 字段、independentTest/summary.result 口径）
- [x] T065 安全复核（日志/数据库/Prompt 无 OPTIMIZER_API_KEY 与 rsitok 明文；frozen_manifest_json SHA-256 未变；agent_releases 与 agents.active_release_id 未变；同机 grokcli-2api* 等容器未受影响）
- [x] T066 运行 quickstart.md §5 全量构建与测试（mvn verify、npm run check、npm test、node validate.mjs、node --test）并复核 quickstart.md 全流程

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖，可与 R04/R05 实现并行（只写新增文件）。
- **Foundational (Phase 2)**: T007–T016 纯函数先行分组**不依赖 R05**，可立刻并行开发；T017–T022 依赖 R04 已落盘接口与 R05 桥接游标；Phase 2 全部完成后才进入用户故事。
- **User Stories (Phase 3–7)**: US1 依赖 R05 的 evaluator.paper-benchmark 与 Phase 2；US2 依赖 R04 的控制器与状态机；US3 依赖 US1、US2 与 R05；US4 依赖 US2 详情接口与 US3 真实数据；US5 依赖 US1–US4 全部完成。
- **Polish (Phase 8)**: 依赖 US5 验收。

### User Story Dependencies

- **US1 (P1)**: 依赖 R05 + Phase 2；可先以 mock /comparison 独立测试。
- **US2 (P1)**: 依赖 R04 + Phase 2；与 US1 可并行（Java 与 Node 文件不重叠）。
- **US3 (P1)**: 依赖 US1 + US2 + R05。
- **US4 (P2)**: 依赖 US2 + US3 的真实数据。
- **US5 (P2)**: 依赖 US1–US4。

### Parallel Opportunities

- **最安全并行组 A（Phase 1 基础设施）**：T001/T002/T003/T004/T005/T006 各写独立文件，无交叉。
- **最安全并行组 B（纯函数先行，可先于 R05）**：T007、T008、T009、T010、T011、T012、T013、T014、T015、T016 全部位于 workers/rsi/{lib,src/core,src/policy,tests} 不同文件，可同时开工；实现不依赖 R05 代码或运行中的平台。
- **并行组 C（Java 后端）**：T018/T019/T030/T031/T032 不同文件；T033–T038 依赖 T018/T019 但与 Node 执行器（T042–T048）文件不重叠。
- **并行组 D（前端）**：T051–T055 仅改 packages/dsh-benchmark，可独立于 Node/Java 实现先写 UI 与单测。

---

## Parallel Example: 纯函数先行分组

```bash
# 可同时启动的独立文件任务（Phase 2 纯函数先行分组，无需 R05 完成）：
# T007 workers/rsi/lib/token-store.mjs
# T008 workers/rsi/src/rsitok.mjs
# T009 workers/rsi/src/core/contracts.mjs
# T010 workers/rsi/src/core/selector-decision.mjs
# T011 workers/rsi/src/core/budget-decision.mjs
# T012 workers/rsi/src/policy/policy.yaml
# T013 workers/rsi/src/policy/memory.yaml + reflection.yaml
# T014/T015/T016 workers/rsi/tests/*.test.mjs
```

---

## Implementation Strategy

### MVP First (US1 + US2)

1. 完成 Phase 1 Setup 与 Phase 2 纯函数先行分组（可与 R05 并行）。
2. 完成 US1（Policy 结构 + DEC-05 选择器）与 US2（/rounds/persist + /finalize + 实时对照查询），停止并用 JUnit/H2/Node 单测独立验证。
3. 再接入 US3 的 rsi-runner 与 US4 的只读视图。

### Incremental Delivery

1. Setup + Foundational → 契约与纯函数就绪。
2. US1 → 证明 Policy 与选择器 100% 确定性。
3. US2 → 证明平台持久与终态语义。
4. US3 → 证明真实多轮循环、预算硬预留、环境隔离与独立测试。
5. US4 → 证明维护台真实数据闭环。
6. US5 → 全量 UC/SC 验收与 verification-report.md。

### Parallel Team Strategy

1. 团队 A：Phase 1 + Phase 2 纯函数先行分组与 US1（Node）。
2. 团队 B：Phase 2 Java 基座 + US2（Java）。
3. 团队 C（R05 完成后）：US3 执行器与工作区、子进程隔离。
4. 团队 D：US4 维护台视图与单测（依赖 US2 详情契约即可并行开发）。

---

## Notes

- [P] 任务 = 不同文件、无依赖；[Story] 标签映射到 [spec.md](./spec.md) 用户故事/验收场景分组。
- 全部任务默认未勾选（[ ]），实施时逐条勾选并记录实际检查与结果。
- 严禁修改 `spec.md`、`vendor/dsh/`、`workers/rsi/.upstream/`、`specify/feature.json`、`checklists/` 与扩展钩子；严禁任何 git 写操作及 Docker `down -v`/`prune`，严禁操作 `grokcli-2api*` 容器。
- 代码与文档统一 LF（`\\n`）行尾；验收截图目录 `verification-assets/` 在验收时创建，规格阶段不预建空目录。
