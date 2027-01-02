# Verification Plan · R16 端到端验收执行清单（供 Wave 2b 实施与 lead 验收核对）

**与 [quickstart.md](./quickstart.md) 的关系**：`quickstart.md` 给可运行命令与预期；本文件给严格顺序、UC-01～UC-07 与 SC-001～SC-005 逐项核对表、故障注入和恢复检查及验收记录。**（§2/§3 已于 2026-12-24 完成实测后据实回填，详细证据见 [verification-report.md](./verification-report.md)。）**
**环境**：WSL `Ubuntu-24.04` 原生 Docker + 持久目录 JDK 21/Maven 3.9 + Node 24；Compose `-p paper-agent-bench`；真 MySQL 8.4 + SeaweedFS S3 + Redis；无 GPU 端点时上游用 `model-stub` 以 `LOCAL_ENDPOINT` 快照登记（007 明确允许），正式判分 **0 次 LLM-as-Judge 调用**。

## 1. 执行顺序（不可颠倒）

1. **父 POM 与模块检查**：确认 `services/benchmark-platform/pom.xml` `<modules>` 含 `platform-app`、`model-channel`、`sandbox-runner`（lead Wave 1 末统一加入，缺哪个补哪个、不重复），再加入 `benchmark-worker`；`platform-app/pom.xml` 含 `org.paperagent:model-channel:0.1.0-SNAPSHOT`；`benchmark-worker` 无 JDBC/MySQL/HikariCP 传递依赖。
2. **DDL 与契约落盘**：按 [data-model.md](./data-model.md) §2 原样创建 `db/schema/V003__benchmark_run_coordination.sql`；按 [internal-executor-api.md](./contracts/internal-executor-api.md) §6 增 `application.yml` 属性映射；`SchemaContractTest` 增 V003 6 列 2 索引断言（12 表/0 FK 原断言不动）。
3. **后端构建与测试**：`source /home/shenan/.local/tools/env.sh && mvn -f services/benchmark-platform/pom.xml verify`（含 H2 契约/状态机/Worker 判分 + 真实 MySQL 8.4 集成测试）。
4. **插件构建与测试**：`cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs`。
5. **镜像与 Bundle**：`docker image inspect docker:28-cli chrislusf/seaweedfs:latest paper-agent-sandbox:0.2.2-rc.5`；按 [contracts/compose-eval.md](./contracts/compose-eval.md) §5 准备论文 Agent Bundle 与 `evalImageDigest`（`docker image inspect -f '{{.Id}}'` 去 `sha256:` 的 64 hex）。
6. **Compose 全栈**：用 `docker-compose.yml` + `docker-compose.eval.yml` + 本地 `.env` 以 `-p paper-agent-bench` 起栈，确认 `/actuator/health` UP、`s3` 桶存在、`model-stub` healthy、`benchmark-worker` 内嵌 relay 在 `sandbox-net` 上以 `model-relay` 可解析。
7. **Seed fixtures**：`python3 deploy/scripts/seed-eval-fixtures.py` 生成 ES384 密钥对并写入 `.env` 后重启 `platform-app`/`worker`，签名发布、登记 `LOCAL_ENDPOINT` 模型、审核通过 4 类用例并发布 `REGRESSION` 评测集。
8. **005 迁移场景 A 复跑**：`deploy/scripts/verify-migrations.py` 验证 `V001+V002 → V003` 旧数据字段级 100% 不变、0 FK、12 表。
9. **UC-01～UC-07 端到端验收**（下方 §2）。
10. **SC-001～SC-005 指标与性能/故障验收**（下方 §3）。
11. **DSH Web 真实入口验收**（下方 §4）。

## 2. UC-01～UC-07 核对表

| 用例 | 关键动作 | 必查结果（全部实测后填写） | 结果 / 证据 |
| --- | --- | --- | --- |
| UC-01 | 相同 `idempotencyKey="k-001"` 提交两次、改模型第三次；草稿/不兼容 Agent/错 `corpusRevisionId`/停用模型/`TRAIN` 评测集/带 `candidateVersion` 各提交一次 | `202` 新 `runId` + 3 行 `NOT_RUN`；`200` 同 `runId` 不新增；`409 IDEMPOTENCY_CONFLICT`；6 类非法各返 `422` 且无脏行；无 Worker 时停 `QUEUED` | PASS：`202`（3 行 `NOT_RUN`、`passRate=null`）/`200` 同 `runId`/`409 IDEMPOTENCY_CONFLICT`；9 类非法请求全部 `422` 且零新增行；无 Worker 时平台正常查询且运行保持 `QUEUED`（`BenchmarkRunWorkerDisabledApiTest`、H2 API 测试与 Compose E2E 通过） |
| UC-02 | DSH Web 维护台发起真实运行，跑完按 F5 刷新 | 无 `RUN-2413`/`md-demo-standard`；`QUEUED→RUNNING→COMPLETED/REVIEW_REQUIRED`；列表显示 `displayName`/`modelId`/`revisionLabel`；详情五态之和 = `totalCount`、每条已执行用例有非空 `reason` 与可点证据；沙箱日志证明只读 `wiki/read`、无外网、使用冻结模型；刷新后一致且 S3 证据 SHA-256 匹配 | PASS：DSH Web 0.2.2-rc.5 实测发起运行（`RUN-522c7581492a`）跑到 `REVIEW_REQUIRED`（`PASSED=2, FAILED=1, PENDING_REVIEW=1`，`passRate=0.6667`），无 `RUN-2413`/`md-demo`；列表/详情显示模型名/`modelId`/修订/指纹；五态之和=`totalCount`、证据可点并回读 S3 原文；桩收到请求 `model=frozen-model`、`temperature=0` 且沙箱直连上游/外网失败（006/007 IT）；F5 刷新仍为 `COMPLETED`，证据 SHA-256 匹配，残留沙箱 0 |
| UC-03 | 10 题运行中（有 PASS/FAILED/延迟）中途取消，再按原配置复跑；另移走语料快照测依赖失效 | 原运行 `CANCELLED` 保留已提交结果、未跑 `NOT_RUN`、`decidableCount=PASSED+FAILED`；复跑新 `runId`、`rerunOfRunId` 指原、`epoch/attempt` 独立、清单仅顶层 `runId` 不同；依赖缺失 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 带 `missingDependencies` 且无 `QUEUED` 僵尸行（测试后恢复） | PASS：6 题慢速运行中途取消后 `CANCELLED`：`PASSED=1`、`NOT_RUN=5` 保留，`coverageRate=decidableCount/totalCount`；复跑新 `runId` 且 `rerunOfRunId` 指原、`QUEUED`；移走测试语料目录后复跑返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 带 `missingDependencies` 且无新行（测试后已恢复） |
| UC-04 | 用户设备全离线；并行两运行，其中部分沙箱注入超时/OOM/崩溃与上游故障 | 故障题 `INFRA_ERROR` 非 `FAILED`、`reason` 标基础设施异常；正常题继续 `PASSED`/`FAILED`；`passRate` 分母仅 `PASSED+FAILED`；平台用例/模型查询 P95 正常、0 次 5xx；用户设备未收到任何任务 | PASS：上游 500 全部判 `INFRA_ERROR`（`reason` 标基础设施/非零退出）、`passRate=null`（`RUN-f8e59603bbec`）；混合 1 通过 + 2 异常 `PASSED=1, INFRA_ERROR=2, passRate=1.0`（`RUN-1451d73abb39`）；平台健康 `UP`、5xx=0；沙箱超时/OOM 映射 `INFRA_ERROR` 由 006 Docker IT 与 Worker 编排单测验证（Worker 独立于用户设备执行，浏览器关闭/F5 不影响） |
| UC-05 | Worker-1 `epoch=1` 领跑后暂停心跳至过期，Worker-2 重领（`epoch=2`），再用 Worker-1 旧 `epoch=1` 发迟到 `results`/`complete`；连续失联超 `maxAttempts` | Worker-2 不重跑已写终态题；旧代次请求 `409 STALE_EXECUTION_EPOCH` 且新结果/`epoch`/状态一个字段不变；超 `maxAttempts=3` 后剩余 `NOT_RUN` 转 `INFRA_ERROR`（`WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），不无限重领 | PASS：API 实测：租约内他人领不到，10s 过期后重领 `epoch+1`、`attempt+1`，旧代次 `results`/`complete` 均 `409` 且 `epoch`/结果零修改；H2 与真实 MySQL 测试验证 `maxAttempts=3` 超限后剩余 `NOT_RUN` 转 `INFRA_ERROR`（`WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`）；另实测 `kill -9`（exit 137）后重启恢复不重复已通过题（见 SC-004） |
| UC-06 | 对 `PASSED` 行复核、对 `PENDING_REVIEW` 复核、并发两次复核同一行、复核剩余全部、比对 `frozen_manifest_json` 哈希 | 非 `PENDING_REVIEW` → `409 INVALID_REVIEW_STATE`；成功行 `verdict` 改判、`auto_verdict` 保持 `PENDING_REVIEW`、`review_note`/`reviewed_by`/`reviewed_at` 落库且指标即时重算；并发恰一成功另一 `409`；最后一条后同事务 `COMPLETED` 写 `finished_at`；清单 SHA-256 与创建时完全相同、仍 12 表 | PASS：`PASSED` 行复核与重复复核均 `409 INVALID_REVIEW_STATE`；并发两线程复核同一行恰好 `200`+`409`；复核后 `autoVerdict='PENDING_REVIEW'` 不变，`reviewNote`/`reviewedBy`/`reviewedAt` 落库，最后一条同事务 `COMPLETED` 写 `finished_at`；`frozen_manifest_json` 复核前后字节完全一致；仍 12 业务表 |
| UC-07 | 未认证、非 ADMIN、仅 `T_worker` 调 admin、管理员头调 `/internal/**`、浏览器 `/paper-agent-platform/benchmark-runs` 与越界/编码穿越、错误 `workerId` 续租/回写 | `401`/`403`/拒绝；`/benchmark-runs` 代理成功而越界 `404` 且平台内部接口未触达；错误 `workerId` `403 FORBIDDEN` 不改数据；未配置 `PAPER_AGENT_WORKER_TOKEN` 时 `/internal/**` `503 WORKER_API_DISABLED` | PASS：实测：无头 `401`、USER `403`、Worker Bearer 调 admin 401/403、admin 头调 `/internal` `401`；错误 `workerId` 心跳/回写 `403`/`409` 且 `lease_owner` 不变；插件代理 `/benchmark-runs` 200 而 internal/越界/编码穿越 404 且上游 0 触达（前端测试）；未配置 `PAPER_AGENT_WORKER_TOKEN` 时 internal `503 WORKER_API_DISABLED` |

## 3. SC-001～SC-005 核对表

| 标准 | 验证方式 | 判据 | 实测结果 |
| --- | --- | --- | --- |
| SC-001 | DSH Web `0.2.2-rc.5` `--profile web` 真实入口完整点通（发起→沙箱→判分/S3→进度详情→取消/复跑→复核至 `COMPLETED`→F5 刷新） | 控制台 0 报错、结果不依赖浏览器内存 | PASS：PASS：`RUN-522c7581492a` 在 DSH Web 0.2.2-rc.5 维护台点通「发起→沙箱→判分/S3 证据→进度详情→取消/复跑→复核至 COMPLETED→F5 恢复」，全程 `Runtime.exceptionThrown=0`、`console.error=0`（截图 `verification-assets/screenshots/`） |
| SC-002 | 接口与页面核对五态计数、`decidableCount=0` 运行（全 `INFRA_ERROR` 或已取消全 `NOT_RUN`） | 五键之和 = `totalCount`；`decidableCount = PASSED+FAILED`；`passRate=null` 且页面显示 `—` 非 `0%`；正式判分 0 次 LLM Judge 调用 | PASS：PASS：所有实测与单测 `outcomeCounts` 五键之和=`totalCount`、`decidableCount=PASSED+FAILED`；全异常与全未跑取消时 `passRate=null`、前端显示 `'—'` 非 `'0%'`；清单 `scoringPolicy='RULES_ONLY_DEC04'`、`llmJudgeEnabled=false`，规则判分器 0 次 LLM Judge 调用 |
| SC-003 | `mvn -f services/benchmark-platform/pom.xml verify` + 真实 MySQL 8.4 并发/迁移测试 + `npm run check` + `node --test` | 既有与新增测试全通过；MySQL 专属行为不只用 H2 代替；不删/放宽既有断言 | PASS：PASS：`mvn clean verify` 四模块 BUILD SUCCESS（37 + 52 + 14 + 28，0 失败；另启用 `H2SampleExportTest` 后 platform-app 52/52 通过）；`BenchmarkRunMySqlIntegrationTest`/`MySql84IntegrationTest`/`verify-migrations.py` A/B 在真实 MySQL 8.4.13 通过；`npm run check` + `node --test` 16/16 通过 |
| SC-004 | `kill -9` Worker 后观察平台，再重启 Worker 并查 `docker ps -a --filter label=paper-agent.sandbox=true` 与外部容器 | 平台不重启、查询持续可用；按规则恢复租约；无残留沙箱；`grokcli-2api*` 状态不受影响 | PASS：PASS：`docker kill --signal KILL` 使 Worker 退出码为 137（产生 1 个孤儿沙箱），期间平台 40 次健康/用例/运行查询全 200、`RestartCount` 不变、`grokcli-2api*` 三容器状态不变；重启 Worker 后孤儿沙箱清理、过期重领 `epoch+1, attempt+1`，最终运行 5 题全 `PASSED`、沙箱残留 0（运行 `RUN-4c4d4902a5a4`） |
| SC-005 | 10 并发运行排队、20 沙箱用例并发、20 并发管理员查询（`GET /benchmark-runs?limit=50` 与 `GET /benchmark-runs/{id}?includeResults=false`） | 列表与轻量详情 P95 ≤ 1s、5xx = 0；记录实际并发数与代表性负载说明 | PASS：PASS（代表性负载）：10 运行同时排队/执行时，20 并发管理员查询 300 次（列表 `limit=50` + 轻量详情 `includeResults=false`），P50=29.6ms、**P95=51.9ms**、max=74.1ms、5xx=0、非 2xx=0；实际沙箱并发峰值 2（`WORKER_MAX_CONCURRENT_SANDBOXES=2` 默认配置），全量 100 账号容量留父任务 7.4 |

## 4. DSH Web 真实入口与浏览器验收细节

- 持久 DSH：`/home/shenan/.local/tools/dsh-0.2.2-rc.5`；宿主 Node 24：`/home/shenan/.nvm/versions/node/v24.22.1/bin`；`DSH_HOME` 用非 `/tmp` 目录（如 `/home/shenan/.local/share/pa-dsh-home-008-e2e`）。
- `profiles/web/cordis.patch.yml` 已配 `platformBaseUrl: http://127.0.0.1:18080`、`devAdminUser: admin`、`devAdminRole: ADMIN`，与 eval Compose `PAPER_AGENT_DEV_HEADER_AUTH=true` 对齐。
- 浏览器二进制（本轮已实测存在）：`/snap/bin/chromium`、`/usr/bin/chromium-browser`；用 `chromium --headless --no-sandbox --disable-gpu` 或 CDP 检查控制台 0 报错、下拉真实来源、轮询、证据查看、复核、取消/复跑与 F5 刷新恢复。
- 验收记录注明本次上游是 `model-stub` 还是真实本地模型端点及模型快照 ID；不得把测试桩耗时当真实模型吞吐承诺。

## 5. 运维红线与收尾

- 所有 Compose 命令带 `-p paper-agent-bench`；禁止 `docker compose down -v`（除非明确清卷重建）、禁止 `docker system prune`/`container prune`/`volume prune`。
- 日志/报告不得打印 `PAPER_AGENT_WORKER_TOKEN`、S3 Secret、模型 API Key 或 SQL 异常堆栈。
- 收尾时确认 `docker ps -a --filter label=paper-agent.sandbox=true` 为空、`grokcli-2api*` 容器状态与验收前一致、`.env` 未入库；所有实测数字填入上方「待填」格形成验收记录。

## 6. Wave 2b 可直接复用的已验证资产（Wave 1 预置）

均在 `specs/008-benchmark-run-execution/verification-assets/`，**资产单测已通过；Wave 2b 拷入 `deploy/compose/model-stub/` 与 `deploy/scripts/` 后仍需在 Compose 内复验**：

| 资产 | 实测命令与结果 | 复制目标 / 用法 |
| --- | --- | --- |
| `model-stub-server.mjs` | `source /home/shenan/.local/tools/env.sh && /home/shenan/.nvm/versions/node/v24.22.1/bin/node --test test-model-stub.mjs` → **8/8 pass, 0 fail**，0 残留 node 进程 | `deploy/compose/model-stub/server.mjs`（原样复制，契约见 `contracts/compose-eval.md` §1） |
| `test-model-stub.mjs` | 同上；随机端口子进程 + `SIGTERM` 退出 | `deploy/compose/model-stub/test-model-stub.mjs` |
| `ReleaseFixtureTool.java` | `bash test-release-fixture.sh` → 5/5 通过：`validSignature=true`、`tamperedSignature=false`、`capabilityTamper=false`、`canonicalJsonParity=true`（对比真实 `platform-app/target/classes` 的 `CanonicalJson`），0 临时文件残留 | 生成密钥/清单/签名供 `POST /api/v1/admin/agents/paper-agent/releases` 与 `deploy/scripts/seed-eval-fixtures.py` 使用 |
| `test-release-fixture.sh` | 同上；`contractVersion` 默认 `"1.0"`（与 `PlatformApiTest.java:106` 及 `docs/design/01-benchmark-platform-detailed-design.md` 一致） | Wave 2b 签名发布前置自检 |

`PAPER_AGENT_RELEASE_KEY_2026` 填 `keygen` 生成的 `<dir>/release-p384-public.x509.b64` 单行 Base64 X.509 DER 内容（PEM 也可被 `ReleaseSignatureVerifier.parseKey` 接受，Base64 DER 最省事）。私钥文件 `release-p384-private.pk8.b64` 权限 `0600`，绝不入库、不进镜像。

| `verification-assets/java-preview/org/paperagent/{platform/service,worker/judge}/*.java` | 隔离工程 `/home/shenan/.cache/pa-008-judge-preview` 连续 3 次 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f .../pom.xml verify` 均 **15/15 通过**（`BenchmarkRunMetricsTest` 5、`RuleBasedEvaluatorTest` 10，0 failure/error/skip） | `BenchmarkRunMetrics.java` → `platform-app` 的 `org.paperagent.platform.service`；`EvidenceUploader.java`、`RuleEvaluationInput.java`、`RuleEvaluationResult.java`、`RuleBasedEvaluator.java` → `benchmark-worker` 的 `org.paperagent.worker.judge`；对应 2 个测试类随拷。**Wave 2b 仍需在 `benchmark-worker` 写薄的 `SandboxRunner`/`S3Client` 适配调用层，跑反应堆 `mvn verify` 与 Compose E2E 复验，不得提前把 `tasks.md` 对应任务标 `[X]`** |

| `verification-assets/java-preview/org/paperagent/worker/*.java` | 隔离工程 `/home/shenan/.cache/pa-008-judge-preview` 连续 2 次 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s /home/shenan/.cache/pa-007-maven-mirror-settings.xml -f .../pom.xml verify` 均 **25/25 通过**（新增 `ActiveRunLeaseTest` 3 + `WorkerApiClientTest` 7；含假平台 `HttpServer` 鉴权头、路径编码、409 特化、超时/不可达、构造防御与 token 不泄露断言） | `ActiveRunLease.java`、`WorkerApiClient.java`、`WorkerApiException.java`、`StaleExecutionEpochException.java` 及 2 个测试类 → `benchmark-worker` 的 `org.paperagent.worker`；Wave 2b 拷入后仍需在反应堆 `mvn verify` 与 Compose E2E 中复验，不得提前把 `tasks.md` 对应任务标 `[X]` |

| `verification-assets/java-preview/org/paperagent/platform/service/{BenchmarkRunRequestSupport,RequestValidationException,FrozenManifestBuilder}.java` + 2 个测试类 | 隔离工程 `/home/shenan/.cache/pa-008-judge-preview` 连续 2 次 `flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s /home/shenan/.cache/pa-007-maven-mirror-settings.xml -f .../pom.xml verify` 均 **30/30 通过**（新增 `BenchmarkRunRequestSupportTest` 2 + `FrozenManifestBuilderTest` 3；直接读取真实 `frozen-manifest.schema.json` 断言 18 个顶层 required 键与 `additionalProperties:false`、嵌套对象/数组零二次编码、endpointPolicy 递归脱敏无密钥原文、canonical digest 键顺序无关） | 拷入 `platform-app` 的 `org.paperagent.platform.service`；Wave 2b 在 `BenchmarkRunService` 中 catch `RequestValidationException` 转 `ApiException(status, code, message)`，接上 007 `RuntimeProfileSupport`/`ComparisonScopeSupport` 与数据库准入校验后仍需跑反应堆 `mvn verify` 与 Compose E2E 复验，不得提前把 `tasks.md` 对应任务标 `[X]` |

> **收尾核对（2026-12-24）**：验收结束后 `docker ps -a --filter label=paper-agent.sandbox=true` 为 0；`grokcli-2api`（保持原 running/unhealthy 状态）与 `grokcli-2api-postgres`/`grokcli-2api-redis`（healthy）均未受影响；全程未执行 `down -v` 或 `prune`；`.env` 经 `git check-ignore` 确认未入库；日志与报告未打印 Worker Token、S3 Secret 或私钥。
