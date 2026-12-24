package org.paperagent.platform.redis;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * Optional Redis pub/sub wake-up notifier for worker coordination (reused by 008).
 * Purely advisory: failures are swallowed and reported as false so callers fall back to
 * polling MySQL; Redis never carries business facts.
 */
@Component
public class RedisLeaseNotifier {
    private static final Logger log = LoggerFactory.getLogger(RedisLeaseNotifier.class);
    public static final String CHANNEL_RUN_WAKEUP = "paper-agent:run:wakeup";

    private final StringRedisTemplate redis;
    private final ObjectMapper mapper;

    public RedisLeaseNotifier(StringRedisTemplate redis, ObjectMapper mapper) {
        this.redis = redis;
        this.mapper = mapper;
    }

    /** Publish a raw message; returns false (never throws) when Redis is unavailable. */
    public boolean publish(String channel, String message) {
        if (channel == null || channel.isBlank()) {
            return false;
        }
        try {
            redis.convertAndSend(channel, message == null ? "" : message);
            return true;
        } catch (RuntimeException ex) {
            log.debug("Redis notification skipped (channel={}): {}", channel, ex.getClass().getSimpleName());
            return false;
        }
    }

    /** Notify workers that a run was queued/canceled so they may wake up; failure means poll MySQL. */
    public boolean notifyRun(String runId, String event) {
        if (runId == null || runId.isBlank()) {
            return false;
        }
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("runId", runId);
            payload.put("event", event == null ? "QUEUED" : event);
            payload.put("ts", Instant.now().toString());
            return publish(CHANNEL_RUN_WAKEUP, mapper.writeValueAsString(payload));
        } catch (RuntimeException ex) {
            log.debug("Redis run notification skipped (runId={}): {}", runId, ex.getClass().getSimpleName());
            return false;
        }
    }
}
