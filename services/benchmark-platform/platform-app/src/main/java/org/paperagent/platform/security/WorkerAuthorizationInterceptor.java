package org.paperagent.platform.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.paperagent.platform.web.ProblemJsonWriter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * Authorization boundary for /internal/v1/executor/**. Requires
 * "Authorization: Bearer <paper-agent.worker.token>"; never accepts dev identity headers.
 * When no worker token is configured the internal API is disabled (503 WORKER_API_DISABLED).
 */
@Component
public class WorkerAuthorizationInterceptor implements HandlerInterceptor {
    private final ProblemJsonWriter problemWriter;
    private final String workerToken;

    public WorkerAuthorizationInterceptor(ProblemJsonWriter problemWriter,
                                         @Value("${paper-agent.worker.token:}") String workerToken) {
        this.problemWriter = problemWriter;
        this.workerToken = workerToken == null ? "" : workerToken.trim();
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (workerToken.isEmpty()) {
            problemWriter.write(response, 503, "WORKER_API_DISABLED", "Worker 接口未启用",
                    "未配置 Worker 访问令牌，内部执行器接口已关闭");
            return false;
        }
        String authorization = request.getHeader("Authorization");
        byte[] expected = ("Bearer " + workerToken).getBytes(StandardCharsets.UTF_8);
        byte[] actual = authorization == null ? new byte[0] : authorization.getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(expected, actual)) {
            problemWriter.write(response, 401, "UNAUTHENTICATED", "需要有效的 Worker 凭证",
                    "内部执行器接口需要 Authorization: Bearer <worker token>");
            return false;
        }
        return true;
    }
}
