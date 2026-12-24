package org.paperagent.platform.web;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(classes = BenchmarkPlatformApplication.class)
@ActiveProfiles("test")
class ErrorMappingTest {
    @Autowired WebApplicationContext context;
    @Autowired GlobalExceptionHandler handler;
    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).build();
    }

    @Test
    void duplicateKeyFallsBackToConflictProblemJson() {
        var response = handler.duplicateKey(new DuplicateKeyException("Duplicate entry for key 'uk_test'"), null);
        org.assertj.core.api.Assertions.assertThat(response.getStatusCode().value()).isEqualTo(409);
        org.assertj.core.api.Assertions.assertThat(response.getHeaders().getContentType()).isEqualTo(MediaType.APPLICATION_PROBLEM_JSON);
        org.assertj.core.api.Assertions.assertThat(response.getBody().code()).isEqualTo("RESOURCE_CONFLICT");
        org.assertj.core.api.Assertions.assertThat(response.getBody().detail()).doesNotContain("uk_test");
    }

    @Test
    void malformedJsonBodyReturns422ProblemJson() throws Exception {
        mvc.perform(post("/api/v1/admin/benchmark-cases")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{not-json"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentType(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.status").value(422))
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST_BODY"));
    }

    @Test
    void typeMismatchOnQueryParameterReturns422ProblemJson() throws Exception {
        mvc.perform(get("/api/v1/admin/model-deployments?enabled=maybe")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentType(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.status").value(422))
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
    }

    @Test
    void businessApiExceptionKeepsItsOwnCodeAndStatus() throws Exception {
        mvc.perform(get("/api/v1/admin/model-deployments/md-does-not-exist")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN"))
                .andExpect(status().isNotFound())
                .andExpect(content().contentType(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("MODEL_DEPLOYMENT_NOT_FOUND"));
    }
}
