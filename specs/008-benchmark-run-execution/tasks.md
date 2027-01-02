# Tasks: Benchmark 云端离线评测运行闭环（R16）

**Input**: Design documents from `/specs/008-benchmark-run-execution/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md), [verification-plan.md](./verification-plan.md)
**Tests**: 本规格明确要求 JUnit 5 API 契约测试、H2 状态机/租约/epoch/并发复核/清单不变测试、真实 MySQL 8.4 集成测试、Worker 单测、插件 `node --test` 与真实 Compose + DSH Web E2E 验收，故各阶段均含测试任务。

## User Story 与 FR 映射（与 [plan.md](./plan.md) 一致）

| Story | 名称 | 优先级 | 覆盖 FR |
| --- | --- | --- | --- |
| US1 | 管理员提交并冻结一次真实评测运行 | P1 | FR-001, FR-002, FR-003 |
| US2 | Worker 领取租约、受限沙箱执行与规则判分归档 | P1 | FR-006, FR-007, FR-008, FR-011（判分/S3） |
| US3 | 列表、详情、进度与派生指标查询 | P1 | FR-004, FR-005 |
| US4 | 取消、部分结果保留与按原配置复跑 | P2 | FR-009, FR-010 |
| US5 | 最小人工复核与证据原文查看 | P2 | FR-011（证据读取）, FR-012（复核） |
| US6 | 维护台「评测运行」真实数据流接入 | P2 | FR-012, FR-006（代理白名单） |

**字段约束引用规则**：所有 `data-model.md` 中列明的 `Entity.field` 约束均在至少一个实现任务（非纯测试任务）中显式引用；任务描述不重复抄写约束值，以 `data-model.md` 为唯一权威。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 项目初始化、Maven 模块与 `V003` 增量迁移落盘

- [X] T001 [P] 检查 services/benchmark-platform/pom.xml 的 <modules> 包含 platform-app、model-channel、sandbox-runner（缺哪个补哪个，不重复），再加入 benchmark-worker；确认 services/benchmark-platform/platform-app/pom.xml 含 org.paperagent:model-channel:0.1.0-SNAPSHOT（先查 007 Wave 2a 是否已加，不重复）。
- [X] T002 [P] 创建 services/benchmark-platform/benchmark-worker/pom.xml（org.paperagent:benchmark-worker:0.1.0-SNAPSHOT、Java 21、maven-shade-plugin fat jar 配 Main-Class=org.paperagent.worker.BenchmarkWorkerMain；依赖 model-channel、sandbox-runner、tools.jackson.core:jackson-databind、software.amazon.awssdk:s3:2.40.0 与 url-connection-client:2.40.0、test scope junit-jupiter + assertj-core；严禁 mysql-connector-j/spring-boot-starter-jdbc/HikariCP/platform-app），并创建 src/main/java/org/paperagent/worker/BenchmarkWorkerMain.java 与 config/WorkerConfig.java（env 解析见 contracts/compose-eval.md §4，token 空则清晰报错退出）。
- [X] T003 [P] 按 data-model.md §2 的精确 DDL 创建 db/schema/V003__benchmark_run_coordination.sql（6 列 2 索引，顺序多条 ALTER TABLE + CREATE INDEX，不含 IF NOT EXISTS/ALGORITHM=，不新增第 13 张表、不加 FOREIGN KEY）。（字段约束见 data-model.md 的 BenchmarkRun.epoch、BenchmarkRun.attempt、BenchmarkRun.leaseOwner、BenchmarkRun.leaseExpiresAt、BenchmarkRun.idempotencyKey、BenchmarkRun.requestDigest）
- [X] T004 [P] 在 services/benchmark-platform/platform-app/src/main/resources/application.yml 与 application-test.yml **追加** paper-agent.worker.max-attempts/lease-seconds、paper-agent.run.cancel-fallback-seconds/cancel-fallback-scan-ms、paper-agent.model.allowed-hosts 属性映射（值见 contracts/internal-executor-api.md §6）；005 已落盘的 paper-agent.worker.token、paper-agent.corpus.store-dir、platform.storage.s3.*、spring.data.redis.*、management.health.redis.enabled=false 与既有 security/signing 配置一律不覆盖。
- [X] T005 [P] 创建 services/benchmark-platform/benchmark-worker/Dockerfile（maven:3.9-eclipse-temurin-21 构建 + eclipse-temurin:21-jre 运行 + COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker + JAVA_TOOL_OPTIONS=-Xmx256m）。

**Checkpoint**: Foundation ready - user story implementation can now begin in parallel

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Worker 鉴权、错误处理与 Repository 基础；**所有用户故事开始前必须完成**

- [X] T006 [P] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/security/WorkerAuthorizationInterceptor.java 并修改 config/WebConfig.java：只挂 /internal/v1/executor/**，token 空返回 503 WORKER_API_DISABLED，Authorization 非 Bearer + MessageDigest.isEqual 常量时间比对失败返回 401 UNAUTHENTICATED，绝不接受 X-Paper-Agent-User；保留 adminInterceptor 挂 /api/v1/admin/** 且两路径不相交。
- [X] T007 [P] 修改 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/ApiException.java（增可选 Map<String,Object> extensions 并保留原 3 参构造器）与 web/GlobalExceptionHandler.java：仅扩展 ApiException 响应体合并 extensions 并保持 status/code/title/detail/requestId 不变；005 已添加 HttpMessageNotReadableException(422 INVALID_REQUEST_BODY)、MethodArgumentTypeMismatchException(422 INVALID_REQUEST) 与 DuplicateKeyException(409 RESOURCE_CONFLICT)，**不重复添加同类型 `@ExceptionHandler`**（实施前核对当前源码避免冲突）。
- [X] T008 在 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/config/SchemaContractTest.java 增加断言：V003 后业务表仍 12 张、FOREIGN KEY 仍 0、benchmark_runs 含 6 个新列与 uk_benchmark_runs_creator_idem/idx_benchmark_runs_lease 两个索引；既有断言原样保留。
- [X] T009 创建真实 MySQL 8.4 集成测试基座 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/config/Mysql84IntegrationTestSupport.java（docker CLI 起临时 MySQL 8.4 容器或 Testcontainers、不碰 grokcli-2api* 容器，提供 JdbcTemplate 与 Flyway 迁移触发方法）。
- [X] T010 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/BenchmarkRunRepository.java：参数化 SQL 覆盖主表列读写、SELECT ... FROM benchmark_runs WHERE id=? AND deleted_at IS NULL FOR UPDATE、claim 候选扫描、条件更新（所有 UPDATE 禁止出现 frozen_manifest_json）、keyset 分页与 JSON 双编码兜底解析。（字段约束见 data-model.md 的 BenchmarkRun.id、BenchmarkRun.agentKey、BenchmarkRun.agentReleaseId、BenchmarkRun.candidateVersion、BenchmarkRun.rsiExperimentId、BenchmarkRun.rsiRoundNo、BenchmarkRun.runPurpose、BenchmarkRun.suiteId、BenchmarkRun.modelDeploymentId、BenchmarkRun.corpusRev、BenchmarkRun.runtimeProfileDigest、BenchmarkRun.evaluatorVersion、BenchmarkRun.frozenManifestJson、BenchmarkRun.status、BenchmarkRun.createdBy、BenchmarkRun.rerunOfRunId、BenchmarkRun.createdAt、BenchmarkRun.startedAt、BenchmarkRun.finishedAt、BenchmarkRun.updatedAt、BenchmarkRun.deletedAt）
- [X] T011 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/BenchmarkResultRepository.java：批量预插 NOT_RUN 行、按 (run_id, case_id) 条件更新、review 条件更新（影响行数==1）、NOT_RUN→INFRA_ERROR 批量收尾、单次 GROUP BY run_id, verdict 五态聚合与 evidence_json 双编码兜底解析。（字段约束见 data-model.md 的 BenchmarkResult.id、BenchmarkResult.runId、BenchmarkResult.caseId、BenchmarkResult.verdict、BenchmarkResult.autoVerdict、BenchmarkResult.score、BenchmarkResult.durationMs、BenchmarkResult.reason、BenchmarkResult.evidenceJson、BenchmarkResult.reviewedBy、BenchmarkResult.reviewedAt、BenchmarkResult.reviewNote、BenchmarkResult.createdAt、BenchmarkResult.updatedAt、BenchmarkResult.deletedAt）

**Checkpoint**: Foundation ready - user story implementation can now begin in parallel

---

## Phase 3: User Story 1 - 管理员提交并冻结一次真实评测运行 (Priority: P1) 🎯 MVP

**Purpose**: 提交合法组合后在同事务内冻结清单并预插 `NOT_RUN` 逐例行；幂等与准入校验完整生效

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T012 [P] [US1] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/domain/CreateRunRequest.java（record 显式含全部 11 字段含 candidateVersion/rsiExperimentId/agentKey）与 web/BenchmarkRunController.java 的 POST /api/v1/admin/benchmark-runs 入口（兼容 Idempotency-Key 头）。（字段约束见 data-model.md 的 CreateRunRequest.agentReleaseId、CreateRunRequest.modelDeploymentId、CreateRunRequest.benchmarkSuiteId、CreateRunRequest.corpusRevisionId、CreateRunRequest.runtimeProfile、CreateRunRequest.evaluatorVersionId、CreateRunRequest.changeDimension、CreateRunRequest.idempotencyKey、CreateRunRequest.candidateVersion、CreateRunRequest.rsiExperimentId、CreateRunRequest.agentKey）
- [X] T013 [US1] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/BenchmarkRunService.java 的准入校验链（严格按 contracts/benchmark-runs-api.md §3.1 顺序：幂等预查、agentReleaseId+agents.enabled、评测集 version_no>0/published_at/purpose=REGRESSION/compatible_agents、corpusRev 正则与 <paper-agent.corpus.store-dir>/<corpusRev>/wiki/index.md 预检、007 ModelEndpointValidator.requireUsableForCloudRun SSRF 白名单、RuntimeProfileSupport.normalize/runtimeProfileDigest 与 SUPPORTED_EVALUATOR_VERSIONS；违规则抛对应 422 且不插运行行）。（字段约束见 data-model.md 的 RuntimeProfile.dshVersion、RuntimeProfile.cpus、RuntimeProfile.memoryMb、RuntimeProfile.wallTimeoutSeconds、RuntimeProfile.toolPolicyVersion、RuntimeProfile.networkPolicy、RuntimeProfile.sandboxMaxConcurrent、ComparisonScope.agentKey、ComparisonScope.benchmarkSuiteId、ComparisonScope.modelDeploymentId、ComparisonScope.runtimeProfileDigest、ComparisonScope.evaluatorVersion、FrozenModelSnapshot.modelDeploymentId、FrozenModelSnapshot.displayName、FrozenModelSnapshot.provider、FrozenModelSnapshot.modelId、FrozenModelSnapshot.modelMode、FrozenModelSnapshot.revisionLabel、FrozenModelSnapshot.revisionStatus、FrozenModelSnapshot.modelFingerprint、FrozenModelSnapshot.parameters、FrozenModelSnapshot.endpointPolicy、FrozenAgentSnapshot.agentKey、FrozenAgentSnapshot.agentReleaseId、FrozenAgentSnapshot.version、FrozenAgentSnapshot.bundleDigest、FrozenAgentSnapshot.evalImageDigest、FrozenAgentSnapshot.contractVersion、FrozenAgentSnapshot.manifestSha256）
- [X] T014 [US1] 在 BenchmarkRunService 实现冻结清单构造器（按 contracts/frozen-manifest.schema.json 与 plan.md：schemaVersion=1、runPurpose=REGRESSION、scoringPolicy="RULES_ONLY_DEC04"、llmJudgeEnabled=false、endpointPolicy 剔除含 apikey/api_key/secret/token/password 的键、suite.benchmarkCaseIds 与 cases 内嵌原样 expectation/sourceRefs、ComparisonScopeSupport.comparisonScopeKey 五元组、runtimeProfileDigest 一致）。（字段约束见 data-model.md 的 FrozenManifest.schemaVersion、FrozenManifest.runId、FrozenManifest.runPurpose、FrozenManifest.agent、FrozenManifest.model、FrozenManifest.suite、FrozenManifest.runtimeProfile、FrozenManifest.runtimeProfileDigest、FrozenManifest.evaluatorVersion、FrozenManifest.evaluatorVersionId、FrozenManifest.comparisonScope、FrozenManifest.comparisonScopeKey、FrozenManifest.requestedChangeDimension、FrozenManifest.scoringPolicy、FrozenManifest.llmJudgeEnabled、FrozenManifest.authorizationScope、FrozenManifest.createdBy、FrozenManifest.createdAt、FrozenSuiteSnapshot.benchmarkSuiteId、FrozenSuiteSnapshot.suiteKey、FrozenSuiteSnapshot.versionNo、FrozenSuiteSnapshot.purpose、FrozenSuiteSnapshot.corpusRev、FrozenSuiteSnapshot.benchmarkCaseIds、FrozenSuiteSnapshot.cases、FrozenCaseSnapshot.id、FrozenCaseSnapshot.caseKey、FrozenCaseSnapshot.version、FrozenCaseSnapshot.title、FrozenCaseSnapshot.caseType、FrozenCaseSnapshot.corpusRev、FrozenCaseSnapshot.prompt、FrozenCaseSnapshot.expectation、FrozenCaseSnapshot.rubric、FrozenCaseSnapshot.sourceRefs）
- [X] T015 [US1] 在 BenchmarkRunService 实现幂等与原子创建：CanonicalJson SHA-256 计算 request_digest（不含 idempotencyKey）、按 (created_by, idempotency_key, deleted_at IS NULL) 命中同摘要返回 200 原运行/异摘要 409 IDEMPOTENCY_CONFLICT、捕获 DuplicateKeyException 重查；同事务插入 benchmark_runs(QUEUED,epoch=1,attempt=0) 与按 suite.benchmarkCaseIds 顺序预插 benchmark_results(NOT_RUN，evidence_json="[]")，返回 202 RunView。（字段约束见 data-model.md 的 BenchmarkRun.idempotencyKey、BenchmarkRun.requestDigest、BenchmarkRun.epoch、BenchmarkRun.attempt、BenchmarkRun.status、BenchmarkResult.id、BenchmarkResult.runId、BenchmarkResult.caseId、BenchmarkResult.verdict、BenchmarkResult.autoVerdict、BenchmarkResult.score、BenchmarkResult.evidenceJson、BenchmarkResult.createdAt、BenchmarkResult.updatedAt）
- [X] T016 [US1] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/BenchmarkRunCreateApiTest.java：按 UC-01 覆盖 202/200 幂等/409 冲突、预插 3 行 NOT_RUN、6 类 422 准入拒收无脏行、endpointPolicy 脱敏、frozen_manifest_json schema 可解析与双编码兜底。

**Checkpoint**: US1 完成并可独立验证

---

## Phase 4: User Story 2 - Worker 领取租约、受限沙箱执行与规则判分归档 (Priority: P1)

**Purpose**: 通过 `/internal/v1/executor/**` 完成领取/心跳/结果/完成，epoch 防旧，零 LLM 判分与 S3 证据归档

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T017 [P] [US2] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/InternalExecutorController.java 与 domain/ClaimRequest.java、domain/ClaimedRun.java（/internal/v1/executor/runs/claim 路由与请求参数 422 INVALID_CLAIM_REQUEST 守卫）。（字段约束见 data-model.md 的 ClaimRequest.workerId、ClaimRequest.maxRuns、ClaimRequest.leaseSeconds、ClaimedRun.runId、ClaimedRun.epoch、ClaimedRun.attempt、ClaimedRun.leaseExpiresAt、ClaimedRun.frozenManifest、ClaimedRun.pendingCaseIds）
- [X] T018 [US2] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RunLeaseService.java 的 claim 事务：@Transactional + FOR UPDATE 先收尾 attempt>=maxAttempts 的过期 RUNNING（剩余 NOT_RUN 未复核行置 INFRA_ERROR/WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS，运行按 PENDING_REVIEW 定 REVIEW_REQUIRED/COMPLETED，不返回 Worker），再按 created_at ASC,id ASC 领取最多 maxRuns 条 QUEUED 或过期且 attempt<maxAttempts 的 RUNNING（首次 epoch 保持 1，过期重领 epoch+1，attempt+1，started_at=COALESCE，写 lease_owner/lease_expires_at），按 suite.benchmarkCaseIds 顺序组装 pendingCaseIds（允许空数组）。（字段约束见 data-model.md 的 BenchmarkRun.status、BenchmarkRun.epoch、BenchmarkRun.attempt、BenchmarkRun.leaseOwner、BenchmarkRun.leaseExpiresAt、BenchmarkRun.startedAt、BenchmarkRun.finishedAt、BenchmarkRun.updatedAt、BenchmarkResult.verdict、BenchmarkResult.autoVerdict、BenchmarkResult.reason、BenchmarkResult.reviewedAt）
- [X] T019 [US2] 创建 domain/HeartbeatRequest.java、domain/HeartbeatResponse.java 并在 InternalExecutorController/RunLeaseService 实现 POST .../runs/{runId}/heartbeat：锁行校验 404/epoch 不符 409/workerId 不符 403/终态 200 leaseExpiresAt:null/RUNNING 租约已过期 409；有效 RUNNING 刷新租约与 updated_at；CANCELLING 不刷新 updated_at 也不延长 lease_expires_at，仅返回当前状态告知 Worker 停止。（字段约束见 data-model.md 的 HeartbeatRequest.workerId、HeartbeatRequest.epoch、HeartbeatRequest.leaseSeconds、HeartbeatResponse.runId、HeartbeatResponse.epoch、HeartbeatResponse.status、HeartbeatResponse.leaseExpiresAt）
- [X] T020 [US2] 创建 domain/ResultsSubmission.java、domain/WorkerCaseResult.java、domain/ResultsResponse.java 并在 RunLeaseService 实现 POST .../runs/{runId}/results：整批 1..100 与 verdict 四态/score 0..1/durationMs/objectKey 前缀校验（非法 422 整批回滚），锁行 epoch/终态 409 零写入、workerId 不符 403，仅 RUNNING/CANCELLING 接收，按行级条件只从 NOT_RUN 单向写入一次（reviewed_at IS NOT NULL 或非 NOT_RUN 一律 skipped++），返回 accepted/skipped/runStatus。（字段约束见 data-model.md 的 ResultsSubmission.workerId、ResultsSubmission.epoch、ResultsSubmission.results、WorkerCaseResult.benchmarkCaseId、WorkerCaseResult.verdict、WorkerCaseResult.score、WorkerCaseResult.durationMs、WorkerCaseResult.reason、WorkerCaseResult.evidence、ResultsResponse.accepted、ResultsResponse.skipped、ResultsResponse.runStatus）
- [X] T021 [US2] 创建 domain/CompleteRequest.java 并在 RunLeaseService 实现 POST .../runs/{runId}/complete：校验 epoch/workerId/状态，FINISHED 把剩余 NOT_RUN 未复核行置 INFRA_ERROR(EXECUTION_TERMINATED_BEFORE_RUN) 后按 PENDING_REVIEW 定 REVIEW_REQUIRED/COMPLETED，CANCELLED 保留 NOT_RUN 并置 CANCELLED，FAILED 置 FAILED；写 finished_at、清租约，返回 runId/status/outcomeCounts/finishedAt。（字段约束见 data-model.md 的 CompleteRequest.workerId、CompleteRequest.epoch、CompleteRequest.outcome、CompleteRequest.reason、RunOutcomeCounts.PASSED、RunOutcomeCounts.FAILED、RunOutcomeCounts.PENDING_REVIEW、RunOutcomeCounts.INFRA_ERROR、RunOutcomeCounts.NOT_RUN）
- [X] T022 [US2] 创建 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/config/RunCoordinationConfiguration.java（@EnableScheduling + @Scheduled(fixedDelayString="${paper-agent.run.cancel-fallback-scan-ms:5000}")）与 RunLeaseService 的 CANCELLING 兜底：updated_at < now - cancelFallbackSeconds（默认 30s）或 lease_owner IS NULL 时条件更新为 CANCELLED、写 finished_at、清租约，结果行不动；列表/详情查询前惰性触发一次。（字段约束见 data-model.md 的 BenchmarkRun.status、BenchmarkRun.updatedAt、BenchmarkRun.leaseOwner、BenchmarkRun.leaseExpiresAt、BenchmarkRun.finishedAt）
- [X] T023 [P] [US2] 从 specs/008-benchmark-run-execution/verification-assets/java-preview/org/paperagent/worker/judge/ 拷入纯逻辑核心与单测到 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/judge/（已预写预验 15/15 通过；Wave 2b 拷入目标包路径并接上真实 S3 EvidenceUploader 与 SandboxRunner 适配层后仍需跑反应堆 mvn verify 与 Compose E2E 复验）：按 contracts/rule-schema.md 兼容 R15 键与别名，严格 INFRA_ERROR→FAILED→PENDING_REVIEW→PASSED 分流，零 LLM 调用，reason 中文 ≤1000，PENDING_REVIEW score 为硬规则通过比例 4 位小数或无规则 null。（字段约束见 data-model.md 的 RuleExpectation.requiredKeywords、RuleExpectation.patterns、RuleExpectation.forbiddenKeywords、RuleExpectation.forbiddenPatterns、RuleExpectation.requiredCitations、RuleExpectation.requiredCorpusPaths、RuleExpectation.requiredNumbers、RuleExpectation.refusalExpected、RuleExpectation.minLength、RuleExpectation.expectedArtifact、RuleExpectation.requiresHumanReview、RuleExpectation.expectedTaskStatus、RuleExpectation.taskSuccessRequired、ExpectedArtifact.path、ExpectedArtifact.minBytes、ExpectedArtifact.format、ExpectedArtifact.requiredSections、ExpectedArtifact.requiredFields、RuleTrace.ruleKey、RuleTrace.passed、RuleTrace.detail、RuleEvaluation.verdict、RuleEvaluation.score、RuleEvaluation.reason、RuleEvaluation.evidence、RuleEvaluation.matchingRules、RuleEvaluation.failedRules）
- [X] T024 [P] [US2] 创建 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/evidence/S3EvidenceArchiver.java（S3Client forcePathStyle(true) + UrlConnectionHttpClient 2.40.0，与 005 `S3ObjectStoreImpl` 同口径：上传 evidence/runs/{runId}/{caseId}/{evidenceId}-<name>，putObject metadata sha256，headObject 核对 metadata sha256 与 contentLength，失败重试 2 次仍失败则该题 INFRA_ERROR；Worker 模块不依赖 platform-app）与 domain EvidenceItem/S3EvidenceUpload。（字段约束见 data-model.md 的 EvidenceItem.evidenceId、EvidenceItem.type、EvidenceItem.summary、EvidenceItem.locator、EvidenceItem.objectKey、EvidenceItem.sha256、EvidenceItem.sizeBytes、EvidenceItem.contentType、S3EvidenceUpload.objectKey、S3EvidenceUpload.sha256、S3EvidenceUpload.sizeBytes、S3EvidenceUpload.contentType）
- [X] T025 [P] [US2] 创建 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/executor/RelayBootstrap.java：启动时构建 ChannelTokenRegistry 与 ModelRelayServer(bindHost, port, advertisedHost, registry, new LocalEndpointModelPort()) 并 start()，绑定 activeCheck=() -> !cancelling && !leaseLost，定义 ChannelGrantSpec/ChannelUsage/ActiveRunLease 值对象。（字段约束见 data-model.md 的 ChannelGrantSpec.executionId、ChannelGrantSpec.runId、ChannelGrantSpec.epoch、ChannelGrantSpec.modelSnapshot、ChannelGrantSpec.allowedHosts、ChannelGrantSpec.ttl、ChannelGrantSpec.upstreamTimeout、ChannelGrantSpec.activeCheck、ChannelUsage.calls、ChannelUsage.errorCount、ChannelUsage.promptTokens、ChannelUsage.completionTokens、ChannelUsage.totalTokens、ChannelUsage.lastErrorCode、ActiveRunLease.runId、ActiveRunLease.epoch、ActiveRunLease.workerId、ActiveRunLease.leaseExpiresAt、ActiveRunLease.cancelling、ActiveRunLease.leaseLost）
- [X] T026 [US2] 创建 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/executor/RunCoordinator.java：主循环仅当活跃 ActiveRunLease < 容量时 claim(maxRuns=剩余容量, leaseSeconds)；executionId="ex-"+32位hex；每用例按 007 RuntimeProfileSupport.resolveWallTimeoutSeconds 发一次性 channelToken（ttl=wallTimeout+60，upstreamTimeout=min(120,max(10,wallTimeout-5))）；先读 006 sandbox-runner 源码与 contracts/sandbox-runner-api.md 再调 SandboxRunner.execute（冻结 corpusRev/agentBundle/evalImageDigest/dshVersion/model/runtime/input）；finally 先取 ChannelGrant.usageSnapshot() 再 revoke(token)；判分与 S3 后逐条 POST /results，按 outcome 调 /complete（含空 pendingCaseIds 直接 complete FINISHED）。（字段约束见 data-model.md 的 SandboxExecutionRequest.executionId、SandboxExecutionRequest.epoch、SandboxExecutionRequest.corpusRev、SandboxExecutionRequest.agentBundle、SandboxExecutionRequest.evalImageDigest、SandboxExecutionRequest.dshVersion、SandboxExecutionRequest.model、SandboxExecutionRequest.runtime、SandboxExecutionRequest.input、SandboxExecutionResult.executionId、SandboxExecutionResult.status、SandboxExecutionResult.exitCode、SandboxExecutionResult.oomKilled、SandboxExecutionResult.answerText、SandboxExecutionResult.artifactPaths、SandboxExecutionResult.logPath、SandboxExecutionResult.durationMs、SandboxExecutionResult.imageDigest）
- [X] T027 [US2] 创建 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/executor/OrphanJanitor.java：启动时和每 15s 调 SandboxRunner.cleanupOrphans(activeExecutionIds)；在提交 SandboxRunner.execute 之前先把 executionId 放入并发集合，execute 返回后 finally 移除（防误杀刚启动沙箱）；只按 paper-agent.sandbox=true 标签精确清理，禁用 prune。（字段约束见 data-model.md 的 ActiveRunLease.runId、SandboxExecutionRequest.executionId）
- [X] T028 [US2] 创建 benchmark-worker/src/test/java/org/paperagent/worker/... 单元测试：RuleBasedEvaluator 五态与 decidableCount=0、零 JDBC/MySQL/HikariCP 依赖断言、租约丢失/取消/断点只跑 NOT_RUN、channelToken revoke 与 activeCheck、孤儿巡检保护集不误杀、S3 SHA-256 核对。
- [X] T029 [US2] 在 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/service/RunLeaseMysql84Test.java 用真实 MySQL 8.4 验证并发 claim 恰一成功、过期 epoch 拒写 409 零字段变更、uk_benchmark_runs_creator_idem 唯一约束与 (1,0)→(1,1)→(2,2)→(3,3)→超限收尾序列。

**Checkpoint**: US2 完成并可独立验证

---

## Phase 5: User Story 3 - 列表、详情、进度与派生指标查询 (Priority: P1)

**Purpose**: keyset 分页、单次批量五态聚合、公共 RunView 与 `includeResults=false`

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T030 [US3] 在 BenchmarkRunService/BenchmarkRunRepository 实现 GET /api/v1/admin/benchmark-runs：agentKey/benchmarkSuiteId/modelDeploymentId/status 筛选、limit 1..200 与非法 status/limit/cursor → 422、Base64URL JSON keyset 游标 (created_at < ?) OR (created_at = ? AND id < ?) 配合 ORDER BY created_at DESC,id DESC；列表 SQL 明确不 SELECT frozen_manifest_json，返回 CursorPage。（字段约束见 data-model.md 的 CursorPage.items、CursorPage.nextCursor、RunView.id、RunView.runId）
- [X] T031 [US3] 从 specs/008-benchmark-run-execution/verification-assets/java-preview/org/paperagent/platform/service/BenchmarkRunMetrics.java 拷入指标计算器到 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/（纯逻辑与单测已预验 5/5 通过；Wave 2b 拷入后接入单次 GROUP BY run_id, verdict 批量五态聚合，禁止 N+1，并仍需在反应堆 mvn verify 与实库 E2E 复验；公式按 spec.md:96 coverageRate=decidableCount/totalCount、4 位 HALF_UP）。（字段约束见 data-model.md 的 RunOutcomeCounts.PASSED、RunOutcomeCounts.FAILED、RunOutcomeCounts.PENDING_REVIEW、RunOutcomeCounts.INFRA_ERROR、RunOutcomeCounts.NOT_RUN、RunMetrics.totalCount、RunMetrics.executedCount、RunMetrics.decidableCount、RunMetrics.passRate、RunMetrics.coverageRate、RunMetrics.outcomeCounts）
- [X] T032 [US3] 创建 domain/RunView.java、domain/CaseResult.java 与 BenchmarkRunService 公共运行对象组装器，实现 GET /api/v1/admin/benchmark-runs/{id}：默认含 frozenManifest/runtimeProfile/comparisonScope/resultsIncluded=true 与按 suite.benchmarkCaseIds 排序的完整 caseResults，`?includeResults=false` 返回 caseResults:[] 且 resultsIncluded=false 不查 evidence_json；模型展示字段与 UNPINNED 提示齐备；未知 id 404 BENCHMARK_RUN_NOT_FOUND。（字段约束见 data-model.md 的 RunView.agentKey、RunView.agentReleaseId、RunView.agentVersion、RunView.benchmarkSuiteId、RunView.suiteVersionId、RunView.modelDeploymentId、RunView.modelLabel、RunView.modelName、RunView.modelId、RunView.modelProvider、RunView.modelMode、RunView.revisionLabel、RunView.revisionStatus、RunView.modelFingerprint、RunView.unpinnedWarning、RunView.unpinnedWarningMessage、RunView.status、RunView.runPurpose、RunView.corpusRev、RunView.comparisonScopeKey、RunView.evaluatorVersionId、RunView.runtimeProfileDigest、RunView.epoch、RunView.createdAt、RunView.startedAt、RunView.finishedAt、RunView.totalCount、RunView.executedCount、RunView.decidableCount、RunView.passRate、RunView.coverageRate、RunView.outcomeCounts、RunView.caseResults、RunView.resultsIncluded、RunView.frozenManifest、RunView.runtimeProfile、RunView.comparisonScope、RunView.rerunOfRunId、CaseResult.resultId、CaseResult.id、CaseResult.benchmarkCaseId、CaseResult.caseId、CaseResult.caseKey、CaseResult.title、CaseResult.caseType、CaseResult.verdict、CaseResult.autoVerdict、CaseResult.score、CaseResult.durationMs、CaseResult.reason、CaseResult.evidence、CaseResult.reviewNote、CaseResult.reviewedBy、CaseResult.reviewedAt）
- [X] T033 [US3] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/BenchmarkRunQueryApiTest.java：覆盖筛选/非法 422/游标稳定排序、单次聚合无 N+1、五态口径与 decidableCount=0 的 passRate=null、includeResults=false 与 404、UNPINNED 警告字段。

**Checkpoint**: US3 完成并可独立验证

---

## Phase 6: User Story 4 - 取消、部分结果保留与按原配置复跑 (Priority: P2)

**Purpose**: 取消状态机与兜底、复跑清单复制与依赖失效 409

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T034 [US4] 在 BenchmarkRunService 实现 POST /api/v1/admin/benchmark-runs/{id}/cancel：事务内 FOR UPDATE 按状态裁决（QUEUED→CANCELLED 写 finished_at 清租约、RUNNING→CANCELLING 写 updated_at=now、CANCELLING/终态幂等 200 不改 updated_at 与结果），未知 id 404。（字段约束见 data-model.md 的 BenchmarkRun.status、BenchmarkRun.finishedAt、BenchmarkRun.leaseOwner、BenchmarkRun.leaseExpiresAt、BenchmarkRun.updatedAt）
- [X] T035 [US4] 在 BenchmarkRunService 实现 POST /api/v1/admin/benchmark-runs/{id}/rerun：依赖预检（冻结 corpusRev 快照含 index.md、模型部署存在且 enabled/LOCAL_ENDPOINT/SSRF 白名单、agentReleaseId 发布仍存在、agent.evalImageDigest 非空），缺失抛 ApiException(409, REPLAY_DEPENDENCY_UNAVAILABLE) 附 extensions.missingDependencies 输出 ApiProblem；通过后同事务插入新运行（仅顶层 runId 改新值复制清单、rerun_of_run_id=原 id、epoch=1、attempt=0）与全新 NOT_RUN 结果行；支持可选 idempotencyKey 幂等。（字段约束见 data-model.md 的 ApiProblem.status、ApiProblem.code、ApiProblem.title、ApiProblem.detail、ApiProblem.requestId、ApiProblem.missingDependencies、MissingDependency.type、MissingDependency.id、MissingDependency.reason、BenchmarkRun.rerunOfRunId、BenchmarkRun.frozenManifestJson、BenchmarkRun.epoch、BenchmarkRun.attempt）
- [X] T036 [US4] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/BenchmarkRunCancelRerunApiTest.java：覆盖取消幂等、CANCELLED 保留已提交结果与 NOT_RUN、CANCELLING 兜底超时、复跑清单仅顶层 runId 不同与依赖失效 409 missingDependencies 无僵尸行。

**Checkpoint**: US4 完成并可独立验证

---

## Phase 7: User Story 5 - 最小人工复核与证据原文查看 (Priority: P2)

**Purpose**: 一次锁定人工复核驱动 `REVIEW_REQUIRED→COMPLETED`，证据原文按归属读取

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T037 [US5] 在 BenchmarkRunService 实现 PUT /api/v1/admin/benchmark-runs/{id}/results/{resultId}/review：ReviewRequest 校验、FOR UPDATE 锁运行行、run.status ∈ (RUNNING,REVIEW_REQUIRED) 且行 verdict=PENDING_REVIEW/reviewed_at IS NULL、条件 UPDATE 影响行数==1（并发恰一成功）、不动 auto_verdict/reason/score；REVIEW_REQUIRED 下清零同事务转 COMPLETED 写 finished_at；返回 ReviewResponse {result, run}。（字段约束见 data-model.md 的 ReviewRequest.verdict、ReviewRequest.reason、ReviewResponse.result、ReviewResponse.run、BenchmarkResult.verdict、BenchmarkResult.autoVerdict、BenchmarkResult.reason、BenchmarkResult.reviewedBy、BenchmarkResult.reviewedAt、BenchmarkResult.reviewNote、BenchmarkRun.status、BenchmarkRun.finishedAt）
- [X] T038 [US5] 在 BenchmarkRunService 实现 GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}：三 ID 归属校验与 objectKey 前缀 "evidence/runs/"+runId+"/" 校验，经 ObjectProvider<S3ObjectStore> 可选注入调 `store.get(objectKey)` 获取 `StoredObject(bytes, contentType, sha256, size)`（005 实现已做大小/SHA-256 校验；捕获 StorageObjectNotFoundException/StorageIntegrityException/InvalidObjectKeyException → 404 不抛 500），内联证据返回 JSON；响应带 X-Paper-Agent-Evidence-Sha256 与安全 Content-Disposition。（字段约束见 data-model.md 的 EvidenceItem.objectKey、EvidenceItem.sha256、EvidenceItem.contentType、EvidenceItem.sizeBytes）
- [X] T039 [US5] 创建 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/BenchmarkRunReviewEvidenceApiTest.java：覆盖非 PENDING_REVIEW 409、并发复核恰一成功、auto_verdict 保留、最后一条复核转 COMPLETED、各操作前后 SELECT frozen_manifest_json 哈希完全不变、证据越权/缺失 404 与响应头。

**Checkpoint**: US5 完成并可独立验证

---

## Phase 8: User Story 6 - 维护台「评测运行」真实数据流接入 (Priority: P2)

**Purpose**: 代理白名单与前端真实数据源、轮询/复核/证据/取消/复跑，消除内存假运行

**Independent Test**: 仅凭本阶段实现（加上 Foundational 基座）即可按对应 UC 的 API 或插件测试独立验证；不依赖后续用户故事。

- [X] T040 [P] [US6] 修改 packages/dsh-benchmark/index.js：PLATFORM_PROXY_PATHS 追加 "/benchmark-runs"，allowedProxyPath 拒绝 ..、反斜杠与 %2e/%2f/%5c 编码穿越，保留 connection.requestRejection 与 1 MiB 限制。
- [X] T041 [P] [US6] 修改 packages/dsh-benchmark/src/client/benchmark-data.js：新增 adaptPlatformRun/adaptPlatformResult/formatResultVerdict，校准 computeRunMetrics 为五态口径与 decidableCount=PASSED+FAILED，后端 0–1 小数或 null 格式化（null→"—"，非 null→(x*100).toFixed(1)+"%"）；复用 formatRunStatus 7 态。（字段约束见 data-model.md 的 RunView.passRate、RunView.coverageRate、RunOutcomeCounts.PASSED、RunOutcomeCounts.FAILED、CaseResult.verdict）
- [X] T042 [US6] 修改 packages/dsh-benchmark/src/client/benchmark-console.js 的 refreshPlatformData 与 modelDeployments state（补 setModelDeployments/adaptPlatformModelDeployment）：真实拉取 agents、agents/{agentKey}/releases、model-deployments?enabled=true、benchmark-runs?limit=50；评测集过滤 versionNo>0 && status!=="DRAFT" && purpose==="REGRESSION"、模型过滤 enabled!==false && modelMode==="LOCAL_ENDPOINT"、UNPINNED 徽标与三处中文空态指引；新增 loadRuns 刷新与轮询不闪白屏。（字段约束见 data-model.md 的 RunView.status、RunView.modelMode、RunView.revisionStatus、RunView.unpinnedWarning、RunView.unpinnedWarningMessage）
- [X] T043 [US6] 修改 packages/dsh-benchmark/src/client/benchmark-console.js 的 NewRunModal 与 handleCreateRun：发布版本 value 用真实 releaseId 显示 version·releaseId；删除 md-demo-standard 兜底；弹窗级 idempotencyKey 防连点；handleCreateRun 改为 POST /paper-agent-platform/benchmark-runs（body 仅 4 字段），202/200 后 loadRuns() 并选中 id||runId，422/409 展示 problem+json code+detail 与 missingDependencies，绝不生成 RUN-2413。（字段约束见 data-model.md 的 CreateRunRequest.agentReleaseId、CreateRunRequest.modelDeploymentId、CreateRunRequest.benchmarkSuiteId、CreateRunRequest.idempotencyKey）
- [X] T044 [US6] 修改 packages/dsh-benchmark/src/client/benchmark-console.js 的 renderModal(modal.type==="run")、handleCancelRun/handleRerun/handleManualReview 与轮询 effect：详情展示冻结配置摘要（frozenManifest/comparisonScopeKey/runtimeProfileDigest/evaluatorVersionId/rerunOfRunId）/outcomeCounts/caseResults、证据查看、PENDING_REVIEW 行理由输入框与复核按钮（草稿 state map keyed by resultId 不被轮询冲掉）、QUEUED/RUNNING 取消与 CANCELLING 禁用、按原配置复跑与 409 missingDependencies；仅 runs 页签有活跃运行时 3s 轮询并在切离/无活跃/卸载时清理 timer；结果与对照页签保持 R17/R18 提示不伪造基线。（字段约束见 data-model.md 的 CaseResult.evidence、CaseResult.resultId、CaseResult.reviewNote、RunView.rerunOfRunId、RunView.frozenManifest、RunView.comparisonScopeKey、RunView.runtimeProfileDigest、RunView.evaluatorVersionId）
- [X] T045 [US6] 在 packages/dsh-benchmark/tests/plugin.test.mjs 按 contracts/frontend-run-contract.md §5 更新与新增用例（代理白名单与编码穿越 404 fetchImpl 0 次、下拉真实来源/空态、POST 202/200/422/409、passRate:null→"—" 与 0.75→"75.0%"、条件轮询与 timer 清理、复核按钮条件渲染与 409、草稿保留、证据查看；改写 840–1143 行依赖 seedDemoData/RUN-2413/md-demo-* 的断言为真实接口行为，不删测试文件不放宽安全断言），并运行 npm run build && npm run check && node --test tests/plugin.test.mjs。

**Checkpoint**: US6 完成并可独立验证

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: E2E 编排、model-stub、fixture、迁移场景 A 与全量验收

- [X] T046 [P] 从 specs/008-benchmark-run-execution/verification-assets/model-stub-server.mjs 原样复制为 deploy/compose/model-stub/server.mjs（资产已通过 node --test 8/8 自测；Wave 2b 仍需在 Compose 内复验；只接 paper-agent-platform-net，接口契约见 contracts/compose-eval.md §1）。
- [X] T047 [P] 创建 deploy/compose/docker-compose.eval.yml（不改 005 的 docker-compose.yml）：name: paper-agent-bench、platform-app override env、model-stub 服务与 healthcheck、benchmark-worker 双网+sandbox-net 别名 model-relay、无 ports、挂 docker.sock 与 /corpora:ro、group_add 1001；用 docker compose -f docker-compose.yml -f docker-compose.eval.yml config 验证网络合并合法。
- [X] T048 [P] 创建 deploy/scripts/seed-eval-fixtures.py：调用已验证的 specs/008-benchmark-run-execution/verification-assets/ReleaseFixtureTool.java（keygen/write-manifest/sign，ES384 P-384、CanonicalJson + SHA384withECDSAinP1363Format、contractVersion 默认 "1.0"、signingKeyId=release-key-2026，公钥 Base64 X.509 DER 写入 .env 的 PAPER_AGENT_RELEASE_KEY_2026）登记签名 release，再登记 LOCAL_ENDPOINT 模型快照（http://model-stub:18099/v1）、4 类 APPROVED 用例与 REGRESSION 已发布评测集，并配置 /__admin/behavior。
- [X] T049 [P] 创建 deploy/scripts/verify-migrations.py：复跑 005 迁移场景 A（V001+V002 老库预置数据 → V003），字段级比对旧数据 100% 不变、12 表/0 FK、uk_benchmark_runs_creator_idem 与 idx_benchmark_runs_lease 存在。
- [X] T050 全量复跑 source /home/shenan/.local/tools/env.sh && mvn -f services/benchmark-platform/pom.xml verify 与 cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs，确认既有断言全绿。
- [X] T051 按 contracts/compose-eval.md §3 起全栈（-p paper-agent-bench，本地 .env 不入库），检查 /actuator/health UP、12 表/0 FK、V003 成功、S3 桶就绪、model-stub healthy、Worker relay 在 sandbox-net 别名可解析，并执行 verify-migrations.py 与 Redis 停机 60s 降级验证。
- [X] T052 按 verification-plan.md §2 逐项执行 UC-01～UC-07 与故障注入（Worker kill -9 重领、旧 epoch 迟到 409、超时/OOM/上游故障、取消/复跑/依赖失效、并发复核、权限与代理边界），记录实测证据。
- [X] T053 按 verification-plan.md §3–§5 在真实 DSH Web 0.2.2-rc.5（--profile web，DSH_HOME 非 /tmp，chromium --headless）完成真实入口闭环与 SC-001～SC-005 指标实测，填写验证记录并确认无沙箱残留、grokcli-2api* 未受影响、无凭据泄露。

**Checkpoint**: 全量验收完成，按 verification-plan.md 填写实测记录

---

## FR / SC → Task IDs 覆盖矩阵

| Requirement | Task IDs |
| --- | --- |
| FR-001 | T012, T013, T014, T015, T016 |
| FR-002 | T013, T016 |
| FR-003 | T015, T016 |
| FR-004 | T030, T031, T032, T033 |
| FR-005 | T031, T033, T041 |
| FR-006 | T006, T028, T029, T040, T045, T052 |
| FR-007 | T018, T019, T020, T021, T028, T029, T052 |
| FR-008 | T018, T019, T026, T027, T028, T029, T052 |
| FR-009 | T022, T034, T036, T052 |
| FR-010 | T035, T036, T052 |
| FR-011 | T023, T024, T026, T028, T038, T039, T052 |
| FR-012 | T037, T039, T040, T041, T042, T043, T044, T045, T052, T053 |
| SC-001 | T051, T052, T053 |
| SC-002 | T023, T031, T033, T041, T045, T052 |
| SC-003 | T008, T009, T016, T028, T029, T033, T036, T039, T045, T050 |
| SC-004 | T027, T051, T052, T053 |
| SC-005 | T030, T031, T032, T051, T053 |

FR-001～FR-012 与 SC-001～SC-005 覆盖率 **100%**。

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 Setup** → **Phase 2 Foundational**（阻塞全部故事）：数据库协调列、Worker 鉴权、错误处理与 Repository 先行。
- **US1（P1，MVP）**：依赖 Foundational；`POST /benchmark-runs` 可独立验收（无 Worker 时停 `QUEUED`）。
- **US2（P1）**：依赖 Foundational 与 US1 的冻结清单契约；实现 Worker 内部接口、判分与 S3 归档。
- **US3（P1）**：依赖 Foundational 与 US1 的结果预插；实现列表/详情/聚合。
- **US4（P2）**：依赖 US1 清单复制语义与 US2 兜底逻辑；实现取消/复跑。
- **US5（P2）**：依赖 US1/US3 结果对象与 US2 证据上传；实现复核与证据读取。
- **US6（P2）**：依赖 US1～US5 全部接口契约稳定；实现插件真实数据流。
- **Phase 9 Polish**：依赖所有故事完成；E2E 编排与验收。

### Parallel Opportunities

- Phase 1 的 T001–T005 与 Phase 2 的 T006/T007 为 `[P]`（文件互不重叠）。
- US2 的 T023（判分器）、T024（S3 归档）、T025（relay 引导）为 `[P]`（不同文件、无前置依赖）。
- US6 的 T040（`index.js`）、T041（`benchmark-data.js`）为 `[P]`。
- Phase 9 的 T046–T049（`model-stub`、compose override、fixture、迁移脚本）为 `[P]`。

### Parallel Example: US2

```text
T023 [P] [US2] RuleBasedEvaluator + RuleExpectation/ExpectedArtifact/RuleTrace/RuleEvaluation
T024 [P] [US2] S3EvidenceArchiver + EvidenceItem/S3EvidenceUpload
T025 [P] [US2] RelayBootstrap + ChannelGrantSpec/ChannelUsage/ActiveRunLease
```

## Implementation Strategy

### MVP First (US1 + US2 + US3)

1. 完成 Phase 1 Setup 与 Phase 2 Foundational（阻塞项）。
2. 完成 US1：真实提交、准入、幂等、冻结清单与预插 `NOT_RUN`。
3. 完成 US2 + US3：Worker 租约/判分/证据与列表详情指标；**STOP and VALIDATE**（UC-01、UC-02 API 级与 UC-05）。
4. 增量交付 US4（取消/复跑）、US5（复核/证据读取）、US6（维护台真实化），最后 Phase 9 全栈 E2E 与 SC-001～SC-005。

### Notes

- 本轮（Wave 1）只产出规划与设计产物；所有任务将在 Wave 2b 由 `$speckit-implement` 执行。
- 实施前先读 006 的 `services/benchmark-platform/sandbox-runner` 与 `specs/006-docker-sandbox-isolation/contracts/sandbox-runner-api.md`、007 的 `services/benchmark-platform/model-channel` 与 `specs/007-model-deployment-scope/contracts/model-channel-api.md`、005 的 `S3ObjectStore` 与 `specs/005-mysql-compose-deploy/contracts/storage-api.md` 对齐精确构造器/方法签名。
- 不得修改 `vendor/dsh/`、`openspec/**`、`breakdown.md`、`docs/**`、`.specify/feature.json`；不得 `git add/commit/push`。
- 安全红线：Worker 不直连 MySQL；`frozen_manifest_json` 只在 INSERT 出现；不打印凭据；不执行任何 `prune` 或 `compose down -v`。

---

## 实施与验证记录（2026-12-24 实测回填）

以上 53 项任务所定义的交付行为已全部实现并完成自动化、真实 MySQL 8.4、Compose 沙箱与维护台真实浏览器验证。验证依据见 [verification-report.md](./verification-report.md)、[backend-verification-report.md](./backend-verification-report.md)、[frontend-verification-report.md](./frontend-verification-report.md)、[verification-plan.md](./verification-plan.md)（§2/§3 已回填实测结果）。

**文件/类名组织说明（透明披露，行为与验收口径未缩减）**：实施时部分规划中的拆分辅助类与同组测试方法按内聚原则合并落盘，未新增空壳占位类；对应关系如下：

- **T004**：`application.yml` 与 `src/main/resources/application-test.yml`（位于 main resources 下，本仓库既有位置）均已追加 `paper-agent.worker.max-attempts/lease-seconds`、`paper-agent.run.cancel-fallback-*` 等属性。
- **T009 / T029（真库测试基类与 `RunLeaseMysql84Test`）**：合并为自包含的 `platform-app/src/test/java/org/paperagent/platform/integration/BenchmarkRunMySqlIntegrationTest.java`（自建随机回环端口 `mysql:8.4` 临时容器、测完移除；验证 V003 6 列 2 索引、12 表/0 FK、并发同键创建与并发 `claim`），与 005 既有 `MySql84IntegrationTest` 并存。
- **T016 / T033 / T036 / T039（四个分场景测试类）**：合并到 `BenchmarkRunApiTest.java`（6 个测试方法覆盖 UC-01 准入幂等、UC-05 租约代次与超限收尾、UC-06 并发复核与清单不变、UC-03 取消/复跑/依赖缺失、分页游标与参数 422/UC-07、证据接口归属/内联回读/越前缀 404）及 `BenchmarkRunWorkerDisabledApiTest.java`（token 未配置时 `503 WORKER_API_DISABLED`）。
- **T017–T021（`RunLeaseService` 与拆分 DTO 文件）**：实现于 `BenchmarkRunService`（`claim`/`doClaimInTransaction`、`heartbeat`、`submitResults`、`complete`）与 `InternalExecutorController`，请求/响应 record 定义在 `domain/RunSummary.java` 中（`ClaimRequest`/`ClaimResponse`/`ClaimedRun`/`HeartbeatRequest`/`HeartbeatResponse`/`ResultSubmitRequest`/`ResultSubmitResponse`/`CompleteRequest`/`CompleteResponse`）。
- **T024（`S3EvidenceArchiver`）**：实现于 `org.paperagent.worker.WorkerS3EvidenceUploader`（`EvidenceUploader` 接口实现，SeaweedFS 兼容配置、`evidence/runs/` 前缀限制与 SHA-256 校验）。
- **T025–T027（`RelayBootstrap`/`RunCoordinator`/`OrphanJanitor`）**：合并到 `BenchmarkWorkerMain`（内嵌 `ModelRelayServer` 8317 与依赖装配）、`WorkerScheduler`（周期轮询 `scheduleWithFixedDelay`、心跳与取消感知、`sweepOrphansSafely` 15s 周期与启动孤儿清理）与 `WorkerRunExecutor`（`ActiveRunLease` 追踪、`pendingCaseIds` 断点只跑 `NOT_RUN`、token 用后吊销、按结果回写/取消/代次丢失停止）。单元测试位于 `benchmark-worker`（28 项通过）并在全栈 `kill -9`（SC-004）实测中验证。
- **T028**：`RuleBasedEvaluatorTest`（10 项）覆盖五态与口径；Worker 无 JDBC/MySQL/Hikari 既经 `dependency:tree` 核验，也由 `WorkerOrchestrationTest.workerClasspathHasNoJdbcDriverMysqlOrHikariDependencies` 在测试运行期断言类路径不存在。
- **T049**：`deploy/scripts/verify-migrations.py` 为 005 已交付脚本，按要求未改写；直接复跑 `--scenario a`（V001+V002→V003，123 字段 0 差异、12 表/0 FK）与 `--scenario b`（H2 样本导入带 V003 的 MySQL 并发布新版本）均 PASS；两个索引名（`uk_benchmark_runs_creator_idem` 唯一、`idx_benchmark_runs_lease` 非唯一）由 `SchemaContractTest` 与 `BenchmarkRunMySqlIntegrationTest` 显式断言。
