# 论文 Agent 服务与 Benchmark 平台详细设计

## Context

普通用户任务和文件操作在用户设备本机执行。云端由 **Spring Boot 单体 Benchmark 平台**管理产品数据和版本发布，评测执行器在 **Docker 沙箱**中运行离线评测。[需求报告](proposal.md) · [系统架构](architecture.md)

## Goals / Non-Goals

**目标**　Windows 安装版与 Linux 本机 DSH Web 复用同一个 React 插件及本机业务契约。Benchmark 作为 DSH 内的主面板，跟随宿主组件、布局和主题。云端单体平台与 Docker 评测沙箱通过容器化部署与版本清单解耦，评测使用受控只读语料与禁网沙箱。

**范围**　首期交付 Windows x64 与 Linux 本机入口，支持已获授权的文件和论文工具。完整本机历史跨设备迁移、通用命令执行及更多 Agent 留给后续独立需求。

阶段 1 用现有本机 DSH Web 验收插件装载及前后台预览。桌面载体验证、Host 业务接口和正式权限各自随子需求交付。[阶段 1 设计](../../../docs/design/phase1-dsh-benchmark-plugin.md) · [子需求拆分](breakdown.md)

## Decisions

### DSH 插件与桌面载体调研

DeepSeek Harness 官方 tag `dsh-v0.2.2-rc.5` 对应提交 `9c2670d3bce5275e0d1610272958121af87787bb`，源码树与 `vendor/dsh/` 一致。`apps/desktop` 提供 MIT 许可下的 Electron 壳与 Windows x64 打包流程。Electron 启动 `apps/desktop-host`，通过 `dsh-app://app/` 加载与 `dsh web` 共用的 React Web 界面。[项目版本锁](../../../vendor/dsh.lock.json) · [官方 Desktop 源码](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/apps/desktop) · [官方 Desktop Host](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/apps/desktop-host)

2026-12-10 核对的官方 Windows x64 `stable.yml` 指向 `deepseek-harness-0.2.2-rc.5-win-x64.exe`，包含 SHA-512，下载端点返回 HTTP 200 和与清单一致的大小 `299594368` 字节。GitHub Release 提供源码归档和发布证明，安装包由 DeepSeek 下载站分发。Windows 冒烟使用 `stable.yml` 中与项目锁版本匹配的制品，记录下载地址、SHA-512 和 Authenticode 验签结果。[官方更新清单](https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml) · [同版官方安装包](https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.2.2-rc.5-win-x64.exe) · [GitHub Release 附件](https://github.com/deepseek-ai/deepseek-harness/releases/expanded_assets/dsh-v0.2.2-rc.5)

官方 Desktop 首次启动会初始化 `desktop` profile。退出后用安装版自带的 `dsh plugin --profile desktop add <插件包>` 加载 Paper Agent 插件，再启动 Desktop。Linux 在 `web` profile 安装同一插件，通过本机 `dsh web` 打开。需从源码定位时，使用锁定提交的 `pnpm run dev:desktop`。项目需要自行打包时优先复用同一提交的官方 Windows 打包流程。[官方插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/README.zh.md#bundled-command-runtime) · [官方打包说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/packaging/README.zh.md)

| 验证内容 | 本项目做法 |
| --- | --- |
| 承载整页 | 论文插件直接向 `sidebar.panellist` 和 `main` 注册 React 组件。浏览器模块声明 `dsh.client.platform: web` 并导出 `./client`。按锁定版本的宿主模块表解析 React、React DOM 和 DSH 共享 UI 组件。[官方插槽用法](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-plugin-manager/src/client/index.ts) · [共享模块](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/web/README.md#the-shared-module-table) |
| Host 与本机任务 | Host 侧 Cordis 插件负责账户、本机工作区和任务控制。工作空间走已认证的 RPC。用受控 DSH SDK profile 运行论文任务，单独配置会话目录和工具权限。[Host 路由与授权](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/host/webserver/README.md) · [DSH SDK 启动](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/architecture.md#application-launch) |
| Windows 安装与隔离 | 实机验证安装、论文文件选择、受控运行、SQLite 与重启恢复。官方 Desktop 使用带认证的动态回环 Host 及私有 IPC。若启用自带 Electron 壳，沿用这些边界启动同版 DSH Web Host。文件和进程权限由本机运行器及操作系统约束。[官方 Desktop 运行方式](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/README.zh.md#application-overview) · [Windows 沙箱](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/sandbox/sandbox-local/README.md) |

阶段 1 的 `Task 1.0` 在官方 Windows 安装版冒烟验证插件插槽和宿主主题。`R20` 在该安装版与同版 Linux DSH Web 验收完整 5 项准入条件，并记录安装包、DSH 运行时、React、插件和 SDK 的实际版本。官方扩展点及打包路径仍有无法解决的准入或分发问题时，采用项目自带 Electron 壳启动同版 DSH Web Host，并对该安装版执行同样的验收。此前调研过的社区 Next 安装包记录可用于对照。[R20 验收范围](breakdown.md) · [社区版历史参考](https://github.com/anywhere-labs/dsh-desktop/releases/tag/v2.0.24-next)

Windows Host 和 Linux Web 以 `vendor/dsh.lock.json` 固定的 `0.2.2-rc.5` 为联调基线。该版本的官方 Desktop 锁定 React `18.3.1` 和 Electron `44.7.0`。升级 DSH 时同步检查共享模块表、`dsh.client` 装载和插件兼容性，更新版本锁并重跑 `R20` 载体验收。[官方依赖锁](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/pnpm-lock.yaml)

Linux 上曾用 npm `0.2.2-rc.5` 和临时 DSH home 启动 `dsh web --host 127.0.0.1 --port 0 --no-open`，认证入口返回 HTTP 200 和页面 HTML。整页插件及共享组件的用法已与锁定版本的内置 Plugins 页源码核对。Windows 安装包的本地哈希、发布者签名、安装和插件装载仍待实机验证。

### 技术选型与构建基线

| 层 | 首期选型 | 用途 |
| --- | --- | --- |
| 客户端 Web 界面 | React、TypeScript、DSH 共享组件与主题、ECharts | 本机工作空间、问答、写作、任务状态及管理员图表。由 Cordis 插件注册到宿主，界面按锁定版本的 DSH Loader 契约打包。 |
| 客户端宿主 | Windows 官方 DSH Desktop，Linux 本机 `dsh web`，Windows 自带 Electron 壳备选 | 使用本机 Web UI。插件分为浏览器侧 UI 入口和 Node Host 侧服务，由版本化本机接口连接。 |
| 本机运行 | Node.js、DSH TypeScript SDK、SQLite、文件工作目录 | 本机控制器以 stdio JSON-RPC 驱动锁定的 DSH 子进程。SQLite 持久化业务任务、工作空间索引、反馈草稿及反馈证据上传状态。在实际 Electron Node 和 Linux Node 中验证驱动，优先核对内置 `node:sqlite`。[TypeScript SDK](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/sdk/client/README.md) |
| 云端平台 | Spring Boot、JDK 21、Maven | 沿用 `services/benchmark-platform/platform-app/` 构建一个平台镜像，统一承载账号、版本发布、语料、Benchmark 与 RSI API。 |
| 沙箱与容器化 | Docker、Docker Compose | 云端隔离评测沙箱（只读挂载 `wiki/read`、禁用外网、并发 runtime 隔离）与平台依赖编排；不再引入 Nacos / Spring Cloud 微服务治理。 |
| 云存储 | MySQL 8.4 LTS、Redis、S3 兼容存储 | 持久身份、发布、评测、反馈与审计，缓存及短期状态，版本化语料、发布制品和逐项获准的证据对象。对象存储使用 S3 兼容接口，开发环境可用 SeaweedFS。 |
| 云端评测与进化 | Docker 沙箱内的固定版 DSH、ARSI WikiSkill、独立执行器 | 用受限 Linux 容器运行已审核用例，独立分配执行资源，产出候选 Skill/Prompt 后回交平台发布。 |
| 验证与部署 | Docker Compose、Vitest、Playwright、Windows 实机 | 验证本地宿主、容器隔离性、系统级文件边界以及安装升级。 |

DSH 以官方 `dsh-v0.2.2-rc.5` 为源码和宿主联调基线。该版本的源码构建要求 Node `>=24.9.0`，固定 `pnpm@11.28.5`。实施锁定实际通过验收的 DSH、SDK、插件包、Electron 壳和运行工具及摘要，分别验证 Windows 安装版和 Linux Web。ARSI 以 `791be8e7fb9` 为调研基线，构建时核对其 Node 与依赖约束。[DSH 清单](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/package.json) · [DSH CLI](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/package.json) · [ARSI 清单](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/package.json)

开发快照从已经用于插件预览和 AgentBundle 试装的 `0.2.2-rc.5` 开始，固定在 `vendor/dsh/`。更新 `dsh-mirror` 只同步官方历史。切换项目使用版本时，同步更新锁定文件和相关制品配置，并复验客户端插件、论文运行器和云端评测。[DSH 版本与维护方式](../../../vendor/README.md)

### 容器化平台与沙箱隔离

- **Spring Boot 单体 Benchmark 平台**统一提供账号、角色、Agent 发布目录、版本分发与执行许可、语料修订、反馈、评测与 RSI 实验管理。MySQL 持久化控制面记录，Redis 加速短期状态，S3 保存发布制品、固定语料和逐项获准的证据。用户工作空间不进入云端。
- **Docker 评测沙箱**以只读方式挂载固定 `wiki/read`，为每次执行提供独立工作卷和 CPU/内存限额，禁止直接访问外网。Benchmark 执行器按冻结清单调度沙箱，RSI 候选复用同一评测链。模型调用使用清单固定的配置，经执行器提供的受控通道完成。平台可在评测执行器和沙箱未就绪时启动并提供登录、历史查询与用例管理。
- **版本与停用。** 客户端校验发布签名、摘要及兼容范围。新会话选择当前发布，旧会话沿用原发布及语料，继续执行需有有效许可。停用时平台停止发放许可。客户端获知停用或许可过期时拒绝新任务，并取消对应尚未开始的任务，运行中任务按本机时限收尾。回退切换新会话的默认版本，客户端记录实际加载结果。云端评测按冻结清单单独检查依赖和授权。[架构与版本管理](architecture.md#agent-版本登记知识库与停用)
- 发布清单和执行许可分别采用 ES384（ECDSA P-384 `secp384r1` 与 SHA-384）签名。发布私钥由受控发布流水线或 KMS 托管。平台使用独立的 P-384 许可密钥签发和续期。平台和 Host 按签名用途及 `signingKeyId` 选钥。轮换发布密钥时，新旧 P-384 公钥并存至少一个许可周期。[签名与验签契约](development/agent-access/api.md#发布清单与执行许可签名)

#### 本批执行链设计落点（R07 增量 005 / R03 006 / R23 007 / R16 008，规格已就绪待实施）

以下方案在 2026-12-24 的规格中细化，实施验收后再把已验证结论归并到现行设计总文档：

- **构建与运行环境在 WSL**：所有 Maven 构建、`docker`/`docker compose` 操作与评测沙箱都在 WSL `Ubuntu-24.04` 的原生 Docker Engine（实测 snap `29.10.0`、cgroup v2、Compose `v5.7.2`）中执行，不使用 Windows Docker Desktop。Compose 项目名固定 `paper-agent-bench`，只管理本项目容器与卷，禁止无过滤全局清理命令影响同机其他容器（如 `grokcli-2api*`）。挂载源只用 WSL Linux 路径或 Docker 命名卷；针对 snap dockerd 的私有 `/tmp` 命名空间，沙箱可写目录与 `DSH_HOME` 默认用独立命名卷，语料只读快照放非隐藏受控目录挂载。
- **双网络沙箱拓扑**：平台内部服务在 `platform-net`；沙箱只接入 `internal: true` 的 `sandbox-net`。`model-relay` 同时接两个网络（在 `sandbox-net` 暴露 OpenAI 兼容入口，上游侧只连清单快照允许的白名单端点），沙箱无外网默认路由也够不到 `platform-net`，唯一能出站的请求是携带一次性 `channelToken` 打给 relay。relay 强制套用冻结 `model_id` 和 `parameters` 并回传归因头与 `usage`。
- **平台与 Worker 解耦**：Worker 通过 `/internal/v1/executor/**`（独立 Bearer Token）调用平台，不直连 MySQL 写业务表、不持有管理员凭证；平台通过事务条件更新裁决领取与租约，`epoch`/`attempt` 等协调状态存 `benchmark_runs` 的 `V003` 新增列。Redis 只做唤醒通知与取消加速（非事实源，停机自动降级为轮询与心跳捎带取消）；S3 存证据大对象并在回读校验 SHA-256，MySQL `evidence_json` 只存摘要、定位、`objectKey` 和哈希。
- **判分与状态闭环（DEC-04）**：`rules-v1` 只执行可核查规则，禁 LLM-as-Judge 进正式通过率；判据来自冻结用例 `expectation`/`rubric`/`sourceRefs` 和只读语料，不读 Skill 规范当判据。映射 `docs/bench` 的 Gate 语义：硬规则违背（`GATE_FAILED`）→ `FAILED`，判分器故障与容器/模型基建异常（`ERROR`、超时、OOM）→ `INFRA_ERROR`。为打通本批端到端验收，`008` 提前实现 `PUT .../results/{resultId}/review` 的最小复核能力与详情弹窗内复核操作，保证 `REVIEW_REQUIRED → COMPLETED` 可闭环；完整报告、基线、回归对照与 ECharts 图表仍归 R17/R18/R24。

### 本机持久化与云端数据库

- DSH 默认使用 `dsh-session-persistence-jsonl` 将会话事件保存在 `DSH_HOME/sessions`，应用通过锁定的 SDK 和原工作路径恢复。首期保留原生 JSONL；工作区、文件、任务和会话由 DSH/宿主管理，不新增本机 SQLite 表。Agent 侧目前没有需要独立部署 PostgreSQL 的事务数据。[默认 profile](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/bundle/base/cordis.patch.yml) · [DSH SDK](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/python/sdk/README.md)
- DSH 会话目录按原 profile 和路径单独恢复；云端不保存工作区投影或跨设备副本。后续如在本机新增 SQLite 表，再按实际字段补充迁移、WAL 和备份策略。
- 云端使用 MySQL 8.4，客户端和服务器分别管理数据库版本。完整运行上下文只在本机恢复；设备损坏仅通过本机备份恢复。
- 云端 MySQL 的首期 12 张表、字段、索引和不建表边界详见[数据库设计](../../../docs/design/database-design.md)。

### 数据归属与 MySQL 模型

| 数据 | 主要存放位置 | 隔离与保留 |
| --- | --- | --- |
| 账户、角色与设备 | 云端 MySQL `users`；设备凭据由 Host 保管 | `users.role` 保存 `USER` 或 `ADMIN`；登录会话和设备凭据由认证层与宿主管理，不建业务表。 |
| 语料与 Agent 发布 | 云端 MySQL `agents`、`agent_releases`；引用行保存 `corpus_rev` 字符串 | 发布版本按 Agent 登记，当前版本记在 `agents.active_release_id`；签名清单、摘要、能力和签名随 `agent_releases` 保存。首期不单独建语料表。 |
| 模型部署与评分资源 | 云端 MySQL `model_deployments`；运行与基线保存 `evaluator_version` 字符串 | 模型部署冻结供应方、模型标识、访问模式、修订/指纹、生成参数和端点策略，修改产生新行；评审和优化器资源按实际需要记录，不预建目录表。 |
| 用户会话与任务 | DSH home、工作空间文件目录；云端不建表 | 消息、引用、任务、文件和产物保留在本机，云端不保存工作区映射或跨设备副本；首期不新增本机 SQLite 表。 |
| 反馈与已共享证据 | 云端 MySQL `feedback` | 一条反馈保存脱敏问题、摘要、证据文本、来源和版本/模型归因；用户可只提交评价和版本信息，附件上传接入时再增加对象存储。 |
| Benchmark、RSI 与审计 | 云端 MySQL `benchmark_cases`、`benchmark_suites`、`benchmark_runs`、`benchmark_results`、`benchmark_baselines`、`rsi_experiments`、`rsi_rounds`；操作人记在各业务行 | 用例、评测集和运行不可变；评测集成员以 `case_ids` 有序 JSON 冻结；运行指标由逐例结果计算；基线按可比作用域保存一行；RSI 每轮明细保存在 `rsi_rounds`；首期不单建审计表和运行尝试/事件表。 |

时间使用 UTC。所有普通业务表统一包含 `created_at`、`updated_at`、`deleted_at`；仅后续新增纯追加流水表可按流水表例外不设后两者。反馈按 `user_id + source_device_id + source_message_id` 去重，`client_op_id` 负责重试幂等；各业务行保存 `author_id`/`created_by`/`set_by` 等操作人。本机任务状态和进度事件由本机/DSH 维护，云端只记录评测运行状态。

### 页面入口和角色权限

| 角色 | 登录后可用的页面 |
| --- | --- |
| 普通用户 `USER` | 默认打开 Agent 工作空间。可选择 Agent、查自己的会话、提问、导入材料、处理文件、生成论文提纲或章节草稿、跟踪任务、保存产物及评价回答。 |
| 管理员 `ADMIN` | 可使用自己的 Agent 工作空间，并在导航中看到 Benchmark 维护台。可管理语料与评测集、运行和对照评测、审核反馈、启动 RSI 和管理 Agent 生效版本。 |

React 插件经本机 Host 的账号桥接读取 `GET /api/v1/me`。根据当前角色挂载 Benchmark 侧栏和主面板，在直接进入面板时也检查权限。平台在每个 `/api/v1/admin/**` 入口核验管理员角色。工作空间、文件、任务、事件和下载单独核验资源归属，管理员只读取用户已共享的反馈证据。

### 前端组件设计

| 页面或区域 | 采用的 DSH 组件与样式 | 业务交互 |
| --- | --- | --- |
| 主面板与导航 | DSH 侧栏与主面板插槽、宿主图标、`Button` | 工作空间使用宿主导航。平台会话确认 `ADMIN` 后注册 Benchmark 入口，角色失效或退出时撤下入口。 |
| 论文工作空间 | `Input`、`Button`、`Modal`、`Tag`、`StateDot` | 三段式工作台：左侧 LaTeX 源码区、右侧渲染结果区、下方聊天框与工作区选择器。调用 Host 文件选择和任务接口，展示引用、队列、进度及可打开的产物。阶段 1 只交付静态样例与工作区切换。 |
| Benchmark 维护台 | `SegmentedTabs`、`Menu`、`Input`、`Button`、`Modal`、`Tag`、`Toast` | 「按 Agent」和「按评测集」通过分段标签切换。筛选、确认、错误提示使用 DSH 控件。评测表、分页与图表是项目自己的业务组件。 |

使用内置 Plugins 页的页头、分组、留白与状态交互作参照。DSH 已提供的通用控件直接复用，评测表和分页用语义化 HTML、DSH 控件及 CSS Modules 实现。读取宿主 `--dsw-*` 语义变量和字体设置，跟随明暗主题、圆角、边框和键盘焦点样式。ECharts 从当前面板读取宿主颜色和字体，主题切换后更新图表。检查窄窗口内的表格滚动、弹窗焦点以及卸载时的订阅和图表清理。[组件目录](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-primitives/README.md#component-catalog) · [Plugins 页面实现](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx) · [主题](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-theme/README.md) · [DSH 样式规范](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/docs/web-styling.md#component-rules)

插件构建按锁定的宿主模块表解析 React、React DOM 和 DSH 共享 UI 组件。实际导入路径由该 DSH 版本决定，插件只使用对外组件和插槽。页面样式集中在各 React 组件旁的 CSS Modules。[前端目录](architecture.md#仓库目录)

### Benchmark 图表设计

| 页面 | ECharts 图表 | 数据与交互 |
| --- | --- | --- |
| 评测概览 | 通过率与覆盖率折线 | 按 Agent、目标模型部署、评测集版本、可比作用域和时间范围筛选。数据点显示运行时间、发布版本、模型名称与修订/指纹、比例和分母，点击进入运行详情。只有同一可比作用域内的运行连线，缺少可判定数据的点留空。 |
| 运行详情 | 结果分布条形图 | 展示通过、未达标、运行异常、待复核和未完成的计数。点击结果类别筛选对应的逐例结果表。 |
| 回归对照 | 差异计数条形图 | 展示改善、退化、持平和不可比的用例数。点击类别筛选差异表，指标变化仅在可比运行中展示。 |

后端提供图表、报告概览与表格共享的指标和计数。图表采用管理员权限，保持文字标签及可查阅的表格。按需加载 ECharts 折线与条形模块，组件放在 `apps/client-ui/src/components/charts/`。图表随布局变化调整，切换页面时释放实例。[图表数据接口](development/agent-access/api.md#benchmark-图表数据)

### 用户工作空间和运行边界

- 论文工作空间界面采用三段式工作台：上方左侧显示 LaTeX 源码，上方右侧显示渲染结果，下方是聊天框与工作区选择器。阶段 1 只交付静态样例和宿主工作区列表的只读切换；LaTeX 编辑、真实编译和写回文件需要本机 TeX 或额外的 WASM 引擎，属于新增依赖与验收范围，在后续阶段单独交付，不随阶段 1 引入。
- 用户通过本机文件选择或导入页把受支持文件复制到工作空间，由本机 Host 检查类型、长度、路径归属和摘要。任务只接受本机内部文件 ID，读取受控输入副本与只读语料，写入本次任务独立目录。工具拒绝目录逃逸、链接和 Windows 重解析点等会越过工作空间的输入或产物。
- Windows 和 Linux 共用论文专用 DSH profile，显式加载 `AGENTS.md`、`.dsh/cordis.patch.yml`、已发布的行为 Prompt 和 Skills。本机 DSH 运行器以普通用户启动，只启用论文检索、读取授权副本及生成指定产物的类型化工具。用户文本经 SDK 的普通 prompt 入口提交。初期从工作空间读写和预定义文档处理开始。通用 shell、任意网络和运行时插件安装不开放给论文任务。进程与 Host 分离，任务超时或取消后终止并确认退出。
- DSH Windows ACL 沙箱报告 `partial`，上游注明读取仍可能不受限。客户端需对两个应用账户验证 Host 与工具层的文件授权，按账户和设备保存独立 SQLite、文件目录及 DSH home。涉及系统权限的边界用 OS 用户和目录权限，应用账户隔离的验收覆盖切换账户和其他账户的资源请求。权限无法建立时拒绝相应操作。云端评测延续容器的文件、网络及资源隔离。[DSH sandbox-local](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/sandbox/sandbox-local/README.md) · [DSH SAFETY](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/SAFETY.md)
- DSH Host 插件以宿主权限运行。只装载项目审核并锁定的插件包。项目 profile 关闭 `session-log-deepseek` 及非必要遥测和反馈上传路径。本机模型推理可以调用配置授权的模型端点，提交前展示模型将接收哪些材料。项目的点赞、点踩使用自己的最小反馈接口，显式预览将共享的正文或片段。[DSH 插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/boot/plugin-manager/README.md) · [DSH 内置反馈](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/client/ui-message-feedback/README.md)

### 本机和云端接口

DSH React 插件通过已认证的本机 Host 桥接（`ctx.connection.rpc`）访问工作空间、任务、订阅以及 Benchmark。Host 将明确声明的 Benchmark 操作映射到平台的 `/api/v1/admin/**`，经 HTTPS 携带当前账户的会话与 CSRF 令牌。平台校验管理角色和访问范围。Windows 和 Linux 的 DSH Host 只监听回环。云端评测由 Benchmark/RSI 执行器按冻结清单拉起受限 Docker 沙箱完成。[接口与端口](development/agent-access/api.md)

### 评测身份、模型部署与可比组

一次评测运行采用不可变的五类身份：`agentReleaseId`（Agent 制品与 Prompt/Skill）、`modelDeploymentId`（被测目标模型及生成参数）、`benchmarkSuiteId`（用例、语料、评分规则和评审资源）、`runtimeProfileDigest`（DSH、镜像、工具权限及沙箱配置）和 `evaluatorVersionId`（执行判分逻辑）。清单同时记录实际解析出的模型供应方、模型标识、部署修订或权重指纹、`modelMode` 与用量，不能只保存可漂移的模型别名。

`model_deployments` 是独立于 Agent 发布版本的不可变快照。首期固定供应方、请求模型标识、访问模式（平台网关、本机端点或 BYOK）、部署修订标签、可复现状态与指纹、生成参数、端点策略和登记时间；修改已存字段产生新 ID，无法取得固定修订时标记 `UNPINNED`，在运行、对照和图表中持续提示结果不可完全复现。平台、本机端点和评测执行器中的生产模型都应引用登记快照；测试桩可以使用专门登记的测试部署。

模型有三种互不混淆的角色：

| 角色 | 用途 | 可比性处理 |
| --- | --- | --- |
| 目标模型 | 被测 Agent 实际推理使用的模型 | 在 Agent 版本对照中固定；在模型对照中作为唯一变化维度 |
| 评审模型 | 使用模型判分时的评审器 | 属于 `evaluatorVersionId` 的评分条件，比较 Agent 或模型时固定 |
| 优化器模型 | RSI Proposer、Reflection 或其他实验组件 | 记录在实验与轮次资源中，不写入被测 Agent 的模型归因曲线 |

常规 Agent 回归的基线作用域为 `(agentKey, benchmarkSuiteId, modelDeploymentId, runtimeProfileDigest, evaluatorVersionId)`，由此派生稳定 `comparisonScopeKey`。更换目标模型只创建另一个作用域，不能覆盖标准模型下已有基线。模型对照使用同一 Agent、评测集、运行配置和评分器，但允许 `modelDeploymentId` 变化；测试集版本变化时只展示各自结果，不计算跨集“进步”。对照 API 返回 `fixedDimensions`、`variedDimension` 和不可比原因，前端据此决定是否显示汇总差值。

平台维护一条**标准模型通道**用于官方 Agent 回归，同时允许对同一 Agent 和评测集创建模型矩阵。模型矩阵不会把所有模型 × Agent × 评测集自动相乘，而是由维护者选择同条件运行；缺少固定修订的模型单独标注，不进入可完全复现的官方曲线。阶段 1 的本地预览同步体现该数据结构：发起评测的弹窗可以选择演示模型，评测运行列表和结果详情显示所选模型名称及版本标识。

### 模型接入（阶段 6 插件化）

> [!IMPORTANT]
> **本模块暂不实施，排在阶段 6（最后）。** 阶段 1–5 先打通框架与业务链路，模型通道使用本机 `127.0.0.1` 的 OpenAI 兼容端点（Ollama / vLLM）或测试桩，只满足「有模型可调」这一最低要求；期间**不交付**模式切换界面、平台网关、配额与停用熔断。

阶段 6 把模型接入做成可插拔模块插入，插入点是一个**统一模型端口**：本机运行器与评测执行器都只依赖「给定 `messages` 与生成参数，返回补全、用量与归因」这一层接口，不感知上游是平台网关、本机服务还是用户自带 Key。端口在阶段 1 先冻结成契约，阶段 6 只是新增一个提供方实现并切换默认值，不改动既有业务代码路径。

阶段 6 的插件需满足以下契约。模式取值为 `PLATFORM_GATEWAY`（默认）、`LOCAL_ENDPOINT`、`BYOK`，写入 `modelMode` 字段；网关属于同一个 Spring Boot 应用，是一个受控转发模块，不是独立服务，也不引入消息队列或本地缓存。

1. **鉴权与准入。** 校验宿主会话、设备绑定和账户状态，再按 Agent 入口启停与发布许可决定是否放行。账号停用、入口停用或许可失效一律 `403 AGENT_DISABLED`／`RELEASE_LEASE_EXPIRED`，不排队、不降级到其他模型。
2. **配额与限流。** 按 `(userId, periodKey, modelId)` 聚合 Token 用量并与限额比较，超限返回 `429 MODEL_QUOTA_EXCEEDED` 及重置时间。流式补全在客户端中途断连或上游提前终止时，按本次输入与已转发输出分片结算实际消耗，避免断流漏记配额。账户级与模型级限额分开配置，评测与 RSI 使用执行器配额，不占用户额度。
3. **转发与脱敏边界。** 只接受清单内 `modelId`，不接受任意上游 URL 或透传的供应商私有字段；请求与响应正文在内存中转发，不写入日志、审计表、错误详情或链路追踪字段。落库的只有用量元数据。
4. **归因与用量回传。** 响应头在首包刷出前回传本次实际 `modelMode`／`modelProvider`／`modelId`；Token 用量在非流式响应体 `usage` 或 SSE 流尾最终 `usage` 事件块回传（不写入流式 HTTP 响应头）。本机将归因写入 `local_message_meta`，反馈提交时强制携带，形成「回答—版本—模型」三元组，避免非标模型的结果混进标准模型曲线。
5. **非默认模式。** `LOCAL_ENDPOINT`（`127.0.0.1`）与 `BYOK`（白名单供应商）由本机运行器直连，Key 仅存系统凭据库，不上传云端；切换前展示将发送的材料清单。非白名单中转站直接拒绝。

**插入约束。** 网关按模块装配而非新进程接入；三模式枚举（`PLATFORM_GATEWAY`／`LOCAL_ENDPOINT`／`BYOK`）在阶段 1–5 以本机端点实现时即按同一契约记录归因，保证阶段 6 插入后历史结果仍可比。插入完成后需回归问答归因一致性、评测可比性（含流式断连的用量结算）、RSI 候选链路，以及配额超限与停用后的 `429`／`403` 行为。

网关不承担会话记忆、Prompt 拼装和工具编排，这些仍在本机。云端评测的模型调用由执行器的受控通道完成，不复用用户配额链路。[网关接口](development/agent-access/api.md#模型透传网关方案-c)

### 首期容量与排队

- 维持约 100 名首期用户，按 20 个活跃客户端验证云端认证、Agent 目录、发布授权、反馈提交、管理查询与 Benchmark 运行。测 15 分钟，目标控制面读取的 P95 ≤ 1 秒，用户工作区读写全部留在本机。模型调用和离线评测限额独立验证。
- 一台设备默认每工作空间一个运行槽和有界等待队列。同一会话串行，设备负载、队列上限和可并行数随真实测试校准。已受理任务保持可查询，队列满明确返回 `QUEUE_FULL`。本机排队测试与云端评测容量分别记录。

### 执行状态、幂等与恢复

1. **接受。** 本机 Host 先确认账户、设备和本机工作空间，再以 `(localWorkspaceId, operation, idempotencyKey)` 检查重试。同键同内容返回原任务及状态，异内容返回冲突。新任务校验有效的 Agent 执行许可、授权语料和输入文件。SQLite 在同一事务内去重并持久化任务和首个进度事件。
2. **运行。** 本机控制器一次领取一个任务，记录执行代次及运行时会话 ID，用受控 DSH profile 运行。重复启动由单写约束拒绝。取消或超时后由控制器停止任务进程，等待退出后置终态。可查询状态包括 `QUEUED`、`RUNNING`、`CANCELLING` 和 `SUCCEEDED`、`FAILED`、`TIMED_OUT`、`CANCELLED`、`INTERRUPTED`。
3. **提交。** 完成后先校验产物的路径、文件名和摘要，再在本机事务登记回答或产物以及终态。监听按已提交事件序号补读。云端反馈提交独立记状态，云端确认丢失不会重新执行任务。
4. **恢复。** DSH 使用原本机 home、工作路径和会话 ID 恢复已保存历史。宿主重启把失去执行进程的在途任务标为中断，终态不被迟到事件覆盖，明确重试时作为关联原任务的新提交。可用清单、已缓存语料及模型连通性共同决定能否新建任务，已验证的当前账户在设备断云时仍可读取已保存内容。已有有效许可、已校验语料及所需模型端点可用时可提交本机任务，许可到期时按停用一节处理。

### 语料修订与检索

- **开发语料。** 从项目根目录运行 `git submodule update --init -- vendor/transferattack-wiki` 并运行 `node vendor/verify-transferattack-wiki.mjs`，按 `vendor/transferattack-wiki.lock.json` 核验 TransferAttack Wiki。上游仓库的 `wiki/` 是 OKF 语料根，本机入口为 `vendor/transferattack-wiki/wiki/index.md`。平台按语料来源及 Git 提交生成坐标一致的只读快照，供客户端和评测执行器读取。[子模块与知识库维护](../../../vendor/README.md)
- **来源与绑定。** 首期从 OKF/Git 导入适配器开始。同格式的新知识库通过配置登记，其他格式通过增加导入适配器接入。适配器交付稳定文档标识、版本与引用定位。Agent 可绑定多个允许访问的知识库。单次会话和独立任务固定一个绑定库及其修订，已开立会话沿用原修订。停用绑定时拒绝该库的新会话及任务，已保存历史仍可查询。
- **导入和检索。** 维护台指定允许来源和 Git SHA，从 `wiki/` 的 OKF 索引解析论文、速览、章节及可用图表位置，校验相对路径、内容摘要和可归档权限。先在暂存区生成快照与索引，校验成功后事务切换生效版本。已授权客户端下载并校验冻结快照后建立本机只读检索缓存，已缓存修订缺失时提示下载。首期用论文标识、标题、主题与章名检索，再按 `digest.md` 和相关章节取证。源内容使用版本化对象引用，MySQL 保存结构化索引。基线先验证这种检索覆盖代表性问题，再根据语料规模和命中情况评估全文或向量索引。引用保存仓库、提交、文件路径及可用的章节、页码或图表定位。[知识库结构](https://github.com/vjp2964ztn-cyber/transferattack-wiki/blob/706a2d470bbd97b020012b603d1b82994de0d2ca/ARCHITECTURE.md)

### 研究 Skill 与工作空间

- **证据来源。** 从工作空间绑定的 OKF 修订查阅论文索引、速览、章节及原文附件。把 Idea、方法假设、实验编号、审计和稿件关联到同一版论文出处。研究产物由工作空间保存，可经现有审核和语料发布流程进入后续 Wiki 修订。
- **执行依赖。** 已适配的 Skill 描述选题、方法分析、实验、结果复核和论文交付。独立评审、已有引文的外部书目核验、本机或远程实验、LaTeX 编译和 Overleaf 同步由各自的授权工具完成。工具接入及正常任务入口的联调分别验证实际调用、产物和失败状态。[Skill 清单和来源](../../../services/agents/paper-agent/README.md)

### Benchmark 维护台

管理员可在客户端的维护台独立完成基线建立、回归评测、历史复跑和版本对照。评测用例、评分材料、结果和证据从 Benchmark 维护台访问。RSI 从维护台选取已发布的训练、验证和独立测试集，引用同一套评测运行与结果。

- **按 Agent 管理。** 先选 `agentKey`，再选一个兼容评测集及发布版本。该 Agent 在不同评测集上的运行和基线各自管理。
- **按评测集管理。** 先选 `benchmarkSuiteId`，查看论文 Agent 的兼容发布版本与目标模型部署；选择两个运行后按用例对照。查询和存储保留 `agentKey` 供未来跨 Agent 扩展。
- **模型管理。** 维护者登记不可变模型部署快照，指定标准模型通道，查看模型标识、修订或指纹、生成参数及可复现状态。修改参数或切换部署产生新快照，历史运行继续引用原快照。

| 页面 | 操作与可见结果 |
| --- | --- |
| 评测概览 | 查看近期运行、当前进度和已指定的基线。可按 Agent 版本、模型部署、评测集、可比作用域和状态筛选并进入详情；运行卡片显示模型名称及修订或指纹状态。 |
| 用例库 | 从语料证据或审核后的反馈建立问答、执行用例。记录输入、来源、评分依据及预期产物。草稿记录可修改、提交和复核。退回时保存理由。审核通过后内容锁定；后续修改新增一条不可变业务记录。 |
| 评测集 | 选择已审核的用例记录，登记集合名称及用途，发布冻结评测集记录。后续新增成员或修改时创建新的业务记录，原运行仍关联原记录。 |
| 评测运行 | 选择 Agent 发布、目标模型部署、`benchmarkSuiteId`、语料和运行配置，从客户端维护台发起运行。阶段 1 本地预览的发起运行弹窗也提供演示模型选择。进度包含用例总数和各类结果数。可取消待执行与可中断工作，也可按原清单复跑，生成关联的独立运行。 |
| 结果与回归对照 | 查看 Agent、目标模型名称与修订/指纹、运行配置、通过率、覆盖率、耗时和逐例证据。将已完成运行设为相同可比作用域下的基线，再与另一运行对照，查看改善、退化、持平与不可比项；可从模型矩阵入口对照两个模型部署。 |
| 反馈与 RSI | 审核点踩并整理出可单独执行的用例。从已发布评测集发起 RSI、查看迭代与独立测试，再决定是否采用或回退 Agent 版本。 |

- **用例、评测集和基线数据。** `benchmark_cases` 每行是一个不可变用例版本，以 `case_key + version` 唯一；修改已审核内容新增版本行（如 `C-1031@v4`），不另设版本表。`benchmark_suites` 以 `case_ids` 有序 JSON 冻结成员，并固定语料修订；发布新成员或顺序创建新评测集 ID。`benchmark_runs` 保存冻结配置与 `frozen_manifest_json`，`benchmark_results` 保存逐例证据和复核信息；`benchmark_baselines` 按 `(agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version)` 保存当前基线运行、选择人和时间；`rsi_rounds` 保存 RSI 每轮候选、差异和选择理由。历史对照继续通过具体运行 ID 复查，首期不单建审计表。
- **受理、复跑和取消。** 提交时保存运行清单，记录 AgentBundle、镜像、`modelDeploymentId`、实际模型解析结果与指纹、生成参数、语料、评测集、规则、评审器版本、权限和预算。运行状态包括排队、执行、待评分复核、完成、故障、取消中和已取消。取消保留已提交的逐例结果，未执行项标为未完成。复跑复制原清单并关联原运行；依赖已失效时返回具体依赖及处置结果。
- **执行与评分。** 评测执行器在 Docker 沙箱内启动固定版本的 DSH，每次执行使用独立工作目录。问答按参考要点和引用支撑性评分，执行按任务终态和产物规则评分。需要人工复核的用例先显示待复核，复核保存判定、理由、操作者和证据。完成后的结果与运行清单保留供历史查询。
- **指标与比较。** 通过率使用可判定用例为分母，覆盖率使用**可判定用例数**除以用例总数（可判定固定为 `PASSED` + `FAILED`，不含 `INFRA_ERROR`、`PENDING_REVIEW`、`NOT_RUN`；凡文档中出现「已判定用例数」一律指此数，不得改用其他分母）。运行异常、待复核与未完成分别显示，分母为零时标明无可用结果。论文 Agent 的版本回归固定 `benchmarkSuiteId`、目标模型部署、生成参数、语料、评分、覆盖和外部执行条件；模型对照固定 Agent、`benchmarkSuiteId`、运行配置和评分器，只变化目标模型部署。逐例按 `benchmarkCaseId` 匹配，同时展示被测发布及模型快照。覆盖是否一致按可判定用例集合比较。条件不同或集合不一致时展示具体差异和变化维度，仅在可比时展示汇总通过率变化。不同评测集或不同 Agent 改进曲线的指标分别呈现，不把不同模型的运行连接成单一提升曲线。

[Benchmark 开发接口](development/agent-access/api.md#评测运行)

### ARSI RSI 实现与项目映射

以下实现核对基于本地 ARSI 提交 `791be8e7fb9`（完整提交 `791be8e7fb9c537e9bf19796a1db289028b24141`，见 [arsi.version](../../../workers/rsi/arsi.version)）。

**方法定位**：WikiSkill 是**首期第一个落地的方法**，不是平台唯一支持的策略。ARSI 把「方法」作为 Recipe 里的 Policy 选择，内置 Harness²、WikiSkill、GEPA 三种针对 Agent 的策略；本平台按「底座方法无关 + 策略可插拔」构造——三集准入、证据隔离、候选 Bundle 进沙箱、评测执行、通用守卫、状态机与报告属于所有方法共用的底座，Policy 与插件绑定是可替换的策略层。后续扩展 Harness²、GEPA 或第三方方法时，主要新增 Recipe/Policy 与必要插件，不改底座。三种策略对照、WikiSkill 首期具体设计与扩展步骤见 [03 RSI 策略可插拔详细设计](../../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)；阶段 3 的可验收 Spec Kit 规格为 [009（R04 三集与证据隔离）](../../../specs/009-rsi-splits-evidence-isolation/spec.md)、[010（R05 候选评测接入）](../../../specs/010-rsi-candidate-evaluation/spec.md)、[011（R06 多轮 RSI 与独立测试）](../../../specs/011-rsi-multiround-independent-test/spec.md)（当前状态均为「待实现」，验收后按拆分记录更新）。

首期选用 TransferAttack Wiki 的固定 OKF 修订作为论文证据源。Benchmark 评测清单记录语料修订，WikiSkill Memory 从获准的训练证据提炼经验，保存在实验目录。[语料与实验目录](../../../../../../vendor/README.md#与-arsi-wikiskill-的关系)

#### 首期优化范围

| 对象 | 候选允许的改动 |
| --- | --- |
| 论文 Agent 的行为 Prompt | 修改独立的 Markdown 文件 `plugins/paper-instructions/prompts/paper-behavior.md`，例如要求在证据不足时明确说明缺失的实验条件。该文件由 DSH 加载到被测 Agent 的系统提示词。 |
| 论文 Skill | 在指定 Skill 目录改动 `SKILL.md`（例如要求先查原表，再核对实验条件，最后生成引用）；R05/R06 首期 Target 按 `targetScope` 精确到所选 `SKILL.md` 单文件 `modify` 白名单（不支持整目录增删或全目录通配），新增/删除 Skill 留作后续 Target 扩展。 |
| 工具、权限与加载配置 | 工具实现、插件入口、依赖、权限规则和加载配置由工程变更管理，RSI Target 拒绝修改。DSH 在候选运行中使用固定的工具版本与权限。 |

一场实验可选择 Prompt、Skill 或两者作为改动范围。行为 Prompt 和 Skill 可以改变已有工具的选择、调用顺序和结果检查方式。工具缺失或实现有缺陷时，团队走正常开发、评审和发布流程，再将新版本登记为评测基线。`AGENTS.md` 和平台权限规则由维护者管理，独立于候选行为 Prompt。

#### ARSI 如何改变被测 Agent

1. **定义可改动的 Agent。** Recipe 连接基线、Target、Policy、优化 Agent 和 Evaluator，并设定实验预算。最新 ARSI 的 `application.harness` 把 DSH 原生插件资源树基线保存为初始候选（旧版 `application.agentbundle` 已删除）。本项目 Target 允许修改行为 Prompt 与指定位置的 `SKILL.md`，并保护基础提示词、加载代码、插件清单和依赖锁。候选改动针对 DSH 加载的资源文件，模型版本由评测配置指定。[DSH WikiSkill Recipe](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/examples/harness/dsh-wikiskill/recipe.yaml#L1-L28) · [Target](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/examples/harness/dsh-wikiskill/target.yaml#L1-L21)
2. **生成并验证候选。** Proposer 把父版本、目标及授权的评测证据交给优化 Agent。最新版默认（`delivery: files`）直接编辑 `candidate/` 下的授权文件，再由 Application 检查路径和改动限制、校验激活状态与资源树摘要（`candidateResourceDigest`），登记候选、父版本和差异。无有效变化时可返回现有版本。Evaluator 使用候选实例执行指定用例，保存 Measurement，包含评测状态和可授权引用的证据。优化调用与被测 Agent 的执行有各自角色。[Proposer](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/proposer-agent/service.ts#L140-L203) · [候选提交](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/shared/file-application/files.ts#L162-L215) · [原生资源树校验](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/application-harness/service.ts) · [Evaluator](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/evaluator-agentbench/service.ts#L35-L128)
3. **让选择结果进入下一轮。** WikiSkill 先用固定验证集测基线。每轮在训练集运行当前版本，Proposer 据此提出改动，再用同一个验证集测候选。默认 Selector 比较通过率，只有严格提升才更新当前版本，持平时继续用原版本。按轮次上限或目标分数结束，可把最终版本送入独立测试集。**本项目不直接沿用该默认选择器**：它只比较通过率，无法保证「覆盖率不降」和「原通过题零退化」，必须实现自定义 Selector，改为同时校验三条件后才晋级，判定口径见 `DEC-05` 与下节第 2 条。Harness² 的 DSH 示例采用另一种策略，每项任务都从固定基线运行，分别探索通用执行改动和领域改动，组合后重新运行，并对组合产物做匿名比较。这两条策略的跨轮状态不同。[WikiSkill Policy](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/policy.yaml#L79-L187) · [指标选择](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/plugins/selector-metrics/service.ts#L12-L37) · [Harness² Policy](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/harness2/policy.yaml#L79-L213)

#### Memory 和 Reflection 如何改变后续提议

- **Memory 保留经验。** 最新 ARSI 的 `memory-agent` 在训练步骤后用授权的评分和执行证据通过 Lead/Analyzer/Organizer/Recommender 多角色更新版本化经验库。指定的优化组件在后续调用中读到当前 Memory，例如「引用结论前先核对实验设置和原表」。该快照属于优化实验，和论文语料库分别管理。[WikiSkill Memory 配置](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/memory.yaml) · [Memory 运行时](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/runtime/evolution/memory.ts#L143-L223)
- **Reflection 改进优化器。** WikiSkill 默认在轮末用训练阶段的证据分析提议过程，修订 Proposer 自己的提示词或其他许可资源。运行时校验并激活修订，后续提议可用更新后的资源。被测 DSH Bundle 仍经候选提交和验证集选择获得新版本。WikiSkill 通过步骤过滤控制 Memory 和 Reflection 的证据，验证集和独立测试不进入这两个模块。[WikiSkill Reflection 配置](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/reflection.yaml) · [Reflection 运行时](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/runtime/evolution/reflection.ts#L438-L495) · [样例证据边界](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/examples/harness/dsh-wikiskill/README.md#L3-L11)

#### 首期接入方式

1. **把点踩变成训练任务。** 维护者从错误引用等反馈中提炼可复跑的问题、论文证据、预期和评分条件，经审核后进入训练集。每次实验冻结相互独立的训练集、验证集、独立测试集，以逻辑用例 ID 校验三组用例互斥；同时冻结目标模型部署、生成参数、运行配置、评分器和评审模型。**三个集合各自固定语料修订**：可比性只要求同一集合内基线与候选使用同一修订（验证集内部、独立测试集内部各自成立），跨集合修订可不同但必须在运行清单和报告中显式记录，且不得据此跨集比较通过率。优化 Agent、Memory 和 Reflection 只读取授权的训练证据。按用例归属和证据权限分别校验，验证与独立测试的样本、原始输出和评分细节保留在评测侧。
2. **运行 WikiSkill 式循环。** 从实验指定的已登记基线发布快照初始化离线父版本。实验通过 Target 校验获准的行为 Prompt 和 Skill 路径。项目为 WikiSkill 的 Proposer 提供自己的提议指令，根据训练证据选择改行为 Prompt 或 Skill。上游默认指令只提议 Skill 改动，因此首期同时配置 Target 和提议指令，并验证纯 Prompt 候选可以生成且在 DSH 实际生效。每轮运行训练、生成候选、检查差异、执行同条件验证并记录选择理由。候选须**同时满足四项**才成为下一轮父版本：可比（评测集版本、语料、评分、目标模型部署与生成参数、运行配置和评审条件一致）、覆盖率不降、原通过题零退化、通过率严格提高；四项判定逐条写入 `selectorReason`，任一不满足即保留父版本并记录原因。持平、退化、结果不可比较或无有效改动时保留父版本。耗尽轮次、评测次数或时间预算后返回当前最优的有效版本。每轮保存父版本、候选、差异、证据、目标模型部署、实际解析模型、评审模型、优化器资源版本、验证结果及 Memory 版本。Reflection 可以单独启用，修订限于优化器资源，记录其版本及使用它的后续调用。[上游默认提议指令](https://github.com/ARSI-LAB/ARSI/blob/791be8e7fb9c537e9bf19796a1db289028b24141/src/policies/wikiskill/proposer.md)
3. **对照并交付候选。** 为最终验证预留评测预算，在冻结的独立测试集上运行初始基线和最终候选，展示问答、引用和产物等逐例结果。独立测试中断时，报告标明验证未完成。维护者确认后，通过平台发布新签名清单或指回上一版本。客户端刷新后检查兼容性并按实际加载版本执行新会话。历史会话和评测记录保留原版本。
4. **验证集成契约。** 优先验证 ARSI 自定义 Evaluator 能否调用本项目 Benchmark 执行器，并将候选版本、用例、状态和逐例证据映射到 Measurement。也验证离线候选与客户端使用同一版 AgentBundle、论文工具行为和语料契约。记录 OS、模型与运行 profile 的差异。若评测接入契约无法满足这些条件，则沿用论文 Benchmark 的 Evaluator，通过独立的实验执行器实现上述 WikiSkill 循环。单体 Benchmark 平台负责发起实验和保存结果，实验执行器管理候选与轮次。

## Risks / Trade-offs

- **DSH 接口可能发生变化** → 固定运行时及插件版本，将依赖集中在适配层，更新时复验接入和典型任务。
- **论文或附件内容影响执行行为** → 在模型之外执行权限、工具和运行环境约束，并从真实提交入口验证隔离。
- **语料更新、模型漂移和评分差异会影响对照** → 用不可变 `modelDeploymentId` 固定能固定的版本与参数，记录实际解析模型、评审资源和运行配置；模型别名无法固定时标记 `UNPINNED`，报告缺失依赖和无法确认的比较条件。
- **反馈样本具有选择偏差** → 成对展示目标失败样本和独立回归集结果，避免单靠点踩数或目标样本结果决定采用。
- **离线实验对线上造成资源争用** → 在 Agent 停用、响应超时及实验运行时，验证平台关键路径可用并核对调用隔离。
- **终端丢失或损坏** → 提供本机一致备份和恢复入口。云端不保存可替代工作区的内容；备份恢复后重新校验版本、路径和 DSH home。
- **第三方论文资料的使用条款因来源而异** → 保留来源与可见范围，按授权决定可存储、展示或送入模型处理的内容。

## Migration Plan

### 部署和回退

1. 云端通过 Docker Compose 部署 Spring Boot 单体 Benchmark 平台、MySQL、Redis、S3 兼容存储和后台执行器。评测容器由执行器按需启动，客户端只访问平台的 HTTPS。阶段 4 验证平台镜像和部署配置，核对业务 API 由同一个 Spring Boot 应用提供，并在平台内登记 Agent 能力和发布版本。
2. Windows 优先由通过 `R20` 的官方 DSH Desktop 承载项目插件，启用备选时使用通过相同验收的项目 Electron 壳。Linux 使用匹配锁定版本的 DSH Web 装载同一插件。安装时自检兼容性，启动时校验已签名 Agent 制品及摘要。更新在两端分别走前向和回退验证，已有历史所需的版本保留至达到保留期限。
3. 云端应用 `db/schema/` 编号 SQL 并验证已有数据。客户端 SQLite 迁移前备份，迁移或反馈提交失败给出明确状态。恢复后核对本机工作空间与 DSH home、云端发布及语料对象摘要。
4. 关联请求 ID、任务 ID、设备和实际 Agent 版本。记录本地启动时延、队列和失败原因、反馈提交、评测覆盖与 RSI 预算。日志只保留诊断所需元数据。

### 关键方案的验证

| 项目 | 实施验收 |
| --- | --- |
| 载体与发布 | 用同一插件在干净 Windows 安装版和 Linux 本机 DSH Web 打开 React 主面板，测试 DSH 原生组件及主题、ECharts、文件选择、认证、卸载重载、资源加载和重启。将结论及版本写入实现规格。 |
| 本机任务闭环 | 两端均从用户入口完成带引用问答、文件导入和草稿产出。检查文件系统和进程位置、超时停止、幂等、SQLite 和 DSH 历史恢复。 |
| 数据隔离与反馈边界 | 两个账户和两台设备覆盖同名文件、切换账户、引用他人 ID 及未授权路径。模拟断线、丢失响应、重复提交与证据撤销。核对云端没有工作区、会话、任务或产物，只存在获准字段和对象。 |
| 容器化与隔离 | 验证固定语料只读挂载、外网隔离、资源限额及并发工作卷隔离。联调冻结的模型配置和受控调用通道。在执行器未就绪、沙箱故障和 Agent 停用时验证单体平台继续提供登录、用例管理与历史查询。 |
| 持久化与容量 | 在真实 MySQL 和 S3 兼容服务验证 SQL、对象确认及清理。用 100 个账号和 20 个活跃客户端测云端读写，单机测本机排队与重启恢复。 |
| Benchmark 与 RSI | 冻结语料与执行环境，按两种入口对比两个发布版本，核对可比性、图表和报告。完成 ARSI 对接验证、候选迭代、独立测试及客户端采用和回退。 |
| 模型网关与归因（阶段 6） | 经默认网关完成流式与非流式问答后审计应用日志、访问日志与数据库，确认无提问或回答正文，响应头回传归因且 SSE 流尾事件块回传用量；模拟流式中途断连确认仍按已转发分片扣减配额；打满个人配额核对 `429` 与重置时间；停用 Agent 后确认网关立即拒绝。再切 `LOCAL_ENDPOINT` 与白名单 `BYOK`，核对每次回答与反馈写入的 `modelMode`／`modelProvider`／`modelId` 与实际端点一致，篡改归因时本机拒绝提交。阶段 1–5 只验证本机端点或测试桩下的归因字段，不验证网关、配额与三模式切换。 |
| 签名与执行许可 | 用主、备两把 P-384 私钥各签一次发布清单，确认平台与客户端按对应密钥验签通过。篡改摘要、使用未知或不匹配的 `signingKeyId`、换用其他曲线或签名哈希时应阻断加载。验证首次签发和 5 分钟心跳续期均使用 ES384 许可，篡改后的许可被拒。停用后新任务被拒且排队任务置 `CANCELLED`。断网时在 24 小时许可有效期内仍可执行，回拨时钟 10 分钟触发 `RELEASE_LEASE_EXPIRED`。 |

## Open Questions

- 快照与对象保留期限、模型版本可固定程度、进程资源配额及 RSI 采用阈值待首批联调和基线数据校准。
- 首个标准模型通道使用哪个供应方、模型部署和生成参数，以及供应商能提供的修订信息，待第一批基线运行时确认。
- Windows 安装载体和两端支持的 DSH 版本由插件联调结果确定。
