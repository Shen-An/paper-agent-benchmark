# Phase 1 Data Model · 007 模型部署可比作用域与受控模型通道

本文件是字段约束的唯一规范来源；`tasks.md` 通过 `data-model.md` + `Entity.field` 引用。`model-channel` 全量实体位于包 `org.paperagent.model`。

## 1. ModelSnapshot（不可变模型配置快照）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ModelSnapshot.id` | `String` | 非空；与 `modelDeploymentId()` 同值；创建后永不修改（不提供 PUT/PATCH） |
| `ModelSnapshot.displayName` | `String` | 可空；缺省展示用 `modelId` |
| `ModelSnapshot.provider` | `String` | 非空；参与指纹与归因头 |
| `ModelSnapshot.modelId` | `String` | 非空；上游请求与 relay 锁定的唯一模型标识 |
| `ModelSnapshot.modelMode` | `String` | 仅允许 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK`（见 `ModelEndpointValidator.SUPPORTED_MODEL_MODES`）；其他（含 `TEST_STUB`、null、空）→ `422 INVALID_MODEL_DEPLOYMENT` |
| `ModelSnapshot.revisionLabel` | `String` | 构造时 null/blank 归一化为 `"UNPINNED"`；非空非 `UNPINNED` 表示固定修订标识 |
| `ModelSnapshot.revisionStatus` | `String` | `PINNED` 或 `UNPINNED`；提供非空非 `UNPINNED` 的 `revisionLabel`（或显式确认固定修订标识）→ `PINNED`，否则 `UNPINNED` |
| `ModelSnapshot.modelFingerprint` | `String` | **所有快照（含 `UNPINNED`）必为非空 64 位小写 hex**；由 `ModelFingerprint.compute` 对规范化 JSON `{modelMode, provider, modelId, revisionLabel, parameters, endpointPolicy}` 计算 SHA-256；标识配置快照内容，不等同于权重哈希 |
| `ModelSnapshot.parameters` | `Map<String,Object>` | null → `Map.of()` 并 `Map.copyOf` 不可变拷贝；生成参数白名单键见 `ModelCompletionRequest` |
| `ModelSnapshot.endpointPolicy` | `Map<String,Object>` | null → `Map.of()` 并 `Map.copyOf` 不可变拷贝；`endpointPolicy.baseUrl` 见 `ModelEndpointValidator.validateBaseUrl`，可含非日志输出的 `apiKey` |
| `ModelSnapshot.enabled` | `boolean` | 仅 `enabled=true` 可用于云端评测；停用仍在管理列表/详情可见 |

派生只读方法：`modelDeploymentId()` = `id`；`baseUrl()` = `endpointPolicy.get("baseUrl")` 字符串或 null；`attribution()` 返回固定 7 键 Map（`modelDeploymentId`、`modelMode`、`modelProvider`、`modelId`、`revisionLabel`、`revisionStatus`、`modelFingerprint`）。

## 2. ModelEndpointValidator（安全约束）

| 字段/常量 | 约束 |
| --- | --- |
| `ModelEndpointValidator.SUPPORTED_MODEL_MODES` | 精确 3 值：`PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK` |
| `ModelEndpointValidator.DEFAULT_ALLOWED_HOSTS` | `127.0.0.1`、`localhost`、`host.docker.internal`（host 统一小写、去 IPv6 方括号） |
| `ModelEndpointValidator.effectiveAllowedHosts` | 默认集合 ∪ 额外白名单（忽略 blank、trim、转小写）的不可变集合；配置源 `paper-agent.model.allowed-hosts` / `PAPER_AGENT_MODEL_ALLOWED_HOSTS`，Wave 2a 默认额外放行 `model-stub` |
| `ModelEndpointValidator.validateBaseUrl` | URI 可解析；scheme 仅 `http`/`https`（忽略大小写）；`getUserInfo()==null`；`getHost()` 非空且非 ASCII host 拒绝；host 与白名单**精确相等**（严禁 `endsWith`）；失败 → `422 INVALID_MODEL_DEPLOYMENT` |
| `ModelEndpointValidator.requireUsableForCloudRun` | snapshot null 或 `enabled=false` → `422 MODEL_DEPLOYMENT_UNAVAILABLE`；`modelMode != LOCAL_ENDPOINT` → `422 MODEL_DEPLOYMENT_UNAVAILABLE`；`baseUrl` 白名单校验失败 → 转换固定为 `422 MODEL_DEPLOYMENT_UNAVAILABLE` |

## 3. RuntimeProfile（归一化运行 profile）

规范 JSON 结构（字段名与类型固定，按 `CanonicalJson` 序列化求 digest）：

```json
{"dshVersion":"0.2.2-rc.5","cpus":4.0,"memoryMb":4096,"wallTimeoutSeconds":{"default":600,"byCaseType":{}},"toolPolicyVersion":"restricted-tools-v1","networkPolicy":"ISOLATED","sandboxMaxConcurrent":2}
```

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `RuntimeProfile.dshVersion` | `String` | 默认 `"0.2.2-rc.5"`；非空须匹配 `^[A-Za-z0-9._-]{1,64}$`，否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.toolPolicyVersion` | `String` | 默认 `"restricted-tools-v1"`；非空须匹配 `^[A-Za-z0-9._-]{1,64}$`（允许合法的其他版本值使 digest 改变），否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.networkPolicy` | `String` | 默认 `"ISOLATED"`；忽略大小写接受 `"ISOLATED"` 并归一为大写，其他值 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.cpus` | `double` | 默认 `4.0`；数字且 `> 0 && <= maxCpus`（默认上限 `4.0`），否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.memoryMb` | `long` | 默认 `4096`；整数值数字且 `256 <= memoryMb <= maxMemoryMb`（默认上限 `8192`），否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.wallTimeoutSeconds.default` | `int` | 默认 `600`；整数且 `30..1800`（含边界），否则 `422 INVALID_RUNTIME_PROFILE`；输入可为整数数字或对象 |
| `RuntimeProfile.wallTimeoutSeconds.byCaseType` | `Map<String,Integer>` | 默认 `{}`；key 非空且长度 ≤32（`QA`/`TASK`/`CITATION_CHECK` 等），value 整数 `30..1800`，否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.sandboxMaxConcurrent` | `int` | 默认 `2`；整数 `1..8`，否则 `422 INVALID_RUNTIME_PROFILE` |
| `RuntimeProfile.runtimeProfileDigest` | `String` | 对归一化 Map 用 Jackson `valueToTree` + `CanonicalJson` 的 SHA-256，64 位小写 hex；键顺序/显式默认值等价 |

`RuntimeProfileSupport.evaluatorVersionId(Object)`：null/blank → `"rules-v1"`；否则 trim 后必须等于 `SUPPORTED_EVALUATOR_VERSIONS = {"rules-v1"}`，否则 `422 INVALID_EVALUATOR_VERSION`。

## 4. ComparisonScope（可比作用域五元组）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ComparisonScope.agentKey` | `String` | 非空、非 blank，否则 `IllegalArgumentException` |
| `ComparisonScope.benchmarkSuiteId` | `String` | 非空、非 blank；对应 `benchmark_baselines.suite_id` |
| `ComparisonScope.modelDeploymentId` | `String` | 非空、非 blank；等于 `ModelSnapshot.id` |
| `ComparisonScope.runtimeProfileDigest` | `String` | 非空、非 blank；64 位小写 hex（`RuntimeProfile.runtimeProfileDigest`） |
| `ComparisonScope.evaluatorVersion` | `String` | 非空、非 blank；默认 `"rules-v1"`（`RuntimeProfile.evaluatorVersionId`） |
| `ComparisonScope.comparisonScopeKey` | `String` | `toMap()` 恰好含上述 5 个精确字段名，经 `CanonicalJson` + SHA-256 得 64 位小写 hex |

## 5. ModelCompletionRequest / ModelCompletionResponse / Usage

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ModelCompletionRequest.modelDeployment` | `ModelSnapshot` | 非空，且满足 `ModelSnapshot.modelMode` / `endpointPolicy.baseUrl` 约束 |
| `ModelCompletionRequest.messages` | `List<Map<String,Object>>` | 非空列表，正常含 `role`、`content` |
| `ModelCompletionRequest.idempotencyKey` | `String` | 可空，上层幂等标识 |
| `ModelCompletionRequest.allowedHosts` | `Set<String>` | 额外白名单，默认 `Set.of()` |
| `ModelCompletionRequest.timeout` | `Duration` | null 用端口默认；正数 |
| `ModelCompletionRequest.tools` | `Object` | 可空；非 null 时以 `tools` 透传上游 |
| `ModelCompletionRequest.toolChoice` | `Object` | 可空；非 null 时以 `tool_choice` 透传上游 |
| 上游生成参数白名单 | `Set<String>` | `temperature, top_p, max_tokens, max_completion_tokens, seed, stop, presence_penalty, frequency_penalty`；仅取冻结 `ModelSnapshot.parameters` 中的键；`stream` 强制 `false`；`model` 强制冻结 `modelId` |
| `Usage.promptTokens` / `completionTokens` / `totalTokens` | `long` | 缺失按 0 |
| `ModelCompletionResponse.content` | `String` | 成功补全文本；若仅返回 `tool_calls` 且 content 为空则 `""`，完整消息在 `rawResponseJson` |
| `ModelCompletionResponse.usage` | `Usage` | 非空 |
| `ModelCompletionResponse.attribution` | `Map<String,Object>` | 等于 `ModelSnapshot.attribution()` 的 7 键 |
| `ModelCompletionResponse.rawResponseJson` | `String` | 上游完整非流式 JSON 原文（含 `tool_calls`） |
| `ModelCompletionResponse.durationMs` | `long` | 上游往返耗时毫秒 |
| `LocalEndpointModelPort.UpstreamResult.responseJson` | `ObjectNode` | 完整上游 `ObjectNode`，顶层 `model` 规范为冻结 `modelId`，绝不剥掉 `tool_calls` |

## 6. ChannelGrantSpec / ChannelGrant / ChannelUsage / ChannelTokenRegistry

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `ChannelGrantSpec.executionId` | `String` | 非空；同 `executionId` 再签发时先撤销旧 token（一次沙箱执行一个活跃 token） |
| `ChannelGrantSpec.runId` | `String` | 可空；用于 `revokeByRunId` 整运行撤销 |
| `ChannelGrantSpec.epoch` | `long` | 运行代次，随令牌绑定 |
| `ChannelGrantSpec.modelSnapshot` | `ModelSnapshot` | 非空；冻结模型与参数来源 |
| `ChannelGrantSpec.allowedHosts` | `Set<String>` | 该次调用额外允许的上游主机（如 `model-stub`） |
| `ChannelGrantSpec.ttl` | `Duration` | 正数；`expiresAt = clock.instant().plus(ttl)` |
| `ChannelGrantSpec.upstreamTimeout` | `Duration` | 正数或 null（用端口默认 120s） |
| `ChannelGrantSpec.activeCheck` | `BooleanSupplier` | 可空；Worker 判断运行未取消且租约有效，false 或抛异常 → fail-closed 拒绝 |
| `ChannelGrant.isValidAt` | `boolean` | `!revoked && now.isBefore(expiresAt)`，且 `findValid` 附加 `activeCheck` 判定 |
| `ChannelGrant.calls` | `AtomicLong` | 上游成功调用次数（一次 HTTP 成功算一次） |
| `ChannelGrant.upstreamFailureCount` | `AtomicLong` | 仅上游超时/不可达/非 2xx/非法响应累加；鉴权与参数篡改不累加 |
| `ChannelGrant.promptTokens` / `completionTokens` / `totalTokens` | `AtomicLong` | 上游成功累加 |
| `ChannelGrant.lastUpstreamErrorCode` | `volatile String` | 最近一次上游故障码 |
| `ChannelUsage` | `record` | `long calls, long errorCount, long promptTokens, long completionTokens, long totalTokens, String lastErrorCode`；`usageByExecutionId` 在撤销后仍可查归档用量 |

`ChannelTokenRegistry`：32 字节 `SecureRandom` → Base64URL 无填充 43 字符 token；token 原文仅存内存 Map 索引，绝不写日志；支持 `Clock` 注入便于过期单测；撤销方法 `revoke(String)`、`revokeByExecutionId(String)`、`revokeByRunId(String)`、清理 `cleanupExpired()`。

## 7. ModelRelayServer（HTTP 入口与归因响应头）

| 字段/端点 | 约束 |
| --- | --- |
| `ModelRelayServer.bindHost` / `port` / `advertisedHost` | `port=0` OS 分配；`bindHost="0.0.0.0"` 时 `advertisedHost` 可配（如 `model-relay`），`baseUrl()` 返回 `http://<advertisedHost>:<port>/v1` |
| `POST /v1/chat/completions`、`POST /chat/completions` | `Authorization: Bearer <channelToken>`；`messages` 必为非空数组；`model` 不一致 → `422 MODEL_LOCK_VIOLATION`；上游错误映射 `502`/`503`/`504`，响应体**绝不含 `choices`** |
| `GET /v1/models`、`GET /models` | 有效 token 返回且只返回绑定的 1 个 `modelId`；无/错 token → `401 INVALID_CHANNEL_TOKEN` |
| 其他路径/方法 | `404` JSON error；本模块不注册任何 `/api/v1/model-gateway/**` 或 `/api/v1/admin/**` servlet 路由 |
| 请求体上限 | 8 MiB，超出 `413` |
| 归因响应头（JSON 与 SSE 均设） | `X-Paper-Agent-Model-Deployment-Id`、`X-Paper-Agent-Model-Mode`、`X-Paper-Agent-Model-Provider`、`X-Paper-Agent-Model-Id`、`X-Paper-Agent-Revision-Status`（另附 `X-Paper-Agent-Revision-Label`、`X-Paper-Agent-Model-Fingerprint`）；非 ASCII 值做 ASCII 安全兜底防 500 |

## 8. Wave 2a `platform-app` REST 增量字段（不新增表）

保留 `ModelDeployment` 既有全部 13 字段（`id`、`displayName`、`provider`、`modelId`、`modelMode`、`revisionLabel`、`revisionStatus`、`modelFingerprint`、`parametersJson`、`endpointPolicyJson`、`enabled`、`createdAt`、`updatedAt`），列表/详情响应补充：`modelDeploymentId`（= `id`）、`parameters`、`endpointPolicy`（解析后的 JSON 对象，DB 为 null 时固定返回 `{}`）、`unpinnedWarning`（布尔，`UNPINNED=true`）、`unpinnedWarningMessage`（`UNPINNED` 时非空中文提示「该模型未固定部署修订（UNPINNED），指纹仅代表配置快照，不完全保证权重级复现」，`PINNED` 时 null）。配置 `paper-agent.model.allowed-hosts` / `PAPER_AGENT_MODEL_ALLOWED_HOSTS` 默认 `${PAPER_AGENT_MODEL_ALLOWED_HOSTS:model-stub}`，且代码始终附加 `ModelEndpointValidator.DEFAULT_ALLOWED_HOSTS`。
