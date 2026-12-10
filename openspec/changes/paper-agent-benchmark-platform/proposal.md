# 论文 Agent 客户端与 Benchmark 平台需求报告

## Why

论文研究涉及用户电脑上的资料和产物。用户需要在本机运行论文 Agent，同时通过云端共享版本化知识库，让维护者用 Benchmark 衡量 Agent 表现并将审核后的失败用于 RSI 进化。

## What Changes

### 使用者与场景

- **普通用户**从 Windows 桌面客户端或 Linux 的本机 DSH Web 进入自己的工作空间。可提问、核对引用、导入和处理本机文件、生成草稿、查看任务和产物，以及点赞或点踩。
- **管理员**也能使用自己的工作空间，并可从 DSH 侧栏打开 Benchmark 插件面板，管理语料、用例与评测集，比较版本，审核反馈和运行 RSI。

### 首期交付范围

1. **客户端和本机执行。** Windows 提供桌面安装入口并使用 Web 技术渲染界面。Linux 用本机 DSH Web 和浏览器。用同一 DSH 插件承载 React 页面，直接复用 DSH 已提供的控件、布局及主题。Benchmark 通过侧栏和主面板插槽接入，图表使用 ECharts。Windows 原型参考社区 DSH Desktop Next，独立 Electron 备选承载同一套 DSH Web 插件。用户工作空间的问答、文件处理和写作均由所在设备上的 DSH 执行。[客户端调研](design.md#dsh-插件与桌面载体调研)
2. **容器化平台与沙箱隔离。** 一个 Spring Boot Benchmark 平台应用统一管理账号、Agent 发布目录、知识库、评测与 RSI 记录，通过 Docker Compose 部署。Benchmark 执行器按冻结清单直接调度受限 Docker 沙箱，只读挂载固定 `wiki/read`，禁止直接访问外网，并隔离并发运行实例。RSI 候选复用同一评测链。客户端通过平台 API 获取授权和版本配置，在本机执行用户任务。其他 Agent 沿用 `agentKey`、发布制品与容器镜像契约。[系统架构](architecture.md)
3. **本机工作空间与云端数据。** 本机保存完整会话、选中的原始资料、任务及产物。云端保存账户、权限、共享知识库、Agent 版本和评测数据。同步经允许的业务记录和用户明确选中的资料或产物，展示待同步、冲突和拒绝状态。反馈进入云端前预览共享内容，维护者按权限审核和脱敏。
4. **多知识库。** TransferAttack Wiki 是首个只读语料来源。可登记兼容库并独立发布修订。本机会话和任务选择一个绑定知识库并固定修订。历史引用、云端用例和报告能追溯原语料。
5. **Benchmark 和 RSI。** 管理员可按 Agent 查不同评测集，或按评测集对照论文 Agent 的发布版本。维护台提供审核、发布、运行、取消、复跑、证据复核、基线对照及 ECharts 图表。评测执行器以冻结语料和审核证据运行。RSI 参考 ARSI WikiSkill，将获准的失败案例转为训练用例，用候选版本优化论文 Agent 的行为 Prompt 和 Skill。独立测试后由管理员采用或回退。工具实现由工程发布管理。[维护台](design.md#benchmark-维护台) · [首期优化范围](design.md#首期优化范围)
6. **模型接入（方案 C）。** 默认经平台无状态透传接口调用与云端考场同版本的标准模型；网关只做鉴权、按人配额、停用熔断和转发，不落盘提问与回答正文。用户可切本机 `127.0.0.1` 开源模型或白名单 BYOK。每次回答和反馈记录 `modelMode`／`modelProvider`／`modelId` 供评测归因。[网关设计](design.md#模型透传网关方案-c) · [网关接口](development/agent-access/api.md#模型透传网关方案-c)

首期只交付论文 Agent，目标约 100 名用户。按 20 个活跃客户端测云端 API，在一台代表性设备测本机排队，并单独校准模型配额和云端评测容量。

### 阶段 1 交付

在本机 DSH Web 加载项目插件，从宿主界面分别打开论文 Agent 前台和 Benchmark 后台。两页使用静态样例或占位内容。后续业务和平台集成按子需求的依赖顺序交付。[阶段 1 设计](../../../docs/design/phase1-dsh-benchmark-plugin.md) · [子需求拆分](breakdown.md)

### 整体验收

- 在 Windows 安装版和 Linux 本机 DSH Web 中分别完成一次带引用问答和一次本机文件到论文草稿的任务。确认 DSH 进程与文件读写在本机，安装、重启、取消及历史恢复可用。
- 两个应用账户分别处理同名文件。切换账户、交叉使用资源标识及访问未授权路径时，工作空间仍隔离。故障和超时有明确终态，重复提交及同步重试不产生重复任务或副本。
- 验证普通用户只能操作自己的工作空间，管理员可从 DSH 侧栏进入 Benchmark 插件面板。切换 DSH 的浅色、深色和字体设置后，面板、弹窗和图表随宿主更新。私有资料默认保留在本机。上传选定副本并经历断线重试后，仅批准的数据进入云端。跨设备可看到已同步内容，原设备仍可查询本机历史。
- 在评测执行器未就绪时启动平台，随后用冻结清单执行并发评测，验证沙箱隔离与故障恢复。完成论文 Agent 版本登记、升级、停用和回退，平台持续提供登录、用例管理与历史报告。客户端收到停用状态或执行许可到期时拒绝新的本机任务，取消尚未开始的任务。已有会话和历史报告保留原执行版本。
- 从平台登记到本机加载验证 ES384 发布签名、主备 P-384 公钥轮换和签名许可续期。篡改清单或许可后，客户端拒绝使用对应对象。
- 以两份知识库和多个评测集验证语料切换及双入口。使用论文 Agent 的两个发布版本在同一冻结评测集上完成对照，从原配置复跑，并核对 ECharts 图表与报告一致。
- 从一次经授权的错误引用反馈开始，完成审核、至少两轮 RSI 候选迭代、独立测试、采用及回退。确认每次操作生效后，客户端新会话使用对应的获准版本，旧答案和报告仍可追溯。

## Capabilities

### New Capabilities

- `agent-access` — 客户端接入、角色、论文问答及容器化发布契约。
- `workspace-execution` — 本机工作空间、任务隔离、结果恢复及同步。
- `paper-knowledge` — 本机可用的冻结语料、知识库更新和引用。
- `benchmark-evaluation` — 用例审核、隔离运行、证据及版本对比。
- `agent-improvement` — 用户反馈、候选评测及客户端版本采用。

### Modified Capabilities

## Impact

新增 DSH 插件载体、客户端本机运行模块、Spring Boot 单体 Benchmark 平台与 Docker 评测沙箱。客户端应用元数据拟采用 SQLite，DSH 会话采用原生持久化。云端用 MySQL 8.4、Redis 和 S3 兼容对象存储。客户端本机操作和云端 API 分开定义。[详细设计](design.md) · [接口与端口](development/agent-access/api.md)

### 总文档影响

| 归并位置 | 目标章节与验收条件 |
| --- | --- |
| `openspec/specs/<能力>/spec.md` | 归并上述五项能力。以两端本机执行、工作空间隔离、同步恢复、冻结评测、发布验签及回退为验收依据。 |
| `openspec/design/agent-access/architecture.md` | 归并经实机验证的插件或桌面壳、单体平台职责、Docker 沙箱隔离、各端数据归属及 P-384 发布密钥托管与轮换。 |
| `openspec/development/agent-access/api.md` | 归并客户端本机接口、云端鉴权和同步、ES384 签名与验签、评测沙箱契约及开发端口，以契约测试与端到端联调为准。 |

[TransferAttack Wiki](https://github.com/vjp2964ztn-cyber/transferattack-wiki) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [ARSI](https://github.com/ARSI-LAB/ARSI)
