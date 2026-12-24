package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Map;
import org.junit.jupiter.api.Test;

class ComparisonScopeSupportTest {
    @Test
    void sameFiveTupleYieldsStableKeyAndToMapHasExactlyFiveFields() {
        String digest = RuntimeProfileSupport.runtimeProfileDigest(null);
        ComparisonScope scope = ComparisonScopeSupport.scope("paper-agent", "suite-1",
                "md-1", digest, "rules-v1");
        assertThat(scope.toMap().keySet()).containsExactlyInAnyOrder(
                "agentKey", "benchmarkSuiteId", "modelDeploymentId", "runtimeProfileDigest", "evaluatorVersion");
        assertThat(ComparisonScopeSupport.comparisonScopeKey(scope))
                .isEqualTo(ComparisonScopeSupport.comparisonScopeKey("paper-agent", "suite-1", "md-1", digest, "rules-v1"))
                .isEqualTo(ComparisonScopeSupport.comparisonScopeKey(scope.toMap()))
                .hasSize(64)
                .matches("[0-9a-f]{64}");
    }

    @Test
    void changingModelOrRuntimeProfileChangesKey() {
        String digest = RuntimeProfileSupport.runtimeProfileDigest(null);
        String changed = RuntimeProfileSupport.runtimeProfileDigest(Map.of("memoryMb", 8192));
        String base = ComparisonScopeSupport.comparisonScopeKey("paper-agent", "suite-1", "md-1", digest, "rules-v1");
        assertThat(ComparisonScopeSupport.comparisonScopeKey("paper-agent", "suite-1", "md-2", digest, "rules-v1"))
                .isNotEqualTo(base);
        assertThat(ComparisonScopeSupport.comparisonScopeKey("paper-agent", "suite-1", "md-1", changed, "rules-v1"))
                .isNotEqualTo(base);
    }

    @Test
    void rejectsBlankFields() {
        assertThatThrownBy(() -> new ComparisonScope("", "suite", "md", "d", "rules-v1"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
