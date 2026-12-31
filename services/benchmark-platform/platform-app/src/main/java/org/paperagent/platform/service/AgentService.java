package org.paperagent.platform.service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.AgentSummary;
import org.paperagent.platform.domain.PublicAgent;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AgentService {
    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private final AgentRepository repository;
    private final ReleaseSignatureVerifier verifier;
    private final ObjectMapper mapper;

    public AgentService(AgentRepository repository, ReleaseSignatureVerifier verifier, ObjectMapper mapper) {
        this.repository = repository;
        this.verifier = verifier;
        this.mapper = mapper;
    }

    public List<AgentSummary> listAdminAgents() {
        List<AgentSummary> result = new ArrayList<>();
        for (AgentRepository.AgentRecord agent : repository.listAgents()) {
            result.add(toSummary(agent));
        }
        return result;
    }

    public AgentSummary getAdminAgent(String agentKey) {
        AgentRepository.AgentRecord agent = repository.findAgent(agentKey);
        if (agent == null) throw new ApiException(404, "AGENT_NOT_FOUND", "Agent 不存在");
        return toSummary(agent);
    }

    public List<PublicAgent> listPublicAgents() {
        List<PublicAgent> result = new ArrayList<>();
        for (AgentRepository.AgentRecord agent : repository.listAgents()) {
            if (!agent.enabled() || agent.activeReleaseId() == null) continue;
            AgentRelease release = repository.findRelease(agent.activeReleaseId());
            if (release == null || !agent.agentKey().equals(release.agentKey())) continue;
            JsonNode manifest = parse(release.manifestJson());
            result.add(new PublicAgent(agent.agentKey(), agent.name(), agent.description(), release.releaseId(),
                    release.version(), release.contractVersion(), stringList(manifest.path("capabilities"))));
        }
        return result;
    }

    public List<AgentSummary.ReleaseView> listReleases(String agentKey) {
        requireAgent(agentKey);
        return repository.listReleases(agentKey).stream().map(this::toReleaseView).toList();
    }

    public AgentSummary.ReleaseView registerRelease(String agentKey, ReleaseRequest request) {
        return registerRelease(agentKey, request, "admin");
    }

    @Transactional
    public AgentSummary.ReleaseView registerRelease(String agentKey, ReleaseRequest request, String actor) {
        requireAgent(agentKey);
        if (request == null || request.manifest() == null || request.signature() == null) {
            throw new ApiException(422, "INVALID_RELEASE_MANIFEST", "manifest 和 signature 必填");
        }
        JsonNode manifest = request.manifest();
        verifier.verify(manifest, request.signature());
        String releaseId = required(manifest, "releaseId");
        String manifestAgentKey = required(manifest, "agentKey");
        if (!agentKey.equals(manifestAgentKey)) {
            throw new ApiException(422, "RELEASE_AGENT_MISMATCH", "发布清单的 agentKey 与路径不一致");
        }
        if (repository.findRelease(releaseId) != null) {
            throw new ApiException(409, "RELEASE_ALREADY_EXISTS", "发布 ID 已存在");
        }
        String bundleDigest = requiredHex64(manifest, "bundleDigest");
        String evalImageDigest = requiredHex64(manifest, "evalImageDigest");
        JsonNode capabilitiesNode = manifest.path("capabilities");
        if (capabilitiesNode.isMissingNode() || capabilitiesNode.isNull() || !capabilitiesNode.isArray()) {
            throw new ApiException(422, "INVALID_RELEASE_MANIFEST", "发布清单 capabilities 必须为数组");
        }
        String version = required(manifest, "version");
        String canonical = CanonicalJson.canonicalize(manifest);
        String publishedBy = (actor == null || actor.isBlank()) ? "admin" : actor.trim();
        AgentRelease value = new AgentRelease(releaseId, agentKey, version, canonical,
                CanonicalJson.sha256(canonical), bundleDigest, evalImageDigest,
                required(manifest, "contractVersion"), capabilitiesNode.toString(), request.signature(),
                required(manifest, "signingKeyId"), publishedBy, Instant.now(), request.notes());
        try {
            repository.insertRelease(value);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "RELEASE_ALREADY_EXISTS", "发布版本已存在");
        }
        return toReleaseView(repository.findRelease(releaseId));
    }

    @Transactional
    public AgentSummary setAvailability(String agentKey, boolean enabled, String reason) {
        requireAgent(agentKey);
        if (!enabled && (reason == null || reason.isBlank())) {
            throw new ApiException(422, "DISABLE_REASON_REQUIRED", "停用 Agent 必须填写原因");
        }
        repository.setAvailability(agentKey, enabled, reason);
        return getAdminAgent(agentKey);
    }

    @Transactional
    public AgentSummary setActiveRelease(String agentKey, String releaseId, String reason) {
        requireAgent(agentKey);
        AgentRelease release = repository.findRelease(releaseId);
        if (release == null || !agentKey.equals(release.agentKey())) {
            throw new ApiException(422, "RELEASE_NOT_FOUND_FOR_AGENT", "发布版本不属于该 Agent");
        }
        repository.setActiveRelease(agentKey, releaseId);
        return getAdminAgent(agentKey);
    }

    private AgentSummary toSummary(AgentRepository.AgentRecord agent) {
        List<AgentSummary.ReleaseView> releases = repository.listReleases(agent.agentKey()).stream().map(this::toReleaseView).toList();
        String activeVersion = releases.stream().filter(r -> r.releaseId().equals(agent.activeReleaseId()))
                .map(AgentSummary.ReleaseView::version).findFirst().orElse(null);
        return new AgentSummary(agent.agentKey(), agent.name(), agent.description(), agent.enabled(),
                agent.disabledReason(), agent.activeReleaseId(), activeVersion, releases);
    }

    private AgentSummary.ReleaseView toReleaseView(AgentRelease release) {
        JsonNode manifest = parse(release.manifestJson());
        List<String> capabilities = stringList(manifest.path("capabilities"));
        return new AgentSummary.ReleaseView(release.releaseId(), release.version(), release.contractVersion(),
                capabilities, release.bundleDigest(), release.evalImageDigest(), true);
    }

    private AgentRepository.AgentRecord requireAgent(String agentKey) {
        AgentRepository.AgentRecord agent = repository.findAgent(agentKey);
        if (agent == null) throw new ApiException(404, "AGENT_NOT_FOUND", "Agent 不存在");
        return agent;
    }

    private JsonNode parse(String json) {
        try { return mapper.readTree(json); }
        catch (Exception ex) { throw new ApiException(500, "INVALID_STORED_MANIFEST", "已存发布清单损坏"); }
    }

    private static List<String> stringList(JsonNode node) {
        List<String> result = new ArrayList<>();
        if (node != null && node.isArray()) node.forEach(item -> result.add(item.asText()));
        return result;
    }

    private static String required(JsonNode manifest, String field) {
        String value = manifest.path(field).asText("");
        if (value.isBlank()) throw new ApiException(422, "INVALID_RELEASE_MANIFEST", "发布清单缺少 " + field);
        return value;
    }

    private static String requiredHex64(JsonNode manifest, String field) {
        String value = required(manifest, field).toLowerCase();
        if (!HEX64.matcher(value).matches()) {
            throw new ApiException(422, "INVALID_RELEASE_MANIFEST", "发布清单字段 " + field + " 必须为 64 位小写 hex");
        }
        return value;
    }

    public record ReleaseRequest(JsonNode manifest, String signature, String notes) {
    }
}
