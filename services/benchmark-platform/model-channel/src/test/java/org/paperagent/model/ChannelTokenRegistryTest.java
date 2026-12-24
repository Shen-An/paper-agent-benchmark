package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;

class ChannelTokenRegistryTest {
    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> now;
        MutableClock(Instant start) { this.now = new AtomicReference<>(start); }
        void advance(Duration duration) { now.updateAndGet(t -> t.plus(duration)); }
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now.get(); }
    }

    private static ModelSnapshot snapshot() {
        return new ModelSnapshot("md-1", "Local", "stub", "frozen-model", "LOCAL_ENDPOINT",
                "stub-v1", "PINNED", "f".repeat(64), Map.of("temperature", 0),
                Map.of("baseUrl", "http://127.0.0.1:18099/v1"), true);
    }

    private static ChannelGrantSpec spec(String executionId, String runId, Duration ttl,
                                         BooleanSupplier activeCheck) {
        return new ChannelGrantSpec(executionId, runId, 1L, snapshot(),
                Set.of("127.0.0.1"), ttl, Duration.ofSeconds(5), activeCheck);
    }

    @Test
    void issuesHighEntropyTokenAndRevokesPreviousForSameExecution() {
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        String first = registry.issue(spec("exec-1", "run-1", Duration.ofMinutes(10), null));
        String second = registry.issue(spec("exec-1", "run-1", Duration.ofMinutes(10), null));
        assertThat(first).hasSize(43).matches("[A-Za-z0-9_-]{43}");
        assertThat(second).isNotEqualTo(first);
        assertThat(registry.findValid(first)).isNull();
        assertThat(registry.findValid(second)).isNotNull();
        registry.revoke(second);
        assertThat(registry.findValid(second)).isNull();
    }

    @Test
    void expiresWithInjectedClockAndCleanup() {
        MutableClock clock = new MutableClock(Instant.parse("2026-12-24T00:00:00Z"));
        ChannelTokenRegistry registry = new ChannelTokenRegistry(clock);
        String token = registry.issue(spec("exec-1", "run-1", Duration.ofMinutes(10), null));
        assertThat(registry.findValid(token)).isNotNull();
        clock.advance(Duration.ofMinutes(11));
        assertThat(registry.findValid(token)).isNull();
        assertThat(registry.cleanupExpired()).isEqualTo(0); // findValid already revoked
    }

    @Test
    void activeCheckFailClosedAndRevokeByRunIdPreservesUsage() {
        AtomicBoolean active = new AtomicBoolean(true);
        ChannelTokenRegistry registry = new ChannelTokenRegistry();
        String token = registry.issue(spec("exec-1", "run-1", Duration.ofMinutes(10),
                active::get));
        ChannelGrant grant = registry.findValid(token);
        assertThat(grant).isNotNull();
        grant.recordSuccess(new Usage(10, 5, 15));
        assertThat(registry.usageByExecutionId("exec-1").calls()).isEqualTo(1);
        active.set(false);
        assertThat(registry.findValid(token)).isNull();
        assertThat(registry.usageByExecutionId("exec-1").totalTokens()).isEqualTo(15);
        assertThat(registry.usageOf(token).calls()).isEqualTo(1);

        String t1 = registry.issue(spec("exec-2", "run-9", Duration.ofMinutes(10), null));
        String t2 = registry.issue(spec("exec-3", "run-9", Duration.ofMinutes(10), null));
        assertThat(registry.revokeByRunId("run-9")).isEqualTo(2);
        assertThat(registry.findValid(t1)).isNull();
        assertThat(registry.findValid(t2)).isNull();

        String t3 = registry.issue(new ChannelGrantSpec("exec-4", "run-10", 1L, snapshot(),
                Set.of(), Duration.ofMinutes(10), Duration.ofSeconds(5),
                () -> { throw new IllegalStateException("lease backend down"); }));
        assertThat(registry.findValid(t3)).isNull(); // fail-closed
    }
}
