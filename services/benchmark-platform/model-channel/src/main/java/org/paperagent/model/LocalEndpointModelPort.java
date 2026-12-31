package org.paperagent.model;

import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** LOCAL_ENDPOINT implementation of the unified ModelPort (contracts/model-channel-api.md §5). */
public class LocalEndpointModelPort implements ModelPort, AutoCloseable {
    public static final Set<String> GENERATION_PARAMETER_WHITELIST = Set.of(
            "temperature", "top_p", "max_tokens", "max_completion_tokens",
            "seed", "stop", "presence_penalty", "frequency_penalty");
    private static final Duration DEFAULT_TIMEOUT = Duration.ofSeconds(120);
    private static final Duration CONNECT_TIMEOUT_CAP = Duration.ofSeconds(10);
    private static final int MAX_UPSTREAM_RESPONSE_BYTES = 16 * 1024 * 1024;
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final Set<String> defaultAdditionalAllowedHosts;
    private final Duration defaultTimeout;
    private final HttpClient httpClient;

    public LocalEndpointModelPort() {
        this(Set.of(), DEFAULT_TIMEOUT);
    }

    public LocalEndpointModelPort(Set<String> defaultAdditionalAllowedHosts, Duration defaultTimeout) {
        this.defaultAdditionalAllowedHosts = defaultAdditionalAllowedHosts == null
                ? Set.of() : Set.copyOf(defaultAdditionalAllowedHosts);
        this.defaultTimeout = defaultTimeout == null || defaultTimeout.isNegative() || defaultTimeout.isZero()
                ? DEFAULT_TIMEOUT : defaultTimeout;
        Duration connectTimeout = this.defaultTimeout.compareTo(CONNECT_TIMEOUT_CAP) < 0
                ? this.defaultTimeout : CONNECT_TIMEOUT_CAP;
        this.httpClient = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(connectTimeout)
                .build();
    }

    @Override
    public void close() {
        httpClient.close();
    }

    @Override
    public ModelCompletionResponse complete(ModelCompletionRequest request) {
        UpstreamResult result = completeRaw(request);
        JsonNode message = result.responseJson().get("choices").get(0).get("message");
        String content = extractTextContent(message);
        String rawJson;
        try {
            rawJson = MAPPER.writeValueAsString(result.responseJson());
        } catch (Exception ex) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应无法序列化");
        }
        return new ModelCompletionResponse(content, result.usage(),
                request.modelDeployment().attribution(), rawJson, result.durationMs());
    }

    /** Single upstream path shared by complete() and ModelRelayServer.
     *  Never forwards caller-supplied generation parameters; only frozen snapshot whitelist keys are sent. */
    public UpstreamResult completeRaw(ModelCompletionRequest request) {
        if (request == null || request.modelDeployment() == null) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", "模型快照不能为空");
        }
        ModelSnapshot snapshot = request.modelDeployment();
        Set<String> allowedHosts = mergedAllowedHosts(request.allowedHosts());
        ModelEndpointValidator.validateModelMode(snapshot.modelMode());
        ModelEndpointValidator.validateBaseUrl(snapshot.baseUrl(), allowedHosts);
        if (!snapshot.enabled() || !"LOCAL_ENDPOINT".equals(snapshot.modelMode())) {
            throw new ModelChannelException(422, "MODEL_DEPLOYMENT_UNAVAILABLE",
                    "当前模型端口仅支持启用的 LOCAL_ENDPOINT 模型快照");
        }
        if (request.messages() == null || request.messages().isEmpty()) {
            throw new ModelChannelException(422, "INVALID_REQUEST", "messages 不能为空");
        }

        String endpoint = resolveEndpoint(snapshot.baseUrl());
        Duration timeout = request.timeout() == null ? defaultTimeout : request.timeout();
        if (timeout.isNegative() || timeout.isZero()) timeout = defaultTimeout;
        ObjectNode body = buildUpstreamBody(snapshot, request);

        HttpRequest.Builder httpRequest = HttpRequest.newBuilder(URI.create(endpoint))
                .timeout(timeout)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
        Object apiKey = snapshot.endpointPolicy().get("apiKey");
        if (apiKey != null && !apiKey.toString().isBlank()) {
            String key = apiKey.toString().trim();
            if (key.indexOf('\r') >= 0 || key.indexOf('\n') >= 0) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", "apiKey 不允许包含换行符");
            }
            httpRequest.header("Authorization", "Bearer " + key);
        }

        long startNanos = System.nanoTime();
        HttpResponse<InputStream> response;
        try {
            response = httpClient.send(httpRequest.build(), HttpResponse.BodyHandlers.ofInputStream());
        } catch (HttpTimeoutException ex) {
            throw new ModelChannelException(504, "MODEL_UPSTREAM_TIMEOUT",
                    "模型上游响应超时（" + timeout.toSeconds() + "s）");
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
        } catch (SocketTimeoutException ex) {
            throw new ModelChannelException(504, "MODEL_UPSTREAM_TIMEOUT",
                    "模型上游响应超时（" + timeout.toSeconds() + "s）");
        } catch (InterruptedIOException ex) {
            Thread.currentThread().interrupt();
            throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
        } catch (IOException ex) {
            throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型上游不可达");
        }
        long durationMs = Math.max(0L, (System.nanoTime() - startNanos) / 1_000_000L);

        int status = response.statusCode();
        byte[] responseBytes;
        try (InputStream in = response.body()) {
            if (status < 200 || status >= 300) {
                // Drain boundedly to allow HTTP keep-alive reuse without exposing upstream error body.
                in.readNBytes(4096);
                throw new ModelChannelException(502, "MODEL_UPSTREAM_HTTP_ERROR", "模型上游返回 HTTP " + status);
            }
            responseBytes = in.readNBytes(MAX_UPSTREAM_RESPONSE_BYTES + 1);
            if (responseBytes.length > MAX_UPSTREAM_RESPONSE_BYTES) {
                throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应体超过 16 MiB 上限");
            }
        } catch (IOException ex) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "读取模型上游响应失败");
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(responseBytes);
        } catch (Exception ex) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应不是合法 JSON");
        }
        if (root == null || !root.isObject()) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应不是 JSON 对象");
        }
        ObjectNode responseJson = (ObjectNode) root;
        JsonNode choices = responseJson.get("choices");
        if (choices == null || !choices.isArray() || choices.isEmpty()
                || choices.get(0) == null || !choices.get(0).isObject()) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应缺少 choices");
        }
        JsonNode message = choices.get(0).get("message");
        if (message == null || !message.isObject()) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应缺少 choices[0].message");
        }
        JsonNode content = message.get("content");
        if (content != null && !(content.isTextual() || content.isNull() || content.isArray())) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游 message.content 类型非法");
        }
        responseJson.put("model", snapshot.modelId());
        return new UpstreamResult(responseJson, parseUsage(responseJson.get("usage")), durationMs);
    }

    private Set<String> mergedAllowedHosts(Set<String> requestAllowedHosts) {
        Set<String> merged = new LinkedHashSet<>(defaultAdditionalAllowedHosts);
        if (requestAllowedHosts != null) merged.addAll(requestAllowedHosts);
        return merged;
    }

    private static String resolveEndpoint(String baseUrl) {
        String cleaned = baseUrl.trim();
        while (cleaned.endsWith("/")) cleaned = cleaned.substring(0, cleaned.length() - 1);
        if (cleaned.endsWith("/v1")) return cleaned + "/chat/completions";
        if (cleaned.endsWith("/chat/completions")) return cleaned;
        return cleaned + "/v1/chat/completions";
    }

    private static ObjectNode buildUpstreamBody(ModelSnapshot snapshot, ModelCompletionRequest request) {
        ObjectNode body = MAPPER.createObjectNode();
        body.put("model", snapshot.modelId());
        body.set("messages", MAPPER.valueToTree(request.messages()));
        if (request.tools() != null) body.set("tools", MAPPER.valueToTree(request.tools()));
        if (request.toolChoice() != null) body.set("tool_choice", MAPPER.valueToTree(request.toolChoice()));
        body.put("stream", false);
        for (Map.Entry<String, Object> entry : snapshot.parameters().entrySet()) {
            String key = entry.getKey();
            if (!GENERATION_PARAMETER_WHITELIST.contains(key)) continue;
            if ("max_completion_tokens".equals(key) && snapshot.parameters().containsKey("max_tokens")) continue;
            if (entry.getValue() != null) body.set(key, MAPPER.valueToTree(entry.getValue()));
        }
        return body;
    }

    private static Usage parseUsage(JsonNode usageNode) {
        if (usageNode == null || !usageNode.isObject()) return new Usage(0, 0, 0);
        return new Usage(longField(usageNode, "prompt_tokens"),
                longField(usageNode, "completion_tokens"),
                longField(usageNode, "total_tokens"));
    }

    private static long longField(JsonNode node, String name) {
        JsonNode value = node.get(name);
        return value != null && value.isNumber() ? value.longValue() : 0L;
    }

    private static String extractTextContent(JsonNode message) {
        JsonNode content = message.get("content");
        JsonNode toolCalls = message.get("tool_calls");
        boolean hasToolCalls = toolCalls != null && toolCalls.isArray() && !toolCalls.isEmpty();
        if (content == null || content.isNull()) {
            if (hasToolCalls) return "";
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE",
                    "模型上游响应缺少文本内容");
        }
        if (content.isTextual()) return content.textValue();
        if (content.isArray()) {
            StringBuilder text = new StringBuilder();
            for (JsonNode part : content) {
                if (part != null && part.isObject() && "text".equals(part.path("type").asString(""))
                        && part.path("text").isTextual()) {
                    text.append(part.get("text").textValue());
                }
            }
            return text.toString();
        }
        throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游 message.content 类型非法");
    }

    public record UpstreamResult(ObjectNode responseJson, Usage usage, long durationMs) {}
}
