# Verification Report · 005-mysql-compose-deploy（R07 增量）

**Date**: 2026-12-24（UTC 记录，WSL Ubuntu-24.04 本地时间为 UTC+8）
**Branch**: `feature/shenan`（未执行任何 git 暂存/提交/推送/分支操作）
**Spec**: [spec.md](./spec.md) · **Plan**: [plan.md](./plan.md) · **Tasks**: [tasks.md](./tasks.md)

## 1. 实际工具版本（WSL 内实测）

| 工具 | 版本 / 路径 |
| --- | --- |
| JDK | Temurin `21.0.13.1+2`（`java version "21.0.13.1" 2026-11-17 LTS`，`/home/shenan/.local/tools/jdk-21.0.13.1+2`） |
| Maven | Apache Maven `3.9.16`（`/home/shenan/.local/tools/apache-maven-3.9.16`） |
| Docker Engine | `Docker version 29.10.0, build fdd4b8e`（snap 版，`/snap/bin/docker`） |
| Docker Compose | `v5.7.2` |
| SeaweedFS | `30GB 4.59 60e76eee9 linux amd64`（镜像 `chrislusf/seaweedfs:latest`，ID `99e4fa17c0e5`） |
| MySQL | `8.4.13`（镜像 `mysql:8.4`，ID `40cbe63f35f4`；容器 `SELECT VERSION()` 实测 `8.4.13`） |
| Redis | `redis:7`（镜像 ID `19f8c410eb39`，`redis-cli PING` = `PONG`） |
| Python | `3.12.3`；OpenSSL `3.0.13` |
| 基础镜像 | `maven:3.9-eclipse-temurin-21`（`99e61abcff91`）、`eclipse-temurin:21-jre`（`29a28010cbba`） |

持久工具链加载：`source /home/shenan/.local/tools/env.sh`。
说明：Maven Central 在本次会话中对当前出口 IP 返回 HTTP 403；宿主 `mvn` 与 Dockerfile 构建阶段统一加 `-s deploy/compose/maven-settings.xml`（仅配置阿里云公共镜像，不修改全局 `~/.m2/settings.xml`）。

## 2. 执行摘要

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 自动化测试（H2 既有 + 新增组件 + 真实 MySQL 8.4 集成测试） | `source /home/shenan/.local/tools/env.sh && cd /home/shenan/github/paper-agent-benchmark && flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s deploy/compose/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml verify` | **BUILD SUCCESS**；`Tests run: 27, Failures: 0, Errors: 0, Skipped: 1`（被跳过的 1 个是 `H2SampleExportTest`，按设计仅在 `-DpaperAgent.export.dir` 设置时运行，由 `verify-migrations.py` 显式启用并通过；`S3ObjectStoreComposeIT` 不在常规 `mvn verify` 中运行，由 `verify-s3.py` 显式启用并通过） |
| Compose 真实验收（UC-01/02/03/04/06） | `python3 deploy/scripts/verify-compose-acceptance.py --phase all --report /tmp/pa-005-acceptance-report.json` | **EXIT 0，五阶段全部 PASS**（UC-01 140.99s、UC-02 35.23s、UC-03 136.81s、UC-04 77.19s、UC-06 11.56s） |
| S3 独立客户端 + 平台组件交叉验证（由 UC-04 调用） | `python3 deploy/scripts/verify-s3.py`（由 `verify-compose-acceptance.py --phase uc04` 调起） | **EXIT 0，`ok=true`**（>1 MiB 两个方向字节与 SHA-256 均一致，删除后 HEAD 404/list 空） |
| 迁移验证 UC-05（场景 A/B） | `python3 deploy/scripts/verify-migrations.py --report /tmp/pa-005-migrations-full.json` | **EXIT 0，`ok=true`**（场景 A：123 字段比对 0 差异；场景 B：9 行 / 116 字段比对 0 差异） |
| 边界检查（前后） | `docker ps -a --format '{{.Names}} {{.Status}}'` | `grokcli-2api`（Up, unhealthy，原有状态）、`grokcli-2api-postgres`（Up, healthy）、`grokcli-2api-redis`（Up, healthy）全程未变；各验收阶段内脚本均在前后快照断言未变 |

## 3. 自动化测试（SC-002、FR-001、FR-003、FR-005、FR-006）

`mvn -B -s deploy/compose/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml verify` 最终一次输出摘要（2026-12-24，UTC 约 03:49 后）：

```text
[INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.storage.S3ObjectStoreTest
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.redis.RedisProbeTest
MYSQL84_IT_OK version=8.4.13 tables=12 fks=0
[INFO] Tests run: 1, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.integration.MySql84IntegrationTest
[WARNING] Tests run: 1, Failures: 0, Errors: 0, Skipped: 1 -- in org.paperagent.platform.integration.H2SampleExportTest
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.config.SchemaContractTest
[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.web.BenchmarkCaseSuiteApiTest
[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.web.PlatformApiTest
[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0 -- in org.paperagent.platform.web.ErrorMappingTest
[WARNING] Tests run: 27, Failures: 0, Errors: 0, Skipped: 1
[INFO] BUILD SUCCESS
```

- 既有 H2 测试全部保留并通过：`SchemaContractTest`（2：12 业务表 + `flyway_schema_history` 恰好、0 外键、rsi_experiments 无派生列）、`PlatformApiTest`（4）、`BenchmarkCaseSuiteApiTest`（4），未修改既有测试断言。
- `MySql84IntegrationTest`（默认随 `verify` 运行，`-DpaperAgent.it.mysql=false` 可跳过；本次**未跳过**）用 `docker` CLI 启动临时 `mysql:8.4` 容器（名字前缀 `pa-005-mysql-it-`、label `paper-agent.test=005-mysql-it`、随机回环端口、随机口令；耗时约 12s），`@AfterAll` 只 `docker rm -f` 自建容器。实测覆盖：
  - Flyway 在空库执行 `db/schema/V*.sql`（当前 V001、V002），`SELECT VERSION()`=`8.4.13`，`@@global.time_zone`=`+00:00`（或 UTC），库字符集 `utf8mb4` / `utf8mb4_unicode_ci`；
  - `information_schema.tables`（`table_schema='paper_agent'`）业务表 **12** + `flyway_schema_history`；`FOREIGN KEY` 计数 **0**；`users` 2 行、`agents` 1 行（`paper-agent` 启用）；
  - ES384 P-384 签名发布（Java `KeyPairGenerator("EC")`/`secp384r1`、`SHA384withECDSAinP1363Format`、Base64URL 无 padding 96 字节签名；公钥为 Base64 X.509 DER 注入 `paper-agent.signing.public-keys.release-key-2026`）、`PUT active-release`、公开目录 `GET /api/v1/agents` 返回 `activeRelease=0.4.4-mysql-it` 与 capabilities；重复发布返回 409 `RELEASE_ALREADY_EXISTS`；
  - 模型部署登记（`LOCAL_ENDPOINT`，中文/emoji displayName 与 JSON 参数）→ MySQL `model_deployments` 行核对、`revision_status=UNPINNED`、`fingerprint IS NULL`、`parameters`/`endpoint_policy` JSON 值核对；重复 ID 返回 409 `MODEL_DEPLOYMENT_ALREADY_EXISTS`；
  - 用例创建（中文+emoji 标题/输入/期望/理由）→提交（`IN_REVIEW`）→审核通过（`APPROVED`），直接 SQL 核对 `benchmark_cases` 行、`JSON_VALID(source_refs)=1`、`JSON_VALID(expectation)=1`、JSON 内容与 API 往返一致；重复 `case_key+version` 返回 409 `CASE_VERSION_EXISTS`；软删除行（`deleted_at IS NOT NULL`）API 单查 404、列表不可见；恢复后单查 200；
  - `DATETIME(6)` 固定微秒时刻 `2026-01-02T03:04:05.123456Z` / `...654321Z` 经 MySQL 往返逐微秒一致；API 返回时间（微秒）与 JDBC `Timestamp.toInstant()` 一致（模型/用例/评测集发布时间断言）；
  - 评测集草稿（`versionNo=0`、`DRAFT`）→发布冻结版本 v1（`PUBLISHED`、`cases` 内嵌成员用例）→再次发布 v2→首版仍可查；`benchmark_suites` 行 `version_no`/`case_ids`/`compatible_agents` JSON 核对；用直接 SQL 重复插入同 `(suite_key, version_no)` 触发 `DuplicateKeyException`（全局处理器映射 409）。
- `S3ObjectStoreTest`（10 项）使用 JDK `HttpServer` 伪 S3 验证：`ensureBucket` 幂等（只创建一次）、`put` metadata sha256+size 校验、`get` 字节/SHA-256/contentType、同 key 覆盖写并校验、存储不返回 metadata 时回读重算、metadata 不一致时清理并抛 `StorageIntegrityException`、`get` 检测 metadata 与内容不一致、key 规则 13 个非法用例（前导 `/`、`..`、反斜杠、空段、控制字符、非业务前缀、空 key、超长）均抛 `InvalidObjectKeyException` 且不发出存储请求、`deleteByPrefix` 在 pageSize=2 下 5 个对象分 3 页全部删除且不误删其他前缀、`exists/stat/delete/get` 不存在语义、`presignGet` URL 及 TTL 校验。
- `ErrorMappingTest`（4）：`DuplicateKeyException`→409 `RESOURCE_CONFLICT`（不泄露 SQL 约束名）、非法 JSON 请求体→422 `INVALID_REQUEST_BODY`、查询参数类型不匹配→422 `INVALID_REQUEST`、既有 `ApiException` 404 保持 `MODEL_DEPLOYMENT_NOT_FOUND`。
- `RedisProbeTest`（1）：对不可达端口（随机空闲端口）构造真实 Lettuce 连接工厂，`RedisCoordinationProbe.ping()`/`probe()` 返回 false 且不抛异常，`isAvailable()==false`、`lastFailureAt` 非空、`consecutiveFailures>=2`；`RedisLeaseNotifier.notifyRun/publish` 降级返回 false；`probe-enabled=false` 时定时探针不执行。证明业务代码之外 Redis 组件自降级。

## 4. Compose 真实验收逐项结果

统一命令前缀（仓库根）：`docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml`；联调/管理员 API 阶段加 `-f deploy/compose/docker-compose.local.yml`（`PAPER_AGENT_DEV_HEADER_AUTH=true`）。开发 `.env` 从 `.env.example` 复制（已被 `.gitignore` 忽略），签名公钥由 `verify-compose-acceptance.py --prepare-env` 生成并写入 `.env`（私钥在 `~/.cache/pa-005-verify/`，0600，不入库）。实际报告 JSON 保存于 `~/.cache/pa-005-verify/reports/`，本次运行报告另存 `/tmp/pa-005-acceptance-report.json`（摘要见下）。

### UC-01 / FR-001 / FR-002 / SC-001 / SC-003 —— 干净环境一键起栈与多次启停

**命令**：`python3 deploy/scripts/verify-compose-acceptance.py --phase uc01`（内部：`compose down` → `compose up -d --build` → 3 次 `compose down`（无 `-v`）→ `compose up -d` → `compose down -v` → 校验项目卷已清 → `compose up -d`；每次等待 4 容器 healthy 且 `GET http://127.0.0.1:18080/actuator/health` 返回 200 `{"status":"UP"}`）。

**真实结果（0 失败，140.99s）**：

| 周期 | 动作 | 4 容器健康 | `/actuator/health` | 业务表数 | FK 数 | `users` / `agents` | Redis PING | S3 桶存在 | `flyway_schema_history` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `up -d --build`（镜像多阶段构建成功） | 全部 healthy（mysql/redis/s3/platform-app） | 200 UP | **12** | **0** | 2 / 1 | PONG | 是（`paper-agent-evidence`） | `001`=1, `002`=1 |
| 1 | `down`（无 `-v`）→ `up -d` | 全部 healthy | 200 UP | 12 | 0 | 2 / 1 | PONG | 是 | 001=1, 002=1 |
| 2 | `down` → `up -d` | 全部 healthy | 200 UP | 12 | 0 | 2 / 1 | PONG | 是 | 001=1, 002=1 |
| 3 | `down` → `up -d` | 全部 healthy | 200 UP | 12 | 0 | 2 / 1 | PONG | 是 | 001=1, 002=1 |
| 清卷 | `down -v` → 校验 `paper-agent-bench_*` 卷已删除 → `up -d` | 全部 healthy | 200 UP | 12 | 0 | 2 / 1 | PONG | 是 | 001=1, 002=1 |

- 每次 `mysql` 容器 `SELECT VERSION()` 均 `8.4.13`；`grokcli-2api*` 三个容器前后快照一致（`grokcli-2api` 保持原有 `Up (unhealthy)`，`postgres`/`redis` healthy）。
- 平台日志显示 `Successfully applied 2 migrations ... now at version v002`、`Created S3 bucket 'paper-agent-evidence'`（首次）、`Started BenchmarkPlatformApplication`（Tomcat 8080）。
- Compose 配置实测：平台 `mem_limit=1073741824`（1g）、mysql `1258291200`（1200m）、redis `268435456`（256m）、s3 `536870912`（512m），合计 2992 MiB < 4 GiB；全部 `restart=unless-stopped`；4 个业务服务仅接入 `paper-agent-platform-net`，未接入 `sandbox-net`（由于 005 无服务使用 `sandbox-net`，`up` 不创建该网络，符合预期，网络定义在 compose 顶层保留给 006/008）。

### UC-02 / FR-003 / FR-004 —— 真实 MySQL 业务闭环与 `down`/`up`（无 `-v`）数据保持

**命令**：`python3 deploy/scripts/verify-compose-acceptance.py --phase uc02`（使用 `docker-compose.yml` + `docker-compose.local.yml` 联调；通过真实 `http://127.0.0.1:18080` admin API 完成：模型部署登记、ES384 签名 Agent 发布 + 激活 + 公开目录校验、用例创建→提交→审核通过、评测集草稿→发布冻结 v1；随后 `compose down`（无 `-v`）→ `compose up -d`（local override）→ 重新按原 ID 查询并逐字段对比、`docker exec mysql` SQL 对比、重复创建 409 校验）。

**真实结果（PASS，35.23s）**：
- 模型部署：`POST /api/v1/admin/model-deployments` → `201`，`id=md-005-acc-0334294e86`（`modelMode=LOCAL_ENDPOINT`，`revisionStatus=UNPINNED`，`createdAt=2026-12-24T03:34:28.777332Z`）；重复相同 ID 返回 `409 MODEL_DEPLOYMENT_ALREADY_EXISTS`。
- Agent 签名发布：`POST /api/v1/admin/agents/paper-agent/releases` → `201`，`releaseId=paper-agent@0.4.4-005acc-0334294e`（ES384 签名用 openssl 生成 P-384 私钥，对规范化 JSON 签名后转为 P1363 96 字节 Base64URL 无 padding；公钥 Base64 DER 写入 `.env` 的 `PAPER_AGENT_RELEASE_KEY_2026`）；`PUT .../active-release` → `200` 且 `activeReleaseId` 对应；公开目录 `GET /api/v1/agents` 暴露该 release。
- 用例：`POST /api/v1/admin/benchmark-cases` → `201`，`benchmarkCaseId=C-005ACC-0334294E86@v1`（DRAFT）；`POST .../submit` → `200`；`PUT .../review {"decision":"APPROVED","reason":"005 验收审核通过 ✅"}` → `200 APPROVED`；中文标题 `005 验收用例：核对引用表格数值 🧪`。
- 评测集：`POST /api/v1/admin/benchmark-suites` → `201`（草稿）；`POST .../versions`（purpose `REGRESSION`、corpus `transferattack-wiki@706a2d4`、成员 `C-005ACC-0334294E86@v1`、compatible `["paper-agent"]`）→ `201`，`benchmarkSuiteId=SV-2026-12-24-v1`、`versionNo=1`、`status=PUBLISHED`、名称 `005 验收评测集 0334294e86 🧪`。
- 重复 `case_key+version`（创建同 key/version 用例）：`409 CASE_VERSION_EXISTS`（重启前）；重启后再次尝试同样返回 `409 CASE_VERSION_EXISTS`（problem+json）。
- `compose down`（无 `-v`）→ `compose up -d`：平台容器 ID 从重启前变为新容器（符合 down/up 语义），重启后 7 类快照（模型单查、用例单查、评测集单查、`/api/v1/admin/agents`、用例列表、评测集列表、模型列表）与重启前 **完全一致，`snapshotDiffs=[]`**；直接 SQL 对比 `model_deployments`/`agent_releases`/`benchmark_cases`/`benchmark_suites` 关键列行值 **`sqlDiffs=0`**；MySQL 数据保留（卷未清）。

### UC-03 / FR-005 / SC-004（Redis 部分）—— Redis 停止 ≥60 秒期间业务零 5xx、容器不重启、恢复自动重连

**命令**：`python3 deploy/scripts/verify-compose-acceptance.py --phase uc03`（内部 `compose stop redis`，计时循环请求直到 ≥65s；每轮调用 5 个请求：`GET /actuator/health`、`GET /api/v1/admin/model-deployments`、`POST /api/v1/admin/model-deployments`（唯一 ID）、`GET /api/v1/admin/benchmark-cases`、`GET /api/v1/admin/benchmark-suites`，间隔 0.25s；之后 `compose start redis`，轮询平台日志等待探针 `RECOVERED`，并再次对比平台容器 `StartedAt`/`RestartCount`/容器 ID）。

**真实结果（PASS，阶段耗时 136.81s）**：
- Redis 实际停止时长（从 `compose stop redis` 到循环结束判定）**65.02 秒**（`redisStoppedSeconds=65.02`，`stopDurationAtLeast60s=true`）；共 **249 轮**，**1,245 次请求**（`requestsTotal=1245`），其中健康检查 249 次全部 `200 UP`，**`fiveXxCount=0`，`non2xxCount=0`**；`failures=[]`。
- 停止期间成功 `POST` 新建模型部署 **249 个**（`md-005-redis-*`），全部在 MySQL `model_deployments` 查到落库（`modelDeploymentsPersistedInMySql=249`）；`benchmark-cases` 列表、`benchmark-suites` 列表与历史数据均保持可读。
- 平台容器全程未重启：`StartedAt=2026-12-24T03:34:49.151967781Z`、`RestartCount=0`、容器 ID `1fcfe538de146ac95143739690c453d6c56b25107d5f39760d0b7ba7bac63705` 在停止前、停止期间、恢复后三次 `docker inspect` **完全一致**（`containerNotRestarted=true`）。
- 平台日志在停止期间出现 `Redis coordination probe DOWN (failures=...)`（`probeDownLogged=true`），恢复后日志出现 `Redis coordination probe RECOVERED: connection usable again`（`recovered=true`，恢复后 **30.29 秒**内被观测到，探针 5s 周期 + 日志轮询）；恢复后 `docker exec redis redis-cli PING`=`PONG`；全程未重启平台，Lettuce 自动重连生效。
- `grokcli-2api*` 快照前后一致。
- 验证方式说明：`/actuator/health` 在 Redis 停止期间始终 200 `UP`，因为 `application.yml` 设置了 `management.health.redis.enabled: false`（Redis 不参与健康聚合），并且业务路径不注入/不调用 Redis；探针状态通过平台日志的 UP/DOWN/RECOVERED 与 `RedisProbeTest` 验证。

### UC-04 / FR-006 / SC-004（S3 部分）—— S3 证据对象读写真实落盘与哈希一致

**命令**：由 `verify-compose-acceptance.py --phase uc04` 调起 `python3 deploy/scripts/verify-s3.py --json-report <report>`（内部：独立 `curl --aws-sigv4 "aws:amz:us-east-1:s3" --user ...` 客户端 + `mvn -B -q -s deploy/compose/maven-settings.xml -f platform-app/pom.xml test -Dtest=S3ObjectStoreComposeIT -DpaperAgent.s3.compose.endpoint=http://127.0.0.1:18333 ...` 运行平台 Java `S3ObjectStoreImpl` 真实上传/删除，交叉下载核对）。

**真实结果（PASS，阶段耗时 77.19s，`ok=true`，`runId=verify-20261224033721-9e4ad9`）**：

| 路径 | 对象 key | 字节数 | SHA-256 | 校验 |
| --- | --- | --- | --- | --- |
| 独立 curl 客户端上传 >1 MiB（含中文+emoji+随机二进制），独立客户端 GET 回读 | `evidence/runs/verify-20261224033721-9e4ad9/independent-upload.bin` | 1,310,720（1.25 MiB） | `ae2e4af9e7bf28a259c353cab21826e25be5ddd8aba85b96f5900065e6059a1f` | PUT 200；HEAD 200 且 `x-amz-meta-sha256` 与 `Content-Length=1310720` 一致；GET 200 下载字节数 1310720、下载 SHA-256 同上、`bytesEqual=true` |
| 平台 Java `S3ObjectStore.put` 上传 >1 MiB（`application/vnd.paper-agent.evidence+bin`），独立 curl 客户端 GET 回读 | `evidence/runs/verify-my102f2a/platform-upload.bin` | 1,310,720（1.25 MiB） | `fa92b25f717446eceb8853b6d35ffc942c1420fe92cd4bfc474d36293d514564` | 平台 `put` 校验通过返回 `ObjectStat`；独立 HEAD 200 `x-amz-meta-sha256`/`Content-Length=1310720` 一致；独立 GET 200 下载 1310720 字节、SHA-256 同上、`bytesEqualSha256=true` |

- 删除确认：独立客户端 `DELETE` 两个对象均返回 **204**，随后 HEAD 均 **404**，ListObjectsV2 对应前缀返回空（`prefixRemainingKeys=[]`）。
- 平台 `deleteByPrefix("evidence/runs/verify-del-my10hvzu/")` 在真实 SeaweedFS 上删除 **3** 个对象（`deleted=3`），独立客户端 list 该前缀为空（`remainingKeysAfterIndependentList=[]`），未误删 `artifacts/` 保留对象。
- 平台 JAVA 侧日志输出 `S3_COMPOSE_IT_OK ...` / `S3_COMPOSE_DELETE_IT_OK prefix=... deleted=3`，`S3ObjectStoreComposeIT` 通过 2 项测试（`put/get/stat/exists/presignGet` 与 `deleteByPrefix`）；`S3ObjectStoreTest` 10 项（伪 S3）一并通过（详见 §3）。
- 说明：`verify-s3.py` 第一版因 `curl -w %{http_code}` 与响应体混合输出、以及平台 IT 报告文件被第二次删除 IT 覆盖曾失败，已修复为分离 `-o /dev/null -w` 与独立报告文件名后重跑通过；该过程未修改产品逻辑。

### UC-06 / FR-008（本批范围）—— 无 Worker 环境平台持续可用

**命令**：`python3 deploy/scripts/verify-compose-acceptance.py --phase uc06`（`compose up -d`（local override）确认只有 4 个项目容器、无任何 worker 容器；创建 DRAFT 用例→PUT 修改标题保存→连续 3 轮调用 `/actuator/health`、`GET /api/v1/agents`、`GET /api/v1/admin/model-deployments`、`GET /api/v1/admin/benchmark-cases`、`GET /api/v1/admin/benchmark-suites` 并确认编辑后的草稿出现在列表；对比平台容器实例）。

**真实结果（PASS，11.56s）**：
- 项目容器恰好 4 个（mysql/redis/s3/platform-app），`workerContainers=[]`（未启动任何 Worker）。
- 3 轮检查均：health `200 UP`、agents 1、modelDeployments 250（含 UC-03 降级期间新增的 249 个 + UC-02 的 1 个）、cases 至少 2（含新编辑草稿 `C-005UC06-*@v1`）、suites 2；草稿用例编辑保存（PUT `200`，标题 `UC-06 无 Worker 编辑保存后标题 🧪`）后列表可见。
- 平台容器 `StartedAt=2026-12-24T03:38:31.650549786Z`、`RestartCount=0`、容器 ID `a590a494431ddb64e0cf9b3124e64565c5a710d0274af8d19c5b9dde83bfb522` 前后完全一致（`containerNotRestarted=true`）。
- `grokcli-2api*` 前后一致。Worker 启动后平台无需重启即恢复协同（008 范围）本批未包含，留待 008 端到端验收（见 §6）。

## 5. 迁移验证（UC-05 / FR-007 / SC-005）

**命令**：`python3 deploy/scripts/verify-migrations.py --report /tmp/pa-005-migrations-full.json`（脚本路径 `deploy/scripts/verify-migrations.py`；内部使用独立临时 MySQL 8.4 容器 `pa-005-mig-a-*`/`pa-005-mig-b-*`，结束后 `docker rm -f` 自建容器并清理临时目录；不触碰 `paper-agent-bench` 命名卷）。

### 场景 A：V001+V002 旧数据 → 完整新版 JAR 启动（当前 db/schema 仅 V001/V002，尚无 V003）

- 打包 JAR：`services/benchmark-platform/platform-app/target/platform-app-0.1.0-SNAPSHOT.jar`（由 `mvn verify` 生成，包含当前 `db/schema/V*.sql`）。
- 步骤 1：以 `SPRING_FLYWAY_TARGET=2` 启动 JAR，空 MySQL 仅执行 V001、V002；`flyway_schema_history` 行为 `001 success=1`、`002 success=1`（脚本记录 version/description/type/script/checksum/success 全字段）。
- 步骤 2：SQL 预置代表性旧数据：种子 `paper-agent` 复用并激活发布；1 条 ES384 已签名 `agent_releases`（`paper-agent@0.4.3-legacy`，canonical manifest + sha256）；1 个 `model_deployments`（`md-legacy-1`，中文/emoji + JSON 参数与端点策略）；2 个 APPROVED `benchmark_cases`（`C-LEGACY-1@v1`、`C-LEGACY-2@v1`，中文/emoji + JSON `source_refs`/`expectation` + `reviewed_at` 微秒固定时刻）；1 个已发布 `benchmark_suites`（`SV-2026-01-02-v1`，`version_no=1`，中文 + JSON 成员数组）；1 条 `benchmark_runs` 历史行（`run-legacy-1`，`QUEUED`，JSON `frozen_manifest_json`）。
- 步骤 3：对 12 表按主键排序逐字段快照 V001 旧列（NULL 显式保留；时间按 UTC 微秒；JSON 列保留原始 JSON 值）。
- 步骤 4：用完整 JAR（无 `spring.flyway.target` 限制）连该库启动触发 Flyway 校验/升级；实际输出：`flyway_schema_history` 仍仅 `001`、`002`，checksum/success/script 与升级前完全一致；`addedMigrations=[]`（因为 `db/schema` 当前只有 V001/V002；脚本已动态发现 `V001__initial_schema.sql`、`V002__seed_bootstrap.sql`，`expectedLaterVersions=[]`）。**如实注明**：`V003` 尚未落盘，因此本次场景 A 实际执行到 V002；008 落地 `V003__benchmark_run_coordination.sql` 后，同脚本（无需修改）会自动断言 `flyway_schema_history` 新增且仅新增 `003`（success=1）、`V001/V002` 历史不变、旧列 0 差异并记录新增列 `column_default/is_nullable/valuesPerRow`——待 lead/008 原样重跑 `python3 deploy/scripts/verify-migrations.py --scenario a` 复验。
- 步骤 5：升级后 `information_schema.tables` 业务表 **12**（另有 `flyway_schema_history`）、`FOREIGN KEY` 数 **0**；12 表逐字段比对 **123 个字段值**（2+1+1+1+2+1+1 行与全部旧列），**`fieldDiffs=0`**；行数前后均为 `users:2, agents:1, agent_releases:1, model_deployments:1, benchmark_cases:2, benchmark_suites:1, benchmark_runs:1, benchmark_results:0, benchmark_baselines:0, feedback:0, rsi_experiments:0, rsi_rounds:0`。当前无 V003，故 `newColumnsReport={}`。
- 步骤 6：HTTP 读取旧记录（开启 dev header auth，随机空闲端口）全部 `200`：模型单查（返回 `旧模型部署 🧪 中文`、`parametersJson.note=中文参数` 等全字段一致）、两条用例单查（`旧用例一 🧪`/`旧用例二 🔬`，`APPROVED`，`expectation.points[0]="16/255"`）、评测集单查（`旧评测集 🧪`，`cases` 2 个成员、`versionNo=1`）、管理员 Agent 目录、公开目录（`paper-agent` 激活 `paper-agent@0.4.3-legacy`）、用例列表、评测集列表均 200。
- MySQL 版本：`8.4.13`。

### 场景 B：H2（R15 样本形状）经真实管理 API 造数导出 → 全新 MySQL 8.4 导入与核对

- 导出：`verify-migrations.py` 调 `mvn -B -q -s deploy/compose/maven-settings.xml -f platform-app/pom.xml test -Dtest=H2SampleExportTest -DfailIfNoTests=true -DpaperAgent.it.mysql=false -DpaperAgent.export.dir=<临时目录>`；`H2SampleExportTest` 以 `@ActiveProfiles("test")`（H2 `MODE=MySQL`）启动真实应用，经 MockMvc 调用真实 admin API 创建：签名 Agent 发布并激活、`LOCAL_ENDPOINT` 模型部署（中文/emoji）、2 个用例（QA/CITATION_CHECK，中文/emoji，创建→提交→审核通过）、评测集草稿 + 发布 v1；然后用 `JdbcTemplate` 按主键排序列出 12 张业务表全部行导出 JSON（`H2_SAMPLE_EXPORT_OK ... tables=12`）。导出各表行数：`users:2, agents:1, agent_releases:1, model_deployments:1, benchmark_cases:2, benchmark_suites:2`（草稿 v0 + 已发布 v1），其余 6 表 0 行。
- 导入：全新临时 `mysql:8.4` 容器（`pa-005-mig-b-*`）用完整 JAR 启动完成 Flyway 建表（V001/V002）后停止；脚本先删种子 `users`/`agents` 两表行（避免与导出中的同名种子冲突），按逻辑依赖顺序 `users → agents → agent_releases → model_deployments → benchmark_cases → benchmark_suites` 通过 `docker exec -i <container> mysql` 的 stdin 导入 UTF-8 SQL（JSON 列由 H2 导出中的 Base64 包装解码还原为合法 JSON 文档）。
- 核对：实际导入行数 `users:2, agents:1, agent_releases:1, model_deployments:1, benchmark_cases:2, benchmark_suites:2` 与 H2 导出一致；逐行比较 **9 行、116 个字段值**（含 JSON 内容按解析后对象比较、时间戳规范化比较），**`fieldDiffs=0`**；其余 6 表 0 行。
- 导入后完整 JAR 启动（未设置 flyway target，Flyway 校验现有历史通过无需新迁移）：HTTP 全部 `200`——模型单查（`H2 样本模型 🧪`、`parametersJson.note=中文参数`）、两条用例单查（`H2 样本用例 1 🧪` `APPROVED`、`expectation.points[1]="ResNet-50"`）、草稿 `SV-2026-12-24-v0`（`DRAFT`、`cases=[]`、`versionNo=0`）、已发布 `SV-2026-12-24-v1`（`PUBLISHED`、`cases` 2 个、`versionNo=1`）、管理员 Agent 目录、公开目录（`paper-agent` 激活 `paper-agent@0.4.4-h2-sample`）、三个列表均 200；继续发布新版本 `POST /api/v1/admin/benchmark-suites/SV-2026-12-24-v0/versions` → **`201`**，新版本 **`SV-2026-12-24-v2`（`versionNo=2`、`PUBLISHED`）**。
- MySQL 版本：`8.4.13`。

**复跑说明（供 008 加 V003 后原样复验）**：
```bash
source /home/shenan/.local/tools/env.sh
cd /home/shenan/github/paper-agent-benchmark
# 确保打包 JAR 已含最新 db/schema（脚本在 JAR 不存在时会自动 mvn package -DskipTests，但建议先 mvn verify）
flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s deploy/compose/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml package -DskipTests
python3 deploy/scripts/verify-migrations.py --scenario a
```
脚本不需要修改；加入 `db/schema/V003__benchmark_run_coordination.sql` 后自动发现并于场景 A 断言仅新增 `003` success=1。若 `V003` 同时包含对旧列的类型修改（预期不会，规格写明只新增可空/带默认值列），旧列比对仍按 V001 列集合进行。

## 6. 按需求/成功标准核对

| 项 | 结论 | 证据位置 |
| --- | --- | --- |
| FR-001 镜像构建与 0.0.0.0 监听 | 通过：多阶段镜像构建成功（`maven:3.9-eclipse-temurin-21` → `eclipse-temurin:21-jre`，非 root `paperagent`），Compose `SERVER_ADDRESS=0.0.0.0`，宿主 `127.0.0.1:18080/actuator/health` 200 UP | §4 UC-01（镜像构建于 UC-01 首次 `up -d --build`）；Dockerfile |
| FR-002 一键启动与健康依赖 | 通过：`up -d` 拉起 4 服务，`depends_on` mysql/redis/s3 `service_healthy` 后才启动 platform-app，全部 healthy | §4 UC-01 表；`docker-compose.yml` |
| FR-003 真实 MySQL 持久化与约束 | 通过：模型/签名发布/用例审核/评测集发布 API 201/200，SQL 可见对应行，中文/emoji/JSON 往返一致，重复 `case_key+version` 等返回 409 | §3 MySql84IntegrationTest；§4 UC-02 |
| FR-004 数据卷持久化 | 通过：`down`（无 `-v`）→ `up -d` 后 7 类 API 快照 0 差异、SQL 行 0 差异 | §4 UC-02 |
| FR-005 Redis 非事实源与降级 | 通过：停 Redis 65.02s 内 1245 请求 0 次 5xx、健康恒 200 UP、249 个新模型部署落库、平台容器未重启；恢复后 30.29s 内日志 `RECOVERED`，PING PONG | §4 UC-03；§3 RedisProbeTest |
| FR-006 S3 读写与哈希校验 | 通过：独立客户端与平台 `S3ObjectStore` 双向 >1 MiB 中文+二进制对象，字节与 SHA-256 100% 一致；同 key 覆盖写策略固定并测试；删除确认 404/list 空 | §4 UC-04；§3 S3ObjectStoreTest；`contracts/storage-api.md` |
| FR-007 迁移可重复与无损 | 通过（V001/V002 段）：场景 A 123 字段 0 差异、V1/V2 校验保持、动态发现后续迁移；场景 B 9 行 116 字段 0 差异、JSON 一致、可继续发布新版本；V003 复验留待 008 落盘后由 lead/008 原样复跑脚本（见 §5 复跑说明） | §5 |
| FR-008 执行器缺席平台自治 | 通过（本批范围）：无 Worker 时 4 容器平台持续 UP、管理接口正常、容器未重启；Worker 启动后平台不重启即恢复协同由 008 验收 | §4 UC-06 |
| SC-001 连续 3 次 down/up + 清卷起栈 100% | 通过：3 次 `down`→`up -d` 与 1 次 `down -v`→`up -d` 全部一次 healthy、health 200 UP | §4 UC-01 |
| SC-002 真实 MySQL 8.4 集成测试覆盖全流程且既有测试全绿 | 通过：`mvn ... verify` 27 tests / 0 failures / 0 errors / 1 skipped（条件启用导出夹具，已在场景 B 执行通过）；原 H2 断言一个不丢 | §3 |
| SC-003 业务表 12、FK 0 | 通过：H2 与真实 MySQL 8.4、Compose MySQL、迁移容器实测均 12 业务表、0 外键 | §3、§4 UC-01、§5 |
| SC-004 Redis 停止 ≥60s 业务 0 次 5xx；S3 哈希一致率 100% | 通过：停 65.02s、1245 请求、0 次 5xx；S3 双向 2 个 1,310,720 字节对象 SHA-256 均一致（2/2=100%） | §4 UC-03、UC-04 |
| SC-005 两类迁移场景可复跑、字段级 diff 0 | 通过：`deploy/scripts/verify-migrations.py` 场景 A `fieldDiffs=0`、场景 B `fieldDiffs=0` | §5 |
| UC-01～UC-06 | UC-01/02/03/04/06 全部 PASS（见 §4）；UC-05 场景 A/B 全部 PASS（见 §5） | §4、§5 |

## 7. 未完成 / 待复验项与风险说明

1. **V003 尚未落盘（归 008）**：`db/schema` 当前只有 `V001__initial_schema.sql`、`V002__seed_bootstrap.sql`；场景 A 本次跑到 V002，`addedMigrations=[]`。008 合入 `V003__benchmark_run_coordination.sql` 后需由 lead/008 原样重跑 `python3 deploy/scripts/verify-migrations.py --scenario a`（脚本动态发现后续 `V*.sql` 并自动断言新增且仅新增 `version=003`、`success=1`、旧列 0 差异，并记录新增列默认值/空值）。该脚本不改动 `db/**`。
2. **Worker 协同 008 闭环**：`RedisCoordinationProbe`/`RedisLeaseNotifier` 已提供并被 005 验证降级与恢复；Worker 启动后消费通知/取消传播的端到端验证归 008。
3. **Maven Central 403**：本机出口 IP 在本次会话中被 Maven Central 限流 403；已用阿里云公共镜像构建通过。若其他环境可正常访问 Central 可去掉 `-s deploy/compose/maven-settings.xml`；Dockerfile 内已固定使用该 mirror 文件以保障构建可重复，若后续 CI 网络受限可替换为可用镜像。
4. **`sandbox-net` 未在 005 创建**：`docker-compose.yml` 已声明 `sandbox-net`（`name: paper-agent-sandbox-net`，`internal: true`），但 005 服务均不接入该网络，`docker compose up` 不会创建未使用的网络（验证：`docker network ls` 只有 `paper-agent-platform-net`）；006/008 的 eval 栈将引用/创建该网络。这是符合隔离契约的预期行为。
5. **联调 `.env` 与开发私钥**：`deploy/compose/.env`（已被 `.gitignore` 忽略）由 `.env.example` 复制，并在 `PAPER_AGENT_RELEASE_KEY_2026` 写入了验收用开发公钥；开发签名私钥保存在 `~/.cache/pa-005-verify/release-signing-key.pem`（0600，仓库外）。两者均不入库；若沿用同一开发密钥复跑验收脚本，公钥已在 `.env` 中匹配。`deploy/compose/.env` 含非敏感开发默认口令，仅用于本机开发/联调。
6. **验收脚本实际运行报告位置**：`~/.cache/pa-005-verify/reports/`（Compose 验收 JSON、S3 报告、迁移报告）及本次附加的 `/tmp/pa-005-acceptance-report.json`、`/tmp/pa-005-migrations-full.json`、`/tmp/pa-005-mvn-verify2.log`；均为运行产物，不纳入版本库。
7. **最终 Compose 状态**：验收结束后 Compose 栈保持**运行中**（`up -d`，不带 `down`），平台容器已由最后一次 `--phase all` 的 UC-06 以联调 override 重新拉起（`PAPER_AGENT_DEV_HEADER_AUTH=true`）。若需生产形态（默认关闭开发身份头），执行 `docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml up -d`（不带 local override）即可；若需停止保留数据执行 `... down`（不要带 `-v`）。
8. **脚本环境要求**：验收与迁移脚本依赖 WSL 内 `/snap/bin/docker`（自动探测，否则 `docker`）、`openssl`、Python 3.12 标准库、`curl`（S3 独立客户端）；`verify-migrations.py` 调 `mvn` 时使用 `-s deploy/compose/maven-settings.xml`，宿主 `mvn` 测试需 `flock`（`/tmp/pa-mvn-global.lock`）。
