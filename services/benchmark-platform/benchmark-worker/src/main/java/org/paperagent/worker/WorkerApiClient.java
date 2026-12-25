package org.paperagent.worker;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * HTTP client for /internal/v1/executor/** only. Never calls /api/v1/admin/**.
 * Uses JDK HttpClient + Jackson 3; no Spring or AWS dependencies.
 */
public final class WorkerApiClient {
    private static final String EXECUTOR_PREFIX = "/internal/v1/executor";
    private static final String ADMIN_PREFIX = "/api/v1/admin";

    private final String platformBaseUrl;
    private final String workerToken;
    private final Duration requestTimeout;
    private final ObjectMapper mapper;
    private final HttpClient httpClient;

    public WorkerApiClient(String platformBaseUrl, String workerToken) {
        this(platformBaseUrl, workerToken, Duration.ofSeconds(5), Duration.ofSeconds(15), new ObjectMapper());
    }

    public WorkerApiClient(String platformBaseUrl, String workerToken, Duration connectTimeout,
                           Duration requestTimeout, ObjectMapper mapper) {
        if (platformBaseUrl == null || platformBaseUrl.isBlank()) {
            throw new IllegalArgumentException("platformBaseUrl must not be blank");
        }
        String normalized = platformBaseUrl.trim().replaceAll("/+$", "");
        if (normalized.contains(ADMIN_PREFIX)) {
            throw new IllegalArgumentException("WorkerApiClient must never target the admin prefix");
        }
        if (workerToken == null || workerToken.isBlank()) {
            throw new IllegalArgumentException("workerToken must not be blank");
        }
        this.platformBaseUrl = normalized;
        this.workerToken = workerToken;
        this.requestTimeout = requestTimeout == null ? Duration.ofSeconds(15) : requestTimeout;
        this.mapper = mapper == null ? new ObjectMapper() : mapper;
        this.httpClient = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(connectTimeout == null ? Duration.ofSeconds(5) : connectTimeout)
                .build();
    }

    public ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds) {
        return claim(workerId, maxRuns, leaseSeconds, null);
    }

    /** claimPurposes == null omits the field so the platform defaults to ["REGRESSION"]. */
    public ClaimResponse claim(String workerId, int maxRuns, int leaseSeconds, List<String> claimPurposes) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("workerId", workerId);
        body.put("maxRuns", maxRuns);
        body.put("leaseSeconds", leaseSeconds);
        if (claimPurposes != null) body.put("claimPurposes", claimPurposes);
        JsonNode node = exchange("POST", EXECUTOR_PREFIX + "/runs/claim", body);
        List<ClaimedRun> items = new ArrayList<>();
        if (node != null && node.has("items") && node.get("items").isArray()) {
            for (JsonNode item : node.get("items")) {
                List<String> pending = new ArrayList<>();
                JsonNode pendingNode = item.get("pendingCaseIds");
                if (pendingNode != null && pendingNode.isArray()) {
                    pendingNode.forEach(v -> pending.add(v.asText()));
                }
                items.add(new ClaimedRun(
                        text(item, "runId"),
                        longValue(item, "epoch", 1L),
                        intValue(item, "attempt", 0),
                        text(item, "leaseExpiresAt"),
                        item.get("frozenManifest"),
                        List.copyOf(pending)));
            }
        }
        return new ClaimResponse(List.copyOf(items));
    }

    public HeartbeatResponse heartbeat(String runId, String workerId, long epoch, int leaseSeconds) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("workerId", workerId);
        body.put("epoch", epoch);
        body.put("leaseSeconds", leaseSeconds);
        JsonNode node = exchange("POST", EXECUTOR_PREFIX + "/runs/" + urlPath(runId) + "/heartbeat", body);
        String status = text(node, "status");
        if (node == null || status == null || status.isBlank()) {
            throw new WorkerApiException(200, "INVALID_RESPONSE", "heartbeat 响应缺少 status");
        }
        return new HeartbeatResponse(text(node, "runId"), longValue(node, "epoch", epoch), status,
                text(node, "leaseExpiresAt"));
    }

    public ResultSubmitResponse submitResults(String runId, String workerId, long epoch,
                                              List<Map<String, Object>> results) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("workerId", workerId);
        body.put("epoch", epoch);
        body.put("results", results);
        JsonNode node = exchange("POST", EXECUTOR_PREFIX + "/runs/" + urlPath(runId) + "/results", body);
        return new ResultSubmitResponse(intValue(node, "accepted", 0), intValue(node, "skipped", 0),
                text(node, "runStatus"));
    }

    public CompleteResponse complete(String runId, String workerId, long epoch, String outcome, String reason) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("workerId", workerId);
        body.put("epoch", epoch);
        body.put("outcome", outcome);
        if (reason != null) body.put("reason", reason);
        JsonNode node = exchange("POST", EXECUTOR_PREFIX + "/runs/" + urlPath(runId) + "/complete", body);
        JsonNode countsNode = node == null ? null : node.get("outcomeCounts");
        Map<String, Object> counts = new LinkedHashMap<>();
        if (countsNode != null && countsNode.isObject()) {
            countsNode.propertyNames().forEach(name -> {
                JsonNode value = countsNode.get(name);
                if (value == null || value.isNull()) counts.put(name, null);
                else if (value.isNumber()) counts.put(name, value.numberValue());
                else if (value.isBoolean()) counts.put(name, value.booleanValue());
                else if (value.isTextual()) counts.put(name, value.asText());
            });
        }
        return new CompleteResponse(text(node, "runId"), text(node, "status"),
                counts.isEmpty() ? Map.of() : Map.copyOf(counts), text(node, "finishedAt"));
    }

    private JsonNode exchange(String method, String path, Object bodyObj) {
        String target = platformBaseUrl + path;
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(target))
                .header("Authorization", "Bearer " + workerToken)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .timeout(requestTimeout);
        try {
            byte[] body = bodyObj == null ? new byte[0] : mapper.writeValueAsBytes(bodyObj);
            builder.method(method, body.length == 0
                    ? HttpRequest.BodyPublishers.noBody()
                    : HttpRequest.BodyPublishers.ofByteArray(body));
            HttpResponse<byte[]> response = httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofByteArray());
            int status = response.statusCode();
            String raw = new String(response.body() == null ? new byte[0] : response.body(), StandardCharsets.UTF_8);
            JsonNode node = null;
            if (!raw.isBlank()) {
                try { node = mapper.readTree(raw); }
                catch (RuntimeException ex) { node = null; }
            }
            if (status >= 200 && status < 300) return node;

            String code = node == null ? null : text(node, "code");
            if (code == null || code.isBlank()) code = "HTTP_" + status;
            String detail = node == null ? null : text(node, "detail");
            String title = node == null ? null : text(node, "title");
            String message = detail != null && !detail.isBlank() ? detail
                    : (title != null && !title.isBlank() ? title : "内部接口请求失败（HTTP " + status + "）");
            if (status == 409) {
                throw new StaleExecutionEpochException(status, code, message);
            }
            throw new WorkerApiException(status, code, message);
        } catch (WorkerApiException ex) {
            throw ex;
        } catch (HttpTimeoutException ex) {
            throw new WorkerApiException(0, "PLATFORM_UNREACHABLE", "平台不可达或超时", ex);
        } catch (IOException ex) {
            throw new WorkerApiException(0, "PLATFORM_UNREACHABLE", "平台不可达或超时", ex);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new WorkerApiException(0, "INTERRUPTED", "请求被中断", ex);
        } catch (RuntimeException ex) {
            throw new WorkerApiException(0, "PLATFORM_UNREACHABLE", "平台不可达或超时", ex);
        }
    }

    /** RFC 3986 path-segment percent encoding; unreserved chars stay verbatim. */
    private static String urlPath(String segment) {
        if (segment == null || segment.isBlank()) throw new IllegalArgumentException("path segment must not be blank");
        byte[] bytes = segment.getBytes(StandardCharsets.UTF_8);
        StringBuilder out = new StringBuilder(bytes.length);
        for (byte b : bytes) {
            int c = b & 0xff;
            boolean unreserved = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_' || c == '~';
            if (unreserved) out.append((char) c);
            else out.append('%').append(String.format("%02X", c));
        }
        return out.toString();
    }

    private static String text(JsonNode node, String field) {
        if (node == null || !node.has(field) || node.get(field).isNull()) return null;
        return node.get(field).asText();
    }

    private static long longValue(JsonNode node, String field, long fallback) {
        if (node == null || !node.has(field) || !node.get(field).isNumber()) return fallback;
        return node.get(field).longValue();
    }

    private static int intValue(JsonNode node, String field, int fallback) {
        if (node == null || !node.has(field) || !node.get(field).isNumber()) return fallback;
        return node.get(field).intValue();
    }

    public record ClaimResponse(List<ClaimedRun> items) {}
    public record ClaimedRun(String runId, long epoch, int attempt, String leaseExpiresAt,
                             JsonNode frozenManifest, List<String> pendingCaseIds) {}
    public record HeartbeatResponse(String runId, long epoch, String status, String leaseExpiresAt) {}
    public record ResultSubmitResponse(int accepted, int skipped, String runStatus) {}
    public record CompleteResponse(String runId, String status, Map<String, Object> outcomeCounts, String finishedAt) {}
}
