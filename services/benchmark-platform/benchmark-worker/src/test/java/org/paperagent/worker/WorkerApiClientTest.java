package org.paperagent.worker;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkerApiClientTest {
    private static final String TOKEN = "test-worker-secret";
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer server;
    private String baseUrl;
    private final AtomicInteger statusOverride = new AtomicInteger(0);
    private final List<Recorded> recorded = new CopyOnWriteArrayList<>();

    private record Recorded(String method, String rawPath, String auth, String body) {}

    @BeforeEach
    void startFakePlatform() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/v1/executor", this::handle);
        server.createContext("/", ex -> {
            recorded.add(new Recorded(ex.getRequestMethod(), ex.getRequestURI().getRawPath(),
                    ex.getRequestHeaders().getFirst("Authorization"), readBody(ex)));
            respond(ex, 404, "{\"status\":404,\"code\":\"NOT_FOUND\",\"detail\":\"not found\"}");
        });
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stopFakePlatform() {
        if (server != null) server.stop(0);
    }

    private void handle(HttpExchange ex) throws IOException {
        String body = readBody(ex);
        String rawPath = ex.getRequestURI().getRawPath();
        String auth = ex.getRequestHeaders().getFirst("Authorization");
        recorded.add(new Recorded(ex.getRequestMethod(), rawPath, auth, body));
        int forced = statusOverride.get();
        if (forced == 409) {
            respond(ex, 409, "{\"status\":409,\"code\":\"STALE_EXECUTION_EPOCH\",\"detail\":\"epoch stale\"}");
            return;
        }
        if (forced == 403) {
            respond(ex, 403, "{\"status\":403,\"code\":\"FORBIDDEN\",\"detail\":\"forbidden\"}");
            return;
        }
        if (forced == 503) {
            respond(ex, 503, "{\"status\":503,\"code\":\"WORKER_API_DISABLED\",\"detail\":\"disabled\"}");
            return;
        }
        if (rawPath.contains("/slow")) {
            try { Thread.sleep(800); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
        }
        if (rawPath.endsWith("/runs/claim")) {
            respond(ex, 200, """
                    {"items":[{"runId":"RUN-8f3c2a91d4e5","epoch":1,"attempt":1,
                    "leaseExpiresAt":"2026-12-24T02:12:00Z",
                    "frozenManifest":{"schemaVersion":1,"runPurpose":"REGRESSION","suite":{"benchmarkCaseIds":["C-1@v1"]}},
                    "pendingCaseIds":["C-1@v1","C-2@v1"]}]}
                    """);
        } else if (rawPath.endsWith("/heartbeat")) {
            respond(ex, 200, """
                    {"runId":"RUN-8f3c2a91d4e5","epoch":1,"status":"CANCELLING",
                     "leaseExpiresAt":"2026-12-24T02:12:45Z"}
                    """);
        } else if (rawPath.endsWith("/results")) {
            respond(ex, 200, "{\"accepted\":1,\"skipped\":0,\"runStatus\":\"CANCELLING\"}");
        } else if (rawPath.endsWith("/complete")) {
            respond(ex, 200, """
                    {"runId":"RUN-8f3c2a91d4e5","status":"CANCELLED",
                     "outcomeCounts":{"PASSED":1,"FAILED":0,"PENDING_REVIEW":0,"INFRA_ERROR":0,"NOT_RUN":2},
                     "finishedAt":"2026-12-24T02:13:00Z"}
                    """);
        } else {
            respond(ex, 404, "{\"status\":404,\"code\":\"NOT_FOUND\",\"detail\":\"not found\"}");
        }
    }

    private static String readBody(HttpExchange ex) throws IOException {
        return new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
    }

    private static void respond(HttpExchange ex, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/problem+json");
        ex.sendResponseHeaders(status, bytes.length);
        ex.getResponseBody().write(bytes);
        ex.close();
    }

    @Test
    void normalFlowParsesAllResponsesAndAlwaysSendsBearerToken() {
        WorkerApiClient client = new WorkerApiClient(baseUrl + "/", TOKEN);
        WorkerApiClient.ClaimResponse claim = client.claim("worker-1", 2, 60);
        assertThat(claim.items()).hasSize(1);
        WorkerApiClient.ClaimedRun run = claim.items().get(0);
        assertThat(run.runId()).isEqualTo("RUN-8f3c2a91d4e5");
        assertThat(run.epoch()).isEqualTo(1L);
        assertThat(run.attempt()).isEqualTo(1);
        assertThat(run.pendingCaseIds()).containsExactly("C-1@v1", "C-2@v1");
        assertThat(run.frozenManifest().path("suite").path("benchmarkCaseIds").get(0).asText()).isEqualTo("C-1@v1");

        WorkerApiClient.HeartbeatResponse hb = client.heartbeat("RUN-8f3c2a91d4e5", "worker-1", 1L, 60);
        assertThat(hb.status()).isEqualTo("CANCELLING");
        assertThat(hb.epoch()).isEqualTo(1L);

        WorkerApiClient.ResultSubmitResponse results = client.submitResults("RUN-8f3c2a91d4e5", "worker-1", 1L,
                List.of(Map.of("benchmarkCaseId", "C-1@v1", "verdict", "PASSED")));
        assertThat(results.accepted()).isEqualTo(1);
        assertThat(results.skipped()).isZero();
        assertThat(results.runStatus()).isEqualTo("CANCELLING");

        WorkerApiClient.CompleteResponse complete = client.complete("RUN-8f3c2a91d4e5", "worker-1", 1L, "CANCELLED", null);
        assertThat(complete.status()).isEqualTo("CANCELLED");
        assertThat(complete.outcomeCounts()).containsEntry("NOT_RUN", 2);
        assertThat(recorded).hasSize(4);
        assertThat(recorded).allSatisfy(r -> {
            assertThat(r.auth()).isEqualTo("Bearer " + TOKEN);
            assertThat(r.rawPath()).startsWith("/internal/v1/executor/runs");
        });
        assertThat(recorded.get(0).body()).contains("\"workerId\":\"worker-1\"", "\"leaseSeconds\":60");
        assertThat(recorded.get(2).body()).contains("\"verdict\":\"PASSED\"");
        assertThat(MAPPER.readTree(recorded.get(3).body()).has("reason")).isFalse();
    }

    @Test
    void specialRunIdIsPercentEncodedWithoutPathEscape() {
        WorkerApiClient client = new WorkerApiClient(baseUrl, TOKEN);
        client.heartbeat("run 1/a", "worker-1", 1L, 60);
        assertThat(recorded).hasSize(1);
        String raw = recorded.get(0).rawPath();
        assertThat(raw).startsWith("/internal/v1/executor/runs/run%201%2Fa/heartbeat");
        assertThat(raw).doesNotContain("run 1/a/heartbeat");
    }

    @Test
    void all409ResponsesBecomeStaleExecutionEpochException() {
        statusOverride.set(409);
        WorkerApiClient client = new WorkerApiClient(baseUrl, TOKEN);
        for (Runnable call : List.<Runnable>of(
                () -> client.heartbeat("RUN-1", "worker-1", 1L, 60),
                () -> client.submitResults("RUN-1", "worker-1", 1L, List.of()),
                () -> client.complete("RUN-1", "worker-1", 1L, "FINISHED", null))) {
            assertThatThrownBy(call::run)
                    .isInstanceOf(StaleExecutionEpochException.class)
                    .isInstanceOf(WorkerApiException.class)
                    .satisfies(ex -> {
                        WorkerApiException api = (WorkerApiException) ex;
                        assertThat(api.status()).isEqualTo(409);
                        assertThat(api.code()).isEqualTo("STALE_EXECUTION_EPOCH");
                        assertThat(api.getMessage()).contains("epoch stale").doesNotContain(TOKEN);
                    });
        }
    }

    @Test
    void non409ErrorsBecomePlainWorkerApiException() {
        WorkerApiClient client = new WorkerApiClient(baseUrl, TOKEN);
        for (int status : new int[]{403, 503}) {
            statusOverride.set(status);
            assertThatThrownBy(() -> client.claim("worker-1", 1, 60))
                    .isInstanceOf(WorkerApiException.class)
                    .isNotInstanceOf(StaleExecutionEpochException.class)
                    .satisfies(ex -> {
                        WorkerApiException api = (WorkerApiException) ex;
                        assertThat(api.status()).isEqualTo(status);
                        assertThat(api.code()).isEqualTo(status == 403 ? "FORBIDDEN" : "WORKER_API_DISABLED");
                        assertThat(api.getMessage()).doesNotContain(TOKEN);
                    });
        }
    }

    @Test
    void unreachablePlatformAndRequestTimeoutAreWrappedNotRawIoExceptions() throws IOException {
        int unusedPort;
        try (java.net.ServerSocket probe = new java.net.ServerSocket(0)) {
            unusedPort = probe.getLocalPort();
        }
        WorkerApiClient unreachable = new WorkerApiClient("http://127.0.0.1:" + unusedPort, TOKEN);
        assertThatThrownBy(() -> unreachable.claim("worker-1", 1, 60))
                .isInstanceOf(WorkerApiException.class)
                .isNotInstanceOf(IOException.class)
                .satisfies(ex -> {
                    WorkerApiException api = (WorkerApiException) ex;
                    assertThat(api.status()).isZero();
                    assertThat(api.code()).isEqualTo("PLATFORM_UNREACHABLE");
                    assertThat(api.getMessage()).doesNotContain(TOKEN);
                });

        WorkerApiClient timed = new WorkerApiClient(baseUrl, TOKEN, Duration.ofSeconds(2), Duration.ofMillis(200), MAPPER);
        long started = System.currentTimeMillis();
        assertThatThrownBy(() -> timed.heartbeat("slow", "worker-1", 1L, 60))
                .isInstanceOf(WorkerApiException.class)
                .satisfies(ex -> {
                    WorkerApiException api = (WorkerApiException) ex;
                    assertThat(api.code()).isEqualTo("PLATFORM_UNREACHABLE");
                    assertThat(api.getMessage()).doesNotContain(TOKEN);
                });
        assertThat(System.currentTimeMillis() - started).isLessThan(2000L);
    }

    @Test
    void constructorRejectsAdminPrefixAndBlankToken() {
        assertThatThrownBy(() -> new WorkerApiClient("http://localhost:8080/api/v1/admin", TOKEN))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new WorkerApiClient("http://localhost:8080", "  "))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new WorkerApiClient("http://localhost:8080", null))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void completeIncludesReasonWhenNonNull() {
        WorkerApiClient client = new WorkerApiClient(baseUrl, TOKEN);
        client.complete("RUN-1", "worker-1", 1L, "FAILED", "冻结清单损坏");
        assertThat(recorded).hasSize(1);
        JsonNode body = MAPPER.readTree(recorded.get(0).body());
        assertThat(body.get("reason").asText()).isEqualTo("冻结清单损坏");
        assertThat(body.get("outcome").asText()).isEqualTo("FAILED");
        assertThat(recorded.get(0).auth()).isEqualTo("Bearer " + TOKEN);
    }
}
