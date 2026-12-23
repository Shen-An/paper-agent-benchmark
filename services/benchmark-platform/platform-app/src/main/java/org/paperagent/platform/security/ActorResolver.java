package org.paperagent.platform.security;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.stereotype.Component;

/** Resolves the business actor for the R07/R08 transition; replaced by session identity in R08. */
@Component
public class ActorResolver {
    public String userId(HttpServletRequest request) {
        String value = request == null ? null : request.getHeader("X-Paper-Agent-User");
        return value == null || value.isBlank() ? "admin" : value.trim();
    }
}
