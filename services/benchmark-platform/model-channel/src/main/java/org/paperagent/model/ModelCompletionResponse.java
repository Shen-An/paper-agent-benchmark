package org.paperagent.model;

import java.util.Map;

public record ModelCompletionResponse(
        String content,
        Usage usage,
        Map<String, Object> attribution,
        String rawResponseJson,
        long durationMs
) {
}
