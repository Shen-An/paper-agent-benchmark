# Implementation Plan: 平台 Docker Compose 编排与真实 MySQL/Redis/S3 联调（R07 增量）

**Branch**: `005-mysql-compose-deploy`（工作区当前分支 `feature/shenan`，不执行任何分支/Git 写操作） | **Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-mysql-compose-deploy/spec.md`

## Summary

为 `platform-app` 提供可复现的多阶段容器镜像与 `deploy/compose/docker-compose.yml` 编排（MySQL 8.4、Redis 7、SeaweedFS S3、平台），把真实的外部存储依赖接入平台：Redis 只做独立的协调/探针封装（业务账本路径零依赖），S3 提供带业务前缀与 SHA-256 校验的对象读写组件 `org.paperagent.platform.storage.S3ObjectStore`；通过可复跑的自动化测试、Compose 验收脚本与迁移脚本在真实 WSL Docker 上验证 UC-01～UC-06、FR-001～FR-008、SC-001～SC-005。不新增业务表、不写 `V003`（归 008），迁移脚本动态发现 `db/schema/V*.sql`。

## Technical Context

**Language/Version**: Java 21（Temurin 21.0.13.1+2）、Spring Boot 4.0.0（Spring Framework 7、Jackson 3 `tools.jackson.databind.*`）、Maven 3.9.16、Python 3.12（仅验收脚本，标准库）、Bash

**Primary Dependencies**: 既有 `spring-boot-starter-webmvc`/`actuator`/`jdbc`/`flyway`/`flyway-mysql`/`mysql-connector-j`；新增 `org.springframework.boot:spring-boot-starter-data-redis`（Spring Data Redis 4.0.0，Lettuce）、`software.amazon.awssdk:bom:2.40.0`（import）+ `software.amazon.awssdk:s3` + `software.amazon.awssdk:url-connection-client`（同步 `UrlConnectionHttpClient`）。镜像：`maven:3.9-eclipse-temurin-21`（构建阶段）、`eclipse-temurin:21-jre`（运行阶段）、`mysql:8.4`、`redis:7`、`chrislusf/seaweedfs:latest`（本地已缓存，替代匿名拉取已关闭的 MinIO）

**Storage**: MySQL 8.4（业务事实唯一来源，12 张业务表 + `flyway_schema_history`，无物理外键）；Redis 7（AOF，只做探针/后续协调，不是事实源）；SeaweedFS S3（路径风格 `forcePathStyle(true)`，桶 `paper-agent-evidence`，业务前缀 `evidence/`、`artifacts/`）

**Testing**: JUnit 5（`spring-boot-starter-test`）H2 既有回归 + 新增 H2 组件测试；真实 MySQL 8.4 集成测试（测试内用 `docker` CLI 启动临时 `mysql:8.4` 容器）；Compose 真实验收脚本（`deploy/scripts/verify-compose-acceptance.py` / `.sh`）；迁移脚本 `deploy/scripts/verify-migrations.py`；S3 独立验证 `deploy/scripts/verify-s3.py`

**Target Platform**: WSL Ubuntu-24.04 内原生 Docker Engine 29.10.0 + Docker Compose v5.7.2（snap，`/var/run/docker.sock`），Linux/amd64

**Project Type**: 平台单体 Web 服务（`services/benchmark-platform/platform-app`）+ 部署编排与验收脚本（`deploy/`）

**Performance Goals**: 容器内存预算合计 ≤ 4 GiB（mysql 1200m、platform-app 1g/`-Xmx512m`、s3 512m、redis 256m）；`/actuator/health` 在 Redis 停止时仍即时返回 200 UP（Redis 不纳入 health 聚合）；Redis 命令超时 500ms，S3 连接/读取超时短以快速失败

**Constraints**: 构建阶段 Maven 依赖经 `deploy/compose/maven-settings.xml`（仅阿里云公共镜像 mirror，因 Maven Central 对当前出口 IP 返回 403）拉取；`S3Configuration` 显式 `pathStyleAccessEnabled(true)`、`chunkedEncodingEnabled(false)`（SDK 默认分块签名不被 SeaweedFS 接受）、`RequestChecksumCalculation/ResponseChecksumValidation WHEN_REQUIRED`；默认关闭开发身份头（`PAPER_AGENT_DEV_HEADER_AUTH=false`），联调使用 `docker-compose.local.yml` override 开启；宿主端口仅 `127.0.0.1:18080/13306/18333`（18333 为可选 S3 回环验收端口），Redis 不发布宿主端口；严禁触碰 `grokcli-2api*` 容器/网络/卷与 `vendor/dsh/`、`db/**`、其他模块；`.env` 不入库，仅提交 `.env.example` 与开发默认 `seaweedfs-s3.json`；Compose 项目名 `paper-agent-bench`，网络 `paper-agent-platform-net` 与 `paper-agent-sandbox-net`（internal，005 服务不接入）

**Scale/Scope**: 1 个平台容器 + 3 个依赖容器；S3 对象验收 >1 MiB；Redis 停止 ≥60 秒；3 次 `down`/`up` 健康循环 + 1 次 `down -v` 干净起栈

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. 需求可验收**：计划逐项映射 FR-001～FR-008、UC-01～UC-06、SC-001～SC-005，均以真实命令与可观察输出验收（[verification-report.md](./verification-report.md)）。PASS。
- **II. 改动围绕需求**：只新增 `deploy/**`、`platform-app/Dockerfile`、`.dockerignore`、`storage`/`redis` 包与必要依赖/配置/最小异常映射；不修改 `ModelDeployment*`、`WebConfig`、`AdminAuthorizer`、`ActorResolver`、`CanonicalJson`、`db/**`、父 POM、其他模块。既有 API/字段不变。PASS。
- **III. 验证覆盖受影响的行为**：既有 H2 测试保持全绿且断言不放宽；新增组件测试、真实 MySQL 8.4 集成测试、真实 Compose Redis/S3 验收与可复跑迁移脚本。PASS。
- 无违反项，无需 Complexity Tracking。

**Post-design re-check**：Phase 1 设计（`storage-api.md`、`compose-contract.md`、`data-model.md`）未引入新表、新物理外键、新外部端口或对既有 API 的破坏性变更。PASS。

## Project Structure

### Documentation (this feature)

```text
specs/005-mysql-compose-deploy/
├── spec.md              # 既有规格（不修改）
├── plan.md              # 本文件
├── research.md          # Phase 0 决策与理由
├── data-model.md        # Phase 1 实体/字段约束与持久化映射
├── contracts/
│   ├── platform-api.md        # 既有 API 复用说明 + 409/422 problem+json 兜底
│   ├── storage-api.md         # S3ObjectStore 接口、key 规则、覆盖写策略、错误语义
│   └── compose-contract.md    # Compose 服务/网络/卷/端口/健康检查/环境变量契约
├── quickstart.md        # 运行与验收指南
├── tasks.md             # Phase 2 输出（$speckit-tasks）
└── verification-report.md     # 真实验收记录（$speckit-implement）
```

### Source Code (repository root)

```text
deploy/
├── compose/
│   ├── docker-compose.yml          # mysql / redis / s3(seaweedfs) / platform-app
│   ├── docker-compose.local.yml    # 联调 override：开启 dev header auth，透传签名公钥/Worker token
│   ├── .env.example                # 非敏感开发默认值；复制为 deploy/compose/.env（被 .gitignore 忽略）
│   └── seaweedfs-s3.json           # 本机开发 S3 身份与权限
└── scripts/
    ├── verify-s3.py                # 独立 S3 客户端（curl --aws-sigv4）与平台 S3ObjectStore 交叉验证
    ├── verify-compose-acceptance.py# UC-01..04/06 真实 Compose 验收（可复跑）
    └── verify-migrations.py        # UC-05 场景 A/B 迁移验证（动态发现 db/schema/V*.sql）

.dockerignore
services/benchmark-platform/platform-app/
├── Dockerfile                      # 多阶段：maven:3.9-eclipse-temurin-21 -> eclipse-temurin:21-jre，非 root
├── pom.xml                         # 新增 data-redis、awssdk bom/s3/url-connection-client，aws.sdk.version=2.40.0
└── src/main/
    ├── java/org/paperagent/platform/
    │   ├── storage/
    │   │   ├── S3ObjectStore.java          # 接口（008 复用）
    │   │   ├── S3ObjectStoreImpl.java      # AWS SDK v2 同步实现，ensureBucket/put/get/exists/stat/delete/deleteByPrefix/presignGet
    │   │   ├── S3StorageProperties.java    # platform.storage.s3.*
    │   │   ├── S3StorageConfiguration.java # enabled=true 才注册 S3Client/S3ObjectStore（serviceConfiguration: pathStyleAccessEnabled(true)+chunkedEncodingEnabled(false)；WHEN_REQUIRED checksum）
    │   │   ├── StoredObject.java           # 字节 + contentType + sha256 + size
    │   │   └── ObjectMetadata.java         # size + contentType + sha256
    │   ├── redis/
    │   │   ├── RedisCoordinationProbe.java # 独立探针：PING/SET PX/GET，try/catch 降级，isAvailable()
    │   │   └── RedisLeaseNotifier.java     # 供 008 复用的唤醒通知封装（发布/撤销通知，失败降级返回 false）
    │   └── web/GlobalExceptionHandler.java # 新增 409(DuplicateKey)/422(不可读体/类型不匹配) problem+json 兜底
    └── resources/
        ├── application.yml               # redis、s3、corpus、health 排除 redis
        └── application-test.yml          # H2 测试保持；storage s3 disabled
└── src/test/java/org/paperagent/platform/
    ├── storage/S3ObjectStoreTest.java              # 内存 HTTP 伪 S3 校验 put/metadata/head 回退/完整性失败清理/deleteByPrefix 分页/key 校验/覆盖写/presign
    ├── storage/S3ObjectStoreComposeIT.java         # 需 -DpaperAgent.s3.compose.endpoint 才运行：真实 SeaweedFS 上传>1MiB 与 deleteByPrefix 批量删除校验（由 verify-s3.py 调用）
    ├── redis/RedisProbeTest.java                   # Redis 不可用时降级不抛异常、notifier 返回 false
    ├── web/ErrorMappingTest.java                   # 409/422 兜底映射
    ├── integration/MySql84IntegrationTest.java     # 默认随 verify 运行：真实 MySQL 8.4 临时容器，Flyway V001+V002、业务流程、SQL 核对、约束、12 表 0 外键
    └── integration/H2SampleExportTest.java         # 需 -DpaperAgent.export.dir 才运行：H2 经真实 API 造样本并导出 12 表 JSON（场景 B 夹具）
```

**Structure Decision**: 沿用平台模块现有 `org.paperagent.platform.*` 分包；新增 `storage`（S3 对象存储）与 `redis`（协调探针）两个包；部署编排与脚本独立置于仓库根 `deploy/`，不改其他模块。

## Complexity Tracking

无（Constitution Check 无违反项）。
