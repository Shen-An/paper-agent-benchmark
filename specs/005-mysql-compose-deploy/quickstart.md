# Quickstart · 005 MySQL Compose Deploy

全部命令在 **WSL `Ubuntu-24.04`（`shenan` 用户）** 的仓库根目录 `/home/shenan/github/paper-agent-benchmark` 执行；不使用 Windows `java.exe`/`mvn.cmd`/`docker.exe`。

## 1. 工具链（持久目录，已安装）

```bash
source /home/shenan/.local/tools/env.sh
# JDK 21:   /home/shenan/.local/tools/jdk-21.0.13.1+2 (Temurin 21.0.13.1+2)
# Maven:    /home/shenan/.local/tools/apache-maven-3.9.16 (3.9.16)
# Docker:   /snap/bin/docker (29.10.0, snap, 原生 WSL Docker Engine)
# Compose:  docker compose v5.7.2
java -version && mvn -v | head -2 && docker --version && docker compose version
```

## 2. 准备环境文件

```bash
cd /home/shenan/github/paper-agent-benchmark
cp deploy/compose/.env.example deploy/compose/.env   # .env 已被 .gitignore 忽略，不入库
# 可选：修改 deploy/compose/.env 中的开发默认密码/端口（保持与 seaweedfs-s3.json 的开发默认一致）
```

`deploy/compose/.env.example` 含非敏感开发默认值：`MYSQL_ROOT_PASSWORD`、`MYSQL_APP_PASSWORD`、`MYSQL_HOST_PORT=13306`、`PLATFORM_HOST_PORT=18080`、`S3_HOST_PORT=18333`、`S3_ACCESS_KEY=paper-agent-dev-access-key`、`S3_SECRET_KEY=paper-agent-dev-secret-key-2026`、`PAPER_AGENT_DEV_HEADER_AUTH=false`、`PAPER_AGENT_RELEASE_KEY_2026=`、`PAPER_AGENT_WORKER_TOKEN=`、`CORPUS_STORE_HOST_DIR=/home/shenan/paper-agent-corpora`。

## 3. 一键起栈（生产形态，默认关闭开发身份头）

```bash
source /home/shenan/.local/tools/env.sh
cd /home/shenan/github/paper-agent-benchmark
# 注意：Dockerfile 构建阶段会使用 deploy/compose/maven-settings.xml（仅阿里云公共镜像，规避 Maven Central 对当前出口 IP 的 403）；
# 如果镜像已构建（paper-agent-bench/platform-app:0.1.0-SNAPSHOT 存在）可省略 --build。
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml up -d --build
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml ps
curl -fsS http://127.0.0.1:18080/actuator/health   # 期望 {"status":"UP"}
```

首次会构建 `paper-agent-bench/platform-app:0.1.0-SNAPSHOT`（多阶段：`maven:3.9-eclipse-temurin-21` → `eclipse-temurin:21-jre`，Maven 依赖经 `--mount=type=cache,target=/root/.m2` 缓存）；MySQL 首次初始化约 10–30s，`platform-app` 等待 `mysql`/`redis`/`s3` 健康后启动，启动时 Flyway 执行 `db/schema/V*.sql`（当前 V001、V002，008 的 V003 落盘后自动包含）。

## 4. 联调 override（开启开发身份头，供 API 闭环/验收）

> 仅在本地联调/验收使用；基础 compose 默认 `PAPER_AGENT_DEV_HEADER_AUTH=false`（默认拒绝管理接口）。

```bash
# 复用验收脚本：首次生成 P-384 开发签名密钥（私钥保存在 ~/.cache/pa-005-verify/release-signing-key.pem，0600，不入库），
# 并把公钥 Base64 DER 写入 deploy/compose/.env 的 PAPER_AGENT_RELEASE_KEY_2026（不打印私钥/凭据）
python3 deploy/scripts/verify-compose-acceptance.py --prepare-env >/dev/null
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml up -d
curl -fsS -H 'X-Paper-Agent-User: admin' -H 'X-Paper-Agent-Role: ADMIN' \
  http://127.0.0.1:18080/api/v1/admin/model-deployments
```

`docker-compose.local.yml` 将 `platform-app` 的 `PAPER_AGENT_DEV_HEADER_AUTH` 设为 `"true"` 并透传 `PAPER_AGENT_RELEASE_KEY_2026`/`PAPER_AGENT_WORKER_TOKEN`；验收脚本 `verify-compose-acceptance.py` 内部的签名发布流程使用上述开发密钥对（openssl 生成 DER 签名后转 P1363 96 字节、Base64URL 无 padding）。

## 5. 验证

```bash
source /home/shenan/.local/tools/env.sh
cd /home/shenan/github/paper-agent-benchmark
# 5.1 自动化测试（H2 既有回归 + 新增组件测试 + 真实 MySQL 8.4 临时容器集成测试，默认随 verify 运行）
flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/platform-app/pom.xml verify
# 5.2 Compose 真实验收（UC-01..04/06，可复跑；会管理项目 paper-agent-bench 的容器/卷，不触碰其他项目）
#   报告写入 ~/.cache/pa-005-verify/reports/（--report 可指定路径）；--phase uc01|uc02|uc03|uc04|uc06 可单独复跑。
#   宿主 mvn 因 Maven Central 403 建议加 -s deploy/compose/maven-settings.xml（或 ~/.local/tools/mvn-settings-mirror.xml）。
python3 deploy/scripts/verify-compose-acceptance.py --phase all
# 5.3 迁移验证（UC-05 场景 A/B，使用独立临时 MySQL 容器，不触碰 paper-agent-bench 卷）
python3 deploy/scripts/verify-migrations.py
# 5.4 S3 独立客户端 + 平台组件交叉验证
python3 deploy/scripts/verify-s3.py
```

验收输出与记录见 [verification-report.md](./verification-report.md)；接口契约见 [contracts/storage-api.md](./contracts/storage-api.md)、[contracts/compose-contract.md](./contracts/compose-contract.md)、[contracts/platform-api.md](./contracts/platform-api.md)。

## 6. 停止与清卷警告

```bash
# 仅停止并移除本项目容器，保留命名卷（MySQL 数据保留，再次 up -d 数据仍在）
docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml down
# 清空本项目命名卷（paper-agent-bench_mysql-data / redis-data / s3-data）——仅限明确要全新环境时！
docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml down -v
```

- 命令必须带 `-p paper-agent-bench`、`--env-file` 与 `-f`（仓库根执行）；`down -v` **只**清理 `paper-agent-bench` 项目的容器/网络/卷，绝不影响同机的 `grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis`。
- 禁止 `docker system prune` / `docker container prune` / `docker volume prune` / `docker network prune`。
- 容器日志：`docker logs paper-agent-bench-platform-app-1`（或 `docker compose -p paper-agent-bench ... logs -f platform-app`）；Redis 停启：`... stop redis` / `... start redis`（不重建平台容器）。
- 宿主机端口仅回环：`127.0.0.1:18080`（平台）、`127.0.0.1:13306`（MySQL，默认）、`127.0.0.1:18333`（S3，仅独立客户端验收/联调）；Redis 无宿主端口；不占用 `3000`、`5432`、`8080` 或宿主 `6379`。
