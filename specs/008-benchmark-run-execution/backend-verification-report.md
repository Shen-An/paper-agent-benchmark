# 008 后端与执行器（Worker）验证报告（R16）

日期：2026-12-24　执行者：lead（直接编写与验证）　分支：`feature/shenan`（未 `git add` / `commit`）

## 1. 构建与自动化测试结果

| 范围 | 命令 | 实测结果 |
| --- | --- | --- |
| 全反应堆 `clean verify` | `mvn -B -s deploy/compose/maven-settings.xml -f services/benchmark-platform/pom.xml clean verify` | **BUILD SUCCESS（2m24s）**：`model-channel` 37/37、`platform-app` 52 run / 0 失败（`H2SampleExportTest` 默认按设计条件跳过 1）、`sandbox-runner` 14/14（含 8 个真实 Docker IT）、`benchmark-worker` 28/28。合计 131 项执行测试 0 失败、0 错误 |
| `platform-app` 全启用（含 H2 导出测试） | `mvn -f .../platform-app/pom.xml test -DpaperAgent.export.dir=/home/shenan/.cache/pa-h2-export-check` | **52/52 全部通过（0 跳过）**，含 `MySql84IntegrationTest`、`BenchmarkRunMySqlIntegrationTest`、`H2SampleExportTest`、`SchemaContractTest`、`BenchmarkRunApiTest`（6 项）等 |
| Worker 零 JDBC 依赖 | `mvn -f .../benchmark-worker/pom.xml dependency:tree` + 单测 `workerClasspathHasNoJdbcDriverMysqlOrHikariDependencies` | 依赖树与测试类路径均确认 **0 个** JDBC 驱动 / MySQL Connector / HikariCP（Worker 仅经 HTTP 调平台，不直连数据库） |
| 005 迁移场景 A（带 V003） | `python3 deploy/scripts/verify-migrations.py --scenario a` | **PASS**：独立 MySQL `8.4.13` 从 `001/002` 升 `003`，Flyway `001/002` checksum 不变、仅新增 `'003'`（success=1）；12 业务表 / 0 外键；比对 **123 个旧字段 0 差异**；行数与历史 HTTP 接口读取全部一致（200） |
| 005 迁移场景 B（H2 样本 → 带 V003 的 MySQL） | `python3 deploy/scripts/verify-migrations.py --scenario b` | **PASS**：`H2SampleExportTest` 导出 R15 样本 → 导入真实 MySQL 8.4.13（含 V003）→ 比对 9 行 / 116 字段 `fieldDiffs=0` → 审核发布新评测集版本 `SV-2026-12-24-v2`（`versionNo=2`，201） |
| 主栈在线迁移（保留数据卷） | Compose `up -d`（无 `down -v`） | 主栈 MySQL 原卷在线执行 `002 → 003` 迁移成功（0.293s），`flyway_schema_history` 为 `001 / 002 / 003`（success 均为 1） |

证据快照：[verification-assets/evidence/](./verification-assets/evidence/)（`reactor-clean-verify-summary.txt`、`platform-app-all-enabled-tests.txt`、`migration-scenario-a-v003.json`、`migration-scenario-b-v003.json`）。

> 运行隔离注意：宿主上常驻 `benchmark-worker` 每 15s 执行 `SandboxRunner.cleanupOrphans`，会按 `paper-agent.sandbox` 标签回收不在自己 active 集合里的沙箱（包括 `SandboxRunnerDockerIT` 的沙箱）。因此在跑含 006 IT 的 `mvn verify` 前先 `docker stop paper-agent-bench-benchmark-worker-1`，构建后再用 Compose 恢复。

## 2. 008 后端与 Worker 关键验证点（自动化层）

- **Schema 与约束**：`V003` 只增 6 列（`epoch` 默认 1、`attempt` 默认 0、`lease_owner`、`lease_expires_at`、`idempotency_key`、`request_digest`）与 2 索引（唯一 `uk_benchmark_runs_creator_idem(created_by, idempotency_key)`、普通 `idx_benchmark_runs_lease(status, lease_expires_at)`）；`SchemaContractTest`（H2）与 `BenchmarkRunMySqlIntegrationTest`（真实 InnoDB）双双断言 12 业务表、0 外键、6 列、2 索引。`frozen_manifest_json` 创建后不可变（复核前后字符串完全相等断言通过）。
- **准入与幂等（UC-01）**：`QUEUED` + 预插 `totalCount` 行 `NOT_RUN`、`passRate=null`；同 `idempotencyKey` 同参数返回 `200` 同 `runId`，改参数返回 `409 IDEMPOTENCY_CONFLICT`；`TRAIN` 评测集、草稿/未发布版本、不兼容/不存在 release、`candidateVersion`/`rsiExperimentId`、错 `corpusRevisionId`（`CORPUS_SOURCE_MISMATCH`）、停用模型、`BYOK` 模型、非法 `runtimeProfile`、缺失语料快照全部 `422` 且 `benchmark_runs` 行数不变；无 `benchmark-worker` 时平台正常启动与查询。
- **并发与真库行为**：
  - `BenchmarkRunMySqlIntegrationTest` 在真实 MySQL 8.4 InnoDB 上实测：两线程同键并发创建恰好一条落库（`202`+`200`），两 Worker 并发 `claim` 恰好一个领到（`attempt=1`）。
  - 幂等并发竞态与 `claim` 加锁经过真实死锁/快照测试修正：采用**先非锁定扫描候选 ID → 按主键 ID 升序 `WHERE id IN (...) FOR UPDATE` 纯主键行锁 → 锁内二次校验状态**加最多 3 次并发冲突重试，消除 `OR` 条件 `FOR UPDATE` 的 InnoDB 间隙锁死锁；幂等 `DuplicateKeyException` 放到**事务完整回滚后**的外层重查赢家行比对 `request_digest`，消除 InnoDB `REPEATABLE READ` 旧快照读不到新提交行的问题。
- **租约 / 代次 / 最大尝试（UC-05）**：首次领取 `epoch=1, attempt=1`；租约内其他 Worker 领不到；过期重领 `epoch=2, attempt=2`；旧代次 `results`/`complete` 一律 `409 STALE_EXECUTION_EPOCH` 且结果与 `epoch` 不变；连续 3 次 `claim` 过期后第 4 次 `claim` 触发超限收尾（`attempt >= maxAttempts=3`）：剩余 `NOT_RUN` 转 `INFRA_ERROR`（reason 含 `WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），运行收尾为 `COMPLETED`/`REVIEW_REQUIRED` 且 `passRate=null`。
- **取消、部分结果与复跑（UC-03）**：`QUEUED` 直接 `CANCELLED`，`RUNNING` 转 `CANCELLING`（心跳告知 Worker 停止派新题）并由 `complete(CANCELLED)` 或 30s 兜底收尾为 `CANCELLED`；`NOT_RUN` 保持不动，已跑结果保留；`coverageRate = decidableCount / totalCount`、`passRate` 只按 `PASSED/(PASSED+FAILED)`；终态重复 `cancel` 幂等 `200`；`rerun` 生成新 `runId`、`rerunOfRunId` 指向原运行、状态 `QUEUED`；依赖缺失（语料快照缺失/模型停用或不可用时）返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 且带 `missingDependencies`、零新增行。
- **规则判分与证据（DEC-04）**：`RuleBasedEvaluator` 纯 Java 零 LLM Judge 调用（清单 `scoringPolicy="RULES_ONLY_DEC04"`、`llmJudgeEnabled=false`）。已跑沙箱超时/OOM/非零退出/启动失败与上游 500 统一判 `INFRA_ERROR`（不进 `passRate` 分母，区别于答案不符合规则的 `FAILED`）；Worker 证据对象直传 S3 `evidence/runs/{runId}/...` 前缀并核对 SHA-256；平台 `GET .../evidence/{evidenceId}` 做三 ID 归属与 `objectKey` 前缀双重校验（`BenchmarkRunApiTest` 验证跨运行读取返回 404、越前缀 `objectKey` 返回 404，Compose E2E 验证 S3 字节回读 SHA-256 完全一致）。
- **人工复核（UC-06）**：仅允许 `RUNNING`/`REVIEW_REQUIRED` 且当前 `verdict='PENDING_REVIEW'` 的行复核，理由非空；`PASSED` 行或重复复核返回 `409 INVALID_REVIEW_STATE`；两线程并发复核同一行在 InnoDB/H2 上恰好一个 `200` 一个 `409`；复核后 `autoVerdict` 保持 `PENDING_REVIEW` 原值，`reviewNote`/`reviewedBy`/`reviewedAt` 落库，最后一条复核完同事务推进 `COMPLETED` 并写 `finished_at`。
- **权限与隔离（UC-07）**：未配 `paper-agent.worker.token` 时 `/internal/v1/executor/**` 返回 `503 WORKER_API_DISABLED`（`BenchmarkRunWorkerDisabledApiTest` 验证，默认 `application.yml` 中 `worker.token` 为空即默认关闭）；`401`/`403` 鉴权边界、`workerId` 非持有者 `403`、Worker Bearer 禁入 admin、admin 头禁入 internal 全部通过。

## 3. Worker 实现说明

- 独立纯 Java main 进程（`BenchmarkWorkerMain`，Spring-free），shade 可执行 JAR 含 `ServicesResourceTransformer` 保留 AWS SDK SPI；本地 `java -jar` 冒烟验证：无 `PAPER_AGENT_WORKER_TOKEN` 立即退出码 `1` 并打印提示，有 token 正常启动 `ModelRelayServer`（监听 `8317`）并进入周期轮询。
- 内嵌 `ModelRelayServer` 监听 `0.0.0.0:8317`（沙箱经别名 `http://model-relay:8317/v1` 访问），Worker 无 Web 容器、**不监听任何 8317 以外的端口**，token 撤销只通过 Java 内存 `ChannelTokenRegistry` 调用。
- 单运行内逐题顺序派发、多运行并发受 `WORKER_MAX_CONCURRENT_SANDBOXES` 限制；每个用例签发一次性 `channelToken` 并在 `finally` 中先读取 `usageByExecutionId(executionId).errorCount()` 再 `registry.revoke(token)`；平台返回 `CANCELLING` 或收到 `StaleExecutionEpochException` 时停止派发后续题目，`leaseLost` 时跳过 `complete` 防止旧代次覆盖。
- 配置 `CORPUS_STORE_DIR=/corpora`（容器内只读挂载用于规则引用核对）与 `CORPUS_STORE_HOST_DIR`（宿主路径供 SandboxRunner 为兄弟沙箱拼 `-v` 源），`artifactCollectDir=/var/lib/pa-worker/artifacts`（非 `/tmp` 命名卷，避免 snap dockerd `docker cp` 私有挂载命名空间坑）。
