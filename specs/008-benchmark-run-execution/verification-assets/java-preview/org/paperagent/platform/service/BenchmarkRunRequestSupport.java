package org.paperagent.platform.service;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Pure idempotency-key normalization and request digest computation (R16 / 008). */
public final class BenchmarkRunRequestSupport {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private BenchmarkRunRequestSupport() {}

    /** Returns trimmed idempotency key, or null when neither body nor header provides one. */
    public static String normalizeIdempotencyKey(String bodyKey, String headerKey) {
        String body = bodyKey == null ? null : bodyKey.trim();
        String header = headerKey == null ? null : headerKey.trim();
        boolean hasBody = body != null && !body.isEmpty();
        boolean hasHeader = header != null && !header.isEmpty();
        if (hasBody && hasHeader && !body.equals(header)) {
            throw new RequestValidationException(422, "IDEMPOTENCY_KEY_MISMATCH",
                    "请求体与请求头中的幂等键不一致");
        }
        if (!hasBody && !hasHeader) return null;
        String key = hasBody ? body : header;
        if (key.length() < 1 || key.length() > 128 || hasControlChar(key)) {
            throw new RequestValidationException(422, "INVALID_IDEMPOTENCY_KEY",
                    "idempotencyKey 长度须为 1..128 且不含控制字符");
        }
        return key;
    }

    /** SHA-256 of canonicalized 7-field map; never includes idempotencyKey itself. */
    public static String requestDigest(String agentReleaseId, String modelDeploymentId, String benchmarkSuiteId,
                                       String effectiveCorpusRev, Map<String, Object> normalizedRuntimeProfile,
                                       String evaluatorVersionId, String changeDimension) {
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("agentReleaseId", agentReleaseId);
        fields.put("modelDeploymentId", modelDeploymentId);
        fields.put("benchmarkSuiteId", benchmarkSuiteId);
        fields.put("corpusRevisionId", effectiveCorpusRev);
        fields.put("runtimeProfile", normalizedRuntimeProfile == null ? null : normalizedRuntimeProfile);
        fields.put("evaluatorVersionId", evaluatorVersionId);
        String trimmedChange = changeDimension == null ? null : changeDimension.trim();
        fields.put("changeDimension", trimmedChange == null || trimmedChange.isEmpty() ? null : trimmedChange);
        return sha256Hex(canonicalize(MAPPER.valueToTree(fields)));
    }

    /** Mirrors platform-app CanonicalJson: sorted keys, BigDecimal stripTrailingZeros scale>=0, custom escaping. */
    static String canonicalize(JsonNode node) {
        StringBuilder out = new StringBuilder();
        append(out, node);
        return out.toString();
    }

    private static void append(StringBuilder out, JsonNode node) {
        if (node == null || node.isNull()) {
            out.append("null");
        } else if (node.isObject()) {
            List<String> names = new ArrayList<>(node.propertyNames());
            names.sort(String::compareTo);
            out.append('{');
            for (int i = 0; i < names.size(); i++) {
                if (i > 0) out.append(',');
                appendString(out, names.get(i));
                out.append(':');
                append(out, node.get(names.get(i)));
            }
            out.append('}');
        } else if (node.isArray()) {
            out.append('[');
            for (int i = 0; i < node.size(); i++) {
                if (i > 0) out.append(',');
                append(out, node.get(i));
            }
            out.append(']');
        } else if (node.isTextual()) {
            appendString(out, node.textValue());
        } else if (node.isBoolean()) {
            out.append(node.booleanValue() ? "true" : "false");
        } else if (node.isNumber()) {
            BigDecimal value = new BigDecimal(node.numberValue().toString()).stripTrailingZeros();
            if (value.scale() < 0) value = value.setScale(0);
            out.append(value.toPlainString());
        } else {
            throw new IllegalArgumentException("Unsupported JSON value: " + node.getNodeType());
        }
    }

    private static void appendString(StringBuilder out, String value) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
                }
            }
        }
        out.append('"');
    }

    private static boolean hasControlChar(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f) return true;
        }
        return false;
    }

    static String sha256Hex(String canonical) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }
}
