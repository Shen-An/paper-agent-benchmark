# Paper Agent Benchmark 需求分析文档归档

本目录存放 [paper-agent-benchmark-platform](../../openspec/changes/paper-agent-benchmark-platform/proposal.md) 的配套需求文档。需求细化源自 `main@57ab8422e2`，云端架构已与当前 OpenSpec 的单体 Benchmark 平台和 Docker 沙箱方案同步。

| 文档 | 适用对象 | 主要内容 |
| --- | --- | --- |
| [产品需求文档（人类友好阅读版）](PRD_human_readable.md) | 团队评审、新人入职、产品与业务对齐 | 以真实用户与管理员故事串联全链路，通俗拆解“本机运行 Agent vs 方案 C 混合模型接入”、三大系统板块、隐私底线、首期范围及 6 项已拍板执行基线。 |
| [详细需求规格说明书（SRS v2.6）](SRS_detailed_requirements.md) | 前后端/客户端/算法/测试工程师及后续 Spec Kit 拆分 | 角色权限矩阵、本机与云端数据模型、4 条端到端 Mermaid 流程图、M1–M6 逐条细化功能规格与 Given-When-Then 验收用例、8 大核心实体状态机转换表、完整接口与错误码规范、跨模块非功能与安全防线及决策登记表。 |
| [评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](EVAL_RUN_AND_MYSQL_SPEC_human_readable.md) | 下一批（R07 增量 / R03 / R23 / R16）团队评审、分工对齐与验收讲解 | 用「封闭高考考场」比喻讲透云端执行链与 Compose 存储分工，WSL 原生 Docker 环境实测与 snap 路径陷阱、禁外网与内线电话模型通道、DEC-04 规则判分与五态口径、取消/复跑/失联容错、12 表与 V002 协调列，以及 4 份 Spec Kit 规格（005–008）的先后顺序与不做清单。 |

> **说明**：项目需求与总文档的最终权威归并仍遵循仓库 [OpenSpec 与 Spec Kit 开发工作流](../../.agents/skills/software-standards/references/workflow.md)。本目录文档用于团队细化评审、分工对齐以及指导后续小需求拆分。
