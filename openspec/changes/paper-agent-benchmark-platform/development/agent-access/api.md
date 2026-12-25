# 论文 Agent 本机接口、云端 API 与开发端口

DSH React 插件调用本机 Host 完成工作空间操作，并通过 Host 访问 Spring Boot 单体 Benchmark 平台的身份、Agent 目录、发布授权、固定语料、反馈和 Benchmark 管理接口。接口实现时交付云端 OpenAPI 3.1 与本机 Host 的 TypeScript 契约，并按 Windows 安装版和 Linux 本机 Web 的联调结果核对本文。

## 本地开发端口

| 组件 | 默认端口或通道 | 联调入口 |
| --- | --- | --- |
| Linux DSH Web | `127.0.0.1:3080` | `dsh web` 本机入口，可覆盖或用 `--port 0` 分配测试端口。 |
| Windows 官方 DSH Desktop | 本机回环动态端口 | Electron 通过私有 IPC 获取 Host 就绪状态，从 `dsh-app://app/` 加载已打包 Web 资源，由 `desktop` profile 装载插件。自带 Electron 备选启动同版 DSH Web Host 并加载同一插件。 |
| Spring Boot 单体 Benchmark 平台 | `8080` | 本地接口测试用 `http://localhost:8080/api/v1`。 |
| Docker 评测沙箱 | 无对外监听端口 | 评测执行器按冻结清单启动受限容器，Benchmark 与 RSI 共用执行链。 |
| MySQL / Redis / 对象存储 | `3306` / `6379` / `8333` | Compose 内部。客户端 SQLite 和 DSH 会话目录不监听端口。 |

生产客户端通过平台 HTTPS 访问云端，DSH Host 绑定本机回环。云端不再部署 Nacos 或独立 Agent 微服务。

> **WSL 本机 Compose 联调端口补充（本批 005–008）**：在 WSL `Ubuntu-24.04` 原生 Docker 中通过 Compose 项目 `paper-agent-bench` 联调时，平台对外映射 `127.0.0.1:18080:8080`（容器内监听 `0.0.0.0`）；MySQL 如需宿主机直连可映射回环 `127.0.0.1:13306:3306`；Redis（`6379`）与 S3（内部统一 `8333`）默认只在 Compose 内部网络可达。受控模型通道 `model-relay` 只在沙箱专用网络 `sandbox-net`（`internal: true`）内提供 OpenAI 兼容端点，不向宿主机发布端口；Worker 内部接口由平台进程同端口承载（`/internal/v1/executor/**`），不经 `/api/v1/admin/**`。

## 通用约定

- 云端基路径为 `/api/v1`。客户端 Host 管理云端会话 Cookie 和 CSRF 令牌，向 React 界面提供必要的角色和业务数据。登录前与登录后分别获取 CSRF 令牌，云端写入携带当前会话的对应令牌。DSH Host 的本机身份及平台会话分别校验。设备写操作同时校验账户、设备和请求中的业务归属。
- 本机操作用版本化类型契约，通过 DSH 已认证的 Host 桥接。其方法和数据在不同宿主下保持一致。使用回环 HTTP 的入口检查 Host/Origin、会话及资源归属。文件引用只接受工作空间 ID 和文件 ID，响应不泄露物理路径。
- ID 为字符串，时间使用 UTC ISO 8601。列表返回 `items` 和可选的 `nextCursor`。本机任务与云端评测使用幂等键，同键同内容复用原资源，同键异内容返回 `409`。本机进度按事件序号订阅和补读。
- 云端错误使用 `application/problem+json`，包含状态、稳定的 `code` 和 `requestId`。本机错误保留同一语义字段。跨账户读取返回 `404`，直接访问管理接口而无角色权限时返回 `403`。兼容变更用可选字段，破坏性变更发布新主版本。

## 登录与身份

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/auth/csrf` | 建立登录或写请求的 CSRF 上下文 | 令牌及请求头名称 |
| `POST /api/v1/auth/login` | `username`、`password`、CSRF 令牌 | `204`，设置 Host 持有的会话 Cookie |
| `GET /api/v1/me` | 当前会话 | 用户、角色和平台状态，`ADMIN` 展示维护台；不返回云端工作区 ID |
| `POST /api/v1/devices` | 当前会话、本机安装标识、客户端版本 | 有效的 `deviceId` 与设备授权 |
| `POST /api/v1/auth/logout` | 当前会话及 CSRF 令牌 | `204`，清除会话，本机 Host 关闭该账户的活动上下文 |

## Agent 目录、版本与论文检索

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/agents` | 当前会话 | Agent、能力、契约版本及云端可用状态 |
| `GET /api/v1/agents/{agentKey}/release-manifest` | 设备标识、平台、运行器与协议版本、可选原会话发布 ID | ES384 签名发布清单（含发布 ID、摘要、能力、兼容范围、`signature`、`signingKeyId`）、下载引用和独立签名的本机执行许可 `lease` |
| `GET /api/v1/agents/{agentKey}/corpora` | Agent 标识 | 可选库、默认库及当前修订 |
| `GET /api/v1/corpora/{id}/revisions/{revisionId}/snapshot` | 语料标识、修订和经授权的 Agent | 快照下载入口、大小及校验摘要 |
| `GET /api/v1/papers` | `agentKey`、`corpusId`、修订、关键词和分页 | 可访问的云端论文目录和来源定位 |
| `POST /api/v1/lease/heartbeat` | 当前会话、`deviceId`、当前 `leaseId` 与已加载发布 ID | 续期后重新签名的 `lease`，或 `AGENT_DISABLED`／`RELEASE_LEASE_EXPIRED` 及原因 |

### 发布清单与执行许可签名

发布清单与 `lease` 分别使用 ES384（ECDSA P-384，即 `secp384r1`，配合 SHA-384）签名。签发方和验签方将对应 JSON 对象去除 `signature` 后按 RFC 8785 规范化，以所得 UTF-8 字节作为签名输入。发布清单覆盖 `agentKey`、`releaseId`、`bundleDigest`、评测镜像摘要、能力、`contractVersion`、兼容范围和 `signingKeyId`。`lease` 覆盖 `leaseId`、`agentKey`、`releaseId`、`deviceId`、`issuedAt`、`expiresAt`、`heartbeatIntervalSeconds` 和 `signingKeyId`。[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)

`signature` 将 `r` 与 `s` 各编码为 48 字节大端整数，按 `r`、`s` 顺序拼接为 96 字节，再做无填充 Base64url 编码。KMS 返回 ASN.1 DER 签名时，由签发端转换为该格式。[RFC 7518 §3.4](https://www.rfc-editor.org/rfc/rfc7518#section-3.4)

本机 Host 根据签名用途及 `signingKeyId` 选择唯一受信的 P-384 公钥。发布清单使用客户端内置的主、备公钥。未知密钥、曲线不符、格式错误或验签失败时，Host 返回 `AGENT_UNAVAILABLE` 并拒绝对应清单或许可。Host 还核对制品摘要、兼容范围、许可绑定的 Agent、发布版本和设备，以及许可有效期。

在线会话按 `heartbeatIntervalSeconds`（默认 5 分钟）调用心跳续期。心跳返回停用状态时停止受理新任务，已排队任务置 `CANCELLED` 并记录原因。离线许可默认 24 小时，本地时钟回拨超过 5 分钟时强制联网刷新。运行器不可用时显示 `AGENT_UNAVAILABLE`。给现有本机会话续发许可时，使用该会话绑定的兼容发布。任务实际加载的语料和版本来自本机已校验快照。

## 论文问答、文件导入与草稿

| 本机方法 | 请求 | 响应 |
| --- | --- | --- |
| `conversations.list` | 分页 | 本账户在当前设备的会话及固定版本 |
| `messages.list` | 会话 ID、分页 | 本机会话的回答、引用及实际运行版本 |
| `conversations.create` | `agentKey`、可选 `corpusId` | 会话 ID、发布版本和固定语料修订 |
| `messages.submit` | 会话 ID、`text`、可选 `sourceIds`、幂等键 | 受理的 `jobId` 和状态 |
| `files.import`、`files.list` | 授权的本机文件选择或分页 | 所属工作空间内的 `fileId`、名称、大小、类型和摘要 |
| `tasks.submit` | Agent、语料、任务类型、引用、授权 `inputFileIds`、参数和幂等键 | 本机任务 ID、受理状态及冻结版本 |
| `jobs.get`、`jobs.subscribe`、`jobs.cancel` | 任务 ID，订阅可带最后事件序号 | 进度、终态、输出 ID，或取消受理结果 |
| `artifacts.list`、`artifacts.open` | 分页或产物 ID | 本机产物元数据，或受控保存/打开结果 |

本机 Host 校验文件类型、大小及工作空间归属。失败返回 `FILE_TOO_LARGE`、`UNSUPPORTED_FILE_TYPE` 或对应的访问错误。写作任务用 `PAPER_DRAFT`，参数含章节和写作要求。回答含可回到原语料修订的页码、章节或图表引用。运行器不可用时显示 `AGENT_UNAVAILABLE`，队列达到上限返回 `QUEUE_FULL`，原任务可继续查询。会话和任务创建由本机 API 受理。

任务状态以本机记录为准，包含 `QUEUED`、`RUNNING`、`CANCELLING`、`SUCCEEDED`、`FAILED`、`TIMED_OUT`、`CANCELLED` 和 `INTERRUPTED`。在已验证账户下，同键同内容的重试返回原任务及其当前状态。新的任务也须满足当前执行许可、语料和队列校验。

## 本机工作目录边界

工作目录、文件、会话、任务和产物只保存在产生它们的那台设备。本机 API 使用设备生成的 `localWorkspaceId` 和本机资源 ID，云端 API 不提供工作区同步、跨设备浏览或通用文件上传。用户明确提交反馈证据时，Host 只上传该反馈允许的对象，并在 `local_feedback_upload` 记录最小上传状态。

## 模型透传网关（方案 C）

> [!IMPORTANT]
> **状态：预留契约，阶段 6 启用。** 阶段 1–5 不注册 `/api/v1/model-gateway/**` 路由（调用返回 `404`），本机运行器与评测执行器使用本机 `127.0.0.1` 端点或测试桩。本节的字段与错误码先行冻结，供阶段 6 的插件实现对齐；`model_quota_usage` 同期建表并保持为空。

阶段 6 启用后，本机运行器默认不直连外部供应商，而是经平台的无状态透传接口调用与云端考场同一版本的标准模型。网关只做鉴权、配额与转发，**不写用户提问或模型回答正文**：日志和数据库仅记录 `userId`、`modelDeploymentId`、实际解析的模型标识与修订/指纹、Token 数量、耗时与状态。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/v1/model-gateway/chat/completions` | 当前会话、`deviceId`、`modelDeploymentId`、标准化的 `messages`、生成参数与幂等键 | 流式或一次性补全；响应头回传本次 `modelMode`、`modelDeploymentId`、`modelProvider`、`modelId`、解析修订或指纹，Token 用量在一次性响应体 `usage` 或 SSE 流尾最终 `usage` 事件块回传 |
| `GET /api/v1/model-gateway/quota` | 当前会话 | 当前计费周期内的 Token 上限、已用量、剩余量与重置时间 |

- **模式取值。** `modelMode` 为 `PLATFORM_GATEWAY`（默认网关）、`LOCAL_ENDPOINT`（本机 `127.0.0.1` 开源模型）或 `BYOK`（白名单自备 Key）；`modelProvider` 为供应商标识，`modelId` 为实际部署型号。三种模式下的回答都必须在 `local_message_meta` 与反馈中记录模式、模型部署和实际解析结果，供评测与反馈归因。
- **准入与熔断。** 请求须携带有效会话与设备绑定；账号被停用、Agent 入口停用或发布许可失效时返回 `403 AGENT_DISABLED`／`RELEASE_LEASE_EXPIRED`，网关不做排队补偿。个人配额或限流超限返回 `429 MODEL_QUOTA_EXCEEDED`，响应给出重置时间，客户端提示等待或切换到 `LOCAL_ENDPOINT`／`BYOK`。
- **转发边界。** 网关只接受清单内已登记的 `modelDeploymentId`，拒绝任意上游 URL；请求体不落盘、不进入链路日志与错误详情。`BYOK` 与 `LOCAL_ENDPOINT` 模式不经过该接口，由本机运行器直连用户配置的端点，Key 仅存本机凭据库。
- **审计与断流记账。** 平台保存按 `(principalType, principalId, periodKey, modelDeploymentId)` 聚合的用量记录，`principalType` 区分 `USER` 与 `WORKER`，不含正文；流式补全在客户端中途断开连接或上游流提前终止时，按本次输入与已转发输出分片结算实际消耗并落库，防止提前断流绕过配额统计。用户配额与评测/RSI 执行器配额分开核算，互不占用。

## 模型部署与评分资源

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/model-deployments` | 可选 `modelMode`、供应方、标准通道状态、可复现状态及分页游标 | 不可变模型部署快照、生成参数摘要、解析修订或指纹、`revisionStatus` 和引用它的运行数 |
| `POST /api/v1/admin/model-deployments` | `modelMode`、供应方、`modelId`、可选部署修订或权重指纹、生成参数、端点策略、展示名称及标准通道标记 | `201`，`modelDeploymentId`、稳定 `modelFingerprint` 和快照 |
| `GET /api/v1/admin/model-deployments/{id}` | 模型部署 ID | 完整快照、可复现状态、审计记录和引用关系 |

`model_deployment` 一经创建不可修改；模型别名、部署修订、权重指纹、生成参数、端点策略或标准通道标记变更时创建新快照。服务端以规范化字段计算 `modelFingerprint`。无法确认部署修订或权重指纹时返回 `revisionStatus=UNPINNED`，接口仍允许用于已授权实验，但运行和报告必须展示不可完全复现警告；标准模型通道需要维护者显式确认。`modelDeploymentId` 未知、已停用或与所选运行模式不兼容时返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。

使用模型评分时，评审模型必须作为 `evaluatorVersionId` 的组成部分登记并随运行清单冻结。RSI Proposer、Reflection 或其他优化器模型的资源标识记录在实验和轮次中，不写入目标模型或 Agent 的模型归因曲线。

## 评测执行器与 Docker 沙箱契约

- 平台冻结运行清单，记录 Agent 发布或候选、运行镜像、目标 `modelDeploymentId` 与实际解析模型、生成参数、语料修订、用例、评分规则、评审资源、运行配置、用途和访问权限。常规评测使用已登记发布制品和模型部署，RSI 候选限所属实验。执行器仅能领取授权运行并访问清单内的制品、语料和证据。
- 评测执行器按清单直接启动 Docker 沙箱。沙箱只读挂载固定 `wiki/read`，使用独立工作目录和 CPU/内存限额，禁止直接访问外网。使用外部模型时，由执行器提供受控调用通道，按清单固定模型和调用权限。Benchmark 与 RSI 复用同一条执行链。本机任务经本机接口受理。
- 执行器以执行标识、执行代次、请求摘要和截止时间核对重试、进度及结果。执行标识、代次和摘要均相同的重复提交复用原执行，过期代次的结果不覆盖现有记录。取消保留已提交的逐例结果，复跑使用原始冻结清单并检查依赖。

### 执行器内部接口与身份边界（本批计划契约）

以下契约由 R07 增量（005）、R03（006）、R23（007）与 R16（008）实施并验收后归并：

- **身份隔离**：`/internal/v1/executor/**` 仅接受 `Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`（环境变量配置），不走 `X-Paper-Agent-*` 开发身份头；未配置 Worker Token 时默认关闭。Worker Token 调用 `/api/v1/admin/**` 返回 `401`/`403`；管理员或浏览器请求 `/internal/v1/executor/**` 同样拒绝。插件 Host 同源代理白名单只放行 `/benchmark-cases`、`/benchmark-suites`、`/agents`、`/model-deployments` 与新增的 `/benchmark-runs`，永远不放行 `/internal/**`。Worker 不直连 MySQL 写业务表，业务状态推进由平台在 MySQL 事务内完成。
- **租约与协调存储**：`epoch`、`attempt`、`lease_owner`、`lease_expires_at`、`idempotency_key`、`request_digest` 通过 `V003__benchmark_run_coordination.sql` 存在 `benchmark_runs` 既有行中（不新建第 13 张业务表，不改不可变的 `frozen_manifest_json`）。Redis 仅做通知唤醒、取消信号加速或缓存，Redis 停机时 Worker 退化为轮询领取、心跳响应捎带取消状态，业务事实零丢失。

| 方法与路径（前缀 `/internal/v1/executor`） | 请求 | 响应与规则 |
| --- | --- | --- |
| `POST /runs/claim` | `workerId`、`maxRuns?`、`leaseSeconds?`（默认 60） | `200` `{ items: [{ runId, epoch, attempt, leaseExpiresAt, frozenManifest, pendingCaseIds }] }`；原子领取 `QUEUED` 或租约过期的 `RUNNING` 运行，递增代次/尝试次数，首次置 `RUNNING` 并写 `started_at`；只将 `NOT_RUN` 用例交给新租约执行 |
| `POST /runs/{runId}/heartbeat` | `workerId`、`epoch`、`leaseSeconds?` | `200` `{ runId, epoch, status, leaseExpiresAt }`（`status` 捎带 `RUNNING` 或 `CANCELLING`）；非当前持有者或过期代次返回 `409 STALE_EXECUTION_EPOCH` |
| `POST /runs/{runId}/results` | `workerId`、`epoch`、`results: [{ benchmarkCaseId, verdict, score?, durationMs?, reason, evidence? }]` | `RUNNING` 或 `CANCELLING` 下接收已执行用例结果（`CANCELLING` 保留已跑完部分结果）；已有人工复核（`reviewed_at IS NOT NULL`）的行不覆盖；非当前 `lease_owner` 返回 `403 FORBIDDEN`；`epoch` 过期或运行已是终态（`COMPLETED`/`CANCELLED`/`FAILED`）返回 `409 STALE_EXECUTION_EPOCH` 且一行不改 |
| `POST /runs/{runId}/complete` | `workerId`、`epoch`、`outcome`（`FINISHED`/`CANCELLED`/`FAILED`）、`reason?` | `FINISHED` 按剩余 `PENDING_REVIEW` 进入 `REVIEW_REQUIRED` 或 `COMPLETED`（若有非取消导致的未执行 `NOT_RUN` 先置 `INFRA_ERROR`）；`CANCELLED` 保留部分结果且未跑保持 `NOT_RUN`；写 `finished_at`；过期 `epoch` 返回 `409` 不改库 |

- **失联与重试上限**：默认 `maxAttempts=3`（首次 1 次 + 最多 2 次重试，对应 SRS「重试上限默认 2 次」语义，可配置）。租约过期重领递增 `epoch`/`attempt`；超过最大尝试次数后不再重领，剩余 `NOT_RUN` 用例批量置 `INFRA_ERROR`（理由 `WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），再按正常收尾规则推进运行状态，异常不计入通过率分母。运行整体 `FAILED` 仅用于冻结清单损坏等控制面致命错误。
- **证据对象分工**：Worker 将回答全文、产物文件与沙箱日志上传 S3（`evidence/runs/{runId}/...`，校验 SHA-256），通过 `results` 回写 `evidence` 结构化项（`evidenceId`、`type`、`summary`、`locator`、`objectKey`、`sha256`、`sizeBytes`、`contentType`），平台写入 `benchmark_results.evidence_json`。MySQL 不存大件原文，也不存 S3 密钥。

### 沙箱受控模型通道与统一模型端口（本批计划契约）

- 沙箱只接入 `internal: true` 的 `sandbox-net`，无外网默认路由，也不接入 `platform-net`（MySQL/Redis/S3/平台 API 所在网络）；沙箱内 `OPENAI_BASE_URL` 只指向 `model-relay` 在 `sandbox-net` 内的地址。
- `model-relay` 同时接入 `sandbox-net` 与模型上游可达网络（不向宿主机公网发布端口），按单次沙箱执行发放短期 `channelToken`（绑定 `runId`/`executionId`、`epoch`、`modelDeploymentId` 与过期时间，执行结束/取消/租约失效即作废）。无令牌、伪造或过期令牌返回 `401`/`403`。
- relay 收到 `POST {relayBaseUrl}/chat/completions` 时：**强制以冻结模型快照的 `model_id` 与 `parameters` 调用上游**（沙箱传入不同 `model` 返回 `422` 拒绝；`temperature` 等生成参数强制以快照覆盖，沙箱不可篡改）。上游地址只取快照 `endpointPolicy.baseUrl` 且须通过 `http/https` 与部署主机白名单校验（防 SSRF）。
- 响应为标准 OpenAI 兼容补全，并携带 `X-Paper-Agent-Model-Deployment-Id`、`X-Paper-Agent-Model-Mode`（阶段 1–5 为 `LOCAL_ENDPOINT`）、`X-Paper-Agent-Model-Provider`、`X-Paper-Agent-Model-Id`、`X-Paper-Agent-Revision-Status` 归因头；`usage` 由 relay 按执行累计供运行证据记录。统一模型端口请求/响应与 `FR-M4-07a` 一致，测试桩使用 `LOCAL_ENDPOINT` 指向桩地址，不新增 `modelMode` 第四枚举，也不注册 `/api/v1/model-gateway/**`（保持 `404`）。

## Agent 版本与知识库绑定

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/agents` | 状态、可选 `benchmarkSuiteId` 及分页游标 | 论文 Agent 的登记、发布和可用状态，包含已停用状态 |
| `POST /api/v1/admin/agents/{agentKey}/releases` | ES384 签名发布清单，含发布标识、制品摘要、契约版本、`signature` 和 `signingKeyId` | `201`，经契约检查的发布记录及运行能力 |
| `PUT /api/v1/admin/agents/{agentKey}/availability` | `enabled`、操作理由 | 启用或停用状态及操作记录 |
| `GET /api/v1/admin/agents/{agentKey}/corpora` | Agent 标识 | 当前绑定及默认知识库 |
| `PUT /api/v1/admin/agents/{agentKey}/corpora` | 绑定的 `corpusIds`、可选 `defaultCorpusId` | 校验后的绑定和默认库 |

首期由部署配置和平台数据库登记论文 Agent，维护台管理其发布、客户端入口启停和知识库绑定。登记或启用发布时，平台按清单中的 `signingKeyId` 从生效的主、备 P-384 公钥中选择对应公钥，并按上述契约验签，同时校验 AgentBundle、评测镜像摘要和制品版本兼容性。轮换时新旧公钥并存不少于一个许可周期。后续 Agent 沿用 `agentKey`、签名发布清单和镜像契约。本机提交须使用获准清单及有效的知识库绑定。未配置默认库时，请求显式选择 `corpusId`。提交不属于所选库或冻结修订的来源时返回 `422 CORPUS_SOURCE_MISMATCH`。

客户端获知停用或执行许可到期时，新任务返回 `AGENT_DISABLED` 或 `RELEASE_LEASE_EXPIRED`，对应尚未开始的任务标记为 `CANCELLED` 并记录原因。已经开始的任务按本机时限收尾。本机历史和云端报告仍可查，云端评测以其自身的冻结配置和授权为准。

## 知识库和语料修订管理

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/corpora` | 可选来源过滤条件 | 语料修订和生效状态 |
| `POST /api/v1/admin/corpora` | 名称、`adapterType`、经配置许可的来源引用 | `201`，新的 `corpusId` |
| `POST /api/v1/admin/corpora/{id}/revisions` | `gitSha` | 导入任务及其状态 |
| `PUT /api/v1/admin/corpora/{id}/active-revision` | 已校验的 `revisionId` | 生效的语料修订 |

## Benchmark 插件接入

Benchmark 面板经 DSH 本机 Host 访问下列平台管理接口。UI 发送声明过的业务操作及参数，Host 校验本机身份、按固定映射调用平台 HTTPS API，并持有账户会话及 CSRF 令牌。平台对每个 `/api/v1/admin/**` 调用独立校验角色。插件据此显示已登录状态、权限错误或重试入口。Windows 和 Linux 复用同一份接口，Docker 评测沙箱与内部存储留在云端容器网络。

## Benchmark 用例编写与审核

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-cases` | 分页及用例状态 | 用例业务记录及审核状态 |
| `POST /api/v1/admin/benchmark-cases` | `kind`、`corpusRevisionId`、`sourceIds`、`input`、`expectation`、`rubric` | `201`，首条不可变用例业务记录及其 `benchmarkCaseId` |
| `GET /api/v1/admin/benchmark-cases/{benchmarkCaseId}` | 用例业务记录 ID | 完整输入、预期、评分规则、来源和审核记录 |
| `PUT /api/v1/admin/benchmark-cases/{benchmarkCaseId}` | 完整草稿内容 | 保存后的草稿 |
| `POST /api/v1/admin/benchmark-cases/{benchmarkCaseId}/versions` | 基于已有用例创建新版本的内容 | `201`，新的不可变用例业务记录及新的 `benchmarkCaseId` |
| `POST /api/v1/admin/benchmark-cases/{benchmarkCaseId}/submit` | 用例业务记录 ID | `IN_REVIEW` |
| `PUT /api/v1/admin/benchmark-cases/{benchmarkCaseId}/review` | `decision`、`reason` | `APPROVED` 或 `CHANGES_REQUESTED` |

`kind` 为 `QA`、`CITATION_CHECK` 或 `TASK`（`CITATION_CHECK` 表示引用核查类问答）。问答预期记录参考要点和引用规则，执行预期记录产物类型、必填字段和通过条件。退回需记录理由。`benchmarkCaseId` 始终指向一条具体的不可变用例业务记录，以 `caseKey + versionNo` 标识；评测集和运行直接固定该 ID，不另设对外版本记录 ID。编辑草稿使用 `PUT`，编辑已审核记录返回 `409 CASE_VERSION_LOCKED`，修改已审核内容必须通过 `POST .../versions` 创建新业务记录。

## Benchmark 评测集与发布

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-suites` | 名称、用途及分页游标 | 评测集业务记录及发布状态 |
| `POST /api/v1/admin/benchmark-suites` | 名称和描述 | `201`，首条评测集业务记录及其 `benchmarkSuiteId` |
| `GET /api/v1/admin/benchmark-suites/{benchmarkSuiteId}` | 评测集业务记录 ID | 用途、成员及所引用的用例业务记录 |
| `PUT /api/v1/admin/benchmark-suites/{benchmarkSuiteId}` | 名称、描述和草稿成员 | 保存后的评测集草稿 |
| `POST /api/v1/admin/benchmark-suites/{benchmarkSuiteId}/versions` | 用途、`corpusRevisionId`、同一修订内有序的已审核 `benchmarkCaseId` | `201`，新的不可变评测集业务记录及新的 `benchmarkSuiteId` |

用途为普通回归、RSI 训练、RSI 验证或 RSI 独立测试。发布时拒绝空集合、重复成员或未经审核的用例记录。`benchmarkSuiteId` 指向一条具体的不可变评测集业务记录，以 `suiteKey + versionNo` 标识；运行、基线、趋势和 RSI 实验直接固定该 ID。新增成员或修改已发布清单时创建新业务记录。

## Benchmark 双入口

| 管理入口 | 接口 | 行为 |
| --- | --- | --- |
| 按 Agent 查看不同评测集 | `GET /api/v1/admin/benchmark-suites` 传 `agentKey`，`GET /api/v1/admin/benchmark-runs` 传 `agentKey`，可加 `benchmarkSuiteId`、`modelDeploymentId` 和可比作用域 | 返回兼容评测集与运行。各评测集、模型部署和可比作用域分别展示基线与指标。 |
| 按评测集查看运行与发布版本 | `GET /api/v1/admin/agents` 传 `benchmarkSuiteId`，`GET /api/v1/admin/benchmark-runs` 传 `benchmarkSuiteId`，可加 `modelDeploymentId` | 返回兼容的论文 Agent、模型部署和该评测集业务记录的运行，可选择两个同 Agent 或同目标模型的运行进行对照。接口按 `agentKey` 区分 Agent，为将来扩展保留维度。 |

两个入口共享运行详情、基线与对照接口。兼容筛选和提交校验使用相同的语料、版本、模型部署与能力规则。页面显示模型展示名称以及修订/指纹和可复现状态，不只显示内部 ID。

## 评测运行

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/agents/{agentKey}/releases` | Agent 标识 | 已登记版本及可运行状态 |
| `GET /api/v1/admin/benchmark-runs` | `agentKey`、`benchmarkSuiteId`、状态及分页游标 | 运行列表、进度计数和时间 |
| `POST /api/v1/admin/benchmark-runs` | `agentReleaseId`、`modelDeploymentId`、`benchmarkSuiteId`、`corpusRevisionId`、`runtimeProfile`、可选 `evaluatorVersionId` 及变化维度 | `202`，运行 ID、`comparisonScopeKey` 和状态 |
| `GET /api/v1/admin/benchmark-runs/{id}` | 运行 ID | 冻结配置（含模型名称、修订/指纹和可比作用域）、运行状态和各类结果计数 |
| `POST /api/v1/admin/benchmark-runs/{id}/cancel` | 运行 ID | 当前取消状态，已提交结果仍可查询 |
| `POST /api/v1/admin/benchmark-runs/{id}/rerun` | 原运行 ID | `202`，新运行 ID，关联原运行清单 |

运行状态为 `QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`FAILED`、`CANCELLING` 或 `CANCELLED`。前端可轮询运行详情更新进度。阶段 1 本地预览使用同一运行表单形状，发起评测时从演示模型列表选择模型，运行列表和结果详情展示模型名称与版本标识。提交校验 Agent 发布版本、目标模型部署、语料授权和评测集能力；组合不兼容时返回 `422 AGENT_SUITE_INCOMPATIBLE` 或 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。复跑所需的固定依赖缺失时返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE`，响应指出缺失的依赖。

**本批（R16 / `specs/008-benchmark-run-execution`）实施契约补充**（验收前为计划契约）：

- **字段与状态码兼容**：运行对象同时返回 `id` 与 `runId`（同值）、`benchmarkSuiteId`（列表项可附 `suiteVersionId` 同值别名）、`modelDeploymentId` 与模型展示字段（`modelLabel`/`modelName`、`modelId`、`revisionLabel`、`revisionStatus`、`modelFingerprint`）。`POST /benchmark-runs` 新建返回 `202`；同 `created_by + idempotencyKey`（请求体 `idempotencyKey` 或 `Idempotency-Key` 头）且 `request_digest` 相同幂等命中返回 `200` 与原 `runId`，同键异内容返回 `409 IDEMPOTENCY_CONFLICT`。
- **本批受理范围**：普通运行只接受 `status=PUBLISHED`（`version_no > 0`）且 `purpose='REGRESSION'` 的评测集，写入 `run_purpose='REGRESSION'`；`TRAIN`/`VAL`/`TEST`/`RSI_*` 用途评测集或携带非空 `candidateVersion`/`rsiExperimentId` 的请求返回 `422 AGENT_SUITE_INCOMPATIBLE`。`agentReleaseId` 对应发布须属于存在且启用中的 Agent（新提交要求 `agents.enabled=1`，停用返回 `422`）；`modelDeploymentId` 对应快照须 `enabled=true` 且 `modelMode='LOCAL_ENDPOINT'`，否则 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。`corpusRevisionId` 省略时取评测集冻结 `corpus_rev`，传入不一致返回 `422 CORPUS_SOURCE_MISMATCH`；创建时预检对应只读语料快照目录存在。`runtimeProfileDigest` 为归一化 `runtimeProfile` 的 64 位 SHA-256（非任意字符串），`evaluatorVersionId` 本批支持 `rules-v1`。
- **详情与派生口径**：`GET /benchmark-runs/{id}` 默认返回完整 `caseResults`（含 `resultId`、`benchmarkCaseId`、`verdict`/`autoVerdict` 五态、`score`、`durationMs`、`reason`、`evidence` 与复核审计字段），支持 `?includeResults=false` 只返回汇总供轮询。派生指标统一按本页「评测报告」节的唯一口径：`decidableCount = PASSED + FAILED`，`passRate = PASSED / decidableCount`（分母 0 为 `null`），`coverageRate = decidableCount / totalCount`，`outcomeCounts` 五键之和等于 `totalCount`。
- **取消与复跑细节**：`QUEUED` 取消直接 `CANCELLED`；`RUNNING` 取消进入 `CANCELLING`，保留已提交结果、未跑保持 `NOT_RUN`，Worker 确认或兜底超时（默认 30 秒）后转 `CANCELLED`；终态或 `CANCELLING` 重复 `cancel` 幂等返回 `200` 当前状态。复跑复制原 `frozen_manifest_json` 到新行并写 `rerun_of_run_id`，`agent_release_id`、模型、语料、用例快照与运行/评分配置不变；冻结制品、语料快照或镜像缺失返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并附 `missingDependencies`；Agent 入口后来停用本身不阻止历史冻结运行的复跑（与 SRS 7.4 场景 4 一致）。
- **最小复核与证据接口（打通本批状态机）**：`PUT /api/v1/admin/benchmark-runs/{id}/results/{resultId}/review` 请求 `{ verdict: "PASSED"|"FAILED", reason }`，仅接受 `PENDING_REVIEW` 行（否则 `409 INVALID_REVIEW_STATE`，并发只成功一次），写 `reviewed_*` 而保留 `auto_verdict` 与 `reason`；`REVIEW_REQUIRED` 下剩余 `PENDING_REVIEW` 归零时同事务转 `COMPLETED`。`GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` 校验归属后返回内联摘要或从 S3 读取原文。完整 `/report` 汇总报告页、基线设置、对照与图表接口仍由 R17/R18/R24 交付与验收。

## 评测报告、基线与回归对照

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-runs/{id}/report` | 运行 ID | 通过率、覆盖率、耗时、分母、异常计数及统计状态 |
| `GET /api/v1/admin/benchmark-runs/{id}/results` | 判定、用例类型及分页游标 | 逐例判定、耗时、理由及可访问的证据引用 |
| `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` | 结果与证据 ID | 经权限校验的回答、评分证据或产物 |
| `PUT /api/v1/admin/benchmark-runs/{id}/results/{resultId}/review` | 待复核结果的 `verdict` 与 `reason` | 已保存的人工判定及审计信息 |
| `GET /api/v1/admin/benchmark-baselines` | 可选 Agent、评测集业务记录 ID、`modelDeploymentId`、`runtimeProfileDigest` 与 `evaluatorVersionId` | 对应可比作用域的当前基线运行、`comparisonScopeKey` 及指定时间 |
| `PUT /api/v1/admin/benchmark-baselines/{agentKey}/suites/{benchmarkSuiteId}` | 已完成的 `runId`、`modelDeploymentId`、`runtimeProfileDigest` 与 `evaluatorVersionId`，且须匹配路径和运行清单 | 当前基线、`comparisonScopeKey` 和审计记录 |
| `GET /api/v1/admin/benchmark-comparisons` | `baselineRunId`、`candidateRunId`、可选差异类型及分页游标 | `fixedDimensions`、`variedDimension`、模型快照、可比性、条件差异、汇总和逐例改善、退化、持平或不可比结果 |

逐例判定为 `PASSED`、`FAILED`、`INFRA_ERROR`、`PENDING_REVIEW` 或 `NOT_RUN`。**可判定数固定为 `PASSED` 与 `FAILED` 之和，凡出现「已判定用例数」字样处一律等同此定义，不得改用其他分母。** 报告与趋势统一输出 `totalCount`（用例总数）、`decidableCount`（可判定数）、`passRate = PASSED / decidableCount`、`coverageRate = decidableCount / totalCount` 与 `outcomeCounts`（五态计数），比例取值 `0`–`1`，`decidableCount` 为 `0` 时两个比例均返回 `null` 而非 `0`。复核只接受待复核的记录，完成后的判定作为历史证据，并同步修正 `decidableCount`。首期常规 Agent 回归对照固定 `benchmarkSuiteId`、语料、目标模型部署、生成参数、运行配置、评分和评审模型，按 `benchmarkCaseId` 比较论文 Agent 的两个发布版本；模型对照固定 Agent、`benchmarkSuiteId`、运行配置与评分器，把目标模型部署作为唯一变化维度。条件或可判定用例集合有差异时返回差异详情，汇总通过率变化仅对可比运行提供，并把 Agent 改进与模型差异区分展示。

## Benchmark 图表数据

| 图表 | 数据接口 | 字段 |
| --- | --- | --- |
| 历史趋势 | `GET /api/v1/admin/benchmark-metrics/trend`，传 `agentKey`、`benchmarkSuiteId`、可选 `modelDeploymentId`、`comparisonScopeKey`、时间范围与分页游标 | 每个已完成运行的 `runId`、`completedAt`、`agentReleaseId`、`modelDeploymentId`、模型展示名称、修订/指纹状态、`comparisonScopeKey`、`passRate`、`coverageRate`、可判定数与总数。按完成时间排序。 |
| 运行结果分布 | 运行报告接口 | `outcomeCounts` 按五类逐例状态统计，合计等于同一报告的用例总数。 |
| 回归差异 | 版本对照接口 | `diffCounts` 包含改善、退化、持平、不可比总数，按整个对照计算。逐例分页和差异筛选不会改变总数。 |

比例使用 `0` 到 `1`。分母为零时比例返回 `null`。趋势中 `comparisonScopeKey` 不同的运行由前端分开呈现；模型对照可并排显示相同 Agent 与评测集下的不同模型序列，但不得连接成单一 Agent 改进曲线。三个接口沿用 Benchmark 管理权限。

## 回答评价与反馈审核

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `PUT /api/v1/feedback/{messageId}` | `deviceId`、`clientOpId`、本机回答 ID 对应的 `agentReleaseId` 和语料修订、`rating`、**必填的模型归因 `modelMode`／`modelProvider`／`modelId`**、确认共享的可选原因及证据 | 当前评价，以账号、来源设备和回答标识去重 |
| `GET /api/v1/admin/feedback` | 分页及审核状态 | 可审核反馈及授权范围内的证据，含该条回答的 `modelMode`／`modelProvider`／`modelId` |
| `POST /api/v1/admin/feedback/{id}/benchmark-case` | 脱敏后的输入、来源与验收条件 | 待审核用例及版本 ID |

React 通过本机 Host 保存和更新评价，Host 记录用户确认分享的范围，再向云端提交评价元数据。用户可以只提交评价和版本信息。客户端在共享原因或证据前展示将发送的内容。**模型归因三元组由客户端从 `local_message_meta` 取实际值强制提交，不信任 UI 传入**；缺失或与本机记录不一致时本机拒绝提交并返回 `422 INVALID_MODEL_ATTRIBUTION`。云端以账户、来源设备和回答标识定位当前评价，提交重试按设备及 `clientOpId` 去重。管理员只可读取许可范围内的证据，并在审核页区分「标准网关模型」与「用户自选非标模型」，避免把非标模型的失败计入同一条版本归因曲线。用户撤销共享时，平台将反馈置为 `REVOKED`、写入 `revokedAt`，不再返回 `evidence_excerpt`，本机原始记录保留。

## RSI 实验与 Agent 版本采用

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/v1/admin/rsi-experiments` | 基线发布 `baseReleaseId`、固定的目标 `targetModelDeploymentId`、运行配置 `runtimeProfile`、评分器 `evaluatorVersionId`、训练集 `trainSuiteId`、验证集 `valSuiteId`、独立测试集 `testSuiteId`、`targetScope`（`{ prompt, skills[] }`）、`budget`（`maxRounds`、`caseExecutionLimit`、`evaluationRuns?`、`elapsedWallMs?`）、可选 `policyId`（默认 `policy.paper-wikiskill`）、`reflectionEnabled`（默认 `true`）、`regressionTolerance`（默认 `0`）、`guardCaseIds`（默认 `[]`）、`idempotencyKey` | 新建 `202`（幂等命中 `200`）实验 ID 与状态。三集用途严格为 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 且逻辑 `caseKey` 跨集互斥（含同 `caseKey` 不同版本跨集），违反返回 `422 AGENT_SUITE_INCOMPATIBLE` 或 `422 RSI_SUITE_OVERLAP` 并列出重复项；预算不足最低硬预留（基线验证 + 至少 1 轮 + `2 × RSI_TEST`）返回 `422 RSI_BUDGET_INSUFFICIENT`；目标模型不可用返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。详见 [009 规格](../../../../../specs/009-rsi-splits-evidence-isolation/spec.md) |
| `GET /api/v1/admin/rsi-experiments` | 分页及实验状态 | 实验记录、当前轮次和状态 |
| `GET /api/v1/admin/rsi-experiments/{id}` | 实验 ID | 冻结目标模型与评分条件、优化器资源、`policyId`、预算与用量、执行状态、采用状态、迭代记录（含 `candidateDiff` 与 `selectorReason` 四项判定）、`selectedRoundNo`/`selectedCandidate` 及独立测试对照 `independentTest`（字段随 R06 交付，见 [009](../../../../../specs/009-rsi-splits-evidence-isolation/spec.md) 与 [011](../../../../../specs/011-rsi-multiround-independent-test/spec.md)） |
| `POST /api/v1/admin/rsi-experiments/{id}/cancel` | 实验 ID、中止理由 | `CANCELLING` 或 `CANCELLED`，附已跑轮次、候选与证据的保留说明；中断后不自动续跑 |
| `PUT /api/v1/admin/agents/{agentKey}/active-release` | 通过发布检查的 `releaseId` 及理由 | 新会话的签名发布版本及操作记录，客户端刷新并完成验签后生效 |

实验分别保存执行状态（`executionStatus`：`QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED`、`FAILED`）和采用状态（`adoptionStatus`：`NONE`、`CANDIDATE_READY`、`ADOPTED`、`ROLLED_BACK`、`SUPERSEDED`）；响应中同时返回 `executionStatus`、`adoptionStatus` 与 `status`，`status` 的派生规则固定为 `adoptionStatus == 'NONE' ? executionStatus : adoptionStatus`（未进入采用阶段即 `adoptionStatus == 'NONE'` 时取执行状态）。R04–R06 离线阶段不会产生 `ADOPTED`/`ROLLED_BACK`/`SUPERSEDED`。

创建实验时，改动范围限于 Target 授权的论文 Agent 行为 Prompt 和指定 Skill，可选择其中一类或两类。目标模型部署、生成参数、运行配置、评分器和评审模型在实验创建时冻结，同一实验的父版本、候选、验证和独立测试不得切换这些条件。Proposer、Reflection 或其他优化器模型记录为实验资源，不替代目标模型。候选差异随迭代记录查询。执行状态为 `QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED`、`FAILED`；晋级判定须同时满足可比、覆盖率不降、原通过题零退化与通过率严格提高，结论写入每轮的 `selectorReason`。[首期优化范围](../../design.md#首期优化范围)

**R06 已交付字段（`/api/v1/admin/rsi-experiments/{id}` 详情）**：`rounds[i]` 返回 `roundNo`、`status`、`parentVersion`、`candidateVersion`、`bundleDigest`、`candidateDiff`、`selectorReason`（含 `accepted`/`reasonCode`/`comparable`/`coverageNotDecreased`/`zeroRegression`/`passRateImproved`/`regressedCaseIds`）、`selectorReasonCode`、`memoryVersion`、`reflectionVersion`、`trainRun` 与 `valComparison`；`independentTest` 返回 `h0`/`ht`（各含 `runId`、`status`、`passRate`、`coverageRate`、`outcomeCounts`）、`testDelta`（百分点，2 位小数）、`valDelta`、`testIncomplete`、`warning`、`hTEqualsH0`、`finalCandidateVersion`、`selectedRoundNo` 与逐例 `cases`（`benchmarkCaseId`/`caseKey`/`h0Verdict`/`htVerdict`/`change`）。`testIncomplete=true` 时 `testDelta` 为 `null`；`hTEqualsH0=true` 时 `testDelta=0.0` 且 `h0.runId == ht.runId`（共享同一 `RSI_TEST` 运行）。`status` 派生规则不变。内部 `GET /internal/v1/rsi/experiments/{id}` 对 `RSI_RUNNER` 额外返回只读 `rounds`（`RSI_OPTIMIZER` 仍只看到裁剪后的基线/预算/状态字段）。

离线 RSI 实验执行链还使用内部接口前缀 `/internal/v1/rsi/**`（不经 DSH 维护台 Host 代理，使用 HMAC 签名的 `rsitok` 令牌鉴权，`role` 分为 `RSI_RUNNER` 与 `RSI_OPTIMIZER`）：实验上下文与队列查询、内部运行受理（服务端按实验反推 `run_purpose` 并校验候选归属）、选择器只读比较视图 `/comparison`、按 `experimentId + runPurpose` 强鉴权的证据读取（优化器仅可读所属实验 `RSI_TRAIN`，越权返回 `403 FORBIDDEN`）、候选 Bundle 上传 `/bundles` 以及轮次与独立测试收尾 `/rounds/persist`、`/finalize`。接口字段、状态守卫和错误码详见 Spec Kit 规格：[009（R04）](../../../../../specs/009-rsi-splits-evidence-isolation/spec.md)、[010（R05）](../../../../../specs/010-rsi-candidate-evaluation/spec.md)、[011（R06）](../../../../../specs/011-rsi-multiround-independent-test/spec.md)。RSI 实验选择策略的方法标识 `policyId` 贯穿实验与报告，后续接入 Harness²、GEPA 时只替换 Recipe/Policy 绑定，复用同一套内部评测受理与权限边界。

本机 Host 与云端执行流见[本机和云端接口设计](../../design.md#本机和云端接口)。接口对应的表、字段和关系见[数据库设计](../../../../../docs/design/database-design.md)。整体验收后，将本章归并至 `openspec/development/agent-access/api.md`，并按验收通过的实现更新端口与接口契约。
