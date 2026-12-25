# Tasks: ARSI 候选评测接入（R05）

**Input**: Design documents from `/specs/010-rsi-candidate-evaluation/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)
**Tests**: 010 `spec.md` 明确要求 JUnit 5 单测/集成测试、真实 Docker IT、Node 单测、ARSI Spike 与 UC-01～UC-07 真实沙箱验收，故各阶段均含测试任务。

## User Story 与 FR 映射（与 [plan.md](./plan.md) 一致）

| Story | 名称 | 优先级 | 覆盖 FR |
| --- | --- | --- | --- |
| US1 | 基线行为 Prompt 与镜像/签名发布一致 | P1 | FR-001, FR-002 |
| US2 | 动态精确 Target 与候选差异双检 | P1 | FR-003 |
| US3 | 平台 Bundle 上传硬复核与内容寻址 | P1 | FR-004 |
| US4 | Worker 解包只读覆盖挂载与归因可核验 | P1 | FR-005, FR-006 |
| US5 | 真实 evaluator.paper-benchmark 与 Measurement 闭环 | P1 | FR-008, FR-009, FR-010, FR-011 |
| US6 | ARSI Recipe/Proposer/Spike 与验收 | P1 | FR-007, FR-012 |

**字段约束引用规则**：`data-model.md` 中列明的 `Entity.field` 约束均在至少一个实现任务（非纯测试任务）中显式引用；任务描述不重复抄写约束值，以 `data-model.md` 为唯一权威。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 工具链、R04 前置依赖检查、基线行为 Prompt 与部署配置骨架

- [ ] T001 [P] R04 前置依赖检查：核对 specs/009-rsi-splits-evidence-isolation/spec.md §2.1 的 GET /internal/v1/rsi/experiments/{id}、POST .../rounds、POST /internal/v1/rsi/runs、GET /internal/v1/rsi/runs/{runId}、GET .../evidence/{evidenceId} 及 rsitok/503 RSI_TOKEN_AUTH_DISABLED 语义已落盘并冒烟通过（依赖点见 plan.md）
- [ ] T002 [P] 锁定 ARSI 791be8e7 导出键实测：用 Node 24.22.1 动态 import 核对 workers/rsi/.upstream/arsi-source/dist/src/index.js、dist/src/contracts/index.js、dist/src/shared/json.js 的导出列表与 plan.md §导入路径一致
- [ ] T003 [P] 新增 services/agents/paper-agent/bundle/plugins/paper-instructions/prompts/paper-behavior.md 并修改 services/agents/paper-agent/bundle/plugins/paper-instructions/index.js 注册 paper-agent:behavior section（order 3310、interpolate:false）；在 services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py 增加 prompts/paper-behavior.md/AGENTS.md/skills/ 存在断言
- [ ] T004 [P] 修改 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/storage/S3ObjectStoreImpl.java 的 ALLOWED_PREFIXES 增 rsi/base-bundles/ 与 rsi/bundles/ 并补单测（research.md C3）
- [ ] T005 [P] 新增 deploy/scripts/prepare-rsi-baseline.py 与更新 deploy/compose/.env.example：基线组装/离线镜像/三方摘要断言/规范 zip 上传/ES384 签名登记，补齐 BUNDLE_STORE_HOST_DIR、PAPER_AGENT_RSI_TOKEN_SECRET、OPTIMIZER_*、RSI_PROBE_MODEL_ID（密钥只从 .env 注入）

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 跨语言摘要、归因采集脚本与 Compose 环境；**所有用户故事开始前必须完成**

- [ ] T006 新增 services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/BundleDigestUtil.java（computeBundleDigest(Path) 与 Map 重载），SandboxRunner.computeBundleDigest 委托之；services/benchmark-platform/platform-app/pom.xml 增加 org.paperagent:sandbox-runner 依赖；加跨语言单测与 prepare-bundle.py --digest-only 一致
- [ ] T007 [P] 新增 services/benchmark-platform/sandbox-runner/docker/bundle-attribution.mjs 并修改 services/benchmark-platform/sandbox-runner/docker/entrypoint.sh 与 services/benchmark-platform/sandbox-runner/docker/Dockerfile：MODE=dsh 启动 DSH 前写 /workspace/run/bundle-attribution.json（paperBehaviorSha256/indexJsSha256/containerBundleDigest）
- [ ] T008 [P] 修改 services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxExecutionRequest.java（AgentBundle 增第 4 字段 hostBindSource + 三参数兼容构造器）、SandboxExecutionResult.java（增 bundleAttribution + 兼容构造器）、SandboxRunnerConfig.java（增 bundleStoreHostDir 与 BUNDLE_STORE_HOST_DIR）
- [ ] T009 [P] 新增 workers/rsi/digest.mjs（computeBundleDigest JS 纯函数 + 规范 zip 打包：路径字典序、mtime 1980-01-01T00:00:00Z、0644）与 workers/rsi/test/digest-zip.test.mjs（与 Java/Python 摘要对齐，data-model.md 的 NormalizedFileMap.bytes）
- [ ] T010 [P] 修改 deploy/compose/docker-compose.eval.yml 与 services/benchmark-platform/benchmark-worker/Dockerfile：常规与 RSI Worker 均增 BUNDLE_STORE_DIR/BUNDLE_STORE_HOST_DIR/WORKER_BUNDLE_CACHE_MAX 与宿主目录 bind mount，按 contracts/compose-rsi.md
- [ ] T011 [P] 修改 deploy/compose/model-stub/server.mjs：仅对专用 modelId（RSI_PROBE_MODEL_ID 默认 rsi-behavior-probe）增加 matchSystemPromptContains 规则，BEHAVIOR_DIRECTIVE_ALPHA_9 → [ALPHA_9_APPLIED]，保证 frozen-model 默认行为逐字节不变

**Checkpoint**: Foundation ready - user story implementation can now begin in parallel

---

## Phase 3: User Story 1 - 基线行为 Prompt 与镜像/签名发布一致 (Priority: P1) 🎯 MVP

**Goal**: 基线双 section 加载、interpolate:false、基线镜像与发布摘要五点一致

**Independent Test**: 收集型 ctx.systemPrompt.section 单测 + prepare-rsi-baseline.py 三方摘要断言与发布登记成功

- [ ] T012 [P] [US1] 新增 workers/rsi/test/baseline-prompt.test.mjs：用收集型 ctx.systemPrompt.section 调用 services/agents/paper-agent/bundle/plugins/paper-instructions/index.js，断言双 section 顺序 3300/3310、interpolate:false 与 ${process.env.PAPER_AGENT_TEST_SECRET} 字面量未展开（UC-01 第 ⑩）
- [ ] T013 [US1] 按 quickstart.md §1 离线构建基线镜像（DSH_INSTALL_SOURCE=/home/shenan/.local/tools/dsh-0.2.2-rc.5）并执行 deploy/scripts/prepare-rsi-baseline.py：断言 prepare-bundle.py --digest-only == 镜像 label paper-agent.bundle-digest == 基线 zip 摘要，并用 ES384 签名登记 baseReleaseId，输出 baseBundleDigest/evalImageDigest

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 4: User Story 2 - 动态精确 Target 与候选差异双检 (Priority: P1)

**Goal**: 按 targetScope 精确展开单文件白名单，独立二次校验候选全文件集

**Independent Test**: node --test workers/rsi/test/target.test.mjs 覆盖 UC-01 全部 11 组输入

- [ ] T014 [P] [US2] 新增 workers/rsi/target.mjs：buildTargetSchema / verifyCandidateDiff / targetSpec 派生，严格按 contracts/rsi-target-contract.md 补齐 schemaVersion/id/description、按 path 排序、protected 全覆盖，判定顺序命中 data-model.md 的 TargetSpec.allowedPaths、TargetSpec.protectedPatterns、TargetSpec.maxChangedFiles、TargetSpec.maxChangedBytes、CandidateDiff.reasonCode 与 CandidateDiff.diff
- [ ] T015 [P] [US2] 新增 workers/rsi/test/target.test.mjs：覆盖 UC-01 的 11 组输入（纯 Prompt/指定 Skill/未授权 Skill/index.js/AGENTS.md/超文件数/65537 字节/增删/mode 变化/${...} 字面量/不存在 Skill），断言精确 reasonCode 与 violatedPaths
- [ ] T016 [US2] 新增 workers/rsi/recipe-generator.mjs：按 R04 GET /internal/v1/rsi/experiments/{id} 的 targetScope 与 baselineTree 生成实验专属 target.yaml/recipe.yaml，并在 proposer editConstraints 中传 allowedPaths/maxChangedFiles/maxChangedBytes（data-model.md 的 TargetSpec.allowedPaths）

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 5: User Story 3 - 平台 Bundle 上传硬复核与内容寻址 (Priority: P1)

**Goal**: 平台独立复核 zip 安全、保护文件、白名单与单轮限额，内容寻址幂等存 S3

**Independent Test**: RsiBundleServiceTest + 真实 MySQL 8.4/S3 下 UC-02 全部 9 组请求

- [ ] T017 [P] [US3] 新增 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/storage/BundleZipSupport.java：zip 条目安全校验（穿越/反斜杠/绝对路径/盘符/空段/重复/软链接/私有状态目录/敏感文件名）、大小与条目限额、规范重打包
- [ ] T018 [P] [US3] 新增 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiBundleService.java：loadBaseBundleTree + 服务端复核顺序 + BundleDigestUtil 计算 + S3 rsi/bundles/<digest>.zip 幂等存储（data-model.md 的 agent.bundleArtifact 与 S3 对象布局）
- [ ] T019 [US3] 新增 services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/InternalRsiBundleController.java：POST /internal/v1/rsi/bundles multipart 契约（contracts/rsi-bundles-api.md），并在 services/benchmark-platform/platform-app/src/main/resources/application.yml 与 application-test.yml 追加 32MB multipart 与 bundle 限额配置
- [ ] T020 [US3] 与 R04 协同细化候选运行受理：services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/RsiRunService.java 与 FrozenManifestBuilder.java 校验 S3 rsi/bundles/<bundleDigest>.zip 存在（否则 422 BUNDLE_ARTIFACT_MISSING 不建 QUEUED 行），同步 specs/009-rsi-splits-evidence-isolation/contracts/rsi-frozen-manifest.schema.json 的可选 agent.bundleArtifact（按 contracts/rsi-frozen-manifest-agent-extension.schema.json，008 schemaVersion:1 不改）
- [ ] T021 [US3] 新增 services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/service/RsiBundleServiceTest.java：UC-02 全部 201/200/422/403/503 与失败请求 S3 零脏对象、跨语言摘要一致、真实 MySQL 8.4 集成测试

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 6: User Story 4 - Worker 解包只读覆盖挂载与归因可核验 (Priority: P1)

**Goal**: 候选经 Worker 核验后只读 bind 覆盖进沙箱，归因回到 SandboxExecutionResult 与 ATTRIBUTION 证据

**Independent Test**: SandboxRunnerDockerIT + WorkerBundleStoreTest + 真实沙箱 UC-03/UC-04

- [ ] T022 [P] [US4] 修改 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/WorkerConfig.java（BUNDLE_STORE_DIR/BUNDLE_STORE_HOST_DIR/WORKER_BUNDLE_CACHE_MAX）、BenchmarkWorkerMain.java（传 bundleStoreHostDir）与 WorkerS3EvidenceUploader.java（增候选 zip 读方法），按 contracts/compose-rsi.md
- [ ] T023 [US4] 新增 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/WorkerBundleStore.java：S3 下载 zip + 安全解包 + SandboxRunner.computeBundleDigest 核对 + 原子 rename 到 <BUNDLE_STORE_DIR>/<digest> + 只读 + LRU 引用计数（data-model.md 的 S3 对象布局）
- [ ] T024 [US4] 修改 services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxRunner.java：validate 实现 hostBindSource 三分支校验（本地摘要、跳过镜像 label 相等但保留 evalImageDigest/LOCKED_DSH_VERSION/006 约束、host 目录归属与末级目录名==digest），createArgs 追加 --mount type=bind,source=<hostNorm>,target=/opt/paper-agent-bundle,readonly
- [ ] T025 [US4] 修改 services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxRunner.java 的 runWithSlot：docker cp 后解析 stage/bundle-attribution.json 并合并宿主侧 paperBehaviorSha256/indexJsSha256 到 SandboxExecutionResult.bundleAttribution；扩展 SandboxRunnerDockerIT.java 验证真实 Docker 挂载视图与归因文件
- [ ] T026 [US4] 修改 services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/WorkerRunExecutor.java 与 judge/RuleBasedEvaluator.java：候选分支构造 AgentBundle(...,hostBindSource)，注入归因，追加内联 ev-bundle-attribution 证据项，detectInfra 对 bundleAttributionError 判 INFRA_ERROR（data-model.md 的 ATTRIBUTION.evidenceId、ATTRIBUTION.summary、ATTRIBUTION.locator）
- [ ] T027 [P] [US4] 新增 services/benchmark-platform/benchmark-worker/src/test/java/org/paperagent/worker/WorkerBundleStoreTest.java 与 WorkerRunExecutorRsiTest.java，并扩展 services/benchmark-platform/sandbox-runner/src/test/java/org/paperagent/sandbox/SandboxRunnerValidationTest.java（越界/目录名不符/摘要不符/REGRESSION 兼容）
- [ ] T028 [US4] 真实沙箱验收 UC-03/UC-04：按 quickstart.md §6 跑 H0 与 C1，断言 docker inspect Mounts 的 RW=false、[ALPHA_9_APPLIED] 确定性差异、ATTRIBUTION 摘要三项相等，以及三类越界候选触发沙箱执行次数增量为 0

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 7: User Story 5 - 真实 evaluator.paper-benchmark 与 Measurement 闭环 (Priority: P1)

**Goal**: 实现 contract.agentbench、幂等提交与五态 Measurement，证据隔离零正文泄漏

**Independent Test**: workers/rsi/test/*.test.mjs + 真实沙箱 UC-05/UC-07

- [ ] T029 [P] [US5] 新增 workers/rsi/platform-client.mjs：RSI_RUNNER Bearer HTTP 客户端（超时 15s、瞬断最多重试 3 次、取消传播、绝不打印令牌值）
- [ ] T030 [P] [US5] 新增 workers/rsi/extension/measurement.mjs：按 contracts/measurement-mapping.md 与 data-model.md 组装 Measurement 及全部 TypedArtifact（conditions.fixed、provenance、profile.targetGuard、item details、rsi.evaluation-feedback/v1.checks、rsi.measurement-evidence/v1.entries、metricDefinitionSchema.mapping），全部引用先 putJson 后 typedArtifact
- [ ] T031 [US5] 新增 workers/rsi/extension/bundles.mjs：规范 zip 上传 POST /internal/v1/rsi/bundles 与 POST /internal/v1/rsi/experiments/{id}/rounds 的幂等/409 ROUND_CANDIDATE_CONFLICT 处理（contracts/rsi-bundles-api.md）
- [ ] T032 [US5] 新增 workers/rsi/extension/evaluator.mjs：taskIds 精确匹配推导用途、context.facts + callId 幂等推导轮次（data-model.md 的 rsi-paper-bridge-state.currentRound）、subject 判定与护栏拒绝 Measurement、幂等 POST /runs、轮询终态与取消上抛
- [ ] T033 [US5] 重写 workers/rsi/extension/index.mjs：导出 paperBenchmarkDefinition(agentbenchContract) 与 registerPaperEvaluators(runtime, { agentbenchContract })，按 plan.md §导入路径从 dist/src/index.js、dist/src/contracts/index.js、dist/src/shared/json.js 只读导入
- [ ] T034 [P] [US5] 新增 workers/rsi/test/measurement.test.mjs 与 workers/rsi/test/spike-evaluator.test.mjs：五态映射、证据分级、轮次游标、幂等键、取消抛错、Target 护栏拒绝 Measurement 与 validateMeasurement 单测
- [ ] T035 [US5] 真实沙箱验收 UC-05/UC-07：五态 Measurement 过 validateMeasurement/recordMeasurement、INFRA_ERROR 不进通过率分母、VAL/TEST 零正文与 expectation/rubric 泄漏、同 callId 复用 runId、全 INFRA_ERROR 正常 resolve、abort 3 秒内 reject

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 8: User Story 6 - ARSI Recipe/Proposer/Spike 与验收 (Priority: P1)

**Goal**: 锁定 ARSI 上完成 application.harness + proposer.agent + evaluator 端到端 Spike

**Independent Test**: node workers/rsi/validate.mjs 退出码 0 + node workers/rsi/spike/verify-spike.mjs + UC-06

- [ ] T036 [P] [US6] 新增 workers/rsi/proposer.md：基于 791be8e7 的 src/policies/wikiskill/proposer.md 改写，允许修改行为 Prompt 与指定 Skill、delivery: files 直接编辑 candidate/、禁止个案硬编码、支持 no-change、SKILL.md frontmatter 单行带引号 YAML
- [ ] T037 [US6] 更新 workers/rsi/recipe.yaml（application.harness、policy.paper-wikiskill、bindings agent/proposer/evaluator、budget）与 workers/rsi/target.yaml（改为示例模板，移除全目录通配）；新增 workers/rsi/policy/paper-wikiskill/policy.yaml + schemas/config.yaml 与 workers/rsi/policy/paper-spike/policy.yaml + schemas/config.yaml（供 registry.registerPolicy 加载）
- [ ] T038 [US6] 重写 workers/rsi/validate.mjs：删除 createRequire/createBundleSdk，在 .work/validate-<ts>/ 组装完整基线与动态 target.yaml，调 createRuntime + registerOperation(paperBenchmarkDefinition(agentbenchContract)) + Recipe.load，输出 JSON（recipeId/policyId/applicationPlugin/bundleDigest/workspace）
- [ ] T039 [US6] 新增 workers/rsi/spike/verify-spike.mjs：按 quickstart.md §5 验证 application.harness 候选谱系、四类候选、真实 proposer.agent 提议、evaluator 执行与 Measurement 闭环、readEvidence training-summary 证据分级，输出 spike-report.json（如实记录是否使用真实 LLM 优化器）
- [ ] T040 [P] [US6] 更新 workers/rsi/README.md 环境变量与离线步骤；确认根 .gitignore 覆盖 workers/rsi/.work/ 与 workers/rsi/.upstream/
- [ ] T041 [US6] 真实沙箱验收 UC-06：运行 validate.mjs 与 verify-spike.mjs，核对 rsi_rounds、benchmark_runs 与 rsi_experiments.optimizer_resource 落库（优化器而非目标模型），确认沙箱内实际加载候选 Prompt

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: 安全红线、全量回归、真实浏览器与验收报告

- [ ] T042 [P] 静态核对 workers/rsi 自有代码与配置中 createBundleSdk/application.agentbundle 出现次数为 0；git status --short 确认 vendor/dsh 与 workers/rsi/.upstream 无本地补丁；全部新增文件统一 LF 行尾
- [ ] T043 [P] 新增 deploy/scripts/verify-rsi-candidate-e2e.py：汇总 UC-01～UC-07 与 SC-001～SC-005 的机器可读验收报告（quickstart.md §6）
- [ ] T044 按 quickstart.md 全量执行：离线镜像构建与 prepare-rsi-baseline.py、$MVN -f services/benchmark-platform/pom.xml verify（含 SandboxRunnerDockerIT）、node --test workers/rsi/test/*.test.mjs、node workers/rsi/validate.mjs、Spike 脚本与真实沙箱 UC-01～UC-07
- [ ] T045 真实浏览器/维护台验收：打开 DSH Web 0.2.2-rc.5 维护台「反馈与 RSI」「评测运行」页签，F5 刷新后展示真实 RSI 实验、无假数据与采用/回退按钮、评测运行仅 REGRESSION、控制台 0 报错（009 UC-06 零回归）
- [ ] T046 创建并回填 specs/010-rsi-candidate-evaluation/verification-report.md：记录实际执行命令、结果、耗时、待验证项与 008 既有 E2E 回归结论

**Checkpoint**: 本阶段交付可独立验证（按 quickstart.md 对应步骤）

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 Setup**：T001（R04 接口前置）与 T002（ARSI 导出实测）阻塞后续设计与实现；T003–T005 可并行。
- **Phase 2 Foundational**：T006–T011 阻塞全部用户故事；其中 T006 的 Java 摘要工具被 US3/US4 共用，T008 的 DTO 兼容构造器被 006/008 既有测试共用。
- **US1（P1，MVP）**：依赖 Phase 2；完成双 section 与基线发布后可独立验证。
- **US2（P1）**：依赖 Phase 2 与 US1 的基线目录；纯 Node 逻辑可独立单测。
- **US3（P1）**：依赖 Phase 2 与 R04 已落盘的 `/internal/v1/rsi` 拦截器与 `/runs` 受理；与 US2 可并行（通过 `contracts/rsi-bundles-api.md` 约定）。
- **US4（P1）**：依赖 Phase 2、US3 的 S3 bundle 对象与清单 `agent.bundleArtifact` 契约；与 US5 可并行（通过 `contracts/compose-rsi.md` 与 `SandboxExecutionResult.bundleAttribution` 约定）。
- **US5（P1）**：依赖 R04 内部接口、US2 的 `target.mjs`、US3 的 `/bundles`；与 US4 的 Worker 侧可并行（通过 `contracts/measurement-mapping.md` 约定）。
- **US6（P1）**：依赖 US2/US5 与 US3/US4 的真实沙箱；`Recipe.load` 与 `validate.mjs` 可在 US3/US4 完成前先跑通静态部分。
- **Phase 9 Polish**：依赖 US1～US6 全部完成；按 quickstart.md 全量回归并回填 `verification-report.md`。

### Parallel Opportunities（安全文件分组，A/B/C/D/E 互不冲突）

- **A 组：平台 Java + Bundle 接口**（T004, T017–T021, T020 与 R04 协同）：`platform-app/pom.xml`、`storage/S3ObjectStoreImpl.java`、`storage/BundleZipSupport.java`、`service/RsiBundleService.java`、`service/RsiRunService.java`、`service/FrozenManifestBuilder.java`、`web/InternalRsiBundleController.java`、`application*.yml`、平台测试。
- **B 组：sandbox-runner + benchmark-worker + entrypoint**（T007, T008, T022–T027）：`sandbox-runner/**`、`benchmark-worker/**`、`docker/entrypoint.sh`、`docker/bundle-attribution.mjs`、`docker/Dockerfile`。
- **C 组：workers/rsi Node 纯逻辑 Target / 摘要 / zip / 单测**（T009, T014–T016, T029, T030）：`workers/rsi/target.mjs`、`digest.mjs`、`platform-client.mjs`、`recipe-generator.mjs`、`test/*.test.mjs`。
- **D 组：evaluator 桥接 + validate.mjs + proposer.md/Recipe + Spike**（T012, T031–T041, T043）：`workers/rsi/extension/**`、`proposer.md`、`recipe.yaml`、`target.yaml`、`policy/**`、`validate.mjs`、`spike/verify-spike.mjs`、`README.md`。
- **E 组：基线/部署/模型桩**（T003, T005, T010, T011, T013）：`services/agents/paper-agent/bundle/plugins/paper-instructions/**`、`deploy/scripts/prepare-rsi-baseline.py`、`deploy/compose/**`。

**组间接口文件约定（先冻结契约再并行实现）**：

1. `contracts/rsi-bundles-api.md` 与 `contracts/rsi-frozen-manifest-agent-extension.schema.json`：A 组与 D 组（`extension/bundles.mjs`）对齐 multipart 字段、`bundleDigest`、`objectKey`、错误码与 `agent.bundleArtifact`。
2. `data-model.md` §1.1–§1.4 与 `contracts/rsi-target-contract.md`：C 组与 D 组共享 `NormalizedFileMap`/`TargetSpec`/`CandidateDiff` 与 `digest.mjs` 的 `computeBundleDigest`。
3. `contracts/compose-rsi.md` 与 `data-model.md` §4：B 组与 A 组对齐 S3 前缀、`BUNDLE_STORE_HOST_DIR`、`SandboxExecutionResult.bundleAttribution` 与 `ev-bundle-attribution` 证据结构。
4. `contracts/measurement-mapping.md` 与 `contracts/evaluator-paper-benchmark.schema.json`：D 组与 R04 对齐内部接口字段、轮次与 Measurement 引用组装。

### Parallel Example: US4

```text
T022 [P] [US4] WorkerConfig / BenchmarkWorkerMain / WorkerS3EvidenceUploader
T023 [US4] WorkerBundleStore (depends on T022)
T024 [US4] SandboxRunner candidate mount branch
T025 [US4] SandboxRunner attribution parsing + SandboxRunnerDockerIT
T026 [US4] WorkerRunExecutor + RuleBasedEvaluator attribution evidence
T027 [P] [US4] WorkerBundleStoreTest / WorkerRunExecutorRsiTest / SandboxRunnerValidationTest
```

## Implementation Strategy

### MVP First (US1 + US2 + US3 + US4)

1. 完成 Phase 1（含 R04 前置检查）与 Phase 2（阻塞项）。
2. 完成 US1 与 US2：基线双 section 生效、动态 Target 与双检通过 UC-01。
3. 完成 US3 与 US4：平台硬复核、Worker 只读挂载与归因通过 UC-02/UC-03/UC-04；**STOP and VALIDATE**。
4. 增量交付 US5（Evaluator/Measurement）、US6（Recipe/Proposer/Spike），最后 Phase 9 全量验收与 `verification-report.md`。

### Notes

- 本轮（Wave 1）只产出规划与设计产物；所有任务将在 Wave 2b 由 `$speckit-implement` 执行，全部任务初始为 `[ ]`。
- R04 由并行团队交付，T001 必须先确认接口就绪；T020 需与 R04 同步更新 009 的 `rsi-frozen-manifest.schema.json`，不得改动 008 的 `schemaVersion: 1` 文件。
- 安全红线：不写 `vendor/dsh/`、`workers/rsi/.upstream/`、`.specify/feature.json`、`.specify/` 模板/脚本、`checklists/`；不执行任何 git 写操作或 Docker `prune`/`down -v`；密钥只从 `.env` 注入。
