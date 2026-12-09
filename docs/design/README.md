# Paper Agent Benchmark 阶段化设计文档

## 1. 架构收敛：去微服务，采用容器化隔离

首期目标规模为约 100 名用户、1 个论文 Agent，**移除 Spring Cloud Alibaba、Nacos 服务发现与双微服务拆分**，收敛为更轻、更强隔离的容器化架构：
* **用户设备侧**：DSH 桌面/Web 宿主加载本项目 Cordis 插件，本机执行论文任务与维护台交互；
* **云端平台**：容器化部署的**单体 Spring Boot 服务**（统一负责账号权限、Agent 发布版本与签名分发、知识库修订、Benchmark 业务与 RSI 记录）；
* **云端评测与进化隔离**：受限 **Docker 沙箱容器**承担文件系统只读挂载（`wiki/read`）、禁用外网、CPU/内存限额及多实例并发 runtime 隔离，由 Benchmark 与 ARSI 执行器直接调度。

---

## 2. 五阶段开发路线图（先打穿核心链路，按阶段出详细设计）

| 阶段 | 核心目标 | 关键交付与验证标准 | 详细设计文档 |
| --- | --- | --- | --- |
| **阶段 1（当前）** | **DSH 插件挂载 Benchmark** | 将完整 Benchmark 维护台（6 大视图 + 5 个弹窗 + 3 类 ECharts 图表）以官方 Cordis 插件接入 DSH 侧栏/主面板；通过 DSH 原生载体无关 `ctx.connection.rpc` 通道打通 Host ↔ Browser，阶段 1 内置 Local Fixture Provider 独立跑通全交互，为阶段 4 无缝切 Spring HTTP Provider 做好契约对齐。 | [阶段 1 详细设计：DSH 插件挂载 Benchmark](phase1-dsh-benchmark-plugin.md) |
| **阶段 2** | **Docker 沙箱隔离验证** | 构建受限评测 Docker 沙箱，验证文件系统只读挂载固定 `wiki/read`、禁止外网访问、资源限额与多并发 DSH runtime 互不干扰。 | 阶段 1 验收后细化 |
| **阶段 3** | **RSI 与 Docker 沙箱联调** | 将 `workers/rsi`（ARSI WikiSkill）与阶段 2 Docker 沙箱联调，打通训练集证据收集、Target 护栏（行为 Prompt + Skill）、验证集筛选与独立测试，真正产出多版本候选 Skill/Prompt 待发布。 | 阶段 2 验收后细化 |
| **阶段 4** | **接入 Spring 单体发布版本** | 启动单体 Spring Boot 容器化服务，落库 MySQL/Redis/S3，将阶段 1 的 Host `BenchmarkDataProvider` 切换为真实 Spring HTTPS 实现，承接阶段 3 产出的版本签名发布、启停与回退。 | 阶段 3 验收后细化 |
| **阶段 5** | **改造 DSH 工具链并挂载进化版本** | 评估并收口 DSH 论文工具链形态（裁剪冗余工具、极简工具集或 PTC 程序化工具调用模式），将工具链与阶段 3/4 产出的最新进化版 Skill/Prompt 打包挂载并做全链路验收。 | 阶段 4 验收后细化 |

---

## 3. 设计文档约定

* **聚焦当前阶段**：只对即将进入编码的阶段编写代码级详细设计，避免为尚未启动的后续阶段提前编写易过时的概要文档；
* **直接对齐锁定源码**：涉及 DSH 插件接口、共享模块表、打包格式与主题令牌的设计，全部以仓库内 [vendor/dsh/](../../vendor/README.md)（`0.2.2-rc.5`）实际源码为准，**零补丁修改 `vendor/dsh/`**；
* **原型参考红线**：[docs/prototype/benchmark-console.html](../prototype/benchmark-console.html) 仅作交互参考，严禁复制或改写作为正式插件代码。
