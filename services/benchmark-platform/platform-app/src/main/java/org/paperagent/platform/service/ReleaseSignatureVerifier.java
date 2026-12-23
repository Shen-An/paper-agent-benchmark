package org.paperagent.platform.service;

import tools.jackson.databind.JsonNode;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import org.paperagent.platform.web.ApiException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class ReleaseSignatureVerifier {
    private final Map<String, PublicKey> publicKeys = new LinkedHashMap<>();

    public ReleaseSignatureVerifier(
            @Value("${paper-agent.signing.public-keys.release-key-2026:}") String releaseKey2026) {
        if (releaseKey2026 != null && !releaseKey2026.isBlank()) {
            publicKeys.put("release-key-2026", parseKey(releaseKey2026));
        }
    }

    public void verify(JsonNode manifest, String signature) {
        if (!manifest.isObject()) {
            throw new ApiException(422, "INVALID_RELEASE_MANIFEST", "发布清单必须是 JSON 对象");
        }
        String keyId = manifest.path("signingKeyId").asText("");
        PublicKey key = publicKeys.get(keyId);
        if (key == null) {
            throw new ApiException(422, "UNKNOWN_SIGNING_KEY", "未知的发布签名公钥: " + keyId);
        }
        byte[] raw;
        try {
            raw = Base64.getUrlDecoder().decode(signature == null ? "" : signature);
        } catch (IllegalArgumentException ex) {
            throw invalidSignature();
        }
        if (raw.length != 96) {
            throw invalidSignature();
        }
        try {
            Signature verifier = Signature.getInstance("SHA384withECDSAinP1363Format");
            verifier.initVerify(key);
            verifier.update(CanonicalJson.canonicalize(manifest).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            if (!verifier.verify(raw)) {
                throw invalidSignature();
            }
        } catch (ApiException ex) {
            throw ex;
        } catch (Exception ex) {
            throw invalidSignature();
        }
    }

    private static PublicKey parseKey(String value) {
        try {
            byte[] der;
            if (value.contains("BEGIN PUBLIC KEY")) {
                StringBuilder base64 = new StringBuilder();
                for (String line : value.split("\\R")) {
                    if (!line.contains("BEGIN") && !line.contains("END")) base64.append(line.trim());
                }
                der = Base64.getDecoder().decode(base64.toString());
            } else {
                der = Base64.getDecoder().decode(value.trim());
            }
            return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(der));
        } catch (Exception ex) {
            throw new IllegalStateException("Invalid P-384 release public key", ex);
        }
    }

    private static ApiException invalidSignature() {
        return new ApiException(422, "INVALID_RELEASE_SIGNATURE", "发布清单 ES384 签名无效");
    }
}
