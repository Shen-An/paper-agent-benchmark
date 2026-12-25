package org.paperagent.platform.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.paperagent.platform.web.ProblemJsonWriter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * R07 authorization boundary. Real session/device/CSRF authentication is delivered by R08.
 * Admin endpoints fail closed unless the explicit local development header adapter is enabled.
 */
@Component
public class AdminAuthorizer {
    private final ProblemJsonWriter problemWriter;
    private final boolean devHeaderAuthEnabled;

    public AdminAuthorizer(ProblemJsonWriter problemWriter,
                           @Value("${paper-agent.security.dev-header-auth-enabled:false}") boolean devHeaderAuthEnabled) {
        this.problemWriter = problemWriter;
        this.devHeaderAuthEnabled = devHeaderAuthEnabled;
    }

    public boolean authorize(HttpServletRequest request, HttpServletResponse response) throws IOException {
        String authorization = request.getHeader("Authorization");
        if (authorization != null && authorization.regionMatches(true, 0, "Bearer rsitok.", 0, 14)) {
            problemWriter.write(response, 403, "FORBIDDEN", "无权访问", "RSI 内部令牌不能访问管理接口");
            return false;
        }
        if (!devHeaderAuthEnabled) {
            problemWriter.write(response, 401, "UNAUTHENTICATED", "需要登录", "真实登录尚未接入，管理接口默认拒绝访问");
            return false;
        }
        String user = request.getHeader("X-Paper-Agent-User");
        String role = request.getHeader("X-Paper-Agent-Role");
        if (user == null || user.isBlank()) {
            problemWriter.write(response, 401, "UNAUTHENTICATED", "需要登录", "管理接口需要认证");
            return false;
        }
        if (!"ADMIN".equalsIgnoreCase(role)) {
            problemWriter.write(response, 403, "FORBIDDEN", "无权访问", "当前账户不是管理员");
            return false;
        }
        return true;
    }
}
