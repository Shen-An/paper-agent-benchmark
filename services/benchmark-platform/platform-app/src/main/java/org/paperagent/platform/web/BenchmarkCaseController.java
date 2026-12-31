package org.paperagent.platform.web;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.paperagent.platform.domain.BenchmarkCase;
import org.paperagent.platform.service.BenchmarkCaseService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import jakarta.servlet.http.HttpServletRequest;

@RestController
@RequestMapping("/api/v1/admin/benchmark-cases")
public class BenchmarkCaseController {
    private final BenchmarkCaseService service;
    private final org.paperagent.platform.security.ActorResolver actorResolver;

    public BenchmarkCaseController(BenchmarkCaseService service, org.paperagent.platform.security.ActorResolver actorResolver) {
        this.service = service;
        this.actorResolver = actorResolver;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String status,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String cursor) {
        var page = service.list(status, limit, cursor);
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("items", page.items());
        response.put("nextCursor", page.nextCursor());
        return response;
    }

    @GetMapping("/import-sources")
    public Map<String, Object> importSources() {
        return Map.of("items", service.listImportSources());
    }

    @PostMapping("/import")
    public BenchmarkCaseService.ImportResult importCases(@RequestBody BenchmarkCaseService.ImportRequest request,
                                                         HttpServletRequest http) {
        return service.importFromDocs(request, actorResolver.userId(http));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id) {
        service.delete(id);
        return ResponseEntity.noContent().build();
    }

    @PostMapping
    public ResponseEntity<BenchmarkCase> create(@RequestBody BenchmarkCaseService.CreateRequest request, HttpServletRequest http) {
        return ResponseEntity.status(201).body(service.create(request, actorResolver.userId(http)));
    }

    @GetMapping("/{id}")
    public BenchmarkCase get(@PathVariable String id) { return service.get(id); }

    @PutMapping("/{id}")
    public BenchmarkCase updateDraft(@PathVariable String id, @RequestBody BenchmarkCaseService.UpdateRequest request) {
        return service.updateDraft(id, request);
    }

    @PostMapping("/{id}/versions")
    public ResponseEntity<BenchmarkCase> version(@PathVariable String id,
                                                 @RequestBody(required = false) BenchmarkCaseService.UpdateRequest request,
                                                 HttpServletRequest http) {
        return ResponseEntity.status(201).body(service.createVersion(id, request, actorResolver.userId(http)));
    }

    @PostMapping("/{id}/submit")
    public BenchmarkCase submit(@PathVariable String id) { return service.submit(id); }

    @PutMapping("/{id}/review")
    public BenchmarkCase review(@PathVariable String id, @RequestBody ReviewRequest request, HttpServletRequest http) {
        if (request == null) throw new ApiException(422, "INVALID_REVIEW_DECISION", "请求体必填");
        return service.review(id, request.decision(), request.reason(), actorResolver.userId(http));
    }

    public record ReviewRequest(String decision, String reason) {}
}
