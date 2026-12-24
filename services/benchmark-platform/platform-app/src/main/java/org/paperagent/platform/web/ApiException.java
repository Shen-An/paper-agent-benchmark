package org.paperagent.platform.web;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

public class ApiException extends RuntimeException {
    private final int status;
    private final String code;
    private final Map<String, Object> extensions;

    public ApiException(int status, String code, String message) {
        this(status, code, message, Map.of());
    }

    public ApiException(int status, String code, String message, Map<String, Object> extensions) {
        super(message);
        this.status = status;
        this.code = code;
        this.extensions = extensions == null || extensions.isEmpty()
                ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(extensions));
    }

    public int status() { return status; }
    public String code() { return code; }
    public Map<String, Object> extensions() { return extensions; }
}
