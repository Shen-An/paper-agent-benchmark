# Phase 0 Research · R06 多轮 RSI 与独立测试

**Feature**: [spec.md](./spec.md) · **Plan**: [plan.md](./plan.md)

本文件记录 R06 实施前对锁定上游 ARSI `791be8e7fb9c537e9bf19796a1db289028b24141`（workers/rsi/.upstream/arsi-source）、仓库代码与 Docker 构建上下文的逐项查证结论。所有源码路径均相对于上游根目录，除特别标注外只读、不修改。

## D1：真正执行实验 / Policy 的 API 入口

- **Decision**：宿主通过 `await createRuntime({ rootDirectory, homeDirectory: false, directory })` 建立隔离运行时，先 `runtime.registry.registerOperation(...)` / `registerPolicy('policy.paper-wikiskill', path)`，再 `await runtime.manager.run(recipePath, { id: 'arsi-' + platformExperimentId, signal: abortController.signal })` 执行整场实验；`Recipe.load` 做 UC-01 结构预检；`abortController.abort()` 或 `runtime.manager.cancel(id)` 取消；`runtime.dispose()` 收尾。生成的 `recipe.yaml` 顶层必须 `watchdog: false`。
- **Rationale**：
  - `src/runtime/context.ts:16-21` 的 `Runtime` 接口只有 `{ context, manager, registry, dispose() }`，**没有 `runtime.run`**；`createRuntime` 在 `src/runtime/context.ts:41-68`，内部 `registerBuiltins(registry)`。
  - `src/runtime/manager/index.ts:205-221` 的 `Manager.run(recipePath, options)` 才是执行入口；`RunOptions` 定义在 `105-116`（`id?`, `signal?`, `resume?`, `native?`, `allowNativeAuthInDocker?`, `onLogRedactor?`）；`Manager.execute` 在 `1117-1158` 调 `executeControlledPolicy(policy, { input: recipe.policyInput, config: recipe.policyConfig, ... })` 驱动步骤；成功返回 `{ ...this.get(id), status: 'succeeded', output, evolution, usage, durationMs, finishedAt }`（`1148-1171`），abort 向上 reject。
  - `src/runtime/manager/index.ts:299-318` 的 `manager.cancel(id)` 写 `controls` fact 并 abort session。
  - `src/contracts/recipe.ts:101-103` 允许顶层 `watchdog: false`；`src/runtime/watchdog/supervisor.ts:84-150` 默认开启时 `runWithWatchdog` fork 监督 worker（注释 `"Worker requests carry file paths and plugin directories, not host callbacks"`），宿主 `registerOperation` 注入的自定义插件不会进入子进程；`supervisor.ts:136-150` 在 `raw.watchdog === false` 时 `return ordinary(raw)`，直接在宿主进程用同一 `runtime.manager` / `registry` 执行。
  - `safeId` 正则 `^[A-Za-z0-9][A-Za-z0-9._-]*$`；`options.id` 用 `'arsi-' + platformExperimentId`，每个平台实验只跑一次，不复用同一 ARSI id 重跑。
  - `src/runtime/registry/index.ts:81-91, 97-119, 199`：`registerOperation` 内部调 `registerContract`，重复 ID 抛 `Duplicate ID`；`Recipe.load` 在 `src/runtime/loaders/recipe.ts:136-145`。
- **Alternatives considered**：① 臆造 `runtime.run(recipe)` 或 `runtime.executePolicy(...)` —— 上游源码无此方法，直接排除；② 不写 `watchdog: false`，改为用 `pluginDirectories` 让监督 worker 加载自定义插件 —— 需额外打包/注册目录且违背单进程内存令牌隔离，且 `supervisor.ts:152-159` 明确自定义 stores 需要 `watchdog: false`；③ 每个 Policy 步骤单独手写调用 —— 会绕开上游 Policy 校验、Memory/Reflection 边界调度与预算账本，排除。

## D2：memory-agent / reflection-agent 默认注册与绑定

- **Decision**：不额外注册 Memory/Reflection operation；`memory.yaml` / `reflection.yaml` 不写 `implementation.ref`，Recipe 用 `memory: { configFile: ./memory.yaml }` 与 `reflection: { configFile: ./reflection.yaml }`（关闭时 `reflection: false`）引用。
- **Rationale**：`src/runtime/builtins.ts:48-94` 的 `registerBuiltins` 默认注册 `memoryDefinition`（`id: 'memory.experience'`，`src/plugins/memory-agent/index.ts:9-19`）、`reflectionDefinition`（`id: 'reflection.agent'`，`src/plugins/reflection-agent/index.ts:9-19`）、`proposerDefinition`（`'proposer.agent'`）、`piDefinition`（`'agent.pi'`）、`metricSelectorDefinition`（`'selector.metric'`）、`agentbenchDefinition` 和 10 个内置 Policy。`src/runtime/evolution/validation.ts:266-298` 在缺少 `implementation.ref` 时默认指向 `memory.experience` / `reflection.agent`，通过 `defaultAgentBinding`（`src/runtime/loaders/agent-binding.ts:26-37`）自动创建 `_evolutionAgent`（`agent.pi`），注入 `agentRef: 'agent'`、Memory 的 `policyRef: 'policy.memory.dreaming'`、Reflection 的 `prompt`；`experimentBindings`（`src/runtime/evolution/bindings.ts:28-46`）注入 `_memory`/`_reflection`；`RuntimeEvolutionCoordinator`（`src/runtime/evolution/coordinator.ts:39-198`）订阅 `rsi/policy-boundary-completed` 触发 `remember` / `reflect`。`validation.ts:172` 表明 `reflection` 未显式配置时默认关闭，因此 `reflectionEnabled=true` 必须显式写 configFile。
- **Alternatives considered**：在 `rsi-runner` 重复 `registerOperation` 同 ID —— 触发 `Duplicate ID`（`registry/index.ts:114-118`）；在 `memory.yaml` 写 `implementation.config.prompt` —— 上游已删除该字段（schema 拒绝），排除。

## D3：优化器子进程 env 隔离与令牌读取

- **Decision**：`rsi-runner` 监督进程持有 `PAPER_AGENT_RSI_TOKEN_SECRET` 并签发 `rsitok`；每场实验 `child_process.fork` 独立执行子进程，显式白名单 env 仅含 `OPTIMIZER_MODEL`、`OPTIMIZER_ENDPOINT`、`OPTIMIZER_API_KEY`、`PAPER_AGENT_PLATFORM_URL`、`PATH`、`HOME`；`rsitok` 通过 IPC 传入子进程内存 Map（`workers/rsi/lib/token-store.mjs` 的 `setRunnerToken`），插件 `create(config, services)` 从 Map 按 `config.experimentId` 读取（单测回退 `process.env[runnerTokenEnv]`）。
- **Rationale**：`src/plugins/agent-pi/schema.ts:29-91` 无 env/cwd/隔离配置项，`api_key` 必须写 `${VAR}` 形式（`pattern: '^$\{[A-Za-z_][A-Za-z0-9_]*\}$'`），`resolveModelConfig`（`src/plugins/agent-pi/session.ts:33-58`）每次执行时从 `process.env` 解析；`createAgentPi`（`service.ts:15-72`）在进程内运行 Pi SDK；`projectTools(cwd)`（`src/plugins/agent-pi/project-tools.ts:11-23`）提供 `read`/`bash`/`edit`/`write`，注释 `"Native SDK tools retain normal host access; task instructions are not a sandbox"`，`bash` 能读宿主环境变量。因此「单进程内删除 `process.env` 敏感键」不足以抵抗 Pi bash 读取其他环境变量与子进程继承，进程级白名单 + 非 env 令牌注入是唯一稳妥解。它与 011 FR-008 目标完全一致。
- **Alternatives considered**：① 只把 `PAPER_AGENT_RSI_RUNNER_TOKEN` 传给插件并在 `agent.pi` 前 `delete process.env` —— 与 Pi 同进程共享 env，且 R05 `evaluator.paper-benchmark` 在执行期读 env，时序脆弱；② 仅用 `textOnly: true` 关闭 Pi 工具 —— 会破坏 `proposer.agent` 的 `delivery: files` 文件编辑能力；③ 把令牌写进临时文件 0600 —— 落盘会扩大泄露面，IPC 内存传递更安全。

## D4：Dockerfile 构建上下文与 ARSI 依赖交付

- **Decision**：构建上下文固定为 `workers/rsi`（`docker-compose.rsi.yml` 中 `context: ../../workers/rsi`），新增 `workers/rsi/.dockerignore` 放行 `.upstream/arsi-source/dist` 与 `node_modules`；Dockerfile 多阶段 `COPY` 已构建好的 ARSI `dist` + 完整 hoisted `node_modules` + `package.json`/lockfile，构建期做 `import('/app/arsi/dist/src/index.js')` 导出自检并用 `arsi.version` 校验锁定提交；镜像内不联网 clone / `pnpm install`。
- **Rationale**：根 `.dockerignore` 明示排除 `workers`、`packages`、`vendor`、`**/node_modules`，若用根上下文 COPY 不到 `workers/rsi`。实测 `.upstream/arsi-source` 已 `pnpm install --frozen-lockfile` + `pnpm build`：`dist` 13 MB，含 `dist/src/index.js`、`dist/src/policies/*/policy.yaml`、`dist/src/plugins/reflection-agent/prompt.md` 等 `import.meta.url` 相对资源；`node_modules` 559 MB 为 pnpm hoisted 布局（`node_modules/.modules.yaml` `hoistPattern: ["*"]`），除 `.bin/*` 外无符号链接，`.bin` 链接均为相对路径（如 `../acorn/bin/acorn`），整目录 COPY 后相对解析继续有效。镜像约 1–2 GB 在内网本地可接受。
- **Alternatives considered**：① 根上下文 + 镜像内 `git clone` 与 `pnpm install --frozen-lockfile` —— 根 `.dockerignore` 排除 `workers`，且镜像构建依赖外网/上游仓库可用性，供应链与可复现性差；② esbuild 将 `workers/rsi` 与 ARSI 打成单文件 `.mjs` —— `src/runtime/builtins.ts:78-93` 用 `fileURLToPath(new URL('../policies/...', import.meta.url))` 加载内置 Policy YAML，`validation.ts:295, 383` 同理定位提示词，内联后 `import.meta.url` 路径失效，排除；③ `pnpm deploy --prod` 瘦身 —— 可作为后续可选优化，首期以可靠复现优先。

## D5：/finalize 中「测试完整完成」与 allowFromRunning 补救路径

- **Decision**：`testOneComplete(run)` 固定为 `run != null && run.status == 'COMPLETED' && PENDING_REVIEW == 0 && NOT_RUN == 0`（`INFRA_ERROR` 允许但如实展示）。`bothComplete == true` → `executionStatus = COMPLETED`、`adoptionStatus = CANDIDATE_READY`；`false` → `executionStatus = COMPLETED_INCOMPLETE_TEST`、`adoptionStatus = NONE`、`testDelta = null`、`warning = '独立测试验证未完成'`。`/finalize` 默认仅接受 `INDEPENDENT_TESTING`；仅 `RSI_RUNNER` 显式传 `allowFromRunning: true` 且当前 `RUNNING` 时，在同一事务先迁 `RUNNING → INDEPENDENT_TESTING` 再收尾，用于硬预算熔断后补救盲测；预算硬顶导致测试未完整完成则 `BUDGET_EXHAUSTED` / `adoptionStatus = NONE`。
- **Rationale**：[spec.md](./spec.md) §2.1 第 4 节与 §5 明确三态口径与 `BUDGET_EXHAUSTED` 保持 `NONE`；`INFRA_ERROR` 是运行内已判定异常用例，不属于中途中断；`PENDING_REVIEW` 与 `NOT_RUN` 说明测试未完整判定。`allowFromRunning` 解决 Policy 在循环阶段硬熔断未能执行 `enterIndependentTesting` 时仍需保住 `2 × test` 预算跑盲测的场景，且强制同事务，避免留下非法中间态。
- **Alternatives considered**：把 `INFRA_ERROR > 0` 也算不完整 —— 与规格固定四条件冲突，误判环境单机故障为实验中断；让 `/finalize` 无条件允许从 `RUNNING` 收尾 —— 会绕过 `INDEPENDENT_TESTING` 状态审计与 R04 状态机，排除。

## D6：summary.result 快照与实时查询一致性

- **Decision**：`/finalize` 写入 `summary.result`（`stopReason`、`selectedRoundNo`、`finalCandidateVersion`、`hTEqualsH0`、`valDelta`、`testDelta`、`testH0RunId`、`testHtRunId`、`testIncomplete`、`warning`、`finalizedAt`）作为审计快照；管理员详情的 `independentTest.testDelta` / `valDelta` 与逐例 `cases` 一律从 `benchmark_runs` / `benchmark_results` 实时派生，页面只展示实时值；当 `executionStatus == 'COMPLETED_INCOMPLETE_TEST'` 时即使后续人工复核把运行改为 `COMPLETED`，终态不回退修改且 `testIncomplete` 保持 `true`、`testDelta` 保持 `null`。
- **Rationale**：[spec.md](./spec.md) §2.1 第 7 节与 §8 明确「详情独立测试 `testDelta` 统一返回实时计算值，`summary.result` 快照仅作审计字段保留」「终态不改写、警示保持」；这样既满足审计可追溯，又不会在页面出现两套不一致数字或把半完成差值冒充完整结果。
- **Alternatives considered**：页面直接展示 `summary.result` 快照 —— 管理员复核后实时值与快照分歧，且 UC-04 场景 B 可能显示误导性非零值；把 `testDelta` 缓存到 `rsi_rounds` —— 违反 §5「不缓存派生 delta 到 `rsi_rounds`」，排除。

## D7：四项守卫、整数交叉相乘与预算双账本

- **Decision**：`selector.paper-dec05` 直接实现上游 `metricSelectorContract`（`contract.selector-metrics`，10 个必填输出键），四项判定与 `reasonCode` 优先级抽成纯函数 `workers/rsi/src/core/selector-decision.mjs`；`comparable` 显式检查 `runCompleted` + M5-06 五项（`suiteId`/`corpusRev`/`evaluatorVersion`/`executionConditions`/`decidableCaseSet`），不依赖 `comparisonScopeKey`；覆盖率与通过率比较用整数交叉相乘；预算判定抽成纯函数 `workers/rsi/src/core/budget-decision.mjs`，公式 `used + (trainCount + valCount) + 2 × testCount <= caseExecutionLimit` 与墙钟 `elapsedMs + 2 × baselineDurationMs < elapsedWallMs`，不足则 `budgetOk=false` 经 `control: break` 优雅退出。
- **Rationale**：[spec.md](./spec.md) §2.1 第 2/4 节与 UC-02 八种组合要求 100% 确定性；`src/contracts/plugin-types/selector-metrics.ts:20-88` 给出权威 10 键 output_schema；纯函数拆分使 R05 Spike 降级路线（独立实验执行器）能复用同一判定逻辑，避免两套实现漂移。
- **Alternatives considered**：浮点 passRate 直接比较 —— 有精度误差且无法堵死分母投机；仅看 `comparisonScopeKey` —— 007 的五元组不含 `corpusRev`/`evalImageDigest`/`modelParametersHash`/可判定集合，UC-02 组合 ⑦ 明确要求拒绝，排除。

## D8：Policy 结构、Memory/Reflection 证据隔离与版本追踪

- **Decision**：按 [spec.md](./spec.md) §2.1 第 3/5 节的权威骨架实现 `policy.yaml`（只用 `invoke`/`state`/`if`/`loop`/`control`，`use` 全部在 `require` 声明，跨分支值经 `state` 收敛）、`memory.yaml`（`includeSteps: [train]` + 全量非 train `excludeSteps` + `view: training-summary` + `maxMaterialBytes`）、`reflection.yaml`（`includeSteps: [train, propose]` + `targets.include: { proposer: ['/prompt'] }` + `loop-iteration`）；`persistRound` 从 `context.facts` 的 `calls`/`evolution-runs`/`revisions` 计算 `memory_version`/`reflection_version` 并写入 `rsi_rounds.summary` JSON。
- **Rationale**：已对照上游 `src/runtime/evolution/validation.ts:157-403`、`src/runtime/evolution/evidence.ts:368-370`、`src/shared/policy-expression-syntax.ts` 核实：凡进入证据集的调用若 `output.measurementRef` 为字符串会被 `addMeasurement` 拉入测量快照，故 `select` 绝不可进 Reflection 证据；`ResourceSelection` 要求字符串数组或 `'*'`，故 `['/prompt']` 正确；上游 `flow.ts`/`scope.ts` 子块 `completed` 不回传父作用域，故跨分支只经 `state`。
- **Alternatives considered**：把 `select` 加入 Reflection 证据 —— 会把验证 Measurement 拉入优化器上下文，直接违反 AC-M6-03；Reflection 用 `loop-end` —— 修订发生在循环之后，无法用于下一轮提议，排除。

## D9：Java 端落点与零迁移

- **Decision**：不新增 Flyway 迁移；在 R04 的 `InternalRsiController` 追加 `/rounds/persist` 与 `/finalize`，由新建 `RsiExperimentLifecycleService`（单事务，配合 `RsiExperimentRepository`/`RsiRoundRepository`）实现；管理员详情由 `RsiIndependentTestQueryService` 实时派生；复用 `BenchmarkRunMetrics.compute(...)` 与 `CanonicalJson`。
- **Rationale**：[spec.md](./spec.md) §5 明确只用 V001–V004 已有列；`BenchmarkRunMetrics.java` 已提供五态计数、`decidableCount`、`passRate`、`coverageRate` 的权威公式，复用可避免口径漂移；单事务与 `FOR UPDATE` 保证 `selected_round_no`、轮次行、终态一致性，且完全不触碰 `agent_releases`/`agents`。
- **Alternatives considered**：新增 `rsi_independent_test_result` 表缓存派生结果 —— 违反 12 表 0 外键与不缓存派生 delta 的约束；把计算放在前端 —— 破坏单一权威数据源与 F5 刷新一致性，排除。

## D10：R04 / R05 前置依赖与接口补充

- **Decision**：把 R04 的 `GET /queue`、`usage.usedCaseExecutions`、`/comparison` 的 `modelFingerprint`/`modelParametersHash`/`evalImageDigest`、`reflectionEnabled`/`regressionTolerance`/`guardCaseIds`、`optimizerResource` 与 R05 的 `evaluator.paper-benchmark`、`buildTargetSchema`、`verifyCandidateDiff`、Bundle 上传/挂载、`context.facts` 游标 `baselineValRunId`/`baselineDurationMs` 列为前置；R06 仅对 R05 提出令牌来源改为共享内存 Map 的少量补充、对 `rsi.target-guard` 补充 `guardDetailCode`/`skipOutcomeKind`。
- **Rationale**：[009](../../specs/009-rsi-splits-evidence-isolation/spec.md) §2.1/§3.2 与 [010](../../specs/010-rsi-candidate-evaluation/spec.md) §2.1 第 5 节已定义这些接口与游标；[spec.md](./spec.md) §9 明确三份规格接口分工已对齐。
- **Alternatives considered**：在 R06 重造 R04/R05 接口 —— 会造成重复实现与跨规格口径冲突，排除。
