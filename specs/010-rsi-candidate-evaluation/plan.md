# Implementation Plan: ARSI 候选评测接入（R05）

**Branch**: `feature/shenan` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)（`paper-agent-benchmark-platform / R05`）

**Input**: Feature specification from `/specs/010-rsi-candidate-evaluation/spec.md`；关联上游契约 [009 R04](../009-rsi-splits-evidence-isolation/spec.md)、详细设计 [03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)（§4.2 构造 1–4、§6.1、§6.2、§6.4、§6.6）。

## Summary

打通「单候选生成 → 精确 Target 双检 → 平台内容寻址上传 → Worker 解包并只读覆盖挂载进真实沙箱 → 归因核验 → 平台五态结果映射为 ARSI 合法 `rsi.measurement/v1` Measurement」的端到端链路，并在锁定 ARSI 提交 `791be8e7fb9c537e9bf19796a1db289028b24141` 的 `application.harness` / `proposer.agent` / `registry.registerOperation` 上完成 Spike 验收。

技术路线：保持镜像 `evalImageDigest` 与锁定的 DSH `0.2.2-rc.5` 不变，只替换 `/opt/paper-agent-bundle` 资源树；`bundleDigest` 在 Python/Java/JS 三端采用完全一致的规范文件树摘要；候选 zip 由平台独立复核后按内容寻址存 S3；Worker 以 `<BUNDLE_STORE_HOST_DIR>/<digest>` 只读 bind 覆盖挂载；`entrypoint.sh` 在启动 DSH 前写出 `bundle-attribution.json`，经 `SandboxRunner` 的产物收集链路回到 `SandboxExecutionResult.bundleAttribution` 与 `benchmark_results.evidence_json` 的 `ATTRIBUTION` 项。ARSI 侧以 `evaluator.paper-benchmark` 实现 `contract.agentbench`，用 `context.facts` + `callId` 幂等推导轮次并复用 R04 内部运行受理。

多轮 Policy 循环、DEC-05 选择器、Memory/Reflection 与自动独立测试归 R06；本批只提供可被 `Recipe.load` 加载的最小单候选 Policy 骨架/Spike Policy。

## Technical Context

**Language/Version**: Java 21（JDK `/home/shenan/.local/tools/jdk-21.0.13.1+2`，Maven 3.9.16 `/home/shenan/.local/tools/apache-maven-3.9.16/bin/mvn`，settings `/home/shenan/.local/tools/mvn-settings-mirror.xml`）；Python 3.12（WSL 系统 `python3`）；Node `24.22.1`（`/home/shenan/.nvm/versions/node/v24.22.1/bin/node`）；pnpm `11.22.0`（`/home/shenan/.local/pnpm-11.22.0/bin/pnpm`，须显式置于 PATH 首位以覆盖默认 pnpm 12）；Bash/Sh；Docker 原生 Linux（snap Docker 29.10.0、Compose v5.7.2、cgroup v2）；锁定 DSH `0.2.2-rc.5`（离线缓存 `/home/shenan/.local/tools/dsh-0.2.2-rc.5`）；锁定 ARSI `791be8e7fb9c537e9bf19796a1db289028b24141`。

**Primary Dependencies**: 平台 Spring Boot 3（`platform-app`）+ Flyway + MySQL Connector/J + AWS SDK v2.40.0（`s3`、`url-connection-client`）+ `org.paperagent:model-channel` + 新增 `org.paperagent:sandbox-runner` 依赖；`sandbox-runner` 仅依赖 `tools.jackson.core:jackson-databind`（保持纯 Java 轻量模块，无 Spring/Docker SDK 依赖）；`benchmark-worker` 无 JDBC/MySQL/Hikari 依赖，依赖 `model-channel`、`sandbox-runner`、Jackson、AWS SDK v2.40.0；`tools.jackson.databind.JsonNode` 用于清单解析；ARSI 使用 `ajv` 8.20.0、`yaml` ^2.9.1、`@deepseek-ai/cordis` 4.0.2（均已在 `.upstream/arsi-source` 安装并构建）。

**Storage**: MySQL 8.4（12 张业务表、0 物理外键，R05 不新增 Flyway 迁移；复用 `V004` 的 `rsi_rounds.bundle_digest` 与 `benchmark_runs` 既有列）；S3 兼容对象存储 SeaweedFS（`paper-agent-evidence` 桶，新增前缀 `rsi/base-bundles/<bundleDigest>.zip`、`rsi/bundles/<bundleDigest>.zip`，沿用 `evidence/runs/...`）；Docker 宿主真实目录 `/var/lib/paper-agent-bundles`（`BUNDLE_STORE_HOST_DIR`）映射到 Worker 容器内 `/var/lib/pa-worker/bundles`（`BUNDLE_STORE_DIR`），避免 snap dockerd 的 WSL `/tmp` 命名空间问题；ARSI 本地 artifact store / `context.facts` 保存候选 FileTreeArtifact、Measurement 与轮次游标。

**Testing**: JUnit 5 + AssertJ（`mvn -f services/benchmark-platform/pom.xml verify`，H2 `MODE=MySQL` 与临时 MySQL 8.4 实库集成测试）、`SandboxRunnerDockerIT` 真实 Docker 沙箱 IT、`SandboxRunnerValidationTest`、Worker 单测与 zip 安全解包/摘要单测、Python `unittest`（`prepare-bundle.py` 与 `prepare-rsi-baseline.py` 摘要一致性）、Node 24 `node --test`（`workers/rsi/*.test.mjs`）、`node workers/rsi/validate.mjs`、ARSI `validateMeasurement` + `recordMeasurement` Spike、Compose 真实 MySQL 8.4 + 真实 Docker + 模型桩 UC-01～UC-07 验收及真实浏览器/维护台回归检查。

**Target Platform**: WSL `Ubuntu-24.04` 原生 Linux Docker（Compose 项目名 `paper-agent-bench`）；平台/Worker/SandboxRunner 容器化运行；`workers/rsi` Node 脚本在本机 WSL 运行（使用 Node 24.22.1）；DSH Web `0.2.2-rc.5` 维护台仅做只读回归核对。

**Project Type**: 多模块后端平台 + 独立执行 Worker + 受限 Docker 沙箱运行器 + Node ARSI 扩展/Recipe 工具链 + Python 运维准备脚本。

**Performance Goals**: Bundle zip ≤ 32MB、解压总字节 ≤ 64MB、文件条目 ≤ 2000；候选上传/复核单次 ≤ 10s；R05 单候选沙箱评测端到端 ≤ 600s（沿用 `wallTimeoutSeconds` 默认 600）；平台内部接口在 20 并发下 P95 ≤ 1s、`5xx = 0`（沿用 R04 基线）；`bundleDigest` 四端（Python/Java JS 桥接/Worker/容器内）计算一致率 100%。

**Constraints**: 严禁修改 `vendor/dsh/`、`workers/rsi/.upstream/`（只读参考）、`.specify/feature.json`、`.specify/` 模板/脚本、`checklists/`；严禁 `git commit/checkout/branch/switch/reset/stash/clean/push/add`；严禁 Docker `prune`/`down -v`/删除非自己启动的容器；不新增数据库物理外键或第 13 张表，不修改 `frozen_manifest_json`（创建后不可变）；`evalImageDigest`、DSH 版本、只读根、非 root `10001:10001`、禁外网、资源限额等 006 全部约束不变，候选挂载仅跳过「bundleDigest 必须等于镜像 label」一条；模型 API Key、`rsitok`、`PAPER_AGENT_RSI_TOKEN_SECRET`、`OPTIMIZER_API_KEY` 绝不入库、入日志、入清单或入 ARSI artifact；统一 LF（`\n`）行尾。

**Scale/Scope**: 单实验单活跃（`paper-agent.rsi.max-active-experiments=1`），R05 仅支持最小单候选 Spike，不做多轮 Policy/Selector；候选白名单由 `targetScope` 精确展开（默认 ≤ 4 文件、≤ 65536 字节）；基线资源树约 81 个 Skill + `plugins/paper-instructions/{index.js,package.json,cordis.patch.yml,AGENTS.md,prompts/paper-behavior.md}` + `bundle.yaml`/`agent.yaml`/`dependencies.lock`；R05 交付 7 个验收场景 UC-01～UC-07 与 5 项成功标准 SC-001～SC-005。

### R04 接口依赖（并行开发，按已定义契约使用，R05 不重复实现）

R04 由另一团队并行开发；下表接口是 R05 运行的前置依赖点。R05 实现前须先确认 R04 已落盘并能通过冒烟；其中标「R05 细化」的两点需 R04/R05 协同同步（009 契约语义不变，仅在候选清单与 S3 校验上补齐）。

| R04 接口 / 产物 | 角色与用途（R05 调用方） | R05 依赖点与验收判据 |
| --- | --- | --- |
| `POST /api/v1/admin/rsi-experiments/{id}/tokens` | 管理端签发 `rsitok`；R05 验收脚本/执行器获取 `T_run`（`RSI_RUNNER`）、`T_opt`（`RSI_OPTIMIZER`） | 依赖 `PAPER_AGENT_RSI_TOKEN_SECRET` 已配置；未配置返回 `503 RSI_TOKEN_AUTH_DISABLED` |
| `GET /internal/v1/rsi/experiments/{id}`（`RSI_RUNNER`） | `evaluator.paper-benchmark` 推导用途、读取 `suites.train/val/test.benchmarkCaseIds`、`baseBundleDigest`、`targetScope`、`budget.maxRounds`、`targetModel`、`trainSuiteId`/`valSuiteId`/`testSuiteId`、`executionStatus`、`rounds` | 依赖返回字段与 009 §2.1 角色视图完全一致；`benchmarkCaseIds` 为带版本的 `benchmark_cases.id`；HTTP 15s、瞬断最多重试 3 次 |
| `POST /internal/v1/rsi/experiments/{id}/rounds` | 候选轮次预登记 `{ roundNo, candidateVersion, parentVersion, bundleDigest, candidateDiff, status:'RUNNING' }` | 复用 `409 ROUND_CANDIDATE_CONFLICT` 幂等语义；`roundNo ∈ 1..maxRounds`；`candidateDiff` 落 `rsi_rounds.candidate_diff` |
| `POST /internal/v1/rsi/runs` | 提交平台运行 `{ experimentId, benchmarkSuiteId, rsiRoundNo, agentReleaseId 或 candidateVersion, bundleDigest?, idempotencyKey }` | 依赖实验 `RUNNING`/`INDEPENDENT_TESTING` 状态门槛、`runPurpose` 服务端反推、幂等键复用 runId；**R05 细化**：候选分支受理前确认 S3 `rsi/bundles/<bundleDigest>.zip` 存在，否则 `422 BUNDLE_ARTIFACT_MISSING`；冻结清单 `agent` 块携带 `candidateVersion`/`bundleDigest`/`baseReleaseId`/`agentReleaseId:null`/`bundleArtifact:{objectKey,sizeBytes?}` |
| `GET /internal/v1/rsi/runs/{runId}`（`RSI_RUNNER`） | 轮询终态与读取 `caseResults`（`verdict`/`autoVerdict`/`score`/`durationMs`/`reason`/`evidence`）、`comparisonScopeKey`、`outcomeCounts` | 依赖 `status` 终态集合 `COMPLETED`/`REVIEW_REQUIRED`/`CANCELLED`/`FAILED`，实验/运行取消感知；`RSI_RUNNER` 对本实验只读全字段 |
| `GET /internal/v1/rsi/experiments/{id}/runs` | 验收脚本核对本实验子运行与 `benchmark_runs` 不重复新增 | 依赖 `runPurpose`/`rsiRoundNo` 过滤 |
| `GET /internal/v1/rsi/runs/{runId}/results/{resultId}/evidence/{evidenceId}` | 验收核对 `ATTRIBUTION` 证据与训练/验证权限隔离 | 依赖 009 权限矩阵（`RSI_OPTIMIZER` 仅本实验 `RSI_TRAIN`） |
| `specs/009-rsi-splits-evidence-isolation/contracts/rsi-frozen-manifest.schema.json` | R05 在 009 的 `schemaVersion: 2` 清单上扩展可选 `agent.bundleArtifact` 字段 | **R05 细化**：只在候选分支出现；基线分支固定 `agent.bundleArtifact: null`；008 的 `schemaVersion: 1` 文件原样不动；详见 [contracts/rsi-frozen-manifest-agent-extension.schema.json](./contracts/rsi-frozen-manifest-agent-extension.schema.json) |
| `WorkerConfig.WORKER_CLAIM_PURPOSES` / Worker `claimPurposes` 与 Compose `benchmark-worker-rsi` | R05 候选运行由 `benchmark-worker-rsi` 领取；常规 Worker 只领 `REGRESSION` | 依赖 R04 已落盘 `claimPurposes` 与 RSI Worker 服务；R05 追加 `BUNDLE_STORE_*` 环境变量与宿主目录 bind mount（见 [contracts/compose-rsi.md](./contracts/compose-rsi.md)） |

### 锁定 ARSI `791be8e7` 导入路径（已用 Node 24.22.1 动态 import 实测）

`workers/rsi/.upstream/arsi-source` 已执行 `pnpm install` + `pnpm build` 成功；`scripts/build.mjs` 先 `tsc -p tsconfig.build.json` 再复制非 `.ts` 资源，正式构建产物在 `dist/src/`，`package.json` 声明 `exports["."] = ./dist/src/index.js`、`exports["./contracts"] = ./dist/src/contracts/index.js`。R05 代码统一按以下已验证路径导入（**严禁写上游源码**）：

| 导出项 | 实际导入路径（相对 `workers/rsi/.upstream/arsi-source/`） | 实测结果 |
| --- | --- | --- |
| `createRuntime`, `Recipe`, `Registry`, `Policy`, `agentbenchContract`, `defineContract`, `agentConfigSchema` | `dist/src/index.js`（或包入口 `arsi`） | 根导出 38 键，含 `agentbenchContract` |
| `parseFileTree`, `validateMeasurement`, `measurementItemsSchema`, `measurementEvidenceSchema`, `evaluationFeedbackSchema`, `metricDefinitionSchema`, `typedArtifact`, `OperationRejectedError`, `RuntimeContext` | `dist/src/contracts/index.js`（或 `arsi/contracts`） | `./contracts` 导出 49 键；注意**根入口不导出这些**，必须走 `./contracts` |
| `digest`, `canonical` | `dist/src/shared/json.js` | 上游 `src/shared/json.ts` 导出 `digest(value)` = `sha256(canonical(value))`；**根入口与 `./contracts` 均未导出**，需只读直引已编译 JS（用于 `comparisonKey` 与 `typedArtifact` 同源校验）；若实现时选择本地等价实现，必须用跨语言单测证明与 `typedArtifact` 的 `schemaDigest` 完全一致 |
| `createHarness`, `activeDirectory`, `candidateResourceDigest`, `checkTarget`, `parseTarget`, `scanTree`, `createProposerAgent` | 仅作只读参考，运行时由 `registerBuiltins(registry)` 注册内建 `application.harness` / `proposer.agent` / `agent.pi` 等 | `registry.registerOperation` 注册自定义 Evaluator；`Registry.assertContract` 比较 `contract.agentbench` 的 `digest`（`id` + `input_schema` + `output_schema`） |

实测根导出完整列表：`Binding, ControlStep, ForEachStep, IfStep, InvokeStep, LoopStep, Manager, Policy, Recipe, Registry, RuntimeContext, StateStep, agentConfigSchema, agentContract, agentbenchContract, applicationContract, artifactSelectorContract, backfillMemory, createRuntime, defineContract, doctor, evaluateTemplate, gridProposerContract, gymContract, inferencebenchContract, invokeAgentWithResult, iterativeProposerContract, memoryCallRefSchema, memoryContract, memoryStageContract, metricSelectorContract, operatorAttemptOutcomes, operatorProposerContract, operatorSummarizerContract, operatorbenchContract, prepareAgentProject, proposerContract, reflectionContract, requestFileEdit, runtimeEvolutionDeclarationSchema, runtimeEvolutionFileSchema, runtimeEvolutionNames, runtimeEvolutionTriggerSchema, singleProposerInputSchema, singleProposerOutputSchema`。

实测 `contract.agentbench` = `{"id":"contract.agentbench","input_schema":{"additionalProperties":false,"properties":{"candidateRef":{"minLength":1,"type":"string"},"taskIds":{"items":{"minLength":1,"type":"string"},"type":"array","uniqueItems":true}},"required":["candidateRef","taskIds"],"type":"object"},"output_schema":{"additionalProperties":false,"properties":{"measurementRef":{"minLength":1,"type":"string"}},"required":["measurementRef"],"type":"object"}}`。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 章程原则 | 核对结论 | 证据 / 落地方式 |
| --- | --- | --- |
| I. 需求可验收 | 通过 | 010 `spec.md` §6 给出 UC-01～UC-07、§7 给出 SC-001～SC-005；本计划与 `tasks.md` 逐条映射 FR-001～FR-012 与验收场景，每个 UC 均有独立可观察判据 |
| II. 改动围绕需求 | 通过 | 复用 R04 内部接口、R03 沙箱与 008 判分/S3 证据链；不新增数据库表/迁移；`SandboxRunner`/`SandboxExecutionResult`/`WorkerConfig` 均保留原构造器/工厂兼容，REGRESSION 行为逐字节不变；`baseline.directory` 复用 `application.harness` 既有配置，仅扩充完整组装目录语义 |
| III. 验证覆盖受影响的行为 | 通过 | 单测覆盖 Python/Java/JS `bundleDigest` 对齐、Target 双检、zip 安全解包、归因链路；真实 MySQL 8.4 + S3 + Docker 沙箱 + 模型桩覆盖 UC-01～UC-07；维护台与 008 E2E 回归保护既有行为；`quickstart.md` 与 `verification-report.md` 记录实际执行结果 |

**Post-Design Re-check**: 设计产物（`research.md`、`data-model.md`、`contracts/`、`quickstart.md`、`tasks.md`）未引入章程违规；所有新增配置与接口均绑定明确 FR，未在 `vendor/dsh/`、`.upstream/` 或 008 冻结清单 `schemaVersion: 1` 上做任何破坏性修改。

## Project Structure

### Documentation (this feature)

```text
specs/010-rsi-candidate-evaluation/
├── spec.md                                  # 输入规格（不改）
├── plan.md                                  # 本文件
├── research.md                              # Phase 0 决策与冲突核对
├── data-model.md                            # 文件树、S3 布局、清单与 Measurement 数据模型
├── quickstart.md                            # WSL 全流程验证指南
├── contracts/
│   ├── rsi-bundles-api.md                   # POST /internal/v1/rsi/bundles multipart 契约
│   ├── evaluator-paper-benchmark.schema.json# evaluator config/input/output JSON Schema
│   ├── rsi-frozen-manifest-agent-extension.schema.json # 009 清单 agent 块扩展片段
│   ├── rsi-target-contract.md               # buildTargetSchema / verifyCandidateDiff 契约
│   ├── measurement-mapping.md               # 平台结果 → rsi.measurement/v1 映射契约
│   └── compose-rsi.md                       # Compose/环境变量与归因证据契约
└── tasks.md                                 # Phase 2 输出（$speckit-tasks）
```

### Source Code (repository root)

```text
# 1. 论文 Agent 基线（一次性工程变更）
services/agents/paper-agent/bundle/plugins/paper-instructions/prompts/paper-behavior.md   # 新增，初始非空行为 Prompt
services/agents/paper-agent/bundle/plugins/paper-instructions/index.js                    # 修改：新增 paper-agent:behavior section (order 3310, interpolate:false)

# 2. sandbox-runner（纯 Java：摘要工具、候选覆盖挂载、归因回收）
services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/
├── BundleDigestUtil.java                    # 新增：规范摘要公开静态工具（文件树 + 内存 Map 重载）
├── SandboxExecutionRequest.java             # 修改：AgentBundle 增加第 4 字段 hostBindSource + 三参数兼容构造器
├── SandboxExecutionResult.java              # 修改：增加 Map<String,Object> bundleAttribution + 原签名兼容构造器
├── SandboxRunnerConfig.java                 # 修改：增加 bundleStoreHostDir（BUNDLE_STORE_HOST_DIR，默认 /var/lib/paper-agent-bundles）
├── SandboxRunner.java                       # 修改：computeBundleDigest 委托；候选分支校验与 --mount readonly；解析 bundle-attribution.json 回填 result
├── SandboxErrorCode.java                    # 只读核对（已有 INVALID_BUNDLE / BUNDLE_DIGEST_MISMATCH）
├── src/test/java/org/paperagent/sandbox/SandboxRunnerValidationTest.java                 # 修改：新增候选分支校验用例
└── src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java                       # 修改：真实 Docker 只读覆盖挂载与归因 IT
services/benchmark-platform/sandbox-runner/docker/entrypoint.sh                           # 修改：MODE=dsh 启动时调用归因脚本写 /workspace/run/bundle-attribution.json
services/benchmark-platform/sandbox-runner/docker/bundle-attribution.mjs                  # 新增：容器内 sha256(paper-behavior.md/index.js) + 容器 bundleDigest 采集
services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py                      # 修改：断言 prompts/paper-behavior.md、AGENTS.md、skills/ 存在；可选 --canonical-zip 输出
services/benchmark-platform/sandbox-runner/scripts/build-image.sh                         # 只读核对（离线 DSH_INSTALL_SOURCE 构建，不改锁定版本）

# 3. benchmark-worker（S3 拉包、解包核验、缓存、归因证据）
services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/
├── WorkerConfig.java                        # 修改：BUNDLE_STORE_DIR / BUNDLE_STORE_HOST_DIR / WORKER_BUNDLE_CACHE_MAX
├── WorkerBundleStore.java                   # 新增：S3 zip 下载 + 安全解包 + computeBundleDigest 核对 + 原子 rename + 只读 + LRU 引用计数
├── WorkerRunExecutor.java                   # 修改：候选分支构造 AgentBundle(..., hostBindSource)；注入归因 map；BUNDLE_ATTRIBUTION_MISMATCH 判 INFRA_ERROR；追加 ev-bundle-attribution 证据项
├── WorkerS3EvidenceUploader.java            # 修改/复用：允许读取 rsi/bundles/<digest>.zip（或独立 S3 客户端方法）
├── BenchmarkWorkerMain.java                 # 修改：SandboxRunnerConfig.builder().bundleStoreHostDir(...)
└── judge/RuleBasedEvaluator.java            # 修改：detectInfra 识别 bundleAttributionError；ATTRIBUTION 证据内联序号
services/benchmark-platform/benchmark-worker/src/test/java/org/paperagent/worker/
├── WorkerBundleStoreTest.java               # 新增：zip 穿越/软链接/摘要不符/缓存/只读单测
└── WorkerRunExecutorRsiTest.java            # 新增：候选分支与归因失败 INFRA_ERROR 单测
services/benchmark-platform/benchmark-worker/Dockerfile                                   # 修改：mkdir -p /var/lib/pa-worker/bundles

# 4. platform-app（Bundle 上传硬复核、S3 前缀、清单候选分支）
services/benchmark-platform/platform-app/pom.xml                                          # 修改：增加 org.paperagent:sandbox-runner 依赖
services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/
├── storage/S3ObjectStoreImpl.java           # 修改：ALLOWED_PREFIXES 增 "rsi/base-bundles/","rsi/bundles/"
├── storage/BundleZipSupport.java            # 新增：zip 安全解包/规范重打包（与 Worker 共享规则）
├── service/RsiBundleService.java            # 新增：loadBaseBundleTree + POST /internal/v1/rsi/bundles 服务端硬复核与内容寻址
├── web/InternalRsiBundleController.java     # 新增：POST /internal/v1/rsi/bundles（RSI_RUNNER 令牌由 R04 拦截器保护）
├── service/RsiRunService.java               # 新增/修改（与 R04 对齐）：候选分支确认 S3 objectKey 存在后才建 QUEUED 行；冻结清单 agent 块填候选字段
├── service/FrozenManifestBuilder.java       # 修改（R04 协同）：schemaVersion 2 候选分支 agent 字段
└── src/test/java/org/paperagent/platform/service/RsiBundleServiceTest.java               # 新增：UC-02 服务端复核单测与真实 MySQL/S3 集成测试
services/benchmark-platform/platform-app/src/main/resources/application.yml               # 修改：spring.servlet.multipart.max-file-size/max-request-size=32MB；paper-agent.rsi.bundle.max-* 配置
services/benchmark-platform/platform-app/src/main/resources/application-test.yml          # 修改：测试环境对应配置（不覆盖既有键）

# 5. workers/rsi（Node 纯逻辑 + ARSI 桥接 + Spike）
workers/rsi/
├── target.yaml                              # 修改：改为示例模板（不再被实验默认共用；全目录通配移除）
├── recipe.yaml                              # 修改：application.harness + policy.paper-wikiskill + bindings（agent/proposer/evaluator）
├── proposer.md                              # 新增：基于 791be8e7 的 proposer.md 改写
├── README.md                                # 修改：环境变量清单、离线构建与 Spike 步骤
├── target.mjs                               # 新增：buildTargetSchema / verifyCandidateDiff / targetSpec 派生
├── digest.mjs                               # 新增：bundleDigest JS 纯函数 + 规范 zip 打包（固定 mtime/0644/字典序）
├── platform-client.mjs                      # 新增：RSI_RUNNER Bearer HTTP 客户端（超时/重试/取消感知）
├── recipe-generator.mjs                     # 新增：按实验上下文生成实验专属 target.yaml / recipe.yaml
├── extension/index.mjs                      # 修改：导出 paperBenchmarkDefinition + registerPaperEvaluators
├── extension/evaluator.mjs                  # 新增：evaluator.paper-benchmark.execute 主流程（用途/轮次/候选/运行幂等）
├── extension/measurement.mjs                # 新增：Measurement 与全部 TypedArtifact 组装
├── extension/bundles.mjs                    # 新增：候选 zip 上传与轮次登记
├── policy/paper-wikiskill/policy.yaml       # 新增：R05 最小可加载 Policy 骨架（不承诺多轮晋级）
├── policy/paper-wikiskill/schemas/config.yaml # 新增：最小 Policy config schema
├── policy/paper-spike/policy.yaml           # 新增：Spike 最小 propose→validate Policy
├── policy/paper-spike/schemas/config.yaml   # 新增：Spike Policy config schema
├── validate.mjs                             # 重写：移除 createBundleSdk/createRequire，改用 application.harness + Recipe.load
├── spike/verify-spike.mjs                   # 新增：ARSI Spike 自动化验证脚本（proposer.agent + evaluator + Measurement 闭环）
├── test/target.test.mjs                     # 新增：UC-01 Node 单测
├── test/digest-zip.test.mjs                 # 新增：跨语言摘要/规范 zip 单测
├── test/measurement.test.mjs                # 新增：validateMeasurement + 证据分级单测
├── test/spike-evaluator.test.mjs            # 新增：用途/轮次/幂等键/取消单测
└── .gitignore                               # 确认/补充 workers/rsi/.work/ 与 .upstream/（根 .gitignore 已覆盖）

# 6. 部署、运维与模型桩
deploy/scripts/prepare-rsi-baseline.py                 # 新增：组装基线→离线构建镜像→断言三方摘要→上传基线 zip→ES384 签名登记发布
deploy/scripts/verify-rsi-candidate-e2e.py             # 新增：UC-01～UC-07 真实沙箱与平台端到端验收脚本
deploy/compose/docker-compose.eval.yml                 # 修改：BUNDLE_STORE_HOST_DIR 挂载与环境变量（常规 + RSI Worker）、PAPER_AGENT_RSI_TOKEN_SECRET、模型桩规则
deploy/compose/.env.example                            # 修改：补充 BUNDLE_STORE_HOST_DIR、PAPER_AGENT_RSI_TOKEN_SECRET、OPTIMIZER_* 占位说明（不写真实密钥）
deploy/compose/model-stub/server.mjs                   # 修改：仅对专用 modelId 增加系统提示词标记规则（frozen-model 默认行为不变）
specs/010-rsi-candidate-evaluation/verification-report.md  # 验收阶段回填（本批规划不创建）
```

**Structure Decision**: 沿用仓库既有 4 个 Maven 模块（`platform-app`、`model-channel`、`sandbox-runner`、`benchmark-worker`）与 `workers/rsi` Node 工具链的分层；Java 侧仅新增 1 个模块内工具类与 3 个平台/Worker 类，Node 侧把纯逻辑（Target/摘要/zip/HTTP 客户端）与 ARSI 桥接（evaluator/measurement/bundles）拆分，便于 A/B/C/D 四组并行实现且互不改写同一文件。`.specify/feature.json`、`.specify/` 模板/脚本、`checklists/`、`vendor/dsh/`、`workers/rsi/.upstream/` 一律不写。

## Complexity Tracking

> 无章程违规，无需额外论证。

| Violation | Why Needed | Simpler Alternative Rejected Because |
| --- | --- | --- |
| 无 | — | — |
