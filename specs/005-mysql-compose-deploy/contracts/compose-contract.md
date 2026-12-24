# Contract · Docker Compose 部署契约

与 lead 锁定的统一配置键名与网络契约（`DSH_SANDBOX_FACTS.md`）及规格 005 §2.1/§3/§4 对齐。

## 1. 文件与项目

- `deploy/compose/docker-compose.yml`：顶层 `name: paper-agent-bench`。
- `deploy/compose/docker-compose.local.yml`：联调 override（仅 `platform-app`：`PAPER_AGENT_DEV_HEADER_AUTH: "true"`，并透传 `${PAPER_AGENT_RELEASE_KEY_2026:-}`、`${PAPER_AGENT_WORKER_TOKEN:-}`）。
- `deploy/compose/.env.example`：提交入库的非敏感开发默认值；`deploy/compose/.env` 由用户复制并可按需修改，被 `.gitignore` 的 `.env`/`.env.*` 忽略（例外 `!.env.example`）。
- `deploy/compose/seaweedfs-s3.json`：本机开发 S3 身份与权限（非敏感开发默认凭据，与 `.env.example` 一致）。
- 统一命令：`docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml [-f deploy/compose/docker-compose.local.yml] <cmd>`（在仓库根执行，WSL 内 `/snap/bin/docker` 在 `PATH` 中）。

## 2. 服务

| 服务 | 镜像/构建 | 容器内端口 | 宿主映射（仅回环） | Command / 配置 | 卷 | 内存预算 |
| --- | --- | --- | --- | --- | --- | --- |
| `mysql` | `mysql:8.4` | 3306 | `127.0.0.1:${MYSQL_HOST_PORT:-13306}:3306` | `--character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --default-time-zone=+00:00 --innodb-buffer-pool-size=256M --max-connections=100`；env `MYSQL_ROOT_PASSWORD`、`MYSQL_DATABASE=paper_agent`、`MYSQL_USER=paper_agent`、`MYSQL_PASSWORD` | `mysql-data:/var/lib/mysql` | `mem_limit: 1200m` |
| `redis` | `redis:7` | 6379（仅 `expose`，不发布宿主端口） | 无 | `["redis-server","--appendonly","yes"]`；卷 `redis-data:/data` | `redis-data:/data` | `mem_limit: 256m` |
| `s3` | `chrislusf/seaweedfs:latest`（本地已缓存） | 8333（S3）、9333 master、8888 filer、8080 volume（均仅内部网络） | `127.0.0.1:${S3_HOST_PORT:-18333}:8333`（仅独立 S3 客户端验收/联调用） | `["server","-dir=/data","-s3","-s3.port=8333","-s3.config=/etc/seaweedfs/s3.json","-master.port=9333","-filer.port=8888","-volume.port=8080","-volume.max=8"]`；只读挂载 `./seaweedfs-s3.json:/etc/seaweedfs/s3.json:ro` | `s3-data:/data` | `mem_limit: 512m` |
| `platform-app` | 构建：context `${COMPOSE_ROOT:-../..}`，dockerfile `services/benchmark-platform/platform-app/Dockerfile`，镜像 `paper-agent-bench/platform-app:0.1.0-SNAPSHOT` | 8080 | `127.0.0.1:${PLATFORM_HOST_PORT:-18080}:8080` | 仅接 `platform-net`；env 见 §4；只读挂载 `${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}:/corpora:ro` | 无 | `mem_limit: 1g`，`JAVA_TOOL_OPTIONS=-Xmx512m` |

- 合计内存上限：1200m + 256m + 512m + 1024m = 2992 MiB < 4 GiB（4096 MiB）。
- `mysql`/`redis`/`s3`/`platform-app` 均 `restart: unless-stopped`。
- `platform-app` `depends_on`：`mysql: {condition: service_healthy}`、`redis: {condition: service_healthy}`、`s3: {condition: service_healthy}`。

## 3. 健康检查

| 服务 | 检查命令 | 通过条件 |
| --- | --- | --- |
| `mysql` | `test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -uroot -p"$$MYSQL_ROOT_PASSWORD" --silent"]` | exit 0（`mysqld is alive`） |
| `redis` | `test: ["CMD", "redis-cli", "ping"]` | 输出含 `PONG`（exit 0） |
| `s3` | `test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:8888/ >/dev/null"]` | exit 0（filer 返回 200，同时 `-s3` 已启动；8333 未签名返回 403 证鉴权生效） |
| `platform-app` | Dockerfile `HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 CMD curl -fsS http://127.0.0.1:8080/actuator/health \| grep -q '"UP"'` | `/actuator/health` 200 且 body 含 `"UP"` |

健康检查不打印密码；`$$MYSQL_ROOT_PASSWORD` 由 Compose 转义为容器内 `$MYSQL_ROOT_PASSWORD` 展开。

## 4. `platform-app` 环境变量（基础 compose 显式占位符，local override 覆盖 `PAPER_AGENT_DEV_HEADER_AUTH`）

```yaml
environment:
  DB_URL: "jdbc:mysql://mysql:3306/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false"
  DB_USERNAME: "paper_agent"
  DB_PASSWORD: "${MYSQL_APP_PASSWORD:-paper-agent-dev-db-pass-2026}"
  DB_DRIVER: "com.mysql.cj.jdbc.Driver"
  FLYWAY_ENABLED: "true"
  SERVER_ADDRESS: "0.0.0.0"
  SERVER_PORT: "8080"
  REDIS_HOST: "redis"
  REDIS_PORT: "6379"
  S3_ENABLED: "true"
  S3_ENDPOINT: "http://s3:8333"
  S3_REGION: "us-east-1"
  S3_BUCKET: "paper-agent-evidence"
  S3_ACCESS_KEY: "${S3_ACCESS_KEY:-paper-agent-dev-access-key}"
  S3_SECRET_KEY: "${S3_SECRET_KEY:-paper-agent-dev-secret-key-2026}"
  PAPER_AGENT_DEV_HEADER_AUTH: "${PAPER_AGENT_DEV_HEADER_AUTH:-false}"
  PAPER_AGENT_RELEASE_KEY_2026: "${PAPER_AGENT_RELEASE_KEY_2026:-}"
  PAPER_AGENT_WORKER_TOKEN: "${PAPER_AGENT_WORKER_TOKEN:-}"
  PAPER_AGENT_CORPUS_STORE_DIR: "/corpora"
  JAVA_TOOL_OPTIONS: "-Xmx512m"
```

`docker-compose.local.yml`（`platform-app.environment`）：
`PAPER_AGENT_DEV_HEADER_AUTH: "true"`、`PAPER_AGENT_RELEASE_KEY_2026: "${PAPER_AGENT_RELEASE_KEY_2026:-}"`、`PAPER_AGENT_WORKER_TOKEN: "${PAPER_AGENT_WORKER_TOKEN:-}"`。

`mysql` env：`MYSQL_ROOT_PASSWORD: "${MYSQL_ROOT_PASSWORD:-paper-agent-dev-root-pass-2026}"`、`MYSQL_DATABASE: "paper_agent"`、`MYSQL_USER: "paper_agent"`、`MYSQL_PASSWORD: "${MYSQL_APP_PASSWORD:-paper-agent-dev-db-pass-2026}"`。

`.env.example` 列出：`MYSQL_ROOT_PASSWORD`、`MYSQL_APP_PASSWORD`、`MYSQL_HOST_PORT=13306`、`PLATFORM_HOST_PORT=18080`、`S3_HOST_PORT=18333`、`S3_ACCESS_KEY=paper-agent-dev-access-key`、`S3_SECRET_KEY=paper-agent-dev-secret-key-2026`、`PAPER_AGENT_DEV_HEADER_AUTH=false`（基础 compose 默认）、`PAPER_AGENT_RELEASE_KEY_2026=`、`PAPER_AGENT_WORKER_TOKEN=`、`CORPUS_STORE_HOST_DIR=/home/shenan/paper-agent-corpora`（注释说明仅本机开发默认，`.env` 不入库）。

## 5. 网络与卷

- `platform-net`：`name: paper-agent-platform-net`，`driver: bridge`，`internal: false`。`mysql`、`redis`、`s3`、`platform-app` 只接入此网络（服务名 DNS：`mysql:3306`、`redis:6379`、`s3:8333`、`platform-app:8080`）。
- `sandbox-net`：`name: paper-agent-sandbox-net`，`driver: bridge`，`internal: true`。005 的 `mysql`/`redis`/`s3`/`platform-app` **绝不**接入；仅声明给 006/008 沙箱与双网 relay/Worker 使用（Compose 若因无服务使用而不创建/告警属预期，008 eval 栈会创建/引用；文档注明）。
- 命名卷：`mysql-data`、`redis-data`、`s3-data`（实际名称 `paper-agent-bench_*`），由项目作用域管理。仅 `docker compose -p paper-agent-bench ... down -v` 会清理本项目卷；严禁无项目限定的 prune 或触碰 `grokcli-2api*` 的容器/网络/卷。
- 数据卷生命周期：`down`（不带 `-v`）→ `up -d` 后 MySQL 数据保留；`down -v` → `up -d` 为全新环境，重新 Flyway 迁移（V001、V002 及 `db/schema` 现存的后续版本）并写入种子。

## 6. 镜像与构建契约

- `services/benchmark-platform/platform-app/Dockerfile` 多阶段：
  - 构建阶段 `FROM maven:3.9-eclipse-temurin-21 AS build`，`WORKDIR /workspace`；先 `COPY services/benchmark-platform/pom.xml services/benchmark-platform/pom.xml`、`COPY db/schema db/schema`、`COPY services/benchmark-platform/platform-app/pom.xml services/benchmark-platform/platform-app/pom.xml`、`COPY deploy/compose/maven-settings.xml /tmp/maven-settings.xml`；`RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml dependency:go-offline -DskipTests`；再 `COPY services/benchmark-platform/platform-app/src services/benchmark-platform/platform-app/src`，`RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml package -DskipTests`。只构建 `platform-app`，不跑父反应堆；`<resources>` 中 `${project.basedir}/../../../db/schema` 解析到 `/workspace/db/schema` 并打进 JAR 的 `db/schema/`。`deploy/compose/maven-settings.xml` 只配置阿里云公共镜像（Maven Central 对当前出口 IP 返回 403，仅构建阶段容器内使用，不影响宿主 `~/.m2/settings.xml`）。
  - 运行阶段 `FROM eclipse-temurin:21-jre`；安装/确认 `curl`（镜像已含）；创建非 root 用户 `paperagent`（uid 10001）；复制构建 JAR 为 `/app/app.jar`；`USER paperagent`；`EXPOSE 8080`；`HEALTHCHECK` 如 §3；`ENTRYPOINT ["sh","-c","exec java $JAVA_TOOL_OPTIONS -jar /app/app.jar"]`（或等价 exec 形式）。
- `.dockerignore`（仓库根）：排除 `.git`、`docs`、`specs`、`vendor`、`openspec`、`node_modules`、`**/target`、`**/build`、`services/benchmark-platform/{sandbox-runner,model-channel,benchmark-worker}`、`deploy/**`（唯一例外 `!deploy/compose/maven-settings.xml`）、`*.log` 等；**不排除** `db/schema`、`services/benchmark-platform/pom.xml`、`services/benchmark-platform/platform-app/{pom.xml,src}`。
- 固定构建命令（仓库根，WSL）：`docker build -f services/benchmark-platform/platform-app/Dockerfile -t paper-agent-bench/platform-app:0.1.0-SNAPSHOT .`（Compose `up -d --build` 等效）。

## 7. 失败/恢复语义

- `mysql` 未 healthy 前 `platform-app` 不启动（`depends_on condition: service_healthy`）；首次启动 MySQL 初始化库约 10–30s。
- `platform-app` 启动时 Flyway 校验/迁移失败 → 容器退出并 `restart: unless-stopped` 重试（日志暴露原因）。
- `platform-app` 启动时 `S3_ENABLED=true` 建桶失败 → 启动失败并重启重试；S3 运行期短暂故障不影响 `/actuator/health`。
- Redis 容器停止期间 `/actuator/health` 仍 200 `UP`（`management.health.redis.enabled=false`），业务 API 不依赖 Redis；`start redis` 后 Lettuce 自动重连、探针日志恢复 UP，平台容器不重启。
- 不启动 `benchmark-worker`（尚不在 005 范围）：平台独立 UP 并正常提供管理 API；后续 008 加入 `benchmark-worker` 后平台无需重启。
