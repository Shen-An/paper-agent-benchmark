package org.paperagent.platform.service;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class BenchmarkRunRequestSupportTest {

    @Test
    void normalizesIdempotencyKeyAndRejectsMismatchLengthAndControlChars() {
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey(null, null)).isNull();
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey("  ", "")).isNull();
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey(" k-001 ", " k-001 ")).isEqualTo("k-001");
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey("k-001", null)).isEqualTo("k-001");
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey(null, "k-001")).isEqualTo("k-001");

        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey("a".repeat(128), null))
                .isEqualTo("a".repeat(128));
        assertThat(BenchmarkRunRequestSupport.normalizeIdempotencyKey("a".repeat(1), null)).hasSize(1);

        assertThatThrownBy(() -> BenchmarkRunRequestSupport.normalizeIdempotencyKey("k-1", "k-2"))
                .isInstanceOf(RequestValidationException.class)
                .satisfies(ex -> {
                    RequestValidationException api = (RequestValidationException) ex;
                    assertThat(api.status()).isEqualTo(422);
                    assertThat(api.code()).isEqualTo("IDEMPOTENCY_KEY_MISMATCH");
                });
        assertThatThrownBy(() -> BenchmarkRunRequestSupport.normalizeIdempotencyKey("a".repeat(129), null))
                .isInstanceOf(RequestValidationException.class)
                .satisfies(ex -> assertThat(((RequestValidationException) ex).code()).isEqualTo("INVALID_IDEMPOTENCY_KEY"));
        assertThatThrownBy(() -> BenchmarkRunRequestSupport.normalizeIdempotencyKey("bad\nkey", null))
                .isInstanceOf(RequestValidationException.class);
        assertThatThrownBy(() -> BenchmarkRunRequestSupport.normalizeIdempotencyKey("bad\tkey", null))
                .isInstanceOf(RequestValidationException.class);
    }

    @Test
    void requestDigestIsCanonicalOrderIndependentAndExcludesIdempotencyKey() {
        Map<String, Object> profileA = new LinkedHashMap<>();
        profileA.put("cpus", 4.0);
        profileA.put("dshVersion", "0.2.2-rc.5");
        Map<String, Object> profileB = new LinkedHashMap<>();
        profileB.put("dshVersion", "0.2.2-rc.5");
        profileB.put("cpus", 4.0);

        String base = BenchmarkRunRequestSupport.requestDigest(
                "rel-1", "md-1", "SV-1-v1", "706a2d4", profileA, "rules-v1", "abc");
        assertThat(base).matches("^[0-9a-f]{64}$");
        assertThat(BenchmarkRunRequestSupport.requestDigest(
                "rel-1", "md-1", "SV-1-v1", "706a2d4", profileB, "rules-v1", " abc ")).isEqualTo(base);
        assertThat(BenchmarkRunRequestSupport.requestDigest(
                "rel-1", "md-1", "SV-1-v1", "706a2d4", profileA, "rules-v1", null))
                .isNotEqualTo(base);
        assertThat(BenchmarkRunRequestSupport.requestDigest(
                "rel-1", "md-2", "SV-1-v1", "706a2d4", profileA, "rules-v1", "abc")).isNotEqualTo(base);
        assertThat(BenchmarkRunRequestSupport.requestDigest(
                "rel-1", "md-1", "SV-1-v1", "other-corpus", profileA, "rules-v1", "abc")).isNotEqualTo(base);
        // canonical input contains exactly 7 fields and never idempotencyKey
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("agentReleaseId", "rel-1");
        fields.put("modelDeploymentId", "md-1");
        fields.put("benchmarkSuiteId", "SV-1-v1");
        fields.put("corpusRevisionId", "706a2d4");
        fields.put("runtimeProfile", profileA);
        fields.put("evaluatorVersionId", "rules-v1");
        fields.put("changeDimension", "abc");
        String canonical = BenchmarkRunRequestSupport.canonicalize(
                new tools.jackson.databind.ObjectMapper().valueToTree(fields));
        assertThat(canonical).doesNotContain("idempotencyKey");
        assertThat(BenchmarkRunRequestSupport.sha256Hex(canonical)).isEqualTo(base);
    }
}
