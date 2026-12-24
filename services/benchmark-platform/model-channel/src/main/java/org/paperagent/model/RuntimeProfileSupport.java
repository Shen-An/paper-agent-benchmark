package org.paperagent.model;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Runtime profile normalization, digest and evaluator version (data-model.md RuntimeProfile.*). */
public final class RuntimeProfileSupport {
    public static final String DEFAULT_DSH_VERSION = "0.2.2-rc.5";
    public static final String DEFAULT_TOOL_POLICY_VERSION = "restricted-tools-v1";
    public static final String DEFAULT_NETWORK_POLICY = "ISOLATED";
    public static final double DEFAULT_MAX_CPUS = 4.0;
    public static final long DEFAULT_MAX_MEMORY_MB = 8192L;
    public static final int DEFAULT_CPU_COUNT = 4;
    public static final long DEFAULT_MEMORY_MB = 4096L;
    public static final int DEFAULT_WALL_TIMEOUT_SECONDS = 600;
    public static final int MIN_WALL_TIMEOUT_SECONDS = 30;
    public static final int MAX_WALL_TIMEOUT_SECONDS = 1800;
    public static final int DEFAULT_SANDBOX_MAX_CONCURRENT = 2;
    public static final String DEFAULT_EVALUATOR_VERSION = "rules-v1";
    public static final Set<String> SUPPORTED_EVALUATOR_VERSIONS = Set.of(DEFAULT_EVALUATOR_VERSION);

    private static final Pattern VERSION_PATTERN = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private RuntimeProfileSupport() {}

    public static Map<String, Object> normalize(Object rawProfile) {
        return normalize(rawProfile, DEFAULT_MAX_CPUS, DEFAULT_MAX_MEMORY_MB);
    }

    public static Map<String, Object> normalize(Object rawProfile, double maxCpus, long maxMemoryMb) {
        JsonNode node = rawProfile == null ? MAPPER.createObjectNode() : MAPPER.valueToTree(rawProfile);
        if (node == null || node.isNull()) node = MAPPER.createObjectNode();
        if (!node.isObject()) {
            throw invalid("runtimeProfile 必须是 JSON 对象");
        }

        String dshVersion = text(node, "dshVersion", DEFAULT_DSH_VERSION);
        if (!VERSION_PATTERN.matcher(dshVersion).matches()) {
            throw invalid("dshVersion 格式非法: " + dshVersion);
        }
        String toolPolicyVersion = text(node, "toolPolicyVersion", DEFAULT_TOOL_POLICY_VERSION);
        if (!VERSION_PATTERN.matcher(toolPolicyVersion).matches()) {
            throw invalid("toolPolicyVersion 格式非法: " + toolPolicyVersion);
        }
        String networkPolicy = text(node, "networkPolicy", DEFAULT_NETWORK_POLICY).toUpperCase(Locale.ROOT);
        if (!DEFAULT_NETWORK_POLICY.equals(networkPolicy)) {
            throw invalid("networkPolicy 仅允许 ISOLATED");
        }

        double cpus = DEFAULT_CPU_COUNT;
        JsonNode cpusNode = node.get("cpus");
        if (cpusNode != null && !cpusNode.isNull()) {
            if (!cpusNode.isNumber()) throw invalid("cpus 必须是数字");
            cpus = cpusNode.doubleValue();
        }
        if (!(cpus > 0.0) || cpus > maxCpus) {
            throw invalid("cpus 必须在 (0, " + maxCpus + "] 范围内，实际=" + cpus);
        }

        long memoryMb = DEFAULT_MEMORY_MB;
        JsonNode memoryNode = node.get("memoryMb");
        if (memoryNode != null && !memoryNode.isNull()) {
            if (memoryNode.isIntegralNumber() && memoryNode.canConvertToLong()) {
                memoryMb = memoryNode.longValue();
            } else if (memoryNode.isNumber()) {
                double value = memoryNode.doubleValue();
                if (!Double.isFinite(value) || value != Math.rint(value)
                        || value < Long.MIN_VALUE || value > Long.MAX_VALUE) {
                    throw invalid("memoryMb 必须是整数值数字");
                }
                memoryMb = (long) value;
            } else {
                throw invalid("memoryMb 必须是整数值数字");
            }
        }
        if (memoryMb < 256L || memoryMb > maxMemoryMb) {
            throw invalid("memoryMb 必须在 [256, " + maxMemoryMb + "] 范围内，实际=" + memoryMb);
        }

        Map<String, Object> wall = normalizeWallTimeout(node.get("wallTimeoutSeconds"));

        int sandboxMaxConcurrent = DEFAULT_SANDBOX_MAX_CONCURRENT;
        JsonNode concurrentNode = node.get("sandboxMaxConcurrent");
        if (concurrentNode != null && !concurrentNode.isNull()) {
            if (!concurrentNode.isIntegralNumber() || !concurrentNode.canConvertToInt()) {
                throw invalid("sandboxMaxConcurrent 必须是整数");
            }
            sandboxMaxConcurrent = concurrentNode.intValue();
        }
        if (sandboxMaxConcurrent < 1 || sandboxMaxConcurrent > 8) {
            throw invalid("sandboxMaxConcurrent 必须在 [1, 8] 范围内，实际=" + sandboxMaxConcurrent);
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("dshVersion", dshVersion);
        result.put("cpus", cpus);
        result.put("memoryMb", memoryMb);
        result.put("wallTimeoutSeconds", wall);
        result.put("toolPolicyVersion", toolPolicyVersion);
        result.put("networkPolicy", networkPolicy);
        result.put("sandboxMaxConcurrent", sandboxMaxConcurrent);
        return Collections.unmodifiableMap(result);
    }

    public static String runtimeProfileDigest(Object rawProfile) {
        return CanonicalJson.sha256(CanonicalJson.canonicalize(MAPPER.valueToTree(normalize(rawProfile))));
    }

    public static int resolveWallTimeoutSeconds(Object rawProfile, String caseType) {
        Map<String, Object> normalized = normalize(rawProfile);
        @SuppressWarnings("unchecked")
        Map<String, Object> wall = (Map<String, Object>) normalized.get("wallTimeoutSeconds");
        if (caseType != null) {
            @SuppressWarnings("unchecked")
            Map<String, Object> byCaseType = (Map<String, Object>) wall.get("byCaseType");
            Object value = byCaseType.get(caseType);
            if (value instanceof Number number) return number.intValue();
        }
        return ((Number) wall.get("default")).intValue();
    }

    public static String evaluatorVersionId(Object rawEvaluatorVersionId) {
        if (rawEvaluatorVersionId == null) return DEFAULT_EVALUATOR_VERSION;
        String text = rawEvaluatorVersionId.toString().trim();
        if (text.isEmpty()) return DEFAULT_EVALUATOR_VERSION;
        if (!SUPPORTED_EVALUATOR_VERSIONS.contains(text)) {
            throw new ModelChannelException(422, "INVALID_EVALUATOR_VERSION", "不支持的评分器版本: " + text);
        }
        return text;
    }

    private static Map<String, Object> normalizeWallTimeout(JsonNode raw) {
        int defaultSeconds = DEFAULT_WALL_TIMEOUT_SECONDS;
        Map<String, Object> byCaseType = new LinkedHashMap<>();
        if (raw != null && !raw.isNull()) {
            if (raw.isNumber()) {
                defaultSeconds = wallValue(raw, "wallTimeoutSeconds");
            } else if (raw.isObject()) {
                JsonNode def = raw.get("default");
                if (def != null && !def.isNull()) defaultSeconds = wallValue(def, "wallTimeoutSeconds.default");
                JsonNode byType = raw.get("byCaseType");
                if (byType != null && !byType.isNull()) {
                    if (!byType.isObject()) throw invalid("wallTimeoutSeconds.byCaseType 必须是对象");
                    for (String key : byType.propertyNames()) {
                        if (key == null || key.isBlank() || key.length() > 32) {
                            throw invalid("wallTimeoutSeconds.byCaseType 键长度必须为 1..32");
                        }
                        byCaseType.put(key, wallValue(byType.get(key), "wallTimeoutSeconds.byCaseType." + key));
                    }
                }
            } else {
                throw invalid("wallTimeoutSeconds 必须是整数或包含 default/byCaseType 的对象");
            }
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("default", defaultSeconds);
        result.put("byCaseType", Collections.unmodifiableMap(byCaseType));
        return Collections.unmodifiableMap(result);
    }

    private static int wallValue(JsonNode node, String field) {
        if (node == null || !node.isIntegralNumber() || !node.canConvertToInt()) {
            throw invalid(field + " 必须是整数秒");
        }
        int value = node.intValue();
        if (value < MIN_WALL_TIMEOUT_SECONDS || value > MAX_WALL_TIMEOUT_SECONDS) {
            throw invalid(field + " 必须在 [" + MIN_WALL_TIMEOUT_SECONDS + ", "
                    + MAX_WALL_TIMEOUT_SECONDS + "] 范围内，实际=" + value);
        }
        return value;
    }

    private static String text(JsonNode node, String field, String defaultValue) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) return defaultValue;
        if (!value.isTextual()) throw invalid(field + " 必须是字符串");
        String text = value.textValue().trim();
        return text.isEmpty() ? defaultValue : text;
    }

    private static ModelChannelException invalid(String reason) {
        return new ModelChannelException(422, "INVALID_RUNTIME_PROFILE", reason);
    }
}
