# Contract · S3 Object Storage（`org.paperagent.platform.storage.S3ObjectStore`）

供 005 平台自身与 008 证据读取接口复用；业务代码只依赖 S3 协议。Bean 仅在 `platform.storage.s3.enabled=true` 时注册，调用方用 `ObjectProvider<S3ObjectStore>` 可选注入；`enabled=false` 时不创建 `S3Client`。

## 1. 接口签名（精确全限定类名，供 008 直接调用）

```java
package org.paperagent.platform.storage;

import java.time.Duration;

public interface S3ObjectStore {
    /** 幂等确保 bucket 存在：headBucket 不存在则 createBucket，处理并发已存在冲突。 */
    void ensureBucket();

    /** 上传并校验；返回校验通过的 stat。key 规则见 §2；同 key 覆盖写（见 §4）。 */
    ObjectStat put(String key, byte[] bytes, String contentType);

    /** 按 key 读取完整字节；不存在抛 StorageObjectNotFoundException。 */
    StoredObject get(String key);

    /** 按 key 查询是否存在。 */
    boolean exists(String key);

    /** 按 key 查询元数据（size/contentType/sha256）；不存在抛 StorageObjectNotFoundException。 */
    ObjectStat stat(String key);

    /** 删除单个对象（不存在时幂等成功）。 */
    void delete(String key);

    /** 按业务前缀删除并返回删除对象数：分页 listObjectsV2（maxKeys=1000），删除该页后从头部重新 list 直到为空
     *  （避免边删边用 continuation token 导致漏删/ConcurrentModification）。 */
    int deleteByPrefix(String prefix);

    /** 生成短期受控 GET 预签名 URL（S3Presigner，path-style），ttl 必须 >0 且 <= 1h。 */
    String presignGet(String key, Duration ttl);
}
```

辅助类型：

```java
package org.paperagent.platform.storage;

public record ObjectStat(String key, long size, String contentType, String sha256) {}

public record StoredObject(String key, byte[] bytes, String contentType, String sha256, long size) {}
```

异常（均在 `org.paperagent.platform.storage` 包）：

```java
public class StorageException extends RuntimeException { ... }                    // 通用存储失败
public class InvalidObjectKeyException extends StorageException { ... }           // key 违反 §2
public class StorageIntegrityException extends StorageException { ... }           // 上传校验/sha256 不一致
public class StorageObjectNotFoundException extends StorageException { ... }      // get/stat/presign 不存在（NoSuchKey 或 404）
```

实现类 `S3ObjectStoreImpl` 为 `public class`（构造器：`S3ObjectStoreImpl(S3Client s3Client, S3Presigner presigner, S3StorageProperties properties)`，实现 `InitializingBean`，`afterPropertiesSet()` 调用 `ensureBucket()`），配置类 `S3StorageConfiguration`（`@Configuration` + `@EnableConfigurationProperties(S3StorageProperties.class)`）在 `platform.storage.s3.enabled=true` 时注册 `S3Client`、`S3Presigner`、`S3ObjectStore` Bean。`S3Client` 配置：`UrlConnectionHttpClient`（connectionTimeout 5s / socketTimeout 30s）、`endpointOverride(URI.create(endpoint))`、`region(Region.of(region))`、`StaticCredentialsProvider(AwsBasicCredentials.create(accessKey, secretKey))`、`serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).chunkedEncodingEnabled(false).build())`、`requestChecksumCalculation(WHEN_REQUIRED)`、`responseChecksumValidation(WHEN_REQUIRED)`、`apiCallTimeout 30s / apiCallAttemptTimeout 10s`。注意：不使用 client 级 `.forcePathStyle(true)` 与 serviceConfiguration 同时设置（AWS SDK v2.40 抛 `ForcePathStyle has been configured on both S3Configuration and the client/global level`）；关闭 chunked encoding 是 SeaweedFS 兼容所必需（默认 aws-chunked 流式载荷签名不被接受）。`S3Presigner` 同 endpoint/region/credentials，`serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())`。

## 2. key 规则（强制校验，`InvalidObjectKeyException`）

- 非空、长度 ≤ 1024 字符；不得以 `/` 开头（禁止前导斜杠）；不得含反斜杠 `\`；不得含控制字符（`< 0x20` 或 `0x7F`）。
- 必须以 `evidence/` 或 `artifacts/` 开头。
- 按 `/` 拆分后不得有 `.` 或 `..` 段、不得有空段（禁止 `//`、禁止结尾 `/`）。
- 长度上限 1024 字符；`deleteByPrefix(prefix)` 的 prefix 同样必须以 `evidence/` 或 `artifacts/` 开头且不含 `..` 段/反斜杠/前导 `/`；为空或越界抛 `InvalidObjectKeyException`（不执行任何删除）。空段校验按 key 全部 `/` 拆分（含结尾 `/` 时 key 有末尾空段被拒绝，但 prefix 允许以 `/` 结尾作为目录前缀，例如 `evidence/runs/verify-.../`）。
- 实现 `S3ObjectStoreImpl.deleteByPrefix` 采用「list 一页 → 删除该页 → 从头重新 list」直至空，循环内有上限保护（对象全被删除即退出）；测试用 `FakeS3` 验证 pageSize=2 时 5 个对象全部删除且不误删其他前缀（`S3ObjectStoreTest.deleteByPrefixPaginatesAndDeletesOnlyMatchingObjects`）；真实 SeaweedFS 由 `S3ObjectStoreComposeIT.deletesBatchByPrefixOnRealComposeS3` 验证。
- 负向用例：`S3ObjectStoreTest` 还覆盖伪存储不返回 `sha256` metadata 时回读校验、metadata sha256 不一致时 `put` 清理并抛 `StorageIntegrityException`、`get` 内容与 metadata 不一致抛异常、缺省不存在 `StorageObjectNotFoundException`、presign TTL 校验。
- 不以用户本机私有工作空间路径为上传来源（由调用方只传字节，key 是逻辑 key）。

## 3. SHA-256 校验与 ETag

- `put`：计算 `sha256 = lowercase hex(SHA-256(bytes))`；`PutObjectRequest` 带 `contentType`、`metadata(Map.of("sha256", sha256))`、`contentLength(bytes.length)`。上传成功后调用 `headObject`：若响应 `metadata().get("sha256")` 存在且等于本地 sha256、且 `contentLength()==bytes.length` → 成功返回 `ObjectStat(key, size, contentType, sha256)`。若 metadata 缺失或不匹配，则 `getObject` 回读全部字节重算 sha256 与长度比对；一致才成功；不一致 → 尝试 `deleteObject` 清理，抛 `StorageIntegrityException`（绝不返回成功或留下被当作成功的残缺对象）。
- **禁止拿 SeaweedFS 的 ETag 当 SHA-256**；ETag 不参与校验。
- `get`：`getObject` 读取完整字节；校验 `contentLength`（若已知）与实际字节长度一致；取 metadata `sha256`（缺失时由字节重算），返回 `StoredObject(key, bytes, contentType, sha256, bytes.length)`。若 metadata sha256 存在但与回读字节重算不一致 → 抛 `StorageIntegrityException`（不静默返回损坏对象）。
- `stat`：`headObject` 读取 `contentLength`、`contentType`、metadata `sha256`；metadata 缺失时回读字节重算 sha256；保证返回非空 64 hex。

## 4. 同名 key 策略：同 key 覆盖写（幂等）

- `put` 对已存在 key 采用 S3 `PutObject` 原子替换（覆盖写），并执行 §3 完整校验通过才返回成功；并发写同一 key 时后完成者覆盖，任何一次返回成功都对应其本次提交的完整内容（校验以 `headObject` 的 size+sha256 为准；极端并发交错时最后对象可能属于另一写者，但不会产生半截对象）。
- 不返回 409/412；重试上传同一 key 是幂等且推荐的恢复方式。

## 5. 错误语义

| 场景 | 异常 | 说明 |
| --- | --- | --- |
| key 不合法（前缀/`..`/前导`/`/反斜杠/空段） | `InvalidObjectKeyException` | 不发出 S3 请求 |
| `put` 校验不一致 | `StorageIntegrityException` | 清理该对象后抛出 |
| `get`/`stat`/`presignGet` 对象不存在（`NoSuchKey`、404） | `StorageObjectNotFoundException` | 调用方可按存在性判断 |
| S3 不可达/鉴权失败/其他 SDK 异常 | `StorageException` | 包装 `SdkException` 为 cause，保留清晰信息 |
| `presignGet` ttl ≤ 0 或 > 1h | `IllegalArgumentException` | |

## 6. `S3StorageProperties`（`platform.storage.s3.*`）

| 字段 | 默认 | 环境变量（Compose） | 约束 |
| --- | --- | --- | --- |
| `enabled` | `false` | `S3_ENABLED`（Compose `true`；本地/测试 `false`） | `true` 时注册 Bean 并启动 ensureBucket |
| `endpoint` | `http://127.0.0.1:18333` | `S3_ENDPOINT=http://s3:8333` | 合法 URI |
| `region` | `us-east-1` | `S3_REGION` | 非空 |
| `bucket` | `paper-agent-evidence` | `S3_BUCKET` | 非空，S3 桶名规则 |
| `accessKey` | 空 | `S3_ACCESS_KEY` | enabled 时非空 |
| `secretKey` | 空 | `S3_SECRET_KEY` | enabled 时非空；不得记日志 |

`application.yml` 使用显式占位符（防止 relaxed binding `access-key` 与 `S3_ACCESS_KEY` 不匹配）：
`enabled: "${S3_ENABLED:false}"`、`endpoint: "${S3_ENDPOINT:http://127.0.0.1:18333}"`、`region: "${S3_REGION:us-east-1}"`、`bucket: "${S3_BUCKET:paper-agent-evidence}"`、`access-key: "${S3_ACCESS_KEY:}"`、`secret-key: "${S3_SECRET_KEY:}"`。

## 7. 启动行为

`enabled=true`：Spring 创建 `S3Client`/`S3ObjectStore` 后调用 `ensureBucket()`；`headBucket` 成功即完成；`headBucket` 报 404/`NoSuchBucket` 则 `createBucket(bucket)`，并把 `BucketAlreadyOwnedByYou`/`BucketAlreadyExists`/HTTP 409 视为成功；其他错误（不可达/鉴权失败/凭据缺失）记录 ERROR 日志并抛 `IllegalStateException` 使应用启动失败，容器按 `restart: unless-stopped` 重试（Compose 中 `s3` healthy 后才启动 `platform-app`，正常不触发）。S3 **不加入** `/actuator/health` 聚合：运行期 S3 短暂故障不会让平台健康检查 DOWN。
