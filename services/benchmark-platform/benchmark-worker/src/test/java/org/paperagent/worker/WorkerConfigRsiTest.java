package org.paperagent.worker;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkerConfigRsiTest {
    @Test
    void claimPurposesAndPrefixParsingFollowIsolationRules() {
        assertThat(WorkerConfig.parsePurposes(null)).containsExactly("REGRESSION");
        assertThat(WorkerConfig.parsePurposes("   ")).containsExactly("REGRESSION");
        assertThat(WorkerConfig.parsePurposes("RSI_TRAIN, RSI_VAL,RSI_TRAIN,RSI_TEST"))
                .containsExactly("RSI_TRAIN", "RSI_VAL", "RSI_TEST");
        assertThat(WorkerConfig.parseExecutionIdPrefix("ex-rsi-")).isEqualTo("ex-rsi-");
        assertThat(WorkerConfig.parseExecutionIdPrefix(null)).isEqualTo("ex-");
        assertThatThrownBy(() -> WorkerConfig.parseExecutionIdPrefix("BAD!"))
                .isInstanceOf(IllegalArgumentException.class);

        Map<String, String> env = new HashMap<>();
        env.put("PAPER_AGENT_PLATFORM_URL", "http://platform-app:8080");
        env.put("PAPER_AGENT_WORKER_TOKEN", "tok");
        env.put("WORKER_CLAIM_PURPOSES", "RSI_TRAIN,RSI_VAL,RSI_TEST");
        env.put("WORKER_EXECUTION_ID_PREFIX", "ex-rsi-");
        WorkerConfig cfg = WorkerConfig.from(env::get);
        assertThat(cfg.claimPurposes()).containsExactly("RSI_TRAIN", "RSI_VAL", "RSI_TEST");
        assertThat(cfg.executionIdPrefix()).isEqualTo("ex-rsi-");
        assertThat(cfg.orphanCleanupEnabled()).isTrue();

        WorkerConfig defaultCfg = WorkerConfig.from(k -> null);
        assertThat(defaultCfg.claimPurposes()).containsExactly("REGRESSION");
        assertThat(defaultCfg.executionIdPrefix()).isEqualTo("ex-");
    }
}
