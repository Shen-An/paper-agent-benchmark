package org.paperagent.platform.redis;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Lightweight, self-degrading Redis coordination probe. Redis is an accelerator and
 * coordination channel, never a source of business truth; every failure is swallowed here
 * and only reflected in diagnostic logs/state so callers keep serving from MySQL.
 */
@Component
public class RedisCoordinationProbe {
    private static final Logger log = LoggerFactory.getLogger(RedisCoordinationProbe.class);
    private static final Duration PROBE_KEY_TTL = Duration.ofSeconds(5);

    private final StringRedisTemplate redis;
    private final boolean probeEnabled;
    private final AtomicBoolean available = new AtomicBoolean(false);
    private final AtomicInteger consecutiveFailures = new AtomicInteger(0);
    private volatile Instant lastSuccessAt;
    private volatile Instant lastFailureAt;

    public RedisCoordinationProbe(StringRedisTemplate redis,
                                  @Value("${paper-agent.redis.probe-enabled:true}") boolean probeEnabled) {
        this.redis = redis;
        this.probeEnabled = probeEnabled;
    }

    /** PING only; never throws. */
    public boolean ping() {
        try {
            String pong = redis.execute((RedisCallback<String>) connection -> connection.ping());
            boolean ok = "PONG".equalsIgnoreCase(pong);
            record(ok, null);
            return ok;
        } catch (RuntimeException ex) {
            record(false, ex);
            return false;
        }
    }

    /**
     * Full probe: PING plus a SET(PX)/GET/DEL round trip on a temporary coordination key.
     * Never throws; returns whether Redis is currently usable.
     */
    public boolean probe() {
        String key = "paper-agent:probe:" + UUID.randomUUID();
        try {
            String pong = redis.execute((RedisCallback<String>) connection -> connection.ping());
            if (!"PONG".equalsIgnoreCase(pong)) {
                record(false, new IllegalStateException("PING returned " + pong));
                return false;
            }
            redis.opsForValue().set(key, "1", PROBE_KEY_TTL);
            String value = redis.opsForValue().get(key);
            redis.delete(key);
            boolean ok = "1".equals(value);
            record(ok, ok ? null : new IllegalStateException("probe key round-trip mismatch"));
            return ok;
        } catch (RuntimeException ex) {
            record(false, ex);
            return false;
        }
    }

    private void record(boolean ok, Throwable failure) {
        if (ok) {
            lastSuccessAt = Instant.now();
            consecutiveFailures.set(0);
            boolean wasDown = !available.getAndSet(true);
            if (wasDown && lastFailureAt != null) {
                log.info("Redis coordination probe RECOVERED: connection usable again");
            } else if (wasDown) {
                log.info("Redis coordination probe UP: PING/PONG and temporary key round-trip succeeded");
            }
        } else {
            lastFailureAt = Instant.now();
            int failures = consecutiveFailures.incrementAndGet();
            boolean wasUp = available.getAndSet(false);
            if (wasUp || failures == 1 || failures % 20 == 0) {
                log.warn("Redis coordination probe DOWN (failures={}): {} - platform business paths continue on MySQL",
                        failures, failure == null ? "unknown" : failure.getClass().getSimpleName());
            }
        }
    }

    @Scheduled(fixedDelayString = "${paper-agent.redis.probe-interval-ms:5000}",
            initialDelayString = "${paper-agent.redis.probe-initial-delay-ms:5000}")
    public void scheduledProbe() {
        if (probeEnabled) {
            probe();
        }
    }

    public boolean isAvailable() { return available.get(); }
    public Instant lastSuccessAt() { return lastSuccessAt; }
    public Instant lastFailureAt() { return lastFailureAt; }
    public int consecutiveFailures() { return consecutiveFailures.get(); }
}
