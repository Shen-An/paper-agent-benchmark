package org.paperagent.platform.bootstrap;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.service.CanonicalJson;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Registers and activates the built-in paper-agent release from repository/deployment metadata.
 *
 * <p>A fresh checkout therefore has a runnable release without manually calling the ES384
 * registration API. The checked-in descriptor in {@code release/paper-agent-release.json}
 * describes the evaluation image built from this commit; {@code build-image.sh} writes an
 * environment-specific override to the mounted metadata file so rebuilt images keep matching
 * digests. The built-in release is owned by the platform ({@code signingKeyId=builtin}) and
 * never overwrites a signed release or an explicitly selected signed active release.</p>
 */
@Component
public class PaperAgentReleaseBootstrap implements ApplicationRunner {
    public static final String BUILTIN_SIGNING_KEY_ID = "builtin";
    private static final Logger log = LoggerFactory.getLogger(PaperAgentReleaseBootstrap.class);
    private static final String DEFAULT_DESCRIPTOR = "release/paper-agent-release.json";
    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern RELEASE_ID = Pattern.compile("[A-Za-z0-9._@-]{1,64}");
    private static final Pattern VERSION = Pattern.compile("[A-Za-z0-9._-]{1,32}");
    private static final Pattern AGENT_KEY = Pattern.compile("[A-Za-z0-9._-]{1,64}");

    private final AgentRepository repository;
    private final ObjectMapper mapper = new ObjectMapper();
    private final boolean enabled;
    private final String metadataFile;
    private final String configuredAgentKey;

    public PaperAgentReleaseBootstrap(
            AgentRepository repository,
            @Value("${paper-agent.release.bootstrap-enabled:true}") boolean enabled,
            @Value("${paper-agent.release.metadata-file:}") String metadataFile,
            @Value("${paper-agent.release.agent-key:paper-agent}") String configuredAgentKey) {
        this.repository = repository;
        this.enabled = enabled;
        this.metadataFile = metadataFile == null ? "" : metadataFile.trim();
        this.configuredAgentKey = configuredAgentKey == null ? "paper-agent" : configuredAgentKey.trim();
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!enabled) return;
        try {
            bootstrap();
        } catch (RuntimeException ex) {
            log.warn("paper-agent release bootstrap skipped: {}", ex.getMessage());
        }
    }

    /** Synchronous bootstrap entry point, also used by tests. */
    public void bootstrap() {
        Descriptor descriptor = loadDescriptor();
        if (descriptor == null) {
            log.warn("paper-agent release bootstrap skipped: no valid release descriptor");
            return;
        }
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", descriptor.agentKey());
        manifest.put("releaseId", descriptor.releaseId());
        manifest.put("version", descriptor.version());
        manifest.put("bundleDigest", descriptor.bundleDigest());
        manifest.put("evalImageDigest", descriptor.evalImageDigest());
        manifest.put("contractVersion", descriptor.contractVersion());
        manifest.put("signingKeyId", BUILTIN_SIGNING_KEY_ID);
        manifest.put("capabilities", descriptor.capabilities());
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        String sha256 = CanonicalJson.sha256(canonical);
        String capabilitiesJson = mapper.writeValueAsString(descriptor.capabilities());

        AgentRelease existing = repository.findRelease(descriptor.releaseId());
        if (existing != null && !BUILTIN_SIGNING_KEY_ID.equals(existing.signingKeyId())) {
            log.info("paper-agent release {} already registered with signing key {}; keeping it",
                    descriptor.releaseId(), existing.signingKeyId());
            activateIfNeeded(descriptor.agentKey(), descriptor.releaseId());
            return;
        }

        AgentRelease value = new AgentRelease(
                descriptor.releaseId(), descriptor.agentKey(), descriptor.version(), canonical, sha256,
                descriptor.bundleDigest(), descriptor.evalImageDigest(), descriptor.contractVersion(),
                capabilitiesJson, "", BUILTIN_SIGNING_KEY_ID, "system", Instant.now(),
                "Built-in release generated from repository metadata");
        if (existing == null) {
            repository.insertRelease(value);
            log.info("registered built-in paper-agent release {} (bundle={}, image={})",
                    descriptor.releaseId(), descriptor.bundleDigest(), descriptor.evalImageDigest());
        } else if (!sameRelease(existing, value)) {
            repository.updateRelease(value);
            log.info("updated built-in paper-agent release {} to current digests (bundle={}, image={})",
                    descriptor.releaseId(), descriptor.bundleDigest(), descriptor.evalImageDigest());
        }
        activateIfNeeded(descriptor.agentKey(), descriptor.releaseId());
    }

    private void activateIfNeeded(String agentKey, String releaseId) {
        AgentRepository.AgentRecord agent = repository.findAgent(agentKey);
        if (agent == null) {
            repository.insertAgentIfMissing(agentKey, "论文 Agent", "论文阅读、引用核对、实验追溯与写作改进 Agent");
            agent = repository.findAgent(agentKey);
        }
        if (agent == null) return;
        String activeId = agent.activeReleaseId();
        if (activeId == null || activeId.isBlank()) {
            repository.setActiveRelease(agentKey, releaseId);
            log.info("activated built-in paper-agent release {} (no previous active release)", releaseId);
            return;
        }
        AgentRelease active = repository.findRelease(activeId);
        if (active == null) {
            repository.setActiveRelease(agentKey, releaseId);
            log.info("activated built-in paper-agent release {} (previous active release missing)", releaseId);
            return;
        }
        if (BUILTIN_SIGNING_KEY_ID.equals(active.signingKeyId()) && !releaseId.equals(activeId)) {
            repository.setActiveRelease(agentKey, releaseId);
            log.info("switched active built-in paper-agent release {} -> {}", activeId, releaseId);
        }
    }

    private boolean sameRelease(AgentRelease left, AgentRelease right) {
        return left.manifestSha256().equals(right.manifestSha256())
                && left.bundleDigest().equals(right.bundleDigest())
                && left.evalImageDigest().equals(right.evalImageDigest())
                && left.version().equals(right.version())
                && left.contractVersion().equals(right.contractVersion())
                && left.capabilitiesJson().equals(right.capabilitiesJson());
    }

    private Descriptor loadDescriptor() {
        JsonNode base;
        try {
            base = mapper.readTree(new ClassPathResource(DEFAULT_DESCRIPTOR).getContentAsString(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            log.warn("built-in release descriptor {} is unreadable: {}", DEFAULT_DESCRIPTOR, ex.getMessage());
            return null;
        }
        JsonNode override = null;
        if (!metadataFile.isEmpty()) {
            Path path = Path.of(metadataFile);
            if (Files.isRegularFile(path)) {
                try {
                    override = mapper.readTree(Files.readString(path, StandardCharsets.UTF_8));
                } catch (Exception ex) {
                    log.warn("release metadata file {} is unreadable: {}; falling back to built-in descriptor",
                            path, ex.getMessage());
                }
            }
        }
        return parseDescriptor(base, override);
    }

    private Descriptor parseDescriptor(JsonNode base, JsonNode override) {
        String agentKey = fieldText(override, base, "agentKey");
        if (agentKey == null || agentKey.isBlank()) agentKey = configuredAgentKey;
        String releaseId = fieldText(override, base, "releaseId");
        String version = fieldText(override, base, "version");
        String contractVersion = fieldText(override, base, "contractVersion");
        String bundleDigest = fieldText(override, base, "bundleDigest");
        String evalImageDigest = fieldText(override, base, "evalImageDigest");
        if (releaseId == null || !RELEASE_ID.matcher(releaseId).matches()) {
            throw new IllegalArgumentException("releaseId is missing or invalid");
        }
        if (version == null || !VERSION.matcher(version).matches()) {
            throw new IllegalArgumentException("version is missing or invalid");
        }
        if (agentKey == null || !AGENT_KEY.matcher(agentKey).matches()) {
            throw new IllegalArgumentException("agentKey is missing or invalid");
        }
        if (contractVersion == null || contractVersion.isBlank() || contractVersion.length() > 32) {
            throw new IllegalArgumentException("contractVersion is missing or invalid");
        }
        if (bundleDigest == null || !HEX64.matcher(bundleDigest.toLowerCase(Locale.ROOT)).matches()) {
            throw new IllegalArgumentException("bundleDigest must be 64 hex characters");
        }
        if (evalImageDigest == null || !HEX64.matcher(evalImageDigest.toLowerCase(Locale.ROOT)).matches()) {
            throw new IllegalArgumentException("evalImageDigest must be 64 hex characters");
        }
        List<String> capabilities = capabilities(override, base);
        if (capabilities.isEmpty()) {
            throw new IllegalArgumentException("capabilities must contain at least one entry");
        }
        return new Descriptor(agentKey, releaseId, version, contractVersion,
                bundleDigest.toLowerCase(Locale.ROOT), evalImageDigest.toLowerCase(Locale.ROOT), capabilities);
    }

    private static String fieldText(JsonNode primary, JsonNode fallback, String name) {
        for (JsonNode node : new JsonNode[]{primary, fallback}) {
            if (node == null || !node.isObject()) continue;
            JsonNode value = node.get(name);
            if (value != null && value.isString() && !value.asText().isBlank()) return value.asText();
        }
        return null;
    }

    private static List<String> capabilities(JsonNode primary, JsonNode fallback) {
        JsonNode array = null;
        for (JsonNode node : new JsonNode[]{primary, fallback}) {
            if (node == null || !node.isObject()) continue;
            JsonNode candidate = node.get("capabilities");
            if (candidate != null && candidate.isArray()) {
                array = candidate;
                break;
            }
        }
        List<String> result = new ArrayList<>();
        if (array == null) return result;
        for (JsonNode item : array) {
            if (item.isString() && !item.asText().isBlank() && !result.contains(item.asText())) {
                result.add(item.asText());
            }
        }
        return result;
    }

    private record Descriptor(String agentKey, String releaseId, String version, String contractVersion,
                              String bundleDigest, String evalImageDigest, List<String> capabilities) {
    }
}
