package org.paperagent.platform.service;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.AgentSummary;
import org.paperagent.platform.domain.PublicAgent;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.stereotype.Service;

@Service
public class AgentService {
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
        String version = required(manifest, "version");
        String canonical = CanonicalJson.canonicalize(manifest);
        AgentRelease value = new AgentRelease(releaseId, agentKey, version, canonical,
                CanonicalJson.sha256(canonical), required(manifest, "bundleDigest"),
                required(manifest, "evalImageDigest"), required(manifest, "contractVersion"),
                manifest.path("capabilities").toString(), request.signature(),
                required(manifest, "signingKeyId"), "admin", Instant.now(), request.notes());
        try {
            repository.insertRelease(value);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ApiException(409, "RELEASE_ALREADY_EXISTS", "发布版本已存在");
        }
        return toReleaseView(repository.findRelease(releaseId));
    }

    public AgentSummary setAvailability(String agentKey, boolean enabled, String reason) {
        requireAgent(agentKey);
        if (!enabled && (reason == null || reason.isBlank())) {
            throw new ApiException(422, "DISABLE_REASON_REQUIRED", "停用 Agent 必须填写原因");
        }
        repository.setAvailability(agentKey, enabled, reason);
        return getAdminAgent(agentKey);
    }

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

    public record ReleaseRequest(JsonNode manifest, String signature, String notes) {
    }
}
