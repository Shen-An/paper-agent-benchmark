package org.paperagent.platform.service;

import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.repository.ModelDeploymentRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.stereotype.Service;

@Service
public class ModelDeploymentService {
    private final ModelDeploymentRepository repository;
    private final ObjectMapper mapper;

    public ModelDeploymentService(ModelDeploymentRepository repository, ObjectMapper mapper) {
        this.repository = repository;
        this.mapper = mapper;
    }

    public List<ModelDeployment> list(String modelMode, String provider, Boolean enabled, String revisionStatus) {
        return repository.list(modelMode, provider, enabled, revisionStatus);
    }

    public ModelDeployment get(String id) {
        ModelDeployment value = repository.findById(id);
        if (value == null) throw new ApiException(404, "MODEL_DEPLOYMENT_NOT_FOUND", "模型部署不存在");
        return value;
    }

    public ModelDeployment create(CreateRequest request) {
        if (request == null || blank(request.modelMode()) || blank(request.provider()) || blank(request.modelId())) {
            throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT", "modelMode、provider、modelId 必填");
        }
        String revisionLabel = request.revisionLabel() == null ? "" : request.revisionLabel().trim();
        String status = (blank(request.fingerprint()) && (revisionLabel.isEmpty() || "UNPINNED".equalsIgnoreCase(revisionLabel)))
                ? "UNPINNED" : "PINNED";
        String parameters = toJson(request.parameters());
        String endpointPolicy = toJson(request.endpointPolicy());
        String fingerprint = status.equals("PINNED") ? computeFingerprint(request, parameters, endpointPolicy) : null;
        String id = blank(request.id()) ? "md-" + UUID.randomUUID().toString().substring(0, 12) : request.id().trim();
        if (repository.findById(id) != null) {
            throw new ApiException(409, "MODEL_DEPLOYMENT_ALREADY_EXISTS", "模型部署 ID 已存在");
        }
        ModelDeployment value = new ModelDeployment(id, request.displayName() == null ? request.modelId() : request.displayName(),
                request.provider(), request.modelId(), request.modelMode(), revisionLabel.isEmpty() ? "UNPINNED" : revisionLabel,
                status, fingerprint, parameters, endpointPolicy, request.enabled() == null || request.enabled(),
                Instant.now(), Instant.now());
        repository.insert(value);
        return repository.findById(id);
    }

    private String computeFingerprint(CreateRequest request, String parameters, String endpointPolicy) {
        try {
            String canonical = CanonicalJson.canonicalize(mapper.valueToTree(new java.util.LinkedHashMap<>() {{
                put("modelMode", request.modelMode());
                put("provider", request.provider());
                put("modelId", request.modelId());
                put("revisionLabel", request.revisionLabel());
                put("parameters", request.parameters());
                put("endpointPolicy", request.endpointPolicy());
            }}));
            return CanonicalJson.sha256(canonical);
        } catch (Exception ex) {
            throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT", "模型部署快照无法规范化");
        }
    }

    private String toJson(Object value) {
        if (value == null) return null;
        try { return mapper.writeValueAsString(value); }
        catch (Exception ex) { throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT", "JSON 字段无效"); }
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    public record CreateRequest(String id, String modelMode, String provider, String modelId,
                                String displayName, String revisionLabel, String fingerprint,
                                Object parameters, Object endpointPolicy, Boolean enabled) {
    }
}
