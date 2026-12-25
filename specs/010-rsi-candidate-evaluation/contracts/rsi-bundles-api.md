# Contract: `POST /internal/v1/rsi/bundles`（候选 Bundle 上传）

**归属**: `/internal/v1/rsi/**`，由 R04 的 `rsitok` 拦截器统一鉴权（仅 `RSI_RUNNER` 且 `experimentId == token.experimentId`）；`RSI_OPTIMIZER` 返回 `403 FORBIDDEN`，未认证返回 `401 UNAUTHENTICATED`，未配置 `PAPER_AGENT_RSI_TOKEN_SECRET` 返回 `503 RSI_TOKEN_AUTH_DISABLED`（`application/problem+json`）。

## 1. 请求

- `Content-Type: multipart/form-data`（Spring `max-file-size` / `max-request-size` = `32MB`）
- 表单字段：

| 字段 | 必填 | 类型 | 约束 |
| --- | --- | --- | --- |
| `experimentId` | 是 | `string` | 非空，须等于 `token.experimentId`，否则 `403 FORBIDDEN` |
| `bundle` | 是 | `file` | 规范 zip（条目按路径字典序、mtime `1980-01-01T00:00:00Z`、普通文件 `0644`）；zip ≤ 32MB、解压总字节 ≤ 64MB、文件条目数 ≤ 2000 |
| `parentCandidateVersion` | 否 | `string` | 父版本标签（`baseReleaseId` 或以 `'cand-'` 开头且为本实验已登记轮次 `candidate_version`）；用于单轮增量限额复核 |

## 2. 服务端独立复核顺序（信任链不依赖客户端自报摘要）

1. **zip 安全**：拒绝 `..` 段、反斜杠 `\`、绝对路径、盘符 `^[A-Za-z]:`、空路径段、重复路径；拒绝软链接/非常规文件（Unix mode symlink 位 `0120000` 等，纯目录条目允许忽略）；拒绝 `.git`、`node_modules`、`__pycache__`、`.dsh`、`.rsi`、`.ssh`、`.aws` 及 `.env`、`.env.*`、`.npmrc`、`.pem`/`.key`/`id_rsa`。任一不合规 → `422 INVALID_BUNDLE_ARCHIVE`。
2. **必需文件**：`bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/index.js`、`plugins/paper-instructions/package.json`、`plugins/paper-instructions/AGENTS.md`、`plugins/paper-instructions/prompts/paper-behavior.md` 全部存在且非空，否则 `422 INVALID_BUNDLE_ARCHIVE`。
3. **内容地址**：解压到平台临时目录，用 `BundleDigestUtil.computeBundleDigest(Path)`（与 `prepare-bundle.py`、`SandboxRunner.computeBundleDigest` 同源）计算 `bundleDigest`（64 位小写 hex）。
4. **基线保护与白名单**：`loadBaseBundleTree(baseRelease)` 从 S3 `rsi/base-bundles/<baseRelease.bundle_digest>.zip` 读取并复核摘要；保护文件逐字节相同；`diffFromBase` 的每个路径都属于该实验冻结 `targetScope` 展开的白名单；白名单文件本身满足 UTF-8 合法与单文件 `maxBytes=65536`。任一不合规 → `422 RSI_TARGET_VIOLATION`（附 `violatedPaths` 或超限说明）。
5. **单轮增量**：传了 `parentCandidateVersion` 且不等于 `baseReleaseId` 时，须属于本实验已登记轮次（否则 `422 RSI_CANDIDATE_UNREGISTERED`），从对应 S3 候选 zip 读父树，对「父 → 候选」检查 `maxChangedFiles`（默认 4）与 `maxChangedBytes`（默认 65536），超限 `422 RSI_TARGET_VIOLATION`。相对基线的 `diffFromBase` 允许累积多轮改动，不受单轮限额约束。
6. **幂等存储**：规范化重打包后上传 S3 `rsi/bundles/<bundleDigest>.zip`；对象已存在且回读摘要一致则不重复上传。

## 3. 响应示例

`201`（新对象）/ `200`（同摘要复用）：

```json
{
  "bundleDigest": "a3f0...<64hex>",
  "objectKey": "rsi/bundles/a3f0...<64hex>.zip",
  "sizeBytes": 412873,
  "fileCount": 312
}
```

错误体（`application/problem+json`，与 009 统一错误格式一致，不返回堆栈或密钥）：

```json
{
  "type": "about:blank",
  "title": "Unprocessable Entity",
  "status": 422,
  "code": "RSI_TARGET_VIOLATION",
  "detail": "candidate modified protected file plugins/paper-instructions/index.js",
  "violatedPaths": ["plugins/paper-instructions/index.js"],
  "instance": "/internal/v1/rsi/bundles"
}
```

| 状态码 | `code` | 触发条件 |
| --- | --- | --- |
| `401` | `UNAUTHENTICATED` | 无有效 `rsitok` 或过期 |
| `403` | `FORBIDDEN` | `RSI_OPTIMIZER` 或 `experimentId` 与令牌不符 |
| `422` | `INVALID_BUNDLE_ARCHIVE` | zip 穿越/软链接/敏感路径/必需文件缺失/大小条目超限 |
| `422` | `RSI_TARGET_VIOLATION` | 保护文件变更、白名单外变更、单轮文件/字节限额超限或非法 UTF-8 |
| `422` | `RSI_CANDIDATE_UNREGISTERED` | `parentCandidateVersion` 未在本实验登记 |
| `422` | `BUNDLE_ARTIFACT_MISSING` | 候选运行受理时 `objectKey` 在 S3 不存在（由 `POST /internal/v1/rsi/runs` 返回，不建 `QUEUED` 行） |
| `503` | `RSI_TOKEN_AUTH_DISABLED` | `PAPER_AGENT_RSI_TOKEN_SECRET` 未配置 |

失败请求不得在 `rsi/bundles/` 产生任何 S3 对象；候选运行受理前平台确认 `objectKey` 存在（R04/R05 协同细化）。
