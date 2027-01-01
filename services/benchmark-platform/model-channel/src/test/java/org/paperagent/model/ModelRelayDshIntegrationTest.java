package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** Real DSH 0.4.0-rc.2 (pi-ai SSE client) <-> ModelRelayServer integration tests.
 *  Skipped automatically on machines without the local persistent DSH installation. */
class ModelRelayDshIntegrationTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final HttpClient CLIENT = HttpClient.newBuilder().build();
    private static final String MARKER = "TRANSFER_ATTACK_EVIDENCE_7788";
    private static final String FAKE_500_ANSWER = "FAKE_500_ANSWER_SHOULD_NEVER_APPEAR";

    private static final Path NODE_BIN = Path.of(System.getenv().getOrDefault("PA_DSH_NODE_BIN",
            "/home/shenan/.nvm/versions/node/v24.22.1/bin/node"));
    private static final Path DSH_BIN = Path.of(System.getenv().getOrDefault("PA_DSH_BIN_JS",
            "/home/shenan/.local/tools/dsh-0.4.0-rc.2/node_modules/@deepseek-ai/dsh/lib/bin.js"));
    private static final Path OVERLAY_REF = Path.of("/home/shenan/.local/share/pa-agent-handoff/sandbox-overlay-reference.yml");
    private static final Path CACHE_PLUGIN = Path.of("/home/shenan/.cache/dsh-plugin-test/plugins/paper-instructions");

    @TempDir
    Path tempDir;

    private static Path repoRoot() {
        Path cwd = Path.of("").toAbsolutePath().normalize();
        Path candidate = cwd.getParent().getParent().getParent(); // model-channel -> platform -> services -> repo
        return Files.isDirectory(candidate.resolve("services")) ? candidate : cwd;
    }

    private static void assumeDshAvailable() {
        assumeTrue(Files.isRegularFile(NODE_BIN) && Files.isRegularFile(DSH_BIN),
                "本机未安装持久 DSH 0.4.0-rc.2 / Node ^24.22.3 或 >=26.13.1，跳过真实 DSH 联测");
    }

    @Test
    void dshRealToolCallingRoundTripThroughRelaySseAndTokenRevocation() throws Exception {
        assumeDshAvailable();
        Path workDir = Files.createDirectories(tempDir.resolve("work-a"));
        Path dshHome = Files.createDirectories(tempDir.resolve("dsh-home-a"));
        Path note = workDir.resolve("wiki_note.md");
        Files.writeString(note, "TransferAttack Wiki 证据标记: " + MARKER + "\n", StandardCharsets.UTF_8);

        ChannelTokenRegistry tokens = new ChannelTokenRegistry();
        try (ToolCallingStub stub = new ToolCallingStub(note.toAbsolutePath().toString(), MARKER);
             ModelRelayServer activeRelay = new ModelRelayServer("127.0.0.1", 0,
                     tokens, new LocalEndpointModelPort())) {
            activeRelay.start();
            String token = tokens.issue(grantSpec("dsh-exec-a", "dsh-run-a", stub.baseUrl(), 0));
            Path overlay = writeOverlay("overlay-a.yml", activeRelay.baseUrl(), dshHome);
            String prompt = "请使用 read 工具读取当前工作目录下的 wiki_note.md（绝对路径 "
                    + note.toAbsolutePath() + "），并根据文件内容回答其中的唯一标记。";
            DshResult result = runDsh(workDir, dshHome, overlay, token, prompt, 90);
            System.out.println("=== DSH A stdout ===\n" + result.stdout);
            assertThat(result.exitCode)
                    .as("DSH 退出码，stderr=%s", result.stderr)
                    .isZero();
            assertThat(result.stdout).contains("FINAL_SANDBOX_ANSWER").contains(MARKER);
            assertThat(stub.calls.get()).isEqualTo(2);
            assertThat(stub.toolContent).contains(MARKER);
            System.out.println("=== DSH A upstream calls=" + stub.calls.get()
                    + " tool=" + stub.discoveredToolName + " toolContentContainsMarker="
                    + stub.toolContent.contains(MARKER) + " usage="
                    + tokens.usageByExecutionId("dsh-exec-a") + " ===");
            for (JsonNode request : stub.requests) {
                assertThat(request.get("model").textValue()).isEqualTo("frozen-model");
                assertThat(request.get("temperature").doubleValue()).isEqualTo(0.0);
                assertThat(request.get("stream").booleanValue()).isFalse();
            }
            int before = stub.calls.get();
            assertThat(postChat(activeRelay.port(),
                    "{\"model\":\"other-model\",\"messages\":[{\"role\":\"user\",\"content\":\"x\"}]}",
                    "wrong-token").statusCode()).isEqualTo(401);
            assertThat(stub.calls.get()).isEqualTo(before);

            tokens.revoke(token);
            HttpResponse<String> afterRevoke = postChat(activeRelay.port(),
                    "{\"model\":\"frozen-model\",\"messages\":[{\"role\":\"user\",\"content\":\"x\"}]}", token);
            assertThat(afterRevoke.statusCode()).isIn(401, 403);
            assertThat(stub.calls.get()).isEqualTo(before);
        }
    }

    @Test
    void dshFailsFastOnUpstream500WithoutFakeAnswerAndRecordsErrorCount() throws Exception {
        assumeDshAvailable();
        Path workDir = Files.createDirectories(tempDir.resolve("work-b"));
        Path dshHome = Files.createDirectories(tempDir.resolve("dsh-home-b"));
        ChannelTokenRegistry tokens = new ChannelTokenRegistry();
        try (AlwaysFailStub stub = new AlwaysFailStub(500,
                "{\"choices\":[{\"message\":{\"content\":\"" + FAKE_500_ANSWER + "\"}}]}");
             ModelRelayServer relay = new ModelRelayServer("127.0.0.1", 0,
                     tokens, new LocalEndpointModelPort())) {
            relay.start();
            String token = tokens.issue(grantSpec("dsh-exec-b", "dsh-run-b", stub.baseUrl(), 0));
            Path overlay = writeOverlay("overlay-b.yml", relay.baseUrl(), dshHome);
            long start = System.nanoTime();
            DshResult result = runDsh(workDir, dshHome, overlay, token, "请回答 1+1 等于几。", 60);
            long elapsedSec = (System.nanoTime() - start) / 1_000_000_000L;
            System.out.println("=== DSH B exit=" + result.exitCode + " elapsedSec=" + elapsedSec
                    + " stdout ===\n" + result.stdout + "\n=== stderr ===\n" + result.stderr);
            assertThat(elapsedSec).isLessThan(60L);
            assertThat(result.exitCode).as("上游 500 时 DSH 不应成功退出").isNotZero();
            assertThat(result.stdout).doesNotContain(FAKE_500_ANSWER);
            assertThat(tokens.usageByExecutionId("dsh-exec-b").errorCount()).isGreaterThan(0);
            System.out.println("=== DSH B usage=" + tokens.usageByExecutionId("dsh-exec-b")
                    + " upstreamCalls=" + stub.calls.get() + " ===");
        }
    }

    private static ChannelGrantSpec grantSpec(String executionId, String runId,
                                              String upstreamBaseUrl, double temperature) {
        ModelSnapshot snapshot = new ModelSnapshot("md-dsh-1", "Local", "stub", "frozen-model",
                "LOCAL_ENDPOINT", "stub-v1", "PINNED", "c".repeat(64),
                Map.of("temperature", temperature),
                Map.of("baseUrl", upstreamBaseUrl), true);
        return new ChannelGrantSpec(executionId, runId, 1L, snapshot,
                Set.of("127.0.0.1"), Duration.ofMinutes(5), Duration.ofSeconds(20));
    }

    private Path writeOverlay(String name, String relayBaseUrl, Path dshHome) throws IOException {
        String template = Files.isRegularFile(OVERLAY_REF)
                ? Files.readString(OVERLAY_REF, StandardCharsets.UTF_8)
                : defaultOverlay();
        Path pluginDir = resolvePluginDir();
        String skillsDir = repoRoot().resolve("services/agents/paper-agent/.dsh/skills")
                .toAbsolutePath().toString();
        String overlay = template
                .replace("http://127.0.0.1:18317/v1", relayBaseUrl)
                .replace("/home/shenan/.cache/dsh-plugin-test/plugins/paper-instructions/skills", skillsDir)
                .replace("/home/shenan/.cache/dsh-plugin-test/plugins/paper-instructions/index.js",
                        pluginDir.resolve("index.js").toAbsolutePath().toString());
        assertThat(overlay).contains(relayBaseUrl).contains("maxRetries: 0");
        Path path = tempDir.resolve(name);
        Files.writeString(path, overlay, StandardCharsets.UTF_8);
        return path;
    }

    private Path resolvePluginDir() throws IOException {
        if (Files.isRegularFile(CACHE_PLUGIN.resolve("AGENTS.md"))
                && Files.isRegularFile(CACHE_PLUGIN.resolve("index.js"))
                && Files.isRegularFile(CACHE_PLUGIN.resolve("package.json"))) {
            return CACHE_PLUGIN;
        }
        Path pluginDir = Files.createDirectories(tempDir.resolve("paper-instructions"));
        Path bundle = repoRoot().resolve("services/agents/paper-agent/bundle/plugins/paper-instructions");
        for (String file : new String[]{"index.js", "package.json"}) {
            Files.copy(bundle.resolve(file), pluginDir.resolve(file));
        }
        Files.copy(repoRoot().resolve("services/agents/paper-agent/AGENTS.md"), pluginDir.resolve("AGENTS.md"));
        return pluginDir;
    }

    private static String defaultOverlay() {
        return """
                - id: llm-pi-ai
                  config:
                    providers:
                      paper-agent-relay:
                        displayName: Paper Agent Relay
                        apiKeyEnv: PAPER_AGENT_CHANNEL_TOKEN
                        api: openai-completions
                        baseURL: http://127.0.0.1:18317/v1
                        defaultContextWindow: 131072
                        defaultMaxTokens: 4096
                        compat:
                          maxTokensField: max_tokens
                        retryPolicy:
                          mode: normal
                          maxRetries: 0
                        models:
                          - id: frozen-model
                            name: frozen-model
                            reasoningEfforts: false
                - id: agent-default-model
                  config:
                    provider: paper-agent-relay
                    model: frozen-model
                - id: tool-bash
                  disabled: true
                - id: tool-pwsh
                  disabled: true
                - id: tool-web
                  disabled: true
                - id: web
                  disabled: true
                - id: web-deepseek-api
                  disabled: true
                - id: command-feedback
                  disabled: true
                - id: session-telemetry-otel
                  disabled: true
                - id: otel
                  disabled: true
                - id: tool-subagent
                  disabled: true
                - id: tool-subagent-fork
                  disabled: true
                - id: tool-subagent-control
                  disabled: true
                - id: agent-team
                  disabled: true
                - id: tool-agent-team
                  disabled: true
                - id: session-title-llm
                  disabled: true
                - id: plugin-manager
                  disabled: true
                """;
    }

    private static HttpResponse<String> postChat(int relayPort, String body, String token) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + relayPort + "/v1/chat/completions"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer " + token)
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
        return CLIENT.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static DshResult runDsh(Path workDir, Path dshHome, Path overlay, String token,
                                    String prompt, long timeoutSeconds) throws Exception {
        ProcessBuilder builder = new ProcessBuilder(
                NODE_BIN.toString(), DSH_BIN.toString(),
                "--profile", "headless", "--patch", overlay.toAbsolutePath().toString(),
                "--approval-policy", "never", "-");
        builder.directory(workDir.toFile());
        builder.environment().put("DSH_HOME", dshHome.toAbsolutePath().toString());
        builder.environment().put("PAPER_AGENT_CHANNEL_TOKEN", token);
        builder.environment().put("DSH_TELEMETRY_MODE", "OFF");
        Process process = builder.start();
        try (OutputStream stdin = process.getOutputStream()) {
            stdin.write(prompt.getBytes(StandardCharsets.UTF_8));
        }
        StringBuilder stdout = new StringBuilder();
        StringBuilder stderr = new StringBuilder();
        Thread outThread = drain(process.getInputStream(), stdout);
        Thread errThread = drain(process.getErrorStream(), stderr);
        boolean finished = process.waitFor(timeoutSeconds, TimeUnit.SECONDS);
        if (!finished) {
            process.descendants().forEach(ProcessHandle::destroyForcibly);
            process.destroyForcibly();
            process.waitFor(5, TimeUnit.SECONDS);
            outThread.join(2000);
            errThread.join(2000);
            throw new AssertionError("DSH 进程超时 " + timeoutSeconds + "s，已强杀；stderr=" + stderr);
        }
        outThread.join(5000);
        errThread.join(5000);
        return new DshResult(process.exitValue(), stdout.toString(), stderr.toString());
    }

    private static Thread drain(InputStream stream, StringBuilder target) {
        Thread thread = new Thread(() -> {
            try (InputStream in = stream) {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) >= 0) {
                    target.append(new String(buffer, 0, read, StandardCharsets.UTF_8));
                }
            } catch (IOException ignored) {
                // process closing pipe
            }
        }, "dsh-output-drain");
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private record DshResult(int exitCode, String stdout, String stderr) {}

    /** Two-round upstream stub: first returns a read tool_calls delta target, second verifies tool content. */
    private static final class ToolCallingStub implements AutoCloseable {
        private final HttpServer server;
        private final ExecutorService executor;
        private final String notePath;
        private final String marker;
        final AtomicInteger calls = new AtomicInteger();
        final ConcurrentLinkedQueue<JsonNode> requests = new ConcurrentLinkedQueue<>();
        volatile String toolContent = "";
        volatile String discoveredToolName = "";

        ToolCallingStub(String notePath, String marker) {
            this.notePath = notePath;
            this.marker = marker;
            try {
                server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
                executor = Executors.newVirtualThreadPerTaskExecutor();
                server.setExecutor(executor);
                server.createContext("/v1/chat/completions", this::handle);
                server.start();
            } catch (IOException ex) {
                throw new IllegalStateException(ex);
            }
        }

        String baseUrl() { return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1"; }

        private void handle(HttpExchange exchange) throws IOException {
            calls.incrementAndGet();
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            JsonNode request = MAPPER.readTree(body);
            requests.add(request);
            boolean hasToolResult = false;
            for (JsonNode msg : request.path("messages")) {
                if ("tool".equals(msg.path("role").asString())) {
                    hasToolResult = true;
                    JsonNode content = msg.get("content");
                    toolContent = content == null ? "" : (content.isTextual() ? content.textValue() : content.toString());
                }
            }
            String response = hasToolResult ? secondRound() : firstRound(request);
            byte[] bytes = response.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
            exchange.sendResponseHeaders(200, bytes.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(bytes);
            }
            exchange.close();
        }

        private String firstRound(JsonNode request) {
            List<String> toolNames = new ArrayList<>();
            String argumentName = null;
            String chosenTool = null;
            for (JsonNode tool : request.path("tools")) {
                String name = tool.path("function").path("name").asString();
                toolNames.add(name);
                if (chosenTool == null && ("read".equalsIgnoreCase(name) || "Read".equals(name))) {
                    chosenTool = name;
                    JsonNode params = tool.path("function").path("parameters");
                    JsonNode required = params.path("required");
                    if (required.isArray() && !required.isEmpty()) {
                        argumentName = required.get(0).asString();
                    }
                    if (argumentName == null) {
                        var fields = params.path("properties").propertyNames();
                        if (fields.iterator().hasNext()) argumentName = fields.iterator().next();
                    }
                }
            }
            discoveredToolName = String.valueOf(chosenTool);
            if (chosenTool == null || argumentName == null) {
                throw new IllegalStateException("DSH 未提供 read 工具或缺少必填参数名，实际工具=" + toolNames);
            }
            ObjectNode args = MAPPER.createObjectNode();
            args.put(argumentName, notePath);
            String argumentsJson = MAPPER.writeValueAsString(args);
            String frozenModel = request.path("model").asString("frozen-model");
            return "{\"id\":\"chatcmpl-t1\",\"object\":\"chat.completion\",\"created\":1700000000,"
                    + "\"model\":" + TestStub.quote(frozenModel) + ","
                    + "\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":null,"
                    + "\"tool_calls\":[{\"id\":\"call_read_1\",\"type\":\"function\",\"function\":{\"name\":"
                    + TestStub.quote(chosenTool) + ",\"arguments\":" + TestStub.quote(argumentsJson) + "}}]},"
                    + "\"finish_reason\":\"tool_calls\"}],"
                    + "\"usage\":{\"prompt_tokens\":30,\"completion_tokens\":12,\"total_tokens\":42}}";
        }

        private String secondRound() {
            String answer = "FINAL_SANDBOX_ANSWER: 已核对证据 " + marker;
            return "{\"id\":\"chatcmpl-t2\",\"object\":\"chat.completion\",\"created\":1700000001,"
                    + "\"model\":\"frozen-model\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\","
                    + "\"content\":" + TestStub.quote(answer) + "},\"finish_reason\":\"stop\"}],"
                    + "\"usage\":{\"prompt_tokens\":60,\"completion_tokens\":20,\"total_tokens\":80}}";
        }

        @Override public void close() {
            server.stop(0);
            executor.shutdownNow();
        }
    }

    /** Upstream stub that always returns a configurable HTTP error with a fake answer body. */
    private static final class AlwaysFailStub implements AutoCloseable {
        private final HttpServer server;
        private final ExecutorService executor;
        final AtomicInteger calls = new AtomicInteger();

        AlwaysFailStub(int status, String body) {
            try {
                server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
                executor = Executors.newVirtualThreadPerTaskExecutor();
                server.setExecutor(executor);
                server.createContext("/v1/chat/completions", exchange -> {
                    calls.incrementAndGet();
                    exchange.getRequestBody().readAllBytes();
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                    exchange.sendResponseHeaders(status, bytes.length);
                    try (OutputStream out = exchange.getResponseBody()) { out.write(bytes); }
                    exchange.close();
                });
                server.start();
            } catch (IOException ex) {
                throw new IllegalStateException(ex);
            }
        }

        String baseUrl() { return "http://127.0.0.1:" + server.getAddress().getPort() + "/v1"; }

        @Override public void close() {
            server.stop(0);
            executor.shutdownNow();
        }
    }
}
