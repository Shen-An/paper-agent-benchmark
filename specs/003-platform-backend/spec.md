# Feature Specification · Spring Boot 平台后端基础与首期数据库落地

**Feature Directory** `specs/003-platform-backend`

**Created** 2026-12-22

**Status** 已实现基础启动与自动化验证；真实 MySQL/Compose、完整登录与其余业务接口待后续验收

**关联变更** `paper-agent-benchmark-platform / R07`

## 1. 背景

阶段 1 已完成 DSH 插件前后台预览，数据库设计已收敛为云端 MySQL 12 张表。仓库现有的 `services/benchmark-platform/platform-app/` 仍只是带 Nacos 依赖的启动骨架，尚无 MySQL schema、持久化适配或业务 API。

本小需求落地平台后端的最小可运行闭环：把 12 张表以编号 SQL 落盘，清理 Spring Cloud/Nacos 遗留，建立 Spring JDBC 持久化与角色校验入口，并提供模型部署、Agent 发布与目录查询 API。登录、CSRF/设备绑定、知识库、评测运行、反馈与 RSI 其余接口按后续小需求继续交付。

## 2. 范围

### 2.1 本批交付

- `db/schema/` MySQL 8.4 编号 SQL：12 张表、逻辑外键、索引和审计字段，不创建物理 `FOREIGN KEY`。
- `platform-app` 清理 Nacos/Spring Cloud 与废弃的 `paper-agent-app`，改成单体 Spring Boot 启动入口。
- MySQL 连接与迁移配置（Flyway），支持空库初始化；已有库迁移验证留给 MySQL 集成验收。
- 模型部署接口：`GET/POST /api/v1/admin/model-deployments`、`GET /api/v1/admin/model-deployments/{id}`。
- Agent 与发布接口：`GET /api/v1/admin/agents`、`GET/POST /api/v1/admin/agents/{agentKey}/releases`、`PUT /api/v1/admin/agents/{agentKey}/availability`、`PUT /api/v1/admin/agents/{agentKey}/active-release`。
- 公开 Agent 目录：`GET /api/v1/agents`。
- ES384 发布清单验签：按 `signingKeyId` 选择受信 P-384 公钥，按 RFC 8785 规范化清单后验证签名；未知密钥或无效签名拒绝登记。
- 管理接口角色校验：未认证返回 `401`，非管理员返回 `403`；开发/测试可用明确启用的本地身份头适配器，默认关闭，真实登录与 CSRF 由 R08 接入。
- 统一 `application/problem+json` 错误响应与稳定业务错误码。

### 2.2 本批暂不包含

- 真实登录、会话、CSRF、设备绑定与账号切换（R08）。
- 知识库、语料导入、用例/评测集/运行/报告接口（R10、R15–R18）。
- RSI 实验执行器与完整轮次计算（R05、R06）。
- Redis、S3、Compose 编排与 MySQL/对象存储端到端联调（R07 后续验收项）。
- 本机 SQLite、Host 业务 API 与 Windows 载体适配（R11–R13、R20）。

## 3. 数据模型

以 `docs/design/database-design.md` 为单一权威来源。必须创建以下 12 张表：

`users`、`agents`、`agent_releases`、`model_deployments`、`benchmark_cases`、`benchmark_suites`、`benchmark_runs`、`benchmark_results`、`benchmark_baselines`、`feedback`、`rsi_experiments`、`rsi_rounds`。

硬约束：

- 所有普通表包含 `created_at`、`updated_at`、`deleted_at`。
- 不出现数据库级 `FOREIGN KEY` 或 `ON DELETE CASCADE`；跨表关系只做应用层校验。
- 必须保留设计文档定义的唯一键、主键和查询索引。
- `rsi_experiments` 不落库 `rounds`、`val_delta_pp`、`test_delta_pp`、`candidate_version`、`selector_reason`；最终选择由 `selected_round_no` 指向 `rsi_rounds`。
- 所有业务 ID 使用设计中的可读字符串格式；时间使用 UTC。

## 4. 接口契约

详细契约见 [平台 API 契约](contracts/platform-api.md)。本批实现其中的模型部署、Agent 目录、发布登记/启停/当前发布和健康检查接口；其余接口保持文档契约，不创建占位路由。

## 5. 功能需求与验收

- **FR-001 平台启动与迁移**：在禁用执行器和沙箱时，`platform-app` 能以单体 Spring Boot 应用启动；空库可通过编号 SQL 初始化 12 张表，且启动不尝试注册 Nacos。
- **FR-002 模型部署快照**：管理员可登记不可变模型部署，服务端计算稳定 `modelFingerprint`，无法固定修订时返回 `revisionStatus=UNPINNED`；列表可按模式、供应方、启用/可复现状态过滤。
- **FR-003 Agent 目录**：公开目录只返回未软删除的 Agent 及其可用状态；管理目录可查看停用状态和发布列表。
- **FR-004 发布登记与验签**：发布清单包含 `agentKey`、`releaseId`、`bundleDigest`、`evalImageDigest`、`capabilities`、`contractVersion`、`compatibility` 和 `signingKeyId`。平台按 `signingKeyId` 选择 P-384 公钥，验证 ES384 签名后登记；重复发布、摘要冲突、未知密钥、错误曲线或无效签名返回稳定错误码。
- **FR-005 启停与当前发布**：管理员可停用/启用 Agent 并记录原因；只允许将属于该 Agent 的已登记发布设为当前发布；历史发布保留且可回退。
- **FR-006 权限边界**：`/api/v1/admin/**` 未认证返回 `401`，非管理员返回 `403`；公开 `/api/v1/agents` 不暴露内部签名和发布清单。
- **FR-007 错误契约**：服务端错误返回 `application/problem+json`，至少含 `status`、`code`、`title`、`requestId`；跨账户或不存在资源不做越权泄露。

## 6. 验收场景

### UC-01 空库初始化与启动

- **WHEN** 配置 MySQL 连接并首次启动平台，**THEN** Flyway/编号 SQL 创建 12 张表，`/actuator/health` 返回 `UP`。

### UC-02 模型部署不可变

- **WHEN** 管理员登记一个 `UNPINNED` 模型部署，再尝试修改同一 ID，**THEN** 登记返回 `201` 和稳定指纹/风险状态；修改请求被拒绝或要求创建新快照。

### UC-03 管理员登记已签名发布

- **WHEN** 管理员提交由受信 P-384 私钥签名且 `signingKeyId` 匹配的发布清单，**THEN** 平台登记发布并可在 Agent 目录看到；未知密钥或被篡改清单返回错误且不落库。

### UC-04 启用、切换与回退

- **WHEN** 管理员停用 Agent，随后重新启用并切换到另一发布，再切回原发布，**THEN** `GET /api/v1/admin/agents` 分别反映停用状态、当前发布和历史发布；公开目录不返回已停用 Agent。

### UC-05 非管理员访问

- **WHEN** 普通用户或未登录请求访问 `/api/v1/admin/model-deployments`，**THEN** 分别返回 `403` 或 `401`，不返回任何管理数据。

## 7. 成功标准

- **SC-001**：空库初始化后存在且仅存在 12 张目标表，SQL 中不存在物理 `FOREIGN KEY`。
- **SC-002**：`mvn -f services/benchmark-platform/pom.xml verify` 通过，且覆盖 12 表、无物理外键、模型部署与 Agent 发布 API。
- **SC-003**：用测试 P-384 密钥验证有效签名通过、篡改或未知密钥被拒。
- **SC-004**：公开 Agent 目录与管理目录返回内容不同，管理权限边界有自动化测试。
