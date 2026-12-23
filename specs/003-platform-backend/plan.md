# Implementation Plan · Spring Boot 平台后端基础与首期数据库落地

**Branch** `feature/shenan` · **Date** 2026-12-22 · **Spec** [R07 需求规格](spec.md)

**关联变更** `paper-agent-benchmark-platform / R07`

## Summary

在 `services/benchmark-platform/platform-app/` 建立可运行的单体 Spring Boot 后端基础：使用 `db/schema/` 的 12 张 MySQL 表作为唯一 schema 来源，使用 Spring JDBC 实现模型部署与 Agent 发布/目录 API，使用 ES384 + RFC 8785 验证发布清单，并用 H2 MySQL 模式和 MockMvc 完成可独立复跑的自动化验证。

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | Java 21 |
| Framework | Spring Boot 4.0.0、Spring Web MVC、Spring JDBC、Flyway、Actuator |
| Database | MySQL 8.4 生产；H2 2.x（MySQL 模式）用于本地自动化测试 |
| Build | Maven 3.9，父工程 `services/benchmark-platform/pom.xml` |
| API | `/api/v1/admin/model-deployments`、`/api/v1/admin/agents/**`、`/api/v1/agents`、`/actuator/health` |
| Security | R07 先提供角色校验接口和默认关闭的本地身份头适配器；生产会话/CSRF/设备绑定由 R08 替换 |
| Verification | `mvn -f services/benchmark-platform/pom.xml verify` |
| Scale/Scope | 首期平台控制面；不引入 Nacos、Spring Cloud、JPA 隐式 DDL 或物理外键 |

## Constitution Check

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | R07 规格中的 UC-01 至 UC-05 对应空库初始化、模型部署、发布验签、启停/回退与权限边界。 |
| II. 改动围绕需求 | 复用现有 `platform-app` 启动模块与数据库设计；只清理明确的 Nacos/Spring Cloud 遗留，不扩展为完整产品后端。 |
| III. 验证覆盖受影响的行为 | 用 Maven 测试覆盖 12 表和无物理外键、API 契约、P-384 验签和角色边界；MySQL/Compose 联调作为待验证项单独记录。 |

## Project Structure

### Documentation

```text
specs/003-platform-backend/
├── spec.md
├── plan.md
├── tasks.md
├── data-model.md
├── research.md
├── quickstart.md
└── contracts/platform-api.md
```

### Source Code

```text
db/schema/
└── V001__initial_schema.sql

services/benchmark-platform/
├── pom.xml
└── platform-app/
    ├── pom.xml
    └── src/
        ├── main/java/org/paperagent/platform/
        │   ├── bootstrap/BenchmarkPlatformApplication.java
        │   ├── config/
        │   ├── domain/
        │   ├── repository/
        │   ├── service/
        │   ├── security/
        │   └── web/
        ├── main/resources/application.yml
        └── test/java/org/paperagent/platform/
```

**Structure Decision** 保留 `platform-app` 作为单一部署入口，业务代码按 `domain`、`repository`、`service`、`web`、`security` 分层；数据库迁移放在仓库根 `db/schema/`，Maven 将其作为 classpath 资源打包给 Flyway，避免两份 SQL 漂移。

## Implementation Approach

1. **Schema 与构建清理**：新增 `V001__initial_schema.sql`，12 张表不含物理外键；删除 Nacos/Spring Cloud POM 依赖与配置，并删除废弃的 `services/agents/paper-agent/pom.xml`、`paper-agent-app/`。
2. **持久化与配置**：使用 `JdbcClient`/`JdbcTemplate` 显式读写；MySQL 连接配置通过环境变量提供，Flyway 使用 `classpath:db/schema`；测试使用 H2 MySQL 模式。
3. **模型部署**：实现不可变快照、`modelFingerprint` 计算、`revisionStatus` 规则和列表筛选。
4. **Agent 发布与验签**：实现 ES384 验证（`SHA384withECDSAinP1363Format`）、RFC 8785 规范化、发布登记、启停、当前发布切换与公开目录。
5. **安全与错误**：实现 `/api/v1/admin/**` 角色拦截器，默认拒绝未认证请求；开发测试用环境变量启用身份头适配器；统一 problem+json 错误响应。
6. **验证与交付**：补齐 JUnit/MockMvc 回归，运行 Maven `verify`，记录 MySQL/Compose 尚未验证项。

## Notes

- 现有未提交的数据库设计文档修改属于本批工作的前置输入，不单独丢弃；实施完成后按逻辑拆分提交。
- 真实登录、CSRF、设备绑定、Redis/S3/Compose 和 MySQL 实库迁移不属于本小需求，留给 R07 后续任务与 R08。
