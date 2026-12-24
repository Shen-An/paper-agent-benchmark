# Research · Phase 0

本文件记录 `$speckit-plan` 阶段已实测确认的技术决策。实测事实来自 lead 的 `/home/shenan/.local/share/pa-agent-handoff/DSH_SANDBOX_FACTS.md` 与本次在 WSL 内的验证。

## R1 对象存储实现：SeaweedFS 替代 MinIO

- **Decision**: `deploy/compose` 的 `s3` 服务使用 `chrislusf/seaweedfs:latest`（本地缓存摘要 `sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef`，版本 `30GB 4.59 60e76eee9 linux amd64`），命令 `weed server -dir=/data -s3 -s3.port=8333 -s3.config=/etc/seaweedfs/s3.json -master.port=9333 -filer.port=8888 -volume.port=8080 -volume.max=8`。业务代码只依赖 S3 协议。
- **Rationale**: MinIO 在 Docker Hub / quay.io 已关闭匿名拉取（实测 401）；规格 §2.1 与假设 1 允许替换为 SeaweedFS 等 S3 兼容实现且业务代码零改动。
- **Alternatives**: MinIO（拉不到）；自建 S3 桩（不是真实 S3 协议实现，验收价值低）。
- 镜像内 `/usr/bin/weed`、`/usr/bin/curl`、`/usr/bin/wget` 均存在；健康检查用 `curl -fsS http://127.0.0.1:8888/`（filer 返回 200）；直连 8333 未签名返回 403 说明鉴权生效。日志中的 `Iceberg REST Catalog Server Fail to serve` / `Lance Namespace Server Fail to serve` 为无害噪音。

## R2 AWS SDK v2 同步 S3 客户端

- **Decision**: `software.amazon.awssdk:bom:2.40.0`（import）+ `software.amazon.awssdk:s3` + `software.amazon.awssdk:url-connection-client`；`S3Client.builder().httpClientBuilder(UrlConnectionHttpClient.builder()).endpointOverride(URI.create(endpoint)).region(Region.of(region)).credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(ak, sk))).serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).chunkedEncodingEnabled(false).build()).requestChecksumCalculation(WHEN_REQUIRED).responseChecksumValidation(WHEN_REQUIRED).build()`；`S3Presigner` 同配置（`pathStyleAccessEnabled(true)`）用于短期预签名 GET。实现时发现 AWS SDK v2.40 不允许 client 级 `forcePathStyle(true)` 与 serviceConfiguration 同时设置（启动抛 `IllegalStateException`），且默认 aws-chunked 流式载荷签名不被伪 S3/SeaweedFS 兼容（PUT 请求体被加分块头导致 size 不符），因此改为 serviceConfiguration 的 `pathStyleAccessEnabled(true)` + `chunkedEncodingEnabled(false)`；SDK 2.40 默认新增的 payload checksum 也改 `WHEN_REQUIRED` 避免向 SeaweedFS 发送额外校验头。
- **Rationale**: `UrlConnectionHttpClient` 轻量低内存（相对 netty）；`forcePathStyle(true)` 是容器网络访问 SeaweedFS 必需；SDK v2 已预缓存进 `~/.m2`（2.40.0）。
- **Alternatives**: 手写 SigV4 HTTP 客户端（重复造轮子）；MinIO SDK（绑定单一实现，违背只依赖 S3 协议）。

## R3 SHA-256 不依赖 ETag，走对象 metadata + head/回读

- **Decision**: `put` 时带 `Metadata: {"sha256": <lower-hex>}` 与 `ContentType`，上传后 `headObject` 读取 `metadata().get("sha256")` 与 `contentLength()` 比对；若存储未返回 metadata sha256，则 `getObject` 回读字节重算 SHA-256 比对；不一致时删除该对象并抛 `StorageIntegrityException`，不返回成功。`stat` 返回 `size`、`contentType`、`sha256`（来自 metadata；缺失时由调用方决定是否回读，接口标注 `sha256` 可能为 null 或由实现回读保证非空）。
- **Rationale**: lead 实测 HeadObject 响应头返回 `x-amz-meta-sha256` 与 `Content-Length`；SeaweedFS 的 ETag 不保证是内容 MD5/SHA-256。
- **Alternatives**: 拿 ETag 当 MD5/SHA-256（不可靠，明确禁止）。

## R4 同名 key 策略：覆盖写 + 完整校验通过才成功

- **Decision**: `put` 对同 key 采用覆盖写（幂等），以 `PutObject` 原子替换后校验 size 与 sha256 一致才返回成功；`get` 返回字节 + contentType + sha256。写入 `contracts/storage-api.md`。若实现水文（并发写同 key）后写覆盖先写，校验失败的写入不返回成功。
- **Rationale**: 证据文件按 key 重试上传是常态，覆盖写幂等便于重试；S3 PutObject 为原子对象替换，不产生半截对象。校验失败删除对象并抛错，避免残缺对象被当作成功。
- **Alternatives**: 拒绝同名（412/409）——让重试变得复杂且无查询头语义，不选。

## R5 key 规则

- **Decision**: 仅允许以 `evidence/` 或 `artifacts/` 开头的相对 key；禁止前导 `/`、禁止反斜杠 `\`、禁止任何 `..` 路径段（拆分 `/` 后逐段检查）、禁止空段 `//`、禁止空 key；`deleteByPrefix` 仅允许上述业务前缀且不接受 `..`。`evidence/runs/{runId}/...` 是 008 的约定细分前缀。
- **Rationale**: 规格 FR-006 要求对象位于约定业务前缀下，防止用户本机路径或越权前缀写入/删除。
- **Alternatives**: 运行期只做 stats 前缀检查——不选，纯函数校验最易测。

## R6 Redis：只做协调探针，绝不进业务事实路径，不进 Actuator health 聚合

- **Decision**: `spring-boot-starter-data-redis`（Boot 4 无 `spring-boot-starter-redis`），`spring.data.redis.repositories.enabled=false`、`connect-timeout: 500ms`、`timeout: 500ms`、host/port 显式占位符 `REDIS_HOST`/`REDIS_PORT`（不配置密码，宿主无密码 Redis）；`application.yml` 设 `management.health.redis.enabled: false`，避免 Redis 停止时 `/actuator/health` 503 DOWN 导致 Docker 判 unhealthy。`RedisCoordinationProbe` 独立封装：`ping()`/`probe()` 写临时 key（`SET key value PX 5000`→`GET`→`DEL`），全部 `try/catch` 降级为 `isAvailable()==false` 并记 WARN/debug 元数据日志（不含凭据）；Lettuce 自动重连，恢复后探针自动转 true，无需重启平台。`RedisLeaseNotifier` 供 008 复用（发布/撤销唤醒通知，失败返回 false）。
- **Rationale**: FR-005/UC-03/SC-004 要求 Redis 停止 ≥60s 期间平台 0 次 5xx、容器不重启、恢复自动重连；lead 已实测 `management.health.redis.enabled` 默认 true 会破坏健康检查。业务 Repository/Service 不注入 Redis。
- **Alternatives**: 把 Redis 探针做成 Actuator HealthIndicator 并加入聚合——会让 `/actuator/health` 在 Redis 停止时非 200，违反 FR-005，不选。Compose 验收通过停止期间 API 全 200、容器 StartedAt/RestartCount 不变、恢复后平台日志探针状态由 DOWN 恢复 UP 来证明。

## R7 S3 启动行为：enabled=true 时启动 ensureBucket 幂等建桶

- **Decision**: `platform.storage.s3.enabled=true` 时注册 `S3Client`（`url-connection-client` 同步）与 `S3ObjectStore` Bean，并在 `@PostConstruct`/`InitializingBean` 中调用 `ensureBucket()`：`headBucket` 命中即成功；异常且状态码 404（`NoSuchBucket`/`S3Exception` status 404）则 `createBucket`，并捕获 `BucketAlreadyOwnedByYou`/`BucketAlreadyExists`/409 视为成功；其他异常（S3 不可达）记录错误日志并抛出 `IllegalStateException` 使容器启动失败并依赖 `restart: unless-stopped` 重试（Compose 中 `s3` 健康后才启动 `platform-app`，正常不会触发）。S3 不接入 `/actuator/health` 聚合，运行期 S3 短暂故障不使健康检查永久 DOWN。`enabled=false`（本地 H2 默认、测试 profile）时不创建 `S3Client`/`S3ObjectStore` Bean，调用方用 `ObjectProvider<S3ObjectStore>` 可选注入。
- **Rationale**: 规格要求 Compose 下 S3 真实连通且桶存在；启动失败快速暴露配置错误并由容器重启重试；本地默认关闭保留无外部存储开发模式。
- **Alternatives**: 后台异步建桶——启动即健康但桶可能尚未就绪，不选。

## R8 Maven 依赖与并发构建

- **Decision**: `platform-app/pom.xml` `<properties>` 增加 `<aws.sdk.version>2.40.0</aws.sdk.version>`，`dependencyManagement` import `software.amazon.awssdk:bom:${aws.sdk.version}`，新增 `spring-boot-starter-data-redis`、`software.amazon.awssdk:s3`、`software.amazon.awssdk:url-connection-client`；保留既有依赖、`<resources>` 打包 `db/schema` 与插件。每次 `mvn` 用 `flock -w 1800 /tmp/pa-mvn-global.lock mvn ...` 包裹；只跑 `-f services/benchmark-platform/platform-app/pom.xml verify`，不跑父反应堆。构建期间 Maven Central 对当前出口 IP 返回 403：宿主 `mvn` 用 `-s deploy/compose/maven-settings.xml`（或 `~/.local/tools/mvn-settings-mirror.xml`，两者均仅配置阿里云公共镜像）；Dockerfile 构建阶段 COPY `deploy/compose/maven-settings.xml` 到 `/tmp` 后 `mvn -s /tmp/maven-settings.xml`。该 mirror 不写入仓库持久 Maven 配置，容器内/宿主都不影响他人设置。
- **Rationale**: 与 lead 实测坐标一致（`spring-boot-starter-data-redis` 存在，`spring-boot-starter-redis` 404）；并行子代理共享 `~/.m2` 需要 flock。

## R9 容器镜像：多阶段 + 非 root + BuildKit 缓存

- **Decision**: `platform-app/Dockerfile`：构建阶段 `maven:3.9-eclipse-temurin-21`，先复制父 POM、`db/schema`、模块 POM 与 `deploy/compose/maven-settings.xml` 到 `/tmp/maven-settings.xml`，`mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml dependency:go-offline -DskipTests`（挂载 `--mount=type=cache,target=/root/.m2`），再复制 `src`，同参数 `package -DskipTests`；运行阶段 `eclipse-temurin:21-jre`，创建非 root 用户 `paperagent`（uid/gid 10001）运行 `sh -c 'exec java $JAVA_TOOL_OPTIONS -jar /app/app.jar'`，`EXPOSE 8080`，`HEALTHCHECK CMD curl -fsS http://127.0.0.1:8080/actuator/health | grep -q '"UP"' || exit 1`（镜像内实测含 curl/wget）。build context 为仓库根（`context: ../..`），`.dockerignore` 排除 `.git`、`docs`、`specs`、`vendor`、`**/target`、`node_modules`、`deploy/**`（唯一例外 `!deploy/compose/maven-settings.xml`）等；但**不要**排除 `db/schema`（需要打入 JAR 资源）或 `services/benchmark-platform/platform-app/src` 与两个 POM。
- **Rationale**: 规格 FR-001 要求可复现构建与 `SERVER_ADDRESS=0.0.0.0` 监听；非 root 减少容器权限面；`--mount=type=cache` 加速重复构建。

## R10 Compose 编排与网络

- **Decision**: `deploy/compose/docker-compose.yml` 顶层 `name: paper-agent-bench`；网络 `platform-net`（`name: paper-agent-platform-net`，`internal: false`）供 `mysql`/`redis`/`s3`/`platform-app` 使用；另声明 `sandbox-net`（`name: paper-agent-sandbox-net`，`internal: true`）仅声明给 006/008 沙箱使用，005 服务不接入。`mysql:8.4` 命令参数 `--character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+00:00 --innodb-buffer-pool-size=256M --max-connections=100`，卷 `mysql-data:/var/lib/mysql`，端口 `127.0.0.1:${MYSQL_HOST_PORT:-13306}:3306`，健康检查 `mysqladmin ping -h 127.0.0.1 -uroot -p"$$MYSQL_ROOT_PASSWORD" --silent`；`redis:7` `redis-server --appendonly yes`，仅 `expose: ["6379"]`，卷 `redis-data:/data`；`s3` 见 R1，卷 `s3-data:/data`，配置只读挂载 `./seaweedfs-s3.json:/etc/seaweedfs/s3.json:ro`，可选回环端口 `127.0.0.1:${S3_HOST_PORT:-18333}:8333`（仅验收脚本用，可被 `S3_PUBLISH_PORT` 控制？——固定映射到回环 18333 作为独立 S3 客户端验收入口，不影响内部端点 `http://s3:8333`）；`platform-app` 构建 context `../..`，镜像 `paper-agent-bench/platform-app:0.1.0-SNAPSHOT`，`depends_on` mysql/redis/s3 `service_healthy`，端口 `127.0.0.1:${PLATFORM_HOST_PORT:-18080}:8080`，只接 `platform-net`，`mem_limit: 1g`、`JAVA_TOOL_OPTIONS=-Xmx512m`，语料只读挂载与 env 见 R11；`restart: unless-stopped`（s3/mysql/redis/platform-app）。`x-` 锚点复用 env。
- **Rationale**: 与 `DSH_SANDBOX_FACTS.md` 统一配置键名和网络契约一致（平台网络名、sandbox-net internal、服务名端口 `mysql:3306`/`redis:6379`/`s3:8333`）；内存预算 mysql 1200m + platform 1g + s3 512m + redis 256m = 2968m < 4GiB。
- **Alternatives**: 把 mysql/redis/s3 接 `sandbox-net`——违反隔离边界，绝不。发布 Redis 宿主端口——与同机 `grokcli-2api-redis` 冲突且违背规格，绝不。

## R11 配置外部化与本地兼容

- **Decision**: `application.yml`：保留 `server.address=${SERVER_ADDRESS:127.0.0.1}`、`DB_*`、`FLYWAY_ENABLED`；新增
  - `spring.data.redis.host: "${REDIS_HOST:127.0.0.1}"`、`port: "${REDIS_PORT:6379}"`、`repositories.enabled: false`、`connect-timeout: 500ms`、`timeout: 500ms`（不写 `password`）。
  - `management.health.redis.enabled: false`。
  - `paper-agent.corpus.store-dir: "${PAPER_AGENT_CORPUS_STORE_DIR:/home/shenan/paper-agent-corpora}"`。
  - `platform.storage.s3.enabled: "${S3_ENABLED:false}"`、`endpoint: "${S3_ENDPOINT:http://127.0.0.1:18333}"`、`region: "${S3_REGION:us-east-1}"`、`bucket: "${S3_BUCKET:paper-agent-evidence}"`、`access-key: "${S3_ACCESS_KEY:}"`、`secret-key: "${S3_SECRET_KEY:}"`（显式占位符避免 relaxed binding 踩坑）。
  - `paper-agent.release.signing-key-2026` 复用既有 `PAPER_AGENT_RELEASE_KEY_2026` 配置键（`paper-agent.signing.public-keys.release-key-2026`）；`paper-agent.worker.token: "${PAPER_AGENT_WORKER_TOKEN:}"` 预留给 008（本批不实现 Worker 接口）。
  - `application-test.yml`：保持 H2 与 `dev-header-auth-enabled: true`，加 `platform.storage.s3.enabled: false`、`management.health.redis.enabled: false`（即使 test 下不连 Redis 也不影响 health）。
- **Compose env**：`platform-app` 传 `DB_URL=jdbc:mysql://mysql:3306/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false`、`DB_USERNAME`/`DB_PASSWORD`（来自 `MYSQL_*` 同值变量）、`DB_DRIVER=com.mysql.cj.jdbc.Driver`、`FLYWAY_ENABLED=true`、`SERVER_ADDRESS=0.0.0.0`、`SERVER_PORT=8080`、`REDIS_HOST=redis`、`REDIS_PORT=6379`、`S3_ENABLED=true`、`S3_ENDPOINT=http://s3:8333`、`S3_REGION=us-east-1`、`S3_BUCKET=paper-agent-evidence`、`S3_ACCESS_KEY`/`S3_SECRET_KEY`、`PAPER_AGENT_DEV_HEADER_AUTH=${PAPER_AGENT_DEV_HEADER_AUTH:-false}`、`PAPER_AGENT_RELEASE_KEY_2026=${PAPER_AGENT_RELEASE_KEY_2026:-}`、`PAPER_AGENT_WORKER_TOKEN=${PAPER_AGENT_WORKER_TOKEN:-}`、`PAPER_AGENT_CORPUS_STORE_DIR=/corpora`；挂载 `${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}:/corpora:ro`。`docker-compose.local.yml` 只设 `platform-app`：`PAPER_AGENT_DEV_HEADER_AUTH: "true"`，其余继承/透传 `${PAPER_AGENT_RELEASE_KEY_2026:-}`、`${PAPER_AGENT_WORKER_TOKEN:-}`。
- **Rationale**: 规格要求所有外部依赖可经 env 配置，且本地 H2/无外部存储开发模式正常；显式占位符避免 S3_ACCESS_KEY 之类的 relaxed binding 失效。`.env` 存放 `MYSQL_ROOT_PASSWORD`、`MYSQL_APP_PASSWORD`、`S3_ACCESS_KEY`、`S3_SECRET_KEY` 等；`.env.example` 给出非敏感开发默认值（`paper-agent-dev-access-key` / `paper-agent-dev-secret-key-2026`、`paper-agent-dev-db-pass-2026`、`paper-agent-dev-root-pass-2026`）。

## R12 开发身份头与联调

- **Decision**: 基础 Compose `PAPER_AGENT_DEV_HEADER_AUTH=false`（遵循规格 §2.2 默认关闭）；联调/验收通过 `-f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml` 开启 true。联调时 `PAPER_AGENT_RELEASE_KEY_2026` 由验收脚本用 `openssl ecparam -name secp384r1 -genkey` 或 Java/Python 生成 P-384 密钥对并把公钥（Base64 DER）写入 `deploy/compose/.env`（不入库，脚本清理/保留本地开发值均可；报告中不打印私钥/凭据）。用例、评测集、模型部署、Agent 发布通过既有 `/api/v1/admin/**` API 完成，请求头 `X-Paper-Agent-User: admin`、`X-Paper-Agent-Role: ADMIN`。
- **Rationale**: 规格 §2.2 明确默认关闭、联调显式开启；既有 `AdminAuthorizer` 只认 dev header，不改鉴权代码。

## R13 异常映射兜底（409/422）

- **Decision**: `GlobalExceptionHandler` 新增（保持既有 `ApiException` 与通用 `Exception`→500 处理器顺序与行为）：
  - `org.springframework.dao.DuplicateKeyException` → `409`、`application/problem+json`，`code="RESOURCE_CONFLICT"`（若未被服务层具体捕获，如模型部署重复 ID 的并发写）。
  - `org.springframework.web.bind.MissingServletRequestParameterException` / `MethodArgumentTypeMismatchException` → `422`，`code="INVALID_REQUEST"`。
  - `org.springframework.http.converter.HttpMessageNotReadableException` → `422`，`code="INVALID_REQUEST_BODY"`。
  既有验证类 `MethodArgumentNotValidException` 等保持由 Spring 默认或 500 现状；只做最小兜底、不引入 500→4xx 的大范围行为变化，不改 `BenchmarkCaseService` 已捕获的具体 409 错误码。
- **Rationale**: FR-003 要求唯一约束冲突稳定返回 409 而非 500；既有 `BenchmarkCaseService`/`BenchmarkSuiteService`/`AgentService` 已把常见重复捕获成具体 code；`ModelDeploymentService.create` 对重复 ID 先查后插，在并发下可能漏出 `DuplicateKeyException` 到 500，增加全局 409 兜底消除该风险，且不改变既有成功/冲突行为。非法 JSON 请求体返回 422 而非 500 保持向后兼容。

## R14 真实 MySQL 8.4 集成测试（默认随 `mvn verify` 执行）

- **Decision**: `MySql84IntegrationTest` 用 `docker` CLI（`ProcessBuilder`，PATH 在 WSL 下含 `/snap/bin`；构建时若 `mvn` 由 env.sh 运行则 PATH 已含 `/snap/bin`）启动一个带标签 `paper-agent.test=005-mysql-it`、名字前缀 `pa-005-mysql-it-<随机>` 的临时 `mysql:8.4` 容器，随机空闲回环端口（`ServerSocket(0)` 取空闲端口，`--network bridge -p 127.0.0.1:<port>:3306`），`MYSQL_ROOT_PASSWORD` 随机测试值、`MYSQL_DATABASE=paper_agent`、`MYSQL_USER=paper_agent`、`MYSQL_PASSWORD` 随机值，启动后轮询 `mysqladmin ping`/TCP+JDBC 就绪最多 90s（实测约 15–30s）；用 `@DynamicPropertySource` 注入真实 JDBC URL 与 Flyway 配置启动 `@SpringBootTest(webEnvironment=RANDOM_PORT)`；`@AfterAll` 仅 `docker rm -f` 自己创建的那个容器（及匿名卷？MySQL 镜像不声明 VOLUME，无需单独卷清理）。可用 `-DpaperAgent.it.mysql=false`（或 env `PAPER_AGENT_IT_MYSQL=false`）跳过，默认开启；如果 Docker 不可用应让测试失败或明确报告跳过（默认启用，失败即测试失败以便暴露环境问题；报告如实记录）。
- **测试覆盖**：Flyway V001+V002（读取 `db/schema` 现有迁移，008 加入 V003 后也自动执行）、12 张业务表（`information_schema.tables` where `table_schema='paper_agent'`）与 0 外键、`users` 2 行/`agents` 1 行；真实 API 流程（ES384 生成 P-384 密钥→签名 manifest→`POST /api/v1/admin/agents/paper-agent/releases`→`PUT active-release`→`GET /api/v1/agents`；模型部署登记 `LOCAL_ENDPOINT`；用例创建（中文+emoji）→提交→审核通过；评测集创建→发布；重复 `case_key+version` 返回 409；重复 `suite_key+version_no` 构造并发/直接重复发布验证 409 或通过 SQL 直接插入重复触发 DuplicateKey→409 兜底；`DATETIME(6)` UTC 往返一致、`JSON` 列写入/读取、中文/emoji 查询一致）；直接 JDBC 查询 MySQL 核对各表行与 JSON 内容。
- **Rationale**: SC-002 要求真实 MySQL 8.4 集成测试覆盖全流程，Testcontainers 依赖未缓存，用 Docker CLI 直接启停最小依赖（镜像已缓存 `mysql:8.4`），不污染共享 `~/.m2` 之外环境。

## R15 Compose 验收与迁移脚本

- **Decision**:
  - `deploy/scripts/verify-compose-acceptance.py`（Python 3 标准库 + `subprocess` 调 `/snap/bin/docker` + `urllib.request`）：项目 `paper-agent-bench`，显式 `--env-file deploy/compose/.env`；若 `.env` 不存在则从 `.env.example` 复制（不打印凭据）；生成 P-384 签名密钥对（用 `openssl` 生成 PEM，提取 DER 公钥 Base64 写入 `.env` 的 `PAPER_AGENT_RELEASE_KEY_2026`，私钥临时写 `deploy/compose/.verify-signing-key.pem` 并在结束时删除——或者把私钥完全留在内存用 Python `cryptography`？项目只要求标准库，可用 `openssl` 子进程对规范化 JSON 签 P1363 格式：`openssl dgst -sha384 -sign key.pem -sigopt ecdsa_padding:p1363`？不确定 OpenSSL 3 的 `-sigopt`；更稳妥在脚本中生成密钥后用 `openssl pkeyutl` 或 `openssl dgst -sha384 -sign` 会输出 DER ECDSA-Sig-Value（非 P1363），需要转换为 96 字节 raw r||s。可以用纯 Python 解析 DER 并转 P1363；或用 `cryptography` 库若可用（已装 41.0.7，但为了脚本可移植可不依赖）。方案：openssl 生成 PKCS#8 EC key 与 X.509 SPKI 公钥；签名用 `openssl dgst -sha384 -sign` 得 DER，再纯 Python ASN.1 解析 (r,s) 转 96 字节，Base64URL 无 padding。规范 JSON（RFC 8785 风格，key 排序、无空格、UTF-8 中文不转义——Python `json.dumps(ensure_ascii=False, separators=(',',':'), sort_keys=True)` 对 ASCII key、字符串值、整数/布尔/数组/对象即可与 Java `CanonicalJson` 输出一致）。
  - 脚本包含子命令或分阶段：`--phase all` 依次执行 UC-01（3 次 down/up 循环 + 1 次 down -v/up 干净起栈；验证 health、12 表、0 外键、种子行、redis PING、S3 桶存在）、UC-02（API 闭环 + down/up 持久化 + SQL 核对 + 409）、UC-03（stop redis 并真实等待 ≥60s，期间循环调用列表/新增/健康检查，统计请求数与 5xx 数、平台 StartedAt/RestartCount 不变；start redis 后等待探针恢复，日志/探针依据）、UC-04（用 `deploy/scripts/verify-s3.py` 及平台 S3ObjectStore 验证：独立客户端 `curl --aws-sigv4` 上传 >1MiB 中文+随机二进制到 `evidence/runs/verify-.../...`，下载比对长度与 SHA-256；平台侧通过在真实 Compose 上跑 `mvn -f platform-app/pom.xml test -Dtest=S3ObjectStoreComposeIT -DpaperAgent.s3.compose.endpoint=http://127.0.0.1:18333 ...` 或由平台 JUnit 测试 profile 连真实 S3 验证 `S3ObjectStore` 上传→回读校验，独立客户端下载平台上传的对象一致；再删除并 head/list 确认不存在）、UC-06（全程不启动 Worker，平台 UP、StartedAt 不变）。
  - `deploy/scripts/verify-migrations.py`（实际实现，最终版）：场景 A 用独立临时 MySQL 容器（`pa-005-mig-a-<rand>`，label `paper-agent.test=005-mig-a`，随机回环端口）先以环境变量 `SPRING_FLYWAY_TARGET=2`（relaxed binding 到 `spring.flyway.target`）启动打包 JAR 迁移到 V2 后停止，写入代表性旧数据（SQL 直插：复用种子 `paper-agent`，1 条 ES384 已签名 agent_release、1 个 model_deployments、2 个 APPROVED 用例、1 个已发布 suite、1 条 benchmark_runs 历史行），对 12 表按主键排序逐字段快照 V001 旧列（SQL `JSON_OBJECT` 逐行取 `--raw` 输出，NULL 显式保留；时间按 UTC 字符串微秒），再用完整 JAR（不带 target，开启 dev header auth，独立空闲端口）启动触发 Flyway 升级；断言 `flyway_schema_history` 版本 1、2 的 checksum/success/script 不变且只新增 `db/schema` 动态发现的后续 `V*.sql`（当前仅 V001/V002 → `addedMigrations=[]`；008 加入 `V003__benchmark_run_coordination.sql` 后自动断言新增且仅新增 `003` success=1），比较旧列快照 0 差异，存在新版本时通过 `information_schema.columns` 发现新增列并记录其 `column_default/is_nullable/valuesPerRow`，信息 schema 业务表 12/外键 0，HTTP 接口读取旧记录 200 并核对中文/JSON 内容。场景 B：`verify-migrations.py` 调 `mvn -q -s deploy/compose/maven-settings.xml -f platform-app/pom.xml test -Dtest=H2SampleExportTest -DpaperAgent.it.mysql=false -DpaperAgent.export.dir=<临时目录>`，该测试以 `@ActiveProfiles("test")` 在 H2 内存库经真实管理 API 写样本、用 `JdbcTemplate` 导出 12 表按主键排序的 JSON（H2 的 JSON 列经 JDBC 返回字节/字符串，导出为 Base64，脚本 `decode_sample_value` 解码还原为 JSON 文档——已用实际导出核对）；随后起全新 `pa-005-mig-b-<rand>` 容器，完整 JAR 启动触发 Flyway 建表后停止，删除种子 `users`/`agents` 后按逻辑依赖顺序 `users → agents → agent_releases → model_deployments → benchmark_cases → benchmark_suites` 通过 `docker exec -i <container> mysql` 的 stdin 导入带 UTF-8 的 SQL；再逐行核对 12 表（非空表 9 行）行数、116 个字段值、JSON 内容 0 差异；再用完整 JAR 启动跑管理接口查询（模型、用例、草稿/已发布评测集、Agent、列表）并 `POST /api/v1/admin/benchmark-suites/SV-2026-12-24-v0/versions` 成功发布 `SV-2026-12-24-v2`；临时文件都在系统临时目录/`~/.cache/pa-005-verify` 并结束即清理，不写入仓库。
  - **Rationale**: 规格要求可复跑脚本；Python 标准库跨依赖少；迁移在真实 MySQL 8.4 容器与打包 JAR 上执行，不污染 `paper-agent-bench` 命名卷。
- **Alternatives**: 手工记录验收命令（不可复跑）——不选；Testcontainers（未缓存）——不选。

## R16 版本与验收环境（实测）

- JDK：Temurin `21.0.13.1+2`（`/home/shenan/.local/tools/jdk-21.0.13.1+2`）
- Maven：`3.9.16`（`/home/shenan/.local/tools/apache-maven-3.9.16`）
- Docker：`29.10.0`（snap，`/snap/bin/docker`）；Docker Compose：`v5.7.2`
- SeaweedFS：`30GB 4.59 60e76eee9 linux amd64`（`chrislusf/seaweedfs:latest` 镜像摘要 `sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef`）
- MySQL：`mysql:8.4` 镜像摘要 `40cbe63f35f4...`（具体版本在报告中由 `SELECT VERSION()` 记录）；Redis：`redis:7` 镜像摘要 `19f8c410eb39`
- Python：3.12.3；OpenSSL 3.0.13；`cryptography 41.0.7` 已装（脚本优先用标准库 + openssl，避免额外依赖）
