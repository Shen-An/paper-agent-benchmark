package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class ModelEndpointValidatorTest {
    @Test
    void acceptsDefaultAndConfiguredAllowedHosts() {
        for (String url : new String[]{
                "http://127.0.0.1:18099/v1",
                "http://localhost:8080/v1",
                "http://host.docker.internal:11434/v1",
                "https://LOCALHOST/v1"}) {
            assertThatCode(() -> ModelEndpointValidator.validateBaseUrl(url, Set.of()))
                    .doesNotThrowAnyException();
        }
        assertThatCode(() -> ModelEndpointValidator.validateBaseUrl("http://model-stub:18099/v1",
                Set.of("model-stub"))).doesNotThrowAnyException();
        assertThatCode(() -> ModelEndpointValidator.validateBaseUrl("https://8.8.8.8/v1", Set.of()))
                .doesNotThrowAnyException();
        assertThatCode(() -> ModelEndpointValidator.validateBaseUrl("https://198.18.0.207/v1", Set.of()))
                .doesNotThrowAnyException();
        assertThat(ModelEndpointValidator.effectiveAllowedHosts(new java.util.HashSet<>(java.util.Arrays.asList(" Model-Stub ", "", null))))
                .containsExactlyInAnyOrder("127.0.0.1", "localhost", "host.docker.internal", "model-stub");
    }

    @Test
    void rejectsSsrfSchemesSuffixSpoofingAndUserinfo() {
        for (String url : new String[]{
                "file:///etc/passwd",
                "gopher://127.0.0.1:6379/_INFO",
                "ftp://127.0.0.1/a",
                "ws://127.0.0.1/v1",
                "http://api.openai.com/v1",
                "https://10.0.0.1/v1",
                "https://172.16.0.1/v1",
                "https://192.168.1.1/v1",
                "https://169.254.169.254/v1",
                "http://model-stub.evil.com/v1",
                "http://127.0.0.1.evil.com/v1",
                "http://127.0.0.1:password@evil.com/v1",
                "http://model-stub@127.0.0.1:18099@evil.com/v1",
                "http://",
                "   ",
                "not a uri"}) {
            assertThatThrownBy(() -> ModelEndpointValidator.validateBaseUrl(url, Set.of("model-stub")))
                    .as("url=%s", url)
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.httpStatus()).isEqualTo(422);
                        assertThat(mce.code()).isEqualTo("INVALID_MODEL_DEPLOYMENT");
                    });
        }
    }

    @Test
    void requireUsableForCloudRunUsesStableUnavailableCode() {
        ModelSnapshot enabledLocal = snap("LOCAL_ENDPOINT", true, "http://model-stub:18099/v1");
        assertThatCode(() -> ModelEndpointValidator.requireUsableForCloudRun(enabledLocal, Set.of("model-stub")))
                .doesNotThrowAnyException();
        for (ModelSnapshot bad : new ModelSnapshot[]{
                null,
                snap("LOCAL_ENDPOINT", false, "http://model-stub:18099/v1"),
                snap("PLATFORM_GATEWAY", true, "http://model-stub:18099/v1"),
                snap("BYOK", true, "http://model-stub:18099/v1"),
                snap("LOCAL_ENDPOINT", true, "https://10.0.0.1/v1"),
                snap("LOCAL_ENDPOINT", true, "file:///etc/passwd")}) {
            assertThatThrownBy(() -> ModelEndpointValidator.requireUsableForCloudRun(bad, Set.of("model-stub")))
                    .isInstanceOf(ModelChannelException.class)
                    .satisfies(ex -> {
                        ModelChannelException mce = (ModelChannelException) ex;
                        assertThat(mce.httpStatus()).isEqualTo(422);
                        assertThat(mce.code()).isEqualTo("MODEL_DEPLOYMENT_UNAVAILABLE");
                    });
        }
    }

    private static ModelSnapshot snap(String modelMode, boolean enabled, String baseUrl) {
        return new ModelSnapshot("md-1", "Local", "local", "local-test", modelMode,
                "UNPINNED", "UNPINNED", "a".repeat(64), Map.of("temperature", 0),
                baseUrl == null ? Map.of() : Map.of("baseUrl", baseUrl), enabled);
    }
}
