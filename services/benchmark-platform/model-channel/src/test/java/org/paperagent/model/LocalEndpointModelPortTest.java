package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class LocalEndpointModelPortTest {
    private static ModelSnapshot snapshot(String baseUrl, Map<String, Object> parameters) {
        return new ModelSnapshot("md-port-1", "Local", "stub", "frozen-model", "LOCAL_ENDPOINT",
                "stub-v1", "PINNED", "a".repeat(64), parameters,
                Map.of("baseUrl", baseUrl, "apiKey", "super-secret-key"), true);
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
