# Paper Agent Benchmark

Paper Agent Benchmark 是一个 **给 Agent 出题、找出缺陷、自动提出改动，再用评测决定是否采用新版本** 的平台。首个被测对象是运行在 DeepSeek Harness（DSH）上的论文 Agent。它能辅助读论文、核对引用、整理资料和写草稿，这些任务也提供了判断 Agent 有没有进步的具体场景。

**项目状态**　Spring Boot 平台、DSH 维护台插件、Docker 沙箱评测链与 ARSI RSI 执行器已打通：R04（009）三集与证据隔离、R05（010）候选评测接入已验收；R06（011）多轮循环、`rsi-runner` 与独立测试对照已通过真实栈多轮 E2E（9/9）、DSH Web 浏览器 E2E（16/16）、UC-05 两轮真实 Memory/Reflection 全开与零泄漏哨兵审计（18/18，`AC-M6-03` 以工具调用桩代替真实 LLM 优化器）及 UC-04 A/C、UC-06 E 真实栈复跑（13/13）；人工采用/回退归 R21。[执行器说明](workers/rsi/README.md) · [R06 验证报告](specs/011-rsi-multiround-independent-test/verification-report.md)

## Agent 引错表格，之后会发生什么

假设用户问「论文表 2 的两组结果能直接比较吗？请给出实验条件和出处。」Agent 引用了正确的表号，却用了另一组实验的条件。用户可以点踩，并选择共享这段回答和相关证据。

1. **从知识库出题。** 管理员审核反馈，核对论文原文，把这次失败整理成一道可复跑的题。题目记录问题、参考要点、引用位置和通过条件。首个题库来源是 TransferAttack Wiki 的固定修订。其他题也可以要求 Agent 交付阅读卡或文献对照表，再按产物要求判分。[本机知识库](vendor/README.md)
2. **让当前版本做题。** Benchmark 用固定的语料、题目和评分规则运行 Agent，记录答案、引用、任务结果和可核查的执行证据。逐题报告会指出哪项没达标，例如表号对了，实验条件却对不上。环境故障单独记录。
3. **根据失败改 Prompt 或 Skill。** RSI（Recursive Self-Improvement，递归自我改进）以 ARSI 的 WikiSkill 为第一个落地方法；平台按「底座方法无关 + 策略可插拔」构造，后续可扩展 Harness²、GEPA 及第三方方法。优化 Agent 在候选版本里调整论文 Agent 的行为 Prompt 或 Skill，例如在 Prompt 里要求交代缺失证据，或在引用核对 Skill 里加入“先匹配实验条件，再引用表格”。这可以调整已有工具怎么用。工具代码由团队评审和发布。[首期优化范围](openspec/changes/paper-agent-benchmark-platform/design.md#首期优化范围)
4. **拿固定验证集挑版本。** 每轮让当前版本和候选在同一组验证题上比较。达到改进条件的候选成为下一轮起点。持平、退化或结果不可比时，沿用当前版本。
5. **用独立测试集验收。** 实验最后让初始基线和最终候选做另一批题，检查改进能否延伸到新问题。管理员根据逐题报告决定是否为新会话启用候选，也可以回退版本。

这样，训练集提供失败样本，验证集负责每轮选版本，独立测试集负责最终验收。论文 Wiki 提供原文证据，WikiSkill 的 Memory 在实验里保存从训练结果提炼出的经验。

### RSI 的迭代公式

用 $H_t$ 表示第 $t$ 轮的论文 Agent 版本。获准使用的训练证据 $E_t^{\mathrm{train}}$ 来自该版本在训练集上的运行，WikiSkill Memory $M_t$ 提供提议时可用的经验。Target 定义可修改的 Prompt 和 Skill 范围 $\mathcal{A}$。ARSI 的提议器 $P$ 据此生成候选 $\widehat H_t$。

$$
\widehat H_t = P(H_t, E_t^{\mathrm{train}}, M_t \mid \mathcal{A})
$$

令 $S_{\mathrm{val}}$ 为固定验证集上的通过率。候选与当前版本的评测结果可比，且候选满足回归约束时，记 $G_t=1$。通过率严格提高的候选才会成为下一轮的起点。

$$
H_{t+1} =
\begin{cases}
\widehat H_t & \text{if } G_t=1 \text{ and } S_{\mathrm{val}}(\widehat H_t)>S_{\mathrm{val}}(H_t),\\
H_t & \text{otherwise}.
\end{cases}
$$

迭代结束后，用独立测试集对比最终候选 $H_T$ 和初始基线 $H_0$。评测条件可比时，报告独立测试通过率 $S_{\mathrm{test}}$ 的差值，并附上逐题结果，供管理员决定是否采用候选。

$$
\Delta_{\mathrm{test}} = S_{\mathrm{test}}(H_T) - S_{\mathrm{test}}(H_0)
$$

以上是本项目对 ARSI WikiSkill 流程的简化表达。[ARSI WikiSkill 策略](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/policy.yaml) · [项目设计](openspec/changes/paper-agent-benchmark-platform/design.md#arsi-rsi-实现与项目映射)

## 题目怎么判分

首期从能核查的条件做起，例如引用是否指向指定论文和表格、回答是否涵盖参考要点、任务是否交付所需文件。证据有争议或规则难以判定的题进入人工复核。报告保留每题的判定、理由和证据，方便成员回到原文检查。

**LLM as Judge 首期不参与正式判分（已决定，非待定）。** 正式判定统一用可核查规则 + 人工复核；模型裁判只在离线阶段用人工标注过的样例测一致性与稳定性，结论用于后续迭代，不进入通过率。[判分策略](openspec/changes/paper-agent-benchmark-platform/design.md#benchmark-维护台) · [决策基线 DEC-04](docs/requirements/SRS_detailed_requirements.md#81-已拍板执行基线团队已确认纳入正式需求)

## 在 DSH 里怎么用

- **普通用户**在 Windows 的 DSH 桌面客户端或 Linux 的本机 DSH Web 打开论文工作空间。问答、资料处理和草稿生成由设备上的 DSH 执行。会话和文件按账户隔离，获准的记录或用户选中的文件可以同步。
- **管理员**从同一个 DSH 侧栏打开 Benchmark 插件，管理用例、评测集、运行和报告，审核反馈并发起 RSI 实验。维护台可以按 Agent 查看它在不同评测集上的表现，也可以按评测集对照同一 Agent 的多个版本。图表用 ECharts 展示通过率、覆盖率和版本差异。

## 总体架构

### 部署结构

[![Spring Boot Benchmark 平台与 Docker 沙箱架构动图](docs/diagrams/architecture.gif)](docs/diagrams/architecture.html)

<details>
<summary>Mermaid 部署结构</summary>

~~~mermaid
flowchart TB
    subgraph Device["用户设备 · Windows DSH 桌面 / Linux 本机 DSH Web"]
        UI["DSH 插件 · React / ECharts<br/>论文工作空间 / Benchmark 面板"]
        Host["DSH Host 插件"]
        Local["本机 DSH · 论文问答与文件任务"]
        LocalData[("SQLite · 会话 · 文件")]
        UI -->|"本机认证接口"| Host
        Host --> Local
        Local --> LocalData
    end

    subgraph Cloud["云端 · Spring Boot Benchmark 平台与 Docker 沙箱"]
        Platform["Spring Boot Benchmark 平台<br/>账号、版本与评测管理"]
        Data[("MySQL · Redis · 对象存储")]
        Bench["Benchmark 评测执行器"]
        RSI["ARSI RSI 执行器"]
        Eval["Docker 隔离沙箱 · 固定只读 Wiki · 禁止访问外网"]
        Platform --> Data
        Platform <-->|"评测清单与报告"| Bench
        Platform -->|"实验配置"| RSI
        RSI -->|"提交 Prompt / Skill 候选"| Bench
        Bench -->|"启动隔离容器运行用例"| Eval
    end

    Host -->|"HTTPS · 登录、授权同步与维护台"| Platform
    Wiki["TransferAttack Wiki"] -->|"导入固定语料修订"| Platform
~~~

</details>

云端 Benchmark 平台由一个 Spring Boot 应用提供业务 API，通过 Docker Compose 部署。客户端通过 HTTPS 访问平台，管理接口校验管理员角色。普通用户的论文问答与文件任务由本机 DSH 执行。

| 部分 | 职责 |
| --- | --- |
| DSH 客户端插件 | 提供论文工作空间和 Benchmark 面板，复用 DSH 的 React 组件和主题。用户任务在本机 DSH 进程执行，SQLite 保存本机任务和同步状态。 |
| Spring Boot 单体 Benchmark 平台 | 统一管理账号与权限、Agent 目录与发布版本、知识库、评测集、运行报告和 RSI 实验。MySQL 保存业务记录，Redis 支持缓存与通知，对象存储保存获准的资料和证据。 |
| 平台模型接入（阶段 6 插件） | 排在前五个阶段之后，以插件形式插入：同一个平台应用内的受控转发，只做鉴权、按人配额、停用熔断和转发，不落盘提问与回答正文。阶段 1–5 用本机 `127.0.0.1` 端点或测试桩顶替，暂不做模式切换。 |
| Docker 沙箱与评测执行器 | 执行器按冻结清单启动受限 Docker 沙箱，只读挂载固定 `wiki/read`，禁止直接访问外网，并隔离并发运行的 DSH 实例。执行器判分并回写证据。 |
| ARSI RSI 执行器 | 与 Docker 沙箱联调，根据训练结果生成 Prompt / Skill 候选，经同一评测链验证后交付平台发布。 |

客户端以插件形式装入 DSH。平台以 `agentKey`、AgentBundle 和评测镜像登记各 Agent 的发布版本，并按能力、语料和评测条件匹配题目。具备兼容条件的版本可以使用同一冻结评测集对照。 [系统架构与目录](openspec/changes/paper-agent-benchmark-platform/architecture.md)

### 评测与发布流程

[![Spring Boot Benchmark 评测流程泳道动图](docs/diagrams/workflow.gif)](docs/diagrams/workflow.html)

<details>
<summary>评测、RSI 与发布步骤</summary>

~~~mermaid
sequenceDiagram
    actor Admin as 管理员
    participant Host as 本机 DSH Host
    participant Platform as Spring Boot Benchmark 平台
    participant RSI as ARSI 执行器
    participant Worker as Benchmark 执行器
    participant Sandbox as Docker 沙箱
    Admin->>Platform: 审核用例并提交评测
    Platform->>Worker: 提供冻结运行清单
    Worker->>Sandbox: 启动容器运行固定版本的 DSH
    Sandbox-->>Worker: 返回逐例结果和证据
    Worker-->>Platform: 回写判分与运行状态
    Platform->>RSI: 发起已授权的进化实验
    RSI->>Worker: 提交候选评测
    Worker->>Sandbox: 按冻结清单运行候选
    Sandbox-->>Worker: 返回候选结果
    Worker-->>RSI: 返回当前阶段授权的指标和证据
    RSI-->>Platform: 提交候选和独立测试报告
    Admin->>Platform: 审批采用版本
    Host->>Platform: 拉取签名发布清单
    Platform-->>Host: 返回供本机校验的发布制品信息
~~~

</details>

## 界面原型

两份可点击的单文件原型，均按 DSH 原生外壳（侧栏 / 工作区 / 面板插槽 / 明暗主题）实现，数据写死、零依赖、无需构建。

> **仅供参照，不是可复用代码。** 原型用于对齐产品形态与前后端分工（长什么样、点下去会怎样、每个页面依赖哪些接口），数据写死、无鉴权、无错误处理。**禁止 Agent 直接复制该文件或据此生成正式前端代码**，正式实现按[详细设计](openspec/changes/paper-agent-benchmark-platform/design.md)与 [API 文档](openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) 重新开发。

| 原型 | 内容 |
| --- | --- |
| [论文工作空间工作台](docs/prototype/workspace-workbench.html) | 阶段 1 前台：左文件树 + LaTeX 源码、右渲染占位、下方聊天框与工作区选择，回答与文档双向定位 |
| [Benchmark 维护台](docs/prototype/benchmark-console.html) | 阶段 4 后台：评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI |

### 论文工作空间工作台

<a href="docs/prototype/workspace-workbench.html"><img src="docs/prototype/ws-light.png" width="920" alt="论文工作台原型预览"></a>

三段式前台：左侧是文件树与带行号的 LaTeX 源码，右侧是渲染占位，下方是聊天框与工作区选择器。每条回答带 `↗ 文件 · 行号` 定位标记，点一下就能把源码和渲染同时定位到该处；反过来点源码行或渲染段落，聊天区会滚回并高亮关联回答。对话区可以收起文档独占页面读长回答，也能拖动分隔条调高度。

| 点击定位标记后（源码与渲染同时高亮） | 工作区选择器展开（深色） |
| --- | --- |
| <a href="docs/prototype/workspace-workbench.html"><img src="docs/prototype/ws-located.png" width="470" alt="回答定位到文档"></a> | <a href="docs/prototype/workspace-workbench.html?theme=dark&menu=1"><img src="docs/prototype/ws-dark.png" width="470" alt="深色主题与工作区选择器"></a> |

深链：`?theme=light|dark&ws=<工作区>&list=ok|empty|error&menu=1`。37 项交互自测与版式说明见 [docs/prototype/README.md](docs/prototype/README.md#论文工作台原型)。

### Benchmark 维护台

可点击的界面原型：[docs/prototype/benchmark-console.html](docs/prototype/benchmark-console.html)。按 DSH 原生外壳（侧栏 / 工作区 / 面板插槽 / 明暗主题）做的单文件 HTML，数据写死，六个页面都能真实点击：评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI。

<a href="docs/prototype/benchmark-console.html"><img src="docs/prototype/overview.png" width="920" alt="Benchmark 维护台原型预览"></a>

| 用例库：共享池 + 被哪些评测集引用 | 评测集：冻结成员快照 |
| --- | --- |
| <a href="docs/prototype/benchmark-console.html?page=cases"><img src="docs/prototype/cases.png" width="470" alt="用例库"></a> | <a href="docs/prototype/benchmark-console.html?page=suites"><img src="docs/prototype/suites.png" width="470" alt="评测集"></a> |
| **评测运行**：逐例结果、复跑与取消 | **结果与回归对照**：通过率趋势与差异 |
| <a href="docs/prototype/benchmark-console.html?page=runs"><img src="docs/prototype/runs.png" width="470" alt="评测运行"></a> | <a href="docs/prototype/benchmark-console.html?page=report"><img src="docs/prototype/report.png" width="470" alt="结果与对照"></a> |
| **反馈与 RSI**：点踩整理成题、候选版本实验 | **暗色主题** |
| <a href="docs/prototype/benchmark-console.html?page=rsi"><img src="docs/prototype/rsi.png" width="470" alt="反馈与 RSI"></a> | <a href="docs/prototype/benchmark-console.html?page=overview&theme=dark"><img src="docs/prototype/dark.png" width="470" alt="暗色主题"></a> |

GitHub 不能内嵌交互 HTML，所以上面是静态预览、点击进入 HTML 源码。要真正点着用，把仓库克隆下来后直接双击 `docs/prototype/workspace-workbench.html` 或 `docs/prototype/benchmark-console.html`（单文件、零依赖、无需构建）。深链参数、交互说明与自测结果（工作台 37 项、维护台 17 项）见 [docs/prototype/README.md](docs/prototype/README.md)。

## 首期范围与展望

首期围绕一个论文 Agent 和 TransferAttack Wiki，面向约 100 名用户。用两个 Agent 发布版本、多个评测集和第二份测试语料验证版本对照、历史复跑与知识库切换。整体验收覆盖本机问答和文件任务、授权同步，以及一次从失败反馈到候选采用和回退的 RSI 实验。

**交付顺序上，模型接入排在最后**：阶段 1–5 用本机端点或测试桩把框架和业务链路打通，阶段 6 再以插件形式插入平台网关与三模式切换，插入后回归评测与 RSI 链路。[六阶段路线图](docs/design/README.md#2-六阶段开发路线图先打穿核心链路按阶段出详细设计)

后续可以接入其他研究方向的知识库和专注文献检索、资料整理或写作辅助的 Agent，并扩展评测覆盖，例如同时追踪任务质量、耗时和模型用量。

## 项目文档

从源码构建 DSH 或准备本机知识库前，在项目根目录运行 `git submodule update --init --recursive -- vendor/dsh vendor/transferattack-wiki`，检出项目固定的官方版本与语料修订。

- [需求与验收目标](openspec/changes/paper-agent-benchmark-platform/proposal.md)
- [详细设计](openspec/changes/paper-agent-benchmark-platform/design.md)
- [本机与云端 API、开发端口](openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)
- [知识库子模块与语料版本](vendor/README.md#知识库子模块)
- [骨架启动与 ARSI 验证](workers/rsi/README.md)
- [03 RSI 策略可插拔详细设计](docs/design/03-rsi-strategy-pluggable-detailed-design.md)
- [DSH 子模块初始化、升级与镜像维护](vendor/README.md)

### 项目开发规范

- 仓库级开发约定与验证要求。[AGENTS.md](AGENTS.md)
- Git 分支、提交、代码评审和交付约定。[软件工程规范](.agents/skills/software-standards/SKILL.md)
- 从 OpenSpec 大需求拆分到 Spec Kit 实施、验收和归并的流程。[开发工作流](.agents/skills/software-standards/references/workflow.md)

## 许可证

Paper Agent 自有代码采用 **PolyForm Strict License 1.0.0**。该许可允许非商业使用。商业使用、修改和再分发（含转售）需另行取得权利人的授权。[完整许可正文](LICENSE)

`vendor/dsh/` 中的 DSH 官方代码适用原有 MIT 许可。随附的第三方组件和外部资料分别适用各自的许可或授权条款。[DSH 许可证](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.2/LICENSE) · [DSH 第三方声明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.2/THIRD_PARTY_NOTICES.md)
