package org.paperagent.platform.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.paperagent.platform.security.ActorResolver;
import org.paperagent.platform.service.RsiExperimentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/rsi-experiments")
public class RsiAdminController {
    private final RsiExperimentService service;
    private final ActorResolver actorResolver;

    public RsiAdminController(RsiExperimentService service, ActorResolver actorResolver) {
        this.service = service;
        this.actorResolver = actorResolver;
    }

    @PostMapping
    public ResponseEntity<Map<String, Object>> create(@RequestBody Map<String, Object> body,
                                                      @RequestHeader(value = "Idempotency-Key", required = false) String headerKey,
                                                      HttpServletRequest http) {
        RsiExperimentService.CreateOutcome outcome = service.create(body, headerKey, actorResolver.userId(http));
        return ResponseEntity.status(outcome.created() ? 202 : 200).body(outcome.view());
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String agentKey,
                                    @RequestParam(required = false) String executionStatus,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) String adoptionStatus,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String cursor) {
        return service.list(agentKey, executionStatus, status, adoptionStatus, limit, cursor);
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(@PathVariable String id) {
        return service.get(id);
    }

    @PostMapping("/{id}/cancel")
    public Map<String, Object> cancel(@PathVariable String id,
                                      @RequestBody(required = false) Map<String, Object> body) {
        String reason = body == null || body.get("reason") == null ? null : String.valueOf(body.get("reason"));
        return service.cancel(id, reason);
    }

    @PostMapping("/{id}/tokens")
    public Map<String, Object> issueToken(@PathVariable String id,
                                          @RequestBody(required = false) Map<String, Object> body) {
        return service.issueToken(id, body);
    }

    @GetMapping("/{id}/runs")
    public Map<String, Object> runs(@PathVariable String id,
                                    @RequestParam(required = false) String runPurpose,
                                    @RequestParam(required = false) Integer rsiRoundNo,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String cursor) {
        return service.listExperimentRuns(id, runPurpose, rsiRoundNo, limit, cursor);
    }
}
