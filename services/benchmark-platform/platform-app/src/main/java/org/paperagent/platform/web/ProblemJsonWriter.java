package org.paperagent.platform.web;

import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import org.paperagent.platform.domain.ApiError;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;

@Component
public class ProblemJsonWriter {
    private final ObjectMapper objectMapper;

    public ProblemJsonWriter(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public void write(HttpServletResponse response, int status, String code, String title, String detail) throws IOException {
        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        objectMapper.writeValue(response.getOutputStream(),
                new ApiError(status, code, title, detail, UUID.randomUUID().toString()));
    }
}
