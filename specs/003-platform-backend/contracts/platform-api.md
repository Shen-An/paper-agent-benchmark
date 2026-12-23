# Platform API Contract · R07 平台后端基础

本契约只覆盖本批实现的接口；其余接口继续以 `openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md` 为准。

## 通用

- 基路径 `/api/v1`。
- 错误响应：`Content-Type: application/problem+json`，字段 `status`、`code`、`title`、`detail`、`requestId`。
- 管理接口：`/api/v1/admin/**` 需要管理员身份；未认证 401，非管理员 403。
- 公开接口：`/api/v1/agents` 只返回未软删除且 `enabled=true` 的 Agent 摘要。

## 模型部署

### `GET /api/v1/admin/model-deployments`

查询参数：`modelMode`、`provider`、`enabled`、`revisionStatus`。返回 `items`。

### `POST /api/v1/admin/model-deployments`

请求：

```json
{
  "modelMode": "LOCAL_ENDPOINT",
  "provider": "local",
  "modelId": "local-stub-standard",
  "displayName": "Demo · Standard",
  "revisionLabel": "stub-v1",
  "fingerprint": null,
  "parameters": {"temperature": 0},
  "endpointPolicy": {"allowLocal": true},
  "enabled": true
}
```

响应 `201`：`id`、`modelDeploymentId`、`modelFingerprint`、`revisionStatus`（`PINNED`/`UNPINNED`）、快照字段。修改已登记快照必须创建新 ID。

### `GET /api/v1/admin/model-deployments/{id}`

返回快照、可复现状态和引用关系摘要；不存在返回 404。

## Agent 目录与发布

### `GET /api/v1/admin/agents`

返回管理视图：`agentKey`、`name`、`description`、`enabled`、`disabledReason`、`activeReleaseId`、`activeRelease`、`releases[]`。

### `GET /api/v1/agents`

公开目录仅返回 `enabled=true` 的 Agent 及其当前可用发布版本、能力和契约版本，不返回签名、清单原文和内部停用原因。

### `GET /api/v1/admin/agents/{agentKey}/releases`

按发布时间倒序返回发布记录；列表不返回完整签名原文。

### `POST /api/v1/admin/agents/{agentKey}/releases`

请求：

```json
{
  "manifest": {
    "agentKey": "paper-agent",
    "releaseId": "paper-agent@0.4.2",
    "version": "0.4.2",
    "bundleDigest": "...",
    "evalImageDigest": "...",
    "capabilities": ["paper-qa"],
    "contractVersion": "1.0",
    "compatibility": {"dsh": ">=0.2.2-rc.5"},
    "signingKeyId": "release-key-2026"
  },
  "signature": "..."
}
```

服务端按 `signingKeyId` 选取 P-384 公钥，按 RFC 8785 规范化 `manifest` 后验证 96 字节 P1363 ES384 签名。成功 `201` 返回 `releaseId`、摘要和能力；重复版本返回 `409 RELEASE_ALREADY_EXISTS`，未知密钥返回 `422 UNKNOWN_SIGNING_KEY`，无效签名返回 `422 INVALID_RELEASE_SIGNATURE`。

### `PUT /api/v1/admin/agents/{agentKey}/availability`

请求 `{"enabled": false, "reason": "维护"}`。返回当前状态与原因；停用后公开目录不返回，历史发布保留。

### `PUT /api/v1/admin/agents/{agentKey}/active-release`

请求 `{"releaseId": "paper-agent@0.4.2", "reason": "..."}`。发布必须属于该 Agent 且未删除；成功返回当前发布，历史版本仍可查询，可用于回退。

## 健康检查

`GET /actuator/health` 返回 `UP`；平台不依赖 Nacos、执行器或 Docker 沙箱即可启动。
