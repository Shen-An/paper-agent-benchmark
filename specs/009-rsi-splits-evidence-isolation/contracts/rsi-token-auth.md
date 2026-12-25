# Contract · RSI 凭证（`rsitok`）与鉴权拦截

**Feature**: R04（`specs/009-rsi-splits-evidence-isolation`）
**Canonical 约束**: [data-model.md](../data-model.md) §9.12 `RsiTokenClaims`/`RsiTokenRequest`/`RsiTokenResponse`；[research.md](../research.md) D1、D2、D18
**相关实现（落盘目标）**: `security/RsiPrincipal.java`、`service/RsiTokenService.java`、`security/RsiTokenAuthorizationInterceptor.java`、`security/RsiCredentialGuardInterceptor.java`、`service/RsiAccessAudit.java`、`config/WebConfig.java`

## 1. 令牌格式

```text
rsitok.<payloadB64url>.<sigB64url>
```

- `payloadB64url`：紧凑 JSON（UTF-8，无空白）的 base64url 无填充编码：
  ```json
  {"experimentId":"RSI-0123456789ab","role":"RSI_RUNNER","exp":1790000000,"jti":"550e8400-e29b-41d4-a716-446655440000"}
  ```
- `sigB64url`：`HMAC-SHA256(key = UTF-8(paper-agent.rsi.token-secret), message = ASCII("rsitok." + payloadB64url))` 的 base64url 无填充编码。
- `role` 仅 `RSI_RUNNER` / `RSI_OPTIMIZER`；`exp` 为 epoch 秒（整数）；`jti` 为 UUID 字符串；`experimentId` 非空 ≤64（实验 ID 为 `RSI-`+12 位小写 hex）。
- 令牌自包含、无状态；不写数据库、不写 `summary`/`budget_json`/`frozen_manifest_json`/证据/日志。持有同一密钥的 `RSI_RUNNER` 服务（R06 `rsi-runner`）可按完全相同格式本地签发，平台不要求必须调用管理端签发接口。

## 2. 签发

- 管理端：`POST /api/v1/admin/rsi-experiments/{id}/tokens`（走原 `AdminAuthorizationInterceptor`，`X-Paper-Agent-User/Role` 管理员头；有效 `rsitok` 访问该路径会被 guard 先 `403`）。
- 请求 `{ "role": "RSI_RUNNER"|"RSI_OPTIMIZER", "ttlSeconds": 1..86400 }`（`ttlSeconds` 可选默认 `3600`；非法 `422 INVALID_RSI_EXPERIMENT`）。
- 密钥 `paper-agent.rsi.token-secret`（环境变量 `PAPER_AGENT_RSI_TOKEN_SECRET`，`application.yml` 映射 `${PAPER_AGENT_RSI_TOKEN_SECRET:}`，构造时 trim）为空 → `503 RSI_TOKEN_AUTH_DISABLED`（最先判定，不查库）。
- 实验不存在/已软删除 → `404 RSI_EXPERIMENT_NOT_FOUND`。
- 成功 `200 { token, role, experimentId, expiresAt }`；`expiresAt = Instant.ofEpochSecond(exp)` ISO-8601 UTC。响应中的 `token` 仅本次返回；日志只允许 `jti`、`experimentId`、`role`。

## 3. 校验（`RsiTokenService.verify(authorizationHeader)`）

1. 密钥为空 → 由调用方按场景返回 `503 RSI_TOKEN_AUTH_DISABLED`（拦截器）/ 不视为有效令牌（admin guard）。
2. `Authorization` 必须以 `Bearer rsitok.` 开头（大小写敏感的 `Bearer ` 前缀；`rsitok.` 前缀必须存在）；否则返回"非 RSI 凭证"。
3. 按 `.` 分割必须恰好 3 段：`rsitok`、`payloadB64url`、`sigB64url`；base64url 解码失败 → 无效。
4. 重算 HMAC-SHA256 并用 `MessageDigest.isEqual(expectedSig, actualSig)` 常量时间比较；不等 → 无效。
5. 解析 payload JSON：必须是对象；`experimentId` 非空字符串 ≤64；`role` ∈ {`RSI_RUNNER`,`RSI_OPTIMIZER`}；`jti` 非空字符串；`exp` 为数值（`isNumber`）且 `exp > clock.instant().getEpochSecond()`（`exp <= now` 即过期）。
6. 返回 `RsiPrincipal(experimentId, role, jti, exp)`；任一步失败返回空（拦截器写 `401 UNAUTHENTICATED`，不区分原因、不回显令牌）。

## 4. 拦截器接入（`WebConfig.addInterceptors`）

| 顺序 | 拦截器 | 路径 | 行为 |
| --- | --- | --- | --- |
| 1 | `RsiCredentialGuardInterceptor`（新） | `/api/v1/admin/**` | 仅当 `Authorization` 是 `Bearer rsitok...` 且 `verify` 成功（角色为两枚举之一）→ 写 `403 FORBIDDEN`（`ProblemJsonWriter`，`application/problem+json`）。无 Authorization、非 `rsitok` 前缀、签名无效/过期/角色非法 → `return true` 交给后续 `AdminAuthorizationInterceptor`（可能 401/403 或按管理员头放行）。**不修改** `AdminAuthorizationInterceptor`/`AdminAuthorizer`。 |
| 2 | `AdminAuthorizationInterceptor`（既有） | `/api/v1/admin/**` | 原逻辑（dev header + ADMIN） |
| 3 | `RsiTokenAuthorizationInterceptor`（新） | `/internal/v1/rsi/**` | 密钥为空 → `503 RSI_TOKEN_AUTH_DISABLED`；`Authorization` 缺失/非 `Bearer rsitok...`/`verify` 失败 → `401 UNAUTHENTICATED`；成功 → `request.setAttribute("paperagent.rsi.principal", RsiPrincipal)` 并 `return true`。绝不接受 `X-Paper-Agent-User`/`X-Paper-Agent-Role`，也不接受 Worker Token（不匹配 `rsitok.` 前缀/签名 → 401）。 |
| 4 | `WorkerAuthorizationInterceptor`（既有，不改） | `/internal/v1/executor/**` | 原逻辑（Worker Token）；与 RSI 路径不相交 |

- 拦截器只负责认证；角色权限、路径/运行归属、实验状态在服务层判定（见 [rsi-internal-api.md](./rsi-internal-api.md) §1）。
- 拦截器通过 `ProblemJsonWriter.write(response, status, code, title, detail)` 输出与 controller 相同结构的 `problem+json`；不返回堆栈。
- 008 回归保证：008 管理员测试只带 `X-Paper-Agent-*`（无 Authorization），guard 直接放行；008 Worker 测试只访问 `/internal/v1/executor/**`，不受新拦截器影响；`/api/v1/admin/**` 携带无效/过期 `rsitok` 不触发 403，按原管理员逻辑处理。

## 5. 权限矩阵（摘要，完整见 rsi-internal-api.md §1）

| 请求 | 结果 |
| --- | --- |
| 有效 `RSI_OPTIMIZER` 访问 `/api/v1/admin/**`（即使同时带 `X-Paper-Agent-User: admin` + `X-Paper-Agent-Role: ADMIN`） | `403 FORBIDDEN`（guard 先拦截） |
| 有效 `RSI_RUNNER` 访问 `/api/v1/admin/**` | `403 FORBIDDEN`（guard 先拦截；Runner 不得调管理员复核/证据接口） |
| 过期/篡改/非 `rsitok` 的 Authorization + 管理员头访问 `/api/v1/admin/**` | 交给 `AdminAuthorizer`（通常按管理员头 200 或 401/403；不是 RSI 凭证） |
| 无凭证 / 仅 `X-Paper-Agent-*` / 仅 Worker Token 访问 `/internal/v1/rsi/**` | `401 UNAUTHENTICATED`（密钥已配置） |
| 任意请求访问 `/internal/v1/rsi/**`，密钥为空 | `503 RSI_TOKEN_AUTH_DISABLED` |
| `RSI_OPTIMIZER` 访问 `/queue`、`POST /runs`、`POST /experiments/{id}/rounds`、`POST /experiments/{id}/status`、`/comparison` | `403 FORBIDDEN` |
| `RSI_OPTIMIZER` 读本实验 `RSI_VAL`/`RSI_TEST` 运行详情或证据、读他实验任意运行/证据 | `403 FORBIDDEN`（证据读取先判权限，不查证据内容） |
| `RSI_OPTIMIZER` 读本实验 `RSI_TRAIN` 运行详情/证据 | `200`（与 Runner 同结构） |
| `RSI_RUNNER` 跨实验读运行/证据、操作他实验 | `403 FORBIDDEN` |

## 6. 审计日志

- 组件 `RsiAccessAudit`：`record(String experimentId, String role, String jti, String runId, String outcome)` → SLF4J `INFO`：`RSI_ACCESS experimentId={} role={} jti={} runId={} outcome={}`。
- 记录点：拦截器 401/503（`experimentId/role/jti` 能解析则填，否则 `-`；`outcome` 如 `401 UNAUTHENTICATED`/`503 RSI_TOKEN_AUTH_DISABLED`）；服务层每个内部请求的最终结果（`outcome` 为 `200`/`201`/`202`/`403 FORBIDDEN`/`404 ...`/`409 ...`/`422 ...`）。
- **禁止记录**：`Authorization` 头、令牌字符串、题面/`prompt`/`expectation`/`rubric`、模型回答、证据正文、模型 API Key、S3 Secret、Worker Token、`token-secret`。
- 验收（AC-M6-03）：对 UC-04 全部越权尝试，日志中存在对应 `403 FORBIDDEN` 记录且不存在越权 `200` 记录。

## 7. 配置与部署

- `application.yml` 追加：
  ```yaml
  paper-agent:
    rsi:
      token-secret: "${PAPER_AGENT_RSI_TOKEN_SECRET:}"
      max-active-experiments: "${PAPER_AGENT_RSI_MAX_ACTIVE_EXPERIMENTS:1}"
      cancel-fallback-seconds: "${PAPER_AGENT_RSI_CANCEL_FALLBACK_SECONDS:30}"
      cancel-fallback-scan-ms: "${PAPER_AGENT_RSI_CANCEL_FALLBACK_SCAN_MS:5000}"
  ```
- `application-test.yml` 追加 `paper-agent.rsi.token-secret: r04-test-secret`、`max-active-experiments: 1`（不覆盖 008 既有属性）。测试"密钥未配置"用 `@SpringBootTest(properties = "paper-agent.rsi.token-secret=")`。
- Compose：`platform-app` environment 追加 `PAPER_AGENT_RSI_TOKEN_SECRET: "${PAPER_AGENT_RSI_TOKEN_SECRET:-}"`（基础 compose 与 eval overlay）；`deploy/compose/.env`（gitignored）由主控注入本地随机值；`.env.example` 仅写占位说明，不写真实密钥。
- 生产/未配置密钥时 `/internal/v1/rsi/**` 与 `POST /tokens` 全量 `503 RSI_TOKEN_AUTH_DISABLED`（fail-closed）。
