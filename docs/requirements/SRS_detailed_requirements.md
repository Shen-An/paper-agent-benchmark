# Paper Agent Benchmark 详细需求规格说明书（SRS v2.6）

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | v2.6（与 OpenSpec 的 Spring Boot 单体平台、Docker 沙箱、阶段化子需求、三段式论文工作台及本机执行优先边界对齐；首期数据库采用 12 张表精简设计，模型网关仍按方案 C 在阶段 6 插件化交付） |
| **需求细化基线** | `main@167055983690`（含 81 项论文研究 Skill 按需加载） |
| **上位规格依据** | [proposal.md](../../openspec/changes/paper-agent-benchmark-platform/proposal.md)、[architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)、[database-design.md](../design/database-design.md)、[tasks.md](../../openspec/changes/paper-agent-benchmark-platform/tasks.md)、[论文 Agent Skills](../../services/agents/paper-agent/README.md) 及 5 份能力 `spec.md` |
| **配套阅读版** | [产品需求文档（人类友好阅读版）](PRD_human_readable.md) |
| **适用读者** | 后端/前端/客户端研发工程师、测试/QA 工程师、算法/RSI 工程师、后续 Spec Kit 小需求拆分与评审 |

---

## 1. 引言与范围界定

### 1.1 系统建设目标
Paper Agent Benchmark 是一个面向科研论文场景的**「本机执行助手 + 云端量化评测（Benchmark）+ 受控递归自我改进（RSI）」**一体化平台：
1. **本机运行、隐私可控**：科研用户在 Windows 桌面端或 Linux 本机 DSH Web 中运行论文 Agent，完成带引用问答、阅读卡、文献对照、章节草稿及按需加载的论文研究工作流；Agent 控制循环、文件读写、语料检索与会话持久化全部在用户本机执行，私有资料默认不上传业务云端。模型算力采用**混合模式（方案 C）**，但**排在阶段 6 最后以插件形式插入**：阶段 1–5 只用本机 `127.0.0.1` 开源模型或测试桩跑通验收，先冻结统一模型端口与归因字段；阶段 6 再接入平台无状态透传网关（零落盘正文、与考场同模型）与三模式切换。
2. **评测可复现、结论可比较**：维护者在 DSH 内的 Benchmark 维护台管理审核用例与冻结评测集，在云端隔离环境运行评测、规则判分+人工复核争议用例、管理基线并开展严格可比的版本对照。
3. **反馈驱动、安全进化**：将授权点踩反馈经脱敏转为训练用例，在训练集/验证集/独立测试集严格隔离下，通过 ARSI WikiSkill 仅优化论文 Agent 的**行为 Prompt 与指定 Skill**，经独立测试验证后由管理员人工采用或回退。

### 1.2 首期范围界定（In-Scope vs Out-of-Scope）

| 类别 | 首期纳入范围（In-Scope） | 首期明确不做（Out-of-Scope） |
| --- | --- | --- |
| **被测 Agent** | 1 个论文 Agent，以 DSH AgentBundle 和评测运行镜像登记发布，内置 81 项按需加载 Skill。契约与表结构按 `agentKey` 预留扩展 | 交付第二个正式业务 Agent |
| **云端平台与评测** | Spring Boot 单体 Benchmark 平台管理账号、发布、语料、评测和 RSI，执行器按冻结清单启动受限 Docker 沙箱 | Spring Cloud 微服务拆分与 Nacos 服务发现 |
| **知识库语料** | 首发 TransferAttack Wiki（`okf-git` 适配器，OKF 0.2）；支持登记第 2 份测试语料验证多库绑定与切换 | 非 OKF 格式导入适配器、向量/全文搜索引擎（按首期基线命中率后续评估） |
| **用户端与载体** | Windows x64 优先采用同版官方 DSH Desktop，Linux 使用本机 `dsh web`，两端共用一套 DSH Cordis React 插件 | macOS/移动端客户端、跨设备完整对话上下文续跑迁移 |
| **模型接入（方案 C，阶段 6 最后以插件插入）** | 阶段 1–5 只用本机 `127.0.0.1` 模型或测试桩，先冻结统一模型端口与归因字段；阶段 6 插入平台无状态透传网关（按人配额、固定标准模型、停用秒级熔断）与三模式切换 | 平台多供应商商业计费系统、非白名单第三方廉价中转站直连 |
| **本机任务与工具** | 受控文件导入（`.pdf`/`.md`/`.txt`/`.tex`/`.bib`，单文件 ≤ 20 MB、工作空间 ≤ 500 MB）、4 类论文核心任务及按需 Skill 流程、类型化受控工具（扩展研究工具如远程实验/LaTeX/Overleaf 须分别经授权配置与联调） | 通用 Shell 执行、任意外部联网、运行时动态装卸未知插件 |
| **账号与规模** | 预置约 100 名用户（`USER` / `ADMIN`）、20 活跃客户端负载验收 | 公开自助注册、复杂多租户组织树、企业 SSO |
| **评测与判分** | 可核查规则判分 + 人工复核 + 三类 ECharts 图表 + 双管理入口 | LLM-as-a-Judge 参与正式判分（首期仅离线拿人工标注集验证一致性） |
| **RSI 自动优化** | 行为 Prompt（`paper-behavior.md`）与指定 `SKILL.md` 的 WikiSkill 多轮进化、Memory、可选 Reflection、默认验证集 0 退化门槛 | 自动修改工具实现代码、插件入口、权限规则、依赖锁，或全自动无人值守上线 |

### 1.3 核心术语表

| 术语 | 定义 |
| --- | --- |
| **DSH（DeepSeek Harness）** | 本项目锁定的开源 Agent 运行框架（`vendor/dsh/`，`0.2.2-rc.5`），提供 Cordis 插件宿主、原生 Skill 按需加载、会话持久化与 SDK。 |
| **本机执行 vs 模型推理** | **本机执行**指 DSH 运行器、本地文件读写、语料快照检索和会话存储在用户电脑完成；**模型推理**指 LLM Token 生成，可由平台默认无状态网关、白名单外部 API 或本机 `127.0.0.1` 开源模型提供。 |
| **AgentBundle** | 以制品摘要和 ES384 签名发布清单校验的 Agent 交付包，封装清单、插件、指令与 81 项按需加载 Skills（4 项项目核心 Skill + 77 项 ARIS 适配 Skill）。 |
| **OKF 修订（Corpus Revision）** | 知识库在特定 Git SHA 下生成的冻结只读快照与索引，确保引用与评测可永久回溯。 |
| **执行许可（Release Lease）** | 平台签发给已绑定设备的有时限本机运行授权（离线默认 TTL 24h），用于控制 Agent 启停、版本合规与离线有效期。 |
| **本机反馈上传状态** | 用户明确提交反馈时，由 `local_feedback` 保存评价草稿与共享范围，由 `local_feedback_upload` 保存证据的最小上传状态；它不是通用同步队列。 |
| **ARSI / WikiSkill** | 外部递归自我改进框架及其迭代策略，包含 Proposer、Application、Target、Evaluator、Selector、Memory 与 Reflection。 |
| **可判定用例** | 逐例判定为 `PASSED` 或 `FAILED` 的用例集合，构成通过率分母与覆盖率分子。 |

---

## 2. 角色权限模型与核心领域数据模型

### 2.1 角色与访问控制矩阵（RBAC + 资源级隔离）

| 身份 / 凭证类型 | 本人本机工作空间 | 他人本机私有工作空间 | 模型透传模块（`/api/v1/model-gateway/**`） | `/api/v1/admin/**` | 发布登记与清单 | 云端评测执行 | `RSI_TRAIN` 证据 | `RSI_VAL` / `RSI_TEST` 原始证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **普通用户（`USER`）** | 读写（仅本机） | 禁止（`404`） | 允许（按本人配额与启停校验） | 禁止（`403`） | 读取设备获准的签名清单 | 禁止 | 禁止 | 禁止 |
| **管理员（`ADMIN`）** | 读写（仅本人） | 禁止（`404`，仅看授权反馈） | 允许（按本人配额） | 完整读写 | 通过维护台登记和管理版本 | 通过维护台提交、查询和取消 | 授权可读 | 授权可读（报告复核） |
| **平台服务身份（Platform）** | 禁止（不持有工作空间投影） | 禁止 | 内部网关层 | 内部实现层 | 校验登记并按设备分发清单 | 冻结清单、授权和记录结果 | 允许 | 允许 |
| **评测执行器身份（Worker）** | 禁止 | 禁止 | 独立评测模型配额 | 禁止 | 读取所领清单中的制品 | 领取授权清单、调度沙箱并回写 | 授权运行内写入 | 授权运行内写入 |
| **RSI 优化器凭证（Proposer/Memory/Reflection）** | 禁止 | 禁止 | 独立优化模型配额 | 禁止 | 禁止 | 禁止 | **仅所属实验只读** | **强制禁止（`403`）** |
| **RSI 选择器（Selector）** | 禁止 | 禁止 | 禁止 | 禁止 | 禁止 | 禁止 | 仅聚合指标 | 仅聚合指标与可比判定 |

### 2.2 核心领域数据模型与数据归属

#### A. 用户设备端数据（默认留本地，严禁未经授权上传）

> **阶段口径**：阶段 1 的论文工作台直接使用 DSH 工作区和宿主会话，不新增本机 SQLite 表；下表是后续本机持久化接入的逻辑设计，不纳入首期 12 张云端表。

| 存储载体 | 核心实体 / 表 | 关键字段与约束 | 隔离与持久化规则 |
| --- | --- | --- | --- |
| **本机 SQLite**（单写 + WAL） | `local_workspace_meta` | `localWorkspaceId`、`platformUserId`、`deviceId`、`schemaVersion`、`importedTotalBytes`、`modelMode` | 按 `(platformUserId, deviceId)` 物理隔离独立数据库；`localWorkspaceId` 完全由客户端生成，不与云端映射；升级迁移前自动一致备份 |
| **本机 SQLite** | `local_conversation` | `conversationId`、`localWorkspaceId`、`agentKey`、`agentReleaseId`、`corpusRevisionId`、`dshSessionId`、`dshHomeRef`、`dshWorkdirRef` | 创建时冻结发布与语料修订；恢复依赖原本机 DSH 会话目录和会话 ID |
| **本机 SQLite** | `local_message_meta` | `messageId`、`conversationId`、`agentReleaseId`、`corpusRevisionId`、`modelMode`、`modelProvider`、`modelId`、`citationsSha256` | 每条回答记录实际执行版本与实际模型来源，支撑反馈归因；正文仍由 DSH 会话事件保存 |
| **本机 SQLite** | `local_file` | `fileId`、`localWorkspaceId`、`sourceType`、`displayName`、`mimeType`、`sizeBytes`、`sha256`、`storageRelPath`(仅内部用) | 仅暴露 `fileId`，响应严禁泄露物理路径或相对存储路径；总大小受 500 MB 上限约束 |
| **本机 SQLite** | `local_job` & `local_job_event` | `jobId`、`localWorkspaceId`、`operation`、`taskType`、`idempotencyKey`、`requestDigest`、`epoch`、`status`、`eventSeq`、`errorCode` | 唯一约束 `(localWorkspaceId, operation, idempotencyKey)`；单写防重复启动；终态不可覆盖 |
| **本机 SQLite** | `local_feedback` & `local_feedback_upload` | `localWorkspaceId`、`messageId`、`rating`、`consentScope`、`cloudFeedbackId`、`status`、`uploadExpiresAt` | 仅承载用户显式提交的反馈草稿和证据上传，不承载工作空间同步；归因取自 `local_message_meta` |
| **DSH 原生 JSONL** | `$DSH_HOME/sessions/` | 原生对话事件流 | 按应用账户物理隔离目录，首期保留原生 JSONL |
| **本机快照缓存** | 语料只读快照目录 | `corpusId`、`revisionId`、`sha256`、`refCount`、`lastUsedAt` | 支持按未引用清理；清理被历史会话引用的快照前二次确认 |
| **系统凭据存储** | 凭据与可选 BYOK | `accountId`、`installId`、`deviceId`、Session Cookie、CSRF、Lease 快照、可选用户自备 API Key | Windows Credential Manager / Linux Keyring（或 `0600` 独占文件）；BYOK Key 永不上传云端 |

#### B. 云端核心数据（MySQL 8.4 + Redis + S3 兼容对象存储）

> **首期实现口径**：云端数据库以 [数据库设计](../design/database-design.md) 的 12 张表为准。所有普通表均包含 `created_at`、`updated_at`、`deleted_at`；跨表引用只使用应用层逻辑外键，不创建数据库级 `FOREIGN KEY`；仅后续纯追加流水表可按流水表例外。旧稿的 47 张表清单取消。

| 核心实体 / 表 | 关键字段与业务约束 | 不可变性 / 保留规则 |
| --- | --- | --- |
| `users` | `id`、`displayName`、`role`（`USER`/`ADMIN`） | 业务身份；认证会话和设备凭据由认证层管理；支持软删除 |
| `agents`、`agent_releases` | `agentKey`、`enabled`、`activeReleaseId`、`releaseId`、`version`、签名清单、摘要、能力、发布人 | 发布内容不可变；验签后登记，启停/切换/回退更新 Agent 当前发布；RSI 采用前候选不写入正式发布 |
| `model_deployments` | `modelDeploymentId`、供应方、模型标识、`modelMode`、修订/指纹状态、生成参数、端点策略、启用状态 | 快照不可变，修改创建新行；阶段 6 云端模型网关启用时再补配额/用量表 |
| `benchmark_cases` | `benchmarkCaseId`、`caseKey`、`version`、`caseType`（`QA`/`CITATION_CHECK`/`TASK`）、`status`、`corpusRev`、来源定位、预期、评分标准、审核人/理由 | 以 `caseKey + version` 唯一；`APPROVED` 后内容不可变，修改新增版本 |
| `benchmark_suites` | `benchmarkSuiteId`、`suiteKey`、`versionNo`、`purpose`、`corpusRev`、`caseIds` JSON、`compatibleAgents` JSON | 发布后冻结；成员须全 `APPROVED` 且与评测集同语料修订 |
| `benchmark_runs` | `runId`、`agentReleaseId` 或 `candidateVersion`、`modelDeploymentId`、`suiteId`、`corpusRev`、`runPurpose`、`rsiExperimentId`、`rsiRoundNo`、`frozenManifestJson`、`runtimeProfileDigest`、`evaluatorVersion`、`status` | 运行清单冻结；总数/通过率等派生指标不重复存储；复跑生成新运行并记录来源 |
| `benchmark_results` | `resultId`、`runId`、`benchmarkCaseId`、`verdict`、`autoVerdict`、`score`、`durationMs`、`reason`、`evidenceJson`、复核人/时间/理由 | `(runId, benchmarkCaseId)` 唯一；人工复核保存最近复核信息，API 只允许复核 `PENDING_REVIEW` |
| `benchmark_baselines` | `(agentKey, suiteId, modelDeploymentId, runtimeProfileDigest, evaluatorVersion)`、`runId`、`setBy`、`setAt` | 每个可比作用域一条当前基线，不建基线历史表 |
| `feedback` | `userId`、Agent/发布/语料、模型归因三元组、`rating`、`status`、`consentScope`、来源设备/回答/幂等键、`revokedAt` | 按账户+设备+回答去重、按 `clientOpId` 幂等；撤销后隐藏证据正文但保留记录 |
| `rsi_experiments`、`rsi_rounds` | `experimentId`、`baseReleaseId`、`selectedRoundNo`、目标模型、三套评测集、运行配置/评分器、预算、执行状态、采用状态、采用/回退记录、轮次候选/差异/选择理由 | 执行状态与采用状态分开；轮次数、最终候选版本和验证/测试差值由 `rsi_rounds` 与关联运行派生，不重复存储；采用/回退更新 `agent_releases` 和 `agents.activeReleaseId`；轮次通过 `benchmark_runs` 关联 |

首期不建 `workspace*`、`benchmark_suite_cases`、`benchmark_run_attempts/events`、`corpus_*`、`evaluator_version`、`operation_audit`、`agent_candidate`、`auth_session`/`client_device`、`model_quota_usage` 等表；需要时按数据库设计的演进规则增加。阶段 6 模型网关启用时再补配额/用量表。


---

## 3. 端到端核心业务流程

### 3.1 流程 A：客户端登录、设备绑定、许可获取与模型/快照就绪

```mermaid
sequenceDiagram
    participant UI as "DSH React 插件 UI"
    participant Host as "本机 DSH Host 插件"
    participant Cloud as "云端 Benchmark 平台"
    participant S3 as "对象存储 (S3)"

    UI->>Host: "提交账号密码登录"
    Host->>Cloud: "GET /api/v1/auth/csrf"
    Cloud-->>Host: "返回登录 CSRF 令牌"
    Host->>Cloud: "POST /api/v1/auth/login (带 CSRF)"
    Cloud-->>Host: "204 + Set-Cookie (Session)"
    Host->>Cloud: "GET /api/v1/me"
    Cloud-->>Host: "用户角色 (USER/ADMIN) 与平台状态；不返回云端工作区 ID"
    Host->>Cloud: "POST /api/v1/devices (installId, clientVersion)"
    Cloud-->>Host: "deviceId + 设备授权 + 默认模型网关配置"
    Host->>Host: "按账户隔离保存凭据；按角色决定是否挂载 Benchmark 插槽"
    Host->>Cloud: "GET /api/v1/agents/{agentKey}/release-manifest"
    Cloud-->>Host: "ES384 签名清单 + 摘要 + ES384 签名的 24h 执行许可 (Lease)"
    Host->>Host: "按 signingKeyId 验签、核对摘要与运行器兼容性"
    Host->>Cloud: "GET /api/v1/corpora/{id}/revisions/{rev}/snapshot"
    Cloud-->>Host: "短期下载授权 + 预期 sha256"
    Host->>S3: "下载冻结语料快照"
    Host->>Host: "校验 sha256 并建立本机只读检索缓存"
    Host-->>UI: "就绪（默认模型网关可用；用户可在高级设置切换本机模型或白名单 BYOK）"
```

### 3.2 流程 B：本机论文任务执行、混合模型调用、崩溃恢复与显式反馈

```mermaid
flowchart TD
    A["用户在本机提交问答或 4 类论文任务"] --> B{"准入校验：许可/快照/队列/材料披露"}
    B -- "停用/许可过期/时钟回拨 > 5m" --> B1["拒绝：403 AGENT_DISABLED / RELEASE_LEASE_EXPIRED"]
    B -- "快照缺失或损坏" --> B2["阻断并提示重新下载指定修订"]
    B -- "等待队列已满" --> B3["拒绝：429 QUEUE_FULL"]
    B -- "通过" --> C{"SQLite 单事务幂等校验"}
    C -- "同键同内容" --> C1["复用返回原 jobId 与当前状态"]
    C -- "同键异内容" --> C2["返回 409 IDEMPOTENCY_CONFLICT"]
    C -- "新任务" --> D["写入 local_job (QUEUED) 与首个事件"]
    D --> E["控制器分配递增 epoch，启动防注入隔离 DSH 子进程 (RUNNING)"]
    E --> M{"模型端点路由 (方案 C)"}
    M -- "默认：平台无状态透传网关" --> M1["校验会话、停用状态与配额 -> 透传标准模型（不落盘正文）"]
    M -- "高级：本机 127.0.0.1 模型" --> M2["直连本机 Ollama/vLLM（数据不出本机，打非标标记）"]
    M -- "高级：白名单 BYOK" --> M3["读本地凭据库 Key 直连官方端点（打非标标记）"]
    M1 --> F{"执行结果"}
    M2 --> F
    M3 --> F
    F -- "配额耗尽" --> F0["返回 429 MODEL_QUOTA_EXCEEDED，引导等待或切换高级端点"]
    F -- "正常完成" --> G["校验产物路径/格式/摘要 -> 单事务登记产物、模型来源与 SUCCEEDED"]
    F -- "取消/超时/失败" --> H["终止子进程确认退出 -> 清理临时输出目录 -> CANCELLED/TIMED_OUT/FAILED"]
    F -- "宿主崩溃重启" --> I["恢复 DSH 会话；未完成任务统一标 INTERRUPTED（绝不自动重放）"]
    G --> J{"用户是否提交反馈并逐项确认共享范围？"}
    J -- "否（默认）" --> K["原始私有资料与完整对话留在本机"]
    J -- "是" --> L["预览共享内容并确认 -> 写入 local_feedback / local_feedback_upload -> PUT /api/v1/feedback/{messageId} -> 随时撤销"]
```

### 3.3 流程 C：Benchmark 用例审核、离线运行与回归对照

```mermaid
flowchart LR
    U1["新建/编辑用例草稿 (DRAFT)"] --> U2["提交审核 (IN_REVIEW)"]
    U2 -- "退回（必填理由）" --> U3["CHANGES_REQUESTED"]
    U3 --> U1
    U2 -- "通过" --> U4["APPROVED（永久锁定不可改）"]
    U4 --> S1["选择同修订已审核用例 -> 发布冻结评测集 (benchmarkSuiteId)"]
    S1 --> R1["维护台提交运行（校验兼容 + 幂等）-> 冻结运行清单 (QUEUED)"]
    R1 --> R2["benchmark-worker 按冻结清单和执行代次启动 Docker 沙箱"]
    R2 --> R3["沙箱中的 DSH 执行 -> 执行器按 QA/TASK 规则判分并回写逐例结果（5 态）"]
    R3 --> R4{"存在 PENDING_REVIEW？"}
    R4 -- "是" --> R5["REVIEW_REQUIRED -> 管理员查验证据人工复核（复核后锁定）"]
    R5 --> R6["全部复核完成 -> 自动转 COMPLETED"]
    R4 -- "否" --> R6
    R6 --> C1["设为基线 (agentKey, benchmarkSuiteId) 或按 benchmarkCaseId 与其他运行回归对照"]
    C1 --> C2{"五项可比性守卫全通过？"}
    C2 -- "是" --> C3["输出逐例差异 + 汇总通过率升降 + ECharts 图表"]
    C2 -- "否" --> C4["列出条件/覆盖差异，拒绝输出汇总涨跌结论"]
```

### 3.4 流程 D：点踩反馈到 ARSI WikiSkill 进化与上线回退闭环

```mermaid
flowchart TD
    F1["用户本机点踩（自动附模型模式/型号与版本）并确认共享范围"] --> F2["本机保存反馈草稿；联网后按设备与 messageId 幂等提交"]
    F2 --> F3["管理员核查模型归因与授权证据 -> 审核脱敏转待审核训练用例"]
    F3 --> F4["审核通过并发布冻结 RSI_TRAIN / RSI_VAL / RSI_TEST 三集"]
    F4 --> E1["发起 RSI 实验（校验逻辑用例互斥 + 用途匹配 + 硬预留 2x 测试预算 + 并发队列）"]
    E1 --> E2["初始化基线 H0 并测验证集得分 S_val(H0)"]
    E2 --> L1["第 t 轮：在 RSI_TRAIN 运行 H_t 收集训练证据（仅此阶段证据对优化器可读）"]
    L1 --> L2["更新版本化 Memory（及可选 Reflection 修订优化器）"]
    L2 --> L3["Proposer 在 Target 护栏内生成候选 H_hat（仅改行为 Prompt 或指定 Skill）"]
    L3 --> L4["Application 校验白名单/黑名单/规模上限并登记实验专属候选"]
    L4 --> L5["经 M5 云端评测链在 RSI_VAL 同条件评测 H_hat"]
    L5 --> L6{"满足 Gt=1（可比 + 覆盖不降 + 0 退化）且 S_val(H_hat) > S_val(H_t)？"}
    L6 -- "是" --> L7["H_{t+1} = H_hat（记录胜出理由）"]
    L6 -- "否" --> L8["H_{t+1} = H_t（保留父版本并记录理由）"]
    L7 --> L9{"达最大轮次 / 目标分 / 触及预留测试预算 / 取消？"}
    L8 --> L9
    L9 -- "否" --> L1
    L9 -- "是" --> T1["进入 INDEPENDENT_TESTING：用硬预留预算在 RSI_TEST 盲测 H0 与 H_T"]
    T1 --> T2["管理员审阅目标失败样本与独立测试回归报告"]
    T2 -- "决定采用" --> T3["触发 M2 打包、ES384 签名、登记 `agent_releases`、切换 `agents.active_release_id`"]
    T2 -- "发现退化/放弃" --> T4["维持当前线上版本"]
    T3 --> T5["支持随时一键回退至上一兼容发布（新会话生效，老会话保留原版本）"]
```

---

## 4. 详细功能需求规格（M1–M6）

---

### 模块 M1：客户端载体、认证授权与角色入口

#### `FR-M1-01` 双端客户端载体、实机准入条件与插件安全装载
* **DEC-01** 优先使用与项目锁定版本匹配的官方 DSH Desktop Windows x64 安装包。阶段 1 先执行 `Task 1.0` 的第 1、2 项冒烟，有阻塞时用同版官方源码定位。`R20`（阶段 4，`Task 1.6`）逐项验证以下条件，全部通过后选定载体。官方扩展及打包路径仍有不可绕过的阻塞时，项目用自带 Electron 壳启动同版 DSH Web Host，并执行同样的验证。[官方桌面载体与制品](../../openspec/changes/paper-agent-benchmark-platform/design.md#dsh-插件与桌面载体调研)
  1. 最小 Cordis 插件成功注册 `sidebar.panellist` 与 `main` 插槽；
  2. 宿主 React、共享 UI 组件与 `--dsw-*` 明暗主题/字体联动正常；
  3. ECharts 图表正常渲染、缩放与销毁；
  4. 本机文件选择桥接与受控 DSH profile 启动执行正常；
  5. 卸载、重载及宿主重启后历史恢复正常。
* **Linux 入口**：本机 `dsh web --host 127.0.0.1 --port <port>`（默认 `3080`）。
* **安全装载**：Host 仅装载经项目审核并通过内容摘要校验的插件包；启动时自检宿主 DSH 版本与插件声明兼容范围，不兼容时阻断加载并展示升级指引。

#### `FR-M1-02` 宿主主题、字体与生命周期联动
* 全面引用宿主 `--dsw-*` 语义变量和字体变量；切换主题或字体时，论文工作空间、Benchmark 面板、弹窗及所有 ECharts 实例实时重绘，**不丢失当前页签、筛选条件和已加载数据**。
* 论文工作空间采用三段式工作台：上方左侧为 LaTeX 源码区，上方右侧为渲染结果区，下方为聊天框与工作区选择器。工作区选项读取宿主已注册的工作区，切换后两栏内容随所选工作区变化，主题切换不丢失当前工作区选择。阶段 1 的渲染结果是标注「未编译」的静态排版占位；LaTeX 编辑、真实编译与写回文件需要本机 TeX 发行版或额外的 WASM 引擎，属于新增依赖与安全验收范围，在后续阶段单独交付。
* 支持窄窗口表格横向滚动、弹窗焦点捕获（focus trap），插件卸载或切页时释放全部事件订阅和图表实例。

#### `FR-M1-03` 认证登录、CSRF 防护、设备绑定与账户切换清理
* **接口**：`GET /api/v1/auth/csrf`、`POST /api/v1/auth/login`、`GET /api/v1/me`、`POST /api/v1/devices`、`POST /api/v1/auth/logout`。
* 首期预置约 100 名用户账号与角色，不开放公开自助注册；登录前后分别获取 CSRF 令牌，所有云端写请求必须校验 CSRF（缺失/无效返 `403 CSRF_INVALID`）。
* 凭据按 `(accountId, installId)` 分槽存入系统凭据库（Windows Credential Manager / Linux Keyring 或 `0600` 用户独占文件）。
* **登出/切换账户强制清理流程**：若存在 `RUNNING`/`CANCELLING` 的本机 DSH 子进程，弹窗提示并终止确认退出；取消全部本机进度订阅、关闭当前账户 SQLite 连接句柄、撤下管理员面板插槽、清空内存态会话与可选 BYOK 缓存，严禁跨账户复用任何句柄或凭据。

#### `FR-M1-04` 角色分权与资源越权防护
* `USER` 仅见本人工作空间，直连 `/api/v1/admin/**` 返回 `403 FORBIDDEN`；`ADMIN` 见本人工作空间 + Benchmark 维护台，跨账户访问任何他人私有资源统一返回 `404 NOT_FOUND`。
* 平台在每个云端请求独立校验角色与资源归属，不信任前端或本机缓存。

#### `FR-M1-05` 回环通道安全与断云只读降级
* 本机 Host 仅监听 `127.0.0.1`，严格校验 `Host`/`Origin` 白名单、本机认证令牌与资源归属。
* 云端断连或 `401 UNAUTHENTICATED` 时提示连接/登录状态；已验证当前账户断云时仍可只读查看本机历史。

#### M1 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M1-01` | FR-M1-01/02 | 项目锁版本的官方 DSH Desktop Windows x64 安装包与同版 Linux `dsh web` | 验证 5 项载体准入条件并切换明暗主题和字体，执行卸载与重载 | 两端 5 项全通过、筛选不丢失、卸载后零残留订阅 |
| `AC-M1-02` | FR-M1-01 | 宿主 DSH 版本不兼容或插件摘要被篡改 | 启动插件 | 阻断加载并给出明确诊断提示 |
| `AC-M1-03` | FR-M1-03/05 | 已登录会话 | (1) 无 CSRF 发写请求；(2) 非法 `Origin` 调回环端口；(3) 跨机探测回环端口 | (1) `403 CSRF_INVALID`；(2) 拒绝；(3) 不可达 |
| `AC-M1-04` | FR-M1-04 | 普通用户 U1 与管理员 A1 | (1) U1 调 `/api/v1/admin/benchmark-runs`；(2) A1 调 U1 私有文件 ID | (1) `403 FORBIDDEN`；(2) `404 NOT_FOUND` 且零路径泄露 |
| `AC-M1-05` | FR-M1-03/05 | A1 存在运行中任务 | 登出并切换 U1 登录，再断开外网 | A1 面板撤下、子进程终止、SQLite 关闭；U1 断云仍可只读本人历史 |

---

### 模块 M2：Agent 版本登记、分发与生命周期管理

#### `FR-M2-01` 单体平台启动与评测故障隔离
* Spring Boot 单体 Benchmark 平台与其存储先行启动。评测执行器未就绪或沙箱发生故障时，平台继续提供登录、目录、历史运行报告、用例管理与发布状态查询。
* 执行器恢复后继续按冻结清单领取运行，平台保持同一进程。沙箱启动失败或运行器故障按 `FR-M5-04` 处理，逐例异常计入 `INFRA_ERROR`。

#### `FR-M2-02` 发布登记、沙箱执行授权与多 Agent 扩展
* 平台通过部署配置和数据库登记 `agentKey`、能力、AgentBundle 与运行镜像。登记或启用发布时校验制品摘要、签名及 `contractVersion`。目录通过 `GET /api/v1/agents` 和 `GET /api/v1/admin/agents` 提供。
* 平台以冻结清单授予评测执行权限。`benchmark-worker` 仅可领取已授权的运行，访问该运行获准的发布制品、语料和证据，并回写对应的进度、结果与取消状态。跨运行或跨实验越权请求返回 `403 FORBIDDEN`。
* 客户端访问平台 HTTPS。内部存储和沙箱留在云端，沙箱无对外监听端口。其他 Agent 沿用 `agentKey`、发布制品和运行镜像契约登记。

#### `FR-M2-03` ES384 发布签名、双公钥轮换与版本登记切换
* **DEC-06** 规定发布清单采用 **ES384（ECDSA P-384 `secp384r1` 与 SHA-384）** 签名，覆盖 `agentKey`、`releaseId`、`bundleDigest`、评测镜像摘要、能力、`contractVersion`、兼容范围和 `signingKeyId`。私钥限于受控发布流水线或 KMS。平台和客户端按 `signingKeyId` 选择受信的 P-384 公钥，发布密钥轮换时新旧公钥并存至少一个许可周期。[签名与验签契约](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md#发布清单与执行许可签名)
* **接口**：`POST/GET /api/v1/admin/agents/{agentKey}/releases`、`PUT /api/v1/admin/agents/{agentKey}/active-release`、`GET /api/v1/agents/{agentKey}/release-manifest`。
* 管理员登记新版本、启停、切换 `active-release` 或执行 Lease 相关管理操作须填写理由并记录操作人/时间（首期不单建 `operation_audit`，冲突返 `409 CONCURRENT_MODIFICATION`）。客户端验签、核对摘要或兼容性任一失败时返回 `503 AGENT_UNAVAILABLE` 并阻断加载。

#### `FR-M2-04` 新旧会话隔离、5 分钟在线心跳与 24h 离线反时钟回拨
* **拍板基线（DEC-06）**：
  * **在线刷新**：客户端在每次提交本机新任务前执行轻量状态校验，并在后台按 **5 分钟**周期心跳刷新可用状态与执行许可；
  * 平台用独立的 P-384 许可密钥首次签发和续签**离线执行许可（Lease）**。客户端校验 ES384 签名、设备与发布绑定及 `issuedAt`、`expiresAt`，默认有效期 **24 小时**。客户端记录单调时钟锚点和最近已知云端时间下界。断云时本地系统时钟回拨超过 **5 分钟**即判定许可失效（`403 RELEASE_LEASE_EXPIRED`）并要求联网刷新。
  * **新旧会话隔离**：新会话采用当前 `active-release`，老会话继续沿用创建时绑定的兼容 `releaseId`（续期传原 `releaseId`）。

#### `FR-M2-05` Agent 停用控制与网关秒级熔断联动
* **接口**：`PUT /api/v1/admin/agents/{agentKey}/availability`（`enabled` + `reason`，写入审计）。
* 停用后，平台立即停止为该 Agent 的**所有新旧会话**发放或续发执行许可（停用优先级高于老会话续期）；**同时联动平台默认模型透传网关立即拒绝该 Agent 维度的模型请求（服务端秒级熔断）**。
* M4 消费停用信号拒绝新任务并取消排队任务；本机历史、云端历史报告及云端独立冻结评测复跑均不受客户端入口停用影响。

#### M2 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M2-01` | FR-M2-01/02 | 评测执行器未启动，已有历史运行 | 启动平台并登录、查看用例与历史。登记有效发布，启动执行器运行评测，再模拟沙箱启动失败和越权领取 | 平台在同一进程中保持可用。有效运行可执行，沙箱失败记录为基础设施异常，越权领取返回 `403` |
| `AC-M2-02` | FR-M2-03/04 | 平台与客户端信任主、备两把 P-384 发布公钥及执行许可公钥 | 登记并加载主、备签名发布，获取并续期许可。篡改摘要或许可字段，换用未知或不匹配的 `signingKeyId`、其他曲线或签名哈希 | 有效签名按对应公钥通过。平台拒绝无效的发布，Host 拒绝对应清单或许可并返回 `503 AGENT_UNAVAILABLE` |
| `AC-M2-03` | FR-M2-04/05 | 客户端有 V1 老会话与排队任务 | (1) 切 V2 为生效版并建新会话；(2) 管理员停用 Agent；(3) 断云回拨系统时钟 10 分钟；(4) 重新启用并回退 V1 | 新会话用 V2 老会话留 V1；停用后网关秒级拒调用且排队置 `CANCELLED`、云端复跑仍可用；回拨 10 分钟触发 `RELEASE_LEASE_EXPIRED`；回退生效 |

---

### 模块 M3：多论文知识库管理与可核查检索

#### `FR-M3-01` 多知识库登记与许可证范围元数据
* **接口**：`GET/POST /api/v1/admin/corpora`（完全独立于 Agent）。
* 首期交付 `okf-git` 导入适配器，仅允许拉取部署配置白名单内的受控来源；统一提取稳定文档 ID、修订号、章节/图表/页码定位及来源许可范围标记（`allowStorage` / `allowDisplay` / `allowModelSend`）。

#### `FR-M3-02` 语料修订异步导入与原子切换
* **接口**：`POST /api/v1/admin/corpora/{id}/revisions`、`PUT /api/v1/admin/corpora/{id}/active-revision`。
* 导入状态机：`QUEUED` → `IMPORTING` → `VALIDATED` / `FAILED`。在暂存区解析 `wiki/index.md`、`schema/catalog.yaml`、`digest.md` 与章节图表，校验相对路径无逃逸、内容 `sha256` 与归档权限后上传只读快照并建索引。
* **仅 `VALIDATED` 状态修订**允许原子切换为生效版本（否则返 `409 REVISION_NOT_VALIDATED`，带乐观锁）；失败导入保留详细诊断且现行版本零中断。

#### `FR-M3-03` Agent 与知识库绑定及冻结策略
* **接口**：`GET/PUT /api/v1/admin/agents/{agentKey}/corpora`、`GET /api/v1/agents/{agentKey}/corpora`。
* 绑定 0 个知识库时阻断创建依赖知识库的新会话；未设默认库须显式指定 `corpusId`；会话/任务创建瞬间永久冻结 `corpusId + corpusRevisionId`。
* 停用绑定后拒绝该库的新会话及一切新提交（含老会话新提问），历史记录只读可查；越库/越修订来源一律返 `422 CORPUS_SOURCE_MISMATCH`。

#### `FR-M3-04` 云端目录浏览与本机快照校验检索
* **接口**：`GET /api/v1/papers`、`GET /api/v1/corpora/{id}/revisions/{revisionId}/snapshot`。
* 云端 `GET /api/v1/papers` 供选源和出题；本机下载冻结快照并校验大小与 `sha256` 建立只读缓存，快照缺失或校验失败阻断执行并提示重下；首期按论文 ID/标题/主题/章名定位候选再读 `digest.md` 与章节取证。

#### `FR-M3-05` 可核查引用与证据不足声明
* 每条由论文支撑的主张必须附结构化定位（`corpusId`、`corpusRevisionId`、文件路径及章节/页码/图表号）并关联实际 `releaseId`；严格区分原文结论、合理推断与缺失证据，禁止凑数引用。

#### M3 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M3-01` | FR-M3-01/02 | 已登记 TransferAttack Wiki | 导入正确修订 R1、损坏提交 R_bad、新修订 R2；尝试激活 R_bad，再激活 R2 | R_bad 置 `FAILED` 且激活返 `409 REVISION_NOT_VALIDATED`，R1 零中断；激活 R2 后新会话见新论文、老会话仍定位 R1 |
| `AC-M3-02` | FR-M3-03 | Agent 绑定 K1/K2 两库 | 向 K1 会话传 K2 来源；停用 K2 后在 K2 老会话发新提问 | 跨库返 `422 CORPUS_SOURCE_MISMATCH`；停用后拒新提问、历史完整可读 |
| `AC-M3-03` | FR-M3-04/05 | 本地快照已缓存 | 篡改本地快照 1 字节后提问；恢复后测「有依据」与「无依据」两类题 | 篡改阻断执行；有依据题准确定位原修订章节/图表，无依据题明确声明证据缺口 |

---

### 模块 M4：本机工作空间、论文任务、混合模型接入与显式反馈上传

#### `FR-M4-01` 账户隔离工作空间、本地缓存清理与零物理路径泄露
* 每个 `(accountId, deviceId)` 物理隔离 SQLite、文件目录与 `DSH_HOME`；所有本机接口仅接受内部 ID，响应和错误信息严禁出现 OS 物理路径。
* **本地磁盘缓存管理**：提供查看本地语料快照占用空间与手动清理功能——允许一键清理无任何会话引用的过期快照；若清理仍被历史会话引用的快照，须弹窗提示「清理后继续该历史会话需重新下载」。

#### `FR-M4-02` 文件白名单校验、DSH 防注入 4 铁律（含 81 项 Skill 按需加载）与分层安全防线
* **拍板基线（DEC-03 文件白名单与配额）**：
  * 允许导入格式：`.pdf`、`.md`、`.txt`、`.tex`、`.bib`（**扩展名 + MIME / 文件魔数双重校验**，防伪装后缀）；
  * 容量限制：**单文件 ≤ 20 MB**，**单用户本机工作空间导入总容量 ≤ 500 MB**（超限返 `413 FILE_TOO_LARGE`，不支持格式返 `415 UNSUPPORTED_FILE_TYPE`）；
  * PDF 与表格提取在本机受控解析器中运行，禁用 PDF 内嵌脚本与外部实体解析。
* **DSH 防指令劫持 4 条硬配置**（本机与云端运行器一致执行，与 `57ab8422e2` 对齐）：
  1. 显式加载已发布 `cordis.patch.yml`，DSH 原生文件系统 Skill provider 设 `includeDefaultRoots: false`、`watch: false`，`customSkillDirs` 仅指向已验签发布包内的 Skill 目录；启动时仅注册 81 项 Skill 的名称与描述，正文在调用时按需加载，**工作区出现同名 Skill 时仍强制使用 Bundle 版本**；
  2. 服务级 `AGENTS.md` 以只读挂载至隔离 `$DSH_HOME/AGENTS.md`，设置独立 `DSH_AGENTS_HOME`，将 `instructionFileCandidates` 与 `localInstructionFileCandidates` 均设为 `[]`；
  3. 用户文本仅经 SDK 普通 prompt 入口提交，严禁拼入系统提示词；
  4. 禁用通用 Shell、任意联网、运行时插件安装，以及 DSH `session-log-deepseek` 等非必要遥测与默认反馈上传。扩展研究 Skill 所依赖的独立评审、书目交叉核验、远程实验、LaTeX 编译与 Overleaf 同步等工具，仅在显式授权并完成独立联调后以受控工具方式开放，不得绕过沙箱边界。
* **分层安全边界**：
  * **跨 OS 用户**：依赖 OS 用户与目录 ACL，目录隔离权限无法建立时默认拒绝（fail-closed）；
  * **同 OS 用户多应用账户**（兜底 Windows ACL 沙箱 `partial` 限制）：通过禁 Shell/禁任意路径工具 + Host 归属校验 + 仅接受 `fileId` 的类型化工具 + 拦截 `..` 路径穿越、符号链接和 Windows 重解析点实现应用层强隔离。
* **外送材料透明披露**：首次在会话提交或提交含新导入文件时，按 M3 `allowModelSend` 标记拦截禁外送资料并向用户展示本次将送往模型端点的材料清单，支持用户取消。

#### `FR-M4-03` 四大论文核心任务、扩展 Skill 产物与失败清理
* **4 类首期核心任务与最小产物约定**：
  1. **带引用问答**（`messages.submit`）：返回结构化回答与可定位引用列表，记入 `local_message_meta`；
  2. **论文阅读卡**（`tasks.submit`，`taskType = READING_CARD`）：输出 `.md` 文件，必填结构含「元信息（含 `corpusId@revisionId` 与 `releaseId`）、核心问题与方法、关键实验与图表出处、局限与证据缺口」；
  3. **文献对照分析**（`tasks.submit`，`taskType = LITERATURE_COMPARISON`，≥2 篇文献）：输出 `.md`（可选附 `.csv`），必填结构含「对照维度表、实验条件对齐核查、核心差异与来源定位」；
  4. **论文章节草稿**（`tasks.submit`，`taskType = PAPER_DRAFT`，参数含章节名、写作要求与授权 `inputFileIds`）：输出 `.md` 或 `.tex`，必填结构含「章节正文、内联可追溯引用、待补证据/缺口显式标记清单」。
* **扩展研究 Skill 产物**：其余 77 项 ARIS 适配 Skill（选题、方法设计、实验分析、评审、图表/演示、证明、专利等）沿用工作空间绑定的 OKF 修订与授权文件，其产生的 Idea、实验记录、审稿意见与稿件同样保存在当前工作空间并保留原文出处定位。
* **产物原子提交与临时目录清理**：任务写入本次独立临时子目录；完成后 Host 校验路径边界、扩展名、非空、最小结构及 `sha256`，通过后在同一 SQLite 事务中移入正式产物区并置 `SUCCEEDED`；任务失败、超时、取消或校验不通过时**自动清理本次临时输出目录**，严禁脏文件进入 `artifacts.list`；经 `artifacts.open` 受控打开或另存。

#### `FR-M4-04` 任务准入守卫、队列、幂等、代次控制与崩溃恢复
* 受理前校验 M2 执行许可（在线轻量校验 / 离线 24h Lease + ≤5m 时钟防回拨）、本地快照完整性、模型端点可用性及等待队列未满（默认每工作空间 1 执行槽 + 有界队列初值 5，队满返 `429 QUEUE_FULL`）。
* SQLite 单事务按 `(localWorkspaceId, operation, idempotencyKey)` 去重（同键同内容复用，同键异内容返 `409 IDEMPOTENCY_CONFLICT`）；领取分配递增 `epoch` 并由单写锁防重复启动。
* `jobs.cancel` 对 `QUEUED` 即刻置 `CANCELLED`，对 `RUNNING` 置 `CANCELLING` 并终止独立 DSH 子进程确认退出后置 `CANCELLED`，对终态幂等返回原终态。
* `jobs.subscribe` 按序号增量推送与断线补读；宿主崩溃重启后恢复 DSH 会话，将所有未完成任务（`RUNNING`/`CANCELLING`/`QUEUED`）统一标 `INTERRUPTED`（不自动重放），终态不可覆盖。

#### `FR-M4-05` 显式反馈草稿、证据逐项授权与幂等提交
* 私有资料与完整对话默认留本机。用户提交评价时，Host 写入按账户和本机工作空间隔离的 `local_feedback`；共享原因、片段、文件或产物前必须逐项预览确认，仅为已确认部分创建 `local_feedback_upload`。该链路只处理反馈与证据，不提供通用工作空间同步、云端投影或跨设备副本。
* `local_feedback` 状态为 `DRAFT`、`QUEUED`、`SUBMITTED`、`REVOKED` 或 `FAILED`；`local_feedback_upload` 状态为 `PREPARED`、`UPLOADING`、`UPLOADED`、`CONFIRMED`、`EXPIRED` 或 `FAILED`。暂存上传授权默认 24 小时过期，确认后删除本机暂存副本。
* 联网且用户明确提交后调用 `PUT /api/v1/feedback/{messageId}`，请求携带 `deviceId`、`clientOpId`、版本归因、模型归因、评价与已确认共享范围。云端以 `(userId, sourceDeviceId, messageId)` 定位唯一反馈；同一 `clientOpId` 同内容幂等复用，异内容返 `409 IDEMPOTENCY_CONFLICT`。
* 用户可随时撤销评价或共享证据。云端将对应 `feedback` 置为 `REVOKED`、写入 `revoked_at` 并隐藏 `evidence_excerpt`，停止返回证据正文；原设备保留本机原始反馈与文件，不撤销任何工作空间下载授权。

#### `FR-M4-06` SQLite 升级迁移与一致备份恢复
* schema 升级前经 SQLite Backup API（或停写快照）自动一致备份；迁移失败明确报错并支持回滚；恢复后校验 SQLite `schemaVersion`、`DSH_HOME` 可访问性、本机文件与产物引用，以及反馈证据的本机上传状态一致。该过程不依赖云端工作空间投影或已同步条目。

#### `FR-M4-07` 混合模型端点接入与平台无状态透传网关（方案 C · 拍板规格 · 阶段 6 交付）
* **交付阶段：阶段 6（最后），以插件形式插入，阶段 1–5 不实施本节。**
  * 阶段 1–5 只交付**统一模型端口**：本机运行器与评测执行器依赖同一层「给定 `messages` 与生成参数，返回补全、用量与归因」接口，实现在本机 `127.0.0.1` 的 OpenAI 兼容端点或测试桩；此时不注册 `/api/v1/model-gateway/**`，无模式切换界面、无配额与熔断。
  * 端口契约与 `modelMode`／`modelProvider`／`modelId` 归因字段在阶段 1 冻结（见 `FR-M4-07a`），保证阶段 6 插入后历史回答与评测结果仍可比较。
  * 阶段 6 插入后回归问答归因一致性、评测可比性（含流式断连的用量结算）、RSI 候选链路，以及配额 `429` 与停用 `403` 的实际行为。
* **默认模式：`PLATFORM_GATEWAY`（平台托管无状态透传网关）**
  * 客户端凭已认证会话/短期网关凭证通过 HTTPS 调用平台模型透传接口（`POST /api/v1/model-gateway/chat/completions` 等 OpenAI 兼容协议）；
  * 网关执行四项强制职责：① 校验账户会话与目标 `agentKey` 未被停用（停用时秒级返回 `403 AGENT_DISABLED`）；② 按人头/周期校验配额与并发限流（超额返回 `429 MODEL_QUOTA_EXCEEDED`）；③ 路由至与云端 Benchmark/RSI 考场一致的固定标准模型版本；④ **严格无状态零落盘原则**——仅记录 Token 计数、耗时、状态码等元数据至 `model_quota_usage`，**严禁在日志、数据库或对象存储中持久化用户 Prompt 正文、附件摘录或模型输出正文**。
  * **归因与流式用量记账**：HTTP 响应头在首包发出前回传本次 `modelMode`、`modelProvider`、`modelId`；Token 用量在一次性响应体 `usage` 或 SSE 流尾最终 `usage` 事件块回传（不依赖流式 HTTP 响应头）。客户端中途断开 SSE 流或上游提前结束时，网关按本次输入与已下发输出分片核算实际消耗并记入 `model_quota_usage`，防止提前断流绕过配额扣减。
* **高级可选模式（客户端设置页切换）**：
  1. **`LOCAL_ENDPOINT`（本机开源模型）**：仅允许指向回环地址（`127.0.0.1` / `localhost`）的 OpenAI 兼容服务（如 Ollama / vLLM），实现数据与算力 100% 不出本机；
  2. **`BYOK`（受控自备 API Key）**：仅允许选择经客户端/平台白名单认证的官方模型服务商（默认禁止任意未审核中转站 URL，若团队确需放开须由管理员级配置显式授权）；用户 API Key 按应用账户加密存于本地系统凭据库，**永不上传云端**，且仅允许本机模型推理通道访问，严禁 Agent 工具层发起到该端点的任意请求（防 SSRF）。
* **非标模型提示与溯源**：切换至 `LOCAL_ENDPOINT` 或非基准模型的 `BYOK` 时，界面温和提示「当前使用非基准模型，回答质量可能与平台评测结果存在差异」；每次回答和每次反馈强制写入 `modelMode`、`modelProvider`、`modelId`。

#### `FR-M4-07a` 统一模型端口契约冻结（阶段 6 插入前置）
* 阶段 1–5 即固定端口形状：请求为 `messages`、生成参数与幂等键；响应为补全内容、`usage`，以及 `modelMode`／`modelProvider`／`modelId` 归因；流式场景另固定增量帧与流尾 `usage` 事件块。
* 模式枚举只有 `PLATFORM_GATEWAY`／`LOCAL_ENDPOINT`／`BYOK` 三个取值，**不新增第四个**。阶段 1–5 的实际实现记为 `LOCAL_ENDPOINT`；自动化测试桩通过 `LOCAL_ENDPOINT` 指向桩端口，不改变枚举。
* 阶段 6 插入网关后，端口签名与归因字段**保持不变**，新增实现只做装配替换，不得要求业务层改动调用代码。
* 验收：用同一端口完成一次问答与一次云端评测，把实现从本机端点切到测试桩后，响应结构与 `local_message_meta` 归因字段不变。

#### M4 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M4-01` | FR-M4-01/03 | Windows 安装版与 Linux `dsh web` | 跑通问答、阅读卡、文献对照、`PAPER_DRAFT` 草稿，检查产物结构与 `artifacts.open` | 4 类任务全本机执行、产物含必填结构与版本元信息、响应零物理路径、失败/取消后临时目录清零 |
| `AC-M4-02` | FR-M4-02 | 导入目录埋恶意 `AGENTS.md` 与同名 `.dsh/skills/citation-check`；准备伪装 `.pdf`（实为 `.exe`）、21 MB PDF、符号链接/重解析点 | 分别执行导入与任务并抓包 | 恶意指令被忽略、同名 Skill 仍走 Bundle 版本；伪装后缀返 `415`、21 MB 返 `413`、总容量超 500 MB 被拒；越界与 Shell 全被拦；无非必要遥测；权限不可建 fail-closed |
| `AC-M4-03` | FR-M4-04 | 执行槽占满 | 测队满、幂等重试、同键异内容、取消三态、超时、强杀重启 | `429 QUEUE_FULL`、复用、`409`、准确终态、重启标 `INTERRUPTED` 且零自动重放 |
| `AC-M4-04` | FR-M4-05/06 | 两账户 + 两设备 + 历史 SQLite | 同名文件隔离、切换账户不串用反馈草稿、逐项确认后提交证据、同操作键异内容重试、撤销共享、SQLite 升级恢复 | 账户与本机工作空间隔离；反馈按 `(userId, sourceDeviceId, messageId)` 唯一，异内容返 `409`；仅已授权证据可读，撤销后立即隐藏；SQLite 升级前自动备份且恢复后历史与上传状态一致 |
| `AC-M4-06`（阶段 1–5） | FR-M4-07a | 本机端点 + 测试桩 | 用同一端口各跑一次问答与一次云端评测，再把实现从本机端点切到测试桩 | 响应结构与 `local_message_meta` 归因字段不变；不依赖任何网关接口即可跑通 |
| `AC-M4-05`（阶段 6） | FR-M4-07 | 默认网关 + 本机模拟 Ollama + 白名单 BYOK | (1) 经默认网关执行流式/非流式问答及中途断流后审计响应头、尾帧 `usage`、日志与 DB；(2) 打满配额；(3) 切本机 `127.0.0.1` 与 BYOK；(4) 填非白名单中转 URL | (1) 响应头含归因、SSE 尾帧含用量、中途断流照常扣减已产生配额且日志与 DB 零正文泄露；(2) 返 `429 MODEL_QUOTA_EXCEEDED`；(3) 正常切换且消息/反馈记准 `modelMode/modelId`、BYOK Key 仅留本机凭据库；(4) 非白名单被拒 |

---

### 模块 M5：Benchmark 评测维护台与离线执行

> **实现红线**：正式前端严格按 `api.md` 与 `design.md` 重新开发，**严禁复制或改写 `docs/prototype/benchmark-console.html`**，亦不得沿用原型中的简化接口路径或横轴口径。

#### `FR-M5-01` 共享用例库与不可变业务记录审核
* **接口**：`GET/POST /api/v1/admin/benchmark-cases`、`GET/PUT /api/v1/admin/benchmark-cases/{benchmarkCaseId}`、`POST .../{benchmarkCaseId}/versions`、`POST .../{benchmarkCaseId}/submit`、`PUT .../{benchmarkCaseId}/review`。
* 支持 `QA` 与 `TASK` 两类用例；每条用例业务记录以 `caseKey + versionNo` 标识，审核状态 `DRAFT` → `IN_REVIEW` → `APPROVED` / `CHANGES_REQUESTED`（退回必填理由）。
* `APPROVED` 后该业务记录永久锁定（编辑返 `409 CASE_VERSION_LOCKED`），修改须通过 `POST .../{benchmarkCaseId}/versions` 创建新的不可变业务记录；草稿编辑带乐观锁防多管理员并发覆盖（`409 CONCURRENT_MODIFICATION`）。

#### `FR-M5-02` 冻结评测集业务记录
* **接口**：`GET/POST /api/v1/admin/benchmark-suites`、`GET/PUT /api/v1/admin/benchmark-suites/{benchmarkSuiteId}`、`POST .../{benchmarkSuiteId}/versions`。
* 用途：`REGRESSION` / `RSI_TRAIN` / `RSI_VAL` / `RSI_TEST`。每条评测集业务记录以 `suiteKey + versionNo` 标识，发布校验拒绝空集、重复成员、未审核用例或跨语料修订成员（`422`）；发布后永久冻结，修改须创建新的不可变业务记录。

#### `FR-M5-03` 按 Agent 与按评测集双入口管理
* 分段标签切换「按 Agent」与「按评测集」，作用域收敛为 `(agentKey, benchmarkSuiteId)`，不兼容时自动收敛首个兼容项，绝不跨集或跨 Agent 混算平均分。
* 提交运行校验 Agent 能力、语料授权及传入 `corpusRevisionId` 与评测集冻结修订一致（不匹配返 `422 AGENT_SUITE_INCOMPATIBLE` / `422 CORPUS_SOURCE_MISMATCH`）。

#### `FR-M5-04` 云端离线隔离运行、用途标记、幂等与 Worker 容错
* **接口**：`GET/POST /api/v1/admin/benchmark-runs`、`GET .../{id}`、`POST .../{id}/cancel`、`POST .../{id}/rerun`。
* 支持幂等键（同键同内容复用，同键异内容返 `409 IDEMPOTENCY_CONFLICT`），异步受理返回 `202`；冻结运行清单强制记录 `runPurpose` 与可选 `experimentId`，**常规 `REGRESSION` 运行拒绝未正式发布的 RSI 候选 ID**。
* `benchmark-worker` 按冻结清单直接启动受限 Docker 沙箱运行 DSH。每次执行使用只读的固定 `wiki/read`、独立工作目录与 CPU/内存限额，禁止直接访问外网。沙箱内 DSH 沿用 `FR-M4-02` 的受控工具与输入隔离规则。Benchmark 与 RSI 复用这条评测链，由执行器按清单提供受控的模型调用。
* 执行携带 `epoch`、`requestDigest` 与截止时间。执行器按代次回写状态和结果，过期 `epoch` 不覆盖新记录。
* 取消保留已提交结果并将未执行置 `NOT_RUN`；复跑复制原清单（依赖失效返 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并列出缺失项）；Worker 失联按租约超时递增 `attempt` 重试（默认上限 2 次，超限置 `INFRA_ERROR`）；`CANCELLING` 超时兜底转 `CANCELLED`。

#### `FR-M5-05` QA/TASK 规则判分细则、证据作用域强鉴权与不可变人工复核
* **拍板基线（DEC-04）**：首期**禁用 LLM-as-a-Judge 参与正式判分**，统一采用「可核查规则判分 + 人工复核」（LLM-as-a-Judge 仅允许离线拿人工复核标注集做一致性实验）。
* **自动规则判分细则**：
  * **`QA` 类用例**：校验 ① 必含引用定位匹配（论文 ID + 修订号 + 目标章节/表格/页码）；② 参考要点断言（结构化关键词/正则/必备事实点覆盖）；③ 证据不足题的拒答/缺口声明规则。全部硬规则通过且无歧义 → `PASSED`；明确违背硬规则（引错论文/表号、编造不存在引用、无依据硬答）→ `FAILED`；硬引用通过但开放要点语义边界存疑 → `PENDING_REVIEW`。
  * **`TASK` 类用例**：校验 ① 任务终态须为 `SUCCEEDED`；② 预期产物文件存在、格式与大小合规；③ 必填章节/字段/引用标记规则全部命中。任一硬性终态或结构规则失败 → `FAILED`；结构全过但用例配置声明需内容人工抽检/复核 → `PENDING_REVIEW`，否则 → `PASSED`。
  * 容器崩溃、超时或评测模型调用的基础设施故障记为 `INFRA_ERROR`，从通过率分母排除。
* **统计口径**：逐例按 `(runId, benchmarkCaseId, attempt)` 去重；可判定数 = `PASSED + FAILED`；通过率 = `PASSED / 可判定数`（分母为 0 返 `null` 展示 `—`）；覆盖率 = `可判定数 / 总用例数`；存在 `PENDING_REVIEW` 时运行置 `REVIEW_REQUIRED`，全部复核完毕自动转 `COMPLETED`。
* **证据作用域强鉴权**：证据读取接口（`GET .../evidence/{evidenceId}`）按 `runPurpose + experimentId + 调用方身份` 鉴权——RSI 优化器凭证**仅允许读所属实验 `RSI_TRAIN` 证据**，访问 `RSI_VAL`/`RSI_TEST` 原始输出或逐例评分细节一律返 `403 FORBIDDEN`。
* **不可变人工复核**：`PUT .../review` 仅接受 `PENDING_REVIEW` 记录（否则返 `409 INVALID_REVIEW_STATE`），提交判定、理由与操作者审计后永久锁定，实时重算汇总指标。

#### `FR-M5-06` 基线管理与严格可比回归对照
* 基线按 `(agentKey, benchmarkSuiteId)` 唯一保存，仅接受 `status == COMPLETED` 且匹配路径 Agent 与具体评测集业务记录的运行（否则返 `409`/`422`），变更记审计。
* 同评测集业务记录对照按 `benchmarkCaseId` 精确匹配；五项可比性守卫（评测集业务记录、语料修订、评分规则、关键执行条件、可判定用例集合）全一致才输出汇总通过率变化，任一项不同仅列差异点、拒绝输出涨跌结论。

#### `FR-M5-07` ECharts 图表规格（严格对接 `api.md`）
* 3 类图表（比例 `[0, 1]`，分母为 0 返 `null`，跟随宿主 `--dsw-*` 主题与字体）：
  1. **历史趋势折线图**（`GET /api/v1/admin/benchmark-metrics/trend`）：针对 `(agentKey, benchmarkSuiteId)` 展示 `COMPLETED` 运行按 `completedAt` 排序的通过率与覆盖率；不同 `conditionGroupKey` 断开呈现；悬停展示时间、发布版本、比例与分母；点击直达运行详情（多评测集/多 Agent 横向对比在独立表格分行列示，不跨行连线或平均）。
  2. **结果分布条形图**：5 类状态计数之和等于总用例数，点击联动筛选结果表。
  3. **回归差异计数条形图**：全量对照的改善/退化/持平/不可比计数（不受分页筛选影响），点击联动筛选差异表。

#### M5 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M5-01` | FR-M5-01/02 | 管理员登录 | QA/TASK 草稿 → 退回 → 通过 → 尝试编辑已审核记录 → 发非法/合法评测集 | 改已审核记录返 `409 CASE_VERSION_LOCKED`；非法集返 `422`；合法集冻结为新的不可变业务记录 |
| `AC-M5-02` | FR-M5-03/04 | 设备离线；两版 Agent | 测不兼容组合、常规 run 传 RSI 候选、幂等异内容、取消、缺依赖复跑、模拟 Worker 失联重试 | 分别返 `422`/拒绝/`409`/留部分结果/`409 REPLAY_DEPENDENCY_UNAVAILABLE`；重试超限标 `INFRA_ERROR` |
| `AC-M5-03` | FR-M5-05/06 | 含硬规则失败、语义边界存疑、`INFRA_ERROR` 的运行 | (1) 验证自动 5 态分流；(2) 优化器凭证读 `RSI_VAL` 证据；(3) 复核并测二次复核；(4) `REVIEW_REQUIRED` 设基线；(5) 不同条件对照 | (1) 准确分流且通过率不含异常；(2) 返 `403`；(3) 首次转 `COMPLETED` 二次返 `409`；(4) 设基线被拒；(5) 列差异不给涨跌结论 |
| `AC-M5-04` | FR-M5-07 | 含多条件分组与分母为 0 的运行 | 核对 3 类 ECharts 图表、点击筛选与主题切换 | 数值与表格 `100%` 一致、分母为 0 显示 `—`、分组断开、点击筛选与主题重绘准确 |
| `AC-M5-05` | FR-M5-04 | 两次并行的 Docker 沙箱运行 | 检查固定语料、外网访问、资源限额及工作目录隔离。模拟其中一次超时重领，再回写上一代次的结果 | 语料只读、外网访问被拒绝、资源和工作目录各自隔离。另一次运行照常结束，上一代次的结果不覆盖当前记录 |

---

### 模块 M6：用户反馈闭环与 ARSI RSI 自动进化

#### `FR-M6-01` 本机评价、模型归因与撤回保护
* **接口**：`PUT /api/v1/feedback/{messageId}`。Host 先保存本机反馈草稿，联网且用户明确确认后再提交，不经过通用同步队列。
* 自动绑定 `messageId`、`agentReleaseId`、`corpusRevisionId` 以及 **`modelMode`、`modelProvider`、`modelId`**（方案 C 归因关键字段，便于管理员识别是否非基准模型引起的偏差）。
* 默认仅传评价与版本信息；勾选共享片段/原因/产物前必须预览确认；云端按 `(userId, sourceDeviceId, messageId)` 唯一，提交重试按 `deviceId + clientOpId` 幂等。改评或撤销共享时，云端立即将该证据置为 `REVOKED` 并隐藏正文与对象访问。

#### `FR-M6-02` 反馈审核脱敏转训练用例
* **接口**：`GET /api/v1/admin/feedback`、`POST /api/v1/admin/feedback/{id}/benchmark-case`。
* 状态 `ACTIVE` → `CONVERTED` / `IGNORED`，用户撤回共享后为 `REVOKED`；界面显著标出该反馈是否来自非标准模型（`LOCAL_ENDPOINT`/`BYOK`），管理员仅在用户授权范围内脱敏并核对论文原文后转待审核训练用例。

#### `FR-M6-03` RSI 实验编排、三集互斥、预算硬预留与并发上限
* **接口**：`POST/GET /api/v1/admin/rsi-experiments`、`GET /rsi-experiments/{id}`、`POST /rsi-experiments/{id}/cancel`。
* **准入校验**（违规返 `422` 并列详情）：
  1. 三集用途严格匹配 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 且兼容基线发布与语料；
  2. 按逻辑用例键（`caseKey`）校验三集合两两严格互斥；
  3. 总预算 ≥ 基线验证 + 至少 1 轮迭代 + **硬预留 `2 × RSI_TEST` 完整运行预算**（保证初始基线 $H_0$ 与最终候选 $H_T$ 的独立盲测预算绝不被迭代吃掉）。
* **并发与资源隔离**：云端默认单活跃 RSI 实验排队执行（可通过配置调整并发上限），其评测任务独立限流，防止饿死常规回归评测与线上服务。
* **实验顶层状态机（DEC-05 已拍板）**：`QUEUED` → `RUNNING` → `INDEPENDENT_TESTING` → `COMPLETED` / `COMPLETED_INCOMPLETE_TEST` / `BUDGET_EXHAUSTED` / `CANCELLING` → `CANCELLED` / `FAILED`；首期中途失败或取消不支持自动断点续跑，但所有已完成轮次、候选与证据完整保留可查。

#### `FR-M6-04` 首期受控优化范围（Target 安全护栏）
* 白名单（相对于 AgentBundle 根）：`plugins/paper-instructions/prompts/paper-behavior.md` 与 `plugins/paper-instructions/skills/*/SKILL.md`（支持单选或组合）。
* 黑名单锁死：`bundle.yaml`、`agent.yaml`、`dependencies.lock`、`**/AGENTS.md`、`**/package.json`、`**/index.js`、`**/cordis.patch.yml` 及工具/权限配置；强制校验 `maxChangedFiles`（默认 4）与 `maxChangedBytes`（默认 65536）限额；自定义提议指令覆盖上游默认仅改 Skill 的限制，确保纯行为 Prompt 候选可生成并在 DSH 生效。

#### `FR-M6-05` WikiSkill 多轮进化、默认 0 退化晋级门槛（$G_t=1$）与终止策略
* 每轮循环：在 `RSI_TRAIN` 跑 $H_t$ 收训练证据 → Proposer 结合 $H_t$、$E_t^{\mathrm{train}}$、Memory $M_t$ 生成 $\widehat H_t$ → Application 校验并登记为实验专属候选 → 经 M5 在 `RSI_VAL` 同条件评测。
* **拍板基线（DEC-05：$G_t=1$ 判定标准）**：同时满足以下三项记 $G_t=1$：
  1. 与父版本验证集运行通过 M5-06 全部五项可比性守卫；
  2. 验证集覆盖率不低于父版本（`coverage(H_hat) >= coverage(H_t)`）；
  3. 验证集上原 `PASSED` 用例与指定守卫用例 **0 退化**（默认最严策略；实验创建参数支持显式切换为可配置容忍上限）。
  仅当 $G_t=1$ 且 $S_{\mathrm{val}}(\widehat H_t) > S_{\mathrm{val}}(H_t)$ 时晋级为 $H_{t+1}$；否则沿用 $H_t$ 并记录理由。
* 触及最大轮次、目标分数、剩余预算降至硬预留测试预算或管理员手动取消时，优雅结束迭代进入 `INDEPENDENT_TESTING`（手动取消则直接进 `CANCELLING -> CANCELLED`），完整保存每轮父版本、候选、Diff、实际模型、验证结果、云端与客户端 OS/模型/profile 差异及选择理由。

#### `FR-M6-06` 版本化 Memory 与可选 Reflection
* **Memory**：每轮训练后仅基于授权 `RSI_TRAIN` 证据提炼跨轮经验文本快照（存实验目录，与论文知识库隔离），记录后续提议读取的 `memoryVersion`。
* **Reflection（可选开关）**：轮末仅基于 `RSI_TRAIN` 证据修订许可的优化器自身资源，校验激活后记录 `reflectionVersion` 及使用它的调用记录。

#### `FR-M6-07` 独立测试盲测、人工采用触发 M2 ES384 签名发布与回退
* 在 `INDEPENDENT_TESTING` 阶段用硬预留预算在冻结 `RSI_TEST` 同条件盲测 $H_0$ 与 $H_T$，报告 $\Delta_{\mathrm{test}} = S_{\mathrm{test}}(H_T) - S_{\mathrm{test}}(H_0)$ 与逐例对照；若独立测试中途异常中断，实验置 `COMPLETED_INCOMPLETE_TEST` 并在报告顶部警示「独立测试验证未完成」。
* 仅在管理员审阅目标样本与独立测试报告并点击采用后，M2 才打包选定候选、生成摘要、用 **ES384** 签署发布清单、登记 `agent_releases` 并切换 `agents.active_release_id`。管理员可回退至上一兼容发布。
* 若 ARSI 自定义 Evaluator 桥接验证存在底层契约限制，保留由独立实验执行器直接调用本项目 Benchmark Evaluator 实现等价 WikiSkill 循环的降级方案。

#### M6 验收测试用例
| 用例编号 | 关联 FR | Given（前置） | When（操作） | Then（预期可量化结果） |
| --- | --- | --- | --- | --- |
| `AC-M6-01` | FR-M6-01/02 | 分别用平台网关和本机模型产生的回答 | 断云赞改踩并共享片段 → 联网后显式提交 → 再改评撤销共享；管理员查看反馈并脱敏转用例 | 反馈准确显示 `modelMode/modelId`；重试按 `(userId, sourceDeviceId, messageId)` 与 `clientOpId` 幂等；撤销共享后管理员不可见私有片段；脱敏后成功生成待审核用例 |
| `AC-M6-02` | FR-M6-03/04 | 含重复逻辑用例 ID / 预算不足 / 越界候选 | (1) 创建违规实验；(2) 提交纯 Prompt、纯 Skill、改 `index.js`、超字节上限 4 类候选；(3) 并发提 2 场实验 | (1) 返 `422`；(2) 前两者 DSH 实效，后两者拦截；(3) 第 2 场进入 `QUEUED` 排队不争抢资源 |
| `AC-M6-03` | FR-M6-03/06 | 运行 2 轮含 Memory 与 Reflection 实验 | 审计优化器全部输入快照与 M5 证据访问日志 | 零条 `RSI_VAL`/`RSI_TEST` 证据泄露，越权返 `403`；`memoryVersion`/`reflectionVersion` 可溯 |
| `AC-M6-04` | FR-M6-05/07 | R1 提分且 0 退化，R2 提分但有 1 例老题退化 | 跑完实验（另测一次独立测试中断与一次手动取消）。采用 $H_T$ 后客户端新建会话再回退 | R1 晋级，R2 因触犯 0 退化被拒留 R1。中断置 `COMPLETED_INCOMPLETE_TEST`。采用触发 ES384 签名发布，新会话切新版，老会话留旧版，回退恢复基线 |

---

## 5. 核心实体状态机转换明细（8 大核心实体）

| 实体 | 当前状态 | 触发事件 / 操作 | 守卫条件 | 目标状态 | 关键副作用 |
| --- | --- | --- | --- | --- | --- |
| **1. 语料修订导入** | `QUEUED` | 导入器领取 | 来源在许可白名单 | `IMPORTING` | 暂存区检出 Git SHA |
| | `IMPORTING` | 校验通过 / 失败 | 索引、路径、摘要与权限全检 | `VALIDATED` / `FAILED` | 写快照与索引；失败保留现行修订 |
| **2. 本机任务** | `QUEUED` | 领取 / 取消 / 停用 / 重启 | 单写锁；有效许可 | `RUNNING` / `CANCELLED` / `INTERRUPTED` | 分配递增 `epoch`；启隔离子进程 |
| | `RUNNING` | 完成 / 失败 / 超时 / 取消 / 重启 | 产物先校验再落盘 | `SUCCEEDED`/`FAILED`/`TIMED_OUT`/`CANCELLING`/`INTERRUPTED` | 失败/取消/超时清临时目录并确认子进程退出 |
| | `CANCELLING` | 子进程退出 / 宿主重启 | — | `CANCELLED` / `INTERRUPTED` | 终态锁定，迟到事件忽略 |
| **3. 反馈草稿与证据上传** | 反馈 `DRAFT`；证据 `PREPARED` | 用户逐项确认并联网提交 | 当前账户、来源设备与本机工作空间匹配 | 反馈 `QUEUED`；证据 `UPLOADING` | 只处理显式反馈证据，不是通用同步队列 |
| | 证据 `UPLOADING` | 上传完成 / 失败 / 授权过期 | 摘要与大小匹配 | `UPLOADED` / `FAILED` / `EXPIRED` | 失败可重试，过期需重新授权 |
| | 证据 `UPLOADED` | 云端确认 / 失败 / 授权过期 | 云端复核摘要、大小与归属 | `CONFIRMED` / `FAILED` / `EXPIRED` | 确认后删除本机暂存副本 |
| | 反馈 `QUEUED` | 云端确认 / 失败 / 用户撤销 | `PUT /api/v1/feedback/{messageId}` | `SUBMITTED` / `FAILED` / `REVOKED` | 同账户、来源设备与回答标识幂等；撤销后隐藏共享证据 |
| **4. 用例业务记录** | `DRAFT` | 提交审核 | 必填字段完整 | `IN_REVIEW` | 每条记录以 `caseKey + versionNo` 标识 |
| | `IN_REVIEW` | 审核通过 / 退回 | 退回必填理由 | `APPROVED` / `CHANGES_REQUESTED` | `APPROVED` 记录永久锁定（`409`） |
| | `CHANGES_REQUESTED` | 修订保存 | 乐观锁匹配 | `DRAFT` | 修改批准内容须创建新的不可变业务记录 |
| **5. 云端评测运行** | `QUEUED` | Worker 领取 / 取消 | 冻结清单有效 | `RUNNING` / `CANCELLED` | 分配 `epoch` |
| | `RUNNING` | 全部用例结束 / 取消 / 致命异常 | 检查有无 `PENDING_REVIEW` | `REVIEW_REQUIRED`/`COMPLETED`/`CANCELLING`/`FAILED` | 取消保留已提交结果，未跑置 `NOT_RUN` |
| | `REVIEW_REQUIRED` | 最后一条待复核判定完成 | 剩余 `PENDING_REVIEW == 0` | `COMPLETED` | 重算汇总指标，允许设基线 |
| | `CANCELLING` | 停止确认或兜底超时 | — | `CANCELLED` | 保留部分结果与未完成计数 |
| **6. 逐例判定** | `PENDING_REVIEW` | 管理员提交复核 | 当前确为 `PENDING_REVIEW` | `PASSED` / `FAILED` | 写审计并永久不可变 |
| **7. 反馈审核** | `ACTIVE` | 脱敏转用例 / 忽略 / 用户撤销 | 仅限用户授权证据 | `CONVERTED` / `IGNORED` / `REVOKED` | 关联待审核用例业务记录 ID |
| **8. RSI 实验** | `QUEUED` | 实验执行器领取 / 取消 | 并发槽可用；三集与预算合规 | `RUNNING` / `CANCELLED` | 初始化 $H_0$ 并测验证基线 |
| | `RUNNING` | 达轮次/目标分/预留预算线 / 取消 / 致命异常 | — | `INDEPENDENT_TESTING`/`CANCELLING`/`FAILED` | 完整留存历轮候选、Diff 与 Memory |
| | `INDEPENDENT_TESTING` | 盲测完成 / 盲测中断 / 取消 | 使用硬预留测试预算 | `COMPLETED`/`COMPLETED_INCOMPLETE_TEST`/`CANCELLING` | 输出 $H_0$ vs $H_T$ 对照报告 |
| | `CANCELLING` | 子评测停止确认 | — | `CANCELLED` | 保留已保存轮次，不自动续跑 |

---

## 6. 接口契约索引与错误码规范

### 6.1 接口总索引（100% 对齐 `api.md`，含方案 C 模型网关与许可心跳章节）

| 所属平面 | 归属模块 | 接口列表 |
| --- | --- | --- |
| **本机 Host RPC**（UI ↔ Host，回环认证） | M4 / M6 | `conversations.list`、`conversations.create`、`messages.list`、`messages.submit`、`files.import`、`files.list`、`tasks.submit`、`jobs.get`、`jobs.subscribe`、`jobs.cancel`、`artifacts.list`、`artifacts.open`（以及本机评价、反馈证据上传、模型设置和缓存清理桥接） |
| **云端对外普通接口**（Host ↔ Platform HTTPS） | M1–M4 / M6 | 认证与设备：`GET /api/v1/auth/csrf`、`POST /api/v1/auth/login`、`GET /api/v1/me`、`POST /api/v1/devices`、`POST /api/v1/auth/logout`；目录与语料：`GET /api/v1/agents`、`GET /api/v1/agents/{k}/release-manifest`、`GET /api/v1/agents/{k}/corpora`、`GET /api/v1/corpora/{id}/revisions/{rev}/snapshot`、`GET /api/v1/papers`；许可续期：`POST /api/v1/lease/heartbeat`；显式反馈：`PUT /api/v1/feedback/{messageId}`；**模型网关（方案 C · 阶段 6 启用，此前不注册路由）**：`POST /api/v1/model-gateway/chat/completions`、`GET /api/v1/model-gateway/quota` |
| **云端管理员接口**（`/api/v1/admin/**`，仅限 `ADMIN`） | M2 / M3 / M5 / M6 | Agent 与发布：`GET /agents`、`POST/GET /agents/{k}/releases`、`PUT /agents/{k}/availability`、`PUT /agents/{k}/active-release`、`GET/PUT /agents/{k}/corpora`；语料：`GET/POST /corpora`、`POST /corpora/{id}/revisions`、`PUT /corpora/{id}/active-revision`；用例与评测集：`GET/POST /benchmark-cases`、`GET/PUT /benchmark-cases/{benchmarkCaseId}`、`POST .../{benchmarkCaseId}/versions`、`POST .../{benchmarkCaseId}/submit`、`PUT .../{benchmarkCaseId}/review`、`GET/POST /benchmark-suites`、`GET/PUT /benchmark-suites/{benchmarkSuiteId}`、`POST .../{benchmarkSuiteId}/versions`；运行与对照：`GET/POST /benchmark-runs`、`GET .../{id}`、`POST .../{id}/cancel`、`POST .../{id}/rerun`、`GET .../{id}/report`、`GET .../{id}/results`、`GET .../{id}/results/{rid}/evidence/{eid}`、`PUT .../{id}/results/{rid}/review`、`GET /benchmark-baselines`、`PUT /benchmark-baselines/{agentKey}/suites/{benchmarkSuiteId}`、`GET /benchmark-comparisons`、`GET /benchmark-metrics/trend`；反馈与 RSI：`GET /feedback`、`POST /feedback/{id}/benchmark-case`、`POST/GET /rsi-experiments`、`GET /rsi-experiments/{id}`、`POST /rsi-experiments/{id}/cancel` |
| **平台与执行器的沙箱契约** | M2 / M5 / M6 | 执行器领取包含发布或候选、镜像、模型、语料、评测集、用途和权限的冻结清单。按执行代次和时限调度、取消并回写进度及结果。RSI 候选限所属实验执行 |

### 6.2 统一错误码与重试策略规范（`application/problem+json`）

| HTTP / 本机状态 | 稳定 `code` | 触发场景 | 自动重试策略 | 所属模块 |
| --- | --- | --- | --- | --- |
| `202` | — | 异步受理评测运行、复跑或 RSI 实验 | 否（按 ID 轮询） | M5, M6 |
| `401` | `UNAUTHENTICATED` | 未登录或云端会话过期 | 否（引导重登） | M1 |
| `403` | `FORBIDDEN` / `CSRF_INVALID` | 普通用户越权管理接口、优化器越权读验证/测试证据、CSRF 失效 | 仅 `CSRF_INVALID` 刷新令牌后重试一次 | M1, M5, M6 |
| `403` | `AGENT_DISABLED` / `RELEASE_LEASE_EXPIRED` | Agent 入口已停用（含网关熔断）、24h 许可到期或时钟回拨 > 5m | 否（等待启用或联网续期） | M2, M4 |
| `404` | `NOT_FOUND` | 资源不存在或跨账户访问他人私有资源 | 否 | M1, M4 |
| `409` | `IDEMPOTENCY_CONFLICT` | 本机任务、反馈提交或云端评测同一幂等键对应不同内容 | 否（核对参数或换新键） | M4, M5, M6 |
| `409` | `CONCURRENT_MODIFICATION` | 管理员并发编辑用例、评测集、发布或语料状态冲突 | 否（拉取最新状态重新确认） | M2, M3, M5 |
| `409` | `CASE_VERSION_LOCKED` / `INVALID_REVIEW_STATE` / `REVISION_NOT_VALIDATED` | 修改已审核用例、复核非待复核记录、激活未校验语料修订 | 否 | M3, M5 |
| `409` | `REPLAY_DEPENDENCY_UNAVAILABLE` | 复跑依赖的冻结制品/语料/镜像已失效 | 否（按缺失列表处置） | M5 |
| `413` / `415` | `FILE_TOO_LARGE` / `UNSUPPORTED_FILE_TYPE` | 导入单文件 > 20 MB、工作空间 > 500 MB 或非白名单/伪装类型 | 否 | M4 |
| `422` | `CORPUS_SOURCE_MISMATCH` / `AGENT_SUITE_INCOMPATIBLE` / `INVALID_MODEL_ATTRIBUTION` | 越库来源、Agent 与评测集不兼容、非法评测集、RSI 三集重复/预算不足/Target 越界、非白名单 BYOK URL、反馈缺少模型归因或与 `local_message_meta` 不一致 | 否（修正配置） | M3, M4, M5, M6 |
| `429` | `QUEUE_FULL` / `MODEL_QUOTA_EXCEEDED` | 本机等待队列已满 / 平台模型网关个人配额或限流超限（`MODEL_QUOTA_EXCEEDED` 仅在阶段 6 启用后出现） | 队列满可退避重试；配额超限提示等待或切高级端点 | M4 |
| `503` | `AGENT_UNAVAILABLE` | 本机运行器不可用，发布清单或执行许可验签失败，或制品摘要、兼容性检查失败 | 仅网络瞬断可有限重试，校验失败应重新获取受信的清单、许可或制品 | M2, M4 |

---

## 7. 非功能性需求、安全合规与整体验收（跨模块）

### 7.1 性能、容量与资源隔离基线
* **首期压测模型**：预置 **100 个账号**，以 **20 个活跃客户端持续 15 分钟**压测云端平台（混合配比：约 60% 目录、历史报告与反馈读取、20% 显式反馈提交与失败重试、20% 管理员维护台查询；测试报告记录吞吐与硬件规格）。
* **硬性 SLA**：云端目录与历史读取 **P95 ≤ 1 秒**，服务端 **5xx = 0%**；对象上传按字节吞吐单独测量；模型网关转发附加延迟 P95 ≤ 100 ms（不含上游模型首字时间）；云端离线评测吞吐独立校准。
* **线上/离线隔离**：Agent 停用、沙箱启动失败或超时、并发评测及 RSI 实验运行期间，平台核心线上路径 P95 不劣化。

### 7.2 全局契约与并发写一致性
* 全局 ID 为字符串 UUID；时间统一 UTC ISO 8601；列表统一游标分页（`items` + 可选 `nextCursor`）；兼容演进仅增可选字段。
* 管理员并发写操作（草稿用例、复核、切换 `active-release`/`active-revision`）统一采用版本戳乐观锁或状态条件更新，冲突返回 `409 CONCURRENT_MODIFICATION`。

### 7.3 安全、可观测性与治理合规
* **数据主权**：原始文件、完整会话、完整 DSH 日志、设备凭据与可选 BYOK API Key 只留本机；云端模型网关（阶段 6 启用后）严格无状态零落盘正文，阶段 1–5 的模型通道在本机，正文更不出网。
* **可观测性与审计**：平台监控关联 `requestId`、`jobId`、`deviceId`、`releaseId`，重点采集**本机启动时延、队列与失败原因、模型网关配额与延迟、反馈提交失败与重试、评测覆盖率、RSI 预算消耗**；日志零私有正文、零凭据；全量业务治理操作入审计表。
* **开源与许可**：自有代码 `PolyForm Strict 1.0.0`；`vendor/dsh/` 锁定官方提交并保持 `dsh-mirror` 纯净，确需打补丁须评审确认后在独立补丁分支显式引用；第三方论文语料与 ARIS 适配 Skill（`LICENSE-ARIS` 及相关 `NOTICE.md`）按原有版权声明随包保留。

### 7.4 端到端 6 大整体验收场景
1. **双端本机闭环**：Windows 安装版 + Linux `dsh web` 完成安装、登录、四大论文任务（阶段 1–5 用本机端点；阶段 6 起补测网关与本机模型切换）、许可刷新、取消、重启恢复与 SQLite 升级备份。
2. **双账户隔离与幂等**：两账户 + 两设备验证同名文件隔离、切换账户清理、越权 ID 拦截、本机任务恢复、反馈提交失败重试、同键异内容冲突与撤销共享证据；不验收跨设备工作空间同步。
3. **双角色与外观一致**：验证 `USER`/`ADMIN` 权限边界，以及宿主主题/字体切换后全部界面与 ECharts 同步更新。
4. **容器隔离与发布**：评测执行器未就绪时先启动平台并查阅历史。验证受限 Docker 沙箱执行和故障隔离，再完成版本登记、升级、停用和回退。停用触发本机待执行任务取消，平台保持同一进程，历史报告和已授权复跑可用；阶段 6 起另需验证停用触发网关秒级拒绝。
5. **多语料与双入口回归**：两份语料 + 多评测集 + 两版论文 Agent 完成双入口、基线对照与知识库升级后原配置复跑。
6. 验收**端到端 RSI 进化**时，从核验模型归因的授权点踩开始，完成脱敏建题、至少 2 轮含 0 退化守卫与防泄漏反向审计的 RSI 迭代，以及独立测试对照。人工采用触发 ES384 签名发布，随后在客户端核验新旧会话并执行一键回退。

---

## 8. 决策登记表（已拍板基线 vs 剩余实施校准项）

### 8.1 已拍板执行基线（团队已确认，纳入正式需求）

| 编号 | 决策主题 | 最终拍板结论 | 落地章节 |
| --- | --- | --- | --- |
| **DEC-01** | Windows 桌面最终载体 | 优先验证同版官方 DSH Desktop。阶段 1 在 `Task 1.0` 验证插件挂载和宿主主题，`R20`（阶段 4，`Task 1.6`）完成 5 项实机准入。官方扩展及打包路径仍有不可绕过的阻塞时，验收使用同版 Host 的自带 Electron 壳 | `FR-M1-01` |
| **DEC-02** | 模型端点与 API Key 归属 | **仍采用方案 C，但降级为阶段 6、最后以插件形式插入**：阶段 1–5 只交付统一模型端口（本机 `127.0.0.1` 端点或测试桩）并冻结 `modelMode`／`modelProvider`／`modelId` 归因字段；阶段 6 再插入平台托管无状态透传网关（零落盘正文、按人配额、与考场同模型、停用秒级熔断）与三模式切换，插入后回归评测与 RSI 链路 | `FR-M4-07`、`FR-M4-07a`、`FR-M6-01` |
| **DEC-03** | 本机文件白名单与配额 | 首期支持 `.pdf`/`.md`/`.txt`/`.tex`/`.bib`（扩展名 + MIME/魔数双检）；单文件 ≤ 20 MB，单工作空间 ≤ 500 MB | `FR-M4-02` |
| **DEC-04** | LLM-as-a-Judge 策略 | 首期禁用 LLM-as-a-Judge 参与正式判分，全面采用可核查规则判分 + 人工复核；仅离线拿人工标注样本验证一致性 | `FR-M5-05` |
| **DEC-05** | RSI 晋级门槛与状态机 | 验证集默认「可比 + 覆盖率不降 + 0 退化」且通过率严格提高才晋级；硬预留 `2 × RSI_TEST` 预算；锁定 8 态 RSI 实验状态机且首期中断不自动续跑 | `FR-M6-03`、`FR-M6-05`、第 5 章 |
| **DEC-06** | 签名、心跳与离线 Lease | 发布清单和执行许可分别用 ES384 签名。发布流水线或 KMS 托管发布私钥，客户端用双公钥兼容发布轮换。在线提交前校验，每 5 分钟心跳。离线 Lease 默认 24 小时，时钟回拨容忍 ≤ 5 分钟 | `FR-M2-03`、`FR-M2-04` |

### 8.2 仅剩 3 项实施/联调期工程校准项

| 编号 | 待校准工程项 | 影响模块 | 建议初值与处理方式 |
| --- | --- | --- | --- |
| **CAL-01** | 运行与存储经验参数 | M3, M4, M5 | 初值设：反馈证据暂存上传授权 24h 过期、单机队列上限 5、单任务超时 10 min、Worker 重试 2 次；首批联调与压测后校准 |
| **CAL-02** | AgentBundle 目录单一事实来源 | M2, M6 | 以 `services/agents/paper-agent/` 为唯一源，补齐统一构建脚本装配出 `plugins/paper-instructions/` |
| **CAL-03** | 行为 Prompt 骨架对齐 | M2, M6 | 骨架阶段优先在 `paper-instructions/index.js` 接入 `prompts/paper-behavior.md` 并在 `workers/rsi/target.yaml` 开放白名单 |

---

## 9. 变更记录

| 版本 | 日期 | 变更内容 | 影响章节 |
| --- | --- | --- | --- |
| v2.6 | 2026-12-22 | ① 明确跨表关系只使用应用层逻辑外键，不创建数据库级 `FOREIGN KEY`；② 清理 RSI 派生冗余：实验表改为 `selectedRoundNo` 指针，轮次数和验证/测试差值由 `rsi_rounds` / `benchmark_runs` 计算，候选版本与选择理由以轮次为准；③ 补充软删除历史查询、自然键占用和反馈归因一致性规则 | 2.2、3、4.M5、4.M6、7、8.2 |
| v2.5 | 2026-12-16 | ① 首期数据库设计收敛为 12 张表，删除旧 47 张表清单；② 为普通表统一补充 `created_at`、`updated_at`、`deleted_at`，并补充签名发布、模型部署归因、冻结运行清单、逐例证据、反馈撤销和 RSI 轮次字段；③ 阶段 1 不新增本机 SQLite 表，工作区与会话由 DSH 管理；④ 同步数据库设计链接与 API 中的用例类型、RSI 执行/采用状态口径 | 2.2、3、4.M4、4.M5、4.M6、6、7、8.2 |
| v2.4 | 2026-12-13 | ① 明确工作空间、文件、会话、任务、草稿和产物只保存在产生设备，云端仅处理账号设备、签名发布、授权、固定语料、Lease、Benchmark/RSI 与用户逐项确认的反馈证据；② 数据库设计收敛为 47 张表，反馈改为 `local_feedback` / `local_feedback_upload` 与 `PUT /api/v1/feedback/{messageId}`；③ Benchmark 用例和评测集改用 `benchmarkCaseId` / `benchmarkSuiteId` 引用不可变业务记录；④ 删除通用同步队列、工作空间投影、跨设备副本和下载授权撤销语义 | 1.3、2.2、3、4.M2、4.M4、4.M5、4.M6、5、6、7、8.2 |
| v2.2 | 2026-12-11 | ① **方案 C 模型接入整体降级为阶段 6、最后以插件形式插入**，阶段 1–5 不实施；② 新增 `FR-M4-07a` 统一模型端口契约冻结（三枚举不增第四值，测试桩走 `LOCAL_ENDPOINT`）与 `AC-M4-06`；③ `FR-M4-07`、`AC-M4-05`、`DEC-02` 标注阶段 6；④ 3.1 范围表、`model_quota_usage`、6.1 接口索引、`429 MODEL_QUOTA_EXCEEDED`、7.3 数据主权、7.4 验收场景 1/4 同步标注 | 1.1、1.6、2.2、6.1、6.2、7.3、7.4、8.1 |
| v2.3 | 2026-12-12 | `FR-M1-02` 明确论文工作空间的三段式工作台（左 LaTeX、右渲染占位、下方聊天框与工作区选择）：工作区选项读取宿主已注册工作区，阶段 1 渲染结果为标注「未编译」的静态占位，真实编译与写回文件留待后续阶段 | 4.M1 |
| v2.1 | 2026-12-10 | ① `DEC-01` 拆为「阶段 1 `Task 1.0` 两项冒烟 + `R20`（`Task 1.6`）完整 5 项硬准入」，原「`Task 1.1` 实机验证」表述作废；② `FR-M1-01` 同步；③ 6.1 接口索引补 `POST /api/v1/lease/heartbeat`，标题改为「100% 对齐 api.md，含模型网关与许可心跳章节」；④ 6.2 补 `422 INVALID_MODEL_ATTRIBUTION`；⑤ 2.2 本机 `local_workspace_meta` 字段 `modelEndpointMode` 更名为 `modelMode`，并固定枚举取值；⑥ 明确模型配额与评测/RSI 执行器配额分开核算 | 1.2、2.2、6.1、6.2、8.1 |
| v2.0 | 2026-12-09 | 云端架构改为 Spring Boot 单体平台 + Docker 沙箱；新增 breakdown 子需求与阶段化交付口径 | 全文 |
