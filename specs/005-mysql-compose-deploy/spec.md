# Feature Specification · 平台 Docker Compose 编排与真实 MySQL/Redis/S3 联调（R07 增量）

**Feature Directory** `specs/005-mysql-compose-deploy`

**Created** 2026-12-24

**Status** 待实现（本规格只覆盖 `spec.md` 已就绪部分；既有 H2 与 JAR 冒烟验证证据见 `specs/003-platform-backend/spec.md`，不在本批重改）

**关联变更** `paper-agent-benchmark-platform / R07`（本批增量，补齐 R07 在「待验收」中遗留的真实存储与容器化部分）

**关联阅读** 人类友好阅读版：[评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](../../docs/requirements/EVAL_RUN_AND_MYSQL_SPEC_human_readable.md)；基础规格：[specs/003-platform-backend/spec.md](../003-platform-backend/spec.md)；数据库设计：[docs/design/database-design.md](../../docs/design/database-design.md)

## 1. 背景

R07 已完成单体平台代码收敛（清理 Nacos/Spring Cloud、移除独立 `paper-agent-app`）、12 张表的 `V001__initial_schema.sql`、Flyway 迁移配置，以及基于 H2 `MODE=MySQL` 的自动化测试和本地 JAR 冒烟。但 H2 的 MySQL 兼容模式不等于真实 MySQL 8.4：JSON 类型行为、UTF-8 字符集与排序规则、`DATETIME(6)` 精度、唯一索引允许多个 `NULL`、行锁与事务隔离、Flyway 在真实 MySQL 上的重复执行，都还没有在真实引擎上验证过。

同时，平台镜像、Docker Compose 编排（MySQL 8.4、Redis、S3 兼容对象存储）、已有数据增量迁移、Redis 与 S3 的实际接入，以及「评测执行器缺席时平台照常提供服务」的容器级验收均未完成。本小需求把 R07 剩下的这部分补齐，为后续沙箱评测运行（R03/R16）提供可信的运行底座。

## 2. 范围

### 2.1 本批交付

- **平台容器镜像**：为 `services/benchmark-platform/platform-app/` 提供可复现构建的生产形态镜像定义（JDK 21 运行时，镜像内直接运行打包后的 Spring Boot JAR，Flyway SQL 随 JAR 资源打包，与现有 `pom.xml` 的 `db/schema` 资源配置一致）。容器内服务监听 `0.0.0.0`（通过环境变量 `SERVER_ADDRESS=0.0.0.0` 覆盖默认的 `127.0.0.1`），容器端口 `8080`。
- **Docker Compose 编排文件**（建议落点 `deploy/compose/docker-compose.yml`，配套 `.env.example`，实际目录可在 plan 阶段确认）：
  - **执行环境与隔离边界**：所有 Maven 构建、`docker`/`docker compose` 命令与集成测试统一在 **WSL `Ubuntu-24.04`（Linux）** 内执行，仓库根目录为 `/home/shenan/github/paper-agent-benchmark`；不使用 Windows 的 `java.exe`/`mvn.cmd`/`docker.exe` 作为本规格验收入口。Compose 文件固定项目名 `name: paper-agent-bench`（或所有命令统一带 `-p paper-agent-bench`），网络与卷使用独立项目前缀；**严禁停止、重启或删除同机其他项目的容器（当前 WSL 内正运行 `grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis`）**。
  - **路径约束**：所有 bind mount 源路径一律使用 WSL Linux 绝对路径（如 `/home/shenan/paper-agent-corpora/...` 等非隐藏目录）或 Docker 命名卷；**禁止在 Compose 或 `docker run` 参数中出现 `D:\`、`E:\`、`\\wsl.localhost` 等 Windows 路径**，也避免把 `/tmp/...` 直接作为 bind mount 源（WSL 内 snap 版 dockerd 有独立挂载命名空间，`/tmp` 路径易错位且重启即清空）。
  - `platform-app`：Spring Boot 单体平台，宿主机映射 `127.0.0.1:18080:8080`（当前 WSL 内 `18080` 空闲；与插件联调配置 `platformBaseUrl: http://127.0.0.1:18080` 对齐），通过 `depends_on` 健康检查等待 MySQL 就绪后启动；
  - `mysql`：MySQL `8.4` 官方镜像，字符集 `utf8mb4`，时区 `+00:00`（UTC），内部端口 `3306`；宿主映射仅绑回环且可配（默认 `127.0.0.1:13306:3306`，避开潜在本地 MySQL `3306`），数据保存在命名卷中；
  - `redis`：Redis 7 官方镜像（带 AOF 或默认持久化配置均可，但业务正确性不依赖 Redis 持久化），只在 Compose 内部网络暴露 `6379`（不向宿主机发布端口，避免与同机其他 Redis 混淆）；
  - `s3`：S3 兼容对象存储（默认 MinIO，也可替换为 SeaweedFS 等 S3 兼容实现；业务只依赖 S3 协议，不绑定某家私有 SDK 特性）。Compose 内部 S3 端点统一为 `8333`（MinIO 通过端口映射 `8333:9000` 或等效配置对齐），数据保存在命名卷中；启动时确保评测证据桶（默认 `paper-agent-evidence`）存在（一次性初始化任务或应用启动幂等建桶）；
  - 网络划分：Compose 内部业务网络（`platform` 等内部服务互通）与供后续评测沙箱使用的隔离网络分离；MySQL、Redis、S3 默认不暴露非回环宿主机端口，沙箱容器未来不得加入平台内部网络。
- **配置外部化**：`platform-app` 通过环境变量读取 `DB_URL`、`DB_USERNAME`、`DB_PASSWORD`、`FLYWAY_ENABLED`、Redis 连接地址（`REDIS_HOST`/`REDIS_PORT` 或等效 Spring 配置项）与 S3 配置（`S3_ENDPOINT`、`S3_REGION`（默认 `us-east-1`）、`S3_BUCKET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`）。未配置 Redis 或 S3 时，平台在 `platform.storage.*` 显式开关控制下仍可本地启动（保留 H2/无外部存储开发模式）；在 Compose 默认配置下 Redis 与 S3 必须真实连通并通过健康检查。
- **真实 Redis 接入（定位：协调与加速，非业务事实源）**：
  - Redis 用于 Worker 调度通知/唤醒、取消信号快速传播或短期读缓存（供 008 使用；本批先完成客户端连接、读写探针与健康检查集成）；
  - 业务事实（用例、评测集、运行、结果、发布）只以 MySQL 为准；Redis 不可用（停容器/断网）时，平台业务读写不报错、历史数据不丢失，Worker 相关功能退化为轮询 MySQL（具体降级行为在 008 闭环验证，本批验证 Redis 缺席不影响用例/评测集/模型/发布 API）。
- **真实 S3 接入（定位：证据与制品大对象存储）**：
  - 提供平台侧 S3 对象读写组件：按 key 上传字节流与内容摘要（SHA-256）、按 key 读取/生成受控访问入口、按 key 查询对象存在性与元数据、按前缀删除临时对象；
  - 对象 key 必须带业务前缀（如 `evidence/runs/{runId}/...`、`artifacts/...`），禁止把用户本机私有工作空间目录当作上传来源；
  - 上传后回读校验 SHA-256 一致，供 008 保存评测证据大对象（回答全文、产物文件、沙箱日志归档）使用；MySQL 只保存对象引用 key、大小、SHA-256 和摘要（见 008 的 `evidence_json` 约定）。
- **真实 MySQL 8.4 集成验证**：
  - 空库首次启动：Flyway 自动执行 `V001`、种子脚本 `V002__seed_bootstrap.sql` 以及本批关联运行需要的 `V003` 增量迁移（若 008 已合入），创建 12 张业务表 + `flyway_schema_history`，无物理 `FOREIGN KEY`；
  - 重复启动：已迁移库上重启 `platform-app` 容器，Flyway 校验通过且不重复建表、不丢数据；
  - 应用既有 SQL 在真实 MySQL 上的行为核对：JSON 列写入/读取、UTC `DATETIME(6)` 往返、软删除字段过滤、唯一约束冲突映射为稳定 `409` 而非 `500`；
  - 既有 R07/R15 接口（Agent 目录与签名发布、模型部署、用例生命周期、评测集发布）在 Compose 真实 MySQL 上全链路跑通。
- **已有数据迁移验证**（复跑脚本或自动化集成测试均可，需可重复执行）：
  - **场景 A（V001+V002 → V003 增量升级）**：在干净 MySQL 8.4 上仅执行 `V001` 与 `V002`（种子脚本），用 SQL 预置有代表性的旧数据（至少 1 个 Agent + 1 个已签名发布、1 个模型部署、2 个已审核用例、1 个已发布评测集、若适用则 1 条运行记录），然后启动新版 `platform-app` 触发 Flyway 升级；验证只新增执行 `V003`（如存在），原 12 表行数与原有字段值逐一不变，新增可空/默认值列按预期回填，接口读取旧记录正常。
  - **场景 B（H2 样本数据迁入真实 MySQL）**：把 R15 本机 H2 验收库中的种子用例、评测集、模型部署与 Agent 发布导出并按依赖顺序导入 Compose MySQL 8.4（提供可复跑的导入/核对脚本或测试夹具），核对表行数、关键字段和 JSON 内容一致，导入后通过管理接口查询、刷新和继续发布新版本正常。
  - 首期明确不做在线零停机迁移工具：迁移在维护窗口内停服执行，失败时可回退到迁移前数据库备份/快照。
- **执行器缺席时的平台可用性**：在不启动 `benchmark-worker`（或尚不存在该服务时，仅启动 `platform-app` + `mysql` + `redis` + `s3`）的情况下，平台健康检查返回 `UP`，Agent/模型部署/用例/评测集/历史运行查询全部正常，平台同一进程不重启、不反复崩溃；后续 R16 接入运行提交后，此时提交运行返回 `202 QUEUED` 排队而不是 `5xx`（由 008 端到端验收，本批保证平台在无 Worker 环境下独立可用）。

### 2.2 本批暂不包含

- 完整登录、会话、CSRF 与角色管理（R08）。本批沿用 R07 管理员授权边界：默认关闭本地身份头（`PAPER_AGENT_DEV_HEADER_AUTH=false`），联调环境显式开启 `PAPER_AGENT_DEV_HEADER_AUTH=true` 并通过 Host 注入身份头；生产 Compose 配置示例默认关闭开发身份头。
- RSI 实验执行器、反馈与知识库管理（R04–R06、R10、R14、R19）。
- 评测运行提交、Worker 沙箱调度和规则判分（R03、R16，对应 006、008）。
- 本机 SQLite、客户端工作空间同步（本就不做云端同步）与 Windows DSH Desktop 准入（R11–R13、R20）。
- 新建第 13 张业务表（本批及 008 均不新增业务表；运行协调字段只通过 `V003` 修改 `benchmark_runs` 既有表结构，见 008）。

## 3. 部署与数据约束

- **业务表数量恒定**：业务表仍为 `database-design.md` 定义的 12 张；跨表引用只做应用层逻辑外键，任何迁移 SQL 都不得加入 `FOREIGN KEY` 或 `ON DELETE CASCADE`。
- **审计字段与字符集**：所有普通表含 `created_at`、`updated_at`、`deleted_at`，时间列使用 `DATETIME(6)` 并按 UTC 读写；字符串默认 `utf8mb4`，中文标题、理由与 emoji 标点写入读取后不出现乱码或截断异常。
- **凭据不进仓库**：Compose 仓库内只提交 `.env.example` 与非敏感开发默认值（或引用未入库的 `.env`），`.env` 加入 `.gitignore`；CI/验收报告不得打印数据库密码或 S3 密钥。
- **数据卷生命周期**：`docker compose down`（不带 `-v`）停止并移除容器后再次 `docker compose up -d`，MySQL 中的用例、评测集、模型部署和发布记录保持不变；`down -v` 清卷后属于全新环境，需重新迁移与导入种子。

## 4. 功能需求与验收

- **FR-001 镜像构建与容器监听**：平台镜像可由固定构建命令构建成功，容器启动后 `SERVER_ADDRESS=0.0.0.0` 生效，宿主机经 `http://127.0.0.1:18080/actuator/health` 访问返回 `200` 且 `status=UP`。
- **FR-002 Compose 一键启动与健康依赖**：单条 `docker compose up -d`（在指定 compose 文件与 env 下）拉起 `platform-app`、`mysql`、`redis`、`s3`；MySQL 未通过健康检查前平台不进入就绪状态；全部健康后 Redis 与 S3 连接探针通过。
- **FR-003 真实 MySQL 持久化与约束**：在 Compose MySQL 上执行既有模型部署、Agent 签名发布、用例审核、评测集发布全流程，直接查询 MySQL 可看到对应行；违反唯一键（如同 `case_key+version`、同 `suite_key+version_no`）返回既有稳定 `409` 错误码而非 `500`；中文与 `corpus_rev` 保存读取一致。
- **FR-004 数据卷持久化**：写入用例与评测集后执行 `docker compose restart`（或 `down` 不带 `-v` 再 `up -d`），重启后通过 `GET /api/v1/admin/benchmark-cases`、`GET /api/v1/admin/benchmark-suites` 查询结果与重启前完全一致。
- **FR-005 Redis 非事实源与降级**：正常使用 Redis 时连接正常；手动停止 Redis 容器后，平台对模型部署、用例、评测集的查询和新增仍返回 `200`/`201`，已存数据不丢；重新启动 Redis 后平台自动恢复 Redis 连接，无需重启平台容器。
- **FR-006 S3 读写与哈希校验**：通过平台存储组件向 S3 上传含中文与二进制内容的测试对象并记录 SHA-256，从 S3 独立读取后字节与哈希完全一致；写入对象在 S3 桶中位于约定业务前缀下；上传同名 key 按组件约定覆盖或返回冲突（行为固定并在 plan/契约中写明），不产生残缺半截对象被当作成功。
- **FR-007 迁移可重复与无损**：场景 A（`V001` 预置旧数据 → 启动含后续迁移的应用）与场景 B（H2 种子数据导入 MySQL）均可自动或脚本化复跑，迁移后 `flyway_schema_history` 校验通过、原有业务行数与字段值不变，且全程无 `FOREIGN KEY` 报错。
- **FR-008 执行器缺席平台自治**：不启动任何 Worker 进程/容器时，平台健康检查、Agent/模型/用例/评测集管理接口和历史查询全部正常；启动 Worker（后续 008）后平台进程 PID/容器实例不重启，直接开始处理队列任务。

## 5. 验收场景

### UC-01 干净环境一键起栈

- **Given** 已安装 Docker 与 Compose 且守护进程运行、数据卷为全新状态，
- **When** 使用仓库 Compose 文件执行 `docker compose up -d` 并等待健康检查通过，
- **Then** `GET http://127.0.0.1:18080/actuator/health` 返回 `UP`；在 MySQL 容器内查询 `information_schema.tables` 恰好看到 12 张业务表且无 `FOREIGN KEY` 约束；Redis `PING` 返回 `PONG`；S3 证据桶存在。

### UC-02 真实 MySQL 上的业务闭环与重启恢复

- **Given** Compose 环境已就绪，
- **When** 通过平台 API 完成模型部署登记、签名 Agent 发布登记、用例创建→提交→审核通过、发布冻结评测集，随后执行 `docker compose down`（不带 `-v`）与 `docker compose up -d`，
- **Then** 重启后按原 ID 查询模型部署、发布、用例与评测集内容完全一致；直接用 `mysql` 客户端执行 SQL 查询也能读到相同记录；再次尝试插入相同 `case_key+version` 返回 `409`。

### UC-03 Redis 故障不影响平台账本

- **Given** 平台已在 Compose MySQL 中存有已审核用例和评测集，且 Redis 正常工作，
- **When** 执行 `docker compose stop redis`，随后调用用例列表、评测集列表、新增模型部署与历史运行查询接口，再执行 `docker compose start redis`，
- **Then** Redis 停止期间上述平台接口全部正常返回、无 `5xx`，新增记录成功写入 MySQL；Redis 恢复后连接自动恢复，平台容器未被重启。

### UC-04 S3 证据对象读写真实落盘

- **Given** S3 服务与证据桶已就绪，
- **When** 平台上传一个大于 1 MiB 的模拟评测日志文件（含二进制与多语言文本）并记录返回的 key 与 SHA-256，随后在 S3 侧（`mc`/`aws s3api` 或独立客户端）下载该 key，
- **Then** 下载字节长度与原文件一致、SHA-256 相同；删除该对象后 S3 侧查询确认对象已不存在。

### UC-05 V001 已有数据升级到新版迁移

- **Given** 一个只执行了 `V001` 和 `V002` 种子并预置了 Agent、发布、模型部署、用例、评测集（以及适用时的运行行）的 MySQL 8.4 数据库，
- **When** 启动包含 `V003`（若本批已引入）的新平台镜像完成迁移，
- **Then** Flyway 只记录版本 3 的 `V003` 迁移成功（版本 1、2 历史校验通过），旧数据行数与原有字段值 100% 不变，新增列默认值/空值符合定义，基于这些旧记录调用查询接口正常返回。

### UC-06 无 Worker 环境下平台持续可用

- **Given** Compose 中仅启动 `platform-app` 与 MySQL/Redis/S3（不启动 Worker），
- **When** 管理员连续执行目录查询、用例编辑保存、评测集查询与平台健康检查，随后启动 Worker（若已实现），
- **Then** 平台全程健康检查为 `UP`、业务接口正常、平台容器未发生重启；Worker 启动后平台进程无需重启即恢复协同。

## 6. 成功标准

- **SC-001**：Compose 干净起栈成功率 100%（连续 3 次 `down`（不带 `-v` 另测 `-v` 清卷）→ `up` 均一次通过健康检查），平台 `/actuator/health` 返回 `UP`。
- **SC-002**：真实 MySQL 8.4 集成测试（可用 Testcontainers 或 Compose 环境执行）覆盖模型部署、签名发布、用例审核与评测集发布全流程，`mvn -f services/benchmark-platform/pom.xml verify` 原有 H2 测试与新增测试全部通过（不得为通过 MySQL 测试而删除或放宽既有断言）。
- **SC-003**：MySQL 元数据校验 `FOREIGN KEY` 数量为 `0`，业务表数量为 `12`（不计 `flyway_schema_history`）。
- **SC-004**：Redis 停止至少 60 秒期间平台业务接口 0 次 `5xx`；S3 上传/下载/删除测试对象哈希一致率 100%。
- **SC-005**：两类迁移场景各有可复跑脚本或自动化测试，迁移前后旧记录字段级比对差异数为 `0`。

## 7. 假设、前置与待验证环境

- **环境前置（WSL 实测状态，2026-12-24）**：
  - **Docker 在 WSL 内原生运行，无需也不使用 Windows Docker Desktop**：WSL `Ubuntu-24.04` 内已有运行中的原生 Docker Engine `29.10.0`（snap 版，`OS/Arch=linux/amd64`，`Driver=overlayfs`，cgroup `v2`/`systemd`，Docker Compose `v5.7.2`），`/var/run/docker.sock` 正常，当前用户 `shenan` 属于 `docker` 组可免 sudo 执行。Windows 侧 Docker Desktop 处于停止状态与本规格无关。
  - **同机已有其他负载**：WSL 内正在运行 `grokcli-2api*` 三个容器并监听宿主机 `3000`、`5432` 端口。验收前后这些容器的状态与数据不得被本项目影响；禁止运行无标签过滤的 `docker system prune` / `docker container prune` / `docker volume prune`。
  - **JDK/Maven 与 Node**：当前 WSL 默认 PATH 中无 `java`/`mvn`，历史 `/tmp/pa-tools` 已因 `/tmp` 重启清空而不存在。实施时须在 WSL 内将 JDK 21 与 Maven 3.9 安装到持久目录（如 `/opt/jdk-21`、`/opt/maven` 或 `$HOME/.local/tools`），并在验收记录写明路径与版本。WSL 默认 `/usr/local/bin/node` 为 v10.22.1，涉及 Node 24 的脚本须显式使用 `$HOME/.nvm/versions/node/v24.22.1/bin`（实测 `v24.22.1` 可用）。
  - **内存预算**：WSL 分配约 `15.6 GiB`（16 GB 基准档）。MySQL + Redis + S3 + 平台容器默认内存预算合计控制在 4 GiB 以内（为 MySQL/平台容器配置合理的内存上限或 JVM `-Xmx`），为后续沙箱并发预留内存。
- **假设 1（S3 实现）**：默认使用 MinIO 单节点作为 S3 实现，通过端口映射对齐内部 `8333`；验收断言只针对标准 S3 操作（Put/Get/Head/Delete/List by prefix），替换为 SeaweedFS 时业务代码零改动。
- **假设 2（镜像拉取与构建网络）**：构建与起栈阶段允许拉取官方基础镜像（`eclipse-temurin:21-jre` 或同等级、`mysql:8.4`、`redis:7`、`minio/minio` 等）；这与运行时「评测沙箱禁止访问外网」是两回事，沙箱运行镜像须提前构建/拉取到本机 Docker。
- **假设 3（迁移窗口）**：首期允许在维护窗口停服升级；`V003` 采用 `ALTER TABLE ... ADD COLUMN`（带默认值/可空），不做大表重写敏感的高风险操作（评测运行表首期数据量小）。
