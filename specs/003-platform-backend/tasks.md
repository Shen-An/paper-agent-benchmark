# Tasks · R07 Spring Boot 平台后端基础与首期数据库落地

**关联变更** `paper-agent-benchmark-platform / R07`。[规格](spec.md) · [计划](plan.md)

## Phase 1 · Schema 与构建清理

- [X] T001 [P] 新增 `db/schema/V001__initial_schema.sql`，创建 12 张表、索引、唯一键和审计字段；禁止物理外键；核对 `docs/design/database-design.md` 的每张表字段。
- [X] T002 清理 `services/benchmark-platform/pom.xml`、`platform-app/pom.xml` 和 `application.yml` 中的 Spring Cloud/Nacos；保留 Spring Boot 单体和 Actuator。
- [X] T003 移除废弃的 `services/agents/paper-agent/pom.xml` 与 `paper-agent-app/`，核对不再有独立 8081 启动入口。

## Phase 2 · 持久化与基础契约

- [X] T004 为 `platform-app` 增加 JDBC、MySQL、Flyway、H2 测试依赖；配置 `db/schema` 作为 Flyway 唯一迁移来源。
- [X] T005 建立 `domain`、`repository`、`service`、`web`、`security` 分层骨架，配置 UTC、JSON 和 `application/problem+json` 错误响应。
- [X] T006 实现 `model_deployments` 快照登记、稳定 `modelFingerprint`、`revisionStatus`、列表/详情接口和不可变校验。

## Phase 3 · User Story 1（P1）· Agent 发布与验签

- [X] T007 [US1] 实现 ES384（P1363）验签、RFC 8785 规范化、P-384 公钥配置和测试密钥对。
- [X] T008 [US1] 实现 `agent_releases` 登记、摘要提取、重复/签名校验和 `GET /api/v1/admin/agents/{agentKey}/releases`。
- [X] T009 [US1] 实现 `POST /api/v1/admin/agents/{agentKey}/releases`，有效签名登记、无效签名/未知密钥拒绝。
- [X] T010 [US1] 实现 `GET /api/v1/admin/agents` 与公开 `GET /api/v1/agents`，分别返回管理视图和可用目录。

## Phase 4 · User Story 2（P2）· 启停、当前发布与权限边界

- [X] T011 [US2] 实现 `PUT /api/v1/admin/agents/{agentKey}/availability` 与 `PUT /api/v1/admin/agents/{agentKey}/active-release`，支持停用/启用和回退并校验发布归属。
- [X] T012 [US2] 实现 `/api/v1/admin/**` 管理员授权拦截器；未认证 401、普通用户 403，默认禁用本地身份头适配器。
- [X] T013 [US2] 配置默认拒绝的外部配置安全占位，不把测试身份头带入生产默认行为。

## Phase 5 · 验证与交付

- [X] T014 编写 schema 测试：12 张表存在、无物理 `FOREIGN KEY`、`rsi_experiments` 无派生冗余列。
- [X] T015 编写模型部署、Agent 发布、ES384 验签、启停/回退和权限边界 MockMvc 测试。
- [X] T016 运行 `JAVA_HOME=/tmp/pa-tools /tmp/pa-tools/maven/bin/mvn -f services/benchmark-platform/pom.xml verify` 并修复失败。
- [X] T017 更新 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R07 规格/计划链接与验证状态，记录真实 MySQL/Compose 未验证项。

## Dependencies & Execution Order

```mermaid
flowchart LR
    T001 --> T004 --> T005 --> T006 --> T007 --> T008 --> T009 --> T010
    T002 --> T003
    T004 --> T006
    T007 --> T011
    T010 --> T011 --> T012 --> T013 --> T015 --> T016
```

T001–T003 可先完成。持久化基础完成后实现模型部署与 Agent 发布；权限边界与启停/回退在发布登记完成后验收。MySQL/Compose 实库联调待环境就绪，不能以 H2 结果替代。

## Implementation Strategy

先交付 12 张表的可迁移 schema 和可启动平台，再交付模型部署与 Agent 发布的最小业务闭环。全部 API 用 H2 MySQL 模式做自动化回归；真实 MySQL/Compose、Redis、S3 和登录/CSRF 作为 R07 后续验证项保留。
