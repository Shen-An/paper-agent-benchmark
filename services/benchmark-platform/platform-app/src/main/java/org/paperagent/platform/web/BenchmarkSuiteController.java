package org.paperagent.platform.web;

import java.util.LinkedHashMap;
import java.util.Map;
import org.paperagent.platform.domain.BenchmarkSuite;
import org.paperagent.platform.service.BenchmarkSuiteService;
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
@RequestMapping("/api/v1/admin/benchmark-suites")
public class BenchmarkSuiteController {
    private final BenchmarkSuiteService service;
    private final org.paperagent.platform.security.ActorResolver actorResolver;

    public BenchmarkSuiteController(BenchmarkSuiteService service, org.paperagent.platform.security.ActorResolver actorResolver) {
        this.service = service;
        this.actorResolver = actorResolver;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String agentKey,
                                    @RequestParam(required = false) String purpose,
                                    @RequestParam(required = false) String name,
                                    @RequestParam(required = false) Integer limit,
                                    @RequestParam(required = false) String cursor) {
        var page = service.list(agentKey, purpose, name, limit, cursor);
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("items", page.items());
        response.put("nextCursor", page.nextCursor());
        return response;
    }

    @PostMapping
    public ResponseEntity<BenchmarkSuite> create(@RequestBody BenchmarkSuiteService.CreateRequest request, HttpServletRequest http) {
        return ResponseEntity.status(201).body(service.createDraft(request, actorResolver.userId(http)));
    }

    @GetMapping("/{id}")
    public BenchmarkSuite get(@PathVariable String id) { return service.get(id); }

    @PutMapping("/{id}")
    public BenchmarkSuite updateDraft(@PathVariable String id, @RequestBody BenchmarkSuiteService.UpdateRequest request) {
        return service.updateDraft(id, request);
    }

    @PostMapping("/{id}/versions")
    public ResponseEntity<BenchmarkSuite> publish(@PathVariable String id,
                                                  @RequestBody BenchmarkSuiteService.PublishRequest request,
                                                  HttpServletRequest http) {
        return ResponseEntity.status(201).body(service.publishVersion(id, request, actorResolver.userId(http)));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id) {
        service.delete(id);
        return ResponseEntity.noContent().build();
    }
}
