---

description: "Task list for 005-mysql-compose-deploy (R07 增量)"
---

# Tasks: 平台 Docker Compose 编排与真实 MySQL/Redis/S3 联调（R07 增量）

**Input**: Design documents from `/specs/005-mysql-compose-deploy/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: 规格 FR-003/FR-005/FR-006/FR-007 与 SC-001～SC-005 明确要求自动化测试与真实验收，以下包含自动化测试与验收脚本任务。

**Organization**: 按 spec.md 验收场景 UC-01～UC-06 组织用户故事（US1～US6），Setup/Foundational 阶段不含故事标签，Polish 阶段不含故事标签。

**约束提示**：所有命令在 WSL Ubuntu-24.04 内执行；`mvn` 一律 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/platform-app/pom.xml verify`；不触碰 `db/**`、父 POM、其他模块、`grokcli-2api*` 与 Git 写操作；字段约束以 `data-model.md` 的 `Entity.field` 引用为准。

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 依赖、配置外部化、模块骨架与容器构建文件

- [X] T001 [P] 在 `services/benchmark-platform/platform-app/pom.xml` 的 `<properties>` 增加 `<aws.sdk.version>2.40.0</aws.sdk.version>`，`<dependencyManagement>` import `software.amazon.awssdk:bom:${aws.sdk.version}`（pom），新增依赖 `org.springframework.boot:spring-boot-starter-data-redis`、`software.amazon.awssdk:s3`、`software.amazon.awssdk:url-connection-client`；保留既有依赖、`<resources>`（`db/schema`）与插件不动（contracts/storage-api.md §6）
- [X] T002 [P] 在仓库根创建 `.dockerignore`：排除 `.git`、`docs`、`specs`、`vendor`、`openspec`、`node_modules`、`**/target`、`deploy/compose/.env*`、`*.log` 等，不排除 `db/schema`、`services/benchmark-platform/pom.xml`、`services/benchmark-platform/platform-app/{pom.xml,src}`（contracts/compose-contract.md §6）
- [X] T003 [P] 在 `services/benchmark-platform/platform-app/src/main/resources/application.yml` 增加 `spring.data.redis.host/port/repositories.enabled:false/connect-timeout:500ms/timeout:500ms`（不写 password）、`management.health.redis.enabled:false`、`paper-agent.corpus.store-dir`、`platform.storage.s3.*`（显式 env 占位符 `S3_ENABLED/S3_ENDPOINT/S3_REGION/S3_BUCKET/S3_ACCESS_KEY/S3_SECRET_KEY`）；保留既有 `server.address`/`DB_*`/`FLYWAY_ENABLED`/签名公钥键（contracts/storage-api.md §6）
- [X] T004 [P] 在 `services/benchmark-platform/platform-app/src/main/resources/application-test.yml` 保持既有 H2 与 `paper-agent.security.dev-header-auth-enabled: true`，新增 `platform.storage.s3.enabled: false` 与 `management.health.redis.enabled: false`（contracts/storage-api.md §7）

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: S3 组件、Redis 探针、异常映射与容器镜像；阻塞全部用户故事

- [X] T005 [P] 实现 `org.paperagent.platform.storage` 值对象与异常：`ObjectStat`（`ObjectStat.key/size/contentType/sha256`）、`StoredObject`（`StoredObject.key/bytes/contentType/sha256/size`）、`StorageException`、`InvalidObjectKeyException`、`StorageIntegrityException`、`StorageObjectNotFoundException`（data-model.md §2；contracts/storage-api.md §1）
- [X] T006 [P] 实现 `org.paperagent.platform.storage.S3StorageProperties`（前缀 `platform.storage.s3` 字段 `enabled/endpoint/region/bucket/accessKey/secretKey`，`S3StorageProperties.enabled` 默认 false，`S3StorageProperties.accessKey`/`S3StorageProperties.secretKey` 在 enabled=true 时必填）与 `S3StorageConfiguration`（`@EnableConfigurationProperties`，`@ConditionalOnProperty(prefix="platform.storage.s3", name="enabled", havingValue="true")` 下注册 `UrlConnectionHttpClient`、`S3Client`（`forcePathStyle(true)`、`endpointOverride`、`Region.of`、`StaticCredentialsProvider`）、`S3Presigner`、`S3ObjectStoreImpl`；关闭时不创建 `S3Client`/`S3ObjectStore` Bean）（contracts/storage-api.md §1/§6/§7）
- [X] T007 实现 `org.paperagent.platform.storage.S3ObjectStore` 接口与 `S3ObjectStoreImpl`：`ensureBucket()` 幂等建桶（headBucket→createBucket，捕获 BucketAlreadyOwnedByYou/BucketAlreadyExists/409）；`put(key, bytes, contentType)` 校验 `S3ObjectStore` key 规则（`evidence/` 或 `artifacts/` 开头、禁 `..`/前导 `/`/反斜杠/空段/控制字符、`StoredObject.key`/`ObjectStat.sha256` 为 64 位小写 hex），携带 `sha256` metadata 上传后 `headObject` 比对 size+metadata sha256（缺失则回读重算），不一致清理并抛 `StorageIntegrityException`，同 key 覆盖写；`get`/`exists`/`stat`/`delete`/`deleteByPrefix`（分页 listObjectsV2 处理 continuationToken，校验前缀）与 `presignGet(key, ttl)`（ttl≤1h）；启动时执行 `ensureBucket()` 失败抛 `IllegalStateException`（contracts/storage-api.md §2–§7；data-model.md §2）
- [X] T008 [P] 实现 `org.paperagent.platform.redis.RedisCoordinationProbe`（独立于业务路径，`StringRedisTemplate` 执行 `PING` 与 `SET px`→`GET`→`DEL` 探针，全部 `try/catch` 降级为 `isAvailable()==false` 并记 WARN/debug 元数据日志不含凭据，恢复自动转 true）与 `RedisLeaseNotifier`（供 008 复用的唤醒通知封装，失败返回 false 不抛异常）（research.md R6）
- [X] T009 在 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/web/GlobalExceptionHandler.java` 新增最小兜底映射并保留既有 `ApiException`/`Exception` 行为：`DuplicateKeyException`→409 `RESOURCE_CONFLICT`、`HttpMessageNotReadableException`→422 `INVALID_REQUEST_BODY`、`MethodArgumentTypeMismatchException`/`MissingServletRequestParameterException`→422 `INVALID_REQUEST`，均为 `application/problem+json`（contracts/platform-api.md §3）
- [X] T010 创建 `services/benchmark-platform/platform-app/Dockerfile` 多阶段镜像：构建阶段 `maven:3.9-eclipse-temurin-21`（先 COPY 父 POM、`db/schema`、模块 POM 并 `dependency:go-offline`，再 COPY `src`，`mvn -B -f services/benchmark-platform/platform-app/pom.xml package -DskipTests`，`--mount=type=cache,target=/root/.m2`），运行阶段 `eclipse-temurin:21-jre` 非 root 用户，`EXPOSE 8080`，`HEALTHCHECK` 用 `curl -fsS http://127.0.0.1:8080/actuator/health` 判 `"UP"`（contracts/compose-contract.md §6）

**Checkpoint**: 基础组件就绪，可开始各用户故事的编排、脚本与验证

---

## Phase 3: User Story 1 - 干净环境一键起栈（Priority: P1）🎯 MVP

**Goal**: `docker compose up -d` 在全新卷上拉起 mysql/redis/s3/platform-app 并通过健康检查与元数据校验（UC-01、FR-001、FR-002、FR-003 元数据、SC-001、SC-003）

**Independent Test**: 干净卷执行 `up -d`，校验 `/actuator/health` 200 UP、12 业务表 0 外键、`users` 2 行、`agents` 1 行、`redis-cli PING`=PONG、S3 桶存在；连续 3 次 `down`/`up -d` 与 1 次 `down -v`/`up -d` 均通过

- [X] T011 [US1] 创建 `deploy/compose/docker-compose.yml`（顶层 `name: paper-agent-bench`；`mysql:8.4`、`redis:7`、`s3`=chrislusf/seaweedfs、`platform-app` 构建与 4 服务健康检查/依赖/`mem_limit`/`restart: unless-stopped`；`platform-net` 显式 `paper-agent-platform-net`，`sandbox-net` 显式 `paper-agent-sandbox-net` `internal:true` 且 005 服务不接入；命名卷 `mysql-data`/`redis-data`/`s3-data`；宿主端口仅回环 18080/13306/18333），及 `deploy/compose/seaweedfs-s3.json`、`deploy/compose/.env.example`、`deploy/compose/docker-compose.local.yml`（contracts/compose-contract.md §1–§6）
- [X] T012 [P] [US1] 新增 H2 组件测试 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/storage/S3ObjectStoreTest.java`：用 JDK `com.sun.net.httpserver.HttpServer` 伪 S3 校验 `put` 同 key 覆盖写、`sha256` metadata 与回读校验（构造 metadata 缺失/不一致场景抛 `StorageIntegrityException`）、key 规则（`InvalidObjectKeyException`）、`deleteByPrefix` 分页（`continuationToken`）、`exists/stat/delete/presignGet`；以及 `src/test/java/org/paperagent/platform/web/ErrorMappingTest.java` 校验 409/422 problem+json 兜底与既有断言不回归
- [X] T013 [US1] 编写 `deploy/scripts/verify-compose-acceptance.py` 的 UC-01 阶段：使用 `-p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml`（缺 `.env` 从 `.env.example` 复制）执行 3 次 `down`（无 `-v`）+`up -d` 与 1 次 `down -v`+`up -d`，每次等待 4 容器 healthy、`GET http://127.0.0.1:18080/actuator/health` 200 `UP`、`docker exec mysql` 查询 `information_schema.tables` 业务表 12 且 `FOREIGN KEY` 0、`users` 2 行/`agents` 1 行、`docker exec redis redis-cli PING`=`PONG`、S3 桶 `paper-agent-evidence` 存在（`docker exec s3 curl` 或独立客户端 list）；脚本前后记录 `docker ps -a` 中 `grokcli-2api*` 状态并断言未变
- [X] T014 [US1] 在 WSL 实跑 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/platform-app/pom.xml verify`（全绿）与 `python3 deploy/scripts/verify-compose-acceptance.py --phase uc01`，记录真实数值到 `specs/005-mysql-compose-deploy/verification-report.md`

**Checkpoint**: UC-01 干净起栈与重复启停通过

---

## Phase 4: User Story 2 - 真实 MySQL 业务闭环与重启恢复（Priority: P1）

**Goal**: 真实 MySQL 8.4 上全链路业务 API 成功、直接 SQL 可核对、`down`/`up`（无 `-v`）数据保持、唯一约束冲突 409（UC-02、FR-003、FR-004、SC-002；字段约束以 data-model.md §1 `AgentRelease.releaseId`、`ModelDeployment.id`/`ModelDeployment.modelMode`、`BenchmarkCase.caseKey`/`BenchmarkCase.version`/`BenchmarkCase.corrupt...` 等引用为准）

**Independent Test**: 通过 `http://127.0.0.1:18080` API 完成模型部署、ES384 签名 Agent 发布、用例创建→提交→审核、评测集发布；`down`（无 `-v`）→`up -d` 后按原 ID 查询内容一致且 SQL 查得相同行；重复 `case_key+version` 返回 409；`mvn verify` 含真实 MySQL 8.4 集成测试全绿

- [X] T015 [US2] 新增真实 MySQL 8.4 集成测试 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/integration/MySql84IntegrationTest.java`（默认随 `mvn verify` 运行，可用 `-DpaperAgent.it.mysql=false` 跳过）：测试内用 `docker` CLI `ProcessBuilder` 启动仅属于本测试的临时 `mysql:8.4` 容器（名字 `pa-005-mysql-it-<random>`、label `paper-agent.test=005-mysql-it`、`127.0.0.1` 随机空闲端口、随机测试口令），等待就绪后以 `@DynamicPropertySource` 注入真实 JDBC URL 启动 `@SpringBootTest(webEnvironment=RANDOM_PORT)`；`@AfterAll` 仅 `docker rm -f` 自建容器；测试断言：Flyway 执行 `db/schema/V*.sql` 后 `information_schema.tables`（`table_schema='paper_agent'`）业务表 12（+`flyway_schema_history`）、`FOREIGN KEY` 0、`users` 2 行/`agents` 1 行；ES384 P-384 签名发布（`AgentRelease.releaseId`/`AgentRelease.version`）、激活发布、公开目录；模型部署登记（`ModelDeployment.id`/`ModelDeployment.modelMode=LOCAL_ENDPOINT`/`ModelDeployment.parametersJson`）；用例创建（中文+emoji）→提交→审核通过（`BenchmarkCase.status`/`BenchmarkCase.corpusRevisionId`/`BenchmarkCase.sourceIds`/`BenchmarkCase.expectation`），直接 SQL 核对 `benchmark_cases` 行、`DATETIME(6)` UTC 往返一致、JSON 列读写一致；评测集草稿→发布冻结版本（`BenchmarkSuite.suiteKey`/`BenchmarkSuite.versionNo`/`BenchmarkSuite.caseIds`/`BenchmarkSuite.compatibleAgents`）；重复 `case_key+version` 返回 409 `CASE_VERSION_EXISTS`、重复 suite 版本经 `DuplicateKeyException`→409、重复模型部署返回 409；`deleted_at` 软删除过滤
- [X] T016 [US2] 在 `deploy/scripts/verify-compose-acceptance.py` 增加 UC-02 阶段：用 `-f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml` 启动（开启 `PAPER_AGENT_DEV_HEADER_AUTH=true`，脚本生成 P-384 密钥对并把公钥 Base64 DER 写入 `.env` 的 `PAPER_AGENT_RELEASE_KEY_2026`，不打印凭据/私钥）；经真实 API 完成模型部署（`LOCAL_ENDPOINT`）、Agent 签名发布+激活、用例创建→提交→审核、评测集创建→发布；保存重启前各 ID 的 `GET` 响应快照，执行 `docker compose ... down`（无 `-v`）→`up -d` 后按原 ID `GET` 完全一致、`docker exec mysql` 直接 SQL 查询相同记录、重复创建同 `case_key+version` 返回 409；实跑并记录真实输出到 `verification-report.md`
- [X] T017 [US2] 重跑 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/platform-app/pom.xml verify` 确认既有 H2 测试与 `MySql84IntegrationTest` 全绿（真实耗时约 20–60s），把测试汇总与 MySQL 版本/表数/外键数/字段核对数值写入 `verification-report.md`

**Checkpoint**: UC-02 与 SC-002 通过

---

## Phase 5: User Story 3 - Redis 故障不影响平台账本（Priority: P2）

**Goal**: Redis 停止 ≥60 秒期间平台 0 次 5xx、健康检查恒 200 UP、容器不重启；恢复后自动重连（UC-03、FR-005、SC-004）

**Independent Test**: `stop redis` 计时 ≥60s，循环调用模型部署列表/新增、用例列表、评测集列表、`/actuator/health`，全部 200/201、0 次 5xx、平台 `StartedAt`/`RestartCount` 不变；`start redis` 后探针/日志恢复 UP 且平台未重启

- [X] T018 [P] [US3] 新增测试 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/redis/RedisProbeTest.java`：构造不可用 Redis 连接工厂/端口使 `RedisCoordinationProbe` 的 `ping`/`probe`/`isAvailable` 不抛异常并降级 false、`RedisLeaseNotifier` 失败返回 false；验证模型部署/用例/评测集等业务 Service 不依赖 Redis（上下文可装配，业务路径 H2 测试通过）
- [X] T019 [US3] 在 `deploy/scripts/verify-compose-acceptance.py` 增加 UC-03 阶段：联调栈就绪后记录平台容器 `StartedAt`/`RestartCount` 与 Redis 探针初始状态；`docker compose ... stop redis` 并计时，持续循环调用 `GET /api/v1/admin/model-deployments`、`POST /api/v1/admin/model-deployments`（新增唯一 ID）、`GET /api/v1/admin/benchmark-cases`、`GET /api/v1/admin/benchmark-suites`、`GET /actuator/health` 至少 60 秒（断言 `200`/`201`，统计总请求数与 `5xx` 数=0，`/actuator/health` 始终 200 `UP`），期间 `docker inspect` 确认平台 `StartedAt`/`RestartCount` 不变；`start redis` 后等待并确认平台日志/探针由不可用恢复可用（记录验证方式与时间）；实跑并写入 `verification-report.md`

**Checkpoint**: UC-03 与 FR-005 通过

---

## Phase 6: User Story 4 - S3 证据对象读写真实落盘（Priority: P2）

**Goal**: 独立 S3 客户端与平台 `S3ObjectStore` 交叉验证 >1 MiB 中文+随机二进制对象上传/回读/删除，字节与 SHA-256 完全一致（UC-04、FR-006、SC-004）

**Independent Test**: 独立客户端上传至 `evidence/runs/verify-.../...` 并下载比对长度与 SHA-256；平台 `S3ObjectStore`（真实 Compose S3）上传后独立客户端下载一致；删除后 head/list 确认不存在

- [X] T020 [P] [US4] 新增 `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/storage/S3ObjectStoreComposeIT.java`（或独立可执行验证入口）：在 `paperAgent.s3.compose.endpoint`/凭据/桶参数指向真实 Compose S3（`http://127.0.0.1:18333`）时用 Spring 上下文或直接构造 `S3Client`+`S3ObjectStoreImpl` 验证 `ensureBucket`、>1 MiB 含中文+emoji+随机二进制 `put` 校验通过（`ObjectStat.size`/`ObjectStat.sha256`）、`get` 回读一致、`stat`/`exists`、`deleteByPrefix("evidence/runs/verify-...")`，并把测试对象 key 与 sha256 输出供独立客户端交叉核对；未配置该 endpoint 时仅作为普通测试跳过真实 S3 部分并在报告中说明
- [X] T021 [US4] 编写 `deploy/scripts/verify-s3.py`（Python 标准库 + `curl --aws-sigv4 "aws:amz:us-east-1:s3" --user access:secret` 或 HTTP 请求签名）：对 Compose S3 `http://127.0.0.1:18333` 独立 PUT 桶（若不存在）与 >1 MiB 含中文+emoji+随机二进制的对象到 `evidence/runs/verify-<ts>/test-object.bin`，HEAD 校验 `x-amz-meta-sha256`/`Content-Length`，GET 下载回读比对字节长度与 SHA-256；调用平台侧 S3 组件（通过 `mvn ... test -Dtest=S3ObjectStoreComposeIT` 或独立验证程序）上传的对象再用独立 curl 下载比对一致；删除对象后 HEAD/ListObjectsV2 确认为空；可复跑、输出 key/字节数/sha256
- [X] T022 [US4] 在 WSL 实跑 S3 验收（Compose 联调栈运行时执行 `python3 deploy/scripts/verify-s3.py` 与相关 `mvn -Dtest=...`），把真实字节数、SHA-256、删除确认与 100% 一致率写入 `verification-report.md`

**Checkpoint**: UC-04 与 FR-006 通过

---

## Phase 7: User Story 5 - 旧数据迁移无损（Priority: P2）

**Goal**: 可复跑脚本验证场景 A（V001+V002 旧数据 → 后续迁移）与场景 B（H2 R15 样本导入全新 MySQL 8.4）无损、字段差异 0（UC-05、FR-007、SC-005）

**Independent Test**: `python3 deploy/scripts/verify-migrations.py` 全部断言通过并输出字段 diff 数=0；当前 `db/schema` 只有 V001/V002 时如实报告“无后续版本、V1/V2 校验保持”；008 加入 V003 后同脚本自动断言新增 version=3 成功且旧数据 0 差异

- [X] T023 [US5] 编写 `deploy/scripts/verify-migrations.py` 场景 A：启动独立临时 `mysql:8.4`（`pa-005-mig-a-<rand>`，label `paper-agent.test=005-mig-a`，随机回环端口），以打包 JAR 加 `SPRING_FLYWAY_TARGET=2` 第一次启动迁移到 V2 后停止；SQL 直插代表性旧数据（复用种子 `paper-agent` + 1 条已签名发布 + 1 个模型部署 + 2 个 APPROVED 用例 + 1 个已发布评测集 + 1 条 `benchmark_runs` 历史行）；对全部 12 表按主键排序逐字段快照（旧列，NULL 显式记录）；再用完整 JAR（无 target 限制）启动触发 Flyway 升级；断言 `flyway_schema_history` 版本 1、2 checksum/success 不变且仅新增 `db/schema` 动态发现的 `V*.sql` 后续版本（当前仅 V001/V002 → 无新增；008 加 V003 后仅新增 version=3 success=1），业务表 12/外键 0，旧快照 0 差异（若存在 V003 新增列则校验默认值/空值），开启 dev header auth 的临时端口 HTTP 接口读取旧记录 200；`@AfterAll` 清理自建容器/进程
- [X] T024 [US5] 编写 `deploy/scripts/verify-migrations.py` 场景 B：用 test 作用域 H2 的可复跑导出（`mvn -q -f services/benchmark-platform/platform-app/pom.xml test -Dtest=H2SampleExportTest` 或脚本内嵌 Java/`H2SampleExportTest` 测试类）在 H2 中经真实 API 造 Agent 发布/模型部署/用例/评测集数据并逐表导出全部行为标准 JSON；启动全新临时 `mysql:8.4`（`pa-005-mig-b-<rand>`，label `paper-agent.test=005-mig-b`）用完整 JAR 触发 Flyway 建表后导库（用容器内 `mysql` CLI 经 `docker exec -i` 执行 UTF-8 SQL，不打印凭据），按逻辑依赖顺序 `agents → agent_releases → model_deployments → benchmark_cases → benchmark_suites` 导入非种子业务行（种子行比对一致）；逐行核对表行数、关键字段与 JSON 内容完全一致；通过管理接口查询、继续发布新版本评测集正常；结束后清理临时容器与临时样本文件（放 `deploy/compose/.verify-tmp/` 并确保不入库/清理）
- [X] T025 [US5] 在 WSL 实跑 `python3 deploy/scripts/verify-migrations.py`（场景 A 与 B），把 Flyway 版本/checksum、字段 diff 数、表行数、场景 B 导入核对结果写入 `verification-report.md`，并注明“V003 尚未落盘时场景 A 跑到 V002；008 落地 V003 后由 lead/008 原样重跑该脚本复验”

**Checkpoint**: UC-05 与 SC-005 通过

---

## Phase 8: User Story 6 - 无 Worker 环境下平台持续可用（Priority: P3）

**Goal**: 不启动任何 Worker 时平台持续 UP、管理接口正常、容器实例不重启（UC-06、FR-008）

**Independent Test**: 仅 `platform-app`+mysql+redis+s3 运行，连续调用目录查询/用例保存/评测集查询/健康检查均正常，平台 `StartedAt` 不变

- [X] T026 [US6] 在 `deploy/scripts/verify-compose-acceptance.py` 增加 UC-06 阶段：确认无任何 `benchmark-worker` 容器/进程（`docker ps` 仅本项目 4 容器），连续执行公开 Agent 目录、管理员模型部署/用例/评测集查询、用例编辑保存（DRAFT 用例 PUT 保存并恢复）、评测集查询、`/actuator/health` 并记录平台容器 `StartedAt`/`RestartCount` 全程不变；在报告中记录 FR-008（启动 Worker 后平台不重启直接协同由 008 验收）
- [X] T027 [US6] 实跑 `python3 deploy/scripts/verify-compose-acceptance.py --phase all`（覆盖 UC-01/02/03/04/06）与 `python3 deploy/scripts/verify-migrations.py`，记录所有数值与原始输出摘要到 `verification-report.md`

**Checkpoint**: UC-06 与 FR-008（本批范围）通过

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: 文档一致性、静态检查与最终交付

- [X] T028 在 `specs/005-mysql-compose-deploy/verification-report.md` 汇总 UC-01～UC-06、FR-001～FR-008、SC-001～SC-005 的执行命令、真实输出摘要与数值（表数/外键数/Redis 停止秒数/请求次数/5xx 数/S3 字节数与 sha256/字段 diff 数）、工具实际版本、脚本路径、未完成/待复验项（如 V003 未落盘）
- [X] T029 在 WSL 检查归属文件 `git diff --check` 无行尾空白/冲突标记，确认文件属主 `shenan:shenan`，检查文档相对链接有效；确认未修改归属外文件（`git status --short` 只读核对，不 `git add`）
- [X] T030 结束前确认 Compose 最终状态（运行中或 `down` 不带 `-v`）、容器列表与端口，并再次确认 `grokcli-2api*` 容器状态未被改动

---

## Dependencies & Execution Order

### Phase Dependencies
- **Setup (Phase 1)**：T001 依赖无；T002–T004 可并行。
- **Foundational (Phase 2)**：T005→T006→T007（S3）；T008、T009、T010 可与 S3 并行但 T007 依赖 T005/T006；阻塞全部用户故事。
- **US1 (Phase 3)**：依赖 T001–T010；T012 与 T011 可并行；T013 依赖 T011；T014 依赖 T011–T013。
- **US2 (Phase 4)**：依赖 T001–T010（与 US1 编排独立：T015 用独立临时容器，可与 T011 并行）；T016 依赖 T011/T012；T017 依赖 T015。
- **US3 (Phase 5)**：T018 可与 T015 并行；T019 依赖 T011/T012/T016。
- **US4 (Phase 6)**：T020、T021 可与 T019 并行（但 T022 实跑依赖 Compose 联调栈就绪）。
- **US5 (Phase 7)**：T023/T024 依赖 T010（JAR 与镜像/Dockerfile 打包）；两者可并行（不同临时容器前缀）。
- **US6 (Phase 8)**：T026 依赖 T019/T016；T027 依赖 T013/T016/T019/T022/T025/T026。
- **Polish (Phase 9)**：依赖全部故事完成。

### Within Each User Story
- 测试与脚本先写，实跑后把通过的任务标 `[X]`；未验证不标 `[X]`。
- 组件（T005–T009）完成后才可跑 `mvn verify`。

### Parallel Opportunities
- Setup：T002、T003、T004 可并行。
- Foundational：T008、T009、T010 与 S3 组件（T005–T007）可并行。
- US1：T012（测试）与 T011（compose）可并行。
- US2：T015（MySQL 集成测试）与 T011/T012 可并行。
- US3：T018 与 T019 可并行。
- US4：T020 与 T021 可并行。
- US5：T023 与 T024 可并行。

## Parallel Example: User Story 1

```bash
# T012 组件测试（H2 伪 S3）与 T011 compose 编排不同文件，可并行推进
# T013 验收脚本依赖 T011 的 compose 文件
```

## Parallel Example: User Story 5

```bash
# T023 场景 A 与 T024 场景 B 使用不同的临时容器名前缀与端口，可并行脚本编写
```

## Implementation Strategy

### MVP First (User Story 1)
1. 完成 Setup + Foundational（T001–T010）
2. 完成 US1（T011–T014）→ 实跑 UC-01 干净起栈
3. 校验后再推进 US2

### Incremental Delivery
1. Setup + Foundational → 组件就绪
2. US1 → UC-01 一键起栈通过
3. US2 → UC-02/SC-002 真实 MySQL 闭环与重启持久化通过
4. US3 → UC-03 Redis 降级
5. US4 → UC-04 S3 校验
6. US5 → UC-05 迁移无损
7. US6 → UC-06 无 Worker 自治
8. Polish → 文档与静态检查、最终报告

## Notes
- `[P]` 仅标不同文件且无未完成依赖的任务；`[US*]` 仅故事阶段任务带；Setup/Foundational/Polish 不带故事标签。
- 每个实现任务引用 `data-model.md` 的 `Entity.field` 约束（如 T007/T015/T023 中的 `StoredObject.sha256`、`BenchmarkCase.caseKey`、`BenchmarkSuite.versionNo` 等）。
- 验证命令统一在 WSL 内执行，`mvn` 全部经 `flock -w 1800 /tmp/pa-mvn-global.lock`；禁止 Git 写操作、禁止改动归属外文件与其他容器/卷/网络。


---

## 实施记录（$speckit-implement，2026-12-24）

- T001–T030 全部完成并经真实验证；证据见 [verification-report.md](./verification-report.md)。
- 实施期间修正（已同步回 plan/research/contracts）：
  - AWS SDK v2.40 不允许同时设置 client 级 `forcePathStyle(true)` 与 `serviceConfiguration`；改为 `S3Configuration.builder().pathStyleAccessEnabled(true).chunkedEncodingEnabled(false).build()` + `requestChecksumCalculation/responseChecksumValidation WHEN_REQUIRED`（SeaweedFS 兼容必需）。
  - Maven Central 对当前出口 IP 返回 HTTP 403；宿主 `mvn` 与 Dockerfile 构建阶段均使用阿里云公共镜像 settings（`deploy/compose/maven-settings.xml`，仅构建阶段容器内使用）；未修改全局 `~/.m2/settings.xml`。
  - `S3ObjectStoreImpl.deleteByPrefix` 改为「list 一页 → 删除该页 → 从头重新 list 直至为空」，避免边删边用 continuation token 漏删；真实 SeaweedFS 上已验证批量删除 3 个对象且独立客户端 list 为空。
  - 场景 B 的 H2 导出中 JSON 列经 JDBC 为 Base64 字符串，脚本解码为 JSON 文档后导入 MySQL JSON 列；已实测 116 个字段值 0 差异。
- 验证结论摘要：`mvn -f services/benchmark-platform/platform-app/pom.xml verify` 27 tests / 0 failures / 0 errors / 1 skipped（被跳过的仅是按系统属性条件启用的 `H2SampleExportTest`，由 `verify-migrations.py` 显式启用并执行；`S3ObjectStoreComposeIT` 由 `verify-s3.py` 显式启用并执行）；Compose 验收 `--phase all` 五个阶段全部 PASS；`verify-migrations.py` 场景 A/B 全部 PASS。
- 未完成/待复验：`db/schema` 当前只有 V001/V002，场景 A 当前断言 `addedMigrations=[]`；008 落地 `V003__benchmark_run_coordination.sql` 后由 lead/008 原样重跑 `python3 deploy/scripts/verify-migrations.py --scenario a` 复验「仅新增 version 003、旧列 0 差异、新列默认值记录」。Worker 相关降级/恢复协同由 008 闭环验收（005 仅提供 `RedisCoordinationProbe`/`RedisLeaseNotifier` 组件并验证平台容器不重启自动恢复 Redis 连接）。
