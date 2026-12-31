package org.paperagent.platform.web;

import java.util.LinkedHashMap;
import java.util.Map;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.service.CanonicalJson;
import org.paperagent.platform.service.FrozenManifestBuilder;
import org.paperagent.platform.service.ModelDeploymentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/admin/model-deployments")
public class ModelDeploymentController {
    private static final String UNPINNED_WARNING_MESSAGE =
            "该模型未固定部署修订（UNPINNED），配置指纹已记录但不完全保证模型权重一致";

    private final ModelDeploymentService service;
    private final ObjectMapper mapper;

    public ModelDeploymentController(ModelDeploymentService service, ObjectMapper mapper) {
        this.service = service;
        this.mapper = mapper;
    }

    @GetMapping
    public Map<String, Object> list(@RequestParam(required = false) String modelMode,
                                    @RequestParam(required = false) String provider,
                                    @RequestParam(required = false) Boolean enabled,
                                    @RequestParam(required = false) String revisionStatus) {
        return Map.of("items", service.list(modelMode, provider, enabled, revisionStatus).stream()
                .map(this::view).toList());
    }

    @PostMapping
    public ResponseEntity<Map<String, Object>> create(@RequestBody ModelDeploymentService.CreateRequest request) {
        return ResponseEntity.status(201).body(view(service.create(request)));
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(@PathVariable String id) {
        return view(service.get(id));
    }

    private Map<String, Object> view(ModelDeployment d) {
        boolean unpinned = "UNPINNED".equals(d.revisionStatus());
        Map<String, Object> rawPolicy = parseObjectMap(d.endpointPolicyJson());
        Map<String, Object> safePolicy = FrozenManifestBuilder.redactEndpointPolicy(rawPolicy);
        String apiKey = rawPolicy.get("apiKey") == null ? "" : String.valueOf(rawPolicy.get("apiKey")).trim();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", d.id());
        out.put("displayName", d.displayName());
        out.put("provider", d.provider());
        out.put("modelId", d.modelId());
        out.put("modelMode", d.modelMode());
        out.put("revisionLabel", d.revisionLabel());
        out.put("revisionStatus", d.revisionStatus());
        out.put("modelFingerprint", d.modelFingerprint());
        out.put("parametersJson", d.parametersJson());
        out.put("endpointPolicyJson", writeObject(safePolicy));
        out.put("enabled", d.enabled());
        out.put("createdAt", d.createdAt());
        out.put("updatedAt", d.updatedAt());
        out.put("modelDeploymentId", d.id());
        out.put("parameters", parseObject(d.parametersJson()));
        out.put("endpointPolicy", safePolicy);
        out.put("apiKeyConfigured", !apiKey.isEmpty());
        out.put("apiKeyPreview", apiKeyPreview(apiKey));
        out.put("unpinnedWarning", unpinned);
        out.put("unpinnedWarningMessage", unpinned ? UNPINNED_WARNING_MESSAGE : null);
        return out;
    }

    private JsonNode parseObject(String json) {
        if (json == null || json.isBlank()) return mapper.createObjectNode();
        JsonNode node = CanonicalJson.parse(mapper, json);
        return node.isObject() ? node : mapper.createObjectNode();
    }

    private Map<String, Object> parseObjectMap(String json) {
        return mapper.convertValue(parseObject(json), new TypeReference<Map<String, Object>>() {});
    }

    private String writeObject(Map<String, Object> value) {
        return mapper.writeValueAsString(value);
    }

    private static String apiKeyPreview(String apiKey) {
        if (apiKey == null || apiKey.isEmpty()) return null;
        if (apiKey.length() <= 4) return "••••";
        return "••••" + apiKey.substring(apiKey.length() - 4);
    }
}
