package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ModelFingerprintTest {
    private static ModelSnapshot snapshot(String fingerprint, String revisionLabel,
                                          String revisionStatus, Map<String, Object> parameters) {
        return new ModelSnapshot("md-1", "Local", "local", "local-test", "LOCAL_ENDPOINT",
                revisionLabel, revisionStatus, fingerprint, parameters,
                Map.of("baseUrl", "http://127.0.0.1:18099/v1"), true);
    }

    @Test
    void unpinnedAndPinnedFingerprintsAreAlwaysNonEmpty64Hex() {
        String unpinned = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "my-alias",
                null, Map.of("temperature", 0), Map.of("baseUrl", "http://model-stub:18099/v1"));
        String pinned = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "my-alias",
                "stub-v1", Map.of("temperature", 0), Map.of("baseUrl", "http://model-stub:18099/v1"));
        assertThat(unpinned).hasSize(64).matches("[0-9a-f]{64}");
        assertThat(pinned).hasSize(64).matches("[0-9a-f]{64}");
        assertThat(unpinned).isNotEqualTo(pinned);
        assertThat(snapshot(unpinned, null, "UNPINNED", Map.of("temperature", 0)).revisionLabel())
                .isEqualTo("UNPINNED");
    }

    @Test
    void identicalConfigurationYieldsSameFingerprintAndParameterChangeAltersIt() {
        String a = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "my-alias", "UNPINNED",
                Map.of("temperature", 0.2), Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        String b = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "my-alias", null,
                Map.of("temperature", 0.2), Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        String c = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "my-alias", "UNPINNED",
                Map.of("temperature", 0.5), Map.of("baseUrl", "http://127.0.0.1:18099/v1"));
        assertThat(a).isEqualTo(b);
        assertThat(a).isNotEqualTo(c);
    }

    @Test
    void snapshotCopiesMapsDefensivelyAndAttributionHasSevenKeysInOrder() {
        Map<String, Object> params = new HashMap<>();
        params.put("temperature", 0.2);
        Map<String, Object> policy = new HashMap<>();
        policy.put("baseUrl", "http://127.0.0.1:18099/v1");
        String fp = ModelFingerprint.compute("LOCAL_ENDPOINT", "local", "local-test",
                "UNPINNED", params, policy);
        ModelSnapshot snap = snapshot(fp, "UNPINNED", "UNPINNED", params);
        ModelSnapshot snap2 = new ModelSnapshot("md-1", "Local", "local", "local-test",
                "LOCAL_ENDPOINT", "UNPINNED", "UNPINNED", fp, params, policy, true);
        params.put("temperature", 1.5);
        policy.put("baseUrl", "file:///etc/passwd");
        assertThat(snap.parameters()).containsEntry("temperature", 0.2);
        assertThat(snap2.endpointPolicy()).containsEntry("baseUrl", "http://127.0.0.1:18099/v1");
        assertThatThrownBy(() -> snap2.parameters().put("x", 1))
                .isInstanceOf(UnsupportedOperationException.class);
        assertThat(snap2.baseUrl()).isEqualTo("http://127.0.0.1:18099/v1");
        assertThat(snap2.modelDeploymentId()).isEqualTo("md-1");
        assertThat(snap2.attribution().keySet()).containsExactly(
                "modelDeploymentId", "modelMode", "modelProvider", "modelId",
                "revisionLabel", "revisionStatus", "modelFingerprint");
        assertThat(snap2.attribution()).containsEntry("modelFingerprint", fp);
    }

    @Test
    void modelModeWhitelistRejectsFourthEnumAndNull() {
        ModelEndpointValidator.validateModelMode("PLATFORM_GATEWAY");
        ModelEndpointValidator.validateModelMode("LOCAL_ENDPOINT");
        ModelEndpointValidator.validateModelMode("BYOK");
        for (String invalid : new String[]{"TEST_STUB", "", null}) {
            assertThatThrownBy(() -> ModelEndpointValidator.validateModelMode(invalid))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.httpStatus()).isEqualTo(422);
                        assertThat(mce.code()).isEqualTo("INVALID_MODEL_DEPLOYMENT");
                    });
        }
    }
}
