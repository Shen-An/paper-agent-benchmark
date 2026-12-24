package org.paperagent.model;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;

public record ModelCompletionRequest(
        ModelSnapshot modelDeployment,
        List<Map<String, Object>> messages,
        String idempotencyKey,
        Set<String> allowedHosts,
        Duration timeout,
        Object tools,
        Object toolChoice
) {
    public ModelCompletionRequest(ModelSnapshot modelDeployment,
                                  List<Map<String, Object>> messages,
                                  String idempotencyKey) {
        this(modelDeployment, messages, idempotencyKey, Set.of(), null, null, null);
    }
}
