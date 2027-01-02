# Feature Specification · RSI 三集划分与证据隔离

**Feature Directory** `specs/009-rsi-splits-evidence-isolation`

**Created** 2026-12-25

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R04`（对应父任务 `4.3`、`FR-M6-03` 的三集互斥/预算硬预留/单活跃排队部分，以及 SRS 2.1 权限矩阵中优化器与选择器的访问边界）

**前置子需求** R15（用例审核与评测集冻结发布，见 [004](../004-benchmark-cases-suites/spec.md)，已验证）、R16（Benchmark 运行闭环与最小复核，见 [008](../008-benchmark-run-execution/spec.md)，已验证）、R03（Docker 沙箱隔离，见 [006](../006-docker-sandbox-isolation/spec.md)，已验证）、R23（模型部署与可比作用域，见 [007](../007-model-deployment-scope/spec.md)，已验证）、R07 增量（MySQL/Compose 底座，见 [005](../005-mysql-compose-deploy/spec.md)，已验证）。

**关联阅读** 详细设计：[03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)（§4.2 构造 3、§5.3、§6.8、§8.1、§10.1）；接口与表口径：[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md#rsi-实验与-agent-版本采用)、[database-design.md](../../docs/design/database-design.md) §4.7、§4.11、§4.12。

## 1. 背景

008 已经把常规评测运行打通：管理员在维护台提交 `REGRESSION` 评测集，平台冻结清单交给 Worker 拉沙箱执行并回写五态结果。`benchmark_runs` 在建表时就有 `agent_release_id`、`candidate_version`、`rsi_experiment_id`、`rsi_round_no` 四个 RSI 相关列（另有 `run_purpose`），但 `BenchmarkRunRepository.insert` 目前把后四列写死为 `NULL`/`'REGRESSION'`，`BenchmarkRunService.create` 也明确拒绝非 `REGRESSION` 评测集和 `candidateVersion`/`rsiExperimentId`。`rsi_experiments`、`rsi_rounds` 两张表同样只有结构、没有后端读写。

RSI 与常规回归评测的第一个差别不是循环算法，而是**题集归属和谁能看什么**：

- 同一道逻辑题（`caseKey` 相同，即便版本号不同，如 `C-1031@v1` 与 `C-1031@v2`）不能既进训练集又进验证集或独立测试集，否则测不出真实提升。
- 训练、验证、独立测试必须分别对应 `RSI_TRAIN`、`RSI_VAL`、`RSI_TEST` 用途，不能把用途交给调用方随便贴标签。
- 提议器（Proposer）、Memory、Reflection 用的优化器身份只能读**所属实验**的 `RSI_TRAIN` 证据；读验证/测试证据、读别的实验的训练证据、访问 `/api/v1/admin/**` 都必须被拒绝。ARSI Runtime 本身不做按题 ID 的证据隔离，平台必须在 HTTP 接口层拦住。

本小需求先把这套与具体 RSI 方法无关的底座做出来：三集实验创建与准入、RSI 内部运行受理、队列领取隔离、优化器/执行器凭证与证据权限、实验查询与取消状态机，以及维护台「反馈与 RSI」页签不再用内存假实验冒充真实数据。它不跑 Proposer、不做多轮循环；本批验收用真实 Docker 沙箱跑基线发布（`agent_release_id`）的 `RSI_*` 运行即可验证全链路。

## 2. 范围

### 2.1 本批交付

- **`V004` 数据库增量迁移（保持 12 张业务表、0 物理外键）**：
  - 新增 `db/schema/V004__rsi_experiment_policy_and_idempotency.sql`，SQL 同时兼容 MySQL 8.4 与 H2 `MODE=MySQL`（不写 `IF NOT EXISTS` 或 `ALGORITHM=` 子句，沿用 `V003` 风格）：
    - `ALTER TABLE rsi_experiments ADD COLUMN policy_id VARCHAR(64) NOT NULL DEFAULT 'policy.paper-wikiskill'`：本次实验选择的策略标识，平台只负责存储和展示，不在 R04 执行 Policy。
    - `ALTER TABLE rsi_experiments ADD COLUMN idempotency_key VARCHAR(128) NULL`、`request_digest CHAR(64) NULL`，加唯一索引 `uk_rsi_experiments_creator_idem (created_by, idempotency_key)`。
    - `ALTER TABLE rsi_rounds ADD COLUMN bundle_digest CHAR(64) NULL`：本轮候选内容寻址摘要（基线候选或未生成新内容时也可为空；候选运行受理时用于核对清单 `bundleDigest`）。
    - `ALTER TABLE rsi_rounds ADD COLUMN memory_version VARCHAR(64) NULL`、`reflection_version VARCHAR(64) NULL`、`selector_reason_code VARCHAR(64) NULL`：提前建好审计列，R06 写入，本批允许为 `NULL`。
  - 不新增业务表，不改 `frozen_manifest_json` 的既有行（`frozen_manifest_json` 创建后不可修改的原则不变）。`docs/design/database-design.md` §4.7、§4.11、§4.12 与 §7 在实现交付时同步这些新列。
- **实验创建与准入（管理员接口 `POST /api/v1/admin/rsi-experiments`）**：
  - 请求体字段：
    - `baseReleaseId`（必填）：`agent_releases.id`，对应 Agent 存在且 `enabled=true`；平台由发布推导 `agent_key`，写入 `rsi_experiments.agent_key` 与 `base_release_id`。
    - `targetModelDeploymentId`（必填）：模型快照可用，校验规则与 008 一致（`modelDeployments.requireUsableForCloudRun(...)`，`LOCAL_ENDPOINT` 且启用），不可用返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。生成参数以该模型快照冻结的 `parameters` 为准，实验中途不得切换；请求若显式传 `generationParameters` 且与模型快照 `parameters` 不一致，返回 `422 INVALID_BENCHMARK_RUN`（拒绝静默覆盖冻结模型参数）。
    - `runtimeProfile`（可选，走 `RuntimeProfileSupport.normalize`）、`evaluatorVersionId`（可选，默认 `rules-v1`，走 `RuntimeProfileSupport.evaluatorVersionId`）：冻结为 `runtime_profile_digest` 与 `evaluator_version`，评分口径固定 `scoringPolicy = RULES_ONLY_DEC04`、`llmJudgeEnabled = false`。
    - `trainSuiteId`、`valSuiteId`、`testSuiteId`（均必填）：三集各自满足：
      - 存在且 `status='PUBLISHED'`、`version_no > 0`、`published_at IS NOT NULL`；
      - `purpose` 严格分别等于 `RSI_TRAIN`、`RSI_VAL`、`RSI_TEST`（裸 `TRAIN`/`VAL`/`TEST` 或 `REGRESSION` 一律拒绝；`BenchmarkSuiteService` 允许创建其他用途评测集的现有行为不在本批改，只收窄 RSI 实验准入）；
      - 三个 `suiteId` 两两不同；
      - `compatible_agents` 非空时必须包含基线 `agent_key`；评测集用例能力要求与基线发布 `capabilities`/`contractVersion` 兼容（复用 008 的兼容性检查逻辑）；
      - 各评测集成员对应的用例版本存在、处于已审核冻结状态，冻结 `corpus_rev` 的语料快照目录存在（复用 008 `corpusSnapshotProblem` 检查）；三个评测集的 `corpus_rev` 可以不同，各自记录，跨集不比较通过率。
    - `caseKey` 两两互斥校验：展开三个评测集全部成员的 `caseKey`（取 `benchmark_cases.case_key` 逻辑键，不看 `id` 里的版本后缀）。任意一个 `caseKey` 同时出现在两个及以上集合（含同一 `caseKey` 不同版本跨集，如 `C-1031@v1` 在训练、`C-1031@v2` 在验证），或出现 suiteId 相同，返回 `422 RSI_SUITE_OVERLAP`，响应 `detail`/`errors` 中列出 `overlappingCaseKeys` 及其所在集合（`train`/`val`/`test`），不落 `rsi_experiments` 行。
    - `targetScope`（必填对象）：`{ prompt: boolean, skills: string[] }`，要求 `prompt === true` 或 `skills` 非空至少成立一项；`skills` 内元素去重后不得改变含义（重复元素直接拒绝 `422 INVALID_TARGET_SCOPE`，不静默去重），每个名字匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` 且不含 `..`；紧凑 JSON 序列化后长度 ≤ `target_scope` 列宽 `512`，超出或结构非法返回 `422 INVALID_TARGET_SCOPE`。R04 只校验形状和范围合法性，选中的 Skill 目录在基线资源树中是否存在由 R05 生成 Target 时核验。
    - `policyId`（可选，默认 `'policy.paper-wikiskill'`）：字符串匹配 `^[A-Za-z0-9._-]{1,64}$`，原样写入 `policy_id` 并在响应中回传。
    - `reflectionEnabled`（可选，boolean，默认 `true`）：是否启用轮末/迭代级 Reflection，冻结写入 `summary.frozen.reflectionEnabled`。
    - `regressionTolerance`（可选，整数，默认 `0`，取值范围 `0..valCount`）与 `guardCaseIds`（可选，字符串数组，默认 `[]`）：选择器退化容忍上限与额外守卫用例；`guardCaseIds` 中每个元素必须能匹配验证集（`val`）某个成员的 `benchmarkCaseId` 或 `caseKey`，不属于验证集时返回 `422 AGENT_SUITE_INCOMPATIBLE` 并在 `detail` 指明不属于验证集的守卫用例。两者冻结写入 `summary.frozen.regressionTolerance` 与 `summary.frozen.guardCaseIds`，供 R06 Recipe 生成读取。
    - `budget`（必填对象）：
      - `maxRounds`：整数且 `>= 1`（必填）；
      - `caseExecutionLimit`：整数且为正，平台真实成本口径（用例执行次数上限，必填）；
      - `evaluationRuns`（可选）：ARSI 套件调用次数预算，未传时由服务端写为 `max(12, 5 + 2 * (maxRounds - 1))`；显式传入时为正整数；
      - `elapsedWallMs`（可选）：正整数，未传时默认 `7200000`（2 小时）；
      - 硬预留规则：设三集题数为 `trainCount`、`valCount`、`testCount`（均须 `>= 1`，空集返 `422 AGENT_SUITE_INCOMPATIBLE`）。最低用例执行预算为 `minCases = valCount + (trainCount + valCount) + 2 * testCount`（基线验证 1 次 + 至少 1 轮训练与验证 + `2 × testCount` 独立测试硬预留）；`caseExecutionLimit < minCases`，或显式传入的 `evaluationRuns < 5`（基线验证 1 + 单轮 train/validate 2 + 独立测试 2），返回 `422 RSI_BUDGET_INSUFFICIENT`，响应带 `requiredCaseExecutions`、`providedCaseExecutions`、`hardReserveCases: 2 * testCount`。
      - 入库 `budget_json` 由服务端重写并补充派生字段（不信客户端自报）：`{ maxRounds, caseExecutionLimit, evaluationRuns, elapsedWallMs, trainCount, valCount, testCount, hardReserveTestCases: 2 * testCount, minRequiredCaseExecutions: minCases }`。
    - 幂等创建：支持请求体 `idempotencyKey` 或请求头 `Idempotency-Key`（同传须一致，长度 1–128，规则同 008）。`request_digest` 为规范化创建参数（不含幂等键本身）的 SHA-256。同一 `created_by + idempotency_key`：`request_digest` 相同返回 `200` 原实验（不新增行）；不同返回 `409 IDEMPOTENCY_CONFLICT`；不传幂等键则每次创建新实验。
    - 初始落库：`id` 形如 `RSI-` 加 12 位小写 hex（总长不超过 `VARCHAR(64)`），`selected_round_no = NULL`、`execution_status = 'QUEUED'`、`adoption_status = 'NONE'`、`optimizer_resource = NULL`（R05/R06 启动执行器时回填），`summary` 写入 JSON 文本（含 `frozen` 子对象：`baseReleaseId`、`bundleDigest`、`evalImageDigest`、模型 `parameters` 与 `modelFingerprint`、`runtimeProfileDigest`、`evaluatorVersion`、`policyId`、`reflectionEnabled`、`regressionTolerance`、`guardCaseIds`、`runtimeProfile` 对象与创建时的 `caseCounts`）。成功新建返回 `202`，幂等命中返回 `200`。
- **实验查询与取消（管理员接口）**：
  - `GET /api/v1/admin/rsi-experiments`：支持 `agentKey`、`executionStatus`（同时兼容查询参数 `status`，当传的是合法 `executionStatus` 值时过滤 `execution_status`）、`adoptionStatus`、`limit`（默认 50，1–200）、`cursor`（keyset 分页，按 `created_at DESC, id DESC`）；非法状态枚举或 `limit` 越界返回 `422`。响应 `{ items: [...], nextCursor }`。
  - `GET /api/v1/admin/rsi-experiments/{id}`：不存在或已软删除返回 `404 RSI_EXPERIMENT_NOT_FOUND`。返回字段至少包括：
    - `id`、`agentKey`、`baseReleaseId`、`targetModelDeploymentId`、`runtimeProfileDigest`、`evaluatorVersion`、`targetScope`（解析后的 JSON 对象）、`policyId`、`optimizerResource`、`budget`（解析 `budget_json`）、`trainSuiteId`、`valSuiteId`、`testSuiteId`、`selectedRoundNo`、`summary`；
    - `executionStatus`、`adoptionStatus`、`status`：三者同时返回；`status` 的派生规则固定为 `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`（与 `database-design.md` §4.11「未进入采用阶段显示执行状态」一致，并在实现时同步澄清 `api.md` 中「进入采用阶段」的具体判据）；
    - `rounds`：按 `round_no ASC` 列出本实验未软删除的 `rsi_rounds` 行（含 `roundNo`、`status`、`parentVersion`、`candidateVersion`、`bundleDigest`、`candidateDiff`（解析 JSON）、`selectorReason`、`summary`、`memoryVersion`、`reflectionVersion`、`selectorReasonCode`；R04 阶段通常为空数组或仅有内部预登记行）；
    - `selectedCandidate`：当 `selectedRoundNo` 非空且对应轮次存在时返回该轮的 `{ roundNo, candidateVersion, parentVersion, bundleDigest, selectorReason }`；`selectedRoundNo` 为 `NULL` 时返回 `null`（此时最终候选即初始基线 `baseReleaseId`）；
    - `createdAt`、`updatedAt`、`createdBy`。
  - `POST /api/v1/admin/rsi-experiments/{id}/cancel`（可选 `{ reason }`）：
    - 当前 `QUEUED`：直接置 `execution_status='CANCELLED'`，同时把本实验所有非终态子 `benchmark_runs` 取消（`QUEUED` 直接 `CANCELLED`，`RUNNING` 置 `CANCELLING`，复用 008 `cancel` 逻辑，不改写已回写结果、不改 `frozen_manifest_json`）。
    - 当前 `RUNNING` 或 `INDEPENDENT_TESTING`：置 `CANCELLING` 并级联取消上述子运行；随后当子运行全部进入终态且（收到本实验 `RSI_RUNNER` 的 `CANCELLED` 确认或超过兜底超时 `paper-agent.rsi.cancel-fallback-seconds` 默认 `30s`）时转为 `CANCELLED`。平台惰性检查（查询/详情读取时及定时任务）推进该收尾，保证无人再调用时也最终收敛到 `CANCELLED`。
    - 对 `CANCELLING` 或任意终态（`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLED`、`FAILED`）重复调用取消：幂等返回 `200` 与当前状态，不改写已完成轮次、候选、`selected_round_no` 与已有结果。
    - 取消理由记入 `summary`（保留原有冻结 JSON 字段，在其上更新 `cancelReason`/`cancelledAt`，不丢冻结配置）。首期任何已 `CANCELLED`/`FAILED`/`BUDGET_EXHAUSTED` 的实验不提供恢复/续跑接口。
- **实验状态机与单活跃排队守卫**：
  - `execution_status` 只用 9 个值：`QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED`、`FAILED`（SRS 正文写「8 态」但列了 9 个值，与 `api.md` 一致以这 9 个值为准）。
  - 合法迁移由平台统一守卫（内部状态接口与取消接口共用同一张迁移表）：
    - `QUEUED → RUNNING`、`QUEUED → CANCELLED`、`QUEUED → FAILED`（仅控制面致命错误）；
    - `RUNNING → INDEPENDENT_TESTING`、`RUNNING → BUDGET_EXHAUSTED`、`RUNNING → CANCELLING`、`RUNNING → FAILED`；
    - `INDEPENDENT_TESTING → COMPLETED`、`INDEPENDENT_TESTING → COMPLETED_INCOMPLETE_TEST`、`INDEPENDENT_TESTING → BUDGET_EXHAUSTED`、`INDEPENDENT_TESTING → CANCELLING`、`INDEPENDENT_TESTING → FAILED`；
    - `CANCELLING → CANCELLED`；其余迁移（含从任意终态迁出、`QUEUED → COMPLETED` 跳态）一律拒绝 `409 INVALID_RSI_TRANSITION` 且不修改数据库。
  - 单活跃并发上限：`paper-agent.rsi.max-active-experiments` 默认 `1`。`QUEUED → RUNNING` 在同一事务内按 `SELECT ... FOR UPDATE` 或条件计数锁定检查当前处于 `RUNNING`/`INDEPENDENT_TESTING` 的未软删除实验数 `< max-active-experiments` 才允许进入 `RUNNING`；满员时返回 `409 RSI_EXPERIMENT_SLOT_BUSY`，该实验保持 `QUEUED`。因此并发提交两场实验时两者均可创建为 `QUEUED`（AC-M6-02 第 3 步），尝试同时启动时最多一场进入 `RUNNING`。
- **RSI 内部运行受理与用途推导（`/internal/v1/rsi/**`，不动 008 公开接口）**：
  - 公开接口 `POST /api/v1/admin/benchmark-runs` 行为完全不变：非 `REGRESSION` 评测集、携带非空 `candidateVersion`/`rsiExperimentId` 仍返回 `422 AGENT_SUITE_INCOMPATIBLE`，冻结清单仍是 `schemaVersion: 1`、`runPurpose: "REGRESSION"`，008 既有测试全部保持通过。`specs/008-benchmark-run-execution/contracts/frozen-manifest.schema.json` 原文件不改。
  - 新增内部运行受理 `POST /internal/v1/rsi/runs`（仅 `RSI_RUNNER` 凭证，且 `run.rsi_experiment_id` 归属校验见权限部分）：
    - 请求：`{ experimentId, benchmarkSuiteId, rsiRoundNo, agentReleaseId?, candidateVersion?, bundleDigest?, idempotencyKey?, rerunOfRunId? }`。`rsiRoundNo` 必填且为整数（规则见下）；`experimentId` 必须等于令牌绑定的 `experimentId`，否则 `403 FORBIDDEN`。
    - 实验状态门槛：实验 `execution_status` 为 `RUNNING` 时受理 `RSI_TRAIN`/`RSI_VAL`（`QUEUED` 不受理新运行，执行器须先通过状态接口把实验从 `QUEUED` 启动为 `RUNNING`）；`INDEPENDENT_TESTING` 时**只**受理 `RSI_TEST`（进入独立测试后拒绝再提交训练/验证运行，防优化回路继续吃题）；`QUEUED`/`CANCELLING`/终态返回 `409 INVALID_RSI_TRANSITION`。
    - `runPurpose` 由服务端按 `(experimentId, benchmarkSuiteId)` 反推，**请求体不接受也不信 `runPurpose`**（传了非空 `runPurpose` 字段直接忽略或拒绝——固定为：忽略客户端 `runPurpose` 标签，一律按 `train_suite_id`→`RSI_TRAIN`、`val_suite_id`→`RSI_VAL`、`test_suite_id`→`RSI_TEST` 映射写入；`benchmarkSuiteId` 不属于本实验三集时返回 `422 RSI_SUITE_MISMATCH`）。
    - 被测主体与轮次归属规则（对齐 `database-design.md` §4.7 约束）：
      - 基线分支：`agentReleaseId` 非空且 `candidateVersion` 为空。要求 `agentReleaseId == experiment.base_release_id`（否则 `422 RSI_SUBJECT_MISMATCH`）；`candidate_version` 落库为 `NULL`，`agent_release_id` 落库为该值，`bundleDigest` 取基线发布 `bundle_digest`（请求传了不同 `bundleDigest` 则 `422`）。用于轮前基线验证（`runPurpose=RSI_VAL, rsiRoundNo=0`）、第 1 轮在 H0 上的训练运行（`RSI_TRAIN, rsiRoundNo=1`）、独立测试 `test_h0`（`RSI_TEST, rsiRoundNo=0`）。
      - 候选分支：`candidateVersion` 非空且 `agentReleaseId` 为空（两者同时为空或同时非空返回 `422 RSI_SUBJECT_MISMATCH`）。要求 `rsi_rounds` 中存在 `(experiment_id = 本实验, candidate_version = 该 candidateVersion, deleted_at IS NULL)` 的已登记行（否则返回 `422 RSI_CANDIDATE_UNREGISTERED`——这就是「候选属于本实验已登记轮次」的硬校验）；`bundleDigest` 必填为 64 位小写 hex，若该候选轮次已登记 `bundle_digest` 非空则必须一致，否则 `422 BUNDLE_DIGEST_MISMATCH`；`agent_release_id` 落库 `NULL`。`benchmark_runs.rsi_round_no` 记录本次运行所处的执行轮次（例如 H1 在第 2 轮做训练时，`run_purpose=RSI_TRAIN, rsi_round_no=2`，而 H1 的 `rsi_rounds.round_no` 为 `1`，按 `(rsi_experiment_id, candidate_version)` 归属校验，不要求 `rsi_round_no` 等于 `rsi_rounds.round_no`）。`rsi_round_no` 区间固定：`RSI_TRAIN` 为 `1..maxRounds`；`RSI_VAL` 为 `0..maxRounds`（`0` 为轮前基线验证）；`RSI_TEST` 固定为 `0`（独立测试为非迭代锚点运行，靠 `run_purpose` 与 `candidate_version`/`agent_release_id` 区分）。超出区间返回 `422 INVALID_RSI_ROUND`。
    - 幂等与冻结清单：
      - 幂等键作用域 `created_by` 使用固定内部主体（或实验维度前缀 `rsi:<experimentId>`，确保唯一索引 `uk_benchmark_runs_creator_idem` 生效且不与其他实验冲突）：键取 `request.idempotencyKey`（必填，长度 1–128）；`request_digest` 覆盖 `(experimentId, benchmarkSuiteId, runPurpose, rsiRoundNo, agentReleaseId, candidateVersion, bundleDigest)` 规范化哈希。同键同内容返回 `200` 原运行（不新建行、不重复预生成结果），同键异内容返回 `409 IDEMPOTENCY_CONFLICT`。
      - 同事务写入 `benchmark_runs` 全部字段（`agent_key`、`agent_release_id` 或 `candidate_version`、`rsi_experiment_id`、`rsi_round_no`、`run_purpose`、`suite_id`、`model_deployment_id = experiment.target_model_deployment_id`、`corpus_rev`、冻结 `runtime_profile_digest`/`evaluator_version`、`status='QUEUED'`、`created_by` 等）并按成员预生成 `benchmark_results`（`verdict='NOT_RUN'`、`auto_verdict='NOT_RUN'`）。
      - RSI 冻结清单采用独立的 `schemaVersion: 2` 契约，写入 `specs/009-rsi-splits-evidence-isolation/contracts/rsi-frozen-manifest.schema.json`（`additionalProperties: false`）：`runPurpose` 枚举 `["RSI_TRAIN","RSI_VAL","RSI_TEST"]`；`suite.purpose` 与 `runPurpose` 一致，`benchmarkCaseIds` 与 `cases` 按冻结用例快照内嵌（与 008 相同的快照保护）；`agent` 包含 `agentKey`、`baseReleaseId`（基线发布 ID，供继承镜像/清单信息）、`agentReleaseId`（基线分支等于该值、候选分支为 `null`）、`candidateVersion`（候选分支非空、基线分支为 `null`）、`version`、`bundleDigest`、`evalImageDigest`（继承基线发布的 `eval_image_digest`，候选不重新 build 镜像）、`contractVersion`、`manifestSha256`；`model`、`runtimeProfile`、`runtimeProfileDigest`、`evaluatorVersion`、`evaluatorVersionId`、`comparisonScope`（五元组，含真实 `benchmarkSuiteId`）、`comparisonScopeKey`、`scoringPolicy: "RULES_ONLY_DEC04"`、`llmJudgeEnabled: false`、`rsi: { experimentId, roundNo, runPurpose, policyId }`、`authorizationScope`、`createdBy`、`createdAt` 必填。清单创建后不可 `UPDATE`。
    - 子运行查询（供轮次数据关联与验收核对）：实验详情或 `GET /api/v1/admin/rsi-experiments/{id}/runs` 支持按 `runPurpose`、`rsiRoundNo` 过滤列出本实验的 `benchmark_runs`（返回运行 ID、用途、轮次、`agentReleaseId`/`candidateVersion`、`status`、`outcomeCounts`、`passRate`、`coverageRate`、`createdAt`），通过 `(rsi_experiment_id, rsi_round_no, run_purpose)` 索引查询，不在 `rsi_rounds` 冗余缓存运行 ID。
  - 内部队列只读查询 `GET /internal/v1/rsi/queue`（任意持有效未过期 `RSI_RUNNER` 令牌的调用方；`RSI_OPTIMIZER` 返回 `403`）：只返回 `execution_status='QUEUED'` 且 `deleted_at IS NULL` 的实验列表 `{ items: [ { id, createdAt } ] }`，按 `created_at ASC, id ASC` 排序；不返回评测集、题目或模型细节，供实验执行器（`rsi-runner`）按 FIFO 顺序发现并认领排队实验。
  - 内部子运行列表 `GET /internal/v1/rsi/experiments/{id}/runs`（`RSI_RUNNER` 且 `id == token.experimentId`，否则 `403`）：支持 `runPurpose`、`rsiRoundNo` 查询参数，返回 `{ items: [...] }`（每项含 `runId`/`id`、`status`、`runPurpose`、`rsiRoundNo`、`agentReleaseId`、`candidateVersion`、`bundleDigest`、`outcomeCounts`、`passRate`、`coverageRate`、`createdAt`），不含 `expectation`/`rubric` 或证据正文，供预算守卫和桥接查询本实验已有运行。
  - 内部轮次候选预登记 `POST /internal/v1/rsi/experiments/{id}/rounds`（`RSI_RUNNER`，仅限本实验）：
    - 请求：`{ roundNo, candidateVersion, parentVersion, bundleDigest?, candidateDiff?, status?, selectorReason?, summary? }`；`roundNo` 整数 `1..maxRounds`（`0` 保留给轮前基线运行，不建 `rsi_round_no=0` 的轮次行），`candidateVersion`、`parentVersion` 非空且长度 ≤ 64，`status` 仅允许 `RUNNING`（本批预登记）或 `COMPLETED`（供 R06/测试回填）。
    - 幂等规则：`(experiment_id, round_no)` 已存在且 `candidate_version` 相同：更新非身份字段（`candidate_diff`/`summary`/`selector_reason`/版本字段非空值）并返回 `200`；`candidate_version` 不同返回 `409 ROUND_CANDIDATE_CONFLICT`（同一轮次号不能挂两个不同候选，保持轮次与候选可追溯）。不存在则插入 `rsi_rounds`（`created_at`/`updated_at` 写当前时间，逻辑外键不建物理外键）。软删除列默认 `NULL`。
- **RSI 凭证签发与鉴权拦截（权限矩阵硬边界）**：
  - 新增两类 RSI 内部主体，与现有 Admin（`X-Paper-Agent-User`/`Role` 开发头适配器）和 Worker（`/internal/v1/executor/**` 的 `PAPER_AGENT_WORKER_TOKEN`）完全分开：
    - `RSI_RUNNER`：受信任的实验执行器/编排服务身份（运行在平台侧或 `workers/rsi` 的服务端桥接代码，**绝不交给** `agent.pi` 优化模型调用、Proposer/Memory/Reflection 子代理或沙箱内被测 Agent）。
    - `RSI_OPTIMIZER`：供 Proposer / Memory / Reflection 读取获准训练证据的身份，每个令牌绑定单一 `experimentId`。
  - 令牌格式与校验：
    - 自包含签名令牌：`rsitok.<base64url(payloadJson)>.<base64url(hmacSha256)>`；`payloadJson` 含 `{ experimentId, role: "RSI_RUNNER"|"RSI_OPTIMIZER", exp: <epochSeconds>, jti: "<uuid>" }`；签名密钥取配置 `paper-agent.rsi.token-secret`（环境变量 `PAPER_AGENT_RSI_TOKEN_SECRET`），比较用常量时间比较。
    - 密钥未配置或为空串时默认关闭：`/internal/v1/rsi/**` 所有接口返回 `503 RSI_TOKEN_AUTH_DISABLED`，管理员签发令牌接口也返回 `503 RSI_TOKEN_AUTH_DISABLED`，绝不裸奔（对齐 008 `WORKER_API_DISABLED` 模式）。
    - 在 `WebConfig` 注册拦截器：`/internal/v1/rsi/**` 只接受 `Authorization: Bearer <rsitok...>`，不接受 `X-Paper-Agent-*` 身份头（只带管理员头访问返回 `401`）；`/internal/v1/executor/**` 保持只认 Worker Token；`/api/v1/admin/**` 除原管理员校验外，若请求携带了有效签名但 `role` 为 `RSI_RUNNER` 或 `RSI_OPTIMIZER` 的 Bearer 令牌，一律返回 `403 FORBIDDEN`（即便同时伪造了 `X-Paper-Agent-Role: ADMIN` 也拒绝，避免凭证混用）。
    - 签发接口：`POST /api/v1/admin/rsi-experiments/{id}/tokens`（走原 `AdminAuthorizationInterceptor` 管理员校验），请求 `{ role: "RSI_RUNNER"|"RSI_OPTIMIZER", ttlSeconds?: 1..86400 }`（默认 `3600`）；实验不存在返回 `404`；成功返回 `200 { token, role, experimentId, expiresAt }`。令牌字符串不写数据库、不写应用日志（日志只允许记录 `jti` 和 `experimentId`）。持有同一 `PAPER_AGENT_RSI_TOKEN_SECRET` 的内部实验执行器进程（R06 `rsi-runner`）也可按完全相同的 HMAC 格式和字段在本地为指定 `experimentId` 签发短期 `RSI_RUNNER` / `RSI_OPTIMIZER` 令牌（TTL 按实验预算墙钟加合理余量设定），平台按同一签名与过期规则校验，不要求必须调用管理端签发接口。撤销/过期：过期令牌返回 `401 UNAUTHENTICATED`；签名篡改或 `experimentId` 与路径不一致按权限拒绝（`401`/`403`）。
  - 内部接口权限矩阵（对同一实验内路径 `{id}` 或运行所属实验校验，所有拒绝均不改数据）：

    | 接口（均在 `/internal/v1/rsi` 下） | `RSI_RUNNER` | `RSI_OPTIMIZER` | 说明 |
    | --- | --- | --- | --- |
    | `GET /experiments/{id}` | 仅 `id == token.experimentId` → `200`，否则 `403` | 仅 `id == token.experimentId` → `200`（裁剪视图），否则 `403` | 两种角色返回字段按下方说明严格区分 |
    | `GET /experiments/{id}/comparison` 或 `GET /runs/{runId}/comparison` | 本实验任意运行 → `200` | 一律 `403 FORBIDDEN`（选择器通道不对优化器开放） | 选择器只读视图：运行 `status`、`runPurpose`、`corpusRev`、`evaluatorVersion`、`modelDeploymentId`、`modelFingerprint`、`modelParametersHash`（冻结 `parameters` 规范 JSON 的 SHA-256）、`runtimeProfileDigest`、`evalImageDigest`、`bundleDigest`/`candidateVersion`/`agentReleaseId`、`outcomeCounts`、`decidableCount`、`totalCount`、`passRate`、`coverageRate`、`cases: [{ benchmarkCaseId, caseKey, verdict }]`；不含 `reason` 文本、`expectation`、`rubric`、模型回答或 `evidence` |
    | `POST /runs` | 本实验 → 按准入规则受理 | 一律 `403 FORBIDDEN` | 优化器不能自己发起评测 |
    | `POST /experiments/{id}/rounds` | 本实验 → 登记/幂等更新 | 一律 `403 FORBIDDEN` | |
    | `POST /experiments/{id}/status` | 本实验 → 按合法迁移表迁移（入 `CANCELLED` 仅在 `CANCELLING` 下且子运行已收尾） | 一律 `403 FORBIDDEN` | 请求 `{ targetStatus, reason? }`；返回更新后的 `executionStatus` |
    | `GET /runs/{runId}` | 本实验任意运行 → `200`（完整 `caseResults` 含 `verdict`、`reason`、`evidence` 元数据，供受信 Evaluator 桥接组装成绩单） | 仅当 `run.rsi_experiment_id == token.experimentId` 且 `run.run_purpose == 'RSI_TRAIN'` → `200`；本实验 `RSI_VAL`/`RSI_TEST`、其他实验任何用途（含其他实验 `RSI_TRAIN`）一律 `403 FORBIDDEN`；令牌所属实验内不存在的 `runId` → `404` | 防止跨实验和跨用途越权 |
    | `GET /runs/{runId}/results/{resultId}/evidence/{evidenceId}` | 本实验任意运行 → `200`（按 008 证据归属校验，不属于该 `runId`/`resultId` 返回 `404`） | 仅当 `run.rsi_experiment_id == token.experimentId` 且 `run.run_purpose == 'RSI_TRAIN'` → `200`；其余所有情况（本实验验证/测试证据、其他实验训练证据）一律 `403 FORBIDDEN`（在查证据内容前先判权限） | 对应 SRS `GET .../evidence/{evidenceId}` 的「按 `runPurpose + experimentId + 调用方身份` 鉴权」 |

  - `GET /runs/{runId}` 的返回字段固定包含：`runId`（及同值 `id`）、`status`、`runPurpose`、`rsiRoundNo`、`rsiExperimentId`、`benchmarkSuiteId`（及同值 `suiteId`）、`agentReleaseId`、`candidateVersion`、`bundleDigest`（取冻结清单 `agent.bundleDigest`）、`modelDeploymentId`、`corpusRev`、`runtimeProfileDigest`、`evaluatorVersion`、`comparisonScopeKey`（取冻结清单 `comparisonScopeKey`）、`totalCount`、`executedCount`、`decidableCount`、`passRate`、`coverageRate`、`outcomeCounts`（五键齐全）与 `caseResults`（数组，每项含 `resultId`、`benchmarkCaseId`、`caseKey`、`verdict`、`autoVerdict`、`score`、`durationMs`、`reason`、`evidence`）。`RSI_RUNNER` 对本实验运行全部字段可读（含 `reason` 与 `evidence` 元数据，供受信桥接组装 Measurement，桥接在验证/测试时按规则剔除正文）；`RSI_OPTIMIZER` 仅在本实验且 `runPurpose == 'RSI_TRAIN'` 时返回同一结构。
  - `GET /experiments/{id}` 的角色视图字段固定如下：
    - `RSI_RUNNER`（供受信 Evaluator 桥接、预算守卫与执行器使用）：`{ experimentId, agentKey, baseReleaseId, baseVersion, baseBundleDigest, baseEvalImageDigest, policyId, targetScope, trainSuiteId, valSuiteId, testSuiteId, runtimeProfile, runtimeProfileDigest, evaluatorVersionId, targetModel: { modelDeploymentId, modelId, parameters, modelFingerprint, revisionStatus }, optimizerResource, budget, usage: { usedCaseExecutions }, runningSince, reflectionEnabled, regressionTolerance, guardCaseIds, executionStatus, adoptionStatus, selectedRoundNo, summary, suites: { train: { benchmarkSuiteId, corpusRev, benchmarkCaseIds }, val: { benchmarkSuiteId, corpusRev, benchmarkCaseIds }, test: { benchmarkSuiteId, corpusRev, benchmarkCaseIds } } }`。`benchmarkCaseIds` 为冻结 `benchmark_cases.id`（即带版本的用例记录 ID，如 `C-101@v1`）；`usage.usedCaseExecutions` 由 SQL 实时统计本实验未软删除运行下 `verdict <> 'NOT_RUN'` 且未软删除的 `benchmark_results` 行数（真实已执行用例次数）；`runningSince` 取最近一次进入 `RUNNING` 的更新时间（未进入过为 `null`）；`reflectionEnabled`/`regressionTolerance`/`guardCaseIds` 取自 `summary.frozen`；视图不包含 `expectation`/`rubric`/`prompt` 快照正文。
    - `RSI_OPTIMIZER`（供 Proposer / Memory / Reflection 读配置）：`{ experimentId, baseReleaseId, baseVersion, policyId, targetScope, budget: { maxRounds, hardReserveTestCases }, executionStatus, optimizerResource }`。不返回三个评测集的 ID、不返回任何 `caseIds`、不返回 `prompt`/`expectation`/`rubric`，也不返回任何模型密钥或 `rsitok`。
  - 上述内部接口一律返回 `application/problem+json` 错误体（含 `code`/`detail`），不返回堆栈或密钥；平台记录安全审计日志（`experimentId`、`role`、`jti`、`runId`、结果码，不含证据正文和令牌本体），供 AC-M6-03 核对 0 条越权成功读取。
- **Worker `claimPurposes` 队列隔离与 RSI Worker 配置**：
  - `RunSummary.ClaimRequest` 增加可选字段 `List<String> claimPurposes`：
    - 未传或为 `null`：默认 `["REGRESSION"]`（与 008 现有行为完全兼容，现有测试与未升级 Worker 不会误领 RSI 运行）。
    - 显式非空数组：元素只允许 `REGRESSION`、`RSI_TRAIN`、`RSI_VAL`、`RSI_TEST`（其余值返回 `422 INVALID_RUN_PURPOSE`）；去重后作为 SQL 条件 `run_purpose IN (...)` 同时作用于候选 ID 扫描 `findClaimCandidateIds`、失联耗尽扫描 `findExhaustedCandidateIds` 以及原子 `markClaimed` 条件更新（保证候选扫描与最终加锁条件一致，不领走不属于自己的用途）。
    - 显式空数组 `[]`：返回 `422 INVALID_RUN_PURPOSE`（不表示「领全部」）。
    - 返回给 Worker 的 `ClaimedRun.frozenManifest` 保持完整清单（Worker 内部本就受信），领取顺序仍按 `created_at ASC, id ASC` FIFO；租约、`epoch`、`attempt`、心跳与回写规则完全沿用 008。
  - `benchmark-worker` 环境变量配置项 `WORKER_CLAIM_PURPOSES`（在 `WorkerConfig` 中读取，逗号分隔，默认 `REGRESSION`，与现有 `WORKER_MAX_CONCURRENT_SANDBOXES`、`WORKER_ID` 同一命名风格）在每次 `claim` 请求中传给平台。`WorkerRunExecutor` 按 `frozenManifest.runPurpose` 透传到执行分支：对基线分支（`candidateVersion == null`）沿用 `AgentBundle("baked", null, bundleDigest)` 跑沙箱、规则判分和证据上传（R04 不改 `SandboxRunner`）；对 `candidateVersion != null` 的候选运行（候选 Bundle 挂载属于 R05），在 R05 落地前若被 Worker 领到则判为基础设施未就绪 `INFRA_ERROR`（理由 `CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED`，不冒充 `FAILED`），R05 实现挂载后移除该占位分支。
  - 在 `deploy/compose/docker-compose.eval.yml`（005/008 的 E2E 评测栈覆盖文件）中增加 RSI 专用 Worker 服务 `benchmark-worker-rsi`（复用 `benchmark-worker` 的镜像构建配置，`WORKER_ID` 默认 `worker-rsi-1`）：设置 `WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST`、`WORKER_MAX_CONCURRENT_SANDBOXES="1"`、`MODEL_RELAY_PORT="8317"`、`MODEL_RELAY_ENDPOINT="http://model-relay-rsi:8317/v1"`；在 `sandbox-net` 网络上只声明别名 `model-relay-rsi`（**不再声明 `model-relay`**）。常规 `benchmark-worker` 显式设置 `WORKER_CLAIM_PURPOSES=REGRESSION`，保留原有 `model-relay` 网络别名与 `http://model-relay:8317/v1` 端点不变。这样两个 Worker 的沙箱各自只解析到自己所属 Worker 的 relay，避免 `channelToken` 跨 Worker 校验失败；`platform-app` 需在环境或 `.env` 中配置 `PAPER_AGENT_RSI_TOKEN_SECRET` 用于签发 `rsitok`。两个 Worker 角色使用不同 `workerId` 前缀（如 `worker-reg-` 与 `worker-rsi-`）。验收时同机其他项目容器（`grokcli-2api*` 等）不受影响。
  - 管理端运行列表防混：现有 `GET /api/v1/admin/benchmark-runs` 增加可选查询参数 `runPurpose`（默认不传时返回全部，保持兼容；传 `REGRESSION` 时只返回常规运行）；维护台「评测运行」页签拉取列表和发起弹窗固定按 `runPurpose=REGRESSION` 过滤，避免 RSI 的训练/验证/测试运行混进普通回归列表被误设为基线或连成对照曲线。
- **维护台插件代理与「反馈与 RSI」去假数据（只读边界）**：
  - `packages/dsh-benchmark/index.js` 的 `PLATFORM_PROXY_PATHS` 新增 `'/rsi-experiments'`，沿用现有同源代理把 `/paper-agent-platform/rsi-experiments...` 转发到 `${baseUrl}/api/v1/admin/rsi-experiments...` 并由 Host 注入管理员身份头；路径穿越（`..`、编码 `%2e%2e`、反斜杠）防护保持不变；不代理 `/internal/v1/rsi/**`，也不代理 Worker 接口。
  - 「反馈与 RSI」页签（`packages/dsh-benchmark/src/client/benchmark-console.js`）只改 RSI 实验部分，不碰用户反馈审核部分（归 R14/R19）：
    - `rsiList` 初始不再取 `INITIAL_RSI_EXPERIMENTS` 假数据（默认 `[]`），进入页签时通过 `GET /paper-agent-platform/rsi-experiments` 加载真实实验列表；加载失败显示后端 `code`/`detail` 提示，保留空列表而不回退到假数据。
    - 移除本批尚未支持的「采用」和「回退」按钮（现有 `data-rsi-adopt`、`data-rsi-rollback` 的纯前端改内存逻辑删除，禁止伪造 `agents.activeRelease` 切换）；「发起新 RSI 实验」按钮本批不在页面提供或点击后仅展示 API 创建所需的三集与预算说明弹窗（固定为：**本批页面不提供本地假创建，发起实验通过管理员 API 完成**；详情弹窗只读展示该实验真实字段：`policyId`、基线发布、`targetModelDeploymentId`、`trainSuiteId`/`valSuiteId`/`testSuiteId`、`targetScope`、`executionStatus`、`adoptionStatus`、`selectedRoundNo`、`rounds` 列表）。详情弹窗内不再把 `baseVersion → candidateVersion` 假占位当作真实已生成候选展示（无 `selectedCandidate` 时显示「尚未选中候选（H_T = H_0 或实验未结束）」）。
    - 非终态真实实验（`QUEUED`/`RUNNING`/`INDEPENDENT_TESTING`/`CANCELLING`）存在时按 `3s` 轮询刷新，卸载或切离页签清理定时器；刷新页面后列表从后端恢复。
    - 页面文案与布局沿用现有组件和 `--dsw-*` 主题，不复制 `docs/prototype/benchmark-console.html`；本批不增加 ES384 采用/回退功能。

### 2.2 本批暂不包含（明确划给后续小需求）

- 候选原生资源树/Bundle 的内容寻址打包、S3 存储与沙箱 `/opt/paper-agent-bundle` 只读覆盖挂载（R05，见 [010](../010-rsi-candidate-evaluation/spec.md)）。本批内部受理支持登记候选运行并验证归属/清单/权限，但沙箱实际跑候选文件在 R05 验收。
- 行为 Prompt 文件 `prompts/paper-behavior.md` 的新增与 `index.js` 双 section 加载、动态 `target.yaml` 生成与 Proposer 产物二次校验、`evaluator.paper-benchmark` 真实桥接、ARSI `application.harness` 接入与 Spike（R05）。
- `policy.paper-wikiskill` 多轮循环、DEC-05 选择器判定逻辑（`/comparison` 接口本批只提供选择器所需只读数据）、`budget_guard` 轮首优雅退出、Memory/Reflection 版本写入、`test_h0`/`test_ht` 自动派发与 `CANDIDATE_READY` 终态收尾（R06，见 [011](../011-rsi-multiround-independent-test/spec.md)）。
- 维护台「反馈与 RSI」页签的完整多轮迭代对照图、`H_0` vs `H_T` 独立测试对比视图（R06 补齐只读视图）；人工采用、ES384 签名发布、切换 `agents.active_release_id`、回退与客户端验签切换会话（R21，任务 `5.5` 后半段）；反馈转用例（R19）；完整登录/CSRF（R08）；Harness²/GEPA 策略实现（底座不阻拦其 `policyId` 登记，具体策略接入按各自 Recipe/Policy 后续扩展）。

## 3. 接口契约汇总

### 3.1 管理员接口（`/api/v1/admin` 前缀，Host 代理路径 `/paper-agent-platform`）

| 方法与路径 | 请求要点 | 成功响应 | 关键错误码 |
| --- | --- | --- | --- |
| `POST /rsi-experiments` | `{ baseReleaseId, targetModelDeploymentId, trainSuiteId, valSuiteId, testSuiteId, targetScope: {prompt, skills[]}, budget: { maxRounds, caseExecutionLimit, evaluationRuns?, elapsedWallMs? }, runtimeProfile?, evaluatorVersionId?, policyId?, idempotencyKey? }`（或 `Idempotency-Key` 头） | 新建 `202` / 幂等命中 `200`：完整实验详情对象（同 `GET /rsi-experiments/{id}`） | `401`/`403`；`422 AGENT_SUITE_INCOMPATIBLE`（用途非 `RSI_*`、未发布、不兼容 Agent、语料快照缺失、空集）、`422 RSI_SUITE_OVERLAP`（带 `overlappingCaseKeys`）、`422 RSI_BUDGET_INSUFFICIENT`（带预算缺口明细）、`422 INVALID_TARGET_SCOPE`、`422 MODEL_DEPLOYMENT_UNAVAILABLE`；`409 IDEMPOTENCY_CONFLICT` |
| `GET /rsi-experiments` | `agentKey?`、`executionStatus?`（或 `status`）、`adoptionStatus?`、`limit?`、`cursor?` | `200 { items: [...], nextCursor }` | `422`（非法状态/分页参数）；`401`/`403` |
| `GET /rsi-experiments/{id}` | 路径 `id` | `200` 实验详情（含 `executionStatus`/`adoptionStatus`/`status`、`rounds`、`selectedCandidate`、`budget`、`targetScope`、`summary` 等） | `404 RSI_EXPERIMENT_NOT_FOUND`；`401`/`403` |
| `GET /rsi-experiments/{id}/runs` | `runPurpose?`、`rsiRoundNo?`、`limit?`、`cursor?` | `200 { items: [...], nextCursor }`（本实验子运行摘要与派生计数） | `404`；`422` |
| `POST /rsi-experiments/{id}/cancel` | 可选 `{ reason }` | `200` 当前实验详情（`executionStatus` 为 `CANCELLED` 或 `CANCELLING`，终态调用保持原终态） | `404`；`401`/`403` |
| `POST /rsi-experiments/{id}/tokens` | `{ role: "RSI_RUNNER"\|"RSI_OPTIMIZER", ttlSeconds? }` | `200 { token, role, experimentId, expiresAt }`（令牌仅本次返回） | `404`；`422`（非法 `role`/TTL）；`503 RSI_TOKEN_AUTH_DISABLED`（未配置密钥） |
| `GET /benchmark-runs` | 新增可选 `runPurpose`（`REGRESSION`/`RSI_*`） | `200` 原结构（传 `runPurpose` 时按其过滤） | 同 008 |
| `POST /benchmark-runs` | 008 原请求 | 008 原响应 | 带 RSI 参数或非 `REGRESSION` 用途仍 `422 AGENT_SUITE_INCOMPATIBLE` |

### 3.2 RSI 内部接口（`/internal/v1/rsi` 前缀，`Authorization: Bearer <rsitok...>`）

| 方法与路径 | 凭证角色 | 请求要点 | 成功响应 | 关键错误码 |
| --- | --- | --- | --- | --- |
| `GET /experiments/{id}` | `RSI_RUNNER`（本实验）或 `RSI_OPTIMIZER`（本实验裁剪视图） | 无 | `200` 实验上下文（角色裁剪） | `401`/`403`（跨实验或角色不符）、`404` |
| `GET /queue` | `RSI_RUNNER`（任意有效令牌） | 无 | `200 { items: [{ id, createdAt }] }` | `401`；`403`（`RSI_OPTIMIZER`） |
| `GET /experiments/{id}/runs` | `RSI_RUNNER`（本实验） | 可选 `runPurpose`、`rsiRoundNo` | `200 { items: [...] }` | `403`；`404`；`401` |
| `POST /experiments/{id}/status` | `RSI_RUNNER`（本实验） | `{ targetStatus, reason?, optimizerResource? }`（`optimizerResource` 仅在入 `RUNNING` 且为非空 ≤256 字符串时写入 `optimizer_resource` 列） | `200 { experimentId, executionStatus, updatedAt }` | `403`；`409 INVALID_RSI_TRANSITION`；`409 RSI_EXPERIMENT_SLOT_BUSY`（满员入 `RUNNING`） |
| `POST /experiments/{id}/rounds` | `RSI_RUNNER`（本实验） | `{ roundNo, candidateVersion, parentVersion, bundleDigest?, candidateDiff?, status?, selectorReason?, summary? }` | 新建 `201`（或 `200`，固定为新建 `201`）/ 幂等更新 `200` 轮次对象 | `403`；`409 ROUND_CANDIDATE_CONFLICT`；`422` |
| `POST /runs` | `RSI_RUNNER`（本实验） | `{ experimentId, benchmarkSuiteId, rsiRoundNo, agentReleaseId?, candidateVersion?, bundleDigest?, idempotencyKey }`（`runPurpose` 忽略） | 新建 `202` / 幂等命中 `200` 运行详情（含 `runId`/`id` 与 `runPurpose`） | `403`；`422 RSI_SUITE_MISMATCH` / `RSI_SUBJECT_MISMATCH` / `RSI_CANDIDATE_UNREGISTERED` / `INVALID_RSI_ROUND` / `AGENT_SUITE_INCOMPATIBLE`；`409 INVALID_RSI_TRANSITION` / `IDEMPOTENCY_CONFLICT` |
| `GET /runs/{runId}` | `RSI_RUNNER`（本实验）或 `RSI_OPTIMIZER`（仅本实验 `RSI_TRAIN`） | 无 | `200` 运行详情与 `caseResults`（字段与角色裁剪见下方） | `403`（优化器碰 `RSI_VAL`/`RSI_TEST`/他实验）；`404`；`401` |
| `GET /runs/{runId}/comparison` | `RSI_RUNNER`（本实验） | 无 | `200` 选择器只读视图（计数、派生指标、比较条件、逐例 `verdict`） | `403`（含 `RSI_OPTIMIZER`）；`404`；`401` |
| `GET /runs/{runId}/results/{resultId}/evidence/{evidenceId}` | `RSI_RUNNER`（本实验）或 `RSI_OPTIMIZER`（仅本实验 `RSI_TRAIN`） | 路径三 ID | `200` 证据原文/内联内容（同 008 格式） | `403`（任何越权先判权限再返 403）；`404`（归属不符或对象缺失）；`401` |

### 3.3 Worker 接口变更（`/internal/v1/executor`，沿用 `PAPER_AGENT_WORKER_TOKEN`）

| 方法与路径 | 变更 |
| --- | --- |
| `POST /internal/v1/executor/runs/claim` | `ClaimRequest` 增可选 `claimPurposes: string[]`；省略默认 `["REGRESSION"]`，非空数组按白名单过滤，空数组或非法用途返回 `422 INVALID_RUN_PURPOSE` |

## 4. 功能需求（FR）

- **FR-001 三集准入与用途严格匹配**：创建实验时，训练/验证/独立测试评测集必须是各自 `purpose` 为 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 的已发布冻结版本，`suiteId` 两两不同，兼容基线 `agentKey` 与能力要求，冻结语料修订快照存在，三集成员非空；任一条件不满足返回对应 `422` 且不写入实验行。
- **FR-002 `caseKey` 跨集互斥**：平台按成员逻辑 `caseKey`（非 `caseKey@version` 字符串）检查三集两两交集为空；同一 `caseKey` 的不同版本分属不同集合同样拒绝。拒收响应列出全部重复 `caseKey` 及涉及集合，数据库无残留实验行。
- **FR-003 目标模型、评分器与预算冻结及硬预留**：实验固定 `target_model_deployment_id`、`runtime_profile_digest`、`evaluator_version` 与模型快照 `parameters`；评分固定规则判分且禁用 LLM Judge。预算必须满足 `caseExecutionLimit >= valCount + (trainCount + valCount) + 2*testCount` 及单轮 `evaluationRuns` 下限（`5`）；服务端把 `2*testCount` 硬预留写入 `budget_json`。模型不可用返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`，预算不足返回 `422 RSI_BUDGET_INSUFFICIENT`。
- **FR-004 实验创建幂等与并发单活跃**：相同 `created_by + idempotencyKey` 且请求摘要相同复用原实验（`200`），摘要不同返回 `409 IDEMPOTENCY_CONFLICT`。系统默认最多 1 场实验处于 `RUNNING`/`INDEPENDENT_TESTING`；多场并发创建都允许落 `QUEUED`，竞争启动时满员返回 `409 RSI_EXPERIMENT_SLOT_BUSY` 且保持 `QUEUED`。
- **FR-005 执行状态机与取消保留证据**：实验 `executionStatus` 严格取 9 个合法值并按 2.1 迁移表流转，非法跳态或终态外迁返回 `409 INVALID_RSI_TRANSITION` 且不改库。取消 `QUEUED` 立即 `CANCELLED`；取消 `RUNNING`/`INDEPENDENT_TESTING` 进入 `CANCELLING` 并级联取消子运行，保留已完成轮次、候选、`selected_round_no`、已回写结果与 S3 证据，最终收敛到 `CANCELLED`，不自动续跑。`adoptionStatus` 在本批始终为 `NONE`。
- **FR-006 内部受理用途推导与主体归属**：`POST /internal/v1/rsi/runs` 只由 `RSI_RUNNER` 调用，且令牌 `experimentId` 与请求一致。`run_purpose` 由服务端按实验三集映射推导；基线分支要求 `agentReleaseId == base_release_id` 且 `candidate_version` 落 `NULL`；候选分支要求 `candidate_version` 已在本实验 `rsi_rounds` 登记且 `agent_release_id` 落 `NULL`，`bundleDigest` 与登记一致。`rsiRoundNo` 满足用途区间约束。运行写入 RSI 四列与正确的 `run_purpose`，同事务生成 `NOT_RUN` 逐例行，清单为 `schemaVersion: 2` 且不可变。
- **FR-007 公开运行接口零回归**：`POST /api/v1/admin/benchmark-runs` 继续只接受 `REGRESSION`，拒绝 RSI 候选与实验参数；普通运行的 `frozen_manifest_json` 保持 `schemaVersion: 1`，`POST /benchmark-runs/{id}/rerun` 只对 `REGRESSION` 原逻辑工作（若对 RSI 运行调用公开 `rerun` 接口，同样拒绝返回 `422 AGENT_SUITE_INCOMPATIBLE`，防止绕过内部受理复制出无实验归属的 RSI 复跑——复跑走 `POST /internal/v1/rsi/runs`）。008 既有测试与冻结清单 schema 不改动。
- **FR-008 Worker 领取队列隔离**：`claim` 支持 `claimPurposes` 过滤且默认 `["REGRESSION"]`；候选扫描、`markClaimed` 与失联耗尽标记都带相同 `run_purpose` 条件。常规 Worker 配置只领 `REGRESSION` 时绝不领取或改变任何 `RSI_*` 运行的状态/租约；RSI Worker 只领 `RSI_*`，队列按 `created_at` FIFO 限流领取。
- **FR-009 RSI 令牌签发与接口隔离**：`/internal/v1/rsi/**` 只认有效 HMAC 签名未过期 `rsitok`，密钥未配置时全部关闭为 `503 RSI_TOKEN_AUTH_DISABLED`；该路径不接受开发身份头，Worker Token 也不能调用（Worker Token 不匹配 `rsitok` 前缀与签名，返回 `401`）。携带有效 `rsitok` 访问 `/api/v1/admin/**` 一律返回 `403 FORBIDDEN`（包括伪造同时携带 `X-Paper-Agent-Role: ADMIN` 头的情况）。
- **FR-010 优化器证据最小权限（硬边界）**：`RSI_OPTIMIZER` 令牌绑定单一 `experimentId`，仅可读取该实验 `run_purpose == 'RSI_TRAIN'` 的运行详情、逐例结果和证据原文；读取本实验 `RSI_VAL`/`RSI_TEST` 运行或证据、读取其他实验的 `RSI_TRAIN` 或任意运行/证据、访问 `/comparison` 选择器接口、调用任何内部写接口，一律在读取证据前拒绝并返回 `403 FORBIDDEN`。优化器的实验上下文视图不包含验证/测试用例 ID 列表、题目 `prompt`/`expectation`/`rubric`。
- **FR-011 选择器只读视图与受信读取**：`GET /internal/v1/rsi/queue` 向持有效 `RSI_RUNNER` 令牌的执行器开放 `QUEUED` 实验 ID 列表（拒绝 `RSI_OPTIMIZER`）；`/comparison` 仅向本实验 `RSI_RUNNER` 开放，返回五态计数、`decidableCount`、`passRate`、`coverageRate`、可比条件字段与逐例 `verdict`（含 `caseKey`），不返回回答正文、`reason`、`expectation` 或 `evidence`。`RSI_RUNNER` 可读本实验任意运行的完整结果（供受信 Evaluator 桥接），但不可跨实验（令牌 `experimentId` 不匹配即 `403`）。
- **FR-012 维护台只读接入与防混**：Host 代理放行 `/rsi-experiments` 且拒绝路径穿越，不暴露 `/internal/v1/rsi/**`。维护台「反馈与 RSI」展示真实实验列表与只读详情，无本地假实验编号、无本地采用/回退伪造逻辑；「评测运行」页签按 `runPurpose=REGRESSION` 过滤，RSI 运行不混入常规回归列表。刷新后状态从后端恢复。

## 5. 数据一致性约束

- 所有写操作遵循 12 张业务表、0 物理外键、`deleted_at IS NULL` 过滤与应用层逻辑外键约定；`V004` 迁移在 MySQL 8.4 与 H2 上执行后，`SchemaContractTest` 核对表数为 12、外键数为 0。
- `benchmark_runs` 的受控快照一致性（`database-design.md` §4.7）：
  - `agent_key` 与实验 `agent_key` 一致；`corpus_rev`、`runtime_profile_digest`、`evaluator_version` 与 `frozen_manifest_json` 对应字段一致；`model_deployment_id == experiment.target_model_deployment_id`。
  - `agent_release_id` 与 `candidate_version` 严格二选一：`candidate_version IS NULL` 时 `agent_release_id` 非空；`candidate_version IS NOT NULL` 时 `agent_release_id` 为 `NULL`。
  - `run_purpose` 属于 `RSI_*` 时 `rsi_experiment_id` 与 `rsi_round_no` 均非空，且 `rsi_round_no` 符合用途区间；公开 `REGRESSION` 运行四个 RSI 字段保持 `NULL`。
  - `frozen_manifest_json` 创建后任何状态推进、结果回写、取消或内部轮次更新都不得修改；验收测试直接对 MySQL 原始列计算前后 SHA-256 比对。
- `rsi_rounds` 主键 `(experiment_id, round_no)`；`selected_round_no` 为 `NULL` 或非空时指向本实验存在的 `rsi_rounds.round_no`（平台更新指针时在事务内校验目标轮次存在且未软删除，且指针只能指向 `accepted` 的已选轮次——R04 阶段除测试显式回填外保持 `NULL`）。
- 运行指标仍由 `benchmark_results` 实时聚合（`decidableCount = PASSED + FAILED`，`passRate = PASSED/decidableCount` 分母为 0 时返回 `null`，`coverageRate = decidableCount/totalCount`），不在 `benchmark_runs` 或 `rsi_rounds` 缓存派生计数或 delta。
- 优化器/Runner 令牌本体不落库、不进 `summary`/`budget_json`/`frozen_manifest_json`/证据或日志；`frozen_manifest_json` 中不写入模型 API Key、S3 Secret、Worker Token 或 `rsitok`（沿用 008 脱敏逻辑并补测 RSI 分支）。

## 6. 验收场景

### UC-01 三集准入、`caseKey` 互斥与预算硬预留（API 级，真实 MySQL）

- **Given** 平台运行在 WSL Compose 真实 MySQL 8.4 环境，存在启用 Agent `paper-agent` 的基线发布 `rel-base`、启用 `LOCAL_ENDPOINT` 模型 `md-1`、存在的语料快照目录；已发布冻结评测集：`train`（`purpose=RSI_TRAIN`，成员 `C-101@v1`、`C-102@v1` 等 6 题）、`val`（`purpose=RSI_VAL`，4 题）、`test`（`purpose=RSI_TEST`，4 题），以及用途不符或草稿/裸 `TRAIN` 用途的对照评测集和另一评测集 `val2`（含与 `train` 不同版本的同 `caseKey` 用例 `C-101@v2`）。
- **When** 管理员依次调用 `POST /api/v1/admin/rsi-experiments`：① 合法组合（`train/val/test`、`maxRounds=2`、`caseExecutionLimit=32`、`prompt=true, skills=["citation-check"]`）；② 把 `C-101@v2` 放进验证集使同一 `caseKey` 跨集；③ 三个 `suiteId` 传成同一个；④ `valSuiteId` 传 `purpose='REGRESSION'` 或裸 `TRAIN` 评测集；⑤ `caseExecutionLimit` 传 `31`（小于 `4 + (6+4) + 2×4 = 32`）；⑥ `targetModelDeploymentId` 传停用模型；⑦ `targetScope` 传 `{prompt:false, skills:[]}`；⑧ 合法请求带 `idempotencyKey="r04-k1"` 重复提交两次相同内容、第三次改 `maxRounds` 再提交。
- **Then** ① 返回 `202` 且 `executionStatus='QUEUED'`、`adoptionStatus='NONE'`、`policyId='policy.paper-wikiskill'`，`budget_json` 含 `hardReserveTestCases=8` 与 `minRequiredCaseExecutions=32`，数据库恰好新增 1 行 `rsi_experiments`；②、③ 返回 `422 RSI_SUITE_OVERLAP` 且响应包含重复的 `C-101` 或重叠集合说明；④ 返回 `422 AGENT_SUITE_INCOMPATIBLE`；⑤ 返回 `422 RSI_BUDGET_INSUFFICIENT`（`requiredCaseExecutions=32`、`hardReserveCases=8`）；⑥ 返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`；⑦ 返回 `422 INVALID_TARGET_SCOPE`；除①和⑧外的非法请求均不产生新 `rsi_experiments` 行；⑧ 第二次返回 `200` 与原 `id` 相同、第三次返回 `409 IDEMPOTENCY_CONFLICT`。

### UC-02 内部受理写全 RSI 字段、服务端反推用途与公开接口零回归

- **Given** UC-01 创建的实验 `E1` 已通过内部状态接口由 `QUEUED` 启动为 `RUNNING`（获得 `409` 空闲槽位确认后），持有绑定 `E1` 的 `RSI_RUNNER` 令牌 `T_runner`；另有已登记的候选轮次 `roundNo=1`、`candidateVersion="cand-r1-abc123"`、`bundleDigest=d1`；另有一个 `REGRESSION` 评测集 `reg-suite` 可跑普通回归。
- **When** ① `T_runner` 调 `POST /internal/v1/rsi/runs` 提交 `{ experimentId: E1, benchmarkSuiteId: trainSuiteId, rsiRoundNo: 1, agentReleaseId: rel-base, idempotencyKey: "run-1" }`（请求里故意附带 `"runPurpose": "RSI_TEST"`），相同幂等键再提交一次，再换 `idempotencyKey="run-1b"` 提交一次；② 提交 `benchmarkSuiteId=valSuiteId`、`rsiRoundNo=0`、`agentReleaseId=rel-base` 的基线验证运行并重复提交同一幂等键；③ 提交 `candidateVersion="cand-r1-abc123"`、`bundleDigest=d1` 的候选运行；④ 提交未登记的 `candidateVersion="cand-hack"`、`agentReleaseId` 为其他发布、或 `runPurpose` 区间外的 `rsiRoundNo`（如 `RSI_VAL` 传 `rsiRoundNo=5`）；⑤ 用 `T_runner` 向公开 `POST /api/v1/admin/benchmark-runs` 提交请求，用管理员头向公开 `POST /benchmark-runs` 提交 `valSuiteId` 或携带 `rsiExperimentId`/`candidateVersion`；⑥ 管理员对 RSI 运行调用公开 `rerun`。
- **Then** ① 首次返回 `202` 新 `runId`，MySQL 原始行中 `run_purpose='RSI_TRAIN'`（证明未采信客户端伪造的 `RSI_TEST`）、`rsi_experiment_id=E1`、`rsi_round_no=1`、`agent_release_id=rel-base`、`candidate_version=NULL`，`frozen_manifest_json` 的 `schemaVersion=2` 且 `runPurpose='RSI_TRAIN'`，`benchmark_results` 预生成对应行数全 `NOT_RUN`；同幂等键重复提交返回 `200` 同一 `runId` 且不新增行，`run-1b` 生成新 `runId`；② `run_purpose='RSI_VAL'`、`rsi_round_no=0`；③ 候选运行 `agent_release_id=NULL`、`candidate_version='cand-r1-abc123'`、`run_purpose` 按所给集合正确映射；④ 全部返回对应 `422`（`RSI_CANDIDATE_UNREGISTERED`/`RSI_SUBJECT_MISMATCH`/`INVALID_RSI_ROUND`）且无新行；⑤ 全部拒绝：公开接口对管理员头传 RSI 参数仍返回 `422 AGENT_SUITE_INCOMPATIBLE`，`T_runner` 调公开接口返回 `403 FORBIDDEN`；⑥ 返回 `422`；所有已创建运行的 `frozen_manifest_json` 在后续状态变化后 SHA-256 不变，008 既有公开运行测试全部通过。

### UC-03 队列隔离与常规回归不被饿死（Worker + 沙箱真实执行）

- **Given** Compose 启动常规 `benchmark-worker`（配置 `claimPurposes=["REGRESSION"]`，沙箱并发上限 2）与 RSI 专用 `benchmark-worker-rsi`（配置 `claimPurposes=["RSI_TRAIN","RSI_VAL","RSI_TEST"]`，沙箱并发上限 1）；`E1` 提交了一批训练/验证基线运行（`RSI_*`），同时提交了一个常规 `REGRESSION` 运行 `R_reg`；两台 Worker 共用平台数据库但 `workerId` 前缀不同。另有一个未升级/省略 `claimPurposes` 的测试客户端直接用 Worker Token 调 `claim`。
- **When** 同时运行约 60 秒让两个队列推进，并用平台内部查询与 Worker 回写日志核对领取记录；再用只持 Worker Token 的客户端调 `claim` 不带 `claimPurposes` 以及带 `claimPurposes=[]` 或 `["BOGUS"]`。
- **Then** 常规 Worker 领取的每个运行 `run_purpose` 都是 `REGRESSION`，`R_reg` 正常被领取并完成沙箱判分进入 `COMPLETED`（或 `REVIEW_REQUIRED`），全程不被 `RSI_*` 运行占满其队列；RSI Worker 领取的每个运行 `run_purpose` 都是 `RSI_*`，用镜像内烘焙基线 Bundle 在受限沙箱内执行完成并回写五态结果与 S3 证据；省略 `claimPurposes` 的 `claim` 只返回 `REGRESSION` 运行，`claimPurposes=[]` 或非法值返回 `422 INVALID_RUN_PURPOSE`；全程未触碰同机 `grokcli-2api*` 等无关容器。

### UC-04 优化器证据隔离与权限矩阵（AC-M6-02/AC-M6-03 的接口层硬边界）

- **Given** 实验 `E1` 和另一实验 `E2` 均有已执行的 `RSI_TRAIN`、`RSI_VAL`、`RSI_TEST` 运行（含非空回答与 S3 证据），各自持有绑定的 `RSI_OPTIMIZER` 令牌 `T_opt1`、`T_opt2` 和 `RSI_RUNNER` 令牌 `T_run1`，Worker Token `T_worker`；平台开启开发头配置用于模拟伪造组合。
- **When** 使用 `T_opt1` 分别请求：① `E1` 的 `RSI_TRAIN` 运行详情与某条证据原文；② `E1` 的 `RSI_VAL` 运行详情、证据原文与 `/comparison`；③ `E1` 的 `RSI_TEST` 运行详情与证据原文；④ `E2` 的 `RSI_TRAIN` 运行详情与证据原文；⑤ `E1` 的 `GET /internal/v1/rsi/experiments/{E1}` 优化器视图；⑥ `/api/v1/admin/benchmark-runs`、`/api/v1/admin/benchmark-runs/{E1训练runId}/results/{rid}/evidence/{eid}`、`/api/v1/admin/rsi-experiments`（包括同时伪造 `X-Paper-Agent-User: admin` 与 `X-Paper-Agent-Role: ADMIN` 头）；⑦ `POST /internal/v1/rsi/runs` 和 `POST /runs/.../cancel` 类内部写接口；⑧ 用 `T_opt2` 读 `E1` 的 `RSI_TRAIN` 证据；⑨ 不带任何凭证、只带 `T_worker`、只带 `X-Paper-Agent-User/Role` 管理员头访问 `/internal/v1/rsi/**`；⑩ 管理员（正常 `X-Paper-Agent-*` 头）通过 `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` 读取 `RSI_VAL` 证据。
- **Then** ① 返回 `200` 且能看到训练证据内容；②③④⑦⑧ 全部返回 `403 FORBIDDEN`（`application/problem+json`，`code` 为 `FORBIDDEN` 或包含 `FORBIDDEN` 的统一码——本批固定 `code='FORBIDDEN'`），响应体不含模型回答片段或 `expectation`；⑤ 返回 `200` 但 JSON 中不包含验证/测试的 `caseIds`、`prompt` 或 `expectation`/`rubric` 字段；⑥ 全部返回 `403 FORBIDDEN`（即使伪造了 Admin 头也不放行）；⑨ 全部返回 `401`（或 Worker Token 访问 `/api/v1/admin/**` 返回 `401`/`403`，本批固定 Worker Token 访问 `/internal/v1/rsi/**` 为 `401`）；⑩ 管理员正常读取验证证据返回 `200`（管理员授权可读）。平台审计日志中有对应 `403` 记录且无任何越权 `200` 记录。

### UC-05 状态机合法迁移、单活跃排队、手动取消与终态幂等（AC-M6-02 第 3 步）

- **Given** 默认 `max-active-experiments=1`；实验 `A`（含若干未执行 `QUEUED` 与正在执行的 `RUNNING` 子运行）处于 `RUNNING`，另有刚创建的实验 `B` 处于 `QUEUED`。
- **When** ① `B` 的 `RSI_RUNNER` 请求把 `B` 从 `QUEUED` 迁到 `RUNNING`；② 请求非法跳态 `B: QUEUED → COMPLETED`、`A: RUNNING → CANCELLED`（跳过 `CANCELLING`）；③ 管理员并发提交两场新实验 `C`、`D`；④ 管理员取消 `B`（`QUEUED`）；⑤ 管理员取消 `A`（`RUNNING`）并轮询 `GET /rsi-experiments/{A}` 直到终态；⑥ 再次对 `A` 调用取消，并对 `A` 尝试 `CANCELLED → RUNNING`；⑦ 检查 `A` 的 `adoptionStatus`、`selected_round_no` 及子运行结果。
- **Then** ① 返回 `409 RSI_EXPERIMENT_SLOT_BUSY`，`B` 仍为 `QUEUED`；② 返回 `409 INVALID_RSI_TRANSITION`，状态不变；③ 两场新实验都成功创建且 `executionStatus='QUEUED'`（不被直接拒绝）；④ `B` 立即变 `CANCELLED`，`B` 名下所有 `QUEUED` 子运行变 `CANCELLED`、`NOT_RUN` 结果保留；⑤ `A` 先变 `CANCELLING`，子运行被取消并保留已提交结果（已提交的 `PASSED`/`FAILED` 数不减少），在 Worker 确认或兜底超时后 `A` 自动进入 `CANCELLED`；⑥ 重复取消返回 `200` 且状态仍是 `CANCELLED`，尝试复活返回 `409 INVALID_RSI_TRANSITION`；⑦ `adoptionStatus` 仍为 `NONE`，已落库结果与 S3 证据完整可查。

### UC-06 维护台只读呈现、代理边界与刷新恢复（真实 DSH Web 入口）

- **Given** WSL Compose 全栈运行，DSH Web `0.2.2-rc.5` 加载本插件；数据库中已有通过 API 创建的真实实验（含运行中的与已取消的），也有普通 `REGRESSION` 运行和 `RSI_*` 运行；生产配置（`seedDemoData=false`）。
- **When** 管理员打开维护台「反馈与 RSI」页签，查看实验列表、点开实验详情弹窗，按 F5 刷新浏览器后再打开；切到「评测运行」页签查看运行列表；尝试直接请求 `/paper-agent-platform/rsi-experiments`、`/paper-agent-platform/rsi-experiments/..%2fbenchmark-runs`、`/paper-agent-platform/internal/v1/rsi/experiments` 等 URL；检查页面是否有「采用」「回退」可执行按钮或假实验编号。
- **Then** 「反馈与 RSI」列表与详情展示的是数据库里的真实 `id`、`policyId`、三套评测集、`executionStatus`/`adoptionStatus` 与真实轮次数，没有 `INITIAL_RSI_EXPERIMENTS` 中的演示实验（`RSI-108`、`RSI-109` 等固定演示条目）混入；无可用「采用」「回退」操作伪造状态切换；F5 刷新后列表与详情保持一致（数据来自后端）；「评测运行」列表只显示 `runPurpose='REGRESSION'` 的运行，不出现 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 运行；正常代理请求返回后端真实 JSON，路径穿越返回 `404`（且上游内部接口未被触达），浏览器控制台 `0` 报错。

### UC-07 迁移与 V001–V004 历史数据兼容（实库）

- **Given** 一个已从 `V001`+`V002`+`V003` 迁移并含 008 普通运行、评测集、模型部署数据的 MySQL 8.4 数据库，以及一份全新空库。
- **When** 分别启动升级后的 `platform-app` 执行 Flyway 迁移至最新版本；在 `information_schema` 查询业务表数量、外键数量、`rsi_experiments`/`rsi_rounds` 新列与索引；查询迁移前的普通运行行与 `frozen_manifest_json`。
- **Then** 两种库都成功迁移到 `V004`（Flyway schema history 成功记录包含 `V004`）；业务表恰为 `12` 张、`FOREIGN KEY` 约束数为 `0`；`rsi_experiments` 增加 `policy_id`/`idempotency_key`/`request_digest` 与唯一索引，`rsi_rounds` 增加 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`；迁移前的普通运行行四个 RSI 字段仍为原值、`frozen_manifest_json` 哈希不变，用例与评测集查询无回归；H2 `MODE=MySQL` 下 `mvn -f services/benchmark-platform/pom.xml verify` 全绿。

## 7. 成功标准

- **SC-001（三集准入零漏判）**：上述 UC-01/UC-02 所有违规创建与内部受理用例 `100%` 被对应 `4xx` 拒绝且 `0` 脏行落库；所有合法 RSI 运行的 `run_purpose` 与实验对应评测集 `purpose` `100%` 一致（含客户端故意伪造 `runPurpose` 字段的请求）；跨集 `caseKey` 重复识别率 `100%`（含同 `caseKey` 不同版本跨集）。
- **SC-002（证据权限零泄漏）**：在 UC-04 权限矩阵中，`RSI_OPTIMIZER` 对本实验 `RSI_VAL`/`RSI_TEST`、其他实验 `RSI_TRAIN`、选择器 `/comparison` 及 `/api/v1/admin/**` 的越权尝试返回 `403 FORBIDDEN` 的比例为 `100%`（共 `0` 次越权读取成功）；优化器上下文响应中验证/测试题面或 `expectation`/`rubric` 字段出现次数为 `0`。正常授权的本实验 `RSI_TRAIN` 读取成功率为 `100%`。
- **SC-003（队列隔离与公开契约零回归）**：常规 Worker 对 `RSI_*` 运行的误领数为 `0`；RSI 运行积压期间常规 `REGRESSION` 运行仍能完成领取并进入终态；008 既有自动化测试与公开 `POST /benchmark-runs` 对 RSI 参数的 `422` 拒绝保持 `100%` 通过。
- **SC-004（状态机与排队准确）**：非法状态迁移和满员入 `RUNNING` 的拒绝率为 `100%`（不改库）；并发创建多实验时进入 `RUNNING`/`INDEPENDENT_TESTING` 的活跃实验数不超过配置上限（默认 `1`）；取消实验的最终收敛状态均为 `CANCELLED`（或原本已处其他终态时保持不变），已完成证据保留率 `100%`。
- **SC-005（构建与真实入口验证）**：在 WSL `Ubuntu-24.04` 持久目录 JDK 21 + Maven 3.9 下执行 `mvn -f services/benchmark-platform/pom.xml verify` 全部通过，并在 Compose 真实 MySQL 8.4 上跑过 V001→V004 迁移测试与 RSI 权限/并发集成测试；插件 `npm run check` 与 `node --test` 全部通过；在锁定版 DSH Web `0.2.2-rc.5` 实机完成 UC-06 全流程，控制台 `0` 报错。查询性能：RSI 实验列表/详情及内部 `comparison` 接口在 20 并发管理员查询下 P95 ≤ 1s、`5xx = 0`。

## 8. 边界情况（Edge Cases）与处理约定

- **同一 `caseKey` 在不同版本**：`C-101@v1`（`benchmark_cases.id` 与 `caseKey` 不同字段，`caseKey` 不含版本）在训练集、`C-101@v2` 在验证集 → 按 `caseKey` 判重拒绝；同一评测集内部是否允许两个版本同 `caseKey` 由 R15 发布规则约束，RSI 准入额外要求每个评测集内部 `caseKey` 也不得自相重复（若出现同一 `caseKey` 同集两条版本记录，同样按 `RSI_SUITE_OVERLAP` 拒绝并在 `detail` 说明同集重复）。
- **评测集发布后逻辑不可改但底层用例新版本产生**：实验与运行引用冻结评测集版本（`versionNo > 0`）与冻结的 `benchmark_cases.id` 列表；之后有人用同一 `caseKey` 提交并审核通过了新版本用例，不影响已创建实验三集成员，但**新创建**实验若选的两个评测集恰好引用了同一 `caseKey` 的不同版本 ID，仍按 `caseKey` 拦截。
- **`selectedRoundNo` 为空时的解读**：`selected_round_no = NULL` 表示尚无任何候选通过晋级；对外 `selectedCandidate` 返回 `null`，最终对比的 `H_T` 应取初始基线（`H_0`），UI 不得把 `selectedRoundNo` 为 `NULL` 渲染成错误。
- **`PENDING_REVIEW` 子运行**：RSI 基线运行若进入 `REVIEW_REQUIRED`（含 `PENDING_REVIEW` 行），运行本身未到 `COMPLETED`；管理员可在 008 既有复核接口完成复核（Admin 有权），实验取消级联逻辑不把 `REVIEW_REQUIRED` 强行改为 `CANCELLED`（视为已有执行终态、保留复核入口；优化器仍因 `run_purpose != 'RSI_TRAIN'` 无法读取它）。内部 `RSI_RUNNER` 不得调用管理员复核接口（`/api/v1/admin/**` 已硬拦）。
- **令牌过期与实验取消后使用**：`RSI_RUNNER`/`RSI_OPTIMIZER` 令牌过期返回 `401`；实验进入 `CANCELLING`/`CANCELLED` 等终态后，`POST /internal/v1/rsi/runs` 一律拒绝新运行（`409 INVALID_RSI_TRANSITION`）；`RSI_OPTIMIZER` 在实验结束后是否仍可读本实验 `RSI_TRAIN`：固定为只要令牌未过期且归属匹配仍可只读 `RSI_TRAIN`（不泄露验证/测试），过期即 `401`。
- **`summary` 文本并发写入**：`rsi_experiments.summary` 用于冻结快照与取消原因记录，服务端更新时读取原 JSON 对象合并字段（而非整段覆盖丢失 `frozen` 块）；`rsi_rounds.summary` 同理保留对象结构。

## 9. 假设、依赖与待定实施项（不阻塞规格确认）

- **身份与权限的现阶段形态**：完整登录、会话与 CSRF 属于 R08。本批管理员调用继续走 008 已验收的 `AdminAuthorizer` 开发头适配器（Host 代理注入，`dev-header-auth-enabled` 开关控制），RSI 内部 Bearer 令牌机制独立实现且不依赖 R08 落地；R08 上线后只需替换 `AdminAuthorizer` 主体来源，`RSI_RUNNER`/`RSI_OPTIMIZER` 边界保持不变。
- **`evaluatorVersionId` 与 `runtimeProfile`**：沿用 008 `RuntimeProfileSupport` 的规范化与默认值（默认 `rules-v1`、`scoringPolicy=RULES_ONLY_DEC04`）。平台在 `rsi_experiments` 只存 `runtime_profile_digest` 与 `evaluator_version`，完整 `runtimeProfile` 对象可放 `summary.frozen.runtimeProfile` 中一并冻结，供内部 `GET /experiments/{id}` 与运行清单构造读取，保证候选与基线逐项一致。
- **V004 列与 `tasks.md` 勾选边界**：R04 验收只覆盖父任务 `4.3`（三集与证据隔离），不勾选任务 `5.2`–`5.6`；`4.3` 在实现并完成本规格全部验收后方可勾选。`database-design.md` 与 `api.md` 在 R04 实施验收时同步 `V004` 字段、`status` 派生条件（`adoptionStatus == 'NONE'`）与 RSI 内部接口约定；未验收前不改写 `openspec/specs/`、`openspec/design/`、`openspec/development/` 总文档。
- **环境与安全基线**：所有 Maven、Docker Compose 和沙箱验收在 WSL `Ubuntu-24.04` 原生 Linux Docker（snap Docker `29.10.0`、Compose `v5.7.2`、cgroup v2）中执行，Compose 项目名固定 `paper-agent-bench`，不执行 `down -v` 或 `prune`，不触碰同机其他项目容器；`PAPER_AGENT_RSI_TOKEN_SECRET` 通过环境变量/本地 `.env`（gitignore）注入，仓库不提交真实密钥。
