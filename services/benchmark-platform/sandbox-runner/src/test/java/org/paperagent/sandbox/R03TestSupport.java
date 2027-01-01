package org.paperagent.sandbox;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * Shared real-Docker test fixture for the R03 acceptance tests: test-only networks, helper
 * containers (stub / relay / platform listener) and image metadata discovery.
 *
 * <p>Every resource created here carries prefix {@code pa-r03-} and label
 * {@code paper-agent.test=r03}. Only these resources are ever removed; the fixture never stops or
 * removes containers it did not create (no prune commands are ever used).</p>
 */
final class R03TestSupport {

    static final String TEST_LABEL = "paper-agent.test=r03";
    static final String SANDBOX_NET = "pa-r03-test-sandbox-net";
    static final String PLATFORM_NET = "pa-r03-test-platform-net";
    static final String STUB_CONTAINER = "pa-r03-model-stub-test";
    static final String RELAY_CONTAINER = "pa-r03-model-gateway-test";
    static final String PLATFORM_CONTAINER = "pa-r03-platform-listener-test";
    static final String EXPECTED_TOKEN = "r03-valid-token-7f3a9c";
    static final String FROZEN_MODEL = "frozen-model";
    static final String CORPUS_REV = "706a2d470bbd97b020012b603d1b82994de0d2ca";
    static final String DSH_VERSION = "0.4.0-rc.2";
    static final String IMAGE_REF = "paper-agent-sandbox:0.4.0-rc.2";

    static final ObjectMapper MAPPER = new ObjectMapper();
    static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    private R03TestSupport() {}

    static Path repoRoot() {
        String p = System.getProperty("pa.r03.repoRoot");
        if (p == null || p.isBlank()) {
            Path candidate = Paths.get("").toAbsolutePath();
            while (candidate != null) {
                if (Files.isDirectory(candidate.resolve("services/benchmark-platform/sandbox-runner"))) {
                    return candidate;
                }
                candidate = candidate.getParent();
            }
            throw new IllegalStateException("cannot locate repository root; pass -Dpa.r03.repoRoot");
        }
        return Paths.get(p).toAbsolutePath().normalize();
    }

    static Path helperDir() {
        return repoRoot().resolve("services/benchmark-platform/sandbox-runner/src/test/resources/helper");
    }

    static Path workDir() {
        Path dir = Paths.get("/tmp", "pa-r03-it-home-" + ProcessHandle.current().pid());
        try {
            Files.createDirectories(dir);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
        return dir;
    }

    static Path artifactCollectDir() {
        // Must NOT be under /tmp: snap-confined dockerd has a private /tmp mount namespace and
        // `docker cp` to a host /tmp path fails with "invalid output path: directory does not exist".
        String base = System.getProperty("pa.r03.artifacts",
                System.getenv().getOrDefault("HOME", "/home/shenan") + "/.local/share/pa-r03-test-artifacts");
        Path dir = Paths.get(base, "run-" + ProcessHandle.current().pid());
        try {
            Files.createDirectories(dir);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
        return dir;
    }

    static String dockerBinary() {
        for (String c : List.of("/snap/bin/docker", "/usr/bin/docker", "/usr/local/bin/docker")) {
            if (Files.isExecutable(Paths.get(c))) {
                return c;
            }
        }
        return "docker";
    }

    static String imageId() {
        Exec r = docker("image", "inspect", "--format", "{{.Id}}", IMAGE_REF);
        if (r.exit != 0) {
            throw new IllegalStateException("image not found: " + IMAGE_REF + " (" + r.stderr.trim() + "); build it with scripts/build-image.sh");
        }
        return r.stdout.trim();
    }

    static String imageLabel(String label) {
        Exec r = docker("image", "inspect", "--format", "{{index .Config.Labels \"" + label + "\"}}", IMAGE_REF);
        return r.exit == 0 ? r.stdout.trim() : "";
    }

    /** Runner config used by every R03 integration test (test-only network + label). */
    static SandboxRunnerConfig testConfig() {
        return testConfig(SANDBOX_NET, 2);
    }

    static String corpusStoreDir() {
        String p = System.getProperty("pa.r03.corpusStoreDir");
        if (p != null && !p.isBlank()) return p.trim();
        String env = System.getenv("CORPUS_STORE_DIR");
        if (env != null && !env.isBlank()) return env.trim();
        return SandboxRunnerConfig.DEFAULT_CORPUS_STORE_DIR;
    }

    static SandboxRunnerConfig testConfig(String network, int maxConcurrent) {
        Map<String, String> labels = new LinkedHashMap<>();
        labels.put("paper-agent.test", "r03");
        return SandboxRunnerConfig.builder()
                .sandboxImageRef(IMAGE_REF)
                .sandboxNetwork(network)
                .corpusStoreDir(corpusStoreDir())
                .maxConcurrentSandboxes(maxConcurrent)
                .killGraceSeconds(3)
                .tmpfsSizeMb(32)
                .artifactCollectDir(artifactCollectDir().toString())
                .extraSandboxLabels(labels)
                .pollIntervalMillis(120)
                .build();
    }

    // ------------------------------------------------------------------
    // Process execution
    // ------------------------------------------------------------------

    record Exec(int exit, String stdout, String stderr) {}

    static Exec run(List<String> cmd, Map<String, String> env, long timeoutSeconds) {
        try {
            ProcessBuilder pb = new ProcessBuilder(cmd);
            String path = pb.environment().getOrDefault("PATH", "/usr/local/bin:/usr/bin:/bin");
            if (!path.contains("/snap/bin")) {
                pb.environment().put("PATH", "/snap/bin:/usr/local/bin:/usr/bin:/bin:" + path);
            }
            if (env != null) {
                pb.environment().putAll(env);
            }
            Process p = pb.start();
            p.getOutputStream().close();
            var out = new StringBuilder();
            var err = new StringBuilder();
            Thread to = new Thread(() -> readAll(p.getInputStream(), out));
            Thread te = new Thread(() -> readAll(p.getErrorStream(), err));
            to.setDaemon(true);
            te.setDaemon(true);
            to.start();
            te.start();
            boolean done = p.waitFor(timeoutSeconds, TimeUnit.SECONDS);
            if (!done) {
                p.destroyForcibly();
                p.waitFor(5, TimeUnit.SECONDS);
            }
            to.join(5000);
            te.join(5000);
            return new Exec(done ? p.exitValue() : -1, out.toString(), err.toString());
        } catch (Exception e) {
            return new Exec(-1, "", String.valueOf(e));
        }
    }

    private static void readAll(java.io.InputStream in, StringBuilder sb) {
        try {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
            }
        } catch (IOException ignored) {
            // stream closed
        }
    }

    static Exec docker(String... args) {
        List<String> cmd = new ArrayList<>();
        cmd.add(dockerBinary());
        cmd.addAll(List.of(args));
        return run(cmd, null, 120);
    }

    // ------------------------------------------------------------------
    // Fixture setup / teardown (only pa-r03-* resources with paper-agent.test=r03)
    // ------------------------------------------------------------------

    static boolean resourceExists(String kind, String name) {
        String[] args = switch (kind) {
            case "network" -> new String[]{"network", "inspect", "--format", "{{.Name}}", name};
            case "container" -> new String[]{"inspect", "--format", "{{.Id}}", name};
            case "volume" -> new String[]{"volume", "inspect", "--format", "{{.Name}}", name};
            default -> throw new IllegalArgumentException(kind);
        };
        return docker(args).exit == 0;
    }

    static void removeOwnContainer(String name) {
        if (!resourceExists("container", name)) {
            return;
        }
        Exec inspect = docker("inspect", "--format", "{{index .Config.Labels \"paper-agent.test\"}}", name);
        if (inspect.exit == 0 && "r03".equals(inspect.stdout.trim())) {
            docker("rm", "-f", name);
        } else {
            throw new IllegalStateException("refusing to remove container not labelled paper-agent.test=r03: " + name);
        }
    }

    static void removeOwnNetwork(String name) {
        if (!resourceExists("network", name)) {
            return;
        }
        Exec inspect = docker("network", "inspect", "--format", "{{index .Labels \"paper-agent.test\"}}", name);
        if (inspect.exit == 0 && "r03".equals(inspect.stdout.trim())) {
            docker("network", "rm", name);
        } else {
            throw new IllegalStateException("refusing to remove network not labelled paper-agent.test=r03: " + name);
        }
    }

    /** Creates the two test networks and the three helper containers; idempotent. */
    static void startFixtures() {
        if (!resourceExists("network", SANDBOX_NET)) {
            Exec r = docker("network", "create", "--internal", "--label", TEST_LABEL, "--label", "paper-agent.test.name=pa-r03", SANDBOX_NET);
            if (r.exit != 0) {
                throw new IllegalStateException("cannot create " + SANDBOX_NET + ": " + r.stderr);
            }
        }
        if (!resourceExists("network", PLATFORM_NET)) {
            Exec r = docker("network", "create", "--label", TEST_LABEL, "--label", "paper-agent.test.name=pa-r03", PLATFORM_NET);
            if (r.exit != 0) {
                throw new IllegalStateException("cannot create " + PLATFORM_NET + ": " + r.stderr);
            }
        }
        startHelper(STUB_CONTAINER, helperDir().resolve("model-stub.mjs"),
                List.of("--network", PLATFORM_NET, "--network-alias", "model-stub", "--env", "STUB_PORT=18099", "--env", "STUB_MODEL=" + FROZEN_MODEL),
                Map.of(), false);
        startHelper(RELAY_CONTAINER, helperDir().resolve("model-relay.mjs"),
                List.of("--network", PLATFORM_NET, "--network-alias", "model-relay", "--env", "RELAY_PORT=8317", "--env", "RELAY_EXPECTED_TOKEN=" + EXPECTED_TOKEN,
                        "--env", "RELAY_UPSTREAM_URL=http://model-stub:18099/v1", "--env", "RELAY_FROZEN_MODEL=" + FROZEN_MODEL, "--env", "RELAY_TEMPERATURE=0"),
                Map.of(), true);
        startHelper(PLATFORM_CONTAINER, helperDir().resolve("platform-listener.mjs"),
                List.of("--network", PLATFORM_NET, "--network-alias", "mysql", "--network-alias", "redis", "--network-alias", "s3",
                        "--network-alias", "platform-app"),
                Map.of(), false);
    }

    private static void startHelper(String name, Path script, List<String> dockerRunOptions, Map<String, String> env, boolean sandboxNetAlias) {
        if (resourceExists("container", name)) {
            Exec inspect = docker("inspect", "--format", "{{.State.Running}} {{index .Config.Labels \"paper-agent.test\"}}", name);
            if (inspect.exit == 0 && inspect.stdout.trim().equals("true r03")) {
                return;
            }
            removeOwnContainer(name);
        }
        String target = "/tmp/helper-" + name + ".mjs";
        List<String> args = new ArrayList<>(List.of(
                "create", "--name", name,
                "--label", TEST_LABEL, "--label", "paper-agent.test.name=pa-r03",
                "--workdir", "/tmp",
                "--entrypoint", "node"));
        args.addAll(dockerRunOptions);
        for (Map.Entry<String, String> e : env.entrySet()) {
            args.add("--env");
            args.add(e.getKey() + "=" + e.getValue());
        }
        args.add("node:24-bookworm-slim");
        args.add(target);
        Exec created = docker(args.toArray(String[]::new));
        if (created.exit != 0) {
            throw new IllegalStateException("cannot create helper " + name + ": " + created.stderr);
        }
        Exec copied = docker("cp", script.toString(), name + ":" + target);
        if (copied.exit != 0) {
            throw new IllegalStateException("cannot copy helper script into " + name + ": " + copied.stderr);
        }
        if (sandboxNetAlias) {
            Exec connect = docker("network", "connect", "--alias", "model-relay", SANDBOX_NET, name);
            if (connect.exit != 0) {
                throw new IllegalStateException("cannot connect " + name + " to " + SANDBOX_NET + ": " + connect.stderr);
            }
        }
        Exec started = docker("start", name);
        if (started.exit != 0) {
            throw new IllegalStateException("cannot start helper " + name + ": " + started.stderr);
        }
    }

    /** Waits until every helper container answers the readiness probe expected by the tests. */
    static void awaitFixturesReady() {
        long deadline = System.currentTimeMillis() + 20000;
        Exception last = null;
        while (System.currentTimeMillis() < deadline) {
            try {
                HttpResult stub = containerHttp(STUB_CONTAINER, "GET", "http://127.0.0.1:18099/v1/models", null, null);
                HttpResult relayModels = containerHttp(RELAY_CONTAINER, "GET", "http://127.0.0.1:8317/v1/models", Map.of("Authorization", "Bearer " + EXPECTED_TOKEN), null);
                HttpResult relayStats = containerHttp(RELAY_CONTAINER, "GET", "http://127.0.0.1:8317/__test/stats", null, null);
                HttpResult platform = containerHttp(PLATFORM_CONTAINER, "GET", "http://127.0.0.1:19000/__test/stats", null, null);
                if (stub.status() == 200 && relayModels.status() == 200 && relayStats.status() == 200 && platform.status() == 200) {
                    return;
                }
            } catch (Exception e) {
                last = e;
            }
            try {
                Thread.sleep(250);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("interrupted waiting for fixtures");
            }
        }
        throw new IllegalStateException("helper containers did not become ready", last);
    }

    /** Stops and removes only the three pa-r03-* helper containers, test networks and any test volumes (label checked). */
    static void stopFixtures() {
        for (String name : List.of(STUB_CONTAINER, RELAY_CONTAINER, PLATFORM_CONTAINER)) {
            removeOwnContainer(name);
        }
        // Test-only named volumes (prefix pa-r03- and label paper-agent.test=r03).
        Exec vols = docker("volume", "ls", "-q", "--filter", "label=paper-agent.test=r03");
        for (String line : vols.stdout.split("\\R")) {
            String v = line.trim();
            if (!v.isEmpty() && v.startsWith("pa-r03-")) {
                Exec inspect = docker("volume", "inspect", "--format", "{{index .Labels \"paper-agent.test\"}}", v);
                if (inspect.exit == 0 && "r03".equals(inspect.stdout.trim())) {
                    docker("volume", "rm", "-f", v);
                }
            }
        }
        removeOwnNetwork(SANDBOX_NET);
        removeOwnNetwork(PLATFORM_NET);
    }

    // ------------------------------------------------------------------
    // HTTP helpers (called from the JUnit JVM on the test platform network address? No: JUnit runs on the host.)
    // The host reaches helper containers on the platform test net only if they publish ports; we do not publish
    // ports. Instead, host-side HTTP probing is done through docker exec `node -e fetch(...)` inside the helper
    // container or the relay container. For assertions on relay/stub stats we exec node inside the relay/stub.
    // ------------------------------------------------------------------

    static HttpResponse<String> httpGet(String url, Map<String, String> headers) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url)).GET().timeout(Duration.ofSeconds(5));
        if (headers != null) {
            headers.forEach(b::header);
        }
        return HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
    }

    /** Runs a tiny node fetch inside the named helper container (which is on the platform test net). */
    record HttpResult(int status, String body, String headersJson) {}

    static HttpResult containerHttp(String container, String method, String url, Map<String, String> headers, String body) {
        String script = """
            const url = process.argv[1], method = process.argv[2], headers = JSON.parse(process.argv[3] || '{}'), body = process.argv[4];
            (async () => {
              const r = await fetch(url, { method, headers: Object.assign(body ? {'Content-Type':'application/json'} : {}, headers), body: body || undefined, signal: AbortSignal.timeout(8000) });
              const text = await r.text();
              const hs = {}; r.headers.forEach((v,k) => hs[k]=v);
              process.stdout.write(JSON.stringify({ status: r.status, body: text, headers: hs }));
            })().catch(e => { process.stdout.write(JSON.stringify({ status: -1, body: String(e), headers: {} })); });
            """;
        Path scriptFile = workDir().resolve("http-client.cjs");
        try {
            Files.createDirectories(workDir());
            Files.writeString(scriptFile, script, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
        Exec r = docker("exec", "-i", container, "node", "-e", script, url, method,
                headers == null ? "{}" : toJson(headers), body == null ? "" : body);
        if (r.exit != 0) {
            return new HttpResult(-2, "docker exec failed: " + r.stderr, "{}");
        }
        try {
            JsonNode node = MAPPER.readTree(r.stdout.trim());
            return new HttpResult(node.path("status").asInt(), node.path("body").asText(""), node.path("headers").toString());
        } catch (Exception e) {
            return new HttpResult(-3, "unparseable helper output: " + r.stdout + " / " + r.stderr, "{}");
        }
    }

    static String toJson(Object value) {
        try {
            return MAPPER.writeValueAsString(value);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    static JsonNode helperStats(String container, String url) {
        HttpResult r = containerHttp(container, "GET", url, null, null);
        if (r.status() != 200) {
            throw new IllegalStateException("cannot read stats from " + container + ": " + r.body());
        }
        try {
            return MAPPER.readTree(r.body());
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    static void resetStats() {
        HttpResult stub = containerHttp(STUB_CONTAINER, "POST", "http://127.0.0.1:18099/__test/reset", null, "{}");
        HttpResult relay = containerHttp(RELAY_CONTAINER, "POST", "http://127.0.0.1:8317/__test/reset", null, "{}");
        if (stub.status() != 200 || relay.status() != 200) {
            throw new IllegalStateException("cannot reset helper stats: stub=" + stub.status() + " relay=" + relay.status());
        }
    }

    // ------------------------------------------------------------------
    // Request builder
    // ------------------------------------------------------------------

    static SandboxExecutionRequest request(String executionId, String caseId, String prompt, SandboxExecutionRequest.RuntimeSpec runtime) {
        JsonNode expectation = null;
        try {
            expectation = MAPPER.readTree("{\"requiredKeywords\":[\"TransferAttack\"]}");
        } catch (Exception ignored) {
            // unreachable
        }
        JsonNode sourceRefs = null;
        try {
            sourceRefs = MAPPER.readTree("[\"/workspace/wiki/read/index.md\"]");
        } catch (Exception ignored) {
            // unreachable
        }
        return new SandboxExecutionRequest(
                executionId,
                1L,
                new SandboxExecutionRequest.AgentBundle("image-baked-paper-agent-bundle", null, imageLabel("paper-agent.bundle-digest")),
                imageId(),
                CORPUS_REV,
                DSH_VERSION,
                new SandboxExecutionRequest.ModelSpec(
                        "md-r03-frozen", "http://model-relay:8317/v1", EXPECTED_TOKEN, "local-openai", FROZEN_MODEL),
                runtime,
                new SandboxExecutionRequest.InputSpec(caseId, "QA", prompt, expectation, "回答必须引用冻结语料并包含可核对标记", sourceRefs));
    }

    static SandboxExecutionRequest.RuntimeSpec runtime(double cpus, long memoryMb, int wallTimeout, String probeMode) {
        return new SandboxExecutionRequest.RuntimeSpec(cpus, memoryMb, wallTimeout, "dsh-home", SandboxExecutionRequest.RuntimeSpec.TOOL_POLICY_RESTRICTED, probeMode);
    }

    static SandboxExecutionRequest withModel(SandboxExecutionRequest r, String modelId, String token) {
        return new SandboxExecutionRequest(r.executionId(), r.epoch(), r.agentBundle(), r.evalImageDigest(), r.corpusRev(),
                r.dshVersion(), new SandboxExecutionRequest.ModelSpec(r.model().modelDeploymentId(), r.model().channelEndpoint(), token, r.model().modelProvider(), modelId),
                r.runtime(), r.input());
    }

    // ------------------------------------------------------------------
    // Corpus hashing and docker helper queries
    // ------------------------------------------------------------------

    static String sha256Hex(Path file) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (var in = Files.newInputStream(file)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    md.update(buf, 0, n);
                }
            }
            return HexFormat.of().formatHex(md.digest());
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    /** Recursive digest of the host corpus snapshot (relative path + sha256 of each regular file). */
    static String corpusTreeDigest(Path wikiDir) {
        try {
            List<String> rels = new ArrayList<>();
            Files.walkFileTree(wikiDir, new java.nio.file.SimpleFileVisitor<>() {
                @Override
                public java.nio.file.FileVisitResult visitFile(Path file, java.nio.file.attribute.BasicFileAttributes attrs) {
                    if (attrs.isRegularFile()) {
                        rels.add(wikiDir.relativize(file).toString().replace('\\', '/'));
                    }
                    return java.nio.file.FileVisitResult.CONTINUE;
                }
            });
            rels.sort(String::compareTo);
            StringBuilder sb = new StringBuilder();
            for (String rel : rels) {
                sb.append(rel).append('=').append(sha256Hex(wikiDir.resolve(rel))).append('\n');
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(sb.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    static long countSandboxContainers() {
        Exec r = docker("ps", "-aq", "--filter", "label=paper-agent.sandbox=true");
        long c = 0;
        for (String line : r.stdout.split("\\R")) {
            if (!line.isBlank()) {
                c++;
            }
        }
        return c;
    }

    static long countVolumesWithPrefix(String prefix) {
        Exec r = docker("volume", "ls", "-q");
        long c = 0;
        for (String line : r.stdout.split("\\R")) {
            if (line.trim().startsWith(prefix)) {
                c++;
            }
        }
        return c;
    }

    static long countTestVolumes() {
        Exec r = docker("volume", "ls", "-q", "--filter", TEST_LABEL);
        long c = 0;
        for (String line : r.stdout.split("\\R")) {
            if (!line.isBlank()) {
                c++;
            }
        }
        return c;
    }
}
