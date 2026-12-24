package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

class RuntimeProfileSupportTest {
    private static Map<String, Object> defaults() {
        Map<String, Object> profile = new LinkedHashMap<>();
        profile.put("dshVersion", "0.2.2-rc.5");
        profile.put("cpus", 4.0);
        profile.put("memoryMb", 4096);
        profile.put("wallTimeoutSeconds", 600);
        profile.put("toolPolicyVersion", "restricted-tools-v1");
        profile.put("networkPolicy", "ISOLATED");
        profile.put("sandboxMaxConcurrent", 2);
        return profile;
    }

    @Test
    void keyOrderExplicitDefaultsAndTimeoutShapeDoNotChangeDigest() {
        String baseline = RuntimeProfileSupport.runtimeProfileDigest(null);
        assertThat(baseline).hasSize(64).matches("[0-9a-f]{64}");
        assertThat(RuntimeProfileSupport.runtimeProfileDigest(defaults())).isEqualTo(baseline);

        Map<String, Object> reordered = new LinkedHashMap<>();
        reordered.put("sandboxMaxConcurrent", 2);
        reordered.put("networkPolicy", "isolated");
        reordered.put("toolPolicyVersion", "restricted-tools-v1");
        reordered.put("wallTimeoutSeconds", Map.of("default", 600));
        reordered.put("memoryMb", 4096.0);
        reordered.put("cpus", 4);
        reordered.put("dshVersion", "0.2.2-rc.5");
        assertThat(RuntimeProfileSupport.runtimeProfileDigest(reordered)).isEqualTo(baseline);
        assertThat(RuntimeProfileSupport.normalize(null)).containsKey("wallTimeoutSeconds");
    }

    @Test
    void changingAnyDimensionChangesDigest() {
        String baseline = RuntimeProfileSupport.runtimeProfileDigest(null);
        for (String field : new String[]{"cpus", "memoryMb", "wallTimeoutSeconds", "toolPolicyVersion"}) {
            Map<String, Object> changed = defaults();
            switch (field) {
                case "cpus" -> changed.put("cpus", 2.0);
                case "memoryMb" -> changed.put("memoryMb", 8192);
                case "wallTimeoutSeconds" -> changed.put("wallTimeoutSeconds", 900);
                case "toolPolicyVersion" -> changed.put("toolPolicyVersion", "restricted-tools-v2-test");
            }
            assertThat(RuntimeProfileSupport.runtimeProfileDigest(changed))
                    .as("field=%s", field).isNotEqualTo(baseline);
        }
    }

    @Test
    void rejectsOutOfBoundsProfileValues() {
        for (Map<String, Object> bad : new Map[]{
                with("cpus", 5.0),
                with("cpus", 0),
                with("memoryMb", 16384),
                with("memoryMb", 128),
                with("wallTimeoutSeconds", 10),
                with("wallTimeoutSeconds", 2000),
                with("sandboxMaxConcurrent", 9),
                with("networkPolicy", "PUBLIC"),
                with("toolPolicyVersion", "bad version!")}) {
            assertThatThrownBy(() -> RuntimeProfileSupport.runtimeProfileDigest(bad))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.httpStatus()).isEqualTo(422);
                        assertThat(mce.code()).isEqualTo("INVALID_RUNTIME_PROFILE");
                    });
        }
        assertThatThrownBy(() -> RuntimeProfileSupport.normalize(defaults(), 2.0, 8192))
                .isInstanceOf(ModelChannelException.class);
    }

    @Test
    void resolvesWallTimeoutByCaseTypeAndEvaluatorVersion() {
        Map<String, Object> profile = defaults();
        profile.put("wallTimeoutSeconds", Map.of("default", 600, "byCaseType", Map.of("QA", 300, "TASK", 900)));
        assertThat(RuntimeProfileSupport.resolveWallTimeoutSeconds(profile, "QA")).isEqualTo(300);
        assertThat(RuntimeProfileSupport.resolveWallTimeoutSeconds(profile, "TASK")).isEqualTo(900);
        assertThat(RuntimeProfileSupport.resolveWallTimeoutSeconds(profile, "UNKNOWN")).isEqualTo(600);
        assertThat(RuntimeProfileSupport.resolveWallTimeoutSeconds(null, "QA")).isEqualTo(600);
        assertThat(RuntimeProfileSupport.evaluatorVersionId(null)).isEqualTo("rules-v1");
        assertThat(RuntimeProfileSupport.evaluatorVersionId(" ")).isEqualTo("rules-v1");
        assertThat(RuntimeProfileSupport.evaluatorVersionId(" rules-v1 ")).isEqualTo("rules-v1");
        assertThatThrownBy(() -> RuntimeProfileSupport.evaluatorVersionId("llm-judge"))
                .isInstanceOf(ModelChannelException.class)
                .satisfies(ex -> {
                    ModelChannelException mce = (ModelChannelException) ex;
                    assertThat(mce.httpStatus()).isEqualTo(422);
                    assertThat(mce.code()).isEqualTo("INVALID_EVALUATOR_VERSION");
                });
    }

    private static Map<String, Object> with(String key, Object value) {
        Map<String, Object> profile = defaults();
        profile.put(key, value);
        return profile;
    }
}
