```# Implementation Plan: 多轮 RSI 与独立测试（R06 / paper-agent-benchmark-platform）

**Branch**: `feature/shenan` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/011-rsi-multiround-independent-test/spec.md`

**前置子需求**: R04（[009](../009-rsi-splits-evidence-isolation/spec.md)）、R05（[010](../010-rsi-candidate-evaluation/spec.md)）、R16/R23/R03（008/007/006）。本计划只写 R06 实现设计与任务拆解，不改 `spec.md`、不写业务实现代码、不改动上游只读目录。

## Summary

R06 在 R04（三集划分、内部受理、`rsitok` 权限矩阵、9 态状态机）与 R05（动态 Target、候选 Bundle 上传/挂载、`evaluator.paper-benchmark`）之上，把一次完整的多轮离线 RSI 实验串起来：新增独立 Node 服务 `rsi-runner` 与策略 `policy.paper-wikiskill` / 选择器 `selector.paper-dec05` / 五个自定义 operation，按 DEC-05 四项守卫逐轮决定父版本继承，用双账本（用例执行次数 + 墙钟）硬预留 `2 × RSI_TEST` 预算优雅停止，最后在冻结测试条件下盲测 `H_0` 与 `H_T` 并把 executionStatus = COMPLETED / adoptionStatus = CANDIDATE_READY（绝不自动采用、不写 agent_releases）。平台侧新增 /rounds/persist 与 /finalize 两个内部写接口，管理员详情实时派生 independentTest 对照；维护台「反馈与 RSI」页签补全只读多轮与独立测试视图。

**已查证的上游与构建事实**（详见 [research.md](./research.md)）：锁定 ARSI `791be8e7fb9c537e9bf19796a1db289028b24141` 通过 runtime.manager.run(recipePath, { id, signal }) 执行实验（Runtime 没有 runtime.run），生成的 Recipe 顶层必须写 watchdog: false；memory.experience 与 reflection.agent 已由 registerBuiltins 默认注册且由上游自动注入 _memory/_reflection 与 _evolutionAgent 绑定；agent.pi 在进程内运行 Pi SDK 且带本地 bash 工具、无 env 隔离配置项，须由 rsi-runner 监督进程为每场实验 fork 白名单 env 子进程并通过 IPC 注入内存令牌 Map 实现隔离；根 .dockerignore 排除 workers，故 Dockerfile 构建上下文必须是 workers/rsi，直接复用已构建的 .upstream/arsi-source/dist 与 hoisted node_modules（无外网 clone、不做 esbuild 内联）。

## Technical Context

**Language/Version**: Java 21（Spring Boot / JdbcTemplate / Flyway V001–V004）；Node 24.22.1（ARSI engines.node >=24.22.1 <25）；pnpm 11.22.0；锁定 ARSI 791be8e7fb9c537e9bf19796a1db289028b24141；DSH Web 0.2.2-rc.5。

**Primary Dependencies**: ARSI 上游导出（createRuntime、Registry、Manager、Recipe、Policy、defineContract、runtimeEvolutionFileSchema、metricSelectorContract、agentbenchContract，见 workers/rsi/.upstream/arsi-source/src/index.ts:1-69 与 package.json exports）；@deepseek-ai/cordis@4.0.2、@earendil-works/pi-coding-agent@1.5.0、yaml、ajv、@logtape/logtape；平台 BenchmarkRunMetrics、CanonicalJson、MySQL 8.4 / H2、SeaweedFS S3；前端 packages/dsh-benchmark 原生 JS（无新框架）。

**Storage**: MySQL 8.4 现有 12 张业务表、0 物理外键（R06 不新增 Flyway 迁移，仅读写 rsi_experiments、rsi_rounds、benchmark_runs、benchmark_results 已有列）；S3 候选/基线 Bundle；命名卷 rsi-runner-work 挂 /app/.work；ARSI 实验本地 .rsi 文件事实与 artifact store；Compose 覆盖文件 deploy/compose/docker-compose.rsi.yml。

**Testing**: JUnit 5 + H2 MySQL 模式 + 真实 MySQL 8.4 集成测试；mvn -s /home/shenan/.local/tools/mvn-settings-mirror.xml -f services/benchmark-platform/pom.xml verify；node --test workers/rsi/tests/*.test.mjs；node workers/rsi/validate.mjs；npm run check、npm test（packages/dsh-benchmark）；Chromium/Playwright 实机验收 UC-07；哨兵串与全量优化器请求日志审计 UC-05。

**Target Platform**: WSL Ubuntu-24.04 本机 Docker Compose（paper-agent-bench）+ DSH Web 0.2.2-rc.5；JDK 21 /home/shenan/.local/tools/jdk-21.0.13.1+2、Maven /home/shenan/.local/tools/apache-maven-3.9.16/bin/mvn、Node /home/shenan/.nvm/versions/node/v24.22.1/bin、pnpm /home/shenan/.local/pnpm-11.22.0/bin、环境脚本 /home/shenan/.local/tools/env.sh。

**Project Type**: 多服务离线实验系统（Java 平台后端 + Node 实验执行器 + DSH 前端插件）。

**Performance Goals**: 单活跃 RSI 实验（max-active-experiments=1，RSI_RUNNER_CONCURRENCY=1）；每轮预算按 usedCaseExecutions + (trainCount + valCount) + 2 × testCount <= caseExecutionLimit 预检；墙钟预算 elapsedWallMs 默认 7200000 并为盲测预留 2 × baselineDurationMs；平台管理接口 P95 ≤ 1s、5xx = 0（与 008 同口径）。

**Constraints**: 不写 agent_releases、不改 agents.active_release_id、不设 adopted_by/adopted_at；benchmark_runs.frozen_manifest_json 创建后任何接口不得修改；优化器 agent.pi 环境块不含 PAPER_AGENT_RSI_RUNNER_TOKEN 与 PAPER_AGENT_RSI_TOKEN_SECRET；RSI_VAL/RSI_TEST 哨兵在优化器输入中 0 次；取消/失败/预算耗尽不自动续跑；不改 vendor/dsh/ 与 workers/rsi/.upstream/；不执行任何 git 写操作、Docker prune/down -v 或操作 grokcli-2api* 容器。

**Scale/Scope**: 首期仅 policy.paper-wikiskill（单候选串行循环）；三集典型规模 train=6, val=4, test=4，maxRounds=2；12 张业务表不变；维护台只读展示，不开放采用/回退按钮（R21）。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 条款 | 核对结果 | 证据与落地方式 |
| --- | --- | --- |
| I. 需求可验收 | PASS | [spec.md](./spec.md) §6 给出 UC-01～UC-07 与 §7 SC-001～SC-006；本计划把每个 UC 映射到 [contracts/](./contracts/) 的具体 JSON Schema、[data-model.md](./data-model.md) 的字段矩阵与 [quickstart.md](./quickstart.md) 的可执行命令；[tasks.md](./tasks.md) 每个用户故事带独立验收标准。 |
| II. 改动围绕需求 | PASS | 复用 R04 的 rsitok 权限矩阵、/queue、/comparison、/runs、/status，复用 R05 的 evaluator.paper-benchmark、buildTargetSchema、verifyCandidateDiff 与 Bundle 上传；复用 008 的 BenchmarkRunMetrics、CanonicalJson、Worker 运行链；R06 只新增 /rounds/persist、/finalize 与执行器/策略/选择器和只读视图，0 新增 Flyway 迁移。 |
| III. 验证覆盖受影响的行为 | PASS | 单元/契约测试覆盖 UC-01/UC-02（Policy 结构、契约 digest、DEC-05 八种组合）；真实 MySQL + Compose 覆盖 UC-03/UC-04/UC-06；全量请求日志代理与哨兵审计覆盖 UC-05；Chromium/Playwright 覆盖 UC-07；[tasks.md](./tasks.md) 末阶段产出 specs/011-rsi-multiround-independent-test/verification-report.md 记录实际命令、结果与待验证项。 |

**Post-Design Re-check**：Phase 1 设计完成后再次核对，三条原则仍为 PASS；无章程违规项，Complexity Tracking 无需填写。

## Project Structure

### Documentation (this feature)

```text
specs/011-rsi-multiround-independent-test/
├── plan.md              # 本文件
├── research.md          # Phase 0：上游入口、插件默认绑定、env 隔离、Docker 上下文、/finalize 决策
├── data-model.md        # Phase 1：字段写入矩阵、selector_reason/summary.result/independentTest Schema、状态迁移
├── contracts/           # Phase 1：内部接口与 defineContract JSON Schema
├── quickstart.md        # Phase 1：WSL 构建、起栈与各 UC 验收命令
├── tasks.md             # Phase 2：实现与验收任务
└── verification-report.md  # 实施验收阶段产出（本规划阶段不创建）
```

### Source Code (repository root)

```text
workers/rsi/
├── Dockerfile                        # 新增：以 workers/rsi 为 build context 的多阶段构建
├── .dockerignore                     # 新增：排除 .work/.git/src 等，放行 .upstream/arsi-source/dist 与 node_modules
├── package.json                      # 新增：type=module、node --test 脚本、arsi 锁定版本说明
├── arsi.version                      # 既有：791be8e7fb9c537e9bf19796a1db289028b24141
├── bootstrap-arsi.sh                 # 既有（只读上游检出脚本）
├── proposer.md                       # R05 改造，R06 每实验复制到实验目录
├── validate.mjs                      # R05 改造，R06 增加 Policy 加载与契约校验
├── extension/                        # R05 落地 evaluator.paper-benchmark、buildTargetSchema、verifyCandidateDiff
├── .upstream/arsi-source/            # 只读上游，含已构建 dist/ 与 hoisted node_modules/
├── lib/
│   └── token-store.mjs               # 新增：每实验 worker 进程内 rsitok Map（非 env、不落盘/不打印）
└── src/                              # R06 新增执行器与策略代码
    ├── main.mjs                      # 监督进程：/queue 轮询、抢占、fork 子进程、孤儿收敛、SIGTERM 转发
    ├── run-experiment.mjs            # fork 子进程：白名单 env、IPC 接收 rsitok、createRuntime + manager.run
    ├── rsitok.mjs                    # 监督进程按平台同格式 HMAC 签发/续签 rsitok
    ├── platform-client.mjs           # /internal/v1/rsi 与管理员只读接口 HTTP 客户端
    ├── experiment-workspace.mjs      # 生成 target.yaml/proposer.md/memory.yaml/reflection.yaml/policy.yaml/recipe.yaml/baseline/
    ├── plugins/
    │   ├── selector-paper-dec05.mjs  # selector.paper-dec05（contract.selector-metrics）
    │   ├── rsi-budget-guard.mjs
    │   ├── rsi-target-guard.mjs
    │   ├── rsi-persist-round.mjs
    │   ├── rsi-experiment-status.mjs
    │   └── rsi-finalize.mjs
    ├── core/
    │   ├── selector-decision.mjs     # 纯函数：DEC-05 四项判定 + reasonCode 优先级
    │   ├── budget-decision.mjs       # 纯函数：用例/墙钟双账本 + 硬预留公式
    │   └── contracts.mjs             # 五个 defineContract 定义 + 契约注册顺序辅助
    ├── policy/
    │   ├── policy.yaml               # policy.paper-wikiskill（权威骨架见 spec.md §2.1 第 3 节）
    │   ├── memory.yaml
    │   └── reflection.yaml
    └── test-fixtures/                # 确定性提议桩、模型桩与故障注入脚本（仅测试开关启用）

services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/
├── service/
│   ├── BenchmarkRunMetrics.java      # 既有：复用五态计数/passRate/coverageRate
│   ├── RsiExperimentLifecycleService.java  # 新增：/rounds/persist、/finalize 单事务实现与状态守卫
│   └── RsiIndependentTestQueryService.java # 新增：管理员详情实时派生 independentTest/valDelta/testDelta
├── repository/
│   ├── RsiExperimentRepository.java  # 新增：实验行 FOR UPDATE、selected_round_no/状态/summary 更新
│   └── RsiRoundRepository.java       # 新增：rsi_rounds upsert 与按实验查询
└── web/
    ├── InternalRsiController.java    # R04 新增，R06 追加 /rounds/persist 与 /finalize 路由
    └── AdminRsiExperimentController.java # R04 新增，R06 扩展详情字段

packages/dsh-benchmark/
├── index.js                          # R04 已加 /rsi-experiments 代理白名单
└── src/client/benchmark-console.js   # R06 补全「反馈与 RSI」只读多轮/独立测试视图

deploy/compose/
├── .env.example                      # R06 追加 PAPER_AGENT_RSI_TOKEN_SECRET 与 OPTIMIZER_* 占位说明
├── docker-compose.eval.yml           # R04 已加 benchmark-worker-rsi，R06 补平台密钥透传
└── docker-compose.rsi.yml            # 新增：rsi-runner 服务与 rsi-runner-work 卷
```

**Structure Decision**: 采用「Java 平台服务 + 独立 Node 执行器 + 既有 DSH 插件」三模块结构；rsi-runner 只连 platform-net、不连 sandbox-net、不挂 docker.sock、不连 MySQL/S3，沙箱由 R04 的 benchmark-worker-rsi 经 008 运行链拉起；纯函数核心（selector-decision.mjs / budget-decision.mjs）与 ARSI 插件薄封装分离，兼顾 R05 Spike 降级路线（[spec.md](./spec.md) §9）下的逻辑复用。

## 关键实现决策（Phase 0 查证结论）

> 详细论证、备选方案与源码行号见 [research.md](./research.md)。本节给出实现必须遵守的精确 API、ID 与落点。

### 1. 上游真正执行实验 / Policy 的 API 入口

**不存在 runtime.run(...)**。Runtime 接口（workers/rsi/.upstream/arsi-source/src/runtime/context.ts:16-21）仅暴露 { context, manager, registry, dispose() }。真实执行链为：

1. const runtime = await createRuntime({ rootDirectory: <实验工作目录>, homeDirectory: false, directory: <实验工作目录>/.rsi })（src/runtime/context.ts:41-68）；homeDirectory: false 不加载 ~/.arsi 用户扩展以隔离宿主；内部 registerBuiltins(registry) 注册全部内置 operation、contract 与 10 个内置 Policy。
2. 先 runtime.registry.registerOperation(definition)（返回释放函数；内部调 registerContract(definition.contract)，src/runtime/registry/index.ts:81-91, 97-119），注册顺序：evaluator.paper-benchmark（R05）→ selector.paper-dec05 → rsi.budget-guard / rsi.target-guard / rsi.persist-round / rsi.experiment-status / rsi.finalize；再 runtime.registry.registerPolicy('policy.paper-wikiskill', policyYamlPath)（src/runtime/registry/index.ts:199）；验证 Recipe.load(recipePath, runtime.registry)（src/runtime/loaders/recipe.ts:136-145）成功，且 runtime.registry.assertContract(...) 通过；此为 UC-01 结构校验入口。**切勿重复注册内置 ID**（registry/index.ts:114-118 会抛 Duplicate ID）。
3. **生成的 recipe.yaml 顶层必须写 watchdog: false**（src/contracts/recipe.ts:101-103 合法枚举）。默认 watchdog 开启时 src/runtime/watchdog/supervisor.ts:84-150 的 runWithWatchdog 会 fork 独立 worker 进程（源码注释：*"Worker requests carry file paths and plugin directories, not host callbacks"*），宿主进程通过 registerOperation 注入的自定义插件不会进入子进程；watchdog: false 时 supervisor.ts:136-150 直接 return ordinary(raw) 在同一宿主进程用同一个 runtime.manager / registry 执行 Manager.execute。
4. **执行实验**：const result = await runtime.manager.run(recipePath, { id: <ARSI 实验 ID>, signal: abortController.signal, resume: false })（src/runtime/manager/index.ts:205-221，RunOptions 在 105-116：{ id?, signal?, resume?, native?, allowNativeAuthInDocker?, onLogRedactor? }）。options.id 须匹配 safeId 正则 ^[A-Za-z0-9][A-Za-z0-9._-]*$，建议 'arsi-' + platformExperimentId；每个平台实验只跑一次，失败不复用同一 ARSI id 重跑以免与未清理记录冲突。Manager.execute 通过 executeControlledPolicy(policy, { input: recipe.policyInput, config: recipe.policyConfig, ... }) 驱动 Policy 步骤（src/runtime/manager/index.ts:1117-1158）；成功返回 Promise&lt;JsonObject&gt;：{ ...this.get(id), status: 'succeeded', output: &lt;policy output&gt;, evolution: evolutionSummary(...), usage: budget.usage, durationMs, finishedAt }（1148-1171）；Policy 输出不可用时可能 'degraded'（本 Policy 始终返回完整 output，正常为 'succeeded'）；context.signal abort / 取消时向上 reject。
5. **取消**：管理员取消或 SIGTERM 时由监督进程向实验子进程发 IPC cancel / SIGTERM，子进程 abortController.abort()（传入 RunOptions.signal，src/runtime/manager/index.ts:99-101、supervisor.ts:99-101）；跨进程亦可用 runtime.manager.cancel(id)（src/runtime/manager/index.ts:299-318，写 controls fact 并 abort 对应 session）。结束后 await runtime.dispose()。

### 2. memory-agent / reflection-agent 默认插件与绑定

registerBuiltins（src/runtime/builtins.ts:48-94）已默认注册：application.harness、agent.pi、proposer.agent、memoryDefinition（id = 'memory.experience'，src/plugins/memory-agent/index.ts:9-19）、reflectionDefinition（id = 'reflection.agent'，src/plugins/reflection-agent/index.ts:9-19）、evaluator.agentbench、metricSelectorDefinition（'selector.metric'，契约 contract.selector-metrics）以及上游内置 Policies（含 policy.wikiskill）。**无需额外 registerOperation**；规格中的「memory-agent / reflection-agent」指插件目录名而非 operation ID。

validateRuntimeEvolution（src/runtime/evolution/validation.ts:266-298）在 memory.yaml / reflection.yaml 未写 implementation.ref 时默认选择 memory.experience 与 reflection.agent，自动创建 _evolutionAgent 绑定（defaultAgentBinding，src/runtime/loaders/agent-binding.ts:26-37，指向 agent.pi），注入 config.agentRef = 'agent'、memory 的 config.policyRef = 'policy.memory.dreaming'、reflection 的 config.prompt；experimentBindings（src/runtime/evolution/bindings.ts:28-46）再注入 _memory / _reflection 绑定；RuntimeEvolutionCoordinator（src/runtime/evolution/coordinator.ts:39-198）订阅 rsi/policy-boundary-completed 按 trigger 执行 remember / reflect。Recipe 只需 memory: { configFile: ./memory.yaml } 与 reflection: { configFile: ./reflection.yaml }（reflectionEnabled=false 时写 reflection: false；validation.ts:172 表明未显式配置时 reflection 默认关闭）。

### 3. agent.pi 环境变量隔离方法（监督进程 + 每实验 fork 子进程）

agent.pi 的 configSchema（src/plugins/agent-pi/schema.ts:29-91）**没有 env allowlist / cwd / 子进程隔离配置项**，且 api_key 必须是 ${VAR} 环境变量引用形式（pattern ^$\{[A-Za-z_][A-Za-z0-9_]*\}$），由 resolveModelConfig（src/plugins/agent-pi/session.ts:33-58）每次执行从 process.env 解析；createAgentPi（service.ts:15-72）在进程内运行 Pi SDK；projectTools(cwd)（src/plugins/agent-pi/project-tools.ts:11-23）提供 read/bash/edit/write，注释原话 *"Native SDK tools retain normal host access; task instructions are not a sandbox"*，bash 能读宿主环境变量（exposeSessionEnvironment: false 仅控制 SDK 会话环境注入）。因此采用**监督进程 + 每实验 fork 子进程 + 白名单环境 + 内存令牌 Map**：

- rsi-runner 监督进程（workers/rsi/src/main.mjs）持有 PAPER_AGENT_RSI_TOKEN_SECRET，负责轮询 GET /internal/v1/rsi/queue、POST .../status 抢占、按 R04 格式签发/续签 RSI_RUNNER rsitok、孤儿实验级联收敛、SIGTERM 转发；
- 每启动一场实验，child_process.fork('run-experiment.mjs', ..., { env: &lt;显式白名单&gt; }) 派生独立实验 worker 进程。env 只含 OPTIMIZER_MODEL、OPTIMIZER_ENDPOINT、OPTIMIZER_API_KEY、PAPER_AGENT_PLATFORM_URL、PATH、HOME（非密），**绝不含** PAPER_AGENT_RSI_TOKEN_SECRET、PAPER_AGENT_WORKER_TOKEN、PAPER_AGENT_RSI_RUNNER_TOKEN、S3/DB 凭证或任何 X-Paper-Agent-*；
- 监督进程通过 IPC（process.send({ type: 'runner-token', experimentId, token })，只存在内存不落盘不打印日志）把已签 rsitok 传给子进程，子进程调用 workers/rsi/lib/token-store.mjs 的 setRunnerToken(experimentId, token) 存入模块内存 Map；桥接/Selector/Guard/Persist/Finalize 插件在 create(config, services) 中按 config.experimentId 从 Map 取令牌（单测可回退 process.env[runnerTokenEnv]）。
- Recipe YAML bindings.*.config 不放任何令牌，只保留 runnerTokenEnv 键名兼容单测；优化器 agent.pi 即使通过 bash 执行 env 也拿不到平台高权限令牌与签名密钥。UC-05 以子进程环境键名快照断言不含 PAPER_AGENT_RSI_TOKEN_SECRET 与任何 rsitok 值，并核对日志/数据库/Prompt 中无 OPTIMIZER_API_KEY 明文。

### 4. Dockerfile 与构建上下文方案

- 根 .dockerignore 实测排除 workers、packages、vendor、**/node_modules 等，因此 platform-app 用的根上下文**无法** COPY workers/rsi；docker-compose.rsi.yml 的 rsi-runner.build.context 固定为 ../../workers/rsi（相对 deploy/compose），dockerfile: Dockerfile。
- 新增 workers/rsi/.dockerignore：排除 .work、.upstream/arsi-source/.git、src（上游 TS 源，不排除 dist）、tests、web、examples、docs、.github、*.log；**放行** .upstream/arsi-source/dist、package.json、pnpm-lock.yaml、pnpm-workspace.yaml 与 node_modules。
- 已实测 .upstream/arsi-source/node_modules 是 pnpm hoisted 布局（node_modules/.modules.yaml 的 hoistPattern: ["*"]，559 MB；除 .bin/* 外无符号链接，且 .bin 符号链接均为相对路径如 ../acorn/bin/acorn），dist 13 MB。多阶段 Dockerfile 在 node:24.22.1-bookworm-slim 中 COPY .upstream/arsi-source/{dist,package.json,pnpm-lock.yaml,pnpm-workspace.yaml,node_modules} /app/arsi/，随后用 node -e "import('/app/arsi/dist/src/index.js').then(m => { if(!m.createRuntime || !m.Recipe || !m.defineContract) process.exit(1) })" 做构建期完整性自检，并用 arsi.version 与构建参数校验锁定提交；运行阶段只 COPY --from=arsi-assets /app/arsi /app/arsi + COPY src lib proposer.md package.json /app/rsi-runner/，创建 /app/.work 与非 root 用户 rsi。镜像构建**不联网 clone 上游**（规格 §2.1「镜像内 checkout + pnpm install/build」的措辞按此已验证方案落地：宿主按 bootstrap-arsi.sh + pnpm --frozen-lockfile + pnpm build 准备只读上游，镜像 COPY 已构建产物；镜像约 1–2 GB 在内网本地可接受，可靠性优先）。
- **明确不走 esbuild 单文件打包**：src/runtime/builtins.ts:78-93 用 fileURLToPath(new URL('../policies/...', import.meta.url)) 读取内置 Policy YAML，Reflection 提示词也通过 import.meta.url 定位（validation.ts:295, 383）；esbuild 内联后这些 import.meta.url 相对路径会失效。pnpm deploy --prod 瘦身作为可选后续优化，首期保留完整目录结构。

### 5. Java 端持久、收尾与实时对照查询落点

- web/InternalRsiController.java（R04 建、R06 追加两条路由）：POST /internal/v1/rsi/experiments/{id}/rounds/persist、POST /internal/v1/rsi/experiments/{id}/finalize，仅接受 RSI_RUNNER 且 token.experimentId == id，沿用 application/problem+json 错误体。
- service/RsiExperimentLifecycleService.java（新增，单事务）：注入 RsiExperimentRepository、RsiRoundRepository、BenchmarkRunRepository、BenchmarkResultRepository、BenchmarkRunMetrics；负责 /rounds/persist 的 selectorReason JSON 与 accepted 一致性校验（不一致 422 INVALID_SELECTOR_REASON）、轮次 upsert、409 ROUND_CANDIDATE_CONFLICT、selected_round_no 更新；负责 /finalize 的测试完整性判定（testOneComplete）、valDelta/testDelta 百分点计算、summary.result 快照、executionStatus/adoptionStatus 终态写入，以及 allowFromRunning 补救路径（仅 RSI_RUNNER 可在 RUNNING 时同事务先迁 INDEPENDENT_TESTING 再收尾，否则 409 INVALID_RSI_TRANSITION）。**绝不触碰 agent_releases 与 agents 表**。
- service/RsiIndependentTestQueryService.java + web/AdminRsiExperimentController.java（R04 建、R06 扩展）：在管理员详情接口实时按 benchmark_runs/benchmark_results 派生 baselineValidation、rounds[i].valComparison / trainRun、independentTest（含 h0/ht/逐例 cases/testDelta/valDelta/testIncomplete/warning）、usage；summary.result 仅作审计快照，页面只展示实时值，避免两套数字不一致（详见 [data-model.md](./data-model.md) §5）。
- 复用 BenchmarkRunMetrics.compute(...) 得到五态计数、decidableCount、passRate、coverageRate，R06 只在百分点差值处做 2 位小数四舍五入；不新增 Flyway 迁移，所有 UPDATE 禁止触碰 benchmark_runs.frozen_manifest_json。

### 6. R04 / R05 前置依赖与 R06 对它们的少量补充

| 前置模块 | 依赖内容 | R06 补充（不偏离既有验收口径） |
| --- | --- | --- |
| R04（009） | GET /internal/v1/rsi/queue、/experiments/{id} 的 usage.usedCaseExecutions 与 runningSince、/runs/{runId}/comparison、/status、/runs、rsitok 权限矩阵与 9 态迁移表、管理员创建/详情/取消 | 确认 /comparison 含 modelFingerprint、modelParametersHash、evalImageDigest；创建入参补 reflectionEnabled、regressionTolerance、guardCaseIds（写入 summary.frozen）；/status 入 RUNNING 时可选 optimizerResource（≤256 字符） |
| R05（010） | evaluator.paper-benchmark（contract.agentbench）、buildTargetSchema、verifyCandidateDiff、Bundle 上传与沙箱挂载、context.facts 的 'rsi-paper-bridge-state' 游标含 baselineValRunId/baselineDurationMs | 令牌读取统一走 workers/rsi/lib/token-store.mjs 内存 Map（使子进程 process.env.PAPER_AGENT_RSI_RUNNER_TOKEN 始终不存在）；rsi.target-guard 复用 verifyCandidateDiff 输出并补充 guardDetailCode/skipOutcomeKind |

## Complexity Tracking

> Constitution Check 无违规项，本节为空（不填写假想违规）。

| Violation | Why Needed | Simpler Alternative Rejected Because |
| --- | --- | --- |
| — | — | — |
