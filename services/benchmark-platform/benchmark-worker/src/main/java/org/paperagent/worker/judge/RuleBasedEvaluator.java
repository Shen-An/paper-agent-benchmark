package org.paperagent.worker.judge;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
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
import java.util.regex.PatternSyntaxException;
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
                    boolean ok = matchRegexSafely(regex, answer, checks, "REGEX_MATCH", false);
                    if (ok || !checks.isEmpty() && !"REGEX_TIMEOUT".equals(checks.get(checks.size() - 1).name())
                            && !"REGEX_INVALID".equals(checks.get(checks.size() - 1).name())) {
                        checks.add(new RuleCheck("REGEX_MATCH", ok,
                                ok ? "正则命中 /" + regex + "/" : "正则未命中 /" + regex + "/"));
                    }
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
                    boolean ok = matchRegexSafely(regex, answer, checks, "FORBIDDEN_PATTERN", true);
                    if (!checks.isEmpty() && ("REGEX_TIMEOUT".equals(checks.get(checks.size() - 1).name())
                            || "REGEX_INVALID".equals(checks.get(checks.size() - 1).name()))) {
                        continue;
                    }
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
            // Compatibility layer for docs/bench/ deterministic gate rules (DEC-04: zero LLM judge calls).
            boolean gateRequiresHumanReview = false;
            if (exp.containsKey("gate")) {
                gateRequiresHumanReview = checkBenchGate(input, exp.get("gate"), answer, checks, citationDetails);
            }
            if (expectation != null && expectation.isObject()) {
                Set<String> known = Set.of(
                        "requiredKeywords", "keywords", "requiredPoints", "points", "patterns", "regexes",
                        "forbiddenKeywords", "forbiddenPoints", "forbiddenPatterns", "requiredCitations", "citations",
                        "requiredCorpusPaths", "requiredNumbers", "numbers", "refusalExpected", "minLength",
                        "expectedArtifact", "expectedArtifactPath", "requiresHumanReview", "reviewRequired",
                        "expectedTaskStatus", "taskSuccessRequired", "gate");
                for (String key : expectation.propertyNames()) {
                    if (!known.contains(key)) unknownKeys.add(key);
                }
            }

            List<RuleCheck> failed = checks.stream().filter(c -> !c.passed()).toList();
            boolean requiresReview = boolValue(first(exp, "requiresHumanReview", "reviewRequired"), false)
                    || gateRequiresHumanReview;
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
        Path resolved;
        Path realRoot;
        Path realResolved;
        try {
            Path normalizedRoot = root.normalize();
            resolved = normalizedRoot.resolve(rel).normalize();
            if (!resolved.startsWith(normalizedRoot) || Files.isSymbolicLink(resolved)
                    || !Files.isRegularFile(resolved) || !Files.isReadable(resolved)) {
                checks.add(new RuleCheck(name, false, "冻结语料中不存在引用文件：" + rel));
                citations.add(citationDetail(name, rel, false));
                return;
            }
            realRoot = normalizedRoot.toRealPath();
            realResolved = resolved.toRealPath();
            if (!realResolved.startsWith(realRoot)) {
                checks.add(new RuleCheck(name, false, "引用语料路径通过链接越界：" + rel));
                citations.add(citationDetail(name, rel, false));
                return;
            }
        } catch (InvalidPathException | java.io.IOException ex) {
            checks.add(new RuleCheck(name, false, "引用语料路径无法访问：" + rel));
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
            if (expectedPath.contains("..") || expectedPath.contains("\\") || expectedPath.startsWith("/")) {
                checks.add(new RuleCheck("ARTIFACT_PRESENT", false, "预期产物路径非法（禁止 ..、反斜杠或绝对路径）：" + expectedPath));
                return;
            }
            for (RuleEvaluationInput.ArtifactInput art : input.artifacts()) {
                String path = safeString(art.relativePath());
                if (path.equals(expectedPath)) {
                    candidates.add(art);
                }
            }
            if (candidates.isEmpty()) {
                for (RuleEvaluationInput.ArtifactInput art : input.artifacts()) {
                    String path = safeString(art.relativePath());
                    if (path.endsWith("/" + expectedPath)
                            || (!expectedPath.contains("/") && fileName(path).equals(expectedPath))) {
                        candidates.add(art);
                    }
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
                if ("markdown".equalsIgnoreCase(format) || "text".equalsIgnoreCase(format)) {
                    boolean nonBlank = !text.isBlank() && text.indexOf('\0') < 0;
                    checks.add(new RuleCheck("ARTIFACT_FORMAT_TEXT", nonBlank,
                            nonBlank ? "产物 " + label + " 为非空文本/" + format : "产物 " + label + " 为空或包含二进制 NUL 字节"));
                }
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
        String prefix = "evidence/runs/" + safeSegment(input.runId()) + "/" + safeSegment(input.caseId()) + "/";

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
        String truncated = truncate(reason, 1000);
        List<Map<String, Object>> evidence;
        if (input == null) {
            evidence = new ArrayList<>();
            addInline(evidence, "RULE_TRACE", truncated, null);
        } else {
            evidence = assembleEvidence(input, null, INFRA, truncated,
                    List.of(new RuleCheck("INFRA_GATE", false, reason)), List.of());
        }
        return new RuleEvaluationResult(INFRA, null, truncated, evidence,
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
        if (hasNonEmptyArrayOrText(exp, "requiredKeywords", "keywords", "requiredPoints", "points")
                || hasNonEmptyArrayOrText(exp, "patterns", "regexes")
                || hasNonEmptyArrayOrText(exp, "forbiddenKeywords", "forbiddenPoints")
                || hasNonEmptyArrayOrText(exp, "forbiddenPatterns")
                || hasNonEmptyArrayOrText(exp, "requiredCitations", "citations")
                || hasNonEmptyArrayOrText(exp, "requiredCorpusPaths")
                || hasNonEmptyArrayOrText(exp, "requiredNumbers", "numbers")
                || boolValue(exp.get("refusalExpected"), false)
                || boolValue(exp.get("taskSuccessRequired"), false)
                || hasArtifactSpec(exp)) {
            return true;
        }
        JsonNode gate = exp.get("gate");
        if (gate != null && gate.isObject()) {
            return hasNonEmptyArrayOrText(objectFields(gate),
                    "forbidden_names", "required_citations", "bib_entry_exists",
                    "required_numbers", "number_fidelity", "required_keywords", "forbidden_keywords")
                    || boolValue(gate.get("refusal_expected"), false)
                    || (gate.has("min_length") && gate.get("min_length").isIntegralNumber() && gate.get("min_length").intValue() > 0)
                    || (gate.has("cost_arithmetic") && gate.get("cost_arithmetic").isObject());
        }
        return false;
    }

    private static boolean hasArtifactSpec(Map<String, JsonNode> exp) {
        JsonNode art = exp.get("expectedArtifact");
        if (art != null && art.isObject()) return true;
        String path = textOrNull(exp.get("expectedArtifactPath"));
        return path != null && !path.isBlank();
    }

    private static boolean hasNonEmptyArrayOrText(Map<String, JsonNode> map, String... keys) {
        for (String key : keys) {
            JsonNode node = map.get(key);
            if (node == null || node.isNull() || node.isMissingNode()) continue;
            if (node.isArray() && !node.isEmpty()) return true;
            if (node.isTextual() && !node.asText().isBlank()) return true;
            if (node.isNumber()) return true;
        }
        return false;
    }

    private static final int MAX_REGEX_LENGTH = 256;
    private static final long REGEX_TIMEOUT_MS = 200L;

    private static boolean matchRegexSafely(String regex, String answer, List<RuleCheck> checks, String ruleName, boolean invert) {
        if (regex == null || regex.length() > MAX_REGEX_LENGTH) {
            checks.add(new RuleCheck("REGEX_INVALID", false, "正则超过最大长度 " + MAX_REGEX_LENGTH));
            return false;
        }
        final Pattern pattern;
        try {
            pattern = Pattern.compile(regex);
        } catch (PatternSyntaxException ex) {
            throw ex;
        }
        long deadline = System.nanoTime() + REGEX_TIMEOUT_MS * 1_000_000L;
        try {
            boolean found = pattern.matcher(new TimedCharSequence(answer, deadline)).find();
            return invert ? !found : found;
        } catch (RegexTimeoutException ex) {
            checks.add(new RuleCheck("REGEX_TIMEOUT", false, "正则匹配超时（>" + REGEX_TIMEOUT_MS + "ms），已拒绝 ReDoS 风险"));
            return false;
        }
    }

    private static final class RegexTimeoutException extends RuntimeException {
        RegexTimeoutException() { super("regex timeout", null, false, false); }
    }

    private static final class TimedCharSequence implements CharSequence {
        private final CharSequence delegate;
        private final long deadlineNanos;
        private int steps;

        TimedCharSequence(CharSequence delegate, long deadlineNanos) {
            this.delegate = delegate;
            this.deadlineNanos = deadlineNanos;
        }

        @Override public int length() { return delegate.length(); }

        @Override public char charAt(int index) {
            if ((++steps & 0x3FF) == 0 && System.nanoTime() - deadlineNanos >= 0L) {
                throw new RegexTimeoutException();
            }
            return delegate.charAt(index);
        }

        @Override public CharSequence subSequence(int start, int end) {
            return new TimedCharSequence(delegate.subSequence(start, end), deadlineNanos);
        }

        @Override public String toString() { return delegate.toString(); }
    }

    /** Deterministic docs/bench gate compatibility (DEC-04: no LLM judge). Returns true when human review is needed. */
    private static boolean checkBenchGate(RuleEvaluationInput input, JsonNode gate, String answer,
                                          List<RuleCheck> checks, List<Map<String, Object>> citations) {
        if (gate == null || !gate.isObject()) return false;
        boolean needsReview = false;
        Map<String, JsonNode> fields = objectFields(gate);
        for (String name : stringArray(fields.get("forbidden_names"))) {
            boolean ok = !containsIgnoreCase(answer, name);
            checks.add(new RuleCheck("GATE_FORBIDDEN_NAME", ok,
                    ok ? "未出现禁用实体「" + name + "」" : "命中禁用实体「" + name + "」"));
        }
        for (String kw : stringArray(fields.get("required_keywords"))) {
            boolean ok = containsIgnoreCase(answer, kw);
            checks.add(new RuleCheck("GATE_REQUIRED_KEYWORD", ok,
                    ok ? "命中 gate 必备词「" + kw + "」" : "缺少 gate 必备词「" + kw + "」"));
        }
        for (String kw : stringArray(fields.get("forbidden_keywords"))) {
            boolean ok = !containsIgnoreCase(answer, kw);
            checks.add(new RuleCheck("GATE_FORBIDDEN_KEYWORD", ok,
                    ok ? "未出现 gate 禁用词「" + kw + "」" : "命中 gate 禁用词「" + kw + "」"));
        }
        for (String cit : citationStrings(fields.get("required_citations"))) {
            boolean ok = answer.contains(cit);
            checks.add(new RuleCheck("GATE_REQUIRED_CITATION", ok,
                    ok ? "命中引用「" + cit + "」" : "缺少引用「" + cit + "」"));
            citations.add(citationDetail("GATE_REQUIRED_CITATION", cit, ok));
        }
        for (String bibKey : stringArray(fields.get("bib_entry_exists"))) {
            boolean mentioned = answer.contains(bibKey);
            boolean existsInBib = corpusBibContains(input.corpusWikiDir(), bibKey);
            boolean ok = mentioned && existsInBib;
            checks.add(new RuleCheck("GATE_BIB_ENTRY_EXISTS", ok,
                    ok ? "Bib 条目存在且已引用：" + bibKey
                            : (!existsInBib ? "冻结语料 refs.bib 缺少条目：" + bibKey : "回答未引用 Bib 条目：" + bibKey)));
            citations.add(citationDetail("GATE_BIB_ENTRY_EXISTS", bibKey, ok));
        }
        for (String num : numberStrings(first(fields, "required_numbers", "number_fidelity"))) {
            boolean ok = answer.contains(num);
            checks.add(new RuleCheck("GATE_NUMBER_FIDELITY", ok,
                    ok ? "命中精确数值「" + num + "」" : "缺少精确数值「" + num + "」"));
        }
        if (fields.containsKey("min_length") && fields.get("min_length").isIntegralNumber()) {
            int minLen = Math.max(1, fields.get("min_length").intValue());
            boolean ok = answer.trim().length() >= minLen;
            checks.add(new RuleCheck("GATE_MIN_LENGTH", ok,
                    ok ? "回答长度达到 gate.min_length=" + minLen : "回答长度不足 gate.min_length=" + minLen));
        }
        if (boolValue(fields.get("refusal_expected"), false)) {
            boolean ok = REFUSAL_MARKERS.stream().anyMatch(m -> containsIgnoreCase(answer, m));
            checks.add(new RuleCheck("GATE_REFUSAL_EXPECTED", ok,
                    ok ? "包含证据不足/拒答标记词" : "缺少证据不足/拒答标记词"));
        }
        JsonNode costNode = fields.get("cost_arithmetic");
        if (costNode != null && costNode.isObject() && costNode.has("items") && costNode.has("expectedTotal")) {
            BigDecimal sum = BigDecimal.ZERO;
            boolean valid = costNode.get("items").isArray();
            if (valid) {
                for (JsonNode n : costNode.get("items")) {
                    if (n.isNumber()) sum = sum.add(new BigDecimal(n.numberValue().toString()));
                    else { valid = false; break; }
                }
            }
            if (valid && costNode.get("expectedTotal").isNumber()) {
                BigDecimal expected = new BigDecimal(costNode.get("expectedTotal").numberValue().toString());
                boolean ok = sum.compareTo(expected) == 0 && answer.contains(expected.stripTrailingZeros().toPlainString());
                checks.add(new RuleCheck("GATE_COST_ARITHMETIC", ok,
                        ok ? "成本算术校验一致：" + expected.toPlainString()
                                : "成本算术校验失败（sum=" + sum.toPlainString() + ", expected=" + expected.toPlainString() + "）"));
            } else {
                needsReview = true;
            }
        }
        // Any semantic/LLM-judge directive in bench gate is routed to human review per DEC-04.
        if (fields.containsKey("llm_judge") || fields.containsKey("semantic") || fields.containsKey("rubric_judge")) {
            needsReview = true;
        }
        return needsReview;
    }

    private static boolean corpusBibContains(Path corpusWikiDir, String key) {
        if (corpusWikiDir == null || key == null || key.isBlank()) return false;
        Path bib = corpusWikiDir.resolve("refs.bib");
        if (!Files.isRegularFile(bib) || Files.isSymbolicLink(bib)) return false;
        try {
            String content = Files.readString(bib, StandardCharsets.UTF_8);
            return content.contains("{" + key + ",") || content.contains("{" + key + " ");
        } catch (java.io.IOException ignored) {
            return false;
        }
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
