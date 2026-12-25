package org.paperagent.platform.security;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.paperagent.platform.web.ApiException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Headerless-JWS style HMAC-SHA256 token for /internal/v1/rsi/** (R04 / 009).
 * Format: rsitok.<base64url(payloadJson)>.<base64url(hmacSha256(payloadSegmentAscii))>
 * Payload: {"experimentId": "...", "role": "RSI_RUNNER"|"RSI_OPTIMIZER", "exp": epochSeconds, "jti": "uuid"}.
 * Shared with R06 rsi-runner local issuance; tokens are never stored or logged.
 */
@Component
public class RsiTokenService {
    public static final String TOKEN_PREFIX = "rsitok.";
    public static final String ROLE_RUNNER = "RSI_RUNNER";
    public static final String ROLE_OPTIMIZER = "RSI_OPTIMIZER";
    public static final Set<String> ROLES = Set.of(ROLE_RUNNER, ROLE_OPTIMIZER);

    private final ObjectMapper mapper;
    private final Clock clock;
    private final String secret;

    public RsiTokenService(ObjectMapper mapper, Clock clock,
                           @Value("${paper-agent.rsi.token-secret:}") String tokenSecret) {
        this.mapper = mapper;
        this.clock = clock;
        this.secret = tokenSecret == null ? "" : tokenSecret.trim();
    }

    public boolean enabled() {
        return !secret.isEmpty();
    }

    public record RsiAuth(String experimentId, String role, String jti, long exp) {}

    public record IssuedToken(String token, String role, String experimentId, String expiresAt, long expiresAtEpoch, String jti) {}

    public IssuedToken issue(String experimentId, String role, int ttlSeconds) {
        if (!enabled()) {
            throw new ApiException(503, "RSI_TOKEN_AUTH_DISABLED",
                    "未配置 paper-agent.rsi.token-secret，RSI 令牌签发与内部接口已关闭");
        }
        if (experimentId == null || experimentId.isBlank()) {
            throw new ApiException(422, "INVALID_RSI_TOKEN_REQUEST", "experimentId 必填");
        }
        if (role == null || !ROLES.contains(role)) {
            throw new ApiException(422, "INVALID_RSI_TOKEN_ROLE", "role 仅允许 RSI_RUNNER 或 RSI_OPTIMIZER");
        }
        if (ttlSeconds < 1 || ttlSeconds > 86400) {
            throw new ApiException(422, "INVALID_RSI_TOKEN_TTL", "ttlSeconds 必须在 1 到 86400 之间");
        }
        long now = clock.instant().getEpochSecond();
        long exp = now + ttlSeconds;
        String jti = UUID.randomUUID().toString();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("experimentId", experimentId);
        payload.put("role", role);
        payload.put("exp", exp);
        payload.put("jti", jti);
        try {
            String payloadJson = mapper.writeValueAsString(payload);
            String payloadSegment = Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(payloadJson.getBytes(StandardCharsets.UTF_8));
            String signature = Base64.getUrlEncoder().withoutPadding().encodeToString(hmac(payloadSegment));
            String token = TOKEN_PREFIX + payloadSegment + "." + signature;
            return new IssuedToken(token, role, experimentId, Instant.ofEpochSecond(exp).toString(), exp, jti);
        } catch (Exception ex) {
            throw new ApiException(500, "INTERNAL_ERROR", "RSI 令牌签发失败");
        }
    }

    /** Verifies format, signature, payload shape and expiry; throws 401 UNAUTHENTICATED on any failure. */
    public RsiAuth verify(String token) {
        if (!enabled()) {
            throw new ApiException(503, "RSI_TOKEN_AUTH_DISABLED",
                    "未配置 paper-agent.rsi.token-secret，RSI 内部接口已关闭");
        }
        if (token == null || !token.startsWith(TOKEN_PREFIX)) {
            throw unauthenticated("内部 RSI 接口需要 Authorization: Bearer <rsitok...>");
        }
        String rest = token.substring(TOKEN_PREFIX.length());
        int dot = rest.indexOf('.');
        if (dot <= 0 || dot == rest.length() - 1 || rest.indexOf('.', dot + 1) >= 0) {
            throw unauthenticated("RSI 令牌格式非法");
        }
        String payloadSegment = rest.substring(0, dot);
        String signatureSegment = rest.substring(dot + 1);
        byte[] provided;
        try {
            provided = Base64.getUrlDecoder().decode(signatureSegment);
        } catch (IllegalArgumentException ex) {
            throw unauthenticated("RSI 令牌签名编码非法");
        }
        byte[] expected = hmac(payloadSegment);
        if (!MessageDigest.isEqual(expected, provided)) {
            throw unauthenticated("RSI 令牌签名无效");
        }
        try {
            byte[] payloadBytes = Base64.getUrlDecoder().decode(payloadSegment);
            JsonNode node = mapper.readTree(new String(payloadBytes, StandardCharsets.UTF_8));
            if (node == null || !node.isObject()) throw new IllegalArgumentException("not object");
            String experimentId = node.path("experimentId").isString() ? node.path("experimentId").asText() : null;
            String role = node.path("role").isString() ? node.path("role").asText() : null;
            String jti = node.path("jti").isString() ? node.path("jti").asText() : null;
            if (experimentId == null || experimentId.isBlank() || role == null || !ROLES.contains(role)
                    || jti == null || jti.isBlank() || !node.path("exp").isNumber()) {
                throw new IllegalArgumentException("payload invalid");
            }
            long exp = node.path("exp").asLong();
            long now = clock.instant().getEpochSecond();
            if (exp <= now) {
                throw unauthenticated("RSI 令牌已过期");
            }
            return new RsiAuth(experimentId, role, jti, exp);
        } catch (ApiException ex) {
            throw ex;
        } catch (Exception ex) {
            throw unauthenticated("RSI 令牌载荷非法");
        }
    }

    private byte[] hmac(String payloadSegment) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(payloadSegment.getBytes(StandardCharsets.US_ASCII));
        } catch (Exception ex) {
            throw new IllegalStateException("HmacSHA256 unavailable", ex);
        }
    }

    private static ApiException unauthenticated(String detail) {
        return new ApiException(401, "UNAUTHENTICATED", detail);
    }
}
