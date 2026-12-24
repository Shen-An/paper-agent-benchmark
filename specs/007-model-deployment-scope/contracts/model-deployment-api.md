# Contract · `platform-app` 模型部署 REST 契约（Wave 2a 预演确定）

基路径 `/api/v1/admin/model-deployments`（管理拦截器要求 `X-Paper-Agent-User` + `X-Paper-Agent-Role: ADMIN`，未认证 `401 UNAUTHENTICATED`、非管理员 `403 FORBIDDEN`）。错误体 `application/problem+json`。

## 创建规则（`POST /api/v1/admin/model-deployments` → `201`）

- `modelMode` 仅允许 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK`（`ModelEndpointValidator.validateModelMode`）；其他（含 `TEST_STUB`、null、空）→ `422 INVALID_MODEL_DEPLOYMENT`。
- `revisionLabel`：null/blank/忽略大小写等于 `UNPINNED` → 归一化为 `"UNPINNED"` 且 `revisionStatus="UNPINNED"`；否则 trim 后原样保存且 `revisionStatus="PINNED"`。
- `modelFingerprint`：**所有快照（含 `UNPINNED`）必为非空 64 位小写 hex**，由 `ModelFingerprint.compute(modelMode, provider, modelId, normalizedRevisionLabel, parametersJsonNode, endpointPolicyJsonNode)` 重算生成；**忽略调用方传入的 `fingerprint` 入参**防止伪造。
- `endpointPolicy.baseUrl` 白名单：
  - 只要提供了 `baseUrl`（三个 mode 皆然），必须经过 `ModelEndpointValidator.validateBaseUrl(baseUrl, allowedHosts)`；`file://`、非 http/https、userinfo、非白名单主机 → `422 INVALID_MODEL_DEPLOYMENT`。
  - `modelMode=LOCAL_ENDPOINT` 时 `endpointPolicy.baseUrl` **必填**，缺失 → `422 INVALID_MODEL_DEPLOYMENT`。
  - `PLATFORM_GATEWAY` / `BYOK` 阶段 1–5 网关未启用，允许不提供 `baseUrl`（给 `{}` 或 null）；若提供了则仍须过白名单校验。
- 白名单来源：`paper-agent.model.allowed-hosts` / `PAPER_AGENT_MODEL_ALLOWED_HOSTS`（逗号分隔，默认额外放行 `model-stub`），与 `ModelEndpointValidator.DEFAULT_ALLOWED_HOSTS`（`127.0.0.1`、`localhost`、`host.docker.internal`）合并；精确 host 匹配，禁止 `endsWith`。
- 不可变快照：不提供修改业务字段的 `PUT`/`PATCH`；重复 ID 创建 → `409 MODEL_DEPLOYMENT_ALREADY_EXISTS`（含 `DuplicateKeyException` 并发兜底）。
- Jackson 3 说明：无类型 `Object` 字段在入参中可为 `LinkedHashMap` 或原始 JSON 字符串，service 统一归一化为 `JsonNode` 后再存储/计算指纹；H2 的 `JSON` 列使用 `? FORMAT JSON` 绑定（MySQL 使用 `?`），避免 H2 把字符串存成 JSON 字符串标量。

## 列表/详情响应字段（保留旧字段 + 新增字段）

```json
{
  "id": "md-...", "displayName": "...", "provider": "...", "modelId": "...",
  "modelMode": "LOCAL_ENDPOINT", "revisionLabel": "UNPINNED", "revisionStatus": "UNPINNED",
  "modelFingerprint": "<64 lowercase hex>",
  "parametersJson": "{\"temperature\":0}", "endpointPolicyJson": "{\"baseUrl\":\"http://...\"}",
  "enabled": true, "createdAt": "2026-12-24T...Z", "updatedAt": "2026-12-24T...Z",
  "modelDeploymentId": "md-...",
  "parameters": {"temperature": 0},
  "endpointPolicy": {"baseUrl": "http://..."},
  "unpinnedWarning": true,
  "unpinnedWarningMessage": "该模型未固定部署修订（UNPINNED），配置指纹已记录但不完全保证模型权重一致"
}
```

- 前 13 个字段与原 `ModelDeployment` record 完全一致，不删旧字段；`createdAt`/`updatedAt` 为 ISO-8601 字符串。
- `parameters` / `endpointPolicy` 为解析后的 JSON 对象；DB 值为 null 时固定返回空对象 `{}`。
- `unpinnedWarning` 布尔值在 `UNPINNED` 时 `true`、`PINNED` 时 `false`；`unpinnedWarningMessage` 在 `UNPINNED` 时为上述非空中文提示，`PINNED` 时为 `null`（Jackson 默认忽略 null 字段输出）。
- `GET /api/v1/admin/model-deployments/{id}` 未知 ID → `404 MODEL_DEPLOYMENT_NOT_FOUND`。

## 运行准入（供 008 调用）

```java
public ModelDeployment requireUsableForCloudRun(String id, Set<String> extraAllowedHosts);
public ModelDeployment requireUsableForRun(String id, Set<String> extraAllowedHosts); // 别名
```

- 不存在或 `enabled=false` → `ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "模型部署不存在或已停用: " + id)`；
- `modelMode != "LOCAL_ENDPOINT"` → `ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "仅支持 LOCAL_ENDPOINT 模型用于云端评测，当前为: " + mode)`；
- `endpointPolicy.baseUrl` 不在白名单（合并 `extraAllowedHosts` 与配置白名单）→ `ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "模型端点地址不在允许范围: ...")`；
- 通过返回 `ModelDeployment`。`ModelChannelException` 在 service 层全部转为 `ApiException`，绝不漏到 controller 变成 500。

## 阶段 6 网关边界

`GET` / `POST /api/v1/model-gateway/chat/completions` 保持未注册 → `404 NOT_FOUND`（Boot 4 `NoResourceFoundException` 由 `GlobalExceptionHandler` 显式映射为 404，避免被兜底 500 吞掉）。
