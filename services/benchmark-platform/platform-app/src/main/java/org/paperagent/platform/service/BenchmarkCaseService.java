package org.paperagent.platform.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Locale;
import java.util.List;
import java.util.UUID;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.PageResult;
import org.paperagent.platform.repository.BenchmarkCaseRepository;
import org.paperagent.platform.repository.BenchmarkSuiteRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

@Service
public class BenchmarkCaseService {
    private static final int DEFAULT_LIMIT = 50;
    private static final int MAX_LIMIT = 200;
    private final BenchmarkCaseRepository repository;
    private final BenchmarkSuiteRepository suiteRepository;
    private final BenchCaseDocsImporter docsImporter;

    public BenchmarkCaseService(BenchmarkCaseRepository repository, BenchmarkSuiteRepository suiteRepository,
                                BenchCaseDocsImporter docsImporter) {
        this.repository = repository;
        this.suiteRepository = suiteRepository;
        this.docsImporter = docsImporter;
    }

    public PageResult<BenchmarkCase> list(String status, Integer limit, String cursor) {
        int size = normalizeLimit(limit);
        List<BenchmarkCase> items = repository.list(status == null ? null : status.trim(), size + 1,
                cursor == null || cursor.isBlank() ? null : cursor.trim());
        String next = items.size() > size ? items.get(size - 1).benchmarkCaseId() : null;
        return new PageResult<>(items.size() > size ? items.subList(0, size) : items, next);
    }

    public BenchmarkCase get(String id) {
        BenchmarkCase value = repository.findById(id);
        if (value == null) throw new ApiException(404, "BENCHMARK_CASE_NOT_FOUND", "用例不存在");
        return value;
    }

    public List<BenchCaseDocsImporter.SourceView> listImportSources() {
        return docsImporter.listSources();
    }

    @Transactional
    public void delete(String id) {
        get(id);
        List<BenchmarkSuite> referencedBy = suiteRepository.listAll().stream()
                .filter(suite -> suite.caseIds().contains(id))
                .toList();
        if (!referencedBy.isEmpty()) {
            throw new ApiException(409, "CASE_IN_USE",
                    "用例已被评测集引用，无法删除: " + referencedBy.get(0).benchmarkSuiteId());
        }
        if (repository.deleteById(id) == 0) {
            throw new ApiException(404, "BENCHMARK_CASE_NOT_FOUND", "用例不存在");
        }
    }

    @Transactional
    public ImportResult importFromDocs(ImportRequest request, String actor) {
        if (request == null) throw new ApiException(422, "INVALID_BENCH_IMPORT", "请求体必填");
        String targetStatus = blank(request.targetStatus())
                ? "DRAFT" : request.targetStatus().trim().toUpperCase(Locale.ROOT);
        if (!List.of("DRAFT", "IN_REVIEW", "APPROVED").contains(targetStatus)) {
            throw new ApiException(422, "INVALID_BENCH_IMPORT", "targetStatus 必须是 DRAFT、IN_REVIEW 或 APPROVED");
        }
        List<BenchCaseDocsImporter.ConvertedCase> converted = docsImporter.readSource(request.source());
        int imported = 0;
        int skipped = 0;
        List<String> importedIds = new ArrayList<>();
        for (BenchCaseDocsImporter.ConvertedCase item : converted) {
            if (item.caseKey().length() > 32 || item.caseKey().contains("@")) {
                throw new ApiException(422, "INVALID_BENCH_IMPORT",
                        "caseKey 最长 32 字符且不能包含 @: " + item.caseKey());
            }
            String existingId = item.caseKey() + "@v1";
            if (repository.exists(existingId)) {
                skipped++;
                continue;
            }
            BenchmarkCase created = create(new CreateRequest(item.caseKey(), item.title(), item.kind(),
                    item.corpusRevisionId(), item.sourceIdsNode(), item.input(), item.expectation(), item.rubric()), actor);
            if ("IN_REVIEW".equals(targetStatus) || "APPROVED".equals(targetStatus)) {
                submit(created.benchmarkCaseId());
            }
            if ("APPROVED".equals(targetStatus)) {
                review(created.benchmarkCaseId(), "APPROVED", "从 docs/bench 文档题库导入并审核通过", actor);
            }
            imported++;
            importedIds.add(created.benchmarkCaseId());
        }
        return new ImportResult(request.source(), converted.size(), imported, skipped, targetStatus, importedIds);
    }

    @Transactional
    public BenchmarkCase create(CreateRequest request, String actor) {
        if (request == null) throw new ApiException(422, "INVALID_BENCHMARK_CASE", "请求体必填");
        String title = normalize(request.title());
        String kind = normalize(request.kind());
        String input = normalize(request.input());
        String rubric = normalize(request.rubric());
        String corpusRevisionId = normalize(request.corpusRevisionId());
        validateContent(title, kind, input, rubric, corpusRevisionId);
        validateJsonShape(request.sourceIds(), request.expectation());
        String caseKey = blank(request.caseKey()) ? nextCaseKey() : request.caseKey().trim();
        if (caseKey.length() > 32 || caseKey.contains("@")) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", "caseKey 最长 32 字符且不能包含 @");
        }
        int versionNo = 1;
        String id = caseKey + "@v" + versionNo;
        if (repository.exists(id)) throw new ApiException(409, "CASE_VERSION_EXISTS", "用例版本已存在");
        BenchmarkCase value = new BenchmarkCase(id, caseKey, "v" + versionNo, title, kind,
                "DRAFT", corpusRevisionId, request.sourceIds(), input,
                request.expectation(), rubric, actor, null, null, null, Instant.now(), Instant.now());
        try {
            repository.insert(value);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "CASE_VERSION_EXISTS", "用例版本已存在");
        }
        return get(id);
    }

    @Transactional
    public BenchmarkCase updateDraft(String id, UpdateRequest request) {
        BenchmarkCase current = get(id);
        if (request == null) throw new ApiException(422, "INVALID_BENCHMARK_CASE", "请求体必填");
        if ("APPROVED".equals(current.status())) {
            throw new ApiException(409, "CASE_VERSION_LOCKED", "已审核用例不可修改，请创建新版本");
        }
        if (!"DRAFT".equals(current.status()) && !"CHANGES_REQUESTED".equals(current.status())) {
            throw new ApiException(409, "CASE_IN_REVIEW", "审核中的用例不可修改");
        }
        String title = normalize(request.title());
        String kind = normalize(request.kind());
        String input = normalize(request.input());
        String rubric = normalize(request.rubric());
        String corpusRevisionId = normalize(request.corpusRevisionId());
        validateContent(title, kind, input, rubric, corpusRevisionId);
        validateJsonShape(request.sourceIds(), request.expectation());
        int updated = repository.updateDraft(id, title, kind, corpusRevisionId,
                json(request.sourceIds()), input, json(request.expectation()), rubric);
        if (updated == 0) throw new ApiException(409, "CASE_CONCURRENT_MODIFICATION", "用例状态已变化");
        return get(id);
    }

    @Transactional
    public BenchmarkCase submit(String id) {
        BenchmarkCase current = get(id);
        if (!"DRAFT".equals(current.status()) && !"CHANGES_REQUESTED".equals(current.status())) {
            throw new ApiException(409, "CASE_NOT_EDITABLE", "当前用例状态不允许提交审核");
        }
        int updated = repository.submit(id);
        if (updated == 0) {
            throw new ApiException(409, "CASE_NOT_EDITABLE", "当前用例状态不允许提交审核");
        }
        return get(id);
    }

    @Transactional
    public BenchmarkCase review(String id, String decision, String reason, String reviewer) {
        get(id);
        if (decision == null || (!"APPROVED".equals(decision) && !"CHANGES_REQUESTED".equals(decision))) {
            throw new ApiException(422, "INVALID_REVIEW_DECISION", "decision 必须是 APPROVED 或 CHANGES_REQUESTED");
        }
        String normalizedReason = normalize(reason);
        if ("CHANGES_REQUESTED".equals(decision) && blank(normalizedReason)) {
            throw new ApiException(422, "REVIEW_REASON_REQUIRED", "退回审核必须填写理由");
        }
        if (normalizedReason != null && normalizedReason.length() > 1000) {
            throw new ApiException(422, "INVALID_REVIEW_REASON", "reviewReason 最长 1000 字符");
        }
        int updated = repository.review(id, decision, reviewer, normalizedReason);
        if (updated == 0) throw new ApiException(409, "CASE_NOT_IN_REVIEW", "只有 IN_REVIEW 的用例可以审核");
        return get(id);
    }

    @Transactional
    public BenchmarkCase createVersion(String id, UpdateRequest request, String actor) {
        BenchmarkCase source = get(id);
        String title = request == null || blank(request.title()) ? source.title() : normalize(request.title());
        String kind = request == null || blank(request.kind()) ? source.kind() : normalize(request.kind());
        String corpusRev = request == null || blank(request.corpusRevisionId()) ? source.corpusRevisionId() : normalize(request.corpusRevisionId());
        JsonNode sourceIds = request == null || request.sourceIds() == null ? source.sourceIds() : request.sourceIds();
        String input = request == null || blank(request.input()) ? source.input() : normalize(request.input());
        JsonNode expectation = request == null || request.expectation() == null ? source.expectation() : request.expectation();
        String rubric = request == null || blank(request.rubric()) ? source.rubric() : normalize(request.rubric());
        UpdateRequest next = new UpdateRequest(title, kind, corpusRev, sourceIds, input, expectation, rubric);
        validateContent(next.title(), next.kind(), next.input(), next.rubric(), next.corpusRevisionId());
        validateJsonShape(next.sourceIds(), next.expectation());
        int versionNo = repository.nextVersion(source.caseKey());
        String version = "v" + versionNo;
        String newId = source.caseKey() + "@" + version;
        BenchmarkCase value = new BenchmarkCase(newId, source.caseKey(), version, next.title(), next.kind(),
                "DRAFT", next.corpusRevisionId(), next.sourceIds(), next.input(), next.expectation(),
                next.rubric(), actor, null, null, null, Instant.now(), Instant.now());
        if (repository.exists(newId)) throw new ApiException(409, "CASE_VERSION_EXISTS", "用例版本已存在");
        try {
            repository.insert(value);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "CASE_VERSION_EXISTS", "用例版本已存在");
        }
        return get(newId);
    }

    private String nextCaseKey() {
        for (int attempt = 0; attempt < 10; attempt++) {
            String key = "C-" + (1000 + Math.floorMod(UUID.randomUUID().hashCode(), 9000));
            if (!repository.exists(key + "@v1")) return key;
        }
        throw new ApiException(409, "CASE_KEY_EXHAUSTED", "无法生成新的用例键");
    }

    private static void validateJsonShape(JsonNode sourceIds, JsonNode expectation) {
        if (sourceIds != null && !sourceIds.isNull() && !sourceIds.isArray() && !sourceIds.isObject()) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", "sourceIds 必须是数组或对象");
        }
        if (expectation != null && !expectation.isNull() && !expectation.isObject() && !expectation.isArray()) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", "expectation 必须是对象或数组");
        }
    }

    private static String normalize(String value) {
        return value == null ? null : value.trim();
    }

    private static void validateContent(String title, String kind, String input, String rubric, String corpusRev) {
        if (blank(title) || blank(kind) || blank(input) || blank(rubric) || blank(corpusRev)) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", "title、kind、input、rubric 和 corpusRevisionId 必填");
        }
        if (!List.of("QA", "CITATION_CHECK", "TASK").contains(kind)) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", "kind 必须是 QA、CITATION_CHECK 或 TASK");
        }
        requireMax("title", title, 256);
        requireMax("corpusRevisionId", corpusRev, 128);
    }

    private static void requireMax(String field, String value, int max) {
        if (value != null && value.length() > max) {
            throw new ApiException(422, "INVALID_BENCHMARK_CASE", field + " 最长 " + max + " 字符");
        }
    }

    private String json(JsonNode node) {
        if (node == null || node.isNull()) return null;
        return node.toString();
    }

    private static int normalizeLimit(Integer limit) {
        if (limit == null) return DEFAULT_LIMIT;
        if (limit < 1 || limit > MAX_LIMIT) throw new ApiException(422, "INVALID_LIMIT", "limit 必须在 1 到 200 之间");
        return limit;
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    public record CreateRequest(String caseKey, String title, String kind, String corpusRevisionId,
                                JsonNode sourceIds, String input, JsonNode expectation, String rubric) {
    }

    public record ImportRequest(String source, String targetStatus) {
    }

    public record ImportResult(String source, int total, int imported, int skipped,
                               String status, List<String> caseIds) {
    }

    public record UpdateRequest(String title, String kind, String corpusRevisionId, JsonNode sourceIds,
                                String input, JsonNode expectation, String rubric) {
    }
}
