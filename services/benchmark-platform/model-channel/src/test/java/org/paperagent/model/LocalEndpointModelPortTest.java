package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class LocalEndpointModelPortTest {
    private static ModelSnapshot snapshot(String baseUrl, Map<String, Object> parameters) {
        return snapshot(baseUrl, parameters, Map.of());
    }

    private static ModelSnapshot snapshot(String baseUrl, Map<String, Object> parameters, Map<String, Object> extraPolicy) {
        LinkedHashMap<String, Object> policy = new LinkedHashMap<>();
        policy.put("baseUrl", baseUrl);
        policy.put("apiKey", "super-secret-key");
        policy.putAll(extraPolicy);
        return new ModelSnapshot("md-port-1", "Local", "stub", "frozen-model", "LOCAL_ENDPOINT",
                "stub-v1", "PINNED", "a".repeat(64), parameters,
                policy, true);
    }

    private static ModelCompletionRequest request(ModelSnapshot snapshot, Duration timeout) {
        return new ModelCompletionRequest(snapshot,
                List.of(Map.of("role", "user", "content", "你好")), "idem-1",
                Set.of("127.0.0.1"), timeout, null, null);
    }

    private static int unusedPort() throws IOException {
        try (ServerSocket socket = new ServerSocket(0)) {
            return socket.getLocalPort();
        }
    }

    @Test
    void completesNonStreamWithUsageAndAttribution() {
        try (TestStub stub = new TestStub(req -> TestStub.ok("SANDBOX_STUB_OK 你好"))) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of("temperature", 0.0));
            ModelCompletionResponse response = new LocalEndpointModelPort().complete(request(snap, null));
            assertThat(response.content()).isEqualTo("SANDBOX_STUB_OK 你好");
            assertThat(response.usage()).isEqualTo(new Usage(11, 7, 18));
            assertThat(response.attribution()).containsEntry("modelDeploymentId", "md-port-1")
                    .containsEntry("modelProvider", "stub")
                    .containsEntry("modelFingerprint", "a".repeat(64));
            assertThat(response.attribution()).hasSize(7);
            assertThat(response.rawResponseJson()).contains("choices", "SANDBOX_STUB_OK");
            assertThat(response.durationMs()).isGreaterThanOrEqualTo(0);
            assertThat(stub.calls.get()).isEqualTo(1);
            var upstream = stub.lastRequestJson();
            assertThat(upstream.get("stream").booleanValue()).isFalse();
            assertThat(upstream.get("model").textValue()).isEqualTo("frozen-model");
            assertThat(upstream.get("temperature").doubleValue()).isEqualTo(0.0);
            assertThat(stub.lastAuthorization.get()).isEqualTo("Bearer super-secret-key");
        }
    }

    @Test
    void completesResponsesWithCodexHeadersAndNormalizesUsage() {
        String upstream = "{\"id\":\"resp_stub_1\",\"object\":\"response\",\"created_at\":1700000000,"
                + "\"status\":\"completed\",\"model\":\"frozen-model\",\"output\":["
                + "{\"type\":\"reasoning\",\"summary\":[]},"
                + "{\"type\":\"message\",\"role\":\"assistant\",\"content\":["
                + "{\"type\":\"output_text\",\"text\":\"RESPONSES_OK 你好\"}]}],"
                + "\"usage\":{\"input_tokens\":11,\"output_tokens\":7,\"total_tokens\":18}}";
        try (TestStub stub = new TestStub(req -> TestStub.json(200, upstream))) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of("temperature", 0.0, "max_tokens", 128),
                    Map.of("protocol", "openai-responses", "headers", Map.of(
                            "Originator", "codex_cli_rs",
                            "User-Agent", "codex_cli_rs/0.50.0 (Mac OS 15.0; arm64) Apple_Terminal/455.1",
                            "Version", "0.50.0")));
            ModelCompletionResponse response = new LocalEndpointModelPort().complete(request(snap, null));
            assertThat(response.content()).isEqualTo("RESPONSES_OK 你好");
            assertThat(response.usage()).isEqualTo(new Usage(11, 7, 18));
            assertThat(response.rawResponseJson()).contains("\"object\":\"chat.completion\"", "\"finish_reason\":\"stop\"");
            assertThat(stub.lastPath.get()).isEqualTo("/v1/responses");
            assertThat(stub.header("Originator")).isEqualTo("codex_cli_rs");
            assertThat(stub.header("User-Agent")).startsWith("codex_cli_rs/");
            assertThat(stub.header("Version")).isEqualTo("0.50.0");
            assertThat(stub.lastAuthorization.get()).isEqualTo("Bearer super-secret-key");
            var upstreamBody = stub.lastRequestJson();
            assertThat(upstreamBody.has("messages")).isFalse();
            assertThat(upstreamBody.get("input").isArray()).isTrue();
            assertThat(upstreamBody.get("input").get(0).get("role").textValue()).isEqualTo("user");
            assertThat(upstreamBody.get("max_output_tokens").intValue()).isEqualTo(128);
            assertThat(upstreamBody.get("temperature").doubleValue()).isEqualTo(0.0);
        }
    }

    @Test
    void translatesChatToolsAndToolResultsToResponsesAndBack() {
        String upstream = "{\"id\":\"resp_tool_1\",\"object\":\"response\",\"created_at\":1700000000,"
                + "\"status\":\"completed\",\"output\":[{\"type\":\"function_call\",\"id\":\"fc_1\","
                + "\"call_id\":\"call_1\",\"name\":\"lookup\",\"arguments\":\"{\\\"q\\\":\\\"x\\\"}\"}],"
                + "\"usage\":{\"input_tokens\":5,\"output_tokens\":3,\"total_tokens\":8}}";
        try (TestStub stub = new TestStub(req -> TestStub.json(200, upstream))) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of(),
                    Map.of("protocol", "openai-responses"));
            List<Map<String, Object>> messages = List.of(
                    Map.of("role", "system", "content", "系统提示"),
                    Map.of("role", "user", "content", "查一下"),
                    Map.of("role", "assistant", "content", "", "tool_calls", List.of(Map.of(
                            "id", "call_0", "type", "function",
                            "function", Map.of("name", "lookup", "arguments", "{\"q\":\"a\"}")))),
                    Map.of("role", "tool", "tool_call_id", "call_0", "content", "结果"));
            List<Map<String, Object>> tools = List.of(Map.of("type", "function", "function", Map.of(
                    "name", "lookup", "description", "查询", "parameters", Map.of(
                            "type", "object", "properties", Map.of("q", Map.of("type", "string"))))));
            ModelCompletionRequest req = new ModelCompletionRequest(snap, messages, "idem-1",
                    Set.of("127.0.0.1"), null, tools, Map.of("type", "function", "function", Map.of("name", "lookup")));
            ModelCompletionResponse response = new LocalEndpointModelPort().complete(req);
            assertThat(response.content()).isEmpty();
            assertThat(response.rawResponseJson())
                    .contains("\"tool_calls\"", "\"id\":\"call_1\"", "\"name\":\"lookup\"", "\"finish_reason\":\"tool_calls\"");
            var upstreamBody = stub.lastRequestJson();
            assertThat(upstreamBody.get("tools").get(0).get("name").textValue()).isEqualTo("lookup");
            assertThat(upstreamBody.get("tools").get(0).has("function")).isFalse();
            assertThat(upstreamBody.get("tool_choice").get("name").textValue()).isEqualTo("lookup");
            var input = upstreamBody.get("input");
            assertThat(input.size()).isEqualTo(4);
            assertThat(input.get(2).get("type").textValue()).isEqualTo("function_call");
            assertThat(input.get(2).get("call_id").textValue()).isEqualTo("call_0");
            assertThat(input.get(3).get("type").textValue()).isEqualTo("function_call_output");
            assertThat(input.get(3).get("call_id").textValue()).isEqualTo("call_0");
            assertThat(input.get(3).get("output").textValue()).isEqualTo("结果");
        }
    }

    @Test
    void rejectsUnsupportedProtocolAndUnsafeHeadersBeforeCallingUpstream() {
        try (TestStub stub = new TestStub(req -> TestStub.ok("never"))) {
            for (Map<String, Object> extra : List.of(
                    Map.<String, Object>of("protocol", "anthropic-messages"),
                    Map.<String, Object>of("headers", Map.of("Authorization", "Bearer forged")),
                    Map.<String, Object>of("headers", Map.of("X-Test", "line1\r\nline2")))) {
                ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of(), extra);
                assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snap, null)))
                        .isInstanceOf(ModelChannelException.class)
                        .satisfies(ex -> {
                            ModelChannelException mce = (ModelChannelException) ex;
                            assertThat(mce.httpStatus()).isEqualTo(422);
                            assertThat(mce.code()).isEqualTo("INVALID_MODEL_DEPLOYMENT");
                        });
            }
            assertThat(stub.calls.get()).isZero();
        }
    }

    @Test
    void http500NeverReturnsFakeAnswerOrLeaksSecret() {
        try (TestStub stub = new TestStub(req -> TestStub.json(500,
                "{\"choices\":[{\"message\":{\"content\":\"FAKE_ANSWER_MUST_NOT_APPEAR\"}}]}"))) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of());
            assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snap, null)))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.code()).isEqualTo("MODEL_UPSTREAM_HTTP_ERROR");
                        assertThat(mce.httpStatus()).isEqualTo(502);
                        assertThat(mce.getMessage()).doesNotContain("FAKE_ANSWER_MUST_NOT_APPEAR")
                                .doesNotContain("super-secret-key");
                    });
        }
    }

    @Test
    void retriesOnceWhenAFreshTlsOrTcpConnectionDrops() {
        AtomicInteger attempts = new AtomicInteger();
        try (TestStub stub = new TestStub(req -> {
            if (attempts.getAndIncrement() == 0) throw new IllegalStateException("simulated connection reset");
            return TestStub.ok("RECOVERED_AFTER_RESET");
        })) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of());
            ModelCompletionResponse response = new LocalEndpointModelPort().complete(request(snap, null));
            assertThat(response.content()).isEqualTo("RECOVERED_AFTER_RESET");
            assertThat(stub.calls.get()).isEqualTo(2);
        }
    }

    @Test
    void timesOutWithinBudget() {
        try (TestStub stub = new TestStub(req -> {
            try { Thread.sleep(1500); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            return TestStub.ok("late");
        })) {
            ModelSnapshot snap = snapshot(stub.baseUrl(), Map.of());
            long start = System.nanoTime();
            assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snap, Duration.ofMillis(300))))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> assertThat(((ModelChannelException) ex).code()).isEqualTo("MODEL_UPSTREAM_TIMEOUT"));
            long elapsed = (System.nanoTime() - start) / 1_000_000;
            assertThat(elapsed).isLessThan(1200);
        }
    }

    @Test
    void connectionRefusedAndInvalidResponsesAreStableChannelErrors() throws IOException {
        String refused = "http://127.0.0.1:" + unusedPort() + "/v1";
        assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snapshot(refused, Map.of()), null)))
                .isInstanceOf(ModelChannelException.class)
                .satisfies(ex -> assertThat(((ModelChannelException) ex).code()).isEqualTo("MODEL_ENDPOINT_UNAVAILABLE"));

        try (TestStub nonJson = new TestStub(req -> TestStub.json(200, "not json"));
             TestStub empty = new TestStub(req -> TestStub.json(200, "{}"))) {
            for (TestStub stub : new TestStub[]{nonJson, empty}) {
                assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snapshot(stub.baseUrl(), Map.of()), null)))
                        .isInstanceOf(ModelChannelException.class)
                        .satisfies(ex -> assertThat(((ModelChannelException) ex).code())
                                .isEqualTo("MODEL_UPSTREAM_INVALID_RESPONSE"));
            }
        }
    }

    @Test
    void rejectsSsrfSnapshotBeforeTouchingUpstream() {
        try (TestStub stub = new TestStub(req -> TestStub.ok("never"))) {
            ModelSnapshot snap = snapshot("file:///etc/passwd", Map.of());
            assertThatThrownBy(() -> new LocalEndpointModelPort().complete(request(snap, null)))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.httpStatus()).isEqualTo(422);
                        assertThat(mce.code()).isEqualTo("INVALID_MODEL_DEPLOYMENT");
                    });
            assertThat(stub.calls.get()).isZero();
        }
    }

    @Test
    void noGatewayServletRouteRegisteredInThisModule() throws IOException {
        Path mainJava = Path.of("src/main/java/org/paperagent/model");
        List<String> sources;
        try (var stream = Files.list(mainJava)) {
            sources = stream.map(p -> {
                try { return Files.readString(p); }
                catch (IOException ex) { throw new IllegalStateException(ex); }
            }).toList();
        }
        assertThat(sources).allSatisfy(source ->
                assertThat(source).doesNotContain("@RestController").doesNotContain("@WebServlet"));
    }
}
