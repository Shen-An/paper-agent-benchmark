# Quickstart · RSI 三集划分与证据隔离（R04 验收指南）

> 本文件是**在 WSL `Ubuntu-24.04` 原生终端执行的验证命令与预期结果指南**，不是实现代码；实现路径与字段约束见 [plan.md](./plan.md)、[data-model.md](./data-model.md)、[contracts/](./contracts/)、[tasks.md](./tasks.md)。完整证据归档到 `specs/009-rsi-splits-evidence-isolation/verification-assets/` 与 `verification-report.md`（实现/验收阶段产出）。

## 0. 环境与安全红线

```bash
source /home/shenan/.local/tools/env.sh          # JAVA_HOME=JDK21 / MAVEN_HOME=3.9.16 / Node v24.22.1 / /snap/bin 在 PATH
export PATH="/home/shenan/.local/pnpm-11.22.0/bin:$PATH"   # 仅插件按需
cd /home/shenan/github/paper-agent-benchmark
git branch --show-current                        # 期望 feature/shenan；本流程不执行 commit/checkout/branch/switch/reset/stash/clean/push/add
docker version --format '{{.Server.Version}}'    # 期望 29.x（/snap/bin/docker）
docker compose version                           # 期望 v5.x
docker ps --format '{{.Names}}' | grep -E 'paper-agent-bench|grokcli-2api' || true
```

- **禁止**：`docker compose down -v`、`docker system prune`/`docker container prune`/`docker volume prune`、删除非本任务容器、`rm -rf` 数据卷、修改 `vendor/dsh/`、`workers/rsi/.upstream/`、`deploy/compose/.env` 以外的真实密钥文件。
- **只允许**：`up -d --build`、`restart`、`logs`、`exec`、`config`、`ps`；MySQL IT 临时容器由测试自身 `docker rm -f <自己的容器名>` 清理。
- 仓库根由主控准备 `deploy/compose/.env`（gitignored），其中已有 `PAPER_AGENT_WORKER_TOKEN`、`MYSQL_*`、`S3_*` 等；验收前由主控追加本地随机 `PAPER_AGENT_RSI_TOKEN_SECRET`（例如 `openssl rand -hex 32` 写入该文件，不写进任何受版本控制的文件、不贴到日志/报告中）：
  ```bash
  grep -q '^PAPER_AGENT_RSI_TOKEN_SECRET=.' deploy/compose/.env || \
    printf 'PAPER_AGENT_RSI_TOKEN_SECRET=%s\n' "$(openssl rand -hex 32)" >> deploy/compose/.env
  ```
  `.env.example` 仅保留 `PAPER_AGENT_RSI_TOKEN_SECRET=` 占位与注释（任务 T004）。

## 1. 后端构建、H2 契约与单元/API 测试

```bash
mvn -B -f services/benchmark-platform/pom.xml verify
# 新依赖下载慢时可加镜像 settings（无新依赖时可省略）：
# mvn -B -s /home/shenan/.local/tools/mvn-settings-mirror.xml -f services/benchmark-platform/pom.xml verify
```

预期：`platform-app`、`model-channel`、`sandbox-runner`、`benchmark-worker` 全部通过；包含：
- `SchemaContractTest`：V004 后业务表 12、FK 0、`rsi_experiments` 新列与 `uk_rsi_experiments_creator_idem` 唯一索引、`rsi_rounds` 4 新列；
- `RsiExperimentCreateApiTest`（UC-01）、`RsiExperimentQueryApiTest`、`RsiRunAdmissionApiTest`（UC-02）、`RsiAuthorizationApiTest` + `RsiTokenDisabledApiTest`（UC-04）、`RsiExperimentLifecycleApiTest`（UC-05）、`ClaimPurposesApiTest`（UC-03 平台侧）、`RsiExperimentStateMachineTest`、`RsiRequestSupportTest`、`RsiFrozenManifestBuilderTest`、`RsiTokenServiceTest`、`RsiMySqlIntegrationTest`（默认自起临时 `mysql:8.4`，约 1–2 分钟）；
- 008 既有测试（`BenchmarkRunApiTest`、`BenchmarkRunWorkerDisabledApiTest`、`MySql84IntegrationTest`、`BenchmarkRunMySqlIntegrationTest`、`FrozenManifestBuilderTest` 等）全部保持通过。

单跑 H2 快速集（不启动临时 MySQL，用 `-DpaperAgent.it.mysql=false` 跳过 005/008/009 的 MySQL IT）：

```bash
mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -DpaperAgent.it.mysql=false \
  -Dtest=SchemaContractTest,RsiExperimentStateMachineTest,RsiRequestSupportTest,RsiFrozenManifestBuilderTest,RsiTokenServiceTest,RsiExperimentCreateApiTest,RsiExperimentQueryApiTest,RsiRunAdmissionApiTest,RsiAuthorizationApiTest,RsiTokenDisabledApiTest,RsiExperimentLifecycleApiTest,ClaimPurposesApiTest
mvn -B -f services/benchmark-platform/pom.xml -pl benchmark-worker -am test -Dtest=WorkerConfigTest,WorkerApiClientTest,WorkerOrchestrationTest
```

> 注意：`-DpaperAgent.it.mysql=false` 时 `RsiMySqlIntegrationTest` 会走 H2 并打印跳过信息；真实 MySQL 验收必须不传该参数（见 §2）。

## 2. 真实 MySQL 8.4 集成测试（临时容器 或 连 `127.0.0.1:13306`）

### 2.1 默认模式：测试自起临时 `mysql:8.4`（不碰 Compose 数据）

```bash
mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -Dtest=RsiMySqlIntegrationTest
```

预期：Docker 出现临时容器 `pa-009-mysql-it-<rand>`（label `paper-agent.test=009-mysql-it`），测试结束只 `docker rm -f` 该容器；输出包含：
- 场景 A：`flyway_schema_history` 先迁到 V003 → 写入历史普通运行/评测集/模型/发布行并记录 `frozen_manifest_json` SHA-256 → 迁到 V004 → 业务表 12、FK 0、新列/唯一索引存在、历史运行四列与 `frozen_manifest_json` 哈希不变；
- 场景 B：全新空库直接迁到 V004 成功；
- UC-01/02/04/05 真实 MySQL 往返：幂等唯一索引、候选/主体/轮次校验、`frozen_manifest_json` 在状态推进/取消/轮次更新前后 SHA-256 不变、两实验并发 `QUEUED→RUNNING` 恰一成功且另一 `409 RSI_EXPERIMENT_SLOT_BUSY` 保持 `QUEUED`。

### 2.2 外部模式：直接连 Compose 的 `127.0.0.1:13306`

前置：`paper-agent-bench` 的 `mysql` 容器已在运行（宿主端口 13306），库 `paper_agent` 已存在（可以是 V001–V003 旧库或已迁到 V004）：

```bash
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml ps mysql
export PAPER_AGENT_IT_MYSQL_URL='jdbc:mysql://127.0.0.1:13306/paper_agent?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false'
export PAPER_AGENT_IT_MYSQL_USER=paper_agent
export PAPER_AGENT_IT_MYSQL_PASSWORD="$(grep '^MYSQL_APP_PASSWORD=' deploy/compose/.env | cut -d= -f2-)"
mvn -B -f services/benchmark-platform/pom.xml -pl platform-app -am test -Dtest=RsiMySqlIntegrationTest
```

预期：测试不启动临时容器，直接连 `127.0.0.1:13306`；若库尚未到 V004，测试执行 Flyway 前向迁移到 V004（若已到 V004 则跳过迁移直接断言）；所有测试数据 id/键以 `r04-it-` 开头，`@AfterAll` 只删除这些前缀行，不 drop 库/表、不删非测试数据；断言 V004 schema、12 表/0 FK 与 RSI 幂等/并发行为。测试后可直接用 mysql 客户端复核（只读）：

```bash
docker compose -p paper-agent-bench --env-file deploy/compose/.env -f deploy/compose/docker-compose.yml exec -T mysql \
  mysql -upaper_agent -p"$PAPER_AGENT_IT_MYSQL_PASSWORD" paper_agent -e \
  "SELECT version, success FROM flyway_schema_history ORDER BY installed_rank; \
   SELECT COUNT(*) AS tables_cnt FROM information_schema.tables WHERE table_schema='paper_agent' AND table_name<>'flyway_schema_history'; \
   SELECT COUNT(*) AS fk_cnt FROM information_schema.table_constraints WHERE table_schema='paper_agent' AND constraint_type='FOREIGN KEY'; \
   SHOW INDEX FROM rsi_experiments WHERE Key_name='uk_rsi_experiments_creator_idem'; \
   SHOW COLUMNS FROM rsi_rounds WHERE Field IN ('bundle_digest','memory_version','reflection_version','selector_reason_code');"
```

预期：`V004` 的 `success=1`；`tables_cnt=12`；`fk_cnt=0`；唯一索引存在（`Non_unique=0`，列 `created_by, idempotency_key`）；`rsi_rounds` 四新列存在。

## 3. 插件构建、静态检查与单元测试

```bash
cd /home/shenan/github/paper-agent-benchmark/packages/dsh-benchmark
npm run build           # 更新 dist/client.js（src/client 修改后必须执行）
npm run check           # 9 个 node --check（含 dist/client.js）
node --test tests/plugin.test.mjs
```

预期：代理允许 `/rsi-experiments` 并拒绝 `/internal/v1/rsi/**`、`..%2f`、`%2e%2e`、反斜杠（404 且上游 0 次）；RSI 页签真实加载、加载失败显示后端 `code`/`detail` 且不回退假数据；无 `data-rsi-adopt`/`data-rsi-rollback`/`data-action="start-rsi"` 假操作、无 `RSI-108`/`RSI-109`；`selectedCandidate:null` 显示「尚未选中候选（H_T = H_0 或实验未结束）」；非终态 3s 轮询并在切页/卸载时清理；所有 `/benchmark-runs` 请求带 `runPurpose=REGRESSION`；反馈审核用例不变；既有 008 用例全绿。

## 4. Compose 全栈（eval overlay）启动与重建

```bash
cd /home/shenan/github/paper-agent-benchmark
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml config >/tmp/pa-r04-compose-config.yml
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml up -d --build
# 仅重建受影响服务（不重建 mysql/redis/s3，不丢数据卷）：
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml up -d --build platform-app benchmark-worker benchmark-worker-rsi
curl -fsS http://127.0.0.1:18080/actuator/health
```

预期：`status=UP`；`docker compose ... ps` 显示 `mysql/redis/s3/platform-app/model-stub/benchmark-worker/benchmark-worker-rsi` 均运行；`platform-app` 日志出现 Flyway `V004` 成功；`benchmark-worker` 的 `WORKER_CLAIM_PURPOSES=REGRESSION`、`WORKER_ID` 以 `worker-reg-` 开头、并发 2；`benchmark-worker-rsi` 的 `WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST`、`WORKER_ID=worker-rsi-1`、并发 1、`MODEL_RELAY_ENDPOINT=http://model-relay-rsi:8317/v1`。

**relay 别名隔离核对**：

```bash
docker inspect paper-agent-bench-benchmark-worker-rsi-1 --format '{{json .NetworkSettings.Networks}}'
docker inspect paper-agent-bench-benchmark-worker-1 --format '{{json .NetworkSettings.Networks}}'
# 期望：rsi worker 在 paper-agent-sandbox-net 的 Aliases 只含 model-relay-rsi（及容器自身名），不含 model-relay；
#       常规 worker 的 Aliases 含 model-relay，不含 model-relay-rsi；两者均无宿主机发布端口。
docker ps --format '{{.Names}}' | grep 'grokcli-2api' || true   # 仅查看，不操作
```

**队列隔离验收（UC-03）**：用 `verification-assets/seed-rsi-fixtures.py` 发布三集、创建实验并签发 Runner 令牌，启动实验后提交一批 `RSI_TRAIN`/`RSI_VAL` 基线运行与一个 `REGRESSION` 运行，观察约 60 秒：

```bash
source /home/shenan/.local/tools/env.sh
python3 specs/009-rsi-splits-evidence-isolation/verification-assets/seed-rsi-fixtures.py --base-url http://127.0.0.1:18080
python3 specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-e2e.py --base-url http://127.0.0.1:18080
```

预期：常规 Worker 领取的每个运行 `run_purpose='REGRESSION'` 且 `R_reg` 正常进入终态；RSI Worker 领取的每个运行 `run_purpose` 为 `RSI_*`，基线运行经真实 Docker 沙箱完成并回写五态与 S3 证据；未升级/省略 `claimPurposes` 的 claim 只返回 `REGRESSION`；`claimPurposes=[]` 或 `["BOGUS"]` 返回 `422 INVALID_RUN_PURPOSE`；全程未触碰 `grokcli-2api*`。证据保存到 `specs/009-rsi-splits-evidence-isolation/verification-assets/evidence/compose-rsi-e2e.txt`。

**权限矩阵验收（UC-04）**：由 `verify-rsi-e2e.py` 用真实 API 走完 `RSI_OPTIMIZER`/`RSI_RUNNER`/Worker Token/管理员头的全部组合，断言：优化器读本实验 `RSI_TRAIN` 200、读本实验 `RSI_VAL`/`RSI_TEST`/他实验训练/`/comparison`/内部写/`/api/v1/admin/**`（含伪造管理员头）全部 `403 FORBIDDEN`；Runner 读本实验全部 200、跨实验 403；无凭证/Worker Token/开发头访问 `/internal/v1/rsi/**` 401；密钥未配置时（临时 `PAPER_AGENT_RSI_TOKEN_SECRET=` 重启 platform-app 或用 `RsiTokenDisabledApiTest`）503；管理员读 `RSI_VAL` 证据 200；审计日志有 403 记录且无越权 200。

## 5. DSH Web 真实入口验收（UC-06）

```bash
source /home/shenan/.local/tools/env.sh
export DSH_HOME=/home/shenan/.local/share/pa-dsh-home-009-e2e
node /home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18081 --no-open
# 另开终端（或后台运行）用 Chromium 真实验收：
node specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-browser.mjs --url http://127.0.0.1:18081
# 手工/截图可用：
/snap/bin/chromium --headless --no-sandbox --disable-gpu --screenshot=/tmp/rsi-tab.png --window-size=1440,900 http://127.0.0.1:18081/
```

预期（浏览器真实入口，生产配置 `seedDemoData=false`）：
- 左侧栏「Benchmark · 维护台」→「反馈与 RSI」页签：列表展示数据库真实实验（`RSI-`+12hex、`policyId`、三套评测集、`executionStatus`/`adoptionStatus`、轮次数），无 `RSI-108`/`RSI-109` 演示条目、无「采用候选」「回退基线」「发起新 RSI 实验」假操作；详情弹窗只读展示 `policyId`/`baseReleaseId`/`targetModelDeploymentId`/三集/`targetScope`/状态/`rounds`/`selectedCandidate`（空时提示「尚未选中候选（H_T = H_0 或实验未结束）」）。
- 存在 `RUNNING`/`QUEUED` 等非终态实验时约 3s 轮询刷新；切离页签后停止；按 F5 刷新后列表与详情从后端恢复一致。
- 「评测运行」页签只显示 `REGRESSION` 运行，不出现 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`。
- 浏览器直接请求 `/paper-agent-platform/rsi-experiments` 返回后端真实 JSON；`/paper-agent-platform/rsi-experiments/..%2fbenchmark-runs`、`/paper-agent-platform/internal/v1/rsi/experiments` 返回 `404`（上游内部接口未被触达）；控制台 `0` 报错。
- 截图存档到 `specs/009-rsi-splits-evidence-isolation/verification-assets/screenshots/`。

## 6. 性能检查（SC-005）

```bash
# 在 RSI 实验列表有数据、至少一个实验含若干运行后，20 并发管理员查询：
python3 specs/009-rsi-splits-evidence-isolation/verification-assets/verify-rsi-e2e.py --base-url http://127.0.0.1:18080 --perf-only
```

预期：`GET /api/v1/admin/rsi-experiments`、`GET /api/v1/admin/rsi-experiments/{id}`、内部 `GET /internal/v1/rsi/runs/{runId}/comparison` 各 20 并发管理员查询 P95 ≤ 1s、`5xx = 0`；结果保存到 `verification-assets/evidence/perf-rsi.txt`。

## 7. 最终全量回归与报告

```bash
mvn -B -f services/benchmark-platform/pom.xml verify
cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs
```

预期：全反应堆与插件全绿；把命令输出摘要/关键行分别保存到 `verification-assets/evidence/reactor-verify.txt`、`plugin-tests.txt`、`mysql-it-default.txt`、`mysql-it-external-13306.txt`、`compose-rsi-e2e.txt`、`perf-rsi.txt`，并在 `verification-report.md` 逐条列出 UC-01～UC-07、FR-001～FR-012、SC-001～SC-005 的证据索引、未验证项（R05/R06 范围）与限制（如无 GPU 端点时模型用 `model-stub` 的 `LOCAL_ENDPOINT` 快照，判分 0 次 LLM Judge）。

## 8. 常见问题

- **`RSI_TOKEN_AUTH_DISABLED`（503）**：`deploy/compose/.env` 未设置 `PAPER_AGENT_RSI_TOKEN_SECRET` 或 `platform-app` 未重建；补密钥后 `up -d --build platform-app`（不 `down -v`）。
- **沙箱调 relay 401**：检查两个 Worker 的 `sandbox-net` 别名：RSI Worker 只能声明 `model-relay-rsi`，常规 Worker 只能声明 `model-relay`；`MODEL_RELAY_ENDPOINT` 与别名一致。
- **MySQL IT 连 13306 失败**：确认 `mysql` 容器 healthy、`.env` 的 `MYSQL_APP_PASSWORD` 与端口 13306 正确；不要用 root 账号跑测试（`PAPER_AGENT_IT_MYSQL_USER=paper_agent`）。
- **端口占用**：DSH Web 用 18081（平台 18080、MySQL 13306、S3 18333、model-stub 18099 保持 008 约定）；如占用换 `--port` 并在浏览器脚本 `--url` 同步。
- **不要**为了“干净环境”执行 `down -v`/`prune`/删除卷：会丢失既有数据与其它项目容器。
