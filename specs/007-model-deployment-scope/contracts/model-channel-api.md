# Contract · `model-channel` 精确 Java API

Maven 坐标：`org.paperagent:model-channel:0.1.0-SNAPSHOT`（纯 Java 库 JAR，Java 21，Jackson 3 `tools.jackson.databind.*`，无 Spring 依赖）。所有公开类位于 **`org.paperagent.model`** 包下。

## 1. 基础与序列化

```java
public final class org.paperagent.model.CanonicalJson {
    private CanonicalJson();
    public static String canonicalize(tools.jackson.databind.JsonNode node);
    public static String sha256(String canonical);                 // 64 位小写 hex
    public static tools.jackson.databind.JsonNode parse(tools.jackson.databind.ObjectMapper mapper, String json);
}

public class org.paperagent.model.ModelChannelException extends RuntimeException {
    public ModelChannelException(int httpStatus, String code, String message);
    public int httpStatus();
    public String code();                                          // 见第 8 节错误码
}
```

`ModelChannelException.message` 及任何日志**绝不包含** API Key、`Authorization`、`channelToken` 明文或完整对话正文。

## 2. 模型快照与指纹

```java
public record org.paperagent.model.ModelSnapshot(
        String id, String displayName, String provider, String modelId,
        String modelMode, String revisionLabel, String revisionStatus,
        String modelFingerprint, java.util.Map<String,Object> parameters,
        java.util.Map<String,Object> endpointPolicy, boolean enabled) {
    public ModelSnapshot { /* null/blank revisionLabel -> "UNPINNED"; parameters/endpointPolicy -> Map.copyOf 不可变 */ }
    public String modelDeploymentId();
    public String baseUrl();
    public java.util.Map<String,Object> attribution();
}

public final class org.paperagent.model.ModelFingerprint {
    public static String compute(String modelMode, String provider, String modelId,
                                 String revisionLabel, Object parameters, Object endpointPolicy);
}
```

`attribution()` 固定 7 键顺序：`modelDeploymentId`, `modelMode`, `modelProvider`, `modelId`, `revisionLabel`, `revisionStatus`, `modelFingerprint`。

## 3. 端点安全与模式校验

```java
public final class org.paperagent.model.ModelEndpointValidator {
    public static final java.util.Set<String> DEFAULT_ALLOWED_HOSTS; // 127.0.0.1, localhost, host.docker.internal
    public static final java.util.Set<String> SUPPORTED_MODEL_MODES; // PLATFORM_GATEWAY, LOCAL_ENDPOINT, BYOK
    public static java.util.Set<String> effectiveAllowedHosts(java.util.Set<String> additionalAllowedHosts);
    public static void validateBaseUrl(String baseUrl, java.util.Set<String> additionalAllowedHosts);
    public static void validateModelMode(String modelMode);
    public static void requireUsableForCloudRun(ModelSnapshot snapshot, java.util.Set<String> additionalAllowedHosts);
}
```

- `validateBaseUrl` 失败 → `ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", 中文原因)`；精确主机匹配，禁止 `endsWith`、userinfo、非 http/https，HttpClient `followRedirects(NEVER)`。
- `requireUsableForCloudRun` 固定抛 `ModelChannelException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", 中文原因)`（供 008 运行准入）。

## 4. RuntimeProfile、评分器版本与可比作用域

```java
public final class org.paperagent.model.RuntimeProfileSupport {
    public static final String DEFAULT_DSH_VERSION = "0.2.2-rc.5";
    public static final String DEFAULT_TOOL_POLICY_VERSION = "restricted-tools-v1";
    public static final String DEFAULT_NETWORK_POLICY = "ISOLATED";
    public static final double DEFAULT_MAX_CPUS = 4.0;
    public static final long DEFAULT_MAX_MEMORY_MB = 8192L;
    public static final java.util.Set<String> SUPPORTED_EVALUATOR_VERSIONS; // rules-v1
    public static java.util.Map<String,Object> normalize(Object rawProfile);
    public static java.util.Map<String,Object> normalize(Object rawProfile, double maxCpus, long maxMemoryMb);
    public static String runtimeProfileDigest(Object rawProfile);
    public static int resolveWallTimeoutSeconds(Object rawProfile, String caseType);
    public static String evaluatorVersionId(Object rawEvaluatorVersionId);
}

public record org.paperagent.model.ComparisonScope(
        String agentKey, String benchmarkSuiteId, String modelDeploymentId,
        String runtimeProfileDigest, String evaluatorVersion) {
    public ComparisonScope { /* 五字段均非 null 非 blank，否则 IllegalArgumentException */ }
    public java.util.Map<String,Object> toMap();   // 恰好 5 个精确字段名
}

public final class org.paperagent.model.ComparisonScopeSupport {
    public static ComparisonScope scope(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                        String runtimeProfileDigest, String evaluatorVersion);
    public static String comparisonScopeKey(ComparisonScope scope);
    public static String comparisonScopeKey(String agentKey, String benchmarkSuiteId, String modelDeploymentId,
                                            String runtimeProfileDigest, String evaluatorVersion);
    public static String comparisonScopeKey(java.util.Map<String,?> scopeMap);
}
```

## 5. 统一模型端口（ModelPort）

```java
public interface org.paperagent.model.ModelPort {
    ModelCompletionResponse complete(ModelCompletionRequest request);
}

public record org.paperagent.model.ModelCompletionRequest(
        ModelSnapshot modelDeployment, java.util.List<java.util.Map<String,Object>> messages,
        String idempotencyKey, java.util.Set<String> allowedHosts,
        java.time.Duration timeout, Object tools, Object toolChoice) {
    public ModelCompletionRequest(ModelSnapshot modelDeployment,
                                  java.util.List<java.util.Map<String,Object>> messages,
                                  String idempotencyKey); // allowedHosts=Set.of(), timeout=null, tools/toolChoice=null
}

public record org.paperagent.model.Usage(long promptTokens, long completionTokens, long totalTokens) {}

public record org.paperagent.model.ModelCompletionResponse(
        String content, Usage usage, java.util.Map<String,Object> attribution,
        String rawResponseJson, long durationMs) {}

public class org.paperagent.model.LocalEndpointModelPort implements ModelPort {
    public LocalEndpointModelPort();                                   // 默认白名单 + 120s 超时
    public LocalEndpointModelPort(java.util.Set<String> defaultAdditionalAllowedHosts, java.time.Duration defaultTimeout);
    @Override public ModelCompletionResponse complete(ModelCompletionRequest request);
    public UpstreamResult completeRaw(ModelCompletionRequest request);  // relay 与 complete 共用
    public record UpstreamResult(tools.jackson.databind.node.ObjectNode responseJson,
                                 Usage usage, long durationMs) {}
}
```

`LocalEndpointModelPort.completeRaw` 行为：
1. 先校验 `modelDeployment` 的 `modelMode`（`INVALID_MODEL_DEPLOYMENT`）与 `baseUrl` 白名单（`INVALID_MODEL_DEPLOYMENT`），再校验 `enabled` 与 `LOCAL_ENDPOINT`（`MODEL_DEPLOYMENT_UNAVAILABLE`），最后校验 `messages` 非空；校验失败时**不发起上游请求**。
2. Endpoint URL：`baseUrl` 去尾 `/`，若以 `/v1` 结尾拼 `/chat/completions`，若以 `/chat/completions` 结尾原样，否则拼 `/v1/chat/completions`。
3. 上游 JSON：`model` = 冻结 `modelId`；`messages` = `request.messages()`；可选 `tools`/`tool_choice`；强制 `stream: false`；仅从冻结 `parameters` 中白名单生成键（`temperature, top_p, max_tokens, max_completion_tokens, seed, stop, presence_penalty, frequency_penalty`）写入；`max_tokens` 与 `max_completion_tokens` 不同时输出；`endpointPolicy.apiKey` 非空则加 `Authorization: Bearer <apiKey>`（绝不记录）。
4. `HttpClient` `version(HTTP_1_1)`、`followRedirects(NEVER)`、连接超时 `min(timeout, 10s)`、请求超时 `defaultTimeout` 或 `request.timeout()`。
5. 上游非 2xx → `502 MODEL_UPSTREAM_HTTP_ERROR`；超时 → `504 MODEL_UPSTREAM_TIMEOUT`；IO/中断/拒绝 → `503 MODEL_ENDPOINT_UNAVAILABLE`；非法 JSON 或缺 `choices[0].message` → `502 MODEL_UPSTREAM_INVALID_RESPONSE`。任何错误都**绝不返回伪补全文本**。

## 6. 通道令牌、租约与用量

```java
public record org.paperagent.model.ChannelGrantSpec(
        String executionId, String runId, long epoch, ModelSnapshot modelSnapshot,
        java.util.Set<String> allowedHosts, java.time.Duration ttl,
        java.time.Duration upstreamTimeout, java.util.function.BooleanSupplier activeCheck) {
    public ChannelGrantSpec(String executionId, String runId, long epoch, ModelSnapshot modelSnapshot,
                            java.util.Set<String> allowedHosts, java.time.Duration ttl,
                            java.time.Duration upstreamTimeout); // activeCheck = null
}

public record org.paperagent.model.ChannelUsage(
        long calls, long errorCount, long promptTokens,
        long completionTokens, long totalTokens, String lastErrorCode) {}

/** errorCount 表示上游调用失败次数（超时、不可达、非 2xx、非法响应），
 *  鉴权 401 与模型名篡改 422 不计入；008 依据 errorCount > 0 判 INFRA_ERROR。 */

public final class org.paperagent.model.ChannelGrant {
    public String executionId();
    public String runId();
    public long epoch();
    public ModelSnapshot modelSnapshot();
    public java.util.Set<String> allowedHosts();
    public java.time.Instant expiresAt();
    public java.time.Duration upstreamTimeout();
    public java.util.function.BooleanSupplier activeCheck();
    public boolean isValidAt(java.time.Instant now);
    public ChannelUsage usageSnapshot();
}

public final class org.paperagent.model.ChannelTokenRegistry {
    public ChannelTokenRegistry();
    public ChannelTokenRegistry(java.time.Clock clock);
    public String issue(ChannelGrantSpec spec);                  // 32B SecureRandom -> 43 字符 Base64URL，无填充
    public ChannelGrant findValid(String token);                 // 无效/撤销/过期/activeCheck false 或异常 -> null
    public void revoke(String token);
    public int revokeByExecutionId(String executionId);
    public int revokeByRunId(String runId);
    public int cleanupExpired();
    public ChannelUsage usageOf(String token);
    public ChannelUsage usageByExecutionId(String executionId);  // 撤销后仍可查归档用量
}
```

- 同 `executionId` 重复 `issue`：先撤销同执行旧 token，保证单次沙箱执行一个活跃 token。
- `findValid` 对 `activeCheck` 异常一律 fail-closed 返回 null；token 原文仅存内存 Map 索引，绝不打日志。

## 7. 内嵌 Relay 服务器

```java
public final class org.paperagent.model.ModelRelayServer implements AutoCloseable {
    public ModelRelayServer(String bindHost, int port, ChannelTokenRegistry registry,
                            LocalEndpointModelPort modelPort);
    public ModelRelayServer(String bindHost, int port, String advertisedHost,
                            ChannelTokenRegistry registry, LocalEndpointModelPort modelPort);
    public void start();                    // 非阻塞启动，port=0 时 OS 分配
    public int port();
    public String baseUrl();                // http://<advertisedHost>:<port>/v1
    public void stop(int delaySeconds);
    @Override public void close();          // stop(0)
}
```

详细 HTTP 契约见 [relay-openapi.md](./relay-openapi.md)。

## 8. 错误码总表

| code | httpStatus | 触发场景 |
| --- | --- | --- |
| `INVALID_MODEL_DEPLOYMENT` | 422 | 非法 `modelMode` / `baseUrl` / 非空要求不满足 |
| `MODEL_DEPLOYMENT_UNAVAILABLE` | 422 | `requireUsableForCloudRun` / `completeRaw` 快照停用或非 `LOCAL_ENDPOINT` 或端点不合白名单 |
| `INVALID_RUNTIME_PROFILE` | 422 | `runtimeProfile` 字段或限额非法 |
| `INVALID_EVALUATOR_VERSION` | 422 | `evaluatorVersionId` 不在 `rules-v1` |
| `MODEL_UPSTREAM_TIMEOUT` | 504 | 上游请求超时 |
| `MODEL_ENDPOINT_UNAVAILABLE` | 503 | 连接拒绝/主机不可达/请求中断 |
| `MODEL_UPSTREAM_HTTP_ERROR` | 502 | 上游非 2xx |
| `MODEL_UPSTREAM_INVALID_RESPONSE` | 502 | 上游响应非 JSON / 缺 `choices[0].message` / `content` 非字符串或文本且无 `tool_calls` |
| `INVALID_CHANNEL_TOKEN` | 401 | relay `Authorization` 缺失、格式错误、token 不存在/过期/撤销/租约失效 |
| `MODEL_LOCK_VIOLATION` | 422 | relay 请求体 `model` 与冻结 `modelId` 不一致 |
| `INVALID_REQUEST` | 400 / 422 | relay 请求体非 JSON 对象（400）或 `messages` 缺失/为空（422） |
| `PAYLOAD_TOO_LARGE` | 413 | relay 请求体超过 8 MiB |
| `NOT_FOUND` | 404 | relay 未注册路径/方法 |

**故障计数约定**：仅上游调用失败（超时/不可达/非 2xx/非法响应）累加 `ChannelGrant.upstreamFailureCount` 与 `lastUpstreamErrorCode`；鉴权 401 与参数篡改 422 不计入，供 008 精确判 `INFRA_ERROR`。
