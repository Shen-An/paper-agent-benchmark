package org.paperagent.platform.web;

import tools.jackson.databind.ObjectMapper;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.service.CanonicalJson;
import org.springframework.beans.factory.annotation.Autowired;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(classes = BenchmarkPlatformApplication.class)
@ActiveProfiles("test")
class PlatformApiTest {
    private static final KeyPair TEST_KEY = generateTestKey();

    @DynamicPropertySource
    static void releaseKey(DynamicPropertyRegistry registry) {
        registry.add("paper-agent.signing.public-keys.release-key-2026",
                () -> Base64.getEncoder().encodeToString(TEST_KEY.getPublic().getEncoded()));
    }

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    MockMvc mvc;

    @BeforeEach
    void cleanUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    @Test
    void adminRequiresAuthenticationAndRole() throws Exception {
        mvc.perform(get("/api/v1/admin/model-deployments"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentType(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("UNAUTHENTICATED"));
        mvc.perform(get("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", "researcher-li")
                        .header("X-Paper-Agent-Role", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void createsImmutableModelDeploymentSnapshotWithUnpinnedRisk() throws Exception {
        String body = """
                {"id":"md-test-unpinned","modelMode":"LOCAL_ENDPOINT","provider":"local","modelId":"local-test",
                 "displayName":"Test Model","revisionLabel":"UNPINNED","enabled":true,
                 "parameters":{"temperature":0},"endpointPolicy":{"loopback":true,"baseUrl":"http://127.0.0.1:11434/v1"}}
                """;
        mvc.perform(post("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated())
                                .andExpect(jsonPath("$.id").value("md-test-unpinned"))
                .andExpect(jsonPath("$.revisionStatus").value("UNPINNED"))
                .andExpect(jsonPath("$.modelFingerprint", org.hamcrest.Matchers.matchesPattern("[0-9a-f]{64}")));

        mvc.perform(get("/api/v1/admin/model-deployments/md-test-unpinned")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.revisionStatus").value("UNPINNED"));

        mvc.perform(post("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_DEPLOYMENT_ALREADY_EXISTS"));
    }

    @Test
    void verifiesEs384ReleaseManifestAndRejectsTampering() throws Exception {
        KeyPair keyPair = TEST_KEY;
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", "paper-agent@0.4.3-test");
        manifest.put("version", "0.4.3-test");
        manifest.put("bundleDigest", "a".repeat(64));
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", new String[]{"paper-qa"});
        manifest.put("contractVersion", "1.0");
        manifest.put("compatibility", Map.of("dsh", ">=0.2.2-rc.5"));
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        String signature = sign(keyPair, canonical);
        Map<String, Object> request = Map.of("manifest", manifest, "signature", signature);

        String response = mvc.perform(post("/api/v1/admin/agents/paper-agent/releases")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(request)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.releaseId").value("paper-agent@0.4.3-test"))
                .andReturn().getResponse().getContentAsString();
        assertThat(response).contains("paper-agent@0.4.3-test");

        // Select the new release and verify public catalog exposes capabilities only.
        mvc.perform(put("/api/v1/admin/agents/paper-agent/active-release")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"releaseId\":\"paper-agent@0.4.3-test\",\"reason\":\"test\"}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/v1/agents"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].agentKey").value("paper-agent"))
                .andExpect(jsonPath("$.items[0].activeRelease").value("0.4.3-test"));

        // Tampered manifest must not be stored.
        Map<String, Object> tampered = new LinkedHashMap<>(manifest);
        tampered.put("bundleDigest", "c".repeat(64));
        mvc.perform(post("/api/v1/admin/agents/paper-agent/releases")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsString(Map.of("manifest", tampered, "signature", signature))))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_RELEASE_SIGNATURE"));
    }

    @Test
    void availabilityHidesPublicAgentAndCanRestoreIt() throws Exception {
        mvc.perform(put("/api/v1/admin/agents/paper-agent/availability")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":false,\"reason\":\"维护\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(false));
        mvc.perform(get("/api/v1/agents")).andExpect(status().isOk()).andExpect(jsonPath("$.items").isEmpty());
        mvc.perform(put("/api/v1/admin/agents/paper-agent/availability")
                        .header("X-Paper-Agent-User", "admin")
                        .header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":true}"))
                .andExpect(status().isOk());
    }

    private static KeyPair generateTestKey() {
        try { return generateP384(); }
        catch (Exception ex) { throw new ExceptionInInitializerError(ex); }
    }

    private static KeyPair generateP384() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp384r1"));
        return generator.generateKeyPair();
    }

    private static String sign(KeyPair pair, String canonical) throws Exception {
        Signature signer = Signature.getInstance("SHA384withECDSAinP1363Format");
        signer.initSign(pair.getPrivate());
        signer.update(canonical.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(signer.sign());
    }
}
