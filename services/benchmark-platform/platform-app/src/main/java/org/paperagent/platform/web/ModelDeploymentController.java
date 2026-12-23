package org.paperagent.platform.web;

import java.util.Map;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.service.ModelDeploymentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/model-deployments")
public class ModelDeploymentController {
    private final ModelDeploymentService service;

    public ModelDeploymentController(ModelDeploymentService service) {
        this.service = service;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String modelMode,
                                    @RequestParam(required = false) String provider,
                                    @RequestParam(required = false) Boolean enabled,
                                    @RequestParam(required = false) String revisionStatus) {
        return Map.of("items", service.list(modelMode, provider, enabled, revisionStatus));
    }

    @PostMapping
    public ResponseEntity<ModelDeployment> create(@RequestBody ModelDeploymentService.CreateRequest request) {
        ModelDeployment created = service.create(request);
        return ResponseEntity.status(201).body(created);
    }

    @GetMapping("/{id}")
    public ModelDeployment get(@PathVariable String id) {
        return service.get(id);
    }
}
