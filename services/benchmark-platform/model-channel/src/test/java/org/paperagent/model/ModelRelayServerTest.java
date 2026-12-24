package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

class ModelRelayServerTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final HttpClient CLIENT = HttpClient.newBuilder().build();

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> now;
        MutableClock(Instant start) { this.now = new AtomicReference<>(start); }
        void advance(Duration duration) { now.updateAndGet(t -> t.plus(duration)); }
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now.get(); }
    }

    private ChannelTokenRegistry registry;
    private ModelRelayServer relay;
    private TestStub upstream;
    private String token;
    private ChannelGrant grant;

    @BeforeEach
    void setUp() {
        upstream = new TestStub(req -> TestStub.ok("SANDBOX_STUB_OK 你好"));
        registry = new ChannelTokenRegistry();
        relay = new ModelRelayServer("127.0.0.1", 0, registry, new LocalEndpointModelPort());
        relay.start();
        token = issue(upstream.baseUrl(), Map.of(), Duration.ofMinutes(10), Duration.ofSeconds(5), null);
        grant = registry.findValid(token);
    }

    @AfterEach
    void tearDown() {
        if (relay != null) relay.close();
        if (upstream != null) upstream.close();
    }

    private String issue(String baseUrl, Map<String, Object> parameters, Duration ttl,
                         Duration upstreamTimeout, java.util.function.BooleanSupplier activeCheck) {
        return issue("exec-1", baseUrl, parameters, ttl, upstreamTimeout, activeCheck);
    }

    private String issue(String executionId, String baseUrl, Map<String, Object> parameters, Duration ttl,
                         Duration upstreamTimeout, java.util.function.BooleanSupplier activeCheck) {
        ModelSnapshot snapshot = new ModelSnapshot("md-relay-1", "Local", "stub", "frozen-model",
                "LOCAL_ENDPOINT", "stub-v1", "PINNED", "b".repeat(64), parameters,
                Map.of("baseUrl", baseUrl), true);
        return registry.issue(new ChannelGrantSpec(executionId, "run-1", 1L, snapshot,
                Set.of("127.0.0.1"), ttl, upstreamTimeout, activeCheck));
    }

    private HttpResponse<String> post(String path, String body, String authToken) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + relay.port() + path))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body));
        if (authToken != null) builder.header("Authorization", "Bearer " + authToken);
        return CLIENT.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> get(String path, String authToken) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + relay.port() + path))
                .timeout(Duration.ofSeconds(10)).GET();
        if (authToken != null) builder.header("Authorization", "Bearer " + authToken);
        return CLIENT.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    private static String completionBody(String extra) {
        return "{\"model\":\"frozen-model\",\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}]," + extra + "}";
    }

    private static void assertAttributionHeaders(HttpResponse<?> response) {
        assertThat(response.headers().firstValue("X-Paper-Agent-Model-Deployment-Id")).contains("md-relay-1");
        assertThat(response.headers().firstValue("X-Paper-Agent-Model-Mode")).contains("LOCAL_ENDPOINT");
        assertThat(response.headers().firstValue("X-Paper-Agent-Model-Provider")).contains("stub");
        assertThat(response.headers().firstValue("X-Paper-Agent-Model-Id")).contains("frozen-model");
        assertThat(response.headers().firstValue("X-Paper-Agent-Revision-Status")).contains("PINNED");
    }

    @Test
    void nonStreamSuccessWithAttributionAndForcedTemperature() throws Exception {
        HttpResponse<String> response = post("/chat/completions",
                completionBody("\"stream\":false,\"temperature\":1.5,\"max_tokens\":999"), token);
        assertThat(response.statusCode()).isEqualTo(200);
        assertAttributionHeaders(response);
        JsonNode body = MAPPER.readTree(response.body());
        assertThat(body.get("choices").get(0).get("message").get("content").textValue())
                .isEqualTo("SANDBOX_STUB_OK 你好");
        assertThat(body.get("model").textValue()).isEqualTo("frozen-model");
        var upstreamRequest = upstream.lastRequestJson();
        assertThat(upstreamRequest.get("temperature").doubleValue()).isEqualTo(0.0);
        assertThat(upstreamRequest.has("max_tokens")).isFalse();
        assertThat(upstreamRequest.get("stream").booleanValue()).isFalse();
        assertThat(upstreamRequest.get("model").textValue()).isEqualTo("frozen-model");
        assertThat(grant.usageSnapshot().calls()).isEqualTo(1);
        assertThat(grant.usageSnapshot().totalTokens()).isEqualTo(18);
    }

    @Test
    void sseStreamIncludesContentFinishReasonAndUsageChunk() throws Exception {
        HttpResponse<String> response = post("/v1/chat/completions",
                completionBody("\"stream\":true,\"temperature\":1.5,\"stream_options\":{\"include_usage\":true}"), token);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Content-Type").orElseThrow()).contains("text/event-stream");
        assertAttributionHeaders(response);
        assertThat(upstream.lastRequestJson().get("stream").booleanValue()).isFalse();
        assertThat(upstream.lastRequestJson().get("temperature").doubleValue()).isEqualTo(0.0);

        List<String> events = parseEvents(response.body());
        assertThat(events).last().isEqualTo("[DONE]");
        StringBuilder text = new StringBuilder();
        boolean stopFound = false;
        boolean usageFound = false;
        for (String event : events) {
            if ("[DONE]".equals(event)) continue;
            JsonNode chunk = MAPPER.readTree(event);
            assertThat(chunk.get("object").textValue()).isEqualTo("chat.completion.chunk");
            assertThat(chunk.get("model").textValue()).isEqualTo("frozen-model");
            if (chunk.has("usage")) {
                usageFound = true;
                assertThat(chunk.get("choices").isEmpty()).isTrue();
                assertThat(chunk.get("usage").get("prompt_tokens").intValue()).isEqualTo(11);
                assertThat(chunk.get("usage").get("completion_tokens").intValue()).isEqualTo(7);
                assertThat(chunk.get("usage").get("total_tokens").intValue()).isEqualTo(18);
            }
            JsonNode choice = chunk.path("choices").get(0);
            if (choice != null) {
                if (choice.path("delta").has("content")) text.append(choice.path("delta").get("content").textValue());
                if ("stop".equals(choice.path("finish_reason").asString())) stopFound = true;
            }
        }
        assertThat(text.toString()).isEqualTo("SANDBOX_STUB_OK 你好");
        assertThat(stopFound).isTrue();
        assertThat(usageFound).isTrue();
    }

    @Test
    void toolCallsPreservedInBothNonStreamAndSseStream() throws Exception {
        String toolResponse = "{\"id\":\"chatcmpl-tool\",\"object\":\"chat.completion\",\"created\":1700000000,"
                + "\"model\":\"frozen-model\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\","
                + "\"content\":null,\"tool_calls\":[{\"id\":\"call_1\",\"type\":\"function\","
                + "\"function\":{\"name\":\"skill\",\"arguments\":\"{\\\"name\\\":\\\"paper-reading\\\"}\"}}]},"
                + "\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3,\"total_tokens\":8}}";
        upstream.setHandler(req -> TestStub.json(200, toolResponse));
        String tools = "\"tools\":[{\"type\":\"function\",\"function\":{\"name\":\"skill\",\"parameters\":{}}}],"
                + "\"tool_choice\":\"auto\"";

        HttpResponse<String> nonStream = post("/v1/chat/completions", completionBody(tools + ",\"stream\":false"), token);
        assertThat(nonStream.statusCode()).isEqualTo(200);
        assertThat(MAPPER.readTree(nonStream.body()).get("choices").get(0).get("message")
                .get("tool_calls").get(0).get("id").textValue()).isEqualTo("call_1");
        assertThat(upstream.lastRequestJson().has("tools")).isTrue();
        assertThat(upstream.lastRequestJson().get("tool_choice").textValue()).isEqualTo("auto");

        HttpResponse<String> sse = post("/v1/chat/completions", completionBody(
                tools + ",\"stream\":true,\"stream_options\":{\"include_usage\":true}"), token);
        assertThat(sse.statusCode()).isEqualTo(200);
        List<String> events = parseEvents(sse.body());
        String id = null;
        String name = null;
        StringBuilder arguments = new StringBuilder();
        boolean toolFinish = false;
        for (String event : events) {
            if ("[DONE]".equals(event)) continue;
            JsonNode choice = MAPPER.readTree(event).path("choices").get(0);
            if (choice == null) continue;
            if ("tool_calls".equals(choice.path("finish_reason").asString())) toolFinish = true;
            JsonNode tc = choice.path("delta").path("tool_calls").get(0);
            if (tc == null) continue;
            if (tc.has("id")) id = tc.get("id").textValue();
            if (tc.path("function").has("name")) name = tc.path("function").get("name").textValue();
            if (tc.path("function").has("arguments")) arguments.append(tc.path("function").get("arguments").textValue());
        }
        assertThat(id).isEqualTo("call_1");
        assertThat(name).isEqualTo("skill");
        assertThat(arguments.toString()).isEqualTo("{\"name\":\"paper-reading\"}");
        assertThat(toolFinish).isTrue();
        assertThat(grant.usageSnapshot().calls()).isEqualTo(2);
    }

    @Test
    void modelTamperingRejectedWithoutCallingUpstream() throws Exception {
        int before = upstream.calls.get();
        HttpResponse<String> response = post("/v1/chat/completions",
                "{\"model\":\"other-model\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", token);
        assertThat(response.statusCode()).isEqualTo(422);
        assertThat(MAPPER.readTree(response.body()).get("error").get("code").textValue())
                .isEqualTo("MODEL_LOCK_VIOLATION");
        assertThat(upstream.calls.get()).isEqualTo(before);
        assertThat(grant.usageSnapshot().errorCount()).isZero();
    }

    @Test
    void missingWrongAndExpiredTokensReturn401WithZeroUpstreamCalls() throws Exception {
        int before = upstream.calls.get();
        String body = completionBody("\"stream\":false");
        assertThat(post("/v1/chat/completions", body, null).statusCode()).isEqualTo(401);
        assertThat(post("/v1/chat/completions", body, "wrong-token").statusCode()).isEqualTo(401);
        assertThat(get("/v1/models", null).statusCode()).isEqualTo(401);

        MutableClock clock = new MutableClock(Instant.parse("2026-12-24T00:00:00Z"));
        ChannelTokenRegistry expiredRegistry = new ChannelTokenRegistry(clock);
        ModelSnapshot snapshot = new ModelSnapshot("md-relay-1", "Local", "stub", "frozen-model",
                "LOCAL_ENDPOINT", "stub-v1", "PINNED", "b".repeat(64), Map.of(),
                Map.of("baseUrl", upstream.baseUrl()), true);
        String expiringToken = expiredRegistry.issue(new ChannelGrantSpec("exec-exp", "run-exp", 1L,
                snapshot, Set.of("127.0.0.1"), Duration.ofMinutes(5), Duration.ofSeconds(5), null));
        clock.advance(Duration.ofMinutes(6));
        HttpResponse<String> expired = post("/v1/chat/completions", body, expiringToken);
        assertThat(expired.statusCode()).isEqualTo(401);
        assertThat(MAPPER.readTree(expired.body()).get("error").get("code").textValue())
                .isEqualTo("INVALID_CHANNEL_TOKEN");
        assertThat(upstream.calls.get()).isEqualTo(before);
        assertThat(expired.body()).doesNotContain(expiringToken);
    }

    @Test
    void revokeAndActiveCheckInvalidateImmediatelyAndUsageRemainsQueryable() throws Exception {
        post("/v1/chat/completions", completionBody("\"stream\":false"), token);
        int afterFirst = upstream.calls.get();
        registry.revoke(token);
        assertThat(post("/v1/chat/completions", completionBody("\"stream\":false"), token).statusCode())
                .isEqualTo(401);
        assertThat(upstream.calls.get()).isEqualTo(afterFirst);
        assertThat(registry.usageByExecutionId("exec-1").calls()).isEqualTo(1);
        assertThat(registry.usageByExecutionId("exec-1").totalTokens()).isEqualTo(18);

        AtomicBoolean active = new AtomicBoolean(true);
        String leaseToken = issue(upstream.baseUrl(), Map.of(), Duration.ofMinutes(10),
                Duration.ofSeconds(5), active::get);
        assertThat(post("/v1/chat/completions", completionBody("\"stream\":false"), leaseToken).statusCode())
                .isEqualTo(200);
        int afterSecond = upstream.calls.get();
        active.set(false);
        assertThat(post("/v1/chat/completions", completionBody("\"stream\":false"), leaseToken).statusCode())
                .isEqualTo(401);
        assertThat(upstream.calls.get()).isEqualTo(afterSecond);

        String t1 = issue("exec-2", upstream.baseUrl(), Map.of(), Duration.ofMinutes(10), Duration.ofSeconds(5), null);
        String t2 = issue("exec-3", upstream.baseUrl(), Map.of(), Duration.ofMinutes(10), Duration.ofSeconds(5), null);
        assertThat(registry.revokeByRunId("run-1")).isGreaterThanOrEqualTo(2);
        assertThat(registry.findValid(t1)).isNull();
        assertThat(registry.findValid(t2)).isNull();
    }

    @Test
    void getModelsReturnsBoundModelOnly() throws Exception {
        HttpResponse<String> response = get("/v1/models", token);
        assertThat(response.statusCode()).isEqualTo(200);
        assertAttributionHeaders(response);
        JsonNode body = MAPPER.readTree(response.body());
        assertThat(body.get("object").textValue()).isEqualTo("list");
        assertThat(body.get("data")).hasSize(1);
        assertThat(body.get("data").get(0).get("id").textValue()).isEqualTo("frozen-model");
    }

    @Test
    void upstreamFailuresReturnErrorWithoutChoicesAndIncrementFailureCount() throws Exception {
        String body = completionBody("\"stream\":false");

        upstream.setHandler(req -> TestStub.json(500,
                "{\"choices\":[{\"message\":{\"content\":\"FAKE_ANSWER\"}}]}"));
        HttpResponse<String> http500 = post("/v1/chat/completions", body, token);
        assertThat(http500.statusCode()).isEqualTo(502);
        assertThat(http500.body()).doesNotContain("choices").doesNotContain("FAKE_ANSWER");
        assertThat(MAPPER.readTree(http500.body()).get("error").get("code").textValue())
                .isEqualTo("MODEL_UPSTREAM_HTTP_ERROR");

        int refusedPort;
        try (ServerSocket unused = new ServerSocket(0)) {
            refusedPort = unused.getLocalPort();
        }
        String refusedToken = issue("http://127.0.0.1:" + refusedPort + "/v1",
                Map.of(), Duration.ofMinutes(10), Duration.ofSeconds(5), null);
        HttpResponse<String> refused = post("/v1/chat/completions", body, refusedToken);
        assertThat(refused.statusCode()).isEqualTo(502);
        assertThat(refused.body()).doesNotContain("choices");
        assertThat(MAPPER.readTree(refused.body()).get("error").get("code").textValue())
                .isEqualTo("MODEL_ENDPOINT_UNAVAILABLE");
        assertThat(registry.usageOf(refusedToken).errorCount()).isEqualTo(1);

        upstream.setHandler(req -> {
            try { Thread.sleep(1000); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            return TestStub.ok("late");
        });
        String shortToken = issue(upstream.baseUrl(), Map.of(), Duration.ofMinutes(10),
                Duration.ofMillis(300), null);
        HttpResponse<String> timeout = post("/v1/chat/completions", body, shortToken);
        assertThat(timeout.statusCode()).isEqualTo(504);
        assertThat(timeout.body()).doesNotContain("choices");
        assertThat(MAPPER.readTree(timeout.body()).get("error").get("code").textValue())
                .isEqualTo("MODEL_UPSTREAM_TIMEOUT");
        assertThat(registry.usageOf(shortToken).errorCount()).isEqualTo(1);
        assertThat(grant.usageSnapshot().errorCount()).isEqualTo(1);
        assertThat(grant.usageSnapshot().lastErrorCode()).isEqualTo("MODEL_UPSTREAM_HTTP_ERROR");
    }

    @Test
    void otherPathsReturn404() throws Exception {
        assertThat(get("/api/v1/admin/model-deployments", token).statusCode()).isEqualTo(404);
        assertThat(get("/api/v1/model-gateway/chat/completions", token).statusCode()).isEqualTo(404);
        assertThat(post("/api/v1/model-gateway/chat/completions", completionBody(""), token).statusCode())
                .isEqualTo(404);
    }

    @Test
    void metadataLogsNeverContainTokenPlaintext() throws Exception {
        List<String> messages = new ArrayList<>();
        Handler handler = new Handler() {
            @Override public void publish(LogRecord record) { messages.add(record.getMessage()); }
            @Override public void flush() {}
            @Override public void close() {}
        };
        Logger root = Logger.getLogger("");
        root.addHandler(handler);
        try {
            HttpResponse<String> response = post("/v1/chat/completions",
                    completionBody("\"stream\":true,\"stream_options\":{\"include_usage\":true}"), token);
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(messages).allSatisfy(msg -> assertThat(msg).doesNotContain(token));
        } finally {
            root.removeHandler(handler);
        }
    }

    private static List<String> parseEvents(String sse) {
        List<String> events = new ArrayList<>();
        for (String line : sse.split("\n")) {
            if (line.startsWith("data: ")) events.add(line.substring(6).trim());
        }
        return events;
    }
}
