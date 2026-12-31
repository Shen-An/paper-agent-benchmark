package org.paperagent.model;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Validates the non-secret endpoint policy keys used by the local upstream adapter:
 * OpenAI-compatible wire protocol and optional deployment request headers.
 */
public final class ModelUpstreamPolicy {
    public static final String PROTOCOL_CHAT_COMPLETIONS = "openai-completions";
    public static final String PROTOCOL_RESPONSES = "openai-responses";

    private static final Pattern HEADER_NAME = Pattern.compile("^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$");
    private static final Set<String> RESERVED_HEADERS = Set.of(
            "authorization", "proxy-authorization", "cookie", "set-cookie", "host",
            "content-length", "transfer-encoding", "connection", "upgrade", "expect");
    private static final int MAX_HEADERS = 20;
    private static final int MAX_HEADER_VALUE_LENGTH = 1024;

    private ModelUpstreamPolicy() {}

    public static String protocol(Map<String, Object> endpointPolicy) {
        Object raw = endpointPolicy == null ? null : endpointPolicy.get("protocol");
        if (raw == null || raw.toString().isBlank()) return PROTOCOL_CHAT_COMPLETIONS;
        String value = raw.toString().trim().toLowerCase(Locale.ROOT);
        return switch (value) {
            case "openai-completions", "openai-chat-completions", "chat-completions" -> PROTOCOL_CHAT_COMPLETIONS;
            case "openai-responses", "responses" -> PROTOCOL_RESPONSES;
            default -> throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.protocol 仅支持 openai-completions 或 openai-responses");
        };
    }

    public static Map<String, String> headers(Map<String, Object> endpointPolicy) {
        Object raw = endpointPolicy == null ? null : endpointPolicy.get("headers");
        if (raw == null) return Map.of();
        if (!(raw instanceof Map<?, ?> map)) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.headers 必须是字符串键值对象");
        }
        if (map.size() > MAX_HEADERS) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.headers 最多允许 " + MAX_HEADERS + " 项");
        }
        LinkedHashMap<String, String> headers = new LinkedHashMap<>();
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            if (!(entry.getKey() instanceof String name) || !(entry.getValue() instanceof String value)) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.headers 的键和值必须是字符串");
            }
            if (!HEADER_NAME.matcher(name).matches()) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.headers 包含非法请求头名称");
            }
            if (RESERVED_HEADERS.contains(name.toLowerCase(Locale.ROOT))) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.headers 不允许覆盖受保护请求头: " + name);
            }
            if (value.isBlank() || value.length() > MAX_HEADER_VALUE_LENGTH
                    || value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0 || value.indexOf('\0') >= 0) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.headers 包含非法请求头值");
            }
            headers.put(name, value);
        }
        return Map.copyOf(headers);
    }

    public static void validate(Map<String, Object> endpointPolicy) {
        protocol(endpointPolicy);
        headers(endpointPolicy);
    }
}
