# Feature Specification · 模型部署可比作用域、统一模型端口与受控模型通道

**Feature Directory** `specs/007-model-deployment-scope`

**Created** 2026-12-24

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R23`（对应父任务 `4.0`、`1.7` 的模型端口契约部分）

**前置与关联** 前置：R07 基础后端（`specs/003-platform-backend/spec.md`，已落地 H2 部分）与 R15（`specs/004-benchmark-cases-suites/spec.md`，已验证），真实 MySQL 环境见 [005](../005-mysql-compose-deploy/spec.md)。下游消费方：[006 沙箱隔离](../006-docker-sandbox-isolation/spec.md)（沙箱调用受控模型通道）、[008 评测运行](../008-benchmark-run-execution/spec.md)（生成 `comparisonScopeKey`、模型快照入清单与风险展示）。

**关联阅读** 人类友好阅读版：[评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](../../docs/requirements/EVAL_RUN_AND_MYSQL_SPEC_human_readable.md)

## 1. 背景

R07 已经实现了 `model_deployments` 的列表、登记和详情接口，但有三个缺口会直接卡住「评测运行执行链」：

1. **可比作用域还没闭环**：`POST /benchmark-runs`（`api.md`）要求返回 `comparisonScopeKey`，提交时要校验 `runtimeProfile` 并算出 `runtimeProfileDigest` 和 `evaluatorVersionId`；模型快照是否可用（`enabled`、`MODEL_DEPLOYMENT_UNAVAILABLE`）、`UNPINNED` 风险如何写进冻结清单与详情，都还没形成可执行契约。而 `breakdown.md` 明确把 R23 列为 R16 的前置子需求。
2. **`UNPINNED` 指纹与既有契约不一致**：父规格（`benchmark-evaluation`「模型部署与可比组」场景「登记无法固定修订的模型」）与 `api.md` 要求「无法确认部署修订时仍保存模型配置指纹，并标记 `revisionStatus=UNPINNED`」；但现有 `ModelDeploymentService.java` 在 `UNPINNED` 时把 `fingerprint` 直接写成 `null`。这会导致 `UNPINNED` 模型换了个参数配置后在界面上连区分配置版本的指纹都没有。
3. **「沙箱禁外网」与「调用模型 API」看似矛盾**：沙箱物理上不能出公网（006 已约束），但阶段 1–5 模型端点（OpenAI 兼容本机端点或测试桩）跑在沙箱外。必须有一个由执行器/平台控制的「受控模型通道」：沙箱只跟通道说话，通道只按冻结快照里锁定的模型和生成参数去调用上游，既不放任沙箱乱连，也不提前引入阶段 6 的平台模型网关（`/api/v1/model-gateway/**` 保持未注册、`404`）。

## 2. 范围

### 2.1 本批交付

- **模型快照不可变与指纹修正**：
  - `modelMode` 仅允许 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK` 三个值；其他取值（含试图新增 `TEST_STUB` 之类第四枚举）返回 `422 INVALID_MODEL_DEPLOYMENT`。自动化测试桩一律以 `modelMode=LOCAL_ENDPOINT` 登记，`provider` 使用明确供应方标识（如 `stub` 或 `openai-compatible`），真实端点地址记在 `endpointPolicy` 中。
  - 所有快照（含 `UNPINNED`）都在创建时计算并保存非空 `modelFingerprint`：对规范化 JSON `{ modelMode, provider, modelId, revisionLabel, parameters, endpointPolicy }`（沿用现有 `CanonicalJson` 规范化规则）做 SHA-256 得到 64 位小写十六进制字符串。`UNPINNED` 只改变 `revisionStatus` 和风险提示，不再把 `fingerprint` 置空；`revisionLabel` 缺省归一化为 `"UNPINNED"`。
  - `revisionStatus` 判定规则保持并明确：请求提供了非空权重/部署修订标签（非 `UNPINNED`）或显式确认固定修订标识时为 `PINNED`；仅知道模型别名、无法固定修订时为 `UNPINNED`。`modelFingerprint` 标识的是「配置快照内容」，不等于「模型权重哈希」，在 API 语义说明与界面提示中区分二者，避免误导。
  - 快照一经创建不可修改：不新增修改快照字段的 `PUT`/`PATCH` 业务接口；对已有 ID 重复 `POST` 返回 `409 MODEL_DEPLOYMENT_ALREADY_EXISTS`；调用方改变 `parameters` 或 `endpointPolicy` 时需用新 ID 创建新行，旧快照内容保持不变。
  - 列表与详情返回补充可读别名或解析后的展示字段，保持兼容现有字段：保留 `id`、`parametersJson`、`endpointPolicyJson` 不破坏旧调用方，同时返回 `modelDeploymentId`（与 `id` 同值）、解析后的 `parameters` 与 `endpointPolicy` JSON 对象（解析失败时不应发生，写入时已校验 JSON 合法性）。引用该快照的运行数（`usageCount` 可选）如有计算，按 `benchmark_runs.model_deployment_id` 统计，不新增表。
- **统一模型端口契约（Task 1.7 / FR-M4-07a 的评测侧实现）**：
  - 定义与上游实现解耦的统一模型端口接口（逻辑契约）：输入 `{ messages: [{role, content}], parameters, idempotencyKey, modelDeployment }`（或已解析快照），输出 `{ content, usage: { promptTokens, completionTokens, totalTokens }, attribution: { modelDeploymentId, modelMode, modelProvider, modelId, revisionLabel, revisionStatus, modelFingerprint } }`。
  - 本批交付 `LOCAL_ENDPOINT` 提供方实现：调用 OpenAI 兼容的 `/v1/chat/completions`（非流式或流式聚合成完整结果，评测沙箱默认使用非流式以减少超时复杂度；若支持流式，流尾 `usage` 块需正确归并），把上游返回的 `model`、端点响应头或配置修订信息与快照核对/记录；上游不可达、非 2xx、响应非合法 JSON 或超时统一映射为稳定的模型通道错误（如 `MODEL_ENDPOINT_UNAVAILABLE` / `MODEL_UPSTREAM_TIMEOUT`），供上层判为 `INFRA_ERROR`，绝不把上游报错文本当作模型回答去判分。
  - 上游 URL 安全（防 SSRF 与防乱指）：模型端点地址只允许从已登记快照的 `endpointPolicy.baseUrl`（或服务端白名单配置）读取，**只接受 `http`/`https` scheme**，且主机部分必须落在部署配置允许的主机白名单内（默认允许 `127.0.0.1`、`localhost`、`host.docker.internal` 以及部署环境显式配置的模型服务主机/IP，如 Compose 内测试桩服务名 `model-stub`；拒绝任意外部公网域名、拒绝 `file://`/`gopher://` 等非 HTTP 协议）。`PLATFORM_GATEWAY` 在阶段 1–5 尚未启用：本批评测执行链只受理 `modelMode=LOCAL_ENDPOINT` 的模型快照，传入 `PLATFORM_GATEWAY` 或 `BYOK` 快照用于云端沙箱运行时按「模型部署与当前运行模式不兼容」处理（`422 MODEL_DEPLOYMENT_UNAVAILABLE`，详见 008）。
  - 阶段 6 网关边界不变：本批**不注册** `/api/v1/model-gateway/**` 路由（访问仍返回 `404`），不做配额扣减与模式切换 UI，不建 `model_quota_usage` 表。
- **沙箱受控模型通道（Model Relay，供 006 沙箱使用）**：
  - 由执行器侧（或 Compose 中受执行器控制的独立 relay 进程/容器）提供 OpenAI 兼容入口（如 `POST /v1/chat/completions`），**只监听沙箱专用内部网络 `sandbox-net` 内的地址**，不向宿主机公网/外部发布端口，也不允许沙箱绕过它直连上游。
  - 令牌与运行绑定：每个沙箱执行（或每个运行，取更细粒度——按单次沙箱执行下发）生成高熵随机 `channelToken`，与 `{ executionId 或 runId, modelDeploymentId, epoch, expiresAt }` 绑定，保存在执行器内存或短期协调存储中（过期或沙箱执行结束后立即失效）。无令牌、错误令牌、过期令牌、运行已取消/租约已过期时请求返回 `401` 或 `403`。
  - **模型与生成参数强制锁定（防沙箱篡改）**：relay 收到沙箱请求后，**强制使用冻结快照中的 `model_id` 与 `parameters`（如 `temperature`、`top_p`、`max_tokens`）作为上游请求参数**；沙箱请求体里的 `model`、`temperature` 等字段不得覆盖冻结值（忽略或校验不一致直接拒绝——采用「以冻结值强制覆盖，模型名不一致返回 `422` 拒绝」策略，确保沙箱无法偷换模型或改温度刷分）。`messages` 由沙箱正常传入（这是题目与 Agent 的正常输入）。
  - 归因与用量返回：relay 返回给沙箱标准 OpenAI 兼容响应，同时在响应头回传归因（`X-Paper-Agent-Model-Deployment-Id`、`X-Paper-Agent-Model-Mode`、`X-Paper-Agent-Model-Provider`、`X-Paper-Agent-Model-Id`、`X-Paper-Agent-Revision-Status`）供 DSH/执行器记录；relay 侧按调用累加本次执行的 `usage`（token 数）和调用次数，供 008 写入结果或运行证据统计。日志只记录元数据（token 数、耗时、状态码、`runId`、`modelDeploymentId`）与必要的排错摘要，不打印 API Key，不在 info 级日志批量落盘完整对话正文。
- **`runtimeProfile` 规范化与 `runtimeProfileDigest`**：
  - `runtimeProfile` 逻辑结构：`{ dshVersion: "0.2.2-rc.5", cpus: number, memoryMb: number, wallTimeoutSeconds: { default: number, byCaseType?: {...} } 或 seconds, toolPolicyVersion: "restricted-tools-v1", networkPolicy: "ISOLATED", sandboxMaxConcurrent: number }`（具体字段命名在 plan 固定为单一 Schema，以下为语义约束）。
  - 缺省值：用户未传 `runtimeProfile` 时使用平台默认运行 profile（`dshVersion=0.2.2-rc.5`、`cpus=4.0`、`memoryMb=4096`、`wallTimeoutSeconds` 默认 `600` 且支持 `QA`/`TASK` 覆盖为 `300/600/900`、`toolPolicyVersion=restricted-tools-v1`、`networkPolicy=ISOLATED`）。
  - 合法性校验：沙箱内存上限 `memoryMb` 默认不超过 `8192`，CPU 默认不超过 `4.0`（超过部署允许的硬上限返回 `422 INVALID_RUNTIME_PROFILE`），墙钟时间在允许区间内（`30`–`1800` 秒）。
  - `runtimeProfileDigest`：对归一化后的完整 `runtimeProfile`（补齐默认值后）按 `CanonicalJson` 规范化计算 SHA-256（64 位十六进制），写入 `benchmark_runs.runtime_profile_digest`（`VARCHAR(64)` 正好容纳）。键顺序不同但语义相同的 `runtimeProfile` 必须得到同一 digest；任何超时、限额、工具策略字段不同则 digest 必须不同。
- **评分器/规则版本 `evaluatorVersionId`**：
  - 本批确定性规则评分器版本标识默认 `rules-v1`（存入 `benchmark_runs.evaluator_version`，`VARCHAR(64)`）；请求传入未在平台支持列表内的 `evaluatorVersionId` 时返回 `422` 明确错误，防止拿一个名字冒充不同判分逻辑。若未来引入评审模型参与离线一致性实验，`evaluatorVersionId` 必须包含评审模型快照标识，且其分数不得直接充当 DEC-04 正式通过率。
- **可比作用域 `comparisonScope` 与 `comparisonScopeKey`**：
  - 每次运行在冻结清单和查询响应中返回 `comparisonScope` 对象，包含 5 个固定维度字段：`agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`runtimeProfileDigest`、`evaluatorVersion`（与 `benchmark_baselines` 五字段主键 `(agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version)` 一一对应；注意 `benchmark_baselines` 表中列名为 `suite_id`/`evaluator_version`，API 中同时提供 `benchmarkSuiteId` 等价别名或文档明确对应关系）。
  - `comparisonScopeKey`：对上述五字段规范化 JSON 计算 SHA-256（或确定性可读前缀加哈希）得到的稳定字符串，同一五元组必得同一 key；与 `database-design.md` 439 行「前端 `agentKey::suiteVersionId::modelDeploymentId` 简写在默认 runtime/evaluator 下对应」保持兼容说明：默认 digest 与默认 `rules-v1` 时五元组唯一确定该简写。
  - 同时返回模型快照的风险与展示摘要：`modelLabel`（`displayName`）、`modelId`、`modelProvider`、`modelMode`、`revisionLabel`、`revisionStatus`、`modelFingerprint`，`UNPINNED` 时另返回或蕴含明确的 `unpinnedWarning`（布尔或提示文案），保证运行列表与详情无需再次拼装就能展示「不可完全复现」提示。

### 2.2 本批暂不包含

- 平台模型网关 `/api/v1/model-gateway/**`、按人配额与 `429`、账号/Agent 停用网关秒级熔断、三模式切换 UI（阶段 6 / R22）。
- 本机用户问答页面接入统一模型端口与 `local_message_meta` 落库（本机问答 R12 范围；本批把端口接口与评测链受控通道做成同一契约实现，本机侧后续直接复用，不重写签名）。
- BYOK 白名单服务商 Key 管理与本机凭据库（R12/阶段 6 相关部分）。
- LLM-as-Judge 评审模型打分进入正式通过率（DEC-04 禁止；本批评分器只用确定性规则，见 008）。
- RSI 优化器（Proposer/Reflection）模型资源接入与多轮实验归因（R05/R06；本批保留 `evaluatorVersion` 与模型归因字段分离的契约，不实现 RSI 编排）。

## 3. 接口契约（增量与修订）

沿用现有基路径与错误格式（`application/problem+json`，含 `status`、`code`、`title`、`requestId`），管理接口仍需管理员权限（未认证 `401`、非管理员 `403`）：

| 方法与路径 | 状态 | 变更说明 |
| --- | --- | --- |
| `GET /api/v1/admin/model-deployments` | 修订返回 | 保留现有筛选参数 `modelMode`、`provider`、`enabled`、`revisionStatus`；返回项补充 `modelDeploymentId`、解析后的 `parameters`/`endpointPolicy` 对象（保留原字段不删） |
| `POST /api/v1/admin/model-deployments` | 修订行为 | `modelMode` 校验三枚举；`UNPINNED` 也生成非空 `modelFingerprint`；`endpointPolicy.baseUrl` 做协议与主机白名单校验，非法返回 `422 INVALID_MODEL_DEPLOYMENT` |
| `GET /api/v1/admin/model-deployments/{id}` | 修订返回 | 同列表项字段补齐；未知 ID 返回 `404`（保持既有错误码行为） |

受控模型通道对沙箱暴露的接口（不属于 `/api/v1/admin/**`，不挂在管理拦截器下，只监听 `sandbox-net`）：

| 方法与路径 | 鉴权 | 请求与响应 |
| --- | --- | --- |
| `POST {relayBaseUrl}/chat/completions` | `Authorization: Bearer <channelToken>` | 请求体含 `messages` 与可选 `model`/生成参数；服务端强制按令牌绑定的模型快照注入 `model` 与冻结生成参数，向上游 `LOCAL_ENDPOINT` 发起调用；返回 OpenAI 兼容 `choices`/`usage` 及 `X-Paper-Agent-*` 归因响应头 |
| `GET {relayBaseUrl}/models`（可选） | 同上 | 仅返回当前令牌绑定的唯一冻结模型信息，不泄露平台全部模型列表 |

## 4. 功能需求与验收

- **FR-001 三枚举与不可变快照**：`modelMode` 传 `TEST_STUB` 或空值返回 `422 INVALID_MODEL_DEPLOYMENT`；传 `LOCAL_ENDPOINT` 且 `baseUrl` 为 `file:///etc/passwd` 或非白名单主机返回 `422`；相同字段换不同 ID 创建生成不同行，对同一 ID 重复创建返回 `409`；旧 ID 查询结果永远不变。
- **FR-002 `UNPINNED` 也有配置指纹且带风险提示**：登记只含模型别名（无固定修订）的 `LOCAL_ENDPOINT` 模型，返回 `revisionStatus=UNPINNED` 且 `modelFingerprint` 为非空 64 位哈希；两次相同配置得到相同指纹，`parameters` 改一个字段（`temperature: 0.2` → `0.5`）后指纹改变；`PINNED` 快照携带非空 `revisionLabel` 与指纹。
- **FR-003 统一模型端口实现切换零业务改动**：上层通过统一模型端口接口发起一次补全请求，先把提供方指向本地 OpenAI 兼容测试桩 A 端口，再指向另一测试桩 B 端口（作为不同 `modelDeployment` 快照），请求/响应字段结构、`usage` 和 `attribution` 五元组字段名完全不变，返回的 `modelDeploymentId` 与各自快照一致。阶段 1–5 全程不请求 `/api/v1/model-gateway/**`（实测该路径 `404`）。
- **FR-004 受控模型通道鉴权与防篡改**：
  - 无 `channelToken`、伪造 token、已过期 token、沙箱执行结束后继续用旧 token → relay 返回 `401`/`403`，上游测试桩收不到请求；
  - 有效 token 但沙箱在请求体里把 `model` 改成另一个型号、把 `temperature` 改成 `1.5` → 请求被拒绝（`model` 不一致返回 `422` 或等价明确错误）或严格按冻结值发出（按规格选定「`model` 不一致拒绝、生成参数强制以冻结快照覆盖」并在自动化测试中固定断言：上游收到的 `model` 与 `temperature` 恒等于冻结快照值）；
  - 沙箱直接访问外网模型 URL 失败（006 网络断言），经 relay 访问正常，且响应携带正确的 `X-Paper-Agent-Model-*` 归因头，`usage` 计数累加正确。
- **FR-005 上游故障正确归类**：测试桩模拟连接拒绝、HTTP 500、响应超时（超过通道超时配置）三种情况，统一模型端口/relay 都返回明确的模型通道错误与耗时信息，不产生伪造的补全文本，不泄露任何凭据；上层据此把用例判为 `INFRA_ERROR`（与 008 联合验证）。
- **FR-006 `runtimeProfileDigest` 与可比作用域稳定**：
  - 同一 `runtimeProfile` 字段顺序打乱、显式传入的值等于默认值时，算出的 `runtimeProfileDigest` 相同；
  - 修改 `cpus`、`memoryMb`、`wallTimeoutSeconds` 或 `toolPolicyVersion` 任一字段，digest 改变；
  - 同一五元组 `(agentKey, benchmarkSuiteId, modelDeploymentId, runtimeProfileDigest, evaluatorVersion)` 得到同一 `comparisonScopeKey`；更换 `modelDeploymentId` 或 `runtimeProfile` 后 `comparisonScopeKey` 改变，可用于 008 防止跨作用域混算基线。
- **FR-007 模型快照可用性查询**：`enabled=false` 的模型快照在管理列表仍可按 `enabled=false` 查到，详情仍可查；当运行提交逻辑请求「可用于新云端评测的快照」时返回明确不可用原因（008 转为 `422 MODEL_DEPLOYMENT_UNAVAILABLE`）。本批支持 `LOCAL_ENDPOINT` 快照用于云端评测，其他模式快照给出明确模式不支持错误。

## 5. 验收场景

### UC-01 登记别名模型并验证指纹与风险提示

- **Given** 管理员已认证，
- **When** `POST /api/v1/admin/model-deployments` 提交 `{ modelMode: "LOCAL_ENDPOINT", provider: "local-openai", modelId: "my-alias", displayName: "本地别名模型", endpointPolicy: { baseUrl: "http://model-stub:18099/v1" }, parameters: { temperature: 0 } }`（不提供固定修订），随后改 `temperature: 0.3` 换一个新 ID 再提交一次，
- **Then** 两次都返回 `201`，`revisionStatus` 均为 `UNPINNED`，两次 `modelFingerprint` 均非空且不相同；返回与查询结果带有供界面展示的不可完全复现风险标识；把 `modelMode` 改为 `TEST_STUB` 提交返回 `422`。

### UC-02 沙箱经专用电话线调用模型但不能偷换模型

- **Given** 007 的 relay 已在 `sandbox-net` 内启动，上游测试桩配置在快照 `endpointPolicy` 中，已下发绑定快照 `modelId="frozen-model"`、`temperature=0` 的有效 `channelToken`；沙箱运行在只接 `sandbox-net` 的受限容器内，
- **When** 沙箱内进程：① 用正确 token 正常请求 `messages`；② 请求体写 `model="other-model"` 或 `temperature=1.5`；③ 不带 token 直接请求 relay；④ 直接 curl 公网或上游真实地址，
- **Then** ① 成功且测试桩收到的 `model` 为 `frozen-model`、`temperature` 为 `0`，响应头含正确归因；② 被明确拒绝或按冻结值严格覆盖（断言上游收到的值绝不为篡改值）；③ 返回 `401`/`403`；④ 网络连接失败（与 006 联测）。

### UC-03 运行 profile 与可比作用域计算

- **Given** 调用方构造两个语义相同但 JSON 键顺序不同的 `runtimeProfile`，以及一个仅 `memoryMb` 从 `4096` 改为 `8192` 的第三个 `runtimeProfile`，
- **When** 分别计算 `runtimeProfileDigest` 与包含它们的 `comparisonScopeKey`，
- **Then** 前两者 `runtimeProfileDigest` 和 `comparisonScopeKey` 完全一致，第三者两者都不同；默认值补齐后 `runtime_profile_digest` 长度为 `64` 且可写入 `VARCHAR(64)`。

### UC-04 上游宕机不产出假答案

- **Given** 某 `LOCAL_ENDPOINT` 快照指向一个会返回 HTTP 500 和另一种会 sleep 超过超时时间的测试桩端点，
- **When** 统一模型端口分别对这两个端点发起调用，
- **Then** 两次均在各自超时预算内返回明确的上游错误类型与错误码，响应结构不伪装成正常模型补全，日志中不含任何密钥。

## 6. 成功标准

- **SC-001**：`model-deployments` 与统一模型端口的自动化测试覆盖上述全部 `FR-001`～`FR-007`，`mvn -f services/benchmark-platform/pom.xml verify` 在 WSL JDK 21 + Maven 3.9 下通过。
- **SC-002**：`UNPINNED` 与 `PINNED` 两类快照的 `modelFingerprint` 非空率 `100%`；不同生成参数快照的指纹碰撞数为 `0`。
- **SC-003**：受控模型通道在错误 token、过期 token、`model` 篡改请求下的拦截率 `100%`；全部测试过程中上游收到的 `model` 与冻结生成参数被篡改成功的次数为 `0`。
- **SC-004**：`GET /api/v1/model-gateway/chat/completions` 或 `POST` 该前缀下路径在阶段 1–5 保持 `404`（未注册）。

## 7. 假设与部署说明（WSL 环境）

- **测试桩与真实端点**：WSL 当前未运行 Ollama（`ollama.service` inactive，未监听 `11434`）。本批自动化验收使用随测试或 Compose 启动的 OpenAI 兼容测试桩（作为普通 `LOCAL_ENDPOINT` 快照登记，`endpointPolicy.baseUrl` 指向该桩）；若验收时用户在 WSL 启动本地模型服务并监听回环 `127.0.0.1`，relay 访问它走 `host.docker.internal`（`host-gateway`）映射到 WSL 网关——要求本地服务监听地址对容器网关可达（仅监听 `127.0.0.1` 的宿主进程在 Docker bridge 下默认不接受来自容器网关 IP 的连接，plan/实施时需说明这一点：测试桩可跑在 Compose 网络内或使用 `network_mode` 可达的配置，真实本机服务需按其绑定地址配置白名单）。规格层只保证：**无论上游是测试桩还是真实本机端点，沙箱看到的 relay 地址、端口契约与归因字段完全一致**。
- **测试桩不产生第四枚举**：测试桩快照 `modelMode` 固定 `LOCAL_ENDPOINT`，`revisionStatus` 可为 `PINNED`（把桩的版本标识写进 `revisionLabel`，如 `stub-v1`）或 `UNPINNED`，两种都在验收中覆盖。
- **默认值不是拍死硬件**：`cpus=4.0`、`memoryMb=4096`、`wallTimeoutSeconds` 默认 `600` 是可被服务端配置收紧的默认值，不代表允许超过宿主机物理资源；008 在创建运行时读取服务端上限做二次校验。
