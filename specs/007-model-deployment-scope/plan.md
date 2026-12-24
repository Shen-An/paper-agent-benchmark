# Implementation Plan: 模型部署可比作用域、统一模型端口与受控模型通道

**Branch**: `feature/shenan`（Spec Kit feature directory: `specs/007-model-deployment-scope`） | **Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/007-model-deployment-scope/spec.md`（OpenSpec `paper-agent-benchmark-platform / R23`）

**Wave 状态（如实区分）**:
- **Wave 1（已完成，本轮）**：`$speckit-plan` + `$speckit-tasks` 设计产物，以及独立纯 Java 模块 `services/benchmark-platform/model-channel`（`org.paperagent:model-channel:0.1.0-SNAPSHOT`）全部实现与单元/HTTP 集成测试，`mvn -f services/benchmark-platform/model-channel/pom.xml verify` 通过。
- **Wave 2a（已完成）**：`platform-app` REST 契约修订、`application.yml` 白名单配置、既有测试夹具修正（`PlatformApiTest` + `MySql84IntegrationTest`）、新增 `ModelDeploymentScopeApiTest`、Dockerfile/`.dockerignore` 支持 `model-channel` 依赖；父 POM `<module>model-channel</module>` 由 lead 添加。全反应堆 `mvn verify` 与真实 MySQL 8.4 Compose 栈 12 项 curl 验收全部通过。阶段 6 平台模型网关 `/api/v1/model-gateway/**` 仍未注册，保持 404，不在本批范围。

## Summary

为关闭「模型部署可比作用域 → 统一模型端口 → 沙箱受控模型通道」闭环，新增纯 Java 库模块 `model-channel`，承载：规范化 JSON/指纹、模型端点 SSRF 白名单校验、`runtimeProfile` 规范化与 digest、五元组 `comparisonScopeKey`、统一模型端口 ModelPort（`LOCAL_ENDPOINT` 实现）、按执行签发的内存 `channelToken` 注册表及内嵌 OpenAI 兼容 relay（非流式转发上游、按需合成 SSE、支持 `tool_calls` 与 `usage`、强制模型与生成参数锁定、归因响应头与用量统计）。Wave 2a 再把 `platform-app` 既有 REST 契约接入同一套库，修正 `UNPINNED` 指纹为非空、收紧三枚举与 `baseUrl` 白名单，并提供运行准入判断方法。

## Technical Context

**Language/Version**: Java 21.0.13（Temurin，WSL `source /home/shenan/.local/tools/env.sh`）

**Primary Dependencies**:
- `tools.jackson.core:jackson-databind`（Jackson 3，包名 `tools.jackson.databind.*`，Boot 4.0.0 parent 管理版本 3.0.2）
- `java.net.http.HttpClient`（`followRedirects(NEVER)`）、JDK `com.sun.net.httpserver.HttpServer` + `Executors.newVirtualThreadPerTaskExecutor()`
- 测试：`org.junit.jupiter:junit-jupiter`、`org.assertj:assertj-core`、`spring-boot-starter-test`（仅 Wave 2a `platform-app`）

**Storage**: `model-channel` 无持久化（token/租约/用量全在 Worker 进程内存）；`platform-app` 沿用既有 `model_deployments` 表（12 张业务表不变，无新增表），MySQL 8.4 / 本地 H2 测试。

**Testing**: JUnit 5 + AssertJ + JDK `HttpServer` 真实 HTTP 集成测试；Wave 2a 增加 Spring MockMvc（`PlatformApiTest` 修订 + `ModelDeploymentScopeApiTest`）。

**Target Platform**: WSL Ubuntu-24.04 + Docker Compose（`paper-agent-platform-net` / `paper-agent-sandbox-net` internal）；Worker 进程内嵌 relay 监听 `0.0.0.0:8317`，沙箱网络别名 `model-relay`。

**Project Type**: 纯 Java 库 JAR（无 Spring 依赖，供 `platform-app` 与 `benchmark-worker` 共用）+ Wave 2a Spring Boot 4.0.0 Web 服务增量。

**Performance Goals**: 单次 relay 请求在超时预算内完成（默认上游超时 120s），SSE 事件按 chunk 及时 flush；并发沙箱默认 2（profile 上限 8）。

**Constraints**:
- 沙箱禁外网、不挂 `docker.sock`；relay 不发布宿主机端口，不挂 `/api/v1/admin/**`。
- 日志记录仅元数据，绝不含 `channelToken`、`Authorization`、API Key 或完整对话正文。
- 所有快照（含 `UNPINNED`）`modelFingerprint` 非空 64 位小写 hex；五元组键名固定且与 `benchmark_baselines` 对齐。
- 阶段 1–5 不注册 `/api/v1/model-gateway/**`（保持 404）。

**Scale/Scope**: 单个 `model-channel` Maven 模块 + `platform-app` 3 个主类/配置/测试增量；FR-001～FR-007 与 UC-01～UC-04。

## Constitution Check

| 原则 | 核对 | 结论 |
| --- | --- | --- |
| I. 需求可验收 | `spec.md` FR-001～FR-007 / UC-01～UC-04 均有对应 `data-model.md` 约束、`contracts/` 契约与 `tasks.md` 测试任务 | PASS |
| II. 改动围绕需求 | 复用 `platform-app` 既有 `CanonicalJson` 规则与 `model_deployments` 表；独立 `model-channel` 避免 Worker/平台重复实现；不改 005/006 文件 | PASS |
| III. 验证覆盖受影响的行为 | Wave 1 真实 HTTP 单测/集成测试覆盖 SSRF、令牌、篡改、SSE、tool_calls、上游故障；Wave 2a 修订旧断言并新增 REST 验收 | PASS |

Gates: 无违规；设计后复核仍 PASS。Phase 0 无遗留 `NEEDS CLARIFICATION`。

## Project Structure

### Documentation (this feature)

```text
specs/007-model-deployment-scope/
├── spec.md                        # 输入（已就绪）
├── plan.md                        # 本文件
├── research.md                    # Phase 0 决策
├── data-model.md                  # Phase 1 实体与约束
├── contracts/
│   ├── model-channel-api.md       # 精确 Java 公开 API 签名与错误码
│   └── relay-openapi.md           # relay HTTP 契约、归因头、SSE 格式
├── quickstart.md                  # Wave 1 / Wave 2a 验证步骤
└── tasks.md                       # $speckit-tasks 输出（Part A Wave 1 / Part B Wave 2a）
```

### Source Code (repository root)

```text
services/benchmark-platform/
├── pom.xml                        # Wave 2a：若 lead 未添加则追加 <module>model-channel</module>
├── model-channel/                 # Wave 1 新增，纯 Java 库
│   ├── pom.xml
│   └── src/
│       ├── main/java/org/paperagent/model/
│       │   ├── CanonicalJson.java
│       │   ├── ModelChannelException.java
│       │   ├── ModelSnapshot.java
│       │   ├── ModelFingerprint.java
│       │   ├── ModelEndpointValidator.java
│       │   ├── RuntimeProfileSupport.java
│       │   ├── ComparisonScope.java
│       │   ├── ComparisonScopeSupport.java
│       │   ├── ModelPort.java
│       │   ├── ModelCompletionRequest.java
│       │   ├── ModelCompletionResponse.java
│       │   ├── Usage.java
│       │   ├── LocalEndpointModelPort.java
│       │   ├── ChannelGrantSpec.java
│       │   ├── ChannelGrant.java
│       │   ├── ChannelUsage.java
│       │   ├── ChannelTokenRegistry.java
│       │   └── ModelRelayServer.java
│       └── test/java/org/paperagent/model/
│           ├── CanonicalJsonTest.java
│           ├── ModelFingerprintTest.java
│           ├── ModelEndpointValidatorTest.java
│           ├── RuntimeProfileSupportTest.java
│           ├── ComparisonScopeSupportTest.java
│           ├── LocalEndpointModelPortTest.java
│           ├── ChannelTokenRegistryTest.java
│           └── ModelRelayServerTest.java
└── platform-app/                  # Wave 2a 接入，本轮只读
    ├── pom.xml
    ├── src/main/resources/application.yml
    └── src/main/java/org/paperagent/platform/...
```

**Structure Decision**: 采用单仓库双 Maven 模块结构。`model-channel` 不依赖 Spring，避免 Worker 内嵌 relay 时拖入 Web 容器；`platform-app` 通过普通 JAR 依赖复用指纹/白名单/profile/scope 与模型端口常量。

## Complexity Tracking

无 Constitution 违规，无需豁免。
