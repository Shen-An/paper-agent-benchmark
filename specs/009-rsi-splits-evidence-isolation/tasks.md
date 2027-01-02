# Tasks: RSI 三集划分与证据隔离（R04）

**Input**: Design documents from `/specs/009-rsi-splits-evidence-isolation/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)
**Tests**: 本规格明确要求 H2 API 契约/权限矩阵/状态机测试、真实 MySQL 8.4 集成测试、Worker 单测、插件 `node --test` 与真实 Compose + DSH Web 浏览器验收，故各用户故事阶段均含测试任务（先写测试再实现，或同任务内配套测试）。
**约束**: 不写业务实现之外的文件；不改 `spec.md`、`specs/008` 契约、`vendor/dsh/`、`workers/rsi/.upstream/`；不执行 `git commit/checkout/branch/switch/reset/stash/clean/push/add`；不执行 Docker `down -v`/`prune`/删除非本任务容器；`.env.example` 只写占位，不写真实密钥。

## User Story 与 FR / UC 映射（与 [plan.md](./plan.md) 一致）

| Story | 名称 | 优先级 | 覆盖 FR | 覆盖 UC |
| --- | --- | --- | --- | --- |
| US1 | 管理员创建/查询 RSI 实验：三集准入、`caseKey` 互斥、预算硬预留与幂等 | P1 | FR-001, FR-002, FR-003, FR-004（创建/查询） | UC-01 |
| US2 | 内部受理 RSI 运行：用途推导、主体归属、`schemaVersion: 2` 清单、公开零回归 | P1 | FR-006, FR-007 | UC-02 |
| US3 | `rsitok` 签发、权限矩阵、优化器证据隔离 | P1 | FR-009, FR-010, FR-011（只读视图/队列） | UC-04 |
| US4 | 9 态状态机、单活跃槽位、取消级联与惰性收敛、轮次登记 | P1 | FR-005, FR-011（queue/status/rounds） | UC-05 |
| US5 | Worker `claimPurposes` 队列隔离、RSI Worker 配置与 Compose relay 别名隔离 | P2 | FR-008 | UC-03 |
| US6 | 维护台代理白名单、RSI 页签只读真实数据、「评测运行」防混 | P2 | FR-012 | UC-06 |
| US7 | V004 迁移与 V001–V004 历史数据兼容（真实 MySQL 8.4 + H2） | P2 | FR-001～FR-005 数据层前提 | UC-07 |

**字段约束引用规则**：所有 `data-model.md` 中列明的 `Entity.field` 约束均在至少一个实现任务（非纯测试任务）中显式引用；任务描述不重复抄写约束值，以 `data-model.md` 为唯一权威。**并行标记 `[P]`** 表示不同文件且无未完成依赖；同一文件（尤其 `BenchmarkRunService`/`RsiExperimentService`/`RsiExperimentController`/`InternalRsiController`/`benchmark-console.js`）的任务不并行。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: V004 迁移落盘、配置属性与契约占位；不改业务代码

- [ ] T001 [P] 核对基线：在 WSL `Ubuntu-24.04` 执行 `source /home/shenan/.local/tools/env.sh && cd /home/shenan/github/paper-agent-benchmark && git branch --show-current`（期望 `feature/shenan`）、`mvn -B -f services/benchmark-platform/pom.xml verify` 与 `cd packages/dsh-benchmark && npm run check && node --test tests/plugin.test.mjs`，确认 008 基线全绿；只读检查 `specs/009-rsi-splits-evidence-isolation/spec.md`、`docs/design/03-rsi-strategy-pluggable-detailed-design.md`、`services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/` 现有类与 `deploy/compose/*.yml`，不修改任何文件、不提交、不建分支。
- [ ] T002 [P] 按 `data-model.md` §2 的精确 DDL 创建 `db/schema/V004__rsi_experiment_policy_and_idempotency.sql`：`rsi_experiments` 追加 `policy_id`/`idempotency_key`/`request_digest` + 唯一索引 `uk_rsi_experiments_creator_idem (created_by, idempotency_key)`；`rsi_rounds` 追加 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`；不写 `IF NOT EXISTS`/`ALGORITHM=`，不建表、不加 `FOREIGN KEY`。（字段约束见 data-model.md 的 RsiExperiment.policyId、RsiExperiment.idempotencyKey、RsiExperiment.requestDigest、RsiRound.bundleDigest、RsiRound.memoryVersion、RsiRound.reflectionVersion、RsiRound.selectorReasonCode）
- [ ] T003 [P] 在 `services/benchmark-platform/platform-app/src/main/resources/application.yml` 的 `paper-agent:` 下追加 `rsi.token-secret: "${PAPER_AGENT_RSI_TOKEN_SECRET:}"`、`rsi.max-active-experiments: "${PAPER_AGENT_RSI_MAX_ACTIVE_EXPERIMENTS:1}"`、`rsi.cancel-fallback-seconds: "${PAPER_AGENT_RSI_CANCEL_FALLBACK_SECONDS:30}"`、`rsi.cancel-fallback-scan-ms: "${PAPER_AGENT_RSI_CANCEL_FALLBACK_SCAN_MS:5000}"`；在 `application-test.yml` 追加 `paper-agent.rsi.token-secret: r04-test-secret`、`max-active-experiments: 1`；不覆盖 008 既有 `worker.*`/`run.*`/`corpus.*`/`security.*`/`signing.*`/`platform.storage.s3.*` 配置。（配置映射见 research D2/D4/D5；令牌 claims 见 data-model.md 的 RsiTokenClaims.exp）
- [ ] T004 [P] 在 `deploy/compose/.env.example` 追加 `PAPER_AGENT_RSI_TOKEN_SECRET=` 占位与注释（说明为空时 `/internal/v1/rsi/**` 与令牌签发关闭为 `503 RSI_TOKEN_AUTH_DISABLED`，真实随机值只写 gitignored `deploy/compose/.env`）；不写真实密钥、不改 `.env`。
- [ ] T005 [P] 在 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/config/SchemaContractTest.java` 追加 V004 断言：`rsi_experiments` 含 `policy_id`/`idempotency_key`/`request_digest` 且 `uk_rsi_experiments_creator_idem` 为 UNIQUE（`NON_UNIQUE=false`）；`rsi_rounds` 含 `bundle_digest`/`memory_version`/`reflection_version`/`selector_reason_code`；业务表仍 12、FK 仍 0；既有 V001/V003/`rsiExperimentHasNoDerivedColumns` 断言原样保留。

**Checkpoint**: `V004` 与配置属性就绪，Foundational 可开始。

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 后端共享基座（行映射/仓储/纯逻辑类/令牌与拦截器/DTO/测试夹具）；**所有用户故事开始前必须完成**

- [ ] T006 修改 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/domain/RunRecord.java`（追加 `candidateVersion`/`rsiExperimentId`/`rsiRoundNo`/`runPurpose` 组件，同步 `BenchmarkRunService.create` 与 `rerun` 两处 `new RunRecord(...)` 调用）与 `repository/BenchmarkRunRepository.java`：`COLUMNS`/`map` 读取四列；`insert` 保持 REGRESSION 写死不变；新增 `insertRsi`（写全 RSI 四列 + 其余列）、`listByExperiment(experimentId, runPurpose, rsiRoundNo, cursorCreatedAt, cursorId, limit)`（选 `frozen_manifest_json` 供解析 bundleDigest）、`countUsedCaseExecutions(experimentId)`、`countUnsettledByExperimentId(experimentId)`、`cancelQueuedByExperiment(experimentId, now)`、`markRunningChildrenCancelling(experimentId, now)`；`listPage` 增可选 `runPurpose` 条件；`findClaimCandidateIds`/`findExhaustedCandidateIds`/`markClaimed` 增 `purposes` 参数并追加 `run_purpose IN (?,...)`（保留旧重载默认 `["REGRESSION"]`）；所有 UPDATE 不得出现 `frozen_manifest_json`。（字段约束见 data-model.md 的 BenchmarkRun.candidateVersion、BenchmarkRun.rsiExperimentId、BenchmarkRun.rsiRoundNo、BenchmarkRun.runPurpose、BenchmarkRun.agentReleaseId、BenchmarkRun.agentKey、BenchmarkRun.suiteId、BenchmarkRun.modelDeploymentId、BenchmarkRun.corpusRev、BenchmarkRun.runtimeProfileDigest、BenchmarkRun.evaluatorVersion、BenchmarkRun.frozenManifestJson、BenchmarkRun.status、BenchmarkRun.createdBy、BenchmarkRun.rerunOfRunId、BenchmarkRun.idempotencyKey、BenchmarkRun.requestDigest、BenchmarkRun.epoch、BenchmarkRun.attempt、BenchmarkRun.leaseOwner、BenchmarkRun.leaseExpiresAt、BenchmarkRun.createdAt、BenchmarkRun.startedAt、BenchmarkRun.finishedAt、BenchmarkRun.updatedAt、BenchmarkRun.deletedAt；ClaimRequest.claimPurposes）
- [ ] T007 [P] 创建 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiExperimentStateMachine.java`（9 态枚举、合法迁移表、`isAllowed(from,to)`、`isTerminal(s)`、`isActive(s)`、`isValidStatus(s)`）与 `src/test/java/org/paperagent/platform/service/RsiExperimentStateMachineTest.java`（覆盖 data-model §7.1 全部允许/拒绝边、终态外迁、`QUEUED→COMPLETED` 跳态）。（字段约束见 data-model.md 的 RsiExperiment.executionStatus）
- [ ] T008 [P] 创建 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiRequestSupport.java`（纯类：`normalizeTargetScope` 校验/去重/正则/不含 `..`/紧凑 JSON ≤512；`normalizeBudget` 默认值与范围；`validateGuardCaseIds`；`requestDigest` 规范化字段 SHA-256；`validatePolicyId`）与 `src/test/java/org/paperagent/platform/service/RsiRequestSupportTest.java`。（字段约束见 data-model.md 的 CreateRsiExperimentRequest.targetScope、CreateRsiExperimentRequest.budget、CreateRsiExperimentRequest.policyId、CreateRsiExperimentRequest.reflectionEnabled、CreateRsiExperimentRequest.regressionTolerance、CreateRsiExperimentRequest.guardCaseIds、CreateRsiExperimentRequest.idempotencyKey、RsiTargetScope.prompt、RsiTargetScope.skills、RsiBudget.maxRounds、RsiBudget.caseExecutionLimit、RsiBudget.evaluationRuns、RsiBudget.elapsedWallMs）
- [ ] T009 [P] 创建 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiFrozenManifestBuilder.java`（纯类：输出 `contracts/rsi-frozen-manifest.schema.json` 的 18 个顶层键；`agent` 基线/候选二选一；`model`/`suite`/`runtimeProfile` 与 008 同形；`rsi` 块；`comparisonScope`/`comparisonScopeKey` 复用 `ComparisonScopeSupport`；`authorizationScope`；`createdBy="rsi:"+experimentId`；`endpointPolicy` 复用 `FrozenManifestBuilder.redactEndpointPolicy`）与 `src/test/java/org/paperagent/platform/service/RsiFrozenManifestBuilderTest.java`（逐项对照 JSON Schema 18 键、`additionalProperties:false` 语义、基线/候选条件、`bundleDigest`/`evalImageDigest` 64hex、`runPurpose` 与 `suite.purpose`/`rsi.runPurpose` 一致、无敏感键、不修改 008 `FrozenManifestBuilder`）。（字段约束见 data-model.md 的 RsiFrozenManifestV2.schemaVersion、RsiFrozenManifestV2.runId、RsiFrozenManifestV2.runPurpose、RsiFrozenManifestV2.agent、RsiFrozenManifestV2.model、RsiFrozenManifestV2.suite、RsiFrozenManifestV2.runtimeProfile、RsiFrozenManifestV2.runtimeProfileDigest、RsiFrozenManifestV2.evaluatorVersion、RsiFrozenManifestV2.evaluatorVersionId、RsiFrozenManifestV2.comparisonScope、RsiFrozenManifestV2.comparisonScopeKey、RsiFrozenManifestV2.scoringPolicy、RsiFrozenManifestV2.llmJudgeEnabled、RsiFrozenManifestV2.rsi、RsiFrozenManifestV2.authorizationScope、RsiFrozenManifestV2.createdBy、RsiFrozenManifestV2.createdAt、RsiFrozenAgent.agentKey、RsiFrozenAgent.baseReleaseId、RsiFrozenAgent.agentReleaseId、RsiFrozenAgent.candidateVersion、RsiFrozenAgent.version、RsiFrozenAgent.bundleDigest、RsiFrozenAgent.evalImageDigest、RsiFrozenAgent.contractVersion、RsiFrozenAgent.manifestSha256、RsiBlock.experimentId、RsiBlock.roundNo、RsiBlock.runPurpose、RsiBlock.policyId）
- [ ] T010 [P] 创建 `security/RsiPrincipal.java`、`service/RsiTokenService.java`、`security/RsiTokenAuthorizationInterceptor.java`、`security/RsiCredentialGuardInterceptor.java`、`service/RsiAccessAudit.java` 与 `src/test/java/org/paperagent/platform/service/RsiTokenServiceTest.java`（HMAC-SHA256 签发/校验、base64url 无填充、常量时间比较、过期/篡改/缺字段/角色非法/密钥空）；修改 `config/WebConfig.java` 注册 `rsiTokenInterceptor` 到 `/internal/v1/rsi/**`、`rsiCredentialGuard` 到 `/api/v1/admin/**` 且位于 `adminInterceptor` 之前；不改 `AdminAuthorizationInterceptor`/`WorkerAuthorizationInterceptor`。（字段约束见 data-model.md 的 RsiTokenClaims.experimentId、RsiTokenClaims.role、RsiTokenClaims.exp、RsiTokenClaims.jti）
- [ ] T011 [P] 创建 `repository/RsiExperimentRepository.java`（insert、findById、lockById、findByIdempotencyKey、listPage（`created_at DESC, id DESC` keyset）、lockActiveIds、countActive、updateStatus 条件更新、updateSummary、listQueued（`created_at ASC, id ASC`）、findCancellingIds）与 `repository/RsiRoundRepository.java`（findByExperimentId（`round_no ASC`）、findByExperimentAndRoundForUpdate、findByExperimentAndCandidateVersion、insert、update）。（字段约束见 data-model.md 的 RsiExperiment.id、RsiExperiment.agentKey、RsiExperiment.baseReleaseId、RsiExperiment.selectedRoundNo、RsiExperiment.targetScope、RsiExperiment.targetModelDeploymentId、RsiExperiment.runtimeProfileDigest、RsiExperiment.evaluatorVersion、RsiExperiment.optimizerResource、RsiExperiment.trainSuiteId、RsiExperiment.valSuiteId、RsiExperiment.testSuiteId、RsiExperiment.budgetJson、RsiExperiment.executionStatus、RsiExperiment.adoptionStatus、RsiExperiment.summary、RsiExperiment.createdBy、RsiExperiment.policyId、RsiExperiment.idempotencyKey、RsiExperiment.requestDigest、RsiExperiment.createdAt、RsiExperiment.updatedAt、RsiExperiment.deletedAt；RsiRound.experimentId、RsiRound.roundNo、RsiRound.status、RsiRound.parentVersion、RsiRound.candidateVersion、RsiRound.candidateDiff、RsiRound.selectorReason、RsiRound.summary、RsiRound.bundleDigest、RsiRound.memoryVersion、RsiRound.reflectionVersion、RsiRound.selectorReasonCode、RsiRound.createdAt、RsiRound.updatedAt、RsiRound.deletedAt）
- [ ] T012 [P] 创建 `domain/` 请求/响应 records：`CreateRsiExperimentRequest`、`RsiTargetScope`、`RsiBudget`、`RsiExperimentView`、`RsiRoundView`、`RsiRunSummary`、`RsiRunDetail`、`RsiCaseResult`、`RsiComparisonView`、`RsiComparisonCase`、`RsiRunnerExperimentView`、`RsiOptimizerExperimentView`、`RsiStatusRequest`、`RsiRoundUpsertRequest`、`RsiInternalRunRequest`（含 `runPurpose` 字段但永不读取）、`RsiTokenRequest`、`RsiTokenResponse`；在 `domain/RunSummary.java` 的 `ClaimRequest` 追加 `List<String> claimPurposes`。（字段约束见 data-model.md §9.1–§9.13 各实体字段）
- [ ] T013 [P] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiApiTestSupport.java`：复用 008 测试风格（`@SpringBootTest` + MockMvc + `X-Paper-Agent-User: admin`/`X-Paper-Agent-Role: ADMIN`），提供发布登记/模型登记/已审核用例/`RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 已发布评测集/管理员建实验/内部签发令牌/调用内部接口的夹具方法；不修改 008 既有测试文件。

**Checkpoint**: Foundation ready — US1–US6 可按并行分组开工（见 Dependencies）。

---

## Phase 3: User Story 1 - 管理员创建/查询 RSI 实验：三集准入、`caseKey` 互斥、预算硬预留与幂等 (Priority: P1) 🎯 MVP

**Goal**: `POST/GET /api/v1/admin/rsi-experiments` 按 UC-01 完整工作：三集用途严格匹配、`caseKey` 跨集/同集互斥、模型与参数冻结、`targetScope`/预算/`2×testCount` 硬预留、幂等 `202/200/409`、列表/详情（`rounds`/`selectedCandidate`/`status` 派生）。

**Independent Test**: 仅凭 Foundational + 本阶段即可用 MockMvc 调 `POST/GET /api/v1/admin/rsi-experiments` 验证 UC-01 全部 202/200/409/422 分支与 0 脏行，不依赖 Worker 与前端。

### Tests for US1

- [ ] T014 [P] [US1] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiExperimentCreateApiTest.java`（使用 `RsiApiTestSupport`）：按 UC-01 写测试先失败——① 合法组合（train 6/val 4/test 4、`maxRounds=2`、`caseExecutionLimit=32`、`prompt=true,skills=["citation-check"]`）返回 `202` 且 `executionStatus=QUEUED`、`adoptionStatus=NONE`、`status=QUEUED`、`policyId=policy.paper-wikiskill`、`budget.hardReserveTestCases=8`、`budget.minRequiredCaseExecutions=32`、`selectedCandidate=null`、`rounds=[]`、`summary.frozen` 含模型 `parameters`/`modelFingerprint`/`runtimeProfile`/`caseCounts`，DB 恰 1 行；② 跨集同 `caseKey` 不同版本（`C-101@v1` 训练 / `C-101@v2` 验证）与同集重复 `caseKey` → `422 RSI_SUITE_OVERLAP` 且响应含 `overlappingCaseKeys`/`C-101`/集合说明；③ 三 `suiteId` 相同 → `422 RSI_SUITE_OVERLAP`；④ `valSuiteId` 用 `REGRESSION`/裸 `TRAIN` 用途 → `422 AGENT_SUITE_INCOMPATIBLE`；⑤ `caseExecutionLimit=31` → `422 RSI_BUDGET_INSUFFICIENT` 且带 `requiredCaseExecutions=32`/`providedCaseExecutions=31`/`hardReserveCases=8`，显式 `evaluationRuns=4` 同样拒绝；⑥ 停用/非 `LOCAL_ENDPOINT` 模型 → `422 MODEL_DEPLOYMENT_UNAVAILABLE`；⑦ `targetScope={prompt:false,skills:[]}`、重复 skills、非法 skill 名（`..`/超长/非 ASCII 首字符）→ `422 INVALID_TARGET_SCOPE`；⑧ 显式 `generationParameters` 与模型 `parameters` 不一致 → `422 INVALID_BENCHMARK_RUN`；⑨ `guardCaseIds` 含非验证集用例 → `422 AGENT_SUITE_INCOMPATIBLE`；`regressionTolerance > valCount` → `422 INVALID_RSI_EXPERIMENT`；⑩ 同幂等键重复提交相同内容 → 第二次 `200` 同 `id` 不新增行，改 `maxRounds` 再提交 → `409 IDEMPOTENCY_CONFLICT`；体/头幂等键不一致 → `422 IDEMPOTENCY_KEY_MISMATCH`；不传幂等键两次 → 两个不同 `id`；⑪ 非法请求后 `SELECT COUNT(*) FROM rsi_experiments` 无新增行；⑫ 无管理员头 → `401`，非 ADMIN → `403`，带有效 `rsitok`（伪造管理员头）→ `403`。
- [ ] T015 [P] [US1] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiExperimentQueryApiTest.java`：`GET /rsi-experiments` 默认 50/上限 200、`limit=0/201` → `422 INVALID_LIMIT`、非法 `executionStatus`/`adoptionStatus`/`status` → `422 INVALID_RSI_FILTER`、非法 `cursor` → `422 INVALID_RSI_CURSOR`、按 `agentKey`/`executionStatus`/`status` 别名/`adoptionStatus` 过滤、`created_at DESC, id DESC` keyset 翻页不重不漏；`GET /rsi-experiments/{id}` 返回全部字段且 `targetScope`/`budget`/`summary` 为 JSON 对象、`status` 派生、不存在/软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`；预登记/回填 `rsi_rounds` 后 `rounds` 按 `round_no ASC`、`selectedCandidate` 生成/`null` 规则。

### Implementation for US1

- [ ] T016 [US1] 创建 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiExperimentService.java` 的 `create(...)`：按 research D11 校验顺序实现（幂等键规范化 → 字段/类型/范围 → `targetScope` → 基线发布与 Agent 启用 → 三集存在/发布/用途/两两不同/`compatibleAgents`/用例加载/能力/语料快照 → `caseKey` 互斥与 `suiteId` 重复（含同集重复，`extensions.overlappingCaseKeys`/`duplicateSuiteIds`）→ 模型 `requireUsableForCloudRun` 与 `generationParameters` 规范化比较 → `regressionTolerance`/`guardCaseIds` → 预算 `minCases`/`evaluationRuns` 下限 → 幂等预查 → 构造 `budget_json`（`RsiBudgetStored`）/`summary.frozen`（`RsiFrozenExperiment`）/`target_scope` 紧凑 JSON → 生成 `RSI-`+12hex → `RsiExperimentRepository.insert`（`QUEUED`/`NONE`/`selected_round_no NULL`/`optimizer_resource NULL`）→ `DuplicateKeyException` 回滚后重查（同摘要 200/异摘要 409/仍冲突 409 `RESOURCE_CONFLICT`）→ 返回 `CreateOutcome(created, view)`）；失败全部 `ApiException` 且不落行。（字段约束见 data-model.md 的 CreateRsiExperimentRequest.baseReleaseId、CreateRsiExperimentRequest.targetModelDeploymentId、CreateRsiExperimentRequest.generationParameters、CreateRsiExperimentRequest.runtimeProfile、CreateRsiExperimentRequest.evaluatorVersionId、CreateRsiExperimentRequest.trainSuiteId、CreateRsiExperimentRequest.valSuiteId、CreateRsiExperimentRequest.testSuiteId、CreateRsiExperimentRequest.targetScope、CreateRsiExperimentRequest.budget、CreateRsiExperimentRequest.policyId、CreateRsiExperimentRequest.reflectionEnabled、CreateRsiExperimentRequest.regressionTolerance、CreateRsiExperimentRequest.guardCaseIds、CreateRsiExperimentRequest.idempotencyKey、RsiTargetScope.prompt、RsiTargetScope.skills、RsiBudget.maxRounds、RsiBudget.caseExecutionLimit、RsiBudget.evaluationRuns、RsiBudget.elapsedWallMs、RsiBudgetStored.maxRounds、RsiBudgetStored.caseExecutionLimit、RsiBudgetStored.evaluationRuns、RsiBudgetStored.elapsedWallMs、RsiBudgetStored.trainCount、RsiBudgetStored.valCount、RsiBudgetStored.testCount、RsiBudgetStored.hardReserveTestCases、RsiBudgetStored.minRequiredCaseExecutions、RsiFrozenExperiment.baseReleaseId、RsiFrozenExperiment.bundleDigest、RsiFrozenExperiment.evalImageDigest、RsiFrozenExperiment.parameters、RsiFrozenExperiment.modelFingerprint、RsiFrozenExperiment.modelId、RsiFrozenExperiment.displayName、RsiFrozenExperiment.provider、RsiFrozenExperiment.modelMode、RsiFrozenExperiment.revisionLabel、RsiFrozenExperiment.revisionStatus、RsiFrozenExperiment.endpointPolicy、RsiFrozenExperiment.runtimeProfile、RsiFrozenExperiment.runtimeProfileDigest、RsiFrozenExperiment.evaluatorVersion、RsiFrozenExperiment.policyId、RsiFrozenExperiment.reflectionEnabled、RsiFrozenExperiment.regressionTolerance、RsiFrozenExperiment.guardCaseIds、RsiFrozenExperiment.caseCounts、RsiExperiment.id、RsiExperiment.agentKey、RsiExperiment.baseReleaseId、RsiExperiment.selectedRoundNo、RsiExperiment.targetScope、RsiExperiment.targetModelDeploymentId、RsiExperiment.runtimeProfileDigest、RsiExperiment.evaluatorVersion、RsiExperiment.optimizerResource、RsiExperiment.trainSuiteId、RsiExperiment.valSuiteId、RsiExperiment.testSuiteId、RsiExperiment.budgetJson、RsiExperiment.executionStatus、RsiExperiment.adoptionStatus、RsiExperiment.summary、RsiExperiment.createdBy、RsiExperiment.policyId、RsiExperiment.idempotencyKey、RsiExperiment.requestDigest、RsiExperiment.createdAt、RsiExperiment.updatedAt）
- [ ] T017 [US1] 在 `RsiExperimentService` 实现 `list(...)`/`get(...)` 与详情组装（keyset 游标编解码、当页 `rounds` 批量加载、`selectedCandidate`、`status` 派生、`targetScope`/`budget`/`summary` 解析、JSON 双编码兜底、损坏 `500 INVALID_STORED_EXPERIMENT`）；创建 `web/RsiExperimentController.java`（`@RestController @RequestMapping("/api/v1/admin/rsi-experiments")`）：`POST`（`CreateRsiExperimentRequest` + `@RequestHeader("Idempotency-Key")` + `ActorResolver.userId`，`202/200`）、`GET`（`agentKey/executionStatus/status/adoptionStatus/limit/cursor`）、`GET /{id}`。（字段约束见 data-model.md 的 RsiExperimentView.id、RsiExperimentView.agentKey、RsiExperimentView.baseReleaseId、RsiExperimentView.targetModelDeploymentId、RsiExperimentView.runtimeProfileDigest、RsiExperimentView.evaluatorVersion、RsiExperimentView.targetScope、RsiExperimentView.policyId、RsiExperimentView.optimizerResource、RsiExperimentView.budget、RsiExperimentView.trainSuiteId、RsiExperimentView.valSuiteId、RsiExperimentView.testSuiteId、RsiExperimentView.selectedRoundNo、RsiExperimentView.summary、RsiExperimentView.executionStatus、RsiExperimentView.adoptionStatus、RsiExperimentView.status、RsiExperimentView.rounds、RsiExperimentView.selectedCandidate、RsiExperimentView.createdAt、RsiExperimentView.updatedAt、RsiExperimentView.createdBy、RsiRoundView.roundNo、RsiRoundView.status、RsiRoundView.parentVersion、RsiRoundView.candidateVersion、RsiRoundView.bundleDigest、RsiRoundView.candidateDiff、RsiRoundView.selectorReason、RsiRoundView.summary、RsiRoundView.memoryVersion、RsiRoundView.reflectionVersion、RsiRoundView.selectorReasonCode、RsiRoundView.createdAt、RsiRoundView.updatedAt）
- [ ] T018 [US1] 运行 `mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -DpaperAgent.it.mysql=false -Dtest=RsiExperimentCreateApiTest,RsiExperimentQueryApiTest,RsiRequestSupportTest` 并修正失败；确认 008 `BenchmarkRunApiTest`/`SchemaContractTest` 仍通过。

**Checkpoint**: US1 完成并可独立验证（UC-01）。

---

## Phase 4: User Story 2 - 内部受理 RSI 运行：用途推导、主体归属、`schemaVersion: 2` 清单与公开零回归 (Priority: P1)

**Goal**: `POST /internal/v1/rsi/runs` 写全 `benchmark_runs` RSI 四列、服务端推导 `runPurpose`（忽略客户端伪造）、校验基线/候选主体与轮次、冻结 v2 清单并预插 `NOT_RUN`；公开 `POST /benchmark-runs` 与 `rerun` 对 RSI 零放行，008 既有测试全绿。

**Independent Test**: 仅凭 Foundational + US1 + 本阶段即可用 MockMvc 验证 UC-02 ①–⑥（含真实 MySQL 之前的 H2 行为），不依赖 Worker。

### Tests for US2

- [ ] T019 [P] [US2] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiRunAdmissionApiTest.java`：按 UC-02 写测试先失败——实验 `QUEUED→RUNNING` 后持 `RSI_RUNNER` 令牌提交 `{experimentId, benchmarkSuiteId=train, rsiRoundNo=1, agentReleaseId=rel-base, idempotencyKey:"run-1", runPurpose:"RSI_TEST"}`：首次 `202`，DB 原始行 `run_purpose='RSI_TRAIN'`、`rsi_experiment_id`、`rsi_round_no=1`、`agent_release_id=rel-base`、`candidate_version IS NULL`、`created_by='rsi:<experimentId>'`、`frozen_manifest_json` 解析后 `schemaVersion=2`/`runPurpose='RSI_TRAIN'`/`rsi.experimentId`/`rsi.roundNo=1`/`rsi.policyId`、`benchmark_results` 预生成对应行数全 `NOT_RUN`；同键重复 `200` 同 `runId` 不新增行；新键 `run-1b` → 新 `runId`；`RSI_VAL rsiRoundNo=0` 基线验证 `202` 且 `run_purpose='RSI_VAL'`、`rsi_round_no=0`；候选分支（先 `POST /experiments/{id}/rounds` 登记 `roundNo=1, candidateVersion="cand-r1", bundleDigest=d1`）→ `agent_release_id IS NULL`、`candidate_version='cand-r1'`、`agent.bundleDigest=d1`、`agent.evalImageDigest=基线`；未登记候选 → `422 RSI_CANDIDATE_UNREGISTERED`；他发布 `agentReleaseId` → `422 RSI_SUBJECT_MISMATCH`；`agentReleaseId` 与 `candidateVersion` 同空/同非空 → `422 RSI_SUBJECT_MISMATCH`；`RSI_VAL rsiRoundNo=maxRounds+1` → `422 INVALID_RSI_ROUND`；非本实验 suite → `422 RSI_SUITE_MISMATCH`；`RSI_TEST` 在 `RUNNING` 提交 → `409 INVALID_RSI_TRANSITION`；`QUEUED` 提交 → `409 INVALID_RSI_TRANSITION`；基线 `bundleDigest` 与发布不一致 / 候选摘要与登记不一致/非 64hex → `422 BUNDLE_DIGEST_MISMATCH`；同键改参数 → `409 IDEMPOTENCY_CONFLICT`；`RSI_OPTIMIZER` 调 `POST /runs` → `403`；`RSI_RUNNER` 令牌 `experimentId` 与 body 不一致 → `403`；`frozen_manifest_json` 在后续状态迁移/取消/轮次更新前后 SHA-256 不变；公开 `POST /api/v1/admin/benchmark-runs` 带 `valSuiteId` 或 `candidateVersion`/`rsiExperimentId` 仍 `422 AGENT_SUITE_INCOMPATIBLE`；管理员对 RSI 运行调公开 `rerun` → `422 AGENT_SUITE_INCOMPATIBLE`；`GET /api/v1/admin/benchmark-runs?runPurpose=REGRESSION` 不返回 RSI 运行、不传返回全部、非法值 `422 INVALID_RUN_FILTER`；`GET /api/v1/admin/benchmark-runs/{id}` 对 RSI 运行返回真实 `runPurpose` 与四列。

### Implementation for US2

- [ ] T020 [US2] 创建 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiRunService.java` 的 `createRun(RsiInternalRunRequest, RsiPrincipal)`：按 research D12 顺序实现（认证/归属 → 必填/格式 → 锁实验（404）→ 状态门槛（409）→ 用途映射（`RSI_SUITE_MISMATCH`）→ 状态×用途（409）→ 主体二选一/基线发布/候选登记/`bundleDigest` → 轮次区间 → `rerunOfRunId` → 幂等预查（`created_by="rsi:"+experimentId`、`request_digest`、`200/409`）→ 构造 v2 清单（`RsiFrozenManifestBuilder`，模型/发布/评测集缺失分别 `MODEL_DEPLOYMENT_UNAVAILABLE`/`AGENT_SUITE_INCOMPATIBLE`）→ `insertRsi` + `insertNotRunRows` → `DuplicateKeyException` 重查 → `CreateOutcome(created, detail)`）；`runPurpose` 字段不读取。（字段约束见 data-model.md 的 RsiInternalRunRequest.experimentId、RsiInternalRunRequest.benchmarkSuiteId、RsiInternalRunRequest.rsiRoundNo、RsiInternalRunRequest.agentReleaseId、RsiInternalRunRequest.candidateVersion、RsiInternalRunRequest.bundleDigest、RsiInternalRunRequest.idempotencyKey、RsiInternalRunRequest.rerunOfRunId、RsiInternalRunRequest.runPurpose、RsiFrozenManifestV2.schemaVersion、RsiFrozenManifestV2.runPurpose、RsiFrozenAgent.agentReleaseId、RsiFrozenAgent.candidateVersion、RsiFrozenAgent.version、RsiFrozenAgent.bundleDigest、RsiFrozenAgent.evalImageDigest、RsiBlock.experimentId、RsiBlock.roundNo、RsiBlock.runPurpose、RsiBlock.policyId、BenchmarkRun.agentReleaseId、BenchmarkRun.candidateVersion、BenchmarkRun.rsiExperimentId、BenchmarkRun.rsiRoundNo、BenchmarkRun.runPurpose、BenchmarkRun.suiteId、BenchmarkRun.modelDeploymentId、BenchmarkRun.corpusRev、BenchmarkRun.runtimeProfileDigest、BenchmarkRun.evaluatorVersion、BenchmarkRun.frozenManifestJson、BenchmarkRun.status、BenchmarkRun.createdBy、BenchmarkRun.rerunOfRunId、BenchmarkRun.idempotencyKey、BenchmarkRun.requestDigest、BenchmarkRun.epoch、BenchmarkRun.attempt、BenchmarkRun.createdAt、BenchmarkRun.updatedAt）
- [ ] T021 [US2] 创建 `web/InternalRsiController.java`（`@RestController @RequestMapping("/internal/v1/rsi")`）的 `POST /runs`（从 request attribute 取 `RsiPrincipal`，校验 `RSI_RUNNER` 与 `experimentId == token.experimentId`；`202/200`）；在 `RsiRunService` 实现 `RsiRunDetail` 组装（从 `RunRecord` + 清单解析 `bundleDigest`/`comparisonScopeKey` + `BenchmarkRunMetrics.compute` + `caseResults` 按清单顺序，`caseKey` 取清单快照、`evidence` 为元数据数组）。（字段约束见 data-model.md 的 RsiRunDetail.runId、RsiRunDetail.id、RsiRunDetail.status、RsiRunDetail.runPurpose、RsiRunDetail.rsiRoundNo、RsiRunDetail.rsiExperimentId、RsiRunDetail.benchmarkSuiteId、RsiRunDetail.suiteId、RsiRunDetail.agentReleaseId、RsiRunDetail.candidateVersion、RsiRunDetail.bundleDigest、RsiRunDetail.modelDeploymentId、RsiRunDetail.corpusRev、RsiRunDetail.runtimeProfileDigest、RsiRunDetail.evaluatorVersion、RsiRunDetail.comparisonScopeKey、RsiRunDetail.totalCount、RsiRunDetail.executedCount、RsiRunDetail.decidableCount、RsiRunDetail.passRate、RsiRunDetail.coverageRate、RsiRunDetail.outcomeCounts、RsiRunDetail.caseResults、RsiCaseResult.resultId、RsiCaseResult.benchmarkCaseId、RsiCaseResult.caseKey、RsiCaseResult.verdict、RsiCaseResult.autoVerdict、RsiCaseResult.score、RsiCaseResult.durationMs、RsiCaseResult.reason、RsiCaseResult.evidence）
- [ ] T022 [US2] 修改 `service/BenchmarkRunService.java`：`baseView` 改用 `row.runPurpose()` 并输出 `candidateVersion`/`rsiExperimentId`/`rsiRoundNo`/`runPurpose`；`list(...)` 增 `String runPurpose` 参数（校验 `{REGRESSION,RSI_TRAIN,RSI_VAL,RSI_TEST}`，非法 `422 INVALID_RUN_FILTER`，SQL `AND run_purpose = ?`）；`rerun(...)` 在加载 `source` 后拒绝 `!"REGRESSION".equals(source.runPurpose())` → `422 AGENT_SUITE_INCOMPATIBLE`；修改 `web/BenchmarkRunController.java` 的 `list` 增 `@RequestParam(required=false) String runPurpose`；在 `RsiExperimentController` 增 `GET /{id}/runs`（admin，`runPurpose`/`rsiRoundNo`/`limit`/`cursor`，`RsiRunSummary` 列表 + keyset 游标）与 `RsiRunService.listRunsForExperiment(...)` 组装（`bundleDigest` 从清单解析、计数/比率实时聚合）。（字段约束见 data-model.md 的 BenchmarkRun.runPurpose、BenchmarkRun.candidateVersion、BenchmarkRun.rsiExperimentId、BenchmarkRun.rsiRoundNo、RsiRunSummary.runId、RsiRunSummary.id、RsiRunSummary.status、RsiRunSummary.runPurpose、RsiRunSummary.rsiRoundNo、RsiRunSummary.agentReleaseId、RsiRunSummary.candidateVersion、RsiRunSummary.bundleDigest、RsiRunSummary.outcomeCounts、RsiRunSummary.passRate、RsiRunSummary.coverageRate、RsiRunSummary.createdAt）
- [ ] T023 [US2] 运行 `mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -DpaperAgent.it.mysql=false -Dtest=RsiRunAdmissionApiTest,RsiExperimentCreateApiTest,BenchmarkRunApiTest,FrozenManifestBuilderTest` 并修正失败；确认 008 公开创建/复跑/清单 schema 测试全绿。

**Checkpoint**: US2 完成并可独立验证（UC-02 ①②③④⑤⑥）。

---

## Phase 5: User Story 3 - `rsitok` 签发、权限矩阵与优化器证据隔离 (Priority: P1)

**Goal**: 管理端签发令牌；`/internal/v1/rsi/**` 只认有效 `rsitok`；`RSI_OPTIMIZER` 仅可读本实验 `RSI_TRAIN` 运行详情与证据；越权（本实验 `RSI_VAL`/`RSI_TEST`、他实验、`/comparison`、内部写、`/api/v1/admin/**` 含伪造头）全部 `403 FORBIDDEN` 且先于证据读取；密钥未配置全量 `503`。

**Independent Test**: 仅凭 Foundational + US1 + US2 + 本阶段即可用 MockMvc 验证 UC-04 全矩阵与审计日志，不依赖 Worker。

### Tests for US3

- [ ] T024 [P] [US3] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiAuthorizationApiTest.java`：按 UC-04 写测试先失败——建 `E1`/`E2` 各含已执行（用 SQL/Worker API 模拟回写）的 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 运行与证据（内联或 mock S3）；签发 `T_opt1`/`T_opt2`/`T_run1`/`T_run2` 与 Worker Token；断言：`T_opt1` 读 `E1` `RSI_TRAIN` 运行详情与证据 `200` 且含证据内容；`T_opt1` 读 `E1` `RSI_VAL`/`RSI_TEST` 运行详情/证据、`E2` `RSI_TRAIN` 运行/证据、`E1` `/comparison` 全部 `403 FORBIDDEN`（`code='FORBIDDEN'`，响应不含回答片段/`expectation`）；`T_opt1` `GET /experiments/{E1}` `200` 且 JSON 不含 `trainSuiteId`/`valSuiteId`/`testSuiteId`/`caseIds`/`prompt`/`expectation`/`rubric`；`T_opt1` 调 `/api/v1/admin/benchmark-runs`、`/api/v1/admin/rsi-experiments`、证据接口（同时伪造 `X-Paper-Agent-User: admin` + `X-Paper-Agent-Role: ADMIN`）全部 `403 FORBIDDEN`；`T_opt1` 调 `POST /runs`、`POST /experiments/{E1}/status`、`POST /experiments/{E1}/rounds` → `403`；`T_opt2` 读 `E1` `RSI_TRAIN` 证据 → `403`；`T_run1` 读 `E1` 任意用途运行/证据 `200`、读 `E2` 运行/证据 `403`、调管理员接口 `403`；`/queue`：`T_run1`/`T_run2` `200`（只含 `QUEUED` id+createdAt），`T_opt1` `403`；无凭证/只带 Worker Token/只带 `X-Paper-Agent-*` 管理员头访问 `/internal/v1/rsi/**` → `401 UNAUTHENTICATED`；过期/篡改令牌 → `401`；管理员正常读 `E1` `RSI_VAL` 证据 `200`；`T_run1` `GET /experiments/{E1}` `200` 且 `usage.usedCaseExecutions` 等于 SQL 实时统计、`runningSince` 非空、`suites.*.benchmarkCaseIds` 与 `benchmark_suites.case_ids` 一致、`targetModel.parameters`/`modelFingerprint` 取冻结快照；`GET /experiments/{E1}/runs` 过滤 `runPurpose`/`rsiRoundNo` 且不含 `expectation`/`rubric`；`/comparison` 返回 `cases` 仅 `benchmarkCaseId/caseKey/verdict`、`modelParametersHash` 正确、不含 `reason`/`expectation`/`rubric`/`evidence`；审计日志存在对应 403 记录且无越权 200（用 `OutputCaptureExtension` 或内存 appender 断言，不含令牌/证据正文）。
- [ ] T025 [P] [US3] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiTokenDisabledApiTest.java`（`@SpringBootTest(properties = "paper-agent.rsi.token-secret=")`）：`/internal/v1/rsi/**` 全部端点（`/queue`、`GET /experiments/{id}`、`POST /runs` 等）返回 `503 RSI_TOKEN_AUTH_DISABLED`（优先于 401）；管理员 `POST /api/v1/admin/rsi-experiments/{id}/tokens` 返回 `503 RSI_TOKEN_AUTH_DISABLED`；管理员其它接口与 `/internal/v1/executor/**` 不受影响。

### Implementation for US3

- [ ] T026 [US3] 在 `RsiExperimentService` 实现 `issueToken(id, RsiTokenRequest, actor)`（先查密钥空 → `503 RSI_TOKEN_AUTH_DISABLED`；校验 `role`/`ttlSeconds` → `422 INVALID_RSI_EXPERIMENT`；实验不存在/软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`；`RsiTokenService.issue` 生成令牌与 `expiresAt`；审计只记 `jti`/`experimentId`/`role`，不记令牌）；在 `web/RsiExperimentController.java` 增 `POST /{id}/tokens`（走原管理员拦截器）。（字段约束见 data-model.md 的 RsiTokenRequest.role、RsiTokenRequest.ttlSeconds、RsiTokenResponse.token、RsiTokenResponse.role、RsiTokenResponse.experimentId、RsiTokenResponse.expiresAt、RsiTokenClaims.experimentId、RsiTokenClaims.role、RsiTokenClaims.exp、RsiTokenClaims.jti）
- [ ] T027 [US3] 在 `web/InternalRsiController.java` 增内部读接口并在 `RsiRunService`/`RsiExperimentService` 实现：`GET /experiments/{id}`（`RsiRunnerExperimentView` / `RsiOptimizerExperimentView` 角色裁剪，先惰性收敛，`id != token.experimentId` → `403`，不存在 → `404`）、`GET /queue`、`GET /experiments/{id}/runs`、`GET /runs/{runId}`（先查运行不存在 `404 BENCHMARK_RUN_NOT_FOUND`，再按角色/归属/用途 `403`，返回 `RsiRunDetail`）、`GET /runs/{runId}/comparison`（仅本实验 Runner，返回 `RsiComparisonView`）、`GET /runs/{runId}/results/{resultId}/evidence/{evidenceId}`（先执行与 `GET /runs/{runId}` 相同的角色/归属/用途校验，通过后复用 `BenchmarkRunService.evidence(...)`）；所有内部端点按 research D18 记录审计日志（`experimentId/role/jti/runId/outcome`，不含令牌/证据正文）；`RSI_OPTIMIZER` 调写接口/`/queue`/`/comparison` → `403`。（字段约束见 data-model.md 的 RsiRunnerExperimentView.experimentId、RsiRunnerExperimentView.agentKey、RsiRunnerExperimentView.baseReleaseId、RsiRunnerExperimentView.baseVersion、RsiRunnerExperimentView.baseBundleDigest、RsiRunnerExperimentView.baseEvalImageDigest、RsiRunnerExperimentView.policyId、RsiRunnerExperimentView.targetScope、RsiRunnerExperimentView.trainSuiteId、RsiRunnerExperimentView.valSuiteId、RsiRunnerExperimentView.testSuiteId、RsiRunnerExperimentView.runtimeProfile、RsiRunnerExperimentView.runtimeProfileDigest、RsiRunnerExperimentView.evaluatorVersionId、RsiRunnerExperimentView.targetModel、RsiRunnerExperimentView.optimizerResource、RsiRunnerExperimentView.budget、RsiRunnerExperimentView.usage、RsiRunnerExperimentView.runningSince、RsiRunnerExperimentView.reflectionEnabled、RsiRunnerExperimentView.regressionTolerance、RsiRunnerExperimentView.guardCaseIds、RsiRunnerExperimentView.executionStatus、RsiRunnerExperimentView.adoptionStatus、RsiRunnerExperimentView.selectedRoundNo、RsiRunnerExperimentView.summary、RsiRunnerExperimentView.suites、RsiOptimizerExperimentView.experimentId、RsiOptimizerExperimentView.baseReleaseId、RsiOptimizerExperimentView.baseVersion、RsiOptimizerExperimentView.policyId、RsiOptimizerExperimentView.targetScope、RsiOptimizerExperimentView.budget、RsiOptimizerExperimentView.executionStatus、RsiOptimizerExperimentView.optimizerResource、RsiRunDetail.caseResults、RsiCaseResult.evidence、RsiComparisonView.runId、RsiComparisonView.status、RsiComparisonView.runPurpose、RsiComparisonView.corpusRev、RsiComparisonView.evaluatorVersion、RsiComparisonView.modelDeploymentId、RsiComparisonView.modelFingerprint、RsiComparisonView.modelParametersHash、RsiComparisonView.runtimeProfileDigest、RsiComparisonView.evalImageDigest、RsiComparisonView.bundleDigest、RsiComparisonView.candidateVersion、RsiComparisonView.agentReleaseId、RsiComparisonView.outcomeCounts、RsiComparisonView.decidableCount、RsiComparisonView.totalCount、RsiComparisonView.passRate、RsiComparisonView.coverageRate、RsiComparisonView.cases、RsiComparisonCase.benchmarkCaseId、RsiComparisonCase.caseKey、RsiComparisonCase.verdict）
- [ ] T028 [US3] 运行 `mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -DpaperAgent.it.mysql=false -Dtest=RsiAuthorizationApiTest,RsiTokenDisabledApiTest,RsiTokenServiceTest,RsiRunAdmissionApiTest,BenchmarkRunApiTest,BenchmarkRunWorkerDisabledApiTest` 并修正失败；确认 008 鉴权/内部执行器测试全绿。

**Checkpoint**: US3 完成并可独立验证（UC-04）。

---

## Phase 6: User Story 4 - 9 态状态机、单活跃槽位、取消级联与惰性收敛、轮次登记 (Priority: P1)

**Goal**: 内部状态接口与取消接口共用合法迁移表；单活跃槽位并发安全；取消级联子运行并保留证据；`CANCELLING→CANCELLED` 由 Runner 确认或兜底超时惰性收敛；轮次预登记 `201/200/409`；队列 FIFO 只对 Runner。

**Independent Test**: 仅凭 Foundational + US1–US3 + 本阶段即可用 MockMvc/H2 验证 UC-05 ①–⑦ 与轮次/队列；真实并发在 US7 MySQL IT 复验。

### Tests for US4

- [ ] T029 [P] [US4] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/RsiExperimentLifecycleApiTest.java`：按 UC-05 写测试先失败——`A` 处于 `RUNNING`（含 `QUEUED` 与 `RUNNING` 子运行）时 `B` `QUEUED→RUNNING` → `409 RSI_EXPERIMENT_SLOT_BUSY` 且 `B` 仍 `QUEUED`；`B: QUEUED→COMPLETED` 跳态、`A: RUNNING→CANCELLED` 跳过 `CANCELLING`、终态外迁 → `409 INVALID_RSI_TRANSITION` 且状态不变；并发创建 `C`/`D` 均 `202` 且 `QUEUED`；管理员取消 `B`（`QUEUED`）→ `200` `CANCELLED`，`B` 名下 `QUEUED` 子运行 `CANCELLED`、`NOT_RUN` 结果保留、`frozen_manifest_json` 哈希不变；管理员取消 `A`（`RUNNING`）→ `200` `CANCELLING`，子运行 `QUEUED→CANCELLED`、`RUNNING→CANCELLING`，已回写 `PASSED`/`FAILED` 结果保留；Runner 调 `POST /experiments/{A}/status {targetStatus:"CANCELLED"}` 在子运行未收尾时 `409`，子运行全部 `CANCELLED` 后确认 → `200 CANCELLED` 且 `summary.cancelledAt`/`runnerCancelConfirmedAt` 写入；另一实验走兜底：`cancelRequestedAt` 早于 `paper-agent.rsi.cancel-fallback-seconds`（测试用 `@SpringBootTest(properties="paper-agent.rsi.cancel-fallback-seconds=0")` 或直接更新 `summary` 时间）且子运行已收尾 → `GET /rsi-experiments/{id}` 返回 `CANCELLED`（惰性收敛）；重复取消终态 → `200` 原状态不改库；`A` `CANCELLED→RUNNING` → `409`；`adoptionStatus` 仍 `NONE`、`selected_round_no` 不变；取消 `reason` 写入 `summary.cancelReason` 且保留 `summary.frozen`；`REVIEW_REQUIRED` 子运行不被改为 `CANCELLED`；`optimizerResource` 仅入 `RUNNING` 写入且 >256 → `422`；`targetStatus` 非法 → `422 INVALID_RSI_STATUS`；轮次登记：`roundNo=0`/`>maxRounds` → `422 INVALID_RSI_ROUND`；新建 → `201` 默认 `status=RUNNING`；同 `candidateVersion` 再次提交更新 `candidateDiff`/`summary`（浅合并）/`selectorReason`/`bundleDigest`/`status=COMPLETED` → `200`；不同 `candidateVersion` → `409 ROUND_CANDIDATE_CONFLICT`；`bundleDigest` 非 64hex → `422 BUNDLE_DIGEST_MISMATCH`；软删除行同轮再登记 → `409`；`memoryVersion`/`reflectionVersion`/`selectorReasonCode` 保持 `null`；`GET /queue` 只返回 `QUEUED` 且 `created_at ASC, id ASC`；`POST /experiments/{id}/status` 返回 `{experimentId, executionStatus, updatedAt}`。

### Implementation for US4

- [ ] T030 [US4] 在 `RsiExperimentService` 实现 `transitionStatus(id, RsiStatusRequest, RsiPrincipal)`：校验 `targetStatus`（非法 `422 INVALID_RSI_STATUS`）；按 research D5 的锁顺序（`targetStatus==RUNNING` 先 `lockActiveIds` 再 `lockById`；其他只锁目标行）；用 `RsiExperimentStateMachine` 判合法迁移（非法/终态外迁 `409 INVALID_RSI_TRANSITION`）；入 `RUNNING` 检查 `activeCount < paper-agent.rsi.max-active-experiments`（默认 1，满员 `409 RSI_EXPERIMENT_SLOT_BUSY` 不改库），写 `optimizerResource`（仅非空 ≤256，否则 `422 INVALID_REQUEST_BODY`）、合并 `summary.runningSince`/`lastTransitionReason`；入 `CANCELLING` 级联子运行并合并 `summary.cancelRequestedAt`；入 `CANCELLED` 仅允许从 `CANCELLING` 且 `countUnsettledByExperimentId==0`（否则 `409 INVALID_RSI_TRANSITION`），写 `summary.cancelledAt`/`runnerCancelConfirmedAt`；条件更新 `WHERE id=? AND execution_status=? AND deleted_at IS NULL` 并校验影响行数 `==1`；返回 `{experimentId, executionStatus, updatedAt}`。（字段约束见 data-model.md 的 RsiExperiment.executionStatus、RsiExperiment.optimizerResource、RsiExperiment.summary、RsiExperiment.updatedAt、RsiExperimentSummary.runningSince、RsiExperimentSummary.runnerCancelConfirmedAt、RsiExperimentSummary.lastTransitionReason、RsiExperimentSummary.cancelRequestedAt、RsiExperimentSummary.cancelledAt、RsiStatusRequest.targetStatus、RsiStatusRequest.reason、RsiStatusRequest.optimizerResource）
- [ ] T031 [US4] 在 `RsiExperimentService` 实现 `cancel(id, reason)` 与 `sweepCancellingExperiments()`：`cancel` 锁实验行（不存在/软删除 `404 RSI_EXPERIMENT_NOT_FOUND`；`reason` trim ≤1000 否则 `422 INVALID_REQUEST_BODY`），按 data-model §7.2 分派（`QUEUED→CANCELLED` 级联；`RUNNING`/`INDEPENDENT_TESTING→CANCELLING` 级联；`CANCELLING` 先惰性收敛；终态幂等 `200` 不改库），合并 `summary.cancelReason`/`cancelRequestedAt`/`cancelledAt` 且保留 `frozen`；`sweepCancellingExperiments` 按 research D4（先 `BenchmarkRunService.sweepCancelFallbacks()`，逐实验短事务：锁行 → 未收尾子运行数 `==0` 且（`runnerCancelConfirmedAt != null` 或 `now >= cancelRequestedAt + paper-agent.rsi.cancel-fallback-seconds`）→ 条件更新 `CANCELLED` + `summary.cancelledAt`）；创建 `config/RsiCoordinationConfiguration.java`（`@Scheduled(fixedDelayString="${paper-agent.rsi.cancel-fallback-scan-ms:5000}")` 调用 `sweepCancellingExperiments`）；在管理员 `list`/`get`/`cancel` 与内部 `GET /experiments/{id}` 入口先调用惰性收敛。（字段约束见 data-model.md 的 RsiExperiment.executionStatus、RsiExperiment.summary、RsiExperiment.updatedAt、RsiExperimentSummary.cancelReason、RsiExperimentSummary.cancelRequestedAt、RsiExperimentSummary.cancelledAt、RsiExperimentSummary.runnerCancelConfirmedAt）
- [ ] T032 [US4] 在 `RsiExperimentService` 实现 `registerRound(id, RsiRoundUpsertRequest)` 与 `listQueue()`：按 research D17 校验/加锁/幂等更新/插入（`201/200/409/422`，`summary` 浅合并，`memory_version`/`reflection_version`/`selector_reason_code` 保持 `NULL`）；在 `web/InternalRsiController.java` 增 `POST /experiments/{id}/status`、`POST /experiments/{id}/rounds`、`GET /queue`；在 `web/RsiExperimentController.java` 增 `POST /{id}/cancel`（可选 `Map` body 取 `reason`）。（字段约束见 data-model.md 的 RsiRoundUpsertRequest.roundNo、RsiRoundUpsertRequest.candidateVersion、RsiRoundUpsertRequest.parentVersion、RsiRoundUpsertRequest.bundleDigest、RsiRoundUpsertRequest.candidateDiff、RsiRoundUpsertRequest.status、RsiRoundUpsertRequest.selectorReason、RsiRoundUpsertRequest.summary、RsiRound.experimentId、RsiRound.roundNo、RsiRound.status、RsiRound.parentVersion、RsiRound.candidateVersion、RsiRound.candidateDiff、RsiRound.selectorReason、RsiRound.summary、RsiRound.bundleDigest、RsiRound.memoryVersion、RsiRound.reflectionVersion、RsiRound.selectorReasonCode、RsiRound.createdAt、RsiRound.updatedAt、RsiRound.deletedAt）
- [ ] T033 [US4] 运行 `mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -DpaperAgent.it.mysql=false -Dtest=RsiExperimentLifecycleApiTest,RsiExperimentStateMachineTest,RsiAuthorizationApiTest,RsiRunAdmissionApiTest` 并修正失败。

**Checkpoint**: US4 完成并可独立验证（UC-05 与轮次/队列）。

---

## Phase 7: User Story 5 - Worker `claimPurposes` 队列隔离、RSI Worker 配置与 Compose relay 别名隔离 (Priority: P2)

**Goal**: `claim` 默认只领 `REGRESSION`，显式 `claimPurposes` 在候选扫描/耗尽扫描/`markClaimed` 三处一致过滤；常规 Worker 与 RSI Worker 互不误领、互不饿死；Compose `benchmark-worker-rsi` 只声明 `model-relay-rsi`；候选运行占位 `INFRA_ERROR`。

**Independent Test**: 平台侧 `ClaimPurposesApiTest`（MockMvc/H2）验证 claim 语义；Worker 侧 `WorkerConfigTest`/`WorkerApiClientTest`/`WorkerOrchestrationTest`；Compose 在 Polish 阶段真实运行验证（UC-03）。

### Tests for US5

- [ ] T034 [P] [US5] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/ClaimPurposesApiTest.java`：准备 `REGRESSION` 运行与 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 运行（含 `QUEUED` 与过期 `RUNNING`、达到 `maxAttempts` 的过期 `RUNNING`）；断言：省略 `claimPurposes` 只返回 `REGRESSION`（不触碰 RSI 运行的状态/租约/`epoch`/`attempt`，含耗尽收尾）；`claimPurposes=["RSI_TRAIN","RSI_VAL","RSI_TEST"]` 只返回 RSI 运行并按 `created_at ASC, id ASC` FIFO；重复元素去重；`[]`、`["BOGUS"]`、`["rsi_train"]`、`[null]`、`[""]` → `422 INVALID_RUN_PURPOSE` 且不领取/不改库；混合 `["REGRESSION","RSI_VAL"]` 按用途取并集；常规队列不被 RSI 积压占满（先插多条 RSI 再插 `REGRESSION`，默认 claim 仍能领到 `REGRESSION`）；既有 `BenchmarkRunApiTest` claim 行为不变。
- [ ] T035 [P] [US5] 创建 `services/benchmark-platform/benchmark-worker/src/test/java/org/paperagent/worker/WorkerConfigTest.java`（`WORKER_CLAIM_PURPOSES` 缺省/空值/逗号列表/空白/去重/非法值抛 `IllegalArgumentException`）并扩展 `WorkerApiClientTest.java`（claim 请求体含 `claimPurposes`，3 参重载默认 `["REGRESSION"]`；已有断言保持通过）。

### Implementation for US5

- [ ] T036 [US5] 在 `service/BenchmarkRunService.java` 的 `claim(...)` 实现 `claimPurposes` 校验（`null`→`["REGRESSION"]`；空→`422 INVALID_RUN_PURPOSE`；非法元素→`422 INVALID_RUN_PURPOSE`；去重保序）并传参给 `doClaimInTransaction` → `runs.findExhaustedCandidateIds(now,maxAttempts,100,purposes)`、`runs.findClaimCandidateIds(now,maxAttempts,maxRuns,purposes)`、`runs.markClaimed(...,purposes)`；耗尽收尾循环与 `stillClaimable` 判断均二次校验 `purposes.contains(row.runPurpose())`；`markClaimed` 影响行数非 1 时跳过。（字段约束见 data-model.md 的 ClaimRequest.claimPurposes、BenchmarkRun.runPurpose）
- [ ] T037 [US5] 修改 `services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/`：`WorkerConfig.java` 追加 `claimPurposes` 解析 `WORKER_CLAIM_PURPOSES`（默认 `["REGRESSION"]`，非法值抛错，`BenchmarkWorkerMain` 捕获后清晰报错退出 1）；`WorkerApiClient.java` 新增 4 参 `claim(..., List<String> claimPurposes)` 并保留 3 参重载；`PlatformGateway.java` 保留 3 参抽象方法并新增 4 参 `default` 重载（`Http` 覆写调用新客户端方法）；`WorkerScheduler.java` 的 `pollSafely` 传 `config.claimPurposes()`；`WorkerRunExecutor.java` 在清单校验后判 `manifest.path("agent").path("candidateVersion")` 非空文本 → 候选占位分支（不跑沙箱；按 `pendingCaseIds` 分批 ≤100 提交逐例 `INFRA_ERROR`、`reason` 以 `CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED` 开头、`evidence=[]`，遇 `StaleExecutionEpochException`/403/409 置 `leaseLost` 停止，遇取消停止，完成后 `safeComplete("FINISHED", null)`；空 pending 直接 `FINISHED`）；基线分支保持 008 原路径。（字段约束见 data-model.md 的 WorkerConfig.claimPurposes、ClaimRequest.claimPurposes、RsiFrozenAgent.candidateVersion、RsiFrozenAgent.bundleDigest）
- [ ] T038 [US5] 扩展 `services/benchmark-platform/benchmark-worker/src/test/java/org/paperagent/worker/WorkerOrchestrationTest.java`：断言 `WorkerScheduler` 调 `gateway.claim(..., config.claimPurposes())` 透传；候选 `candidateVersion` 非空清单 → 不调用 `sandboxExecutor`、提交的逐例 `verdict=INFRA_ERROR` 且 `reason` 以 `CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED` 开头、随后 `complete FINISHED`；基线 `candidateVersion=null` 清单仍走沙箱判分路径。
- [ ] T039 [US5] 修改 `deploy/compose/docker-compose.eval.yml`：新增 `benchmark-worker-rsi`（复用 `benchmark-worker` 构建/镜像；`WORKER_ID=${PAPER_AGENT_RSI_WORKER_ID:-worker-rsi-1}`、`WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST`、`WORKER_MAX_CONCURRENT_SANDBOXES=1`、`MODEL_RELAY_PORT=8317`、`MODEL_RELAY_ENDPOINT=http://model-relay-rsi:8317/v1`、`sandbox-net.aliases` 仅 `model-relay-rsi`、无 `ports`、挂 `docker.sock`/`corpora`/`worker-artifacts-rsi`、依赖 `platform-app`/`model-stub` healthy）；常规 `benchmark-worker` 显式 `WORKER_CLAIM_PURPOSES=REGRESSION`、`WORKER_ID` 默认 `worker-reg-1`（保留 `model-relay` 别名与端点）；`platform-app` 增 `PAPER_AGENT_RSI_TOKEN_SECRET: "${PAPER_AGENT_RSI_TOKEN_SECRET:-}"`；`volumes` 增 `worker-artifacts-rsi:`。修改 `deploy/compose/docker-compose.yml` 的 `platform-app.environment` 追加 `PAPER_AGENT_RSI_TOKEN_SECRET: "${PAPER_AGENT_RSI_TOKEN_SECRET:-}"`；`docker-compose.local.yml` 按需透传（不强制）。用 `docker compose ... config` 校验 YAML/变量插值，不启动/删除容器。

**Checkpoint**: US5 完成；Compose 真实队列验收在 Polish T050。

---

## Phase 8: User Story 6 - 维护台代理白名单、RSI 页签只读真实数据与「评测运行」防混 (Priority: P2)

**Goal**: Host 代理允许 `/rsi-experiments` 且拒绝穿越/内部路径；「反馈与 RSI」列表/详情来自真实后端、无假数据/假采用回退/本地假创建、3s 条件轮询并清理；「评测运行」固定 `runPurpose=REGRESSION`。

**Independent Test**: `cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs`；真实 DSH Web 入口在 Polish T051 验收（UC-06）。

### Tests for US6

- [ ] T040 [P] [US6] 扩展 `packages/dsh-benchmark/tests/plugin.test.mjs`：① 代理测试允许 `/rsi-experiments`（GET list/query、GET detail、POST cancel）并拒绝 `/internal/v1/rsi/**`、`..%2f`、`%2e%2e`、反斜杠（404 且上游 0 次）；② `createPlatformFetchMock` 增加 `rsiExperiments` Map 与 `/rsi-experiments` 列表/详情/取消路由、错误注入 hook；③ 改写既有 1013 行测试的 RSI 假流程断言（改为真实加载 2 条实验、无 `data-rsi-adopt`/`data-rsi-rollback`/`data-action="start-rsi"`、无 `RSI-108`/`RSI-109`、详情只读字段、`selectedCandidate:null` 提示）；④ 新增「加载失败显示后端 code/detail 且列表为空/不回退假数据」「非终态 3s 轮询与切页/卸载清理」「全终态不轮询」「`/benchmark-runs` 请求均带 `runPurpose=REGRESSION`」「反馈审核用例保持通过」；⑤ 989 行生产空态测试保持通过。先写测试使其失败。
- [ ] T041 [P] [US6] 修改 `packages/dsh-benchmark/index.js`：`PLATFORM_PROXY_PATHS` 追加 `'/rsi-experiments'`（不添加 `/internal`；沿用 `allowedProxyPath` 与 Host 管理员头注入）。

### Implementation for US6

- [ ] T042 [US6] 修改 `packages/dsh-benchmark/src/client/benchmark-data.js` 与 `src/client/benchmark-console.js`：按 [contracts/rsi-frontend.md](./contracts/rsi-frontend.md) §2–§4 实现 `adaptPlatformRsiExperiment`/`adaptPlatformRsiRound`/`isActiveRsiStatus`/`formatRsiStatus`/`formatRsiAdoptionStatus`/`formatRsiTargetScope`；`rsiList` 初始 `[]` 并删除 `INITIAL_RSI_EXPERIMENTS` import；新增 `rsiError`/`rsiDetail`/`rsiLoading`、`loadRsiExperiments`/`loadRsiDetail`、`activeTab==='rsi'` 加载与条件 3s 轮询/清理、`loadRuns` 固定 `runPurpose=REGRESSION`、`refreshPlatformData` 保持调用；删除 `handleRsiAdopt`/`handleRsiRollback`/`handleStartRsi` 假逻辑；重写 `renderRsi()` 列表（真实 id/`policyId`/三集/`executionStatus`/`adoptionStatus`/`selectedRoundNo`/轮次数/详情）与 `modal.type==='rsi'` 只读详情（`policyId`/`baseReleaseId`/`targetModelDeploymentId`/三集/`targetScope`/状态/`rounds`/`selectedCandidate` 或「尚未选中候选（H_T = H_0 或实验未结束）」）；「发起新 RSI 实验」按钮移除或改为仅说明弹窗（不写 `rsiList`）；不修改反馈审核部分。（字段约束见 data-model.md 的 RsiExperimentView.id、RsiExperimentView.policyId、RsiExperimentView.baseReleaseId、RsiExperimentView.targetModelDeploymentId、RsiExperimentView.targetScope、RsiExperimentView.trainSuiteId、RsiExperimentView.valSuiteId、RsiExperimentView.testSuiteId、RsiExperimentView.executionStatus、RsiExperimentView.adoptionStatus、RsiExperimentView.status、RsiExperimentView.selectedRoundNo、RsiExperimentView.rounds、RsiExperimentView.selectedCandidate、RsiRoundView.roundNo、RsiRoundView.status、RsiRoundView.parentVersion、RsiRoundView.candidateVersion、RsiRoundView.bundleDigest、RsiRoundView.candidateDiff、RsiRoundView.selectorReason、RsiRoundView.summary、RsiRoundView.memoryVersion、RsiRoundView.reflectionVersion、RsiRoundView.selectorReasonCode）
- [ ] T043 [US6] 在 `packages/dsh-benchmark` 执行 `npm run build`（重生成 `dist/client.js`）、`npm run check`、`node --test tests/plugin.test.mjs` 并修正失败。

**Checkpoint**: US6 完成并可独立验证（插件单测）；真实 DSH Web 入口见 T051。

---

## Phase 9: User Story 7 - V004 迁移与 V001–V004 历史数据兼容（真实 MySQL 8.4 + H2） (Priority: P2)

**Goal**: 真实 MySQL 8.4 上验证 V001–V003 升级到 V004 与全新空库两条路径；12 表/0 FK/新列/唯一索引；历史普通运行四列与 `frozen_manifest_json` 哈希不变；RSI 并发槽位/幂等唯一索引在真实 MySQL 上成立；支持直连 `127.0.0.1:13306`。

**Independent Test**: `RsiMySqlIntegrationTest` 默认临时容器模式与 `PAPER_AGENT_IT_MYSQL_URL` 外部模式（quickstart §2）。

### Tests for US7

- [ ] T044 [P] [US7] 创建 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/integration/RsiMySqlIntegrationTest.java`（`@SpringBootTest(webEnvironment=RANDOM_PORT)` + `@TestInstance(PER_CLASS)`）：默认模式按 008 模式 `docker run -d --name pa-009-mysql-it-<rand> --label paper-agent.test=009-mysql-it -p 127.0.0.1:<随机空闲端口>:3306 mysql:8.4`，`@AfterAll` 只 `docker rm -f` 自己的容器；外部模式读取 `PAPER_AGENT_IT_MYSQL_URL`/`PAPER_AGENT_IT_MYSQL_USER`/`PAPER_AGENT_IT_MYSQL_PASSWORD` 直连 `127.0.0.1:13306`（不启动容器，不 drop 库/表）；覆盖：① 场景 A（默认模式临时库）：Flyway 先迁到 V003 → 插入历史发布/模型/评测集/普通运行行并记录四列与 `frozen_manifest_json` SHA-256 → 迁到 V004 → 断言 `flyway_schema_history` 含 V004 成功、业务表 12、FK 0、`rsi_experiments` 3 新列 + `uk_rsi_experiments_creator_idem` UNIQUE、`rsi_rounds` 4 新列、历史普通运行四列与哈希不变；② 场景 B：全新空库直接迁到 V004；③ UC-01/02/04/05 真实 MySQL 往返（建实验/幂等唯一索引并发同键/内部受理/权限矩阵 403/取消级联/轮次登记）；④ 并发两个实验同时 `QUEUED→RUNNING`（`ExecutorService` + `CountDownLatch`）恰一 `200`、另一 `409 RSI_EXPERIMENT_SLOT_BUSY` 且仍 `QUEUED`；⑤ 状态推进/取消/轮次更新前后 `frozen_manifest_json` 原始列 SHA-256 不变；⑥ 外部模式数据 id/键以 `r04-it-` 开头，`@AfterAll` 按前缀清理自己插入的行（不删非测试数据）。（字段约束见 data-model.md 的 RsiExperiment.*、RsiRound.*、BenchmarkRun.*）
- [ ] T045 [US7] 按 quickstart §2 运行真实 MySQL IT 两种模式：默认临时容器模式（不传 `-DpaperAgent.it.mysql=false`）与外部模式（`PAPER_AGENT_IT_MYSQL_URL` 指向 `127.0.0.1:13306`，用户/密码来自 `deploy/compose/.env` 的 `MYSQL_APP_PASSWORD`）；记录输出到 `specs/009-rsi-splits-evidence-isolation/verification-assets/evidence/mysql-it-default.txt` 与 `mysql-it-external-13306.txt`；核对 Compose MySQL 中 `V004`/12 表/0 FK/新列/唯一索引（quickstart §2.2 的只读 SQL）。
- [ ] T046 [US7] 运行 `mvn -B -f services/benchmark-platform/pom.xml verify`（含全部 H2 + MySQL IT + 008 既有测试）并修正失败；确认 `SchemaContractTest` 与 008 `MySql84IntegrationTest`/`BenchmarkRunMySqlIntegrationTest` 全绿。

**Checkpoint**: US7 完成（UC-07）。

---

## Phase 10: Polish & Cross-Cutting Concerns

**Purpose**: 验证资产、Compose/DSH Web 真实入口验收、性能、文档同步与 `verification-report.md`；不改业务实现范围（发现缺陷回报到对应任务修复）。

- [ ] T047 [P] 创建 `specs/009-rsi-splits-evidence-isolation/verification-assets/seed-rsi-fixtures.py`（不进入生产代码）：通过真实管理员 API 登记/复用 ES384 基线发布与 `LOCAL_ENDPOINT` 模型（可复用 `deploy/scripts/seed-eval-fixtures.py` 的签名/登记逻辑或读取其输出），创建 3 个互斥 `caseKey` 的已发布评测集（`RSI_TRAIN` 6 题、`RSI_VAL` 4 题、`RSI_TEST` 4 题，用例全部 `APPROVED` 且语料快照存在），调用 `POST /api/v1/admin/rsi-experiments` 创建实验（`maxRounds=2`、`caseExecutionLimit=32`、`targetScope={prompt:true,skills:["citation-check"]}`），签发 `RSI_RUNNER`/`RSI_OPTIMIZER` 令牌并输出 JSON 到 `verification-assets/evidence/fixtures-r04.json`（不含真实密钥/令牌到仓库跟踪文件，或仅存本地 gitignored/验收时生成；报告只引用路径与摘要）。
- [ ] T048 [P] 创建 `specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-e2e.py`：用真实 API 走 UC-01/02/03/04/05 的核心断言（创建实验、幂等、`POST /internal/v1/rsi/experiments/{id}/status` 启动、`POST /internal/v1/rsi/runs` 提交基线与候选运行、`POST /rounds`、`GET /queue`、`GET /experiments/{id}` 角色视图、`GET /runs/{runId}`、`/comparison`、证据权限矩阵 403/200、取消与收敛、常规/RSI Worker 领取记录核对）；支持 `--perf-only`（20 并发管理员查询列表/详情/内部 comparison 的 P95 与 5xx 统计，输出 `verification-assets/evidence/perf-rsi.txt`）；输出 `verification-assets/evidence/compose-rsi-e2e.txt`；不删除容器/卷。
- [ ] T049 [P] 创建 `specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-browser.mjs`（参考 `deploy/scripts/verify-benchmark-runs-browser.mjs`，不引入新依赖，用 Node 24 + Chromium CDP 或现有脚本工具）：打开 DSH Web `http://127.0.0.1:18081` 的真实入口 → 左侧栏「Benchmark · 维护台」→「反馈与 RSI」页签，断言真实实验列表（无 `RSI-108`/`RSI-109`、无 `data-rsi-adopt`/`data-rsi-rollback`/`data-action="start-rsi"`）、详情只读字段与「尚未选中候选（H_T = H_0 或实验未结束）」、F5 后恢复、切到「评测运行」只显示 `REGRESSION`、直接请求代理 `/rsi-experiments` 200 与穿越/内部路径 404、浏览器控制台 0 报错；截图保存到 `verification-assets/screenshots/`，日志保存到 `verification-assets/evidence/browser-rsi-e2e.txt`。
- [ ] T050 Compose 全栈验收（quickstart §4，**严禁 `down -v`/`prune`/删除容器/触碰 `grokcli-2api*`**）：`docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml -f deploy/compose/docker-compose.eval.yml up -d --build`；确认 `platform-app` 健康、Flyway `V004` 成功、`benchmark-worker`（`WORKER_CLAIM_PURPOSES=REGRESSION`、`WORKER_ID` 前缀 `worker-reg-`、并发 2、别名 `model-relay`）与 `benchmark-worker-rsi`（`WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST`、`WORKER_ID=worker-rsi-1`、并发 1、`MODEL_RELAY_ENDPOINT=http://model-relay-rsi:8317/v1`、`sandbox-net` 别名仅 `model-relay-rsi`、无 `ports`）；运行 T047/T048 的脚本让两个队列并行约 60s，核对常规 Worker 领取全为 `REGRESSION`、`R_reg` 正常进入终态、RSI Worker 领取全为 `RSI_*` 且基线运行经真实沙箱回写五态与 S3 证据；记录 `verification-assets/evidence/compose-rsi-e2e.txt` 与 `docker inspect` 网络别名输出。
- [ ] T051 DSH Web 真实入口验收（UC-06，quickstart §5）：`source /home/shenan/.local/tools/env.sh`；`export DSH_HOME=/home/shenan/.local/share/pa-dsh-home-009-e2e`；启动 `node /home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18081 --no-open`；运行 `node specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-browser.mjs --url http://127.0.0.1:18081`（或 `/snap/bin/chromium --headless --no-sandbox --disable-gpu` 手工核对并截图）；确认控制台 0 报错、真实数据/只读详情/F5 恢复/防混/代理 404 全部通过；证据与截图存档。
- [ ] T052 性能验收（SC-005）：在 Compose 全栈 + 至少 1 个实验含若干运行的实库上运行 `python3 specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-e2e.py --base-url http://127.0.0.1:18080 --perf-only`；确认 `GET /api/v1/admin/rsi-experiments`、`GET /api/v1/admin/rsi-experiments/{id}`、内部 `GET /internal/v1/rsi/runs/{runId}/comparison` 各 20 并发管理员查询 P95 ≤ 1s、`5xx = 0`；结果写入 `verification-assets/evidence/perf-rsi.txt`。
- [ ] T053 最终全量回归：`mvn -B -f services/benchmark-platform/pom.xml verify`（不跳过 MySQL IT）与 `cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs`；确认全反应堆（含 008 既有测试、`SchemaContractTest`、`RsiMySqlIntegrationTest`）与插件全绿；输出摘要保存到 `verification-assets/evidence/reactor-verify.txt` 与 `plugin-tests.txt`。
- [ ] T054 [P] 文档同步（实现验收时执行，仅同步已交付事实）：更新 `docs/design/database-design.md` §4.7（`benchmark_runs` RSI 四列/`run_purpose` 与索引现状）、§4.11（`policy_id/idempotency_key/request_digest`、`summary.frozen`/取消/`runningSince` 结构、`status` 派生 `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`）、§4.12（`bundle_digest/memory_version/reflection_version/selector_reason_code`）、§7（V004 未建新表）；更新 `openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md` RSI 段（V004 字段、`status` 派生条件、`/internal/v1/rsi/**` 接口约定）；**不改** `spec.md`、`specs/008.../frozen-manifest.schema.json`、`openspec/specs/`、`openspec/design/`、根目录 `openspec/development/`；不勾选父变更 `tasks.md` 的 `5.2`–`5.6`。
- [ ] T055 编写 `specs/009-rsi-splits-evidence-isolation/verification-report.md`：逐条列出 UC-01～UC-07、FR-001～FR-012、SC-001～SC-005 的验证方式、命令、结果与证据路径（`verification-assets/evidence/*`、`verification-assets/screenshots/*`）；记录未验证/限制项（R05 候选 Bundle 挂载、R06 多轮循环与独立测试自动派发、R21 采用/回退不在 R04 范围；无 GPU 时模型用 `model-stub` 的 `LOCAL_ENDPOINT` 快照、判分 0 次 LLM Judge）；核对任务勾选边界：只对应父任务 `4.3` 的 R04 范围，不勾 `5.2`–`5.6`；确认全部 `tasks.md` 已按实际执行勾选、`spec.md` 未被修改。

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup（Phase 1，T001–T005）**：无依赖，可立即开始；T002/T003/T004/T005 可并行（不同文件）。
- **Foundational（Phase 2，T006–T013）**：依赖 Setup 完成（T002/T003/T005 落盘）；**阻塞所有用户故事**。T007/T008/T009/T010/T011/T012/T013 彼此可并行（不同文件）；T006 与 T011 可并行但 T006 是 US2/US5 的前置。
- **US1（Phase 3，T014–T018）**：依赖 Foundational（T006、T008、T011、T012、T013）；T014/T015 测试先行，T016→T017 顺序（同一 Service/Controller 文件），T018 收尾。
- **US2（Phase 4，T019–T023）**：依赖 Foundational + US1（实验存在、可启动 `RUNNING`；`RsiRunService` 复用 `RsiExperimentRepository`）；T019 先行，T020→T021→T022 顺序（`RsiRunService`/`InternalRsiController`/`BenchmarkRunService` 文件），T023 收尾。**US2 的 `POST /runs` 不依赖 US3 的令牌签发实现**（测试可用 `RsiTokenService.issue` 或管理端签发；US3 完成后端到端再验）。
- **US3（Phase 5，T024–T028）**：依赖 Foundational（T010 令牌/拦截器）+ US2（`RsiRunDetail` 组装、运行/结果数据）；T024/T025 先行，T026（`RsiExperimentController` 追加 tokens）与 T027（`InternalRsiController` 追加读路由、`RsiRunService`/`RsiExperimentService` 视图）需与 US1/US2/US4 对同一控制器/服务的编辑**串行**；T028 收尾。
- **US4（Phase 6，T029–T033）**：依赖 Foundational + US1（`RsiExperimentService`/Controller 已存在）+ US2（`BenchmarkRunRepository` 级联/计数 SQL）；T029 先行，T030→T031→T032 顺序（同一 Service/Controller 文件），T033 收尾。
- **US5（Phase 7，T034–T039）**：Java 侧依赖 Foundational（T006 的 claim SQL、T012 的 `ClaimRequest`）；Worker 侧仅依赖 `contracts/rsi-worker-claim.md` 与 `contracts/rsi-frozen-manifest.schema.json`（可与 US1–US4 并行）；Compose（T039）依赖 Worker 镜像配置约定；平台侧 T034 需 US2/US4 的测试夹具或直接 SQL 造运行，可在 US2 后开工。T036 改 `BenchmarkRunService.claim` 需与 US2 的 `BenchmarkRunService` 编辑串行（同一文件）。
- **US6（Phase 8，T040–T043）**：不依赖后端实现，只需 `contracts/rsi-admin-api.md` 的响应字段；可与 US1–US5 并行；T040/T041 可并行，T042 顺序，T043 收尾。
- **US7（Phase 9，T044–T046）**：依赖 US1、US2、US4 代码落盘（真实 MySQL 行为）；T044 先行，T045/T046 运行验证。
- **Polish（Phase 10，T047–T055）**：T047/T048/T049 验证脚本可并行编写；T050/T051/T052 依赖 Compose 全栈与 US1–US6；T053 依赖全部实现；T054 文档同步在验收后；T055 最后汇总。

### User Story Dependencies

- **US1（P1）**：Foundational 后即可开始，无其他故事依赖。
- **US2（P1）**：依赖 US1（需要已创建的实验与启动到 `RUNNING` 的能力）；与 US3/US4 在服务文件上串行合并。
- **US3（P1）**：依赖 Foundational + US2（运行/结果数据）；与 US1/US2/US4 共享 `RsiExperimentService`/`InternalRsiController` 文件，需顺序追加。
- **US4（P1）**：依赖 US1 + US2；与 US3 共享服务/控制器文件，需顺序追加。
- **US5（P2）**：Java 侧依赖 Foundational；平台 `BenchmarkRunService` 编辑与 US2 串行；Worker/Compose 独立可并行。
- **US6（P2）**：独立于后端实现，可全程并行。
- **US7（P2）**：依赖 US1/US2/US4；验证脚本/文档最后。
- **US3/US4 不能并行写同一文件**：`RsiExperimentService.java`、`RsiExperimentController.java`、`InternalRsiController.java`、`RsiRunService.java` 按 US1→US2→US3→US4 顺序由同一写者（或先完成接口签名冻结再按方法拆分并串行合并）修改。

### Within Each User Story

- 测试任务先写并确认失败（H2/MockMvc 可在实现前运行失败断言）；纯逻辑类（T007/T008/T009）先于使用它们的 Service；DTO/Repository 先于 Service/Controller；Service 先于 Controller 接线；最后运行该故事定向测试并修正。
- 同一文件的任务不并行：`BenchmarkRunService.java`（T022、T036）、`RsiExperimentService.java`（T016/T017、T026、T030/T031/T032）、`RsiExperimentController.java`（T017、T026、T032、T022 的 runs 路由）、`InternalRsiController.java`（T021、T027、T032）、`benchmark-console.js`（T042 单任务）、`benchmark-data.js`（T042 单任务）。

### Parallel Opportunities（安全分组，详见 plan.md 文件互斥表）

- **Setup**：T002、T003、T004、T005 并行。
- **Foundational**：T007、T008、T009、T010、T011、T012、T013 并行（T006 独立也可同时）。
- **US1**：T014、T015 并行；**US2**：T019 与 US5 的 T034/T035 可并行；**US3**：T024、T025 并行；**US4**：T029 与 US6 的 T040/T041 可并行。
- **US5**：T034、T035 并行；T037/T038（Worker）与 T039（Compose）并行，且可与 US1–US4 的 Java 任务并行（Worker 模块不共享 Java 文件）。
- **US6**：T040、T041 并行，且可与后端全部故事并行（只依赖契约字段）。
- **Polish**：T047、T048、T049 并行编写；T050/T051 依赖实现与 Compose。

### Parallel Example: Foundational

```bash
# 不同文件，可同时派给不同 agent：
Task: "T007 RsiExperimentStateMachine + 单测"
Task: "T008 RsiRequestSupport + 单测"
Task: "T009 RsiFrozenManifestBuilder + 单测"
Task: "T010 RsiTokenService + 拦截器 + WebConfig + 单测"
Task: "T011 RsiExperimentRepository + RsiRoundRepository"
Task: "T012 domain DTO records + RunSummary.ClaimRequest"
Task: "T013 RsiApiTestSupport 测试夹具"
```

### Parallel Example: 跨组并行（不同 agent 同时开工）

```bash
# 组 A（后端核心，单 agent 串行）：T006 → T014–T022 → T024–T033 → T036
# 组 B（Worker，独立 agent）：T035 → T037 → T038（可与组 A 并行）
# 组 C（Compose，独立 agent）：T039（与组 B 约定服务名/环境变量/别名）
# 组 D（前端插件，独立 agent）：T040/T041 → T042 → T043（可与组 A/B/C 并行）
# 组 E（验证资产，独立 agent）：T047/T048/T049（可与组 A 并行编写，待实现落盘后运行）
```

---

## Implementation Strategy

### MVP First（US1 → US2 → US3）

1. 完成 Phase 1 Setup（T001–T005）。
2. 完成 Phase 2 Foundational（T006–T013）——阻塞全部故事。
3. 完成 US1（T014–T018）：三集准入、`caseKey` 互斥、预算硬预留、幂等创建、列表/详情 → 独立验证 UC-01。
4. 完成 US2（T019–T023）：内部运行受理、v2 清单、公开零回归 → 独立验证 UC-02。
5. 完成 US3（T024–T028）：令牌签发与权限矩阵 → 独立验证 UC-04。
6. **STOP and VALIDATE**：此时安全底线（三集归属、用途推导、优化器证据隔离）已可独立验收；US4 生命周期/取消与 US5 Worker/Compose 可随后增量交付。

### Incremental Delivery

1. Setup + Foundational → 基座就绪。
2. US1 → 测试独立 → 管理员可创建/查询真实 RSI 实验（MVP）。
3. US2 → 测试独立 → 内部可受理 RSI 运行并冻结 v2 清单（008 零回归）。
4. US3 → 测试独立 → 令牌与 403 矩阵生效。
5. US4 → 测试独立 → 9 态状态机、单活跃槽位、取消收敛、轮次登记。
6. US5 → 测试独立 → Worker 队列隔离与 Compose 双 Worker。
7. US6 → 测试独立 → 维护台只读真实数据与防混。
8. US7 → 真实 MySQL 8.4 迁移与并发验证。
9. Polish → Compose/DSH Web 真实入口验收、性能、文档同步、`verification-report.md`。

### Parallel Team Strategy

1. 团队先完成 Setup + Foundational（组 A 主导，组 B/C/D/E 可先读契约并准备各自测试/脚本）。
2. Foundational 完成后：组 A 按 US1→US2→US3→US4 顺序推进（同一批文件单写者）；组 B（Worker）与组 C（Compose）并行；组 D（前端插件）并行；组 E（验证资产）并行编写、US1/US2/US4 落盘后联调。
3. 全部故事完成后：Polish 阶段由 lead 统一跑 Compose + DSH Web 真实入口验收与全量回归，产出 `verification-report.md`。

---

## Notes

- `[P]` 任务 = 不同文件、无未完成依赖；同一文件任务（`BenchmarkRunService`、`RsiExperimentService`、`RsiExperimentController`、`InternalRsiController`、`RsiRunService`、`benchmark-console.js`）必须串行。
- `[USx]` 标签映射到 `plan.md` 的 User Stories；Setup/Foundational/Polish 无故事标签。
- 所有任务完成后由实现者按实际执行勾选 `[x]`；本规划产物中全部保持 `[ ]`。
- 字段约束以 `data-model.md` 为唯一权威，任务描述只引用 `Entity.field` 不重复抄写约束值；若实现时发现约束冲突，先更新 `data-model.md` 再改代码，不擅自放宽规格。
- 不修改 `spec.md`、`specs/008.../frozen-manifest.schema.json`、`specs/008.../contracts/*`、`vendor/dsh/`、`workers/rsi/.upstream/`、`.specify/feature.json`、`.specify/` 模板/脚本、`checklists/`；不执行任何 Git 写操作/Docker 破坏性操作。
- 验收证据（命令输出、截图、报告）统一存到 `specs/009-rsi-splits-evidence-isolation/verification-assets/` 与 `verification-report.md`；真实密钥/令牌不入库、不进报告。
