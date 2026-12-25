package org.paperagent.platform.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.paperagent.platform.domain.CreateRunRequest;
import org.paperagent.platform.domain.RunSummary;
import org.paperagent.platform.security.ActorResolver;
import org.paperagent.platform.service.BenchmarkRunService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/benchmark-runs")
public class BenchmarkRunController {
    private final BenchmarkRunService service;
    private final ActorResolver actorResolver;

    public BenchmarkRunController(BenchmarkRunService service, ActorResolver actorResolver) {
        this.service = service;
        this.actorResolver = actorResolver;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String agentKey,
                                    @RequestParam(required = false) String benchmarkSuiteId,
                                    @RequestParam(required = false) String modelDeploymentId,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) String runPurpose,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String cursor) {
        return service.list(agentKey, benchmarkSuiteId, modelDeploymentId, status, runPurpose, limit, cursor);
    }

    @PostMapping
    public ResponseEntity<Map<String, Object>> create(@RequestBody CreateRunRequest request,
                                                      @RequestHeader(value = "Idempotency-Key", required = false) String headerKey,
                                                      HttpServletRequest http) {
        BenchmarkRunService.CreateOutcome outcome = service.create(request, headerKey, actorResolver.userId(http));
        return ResponseEntity.status(outcome.created() ? 202 : 200).body(outcome.view());
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(@PathVariable String id,
                                   @RequestParam(required = false) Boolean includeResults) {
        return service.get(id, includeResults == null || includeResults);
    }

    @PostMapping("/{id}/cancel")
    public Map<String, Object> cancel(@PathVariable String id) {
        return service.cancel(id);
    }

    @PostMapping("/{id}/rerun")
    public ResponseEntity<Map<String, Object>> rerun(@PathVariable String id,
                                                     @RequestBody(required = false) Map<String, Object> body,
                                                     @RequestHeader(value = "Idempotency-Key", required = false) String headerKey,
                                                     HttpServletRequest http) {
        String bodyKey = body == null || body.get("idempotencyKey") == null ? null : String.valueOf(body.get("idempotencyKey"));
        BenchmarkRunService.CreateOutcome outcome = service.rerun(id, bodyKey, headerKey, actorResolver.userId(http));
        return ResponseEntity.status(outcome.created() ? 202 : 200).body(outcome.view());
    }

    @PutMapping("/{id}/results/{resultId}/review")
    public Map<String, Object> review(@PathVariable String id, @PathVariable String resultId,
                                      @RequestBody RunSummary.ReviewRequest request,
                                      HttpServletRequest http) {
        return service.review(id, resultId, request == null ? null : request.verdict(),
                request == null ? null : request.reason(), actorResolver.userId(http));
    }

    @GetMapping("/{id}/results/{resultId}/evidence/{evidenceId}")
    public ResponseEntity<byte[]> evidence(@PathVariable String id, @PathVariable String resultId,
                                           @PathVariable String evidenceId) {
        return service.evidence(id, resultId, evidenceId);
    }
}
