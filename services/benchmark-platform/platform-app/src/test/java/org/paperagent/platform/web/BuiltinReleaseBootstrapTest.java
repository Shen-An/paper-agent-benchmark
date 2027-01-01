package org.paperagent.platform.web;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.bootstrap.PaperAgentReleaseBootstrap;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.AgentSummary;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.service.AgentService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = BenchmarkPlatformApplication.class, properties = {
        "paper-agent.release.bootstrap-enabled=true",
        "spring.datasource.url=jdbc:h2:mem:pa_release_bootstrap;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
})
@ActiveProfiles("test")
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class BuiltinReleaseBootstrapTest {
    private static final String BUNDLE = "1".repeat(64);
    private static final String IMAGE = "2".repeat(64);
    private static final Path METADATA = createMetadata();

    private static Path createMetadata() {
        try {
            Path dir = Files.createTempDirectory("pa-release-bootstrap-");
            Path file = dir.resolve("sandbox-release.json");
            Files.writeString(file, """
                    {"schemaVersion":1,"agentKey":"paper-agent","releaseId":"paper-agent@0.4.0-rc.2",
                     "version":"0.4.0-rc.2","contractVersion":"1.0","capabilities":["QA","CITATION_CHECK","TASK"],
                     "bundleDigest":"%s","evalImageDigest":"%s"}
                    """.formatted(BUNDLE, IMAGE), StandardCharsets.UTF_8);
            return file;
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.release.metadata-file", () -> METADATA.toString());
    }

    @Autowired AgentService agentService;
    @Autowired AgentRepository repository;
    @Autowired PaperAgentReleaseBootstrap bootstrap;

    @Test
    @Order(1)
    void registersAndActivatesBuiltinReleaseFromDeploymentMetadata() {
        AgentSummary agent = agentService.getAdminAgent("paper-agent");
        assertThat(agent.activeReleaseId()).isEqualTo("paper-agent@0.4.0-rc.2");
        AgentRelease release = repository.findRelease("paper-agent@0.4.0-rc.2");
        assertThat(release).isNotNull();
        assertThat(release.signingKeyId()).isEqualTo(PaperAgentReleaseBootstrap.BUILTIN_SIGNING_KEY_ID);
        assertThat(release.bundleDigest()).isEqualTo(BUNDLE);
        assertThat(release.evalImageDigest()).isEqualTo(IMAGE);
        assertThat(release.manifestSha256()).hasSize(64);
        ObjectMapper mapper = new ObjectMapper();
        JsonNode manifest = mapper.readTree(release.manifestJson());
        if (manifest.isString()) manifest = mapper.readTree(manifest.asText());
        assertThat(manifest.path("agentKey").asText()).isEqualTo("paper-agent");
        assertThat(manifest.path("releaseId").asText()).isEqualTo("paper-agent@0.4.0-rc.2");
        assertThat(manifest.path("bundleDigest").asText()).isEqualTo(BUNDLE);
        assertThat(manifest.path("evalImageDigest").asText()).isEqualTo(IMAGE);
        assertThat(manifest.path("capabilities").size()).isEqualTo(3);

        // Idempotent on repeated startup.
        bootstrap.bootstrap();
        assertThat(repository.listReleases("paper-agent")).hasSize(1);
    }

    @Test
    @Order(2)
    void keepsExplicitlySelectedSignedReleaseActive() {
        AgentRelease signed = new AgentRelease("paper-agent@9.9.9-signed", "paper-agent", "9.9.9-signed",
                "{}", "a".repeat(64), BUNDLE, IMAGE, "1.0", "[\"QA\"]", "sig", "release-key-2026",
                "admin", Instant.now(), "test signed release");
        repository.insertRelease(signed);
        repository.setActiveRelease("paper-agent", signed.releaseId());
        bootstrap.bootstrap();
        assertThat(agentService.getAdminAgent("paper-agent").activeReleaseId()).isEqualTo("paper-agent@9.9.9-signed");
    }
}
