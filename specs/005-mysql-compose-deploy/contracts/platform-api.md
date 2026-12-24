# Contract · Platform API（005 复用既有接口 + 最小错误映射）

005 不新增任何 HTTP 端点、不改变既有成功响应结构；沿用 003/004 的 `/api/v1/admin/**` 与 `/api/v1/agents` 契约（详见 [004 API 契约](../../004-benchmark-cases-suites/contracts/api.md)）。本文档只记录 005 验收涉及的端点与新增的兜底错误映射。

## 1. 鉴权

- `/api/v1/admin/**` 由既有 `WebConfig` + `AdminAuthorizationInterceptor` + `AdminAuthorizer` 保护：`paper-agent.security.dev-header-auth-enabled`（env `PAPER_AGENT_DEV_HEADER_AUTH`）为 `true` 时要求请求头 `X-Paper-Agent-User`（非空）与 `X-Paper-Agent-Role: ADMIN`（大小写不敏感）；否则 `401 UNAUTHENTICATED`/`403 FORBIDDEN`，`application/problem+json`。
- 基础 `docker-compose.yml` 默认 `PAPER_AGENT_DEV_HEADER_AUTH=false`（默认拒绝）；联调 override `docker-compose.local.yml` 设 `"true"`。
- `/actuator/health` 与 `/api/v1/agents` 不要求鉴权。
- 005 不修改 `AdminAuthorizer`/`ActorResolver`/`WebConfig`，不为探针新增绕过 admin 鉴权的路径。

## 2. 005 验收使用的端点（既有，行为不变）

| 场景 | 方法与路径 | 请求要点 | 成功响应 |
| --- | --- | --- | --- |
| 模型部署登记 | `POST /api/v1/admin/model-deployments` | JSON：`id`(可选)、`modelMode`（如 `LOCAL_ENDPOINT`）、`provider`、`modelId`、`displayName`、`revisionLabel`、`parameters`、`endpointPolicy`、`enabled` | `201` `ModelDeployment`（`id`、`revisionStatus`、`modelFingerprint` 等） |
| 模型部署查询 | `GET /api/v1/admin/model-deployments/{id}`、`GET /api/v1/admin/model-deployments` | — | `200` |
| Agent 列表 | `GET /api/v1/admin/agents` | — | `200` `{items:[AgentSummary]}` |
| 发布登记 | `POST /api/v1/admin/agents/{agentKey}/releases` | JSON：`manifest`（含 `releaseId`、`agentKey`、`version`、`bundleDigest`、`evalImageDigest`、`contractVersion`、`signingKeyId`、`capabilities` 数组）、`signature`（ES384/P-384 `SHA384withECDSAinP1363Format` 对 `CanonicalJson.canonicalize(manifest)` UTF-8 签名的 Base64URL 无 padding 96 字节）、可选 `notes` | `201` `AgentSummary.ReleaseView` |
| 激活发布 | `PUT /api/v1/admin/agents/{agentKey}/active-release` | `{"releaseId":"...","reason":"..."}` | `200` `AgentSummary` |
| 公开 Agent 目录 | `GET /api/v1/agents` | — | `200` `{items:[PublicAgent]}` |
| 用例创建 | `POST /api/v1/admin/benchmark-cases` | `caseKey`、`title`、`kind`（`QA`/`CITATION_CHECK`/`TASK`）、`corpusRevisionId`、`sourceIds`、`input`、`expectation`、`rubric` | `201` `BenchmarkCase`（`benchmarkCaseId=caseKey@v1`、`status=DRAFT`） |
| 用例列表/查询 | `GET /api/v1/admin/benchmark-cases`、`GET /api/v1/admin/benchmark-cases/{id}` | — | `200` |
| 提交审核 | `POST /api/v1/admin/benchmark-cases/{id}/submit` | — | `200` `status=IN_REVIEW` |
| 审核 | `PUT /api/v1/admin/benchmark-cases/{id}/review` | `{"decision":"APPROVED"}` 或 `{"decision":"CHANGES_REQUESTED","reason":"..."}` | `200` `status=APPROVED` |
| 用例新版本 | `POST /api/v1/admin/benchmark-cases/{id}/versions` | 可选覆盖字段 JSON | `201` 新 `DRAFT` 版本 |
| 评测集草稿 | `POST /api/v1/admin/benchmark-suites` | `{"name":"...","description":"..."}` | `201` `BenchmarkSuite`（`versionNo=0`、`status=DRAFT`） |
| 更新草稿 | `PUT /api/v1/admin/benchmark-suites/{id}` | `{"name":"...","description":"...","caseIds":[...],"compatibleAgents":["paper-agent"]}` | `200` |
| 发布冻结版本 | `POST /api/v1/admin/benchmark-suites/{id}/versions` | `{"purpose":"REGRESSION","corpusRevisionId":"...","caseIds":["C-...@v1"],"compatibleAgents":["paper-agent"]}` | `201` `versionNo>=1`、`status=PUBLISHED`、`cases` 内嵌成员用例 |
| 评测集列表/查询 | `GET /api/v1/admin/benchmark-suites`、`GET /api/v1/admin/benchmark-suites/{id}` | — | `200` |
| 健康检查 | `GET /actuator/health`（仅暴露 health） | — | `200` `{"status":"UP"}`；Redis 停止时仍为 `UP`（`management.health.redis.enabled=false`） |

错误响应统一 `application/problem+json`，body 为 `{status, code, title, detail, requestId}`（`ApiError`）。

## 3. 005 新增/明确的错误兜底（`GlobalExceptionHandler`）

既有 `ApiException`→对应状态与 `Exception`→`500 INTERNAL_ERROR` 保持不变；新增以下映射，消除唯一约束/非法输入漏成 500：

| 异常 | HTTP | `code` | 说明 |
| --- | --- | --- | --- |
| `org.springframework.dao.DuplicateKeyException` | `409` | `RESOURCE_CONFLICT` | 服务层未具体捕获的唯一约束冲突（如并发创建同 ID 模型部署）。既有 `BenchmarkCaseService`/`BenchmarkSuiteService`/`AgentService` 捕获后返回的具体 code（`CASE_VERSION_EXISTS`、`SUITE_CONCURRENT_MODIFICATION`、`RELEASE_ALREADY_EXISTS` 等）**保持不变、优先于本兜底** |
| `org.springframework.http.converter.HttpMessageNotReadableException` | `422` | `INVALID_REQUEST_BODY` | 请求体不是合法 JSON / 无法绑定 record |
| `org.springframework.web.method.annotation.MethodArgumentTypeMismatchException` | `422` | `INVALID_REQUEST` | 查询/路径参数类型不匹配（如 `limit=abc`、`enabled=maybe`） |
| `org.springframework.web.bind.MissingServletRequestParameterException` | `422` | `INVALID_REQUEST` | 缺少必填查询参数 |

- `title`/`detail` 使用简短中文提示（不泄露 SQL/凭据/堆栈）；`requestId` 随机 UUID。
- 不改变既有业务验证失败（`ApiException` 422）的 code 与消息。
- 向后兼容：合法请求的成功/冲突响应完全不变；既有测试（`PlatformApiTest`、`BenchmarkCaseSuiteApiTest`、`SchemaContractTest`）断言不放宽。

## 4. Redis 与 S3 对 API 的影响

- API 层不调用 Redis；`RedisCoordinationProbe`/`RedisLeaseNotifier` 为独立 Bean（供后续 008 注入），任何 Redis 异常在组件内部 `try/catch` 降级，不冒泡到业务请求。Redis 停止期间所有上述业务端点行为与正常时一致。
- S3 组件仅 `platform.storage.s3.enabled=true` 时注册，不改变任何 HTTP 端点的既有响应；S3 运行期故障不影响 `/actuator/health`。
