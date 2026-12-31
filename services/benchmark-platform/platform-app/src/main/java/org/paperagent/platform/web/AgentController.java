package org.paperagent.platform.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import org.paperagent.platform.domain.AgentSummary;
import org.paperagent.platform.domain.PublicAgent;
import org.paperagent.platform.security.ActorResolver;
import org.paperagent.platform.service.AgentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AgentController {
    private final AgentService service;
    private final ActorResolver actors;

    public AgentController(AgentService service, ActorResolver actors) {
        this.service = service;
        this.actors = actors;
    }

    @GetMapping("/api/v1/admin/agents")
    public Map<String, Object> adminAgents() {
        return Map.of("items", service.listAdminAgents());
    }

    @GetMapping("/api/v1/admin/agents/{agentKey}/releases")
    public Map<String, Object> releases(@PathVariable String agentKey) {
        return Map.of("items", service.listReleases(agentKey));
    }

    @PostMapping("/api/v1/admin/agents/{agentKey}/releases")
    public ResponseEntity<AgentSummary.ReleaseView> register(@PathVariable String agentKey,
                                                              @RequestBody AgentService.ReleaseRequest request,
                                                              HttpServletRequest httpRequest) {
        return ResponseEntity.status(201).body(service.registerRelease(agentKey, request, actors.userId(httpRequest)));
    }

    @PutMapping("/api/v1/admin/agents/{agentKey}/availability")
    public AgentSummary availability(@PathVariable String agentKey, @RequestBody AvailabilityRequest request) {
        if (request == null) throw new ApiException(422, "INVALID_AVAILABILITY", "请求体必填");
        return service.setAvailability(agentKey, request.enabled(), request.reason());
    }

    @PutMapping("/api/v1/admin/agents/{agentKey}/active-release")
    public AgentSummary activeRelease(@PathVariable String agentKey, @RequestBody ActiveReleaseRequest request) {
        if (request == null || request.releaseId() == null || request.releaseId().isBlank()) {
            throw new ApiException(422, "INVALID_ACTIVE_RELEASE", "releaseId 必填");
        }
        return service.setActiveRelease(agentKey, request.releaseId(), request.reason());
    }

    @GetMapping("/api/v1/agents")
    public Map<String, Object> publicAgents() {
        List<PublicAgent> items = service.listPublicAgents();
        return Map.of("items", items);
    }

    public record AvailabilityRequest(boolean enabled, String reason) {}
    public record ActiveReleaseRequest(String releaseId, String reason) {}
}
