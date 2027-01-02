# 论文 Agent 技能

本目录包含 81 项论文 Agent Skill，其中 77 项由 ARIS 适配，另有 4 项项目自己的 Skill。Bundle 准备入口将 `AGENTS.md` 和 `.dsh/skills/` 复制到 `plugins/paper-instructions/`。论文 Bundle 通过 DSH 原生 Skill 目录注册名称和描述，正文在调用时加载。共用的 Wiki 取证规则由 `AGENTS.md` 提供。[Bundle 验证入口](../../../workers/rsi/README.md#准备和验证-arsi)

开发环境根据 `vendor/transferattack-wiki.lock.json` 绑定 TransferAttack Wiki 的固定修订，OKF 根入口是 `vendor/transferattack-wiki/wiki/index.md`。运行时沿用工作空间提供的语料和修订。Skill 从论文索引和 `digest.md` 定位，再通过章节、归档 PDF 或图表核对证据。Idea、实验、稿件与评审都留在工作空间，并保留指向原文或运行记录的位置。[子模块与知识库维护](../../../vendor/README.md)

| 任务 | Skill |
| --- | --- |
| 语料和文献 | `paper-reading`、`literature-comparison`、`citation-check`、`research-lit`、`comm-lit-review`、`research-wiki`、`wiki-enrich` |
| 引用与稿件证据 | `citation-audit`、`citation-crosscheck`、`paper-claim-audit`、`integrity-forensics` |
| 选题和方法 | `idea-creator`、`idea-discovery`、`idea-discovery-robot`、`novelty-check`、`research-refine`、`formula-derivation`、`research-refine-pipeline` |
| 实验设计和分析 | `experiment-plan`、`ablation-planner`、`experiment-bridge`、`research-implement-feature`、`dse-loop`、`experiment-audit`、`analyze-results`、`result-to-claim` |
| 实验执行和监控 | `run-experiment`、`experiment-queue`、`monitor-experiment`、`system-profile`、`training-check`、`qzcli`、`serverless-modal`、`vast-gpu` |
| 评审和 Skill 迭代 | `research-review`、`auto-review-loop`、`auto-review-loop-llm`、`auto-review-loop-minimax`、`kill-argument`、`auto-paper-improvement-loop`、`meta-optimize`、`meta-apply` |
| 写作、编译和投稿 | `research-pipeline`、`paper-drafting`、`paper-plan`、`paper-write`、`paper-writing`、`writing-systems-papers`、`paper-compile`、`overleaf-sync`、`rebuttal`、`resubmit-pipeline` |
| 图表和演示 | `figure-spec`、`mermaid-diagram`、`paper-figure`、`paper-illustration`、`paper-illustration-image2`、`render-html`、`pixel-art`、`paper-poster-html`、`paper-slides`、`paper-talk`、`slides-polish` |
| 证明与形式化 | `proof-checker`、`proof-orchestrator`、`proof-writer`、`lean-formalize` |
| 基金与专利 | `grant-proposal`、`invention-structuring`、`claims-drafting`、`embodiment-description`、`figure-description`、`specification-writing`、`prior-art-search`、`patent-novelty-check`、`jurisdiction-format`、`patent-review`、`patent-pipeline` |
| 辅助工具 | `interview-cheatsheet`、`web-debug-search`、`feishu-notify` |

## 执行工具

Bundle 携带引文逐字段比对、实验清单和队列、审稿停止与证据检查、HTML 和海报渲染等辅助脚本，以及 LaTeX 模板、证明审计参考和 OpenAI 兼容、MiniMax 两类评审连接器。DSH 返回已安装的资源目录，Skill 按需从中读取这些文件。[运行工具与配置](.dsh/skills/shared-references/dsh-runtime.md)

实验执行和监控使用工作空间配置的本机或远端执行器。独立评审、联网书目或专利核验、编译、渲染、Overleaf 和飞书使用对应的配置和权限。各 Skill 的正文保留工具用法、执行步骤、失败处理和产物约定。

## 上游来源

以 ARIS 固定提交 `ae2e4ae49d12ed8cce01f4927c43c7ade97271df` 的 87 个顶层 Skill 为基准。77 个保留目录从上游原文和配套文件导入，保留阶段、判据、示例、模板和输出格式，再按本地 OKF、DSH 工具和工作空间适配相关步骤。4 个项目 Skill 为 `paper-reading`、`literature-comparison`、`citation-check` 和 `paper-drafting`。[上游 Skill 目录](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/tree/ae2e4ae49d12ed8cce01f4927c43c7ade97271df/skills)

通用论文或 Web 检索入口 `alphaxiv`、`arxiv`、`deepxiv`、`exa-search`、`firecrawl-search`、`gemini-search`、`keenable-search`、`openalex` 和 `semantic-scholar` 由本机 Wiki 检索取代。已有引文的在线核验由 `citation-crosscheck` 负责。海报使用 `paper-poster-html`，上游已废弃的 `paper-poster` 重定向入口省略。

上游 MIT 版权与许可声明随 Skill 资源一同打包。专用工作流保留其第三方来源和许可。[ARIS 许可](.dsh/skills/LICENSE-ARIS) · [EtaSkill 来源](.dsh/skills/proof-orchestrator/NOTICE.md) · [海报工作流来源](.dsh/skills/paper-poster-html/NOTICE.md)
