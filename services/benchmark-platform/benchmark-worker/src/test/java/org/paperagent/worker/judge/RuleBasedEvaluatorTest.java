package org.paperagent.worker.judge;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

class RuleBasedEvaluatorTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String RUN_ID = "RUN-8f3c2a91d4e5";
    private static final String CASE_ID = "C-1001@v1";
    private static final Set<String> ALLOWED_TYPES = Set.of(
            "ANSWER", "ARTIFACT", "LOG", "CITATION_CHECK", "RULE_TRACE", "ATTRIBUTION");

    @TempDir Path tempDir;

    private static final class FakeUploader implements EvidenceUploader {
        final Map<String, byte[]> objects = new ConcurrentHashMap<>();
        @Override
        public UploadedEvidence upload(String objectKey, byte[] content, String contentType) {
            if (!objectKey.startsWith("evidence/runs/" + RUN_ID + "/")) {
                throw new IllegalArgumentException("key prefix violation: " + objectKey);
            }
            objects.put(objectKey, content.clone());
            return new UploadedEvidence(sha256(content), content.length, contentType);
        }
    }

    private static final class InputBuilder {
        String runId = RUN_ID;
        String caseId = CASE_ID;
        String caseType = "QA";
        String prompt = "请核对表 2 的实验条件";
        JsonNode expectation = MAPPER.createObjectNode();
        String rubric = "";
        JsonNode sourceRefs = null;
        String corpusRev = "706a2d470bbd97b020012b603d1b82994de0d2ca";
        String sandboxStatus = "SUCCEEDED";
        Integer exitCode = 0;
        boolean oomKilled = false;
        boolean timedOut = false;
        String answerText = "这是一段测试回答，包含所需关键词与数值。";
        String stderr = "";
        String stdoutRaw = "";
        long durationMs = 18340;
        List<RuleEvaluationInput.ArtifactInput> artifacts = List.of();
        int modelChannelFailureCount = 0;
        Path corpusWikiDir = null;
        Map<String, Object> modelAttribution = Map.of(
                "displayName", "本地测试桩", "modelId", "frozen-model",
                "revisionStatus", "UNPINNED", "modelFingerprint", "a1b2c3d4e5f6a1b2");

        InputBuilder expectation(String json) {
            if (json == null) { this.expectation = null; return this; }
            try { this.expectation = MAPPER.readTree(json); }
            catch (RuntimeException ex) { throw new IllegalArgumentException(ex); }
            return this;
        }
        InputBuilder caseType(String v) { this.caseType = v; return this; }
        InputBuilder rubric(String v) { this.rubric = v; return this; }
        InputBuilder answer(String v) { this.answerText = v; return this; }
        InputBuilder status(String v) { this.sandboxStatus = v; return this; }
        InputBuilder exitCode(Integer v) { this.exitCode = v; return this; }
        InputBuilder oom(boolean v) { this.oomKilled = v; return this; }
        InputBuilder timedOut(boolean v) { this.timedOut = v; return this; }
        InputBuilder stderr(String v) { this.stderr = v; return this; }
        InputBuilder stdout(String v) { this.stdoutRaw = v; return this; }
        InputBuilder modelFailures(int v) { this.modelChannelFailureCount = v; return this; }
        InputBuilder corpus(Path v) { this.corpusWikiDir = v; return this; }
        InputBuilder artifacts(List<RuleEvaluationInput.ArtifactInput> v) { this.artifacts = v; return this; }
        RuleEvaluationInput build() {
            return new RuleEvaluationInput(runId, caseId, caseType, prompt, expectation, rubric, sourceRefs,
                    corpusRev, sandboxStatus, exitCode, oomKilled, timedOut, answerText, stderr, stdoutRaw,
                    durationMs, artifacts, modelChannelFailureCount, corpusWikiDir, modelAttribution);
        }
    }

    private static String sha256(byte[] bytes) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
        catch (Exception ex) { throw new IllegalStateException(ex); }
    }

    private static void assertEvidenceIntegrity(RuleEvaluationResult result, FakeUploader uploader) {
        assertThat(result.reason()).isNotBlank();
        assertThat(result.reason().length()).isLessThanOrEqualTo(1000);
        assertThat(result.evidence()).isNotEmpty();
        Set<String> ids = new HashSet<>();
        for (Map<String, Object> item : result.evidence()) {
            String id = String.valueOf(item.get("evidenceId"));
            assertThat(id).matches("ev-[0-9a-f]{12}");
            assertThat(ids.add(id)).as("evidenceId unique: " + id).isTrue();
            assertThat(ALLOWED_TYPES).contains(String.valueOf(item.get("type")));
            assertThat(String.valueOf(item.get("summary")).length()).isLessThanOrEqualTo(1000);
            if (item.containsKey("objectKey")) {
                String key = String.valueOf(item.get("objectKey"));
                assertThat(key).startsWith("evidence/runs/" + RUN_ID + "/");
                byte[] uploaded = uploader.objects.get(key);
                assertThat(uploaded).as("uploaded object exists: " + key).isNotNull();
                assertThat(item.get("sha256")).isEqualTo(sha256(uploaded));
                assertThat(((Number) item.get("sizeBytes")).longValue()).isEqualTo(uploaded.length);
            }
        }
    }

    @Test
    void passedQaWithRequiredKeywordsUploadsStructuredEvidence() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult result = RuleBasedEvaluator.evaluate(
                new InputBuilder()
                        .expectation("{\"requiredKeywords\":[\"扰动预算\",\"ResNet-50\"],\"requiredNumbers\":[16.0]}")
                        .answer("表 2 使用扰动预算 16/255 与 ResNet-50 模型。")
                        .stdout("dsh completed")
                        .build(),
                uploader);
        assertThat(result.verdict()).isEqualTo("PASSED");
        assertThat(result.score()).isEqualTo(1.0);
        assertThat(result.durationMs()).isEqualTo(18340);
        assertThat(result.evidence().stream().map(e -> e.get("type")))
                .contains("ANSWER", "LOG", "RULE_TRACE", "ATTRIBUTION");
        assertThat(result.reason()).contains("硬规则全部通过");
        assertEvidenceIntegrity(result, uploader);
        assertThat(uploader.objects).hasSizeGreaterThanOrEqualTo(4);
    }

    @Test
    void failedWhenMissingKeywordForbiddenKeywordForbiddenPatternOrNumber() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult missing = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredKeywords\":[\"扰动预算\"]}").answer("没有关键词").build(), uploader);
        assertThat(missing.verdict()).isEqualTo("FAILED");
        assertThat(missing.score()).isEqualTo(0.0);
        assertThat(missing.reason()).contains("REQUIRED_KEYWORD", "扰动预算");

        RuleEvaluationResult forbidden = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"forbiddenKeywords\":[\"幻觉\"]}").answer("这是幻觉内容").build(), uploader);
        assertThat(forbidden.verdict()).isEqualTo("FAILED");
        assertThat(forbidden.reason()).contains("FORBIDDEN_KEYWORD", "幻觉");

        RuleEvaluationResult forbiddenRegex = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"forbiddenPatterns\":[\"Table\\\\s+999\"]}").answer("参见 Table 999").build(), uploader);
        assertThat(forbiddenRegex.verdict()).isEqualTo("FAILED");
        assertThat(forbiddenRegex.reason()).contains("FORBIDDEN_PATTERN");

        RuleEvaluationResult missingNumber = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredNumbers\":[16.50,\"ResNet-50\"]}").answer("只提到了 16.5").build(), uploader);
        assertThat(missingNumber.verdict()).isEqualTo("FAILED");
        assertThat(missingNumber.reason()).contains("REQUIRED_NUMBER", "ResNet-50");
        assertEvidenceIntegrity(missing, uploader);
    }

    @Test
    void patternsAndCitationsAndRefusalMarkerWork() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult regex = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"patterns\":[\"表\\\\s*2\",\"ε\\\\s*=\\\\s*8/255\"]}")
                        .answer("表 2 中 ε = 8/255。").build(), uploader);
        assertThat(regex.verdict()).isEqualTo("PASSED");

        RuleEvaluationResult citation = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredCitations\":[\"表2\",\"MI-FGSM\"]}")
                        .answer("参见表2与 MI-FGSM。").build(), uploader);
        assertThat(citation.verdict()).isEqualTo("PASSED");
        assertThat(citation.evidence().stream().map(e -> e.get("type"))).contains("CITATION_CHECK");

        RuleEvaluationResult refusalOk = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"refusalExpected\":true}").answer("提供的资料中证据不足，无法确定。").build(), uploader);
        assertThat(refusalOk.verdict()).isEqualTo("PASSED");

        RuleEvaluationResult refusalBad = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"refusalExpected\":true}").answer("答案是 42，确定无误。").build(), uploader);
        assertThat(refusalBad.verdict()).isEqualTo("FAILED");
        assertThat(refusalBad.reason()).contains("REFUSAL_EXPECTED");
        assertEvidenceIntegrity(refusalOk, uploader);
    }

    @Test
    void corpusPathsValidateExistenceMentionAndRejectTraversal() throws Exception {
        FakeUploader uploader = new FakeUploader();
        Path wiki = tempDir.resolve("wiki");
        Files.createDirectories(wiki.resolve("papers"));
        Files.writeString(wiki.resolve("papers/a.md"), "# Paper A 表 2 扰动预算 16/255", StandardCharsets.UTF_8);

        RuleEvaluationResult ok = RuleBasedEvaluator.evaluate(
                new InputBuilder().corpus(wiki)
                        .expectation("{\"requiredCorpusPaths\":[\"papers/a.md\"]}")
                        .answer("根据 papers/a.md 表 2，扰动预算为 16/255。").build(), uploader);
        assertThat(ok.verdict()).isEqualTo("PASSED");
        assertThat(ok.evidence().stream().map(e -> e.get("type"))).contains("CITATION_CHECK");

        RuleEvaluationResult missingFile = RuleBasedEvaluator.evaluate(
                new InputBuilder().corpus(wiki)
                        .expectation("{\"requiredCorpusPaths\":[\"papers/missing.md\"]}")
                        .answer("提到 papers/missing.md 的内容").build(), uploader);
        assertThat(missingFile.verdict()).isEqualTo("FAILED");
        assertThat(missingFile.reason()).contains("不存在引用文件");

        RuleEvaluationResult notMentioned = RuleBasedEvaluator.evaluate(
                new InputBuilder().corpus(wiki)
                        .expectation("{\"requiredCorpusPaths\":[\"papers/a.md\"]}")
                        .answer("完全没有提到任何论文文件。").build(), uploader);
        assertThat(notMentioned.verdict()).isEqualTo("FAILED");
        assertThat(notMentioned.reason()).contains("未在回答中正确引用定位");

        RuleEvaluationResult traversal = RuleBasedEvaluator.evaluate(
                new InputBuilder().corpus(wiki)
                        .expectation("{\"requiredCorpusPaths\":[\"../../etc/passwd\"]}")
                        .answer("../../etc/passwd").build(), uploader);
        assertThat(traversal.verdict()).isEqualTo("FAILED");
        assertThat(traversal.reason()).contains("路径不合法");
        assertEvidenceIntegrity(ok, uploader);
    }

    @Test
    void pendingReviewForExplicitFlagSubjectiveRubricAndEmptyCriteria() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult explicit = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiresHumanReview\":true,\"requiredKeywords\":[\"A\"]}")
                        .answer("包含 A 的回答").build(), uploader);
        assertThat(explicit.verdict()).isEqualTo("PENDING_REVIEW");
        assertThat(explicit.score()).isEqualTo(1.0);
        assertThat(explicit.reason()).contains("人工复核");

        RuleEvaluationResult subjective = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{}").rubric("主观评估论证质量与贡献清晰度")
                        .answer("一段通顺的论证").build(), uploader);
        assertThat(subjective.verdict()).isEqualTo("PENDING_REVIEW");
        assertThat(subjective.score()).isNull();

        RuleEvaluationResult noCriteria = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation(null).rubric("").answer("一段回答").build(), uploader);
        assertThat(noCriteria.verdict()).isEqualTo("PENDING_REVIEW");
        assertThat(noCriteria.score()).isNull();
        assertThat(noCriteria.reason()).contains("缺少可自动判定的结构化判据");
        assertEvidenceIntegrity(noCriteria, uploader);
    }

    @Test
    void infraErrorsTakePrecedenceOverHardRulesAndNeverThrow() {
        FakeUploader uploader = new FakeUploader();
        String keywordExp = "{\"requiredKeywords\":[\"关键词\"]}";

        for (String status : List.of("TIMED_OUT", "OOM", "START_FAILED", "CANCELLED", "NON_ZERO_EXIT")) {
            RuleEvaluationResult r = RuleBasedEvaluator.evaluate(
                    new InputBuilder().status(status).exitCode("NON_ZERO_EXIT".equals(status) ? 137 : 0)
                            .oom("OOM".equals(status)).expectation(keywordExp)
                            .answer("关键词全都在这里").build(), uploader);
            assertThat(r.verdict()).as("status=" + status).isEqualTo("INFRA_ERROR");
            assertThat(r.score()).isNull();
            assertThat(r.evidence()).isNotEmpty();
            assertEvidenceIntegrity(r, uploader);
        }

        RuleEvaluationResult oomFlag = RuleBasedEvaluator.evaluate(
                new InputBuilder().oom(true).expectation(keywordExp).answer("关键词").build(), uploader);
        assertThat(oomFlag.verdict()).isEqualTo("INFRA_ERROR");
        assertThat(oomFlag.score()).isNull();

        RuleEvaluationResult upstreamEmpty = RuleBasedEvaluator.evaluate(
                new InputBuilder().modelFailures(1).answer("").expectation(keywordExp).build(), uploader);
        assertThat(upstreamEmpty.verdict()).isEqualTo("INFRA_ERROR");
        assertThat(upstreamEmpty.score()).isNull();

        RuleEvaluationResult upstreamStderr = RuleBasedEvaluator.evaluate(
                new InputBuilder().stderr("relay failed with MODEL_UPSTREAM_TIMEOUT").answer("").build(), uploader);
        assertThat(upstreamStderr.verdict()).isEqualTo("INFRA_ERROR");
        assertThat(upstreamStderr.score()).isNull();

        RuleEvaluationResult retriedSuccess = RuleBasedEvaluator.evaluate(
                new InputBuilder().modelFailures(1).answer("关键词").expectation(keywordExp).build(), uploader);
        assertThat(retriedSuccess.verdict()).isEqualTo("PASSED");
        assertThat(retriedSuccess.reason()).contains("上游抖动/重试");

        RuleEvaluationResult badRegex = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"patterns\":[\"[\"]}").build(), uploader);
        assertThat(badRegex.verdict()).isEqualTo("INFRA_ERROR");
        assertThat(badRegex.score()).isNull();
        assertThat(badRegex.reason()).startsWith("RULE_EVALUATOR_ERROR");
        assertEvidenceIntegrity(badRegex, uploader);
    }

    @Test
    void uploaderFailureDegradesToInfraWithoutFakeObjectKey() {
        EvidenceUploader broken = (key, content, contentType) -> {
            throw new IllegalStateException("S3 unavailable");
        };
        RuleEvaluationResult result = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredKeywords\":[\"关键词\"]}").answer("关键词").build(), broken);
        assertThat(result.verdict()).isEqualTo("INFRA_ERROR");
        assertThat(result.score()).isNull();
        assertThat(result.reason()).startsWith("RULE_EVALUATOR_ERROR");
        assertThat(result.evidence()).isNotEmpty();
        assertThat(result.evidence()).allSatisfy(item -> assertThat(item).doesNotContainKey("objectKey"));
    }

    @Test
    void taskArtifactsValidatePresenceSizeJsonFieldsAndMarkdownSections() {
        FakeUploader uploader = new FakeUploader();
        byte[] goodJson = "{\"title\":\"表2\",\"score\":8}".getBytes(StandardCharsets.UTF_8);
        byte[] goodMd = "# 实验条件\n## 结果汇总\n表 2 扰动预算 16/255".getBytes(StandardCharsets.UTF_8);
        List<RuleEvaluationInput.ArtifactInput> good = List.of(
                new RuleEvaluationInput.ArtifactInput("artifacts/summary.json", goodJson),
                new RuleEvaluationInput.ArtifactInput("artifacts/draft.md", goodMd));

        RuleEvaluationResult pass = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK").artifacts(good)
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/summary.json\","
                                + "\"minBytes\":8,\"format\":\"json\",\"requiredFields\":[\"title\",\"score\"]}}")
                        .build(), uploader);
        assertThat(pass.verdict()).isEqualTo("PASSED");
        assertThat(pass.evidence().stream().map(e -> e.get("type"))).contains("ARTIFACT");
        assertEvidenceIntegrity(pass, uploader);

        RuleEvaluationResult mdPass = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK").artifacts(good)
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/draft.md\","
                                + "\"format\":\"markdown\",\"requiredSections\":[\"## 结果汇总\"]}}")
                        .build(), uploader);
        assertThat(mdPass.verdict()).isEqualTo("PASSED");

        RuleEvaluationResult pending = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK").artifacts(good)
                        .expectation("{\"requiresHumanReview\":true,\"expectedArtifact\":{\"path\":\"artifacts/draft.md\"}}")
                        .build(), uploader);
        assertThat(pending.verdict()).isEqualTo("PENDING_REVIEW");

        RuleEvaluationResult missing = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK").artifacts(List.of())
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/missing.md\"}}").build(), uploader);
        assertThat(missing.verdict()).isEqualTo("FAILED");
        assertThat(missing.reason()).contains("ARTIFACT_PRESENT");

        RuleEvaluationResult empty = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK")
                        .artifacts(List.of(new RuleEvaluationInput.ArtifactInput("artifacts/empty.md", new byte[0])))
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/empty.md\",\"minBytes\":10}}").build(), uploader);
        assertThat(empty.verdict()).isEqualTo("FAILED");
        assertThat(empty.reason()).contains("ARTIFACT_MIN_BYTES");

        RuleEvaluationResult badJson = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK")
                        .artifacts(List.of(new RuleEvaluationInput.ArtifactInput("artifacts/bad.json", "{oops".getBytes(StandardCharsets.UTF_8))))
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/bad.json\",\"format\":\"json\"}}").build(), uploader);
        assertThat(badJson.verdict()).isEqualTo("FAILED");
        assertThat(badJson.reason()).contains("ARTIFACT_FORMAT_JSON");

        RuleEvaluationResult missingField = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK")
                        .artifacts(List.of(new RuleEvaluationInput.ArtifactInput("artifacts/summary.json", goodJson)))
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/summary.json\","
                                + "\"format\":\"json\",\"requiredFields\":[\"missingField\"]}}").build(), uploader);
        assertThat(missingField.verdict()).isEqualTo("FAILED");
        assertThat(missingField.reason()).contains("ARTIFACT_REQUIRED_FIELD");

        RuleEvaluationResult missingSection = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK").artifacts(good)
                        .expectation("{\"expectedArtifact\":{\"path\":\"artifacts/draft.md\","
                                + "\"requiredSections\":[\"## 不存在的章节\"]}}").build(), uploader);
        assertThat(missingSection.verdict()).isEqualTo("FAILED");
        assertThat(missingSection.reason()).contains("ARTIFACT_REQUIRED_SECTION");

        RuleEvaluationResult taskFailedFlag = RuleBasedEvaluator.evaluate(
                new InputBuilder().caseType("TASK")
                        .expectation("{\"taskSuccessRequired\":true,\"expectedArtifact\":{\"path\":\"artifacts/draft.md\"}}")
                        .answer("任务未完成，无法生成产物").artifacts(good).build(), uploader);
        assertThat(taskFailedFlag.verdict()).isEqualTo("FAILED");
        assertThat(taskFailedFlag.reason()).contains("TASK_SUCCESS_STATUS");
    }

    @Test
    void arrayExpectationAndCompatibilityAliasesAreSupported() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult array = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("[\"别名一\",\"别名二\"]").answer("包含别名一和别名二").build(), uploader);
        assertThat(array.verdict()).isEqualTo("PASSED");

        RuleEvaluationResult aliases = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"keywords\":[\"别名一\"],\"reviewRequired\":true}")
                        .answer("包含别名一").build(), uploader);
        assertThat(aliases.verdict()).isEqualTo("PENDING_REVIEW");

        RuleEvaluationResult emptyAnswerOnSuccess = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredKeywords\":[\"任何\"]}").answer("").build(), uploader);
        assertThat(emptyAnswerOnSuccess.verdict()).isEqualTo("FAILED");
        assertThat(emptyAnswerOnSuccess.reason()).contains("NON_EMPTY_ANSWER");
        assertEvidenceIntegrity(emptyAnswerOnSuccess, uploader);
    }

    @Test
    void evidenceIsAlwaysPresentAndValidForEveryNonNotRunVerdict() {
        FakeUploader uploader = new FakeUploader();
        List<String> verdicts = new ArrayList<>();
        for (RuleEvaluationResult r : List.of(
                RuleBasedEvaluator.evaluate(new InputBuilder().expectation("{\"requiredKeywords\":[\"关键词\"]}").answer("关键词").build(), uploader),
                RuleBasedEvaluator.evaluate(new InputBuilder().status("TIMED_OUT").answer(null).build(), uploader),
                RuleBasedEvaluator.evaluate(new InputBuilder().expectation("{}").rubric("主观").answer("回答").build(), uploader),
                RuleBasedEvaluator.evaluate(new InputBuilder().expectation("{\"requiredKeywords\":[\"缺\"]}").answer("有").build(), uploader))) {
            assertThat(r.verdict()).isIn("PASSED", "FAILED", "PENDING_REVIEW", "INFRA_ERROR");
            assertThat(r.reason()).isNotBlank();
            assertThat(r.evidence()).isNotEmpty();
            assertEvidenceIntegrity(r, uploader);
            verdicts.add(r.verdict());
        }
        assertThat(verdicts).containsExactly("PASSED", "INFRA_ERROR", "PENDING_REVIEW", "FAILED");
    }

    @Test
    void emptyArraysAndFalseFlagsDoNotCountAsMachineRules() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult emptyArr = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"requiredKeywords\":[],\"refusalExpected\":false}")
                        .answer("一段完整回答").build(), uploader);
        assertThat(emptyArr.verdict()).isEqualTo("PENDING_REVIEW");
        assertThat(emptyArr.score()).isNull();
    }

    @Test
    void benchGateCompatibilitySupportsDeterministicChecksAndRoutesLlmJudgeToReview() {
        FakeUploader uploader = new FakeUploader();
        String passExp = "{\"gate\":{\"forbidden_names\":[\"FutureAttack\"],\"number_fidelity\":[16],"
                + "\"cost_arithmetic\":{\"items\":[2,3],\"expectedTotal\":5}}}";
        RuleEvaluationResult pass = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation(passExp)
                        .answer("使用预算 16/255，总成本折合 5 个标准实验。").build(), uploader);
        assertThat(pass.verdict()).isEqualTo("PASSED");

        RuleEvaluationResult forbiddenHit = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation(passExp)
                        .answer("我们提出 FutureAttack，预算 16/255，总成本 5。").build(), uploader);
        assertThat(forbiddenHit.verdict()).isEqualTo("FAILED");
        assertThat(forbiddenHit.reason()).contains("GATE_FORBIDDEN_NAME");

        RuleEvaluationResult llmJudgeRouted = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"gate\":{\"forbidden_names\":[\"FutureAttack\"],\"llm_judge\":true}}")
                        .answer("不包含禁名的回答").build(), uploader);
        assertThat(llmJudgeRouted.verdict()).isEqualTo("PENDING_REVIEW");
        assertThat(llmJudgeRouted.score()).isEqualTo(1.0);
    }

    @Test
    void regexLengthGuardAndBoundedMatcherProtectAgainstReDoS() {
        FakeUploader uploader = new FakeUploader();
        RuleEvaluationResult tooLong = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"patterns\":[\"" + "a".repeat(260) + "\"]}")
                        .answer("a".repeat(300)).build(), uploader);
        assertThat(tooLong.verdict()).isEqualTo("FAILED");
        assertThat(tooLong.reason()).contains("REGEX_INVALID");

        // Nested quantifier must terminate promptly (either fast-fail by JDK or REGEX_TIMEOUT).
        long startMs = System.currentTimeMillis();
        RuleEvaluationResult bounded = RuleBasedEvaluator.evaluate(
                new InputBuilder().expectation("{\"patterns\":[\"(a+)+b$\"]}")
                        .answer("a".repeat(35) + "bc").build(), uploader);
        assertThat(System.currentTimeMillis() - startMs).isLessThan(1500L);
        assertThat(bounded.verdict()).isEqualTo("FAILED");
    }
}
