package org.paperagent.platform.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.paperagent.platform.web.ApiException;
import org.paperagent.platform.web.ProblemJsonWriter;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * Authorization boundary for /internal/v1/rsi/**.
 * Only a valid non-expired "Authorization: Bearer rsitok..." HMAC token is accepted;
 * X-Paper-Agent-* dev headers and the Worker token are rejected with 401.
 * When no secret is configured the whole internal RSI API is disabled (503 RSI_TOKEN_AUTH_DISABLED).
 */
@Component
public class RsiTokenAuthorizationInterceptor implements HandlerInterceptor {
    public static final String AUTH_ATTRIBUTE = "rsiAuth";
    private final ProblemJsonWriter problemWriter;
    private final RsiTokenService tokens;

    public RsiTokenAuthorizationInterceptor(ProblemJsonWriter problemWriter, RsiTokenService tokens) {
        this.problemWriter = problemWriter;
        this.tokens = tokens;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (!tokens.enabled()) {
            problemWriter.write(response, 503, "RSI_TOKEN_AUTH_DISABLED", "RSI 内部接口未启用",
                    "未配置 RSI 访问令牌密钥，内部 RSI 接口已关闭");
            return false;
        }
        String authorization = request.getHeader("Authorization");
        if (authorization == null || !authorization.startsWith("Bearer ")) {
            problemWriter.write(response, 401, "UNAUTHENTICATED", "需要有效的 RSI 凭证",
                    "内部 RSI 接口需要 Authorization: Bearer <rsitok...>");
            return false;
        }
        String token = authorization.substring("Bearer ".length()).trim();
        try {
            RsiTokenService.RsiAuth auth = tokens.verify(token);
            request.setAttribute(AUTH_ATTRIBUTE, auth);
            return true;
        } catch (ApiException ex) {
            problemWriter.write(response, ex.status(), ex.code(), "需要有效的 RSI 凭证", ex.getMessage());
            return false;
        }
    }
}
