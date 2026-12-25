# RSI 策略可插拔详细设计

这份文档接在 [02 评测运行执行链与平台容器化详细设计](02-benchmark-evaluation-execution-detailed-design.md) 后面。02 讲的是把一个 Agent 版本和一套题送进 Docker 沙箱跑出逐题结果；这份讲的是让 Agent 自己改行为 Prompt 和 Skill，改完拿题考，考得更好才留用，以后还能换别的方法。章节顺序按 01/02 对齐。

第 3 章从一道引错表号的题讲起，把 ARSI 的名词和三种内置策略过一遍；后面几章讲怎么把它接到 008 已验收的评测链上，以及以后怎么插 Harness²、GEPA 或第三方方法。

这份是实施前的目标设计，不是已交付清单。设计核对基于 ARSI 最新提交 `791be8e7fb9c537e9bf19796a1db289028b24141`（2026-12-25 校准，上游已把候选管理从 `application.agentbundle` 改为 `application.harness` 原生插件资源树）；写这份文档时（2026-12-24），`R04`/`R05`/`R06` 在 [breakdown.md](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) 里都还是「待规格」，仓库里的 `workers/rsi/` 只有 Recipe/Target 骨架和一个会直接抛异常的 Evaluator 桩。下面给出的字段、接口、状态口径是实施和验收要对齐的目标；仓库里已有的东西会写明「已有」。

首期落地 WikiSkill（PRD/SRS 与现有 Recipe 已拍板）。底座按方法无关设计，ARSI 内置的 Harness²、GEPA 和后续第三方方法都通过同一套契约接入。

## 1. 基本信息

| 项 | 内容 |
| --- | --- |
| 项目 | paper-agent-benchmark · 阶段 3：RSI 与 Docker 沙箱联调 |
| 对应 OpenSpec 子需求 | `paper-agent-benchmark-platform` 下的 R04（三集与证据隔离）、R05（ARSI 候选评测接入）、R06（多轮 RSI 与独立测试），见 [breakdown.md](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) |
| 配套 Spec Kit 规格 | [009 R04 三集与证据隔离](../../specs/009-rsi-splits-evidence-isolation/spec.md)、[010 R05 ARSI 候选评测接入](../../specs/010-rsi-candidate-evaluation/spec.md)、[011 R06 多轮 RSI 与独立测试](../../specs/011-rsi-multiround-independent-test/spec.md)（2026-12-25 规格已编写，状态「待实现」） |
| 父需求与任务 | [proposal.md](../../openspec/changes/paper-agent-benchmark-platform/proposal.md)、[tasks.md](../../openspec/changes/paper-agent-benchmark-platform/tasks.md) 第 5 章 |
| 已拍板基线 | DEC-04（正式判分禁用 LLM-as-Judge）、DEC-05（0 退化晋级门槛、硬预留 2×独立测试预算、9 态实验状态机，首期中断不自动续跑） |
| 外部框架 | [ARSI](https://github.com/ARSI-LAB/ARSI)，锁定提交 `791be8e7fb9c537e9bf19796a1db289028b24141`（见 [arsi.version](../../workers/rsi/arsi.version)）；Node `>=24.22.1 <25` / pnpm `11.22.0` |
| 复用底座 | 008 已验收的 Benchmark 运行链：平台 `platform-app`、Worker、`sandbox-runner`、规则判分、007 受控模型通道 relay、MySQL 8.4、S3 |
| 沙箱与 DSH | 固定 DSH `0.2.2-rc.5`、固定评测镜像摘要，论文 Agent 原生插件资源树内容寻址后只读挂载 |
| 文档日期 | 2026-12-24 |

## 2. 变更历史

| 阶段 | 日期 | 变化 |
| --- | --- | --- |
| 初始设计 | 2026-12-24 | 编写本设计：零基础讲清 ARSI 及其三种内置策略，确定「底座方法无关 + 策略可插拔」分层、候选 Bundle 进沙箱方案、RSI 运行受理/证据隔离/通用守卫/状态机口径，以及后续接入 Harness²、GEPA 和第三方方法的扩展步骤 |
| 补充 WikiSkill 首期具体设计 | 2026-12-25 | 新增第 5 章：首期示例预算账本、Recipe/Target/Policy/Proposer/Memory/Reflection/Evaluator/Selector 目标形态、五态映射表与一轮完整数据流，原第 5–10 章顺延为第 6–11 章 |
| 对齐 ARSI 最新提交 | 2026-12-25 | 上游升级到 `791be8e7fb9`，删除 `application.agentbundle` 与 `agent-bundle-core`，改为 `application.harness` 原生插件资源树；Proposer 改为默认直接编辑 `candidate/` 文件，Memory 改为 Lead/Analyzer/Organizer/Recommender 多角色经验库；同步修订第 1、4、5、9、11 章与 `arsi.version` |
| 编写 R04–R06 Spec Kit 规格 | 2026-12-25 | 新增 `specs/009`（R04）、`specs/010`（R05）、`specs/011`（R06）三份 `spec.md`，回填 `breakdown.md` 与 `tasks.md` 子需求映射（状态「待实现」）；对照上游 `steps.ts`/`flow.ts`/`expression.ts`/`runtime-evolution.ts`/`measurement.ts` 源码校正 6.3、6.5–6.7、9.1 的 Policy 绑定与状态写入、Reflection 目标指针、Measurement 字段契约细节 |

## 3. 需求描述

管理员审好用例、发布冻结评测集、跑完基线之后，下一步想知道：论文 Agent 能不能自己发现错误，改自己的行为 Prompt 或 Skill，并且在没见过新题的前提下证明真的变好了。这就是 RSI（Recursive Self-Improvement，递归自我改进）。

这一批用 [ARSI](https://github.com/ARSI-LAB/ARSI) 跑改进循环，把 008 已验收的 Docker 沙箱评测链当考场：训练集提供失败样本，验证集每轮挑版本，独立测试集做最终验收。首期用 WikiSkill，底座按方法无关构造，后续接 Harness²、GEPA 或第三方方法。

### 3.1 RSI 和 ARSI

RSI（Recursive Self-Improvement，递归自我改进）：Agent 自己改行为 Prompt 和 Skill，改完拿题测，考得更好才留用，重复几轮。

ARSI 是开源框架，已经实现了「生成候选 → 评测 → 决定留不留 → 重复」的循环，以及经验记忆和插件机制。我们直接用它驱动循环，把评测换成 008 的规则判分和 Docker 沙箱。

### 3.2 从一道引错表号的题看一轮

假设有一道题失败了：

> 用户问：「论文表 2 的两组结果能直接比较吗？请给出实验条件和出处。」
> Agent 表号引对了，却把表 1 的实验条件安到了表 2 上。

ARSI 一轮按下面六步走：

1. 出题（训练集）：把这类失败整理成可复跑的题，让当前版本先做一遍，收集失败证据。
2. 提议（Proposer）：一个 LLM 看失败证据，改一句话，例如在 `SKILL.md` 里加「引用表格前，先核对实验条件与表号是否对应」。改完的文件叫候选版本。
3. 护栏（Target）：允许改行为 Prompt 和指定的 `SKILL.md`；工具代码、权限规则、插件入口、依赖锁禁止改。
4. 考试（Evaluator）：用另一批没见过的题（验证集）分别考旧版和候选版，按可核查规则判分，不用大模型打分（DEC-04）。
5. 录取（Selector）：候选必须同时满足可比、覆盖率不降、原通过题 0 退化、通过率严格提高（DEC-05）。满足就作为下一轮起点，否则继续用旧版。重复 2 轮。
6. 毕业考（独立测试集）：用从头到尾没参与改进的一批题，同时考初始版 H0 和最终版 HT，出对比报告；由人决定是否上线，不自动切换。

三套题分开是为了防止背答案。训练集用来找错和改 Prompt，验证集决定这一版留不留，独立测试从头到尾不参与改进。拿训练题验收，Agent 记住答案就能「进步」，看不出真实变化。

### 3.3 ARSI 名词

| ARSI 名词 | 含义 | 在 ARSI 里的作用 |
| --- | --- | --- |
| Recipe | 一份实验配置（`recipe.yaml`） | 写明这次「改什么（Application）、用哪种方法（Policy）、谁干活（bindings）、考哪些题、最多花多少预算」。一次实验绑定一份 Recipe |
| Application | 被改的对象，以及「怎么把一个候选变成能考试的实例」 | 本项目是 `application.harness`：管理 DSH 原生插件资源树的基线、候选登记、白名单校验和版本谱系（旧版 `application.agentbundle` 已在上游删除） |
| Target | 允许改的文件清单（`target.yaml`） | 精确到路径的白名单/黑名单与字节限额；超出即拒绝 |
| Policy | 循环步骤表（`policy.yaml`） | 用声明式 YAML 写「先跑什么、再跑什么、满足什么条件循环/停止」，是不同 RSI 方法的载体 |
| 插件（Plugin） | 实现某个职责的可替换模块 | 按 contract（输入/输出规格）插拔：Proposer 提议、Evaluator 判卷、Selector 录取、Agent 提供优化器模型调用 |
| Measurement | 一次考试的成绩单 | ARSI 统一格式 `rsi.measurement/v1`：包含候选身份、状态、可比条件、逐题条目和证据索引 |
| Memory | 经验条目 | 每轮看完训练证据后写一条版本化经验，如「引结论前先核对实验设置和原表」，下一轮提议时读 |
| Reflection | 提议者复盘 | 轮末改提议者自己的提示词/资源，不改被测 Agent |

### 3.4 三种内置策略

ARSI 的定位是「多种自我改进策略共用一个框架」（README 原文：*Multiple self-improvement strategies in one framework*）。针对 Agent 的内置策略有三种，差别在循环怎么组织、候选搜索空间多大：

| 策略（Policy） | 怎么改 | 搜索空间与代价 | 是否有训练/验证/测试三套题 |
| --- | --- | --- | --- |
| WikiSkill | 一条线逐轮改进：做训练题 → 改一版说明书 → 用验证题判留不留 → 记经验 → 下一轮 | 每轮 1 个候选，稳、省预算 | 有，与我们的三集隔离口径最贴合 |
| Harness² | 每次都从同一个固定基线出发，分别试「通用改进」和「针对某类题的改进」，再组合起来匿名比较 | 多条分支 + 组合，空间中等 | 无此分工，按验证题组织 |
| GEPA | 同时养一群候选，像生物进化一样变异、交叉，按帕累托前沿挑父代一代代演化 | 群体搜索，空间最大、评测次数最多 | 反馈题与选择题分离，但不是我们的三集语义 |

两点容易混：

1. 帕累托前沿是 GEPA 内部挑候选的机制，跟选哪种方法无关。多指标下（例如通过率、耗时）互不支配的一批候选构成帕累托前沿：A（80%，2 秒）和 B（85%，4 秒）谁也没全面压过谁，都在前沿上；C（80%，5 秒）被 A 支配，淘汰。GEPA 保留前沿上的多样性继续演化。WikiSkill 和 Harness² 都不用帕累托。一次实验结束交给平台的都是一个待审批候选加对比报告，不会摆一堆并列候选给管理员挑。
2. 多个 Recipe 不是一次实验同时试多种方法再自动挑最优。一份 Recipe 对应一次实验。多份 Recipe 用来适配不同优化对象/方法/预算，YAML 进 Git 方便复现；或者在同一套题集、目标模型、预算下分别跑不同 Recipe，做跨实验的方法对照，由人看报告决定。ARSI 不会自动跑完所有 Recipe 选最优。

选 Recipe 和选 Policy 是两层事：

```
选哪份 Recipe   = 选方法论（一次实验选定一种，跨方法靠离线对照）
        |
        v
方法内部怎么扩候选空间 = Policy 的职责（单线 / 分支组合 / 群体帕累托）
```

### 已知限制

- 本设计为实施前目标；ARSI Spike 未通过前，不承诺一定走「ARSI Runtime 内自定义 Policy」路线，SRS FR-M6-07 与 [design.md:249](../../openspec/changes/paper-agent-benchmark-platform/design.md#L249) 已预留独立实验执行器的降级方案。
- `policyId` 命名、方法目录的展示形态、以及跨方法对照报告的字段口径待 R04 规格与维护台交互一起定。
- Memory/Reflection 版本列是否新增到 `rsi_rounds`（V004）还是写入 `summary` 审计快照，待 R04 落库设计时定；跨方法多候选的候选明细表不在首期。
- 快照与对象保留期限、优化器模型选择与配额、首个标准模型通道，沿用 [design.md Open Questions](../../openspec/changes/paper-agent-benchmark-platform/design.md#L283) 的待定项，待首批联调和基线数据校准。

## 4. 功能拆分

分三块写：底座要补的五个构造（4.2）、底座不写死的四条契约（4.3–4.4）、策略层的文件清单与扩展步骤（4.5–4.6）。WikiSkill 的配置形态在第 6 章，循环与预算在第 8 章。

### 4.1 底座和策略层的分工

策略层放各方法的 Recipe 和 Policy：首期 `policy.wikiskill` 逐轮改进加 Memory/Reflection，后续可以挂 `policy.harness2`（多分支试、组合、匿名比较）、`policy.gepa`（群体变异、交叉、帕累托选择）或第三方 Policy。换方法主要动这一层。

底座是所有方法共用的，写一次：

1. 三集与准入：`RSI_TRAIN` / `RSI_VAL` / `RSI_TEST`、`caseKey` 互斥。
2. 证据权限：优化器只能读本实验训练证据，碰验证/测试返 403。
3. 候选资源树：白名单校验、内容寻址、只读挂进沙箱、加载后核验。
4. 评测执行：一次调用 =（实验、候选、用例集、用途）→ 逐题结果。
5. 通用守卫：可比性、覆盖率不降、0 退化、预算硬预留 2×test。
6. 实验状态机、取消、报告、待审批产出（采用/回退归 R21）。

策略层通过同一套契约调底座。

部署上分两处：

- 被测论文 Agent 在 Docker 沙箱内：模型调用走 007 的受控 `model-relay`，锁定 `modelDeploymentId` 和生成参数，禁外网、只读挂语料。
- Proposer / Memory / Reflection 在沙箱外（`workers/rsi` 进程内，由 ARSI 的 `agent.pi` 等优化器 Agent 执行）：用独立的优化器模型和配额，不写进被测目标模型的归因曲线，也不占用户额度。优化器模型与资源版本单独记在实验/轮次里（不能把 API Key 写进库或日志）。

### 4.2 要补的五个构造

仓库现状和上游 ARSI 之间有五处接不上，按下面顺序打通。这五项都在底座里，换方法不用重做。

#### 构造 1：候选资源树进沙箱

- 现状：[SandboxExecutionRequest.java:36](../../services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxExecutionRequest.java#L36) 明确写了目录只用来核对 hash、从不挂进容器；[SandboxRunner.java:374](../../services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxRunner.java#L374) 强制它等于镜像 label，不一致报 `BUNDLE_DIGEST_MISMATCH`；[WorkerRunExecutor.java:242](../../services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/WorkerRunExecutor.java#L242) 写死 `new AgentBundle("baked", null, bundleDigest)`；[SandboxRunner.java:548](../../services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxRunner.java#L548) 的 overlay 写死 `/opt/paper-agent-bundle/...`。
- 后果：绕过 digest 校验也没用，沙箱跑的还是镜像里的旧文件。
- 构造方案：
  1. `evalImageDigest` 始终不变。镜像里固定 DSH `0.2.2-rc.5`、工具和运行时，候选只换资源树文件。不能给每个候选重新 build 镜像，否则 `evalImageDigest` 变了，测出来不可比。
  2. 候选经白名单校验后打包成不可变制品，按 `bundleDigest` 内容寻址存 S3（如 `rsi/bundles/<bundleDigest>.zip`）。
  3. Worker 执行前下载解包到宿主固定目录（如 `<bundleHostStore>/<bundleDigest>/`），用 `SandboxRunner.computeBundleDigest` 复核后，以 `--mount type=bind,source=<hostBundleDir>,target=/opt/paper-agent-bundle,readonly` 只读覆盖镜像里的缺省 Bundle。
  4. Worker 自己也在 Compose 容器里，bind source 必须写 Docker 宿主机路径。照搬语料已有的 `corpusStoreDir`（Worker 视角）与 `corpusStoreHostDir`（宿主机视角）双映射模式（见 [SandboxRunnerConfig.java:58](../../services/benchmark-platform/sandbox-runner/src/main/java/org/paperagent/sandbox/SandboxRunnerConfig.java#L58)）。
  5. 把沙箱实际加载的 `bundleDigest` 和 `paper-behavior.md` 的 sha256 写进运行证据，能查到跑的是哪个候选。

#### 构造 2：行为 Prompt 与精确 Target

- 现状：[index.js:7](../../services/agents/paper-agent/bundle/plugins/paper-instructions/index.js#L7) 只读 `./AGENTS.md`；[target.yaml:4](../../workers/rsi/target.yaml#L4) 开放了 `*/SKILL.md` 全目录通配（约 81 个 Skill 全能改），而 `**/AGENTS.md` 是保护文件；设计要求的 `plugins/paper-instructions/prompts/paper-behavior.md` 目前不存在。
- 构造方案：
  1. 工程侧一次性改造基线（不让 Proposer 改 `index.js`）：新增 `prompts/paper-behavior.md` 放入初始行为 Prompt；`index.js` 保留读 `AGENTS.md`（基础角色与安全约束），再增加一个 `ctx.systemPrompt.section({ name: 'paper-agent:behavior', ..., interpolate: false })` 加载 `paper-behavior.md`。`interpolate: false` 防止候选文本里的模板语法被插值执行。
  2. `prepare-bundle.py` 与 `validate.mjs` 已按整目录复制组装 Bundle，文件放进源目录会自动带上，无需额外改组装逻辑。
  3. 每次实验按 `targetScope` 动态生成 `target.yaml`，不共用静态文件：允许改 Prompt 才列 `prompts/paper-behavior.md`（`kind: file, changes: [modify]`）；允许改哪几个 Skill 就逐个列出 `skills/<name>/SKILL.md`，不做全目录开放；保留 `protected` 黑名单和 `maxChangedFiles`（默认 4）、`maxChangedBytes`（默认 65536）。
  4. 提交后平台再做一次独立校验：不信任 Proposer 自述，对父资源树与候选资源树做全文件 hash diff，确认改动路径全在精确白名单内、非目标文件 0 字节变化、无软链接、限额合规，再过 `application.harness` 的校验（`verifyActivation` / `verifyFields` / `candidateResourceDigest`，见 [application-harness/service.ts](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/application-harness/service.ts)）。最新上游已删除 `agent-bundle-core` 与 `createBundleSdk()`，不再校验 Bundle 清单；候选摘要由 `candidateResourceDigest` 计算原生资源树摘要 [resources.ts](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/application-harness/resources.ts)。

#### 构造 3：运行链受理 RSI 用途与候选

- 现状：[BenchmarkRunService.java:183](../../services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/BenchmarkRunService.java#L183) 拒绝非 `REGRESSION` 评测集与 `candidateVersion`/`rsiExperimentId`；[FrozenManifestBuilder.java:50](../../services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/FrozenManifestBuilder.java#L50) 与 [frozen-manifest.schema.json:17](../../specs/008-benchmark-run-execution/contracts/frozen-manifest.schema.json#L17) 写死 `REGRESSION` 且 `additionalProperties: false`；[BenchmarkRunRepository.java:65](../../services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/BenchmarkRunRepository.java#L65) 插入时把 RSI 四列写死为 `NULL`/`'REGRESSION'`（列在 V001 里早就有，是 Java 代码没接）；[BenchmarkRunRepository.java:101](../../services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/repository/BenchmarkRunRepository.java#L101) 领取任务对全部 `QUEUED` 按时间 FIFO，RSI 会与常规回归抢资源。
- 构造方案：
  1. 公开接口 `POST /api/v1/admin/benchmark-runs` 保持原样拒绝 RSI 请求，008 的契约和回归测试不动。
  2. 另开实验作用域的内部运行受理入口（供 RSI 执行器调用，或平台内部 `createRsiRun` 服务方法）。
  3. 服务端按 `(experimentId, benchmarkSuiteId)` 反推 `runPurpose`，不信调用方标签：等于 `train_suite_id` → `RSI_TRAIN`，`val_suite_id` → `RSI_VAL`，`test_suite_id` → `RSI_TEST`。同时校验三集 ID 互不相同、`agent_release_id` 与 `candidate_version` 二选一、候选属于本实验已登记轮次（遵守 [database-design.md:231](../../docs/design/database-design.md#L231)）。
  4. 冻结清单 schema 增加分支（或 `schemaVersion: 2`）表达 RSI 运行：候选分支带 `candidateVersion`、`bundleDigest`、Bundle 制品引用和 `baseReleaseId`，继承基线的 `evalImageDigest`。
  5. `rsi_round_no` 约定：`0` 是轮前基线评测，`1..maxRounds` 对应 `rsi_rounds.round_no`。DB 要求 RSI 运行必填轮次号，轮次表从 1 开始，用这个约定对上。
  6. Worker `claim` 增加 `claimPurposes` 过滤。Compose 中常规 `benchmark-worker`（只领 `REGRESSION`）与 RSI 专用 worker（只领 `RSI_*`、限小并发）分开，配合平台默认单活跃实验，保证普通回归不被饿死。

#### 构造 4：Evaluator 桥接

[extension/index.mjs:10](../../workers/rsi/extension/index.mjs#L10) 现在是只会 `throw new Error('Paper Benchmark evaluator requires a connected Benchmark worker.')` 的桩。换成 `evaluator.paper-benchmark`：

1. 实现 `contract.agentbench`：接收 `{ candidateRef, taskIds }`，按实验上下文映射到平台运行，幂等提交（重复调用不重复跑，免得污染预算）→ 轮询终态 → 把平台五态和逐题证据映射成 ARSI 的 `rsi.measurement/v1` 成绩单。
2. 成绩单必须符合 [measurement.ts](https://raw.githubusercontent.com/ARSI-LAB/ARSI/791be8e7fb9c537e9bf19796a1db289028b24141/src/contracts/models/measurement.ts) 的 schema：特别是 `metrics` 中每个指标要有 `definitionRef`（指向 `metricDefinitionSchema` 制品）和 `value: { kind: 'scalar', value: number }`，`itemsRef` 指向 `rsi.measurement-items/v1` 条目清单。建议 R05 先写最小 Spike 跑通 `context.recordMeasurement` 和 Selector 读取闭环。
3. 容错：ARSI Policy 没有 `try/catch` 步骤。单个候选跑崩、超时或模型通道故障时，不能 `throw` 让整个实验变成 `FAILED`，要写一条 `status: 'failed'` 的合法 Measurement 并正常返回 `{ measurementRef }`，由 Selector 判「不晋级，保留父版本」。只有平台整体不可达或收到取消信号（`context.signal` aborted）才向上抛。
4. `FAILED` 和 `INFRA_ERROR` 要分开。`FAILED` 是有效业务结果，正是改 Prompt/Skill 要用的素材；`INFRA_ERROR` 从通过率分母排除，并影响 coverage 与 status 判定。两者混了，RSI 会把系统故障当成模型退步。

#### 构造 5：Policy / Selector、证据权限与预算

1. 自定义 Policy（策略层）：ARSI 的 [Registry](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/runtime/registry/index.ts) 原生支持 `registerPolicy(id, path)` 和 `registerOperation(definition)`（自定义 Application 用新增的 `registerApplication`，本项目沿用内置 `application.harness`），不用改 ARSI 源码，也不用 fork。首期注册 `policy.paper-wikiskill`（见 6.3 的 Policy 目标形态）；以后再注册 `policy.paper-harness2`、`policy.paper-gepa` 或第三方 Policy。
2. 自定义 Selector（底座通用守卫）：上游默认 `selector.metric` 只比较单一指标与固定阈值，无法表达「和父版本逐题比，原 `PASSED` 一题不能变错」，且强制两边 `coverage === 'complete'`、`comparisonKey` 相等，部分覆盖直接抛错。所以实现 `selector.paper-dec05`，把四项判定逐条写入 `selector_reason`。
3. 证据权限与预算账本见第 10 章和第 8 章，都是底座职责，与具体方法无关。

### 4.3 底座不写死的四件事

| 不要写死 | 应该写成 | 换方法时为什么不能写死 |
| --- | --- | --- |
| 「一轮 = 训练 + 提议 + 验证」 | 「策略提交一次候选 + 一次评测请求，底座只管执行和记账」 | Harness² 每次从固定基线分叉，GEPA 一轮同时养一群候选，都不是这个节奏 |
| 「候选由 LLM 改一句话得来」 | 「候选 = 内容寻址 Bundle + `bundleDigest` + 父版本 + diff」 | 单候选 LLM、分支组合、群体变异的产物长得一样 |
| 「用 DEC-05 选择器决定晋级」 | 「底座提供通用可比性/0 退化/预算守卫服务；策略可自带选择规则，但最终晋级要过守卫」 | Harness² 匿名比较、GEPA 帕累托比较各有选法 |
| 「按轮数算预算」 | 「按用例执行次数和墙钟算预算，轮数只作辅助」 | GEPA 一轮评很多候选，按轮数算拦不住 |

### 4.4 实验创建与统一评测请求

- 创建实验 `POST /api/v1/admin/rsi-experiments` 在现有字段（基线发布、目标 `modelDeploymentId`、生成参数、`runtimeProfileDigest`、`evaluatorVersion`、三套评测集、`targetScope`、预算）之上增加 `policyId`（或 recipe 引用），标明本次用哪种方法；响应与详情中回传，并记入 `rsi_experiments`。
- 底座评测请求的统一形状：`(experimentId, policyId, candidateRef/bundleDigest 或 baseReleaseId, benchmarkSuiteId, rsiRoundNo) -> benchmarkRunId -> 逐题结果`。策略可以自由决定何时发起多少次请求，但每一次都要经过同一套准入、执行、判分与预算记账。
- 候选身份以 `rsi_rounds` 与内容寻址 Bundle 为准；底座 API 不假设每个 round 只有一个候选（见 9.1）。

### 4.5 workers/rsi/ 目标文件清单

| 文件 | 当前状态 | 目标职责 |
| --- | --- | --- |
| `recipe.yaml` | 骨架（上游 `policy.wikiskill`） | 6.1 的目标 Recipe，按实验生成 |
| `target.yaml` | 静态全目录通配 | 6.2 的动态生成产物，按 `targetScope` 每次生成 |
| `policy/paper-wikiskill/policy.yaml` + `schemas/config.yaml` | 无 | 6.3 的自定义 Policy 与配置 schema，经 `registerPolicy` 注册 |
| `proposer.md` | 无 | 6.4 的项目提议指令 |
| `memory.yaml` / `reflection.yaml` | 无 | 6.5 的隔离范围与触发配置 |
| `extension/index.mjs` | 抛错桩 | 注册 `evaluator.paper-benchmark`、`selector.paper-dec05`、`rsi.budget-guard`、`rsi.target-guard`、`rsi.persist-round`、`rsi.finalize` |
| `validate.mjs` | 用已删除的 `createBundleSdk()` 校验 Bundle（需随升级改造） | 改为原生资源树校验 + Spike：注册自定义 Policy/插件 → `Recipe.load` → `validateMeasurement` → 纯 Prompt 候选生成与沙箱生效核验 |

Spike 的退出判据与 R05 验收见第 8 章；若 ARSI 上下文契约无法满足，按 SRS FR-M6-07 切到独立实验执行器实现等价 WikiSkill 循环。

### 4.6 接入其他方法的步骤

新增一种方法（ARSI 内置的 Harness²、GEPA，或第三方方法）时按这个顺序做，原则上不改底座和平台后端：

1. 加一份 Recipe：`id` 唯一，`policy.id` 指向上游或自研 Policy（如 `policy.harness2` / `policy.gepa` / `policy.xxx`），`application` 仍为 `application.harness`，`bindings.evaluator` 仍指向我们已经写好的 `evaluator.paper-benchmark`。
2. 按需加插件：若方法需要新的提议/选择逻辑，按 ARSI contract 写一个插件并用 `registry.registerOperation(definition)` 注册（配合根导出的 `defineContract` 声明自定义步骤接口）。Evaluator 桥接和候选 Bundle 进沙箱只写一次，三种策略共用。
3. 按需生成 Target：复用按 `targetScope` 动态生成 `target.yaml` 的能力与提交后双检。
4. 创建实验时选方法：`POST /api/v1/admin/rsi-experiments` 传 `policyId`；报告与实验详情显示「本次方法」，并保留冻结的目标模型、三套题、评分器和预算。
5. 做跨方法对照：在同一套 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`、同一冻结目标模型、同一评分器与相近预算下，分别跑不同 `policyId` 的实验，把报告并排对照（通过率、覆盖率、退化数、用例执行次数、优化器开销）。由管理员根据对照结果决定采用哪个方法产出的候选，平台不自动选方法。

换方法时，底座这四条不放松：证据隔离（优化器只能读本实验 `RSI_TRAIN`）、目标模型与评分器冻结、2×test 预算硬预留、最终晋级过 5.4 的通用守卫。

## 5. 流程图

下面四节分别是一轮实验的流程、一轮数据流、状态流转和晋级守卫判定。字段口径在第 6、9 章。

### 5.1 首期 WikiSkill 的实验流程

```mermaid
flowchart TB
  A["创建实验：选 policyId=wikiskill、基线发布、目标模型、三套题、预算"] --> B["准入校验：用途、caseKey 互斥、预算硬预留"]
  B --> C["baseline_val：H0 在验证集首跑（rsi_round_no=0）"]
  C --> D{"预算够再跑一轮？"}
  D -- 否 --> I["进入 INDEPENDENT_TESTING"]
  D -- 是 --> E["train：当前父版本 H_t 在训练集跑，收训练证据"]
  E --> F["Memory 基于训练证据更新（仅此来源）"]
  F --> G["propose + Target/差异双检 -> 候选 H_hat"]
  G --> H["validate：H_hat 在验证集同条件评测<br/>Selector 四项判定 -> 写 rsi_rounds，决定父版本"]
  H --> D
  I --> J["test_h0 与 test_ht 各跑一次独立测试（硬预留预算）"]
  J --> K["出对比报告，executionStatus=COMPLETED<br/>adoptionStatus=CANDIDATE_READY"]
  K --> L["管理员审阅；采用/回退由 R21 与人工操作完成"]
```

### 5.2 一轮数据流（示例数字）

沿用 8.1 的示例（训练 6、验证 4、测试 4，`maxRounds = 2`）：

| 步骤 | 处理的版本 | 集合 | 结果 | 落库 / 状态 |
| --- | --- | --- | --- | --- |
| `baseline_val` | $H_0$（基线发布） | `RSI_VAL` | 2/4 `PASSED` | `benchmark_runs`: `rsi_round_no=0, run_purpose=RSI_VAL`；`rsi_experiments.execution_status=RUNNING` |
| R1 `train` | $H_0$ | `RSI_TRAIN` | 2/6 `PASSED`，4 条失败证据 | `run_purpose=RSI_TRAIN, rsi_round_no=1`；Memory 仅读这些证据 |
| R1 `propose` | 候选 `C1` | — | 行为 Prompt 增加「引用前核对实验条件」 | `rsi_rounds` 行 1，候选 Bundle 存 S3 |
| R1 `validate` | `C1` | `RSI_VAL` | 3/4 `PASSED`，原 2 条全保住 | `run_purpose=RSI_VAL, rsi_round_no=1`；四项全过 |
| R1 `persist_round` | — | — | `accepted: true` | `selected_round_no=1`，$H_1 = C1$ |
| R2 `train` | $H_1$ | `RSI_TRAIN` | 3/6 `PASSED` | `rsi_round_no=2, run_purpose=RSI_TRAIN` |
| R2 `propose` | 候选 `C2` | — | 改 Skill 修另一道题 | `rsi_rounds` 行 2 |
| R2 `validate` | `C2` | `RSI_VAL` | 4/4 `PASSED`，但 `C-2042@v1` 从 `PASSED` 变 `FAILED` | `zeroRegression=false` |
| R2 `persist_round` | — | — | `accepted: false` | `selected_round_no` 仍为 `1`，$H_T = H_1 = C1$ |
| `test_h0` / `test_ht` | $H_0$ / $H_T$ | `RSI_TEST` | 1/4 vs 2/4 | 硬预留预算，`\Delta_{test} = +0.25` |
| `finalize` | — | — | 报告与逐例对照 | `execution_status=COMPLETED`，`adoption_status=CANDIDATE_READY`；不写 `agent_releases` |

### 5.3 实验状态流转

统一采用 [api.md:264](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md#L264) 的 9 个 `executionStatus`（SRS 正文写「8 态」但实际列了 9 个值，以 api.md 为准），并定死容易混淆的三个终态：

- `COMPLETED`：迭代正常结束（达 `maxRounds` / `stopAtScore` / 触及 2×test 预留线保护性停止），且 $H_0$ 与 $H_T$ 独立测试都完整完成。停止原因记 `summary.stopReason`（`MAX_ROUNDS` / `STOP_AT_SCORE` / `ITERATION_BUDGET_RESERVE`）。
- `BUDGET_EXHAUSTED`：预算/墙钟硬顶耗尽导致实验终止，且独立测试未能完整完成。
- `COMPLETED_INCOMPLETE_TEST`：独立测试已启动但因非预算原因（沙箱/平台故障、卡在 `PENDING_REVIEW`）未完整完成，报告顶部按 FR-M6-07 警示，`adoptionStatus` 保持 `NONE`，`testDelta` 返回 `null` 不复用旧值。`BUDGET_EXHAUSTED` 时 `adoptionStatus` 同样保持 `NONE`；只有 `COMPLETED`（独立测试完整完成）才写 `adoptionStatus = CANDIDATE_READY`。

`CANCELLING` → `CANCELLED`：平台级联取消未完成的子 `benchmark_runs`，执行器停止派发新步骤；首期不支持断点续跑，已完成轮次与证据全保留。`FAILED` 只用于平台/编排的致命错误，单个候选评测失败不进此状态。

`adoptionStatus` 独立：`NONE` → `CANDIDATE_READY`（R06 终点）→ 由管理员在后续阶段采用/回退（R21）。R06 不写 `agent_releases`，也不切换 `agents.active_release_id`。API 响应中 `status` 的派生规则固定为 `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`（当 `CANDIDATE_READY` 时 `status` 为 `CANDIDATE_READY`，`executionStatus` 单独返回 `COMPLETED`）。

### 5.4 晋级守卫判定（DEC-05）

`selector_reason` 存规范 JSON 字符串（TEXT 列不用改），固定包含四项布尔判定与原因码。文档里「`G_t=1`（三项）且通过率严格提高」和「四项同时满足」是同一件事：前三项构成 `G_t=1`，四项全过才晋级（`accepted = true`）。

| 项 | 精确口径 |
| --- | --- |
| ① `comparable` | 两次运行都 `status == COMPLETED` 且 `PENDING_REVIEW == 0`、`NOT_RUN == 0`；且满足 M5-06 五项守卫：同一 `benchmarkSuiteId`、同一 `corpusRev`、同一 `evaluatorVersion`（`scoringPolicy = RULES_ONLY_DEC04`、`llmJudgeEnabled = false`）、关键执行条件一致（同 `modelDeploymentId`、模型 `parameters`/`modelFingerprint`、`runtimeProfileDigest`、`evalImageDigest`、DSH 版本）、可判定用例 ID 集合完全一致。父/候选的 `bundleDigest` 与 `candidateVersion` 本就不同，是被测变量，不参与相等比较 |
| ② `coverageNotDecreased` | `coverage(candidate) >= coverage(parent)`，仍显式记录两个数值 |
| ③ `zeroRegression` | 父版本所有 `PASSED` 题在候选中仍为 `PASSED`，且配置的 `guardCaseIds` 在候选中为 `PASSED`。默认容忍度 `0`；若开放参数可显式配置上限并记入冻结配置 |
| ④ `passRateImproved` | `passRate = PASSED / (PASSED + FAILED)`，用交叉相乘整数比较（`candPassed * parentDec > parentPassed * candDec`）避免浮点误差 |

三点要留意：

- `comparisonScopeKey` 相等不能代替可比性：007 的 `comparisonScopeKey` 只含 5 个字段（`agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`runtimeProfileDigest`、`evaluatorVersion`），不含 `corpusRev`、`evalImageDigest`、`model.parameters` 和可判定用例集合，必须显式补查。
- 要「可判定用例集合完全一致」，不能只看「覆盖率不降」：假设一道难题父版本 `FAILED`，候选把它跑成 `INFRA_ERROR`（不算分母），同时另一道原 `INFRA_ERROR` 的题变成 `PASSED`。覆盖率没变、原 `PASSED` 没退化、通过率反而升了。可判定集合一致直接堵死「把 `FAILED` 变成 `INFRA_ERROR` 缩小分母」的投机。
- `PENDING_REVIEW` 处理：出现待复核时运行是 `REVIEW_REQUIRED`，不自动晋级。R04 挑选三集用例时优先选确定性硬规则可判的题；若意外出现 `REVIEW_REQUIRED`，该轮不晋级并记录原因，连续出现或触及预算线即进盲测；盲测仍有 `PENDING_REVIEW` 则落 `COMPLETED_INCOMPLETE_TEST`。

## 6. 接口设计

这八小节给出 WikiSkill 的 Recipe / Target / Policy / Proposer / Memory / Reflection / Evaluator / Selector 目标形态，以及错误码口径。配置和插件契约都是实施目标，仓库里还没有能跑的文件。

### 6.1 Recipe（`workers/rsi/recipe.yaml`）

```yaml
schemaVersion: rsi.recipe/v1
id: paper-agent-wikiskill
application:
  plugin: application.harness
  config:
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }   # 原生插件资源树根，含 plugins/paper-instructions/...
policy:
  id: policy.paper-wikiskill
  config:
    maxRounds: 2
    dataset:
      trainTaskIds: ["C-1031@v3", "C-1032@v1", "..."]      # RSI_TRAIN 展开
      validationTaskIds: ["C-2041@v2", "..."]              # RSI_VAL 展开
      testTaskIds: ["C-3051@v1", "..."]                    # RSI_TEST 展开
    regressionTolerance: 0
    guardCaseIds: []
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
      delivery: files   # 最新版默认直接编辑 candidate/ 文件；不可设 delivery: skill（只产出单个 SKILL.md）
  evaluator:
    plugin: evaluator.paper-benchmark
    config:
      platformBaseUrl: ${PAPER_AGENT_PLATFORM_URL}
      experimentId: ${PAPER_AGENT_EXPERIMENT_ID}
  selector:
    plugin: selector.paper-dec05
    config:
      regressionTolerance: 0
memory: { configFile: ./memory.yaml }
reflection: { configFile: ./reflection.yaml }   # 首期默认可关；验收 AC-M6-03 时开启
budget:
  elapsedWallMs: 7200000
  evaluationRuns: 12
  operations: 200
```

与当前 [recipe.yaml](../../workers/rsi/recipe.yaml) 的差异：

| 位置 | 当前骨架 | 目标形态 |
| --- | --- | --- |
| `application.plugin` | `application.agentbundle`（最新上游已删除） | `application.harness`（原生插件资源树） |
| `policy.id` | `policy.wikiskill`（上游默认） | `policy.paper-wikiskill`（本项目注册） |
| `bindings` | 只有 `evaluator` | 显式绑定 `agent`、`proposer`、`evaluator`、`selector` |
| `evaluator` 与 `selector` | 只有 `evaluator` 桩，Selector 用上游默认 | `evaluator.paper-benchmark` + `selector.paper-dec05` |
| `policy.config` | 只有三集与 `maxRounds` | 增加 `regressionTolerance`、`guardCaseIds` |
| `proposer.delivery` | 未设置（旧版 edits JSON 契约） | `files`：最新版默认直接编辑 `candidate/` 下授权文件，支持同时改行为 Prompt 与 Skill |
| `memory` / `reflection` | 继承上游默认 | 显式指向本项目配置文件，步骤名与隔离范围对齐 |
| `budget` | `elapsedWallMs: 1800000` | 按预算公式补齐 `evaluationRuns`、`operations` 与墙钟 |

任务 ID 口径：ARSI 的 `taskIds` 用平台的 `benchmarkCaseId`（带版本号的具体用例记录 ID，如 `C-1031@v3`），不用 `caseKey`。同一 `caseKey` 的不同版本是不同评分条件，三集互斥按 `caseKey` 校验，一次具体运行必须固定到具体版本。ARSI 原生 Evaluator 还会校验成绩单 `items` 的 ID 集合与 `input.taskIds` 完全一致，用 `benchmarkCaseId` 可以直接一一对应，不用额外映射表。

### 6.2 Target（按 `targetScope` 动态生成）

说明：为了让 ARSI 的原生资源树与沙箱里的 `/opt/paper-agent-bundle` 一一对应，实验里 `application.harness` 的 `baseline.directory` 指向按 `prepare-bundle.py` 组装出的完整 Bundle 根目录（包含 `bundle.yaml`、`agent.yaml`、`dependencies.lock` 与 `plugins/paper-instructions/...`），候选资源树可直接只读挂载到 `/opt/paper-agent-bundle`，不需要重新拼目录。`bundle.yaml` 等元数据文件写进 `protected` 锁死（下例 `protected` 为简写，完整清单以 [010](../../specs/010-rsi-candidate-evaluation/spec.md) §2.1 为准，另含 `bundle.yaml`、`agent.yaml`、`dependencies.lock` 与 `.env` 类规则）。

示例 `targetScope = { prompt: true, skills: ["citation-check", "citation-audit", "literature-comparison"] }` 生成：

```yaml
schemaVersion: rsi.target/v1
id: target.paper-agent-skills
entries:
  - path: plugins/paper-instructions/prompts/paper-behavior.md
    kind: file
    description: 论文 Agent 行为 Prompt
    include: ['paper-behavior.md']
    changes: [modify]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }
  - path: plugins/paper-instructions/skills/citation-check/SKILL.md
    kind: file
    description: 引用核对 Skill
    include: ['SKILL.md']
    changes: [modify]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }
  - path: plugins/paper-instructions/skills/citation-audit/SKILL.md
    kind: file
    description: 引文审计 Skill
    include: ['SKILL.md']
    changes: [modify]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }
  - path: plugins/paper-instructions/skills/literature-comparison/SKILL.md
    kind: file
    description: 文献对照 Skill
    include: ['SKILL.md']
    changes: [modify]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }
protected:
  - '**/AGENTS.md'
  - '**/package.json'
  - '**/index.js'
  - '**/cordis.patch.yml'
constraints:
  maxChangedFiles: 4
  maxChangedBytes: 65536
```

与当前 [target.yaml](../../workers/rsi/target.yaml) 的差异：从「整目录 `skills/*/SKILL.md` 全开放（81 个 Skill 都能改）」收窄为精确到文件的白名单；新增行为 Prompt 入口。路径相对 `application.harness` 的基线资源树根（不再是 AgentBundle 根），因此 `entries` 只写 `plugins/...` 下的目标文件（`bundle.yaml`/`agent.yaml`/`dependencies.lock` 放进 `protected` 黑名单，不进白名单）。`targetScope` 里勾几个 Skill 就列几个，且条目数不超过 `maxChangedFiles`。提交后再由平台做一次全文件 hash diff 双检（见 4.2 构造 2 与 6.2），两道校验都不通过就不能登记为候选。

### 6.3 Policy（`policy.paper-wikiskill`）

对比上游 [policy.yaml](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/policy.yaml) 的逐项改造（最新提交的 Policy 步骤类型、`require` 与 `state_schema` 规则未变）：

| 上游 WikiSkill | 本项目 `policy.paper-wikiskill` | 原因 |
| --- | --- | --- |
| `baseline` 只测验证集，未保存初始基线引用 | `baselineVal` 记录 `baselineCandidateRef` 与 `baselineMeasurement` | 独立测试要同时盲测 $H_0$ 和 $H_T$ |
| 默认 `selector.metric` 只看通过率 | `selector.paper-dec05` 四项守卫 | DEC-05 的 0 退化、覆盖率不降与可比性 |
| `no-change` 直接 `continue`，不落轮次 | 统一走 `persistRound` 记 `NO_EFFECTIVE_CHANGE` | 每轮可追溯，被拒与无改动轮也写 `rsi_rounds` |
| 预算超限直接抛错 | `budgetGuard` 返回 `budgetOk`，经 `state` 步骤写入 `state.budgetOk`，轮首检查用 `control: break` 优雅退出 | 保住 `2 × test` 硬预留，不把实验直接打成失败 |
| `test` 只测 `state.incumbent` | 进入 `INDEPENDENT_TESTING` 后跑 `testH0` 与 `testHt`，再由 `finalize` 计算差值 | 算 $H_0$ 与 $H_T$ 的真实盲测差值（无晋级时复用同一测试运行、`testDelta=0`） |
| `validate_disjoint_splits` 步骤为空 | 创建实验时平台按 `caseKey` 强校验（R04） | ARSI Runtime 不强制按题 ID 隔离证据 |
| Memory/Reflection 的 `excludeSteps` 按上游步骤名 | 按本项目全部步骤 ID 列 `includeSteps` 与 `excludeSteps`（见 6.5） | 步骤改名后漏配会泄露验证/测试证据 |

上游执行规则约束（已核对锁定提交的 `steps.ts`、`flow.ts`、`scope.ts` 与 `expression.ts`，完整可运行的 `policy.yaml` 全文见 [011 §2.1 第 3 节](../../specs/011-rsi-multiround-independent-test/spec.md)）：

- `invoke` 步骤的 `use` 必须在 `require` 中声明（`InvokeStep.validate` 强制检查），不能直接写未声明的插件 ID。自定义步骤通过声明绑定名调用：`budgetGuard`（`rsi.budget-guard`）、`targetGuard`（`rsi.target-guard`）、`persistRound`（`rsi.persist-round`）、`experimentStatus`（`rsi.experiment-status`）、`finalize`（`rsi.finalize`），在 `bindings` 中绑定到对应注册插件；自定义契约用 `defineContract` 声明并随 `registerOperation` 先注册进 Registry，再 `registerPolicy` 和 `Recipe.load`。
- `invoke` 只产出 `steps.<id>.output`，不会直接改 `state`。要写 `state.budgetOk`、`state.incumbent` 等，必须接一条 `type: state` 步骤拷贝值；`state_schema` 设 `additionalProperties: false` 时，所有 `state` 键都要在 `properties` 和 `required` 中声明并在初始 `state` 给初值。
- `loop` 的 `while` 在进入第 0 轮迭代前就会求值，所以 `budgetOk` 在初始 `state` 给 `true` 并先用一次 `preflightBudget` 预检；循环体内首步再跑 `loopBudgetCheck` 并用 `if (!state.budgetOk)` + `control: break` 跳出。
- `if`/`loop` 内部步骤的 `steps.<id>.output` 只对所在块及子块可见，不能跨分支在外面引用。我们的 Policy 通过 `state` 字段在各分支收敛结果：正常验证分支在 `then` 内完成 `validate → select → persistRound` 并更新 `state.incumbent`/`state.measurement`；`no-change` 和 Target 越界分支走 `else` 直接 `persistRound` 并保留父版本（不跑验证、不浪费预算）。表达式只使用已支持的比较/布尔运算和 `size()` 等函数，不使用三元 `?:` 或 `if(cond,a,b)`。
- `selector` 绑定要求 `contract.selector-metrics`，本项目 `selector.paper-dec05` 直接实现该契约（见 6.7）。

步骤骨架：

| 步骤 id | 类型 | 调用 / 关键动作 |
| --- | --- | --- |
| `preflightBudget` / `savePreflightBudget` | `invoke` / `state` | 启动前预算预检，把 `budgetOk` 写入 `state.budgetOk` |
| `baselineVal` / `saveBaseline` | `invoke` / `state` | `evaluator` 跑 $H_0$ 在 `validationTaskIds`（`rsi_round_no=0`），保存 `measurement`、`baselineCandidateRef` |
| `search` | `loop` | `maxIterations: config.maxRounds`，`while` 检查 `state.budgetOk` 与可选 `stopAtScore` |
| `loopBudgetCheck` / `applyLoopBudget` / `stopOnBudget` | `invoke` / `state` / `if` | 轮首扣除 `2 × test` 硬预留后判断是否够跑一轮；不足则记 `ITERATION_BUDGET_RESERVE` 并 `break` |
| `train` | `invoke` | `evaluator` 跑当前 `incumbent` 在 `trainTaskIds`；Memory 的 `after-step` 触发器挂在此步（ID 固定 `train`） |
| `propose` | `invoke` | `proposer`（自定义 `proposer.md`、`delivery: files`），`evidenceRefs` 只传 `steps.train.output.measurementRef`，附 `editConstraints.allowedPaths` 与限额 |
| `guardCandidate` | `invoke` | `targetGuard`：独立全文件 hash diff + 白名单/限额/`mode` 校验；输出 `hasEffectiveChange` 与 `candidateVersion` |
| `validateAndSelect` | `if` | `hasEffectiveChange` 为真时在 `then` 里跑 `validate` → `select` → `persistRound` → 更新 `state.incumbent`/`measurement`/`round`；为假时走 `else` 直接 `persistRound`（记 `NO_EFFECTIVE_CHANGE` 或 `TARGET_VIOLATION`）并保留父版本 |
| `finishStopReason` / `enterIndependentTesting` | `if` / `invoke` | 补齐 `stopReason`（`MAX_ROUNDS` / `STOP_AT_SCORE`），调 `experimentStatus` 将平台状态从 `RUNNING` 迁到 `INDEPENDENT_TESTING` |
| `independentTest`（含 `testH0`、`testHt`） | `if` / `invoke` | `testTaskIds` 非空时分别盲测 `baselineCandidateRef`（$H_0$）与 `state.incumbent`（$H_T$），硬预留预算 |
| `finalizeRun` | `invoke` | `finalize`：从平台数据库实时核对两次 `RSI_TEST` 运行，计算 `testDelta` 与 `valDelta`；测试完整完成写 `executionStatus=COMPLETED` 和 `adoptionStatus=CANDIDATE_READY`，未完成写 `COMPLETED_INCOMPLETE_TEST` 且 `adoptionStatus` 保持 `NONE` |

取消与失败语义：`context.signal` 中止（管理员取消）必须向上抛，让平台级联取消子 `benchmark_runs` 后落 `CANCELLED`；单个候选业务失败（`FAILED`）、题目级 `INFRA_ERROR`、`PENDING_REVIEW` 或 Target 越界都不抛异常（Evaluator 返回合法 Measurement 或 Selector 判不晋级），不让整个实验进 `FAILED`。

### 6.4 Proposer 指令（`workers/rsi/proposer.md`）

基于最新上游 [proposer.md](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/proposer.md) 改写。最新 `proposer.agent` 的默认/`delivery: files` 模式直接编辑 `candidate/` 下的授权文件，在最终回复中说明改动动机与证据，不再要求旧版 `edits` JSON；`delivery: skill` 只产出 `{name, description, body}` 生成一个 `SKILL.md`（不适用本项目同时改行为 Prompt 与 Skill 的场景）。与上游的差别是允许改行为 Prompt 或指定 Skill（上游默认只允许 Skill），其余护栏保留：

1. 先看目标与证据：读 `context/input.json` 中的白名单路径与字节限额；Memory 可用时结合注入的 findings 与经验库工具查阅相关模式与历史；对照训练通过/失败案例，诊断一个具体可复用的行为模式，同时检查成功案例以防引入回归。
2. 一次一个机制：优先改一处已有的行为 Prompt 或指定 Skill；不捆绑无关 Skill，不重写整个指令集；把触发条件、不适用情形、具体动作、对照论文原文的核查步骤写清楚。
3. 禁止泄漏与硬编码：不把某道题的答案、期望值、检查项 ID、偶发实体名写进 Prompt/Skill；不把训练集的个案阈值泛化成全局规则；不修改评测、数据集、模型或插件实现设置。
4. 交付方式：直接编辑 `candidate/` 下获准的 `prompts/paper-behavior.md` 或指定 `SKILL.md`（完整内容），在最终回复里写明训练证据支持的机制、与经验模式的关联、适用范围与需要验证的回归风险。无充分证据时不修改任何文件并说明原因，由 Policy 记为 `NO_EFFECTIVE_CHANGE`。`SKILL.md` 的 frontmatter `name`/`description` 必须按上游要求序列化为单行带引号 YAML 字符串；候选改动由 `application.harness` 的 Target 与平台二次 hash diff 共同兜底。

### 6.5 Memory 与 Reflection 配置

Memory（每个实验目录生成一份 `memory.yaml`，完整 `excludeSteps` 清单与步骤全集一致性单测见 [011 §2.1 第 5 节](../../specs/011-rsi-multiround-independent-test/spec.md)）：

```yaml
trigger: { 'on': after-step, step: train }
evidence:
  view: training-summary
  includeSteps: [train]
  excludeSteps: [preflightBudget, savePreflightBudget, baselineVal, saveBaseline,
    search, loopBudgetCheck, applyLoopBudget, stopOnBudget, setBudgetStopReason,
    breakForBudget, propose, guardCandidate, validateAndSelect, validate, select,
    persistCandidate, applySelectionState, persistSkipped, applySkipState,
    finishStopReason, checkStopAtScore, setStopAtScoreReason, fillMaxRoundsReason,
    setMaxRoundsReason, enterIndependentTesting, independentTest, testH0, testHt,
    saveTestMeasurements, finalizeRun]
  maxMaterialBytes: 262144
targets:
  include: [proposer]
budget: { timeoutSeconds: 300 }
```

- 最新上游已删除 `memory.md` 单提示词，改为 `memory-agent` 的 Lead/Analyzer/Organizer/Recommender 多角色经验库机制，因此不配置 `implementation.config.prompt`；`maxMaterialBytes` 放在 `evidence` 下，`budget` 只放 `timeoutSeconds`（以上键位均已对照上游 `runtimeEvolution.ts` schema 核实）。
- `includeSteps: [train]` 加全量非训练步骤 `excludeSteps` 双重收紧（`excludeSteps` 写步骤 ID，由上游解析为 flow location），只从 `RSI_TRAIN` 步证据提炼经验；`excludeBindings` 不设置，避免把同样用 `evaluator` 绑定执行的 `train` 步误排除；Memory 存本实验工作区，与论文语料库隔离。
- 每轮在 `rsi_rounds.memory_version` 记录 Memory 快照版本（内容寻址标签 `mem-<hash12>`），并在 `rsi_rounds.summary` 关联本轮 `propose` 调用 ID，保证后续提议实际读取的版本可核对。

Reflection（`reflection.yaml`，默认开启，实验可用 `reflectionEnabled: false` 关闭；验收 `AC-M6-03` 必须开启）：

```yaml
trigger: { 'on': loop-iteration, every: 1 }
evidence:
  view: training-summary
  window: cumulative
  includeSteps: [train, propose]
  excludeSteps: [preflightBudget, savePreflightBudget, baselineVal, saveBaseline,
    search, loopBudgetCheck, applyLoopBudget, stopOnBudget, setBudgetStopReason,
    breakForBudget, guardCandidate, validateAndSelect, validate, select,
    persistCandidate, applySelectionState, persistSkipped, applySkipState,
    finishStopReason, checkStopAtScore, setStopAtScoreReason, fillMaxRoundsReason,
    setMaxRoundsReason, enterIndependentTesting, independentTest, testH0, testHt,
    saveTestMeasurements, finalizeRun]
targets:
  include:
    proposer: ['/prompt']
budget: { timeoutSeconds: 300, evidenceBytes: 262144 }
```

- 触发用 `loop-iteration`（每轮迭代边界触发），不用 `loop-end`（只在整个循环结束后修订就来不及用于下一轮提议）。
- `includeSteps` 只放 `[train, propose]`，不放 `select`：上游 `evidence.ts` 会自动把纳入证据步骤输出里的 `measurementRef` 拉入测量快照，而 `selector` 输出带验证集 `measurementRef`，放进 `select` 会把验证集聚合指标带进 Reflection；`propose` 的 `evidenceRefs` 只有训练 Measurement，输出不含测量引用。
- `targets.include` 的值必须是字符串数组或 `'*'`（`ResourceSelection` schema），写 `{ proposer: ['/prompt'] }` 指向 `proposer.config.prompt`（其 schema 标注了 `x-rsi-path: file`），精确到实验私有的 `proposer.md` 副本，不能写标量 `'/config/prompt'`。只修订提议提示词，不碰 `evaluator`、`selector`、Target 或平台校验逻辑；每轮在 `rsi_rounds.reflection_version` 记录提议提示词版本哈希并与后续 `propose` 实际使用版本核对。

### 6.6 Evaluator 映射（`evaluator.paper-benchmark`）

替换 [extension/index.mjs](../../workers/rsi/extension/index.mjs) 的抛错桩，实现 `contract.agentbench`：

1. 幂等提交：按 `(experimentId, rsiRoundNo, candidateRef/bundleDigest, benchmarkSuiteId, runPurpose)` 生成幂等键，调第 4.2 构造 3 的内部运行受理入口；重复调用复用同一 `runId`。
2. 等待终态：轮询运行详情（含 `REVIEW_REQUIRED` 处理），`CANCELLING`/`CANCELLED` 按 `context.signal` 中止处理。
3. 五态 → Measurement 映射：

| 平台逐例判定 | ARSI item `status` | item `coverage` | item `evaluation`（TypedArtifact 或 null） | 说明 |
| --- | --- | --- | --- | --- |
| `PASSED` | `succeeded` | `complete` | 训练：`evaluationFeedback` TypedArtifact（`passed: true`）；验证/测试：`null` | 有效通过 |
| `FAILED` | `succeeded` | `complete` | 训练：`evaluationFeedback` TypedArtifact（`passed: false`，含失败 `checks`）；验证/测试：`null` | 仍是有效评估，计入通过率分母，不是执行失败 |
| `PENDING_REVIEW` | `unknown` | `none` | `null` | 运行为 `REVIEW_REQUIRED`，Selector 不晋级 |
| `INFRA_ERROR` | `failed` | `none` | `null` | 环境故障，从通过率分母排除；影响测量整体 `coverage` |
| `NOT_RUN` | `unknown` | `none` | `null` | 未完成，从通过率分母排除 |

4. Measurement 组装：严格按 [rsi.measurement/v1](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/contracts/models/measurement.ts) 与上游 `recordMeasurement` 校验落字段（完整字段与 `TypedArtifact` 构造规则见 [010 §2.1 第 5 节](../../specs/010-rsi-candidate-evaluation/spec.md)）：`items` 的 `id` 集合与 `input.taskIds` 完全一致；`item.evaluation` 非空时必须是 `TypedArtifact` 且其 `artifactRef` 指向符合 `evaluationFeedbackSchema` 的对象；`metrics.successRate` 与 `metrics.coverageRate` 在 `available` 分支必须同时含 `definitionRef`（指向存好的 `metricDefinitionSchema` 制品）、`status: 'available'`、`value: { kind: 'scalar', value: number }` 和 `source: { artifactRef, pointer }`（分母为 0 时用 `unavailable` 分支）；每个 `item.details` 和 `evidenceIndexRef` 都必须已 `putJson` 进 artifact store。`experimentId` 与 `callId` 必须等于当前 `context.experimentId` 和 `context.callId`（否则 `recordMeasurement` 拒绝）。`conditions.fixed` 包含评测集版本、语料修订、评分器、目标模型部署与指纹、生成参数、`runtimeProfileDigest`、`evalImageDigest`、DSH 版本；`comparisonKey` 取 `conditions.fixed` 的 `digest`（不是 007 的 `comparisonScopeKey`）。
5. 证据条目分级：`RSI_TRAIN` 可提供摘要化失败反馈供 `training-summary` 视图；`RSI_VAL` / `RSI_TEST` 把原始回答、轨迹与 verifier 细节标为 `private` 或不写入优化器可见证据，只保留 Selector 所需结构化判定。

### 6.7 Selector（`selector.paper-dec05`）

插件 `selector.paper-dec05` 直接实现上游 `metricSelectorContract`（`contract.selector-metrics`），通过 `registry.registerOperation` 注册。这样做的好处是 `policy.yaml` 里 `require.selector: { contract: contract.selector-metrics }` 直接满足上游 `assertContract` 的契约 digest 比对，不需要另造选择器契约。输入为 `{ incumbentMeasurementRef, candidateMeasurementRef }`（父验证与候选验证两份 Measurement）；插件读出对应平台 `runId` 后调内部 `/comparison` 接口拿计数、可比字段和逐题 `verdict` 做第 5.4 节的四项判定，返回上游契约要求的 `accepted`、`candidateFeasible`、`selectedCandidateRef`、`reason`、`decisionRef`、`measurementRef`、`metric`、`incumbentValue`、`candidateValue`、`selectedValue` 十个字段，其中 `reasonCode` 与完整四项判定 JSON 写进 `decisionRef` 指向的 artifact，`persistRound` 再把该 JSON 写入 `rsi_rounds.selector_reason`（原因码同步写 `selector_reason_code` 列）。

`selector_reason` 写入 `rsi_rounds.selector_reason` 的规范 JSON 示例：

```json
{
  "comparable": true,
  "coverageNotDecreased": true,
  "zeroRegression": false,
  "passRateImproved": true,
  "accepted": false,
  "executed": true,
  "reasonCode": "REGRESSION_ON_PASSED_CASES",
  "parentRunId": "RUN-RSI-1-VAL",
  "candidateRunId": "RUN-RSI-1-CAND-VAL",
  "parent": { "passed": 3, "failed": 1, "decidable": 4, "total": 4 },
  "candidate": { "passed": 4, "failed": 0, "decidable": 4, "total": 4 },
  "regressedCaseIds": ["C-2042@v1"],
  "guardCaseIds": [],
  "comparisonChecks": {
    "suiteId": true, "corpusRev": true, "evaluatorVersion": true,
    "executionConditions": true, "decidableCaseSet": true
  }
}
```

示例里候选通过率从 3/4 升到 4/4，但把父版本原本 `PASSED` 的 `C-2042@v1` 改成了 `FAILED`，`zeroRegression = false`，整轮拒绝，父版本原地不动。SRS `AC-M6-04` 第 2 轮要复现的就是这个场景。

### 6.8 错误码汇总

沿用 01/02 的 `application/problem+json` 错误格式。本批新增或复用的拒收口径：

| 状态码 / code | 触发条件 | 来源 |
| --- | --- | --- |
| `422 AGENT_SUITE_INCOMPATIBLE` | 三集用途不是 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`、`compatibleAgents` 不含基线 Agent、公开 `POST /benchmark-runs` 携带 RSI 候选参数 | R04 / 008 契约不变 |
| `422 RSI_SUITE_OVERLAP` | 三集按 `caseKey` 两两重复，或 suiteId 相同 | R04 |
| `422 RSI_BUDGET_INSUFFICIENT` | 总预算不足 `基线验证 + 至少 1 轮 + 2 × RSI_TEST` | R04 |
| `422 RSI_TARGET_VIOLATION` | 候选改动超出 Target 白名单、触碰 protected、超文件/字节限额或 `verifyActivation` 失败 | R05 |
| `403 FORBIDDEN` | 优化器凭证访问 `RSI_VAL`/`RSI_TEST` 原始证据、别的实验的 `RSI_TRAIN` 证据或 `/api/v1/admin/**` | R04 / SRS 权限矩阵 |
| `409 REVIEW_REQUIRED` / 复核冲突 | 运行含 `PENDING_REVIEW` 时 Selector 不晋级；对非待复核行重复复核 | DEC-04 / 008 |

## 7. 页面设计

本批 R04–R06 的页面边界沿用 01 第 7 章「反馈与 RSI」页签，只读展示真实数据，不新增采用或回退按钮：

- 实验列表与详情：展示 `policyId`（本次方法）、基线发布、冻结目标模型部署、三套评测集、9 态执行状态、采用状态与 `selected_round_no` 指向的最终候选。
- 迭代记录：逐轮展示父版本、候选版本、`candidate_diff` 摘要与 `selector_reason` 四项判定；点击可跳到对应训练/验证运行详情。
- 独立测试对照：展示 $H_0$ 与 $H_T$ 在 `RSI_TEST` 上的逐例结果与 $\Delta_{\mathrm{test}}$；若 `COMPLETED_INCOMPLETE_TEST` 顶部警示「独立测试验证未完成」。
- 方法目录：实验创建时从已注册方法目录选择 `policyId`（首期 WikiSkill），界面提示不同方法在训练/验证/独立测试与预算上的差异。

ES384 签名发布、切换生效版本与一键回退由后续 R21 与管理员显式操作完成，客户端验签后新会话才切到新版本。

## 8. 跑批设计

RSI 是一个后台长跑实验：平台只管状态机与准入，提议和验证循环由 `workers/rsi` 进程按 Recipe 驱动，评测调用复用 008 的 Worker 与沙箱。

### 8.1 示例参数与预算账本

下面用一组具体示例贯穿本章：

| 参数 | 示例值 | 说明 |
| --- | --- | --- |
| `trainTaskIds` | 6 条 `benchmarkCaseId`（如 `C-1031@v3`） | 从 `RSI_TRAIN` 冻结评测集展开，全部为确定性规则可判题 |
| `validationTaskIds` | 4 条 | 从 `RSI_VAL` 冻结评测集展开 |
| `testTaskIds` | 4 条 | 从 `RSI_TEST` 冻结评测集展开 |
| `maxRounds` | 2 | 与 SRS `AC-M6-04` 的两轮场景一致 |
| `regressionTolerance` | `0` | 默认最严：原 `PASSED` 题 0 退化 |
| `guardCaseIds` | `[]` | 可选，额外点名不允许退化的题 |
| `targetScope` | `{ prompt: true, skills: ["citation-check", "citation-audit", "literature-comparison"] }` | 实验创建时选定；动态生成 `target.yaml` |

两套账都记进 `rsi_experiments.budget_json`：

- 套件运行数（ARSI `evaluationRuns`）：基线验证 `1` + 每轮训练/验证 `2 × maxRounds` + 独立测试 `2`（$H_0$ 与 $H_T$ 各一次）= 示例 `1 + 4 + 2 = 7`；配置 `evaluationRuns: 12` 留余量（含提议失败重试）。
- 用例执行次数（平台真实成本）：基线 `valCount = 4` + 每轮 `trainCount + valCount = 10` × 2 = `20` + 独立测试 `2 × testCount = 8` → 示例最低 `32` 次；平台每轮开跑前按「已用 + 本轮 10 + 硬预留 `2 × testCount = 8` ≤ 上限」判断是否继续。
- 墙钟：`recipe.budget.elapsedWallMs: 7200000`（2 小时）作硬熔断；Spike 阶段用 `1800000`（30 分钟）即可。
- 优化器资源：`agent` 绑定指向优化器模型与端点（独立于目标模型），记入 `rsi_experiments.optimizer_resource` 和每轮调用记录；不写进 `benchmark_runs` 的目标模型归因。

### 8.2 自定义 Policy 的循环与预算控制

预算不能只靠 ARSI 的 `context.charge('evaluationRuns', ...)`：它按「调用一次 Evaluator」计 1（跑一整套 N 题也只算 1），真实成本是用例执行次数和优化器 Token。而且 ARSI 预算超限直接抛错，SRS 要求触线后优雅结束迭代、保住 2×test 预算进盲测。所以：

- 优雅停止用轮首预检 + `loop` 的 `while` 条件（上游 `loop` 原生支持 `maxIterations` 与 `while`）：每轮开头调用自定义 `budget_guard`，把结果写进 `state.budgetOk`，`while: ${{ state.budgetOk }}` 决定是否继续循环体。
- 硬熔断用 `recipe.budget`（`evaluationRuns`、`operations`、`elapsedWallMs`）兜底，数值按最坏情况留余量。
- 预算公式（写入 `rsi_experiments.budget_json`）：设 `trainCount`、`valCount`、`testCount` 为三集题数。
  - 创建实验准入：`总预算 >= valCount（基线验证） + 至少 1 轮 (trainCount + valCount + 提议开销) + 2 × testCount（硬预留）`，不足返 `422`。
  - 每轮开跑前：扣除硬预留 `2 × testCount` 后，剩余预算仍够跑一轮 `trainCount + valCount`（及提议开销）才允许继续，否则退出循环进入 `INDEPENDENT_TESTING`。

Policy 骨架（步骤类型只有 `invoke / state / if / loop / foreach / control`，见 ARSI `src/index.ts`，没有 `try/catch`）：

```text
baseline_val (H0 on val_suite, rsi_round_no=0) -> 保存初始父版本与验证测量
loop maxIterations=maxRounds, while state.budgetOk:
  budget_guard -> state.budgetOk（false 则退出循环进入盲测）
  train (H_t on train_suite) -> trainMeasurement
  [after-step 触发 Memory，证据仅限 train]
  propose (proposer.agent + 项目自定义 proposer.md, evidenceRefs=[trainMeasurement])
  target_and_diff_guard（白名单 + 限额 + Bundle verify；越界记轮次并保留父版本）
  validate (H_hat on val_suite；失败写 status=failed Measurement，不 throw)
  select (selector.paper-dec05) -> accepted, reasonCode
  persist_round（写 rsi_rounds，accepted 时更新 selected_round_no）
  [可选 after-step/轮末 Reflection，证据仅限 train，修订仅限许可的优化器资源]
independent_testing:
  test_h0 (H0 on test_suite, 硬预留预算)
  test_ht (H_T on test_suite, 硬预留预算)
  finalize（对照两次测量，写 summary、executionStatus、adoptionStatus）
```

### 8.3 单实验的并发与调度规则

| 约束 | 口径 |
| --- | --- |
| 活跃实验数 | 云端默认单活跃 RSI 实验排队执行，避免与常规回归评测和线上服务争资源 |
| 领取隔离 | 常规 `benchmark-worker` 只领 `REGRESSION`；RSI 专用 worker 只领 `RSI_*`，限小并发（见 4.2 构造 3） |
| 目标模型冻结 | 同一实验的父版本、候选、验证与独立测试共用同一 `modelDeploymentId` 与生成参数，由模型 relay 强制 |
| 优化器隔离 | Proposer / Memory / Reflection 在沙箱外运行，用独立优化器模型与配额，不写进被测目标模型归因 |
| 中断策略 | 首期不支持断点续跑；取消级联停子运行，已完成轮次、候选包与证据全部保留可查 |

### 8.4 落地顺序与验收要点

按 `R04 → R05 → R06` 推进，先底座后策略，风险最高的构造 1 用 Spike 提前验证。对应的 Spec Kit 规格分别是 [009（R04）](../../specs/009-rsi-splits-evidence-isolation/spec.md)、[010（R05）](../../specs/010-rsi-candidate-evaluation/spec.md) 和 [011（R06）](../../specs/011-rsi-multiround-independent-test/spec.md)（当前状态均为「待实现」，验收条件与用例以三份规格第 6–7 章为准）：

| 小需求 | 范围 | 关键验收 |
| --- | --- | --- |
| R04 三集与证据隔离 | 三集准入与 `caseKey` 互斥；RSI 内部运行受理（服务端推导用途、写全 RSI 四列、清单分支）；优化器凭证与 403 矩阵；Worker `claimPurposes` 隔离 | 真实 MySQL 8.4 + H2 单测覆盖：不同版本同 `caseKey` 跨集拒绝、跨实验读训练证据 403、公开 `POST /benchmark-runs` 对 RSI 参数仍返 422（008 不回归）、常规回归与 RSI 队列不互抢 |
| R05 候选评测接入（含 Spike） | 构造 1–4：`paper-behavior.md` 双 section 加载；动态 Target + 双检；候选 Bundle 内容寻址与只读挂载；真实 `evaluator.paper-benchmark` | Spike 退出判据：自定义 Evaluator 经 `registerOperation` 产出能通过 `validateMeasurement` 的成绩单；自定义 Policy 经 `registerPolicy` 被 `Recipe.load` 加载；`application.harness` 原生资源树校验通过；上游 `proposer.agent`（`delivery: files`）+ 项目自定义 `proposer.md` 产出纯 Prompt 候选且沙箱 DSH 实际加载了候选 `paper-behavior.md`；改 `index.js`/`AGENTS.md` 被拒；优化器模型与目标模型归因分开。若 ARSI 上下文契约无法满足，触发 SRS FR-M6-07 已批准的降级路线：独立实验执行器直接调用本项目 Benchmark Evaluator 实现等价循环 |
| R06 多轮循环与独立测试 | 自定义 `policy.paper-wikiskill` + `selector.paper-dec05` + `budget_guard`/`persist_round`；Memory 与可选 Reflection；9 态状态机；$H_0$ vs $H_T$ 独立测试 | 两层验收：① 确定性逻辑验收（CI 必过）：用脚本化假提议者精确复现 SRS `AC-M6-04`——R1 真进步晋级、R2 修好一题但改坏老题因 0 退化被拒、$H_T$ 仍是 R1、独立测试报告正确；覆盖预算硬预留、取消不自动续跑、防泄漏审计；② 真实链路冒烟：换真实 `proposer.agent` + `LOCAL_ENDPOINT` 目标模型跑至少 2 轮含 Memory（及开启 Reflection）的完整实验，核对 `.rsi/` 凭证、版本号、零验证/测试泄漏（`AC-M6-03`）。若本轮无候选晋级，报告显式写 $H_T = H_0$、`testDelta = 0`，不制造虚假提升 |

环境准备：ARSI 源码检出到忽略目录 `workers/rsi/.upstream/arsi-source`（`bash workers/rsi/bootstrap-arsi.sh`，版本以 `arsi.version` 为准）；后续 Maven、Docker Compose 与真实浏览器验收应在 WSL `Ubuntu-24.04` 原生终端执行（与 005–008 一致）。

## 9. 数据库设计

沿用 12 张业务表、0 物理外键、逻辑外键与应用层校验的约定（见 [database-design.md](database-design.md)）。本批主要读写 `rsi_experiments`、`rsi_rounds` 与 `benchmark_runs` 的 RSI 四列，并新增轻量的 `policy_id` 与方法版本审计字段（V004）。

### 9.1 表字段与关联

- 沿用 12 张业务表、0 物理外键、逻辑外键与应用层校验的约定（见 [database-design.md](database-design.md)）。R04 交付一次轻量迁移 `db/schema/V004__rsi_experiment_policy_and_idempotency.sql`（不写 `IF NOT EXISTS`，兼容 MySQL 8.4 与 H2 `MODE=MySQL`，表数仍为 12、外键数为 0；详见 [009 §2.1](../../specs/009-rsi-splits-evidence-isolation/spec.md)）：
  - `rsi_experiments` 新增 `policy_id VARCHAR(64) NOT NULL DEFAULT 'policy.paper-wikiskill'`（本次方法标识，支撑跨方法对照与复现）、`idempotency_key VARCHAR(128) NULL`、`request_digest CHAR(64) NULL` 及唯一索引 `(created_by, idempotency_key)`；
  - `rsi_rounds` 新增 `bundle_digest CHAR(64) NULL`（候选内容寻址摘要，供运行受理核对）、`memory_version VARCHAR(64) NULL`、`reflection_version VARCHAR(64) NULL`、`selector_reason_code VARCHAR(64) NULL`（R04 建好列，R06 写入）。
  - 各接口内部状态（三集冻结条件、`reflectionEnabled`、`regressionTolerance`、`guardCaseIds`、实验冻结参数快照、收尾的 `result` 快照）存入 `rsi_experiments.summary` 的 JSON 对象；候选包对象本身存 S3 `rsi/bundles/<bundleDigest>.zip`、基线包存 `rsi/base-bundles/<bundleDigest>.zip`，不建候选明细表。
- 轮次状态与「是否晋级」分离：`rsi_rounds.status` 只有 `RUNNING / COMPLETED / FAILED / CANCELLED`，没有 `REJECTED`。候选因退化、持平或越界被拒绝时，只要本轮流程正常跑完就写 `COMPLETED`，用 `selector_reason` 的 `accepted: false` 和 `reasonCode` 表达未晋级（越界未验证时另带 `executed: false`）；`rsi_experiments.selected_round_no` 指向最后一次晋级（`accepted=true`）的轮次（从未晋级为 `NULL`，此时 $H_T = H_0$）。`no-change` 轮也写一条记录，`candidate_diff` 为 `[]`，`candidate_version` 存父标签；Target 越界轮的 `candidate_diff` 记录被拒改动摘要，`candidate_version` 存被拒候选内容标签。
- 运行关联：`rsi_rounds` 不重复存运行 ID，训练/验证运行通过 `benchmark_runs (rsi_experiment_id, rsi_round_no, run_purpose)` 关联查询；`rsi_round_no = 0` 用于轮前基线验证（`RSI_VAL`）和独立测试锚点运行（`RSI_TEST`），`RSI_TRAIN` 为 `1..maxRounds`。候选归属按 `(rsi_experiment_id, candidate_version)` 在本实验 `rsi_rounds` 中查找（例如第 1 轮候选 H1 在第 2 轮训练时，运行行 `rsi_round_no=2` 而候选登记行 `round_no=1`，按候选标签匹配即可）。`test_h0`/`test_ht` 的精确 `runId` 同时记入 `summary.result` 便于审计。同一用途存在多条复跑时，报告取最新有效运行或列出全部，不在轮次行缓存派生 delta。
- 为群体策略留门：首期 WikiSkill 是「每轮 1 个候选」，但底座 API 不把「一轮只能有一个候选」写进平台对外契约，也不假设所有方法都按「训练 + 验证」两步循环（Harness² 从固定基线分叉、GEPA 一轮评一群候选时，可把 round 定义为策略自定义迭代序号并在后续增加候选明细表，无需推翻三集与权限底座）。

## 10. 安全设计

本批的安全基线是 02 第 10 章的两套凭证（`/api/v1/admin/**` 的 Admin 身份与 `/internal/v1/executor/**` 的 Worker Token）加上沙箱的网络与容器加固。RSI 特有的一道边界是优化器凭证。ARSI Runtime 不按题 ID 隔离证据，平台要在 HTTP 接口层拦住，分四层：

### 10.1 证据隔离的四层防线

上游 DSH WikiSkill 示例的 README 写明：*Runtime does not enforce task-ID-based evidence restrictions*。ARSI Runtime 不拦提议者看验证/测试证据，平台做硬边界：

1. 准入层：三集必须 `status=PUBLISHED`、`versionNo > 0`、`purpose` 严格等于 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`（[BenchmarkSuiteService.java:20](../../services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/BenchmarkSuiteService.java#L20) 目前同时允许裸 `TRAIN/VAL/TEST` 与 `RSI_*` 两套字符串，R04 要明确 RSI 实验只认 `RSI_*`）；三 suiteId 互不相同；按逻辑用例 `caseKey` 两两互斥（`C-1031@v1` 与 `C-1031@v2` 属同一逻辑题，必须拒绝并列出重复 `caseKey`）；`compatibleAgents` 含基线 `agentKey`；语料快照存在。
2. 平台凭证层（硬边界）：给每个活跃实验签发绑定 `experimentId` 的短期优化器凭证（`role = RSI_OPTIMIZER`，HMAC 自包含签名或内存 token 表，不新增表）。专用内部证据/上下文接口校验 `run.rsi_experiment_id == token.experimentId && run.run_purpose == 'RSI_TRAIN'` 才放行原始证据：
   - 本实验 `RSI_VAL` / `RSI_TEST` → `403 FORBIDDEN`；
   - 别的实验的 `RSI_TRAIN` 也 → `403`（SRS 要求「仅所属实验只读」）；
   - 优化器凭证访问 `/api/v1/admin/**` 被 Admin 拦截器天然拒绝，连验证/测试的题目正文与 `expectation`/`rubric` 也读不到。
   - Selector 在受信链路内对 `RSI_VAL` 只读聚合指标、五态计数与逐题判定状态和可比字段（对应 SRS 权限矩阵里 Selector 的「仅聚合指标与可比判定」），不读模型原始回答正文。Harness² 的匿名比较、GEPA 的群体评估同样只能由受信 Selector 完成。
3. Policy 与 Measurement 投影层：自定义 Policy 的 `propose` 只传 `evidenceRefs: [steps.train.output.measurementRef]`；Evaluator 写证据条目时用 `access` 字段分级（`execution`/`delivery`/`private`），验证/测试的原始回答、轨迹、verifier 细节不进优化器视图，只保留 Selector 所需结构化字段。
4. Memory / Reflection 配置层：`excludeSteps` 列全所有非训练步骤名；Reflection 仅允许修订许可的优化器资源，不能把 Selector、Evaluator 或平台校验逻辑纳入可修订范围。验收时审计全部优化器输入快照与证据访问日志，核对 0 条 `RSI_VAL`/`RSI_TEST` 泄漏及每轮 `memoryVersion`/`reflectionVersion` 与后续调用实际读取版本。

## 11. 性能设计

本批尚未实施，没有压测结果。下面列已知硬限制和验收时要测的项。

- 成本口径：RSI 的评测成本按用例执行次数与墙钟计量，不按 ARSI `evaluationRuns` 的「一次套件调用」计量；示例参数下最低 `32` 次用例执行（见 8.1），每轮开跑前按「已用 + 本轮 + 硬预留 `2 × testCount`」预检。
- 并发槽：沙箱默认 `maxConcurrentSandboxes=2`，RSI 专用 worker 限小并发、默认单活跃实验；与常规回归评测分队列，不互抢。
- 优化器与被测模型分开：Proposer / Memory / Reflection 调用在沙箱外，按优化器配额独立核算；沙箱内被测 Agent 的模型调用仍走 007 的 relay 与冻结参数，流式断连按已转发分片结算。
- 长跑资源：候选 Bundle 与 Memory / Reflection 快照按内容寻址存 S3，数据库只存摘要与指针；`rsi_experiments.budget_json` 与 `recipe.budget` 双层兜底，防止单场实验无限增长。
- 验收实测项（待填）：完整两轮实验的墙钟耗时、用例执行次数、优化器 Token 用量、并发跑 RSI 时平台管理接口 P95 与 `5xx`（对照 SRS 7.1 的 `P95 ≤ 1s`、`5xx = 0`）、优化器凭证越权 403 的拒绝率 `100%`。

## 附录：参考资料

- 项目：[proposal.md](../../openspec/changes/paper-agent-benchmark-platform/proposal.md) · [OpenSpec design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md#arsi-rsi-实现与项目映射) · [SRS M6](../../docs/requirements/SRS_detailed_requirements.md#模块-m6用户反馈闭环与-arsi-rsi-自动进化) · [02 评测运行执行链](02-benchmark-evaluation-execution-detailed-design.md) · [workers/rsi/README.md](../../workers/rsi/README.md)
- ARSI（锁定提交 `791be8e7fb9c537e9bf19796a1db289028b24141`）：[README](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/README.md) · [WikiSkill Policy](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/policy.yaml) · [Harness² Policy](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/harness2/policy.yaml) · [GEPA Policy](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/gepa/policy.yaml) · [Registry](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/runtime/registry/index.ts) · [Measurement 模型](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/contracts/models/measurement.ts) · [DSH WikiSkill 示例](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/examples/harness/dsh-wikiskill/README.md)
