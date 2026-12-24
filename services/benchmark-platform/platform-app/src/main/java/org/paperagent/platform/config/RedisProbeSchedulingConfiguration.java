package org.paperagent.platform.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Enables the lightweight Redis coordination probe tick; no business path depends on it. */
@Configuration
@EnableScheduling
public class RedisProbeSchedulingConfiguration {
}
