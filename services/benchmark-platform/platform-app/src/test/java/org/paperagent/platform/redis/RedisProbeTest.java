package org.paperagent.platform.redis;

import java.net.ServerSocket;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceClientConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

class RedisProbeTest {
    @Test
    void probeAndNotifierDegradeWithoutThrowingWhenRedisIsUnreachable() throws Exception {
        int unusedPort;
        try (ServerSocket socket = new ServerSocket(0)) {
            unusedPort = socket.getLocalPort();
        }
        RedisStandaloneConfiguration standalone = new RedisStandaloneConfiguration("127.0.0.1", unusedPort);
        LettuceClientConfiguration clientConfig = LettuceClientConfiguration.builder()
                .commandTimeout(Duration.ofMillis(300)).build();
        LettuceConnectionFactory factory = new LettuceConnectionFactory(standalone, clientConfig);
        factory.afterPropertiesSet();
        factory.start();
        try {
            StringRedisTemplate template = new StringRedisTemplate(factory);
            template.afterPropertiesSet();
            RedisCoordinationProbe probe = new RedisCoordinationProbe(template, true);
            assertThat(probe.ping()).isFalse();
            assertThat(probe.isAvailable()).isFalse();
            assertThat(probe.probe()).isFalse();
            assertThat(probe.isAvailable()).isFalse();
            assertThat(probe.lastFailureAt()).isNotNull();
            assertThat(probe.consecutiveFailures()).isGreaterThanOrEqualTo(2);
            probe.scheduledProbe();
            assertThat(probe.consecutiveFailures()).isGreaterThanOrEqualTo(3);

            RedisLeaseNotifier notifier = new RedisLeaseNotifier(template, new ObjectMapper());
            assertThat(notifier.notifyRun("run-1", "QUEUED")).isFalse();
            assertThat(notifier.publish(RedisLeaseNotifier.CHANNEL_RUN_WAKEUP, "wake")).isFalse();
            assertThat(notifier.publish(" ", "wake")).isFalse();
            assertThat(notifier.notifyRun(null, "QUEUED")).isFalse();

            RedisCoordinationProbe disabled = new RedisCoordinationProbe(template, false);
            disabled.scheduledProbe();
            assertThat(disabled.lastFailureAt()).isNull();
            assertThat(disabled.lastSuccessAt()).isNull();
        } finally {
            factory.destroy();
        }
    }
}
