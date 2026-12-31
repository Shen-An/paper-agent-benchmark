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
import java.time.Instant;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import tools.jackson.databind.node.ArrayNode;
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

        String protocol = ModelUpstreamPolicy.protocol(snapshot.endpointPolicy());
        Map<String, String> customHeaders = ModelUpstreamPolicy.headers(snapshot.endpointPolicy());
        String endpoint = resolveEndpoint(snapshot.baseUrl(), protocol);
        Duration timeout = request.timeout() == null ? defaultTimeout : request.timeout();
        if (timeout.isNegative() || timeout.isZero()) timeout = defaultTimeout;
        ObjectNode body = buildUpstreamBody(snapshot, request, protocol);

        HttpRequest.Builder httpRequest = HttpRequest.newBuilder(URI.create(endpoint))
                .timeout(timeout)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
        for (Map.Entry<String, String> header : customHeaders.entrySet()) {
            httpRequest.header(header.getKey(), header.getValue());
        }
        Object apiKey = snapshot.endpointPolicy().get("apiKey");
        if (apiKey != null && !apiKey.toString().isBlank()) {
            String key = apiKey.toString().trim();
            if (key.indexOf('\r') >= 0 || key.indexOf('\n') >= 0) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", "apiKey 不允许包含换行符");
            }
            httpRequest.header("Authorization", "Bearer " + key);
        }

        long startNanos = System.nanoTime();
        HttpRequest builtRequest = httpRequest.build();
        HttpResponse<InputStream> response = null;
        for (int attempt = 0; attempt < 2 && response == null; attempt++) {
            try {
                response = httpClient.send(builtRequest, HttpResponse.BodyHandlers.ofInputStream());
            } catch (HttpTimeoutException ex) {
                if (attempt == 0) {
                    if (retryDelay()) continue;
                    throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
                }
                throw new ModelChannelException(504, "MODEL_UPSTREAM_TIMEOUT",
                        "模型上游响应超时（" + timeout.toSeconds() + "s）");
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
            } catch (SocketTimeoutException ex) {
                if (attempt == 0) {
                    if (retryDelay()) continue;
                    throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
                }
                throw new ModelChannelException(504, "MODEL_UPSTREAM_TIMEOUT",
                        "模型上游响应超时（" + timeout.toSeconds() + "s）");
            } catch (InterruptedIOException ex) {
                Thread.currentThread().interrupt();
                throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
            } catch (IOException ex) {
                // Remote gateways occasionally reset a fresh TLS connection or stall a request;
                // one bounded retry covers those transient failures without retrying HTTP errors.
                if (attempt == 0) {
                    if (!retryDelay()) {
                        throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型请求被中断");
                    }
                    continue;
                }
                throw new ModelChannelException(503, "MODEL_ENDPOINT_UNAVAILABLE", "模型上游不可达");
            }
        }
        if (response == null) {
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
        if (ModelUpstreamPolicy.PROTOCOL_RESPONSES.equals(protocol)) {
            responseJson = normalizeResponsesResponse(responseJson, snapshot);
            return new UpstreamResult(responseJson, parseUsage(responseJson.get("usage")), durationMs);
        }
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

    private static boolean retryDelay() {
        try {
            Thread.sleep(200L);
            return true;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private Set<String> mergedAllowedHosts(Set<String> requestAllowedHosts) {
        Set<String> merged = new LinkedHashSet<>(defaultAdditionalAllowedHosts);
        if (requestAllowedHosts != null) merged.addAll(requestAllowedHosts);
        return merged;
    }

    private static String resolveEndpoint(String baseUrl, String protocol) {
        String cleaned = baseUrl.trim();
        while (cleaned.endsWith("/")) cleaned = cleaned.substring(0, cleaned.length() - 1);
        if (ModelUpstreamPolicy.PROTOCOL_RESPONSES.equals(protocol)) {
            if (cleaned.endsWith("/responses")) return cleaned;
            if (cleaned.endsWith("/v1")) return cleaned + "/responses";
            return cleaned + "/v1/responses";
        }
        if (cleaned.endsWith("/v1")) return cleaned + "/chat/completions";
        if (cleaned.endsWith("/chat/completions")) return cleaned;
        return cleaned + "/v1/chat/completions";
    }

    private static ObjectNode buildUpstreamBody(ModelSnapshot snapshot, ModelCompletionRequest request, String protocol) {
        ObjectNode body = MAPPER.createObjectNode();
        body.put("model", snapshot.modelId());
        if (ModelUpstreamPolicy.PROTOCOL_RESPONSES.equals(protocol)) {
            buildResponsesBody(body, snapshot, request);
            return body;
        }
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

    /** Translates the relay's Chat Completions contract into an OpenAI Responses request. */
    private static void buildResponsesBody(ObjectNode body, ModelSnapshot snapshot, ModelCompletionRequest request) {
        ArrayNode input = body.putArray("input");
        for (Map<String, Object> message : request.messages()) {
            JsonNode item = MAPPER.valueToTree(message);
            String role = item.path("role").asText("");
            if ("tool".equals(role)) {
                ObjectNode toolResult = input.addObject();
                toolResult.put("type", "function_call_output");
                toolResult.put("call_id", item.path("tool_call_id").asText(""));
                toolResult.put("output", contentText(item.get("content")));
                continue;
            }
            if ("assistant".equals(role)) {
                String text = contentText(item.get("content"));
                if (!text.isEmpty()) {
                    ObjectNode assistant = input.addObject();
                    assistant.put("role", "assistant");
                    assistant.put("content", text);
                }
                JsonNode toolCalls = item.get("tool_calls");
                if (toolCalls != null && toolCalls.isArray()) {
                    for (JsonNode toolCall : toolCalls) {
                        JsonNode fn = toolCall.path("function");
                        ObjectNode call = input.addObject();
                        call.put("type", "function_call");
                        call.put("call_id", toolCall.path("id").asText(""));
                        call.put("name", fn.path("name").asText(""));
                        JsonNode args = fn.get("arguments");
                        call.put("arguments", args == null || args.isNull() ? "{}"
                                : (args.isTextual() ? args.textValue() : args.toString()));
                    }
                }
                continue;
            }
            if ("system".equals(role) || "developer".equals(role) || "user".equals(role)) {
                ObjectNode messageItem = input.addObject();
                messageItem.put("role", role);
                messageItem.set("content", responsesContent(item.get("content"), true));
            }
        }
        JsonNode tools = request.tools() == null ? null : MAPPER.valueToTree(request.tools());
        if (tools != null && tools.isArray()) {
            ArrayNode convertedTools = body.putArray("tools");
            for (JsonNode tool : tools) {
                if (tool == null || !tool.isObject()) continue;
                JsonNode fn = tool.get("function");
                if (fn != null && fn.isObject()) {
                    ObjectNode converted = convertedTools.addObject();
                    converted.put("type", tool.path("type").asText("function"));
                    converted.put("name", fn.path("name").asText(""));
                    if (fn.has("description")) converted.set("description", fn.get("description"));
                    if (fn.has("parameters")) converted.set("parameters", fn.get("parameters"));
                    if (fn.has("strict")) converted.set("strict", fn.get("strict"));
                } else {
                    convertedTools.add(tool);
                }
            }
            if (convertedTools.isEmpty()) body.remove("tools");
        }
        JsonNode toolChoice = request.toolChoice() == null ? null : MAPPER.valueToTree(request.toolChoice());
        if (toolChoice != null && !toolChoice.isNull()) {
            if (toolChoice.isObject() && toolChoice.path("function").isObject()) {
                ObjectNode converted = body.putObject("tool_choice");
                converted.put("type", toolChoice.path("type").asText("function"));
                converted.put("name", toolChoice.path("function").path("name").asText(""));
            } else {
                body.set("tool_choice", toolChoice);
            }
        }
        body.put("stream", false);
        Map<String, Object> params = snapshot.parameters();
        if (params.containsKey("temperature")) body.set("temperature", MAPPER.valueToTree(params.get("temperature")));
        if (params.containsKey("top_p")) body.set("top_p", MAPPER.valueToTree(params.get("top_p")));
        Object maxTokens = params.containsKey("max_completion_tokens")
                ? params.get("max_completion_tokens") : params.get("max_tokens");
        if (maxTokens != null) body.set("max_output_tokens", MAPPER.valueToTree(maxTokens));
    }

    private static JsonNode responsesContent(JsonNode content, boolean input) {
        if (content == null || content.isNull()) return MAPPER.createArrayNode();
        if (content.isTextual()) return content;
        if (content.isArray()) {
            ArrayNode parts = MAPPER.createArrayNode();
            for (JsonNode part : content) {
                if (part != null && part.isObject() && "text".equals(part.path("type").asText(""))
                        && part.path("text").isTextual()) {
                    ObjectNode converted = parts.addObject();
                    converted.put("type", input ? "input_text" : "output_text");
                    converted.put("text", part.path("text").textValue());
                }
            }
            return parts;
        }
        return MAPPER.valueToTree(contentText(content));
    }

    private static String contentText(JsonNode content) {
        if (content == null || content.isNull()) return "";
        if (content.isTextual()) return content.textValue();
        if (content.isArray()) {
            StringBuilder text = new StringBuilder();
            for (JsonNode part : content) {
                if (part != null && part.isObject() && part.path("text").isTextual()) {
                    text.append(part.path("text").textValue());
                }
            }
            return text.toString();
        }
        return content.toString();
    }

    /** Normalizes a Responses payload into the Chat Completions shape consumed by the relay. */
    private static ObjectNode normalizeResponsesResponse(ObjectNode root, ModelSnapshot snapshot) {
        JsonNode error = root.get("error");
        if (error != null && !error.isNull()) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游 Responses 返回错误");
        }
        JsonNode output = root.get("output");
        if (output == null || !output.isArray()) {
            throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE", "模型上游响应缺少 output");
        }
        StringBuilder text = new StringBuilder();
        List<JsonNode> toolCalls = new ArrayList<>();
        for (JsonNode item : output) {
            if (item == null || !item.isObject()) continue;
            String type = item.path("type").asText("");
            if ("message".equals(type)) {
                JsonNode content = item.get("content");
                if (content != null && content.isArray()) {
                    for (JsonNode part : content) {
                        if (!part.isObject()) continue;
                        String partType = part.path("type").asText("");
                        if (("output_text".equals(partType) || "text".equals(partType))
                                && part.path("text").isTextual()) {
                            text.append(part.path("text").textValue());
                        }
                    }
                }
            } else if ("function_call".equals(type)) {
                toolCalls.add(item);
            }
        }
        if (text.isEmpty() && toolCalls.isEmpty()) {
            boolean incomplete = root.path("incomplete_details").isObject()
                    && root.path("incomplete_details").has("reason");
            if (!incomplete) {
                throw new ModelChannelException(502, "MODEL_UPSTREAM_INVALID_RESPONSE",
                        "模型上游响应缺少文本内容或工具调用");
            }
        }
        ObjectNode normalized = MAPPER.createObjectNode();
        String id = root.path("id").asText("");
        normalized.put("id", id.isBlank() ? "chatcmpl-relay-" + UUID.randomUUID().toString().substring(0, 8) : id);
        normalized.put("object", "chat.completion");
        long created = root.path("created_at").isNumber() ? root.path("created_at").longValue() : Instant.now().getEpochSecond();
        normalized.put("created", created);
        normalized.put("model", snapshot.modelId());
        ArrayNode choices = normalized.putArray("choices");
        ObjectNode choice = choices.addObject();
        choice.put("index", 0);
        ObjectNode message = choice.putObject("message");
        message.put("role", "assistant");
        if (!text.isEmpty() || toolCalls.isEmpty()) {
            message.put("content", text.toString());
        } else {
            message.putNull("content");
        }
        if (!toolCalls.isEmpty()) {
            ArrayNode convertedCalls = message.putArray("tool_calls");
            for (JsonNode call : toolCalls) {
                ObjectNode convertedCall = convertedCalls.addObject();
                String callId = call.path("call_id").asText("");
                convertedCall.put("id", callId.isBlank() ? call.path("id").asText("call_" + convertedCalls.size()) : callId);
                convertedCall.put("type", "function");
                ObjectNode function = convertedCall.putObject("function");
                function.put("name", call.path("name").asText(""));
                JsonNode args = call.get("arguments");
                function.put("arguments", args == null || args.isNull() ? "{}"
                        : (args.isTextual() ? args.textValue() : args.toString()));
            }
        }
        String finishReason = !toolCalls.isEmpty() ? "tool_calls"
                : ("max_output_tokens".equals(root.path("incomplete_details").path("reason").asText(""))
                        ? "length" : "stop");
        choice.put("finish_reason", finishReason);
        JsonNode usage = root.get("usage");
        ObjectNode normalizedUsage = normalized.putObject("usage");
        normalizedUsage.put("prompt_tokens", longField(usage, "input_tokens"));
        normalizedUsage.put("completion_tokens", longField(usage, "output_tokens"));
        normalizedUsage.put("total_tokens", longField(usage, "total_tokens"));
        return normalized;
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
