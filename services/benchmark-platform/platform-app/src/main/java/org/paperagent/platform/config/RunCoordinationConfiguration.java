package org.paperagent.platform.config;

import org.paperagent.platform.service.BenchmarkRunService;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

@Configuration
@EnableScheduling
public class RunCoordinationConfiguration {
    private final BenchmarkRunService service;

    public RunCoordinationConfiguration(BenchmarkRunService service) {
        this.service = service;
    }

    @Scheduled(fixedDelayString = "${paper-agent.run.cancel-fallback-scan-ms:5000}")
    public void sweepCancellingFallbacks() {
        service.sweepCancelFallbacks();
    }
}
