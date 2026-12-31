package org.paperagent.model;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.lang.System.Logger.Level;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/** Embedded OpenAI-compatible controlled model relay (contracts/relay-openapi.md). */
public final class ModelRelayServer implements AutoCloseable {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final int MAX_BODY_BYTES = 8 * 1024 * 1024;
    private static final int MAX_CONCURRENT_REQUESTS = 32;
    private static final System.Logger LOG = System.getLogger(ModelRelayServer.class.getName());

    private final String bindHost;
    private final int requestedPort;
    private final String advertisedHost;
    private final ChannelTokenRegistry registry;
    private final LocalEndpointModelPort modelPort;
    private final Semaphore concurrencyGate = new Semaphore(MAX_CONCURRENT_REQUESTS);
    private volatile HttpServer server;
    private ExecutorService executor;

    public ModelRelayServer(String bindHost, int port, ChannelTokenRegistry registry,
                            LocalEndpointModelPort modelPort) {
        this(bindHost, port, "0.0.0.0".equals(bindHost) ? "127.0.0.1" : bindHost, registry, modelPort);
    }

    public ModelRelayServer(String bindHost, int port, String advertisedHost,
                            ChannelTokenRegistry registry, LocalEndpointModelPort modelPort) {
        this.bindHost = bindHost == null || bindHost.isBlank() ? "127.0.0.1" : bindHost;
        this.requestedPort = port;
        this.advertisedHost = advertisedHost == null || advertisedHost.isBlank() ? this.bindHost : advertisedHost;
        this.registry = registry == null ? new ChannelTokenRegistry() : registry;
        this.modelPort = modelPort == null ? new LocalEndpointModelPort() : modelPort;
    }

    public synchronized void start() {
        if (server != null) return;
        try {
            server = HttpServer.create(new InetSocketAddress(bindHost, requestedPort), 0);
            executor = Executors.newVirtualThreadPerTaskExecutor();
            server.setExecutor(executor);
            server.createContext("/", this::handle);
            server.start();
        } catch (IOException ex) {
            throw new IllegalStateException("无法启动受控模型通道监听 " + bindHost + ":" + requestedPort, ex);
        }
    }

    public int port() {
        if (server == null) throw new IllegalStateException("relay 尚未启动");
        return server.getAddress().getPort();
    }

    public String baseUrl() {
        return "http://" + advertisedHost + ":" + port() + "/v1";
    }

    public synchronized void stop(int delaySeconds) {
        if (server != null) {
            server.stop(Math.max(0, delaySeconds));
            server = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
    }

    @Override
    public void close() {
        stop(0);
    }

    private void handle(HttpExchange exchange) throws IOException {
        String path = exchange.getRequestURI().getPath();
        String method = exchange.getRequestMethod().toUpperCase(Locale.ROOT);
        if (!concurrencyGate.tryAcquire()) {
            try {
                sendError(exchange, 429, "rate_limit_error", "RELAY_OVERLOADED", "受控模型通道并发已满，请稍后重试");
            } finally {
                exchange.close();
            }
            return;
        }
        try {
            if ("GET".equals(method) && ("/v1/models".equals(path) || "/models".equals(path))) {
                handleModels(exchange);
            } else if ("POST".equals(method)
                    && ("/v1/chat/completions".equals(path) || "/chat/completions".equals(path))) {
                handleCompletions(exchange);
            } else {
                sendError(exchange, 404, "invalid_request_error", "NOT_FOUND", "Not found");
            }
        } catch (RuntimeException ex) {
            LOG.log(Level.WARNING, () -> "relay internal error path=" + path + " type=" + ex.getClass().getSimpleName());
            if (exchange.getResponseCode() == -1) {
                sendError(exchange, 500, "server_error", "RELAY_INTERNAL_ERROR", "受控模型通道内部错误");
            }
        } finally {
            concurrencyGate.release();
            exchange.close();
        }
    }

    private void handleModels(HttpExchange exchange) throws IOException {
        ChannelGrant grant = registry.findValid(extractToken(exchange));
        if (grant == null) {
            sendError(exchange, 401, "authentication_error", "INVALID_CHANNEL_TOKEN",
                    "Invalid or expired channel token");
            return;
        }
        ObjectNode root = MAPPER.createObjectNode();
        root.put("object", "list");
        ArrayNode data = root.putArray("data");
        ObjectNode model = data.addObject();
        model.put("id", grant.modelSnapshot().modelId());
        model.put("object", "model");
        model.put("created", 0);
        model.put("owned_by", "paper-agent-relay");
        setAttributionHeaders(exchange, grant.modelSnapshot());
        sendJson(exchange, 200, root);
    }

    private void handleCompletions(HttpExchange exchange) throws IOException {
        ChannelGrant grant = registry.findValid(extractToken(exchange));
        if (grant == null) {
            sendError(exchange, 401, "authentication_error", "INVALID_CHANNEL_TOKEN",
                    "Invalid or expired channel token");
            return;
        }
        String contentLengthHeader = exchange.getRequestHeaders().getFirst("Content-Length");
        if (contentLengthHeader != null && !contentLengthHeader.isBlank()) {
            try {
                if (Long.parseLong(contentLengthHeader.trim()) > MAX_BODY_BYTES) {
                    sendError(exchange, 413, "invalid_request_error", "PAYLOAD_TOO_LARGE", "请求体超过 8 MiB 上限");
                    return;
                }
            } catch (NumberFormatException ex) {
                sendError(exchange, 400, "invalid_request_error", "INVALID_REQUEST", "非法的 Content-Length");
                return;
            }
        }
        byte[] raw = exchange.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
        if (raw.length > MAX_BODY_BYTES) {
            sendError(exchange, 413, "invalid_request_error", "PAYLOAD_TOO_LARGE", "请求体超过 8 MiB 上限");
            return;
        }
        JsonNode body;
        try {
            body = MAPPER.readTree(raw);
        } catch (Exception ex) {
            sendError(exchange, 400, "invalid_request_error", "INVALID_REQUEST", "请求体不是合法 JSON");
            return;
        }
        if (body == null || !body.isObject()) {
            sendError(exchange, 400, "invalid_request_error", "INVALID_REQUEST", "请求体必须是 JSON 对象");
            return;
        }
        ObjectNode request = (ObjectNode) body;
        JsonNode messagesNode = request.get("messages");
        if (messagesNode == null || !messagesNode.isArray() || messagesNode.isEmpty()) {
            sendError(exchange, 422, "invalid_request_error", "INVALID_REQUEST", "messages 必须是非空数组");
            return;
        }
        ModelSnapshot snapshot = grant.modelSnapshot();
        JsonNode modelNode = request.get("model");
        if (modelNode != null && !modelNode.isNull()
                && (!modelNode.isTextual() || !snapshot.modelId().equals(modelNode.textValue().trim()))) {
            sendError(exchange, 422, "invalid_request_error", "MODEL_LOCK_VIOLATION",
                    "请求 model 与令牌冻结模型不一致");
            return;
        }

        List<Map<String, Object>> messages;
        try {
            messages = MAPPER.convertValue(messagesNode, new TypeReference<List<Map<String, Object>>>() {});
        } catch (Exception ex) {
            sendError(exchange, 422, "invalid_request_error", "INVALID_REQUEST", "messages 元素格式非法");
            return;
        }
        if (messages == null || messages.isEmpty()) {
            sendError(exchange, 422, "invalid_request_error", "INVALID_REQUEST", "messages 必须是非空数组");
            return;
        }

        // Forced generation parameters: default temperature 0 when snapshot does not pin it,
        // so sandbox-supplied temperature (e.g. 1.5) is never forwarded upstream.
        Map<String, Object> forcedParameters = new LinkedHashMap<>();
        forcedParameters.put("temperature", 0.0);
        for (Map.Entry<String, Object> entry : snapshot.parameters().entrySet()) {
            if (LocalEndpointModelPort.GENERATION_PARAMETER_WHITELIST.contains(entry.getKey())
                    && entry.getValue() != null) {
                forcedParameters.put(entry.getKey(), entry.getValue());
            }
        }
        ModelSnapshot forcedSnapshot = new ModelSnapshot(
                snapshot.id(), snapshot.displayName(), snapshot.provider(), snapshot.modelId(),
                snapshot.modelMode(), snapshot.revisionLabel(), snapshot.revisionStatus(),
                snapshot.modelFingerprint(), forcedParameters, snapshot.endpointPolicy(), snapshot.enabled());

        JsonNode tools = request.get("tools");
        JsonNode toolChoice = request.get("tool_choice");
        ModelCompletionRequest completionRequest = new ModelCompletionRequest(
                forcedSnapshot, messages, null, grant.allowedHosts(),
                grant.upstreamTimeout(), tools, toolChoice);

        LocalEndpointModelPort.UpstreamResult upstream;
        try {
            upstream = modelPort.completeRaw(completionRequest);
        } catch (ModelChannelException ex) {
            grant.recordUpstreamFailure(ex.code());
            int status = "MODEL_UPSTREAM_TIMEOUT".equals(ex.code()) ? 504 : 502;
            sendError(exchange, status, "upstream_error", ex.code(), ex.getMessage());
            return;
        }
        grant.recordSuccess(upstream.usage());
        setAttributionHeaders(exchange, snapshot);

        LOG.log(Level.INFO, () -> "relay completion ok executionId=" + grant.executionId()
                + " runId=" + grant.runId() + " modelDeploymentId=" + snapshot.id()
                + " durationMs=" + upstream.durationMs()
                + " promptTokens=" + upstream.usage().promptTokens()
                + " completionTokens=" + upstream.usage().completionTokens());

        boolean stream = request.path("stream").isBoolean() && request.path("stream").booleanValue();
        if (stream) {
            writeSse(exchange, upstream, snapshot, request.path("stream_options").path("include_usage").booleanValue());
        } else {
            sendJson(exchange, 200, upstream.responseJson());
        }
    }

    private void writeSse(HttpExchange exchange, LocalEndpointModelPort.UpstreamResult upstream,
                          ModelSnapshot snapshot, boolean includeUsage) throws IOException {
        ObjectNode root = upstream.responseJson();
        JsonNode choice0 = root.path("choices").get(0);
        JsonNode message = choice0.path("message");
        String id = root.path("id").isTextual() && !root.path("id").textValue().isBlank()
                ? root.path("id").textValue()
                : "chatcmpl-relay-" + UUID.randomUUID().toString().substring(0, 8);
        long created = root.path("created").isNumber()
                ? root.path("created").longValue() : Instant.now().getEpochSecond();
        String model = snapshot.modelId();

        exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-cache");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream out = exchange.getResponseBody()) {
            writeEvent(out, chunk(id, created, model, deltaText("role", "assistant"), null));

            JsonNode content = message.get("content");
            StringBuilder text = new StringBuilder();
            if (content != null && content.isTextual()) {
                text.append(content.textValue());
            } else if (content != null && content.isArray()) {
                for (JsonNode part : content) {
                    if (part != null && part.isObject() && "text".equals(part.path("type").asString(""))
                            && part.path("text").isTextual()) {
                        text.append(part.get("text").textValue());
                    }
                }
            }
            if (!text.isEmpty()) {
                writeEvent(out, chunk(id, created, model, deltaText("content", text.toString()), null));
            }

            JsonNode toolCalls = message.get("tool_calls");
            boolean hasToolCalls = toolCalls != null && toolCalls.isArray() && !toolCalls.isEmpty();
            if (hasToolCalls) {
                for (int i = 0; i < toolCalls.size(); i++) {
                    JsonNode tc = toolCalls.get(i);
                    JsonNode fn = tc.path("function");
                    ObjectNode first = MAPPER.createObjectNode();
                    first.put("index", i);
                    first.put("id", tc.path("id").asString("call_" + i));
                    first.put("type", "function");
                    ObjectNode fnFirst = first.putObject("function");
                    fnFirst.put("name", fn.path("name").asString(""));
                    fnFirst.put("arguments", "");
                    ArrayNode tcArray1 = MAPPER.createArrayNode();
                    tcArray1.add(first);
                    ObjectNode delta1 = MAPPER.createObjectNode();
                    delta1.set("tool_calls", tcArray1);
                    writeEvent(out, chunk(id, created, model, delta1, null));

                    JsonNode args = fn.get("arguments");
                    String arguments = "";
                    if (args != null && !args.isNull()) {
                        arguments = args.isTextual() ? args.textValue() : args.toString();
                    }
                    ObjectNode second = MAPPER.createObjectNode();
                    second.put("index", i);
                    ObjectNode fnSecond = second.putObject("function");
                    fnSecond.put("arguments", arguments);
                    ArrayNode tcArray2 = MAPPER.createArrayNode();
                    tcArray2.add(second);
                    ObjectNode delta2 = MAPPER.createObjectNode();
                    delta2.set("tool_calls", tcArray2);
                    writeEvent(out, chunk(id, created, model, delta2, null));
                }
            }

            String finishReason = choice0.path("finish_reason").isTextual()
                    && !choice0.path("finish_reason").textValue().isBlank()
                    ? choice0.path("finish_reason").textValue()
                    : (hasToolCalls ? "tool_calls" : "stop");
            writeEvent(out, chunk(id, created, model, MAPPER.createObjectNode(), finishReason));

            if (includeUsage) {
                ObjectNode usageChunk = MAPPER.createObjectNode();
                usageChunk.put("id", id);
                usageChunk.put("object", "chat.completion.chunk");
                usageChunk.put("created", created);
                usageChunk.put("model", model);
                usageChunk.putArray("choices");
                ObjectNode usage = usageChunk.putObject("usage");
                Usage u = upstream.usage();
                usage.put("prompt_tokens", u.promptTokens());
                usage.put("completion_tokens", u.completionTokens());
                usage.put("total_tokens", u.totalTokens());
                writeEvent(out, usageChunk);
            }
            out.write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
        }
    }

    private static ObjectNode deltaText(String field, String value) {
        ObjectNode delta = MAPPER.createObjectNode();
        delta.put(field, value);
        return delta;
    }

    private static ObjectNode chunk(String id, long created, String model, ObjectNode delta, String finishReason) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("id", id);
        root.put("object", "chat.completion.chunk");
        root.put("created", created);
        root.put("model", model);
        ArrayNode choices = root.putArray("choices");
        ObjectNode choice = choices.addObject();
        choice.put("index", 0);
        choice.set("delta", delta);
        if (finishReason == null) choice.putNull("finish_reason");
        else choice.put("finish_reason", finishReason);
        return root;
    }

    private static void writeEvent(OutputStream out, ObjectNode node) throws IOException {
        out.write(("data: " + MAPPER.writeValueAsString(node) + "\n\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static String extractToken(HttpExchange exchange) {
        String auth = exchange.getRequestHeaders().getFirst("Authorization");
        if (auth == null || auth.length() <= 7) return null;
        if (!auth.regionMatches(true, 0, "Bearer ", 0, 7)) return null;
        String token = auth.substring(7).trim();
        return token.isEmpty() ? null : token;
    }

    private static void setAttributionHeaders(HttpExchange exchange, ModelSnapshot snapshot) {
        exchange.getResponseHeaders().set("X-Paper-Agent-Model-Deployment-Id", headerValue(snapshot.id()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Model-Mode", headerValue(snapshot.modelMode()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Model-Provider", headerValue(snapshot.provider()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Model-Id", headerValue(snapshot.modelId()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Revision-Status", headerValue(snapshot.revisionStatus()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Revision-Label", headerValue(snapshot.revisionLabel()));
        exchange.getResponseHeaders().set("X-Paper-Agent-Model-Fingerprint", headerValue(snapshot.modelFingerprint()));
    }

    private static String headerValue(String value) {
        if (value == null) return "";
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            out.append(c >= 0x20 && c <= 0x7e ? c : '?');
        }
        return out.toString();
    }

    private static void sendJson(HttpExchange exchange, int status, ObjectNode body) throws IOException {
        byte[] bytes = MAPPER.writeValueAsBytes(body);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    private static void sendError(HttpExchange exchange, int status, String type, String code, String message)
            throws IOException {
        ObjectNode root = MAPPER.createObjectNode();
        ObjectNode error = root.putObject("error");
        error.put("message", message == null ? "" : message);
        error.put("type", type);
        error.put("code", code);
        sendJson(exchange, status, root);
    }
}
