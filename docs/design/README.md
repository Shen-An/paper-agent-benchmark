# Paper Agent Benchmark 阶段化设计文档

## 1. 单体平台与容器化隔离

首期面向约 100 名用户，交付一个论文 Agent。

> [!IMPORTANT]
> **首期 = 阶段 1–6 的合并交付**，验收以 PRD/SRS 的整体验收为准。阶段 1 验证插件挂载、两页预览和 Windows 载体冒烟。Windows 最终载体由 `R20`／`Task 1.6` 的完整 5 项实机准入决定。
>
> **阶段 6（模型接入）排在最后**：先打通阶段 1–5 的框架与业务链路，模型接入以插件形式插入。阶段 1–5 的开发与验收统一使用本机 `127.0.0.1` 的 OpenAI 兼容端点或测试桩，**不交付**三模式切换界面、平台网关、配额与熔断。
>
> **文档职责**：`docs/design/` 保存交付版本的设计文档；OpenSpec 变更目录中的对应文档用于开发迭代和评审，验收后再将稳定结论归并到此目录。

* **用户设备侧。** DSH 桌面或 Web 宿主加载项目 Cordis 插件，在本机执行论文任务并提供维护台入口。
* **云端平台。** 一个 Spring Boot 应用提供账号权限、Agent 发布与签名分发、知识库修订、Benchmark 和 RSI 记录的 API，通过 Docker Compose 部署。
* **云端评测。** Benchmark 执行器按冻结清单直接启动受限 Docker 沙箱，RSI 候选共用这条评测链。沙箱只读挂载 `wiki/read`，禁止直接访问外网，并隔离各运行的工作目录和 CPU/内存配额。
* **数据持久化。** 首期云端 MySQL 的 12 张表、字段、索引和不建表边界见[数据库设计](database-design.md)；所有普通表均包含 `created_at`、`updated_at`、`deleted_at`，跨表引用只使用应用层逻辑外键。本机工作区、文件与会话由 DSH/宿主管理，暂不新增本机 SQLite 表。

---

## 2. 六阶段开发路线图（先打穿核心链路，按阶段出详细设计）

| 阶段 | 核心目标 | 关键交付与验证标准 | 详细设计文档 |
| --- | --- | --- | --- |
| **阶段 1（当前）** | **DSH 插件挂载与前后台页面展示** | 在本机 DSH Web 加载同一个 Cordis 插件，从宿主侧栏进入，分别打开论文 Agent 前台和 Benchmark 后台。论文前台是三段式工作台：左 LaTeX 源码、右渲染占位、下方带工作区选择的聊天框；后台为静态评测区域。工作区选项读取宿主已注册工作区，阶段 1 不接入 LaTeX 编译。在同版官方 DSH Desktop Windows 安装版冒烟验证插件挂载和宿主主题。 | [阶段 1 详细设计](phase1-dsh-benchmark-plugin.md) |
| **阶段 2** | **Docker 沙箱隔离验证** | 用样例冻结清单运行 DSH，验证固定 `wiki/read` 只读、禁止直接访问外网、资源限额、并发工作目录隔离和失败清理。 | 阶段 1 验收后细化 |
| **阶段 3** | **RSI 与 Docker 沙箱联调** | 以 ARSI WikiSkill 为第一个落地方法，按「底座方法无关 + 策略可插拔」复用阶段 2 的执行链：三集准入与证据隔离、候选 Bundle 进沙箱、受控模型调用、训练证据收集、Target 的 Prompt/Skill 范围、验证集筛选及独立测试，产出可供审批的候选；后续可扩展 Harness²、GEPA 及第三方方法。 | [03 RSI 策略可插拔详细设计](03-rsi-strategy-pluggable-detailed-design.md) · Spec Kit：[009（R04）](../../specs/009-rsi-splits-evidence-isolation/spec.md) / [010（R05）](../../specs/010-rsi-candidate-evaluation/spec.md) / [011（R06）](../../specs/011-rsi-multiround-independent-test/spec.md)（规格已编写，待实现） |
| **阶段 4** | **接入 Spring Boot 单体平台与版本发布** | 用现有 `platform-app` 构建 Spring Boot 平台镜像，通过 Compose 联调 MySQL、Redis 和 S3。DSH 插件经 Host 接入平台 HTTPS API，按子需求交付权限、本机工作空间、知识库、版本发布、评测和反馈。[子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) | 阶段 3 验收后细化 |
| **阶段 5** | **改造 DSH 工具链并挂载进化版本** | 评估并收口 DSH 论文工具链形态（裁剪冗余工具、极简工具集或 PTC 程序化工具调用模式），将工具链与阶段 3/4 产出的最新进化版 Skill/Prompt 打包挂载并做全链路验收。 | 阶段 4 验收后细化 |
| **阶段 6（最后）** | **模型接入作为插件插入** | 阶段 1–5 用本机端点或测试桩完成框架与业务验收后，再把模型接入做成可插拔模块接入：实现统一模型端口、平台无状态网关、三模式切换界面、配额与停用熔断。插入前不改动既有业务代码路径，插入后回归全部评测与 RSI 链路。 | [模型接入插件设计](../../openspec/changes/paper-agent-benchmark-platform/design.md#模型接入阶段-6-插件化)，阶段 5 验收后细化 |

---

### 已整理的前后批详细设计

- [01 Benchmark 平台前后端详细设计](01-benchmark-platform-detailed-design.md)：维护台插件、用例审核与评测集发布的已交付详细设计（对应 R01/R02/R07 基础/R15）。
- [02 评测运行执行链与平台容器化详细设计](02-benchmark-evaluation-execution-detailed-design.md)：评测运行执行链（Docker 沙箱 + Worker 执行器）与真实 MySQL/Compose 联调的详细设计（对应 R07 增量/R03/R23/R16；当前为待实施目标设计，实施验收后同步更新验收状态）。
- [03 RSI 策略可插拔详细设计](03-rsi-strategy-pluggable-detailed-design.md)：ARSI 基础概念与三种内置策略对照、底座与策略层的分工、五个工程构造、WikiSkill 首期配置形态（Recipe/Target/Policy/Proposer/Memory/Reflection/Evaluator/Selector 与一轮数据流）、预算账本与扩展步骤（对应阶段 3 的 R04/R05/R06；实施前目标设计，对应 Spec Kit 规格 [009](../../specs/009-rsi-splits-evidence-isolation/spec.md)、[010](../../specs/010-rsi-candidate-evaluation/spec.md)、[011](../../specs/011-rsi-multiround-independent-test/spec.md) 均已编写、待实现）。

## 3. 设计文档约定

* **聚焦当前阶段**：只对即将进入编码的阶段编写代码级详细设计，避免为尚未启动的后续阶段提前编写易过时的概要文档；
* **直接对齐锁定源码**：涉及 DSH 插件接口、共享模块表、打包格式与主题令牌的设计，全部以仓库内 [vendor/dsh/](../../vendor/README.md)（`0.2.2-rc.5`）实际源码为准，**零补丁修改 `vendor/dsh/`**；
* **原型参考红线**：[docs/prototype/benchmark-console.html](../prototype/benchmark-console.html) 仅作交互参考，严禁复制或改写作为正式插件代码。
