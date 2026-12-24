# Contract · S3 证据对象布局与读取接口

**存储**：SeaweedFS `chrislusf/seaweedfs` S3 兼容端点 `http://s3:8333`（桶 `paper-agent-evidence`，可配 `S3_BUCKET`）；005 已落盘 `org.paperagent.platform.storage.S3ObjectStore`（`put(key, bytes, contentType)` 返回 `ObjectStat(key, size, contentType, sha256)`、`get(key)` 返回 `StoredObject(key, bytes, contentType, sha256, size)`、`stat(key)` 返回 `ObjectStat`、`exists`/`delete`/`deleteByPrefix`/`presignGet`；`S3StorageConfiguration` 配 `forcePathStyle(true)` + `UrlConnectionHttpClient` + `platform.storage.s3.*` 属性，仅 `enabled=true` 时注册 bean，允许前缀 `evidence/`、`artifacts/`，异常类型 `StorageObjectNotFoundException`/`InvalidObjectKeyException`/`StorageIntegrityException`）。H2 测试默认 `platform.storage.s3.enabled=false`，平台证据读取用 `ObjectProvider<S3ObjectStore>` 可选注入，避免单测启动失败。
**字段权威**：`EvidenceItem.*`、`S3EvidenceUpload.*` 见 [data-model.md](../data-model.md) §4.6。

## 1. 对象 key 模板

```text
evidence/runs/{runId}/{caseId}/{evidenceId}-answer.md
evidence/runs/{runId}/{caseId}/{evidenceId}-artifact-<safeFileName>
evidence/runs/{runId}/{caseId}/{evidenceId}-sandbox.log
evidence/runs/{runId}/{caseId}/{evidenceId}-rule-trace.json
evidence/runs/{runId}/{caseId}/{evidenceId}-attribution.json
```

- `<safeFileName>` 白名单清洗：移除路径分隔符（`/`、`\`）、`..` 与控制字符，仅保留 `[A-Za-z0-9._-]`，空则回退 `artifact.bin`。
- 所有权前缀硬约束：所有 `objectKey` 必须以 `"evidence/runs/" + runId + "/"` 开头；Worker 提交 `results` 时违反 → `422` 整批拒绝；平台读取证据时违反 → `404`。
- `evidence_json` 只放摘要/定位/key/sha256/sizeBytes/contentType；大对象绝不整段塞进 MySQL `TEXT`/`JSON`。

## 2. 上传与 SHA-256 校验（SeaweedFS 实测口径）

1. Worker 计算字节 `SHA-256` hex（64 位小写），`PutObject` 时带 metadata `{"sha256": "<hex>"}` 与 `contentType`，`contentLength` 为字节数。
2. 上传后调用 `headObject`：`headObject().metadata().get("sha256")` 与本地 hex 一致且 `headObject().contentLength()` 与字节数一致才判定成功（SeaweedFS 实测 `HeadObject` 原样返回 `x-amz-meta-sha256` 与 `Content-Length`；**不要**拿 ETag 当 SHA-256）。
3. 若 SeaweedFS 特定部署未返回自定义 metadata，回退 `getObject` 重读字节重算 SHA-256 校验一致；上传失败重试 2 次，仍失败则**不**登记 `objectKey` 并把该题记 `INFRA_ERROR`（不能声称证据已存实际没存）。
4. 桶就绪：005 的 `S3ObjectStoreImpl.afterPropertiesSet()` 已在启动时调用 `ensureBucket()` 幂等建桶；`put` 自身已校验 key 前缀与大小/SHA-256，Worker 独立于平台实现同口径的 SDK v2 上传与 `headObject` 校验（不依赖 `platform-app` 模块）。

## 3. 平台读取接口 `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`

- 归属校验：run 存在（否则 `404 BENCHMARK_RUN_NOT_FOUND`）、result 属于该 run（否则 `404 RESULT_NOT_FOUND`）、`evidenceId` 在该结果 `evidence_json` 中（否则 `404 NOT_FOUND`）；Worker Token 调此接口 `401`/`403`。
- 有 `objectKey`：再次校验前缀 `"evidence/runs/" + runId + "/"`；用 `ObjectProvider<S3ObjectStore>` 取 bean（缺失 → `404`），调 `store.get(objectKey)` 得到 `StoredObject(bytes, contentType, sha256, size)`（005 实现已做大小/SHA-256 校验，捕获 `StorageObjectNotFoundException`/`StorageIntegrityException`/`InvalidObjectKeyException` → `404`，不抛 `500`）；响应 `200`：
  - `Content-Type`: evidence `contentType`（缺省 `application/octet-stream`）；
  - `Content-Disposition`: `text/plain`、`text/markdown`、`application/json` 用 `inline; filename="<safeName>"`，其余用 `attachment; filename="<safeName>"`（防存储型 XSS，不回显原始路径）；
  - `X-Paper-Agent-Evidence-Sha256`: `<64hex>`。
- 无 `objectKey`（内联）：`200 application/json` 该 `EvidenceItem` 对象并带 `X-Paper-Agent-Evidence-Sha256`（若有）。
- 前端展示：JSON/text 用 `<pre>` 纯文本预览（React 默认转义，禁止 `dangerouslySetInnerHTML`）；二进制显示元信息或 Blob 下载后 `URL.revokeObjectURL`。
