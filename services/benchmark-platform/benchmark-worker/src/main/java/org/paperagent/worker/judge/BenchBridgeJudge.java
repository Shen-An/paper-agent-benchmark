package org.paperagent.worker.judge;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * R2: bench v6 确定性 gate 判分桥接（RULES_ONLY_DEC04，0 次 LLM 调用）。
 *
 * <p>当用例 expectation 带有 {@code bench} 对象（{@code caseId} + {@code casesFile}）时，Worker 不调用
 * 平台内置 rules-v1，而是把回答落成 answers.jsonl，调用 {@code docs/bench/scripts/bench_runner_bridge.js}
 * （内部执行 run_gates.js 与版本绑定校验），再把桥接结果映射为平台 verdict：
 * PASSED→PASSED(1)、FAILED→FAILED(0)、SKIPPED/NOT_RUN→FAILED(0)、ERROR/桥接失败→INFRA_ERROR(null)。</p>
 */
public final class BenchBridgeJudge {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final System.Logger LOG = System.getLogger(BenchBridgeJudge.class.getName());
    private static final long TIMEOUT_SECONDS = 120L;
    private static final int SUMMARY_MAX = 1000;

    private BenchBridgeJudge() {}

    /** expectation 是否声明了 bench 判分指针。 */
    public static boolean isBenchExpectation(JsonNode expectation) {
        if (expectation == null || !expectation.isObject()) return false;
        JsonNode bench = expectation.get("bench");
        if (bench == null || !bench.isObject()) return false;
        return !bench.path("caseId").asText("").isBlank() && !bench.path("casesFile").asText("").isBlank();
    }

    /**
     * @param expectation 用例 expectation（含 bench 对象）
     * @param answer      沙箱产出的最终回答文本
     * @param corpusRoot  完整语料根目录（含 wiki/），对应容器内 /corpora/&lt;rev&gt;
     */
    public static RuleEvaluationResult evaluate(JsonNode expectation, String answer, Path corpusRoot) {
        long started = System.nanoTime();
        JsonNode bench = expectation.get("bench");
        String caseId = bench.path("caseId").asText("");
        String casesFile = bench.path("casesFile").asText("");
        String benchRoot = env("BENCH_ROOT_DIR", "/opt/bench");
        String nodeBin = env("BENCH_NODE_BIN", "node");
        Path tmp = null;
        try {
            tmp = Files.createTempDirectory("bench-judge-");
            Path answers = tmp.resolve("answers.jsonl");
            Path out = tmp.resolve("result.json");
            Path logFile = tmp.resolve("bridge.log");
            Map<String, Object> answerRow = new LinkedHashMap<>();
            answerRow.put("caseId", caseId);
            answerRow.put("answer", answer == null ? "" : answer);
            Files.writeString(answers, MAPPER.valueToTree(answerRow).toString() + "\n", StandardCharsets.UTF_8);

            Path root = Path.of(benchRoot).toAbsolutePath().normalize();
            Path bridge = root.resolve("scripts").resolve("bench_runner_bridge.js");
            Path casesPath = root.resolve(casesFile).normalize();
            if (!bridge.toFile().isFile()) {
                return infra("BENCH_BRIDGE_ERROR: bridge script missing: " + bridge, caseId, started);
            }
            if (!casesPath.toFile().isFile()) {
                return infra("BENCH_BRIDGE_ERROR: cases file missing: " + casesPath, caseId, started);
            }
            ProcessBuilder pb = new ProcessBuilder(nodeBin, bridge.toString(),
                    "--cases", casesPath.toString(),
                    "--corpus", corpusRoot.toAbsolutePath().normalize().toString(),
                    "--answers", answers.toString(),
                    "--out", out.toString());
            pb.directory(root.toFile());
            pb.redirectErrorStream(true);
            pb.redirectOutput(logFile.toFile());
            Process proc = pb.start();
            boolean finished = proc.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            if (!finished) {
                proc.destroyForcibly();
                return infra("BENCH_BRIDGE_TIMEOUT: >" + TIMEOUT_SECONDS + "s", caseId, started);
            }
            int exit = proc.exitValue();
            String logText = Files.isRegularFile(logFile) ? Files.readString(logFile, StandardCharsets.UTF_8) : "";
            if (exit != 0 || !Files.isRegularFile(out)) {
                return infra("BENCH_BRIDGE_ERROR: exit=" + exit + " " + truncate(logText.trim(), 500), caseId, started);
            }
            JsonNode payload = MAPPER.readTree(Files.readString(out, StandardCharsets.UTF_8));
            JsonNode results = payload.path("results");
            if (!results.isArray() || results.isEmpty()) {
                return infra("BENCH_BRIDGE_ERROR: empty results", caseId, started);
            }
            // bridge 对 cases 文件里全部用例逐条输出，必须按 caseId 取当前用例那一行
            JsonNode row = null;
            for (JsonNode candidate : results) {
                if (caseId.equals(candidate.path("caseId").asText(""))) { row = candidate; break; }
            }
            if (row == null) {
                return infra("BENCH_BRIDGE_ERROR: caseId not found in bridge results: " + caseId, caseId, started);
            }
            String bridgeVerdict = row.path("verdict").asText("INFRA_ERROR");
            String bridgeReason = row.path("reason").asText("");
            boolean manualReview = row.path("manualReview").asBoolean(false);
            String manualReviewReasons = row.path("manualReviewReasons").toString();

            String verdict;
            Double score;
            String reason;
            switch (bridgeVerdict) {
                case "PASSED" -> {
                    verdict = "PASSED";
                    score = 1.0;
                    reason = "bench gate 全部通过（RULES_ONLY_DEC04，bench " + payload.path("benchVersion").asText("?") + "）";
                }
                case "FAILED" -> {
                    verdict = "FAILED";
                    score = 0.0;
                    reason = truncate(bridgeReason, 900);
                }
                case "NOT_RUN" -> {
                    verdict = "FAILED";
                    score = 0.0;
                    reason = "未交付产物（SKIPPED）" + (bridgeReason.isBlank() ? "" : "：" + truncate(bridgeReason, 800));
                }
                default -> {
                    verdict = "INFRA_ERROR";
                    score = null;
                    reason = "BENCH_GATE_ERROR: " + truncate(bridgeReason, 800);
                }
            }
            if (manualReview) {
                reason = reason + " [manualReview: " + truncate(manualReviewReasons, 120) + "]";
            }
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("benchVersion", payload.path("benchVersion").asText(null));
            detail.put("scoringPolicy", payload.path("scoringPolicy").asText(null));
            detail.put("caseId", caseId);
            detail.put("bridgeVerdict", bridgeVerdict);
            detail.put("manualReview", manualReview);
            detail.put("manualReviewReasons", manualReviewReasons);
            if (row.has("temporalReward")) {
                detail.put("temporalReward", row.path("temporalReward").asDouble());
                detail.put("leadTime", row.path("leadTime").asInt());
                detail.put("mechanismHitRate", row.path("mechanismHitRate").asDouble());
            }
            detail.put("gates", row.path("gates").toString());
            Map<String, Object> evidence = new LinkedHashMap<>();
            evidence.put("evidenceId", "ev-bench-gates");
            evidence.put("type", "RULE_TRACE");
            evidence.put("summary", truncate(MAPPER.valueToTree(detail).toString(), SUMMARY_MAX));
            long elapsedMs = (System.nanoTime() - started) / 1_000_000L;
            return new RuleEvaluationResult(verdict, score, truncate(reason, 1000), List.of(evidence), elapsedMs);
        } catch (Exception ex) {
            LOG.log(System.Logger.Level.WARNING, "Bench bridge judge failed for " + caseId + ": " + ex);
            return infra("BENCH_BRIDGE_ERROR: " + ex.getClass().getSimpleName() + ": " + ex.getMessage(), caseId, started);
        } finally {
            deleteTree(tmp);
        }
    }

    private static RuleEvaluationResult infra(String reason, String caseId, long startedNanos) {
        Map<String, Object> evidence = new LinkedHashMap<>();
        evidence.put("evidenceId", "ev-bench-gates");
        evidence.put("type", "RULE_TRACE");
        evidence.put("summary", truncate("{\"caseId\":\"" + caseId + "\",\"error\":\"" + reason.replace('"', '\'') + "\"}", SUMMARY_MAX));
        long elapsedMs = (System.nanoTime() - startedNanos) / 1_000_000L;
        return new RuleEvaluationResult("INFRA_ERROR", null, truncate(reason, 1000), List.of(evidence), elapsedMs);
    }

    private static String env(String key, String fallback) {
        String v = System.getenv(key);
        return v == null || v.isBlank() ? fallback : v.trim();
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }

    private static void deleteTree(Path dir) {
        if (dir == null || !Files.exists(dir)) return;
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                try { Files.deleteIfExists(p); } catch (Exception ignored) { }
            });
        } catch (Exception ignored) { }
    }
}
