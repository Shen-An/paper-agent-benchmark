# Phase 0 Research · 007 模型部署可比作用域与受控模型通道

日期 2026-12-24。事实来源：`/home/shenan/.local/share/pa-agent-handoff/DSH_SANDBOX_FACTS.md`（lead 实测 DSH 0.2.2-rc.5 与 Spring Boot 4.0.0 事实）、`spec.md`、006/008 规格、`platform-app` 现有代码。

## R1 受控模型通道的承载位置与 `channelToken` 生命周期

- **Decision**: relay 作为 `ModelRelayServer` 内嵌在 `benchmark-worker` 进程内（监听 `0.0.0.0:8317`，Docker 网络别名 `model-relay`，不发布宿主机端口）；`channelToken` 与 `activeCheck` 租约/取消回调保存在 Worker 进程内存的 `ChannelTokenRegistry`，按单次沙箱执行签发高熵 32 字节 Base64URL token，并在执行结束/取消/租约过期时立即撤销。
- **Rationale**: 沙箱专用网 `paper-agent-sandbox-net` 是 `internal: true`，只有 Worker 同时接双网；relay 内嵌省去独立进程/容器的额外协调存储与令牌同步，且与执行器取消语义直接通过 `activeCheck` 回调联动（fail-closed：回调异常视为失效）。`usageByExecutionId` 提供撤销后用量归档，满足 008 证据统计。
- **Alternatives considered**: 独立 relay 容器 + Redis 共享令牌（引入 Redis 依赖且 005 明确业务账本不依赖 Redis）；平台 `platform-app` 暴露 relay（会挂在管理拦截器路径附近，增加身份混淆风险且违反沙箱只接 `sandbox-net`）。

## R2 relay 对上游统一 `stream:false`、按客户端需要合成 SSE

- **Decision**: `LocalEndpointModelPort.completeRaw` 对上游强制发送 `stream: false`（非流式 OpenAI 兼容 JSON）；relay 根据沙箱请求的 `stream` 字段决定：非流式直接返回 `UpstreamResult.responseJson()`，`stream: true` 时由 `choices[0].message`（含 `content` 与 `tool_calls`、`finish_reason`）与 `usage` 合成 OpenAI 兼容 SSE 流（`data: <json>\n\n` + `data: [DONE]\n\n`）。
- **Rationale**: 实测 DSH `pi-ai` 的 `openai-completions` 适配器**永远**发 `stream: true` 并带 `stream_options: {include_usage: true}`、`Authorization: Bearer <channelToken>`、`max_tokens`（配 `compat.maxTokensField=max_tokens`）；若带工具调用还需要合法 SSE `tool_calls` delta。上游统一非流式可以简化上游兼容性与超时处理，SSE 合成端只需保证 DSH 协议正确，且 `usage` 块与 `tool_calls` 可完整保留。
- **Alternatives considered**: 上游也走 SSE 透传（上游测试桩/本地模型流式实现不齐，且双重超难控制、usage/tool_calls 归并易丢）。

## R3 为何强制覆盖生成参数白名单，而非透传沙箱 `temperature`

- **Decision**: relay 只把 `messages`、`tools`、`tool_choice` 交给 `completeRaw`；`completeRaw` 发出的上游请求只依据冻结 `ModelSnapshot.parameters()` 中允许的白名单生成键（`temperature, top_p, max_tokens, max_completion_tokens, seed, stop, presence_penalty, frequency_penalty`）写入，并在 relay 侧为快照参数副本补兜底 `temperature: 0.0`（若快照未指定）。沙箱请求体里的 `temperature`/`top_p`/`max_tokens` 等一律忽略；`model` 与冻结 `modelId` 不一致直接 `422 MODEL_LOCK_VIOLATION`。
- **Rationale**: FR-004/UC-02 固定断言「上游收到的 `model` 与 `temperature` 恒等于冻结快照值」，兜底 `0` 保证即使快照 `parameters={}` 也绝不会把沙箱篡改值 `1.5` 传到上游；上游调用计数与 `upstreamFailureCount` 严格分离（鉴权失败/参数篡改不计入上游故障，避免 008 误判 `INFRA_ERROR`）。
- **Alternatives considered**: 允许沙箱覆盖生成参数再事后校验（事后无法阻止已发生的上游调用与分数污染）。

## R4 SSE `tool_calls` 与 `usage` 块格式

- **Decision**: 每个 SSE chunk 由 Jackson `ObjectMapper` 序列化 `ObjectNode` 生成（避免手写转义破坏 JSON）；首块 `delta: {"role":"assistant"}`；文本块 `delta: {"content":"..."}`；`tool_calls` 按索引发两块：`{"index":i,"id":...,"type":"function","function":{"name":...,"arguments":""}}` 与 `{"index":i,"function":{"arguments":"<序列化参数>"}}`；末块 `delta: {}`, `finish_reason: "stop"|"tool_calls"`；若 `stream_options.include_usage == true`，在末块之后追加 `choices: []` + `usage: {prompt_tokens, completion_tokens, total_tokens}` 的 usage chunk；结尾 `data: [DONE]\n\n`。所有响应均带 5 个 `X-Paper-Agent-*` 归因头。
- **Rationale**: 与 DSH `pi-ai` 实测工具调用路径兼容，保证 `id`、`function.name`、分段 `arguments` 可完整拼接还原，满足 UC-02 与 006 FR-004 联调。
- **Alternatives considered**: 把 `tool_calls` 作为单块 arguments（部分 OpenAI 客户端对首块无 `index/id` 敏感，兼容性差）。

## R5 SSRF host 精确白名单，禁用 `endsWith` 后缀匹配

- **Decision**: `ModelEndpointValidator.validateBaseUrl` 只接受 `http`/`https` scheme，拒绝 userinfo、无 host URI、非 ASCII host；host 去 IPv6 方括号并转小写后，必须与 `effectiveAllowedHosts`（默认 `127.0.0.1`、`localhost`、`host.docker.internal` ∪ 配置 `paper-agent.model.allowed-hosts`）中某一元素**精确相等**；`HttpClient.followRedirects(NEVER)` 防止 302 跳转到非白名单主机。
- **Rationale**: `endsWith` 会让 `127.0.0.1.evil.com`、`evil-model-stub` 绕过；`http://127.0.0.1:password@evil.com/v1` 的 `getHost()` 是 `evil.com` 但 userinfo 含 `127.0.0.1` 造成审计误判。精确匹配是唯一可静态证明的约束。
- **Alternatives considered**: DNS 解析后比对 IP（受 DNS rebinding 与容器 DNS 影响，且 `model-stub` 等服务名需要保留；作为后续增强而非本批基础约束）。

## R6 `runtimeProfileDigest` 与 `comparisonScopeKey` 的确定性

- **Decision**: 沿用 `platform-app` 现有 `CanonicalJson`（键按字符串排序、BigDecimal `stripTrailingZeros` 且 scale<0 归 0 输出 `toPlainString`、字符串转义规则相同）计算 SHA-256（64 位小写 hex）。`RuntimeProfileSupport.normalize` 先补齐默认值并统一 `wallTimeoutSeconds` 为 `{"default":...,"byCaseType":{}}`；`toolPolicyVersion` 与 `dshVersion` 非空字符串允许受控版本格式（默认分别 `restricted-tools-v1`、`0.2.2-rc.5`，匹配 `^[A-Za-z0-9._-]{1,64}$`），使 FR-006 中修改 `toolPolicyVersion` 为另一合法值也能正常改变 digest。`ComparisonScopeSupport` 对固定五字段 Map 做同一规范化哈希。
- **Rationale**: 键顺序打乱、显式传默认值、数字 `600` 与对象 `{"default":600}` 必须得到同一 digest；任何受控维度变化必须改变 digest，供 008 防止跨作用域混算基线。
- **Alternatives considered**: 直接对原始 JSON 字符串哈希（无法保证键顺序与默认值等价）。

## R7 错误码分层与不泄露凭据

- **Decision**: `ModelChannelException(int httpStatus, String code, String message)` 统一表达领域错误；REST 准入/配置错误用 `422 INVALID_MODEL_DEPLOYMENT` / `INVALID_RUNTIME_PROFILE` / `INVALID_EVALUATOR_VERSION`，运行准入用 `422 MODEL_DEPLOYMENT_UNAVAILABLE`，上游故障用 `MODEL_UPSTREAM_TIMEOUT` / `MODEL_ENDPOINT_UNAVAILABLE` / `MODEL_UPSTREAM_HTTP_ERROR` / `MODEL_UPSTREAM_INVALID_RESPONSE`。relay 上游故障累加 `upstreamFailureCount` 与 `lastUpstreamErrorCode`，鉴权与参数篡改不累加。日志仅元数据，错误 message 不含上游正文或密钥。
- **Rationale**: 008 依据 `upstreamFailureCount > 0` 精确判定「通道不可用 → `INFRA_ERROR`」，避免把 401/422 误判为基础设施故障；避免日志泄露 token/API Key。
- **Alternatives considered**: 复用同一个 `ERROR` 计数（无法满足 008 精确归类）。
