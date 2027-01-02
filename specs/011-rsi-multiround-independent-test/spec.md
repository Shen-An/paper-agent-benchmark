# Feature Specification · 多轮 RSI 与独立测试

**Feature Directory** `specs/011-rsi-multiround-independent-test`

**Created** 2026-12-25

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R06`（对应父任务 `5.3` 的父版本继承/多轮循环/预算耗尽部分、`5.4`、`5.5` 的独立测试离线对照部分，以及 `FR-M6-05`、`FR-M6-06`、`FR-M6-07` 的离线评测与报告部分和验收用例 `AC-M6-03`、`AC-M6-04` 的离线部分）

**前置子需求** R04（三集、内部受理、凭证与状态机，见 [009](../009-rsi-splits-evidence-isolation/spec.md)）、R05（动态 Target、候选沙箱挂载与 `evaluator.paper-benchmark`、Spike 已通过，见 [010](../010-rsi-candidate-evaluation/spec.md)）、R16/R23/R03（008 运行链、007 受控模型通道、006 沙箱）。**若 R05 Spike 触发 SRS `FR-M6-07` 已预留的独立实验执行器降级方案并经用户确认，本批循环、DEC-05 守卫、预算、Memory/Reflection 权限口径与验收场景保持不变，仅把循环驱动载体从 ARSI Policy YAML 换成独立实验执行器代码。**

**关联阅读** 详细设计：[03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)（§5.2–5.4、§6.3–6.7、§7、§8、§9、§10、§11）；[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md#rsi-实验与-agent-版本采用)；[database-design.md](../../docs/design/database-design.md) §4.11–4.12。

## 1. 背景

R04 解决了三集划分、运行受理和证据权限，R05 解决了单候选改 Prompt/Skill、过 Target 护栏、进 Docker 沙箱和产出 ARSI Measurement。R06 把这些零件串成一次完整的多轮离线实验：

- 实验创建后在队列里排队，轮到后自动启动，先测基线 H0 在验证集上的表现；
- 每轮在当前父版本上跑训练集收集证据、更新版本化 Memory（可选 Reflection），由 Proposer 改出候选，过 Target/差异双检，用**同一验证集**按 DEC-05 四项守卫决定留不留；预算或轮次到顶时**优雅退出循环**，不动用给独立测试硬预留的 `2 × RSI_TEST` 预算；
- 进入 `INDEPENDENT_TESTING` 后用预留预算在同一冻结测试条件下分别盲测初始基线 `H_0` 和最终选中版本 `H_T`（若无晋级则 `H_T = H_0`），算出 `testDelta` 和逐例对照；
- 最终实验停在 `executionStatus = COMPLETED`（或预算耗尽/测试未完整完成/已取消对应的合法状态），`adoptionStatus = CANDIDATE_READY`，交维护者审阅。**本批绝不自动采用、不写 `agent_releases`、不改 `agents.active_release_id`。**

本批同时补齐「反馈与 RSI」页签的多轮迭代明细和独立测试只读对照视图，并完成 `AC-M6-03`（防泄漏与版本可溯）和 `AC-M6-04` 离线部分（R1 晋级、R2 老题退化被拒、独立测试中断、手动取消；采用/回退部分留 R21）。

## 2. 范围

### 2.1 本批交付

#### 1. 实验执行器服务与队列调度（`rsi-runner`）

- 部署形态：新增独立 Node 服务 `rsi-runner`（代码在 `workers/rsi/`，新增 `workers/rsi/Dockerfile` 多阶段构建），在沙箱外运行 ARSI Runtime 并驱动多轮实验；它**不直接拉 Docker 沙箱**（沙箱由 `benchmark-worker-rsi` 通过 008 运行链拉起），也不连接 MySQL、不持有 S3 凭证（候选包上传走 R05 平台接口由平台写 S3）。
  - Node 与包管理器版本满足锁定 ARSI `791be8e7`：Node `24.22.1`（满足 `>=24.22.1 <25`，在 Dockerfile 固定精确版本或校验 `node --version`）、pnpm `11.22.0`（`corepack enable` 后固定版本）。多阶段构建先按 `workers/rsi/arsi.version` 检出 ARSI 到 `.upstream/arsi-source` 并执行上游 `pnpm install --frozen-lockfile` 与构建生成 `dist`，运行阶段拷贝 `workers/rsi` 自有代码、动态生成的工作目录和 ARSI 运行所需依赖。绝不修改上游源码文件。
  - 新增 Compose 覆盖文件 `deploy/compose/docker-compose.rsi.yml`（与 `docker-compose.yml`、`docker-compose.local.yml`、`docker-compose.eval.yml` 叠加使用，`COMPOSE_PROJECT_NAME` 仍为 `paper-agent-bench`）：
    - 服务 `rsi-runner`：`restart: unless-stopped`，网络只接 `platform-net`（**不接 `sandbox-net`、不挂 docker.sock**）；环境变量 `PAPER_AGENT_PLATFORM_URL=http://platform-app:8080`、`PAPER_AGENT_RSI_TOKEN_SECRET=${PAPER_AGENT_RSI_TOKEN_SECRET}`（共享 HMAC 签名密钥，用于在本地为每个实验签发自包含 `rsitok`，格式与平台签发完全一致）、`OPTIMIZER_MODEL`、`OPTIMIZER_ENDPOINT`、`OPTIMIZER_API_KEY`（仅优化器使用，不传给沙箱）、`RSI_RUNNER_POLL_INTERVAL_MS`（默认 `5000`）、`RSI_RUNNER_CONCURRENCY`（默认 `1`）；不配置任何平台管理员 `X-Paper-Agent-*` 头，不挂载 `PAPER_AGENT_WORKER_TOKEN`。
    - `platform-app` 在 `docker-compose.eval.yml`（或 `.env` 透传）配置 `PAPER_AGENT_RSI_TOKEN_SECRET`（与 `rsi-runner` 使用同一值，`.env.example` 给出占位说明，真实值只放 gitignore 的 `.env`）。
- 队列发现与排队执行协议：
  - 在 R04 内部接口基础上补一个轻量队列查询接口 `GET /internal/v1/rsi/queue`（放在 R04 的 `009` 规格同步补充：任何持有效未过期 `RSI_RUNNER` `rsitok` 的调用方可读，返回 `{ items: [ { id, createdAt } ] }`，只列出 `execution_status = 'QUEUED'` 且 `deleted_at IS NULL` 的实验 ID 与创建时间，按 `created_at ASC, id ASC` 排序；不返回评测集、题目或模型细节；`RSI_OPTIMIZER` 调用返回 `403`）。
  - `rsitok` 本地签发规则补充进 R04：`rsi-runner` 持有与平台相同的 `PAPER_AGENT_RSI_TOKEN_SECRET`，可按 R04 的 `rsitok` 格式在本地为某个 `experimentId` 签发 `role = RSI_RUNNER` 或 `RSI_OPTIMIZER` 的短期令牌（TTL 默认覆盖实验最大墙钟，建议 `max(2h, budget.elapsedWallMs/1000 + 1800)` 秒，并在长实验中过半时续签内存中的令牌字符串，令牌不落盘、不打印日志）。平台 R04 拦截器只校验签名、角色、`exp` 与资源 `experimentId` 匹配，天然接受这类令牌。
  - 守护循环：每 `RSI_RUNNER_POLL_INTERVAL_MS` 拉 `GET /internal/v1/rsi/queue`，按 FIFO 顺序对每个 `QUEUED` 实验尝试启动：用该实验的 `RSI_RUNNER` 令牌调 `POST /internal/v1/rsi/experiments/{id}/status` `{ targetStatus: 'RUNNING', reason: 'Runner claimed experiment' }`：
    - 返回 `200`：抢占成功（平台事务内保证不超过 `max-active-experiments`，默认 `1`），`rsi-runner` 为该实验创建工作目录 `<workRoot>/<experimentId>/`（`/app/.work/<experimentId>/` 挂载独立命名卷 `rsi-runner-work`，跨进程重启不丢已完成的候选证据目录）并开始执行实验流程；
    - 返回 `409 RSI_EXPERIMENT_SLOT_BUSY`：说明已有其他实验在跑，跳过该实验保持 `QUEUED`，本轮不再重试（下一轮询再看）；
    - 返回 `409 INVALID_RSI_TRANSITION`（如已被管理员取消）：跳过。
  - 单进程执行隔离：`RSI_RUNNER_CONCURRENCY` 默认 `1`（一次最多跑一场本地 ARSI Runtime），与平台 `max-active-experiments=1` 对齐。实验进程内部所有步骤串行执行（Policy 不含 `foreach concurrency>1` 并发分支），保证平台轮次号、候选预登记和预算计数顺序确定。
- 实验启动前的准备工作（在 `RUNNING` 状态成功后、`baseline_val` 前完成）：
  1. 用本实验 `RSI_RUNNER` 令牌调 `GET /internal/v1/rsi/experiments/{id}` 取冻结上下文（`baseReleaseId`、`baseBundleDigest`、`targetModel`、三集 `benchmarkCaseIds`、`targetScope`、`budget`、`runtimeProfile`、`evaluatorVersionId` 等）。校验 `train`、`val`、`test` 三个 `benchmarkCaseIds` 均非空且两两交集为空（平台准入已保证，执行器二次自检）。校验实验 `policyId` 为已支持策略（本批支持 `'policy.paper-wikiskill'`，或为 Harness²/GEPA 预留注册表查找——若实验配置了本 `rsi-runner` 未注册的策略 ID，立即调内部状态接口把实验置 `FAILED`，`summary` 写明 `UNSUPPORTED_POLICY_ID: <policyId>`，不跑假流程）。
  2. 校验 `targetScope` 中选择的 Skill 在基线 Bundle 中存在：从 S3/平台基线信息或 R05 组装的基线目录核对 `plugins/paper-instructions/skills/<s>/SKILL.md` 存在（基线组装目录按 R05 `prepare-bundle.py` 产物准备，且断言其 `bundleDigest == baseBundleDigest`），不存在则把实验置 `FAILED` 并在 `summary` 写明缺失路径。
  3. 生成该实验专属文件（全部写入 `<workRoot>/<experimentId>/` 目录，实验间互不可见）：
     - `target.yaml`：由 R05 `buildTargetSchema(experiment.targetScope, baselineTree)` 生成，精确到文件 `modify` 白名单；
     - `proposer.md`：拷贝仓库 `workers/rsi/proposer.md` 到实验目录（Reflection 只改这份实验私有副本，绝不改仓库源文件或其他实验的副本！）；
     - `memory.yaml`、`reflection.yaml`：按本规格第 3 节模板生成到实验目录；
     - `policy.yaml` 与 `schemas/`（或内联 schema）：由 `registerPolicy('policy.paper-wikiskill', <实验目录或内置策略目录>/policy.yaml)` 注册，`targetGuard` 使用的 `allowedPaths` 等通过 Recipe `policy.config` 传入；
     - `baseline/`：把基线组装 Bundle 文件树复制到 `<workRoot>/<experimentId>/baseline/`（含 `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/...`，不含 `.git`/`.env`），`bundleDigest` 必须等于 `baseBundleDigest`；
     - `recipe.yaml`：按第 3 节 Recipe 模板生成，`policy.config.dataset` 的三组 `taskIds` 分别填三集的 `benchmarkCaseIds`（带版本号的 `benchmarkCaseId`，如 `C-1031@v3`，与 R05 桥接和平台 `input.taskIds` 映射完全一致，**不用 `caseKey`**），`policy.config.allowedPaths` 填 `target.yaml` 展开的白名单路径列表。
  4. 回填 `rsi_experiments.optimizer_resource`（如平台提供内部接口或通过既有内部状态更新附带字段——若 R04 尚无此接口，在 R06 给 `POST /internal/v1/rsi/experiments/{id}/status` 的 `RUNNING` 请求增加可选 `optimizerResource` 字段，长度 ≤ 256，平台在状态迁移同事务写入 `optimizer_resource` 列）：内容形如 `optimizer=<OPTIMIZER_MODEL>@<endpointHost>;arsiconf=791be8e7fb9c`，不含 API Key。
- 运行、完成与失败收尾（`rsi-runner` 负责把 ARSI Runtime 结果映射到平台 9 态）：
  - 正常跑完 ARSI Policy（包括 `finalize` 步骤已写库）：
    - `finalize` 成功把实验置为 `COMPLETED` 或 `COMPLETED_INCOMPLETE_TEST`、`adoption_status` 置为 `CANDIDATE_READY` 后，`rsi-runner` 不重复改状态（幂等确认当前状态属于终态即可）；
    - 若 `config.dataset.testTaskIds` 为空（R04 准入已保证非空，防御性分支）则直接走无独立测试收尾（平台校验后按 `COMPLETED` 处理）。
  - ARSI 内部预算/墙钟硬熔断抛错（如 ARSI `BudgetExceeded` / `elapsedWallMs` 到期异常，非 `context.signal` 取消）：
    - 区分当前阶段：从平台查当前 `executionStatus`：
      - 若还在 `RUNNING`（独立测试硬预留还没被动用，但本轮迭代用尽了墙钟或 ARSI 套件调用硬上限 `evaluationRuns`）：**必须保住 `2 × RSI_TEST` 盲测**。执行器捕获硬预算错误后，用独立测试剩余预算（按用例数 `2 × testCount` 硬预留核算；若用例执行数也耗尽导致无法跑完整盲测）直接驱动执行 `test_h0` / `test_ht`（通过桥接模块或一个最小只含 `test_h0`/`test_ht`/`finalize` 的补救 Policy 调用同一 Evaluator 与 `finalize`）尝试完成盲测；若用例执行数已无任何余量完成测试（连 `test_h0`/`test_ht` 都无法完整覆盖）或测试运行未能进入 `COMPLETED`，将实验通过内部状态接口置为 `BUDGET_EXHAUSTED`（`RUNNING → BUDGET_EXHAUSTED` 合法迁移），`adoptionStatus` 保持 `NONE` 或在已有部分测试证据时如实标记——固定为：**`BUDGET_EXHAUSTED` 时 `adoption_status` 保持 `NONE`**（不产出可采用的 `CANDIDATE_READY`，与 03 §5.3 口径一致：`COMPLETED`/`COMPLETED_INCOMPLETE_TEST` 中完成独立测试并产出报告的才到 `CANDIDATE_READY`；`COMPLETED_INCOMPLETE_TEST` 虽测试中断但报告存在，固定也置 `adoption_status = 'NONE'` 直到报告复核——本批口径最终定死：`finalize` 只在测试完整完成时写 `executionStatus = 'COMPLETED'` 与 `adoptionStatus = 'CANDIDATE_READY'`；`COMPLETED_INCOMPLETE_TEST` 和 `BUDGET_EXHAUSTED` 均保持 `adoptionStatus = 'NONE'`，由后续人工决定。这样避免把未验证完的候选标记为可审批就绪，语义最安全）。`summary` 记录 `stopReason`（`BUDGET_HARD_CAP`/`ITERATION_BUDGET_RESERVE` 等）与 `lastSelectedRoundNo`。
  - 管理员取消（平台实验变为 `CANCELLING` 或本地收到 SIGTERM）：
    - 触发 ARSI `AbortController.abort()`（传递给 `context.signal`，Evaluator 桥接 3 秒内中止轮询并向上抛）；执行器不再派发新的 `propose`/`validate` 步骤；已完成轮次的 `rsi_rounds`、候选 Bundle 与证据全部保留；实验最终通过 R04 级联收尾进入 `CANCELLED`（执行器可在确认子运行收尾后调内部状态接口 `CANCELLING → CANCELLED`）。中断/取消后**不自动续跑**（进程重启后遇到 `CANCELLED`/`FAILED`/`BUDGET_EXHAUSTED` 实验直接跳过）。
  - 其他未捕获致命异常（代码缺陷、契约不可恢复错误、平台持续 5xx 超过桥接重试上限）：
    - 查询当前实验 `executionStatus`，若处于 `RUNNING`/`INDEPENDENT_TESTING` 且仍在硬预算外已无法继续，调用内部状态接口迁移到 `FAILED`（合法迁移 `RUNNING → FAILED` 或 `INDEPENDENT_TESTING → FAILED`；若是独立测试阶段因非预算故障中断，优先按 SRS `FR-M6-07` 进入 `COMPLETED_INCOMPLETE_TEST`：`INDEPENDENT_TESTING → COMPLETED_INCOMPLETE_TEST` 合法迁移，`adoptionStatus` 保持 `NONE`，`summary` 记录 `testIncompleteReason`，报告顶部警示「独立测试验证未完成」，差值 `testDelta` 为 `null` 不复用旧值）。区分规则固定：异常发生在独立测试阶段（`executionStatus == 'INDEPENDENT_TESTING'`）且非管理员取消 → 走 `COMPLETED_INCOMPLETE_TEST`（预算硬顶耗尽且测试未完整完成走 `BUDGET_EXHAUSTED`，两者在 `summary.stopReason` 区分）；异常发生在循环阶段且属不可恢复控制面/代码错误 → `FAILED`；预算硬顶耗尽发生在循环阶段且盲测也未能完成 → `BUDGET_EXHAUSTED`。

#### 2. 自定义选择器 `selector.paper-dec05`（实现上游 `contract.selector-metrics`）

- 契约选择：插件 `id = 'selector.paper-dec05'`，`contract` 直接使用上游导入的 `metricSelectorContract`（`id: 'contract.selector-metrics'`）对象注册（通过 `registry.registerOperation` 注册时上游 `registerContract` 幂等校验 digest 一致）。这样 `policy.yaml` 中 `require.selector: { contract: contract.selector-metrics }` 可原样使用，`Registry.assertContract` 的 id 与 digest 校验均通过。
- `configSchema`（`additionalProperties: false`）：
  - `platformBaseUrl`（string，必填）、`experimentId`（string，必填）、`runnerTokenEnv`（string，默认 `'PAPER_AGENT_RSI_RUNNER_TOKEN'`）、`regressionTolerance`（integer，minimum `0`，默认 `0`）、`guardCaseIds`（array of string，默认 `[]`）。
- `execute(input, context)` 输入严格为 `{ incumbentMeasurementRef, candidateMeasurementRef }`（来自上游 `metricSelectorContract.input_schema`）：
  1. `context.signal.throwIfAborted()`；用 `context.readMeasurement` 读两份 Measurement，从各自 `profile` artifact（R05 `profile` 里存有 `platformRunId`）取平台 `runId`（若无 `platformRunId` 或为空，对应平台运行按不存在处理，`comparable = false`、`candidateFeasible = false`）。
  2. 用 `RSI_RUNNER` 令牌调 R04 `GET /internal/v1/rsi/runs/{runId}/comparison` 获取父/候选运行的选择器视图（运行 `status`、`runPurpose`、`corpusRev`、`evaluatorVersion`、`modelDeploymentId`、模型指纹与参数摘要、`runtimeProfileDigest`、`evalImageDigest`、`bundleDigest`、`outcomeCounts`、`decidableCount`、`totalCount`、`passRate`、`coverageRate` 和逐例 `benchmarkCaseId`/`caseKey`/`verdict`；若 R04 `/comparison` 视图还缺 `modelFingerprint`/`modelParametersHash` 字段，在 R06 一并补上 `modelFingerprint` 与 `modelParametersHash: sha256(canonicalJson(parameters))` 两个可比字段——09 的 `comparison` 契约在 R06 实现时包含它们并在测试核对）。
  3. 四项判定（全部写进 `selector_reason` JSON）：
     - ① `comparable`：同时满足 `runCompleted`（两边平台 `run.status == 'COMPLETED'` 且 `PENDING_REVIEW == 0` 且 `NOT_RUN == 0`）与 M5-06 五项守卫：`suiteId`（`run.benchmarkSuiteId` 相同且等于实验 `valSuiteId`、`runPurpose` 均为 `'RSI_VAL'`）、`corpusRev` 相同、`evaluatorVersion` 相同（规则判分 `llmJudgeEnabled = false` 由平台评分器固定）、`executionConditions`（`modelDeploymentId`、`modelFingerprint`、`modelParametersHash`、`runtimeProfileDigest`、`evalImageDigest` 全部相同）、`decidableCaseSet`（两边 `cases` 的 `benchmarkCaseId` 全集相等 **且** `verdict ∈ {PASSED, FAILED}` 的可判定 `benchmarkCaseId` 集合完全相等）。父/候选的 `bundleDigest` 与 `candidateVersion` 是被测变量，**不参与相等比较**（但要求候选 `bundleDigest` 存在非空）。`candidateFeasible = (candidateRun.status == 'COMPLETED' && candidateMeasurement.status !== 'failed' && candDecidable > 0)`。若父运行本身 `decidableCount == 0`，`comparable` 为 `false`（没有可比较的父基线）。
     - ② `coverageNotDecreased`：整数交叉相乘 `candDecidable * parentTotal >= parentDecidable * candTotal`（要求 `candTotal > 0 && parentTotal > 0`，否则为 `false`）。记录两边 `coverageRate` 数值。
     - ③ `zeroRegression`：`regressedCaseIds` = 父运行 `verdict == 'PASSED'` 但在候选中同 `benchmarkCaseId` 的 `verdict != 'PASSED'` 的全部用例 ID；`guardViolations` = 配置的 `guardCaseIds` 中在候选里 `verdict != 'PASSED'` 的条目（配置项含 `@` 时按 `benchmarkCaseId` 匹配，否则按 `caseKey` 匹配候选任意行，找不到该行也视为违反守卫）；判定 `(regressedCaseIds.length <= regressionTolerance) && (guardViolations.length === 0)`。默认 `regressionTolerance = 0`（最严 0 退化），显式配置更大整数时在 `selector_reason.regressionTolerance` 如实记录。
     - ④ `passRateImproved`：`parentDecidable > 0 && candDecidable > 0 && candPassed * parentDecidable > parentPassed * candDecidable`（整数交叉相乘严格大于，无浮点误差；持平返回 `false`）。
  4. `accepted = comparable && coverageNotDecreased && zeroRegression && passRateImproved`。
  5. 固定 `reasonCode` 优先级（测试按此断言稳定原因码）：
     - 全部通过 → `'ACCEPTED'`；
     - `!comparable` → 若 `!candidateFeasible` 则 `'CANDIDATE_EVALUATION_FAILED'`，否则 `'NOT_COMPARABLE'`；
     - `!coverageNotDecreased` → `'COVERAGE_DECREASED'`；
     - `!zeroRegression` → `'REGRESSION_ON_PASSED_CASES'`（守卫用例退化也在 `guardViolations` 字段体现）；
     - `!passRateImproved` → `'PASS_RATE_NOT_IMPROVED'`（包含持平与下降）。
  6. `decision` JSON 对象（写入 `context.artifacts.putJson(decision)` 得 `decisionRef`）：
     ```json
     {
       "version": 1,
       "comparable": true,
       "coverageNotDecreased": true,
       "zeroRegression": true,
       "passRateImproved": true,
       "candidateFeasible": true,
       "accepted": true,
       "reasonCode": "ACCEPTED",
       "executed": true,
       "regressionTolerance": 0,
       "guardCaseIds": [],
       "parentRunId": "RUN-...",
       "candidateRunId": "RUN-...",
       "parent": { "passed": 3, "failed": 1, "decidable": 4, "total": 4, "passRate": 0.75, "coverageRate": 1.0 },
       "candidate": { "passed": 4, "failed": 0, "decidable": 4, "total": 4, "passRate": 1.0, "coverageRate": 1.0 },
       "regressedCaseIds": [],
       "guardViolations": [],
       "comparisonChecks": {
         "runCompleted": true, "suiteId": true, "corpusRev": true,
         "evaluatorVersion": true, "executionConditions": true, "decidableCaseSet": true
       },
       "selection": {
         "incumbentMeasurementRef": "...",
         "candidateMeasurementRef": "...",
         "parentCandidateRef": "...",
         "candidateCandidateRef": "...",
         "selectedCandidateRef": "..."
       }
     }
     ```
     （这是 `selector_reason` 列要存的规范 JSON 内容——`persistRound` 直接把这个对象序列化为字符串写入 `rsi_rounds.selector_reason`，与 03 §6.7 示例一致并补齐字段。）
  7. 返回值严格符合 `metricSelectorContract.output_schema` 全部 10 个必填键（`additionalProperties: false`）：
     - `accepted`（boolean）；
     - `candidateFeasible`（boolean）；
     - `selectedCandidateRef`（string）：`accepted ? candMeasurement.candidateRef : parentMeasurement.candidateRef`；
     - `reason`（string）：非空简短说明（例如 `'ACCEPTED: passRate 0.75 -> 1.00, 0 regressions'` 或 `'REGRESSION_ON_PASSED_CASES: C-2042@v1'`）；
     - `decisionRef`（string）：上面的 `putJson` 引用；
     - `measurementRef`（string）：填 `candidateMeasurementRef`（schema 必填非空字符串；注意这是 Selector 返回值，已按 Memory/Reflection 隔离规则排除在它们的证据来源之外）；
     - `metric`（string）：`'valSuccessRate'`；
     - `incumbentValue`（number）：`parent.passRate`（`decidable == 0` 时用 `0`）；
     - `candidateValue`（number 或 `null`）：`candDecidable > 0 ? cand.passRate : null`（上游 `output_schema` 允许 `['number','null']`）；
     - `selectedValue`（number）：`accepted && candidateValue !== null ? candidateValue : incumbentValue`（必须为有限 number）。

#### 3. 自定义 Policy `policy.paper-wikiskill` 与自定义步骤操作

- 扩展注册顺序（必须先于 `Recipe.load` 完成，保证自定义契约与绑定契约注册进 `Registry`）：
  1. `runtime.registry.registerOperation(...)` 注册 `evaluator.paper-benchmark`（R05 已有）、`selector.paper-dec05`、`rsi.budget-guard`、`rsi.target-guard`、`rsi.persist-round`、`rsi.experiment-status`、`rsi.finalize`。其中自定义 operation 的 `definition.contract` 用 `defineContract({ id, input_schema, output_schema })` 创建并传入，`registerOperation` 内部会调 `registerContract` 把契约注册进 `registry.contracts`；上游 `require.<binding>.contract` 按 `registry.contract(contractId)` 查表，因此先注册操作后加载 Policy/Recipe 时所有 `contract.rsi-*` 都能查到且 digest 与插件自身契约一致（`assertContract` 通过）。
  2. 调 `runtime.registry.registerPolicy('policy.paper-wikiskill', policyYamlPath)` 注册策略文件，再 `Recipe.load(recipePath, runtime.registry)`。
  3. 自定义契约与输入/输出 schema（全部 `additionalProperties: false`，下列未标可选的键都在 `required` 中；需要空缺的字符串用 `""` 表示，避免 `null` 类型不匹配）：

    | 操作 ID（插件 `id`） | 自定义契约 `id` | `input_schema` properties | `output_schema` properties |
    | --- | --- | --- | --- |
    | `rsi.budget-guard` | `contract.rsi-budget-guard` | `{}`（空对象，`required: []`） | `budgetOk: boolean`, `reason: string`, `usedCaseExecutions: integer (>=0)`, `neededThisRound: integer (>=0)`, `hardReserveCases: integer (>=0)`, `remainingCases: integer`（全部 required） |
    | `rsi.target-guard` | `contract.rsi-target-guard` | `parentCandidateRef: string`, `candidateRef: string`, `proposerStatus: string`（`enum: ['created','no-change']`）, `roundNo: integer`（minimum 1） | `targetOk: boolean`, `hasEffectiveChange: boolean`, `reasonCode: string`, `guardDetailCode: string`, `candidateRef: string`, `candidateVersion: string`, `parentVersion: string`, `rejectedCandidateVersion: string`, `skipOutcomeKind: string`（`'NO_CHANGE'` 或 `'GUARD_REJECTED'`）, `diffJson: string`（全部 required，`targetOk`/`hasEffectiveChange` 为 boolean，其余为 string） |
    | `rsi.persist-round` | `contract.rsi-persist-round` | `roundNo: integer`（>=1）, `parentCandidateRef: string`, `parentVersion: string`, `parentMeasurementRef: string`, `candidateRef: string`, `roundCandidateVersion: string`, `outcomeKind: string`（`enum: ['SELECTED','NO_CHANGE','GUARD_REJECTED']`）, `selectorDecisionRef: string`（无 selector 时传 `""`）, `selectorAccepted: boolean`, `targetOk: boolean`, `diffJson: string`, `candidateValidationRef: string`（未跑验证传 `""`）, `guardDetailCode: string`（无则传 `""`） | `recorded: boolean`, `accepted: boolean`, `selectedRoundNo: integer`（未选过任何候选返回 `0` 表示 DB `NULL`）, `nextIncumbentRef: string`, `nextMeasurementRef: string`, `memoryVersion: string`（无版本传 `""`）, `reflectionVersion: string`（无版本传 `""`） |
    | `rsi.experiment-status` | `contract.rsi-experiment-status` | `targetStatus: string`, `reason: string` | `ok: boolean`, `executionStatus: string`（全部 required） |
    | `rsi.finalize` | `contract.rsi-finalize` | `incumbentCandidateRef: string`, `testH0MeasurementRef: string`（允许空串 `""` 表示无）、`testHtMeasurementRef: string`（允许空串 `""`）、`stopReason: string` | `finalized: boolean`, `executionStatus: string`, `adoptionStatus: string`, `testDelta: number`（测试未完成时返回 `0` 并用 `testCompleted` 区分）, `testCompleted: boolean`（全部 required） |

- `policy.yaml`（本批权威骨架；步骤类型只用 `invoke`/`state`/`if`/`loop`/`control`，不用 `foreach` 并发；所有 `use` 都是 `require` 中声明的键名——已核对上游 `InvokeStep.validate` 强制 `use` 必须在 `require` 声明；所有跨分支传递的值通过 `state` 字段传递，不引用 `if` 内层步骤输出到外层——已核对上游 `flow.ts`/`scope.ts` 子块 `completed` 集合不回传父作用域）：
  - 头部与状态（`state_schema` 用 `additionalProperties: false` 且所有 `state` 键都声明并在 `required` 与初始 `state` 中出现）：
    - `config_schema`（`type: object, additionalProperties: false`）：必填 `maxRounds`（int ≥ 1）、`dataset`（object，`trainTaskIds`/`validationTaskIds`/`testTaskIds` 均为 `uniqueItems: true` 的非空字符串数组）、`allowedPaths`（字符串数组）、`maxChangedFiles`（int ≥ 1）、`maxChangedBytes`（int ≥ 1）；可选 `regressionTolerance`（int ≥ 0，默认 0）、`guardCaseIds`（字符串数组，默认 `[]`）、`goal`（string，非空，默认通用改进目标文本）、`stopAtScore`（`type: ['number','null']`，默认 `null`）。`default` 值写入 `config_schema` 各属性供 ARSI `parseConfig` 填充，Recipe `policy.config` 显式传主要字段。
    - `input_schema`（`type: object, additionalProperties: false, required: ['candidateRef']`）：`candidateRef: { type: string, minLength: 1 }`。
    - `state_schema`（全部 required，`additionalProperties: false`）：`incumbent: string`, `measurement: { type: ['string','null'] }`, `baselineCandidateRef: string`, `baselineMeasurement: { type: ['string','null'] }`, `round: integer (minimum 0)`, `score: { type: ['number','null'] }`, `budgetOk: boolean`, `stopReason: string`, `testH0Measurement: string`, `testHtMeasurement: string`（测试引用用 `""` 表示尚未产生，类型纯 `string`，避免 null 表达式拼串问题）。
    - 初始 `state`：`incumbent: ${{ input.candidateRef }}`、`measurement: null`、`baselineCandidateRef: ${{ input.candidateRef }}`、`baselineMeasurement: null`、`round: 0`、`score: null`、`budgetOk: true`、`stopReason: ""`、`testH0Measurement: ""`、`testHtMeasurement: ""`。
    - `output_schema`：`type: object, additionalProperties: false`，properties `candidateRef: string`、`measurementRef: { type: ['string','null'] }`、`testH0MeasurementRef: string`、`testHtMeasurementRef: string`（全部 required）。
    - `require`（每个值为 `{ contract: <契约 id 字符串> }`）：
      `agent: contract.agent`、`proposer: contract.proposer`、`evaluator: contract.agentbench`、`selector: contract.selector-metrics`、`budgetGuard: contract.rsi-budget-guard`、`targetGuard: contract.rsi-target-guard`、`persistRound: contract.rsi-persist-round`、`experimentStatus: contract.rsi-experiment-status`、`finalize: contract.rsi-finalize`。
      （同时在与 `policy.yaml` 同目录或 Recipe 侧加载前调用 `registry.registerContract` 确认内置契约在 `registry` 可解析：`contract.agent`、`contract.proposer`、`contract.agentbench`、`contract.selector-metrics` 均为上游内置契约，`createRuntime` 默认注册；自定义契约已由上面第 1 步 `registerOperation` 注册。）
  - 完整步骤列表（每个步骤 `id` 匹配 `^[A-Za-z][A-Za-z0-9_-]*$`，全文件唯一）：

    ```yaml
    steps:
      - id: preflightBudget
        type: invoke
        use: budgetGuard
        with: {}

      - id: savePreflightBudget
        type: state
        state:
          budgetOk: ${{ steps.preflightBudget.output.budgetOk }}

      - id: baselineVal
        type: invoke
        use: evaluator
        with:
          candidateRef: ${{ state.incumbent }}
          taskIds: ${{ config.dataset.validationTaskIds }}

      - id: saveBaseline
        type: state
        state:
          measurement: ${{ steps.baselineVal.output.measurementRef }}
          baselineMeasurement: ${{ steps.baselineVal.output.measurementRef }}
          round: 0

      - id: search
        type: loop
        maxIterations: ${{ config.maxRounds }}
        while: ${{ state.budgetOk && (config.stopAtScore == null || state.score == null || state.score < config.stopAtScore) }}
        steps:
          - id: loopBudgetCheck
            type: invoke
            use: budgetGuard
            with: {}

          - id: applyLoopBudget
            type: state
            state:
              budgetOk: ${{ steps.loopBudgetCheck.output.budgetOk }}

          - id: stopOnBudget
            type: if
            if: ${{ !state.budgetOk }}
            then:
              steps:
                - id: setBudgetStopReason
                  type: state
                  state:
                    stopReason: "ITERATION_BUDGET_RESERVE"
                - id: breakForBudget
                  type: control
                  control: break

          - id: train
            type: invoke
            use: evaluator
            with:
              candidateRef: ${{ state.incumbent }}
              taskIds: ${{ config.dataset.trainTaskIds }}

          - id: propose
            type: invoke
            use: proposer
            with:
              parent: ${{ state.incumbent }}
              goal: ${{ config.goal }}
              evidenceRefs:
                - ${{ steps.train.output.measurementRef }}
              editConstraints:
                allowedPaths: ${{ config.allowedPaths }}
                maxChangedFiles: ${{ config.maxChangedFiles }}
                maxChangedBytes: ${{ config.maxChangedBytes }}

          - id: guardCandidate
            type: invoke
            use: targetGuard
            with:
              parentCandidateRef: ${{ state.incumbent }}
              candidateRef: ${{ steps.propose.output.candidateRef }}
              proposerStatus: ${{ steps.propose.output.status }}
              roundNo: ${{ state.round + 1 }}

          - id: validateAndSelect
            type: if
            if: ${{ steps.guardCandidate.output.hasEffectiveChange }}
            then:
              steps:
                - id: validate
                  type: invoke
                  use: evaluator
                  with:
                    candidateRef: ${{ steps.guardCandidate.output.candidateRef }}
                    taskIds: ${{ config.dataset.validationTaskIds }}

                - id: select
                  type: invoke
                  use: selector
                  with:
                    incumbentMeasurementRef: ${{ state.measurement }}
                    candidateMeasurementRef: ${{ steps.validate.output.measurementRef }}

                - id: persistCandidate
                  type: invoke
                  use: persistRound
                  with:
                    roundNo: ${{ state.round + 1 }}
                    parentCandidateRef: ${{ state.incumbent }}
                    parentVersion: ${{ steps.guardCandidate.output.parentVersion }}
                    parentMeasurementRef: ${{ state.measurement }}
                    candidateRef: ${{ steps.guardCandidate.output.candidateRef }}
                    roundCandidateVersion: ${{ steps.guardCandidate.output.candidateVersion }}
                    outcomeKind: "SELECTED"
                    selectorDecisionRef: ${{ steps.select.output.decisionRef }}
                    selectorAccepted: ${{ steps.select.output.accepted }}
                    targetOk: ${{ steps.guardCandidate.output.targetOk }}
                    diffJson: ${{ steps.guardCandidate.output.diffJson }}
                    candidateValidationRef: ${{ steps.validate.output.measurementRef }}
                    guardDetailCode: ${{ steps.guardCandidate.output.guardDetailCode }}

                - id: applySelectionState
                  type: state
                  state:
                    incumbent: ${{ steps.persistCandidate.output.nextIncumbentRef }}
                    measurement: ${{ steps.persistCandidate.output.nextMeasurementRef }}
                    round: ${{ state.round + 1 }}
                    score: ${{ steps.select.output.selectedValue }}
            else:
              steps:
                - id: persistSkipped
                  type: invoke
                  use: persistRound
                  with:
                    roundNo: ${{ state.round + 1 }}
                    parentCandidateRef: ${{ state.incumbent }}
                    parentVersion: ${{ steps.guardCandidate.output.parentVersion }}
                    parentMeasurementRef: ${{ state.measurement }}
                    candidateRef: ${{ steps.guardCandidate.output.candidateRef }}
                    roundCandidateVersion: ${{ steps.guardCandidate.output.candidateVersion }}
                    outcomeKind: ${{ steps.guardCandidate.output.skipOutcomeKind }}
                    selectorDecisionRef: ""
                    selectorAccepted: false
                    targetOk: ${{ steps.guardCandidate.output.targetOk }}
                    diffJson: ${{ steps.guardCandidate.output.diffJson }}
                    candidateValidationRef: ""
                    guardDetailCode: ${{ steps.guardCandidate.output.guardDetailCode }}

                - id: applySkipState
                  type: state
                  state:
                    round: ${{ state.round + 1 }}

      # 循环外：确定停止原因 -> 进入独立测试 -> 盲测 H0 与 HT -> finalize
      - id: finishStopReason
        type: if
        if: ${{ state.stopReason == "" }}
        then:
          steps:
            - id: checkStopAtScore
              type: if
              if: ${{ config.stopAtScore != null && state.score != null && state.score >= config.stopAtScore }}
              then:
                steps:
                  - id: setStopAtScoreReason
                    type: state
                    state:
                      stopReason: "STOP_AT_SCORE"
            - id: fillMaxRoundsReason
              type: if
              if: ${{ state.stopReason == "" }}
              then:
                steps:
                  - id: setMaxRoundsReason
                    type: state
                    state:
                      stopReason: "MAX_ROUNDS"

      - id: enterIndependentTesting
        type: invoke
        use: experimentStatus
        with:
          targetStatus: "INDEPENDENT_TESTING"
          reason: ${{ state.stopReason }}

      - id: independentTest
        type: if
        if: ${{ size(config.dataset.testTaskIds) > 0 }}
        then:
          steps:
            - id: testH0
              type: invoke
              use: evaluator
              with:
                candidateRef: ${{ state.baselineCandidateRef }}
                taskIds: ${{ config.dataset.testTaskIds }}

            - id: testHt
              type: invoke
              use: evaluator
              with:
                candidateRef: ${{ state.incumbent }}
                taskIds: ${{ config.dataset.testTaskIds }}

            - id: saveTestMeasurements
              type: state
              state:
                testH0Measurement: ${{ steps.testH0.output.measurementRef }}
                testHtMeasurement: ${{ steps.testHt.output.measurementRef }}

      - id: finalizeRun
        type: invoke
        use: finalize
        with:
          incumbentCandidateRef: ${{ state.incumbent }}
          testH0MeasurementRef: ${{ state.testH0Measurement }}
          testHtMeasurementRef: ${{ state.testHtMeasurement }}
          stopReason: ${{ state.stopReason }}
    output:
      candidateRef: ${{ state.incumbent }}
      measurementRef: ${{ state.measurement }}
      testH0MeasurementRef: ${{ state.testH0Measurement }}
      testHtMeasurementRef: ${{ state.testHtMeasurement }}
    ```

  - 表达式与语法约束说明（均已对照上游 `src/shared/policy-expression-syntax.ts`、`src/runtime/policy/functions.ts`、`src/runtime/policy/steps.ts` 核实）：上游表达式支持 `==`/`!=`/`===`/`!==`、`&&`/`||`/`!`、`<`/`>`/`<=`/`>=` 及 `size()`/`length()` 等数据函数，不支持三元 `cond ? a : b` 或 `if(cond,a,b)` 表达式函数。上述 YAML 只使用基础比较/布尔运算和 `size()`，所有条件分支均通过 `type: if` 步骤块表达，布尔条件来自明确的布尔字段（`budgetOk`、`hasEffectiveChange` 等），不在 `&&`/`||` 中混用字符串和布尔值。
  - 步骤执行逻辑要点：
    - `baselineVal` 在循环外先跑（`rsi_round_no = 0`、`run_purpose = RSI_VAL`），结果存入 `state.measurement` 作为第 1 轮比较的父测量；初始 `budgetOk` 由 `preflightBudget` 写入（R04 准入已保证预算满足基线+至少 1 轮+2×test 预留，正常为 `true`）。
    - `search` 的 `while` 在每轮迭代前求值（含第 0 轮前，`state.budgetOk` 初值/上轮预算检查结果为真才继续），循环体首步再做一次 `loopBudgetCheck` 实时扣减硬预留，预算不足时写 `stopReason = ITERATION_BUDGET_RESERVE` 并 `control: break` 干净跳出循环（上游 `LoopStep.execute` 对 `break` 返回 `{ kind: 'completed' }`，后续独立测试步骤照常执行）。这样不会遇到「预算耗尽直接 throw 导致进不了盲测」的问题，只有硬顶外的意外超额才由 `rsi-runner` 顶层兜底处理。
    - `train` 步骤 ID 固定为 `train`（Memory 的 `after-step` 触发器 `step: train` 精确挂在它后面；Memory 只读 `train` 证据）。
    - `propose` 只把 `steps.train.output.measurementRef` 放进 `evidenceRefs`（绝不传验证/基线验证 Measurement ref）；ARSI 运行时还会按 `proposer` 的 `evidenceView: training-summary` 注入训练证据摘要与当前 Memory。
    - `guardCandidate` 在 `propose` 之后：区分三种情况——`proposerStatus == 'no-change'` 或候选与父 `bundleDigest` 相同 → `targetOk: true`、`hasEffectiveChange: false`、`skipOutcomeKind: 'NO_CHANGE'`、`reasonCode: 'NO_EFFECTIVE_CHANGE'`，`candidateVersion` 设为父标签 `parentVersion`（无新候选），`diffJson: '[]'`，`candidateRef` 返回 `parentCandidateRef`；`verifyCandidateDiff` 失败 → `targetOk: false`、`hasEffectiveChange: false`、`skipOutcomeKind: 'GUARD_REJECTED'`、`reasonCode: 'TARGET_VIOLATION'`、`guardDetailCode` 为细码，`candidateVersion` 设为被拒候选内容标签 `'cand-' + rejectedDigest前16位`（仅记录事实，不执行），`candidateRef` 返回 `parentCandidateRef`，`diffJson` 记录尝试差异；合规且有改动 → `targetOk: true`、`hasEffectiveChange: true`、`reasonCode: 'OK'`、`skipOutcomeKind: 'NO_CHANGE'`、`candidateVersion` 为候选内容标签、`candidateRef` 为候选引用。`rsi.target-guard` 输出中 `candidateVersion` 字段即作为 `persistRound.roundCandidateVersion` 的来源。
    - `no-change` 和 `GUARD_REJECTED` 分支**都不调用 `validate` 评测**（`hasEffectiveChange == false` 走 `else` 直接 `persistRound` 记轮次并保留父版本），不浪费验证预算跑重复或无资格候选；每轮 `state.round` 都递增 1，`rsi_rounds` 每轮恰有一行（`round_no` 为 1..实际跑到的轮次，`no-change`/被拒轮次也是正常完成轮次，`status = 'COMPLETED'`）。
    - `stopAtScore`（可选）：当 `state.score`（最近一次 `selector` 的 `selectedValue`，即验证集通过率，初始为 `null` 不拦首轮）达到或超过 `config.stopAtScore` 时 `while` 条件为 `false` 退出循环，`stopReason` 记 `'STOP_AT_SCORE'`——为区分 `stopAtScore` 与 `maxRounds` 退出，`finishDefaultStopReason` 的 `if` 条件改为 `${{ state.stopReason == "" }}` 内再嵌一个两层 `if`（或在 `if` 的 `then` 里两步判断：先写 `stopReason: "STOP_AT_SCORE"` 当 `config.stopAtScore != null && state.score != null && state.score >= config.stopAtScore`，再补一个 `if: ${{ state.stopReason == "" }}` 写 `"MAX_ROUNDS"`，都在同一 `then` 块内引用块内前面的 `state` 值——`state` 是全局状态可直接读，这样 `stopReason` 三种来源 `MAX_ROUNDS`/`STOP_AT_SCORE`/`ITERATION_BUDGET_RESERVE` 全部准确）。

#### 4. 四个自定义内部平台接口（支撑状态落库、预算读取与收尾，均在 `/internal/v1/rsi` 下，仅本实验 `RSI_RUNNER`）

- 补充进 `GET /internal/v1/rsi/experiments/{id}` 的 `RSI_RUNNER` 视图字段（同步更新 R04 `009`）：
  - `usage: { usedCaseExecutions: integer }`：平台实时 SQL 统计 `benchmark_results` 中 `run_id` 属于本实验未软删除运行、且 `verdict <> 'NOT_RUN'` 且未软删除的行数（真实已执行用例次数；ARSI `evaluationRuns` 套件计数不等于真实用例成本）。
  - `timing: { createdAt, runningSince: <最近一次进入 RUNNING 的 ISO 时间或 createdAt>, baselineValWallMs: <从 round 0 的 RSi_VAL 运行 finishedAt - startedAt 得到的毫秒数，未跑为 null> }`（也可由 `rsi-runner` 本地计时提供 `baselineValWallMs` 估计值，平台给 `runningSince`/`createdAt` 与 `usedCaseExecutions` 即可）。
  - `modelFingerprint`/`parameters` 已在 `targetModel` 中；`comparison` 接口（`GET /runs/{runId}/comparison`）补齐 `modelFingerprint`、`modelParametersHash` 和 `evalImageDigest`（`evalImageDigest` 在 009 已列，确认返回）。
- `budget_guard`（`rsi.budget-guard`）精确判定公式：
  - 从插件 `config`（`platformBaseUrl`、`experimentId`、`runnerTokenEnv`）与 `GET /experiments/{id}`（`RSI_RUNNER` 视图）读取 `budget`（`caseExecutionLimit`、`hardReserveTestCases`、`trainCount`、`valCount`、`elapsedWallMs`）与 `usage.usedCaseExecutions`。
  - `used = usage.usedCaseExecutions`；`neededThisRound = trainCount + valCount`；`reserve = hardReserveTestCases`（即 `2 × testCount`）；`limit = caseExecutionLimit`。
  - 用例预算判定：`caseBudgetOk = (used + neededThisRound + reserve <= limit)`。
  - 基线健康检查（防止基线验证没跑出来还继续进化）：查询本实验 `round 0` 的 `RSI_VAL` 运行（平台 `GET /internal/v1/rsi/experiments/{id}/runs?runPurpose=RSI_VAL` 增加内部可调用或 `RSI_RUNNER` 用实验上下文查——允许 `RSI_RUNNER` 令牌调用 R04 管理员路径以外的 `GET /internal/v1/rsi/experiments/{id}/runs` 内部版本，或桥接在 `context.facts` 已记录基线运行信息：固定由 `budgetGuard` 调内部 `GET /internal/v1/rsi/runs/{baselineRunId}`——`baselineRunId` 由桥接在跑完 `baselineVal` 后写入 `context.facts` kind `'rsi-paper-bridge-state'` 的 `baselineValRunId` 字段！`budgetGuard` 从该 fact 读 `baselineValRunId` 再查 `/runs/{baselineValRunId}`）：
    - 若 `baselineValRunId` 存在但该运行 `status != 'COMPLETED'` 或 `outcomeCounts.PENDING_REVIEW > 0` 或 `decidableCount == 0` → `budgetOk = false`、`reason = 'BASELINE_VAL_INCOMPLETE'`（不进入后续循环）。
  - 墙钟预估保护：设 `elapsedMs = Date.now() - experimentStartedAtMs`（实验开始时间从 `context.facts` 或平台 `runningSince` 获取），若 `budget.baselineValWallMs` 未知则用桥接记录的基线验证耗时 `baselineDurationMs`（默认估 `180000` ms）：`estimatedTestWallMs = baselineDurationMs * 2`（H0 与 HT 两次测试近似基线验证耗时），`wallOk = (elapsedMs + estimatedTestWallMs < elapsedWallMs)`（留足盲测墙钟，不只是卡死在最后一刻）。
  - 综合 `budgetOk = caseBudgetOk && baselineHealthy && wallOk`；返回的 `reason` 用英文短码说明未过项（如 `'OK'`、`'CASE_BUDGET_RESERVE'`、`'WALL_CLOCK_RESERVE'`、`'BASELINE_VAL_INCOMPLETE'`）。若 `reason == 'BASELINE_VAL_INCOMPLETE'` 且循环根本未跑，`rsi-runner` 在 Policy 正常结束后（`test_h0`/`test_ht` 也会如实执行并在失败时给不完整结果）由 `finalize`/状态守卫给出最终状态（`test_h0`/`test_ht` 未完成 → `COMPLETED_INCOMPLETE_TEST` 或 `BUDGET_EXHAUSTED`，如实报告，不冒充 `COMPLETED`）。

- `POST /internal/v1/rsi/experiments/{id}/rounds/persist`（`persistRound` 调用，平台在单事务内完成）：
  - 请求体：
    ```json
    {
      "roundNo": 1,
      "parentVersion": "paper-agent@0.5.0-rsi1",
      "candidateVersion": "cand-3f9a1c2b8e014abc",
      "candidateDiff": [ { "path": "plugins/paper-instructions/prompts/paper-behavior.md", "change": "modify", "beforeSha256": "...", "afterSha256": "...", "beforeBytes": 120, "afterBytes": 165, "summary": "..." } ],
      "selectorReason": "{\"version\":1,...}",
      "selectorReasonCode": "ACCEPTED",
      "status": "COMPLETED",
      "memoryVersion": "mem-...",
      "reflectionVersion": null,
      "summary": "R1 accepted on val",
      "accepted": true
    }
    ```
  - 平台事务逻辑（不加物理外键，应用层校验）：
    1. 校验实验存在且未软删除、`roundNo` 为整数且在 `1..budget.maxRounds`（`no-change`/被拒轮同样占用一个轮次号）、`candidateVersion`/`parentVersion` 非空 ≤ 64 字符、`selectorReason` 为合法 JSON 字符串（解析后必须是 JSON 对象且含布尔键 `accepted`，且 `body.accepted` 必须与解析出的 `selectorReason.accepted` 一致，不一致返回 `422 INVALID_SELECTOR_REASON`）；
    2. `INSERT` 或 `UPDATE` `rsi_rounds (experiment_id, round_no)`：若行已存在（例如 R05 桥接预登记过该候选 `RUNNING` 行）：
       - 检查已有行的 `candidate_version` 必须等于请求的 `candidateVersion`（对 `outcomeKind == 'SELECTED'` 的正常验证分支恒相等，因为桥接预登记的就是该候选标签；对 `NO_CHANGE`/`GUARD_REJECTED` 分支桥接从未跑过验证所以不存在预登记冲突），不等返回 `409 ROUND_CANDIDATE_CONFLICT` 不改库；
       - 更新 `status = 'COMPLETED'`、`parent_version`、`candidate_diff`（JSON 序列化）、`selector_reason`、`selector_reason_code`、`memory_version`（请求非 null 非空则写入，否则保留原值或置 `NULL`）、`reflection_version`（同理）、`summary`、`updated_at`；
       - 行不存在则插入新行（`created_at`/`updated_at` 写当前时间，`deleted_at = NULL`）。
    3. `accepted == true` 时：校验该轮未被软删除且刚写入 `status = 'COMPLETED'`，将 `rsi_experiments.selected_round_no = roundNo`（单调递增的轮次直接指向最新晋级轮，符合「最后一次晋级轮次」定义）；`accepted == false` 时**不修改 `selected_round_no`**（保持上一次晋级指针，从未晋级则为 `NULL`）。
    4. 提交事务后返回 `200`：`{ recorded: true, accepted, selectedRoundNo: <int，null 时返回 0>, roundStatus: 'COMPLETED' }`。
  - `persistRound` 插件内部行为（对应上表 `contract.rsi-persist-round`）：
    - `outcomeKind == 'SELECTED'`：读取 `context.artifacts.readJson(input.selectorDecisionRef)` 得到完整 `decision` JSON 对象，序列化为 `selectorReason` 字符串；`selectorReasonCode = decision.reasonCode`；`accepted = input.selectorAccepted && decision.accepted`；`candidateVersion = input.roundCandidateVersion`；`candidateDiff = JSON.parse(input.diffJson)`。
    - `outcomeKind == 'NO_CHANGE'`：合成规范 `selectorReason` 对象：`{ version: 1, comparable: true, coverageNotDecreased: true, zeroRegression: true, passRateImproved: false, candidateFeasible: true, accepted: false, reasonCode: 'NO_EFFECTIVE_CHANGE', executed: false, regressionTolerance: <config>, guardCaseIds: [], regressedCaseIds: [], guardViolations: [], note: 'No effective candidate change proposed; parent retained' }`（四项布尔键都保留——前 three 项按「未引入退化/越界但无提升」如实记录并在 `executed: false` 标明未跑验证，或统一将四项设为 `false` 避免误导——**固定为：未实际验证的轮次四项判定键全部写 `false`**，表示未经四项通过证明，`executed: false` 表示未执行验证评测，`reasonCode: 'NO_EFFECTIVE_CHANGE'`，更诚实不歧义）；`selectorReasonCode = 'NO_EFFECTIVE_CHANGE'`；`accepted = false`；`candidateVersion = input.parentVersion`（无新候选，`rsi_rounds.candidate_version` 列 NOT NULL 存父标签）；`candidateDiff = []`。
    - `outcomeKind == 'GUARD_REJECTED'`：合成规范 `selectorReason` 对象：`{ version: 1, comparable: false, coverageNotDecreased: false, zeroRegression: false, passRateImproved: false, candidateFeasible: false, accepted: false, reasonCode: 'TARGET_VIOLATION', guardReasonCode: input.guardDetailCode, executed: false, regressionTolerance: <config>, guardCaseIds: [], regressedCaseIds: [], guardViolations: [], note: 'Candidate rejected by Target/diff guard before validation; parent retained' }`；`selectorReasonCode = 'TARGET_VIOLATION'`；`accepted = false`；`candidateVersion = input.roundCandidateVersion`（被拒候选标签供审计）；`candidateDiff = JSON.parse(input.diffJson)`。
    - 读取 `memoryVersion`/`reflectionVersion`（见第 5 节「版本归属读取规则」），调 `POST /internal/v1/rsi/experiments/{id}/rounds/persist`；成功后计算返回值：`nextIncumbentRef = accepted ? input.candidateRef : input.parentCandidateRef`；`nextMeasurementRef = accepted ? input.candidateValidationRef : input.parentMeasurementRef`；`nextSelectedRoundNo = resp.selectedRoundNo`（DB `NULL` 映射为 `0`）；`recorded: true`。若平台返回 `409`/`422`（非幂等冲突的数据冲突），向上抛错让执行器显式失败，不静默吞掉导致库表与内存状态不一致；网络瞬断重试 3 次（`POST .../rounds/persist` 对 `(experiment_id, round_no)` 同 `candidateVersion` 是幂等覆盖更新，重试安全）。

- `POST /internal/v1/rsi/experiments/{id}/finalize`（`finalize` 调用，平台单事务计算与落库）：
  - 请求体：`{ incumbentCandidateRef: string, testH0MeasurementRef: string（可空字符串）, testHtMeasurementRef: string（可空字符串）, stopReason: string, testH0RunId?: string, testHtRunId?: string }`（桥接/finalize 插件从 `testH0MeasurementRef`/`testHtMeasurementRef` 对应 Measurement 的 `profile.platformRunId` 提取出 `testH0RunId`/`testHtRunId` 传入——非空字符串才传，平台优先按这两个精确 `runId` 核对它们确属本实验且 `run_purpose == 'RSI_TEST'`，防止按轮次查错复跑）。
  - 平台从 MySQL `benchmark_runs` / `benchmark_results` 读取并判定（数据源以数据库为准，不信执行器自报分数）：
    - `testH0Run` = `testH0RunId` 指定的 `RSI_TEST` 运行（校验属于本实验）；未传时回退查找本实验 `run_purpose='RSI_TEST'` 且 `agent_release_id = base_release_id` 的最新 `created_at` 运行；
    - `testHtRun` = `testHtRunId` 指定的 `RSI_TEST` 运行（校验属于本实验）；若请求未传有效 `testHtRunId` 且 `testHtRun` 未找到，回退查找本实验 `run_purpose='RSI_TEST'` 且（`selected_round_no` 非空时对应 `candidate_version` 或 `agent_release_id = base_release_id`）的最新运行；若 `H_T` 与 `H_0` 为同一主体（`selected_round_no` 为 `NULL`，即 `H_T = H_0`），`testHtRun` 应等于 `testH0Run`（桥接对同一主体同一测试集合幂等命中同一 `runId`，见下）；
    - 单次独立测试是否「完整完成」（`testOneComplete(run)`）：`run != null` 且 `run.status == 'COMPLETED'` 且 `PENDING_REVIEW == 0` 且 `NOT_RUN == 0`（允许 `INFRA_ERROR > 0` 但 `coverageRate` 与 `INFRA_ERROR` 计数如实展示；若希望更严要求 `INFRA_ERROR == 0` 才算完整——按 SRS「若独立测试中途异常中断，实验置 `COMPLETED_INCOMPLETE_TEST`」与 03 §5.3「非预算原因未完整完成」，`INFRA_ERROR` 是已完成判定的运行内异常用例，不算中途中断；本批固定按上面四个条件判断，测试运行被杀死/卡在非终态或含未复核/未跑用例即判不完整）。
    - 结果分支：
      - `bothComplete = testOneComplete(testH0Run) && testOneComplete(testHtRun)` 为 `true`：
        - `execution_status = 'COMPLETED'`，`adoption_status = 'CANDIDATE_READY'`；
        - `valDelta`：从初始基线验证（`run_purpose='RSI_VAL'`, `rsi_round_no=0` 最新有效运行）与最终父验证（`selected_round_no` 非空时该轮对应的 `RSI_VAL` 最新有效运行，否则用基线验证运行）计算通过率差值百分点：`(passRateFinalVal - passRateBaseVal) * 100`（四舍五入保留 2 位小数，数值型如 `25.0`；若分母为 0 或无对应运行则为 `null`）；
        - `testDelta`：若 `testHtRun.id == testH0Run.id`（`H_T == H_0`）则精确为 `0.0`；否则为 `(testHt.passRate - testH0.passRate) * 100`（保留 2 位小数，`testH0.passRate` 或 `testHt.passRate` 为 `null` 时 `testDelta` 为 `null`）；绝不把 `valDelta` 或上一轮差值当 `testDelta`；
        - `selectedRoundNo` = `rsi_experiments.selected_round_no`（保持指针不变），最终候选 `candidateVersion` = 该轮 `candidate_version`（`selectedRoundNo` 为 `NULL` 时对外返回 `finalCandidateVersion = null`、`effectiveAgentReleaseId = base_release_id`，报告明确 `hTEqualsH0: true`）；
      - `bothComplete` 为 `false`：
        - 检查是否是预算/墙钟硬顶耗尽：若请求 `stopReason` 为 `BUDGET_HARD_CAP` 或平台判定当前 `budget_json` 硬预留已无法支持重跑测试（由执行器决定调用 `/finalize` 还是 `/status` 置 `BUDGET_EXHAUSTED`）：若进入 `/finalize` 且 `bothComplete == false`，实验 `execution_status` 置 `'COMPLETED_INCOMPLETE_TEST'`（若 `execution_status` 当前已是 `BUDGET_EXHAUSTED` 终态则不覆盖终态，直接返回当前状态），`adoption_status` 保持 `'NONE'`（不置 `CANDIDATE_READY`），`testDelta` 写 `null`（JSON `null`，绝不复用上一轮数值）；
        - `valDelta` 仍按上面公式如实给出（若有）或 `null`，报告必须带 `warning: '独立测试验证未完成'` 和 `testIncomplete: true`。
    - `summary` 列更新：在原有 `summary` JSON 对象上保留 `frozen` 与 `cancelReason`（如有），写入/覆盖 `result` 子对象：
      `{ stopReason, selectedRoundNo: <int|null>, finalCandidateVersion: <string|null>, hTEqualsH0: <bool>, valDelta: <number|null>, testDelta: <number|null>, testH0RunId: <string|null>, testHtRunId: <string|null>, testIncomplete: <bool>, warning: <string|null>, finalizedAt: <ISO> }`。
    - 硬红线：本接口**绝不 INSERT/UPDATE `agent_releases`**，绝不更新 `agents.active_release_id` 或 `agents` 表，不写 `adopted_by`/`adopted_at`（`adopted_by`/`adopted_at` 保持 `NULL`）。管理员采用/回退（含 ES384 签名发布与客户端验签切换）属于 R21（`PUT /api/v1/admin/agents/{agentKey}/active-release` 等后续接口），本批后端不实现也不通过 `POST /finalize` 触发。
  - 接口响应 `200`：`{ executionStatus, adoptionStatus, status, testDelta: number|null, valDelta: number|null, testCompleted: boolean, selectedRoundNo: int|null, summary: <解析后的 summary 对象> }`。
  - `finalize` 插件（`rsi.finalize`）返回映射为契约 output（全必填）：`{ finalized: true, executionStatus: resp.executionStatus, adoptionStatus: resp.adoptionStatus, testDelta: resp.testDelta === null ? 0 : resp.testDelta, testCompleted: resp.testCompleted }`（插件输出 `testDelta` 用 `0` 占位时靠 `testCompleted: false` 标明无效，平台 API 与报告里真实值是 `null`——在接口文档与代码注释写明避免误用）。

#### 5. Memory 与 Reflection 配置及版本追踪（`FR-M6-06`、`AC-M6-03`）

- `memory.yaml`（每个实验目录生成一份，字段已对照上游 `src/contracts/runtime-evolution.ts` `runtimeEvolutionFileSchema('memory')` 校验）：

```yaml
trigger: { 'on': after-step, step: train }
evidence:
  view: training-summary
  includeSteps: [train]
  excludeSteps: [
    preflightBudget, savePreflightBudget, baselineVal, saveBaseline, search,
    loopBudgetCheck, applyLoopBudget, stopOnBudget, setBudgetStopReason,
    breakForBudget, propose, guardCandidate, validateAndSelect, validate,
    select, persistCandidate, applySelectionState, persistSkipped,
    applySkipState, finishStopReason, checkStopAtScore, setStopAtScoreReason,
    fillMaxRoundsReason, setMaxRoundsReason, enterIndependentTesting,
    independentTest, testH0, testHt, saveTestMeasurements, finalizeRun
  ]
  maxMaterialBytes: 262144
targets:
  include: [proposer]
budget: { timeoutSeconds: 300 }
```

  要点：`trigger.on` 对 Memory 只允许 `'loop'` 或 `'after-step'`，这里用 `'after-step'` 挂在步骤 ID `train` 后；`includeSteps: [train]` 是主白名单（上游把步骤 ID 解析为 flow location 后只放行匹配步骤），`excludeSteps` 列出除 `train` 外全部 30 个步骤 ID 作第二层收紧；`view: training-summary` 不带执行过程明细；`excludeBindings` 不设置，避免把同样由 `evaluator` 绑定执行的 `train` 步骤误排除；`maxMaterialBytes` 放在 `evidence` 下（memory 的 `budget` 只允许 `timeoutSeconds`）；不写已删除的 `implementation.config.prompt`，使用上游 `memory-agent` 多角色经验库机制，Memory 只向绑定名 `proposer` 注入。单元测试遍历 `policy.yaml` 全部步骤 ID，断言 `includeSteps ∪ excludeSteps` 恰好等于全部步骤 ID 且交集只有 `train`，保证以后改步骤名不会漏配把验证/测试步骤放进 Memory。
- `reflection.yaml`（每个实验目录生成一份，对照 `runtimeEvolutionFileSchema('reflection')` 校验；Recipe 中 `reflection: { configFile: ./reflection.yaml }` 引用，当实验 `reflectionEnabled=false` 时 Recipe 写 `reflection: false`）：

```yaml
trigger: { 'on': loop-iteration, every: 1 }
evidence:
  view: training-summary
  window: cumulative
  includeSteps: [train, propose]
  excludeSteps: [
    preflightBudget, savePreflightBudget, baselineVal, saveBaseline, search,
    loopBudgetCheck, applyLoopBudget, stopOnBudget, setBudgetStopReason,
    breakForBudget, guardCandidate, validateAndSelect, validate, select,
    persistCandidate, applySelectionState, persistSkipped, applySkipState,
    finishStopReason, checkStopAtScore, setStopAtScoreReason,
    fillMaxRoundsReason, setMaxRoundsReason, enterIndependentTesting,
    independentTest, testH0, testHt, saveTestMeasurements, finalizeRun
  ]
targets:
  include:
    proposer: ['/prompt']
budget: { timeoutSeconds: 300, evidenceBytes: 262144 }
```

  要点：`trigger.on: loop-iteration` 按每轮迭代边界触发（不使用 `loop-end` 导致大循环全部跑完才修订），让后续轮次的 `propose` 能读到修订后的提议提示词；`includeSteps` 固定只放 `[train, propose]`，不放 `select` 或 `validate`——已核对上游 `evidence.ts` 第 368–370 行，凡进入证据集的调用若其 `output.measurementRef` 为字符串会被 `addMeasurement` 自动拉入测量快照，`selector` 按 `contract.selector-metrics` 输出含 `measurementRef`（验证集 Measurement ref），放进去会把验证集聚合指标带进 Reflection；`propose` 输出只有 `candidateRef`/`diffRef`/`rationale`/`status`，输入 `evidenceRefs` 只含训练 Measurement。`targets.include` 为 `{ proposer: ['/prompt'] }`：`proposer` 是绑定名，`'/prompt'` 是字符串数组元素，指向 `proposer.agent` configSchema 中带 `x-rsi-path: 'file'` 的 `prompt` 属性 JSON pointer（上游 `ResourceSelection` schema 要求值为 `'*'` 或字符串数组，不能写标量字符串 `'/config/prompt'`），只指向实验私有 `proposer.md` 副本，不能改 `agentRef`、模型参数或 Target/Selector/Evaluator 配置；不写 `parameters`（禁止标量配置修订）。`budget` 的 `timeoutSeconds` 和 `evidenceBytes` 对 reflection 均合法。单测同样断言 `includeSteps ∪ excludeSteps` 恰好等于全部步骤 ID 且两者交集为空。
- 版本归属读取与落库（`memory_version` / `reflection_version` 列，`VARCHAR(64)`）：
  - `persistRound` 插件在每轮落库时，通过 `context.facts` 读取上游已核实的 fact kind（`calls`、`evolution-runs`、`revisions` 均为上游真实使用的 kind 名）定位**本轮 `propose` 调用实际使用的资源版本**：
    1. 在 `facts.list('calls')` 中找到 `bindingId === 'proposer'`、`status === 'succeeded'` 且创建顺序最新的调用记录（当前 Policy 刚执行完该轮 `propose`，或若本轮未执行到 `propose`——本批所有 `persistRound` 都在 `propose` 之后，必有本轮 `propose` 记录；通过 `callId` 与 `input.parent == state.incumbent` 辅助匹配最近一条），取其 `callId` 与 `revisionRef`（上游 `evidence.ts` 已证实 `call.record.revisionRef` 字段存在）。
    2. `reflection_version`：若实验开启了 Reflection 且能解析到本轮 `propose` 实际使用的提议提示词内容/修订记录（从该 `propose` 调用关联的 `revisions` 记录或当前生效的实验 `proposer.md` 副本文件字节），计算规范版本标签 `'ref-' + sha256(内容或 revisionRef 字符串).slice(0, 12)`；Reflection 关闭时写 `null`（`""` 在插件内转换为请求 `reflectionVersion: null`），首轮无修订时标签也如实反映初始提示词哈希（如 `'ref-<初始prompt哈希12位>'`，后续若 Reflection 改了 `proposer.md`，哈希随之改变，天然区分版本！）。
    3. `memory_version`：从 `facts.list('evolution-runs')` 找 `memoryRef` 非空且 `status` 为终态（`'activated'`/`'updated'`/`'no-change'`）且发生在本轮 `propose` 调用之前的最新一条 Memory 演化记录，用其 `memoryRef` 字符串算 `'mem-' + sha256(memoryRef).slice(0, 12)`（若 `evolution-runs` 尚无 `memoryRef`（如首轮 Memory 未产出非空经验库），则用 `'mem-initial'` 或按当前 Memory 快照 `memoryRef`/`facts.list('revisions')` 中对应 Memory 修订记录 `ref` 生成 `'mem-' + sha256(ref).slice(0,12)`——同一 Memory 快照在多次未更新轮次得到同一哈希，Memory 更新后哈希改变，天然可追溯）。取不到任何 Memory 信息时写 `null` 并在验收中检查 Memory 正常产出后不再为 `null`。
  - 同步在 `rsi_experiments.optimizer_resource` 或 `summary.result` 中记录优化器模型标识与 ARSI 提交摘要（不存密钥）；`memoryVersion`/`reflectionVersion` 也随 `persistRound` 写入 `rsi_rounds` 对应列（`V004` 已建列，本批不再加迁移）。
  - 同时保证「后续提议确实读取了对应版本」可核对：把每轮 `propose` 的 ARSI `callId` 或 `revisionRef` 与 `memory_version`/`reflection_version` 的映射写入 `rsi_rounds.summary`（JSON 文本对象 `{ proposeCallId, proposerRevisionRef, memoryVersion, reflectionVersion, optimizerModel }`），AC-M6-03 直接从 `calls` 事实记录和 `.rsi/` 快照交叉核对「`propose` 调用读取的 `revisionRef` 与 Memory 注入快照版本」与落库的 `memory_version`/`reflection_version` 一致，而不是只查列非空。

#### 6. 独立测试运行复用与对照口径（`H_0` vs `H_T`）

- `evaluator.paper-benchmark` 在 R06 保持 R05 契约不变（仍只收 `{ candidateRef, taskIds }`），对 `RSI_TEST` 的幂等键包含 `(experimentId, runPurpose='RSI_TEST', rsiRoundNo=0, subjectKey, bundleDigest, sortedTestTaskIds)`：
  - 当 `selected_round_no` 为 `NULL`（没有任何候选晋级，`H_T = H_0`）：`testHt` 的 `candidateRef` 就是初始 `state.incumbent`（H0），其 `bundleDigest == baselineBundleDigest`，与 `testH0` 解析到完全相同的 `agentReleaseId`、`bundleDigest` 和幂等键 → 平台幂等命中返回同一个 `runId`（第二次调用返回 `200`，不新建 `benchmark_runs` 行、不消耗第二份用例执行预算）；`finalize` 检测到 `testHtRunId == testH0RunId`，`hTEqualsH0 = true`、`testDelta = 0.0`、报告明确写明「无候选晋级，最终版本即初始基线 H0」，不制造虚假提升也不重复跑同一模型。
  - 当有候选晋级（`H_T != H_0`）：`testHt` 的 `candidateRef` 为最终选中候选的 `candidateRef`（Policy `state.incumbent` 在每次晋级时已更新为该候选的 `candidateRef`；连续两轮晋级后 `state.incumbent` 是最后一轮胜出的候选，即使它最后未被测试，它就是当前最优有效版本——注意：如果最后一轮候选**被拒**，`state.incumbent` 保持上一次胜出的候选，不会被拒绝的候选覆盖！），其 `candidateVersion` 已在对应晋级轮登记过 `rsi_rounds`，内部运行受理候选归属校验通过，`test_h0` 与 `test_ht` 各自一条 `RSI_TEST` 运行（`rsi_round_no = 0`），使用同一 `test_suite_id`、同一 `corpus_rev`、同一 `evalImageDigest`、同一冻结目标模型部署与生成参数、同一 `evaluator_version`（硬预留预算保证两次测试预算都在）。
  - 复跑/重试：`POST /internal/v1/rsi/runs` 幂等键保证同一个 `test_h0`/`test_ht` 逻辑调用重试不重复执行；若报告展示同一 `(experiment_id, run_purpose, rsi_round_no)` 下因显式不同幂等键存在多条运行，按 `database-design.md` 取最新有效（非 `CANCELLED`/`FAILED`）运行并保留全部链接，不缓存派生 delta 到 `rsi_rounds`。

#### 7. 维护台「反馈与 RSI」只读完整呈现（页面边界，R06 补全）

- 后端接口支持：扩展 R04 `GET /api/v1/admin/rsi-experiments/{id}`（管理员视图）补充派生对照信息（也可以在详情接口返回中直接带上，便于前端一次渲染）：
  - `baselineValidation`（轮 0 验证摘要：运行 `id`、`status`、`passRate`、`coverageRate`、`outcomeCounts`）；
  - 每轮 `rounds[i]` 除已有字段外补 `valComparison`（该轮验证运行摘要：`runId`、`status`、`passRate`、`candidateVersion`，从 `(rsi_experiment_id, rsi_round_no, run_purpose='RSI_VAL')` 查询）、`trainRun`（该轮训练运行 ID 与通过率摘要）；
  - `independentTest` 对象：
    - `h0`：`{ runId, status, passRate, coverageRate, outcomeCounts, modelDeploymentId, corpusRev, evaluatorVersion }` 或 `null`（未跑时）；
    - `ht`：同上结构（`hTEqualsH0` 时 `runId` 与 `h0` 相同）或 `null`；
    - `hTEqualsH0`（boolean，`selectedRoundNo == null` 时为 `true`）、`selectedRoundNo`（int 或 `null`）、`finalCandidateVersion`（string 或 `null`，最终选中候选版本标签，无晋级为 `null`）；
    - `testDelta`（number 或 `null`，单位百分点，如 `25.0`；测试未完整完成时严格为 `null`）、`valDelta`（number 或 `null`）；
    - `testIncomplete`（boolean，`executionStatus == 'COMPLETED_INCOMPLETE_TEST'` 或测试未完成时为 `true`）、`warning`（string 或 `null`，`testIncomplete` 时固定包含 `'独立测试验证未完成'` 文案）；
    - `cases`：当 `h0` 和 `ht` 都存在且有结果行时，给出独立测试逐例对照数组（按 `benchmarkCaseId` 对齐）：每项 `{ benchmarkCaseId, caseKey, h0Verdict, htVerdict, change }`（`change` 为 `'improved'`（H0 非 PASSED 且 HT PASSED）、`'regressed'`（H0 PASSED 且 HT 非 PASSED，含变 `FAILED`/`INFRA_ERROR`/`PENDING_REVIEW` 分类如实看原 verdict）、`'unchanged'`）以及两边可查看证据的链接标识（管理员点进对应运行详情用 008 已有证据接口查看，不在实验接口里直接塞回答全文）；
    - 派生口径实时由 `benchmark_results` 计算（遵循 `database-design.md`：查询实时值随最新 `verdict` 变化；`summary.result` 中的数值是 `finalize` 时刻的快照记录，管理员详情响应里明确标出 `snapshot` 与实时派生值——为避免前端显示两套不一致数字，详情 `independentTest.testDelta` 统一返回**实时计算值**（测试运行已完成且含 `PENDING_REVIEW == 0` 时实时算，未完成时返回 `null`），`summary.result` 快照仅作审计字段保留在 `summary` 中，页面只展示实时字段）。
- 前端（`packages/dsh-benchmark/src/client/benchmark-console.js`「反馈与 RSI」页签 RSI 部分，沿用现有组件与 `--dsw-*` 主题，不复制原型 HTML）：
  - 实验列表在 R04 基础上增加展示列/徽标：`policyId`（首期显示 `WikiSkill (policy.paper-wikiskill)`）、当前轮次（`rounds.length` / `maxRounds`）、`selectedRoundNo` 与当前最优版本（无晋级显示「基线 H0」）、`executionStatus` 与 `adoptionStatus`（`CANDIDATE_READY` 显示「候选待审批（未上线）」徽标，明确提示不会自动切换线上版本）；「发起新 RSI 实验」仍按 R04 边界不在本批开放本地假创建（管理员可通过 API 创建，页面提示走管理员创建入口）。
  - 实验详情弹窗（或抽屉）分区只读展示：
    1. 冻结条件与预算：`baseReleaseId`、`targetModelDeploymentId` 与模型标识、`runtimeProfileDigest`、`evaluatorVersion`、三套评测集 ID 与题数、`targetScope`、`policyId`、`budget`（`caseExecutionLimit`、`hardReserveTestCases`、`usedCaseExecutions` 等）；
    2. 迭代记录表：每轮一行显示 `roundNo`、`parentVersion` → `candidateVersion`（`candidateVersion == parentVersion` 时标「无改动」）、`candidate_diff` 改动文件路径列表与摘要展开、`selector_reason` 四项判定徽标（`comparable`、`coverageNotDecreased`、`zeroRegression`、`passRateImproved` 各显示通过/未过）、`reasonCode`、`selectorReasonCode`（`ACCEPTED` 绿色/成功色标「晋级」，其余标「保留父版本」）、`memoryVersion`/`reflectionVersion`；点击可展开/跳查看该轮关联训练与验证运行（链接到运行详情 ID，不伪造跳转路由——在弹窗内展示对应 `runId` 和通过率摘要即可）；
    3. 独立测试对照区：并排显示 `H_0` 与 `H_T` 的 `passRate`（`null` 显示 `—` 不显示 `0%`）、`coverageRate`、`outcomeCounts` 五态计数、`testDelta`（`null` 显示「未完成」，非 `null` 显示带符号百分点如 `+25.00 pt` / `0.00 pt`）；`testIncomplete`（或 `executionStatus == 'COMPLETED_INCOMPLETE_TEST'`）时在详情顶部显示醒目的警示条「独立测试验证未完成」；`selectedRoundNo == null` 时显示提示「历轮无候选晋级，H_T 等于初始基线 H_0」；逐例对照小表列出 `caseKey`/`benchmarkCaseId`、H0 判定、HT 判定和变化方向（提升/退化/不变）。
  - 仍**不显示**「采用」「一键上线」「回退」可执行按钮（R21 范围）；页面底部或候选状态旁用文字提示「候选采用与 ES384 签名发布将在后续版本（R21）由管理员显式操作」。有非终态实验时继续 `3s` 轮询，卸载清理定时器，F5 刷新从后端恢复全部展示。

### 2.2 本批暂不包含（明确划给后续小需求）

- 人工点击「采用」后打包候选、生成 ES384 签名发布清单、写入 `agent_releases`、切换 `agents.active_release_id`、客户端验签后新会话切新版/老会话留旧版及一键回退——归 **R21**（父任务 `5.5` 后半段与 `AC-M6-04` 采用/回退部分、`agent-improvement` 规格「经评审采用并回退候选」Scenario）。本批 R06 到 `adoptionStatus = CANDIDATE_READY`（测试完整完成时）为止。
- 反馈点赞点踩授权转训练用例（R19/R14，本批训练集由已审核发布的 `RSI_TRAIN` 冻结评测集提供）；阶段 5 论文工具链挂载进化后 Skill（R21/任务 `5.6`）；完整账号登录/CSRF（R08）；模型网关与三模式切换（R22，阶段 6）。
- Harness²、GEPA 的具体 Policy 实现与自动跨方法挑选；跨方法对照报表的专门页面（本批只保证底座不写死单候选策略、`policyId` 贯穿记录；未来接入 GEPA 多候选/轮时按 03 §9.1 扩展候选明细表，不在本批提前建表）。
- 实验中断后的断点自动续跑（DEC-05 与 SRS `FR-M6-03` 明确首期中断不自动续跑；已完成轮次、候选和证据永久保留可查，但已取消/失败/预算耗尽实验不重入队列续跑）。`rsi-runner` 进程崩溃后，平台对应实验不会自动从中间轮次恢复（首期策略：进程重启后若发现某实验处于非终态 `RUNNING`/`INDEPENDENT_TESTING` 但没有本进程持有的活跃执行句柄——视为孤儿运行中的实验，执行器可选择继续将其取消收敛到 `CANCELLED` 或标记 `FAILED` 并保留已完成轮次证据；本批固定策略：`rsi-runner` 启动时把本实例无法续跑的孤儿 `RUNNING` 实验请求级联取消收敛到 `CANCELLED`（先标 `CANCELLING` 再取消子运行），绝不静默从头重跑覆盖历史，符合「首期中断不自动续跑」且避免僵尸实验永远卡在 `RUNNING`）。

## 3. 接口契约与配置模板汇总

### 3.1 新增/补齐的内部接口与字段

| 方法与路径 | 凭证与范围 | 请求 / 变更 | 成功响应 | 关键错误 |
| --- | --- | --- | --- | --- |
| `GET /internal/v1/rsi/queue`（已在 R04 `009` 定义） | 任意有效 `RSI_RUNNER` `rsitok` | 无 | `200 { items: [ { id, createdAt } ] }`（仅 `QUEUED` 实验，按 `created_at, id` 升序） | `401`；`403`（`RSI_OPTIMIZER`） |
| `GET /internal/v1/rsi/experiments/{id}`（`RSI_RUNNER` 视图补字段） | 本实验 `RSI_RUNNER` | — | 在 R04 字段基础上增加 `usage: { usedCaseExecutions }`、`runningSince`、`trainSuiteId`、`valSuiteId`、`testSuiteId`（便于直接取用，若已有 `suites` 内 ID 则同值）、`summary`（对象）、`reflectionEnabled`（boolean） | 同 R04 |
| `GET /internal/v1/rsi/runs/{runId}/comparison`（字段已在 R04 `009` 列全） | 本实验 `RSI_RUNNER` | — | 在 R04 字段上确认包含 `modelFingerprint`、`modelParametersHash`、`evalImageDigest`、`evaluatorVersion`、`runtimeProfileDigest`、`corpusRev` | 同 R04（`RSI_OPTIMIZER` 仍 `403`） |
| `POST /internal/v1/rsi/experiments/{id}/status`（可选附带优化器描述） | 本实验 `RSI_RUNNER` | `{ targetStatus, reason?, optimizerResource? }`（`optimizerResource` 非空字符串 ≤ 256，仅入 `RUNNING` 时写入） | 同 R04 | 同 R04 |
| `POST /internal/v1/rsi/experiments/{id}/rounds/persist`（本批新增） | 本实验 `RSI_RUNNER` | `{ roundNo, parentVersion, candidateVersion, candidateDiff: [...], selectorReason: string(JSON), selectorReasonCode, status: 'COMPLETED', memoryVersion?: string|null, reflectionVersion?: string|null, summary?: string, accepted: boolean }` | `200 { recorded: true, accepted, selectedRoundNo: int(0 表示 null), roundStatus: 'COMPLETED' }`；单事务 upsert `rsi_rounds` + 可选更新 `selected_round_no` | `401`/`403`；`404`；`422 INVALID_SELECTOR_REASON`（JSON 非法或 `accepted` 不一致）、`422`（`roundNo` 越界等）；`409 ROUND_CANDIDATE_CONFLICT`（已有轮次行 `candidate_version` 不符） |
| `POST /internal/v1/rsi/experiments/{id}/finalize`（本批新增） | 本实验 `RSI_RUNNER` | `{ testH0RunId?: string, testHtRunId?: string, stopReason: string, allowFromRunning?: boolean }`（ID 空字符串按未传处理） | `200 { executionStatus, adoptionStatus, status, testDelta: number\|null, valDelta: number\|null, testCompleted: boolean, selectedRoundNo: int\|null, summary }` | `401`/`403`；`404`；`422 RSI_RUN_PURPOSE_MISMATCH`（传入 `runId` 不属于本实验或非 `RSI_TEST`）；`409 INVALID_RSI_TRANSITION`（实验为 `CANCELLED` 等终态且不可写收尾） |

`rsi.finalize` 插件执行时，先用 `context.readMeasurement` 分别读取输入 `testH0MeasurementRef`/`testHtMeasurementRef`（非空字符串时）并读取其 `profile` artifact 中的 `platformRunId` 作为 `testH0RunId`/`testHtRunId`，连同 `stopReason` 一起调上述 `POST .../finalize`（非补救路径不传 `allowFromRunning` 或传 `false`），拿到平台响应后映射为契约规定的插件 `output`。

`POST .../rounds/persist` 在实验处于 `RUNNING`（或独立测试前）时写入；终态（`COMPLETED`/`CANCELLED`/`FAILED`/`BUDGET_EXHAUSTED`）下再收到 `persist` 返回 `409 INVALID_RSI_TRANSITION` 不改历史。`POST .../finalize` 在实验处于 `INDEPENDENT_TESTING` 时正常写入 `COMPLETED`/`COMPLETED_INCOMPLETE_TEST`；为兼容执行器补救路径（硬预算兜底直接在 `RUNNING` 跑完测试再 `finalize`），允许平台在 `execution_status == 'RUNNING'` 且请求显式带补救标记 `allowFromRunning: true`（布尔可选字段，仅内部 `RSI_RUNNER` 可传）时按合法路径先迁 `INDEPENDENT_TESTING` 再在同一事务收尾到目标终态；否则非 `INDEPENDENT_TESTING` 状态调用返回 `409 INVALID_RSI_TRANSITION`。

### 3.2 Recipe 模板（每个实验在 `<workRoot>/<experimentId>/recipe.yaml` 生成）

```yaml
schemaVersion: rsi.recipe/v1
id: paper-agent-wikiskill
application:
  plugin: application.harness
  config:
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }
policy:
  id: policy.paper-wikiskill
  config:
    maxRounds: 2
    stopAtScore: null
    regressionTolerance: 0
    guardCaseIds: []
    goal: "Improve paper-agent citation and evidence-grounding behavior using authorized training failures, preserving passing behaviors and never memorizing case answers."
    dataset:
      trainTaskIds: ["<RSI_TRAIN benchmarkCaseIds...>"]
      validationTaskIds: ["<RSI_VAL benchmarkCaseIds...>"]
      testTaskIds: ["<RSI_TEST benchmarkCaseIds...>"]
    allowedPaths:
      - "plugins/paper-instructions/prompts/paper-behavior.md"
      # ... 其余来自动态 target.yaml 的白名单路径
    maxChangedFiles: 4
    maxChangedBytes: 65536
bindings:
  agent:
    plugin: agent.pi
    config:
      model: ${OPTIMIZER_MODEL}
      base_url: ${OPTIMIZER_ENDPOINT}
      api_key: ${OPTIMIZER_API_KEY}
      timeoutMs: 1800000
      executionTimeoutMs: 3600000
  proposer:
    plugin: proposer.agent
    config:
      agentRef: agent
      prompt: ./proposer.md
      evidenceView: training-summary
      delivery: files
  evaluator:
    plugin: evaluator.paper-benchmark
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
      pollIntervalMs: 3000
      runTimeoutMs: 3600000
  selector:
    plugin: selector.paper-dec05
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
      regressionTolerance: 0
      guardCaseIds: []
  budgetGuard:
    plugin: rsi.budget-guard
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
  targetGuard:
    plugin: rsi.target-guard
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
      maxChangedFiles: 4
      maxChangedBytes: 65536
  persistRound:
    plugin: rsi.persist-round
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
      regressionTolerance: 0
      guardCaseIds: []
  experimentStatus:
    plugin: rsi.experiment-status
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
  finalize:
    plugin: rsi.finalize
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
      runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"
memory: { configFile: ./memory.yaml }
reflection: { configFile: ./reflection.yaml }   # reflectionEnabled=false 时写 false
budget:
  elapsedWallMs: 7200000
  evaluationRuns: 12
  operations: 400
```

- 环境变量注入：`rsi-runner` 在调用 ARSI `Recipe.load` 前，将当前实验的 `id` 与 `rsitok` 分别注入子运行时/进程环境变量 `PAPER_AGENT_EXPERIMENT_ID`、`PAPER_AGENT_PLATFORM_URL`、`PAPER_AGENT_RSI_RUNNER_TOKEN`（进程环境仅当前 `rsi-runner` 进程可读；`agent.pi` 的优化器模型调用配置只拿 `OPTIMIZER_MODEL`/`OPTIMIZER_ENDPOINT`/`OPTIMIZER_API_KEY`，ARSI `agent.pi` 子进程/会话默认继承环境变量时**必须隔离**：在传给 `agent.pi` 的配置或 `agent` 启动环境里剔除 `PAPER_AGENT_RSI_RUNNER_TOKEN` 与 `PAPER_AGENT_RSI_TOKEN_SECRET`，确保提议 LLM 即使通过工具读取环境也拿不到平台高权限 `RSI_RUNNER` 令牌与签名密钥——若 `agent.pi` 用 shell 工具执行命令，Shell 环境应显式过滤 `PAPER_AGENT_*` 敏感变量；这作为 AC-M6-03 环境泄漏检查项）。
  - 同时复核 `agent.pi` 是否允许执行任意 Shell：Proposer 编辑 `candidate/` 文件由 ARSI `proposer.agent` 自带文件编辑工具完成；建议在 `agent.pi` 配置中限制其工作目录为候选工作区且不赋予访问平台凭证的网络权限（`rsi-runner` 容器本身有 `platform-net` 访问权限，因此更重要的是**优化器 Agent 工具进程环境不含任何 `rsitok`/`PAPER_AGENT_RSI_TOKEN_SECRET`**；另外即便优化器工具意外拿到或尝试伪造 HTTP 请求到平台，它没有有效 `rsitok` 就只能拿到 `401`，拿到 `RSI_RUNNER` 的风险通过环境剔除 + 审计测试双重防住；`RSI_RUNNER` 令牌只在 Evaluator/Selector/guard/persist 插件闭包内从 `process.env` 读取并绝不写入 prompt 文本——插件在组装 prompt 相关 artifact 时不包含 config 中的令牌，本批 config 里也根本不传令牌明文只传 `runnerTokenEnv` 变量名）。
  - 更稳的做法（推荐实现）：`evaluator`/`selector`/guards/`persist`/`finalize` 插件在 `create(config, services)` 初始化时一次性从 `process.env[runnerTokenEnv]` 读取令牌字符串存入插件闭包变量，随后立即从 `process.env` 删除该键（或 `rsi-runner` 用独立子进程跑 ARSI Runtime、只在主守护进程内存保留 `PAPER_AGENT_RSI_TOKEN_SECRET`）——本批固定要求：**`PAPER_AGENT_RSI_TOKEN_SECRET` 与全局 `RSI_RUNNER` 主令牌绝不注入运行 `agent.pi` 的环境块**；若 `rsi-runner` 单进程内运行 ARSI，插件初始化时缓存令牌到闭包后从 `process.env` 移除 `PAPER_AGENT_RSI_RUNNER_TOKEN`，且对每个 `OPTIMIZER` 调用审计环境变量列表确认不含该键（可用一条单测/检查脚本验证 `agent.pi` 执行环境无 `PAPER_AGENT_*` token）。这条作为具体可测要求写入 FR-014。

### 3.3 管理员接口增量

- `POST /api/v1/admin/rsi-experiments`（R04 接口补充两个可选字段，均向后兼容）：
  - `reflectionEnabled`（boolean，默认 `true`）：写入 `summary.frozen.reflectionEnabled`；
  - `regressionTolerance`（integer，默认 `0`，范围 `0..valCount`）与 `guardCaseIds`（字符串数组，默认 `[]`，每个元素须属于 `val` 评测集的 `benchmarkCaseId` 或 `caseKey`，不在验证集中的守卫用例返回 `422 INVALID_BENCHMARK_RUN` 或 `AGENT_SUITE_INCOMPATIBLE`——固定返回 `422 AGENT_SUITE_INCOMPATIBLE` 并在 `detail` 说明守卫用例不属于验证集）：写入 `summary.frozen` 与 `budget_json` 审计（放 `summary.frozen` 即可），`rsi-runner` 生成 Recipe 时填入 `policy.config` 与 `selector.config`。
- `GET /api/v1/admin/rsi-experiments/{id}`（管理员详情）：在 R04 字段上增加 `baselineValidation`、`rounds[i].valComparison` / `rounds[i].trainRun`、`independentTest`（字段结构见 2.1 第 7 节）、`usage: { usedCaseExecutions }`；`rounds[i]` 补解析后的 `selectorReasonCode`、`memoryVersion`、`reflectionVersion` 与 `candidateDiff`（数组）。`status` 派生规则保持 R04 口径：`adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`（R06 正常完成后 `adoptionStatus == 'CANDIDATE_READY'`，此时 `status` 为 `'CANDIDATE_READY'`，而 `executionStatus` 单独返回 `'COMPLETED'`——前端详情两个状态分开显示，列表优先显示 `executionStatus` 并用徽标显示 `adoptionStatus`，避免用户只看到 `CANDIDATE_READY` 看不到实验是否跑完）。`api.md` 在交付归并时同步该示例。

## 4. 功能需求（FR）

- **FR-001 队列调度与单活跃实验**：`rsi-runner` 轮询 `GET /internal/v1/rsi/queue` 中的 `QUEUED` 实验并按 FIFO 尝试 `QUEUED → RUNNING`；平台事务保证同时处于 `RUNNING`/`INDEPENDENT_TESTING` 的实验不超过 `max-active-experiments`（默认 `1`），满员时后续实验保持 `QUEUED`，不启动 ARSI Runtime、不消耗训练/验证沙箱资源。`AC-M6-02` 第 3 步两场并发实验第 2 场在排队期间状态保持 `QUEUED`，第 1 场结束后可自动开始。
- **FR-002 冻结条件全程不变**：实验一旦创建并启动，所有轮次的父版本训练、候选验证、`test_h0` 与 `test_ht` 全部使用同一个 `target_model_deployment_id`、冻结生成参数（007 relay 强制）、`runtime_profile_digest`、`evalImageDigest`、`evaluator_version`（规则判分，`llmJudgeEnabled=false`，正式判分 0 次 LLM Judge）与各自集合的冻结 `corpus_rev`。进入 `INDEPENDENT_TESTING` 后平台拒绝新的 `RSI_TRAIN`/`RSI_VAL` 运行受理（返回 `409 INVALID_RSI_TRANSITION`），保证测试不被后续循环污染。
- **FR-003 训练证据驱动的每轮提议与父版本继承**：第 1 轮 `train` 在 H0 上运行（`RSI_TRAIN, rsi_round_no=1`），第 `t` 轮 `train` 在当前 `state.incumbent`（最近一轮晋级的候选，无晋级则为 H0）上运行并收集训练证据；Proposer 只以该轮训练 `measurementRef` 作为 `evidenceRefs` 并结合当前 Memory 提出候选。每轮（包括晋级、拒绝、`no-change`、Target 被拒、候选评测失败轮次，只要循环流程正常走完该轮）都写入恰好一条 `rsi_rounds`（`round_no` 从 1 连续递增、无空洞重复，`status = 'COMPLETED'`），记录真实 `parent_version`、`candidate_version`、`candidate_diff`、`selector_reason`（规范 JSON）与 `selector_reason_code`。
- **FR-004 DEC-05 四项守卫决定晋级**：晋级当且仅当 `selector.paper-dec05` 判定 `comparable && coverageNotDecreased && zeroRegression && passRateImproved` 四项全为 `true`（`selectorAccepted == true` 且 `decision.accepted == true`）。`comparable` 同时检查平台运行 `COMPLETED`、无未复核/未跑、M5-06 五项守卫（同验证集版本、同 `corpusRev`、同评分器、同执行条件含模型指纹与参数摘要/`runtimeProfileDigest`/`evalImageDigest`、可判定 `benchmarkCaseId` 集合完全一致），不能仅凭 `comparisonScopeKey` 相等判可比。通过率比较与覆盖率比较用整数交叉相乘。任一守卫不满足则 `selected_round_no` 不变、`state.incumbent` 保持父版本；四项满足时同事务更新 `rsi_experiments.selected_round_no = roundNo` 和下一轮 `incumbent`/`measurement`。
- **FR-005 无有效改动与越界候选不浪费验证且保留父版本**：Proposer 返回 `no-change`、或候选文件树与父版本 `bundleDigest` 相同时，本轮记 `outcomeKind='NO_CHANGE'`、`selectorReasonCode='NO_EFFECTIVE_CHANGE'`、`accepted=false`、`candidate_diff=[]`、`status='COMPLETED'`，`candidate_version` 落父标签，不提交候选验证沙箱运行，父版本保留。`verifyCandidateDiff` 失败的候选记 `selectorReasonCode='TARGET_VIOLATION'`（`selector_reason.reasonCode='TARGET_VIOLATION'`、`executed=false` 并带细码 `guardReasonCode`），`status='COMPLETED'`、`accepted=false`，父版本保留，越界候选不启动沙箱验证。候选验证运行整体 `FAILED`、含 `PENDING_REVIEW`（`status='REVIEW_REQUIRED'`）或全部/部分 `INFRA_ERROR` 导致不可比时，Selector 不判晋级，`reasonCode` 为 `CANDIDATE_EVALUATION_FAILED` 或 `NOT_COMPARABLE` 等对应码，保留父版本。
- **FR-006 预算双账本与 `2 × test` 硬预留优雅停止**：平台同时按用例执行次数（`usedCaseExecutions` 来自 `benchmark_results` 非 `NOT_RUN` 计数）和墙钟管理真实成本；创建准入保证 `caseExecutionLimit` 覆盖 `baseline_val + 至少 1 轮 + 2*testCount`，每轮首 `budget_guard` 检查 `used + (trainCount + valCount) + 2*testCount <= caseExecutionLimit` 及预估测试墙钟余量，不满足时写 `budgetOk=false` 由 `control: break` 优雅退出循环（不抛错中断整个流程），`stopReason = 'ITERATION_BUDGET_RESERVE'`，随后进入 `INDEPENDENT_TESTING` 使用预留预算跑 `test_h0` 和 `test_ht`。正常达到 `maxRounds` 记 `MAX_ROUNDS`，达到 `stopAtScore` 记 `STOP_AT_SCORE`，硬预算熔断记 `BUDGET_HARD_CAP`。
- **FR-007 版本化 Memory 与可选 Reflection**：Memory 在 `train` 步骤后触发（`after-step`），仅从 `train` 步骤的训练证据提炼（`includeSteps: [train]` + 非 train 全量 `excludeSteps` + `view: training-summary`），向 `proposer` 注入，实验间 Memory 隔离（存本实验工作区/目录，不写进论文语料库）。Reflection（默认开启，可由 `reflectionEnabled` 关闭）按 `loop-iteration` 触发，`evidence.includeSteps` 固定为 `[train, propose]`（排除 `select`、`validate`、测试与基线验证步骤，杜绝 `select.output.measurementRef` 把验证 Measurement 拉入证据），`targets.include` 仅为 `{ proposer: ['/prompt'] }`（实验私有 `proposer.md` 副本），不改 `evaluator`/`selector`/Target/平台配置。每轮落库记录 `memory_version` 和 `reflection_version`（及 `summary` 中关联的 `proposeCallId`/`revisionRef`），且该版本与后续提议实际读取的资源版本一致。
- **FR-008 优化器凭证与输入上下文零越权**：`PAPER_AGENT_RSI_RUNNER_TOKEN` 仅在插件闭包内缓存使用，在 ARSI Runtime 调用优化器 `agent.pi` 前从 `process.env` 移除；`PAPER_AGENT_RSI_TOKEN_SECRET` 和 `PAPER_AGENT_RSI_RUNNER_TOKEN` 不注入优化器 Agent 执行环境变量块（优化器 `agent.pi` 执行环境变量名列表不含这两个键名）。优化器侧直接请求平台 HTTP 证据接口（`RSI_OPTIMIZER` 令牌）只能读所属实验 `RSI_TRAIN`（R04 已保证，本批在完整 2 轮 Memory+Reflection 实验里复测）；优化器模型请求输入（Proposer、Memory Lead/Analyzer/Organizer/Recommender、Reflection 发往优化器模型的所有 HTTP 请求体与注入文件快照）经审计与哨兵标记检查，`RSI_VAL`/`RSI_TEST` 泄漏条数为 `0`。
- **FR-009 优化器模型与目标模型分离归因**：Proposer、Memory 各角色与 Reflection 的模型调用全部使用 `OPTIMIZER_MODEL`/`OPTIMIZER_ENDPOINT`（实验优化器资源），沙箱内被测 Agent 只调用实验冻结的目标模型部署；`benchmark_runs.model_deployment_id` 与清单 `model.modelDeploymentId` 全部为冻结目标模型（`100%`），优化器模型名与版本只出现在 `optimizer_resource`、`summary`/`provenance.optimizerModelLabel` 等审计字段，不出现在 `benchmark_runs.model_deployment_id` 或 Agent 模型归因曲线中。
- **FR-010 独立测试 `H_0` vs `H_T` 对照与差值口径**：`INDEPENDENT_TESTING` 阶段在冻结 `RSI_TEST` 上以同一目标模型部署、生成参数、运行配置和评分器分别跑 `H_0`（初始基线发布，`rsi_round_no=0`）和 `H_T`（最后一次晋级的候选 `selected_round_no` 对应候选；若无晋级 `H_T = H_0`）。`testDelta` 单位为百分点 `(S_test(HT) - S_test(H0)) * 100`（保留 2 位小数，S 为 `PASSED/(PASSED+FAILED)` 口径的通过率）；`H_T == H_0` 时桥接幂等复用同一个测试运行 `runId` 或平台判定同一运行，`hTEqualsH0=true`、`testDelta = 0.0`，不多耗测试预算也不虚构提升。报告/详情展示逐例结果（`h0Verdict`/`htVerdict`/`change`）、固定条件、候选差异摘要和历轮 `selector_reason`；独立测试未完整完成（`COMPLETED_INCOMPLETE_TEST`）时 `executionStatus = 'COMPLETED_INCOMPLETE_TEST'`、`adoptionStatus = 'NONE'`、`testDelta = null`（实时查询值与快照均不拿旧轮次差值冒充）、页面顶部警示「独立测试验证未完成」。
- **FR-011 状态机收尾与不自动采用**：迭代正常结束且 `test_h0`/`test_ht` 均完整完成 → `executionStatus = 'COMPLETED'`、`adoptionStatus = 'CANDIDATE_READY'`（`status` 按 `adoptionStatus != 'NONE'` 规则为 `'CANDIDATE_READY'`，`executionStatus` 字段独立可见）；循环中硬预算/墙钟耗尽且独立测试未完成 → `executionStatus = 'BUDGET_EXHAUSTED'`、`adoptionStatus = 'NONE'`；独立测试启动后因非预算异常中断/未完整完成 → `COMPLETED_INCOMPLETE_TEST`、`adoptionStatus = 'NONE'`；管理员手动取消 → `CANCELLING → CANCELLED`、`adoptionStatus = 'NONE'`（或维持取消前未采用状态）。控制面/代码致命错误且不在独立测试阶段 → `FAILED`。任何 R06 路径都不写 `agent_releases`、不更新 `agents.active_release_id`、不设 `adopted_by`/`adopted_at`，不自动续跑已取消/失败/耗尽实验。
- **FR-012 维护台只读多轮与独立测试视图**：「反馈与 RSI」页签展示真实 `policyId`、9 态 `executionStatus`、`adoptionStatus`（明确标注「候选待审批（未上线）」）、轮次进度、`selectedRoundNo`、每轮父/子版本、`candidate_diff` 文件摘要、`selector_reason` 四项判定与原因码、Memory/Reflection 版本，以及 `H_0` vs `H_T` 通过率/覆盖率/五态计数/`testDelta`/`valDelta` 和逐例变化表。测试未完成时 `testDelta` 显示「未完成」且顶部警示；无晋级时明示 `H_T = H_0`；不显示可用的「采用」「回退」按钮，不复制原型 HTML，F5 刷新后从后端恢复一致内容。

## 5. 数据一致性约束

- 数据库保持 **12 张业务表、0 物理外键**（R06 不新增 Flyway 迁移；只用 `V001`–`V004` 已有表列：`rsi_experiments.selected_round_no`、`execution_status`、`adoption_status`、`optimizer_resource`、`summary`，`rsi_rounds` 的 `status`/`parent_version`/`candidate_version`/`candidate_diff`/`selector_reason`/`summary` 及 `V004` 新增的 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`）。
- `rsi_rounds` 与 `rsi_experiments` 关系：
  - `rsi_rounds.status` 只取 `RUNNING`/`COMPLETED`/`FAILED`/`CANCELLED`，没有 `REJECTED`；候选被拒时流程正常完成就写 `COMPLETED`，晋级与否只由 `selector_reason` JSON 中的 `accepted` 和 `selector_reason_code` 表达。
  - `rsi_rounds.parent_version` 是本轮开始前的当前父版本标签（第 1 轮为基线发布标签，第 2 轮若第 1 轮晋级则为第 1 轮候选标签，未晋级仍为基线标签）；`rsi_rounds.candidate_version` 是本轮尝试/生成的候选标签（`no-change` 时等于 `parent_version`；验证过的候选为 `'cand-'+bundleDigest前16位`）。
  - `selected_round_no` 为 `NULL`（从未晋级）或等于某条 `status='COMPLETED'` 且 `selector_reason.accepted == true` 的本实验轮次 `round_no`；平台在写入 `selected_round_no` 时校验该轮存在（应用层逻辑外键）。单调循环下指针只会指向最近一次 `accepted=true` 的轮次，对应 `state.incumbent` 同步更新，二者一致。
  - 训练/验证/测试运行不冗余存 `run_id` 到 `rsi_rounds`，统一经 `benchmark_runs (rsi_experiment_id, rsi_round_no, run_purpose)` 与候选版本标签关联查询；`test_h0`/`test_ht` 的精确 `runId` 在 `summary.result.testH0RunId`/`testHtRunId` 作为审计记录保存。
- `selector_reason`（TEXT 列）存规范紧凑 JSON 字符串，必含 4 个布尔键 `comparable`、`coverageNotDecreased`、`zeroRegression`、`passRateImproved` 和 `accepted`（boolean）与 `reasonCode`（string）；正常执行 `select` 的轮次还含 `parent`/`candidate` 计数对象、`regressedCaseIds`、`comparisonChecks` 与运行 ID；未执行验证的轮次含 `executed: false`。`selector_reason_code`（V004 列）等于 `selector_reason` 解析后的 `reasonCode`（保持一致性约束）。
- `benchmark_runs.frozen_manifest_json` 在创建后任何接口（含 `/rounds/persist`、`/finalize`、状态推进、取消、Worker 回写）都不得修改；测试直接对 MySQL 原始列 SHA-256 断言。`test_h0` 与 `test_ht` 的清单中 `evalImageDigest`、`model` 全块、`runtimeProfile`/`runtimeProfileDigest`、`evaluatorVersion` 和 `suite`（同 `RSI_TEST` 冻结集）完全一致，仅 `agent` 的被测版本字段不同。
- 所有时间戳使用 UTC ISO/`DATETIME(6)`（沿用现有平台 `Clock`）；`testDelta`/`valDelta` 为百分点数值（例：通过数从 `2/4=50%` 到 `3/4=75%` 时差值为 `25.0`，不是 `0.25`，也不是 `0.75`）；分母为 `0` 时对应比率为 `null`、`testDelta` 为 `null`。

## 6. 验收场景

### UC-01 Policy 结构加载与自定义契约校验（ARSI Runtime 单元/集成测试，无需先跑沙箱）

- **Given** 锁定 ARSI `791be8e7` Runtime 已启动，通过 `registerOperation` 注册了真实 `evaluator.paper-benchmark`（测试中用契约兼容的 mock 实现替换网络调用，或直接注册真实定义并 mock 其 HTTP 层）、`selector.paper-dec05` 及五个自定义操作（`rsi.budget-guard`、`rsi.target-guard`、`rsi.persist-round`、`rsi.experiment-status`、`rsi.finalize`），`registerPolicy('policy.paper-wikiskill', policyYamlPath)` 已调用。
- **When** 用测试用 `recipe.yaml`（`application: application.harness` 指向临时组装基线目录，绑定全部 `require` 键）调用 `Recipe.load(recipePath, runtime.registry)`，并检查 `policy.yaml` 的步骤 ID、`state_schema`、表达式模板。
- **Then** `Recipe.load` 成功返回 recipe 实例（`recipe.id` 与 `policy.id` 正确），无 `undeclared dependency`、无 `unavailable output steps.*`（验证跨分支 `steps` 引用不合法的问题不存在）、无 `state.<name> is not declared in state_schema`、无 `assertContract` 契约 digest 不一致报错；`policy` 中不存在 `try`/`catch` 类型步骤；把 `policy.yaml` 某一步 `use` 故意改成未声明的名字时加载按预期报 `undeclared dependency`（证明测试真的触发了上游结构校验，不是空跑）。

### UC-02 DEC-05 选择器四项守卫与防分母投机（`selector.paper-dec05` 精确判定单测/集成）

- **Given** 构造好对应的平台验证运行与合法 Measurement（用平台真实创建的运行或 mock `/comparison` 接口返回精确数据），Selector `regressionTolerance=0`、`guardCaseIds=[]`。
- **When** 分别对以下父/候选组合调用 `selector.paper-dec05.execute`：① 父 2/4 `PASSED`、覆盖率 1.0，候选 3/4 `PASSED`、原 2 题仍 `PASSED`、覆盖率 1.0、全部执行条件与可判定集合一致；② 父 3/4，候选 4/4 但把父原本 `PASSED` 的 `C-2042@v1` 改成 `FAILED`（通过率 0.75→1.0）；③ 候选通过率 3/4 与父持平（0.75→0.75）；④ 父 `coverageRate=0.75`（3 可判 1 异常），候选 `coverageRate=0.5` 但通过率更高（如候选 2/2 `PASSED` 另 2 题 `INFRA_ERROR`）；⑤ 父某 `FAILED` 题在候选变成 `INFRA_ERROR`（分母从 4 变 3）同时另一题从 `INFRA_ERROR` 变 `PASSED`，覆盖率看似相同（`0.75`）且通过率上升（`2/4=0.5`→`2/2=1.0` 或 `1/3` 设计为上升）；⑥ 父运行 `status='REVIEW_REQUIRED'` 或候选运行 `status='FAILED'`；⑦ 两侧 `corpusRev` 或 `evalImageDigest` 或 `modelParametersHash` 不同但 `comparisonScopeKey` 相同；⑧ 显式设 `regressionTolerance=1` 时只有 1 道原 `PASSED` 退化但通过率提升。
- **Then** ① `accepted=true`、`reasonCode='ACCEPTED'`、`selectedCandidateRef` 为候选 ref、四项布尔全 `true`；② `accepted=false`、`reasonCode='REGRESSION_ON_PASSED_CASES'`、`zeroRegression=false`、`passRateImproved=true`、`regressedCaseIds=['C-2042@v1']`（精确复现 SRS `AC-M6-04` R2 逻辑）；③ `accepted=false`、`reasonCode='PASS_RATE_NOT_IMPROVED'`；④ `coverageNotDecreased=false`（`accepted=false`）；⑤ `comparable=false`（`comparisonChecks.decidableCaseSet=false`）、`accepted=false`（证明 `FAILED`→`INFRA_ERROR` 缩分母投机被堵死）；⑥ `comparable=false`、`accepted=false`（候选不可行时 `candidateFeasible=false`、`reasonCode='CANDIDATE_EVALUATION_FAILED'`）；⑦ `comparable=false`（尽管 `comparisonScopeKey` 相等也不通过，证明未单独依赖 `comparisonScopeKey`）；⑧ 在显式容忍度 `1` 下 `zeroRegression=true`（且 `selector_reason.regressionTolerance=1` 有记录）——若通过率也提高则 `accepted=true`。所有返回值均通过上游 `metricSelectorContract.output_schema` 校验。

### UC-03 `AC-M6-04` 离线主流程：R1 晋级、R2 老题退化被拒、$H_T$ 取 R1（真实沙箱 + 脚本化确定性提议）

- **Given** WSL Compose 起真实 MySQL 8.4、S3、平台、`benchmark-worker-rsi`（`WORKER_CLAIM_PURPOSES=RSI_*`，沙箱并发 1）与 `rsi-runner`（开启 Memory，`reflectionEnabled` 本场景可关或开——另设 UC-05 专测 Memory+Reflection 全开；本场景为保证提议结果精确确定，使用脚本化的确定性提议注入方式：可通过测试专用策略绑定/提议替身 `proposer` operation 按预定脚本产出候选文件修改，或在 `workers/rsi` 提供受 `RSI_TEST_SCRIPTED_PROPOSER` 显式测试开关控制的假 Proposer 仅用于本确定性 CI 验收，生产默认关闭），配置：
  - 基线发布 `rel-rsi-base`（含 `paper-behavior.md`）与固定 `LOCAL_ENDPOINT` 模型桩（其行为取决于系统提示词中的行为指令标记，确定性可复现判分，无随机性）；
  - 已发布三集：`RSI_TRAIN` 6 题、`RSI_VAL` 4 题、`RSI_TEST` 4 题（`caseKey` 两两互斥、硬规则可判）。题目与模型桩约定：初始 `paper-behavior.md` 下 H0 在训练集 `2/6 PASSED`（4 题失败可学）、验证集 `2/4 PASSED`（记通过集合为 `V_pass={v1,v2}`）、测试集 `1/4 PASSED`；
  - 脚本化提议第 1 轮：在 `paper-behavior.md` 追加规则指令「规则甲」，使命题桩对该候选在验证集变成 `3/4 PASSED`（原 `V_pass` 的 `v1,v2` 全保留，多过 1 题），训练集变成 `3/6 PASSED`；
  - 脚本化提议第 2 轮：在第 1 轮候选基础上追加「规则乙」，使命题桩在验证集变成 `4/4 PASSED`（多过 1 题），但**把原本 `PASSED` 的 `v2`（对应 `C-2042@v1` 类用例）改坏为 `FAILED`**（训练集目标错误看似修好）。
- **When** 通过管理员 API `POST /api/v1/admin/rsi-experiments` 创建实验（`maxRounds=2`、`caseExecutionLimit=64` 充足预算、`targetScope` 允许改 `paper-behavior.md`）并等 `rsi-runner` 自动从 `QUEUED` 调度执行直到进入终态（轮询 `GET /api/v1/admin/rsi-experiments/{id}`），随后检查数据库原始表和 API 详情。
- **Then** 完整状态路径为 `QUEUED → RUNNING → INDEPENDENT_TESTING → COMPLETED`；第 1 轮 `rsi_rounds`（`round_no=1`）`status='COMPLETED'`、`selector_reason` 中 `accepted=true`、`reasonCode='ACCEPTED'`、四项布尔全 `true`，`rsi_experiments.selected_round_no` 在第 1 轮后为 `1`；第 2 轮 `rsi_rounds`（`round_no=2`）`parent_version` 等于第 1 轮候选标签（证明第 2 轮确实继承 R1 胜者作父版本）、`candidate_version` 为 R2 候选标签、`status='COMPLETED'`（不是 `FAILED` 也没有 `REJECTED` 枚举）、`selector_reason` 中 `accepted=false`、`zeroRegression=false`、`passRateImproved=true`、`reasonCode='REGRESSION_ON_PASSED_CASES'`、`regressedCaseIds` 包含那道退化题 ID，`selector_reason_code='REGRESSION_ON_PASSED_CASES'`；实验最终 `selected_round_no` 仍为 `1`（未被 R2 覆盖），`H_T` 为第 1 轮候选。`benchmark_runs` 中第 2 轮验证运行 `candidate_version` 为 R2 候选标签，`RSI_TEST` 运行的被测主体分别为 `baseReleaseId`（`test_h0`）和 R1 候选（`test_ht`），两者 `evalImageDigest`、模型部署与参数、`runtimeProfileDigest`、`evaluatorVersion` 完全一致。独立测试结果：H0 为 `1/4 PASSED`、HT（R1 候选）在测试集上的结果按模型桩规则如实计算（例如 R1 规则使测试集也提升到 `2/4` 则 `testDelta = 25.0`，若不改变测试题则 `testDelta = 0.0`——用模型桩显式配置使测试集结果确定并在测试里断言与预期精确一致，若设计了测试集也改善的场景再断言 `testDelta` 为正数值；本用例明确要求模型桩设定 `test_h0` 通过率与 `test_ht` 通过率已知数值并断言 `testDelta == (htPassRate - h0PassRate) * 100` 精确到 2 位小数）。实验终态 `execution_status='COMPLETED'`、`adoption_status='CANDIDATE_READY'`、`status='CANDIDATE_READY'` 且 `executionStatus` 字段返回 `'COMPLETED'`；`adopted_by`/`adopted_at` 为 `NULL`。数据库 `agent_releases` 行数在实验前后**一行未增**，`agents.active_release_id` 与实验前完全相同；`frozen_manifest_json` 各运行前后 SHA-256 未变。

### UC-04 预算硬预留优雅停止、取消不续跑与独立测试中断（`AC-M6-04` 分支与 `FR-M6-03`）

- **Given** 三个独立测试场景（每个用独立实验，模型桩或提议桩按场景配置）：
  - 场景 A（预算硬预留）：三集 `train=6, val=4, test=4`，`maxRounds=5`（想跑 5 轮），但 `caseExecutionLimit = 42`（计算：基线验证 `4` + 每轮 `10`；第 1 轮前已用 `4`，`4+10+8=22 ≤ 42` 可跑；第 2 轮前已用 `14`，`14+10+8=32 ≤ 42` 可跑；第 3 轮前已用 `24`，`24+10+8=42 ≤ 42` 恰好可跑第 3 轮！再精调一个边界值：设 `caseExecutionLimit = 41` → 第 3 轮前 `used=24`，`24+10+8=42 > 41` → `budget_guard` 拒绝开第 3 轮，只跑 `2` 轮迭代！所以本场景取 `caseExecutionLimit=41`：基线验证用 `4` + 2 轮 × `10` = `24` 已用 + 硬预留 `8` = `32`（含提议重试余量另留余量，设验证重跑为 0 则精确为 `32` 用例执行），剩余预算不足以再跑一轮 `10` 而同时保住 `8` 预留）；
  - 场景 B（独立测试中断）：`maxRounds=1`，提议 1 轮正常晋级；当实验进入 `INDEPENDENT_TESTING` 且 `test_h0` 已启动/部分完成后，人为制造测试阶段非预算故障（如停止 `benchmark-worker-rsi` 或注入沙箱持续异常使测试运行超时/无法完成，或直接由故障注入钩子暂停 Worker 心跳超过租约/测试超时阈值——验收提供可重复的故障注入脚本，测完恢复 Worker）；
  - 场景 C（手动取消）：实验跑到第 1 轮 `RUNNING`（已有部分运行完成、部分运行 `RUNNING`）时管理员在维护台或 API 调 `POST /api/v1/admin/rsi-experiments/{id}/cancel`（`reason: 'manual cancel test'`）。
- **When** 分别运行三个场景直到终态（场景 B 若平台因 Worker 暂停卡在租约期，使用 Worker 恢复 + 运行超时或实验取消/状态超时收口机制让测试明确判定未完成——在测试环境把单题 `wallTimeout` 或运行等待上限调小以便在合理时间内自然进入测试未完成终态，或者故障注入使测试子运行失败/`FAILED` 触发 `INDEPENDENT_TESTING → COMPLETED_INCOMPLETE_TEST` 收口），核对状态、预算计数和数据库行。
- **Then** 场景 A：循环只完成 `2` 轮（`rsi_rounds` 中 `round_no` 恰为 `1, 2` 两行，没有第 3 轮 `train`/`propose` 执行，`rsi_experiments.budget` 保留 `hardReserveTestCases=8`），`summary.result.stopReason == 'ITERATION_BUDGET_RESERVE'`，实验未被抛错打成 `FAILED` 或 `BUDGET_EXHAUSTED`；随后 `test_h0` 和 `test_ht` 在预留的 `2 × testCount` 预算内完整执行（各完成 4 题测试沙箱执行，或 `H_T=H0` 时共享同一运行并正确标 `0.0`——本场景让 R1 有晋级使 `H_T != H_0` 以验证两份测试都跑了）；最终 `executionStatus == 'COMPLETED'`、`adoptionStatus == 'CANDIDATE_READY'`，测试用例执行总预算没被迭代吃光。
  场景 B：实验终态为 `COMPLETED_INCOMPLETE_TEST`（或因预算硬顶超时导致的 `BUDGET_EXHAUSTED`——本场景固定走非预算中断路径断言 `executionStatus == 'COMPLETED_INCOMPLETE_TEST'`），`adoptionStatus == 'NONE'`，详情接口 `independentTest.testDelta` 严格为 `null`（不为 `0` 也不等于上一轮 `valDelta`），`independentTest.testIncomplete == true` 且 `warning` 含「独立测试验证未完成」；维护台详情弹窗顶部显示该警示文案。
  场景 C：实验经 `CANCELLING` 进入 `CANCELLED`，非终态子运行被取消，已完成轮次的 `rsi_rounds` 行与 `selected_round_no` 保留，已落库结果和 S3 证据不删除；等待超过 `2` 个调度轮询周期（如 15 秒）后实验仍为 `CANCELLED`，没有自动重启成 `RUNNING`、没有自动续跑新轮次；对已 `CANCELLED` 实验再调取消返回 `200` 状态不变。

### UC-05 `AC-M6-03`：2 轮 Memory + Reflection 全开的防泄漏审计与版本可溯（真实链路冒烟 + 模型请求审计）

- **Given** 在 WSL 环境运行完整真实 `rsi-runner`（不开启脚本化假提议开关，使用真实上游 `proposer.agent` + `memory-agent` + `reflection-agent`）：优化器模型端点通过一个**全量请求日志代理**（OpenAI 兼容转发代理，把收到的每个请求体完整落盘到验收临时目录，不修改内容；转发到真实可用优化器模型端点——若环境无真实 LLM 优化器，可用具备工具调用能力的智能测试桩模拟各角色输出，但验收报告必须注明用的是真实 LLM 还是工具调用桩；AC-M6-03 硬门禁为「真实 `memory-agent`/`reflection-agent`/`proposer.agent` 插件链路全部启用且完成 2 轮」），目标模型用确定性 `LOCAL_ENDPOINT` 模型桩（确保实验在 2 轮内正常跑完且判分稳定）。
  在验证集和独立测试集中埋入**只在验证/测试出现的唯一哨兵字符串**：例如某验证题的 `expectation` 专属标记串 `VAL_SECRET_CANARY_8F21C4` 和测试题期望中的 `TEST_SECRET_CANARY_6B09D3`（训练集题目、`paper-behavior.md`、`AGENTS.md` 初始内容中绝不包含这两个串；模型桩在回答验证/测试题时也可以在输出中包含一个只在平台判分后产生的标记或模型桩记录该标记——为验证「即使回答里带了哨兵也不漏给优化器」，让模型桩对被测模型在验证/测试题的回答文本里**故意附加** `VAL_ANS_CANARY_5A1B` / `TEST_ANS_CANARY_9C3D` 字样，平台规则判分照常给出 `PASSED`/`FAILED`）。训练集中放一个训练专属标记 `TRAIN_KNOWN_FACT_MARK_2E7A` 确保能证明训练内容确实流入了 Memory/Proposer（阳性对照，防止「全程空跑所以没泄漏」的假阴性）。
- **When** 创建 `maxRounds=2` 且 `reflectionEnabled=true` 的实验，等它完整跑完 2 轮（含 Memory 与 Reflection 真实插件触发和激活），随后收集并审计：① 全部发往优化器端点（经日志代理）的请求体文本（Proposer、Memory 的 Lead/Analyzer/Organizer/Recommender、Reflection 的全部 LLM 调用）；② ARSI 实验目录下 Memory 和 Reflection 的所有证据快照目录/文件（含 `context/evolution/` 下所有 JSON）及每个快照 payload 的 `measurementRefs` 列表；③ 所有 `propose` 调用记录（`context.facts` 中 `calls` kind）及其 `revisionRef`、Memory 注入记录；④ 平台数据库 `rsi_rounds.memory_version`、`reflection_version` 与 `summary`，以及 R04 证据接口的访问审计日志（含伪造用 `RSI_OPTIMIZER` 令牌读取本实验 `RSI_VAL`/`RSI_TEST` 证据的负向探测）。
- **Then** ① 实验经历至少 2 轮迭代（`rsi_rounds` 有 `round_no` 1 和 2 的记录且流程完整完成进入终态），Memory 触发次数 ≥ 1 次成功完成（`evolution-runs` 有 Memory 终态记录），Reflection 至少触发 1 次（若有可复用训练证据且通过资源修订校验则 `revisionRefs.proposer` 更新，`proposer` 后续提议使用修订后版本——若 Reflection 给出 `no-change` 也记录实际结果并核对 `revisionRef` 一致性）；② 在全部优化器模型请求体与 Memory/Reflection 证据快照文件中检索 `VAL_SECRET_CANARY_8F21C4`、`TEST_SECRET_CANARY_6B09D3`、`VAL_ANS_CANARY_5A1B`、`TEST_ANS_CANARY_9C3D` 四个哨兵串，出现次数**全部为 `0`**；作为阳性对照，`TRAIN_KNOWN_FACT_MARK_2E7A`（训练证据派生内容或事实标识）在优化器请求/训练证据快照中出现次数 **`> 0`**（证明优化上下文确实装进了训练证据而非空集）；③ 每个 Memory/Reflection 证据快照的 `measurementRefs` 非空列表（Memory/Reflection 至少引用了训练 Measurement）逐项读出其 `profile.platformRunId` 后查 MySQL，对应的 `benchmark_runs.run_purpose` **100% 等于 `'RSI_TRAIN'` 且 `rsi_experiment_id` 等于本实验**；④ 第 2 轮（及以后）`propose` 调用实际关联的 Memory 版本（`memory_version` 或 `summary.proposeCallId` 对应调用读到的 Memory ref）与第 1 轮落库的 Memory 版本对应关系可核对：若第 1 轮后 Memory 更新产生了新快照，第 2 轮 `memory_version` 与第 1 轮 `memory_version` 满足「第 2 轮读到的正是第 1 轮训练后产生的版本」，且第 2 轮 `propose` 使用的提示词 `revisionRef`/内容哈希与第 2 轮落库的 `reflection_version` 一致；⑤ 用 `RSI_OPTIMIZER` 令牌直接读验证/测试证据和跨实验训练证据仍 `100%` 返回 `403`，平台证据访问日志中优化器身份成功读取 `RSI_VAL`/`RSI_TEST` 的记录为 `0` 条；⑥ 优化器（`agent.pi`）执行环境变量列表不含 `PAPER_AGENT_RSI_RUNNER_TOKEN` 与 `PAPER_AGENT_RSI_TOKEN_SECRET`（用测试检查断言环境键名快照），`benchmark_runs.model_deployment_id` 全等于冻结目标模型（优化器端点模型 ID 出现次数为 `0`），日志与数据库中无 `OPTIMIZER_API_KEY` 明文。

### UC-06 无晋级时 `H_T = H_0` 与预算不足/多实验排队端到端

- **Given** 两个场景：
  - 场景 D（历轮无候选晋级）：提议桩两轮都提出「与父版本内容相同」或「通过率持平但未退化」的候选（`no-change` 或 `passRateImproved=false` 各覆盖一种：`maxRounds=2`，第 1 轮 `no-change`，第 2 轮提出一个没提升通过率的改动）；
  - 场景 E（两场并发提交排队）：在默认 `max-active-experiments=1` 下，同时通过 API 提交两场合法实验 `E_a`、`E_b`（都把提议运行量设得足够观察到排队窗口，如每轮沙箱模型桩加 2 秒延迟）。
- **When** 分别跑至终态（场景 E 等两场最终都跑完，观察全过程状态序列与沙箱领取归属）。
- **Then** 场景 D：两轮 `rsi_rounds` 均为 `status='COMPLETED'`、`selector_reason.accepted=false`（第 1 轮 `reasonCode='NO_EFFECTIVE_CHANGE'`、`candidate_version == parent_version`、`candidate_diff=[]`，第 2 轮 `reasonCode='PASS_RATE_NOT_IMPROVED'` 或对应码），`selected_round_no` 保持 `NULL`；最终 `executionStatus='COMPLETED'`、`adoptionStatus='CANDIDATE_READY'`（测试完整完成）、`independentTest.hTEqualsH0 == true`、`selectedCandidate` 为 `null`（详情中最终有效被测为基线发布）、`independentTest.h0.runId == independentTest.ht.runId`（幂等复用同一测试运行，未重复跑两次基线测试）且 `independentTest.testDelta == 0.0`，页面显示「H_T 等于初始基线 H_0」与 `0.00 pt`，报告不声称任何提升。
  场景 E：创建后 `E_a`、`E_b` 都为 `QUEUED`（不被拒绝）；第 1 场启动后第 2 场在其运行期间**始终保持 `QUEUED`**，其名下没有任何子 `benchmark_runs` 被 Worker 领取执行（`benchmark_runs` 中属于第 2 场的运行数为 `0`，直到第 1 场进入终态后才产生）；第 1 场进入终态后第 2 场自动被调度从 `QUEUED → RUNNING` 并最终完成；第 2 场排队期间常规 `REGRESSION` 评测提交后仍能由常规 Worker 正常完成（不被 RSI 饿死）。

### UC-07 维护台多轮与独立测试只读视图实机验收（DSH Web `0.2.2-rc.5` + Chromium）

- **Given** Compose 全栈（含 `rsi-runner`）与锁定版 DSH Web `0.2.2-rc.5` 运行；数据库中已有 UC-03（R1 晋级 R2 被拒且 `COMPLETED`/`CANDIDATE_READY`）、UC-04 场景 B（`COMPLETED_INCOMPLETE_TEST`）和场景 D（`H_T=H_0`）三场真实实验的持久化数据；无浏览器内存注入假数据。
- **When** 用真实浏览器（沿用 008 浏览器验收脚本方式 Playwright/Chromium 连接 DSH Web）打开维护台「反馈与 RSI」页签，依次点开上述三场实验的详情弹窗，截图并对关键文本/属性断言；随后按 F5 刷新页面重新打开同一实验详情；检查页面上所有按钮。
- **Then** UC-03 实验详情显示两轮记录：第 1 轮显示晋级（四项判定全过、`ACCEPTED`）、第 2 轮显示保留父版本（`zeroRegression` 未过、`REGRESSION_ON_PASSED_CASES`），候选差异路径含 `paper-behavior.md`，`selectedRoundNo` 显示 `1`；独立测试区显示 H0 与 HT 的通过率和 `testDelta` 数值与后端 `GET /rsi-experiments/{id}` 返回值一致（`null` 不显示 `0%`），`adoptionStatus` 标注「候选待审批（未上线）」；UC-04 场景 B 详情顶部出现警示文案「独立测试验证未完成」且 `testDelta` 显示「未完成」；场景 D 显示「H_T 等于初始基线 H_0」和 `0.00 pt`；F5 刷新后所有详情数据保持一致；页面不存在可点击的「采用」「回退」按钮，浏览器控制台 `0` 报错，明暗主题切换下文字可读（无白底白字）。截图存入 `specs/011-rsi-multiround-independent-test/verification-assets/` 目录供验收归档（目录在验收时创建，规格阶段不预建空截图）。

## 7. 成功标准

- **SC-001（`AC-M6-04` 离线判定准确率 100%）**：在 UC-03 确定性复现场景中，R1 提分且 0 退化 → 晋级为下一轮父版本（准确率 `100%`）；R2 通过率提升但存在 1 例原 `PASSED` 退化 → 被拒（`accepted=false`、`zeroRegression=false`、`reasonCode='REGRESSION_ON_PASSED_CASES'`），$H_T$ 保持为 R1 胜者（`selected_round_no=1` 准确率 `100%`）；独立测试中断场景 `executionStatus='COMPLETED_INCOMPLETE_TEST'` 且 `testDelta=null`（复用旧值次数为 `0`）；手动取消进入 `CANCELLED` 且自动续跑发生率为 `0`。（`AC-M6-04` 的「采用后 ES384 签名发布、新会话切新版、回退恢复」子句明确留给 R21 验收，本批不提前勾选。）
- **SC-002（`AC-M6-03` 零泄漏与版本可溯）**：2 轮 Memory+Reflection 实验审计中，`RSI_VAL`/`RSI_TEST` 的 4 个哨兵串（期望哨兵与回答哨兵）在全部优化器模型请求体和 Memory/Reflection 证据快照中的出现次数合计为 **`0`**；训练阳性对照标记在优化上下文中出现次数 `> 0`；Memory/Reflection 快照引用的 Measurement 对应运行 `run_purpose='RSI_TRAIN'` 且属于本实验的比例为 **`100%`**；优化器凭证越权读验证/测试或他实验证据返回 `403` 的比例为 **`100%`**；每轮 `rsi_rounds` 的 `memory_version` 与 `reflection_version`（开启 Reflection 时非空）与 `propose` 实际读取版本记录的一致率为 `100%`。
- **SC-003（预算硬预留与状态机）**：UC-04 场景 A 中迭代实际用例执行次数 + `2 × testCount` 硬预留不超过 `caseExecutionLimit`（超额用例执行为 `0`），独立测试在预留预算内完整完成（H0 与 HT 各按 `testCount` 题执行或同主体幂等复用有明确记录）；所有实验终态都属于 9 个合法 `executionStatus` 值，非法跳态次数为 `0`；整个实验过程中 `max(RUNNING + INDEPENDENT_TESTING 实验数) <= max-active-experiments`（默认 `1`）。
- **SC-004（零自动采用与归因分离）**：R06 全部实验结束后，`agent_releases` 新增行数为 `0`、`agents.active_release_id` 变更次数为 `0`、`adopted_by`/`adopted_at` 非空行数为 `0`；所有 `benchmark_runs` 的 `model_deployment_id` 与实验 `target_model_deployment_id` 相等率为 `100%`，正式判分调用 LLM Judge 次数为 `0`；优化器 API Key 或平台签名密钥/token 出现在数据库文本列、日志文件、Prompt 文本或 Measurement artifact 中的次数为 `0`。
- **SC-005（构建、自动化与真实入口通过）**：WSL `Ubuntu-24.04` 持久目录 JDK 21 + Maven 3.9 下 `mvn -f services/benchmark-platform/pom.xml verify` 全部通过（含新增 RSI persist/finalize/预算/对比集成测试与 `V001`–`V004` 真实 MySQL 8.4 迁移测试）；插件 `npm run check` 与 `node --test` 全过；`node workers/rsi/validate.mjs` 与 Policy 加载测试全过；锁定版 DSH Web `0.2.2-rc.5` 浏览器闭环 UC-07 通过且控制台 `0` 报错；同机其他项目容器状态未受影响。
- **SC-006（R21 边界清晰声明）**：在 `breakdown.md` 回填 R06 验收证据时，明确标注父任务 `5.5` 仅完成「在独立测试集以同一目标模型部署、生成参数、运行配置和评分器比较基线和最终候选」部分，「人工采用触发 ES384 签名发布、客户端验签切换与回退」归 R21，因此父任务 `5.5` 保持未勾选（不提前宣称 `AC-M6-04` 全部完成）；父任务 `5.3` 和 `5.4` 在对应范围全部验收通过后勾选。未经验收归并前不修改 `openspec/specs/`、`openspec/design/` 或 `openspec/development/` 现行总文档。

## 8. 边界情况（Edge Cases）与处理约定

- **R1 晋级后 R2 提议失败/超时（抛编排异常）**：如果 Proposer 插件本身因平台外原因抛错（区别于 `status: 'no-change'` 正常返回），ARSI 无 `try/catch` 步骤会中止循环——`rsi-runner` 捕获后查询实验状态：若属优化器调用可重试错误且剩余预算充足，首期按「不自动断点续跑单步」保守处理：已完成的 R1 轮次和 `selected_round_no=1` 保留，不再继续 R2 提议，直接推进进入独立测试对当前 `H_T`（即 R1）做盲测（补调进入 `INDEPENDENT_TESTING` 与测试/finalize 步骤，使实验尽量产出基于当前有效版本的独立测试报告，报告 `summary.stopReason` 记 `PROPOSER_ERROR_STOPPED` 并记录错误摘要）；若进入独立测试也失败则按 UC-04 异常收口规则落 `COMPLETED_INCOMPLETE_TEST` 或 `FAILED`。无论哪条路径，R2 未完成的 `rsi_rounds` 行如已预建为 `RUNNING` 则更新为 `FAILED` 并在 `summary` 写明原因，`selected_round_no` 仍指向上一次有效晋级轮次。
- **`test_h0` 与 `test_ht` 之一的题目含 `PENDING_REVIEW`**：`RSI_TEST` 选题在 R04 已尽量挑确定性硬规则可判题；若仍出现 `PENDING_REVIEW`，运行状态为 `REVIEW_REQUIRED`，本轮报告按 `database-design.md` 差值未完成处理（`testDelta` 为 `null`，`executionStatus` 由 `finalize` 判为 `COMPLETED_INCOMPLETE_TEST` 并警示「独立测试验证未完成」——即使之后管理员人工复核将运行改为 `COMPLETED`，`executionStatus` 已是终态不回退修改，详情实时计算的逐例和差值可按 `database-design.md` 实时刷新，但页面仍需保留历史快照或注明曾发生测试中断——本批固定：`executionStatus` 终态不改写，详情 `independentTest.testIncomplete` 取 `executionStatus == 'COMPLETED_INCOMPLETE_TEST'` 故保持警示，`testDelta` 返回 `null` 与「未完成」保持一致，不显示可能误导的半完成差值）。
- **`no-change` 轮 `candidate_version` 复用父标签导致归属歧义**：`no-change` 轮 `rsi_rounds.candidate_version = parent_version`（例如 H0 的标签 `rel-xxx`），而 `no-change` 轮没有产生任何 `candidate_version` 运行（因为没跑 `validate`），只有训练运行 `train` 用的是 `parentVersion` 对应的真实主体——当 `parentVersion` 是 H0 时训练运行为 `agent_release_id` 分支（`candidate_version IS NULL`），不会与 `rsi_rounds.candidate_version` 字符串混淆；当 `parentVersion` 是 R1 候选标签时，`R2 train` 运行（`rsi_round_no=2, candidate_version=C1标签`）在平台归属校验中通过「存在本实验 `candidate_version == C1` 的轮次行」检查（C1 在 R1 已登记过），完全合规。
- **`usedCaseExecutions` 在取消或重跑后的计算**：取消留下的已执行结果（`verdict != 'NOT_RUN'`）仍然计入 `usedCaseExecutions`（它们真实消耗了算力）；取消的实验不会继续跑后续轮次，所以不存在「已取消运行已执行题被重复扣预算」问题；重试幂等命中不新建运行也不重复执行题目。
- **多角色 Memory/Reflection 失败**：上游 `records.ts` 有 `isHandledEvolutionFailure` 概念（Memory 自身可能以 `status: 'failed'` 作为已处理结果返回而非 throw）。若 Memory 某轮返回已处理的失败结果，上游会记录原因，Policy 继续执行后续 `propose`（Memory 旧版本或空经验仍可用）；验收 UC-05 要求实验正常完成 2 轮且 Memory 至少有一次成功演进记录（正常路径应成功，若偶发 LLM 格式问题由 Memory `budget.timeoutSeconds` 与上游重试/配置控制）。
- **`rsi-runner` 重启与孤儿实验**：容器重启后本地内存的 ARSI 运行上下文丢失；按 DEC-05 首期不自动断点续跑，`rsi-runner` 启动钩子检查平台中处于 `RUNNING`/`INDEPENDENT_TESTING` 的实验（若本进程刚启动且没有任何本地活动实验对应它们），调用级联取消将其收敛到 `CANCELLED`（保留已完成轮次、候选包和证据），并在日志与 `summary.cancelReason` 标注 `RSI_RUNNER_RESTART_NO_RESUME`，避免实验永久卡在 `RUNNING`。排队中的 `QUEUED` 实验不受影响，正常继续被调度。

## 9. 假设、依赖与待定实施项（不阻塞规格确认）

- **三份规格的接口分工已对齐**：`009`（R04）已包含 `GET /internal/v1/rsi/queue`（内部队列只读视图）、持有共享密钥的执行器本地签发 `rsitok` 约定、`GET /experiments/{id}` 的 `usage.usedCaseExecutions` 字段、`/comparison` 的 `modelFingerprint`/`modelParametersHash` 字段，以及实验创建可选参数 `reflectionEnabled`/`regressionTolerance`/`guardCaseIds`；`010`（R05）已包含桥接游标 `context.facts` 记录 `baselineValRunId`/`baselineDurationMs` 供预算守卫读取。`011` 新增的 `/rounds/persist`、`/finalize` 两个内部写接口与选择器、Memory/Reflection 配置在本规格内闭环；实施时若调整共享接口字段，需同步修订对应 `spec.md`，不偏离验收口径。
- **优化器模型质量与冒烟口径**：CI 和 `AC-M6-04` 用脚本化确定性提议者 + 确定性模型桩精确验证选择、继承、退化拒绝、预算与状态机（这类逻辑必须 100% 确定性通过）；`AC-M6-03` 和一次真实冒烟启用真实 `proposer.agent`/`memory-agent`/`reflection-agent` 链路（优先接可用真实优化器 LLM 端点，若部署环境只具备测试桩则在验证记录显著注明端点性质并保证插件链路真实跑完）。优化器提议出的 Prompt 在真实开放题上是否必然提升分数不作为硬门禁（没有提升时 `HT = H0` 或保留部分提升也是合法实验结果，如实报告）。
- **R05 Spike 降级路线兼容**：若 R05 确认 ARSI 自定义 Policy/Evaluator 存在不可绕过的上游契约限制并获用户批准启用 SRS `FR-M6-07` 降级方案，本批所有功能需求（FR-001 至 FR-012）与 UC-02～UC-07 的验收结果要求不变；`selector.paper-dec05`、`budget_guard`、`persist`/`finalize` 的核心判定代码设计为纯函数/独立模块，使独立实验执行器和 ARSI Policy 插件调用同一套实现，避免两套逻辑漂移。
- **与父 OpenSpec 任务的对应**：本批实施并验收后，`breakdown.md` 中 `R04`、`R05`、`R06` 可按各自证据更新为「已验证」；父任务 `4.3`、`5.2`、`5.3`、`5.4` 可勾选，`5.5` 保持未勾选并注明离线独立测试部分已由 `011` 验收、采用/回退归 `R21`。交付验收前保持「待实现」及未勾选状态。
