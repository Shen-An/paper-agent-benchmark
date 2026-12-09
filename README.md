# Paper Agent Benchmark

Paper Agent Benchmark 是一个 **给 Agent 出题、找出缺陷、自动提出改动，再用评测决定是否采用新版本** 的平台。首个被测对象是运行在 DeepSeek Harness（DSH）上的论文 Agent。它能辅助读论文、核对引用、整理资料和写草稿，这些任务也提供了判断 Agent 有没有进步的具体场景。

**项目状态**　已搭建 Java 服务、DSH 插件预览和 ARSI 接入骨架，也准备了本机知识库。下面描述的是首期目标，完整评测与 RSI 闭环仍待实现和联调。[骨架与本地验证](workers/rsi/README.md)

## Agent 引错表格，之后会发生什么

假设用户问「论文表 2 的两组结果能直接比较吗？请给出实验条件和出处。」Agent 引用了正确的表号，却用了另一组实验的条件。用户可以点踩，并选择共享这段回答和相关证据。

1. **从知识库出题。** 管理员审核反馈，核对论文原文，把这次失败整理成一道可复跑的题。题目记录问题、参考要点、引用位置和通过条件。首个题库来源是 TransferAttack Wiki 的固定修订。其他题也可以要求 Agent 交付阅读卡或文献对照表，再按产物要求判分。[本机知识库](wiki/README.md)
2. **让当前版本做题。** Benchmark 用固定的语料、题目和评分规则运行 Agent，记录答案、引用、任务结果和可核查的执行证据。逐题报告会指出哪项没达标，例如表号对了，实验条件却对不上。环境故障单独记录。
3. **根据失败改 Prompt 或 Skill。** RSI（Recursive Self-Improvement，递归自我改进）参考 ARSI 的 WikiSkill 流程。优化 Agent 在候选版本里调整论文 Agent 的行为 Prompt 或 Skill，例如在 Prompt 里要求交代缺失证据，或在引用核对 Skill 里加入“先匹配实验条件，再引用表格”。这可以调整已有工具怎么用。工具代码由团队评审和发布。[首期优化范围](openspec/changes/paper-agent-benchmark-platform/design.md#首期优化范围)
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

以上是本项目对 ARSI WikiSkill 流程的简化表达。[ARSI WikiSkill 策略](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/policies/wikiskill/policy.yaml) · [项目设计](openspec/changes/paper-agent-benchmark-platform/design.md#arsi-rsi-实现与项目映射)

## 题目怎么判分

首期从能核查的条件做起，例如引用是否指向指定论文和表格、回答是否涵盖参考要点、任务是否交付所需文件。证据有争议或规则难以判定的题进入人工复核。报告保留每题的判定、理由和证据，方便成员回到原文检查。

**是否引入 LLM as Judge 仍待决定。** 它可以作为开放式题目的候选评分方式，例如判断一份文献对照是否覆盖关键差异。可以先用人工判定过的样例检查模型评分的一致性和稳定性，再决定用在哪些题上。[评测设计](openspec/changes/paper-agent-benchmark-platform/design.md#benchmark-维护台)

## 在 DSH 里怎么用

- **普通用户**在 Windows 的 DSH 桌面客户端或 Linux 的本机 DSH Web 打开论文工作空间。问答、资料处理和草稿生成由设备上的 DSH 执行。会话和文件按账户隔离，获准的记录或用户选中的文件可以同步。
- **管理员**从同一个 DSH 侧栏打开 Benchmark 插件，管理用例、评测集、运行和报告，审核反馈并发起 RSI 实验。维护台可以按 Agent 查看它在不同评测集上的表现，也可以按评测集对照同一 Agent 的多个版本。图表用 ECharts 展示通过率、覆盖率和版本差异。

## 总体架构

可视化图：下面直接嵌入静态预览，打开 README 即可看到；点击图片可进入交互式 HTML（明暗双主题，可导出 SVG/PNG/WebM）。

### 目标架构图

[![目标架构图预览](docs/diagrams/architecture.png)](docs/diagrams/architecture.html)

端到端打通后的目标形态，标注设备侧、云端与云端隔离端，提供「数据怎么流」等视角切换。

### 数据流转泳道图

[![数据流转泳道图预览](docs/diagrams/workflow.png)](docs/diagrams/workflow.html)

按设备侧 / 云端平台 / 云端隔离端三条泳道展示出题、作答、判分、改进、发布的完整闭环。

下面用 Mermaid 给出等价的文字版结构，便于在不支持交互 HTML 的环境阅读。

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

    subgraph Cloud["云端 · Spring Boot 平台与 Docker 沙箱容器"]
        Platform["Spring Boot Benchmark 平台<br/>Spring Security · 账号、版本与评测管理"]
        Data[("MySQL · Redis · 对象存储")]
        Bench["Benchmark 评测执行器"]
        RSI["ARSI RSI 执行器"]
        Eval["Docker 隔离沙箱 · 固定只读 Wiki · 禁网 DSH"]
        Platform --> Data
        Platform <-->|"评测清单与报告"| Bench
        Platform -->|"实验配置"| RSI
        RSI -->|"提交 Prompt / Skill 候选"| Bench
        Bench -->|"启动隔离容器运行用例"| Eval
    end

    Host -->|"HTTPS · 登录、授权同步与维护台"| Platform
    Wiki["TransferAttack Wiki"] -->|"导入固定语料修订"| Platform
~~~

客户端通过 HTTPS 访问 Spring Boot 平台，管理员接口由 Spring Security 校验角色。云端采用**单体 Spring Boot 平台 + Docker 沙箱容器化隔离**，不再引入 Nacos 或微服务拆分。普通用户的论文问答与文件任务由本机 DSH 执行。

| 部分 | 职责 |
| --- | --- |
| DSH 客户端插件 | 提供论文工作空间和 Benchmark 面板，复用 DSH 的 React 组件和主题。用户任务在本机 DSH 进程执行，SQLite 保存本机任务和同步状态。 |
| Spring Boot Benchmark 平台 | 容器化部署的单体后端，统一管理账号与权限、Agent 目录与发布版本、知识库、评测集、运行报告和 RSI 实验。MySQL 保存业务记录，Redis 支持缓存与通知，对象存储保存获准的资料和证据。 |
| Docker 沙箱与评测执行器 | Benchmark 执行器按冻结清单拉起受限 Docker 沙箱容器（只读挂载固定 `wiki/read`、禁止联网、并发 runtime 隔离），运行隔离 DSH 实例、判分并记录证据。 |
| ARSI RSI 执行器 | 与 Docker 沙箱联调，根据训练结果生成 Prompt / Skill 候选，经同一评测链验证后交付平台发布。 |

客户端以插件形式装入 DSH。云端可以沿版本化接口接入其他 Agent 服务。每个 Agent 有独立标识和版本，平台按它的能力、所用语料和评测条件匹配题目。具备兼容条件的 Agent 可以做同一套题，再比较结果。[系统架构与目录](openspec/changes/paper-agent-benchmark-platform/architecture.md)

## Benchmark 维护台原型

可点击的界面原型：[docs/prototype/benchmark-console.html](docs/prototype/benchmark-console.html)。按 DSH 原生外壳（侧栏 / 工作区 / 面板插槽 / 明暗主题）做的单文件 HTML，数据写死，六个页面都能真实点击：评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI。

<a href="docs/prototype/benchmark-console.html"><img src="docs/prototype/overview.png" width="920" alt="Benchmark 维护台原型预览"></a>

> **仅供参照，不是可复用代码。** 原型用于对齐产品形态与前后端分工（长什么样、点下去会怎样、每个页面依赖哪些接口），数据写死、无鉴权、无错误处理。**禁止 Agent 直接复制该文件或据此生成正式前端代码**，正式实现按[详细设计](openspec/changes/paper-agent-benchmark-platform/design.md)与 [API 文档](openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) 重新开发。

| 用例库：共享池 + 被哪些评测集引用 | 评测集：冻结成员快照 |
| --- | --- |
| <a href="docs/prototype/benchmark-console.html?page=cases"><img src="docs/prototype/cases.png" width="470" alt="用例库"></a> | <a href="docs/prototype/benchmark-console.html?page=suites"><img src="docs/prototype/suites.png" width="470" alt="评测集"></a> |
| **评测运行**：逐例结果、复跑与取消 | **结果与回归对照**：通过率趋势与差异 |
| <a href="docs/prototype/benchmark-console.html?page=runs"><img src="docs/prototype/runs.png" width="470" alt="评测运行"></a> | <a href="docs/prototype/benchmark-console.html?page=report"><img src="docs/prototype/report.png" width="470" alt="结果与对照"></a> |
| **反馈与 RSI**：点踩整理成题、候选版本实验 | **暗色主题** |
| <a href="docs/prototype/benchmark-console.html?page=rsi"><img src="docs/prototype/rsi.png" width="470" alt="反馈与 RSI"></a> | <a href="docs/prototype/benchmark-console.html?page=overview&theme=dark"><img src="docs/prototype/dark.png" width="470" alt="暗色主题"></a> |

GitHub 不能内嵌交互 HTML，所以上面是静态预览、点击进入 HTML 源码。要真正点着用，把仓库克隆下来后直接双击 `docs/prototype/benchmark-console.html`（单文件、零依赖、无需构建）。弹窗细节、深链参数与 17 项交互自测说明见 [docs/prototype/README.md](docs/prototype/README.md)。

## 首期范围与展望

首期围绕一个论文 Agent 和 TransferAttack Wiki，面向约 100 名用户。用两个 Agent 发布版本、多个评测集和第二份测试语料验证版本对照、历史复跑与知识库切换。整体验收覆盖本机问答和文件任务、授权同步，以及一次从失败反馈到候选采用和回退的 RSI 实验。

后续可以接入其他研究方向的知识库和专注文献检索、资料整理或写作辅助的 Agent，并扩展评测覆盖，例如同时追踪任务质量、耗时和模型用量。

## 项目文档

- [需求与验收目标](openspec/changes/paper-agent-benchmark-platform/proposal.md)
- [详细设计](openspec/changes/paper-agent-benchmark-platform/design.md)
- [本机与云端 API、开发端口](openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)
- [本机知识库与语料版本](wiki/README.md)
- [骨架启动与 ARSI 验证](workers/rsi/README.md)
- [DSH 源码版本与镜像维护](vendor/README.md)

### 项目开发规范

- 仓库级开发约定与验证要求。[AGENTS.md](AGENTS.md)
- Git 分支、提交、代码评审和交付约定。[软件工程规范](.agents/skills/software-standards/SKILL.md)
- 从 OpenSpec 大需求拆分到 Spec Kit 实施、验收和归并的流程。[开发工作流](.agents/skills/software-standards/references/workflow.md)

## 许可证

Paper Agent 自有代码采用 **PolyForm Strict License 1.0.0**。该许可允许非商业使用。商业使用、修改和再分发（含转售）需另行取得权利人的授权。[完整许可正文](LICENSE)

`vendor/dsh/` 中的 DSH 官方代码适用原有 MIT 许可。随附的第三方组件和外部资料分别适用各自的许可或授权条款。[DSH 许可证](vendor/dsh/LICENSE) · [DSH 第三方声明](vendor/dsh/THIRD_PARTY_NOTICES.md)
