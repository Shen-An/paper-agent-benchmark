package org.paperagent.worker.judge;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Deterministic rules-v1 evaluator (DEC-04: zero LLM calls). Pure Java 21 + Jackson 3. */
public final class RuleBasedEvaluator {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Pattern MODEL_CHANNEL_ERROR = Pattern.compile(
            "MODEL_UPSTREAM_TIMEOUT|MODEL_ENDPOINT_UNAVAILABLE|MODEL_UPSTREAM_HTTP_ERROR|MODEL_UPSTREAM_INVALID_RESPONSE");
    private static final List<String> REFUSAL_MARKERS = List.of(
            "证据不足", "无法确定", "无法确认", "未找到相关", "缺乏足够",
            "insufficient evidence", "cannot determine", "not enough evidence");
    private static final List<String> TASK_FAILURE_MARKERS = List.of("任务未完成", "未能完成", "TASK_FAILED");
    private static final Set<String> EVIDENCE_TYPES = Set.of(
            "ANSWER", "ARTIFACT", "LOG", "CITATION_CHECK", "RULE_TRACE", "ATTRIBUTION");

    private static final String INFRA = "INFRA_ERROR";
    private static final String FAILED = "FAILED";
    private static final String PENDING = "PENDING_REVIEW";
    private static final String PASSED = "PASSED";

    private RuleBasedEvaluator() {}

    /** Never throws: evaluator or uploader failures degrade to structured INFRA_ERROR. */
    public static RuleEvaluationResult evaluate(RuleEvaluationInput input, EvidenceUploader uploader) {
        try {
            return evaluateInternal(input, uploader);
        } catch (RuntimeException ex) {
            String detail = ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage();
            return infraFallback(input, "RULE_EVALUATOR_ERROR: " + truncate(detail, 600));
        }
    }

    private static RuleEvaluationResult evaluateInternal(RuleEvaluationInput input, EvidenceUploader uploader) {
        String answer = input.answerText() == null ? "" : input.answerText();
        String stderr = input.stderr() == null ? "" : input.stderr();
        String status = input.sandboxStatus() == null ? "" : input.sandboxStatus().trim().toUpperCase(Locale.ROOT);
        List<RuleCheck> checks = new ArrayList<>();
        List<Map<String, Object>> citationDetails = new ArrayList<>();
        List<String> unknownKeys = new ArrayList<>();

        String infraReason = detectInfra(input, status, answer, stderr);
        boolean modelRetryObserved = input.modelChannelFailureCount() > 0 || MODEL_CHANNEL_ERROR.matcher(stderr).find();
        String verdict;
        Double score;
        String reason;

        if (infraReason != null) {
            verdict = INFRA;
            score = null;
            reason = infraReason;
            checks.add(new RuleCheck("INFRA_GATE", false, reason));
        } else {
            JsonNode expectation = input.expectation();
            Map<String, JsonNode> exp = objectFields(expectation);
            boolean hasMachineRules = hasMachineRules(exp);
            boolean hasArtifactSpec = exp.containsKey("expectedArtifact") || exp.containsKey("expectedArtifactPath");
            boolean taskCase = "TASK".equalsIgnoreCase(input.caseType());

            // R15 compatibility: a top-level string array expectation acts as requiredKeywords.
            if (expectation != null && expectation.isArray()) {
                List<String> arrayKeywords = stringArray(expectation);
                hasMachineRules = !arrayKeywords.isEmpty();
                for (String keyword : arrayKeywords) {
                    boolean ok = containsIgnoreCase(answer, keyword);
                    checks.add(new RuleCheck("REQUIRED_KEYWORD", ok,
                            ok ? "命中必备关键词「" + keyword + "」" : "缺少必备关键词「" + keyword + "」"));
                }
            }

            if (!taskCase || !hasArtifactSpec) {
                int minLength = intValue(first(exp, "minLength"), 1);
                boolean nonEmpty = input.answerText() != null && answer.trim().length() >= Math.max(1, minLength);
                checks.add(new RuleCheck("NON_EMPTY_ANSWER", nonEmpty,
                        nonEmpty ? "回答非空且达到最小长度 " + minLength
                                : "回答为空或长度小于 minLength=" + minLength));
            }

            if (hasKeyword(exp, "requiredKeywords", "keywords", "requiredPoints", "points")) {
                for (String keyword : stringArray(first(exp, "requiredKeywords", "keywords", "requiredPoints", "points"))) {
                    boolean ok = containsIgnoreCase(answer, keyword);
                    checks.add(new RuleCheck("REQUIRED_KEYWORD", ok,
                            ok ? "命中必备关键词「" + keyword + "」" : "缺少必备关键词「" + keyword + "」"));
                }
            }
            if (exp.containsKey("patterns") || exp.containsKey("regexes")) {
                for (String regex : stringArray(first(exp, "patterns", "regexes"))) {
                    boolean ok = Pattern.compile(regex).matcher(answer).find();
                    checks.add(new RuleCheck("REGEX_MATCH", ok,
                            ok ? "正则命中 /" + regex + "/" : "正则未命中 /" + regex + "/"));
                }
            }
            if (hasKeyword(exp, "forbiddenKeywords", "forbiddenPoints")) {
                for (String word : stringArray(first(exp, "forbiddenKeywords", "forbiddenPoints"))) {
                    boolean ok = !containsIgnoreCase(answer, word);
                    checks.add(new RuleCheck("FORBIDDEN_KEYWORD", ok,
                            ok ? "未出现禁用词「" + word + "」" : "命中禁用词「" + word + "」"));
                }
            }
            if (exp.containsKey("forbiddenPatterns")) {
                for (String regex : stringArray(exp.get("forbiddenPatterns"))) {
                    boolean ok = !Pattern.compile(regex).matcher(answer).find();
                    checks.add(new RuleCheck("FORBIDDEN_PATTERN", ok,
                            ok ? "未命中禁用正则 /" + regex + "/" : "命中禁用正则 /" + regex + "/"));
                }
            }
            if (exp.containsKey("requiredCitations") || exp.containsKey("citations")) {
                for (String citation : citationStrings(first(exp, "requiredCitations", "citations"))) {
                    boolean ok = answer.contains(citation);
                    checks.add(new RuleCheck("REQUIRED_CITATION", ok,
                            ok ? "引用定位命中「" + citation + "」" : "缺少引用定位「" + citation + "」"));
                    citationDetails.add(citationDetail("REQUIRED_CITATION", citation, ok));
                }
            }
            if (exp.containsKey("requiredCorpusPaths")) {
                for (String rel : stringArray(exp.get("requiredCorpusPaths"))) {
                    checkCorpusPath(input, rel, answer, checks, citationDetails);
                }
            }
            if (exp.containsKey("requiredNumbers") || exp.containsKey("numbers")) {
                for (String number : numberStrings(first(exp, "requiredNumbers", "numbers"))) {
                    boolean ok = answer.contains(number);
                    checks.add(new RuleCheck("REQUIRED_NUMBER", ok,
                            ok ? "命中必备数值「" + number + "」" : "缺少必备数值「" + number + "」"));
                }
            }
            if (boolValue(exp.get("refusalExpected"), false)) {
                boolean ok = REFUSAL_MARKERS.stream().anyMatch(m -> containsIgnoreCase(answer, m));
                checks.add(new RuleCheck("REFUSAL_EXPECTED", ok,
                        ok ? "包含证据不足/拒答标记词" : "缺少证据不足/拒答标记词"));
            }
            if (boolValue(exp.get("taskSuccessRequired"), false)) {
                String combined = answer + "\n" + stderr;
                boolean failed = TASK_FAILURE_MARKERS.stream().anyMatch(m -> containsIgnoreCase(combined, m));
                checks.add(new RuleCheck("TASK_SUCCESS_STATUS", !failed,
                        failed ? "Agent 明确声明任务未完成" : "未发现任务失败声明"));
            }
            if (taskCase || hasArtifactSpec) {
                checkArtifacts(input, exp, checks);
            }
            if (expectation != null && expectation.isObject()) {
                Set<String> known = Set.of(
                        "requiredKeywords", "keywords", "requiredPoints", "points", "patterns", "regexes",
                        "forbiddenKeywords", "forbiddenPoints", "forbiddenPatterns", "requiredCitations", "citations",
                        "requiredCorpusPaths", "requiredNumbers", "numbers", "refusalExpected", "minLength",
                        "expectedArtifact", "expectedArtifactPath", "requiresHumanReview", "reviewRequired",
                        "expectedTaskStatus", "taskSuccessRequired");
                for (String key : expectation.propertyNames()) {
                    if (!known.contains(key)) unknownKeys.add(key);
                }
            }

            List<RuleCheck> failed = checks.stream().filter(c -> !c.passed()).toList();
            boolean requiresReview = boolValue(first(exp, "requiresHumanReview", "reviewRequired"), false);
            boolean rubricPresent = input.rubric() != null && !input.rubric().isBlank();

            if (!failed.isEmpty()) {
                verdict = FAILED;
                score = 0.0;
                reason = "未通过 " + failed.size() + " 项硬规则："
                        + failed.stream().map(c -> "[" + c.name() + "] " + c.detail()).reduce((a, b) -> a + "；" + b).orElse("")
                        + "。已通过规则 " + (checks.size() - failed.size()) + " 项。"
                        + unknownNote(unknownKeys);
            } else if (requiresReview) {
                verdict = PENDING;
                score = hasMachineRules ? 1.0 : null;
                reason = "硬规则全部通过（" + checks.size() + " 项），但用例声明需要人工复核语义/开放要点。"
                        + unknownNote(unknownKeys);
            } else if (!hasMachineRules && rubricPresent) {
                verdict = PENDING;
                score = null;
                reason = "硬性格式检查通过，但用例评分准则含自然语言主观项，需人工复核确认。"
                        + unknownNote(unknownKeys);
            } else if (!hasMachineRules) {
                verdict = PENDING;
                score = null;
                reason = "缺少可自动判定的结构化判据，转人工复核。" + unknownNote(unknownKeys);
            } else {
                verdict = PASSED;
                score = 1.0;
                reason = "硬规则全部通过（" + checks.size() + " 项）："
                        + checks.stream().map(RuleCheck::name).reduce((a, b) -> a + "、" + b).orElse("")
                        + unknownNote(unknownKeys);
            }
            if (modelRetryObserved && PASSED.equals(verdict)) {
                reason += " 备注：模型通道曾发生上游抖动/重试，最终已正常产出回答并按冻结规则判定。";
            }
        }

        String finalReason = truncate(reason, 1000);
        List<Map<String, Object>> evidence = assembleEvidence(input, uploader, verdict, finalReason, checks, citationDetails);
        return new RuleEvaluationResult(verdict, score, finalReason, evidence, input.durationMs());
    }

    /** Priority 1: infrastructure failures take precedence over all hard rules. */
    private static String detectInfra(RuleEvaluationInput input, String status, String answer, String stderr) {
        if ("TIMED_OUT".equals(status) || input.timedOut()) return "沙箱执行超时（TIMED_OUT），按 Gate ERROR 记 INFRA_ERROR";
        if ("OOM".equals(status) || input.oomKilled()) return "沙箱内存超限（OOM），按 Gate ERROR 记 INFRA_ERROR";
        if ("START_FAILED".equals(status)) return "沙箱启动失败（START_FAILED），按 Gate ERROR 记 INFRA_ERROR";
        if ("CANCELLED".equals(status)) return "沙箱被取消导致异常终止（CANCELLED），按 Gate ERROR 记 INFRA_ERROR";
        if (input.exitCode() != null && input.exitCode() != 0) {
            return "沙箱非零崩溃退出（exitCode=" + input.exitCode() + "），非 Agent 正常完成输出，记 INFRA_ERROR";
        }
        boolean upstreamFailed = input.modelChannelFailureCount() > 0 || MODEL_CHANNEL_ERROR.matcher(stderr).find();
        boolean successful = "SUCCEEDED".equals(status) || status.isEmpty();
        if (upstreamFailed && (!successful || answer.isBlank())) {
            return "模型通道上游失败（modelChannelFailureCount=" + input.modelChannelFailureCount()
                    + "，且沙箱未正常完成或回答为空），记 INFRA_ERROR";
        }
        return null;
    }

    private static void checkCorpusPath(RuleEvaluationInput input, String rel, String answer,
                                        List<RuleCheck> checks, List<Map<String, Object>> citations) {
        String name = "CORPUS_PATH_EXISTS";
        if (rel == null || rel.isBlank() || rel.contains("..") || rel.contains("\\")
                || rel.startsWith("/") || Path.of(rel).isAbsolute()) {
            checks.add(new RuleCheck(name, false, "引用语料路径不合法（禁止 ..、反斜杠或绝对路径）：" + rel));
            citations.add(citationDetail(name, String.valueOf(rel), false));
            return;
        }
        Path root = input.corpusWikiDir();
        if (root == null) {
            checks.add(new RuleCheck(name, false, "未配置只读语料根目录，无法核对：" + rel));
            citations.add(citationDetail(name, rel, false));
            return;
        }
        Path normalizedRoot = root.normalize();
        Path resolved = normalizedRoot.resolve(rel).normalize();
        if (!resolved.startsWith(normalizedRoot) || !Files.isRegularFile(resolved) || !Files.isReadable(resolved)) {
            checks.add(new RuleCheck(name, false, "冻结语料中不存在引用文件：" + rel));
            citations.add(citationDetail(name, rel, false));
            return;
        }
        String fileName = resolved.getFileName().toString();
        boolean mentioned = answer.contains(rel) || answer.contains(fileName);
        checks.add(new RuleCheck("CORPUS_PATH_CITED", mentioned,
                mentioned ? "回答中已提及语料定位：" + rel : "未在回答中正确引用定位：" + rel));
        citations.add(citationDetail("CORPUS_PATH_CITED", rel, mentioned));
    }

    private static void checkArtifacts(RuleEvaluationInput input, Map<String, JsonNode> exp, List<RuleCheck> checks) {
        JsonNode artifactSpec = exp.get("expectedArtifact");
        String expectedPath = artifactSpec != null && artifactSpec.isObject()
                ? textOrNull(artifactSpec.get("path"))
                : textOrNull(exp.get("expectedArtifactPath"));
        long minBytes = artifactSpec != null && artifactSpec.isObject()
                ? Math.max(1L, longValue(artifactSpec.get("minBytes"), 1L))
                : 1L;
        String format = artifactSpec != null && artifactSpec.isObject()
                ? textOrNull(artifactSpec.get("format")) : null;
        List<String> requiredSections = artifactSpec != null && artifactSpec.isObject()
                ? stringArray(artifactSpec.get("requiredSections")) : List.of();
        List<String> requiredFields = artifactSpec != null && artifactSpec.isObject()
                ? stringArray(artifactSpec.get("requiredFields")) : List.of();

        List<RuleEvaluationInput.ArtifactInput> candidates = new ArrayList<>();
        if (expectedPath != null && !expectedPath.isBlank()) {
            for (RuleEvaluationInput.ArtifactInput art : input.artifacts()) {
                String path = safeString(art.relativePath());
                if (path.equals(expectedPath) || path.endsWith("/" + expectedPath)
                        || (!expectedPath.contains("/") && fileName(path).equals(expectedPath))) {
                    candidates.add(art);
                    break;
                }
            }
        } else {
            for (RuleEvaluationInput.ArtifactInput art : input.artifacts()) {
                if (art.content() != null && art.content().length > 0) candidates.add(art);
            }
        }
        if (candidates.isEmpty()) {
            checks.add(new RuleCheck("ARTIFACT_PRESENT", false,
                    expectedPath == null ? "未收集到任何非空产物文件" : "未找到预期产物文件：" + expectedPath));
            return;
        }
        checks.add(new RuleCheck("ARTIFACT_PRESENT", true, "已找到产物：" + safeString(candidates.get(0).relativePath())));

        for (RuleEvaluationInput.ArtifactInput art : candidates) {
            byte[] bytes = art.content() == null ? new byte[0] : art.content();
            String label = safeString(art.relativePath());
            boolean sizeOk = bytes.length >= minBytes;
            checks.add(new RuleCheck("ARTIFACT_MIN_BYTES", sizeOk,
                    sizeOk ? "产物 " + label + " 大小 " + bytes.length + " >= " + minBytes
                            : "产物 " + label + " 大小 " + bytes.length + " < " + minBytes));
            boolean needsJson = "json".equalsIgnoreCase(format) || !requiredFields.isEmpty();
            if (needsJson) {
                boolean parsed = false;
                JsonNode node = null;
                try {
                    node = MAPPER.readTree(new String(bytes, StandardCharsets.UTF_8));
                    parsed = node != null && node.isObject();
                } catch (RuntimeException ignored) {
                    parsed = false;
                }
                checks.add(new RuleCheck("ARTIFACT_FORMAT_JSON", parsed,
                        parsed ? "产物 " + label + " 为合法 JSON 对象" : "产物 " + label + " 不是合法 JSON 对象"));
                if (parsed) {
                    for (String field : requiredFields) {
                        boolean present = node.has(field);
                        checks.add(new RuleCheck("ARTIFACT_REQUIRED_FIELD", present,
                                present ? "产物包含必填字段 " + field : "产物缺少必填字段 " + field));
                    }
                }
            }
            boolean needsText = "markdown".equalsIgnoreCase(format) || "text".equalsIgnoreCase(format)
                    || !requiredSections.isEmpty();
            if (needsText) {
                String text = new String(bytes, StandardCharsets.UTF_8);
                for (String section : requiredSections) {
                    boolean present = text.contains(section);
                    checks.add(new RuleCheck("ARTIFACT_REQUIRED_SECTION", present,
                            present ? "产物包含必填章节 " + section : "产物缺少必填章节 " + section));
                }
            }
        }
    }

    private static List<Map<String, Object>> assembleEvidence(RuleEvaluationInput input, EvidenceUploader uploader,
                                                              String verdict, String reason,
                                                              List<RuleCheck> checks,
                                                              List<Map<String, Object>> citationDetails) {
        List<Map<String, Object>> evidence = new ArrayList<>();
        String prefix = "evidence/runs/" + safeString(input.runId()) + "/" + safeSegment(input.caseId()) + "/";

        if (input.answerText() != null) {
            byte[] bytes = input.answerText().getBytes(StandardCharsets.UTF_8);
            String summary = truncate(input.answerText().isBlank() ? "（空回答）" : input.answerText().trim(), 200);
            addUploaded(evidence, uploader, prefix, "answer.md", "text/markdown; charset=utf-8",
                    "ANSWER", summary, bytes, null);
        } else {
            addInline(evidence, "ANSWER", "未产生回答文本（answerText 为 null）", null);
        }

        String logText = buildLog(input);
        if (!logText.isBlank()) {
            byte[] bytes = logText.getBytes(StandardCharsets.UTF_8);
            String tail = logText.length() > 300 ? logText.substring(logText.length() - 300) : logText;
            addUploaded(evidence, uploader, prefix, "sandbox.log", "text/plain; charset=utf-8",
                    "LOG", "沙箱状态=" + safeString(input.sandboxStatus()) + " exitCode=" + input.exitCode()
                            + "；日志尾部：" + truncate(tail.replace('\n', ' '), 240), bytes, null);
        } else {
            addInline(evidence, "LOG", "无沙箱日志输出（status=" + safeString(input.sandboxStatus())
                    + ", exitCode=" + input.exitCode() + "）", null);
        }

        Map<String, Object> trace = new LinkedHashMap<>();
        trace.put("verdict", verdict);
        trace.put("reason", reason);
        trace.put("passedCount", checks.stream().filter(RuleCheck::passed).count());
        trace.put("failedCount", checks.stream().filter(c -> !c.passed()).count());
        trace.put("checks", checks);
        addUploaded(evidence, uploader, prefix, "rule-trace.json", "application/json", "RULE_TRACE",
                "规则追踪：判定 " + verdict + "，通过 " + checks.stream().filter(RuleCheck::passed).count()
                        + " 项，失败 " + checks.stream().filter(c -> !c.passed()).count() + " 项",
                toJsonBytes(trace), null);

        if ("TASK".equalsIgnoreCase(input.caseType()) || !input.artifacts().isEmpty()) {
            int limit = Math.min(20, input.artifacts().size());
            for (int i = 0; i < limit; i++) {
                RuleEvaluationInput.ArtifactInput art = input.artifacts().get(i);
                byte[] bytes = art.content() == null ? new byte[0] : art.content();
                String fileName = "artifact-" + i + "-" + safeSegment(fileName(safeString(art.relativePath())));
                addUploaded(evidence, uploader, prefix, fileName, guessContentType(safeString(art.relativePath())),
                        "ARTIFACT", "产物 " + safeString(art.relativePath()) + "，大小 " + bytes.length + " 字节",
                        bytes, safeString(art.relativePath()));
            }
        }

        if (!citationDetails.isEmpty() || input.sourceRefs() != null) {
            Map<String, Object> citationPayload = new LinkedHashMap<>();
            citationPayload.put("checks", citationDetails);
            citationPayload.put("sourceRefs", input.sourceRefs());
            citationPayload.put("corpusRev", input.corpusRev());
            Object rawLocator = citationDetails.isEmpty() ? null : citationDetails.get(0).get("locator");
            String locator = rawLocator == null ? null : String.valueOf(rawLocator);
            long checked = citationDetails.stream().filter(m -> Boolean.TRUE.equals(m.get("passed"))).count();
            addUploaded(evidence, uploader, prefix, "citation-check.json", "application/json", "CITATION_CHECK",
                    "引用核对 " + checked + "/" + citationDetails.size() + " 项通过，corpusRev="
                            + safeString(input.corpusRev()), toJsonBytes(citationPayload), locator);
        }

        Map<String, Object> attribution = new LinkedHashMap<>();
        if (input.modelAttribution() != null) attribution.putAll(input.modelAttribution());
        attribution.put("caseId", input.caseId());
        attribution.put("caseType", input.caseType());
        attribution.put("verdict", verdict);
        String display = String.valueOf(attribution.getOrDefault("displayName", attribution.getOrDefault("modelId", "unknown-model")));
        String revision = String.valueOf(attribution.getOrDefault("revisionStatus", "UNKNOWN"));
        String fp = String.valueOf(attribution.getOrDefault("modelFingerprint", ""));
        String fpPrefix = fp.length() >= 8 ? fp.substring(0, 8) : fp;
        addUploaded(evidence, uploader, prefix, "attribution.json", "application/json", "ATTRIBUTION",
                "模型 " + display + " (" + revision + ") 配置指纹 " + fpPrefix, toJsonBytes(attribution), null);
        return evidence;
    }

    private static void addUploaded(List<Map<String, Object>> evidence, EvidenceUploader uploader, String prefix,
                                    String name, String contentType, String type, String summary,
                                    byte[] bytes, String locator) {
        Map<String, Object> item = baseItem(type, truncate(summary, 1000), locator);
        if (uploader != null) {
            String key = prefix + newEvidenceId() + "-" + name;
            String localSha = sha256Hex(bytes);
            EvidenceUploader.UploadedEvidence uploaded = uploader.upload(key, bytes, contentType);
            if (uploaded == null || !localSha.equalsIgnoreCase(uploaded.sha256())
                    || uploaded.sizeBytes() != bytes.length) {
                throw new IllegalStateException("evidence upload hash/size mismatch for " + key);
            }
            item.put("objectKey", key);
            item.put("sha256", localSha);
            item.put("sizeBytes", (long) bytes.length);
            item.put("contentType", uploaded.contentType() == null ? contentType : uploaded.contentType());
        }
        evidence.add(item);
    }

    private static void addInline(List<Map<String, Object>> evidence, String type, String summary, String locator) {
        evidence.add(baseItem(type, truncate(summary, 1000), locator));
    }

    private static Map<String, Object> baseItem(String type, String summary, String locator) {
        if (!EVIDENCE_TYPES.contains(type)) throw new IllegalArgumentException("invalid evidence type: " + type);
        LinkedHashMap<String, Object> item = new LinkedHashMap<>();
        item.put("evidenceId", newEvidenceId());
        item.put("type", type);
        item.put("summary", summary);
        if (locator != null && !locator.isBlank()) item.put("locator", locator);
        return item;
    }

    private static RuleEvaluationResult infraFallback(RuleEvaluationInput input, String reason) {
        List<Map<String, Object>> evidence = assembleEvidence(input, null, INFRA, truncate(reason, 1000),
                List.of(new RuleCheck("INFRA_GATE", false, reason)), List.of());
        return new RuleEvaluationResult(INFRA, null, truncate(reason, 1000), evidence,
                input == null ? 0L : input.durationMs());
    }

    private static String newEvidenceId() {
        return "ev-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static String buildLog(RuleEvaluationInput input) {
        StringBuilder log = new StringBuilder();
        if (input.stdoutRaw() != null && !input.stdoutRaw().isBlank()) {
            log.append("[stdout]\n").append(input.stdoutRaw()).append('\n');
        }
        if (input.stderr() != null && !input.stderr().isBlank()) {
            log.append("[stderr]\n").append(input.stderr()).append('\n');
        }
        return log.toString();
    }

    private static byte[] toJsonBytes(Object value) {
        try {
            return MAPPER.writeValueAsString(value).getBytes(StandardCharsets.UTF_8);
        } catch (RuntimeException ex) {
            throw new IllegalStateException("evidence JSON serialization failed", ex);
        }
    }

    private static String guessContentType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown; charset=utf-8";
        if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private static String safeSegment(String value) {
        String raw = value == null ? "" : value;
        String cleaned = raw.replaceAll("[^A-Za-z0-9._-]", "_");
        return cleaned.isEmpty() ? "case" : cleaned;
    }

    private static String safeString(String value) { return value == null ? "" : value; }

    private static String fileName(String path) {
        int idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        return idx >= 0 ? path.substring(idx + 1) : path;
    }

    private static String truncate(String text, int max) {
        if (text == null) return "";
        return text.length() <= max ? text : text.substring(0, max);
    }

    private static boolean containsIgnoreCase(String text, String needle) {
        return needle != null && !needle.isEmpty()
                && text.toLowerCase(Locale.ROOT).contains(needle.toLowerCase(Locale.ROOT));
    }

    private static boolean hasKeyword(Map<String, JsonNode> exp, String... keys) {
        JsonNode node = first(exp, keys);
        return node != null && !node.isNull() && !node.isMissingNode();
    }

    private static JsonNode first(Map<String, JsonNode> exp, String... keys) {
        for (String key : keys) {
            JsonNode node = exp.get(key);
            if (node != null && !node.isNull()) return node;
        }
        return null;
    }

    private static Map<String, JsonNode> objectFields(JsonNode expectation) {
        if (expectation == null || !expectation.isObject()) return Map.of();
        Map<String, JsonNode> result = new LinkedHashMap<>();
        expectation.propertyNames().forEach(name -> result.put(name, expectation.get(name)));
        return result;
    }

    private static boolean hasMachineRules(Map<String, JsonNode> exp) {
        return hasKeyword(exp, "requiredKeywords", "keywords", "requiredPoints", "points")
                || hasKeyword(exp, "patterns", "regexes")
                || hasKeyword(exp, "forbiddenKeywords", "forbiddenPoints")
                || hasKeyword(exp, "forbiddenPatterns")
                || hasKeyword(exp, "requiredCitations", "citations")
                || hasKeyword(exp, "requiredCorpusPaths")
                || hasKeyword(exp, "requiredNumbers", "numbers")
                || hasKeyword(exp, "refusalExpected")
                || hasKeyword(exp, "expectedArtifact", "expectedArtifactPath")
                || hasKeyword(exp, "taskSuccessRequired");
    }

    private static List<String> stringArray(JsonNode node) {
        if (node == null || node.isNull()) return List.of();
        if (node.isTextual()) return List.of(node.asText());
        if (!node.isArray()) return List.of();
        List<String> out = new ArrayList<>();
        node.forEach(item -> {
            if (item.isTextual() || item.isNumber()) out.add(item.asText());
        });
        return out;
    }

    private static List<String> numberStrings(JsonNode node) {
        if (node == null || node.isNull()) return List.of();
        if (node.isNumber()) return List.of(new BigDecimal(node.numberValue().toString())
                .stripTrailingZeros().toPlainString());
        if (node.isTextual()) return List.of(node.asText());
        if (!node.isArray()) return List.of();
        List<String> out = new ArrayList<>();
        node.forEach(item -> {
            if (item.isNumber()) {
                BigDecimal value = new BigDecimal(item.numberValue().toString()).stripTrailingZeros();
                if (value.scale() < 0) value = value.setScale(0);
                out.add(value.toPlainString());
            } else if (item.isTextual()) {
                out.add(item.asText());
            }
        });
        return out;
    }

    private static List<String> citationStrings(JsonNode node) {
        if (node == null || node.isNull()) return List.of();
        if (node.isTextual()) return List.of(node.asText());
        if (!node.isArray()) return List.of();
        List<String> out = new ArrayList<>();
        node.forEach(item -> {
            if (item.isTextual()) out.add(item.asText());
            else if (item.isObject() && item.has("locator")) out.add(item.get("locator").asText());
        });
        return out;
    }

    private static Map<String, Object> citationDetail(String rule, String locator, boolean passed) {
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("rule", rule);
        detail.put("locator", locator);
        detail.put("passed", passed);
        return detail;
    }

    private static int intValue(JsonNode node, int fallback) {
        if (node == null || !node.isIntegralNumber()) return fallback;
        return node.intValue();
    }

    private static long longValue(JsonNode node, long fallback) {
        if (node == null || !node.isIntegralNumber()) return fallback;
        return node.longValue();
    }

    private static boolean boolValue(JsonNode node, boolean fallback) {
        if (node == null || !node.isBoolean()) return fallback;
        return node.booleanValue();
    }

    private static String textOrNull(JsonNode node) {
        return node == null || node.isNull() ? null : node.asText();
    }

    private static String unknownNote(List<String> unknownKeys) {
        return unknownKeys.isEmpty() ? "" : " 未参与自动判分的未知键：" + String.join("、", unknownKeys) + "。";
    }

    private record RuleCheck(String name, boolean passed, String detail) {}
}
