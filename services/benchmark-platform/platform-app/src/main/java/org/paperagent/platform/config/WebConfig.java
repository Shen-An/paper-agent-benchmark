package org.paperagent.platform.config;

import org.paperagent.platform.security.AdminAuthorizationInterceptor;
import org.paperagent.platform.security.RsiTokenAuthorizationInterceptor;
import org.paperagent.platform.security.WorkerAuthorizationInterceptor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebConfig implements WebMvcConfigurer {
    private final AdminAuthorizationInterceptor adminInterceptor;
    private final WorkerAuthorizationInterceptor workerInterceptor;
    private final RsiTokenAuthorizationInterceptor rsiInterceptor;

    public WebConfig(AdminAuthorizationInterceptor adminInterceptor, WorkerAuthorizationInterceptor workerInterceptor,
                     RsiTokenAuthorizationInterceptor rsiInterceptor) {
        this.adminInterceptor = adminInterceptor;
        this.workerInterceptor = workerInterceptor;
        this.rsiInterceptor = rsiInterceptor;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(adminInterceptor).addPathPatterns("/api/v1/admin/**");
        registry.addInterceptor(workerInterceptor).addPathPatterns("/internal/v1/executor/**");
        registry.addInterceptor(rsiInterceptor).addPathPatterns("/internal/v1/rsi/**");
    }
}
