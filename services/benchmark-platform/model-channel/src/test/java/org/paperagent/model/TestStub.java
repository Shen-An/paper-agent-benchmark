package org.paperagent.model;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Local OpenAI-compatible upstream stub for real HTTP integration tests. */
final class TestStub implements AutoCloseable {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private final HttpServer server;
    private final ExecutorService executor;
    final AtomicInteger calls = new AtomicInteger();
    final AtomicReference<String> lastBody = new AtomicReference<>();
    final AtomicReference<String> lastAuthorization = new AtomicReference<>();
    final AtomicReference<String> lastPath = new AtomicReference<>();
    final AtomicReference<Map<String, List<String>>> lastHeaders = new AtomicReference<>(Map.of());

    private final java.util.concurrent.atomic.AtomicReference<Function<JsonNode, StubResponse>> handlerRef;

    TestStub(Function<JsonNode, StubResponse> handler) {
        this.handlerRef = new AtomicReference<>(handler);
        try {
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            executor = Executors.newVirtualThreadPerTaskExecutor();
            server.setExecutor(executor);
            server.createContext("/", (HttpExchange exchange) -> {
                calls.incrementAndGet();
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                lastBody.set(body);
                lastAuthorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
                lastPath.set(exchange.getRequestURI().getPath());
                Map<String, List<String>> captured = new LinkedHashMap<>();
                exchange.getRequestHeaders().forEach((name, values) ->
                        captured.put(name.toLowerCase(Locale.ROOT), List.copyOf(values)));
                lastHeaders.set(captured);
                JsonNode request = body.isBlank() ? MAPPER.createObjectNode() : MAPPER.readTree(body);
                StubResponse response = handlerRef.get().apply(request);
                byte[] bytes = response.body().getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                exchange.sendResponseHeaders(response.status(), bytes.length);
                try (var out = exchange.getResponseBody()) {
                    out.write(bytes);
                }
                exchange.close();
            });
            server.start();
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }

    void setHandler(Function<JsonNode, StubResponse> handler) { handlerRef.set(handler); }

    int port() { return server.getAddress().getPort(); }
    String baseUrl() { return "http://127.0.0.1:" + port() + "/v1"; }
    JsonNode lastRequestJson() { return MAPPER.readTree(lastBody.get()); }
    String header(String name) {
        List<String> values = lastHeaders.get().get(name.toLowerCase(Locale.ROOT));
        return values == null || values.isEmpty() ? null : values.get(0);
    }

    @Override
    public void close() {
        server.stop(0);
        executor.shutdownNow();
    }

    static StubResponse json(int status, String body) { return new StubResponse(status, body); }
    static StubResponse ok(String content) {
        return json(200, "{\"id\":\"chatcmpl-stub-1\",\"object\":\"chat.completion\",\"created\":1700000000,"
                + "\"model\":\"frozen-model\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\","
                + "\"content\":" + quote(content) + "},\"finish_reason\":\"stop\"}],"
                + "\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":7,\"total_tokens\":18}}");
    }

    static String quote(String value) {
        try { return MAPPER.writeValueAsString(value); }
        catch (Exception ex) { throw new IllegalStateException(ex); }
    }

    record StubResponse(int status, String body) {}
}
