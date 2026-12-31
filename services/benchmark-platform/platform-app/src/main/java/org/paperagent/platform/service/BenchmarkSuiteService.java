package org.paperagent.platform.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.UUID;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.domain.PageResult;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.repository.BenchmarkCaseRepository;
import org.paperagent.platform.repository.BenchmarkSuiteRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class BenchmarkSuiteService {
    private static final List<String> PURPOSES = List.of("REGRESSION", "TRAIN", "VAL", "TEST", "RSI_TRAIN", "RSI_VAL", "RSI_TEST");
    private final BenchmarkSuiteRepository repository;
    private final BenchmarkCaseRepository caseRepository;
    private final AgentRepository agentRepository;

    public BenchmarkSuiteService(BenchmarkSuiteRepository repository, BenchmarkCaseRepository caseRepository,
                                 AgentRepository agentRepository) {
        this.repository = repository;
        this.caseRepository = caseRepository;
        this.agentRepository = agentRepository;
    }

    public PageResult<BenchmarkSuite> list(String agentKey, String purpose, String name, Integer limit, String cursor) {
        int size = normalizeLimit(limit);
        String normalizedCursor = cursor == null || cursor.isBlank() ? null : cursor.trim();
        List<BenchmarkSuite> items = repository.list(agentKey == null ? null : agentKey.trim(),
                purpose == null ? null : purpose.trim(), name == null ? null : name.trim(), size + 1, normalizedCursor);
        String next = items.size() > size ? items.get(size - 1).benchmarkSuiteId() : null;
        return new PageResult<>(items.size() > size ? items.subList(0, size) : items, next);
    }

    public BenchmarkSuite get(String id) {
        BenchmarkSuite suite = repository.findById(id);
        if (suite == null) throw new ApiException(404, "BENCHMARK_SUITE_NOT_FOUND", "评测集不存在");
        List<BenchmarkCase> cases = caseRepository.findAllByIds(suite.caseIds());
        return new BenchmarkSuite(suite.benchmarkSuiteId(), suite.suiteKey(), suite.versionNo(), suite.name(),
                suite.description(), suite.purpose(), suite.corpusRevisionId(), suite.status(), suite.caseIds(),
                cases, suite.compatibleAgents(), suite.publishedBy(), suite.publishedAt(), suite.createdAt(), suite.updatedAt());
    }

    @Transactional
    public void delete(String id) {
        get(id);
        String blocker = repository.findBlockingReference(id);
        if (blocker != null) {
            throw new ApiException(409, "SUITE_IN_USE", "评测集无法删除：" + blocker);
        }
        if (repository.deleteById(id) == 0) {
            throw new ApiException(404, "BENCHMARK_SUITE_NOT_FOUND", "评测集不存在");
        }
    }

    @Transactional
    public BenchmarkSuite createDraft(CreateRequest request, String actor) {
        if (request == null || blank(request.name())) {
            throw new ApiException(422, "INVALID_BENCHMARK_SUITE", "name 必填");
        }
        validateSuiteMetadata(request.name(), request.description());
        String suiteKey = "SV-" + java.time.LocalDate.now(java.time.Clock.systemUTC());
        if (repository.findByKey(suiteKey) != null) {
            suiteKey = suiteKey + "-" + UUID.randomUUID().toString().substring(0, 6);
        }
        String id = suiteKey + "-v0";
        Instant now = Instant.now();
        BenchmarkSuite value = new BenchmarkSuite(id, suiteKey, 0, request.name().trim(),
                request.description(), "REGRESSION", "", "DRAFT", List.of(), List.of(), List.of(),
                actor, now, now, now);
        try {
            repository.insert(value);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "BENCHMARK_SUITE_ALREADY_EXISTS", "评测集草稿 ID 已存在");
        }
        return get(id);
    }

    @Transactional
    public BenchmarkSuite updateDraft(String id, UpdateRequest request) {
        BenchmarkSuite current = get(id);
        if (current.versionNo() != 0) throw new ApiException(409, "SUITE_VERSION_LOCKED", "已发布评测集不可修改，请发布新版本");
        if (request == null || blank(request.name())) throw new ApiException(422, "INVALID_BENCHMARK_SUITE", "name 必填");
        validateSuiteMetadata(request.name(), request.description());
        List<String> cases = normalizeMemberIds(request.caseIds());
        List<String> agents = request.compatibleAgents() == null ? List.of() : request.compatibleAgents();
        if (agents.stream().anyMatch(BenchmarkSuiteService::blank)) {
            throw new ApiException(422, "INVALID_SUITE_AGENT", "compatibleAgents 不能包含空值");
        }
        agents = agents.stream().map(String::trim).toList();
        int updated = repository.updateDraft(id, request.name().trim(), request.description(), cases, agents);
        if (updated == 0) throw new ApiException(409, "SUITE_CONCURRENT_MODIFICATION", "评测集状态已变化");
        return get(id);
    }

    @Transactional
    public BenchmarkSuite publishVersion(String baseId, PublishRequest request, String actor) {
        BenchmarkSuite base = get(baseId);
        if (request == null || request.caseIds() == null || request.caseIds().isEmpty()) {
            throw new ApiException(422, "EMPTY_SUITE", "评测集至少包含一个已审核用例");
        }
        String purpose = request.purpose() == null ? null : request.purpose().trim();
        String corpusRevisionId = request.corpusRevisionId() == null ? null : request.corpusRevisionId().trim();
        if (blank(purpose) || !PURPOSES.contains(purpose)) {
            throw new ApiException(422, "INVALID_SUITE_PURPOSE", "purpose 必须为 REGRESSION、TRAIN、VAL、TEST 或 RSI_*");
        }
        if (blank(corpusRevisionId)) {
            throw new ApiException(422, "INVALID_SUITE_CORPUS", "corpusRevisionId 必填");
        }
        if (corpusRevisionId.length() > 128) {
            throw new ApiException(422, "INVALID_SUITE_CORPUS", "corpusRevisionId 最长 128 字符");
        }
        List<String> normalized = normalizeMemberIds(request.caseIds());
        if (new LinkedHashSet<>(normalized).size() != normalized.size()) {
            throw new ApiException(422, "DUPLICATE_SUITE_CASE", "评测集成员不能重复");
        }
        List<BenchmarkCase> cases = caseRepository.findAllByIds(normalized);
        if (cases.size() != normalized.size()) {
            throw new ApiException(422, "SUITE_CASE_NOT_FOUND", "评测集包含不存在的用例");
        }
        for (BenchmarkCase c : cases) {
            if (!"APPROVED".equals(c.status())) {
                throw new ApiException(422, "SUITE_CASE_NOT_APPROVED", "评测集成员必须全部为 APPROVED: " + c.benchmarkCaseId());
            }
            if (!corpusRevisionId.equals(c.corpusRevisionId())) {
                throw new ApiException(422, "SUITE_CASE_CORPUS_MISMATCH", "用例语料修订与评测集不一致: " + c.benchmarkCaseId());
            }
        }
        int next = repository.nextVersion(base.suiteKey());
        String id = base.suiteKey() + "-v" + next;
        List<String> agents = normalizeCompatibleAgents(request.compatibleAgents());
        String versionName = blank(request.name()) ? base.name() : request.name().trim();
        String versionDescription = request.description() == null ? base.description() : request.description();
        validateSuiteMetadata(versionName, versionDescription);
        BenchmarkSuite suite = new BenchmarkSuite(id, base.suiteKey(), next, versionName, versionDescription,
                purpose, corpusRevisionId, "PUBLISHED", normalized, List.of(),
                agents, actor, Instant.now(), Instant.now(), Instant.now());
        try {
            repository.insert(suite);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "SUITE_CONCURRENT_MODIFICATION", "评测集版本已变化，请重试");
        }
        return get(id);
    }

    private static List<String> normalizeMemberIds(List<String> requested) {
        if (requested == null) return List.of();
        List<String> normalized = new ArrayList<>();
        for (String value : requested) {
            if (blank(value)) throw new ApiException(422, "SUITE_CASE_NOT_FOUND", "评测集成员不能为空");
            String id = value.trim();
            if (id.length() > 64) throw new ApiException(422, "SUITE_CASE_NOT_FOUND", "评测集成员 ID 最长 64 字符");
            normalized.add(id);
        }
        return normalized;
    }

    private static void validateSuiteMetadata(String name, String description) {
        if (name.trim().length() > 256) {
            throw new ApiException(422, "INVALID_BENCHMARK_SUITE", "name 最长 256 字符");
        }
        if (description != null && description.length() > 512) {
            throw new ApiException(422, "INVALID_BENCHMARK_SUITE", "description 最长 512 字符");
        }
    }

    private List<String> normalizeCompatibleAgents(List<String> requested) {
        List<String> values = requested == null ? List.of("paper-agent") : requested;
        List<String> normalized = new ArrayList<>();
        for (String value : values) {
            if (blank(value)) throw new ApiException(422, "INVALID_SUITE_AGENT", "compatibleAgents 不能包含空值");
            String agentKey = value.trim();
            if (agentKey.length() > 64) {
                throw new ApiException(422, "INVALID_SUITE_AGENT", "compatibleAgents 成员最长 64 字符");
            }
            if (normalized.contains(agentKey)) {
                throw new ApiException(422, "DUPLICATE_SUITE_AGENT", "compatibleAgents 不能重复: " + agentKey);
            }
            if (agentRepository.findAgent(agentKey) == null) {
                throw new ApiException(422, "SUITE_AGENT_NOT_FOUND", "兼容 Agent 不存在: " + agentKey);
            }
            normalized.add(agentKey);
        }
        return normalized;
    }

    private static int normalizeLimit(Integer limit) {
        if (limit == null) return 50;
        if (limit < 1 || limit > 200) throw new ApiException(422, "INVALID_LIMIT", "limit 必须在 1 到 200 之间");
        return limit;
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    public record CreateRequest(String name, String description) {
    }

    public record UpdateRequest(String name, String description, List<String> caseIds, List<String> compatibleAgents) {
    }

    public record PublishRequest(String purpose, String corpusRevisionId, List<String> caseIds,
                                 List<String> compatibleAgents, String name, String description) {
    }
}
