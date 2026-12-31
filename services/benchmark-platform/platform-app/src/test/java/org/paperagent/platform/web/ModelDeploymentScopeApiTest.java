package org.paperagent.platform.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Set;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.paperagent.platform.service.ModelDeploymentService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(classes = BenchmarkPlatformApplication.class)
@ActiveProfiles("test")
class ModelDeploymentScopeApiTest {
    private static final String ADMIN = "ADMIN";
    private static final String USER = "researcher-li";
    private static final String STUB_BASE = "http://model-stub:18099/v1";

    @Autowired WebApplicationContext context;
    @Autowired ObjectMapper mapper;
    @Autowired ModelDeploymentService service;
    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    private org.springframework.test.web.servlet.ResultActions create(String body) throws Exception {
        return mvc.perform(post("/api/v1/admin/model-deployments")
                .header("X-Paper-Agent-User", "admin")
                .header("X-Paper-Agent-Role", ADMIN)
                .contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private org.springframework.test.web.servlet.ResultActions getDeployment(String id) throws Exception {
        return mvc.perform(get("/api/v1/admin/model-deployments/" + id)
                .header("X-Paper-Agent-User", "admin")
                .header("X-Paper-Agent-Role", ADMIN));
    }

    @Test
    void uc01UnpinnedAliasFingerprintAndRiskWarning() throws Exception {
        String a = """
                {"id":"md-uc01-a","modelMode":"LOCAL_ENDPOINT","provider":"local-openai","modelId":"my-alias",
                 "displayName":"本地别名模型","endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"},
                 "parameters":{"temperature":0}}
                """;
        String b = a.replace("md-uc01-a", "md-uc01-b").replace("\"temperature\":0", "\"temperature\":0.3");
        create(a).andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value("md-uc01-a"))
                .andExpect(jsonPath("$.modelDeploymentId").value("md-uc01-a"))
                .andExpect(jsonPath("$.revisionStatus").value("UNPINNED"))
                .andExpect(jsonPath("$.revisionLabel").value("UNPINNED"))
                .andExpect(jsonPath("$.modelFingerprint", Matchers.matchesPattern("[0-9a-f]{64}")))
                .andExpect(jsonPath("$.unpinnedWarning").value(true))
                .andExpect(jsonPath("$.unpinnedWarningMessage").isNotEmpty())
                .andExpect(jsonPath("$.parameters.temperature").value(0))
                .andExpect(jsonPath("$.endpointPolicy.baseUrl").value(STUB_BASE))
                .andExpect(jsonPath("$.createdAt").isString());
        String fpA = mapper.readTree(getDeployment("md-uc01-a").andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString()).get("modelFingerprint").asString();

        create(b).andExpect(status().isCreated())
                .andExpect(jsonPath("$.revisionStatus").value("UNPINNED"))
                .andExpect(jsonPath("$.modelFingerprint", Matchers.matchesPattern("[0-9a-f]{64}")));
        String fpB = mapper.readTree(getDeployment("md-uc01-b").andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString()).get("modelFingerprint").asString();
        assertThat(fpB).isNotEqualTo(fpA);
        assertThat(mapper.readTree(getDeployment("md-uc01-a").andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString()).get("modelFingerprint").asString()).isEqualTo(fpA);

        create(a.replace("LOCAL_ENDPOINT", "TEST_STUB").replace("md-uc01-a", "md-uc01-stub"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
        create(a.replace("\"modelMode\":\"LOCAL_ENDPOINT\",", "").replace("md-uc01-a", "md-uc01-nullmode"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
    }

    @Test
    void rejectsIllegalEndpointPolicyAndAllowsGatewayModeWithoutBaseUrl() throws Exception {
        String base = """
                {"id":"%s","modelMode":"%s","provider":"local-openai","modelId":"m1","endpointPolicy":%s}
                """;
        for (String bad : new String[]{
                "{\"baseUrl\":\"file:///etc/passwd\"}",
                "{\"baseUrl\":\"https://10.0.0.1/v1\"}",
                "{\"baseUrl\":\"http://model-stub.evil.com/v1\"}",
                "{\"loopback\":true}"}) {
            create(String.format(base, "md-uc02-bad-" + Math.abs(bad.hashCode()), "LOCAL_ENDPOINT", bad))
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
        }
        create(String.format(base, "md-uc02-gw", "PLATFORM_GATEWAY", "{}"))
                .andExpect(status().isCreated());
        create(String.format(base, "md-uc02-byok", "BYOK", "{}"))
                .andExpect(status().isCreated());
        create(String.format(base, "md-uc02-gw-file", "PLATFORM_GATEWAY",
                "{\"baseUrl\":\"file:///etc/passwd\"}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
        create(String.format(base, "md-uc02-public", "LOCAL_ENDPOINT",
                "{\"baseUrl\":\"https://8.8.8.8/v1\"}"))
                .andExpect(status().isCreated());
    }

    @Test
    void apiKeyIsWriteOnlyAndCanBeReusedWhenCreatingNewSnapshot() throws Exception {
        String secret = "sk-super-secret-1234";
        String body = """
                {"id":"md-uc06-key-a","modelMode":"LOCAL_ENDPOINT","provider":"openai-compatible","modelId":"m-key",
                 "displayName":"带密钥的模型","endpointPolicy":{"baseUrl":"http://model-stub:18099/v1","apiKey":"%s"}}
                """.formatted(secret);
        String created = create(body).andExpect(status().isCreated())
                .andExpect(jsonPath("$.apiKeyConfigured").value(true))
                .andExpect(jsonPath("$.apiKeyPreview").value("••••1234"))
                .andExpect(jsonPath("$.endpointPolicy.baseUrl").value(STUB_BASE))
                .andExpect(jsonPath("$.endpointPolicy.apiKey").doesNotExist())
                .andReturn().getResponse().getContentAsString();
        assertThat(created).doesNotContain(secret);
        String fetched = getDeployment("md-uc06-key-a").andExpect(status().isOk())
                .andExpect(jsonPath("$.endpointPolicy.apiKey").doesNotExist())
                .andExpect(jsonPath("$.apiKeyConfigured").value(true))
                .andReturn().getResponse().getContentAsString();
        assertThat(fetched).doesNotContain(secret);
        String listed = mvc.perform(get("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", ADMIN))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(listed).doesNotContain(secret).contains("md-uc06-key-a");

        String copy = """
                {"id":"md-uc06-key-b","modelMode":"LOCAL_ENDPOINT","provider":"openai-compatible","modelId":"m-key-2",
                 "displayName":"复用密钥的模型","endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"},
                 "reuseApiKeyFromId":"md-uc06-key-a"}
                """;
        create(copy).andExpect(status().isCreated())
                .andExpect(jsonPath("$.apiKeyConfigured").value(true))
                .andExpect(jsonPath("$.apiKeyPreview").value("••••1234"));
        assertThat(service.get("md-uc06-key-b").endpointPolicyJson()).contains(secret);

        create(copy.replace("md-uc06-key-b", "md-uc06-key-missing").replace("md-uc06-key-a", "md-not-found"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
    }

    @Test
    void acceptsResponsesProtocolWithCodexHeadersAndRejectsUnsafeEndpointPolicies() throws Exception {
        String body = """
                {"id":"md-uc02-responses","modelMode":"LOCAL_ENDPOINT","provider":"agentrouter",
                 "modelId":"deepseek-v4.1-flash","displayName":"AgentRouter Responses",
                 "endpointPolicy":{"baseUrl":"https://agentrouter.org/v1","protocol":"openai-responses",
                   "headers":{"Originator":"codex_cli_rs","User-Agent":"codex_cli_rs/0.50.0","Version":"0.50.0"},
                   "apiKey":"sk-uc02-secret-5678"}}
                """;
        create(body).andExpect(status().isCreated())
                .andExpect(jsonPath("$.endpointPolicy.protocol").value("openai-responses"))
                .andExpect(jsonPath("$.endpointPolicy.headers.Originator").value("codex_cli_rs"))
                .andExpect(jsonPath("$.endpointPolicy.headers['User-Agent']").value("codex_cli_rs/0.50.0"))
                .andExpect(jsonPath("$.endpointPolicy.headers.Version").value("0.50.0"))
                .andExpect(jsonPath("$.endpointPolicy.apiKey").doesNotExist())
                .andExpect(jsonPath("$.apiKeyConfigured").value(true));

        for (String policy : new String[]{
                "{\"baseUrl\":\"https://agentrouter.org/v1\",\"protocol\":\"anthropic-messages\"}",
                "{\"baseUrl\":\"https://agentrouter.org/v1\",\"headers\":{\"Authorization\":\"Bearer forged\"}}",
                "{\"baseUrl\":\"https://agentrouter.org/v1\",\"headers\":{\"X-Test\":\"line1\\r\\nline2\"}}"}) {
            create(String.format("""
                    {"id":"md-uc02-policy-%d","modelMode":"LOCAL_ENDPOINT","provider":"local-openai",
                     "modelId":"m1","endpointPolicy":%s}
                    """, Math.abs(policy.hashCode()), policy))
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
        }
    }

    @Test
    void pinnedSnapshotHasFingerprintNoWarningAndIgnoresSpoofedFingerprint() throws Exception {
        String body = """
                {"id":"md-uc03-pinned","modelMode":"LOCAL_ENDPOINT","provider":"local-openai","modelId":"m1",
                 "revisionLabel":"sha256-abc","fingerprint":"deadbeef",
                 "endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"},"parameters":{"temperature":0}}
                """;
        create(body).andExpect(status().isCreated())
                .andExpect(jsonPath("$.revisionLabel").value("sha256-abc"))
                .andExpect(jsonPath("$.revisionStatus").value("PINNED"))
                .andExpect(jsonPath("$.modelFingerprint", Matchers.matchesPattern("[0-9a-f]{64}")))
                .andExpect(jsonPath("$.modelFingerprint").value(Matchers.not("deadbeef")))
                .andExpect(jsonPath("$.unpinnedWarning").value(false))
                .andExpect(jsonPath("$.unpinnedWarningMessage").doesNotExist());
    }

    @Test
    void snapshotIsImmutableAndUnknownIdReturns404() throws Exception {
        String body = """
                {"id":"md-uc04","modelMode":"LOCAL_ENDPOINT","provider":"local-openai","modelId":"m1",
                 "revisionLabel":"rev-1","endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"}}
                """;
        create(body).andExpect(status().isCreated());
        create(body).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MODEL_DEPLOYMENT_ALREADY_EXISTS"));
        assertThat(mvc.perform(put("/api/v1/admin/model-deployments/md-uc04")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andReturn().getResponse().getStatus()).isNotEqualTo(200);
        assertThat(mvc.perform(patch("/api/v1/admin/model-deployments/md-uc04")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andReturn().getResponse().getStatus()).isNotEqualTo(200);
        getDeployment("md-does-not-exist").andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("MODEL_DEPLOYMENT_NOT_FOUND"));
    }

    @Test
    void adminAuthorizationAndGatewayPrefixRemains404() throws Exception {
        mvc.perform(get("/api/v1/admin/model-deployments"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentType(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("UNAUTHENTICATED"));
        mvc.perform(get("/api/v1/admin/model-deployments")
                        .header("X-Paper-Agent-User", USER).header("X-Paper-Agent-Role", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mvc.perform(get("/api/v1/model-gateway/chat/completions")).andExpect(status().isNotFound());
        mvc.perform(post("/api/v1/model-gateway/chat/completions")
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void requireUsableForCloudRunChecksEnabledModeAndBaseUrl() throws Exception {
        String disabled = """
                {"id":"md-uc05-disabled","modelMode":"LOCAL_ENDPOINT","provider":"local-openai","modelId":"m1",
                 "enabled":false,"endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"}}
                """;
        create(disabled).andExpect(status().isCreated());
        mvc.perform(get("/api/v1/admin/model-deployments?enabled=false")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", ADMIN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.id=='md-uc05-disabled')]").exists());
        getDeployment("md-uc05-disabled").andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(false));

        assertThatThrownBy(() -> service.requireUsableForCloudRun("md-uc05-disabled", Set.of()))
                .isInstanceOf(ApiException.class)
                .satisfies(ex -> assertThat(((ApiException) ex).code()).isEqualTo("MODEL_DEPLOYMENT_UNAVAILABLE"));
        assertThatThrownBy(() -> service.requireUsableForCloudRun("md-uc02-gw", Set.of()))
                .isInstanceOf(ApiException.class)
                .satisfies(ex -> assertThat(((ApiException) ex).code()).isEqualTo("MODEL_DEPLOYMENT_UNAVAILABLE"));
        assertThatThrownBy(() -> service.requireUsableForCloudRun("md-uc02-byok", Set.of()))
                .isInstanceOf(ApiException.class)
                .satisfies(ex -> assertThat(((ApiException) ex).code()).isEqualTo("MODEL_DEPLOYMENT_UNAVAILABLE"));
        assertThatThrownBy(() -> service.requireUsableForCloudRun("md-uc01-a", Set.of()))
                .isInstanceOf(ApiException.class)
                .satisfies(ex -> assertThat(((ApiException) ex).code()).isEqualTo("MODEL_DEPLOYMENT_UNAVAILABLE"));
        String pinned = """
                {"id":"md-uc05-pinned-ok","modelMode":"LOCAL_ENDPOINT","provider":"local-openai","modelId":"m1",
                 "revisionLabel":"sha256-abc","endpointPolicy":{"baseUrl":"http://model-stub:18099/v1"}}
                """;
        create(pinned).andExpect(status().isCreated());
        assertThat(service.requireUsableForCloudRun("md-uc05-pinned-ok", Set.of())).isNotNull();

        String extra = """
                {"id":"md-uc05-extra","modelMode":"LOCAL_ENDPOINT","provider":"local","modelId":"m2",
                 "endpointPolicy":{"baseUrl":"http://other-host:1234/v1"}}
                """;
        create(extra).andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_MODEL_DEPLOYMENT"));
        assertThat(service.requireUsableForCloudRun("md-uc05-pinned-ok", Set.of("other-host"))).isNotNull();
    }
}
