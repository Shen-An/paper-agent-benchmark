package org.paperagent.platform.service;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.paperagent.model.ModelChannelException;
import org.paperagent.model.ModelEndpointValidator;
import org.paperagent.model.ModelFingerprint;
import org.paperagent.model.ModelUpstreamPolicy;
import org.paperagent.platform.domain.ModelDeployment;
import org.paperagent.platform.repository.ModelDeploymentRepository;
import org.paperagent.platform.web.ApiException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

@Service
public class ModelDeploymentService {
    private final ModelDeploymentRepository repository;
    private final ObjectMapper mapper;
    private final Set<String> extraAllowedHosts;

    public ModelDeploymentService(ModelDeploymentRepository repository,
                                  ObjectMapper mapper,
                                  @Value("${paper-agent.model.allowed-hosts:}") String allowedHostsCsv) {
        this.repository = repository;
        this.mapper = mapper;
        this.extraAllowedHosts = parseHosts(allowedHostsCsv);
    }

    public Set<String> allowedHosts() {
        return ModelEndpointValidator.effectiveAllowedHosts(extraAllowedHosts);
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
        String modelMode = request.modelMode().trim();
        try {
            ModelEndpointValidator.validateModelMode(modelMode);
        } catch (ModelChannelException ex) {
            throw toApi(ex);
        }

        String rawLabel = request.revisionLabel() == null ? "" : request.revisionLabel().trim();
        boolean unpinned = rawLabel.isEmpty() || "UNPINNED".equalsIgnoreCase(rawLabel);
        String normalizedLabel = unpinned ? "UNPINNED" : rawLabel;
        String status = unpinned ? "UNPINNED" : "PINNED";

        JsonNode parametersTree = toJsonNode(request.parameters());
        JsonNode endpointPolicyTree = toJsonNode(request.endpointPolicy());
        if (!blank(request.reuseApiKeyFromId())) {
            if (endpointPolicyTree == null || !endpointPolicyTree.isObject()) {
                endpointPolicyTree = mapper.createObjectNode();
            }
            ObjectNode policy = (ObjectNode) endpointPolicyTree;
            if (policy.path("apiKey").asText("").isBlank()) {
                ModelDeployment source = repository.findById(request.reuseApiKeyFromId().trim());
                if (source == null) {
                    throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT",
                            "reuseApiKeyFromId 指向的模型部署不存在: " + request.reuseApiKeyFromId().trim());
                }
                JsonNode sourcePolicy = source.endpointPolicyJson() == null
                        ? null : toJsonNode(source.endpointPolicyJson());
                String sourceKey = sourcePolicy == null ? "" : sourcePolicy.path("apiKey").asText("");
                if (sourceKey.isBlank()) {
                    throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT",
                            "源模型部署未配置 API 密钥: " + source.id());
                }
                policy.put("apiKey", sourceKey.trim());
            }
        }
        String parameters = parametersTree == null ? null : mapper.writeValueAsString(parametersTree);
        String endpointPolicy = endpointPolicyTree == null ? null : mapper.writeValueAsString(endpointPolicyTree);

        if (endpointPolicyTree != null && endpointPolicyTree.isObject()) {
            try {
                ModelUpstreamPolicy.validate(mapper.convertValue(endpointPolicyTree, Map.class));
            } catch (ModelChannelException ex) {
                throw toApi(ex);
            }
        }

        String baseUrl = extractBaseUrl(endpointPolicyTree);
        if (baseUrl != null) {
            try {
                ModelEndpointValidator.validateBaseUrl(baseUrl, allowedHosts());
            } catch (ModelChannelException ex) {
                throw toApi(ex);
            }
        } else if ("LOCAL_ENDPOINT".equals(modelMode)) {
            throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT",
                    "LOCAL_ENDPOINT 模型快照必须提供 endpointPolicy.baseUrl");
        }

        // Always recompute the non-empty configuration fingerprint; ignore caller-supplied fingerprint.
        String fingerprint = ModelFingerprint.compute(modelMode, request.provider(), request.modelId(),
                normalizedLabel, parametersTree, endpointPolicyTree);
        String id = blank(request.id()) ? "md-" + UUID.randomUUID().toString().substring(0, 12) : request.id().trim();
        if (repository.findById(id) != null) {
            throw new ApiException(409, "MODEL_DEPLOYMENT_ALREADY_EXISTS", "模型部署 ID 已存在");
        }
        ModelDeployment value = new ModelDeployment(id,
                request.displayName() == null ? request.modelId() : request.displayName(),
                request.provider(), request.modelId(), modelMode, normalizedLabel, status, fingerprint,
                parameters, endpointPolicy, request.enabled() == null || request.enabled(),
                Instant.now(), Instant.now());
        try {
            repository.insert(value);
        } catch (DuplicateKeyException ex) {
            throw new ApiException(409, "MODEL_DEPLOYMENT_ALREADY_EXISTS", "模型部署 ID 已存在");
        }
        return repository.findById(id);
    }

    /** Cloud-run admissibility check for 008 (alias: requireUsableForRun). */
    public ModelDeployment requireUsableForCloudRun(String id, Set<String> callerAllowedHosts) {
        ModelDeployment value = id == null ? null : repository.findById(id);
        if (value == null || !value.enabled()) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "模型部署不存在或已停用: " + id);
        }
        if (!"LOCAL_ENDPOINT".equals(value.modelMode())) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE",
                    "仅支持 LOCAL_ENDPOINT 模型用于云端评测，当前为: " + value.modelMode());
        }
        String baseUrl = extractBaseUrl(value.endpointPolicyJson() == null
                ? null : toJsonNode(value.endpointPolicyJson()));
        try {
            ModelEndpointValidator.validateBaseUrl(baseUrl,
                    ModelEndpointValidator.effectiveAllowedHosts(
                            callerAllowedHosts == null ? this.extraAllowedHosts : merge(callerAllowedHosts)));
        } catch (ModelChannelException ex) {
            throw new ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "模型端点地址不在允许范围: " + ex.getMessage());
        }
        return value;
    }

    public ModelDeployment requireUsableForRun(String id, Set<String> callerAllowedHosts) {
        return requireUsableForCloudRun(id, callerAllowedHosts);
    }

    private Set<String> merge(Set<String> extra) {
        java.util.LinkedHashSet<String> all = new java.util.LinkedHashSet<>(extraAllowedHosts);
        all.addAll(extra);
        return all;
    }

    private static Set<String> parseHosts(String csv) {
        if (csv == null || csv.isBlank()) return Set.of();
        return Arrays.stream(csv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
    }

    private static String extractBaseUrl(JsonNode node) {
        if (node == null || !node.isObject()) return null;
        JsonNode base = node.get("baseUrl");
        if (base == null || base.isNull() || !base.isTextual()) return null;
        String text = base.textValue().trim();
        return text.isEmpty() ? null : text;
    }

    private static ApiException toApi(ModelChannelException ex) {
        return new ApiException(ex.httpStatus(), ex.code(), ex.getMessage());
    }

    /** Jackson 3 deserializes an untyped Object field holding a JSON object as a raw JSON String.
     *  Normalize both raw JSON strings and real objects to JsonNode before storing/hashing. */
    private JsonNode toJsonNode(Object value) {
        if (value == null) return null;
        try {
            if (value instanceof JsonNode node) return node;
            if (value instanceof String text) {
                String trimmed = text.trim();
                if ((trimmed.startsWith("{") && trimmed.endsWith("}"))
                        || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
                    return CanonicalJson.parse(mapper, trimmed);
                }
            }
            return mapper.valueToTree(value);
        } catch (Exception ex) {
            throw new ApiException(422, "INVALID_MODEL_DEPLOYMENT", "JSON 字段无效");
        }
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    public record CreateRequest(String id, String modelMode, String provider, String modelId,
                                String displayName, String revisionLabel, String fingerprint,
                                Object parameters, Object endpointPolicy, Boolean enabled,
                                String reuseApiKeyFromId) {
    }
}
