package org.paperagent.platform.web;

import org.junit.jupiter.api.Test;
import org.paperagent.platform.bootstrap.BenchmarkPlatformApplication;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(classes = BenchmarkPlatformApplication.class, properties = {"paper-agent.worker.token="})
@ActiveProfiles("test")
class BenchmarkRunWorkerDisabledApiTest {
    @Autowired WebApplicationContext context;

    @Test
    void internalExecutorApiIsClosedByDefaultWhenWorkerTokenMissing() throws Exception {
        MockMvc mvc = MockMvcBuilders.webAppContextSetup(context).build();
        mvc.perform(post("/internal/v1/executor/runs/claim")
                        .header("Authorization", "Bearer any-token")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"workerId\":\"w1\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("WORKER_API_DISABLED"));
        mvc.perform(post("/internal/v1/executor/runs/claim")
                        .header("X-Paper-Agent-User", "admin").header("X-Paper-Agent-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"workerId\":\"w1\"}"))
                .andExpect(status().isServiceUnavailable());
    }
}
