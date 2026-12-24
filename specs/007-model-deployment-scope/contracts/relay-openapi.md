# Contract · 受控模型通道 Model Relay HTTP 接口（OpenAI 兼容）

承载：`org.paperagent.model.ModelRelayServer` 内嵌于 `benchmark-worker`，监听 `0.0.0.0:8317`，沙箱侧地址固定 `http://model-relay:8317/v1`。不发布宿主机端口，不注册 `/api/v1/model-gateway/**` 或 `/api/v1/admin/**`。

## 鉴权

所有请求须带 `Authorization: Bearer <channelToken>`（`Bearer` 大小写不敏感，token 去空格）。token 由 `ChannelTokenRegistry.issue(ChannelGrantSpec)` 签发，绑定 `{executionId, runId, epoch, modelSnapshot, allowedHosts, expiresAt, activeCheck}`。无 token、格式错误、伪造、过期、已撤销、`activeCheck` 返回 false 或抛异常 → `401`，错误体：

```json
{"error":{"message":"Invalid or expired channel token","type":"authentication_error","code":"INVALID_CHANNEL_TOKEN"}}
```

鉴权失败时**上游请求数为 0**，不计入 `upstreamFailureCount`。

## `GET /v1/models`（亦接受 `GET /models`）

有效 token 返回 `200 application/json`，只返回该令牌绑定的唯一冻结模型（不泄露平台模型列表）：

```json
{"object":"list","data":[{"id":"<frozen modelId>","object":"model","created":0,"owned_by":"paper-agent-relay"}]}
```

并带全部 `X-Paper-Agent-*` 归因响应头。无/错 token → `401`。

## `POST /v1/chat/completions`（亦接受 `POST /chat/completions`）

### 请求处理顺序

1. 提取并校验 token（`findValid` 包含 `activeCheck` 判定）→ 无效 `401`，上游 0 调用。
2. 读取请求体（上限 8 MiB，超限 `413 PAYLOAD_TOO_LARGE`）；解析失败/非 JSON 对象 → `400 INVALID_REQUEST`；`messages` 非非空数组 → `422 INVALID_REQUEST`。
3. 模型锁定：若 `model` 存在、非 null 且文本 trim 非空，且不等于 `grant.modelSnapshot().modelId()` → `422`：

```json
{"error":{"message":"请求 model 与令牌冻结模型不一致","type":"invalid_request_error","code":"MODEL_LOCK_VIOLATION"}}
```

该拦截**不**计入 `upstreamFailureCount`。

4. 生成参数强制锁定：只把 `messages`、`tools`、`tool_choice` 交给 `LocalEndpointModelPort.completeRaw`；上游请求 `stream: false`、`model` 为冻结 `modelId`、生成参数仅取冻结快照 `parameters` 白名单键，且 relay 在快照参数副本缺省 `temperature` 时补兜底 `temperature: 0.0`。**沙箱传 `temperature: 1.5` 等篡改值恒被丢弃，上游收到的 `temperature` 必为冻结值或 `0`**。
5. 上游异常（`ModelChannelException`）：累加 `grant.upstreamFailureCount` 与 `lastUpstreamErrorCode`，返回 `502`（`MODEL_UPSTREAM_TIMEOUT` 返回 `504`，其余上游故障 `502`），错误体 `{"error":{"message":<安全中文消息>,"type":"upstream_error","code":<e.code()>}}`；**响应体绝不含 `choices`，绝不产生伪补全文本**。
6. 上游成功：累加 `calls++` 与 token 用量；设置归因头；按 `stream` 字段返回 JSON 或 SSE。

### 归因响应头（JSON 与 SSE 均设置）

| Header | 值 |
| --- | --- |
| `X-Paper-Agent-Model-Deployment-Id` | `snapshot.id()` |
| `X-Paper-Agent-Model-Mode` | `snapshot.modelMode()` |
| `X-Paper-Agent-Model-Provider` | `snapshot.provider()` |
| `X-Paper-Agent-Model-Id` | `snapshot.modelId()` |
| `X-Paper-Agent-Revision-Status` | `snapshot.revisionStatus()` |
| `X-Paper-Agent-Revision-Label` | `snapshot.revisionLabel()`（附加） |
| `X-Paper-Agent-Model-Fingerprint` | `snapshot.modelFingerprint()`（附加） |

非 ASCII 头值做 ASCII 安全替换，避免 HTTP 500。

### 非流式响应（`stream` 不为 `true`）

`200 application/json; charset=utf-8`，body 为上游完整 `ObjectNode`（顶层 `model` 已规范为冻结 `modelId`），保留 `choices[0].message.content` 与 `tool_calls`、`usage`。

### 流式响应（`stream: true`，DSH `pi-ai` 默认路径）

`200 text/event-stream; charset=utf-8`、`Cache-Control: no-cache`，chunked 输出。每个事件严格为 `"data: " + mapper.writeValueAsString(chunkNode) + "\n\n"`（UTF-8，Jackson 序列化避免手写转义错误）：

- `id` = 上游 `id`（非空文本）否则 `"chatcmpl-relay-" + UUID短串`；`created` = 上游 `created` 否则当前 epoch 秒；`model` = 冻结 `modelId`。
- 首块：`choices:[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]`。
- 内容块：`delta: {"content": <文本>}`（message.content 为文本；数组时拼接文本块）。
- `tool_calls` 块（每个 `index=i` 两次）：
  - `{"index":i,"id":"call_...","type":"function","function":{"name":"skill","arguments":""}}`
  - `{"index":i,"function":{"arguments":"<参数字符串>"}}`（对象参数由 Jackson 序列化）
- 末块：`choices:[{"index":0,"delta":{},"finish_reason":"stop"|"tool_calls"}]`。
- 若请求 `stream_options.include_usage == true`，末块后追加 usage chunk：`choices:[]`，`usage: {"prompt_tokens":...,"completion_tokens":...,"total_tokens":...}`。
- 结尾：`data: [DONE]\n\n`。

## 其他路径

`GET /api/v1/admin/...`、`GET /api/v1/model-gateway/...` 等所有未注册路由/方法 → `404` JSON `{"error":{"message":"Not found","type":"invalid_request_error","code":"NOT_FOUND"}}`。

## 日志与隐私

仅记录元数据：`runId`、`executionId`、`modelDeploymentId`、HTTP 状态、耗时、token 用量、错误码。绝不打印 `channelToken`、`Authorization`、API Key 或完整对话正文。
