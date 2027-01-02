# 008 Benchmark 运行闭环（R16）实施与端到端验证报告

- 规格目录：`specs/008-benchmark-run-execution/`（关联 OpenSpec 变更 `paper-agent-benchmark-platform` / `R16`）
- 前置子需求：R07 增量（`005`，Compose/MySQL/Redis/S3/迁移）、R03（`006`，Docker 沙箱隔离）、R23（`007`，模型部署与受控模型通道）均已实施并验收
- 日期：2026-12-24；分支 `feature/shenan`；所有改动均**未执行 `git add` / `git commit`**（L3 Git 变更未获授权）
- 分报告：[后端与 Worker](./backend-verification-report.md) · [前端与插件](./frontend-verification-report.md) · 原始证据快照目录 [verification-assets/evidence/](./verification-assets/evidence/)

## 1. 本批交付清单

- **数据库**：`db/schema/V003__benchmark_run_coordination.sql`（`benchmark_runs` 增 6 个协调列 + 2 个索引，12 张业务表不变、0 物理外键，`frozen_manifest_json` 不变）。
- **后端 `platform-app`**：`BenchmarkRunController`（创建/列表/详情/取消/复跑/复核/证据 7 个管理接口）、`InternalExecutorController`（`claim`/`heartbeat`/`results`/`complete` 内部接口 + Worker Bearer 拦截器，token 未配置时默认 `503 WORKER_API_DISABLED`）、`BenchmarkRunService`（准入、冻结清单 `FrozenManifestBuilder`、幂等与原子预插 `NOT_RUN`、主键有序行锁租约与代次、取消/兜底扫描、复跑依赖预检、行级锁复核与自动收尾、S3 证据回读校验）、`BenchmarkRunMetrics` 五态指标计算；保留并兼容 005/007 既有能力与测试。
- **执行器 `benchmark-worker`（独立 Maven 模块，非 Spring 纯 Java 21）**：`WorkerScheduler`（周期 `claim` 轮询、心跳续租与取消感知、15s + 启动时孤儿沙箱回收）、`WorkerRunExecutor`（逐用例冻结参数解析、签发单次模型通道 token 与用后吊销、调用 006 `SandboxRunner`、采集 `modelChannelFailureCount`、调用 `RuleBasedEvaluator` 判分并直传证据到 S3、回写结果与 `complete` 状态机）、`WorkerS3EvidenceUploader`（AWS SDK 2.40 适配 SeaweedFS 配置、前缀与哈希校验）、`BenchmarkWorkerMain`（启动内嵌 007 `ModelRelayServer` 于 `8317`，不开放任何其它端口，缺 token 退出码 1）、多阶段 `Dockerfile`（内置 `docker:28-cli`）。
- **Compose 评估栈**：`deploy/compose/docker-compose.eval.yml`（不修改 005 原有 Compose 文件）、`deploy/compose/model-stub/server.mjs`（复制已验证资产）。Worker 同时接 `platform-net` 与 `internal: true` 的 `sandbox-net`（别名 `model-relay`），无宿主端口映射；`model-stub` 只接 `platform-net`，宿主仅映射回环 `127.0.0.1:18099`。
- **维护台插件 `packages/dsh-benchmark`**：`/benchmark-runs` 白名单代理与编码穿越防护、「评测运行」真实列表/详情/轮询/新建/取消/复跑/复核/证据原文查看、`LOCAL_ENDPOINT` 与 `UNPINNED` 展示、`passRate` 0–1 小数与空值 `'—'` 展示，移除本批范围外的浏览器内存假运行/假复核/假基线行为（R17/R18 显示明确范围说明）。
- **可复跑验收脚本**：`deploy/scripts/seed-eval-fixtures.py`（签名发布/模型/用例/评测集种子）、`deploy/scripts/verify-benchmark-runs-e2e.py`（API + 实栈 UC-01～UC-07、SC-004 与 SC-005）、`deploy/scripts/verify-benchmark-runs-browser.mjs`（真实 Chromium CDP 维护台闭环 + 截图 + 控制台 0 报错核验）。

## 2. 自动化与实库迁移验证汇总

- 全反应堆 `mvn clean verify`：**BUILD SUCCESS**，`model-channel` 37、`platform-app` 52（1 个条件跳过）、`sandbox-runner` 14（8 个真实 Docker IT）、`benchmark-worker` 28 全过。
- `platform-app` 开启 `-DpaperAgent.export.dir` 后：**52/52 通过（0 跳过）**，含 `H2SampleExportTest` 与两个真实 MySQL 8.4 集成测试类。
- 插件前端：`npm run build`、`npm run check`、`node --test tests/plugin.test.mjs` **exit 0（16/16 通过）**。
- 005 迁移脚本未改动直接复跑：**场景 A（V001/V002 → V003）** 12 表 / 0 FK、123 个旧字段 0 差异、仅新增 `'003'`；**场景 B（H2 → 带 V003 的 MySQL）** 导入 116 字段 0 差异并成功发布新评测集版本。主栈 MySQL 命名卷在线迁移 `002 → 003` 同样成功。

## 3. Compose 全栈 API/沙箱 E2E 实测（脚本退出码 0，耗时 172.6s）

脚本：`python3 deploy/scripts/verify-benchmark-runs-e2e.py`（完整 PASS 输出见 [verification-assets/evidence/compose-e2e-summary.txt](./verification-assets/evidence/compose-e2e-summary.txt)）。
上游说明：模型上游使用本批受控 `model-stub`（`LOCAL_ENDPOINT` 快照登记，`modelId=frozen-model`，`parameters.temperature=0`），真实 DSH `0.2.2-rc.5` 在 006 沙箱内运行、经 Worker 内嵌 relay 调模型桩——**桩耗时不代表真实模型吞吐**；判分为纯规则 `rules-v1`（0 次 LLM Judge）。

| 场景 | 实测结果（全部 PASS） | 关键实测数据 / 运行 ID |
| --- | --- | --- |
| 网络与拓扑 | `paper-agent-sandbox-net` `internal: true`；`mysql`/`redis`/`s3`/`platform-app`/`model-stub` 均不在沙箱网；常驻非沙箱服务中只有 `benchmark-worker`（带 `model-relay` 别名）挂在沙箱网 | 拓扑断言通过 |
| 发布签名种子 | ES384（P-384，`SHA384withECDSAinP1363Format`）签名 manifest 通过平台 `release-key-2026` 公钥验签入库并 `runnable=true` | `releaseId=paper-agent@0.4.3-e2e-9cc495`；私钥仅存于仓库外 `~/.cache`（0600） |
| UC-01 | 202 创建（3 行 `NOT_RUN`、`passRate=null`）、同键同参 200 同 ID、同键不同模型 409 `IDEMPOTENCY_CONFLICT`；9 类非法请求 422（`candidateVersion`、`rsiExperimentId`、错 `corpusRevisionId`、非法 `runtimeProfile`、`TRAIN` 评测集、未发布草稿、停用模型、不存在 release、缺失语料快照），全部零脏行 | `all_run_ids()` 前后集合完全相等 |
| UC-02 | 4 题真实沙箱执行到达 `REVIEW_REQUIRED`；桩收到 4 次模型调用且 `model` 恒为 `frozen-model`、`temperature` 恒为 `0`（沙箱伪造参数被 relay 覆盖/拦截）；S3 证据回读字节与 SHA-256 一致；0 残留沙箱；复核唯一 `PENDING_REVIEW` 行后转 `COMPLETED`，重复复核 409；`restart platform-app` 后状态与结果仍在 | 运行 `RUN-cec887dd26d9`：`PASSED=2, FAILED=1, PENDING_REVIEW=1`，`passRate≈0.6667`，S3 key `evidence/runs/RUN-cec887dd26d9/...` |
| UC-03 | 多题慢速运行中途取消：已完成结果保留、未跑保持 `NOT_RUN`、覆盖率/通过率口径准确；终态重复取消 200 不变；`rerun` 新 `runId` 且 `rerunOfRunId` 指向原 ID；移走测试专用语料目录后复跑返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并带 `missingDependencies` 且无新行；跨运行访问 `evidenceId` 返回 404 | 取消后 `counts={'PASSED':1,'NOT_RUN':5,...}`（总 6 题） |
| UC-04 | 全部题目上游 500 → 全部判 `INFRA_ERROR`、状态 `COMPLETED`、`decidableCount=0`、`passRate=null`；混合 1 通过 + 2 上游 500 → `PASSED=1, INFRA_ERROR=2, decidableCount=1, passRate=1.0`；平台 `/actuator/health` 保持 `UP` | 运行 `RUN-f8e59603bbec`（全异常 `passRate=null`）、`RUN-1451d73abb39`（混合 `passRate=1.0`） |
| UC-05 | 自然 10s 短租约过期重领 `epoch+1`；未过期时他人领不到；旧 `epoch` 迟到 `results`/`complete` 返回 409 且运行 `epoch` 与用例结果零修改；错误 `workerId` 操作他人租约被拒（403/409） | 通过 `curl`/脚本直接调 `/internal/v1/executor/**` 在真实 MySQL 上验证 |
| UC-06 | H2 单测 `BenchmarkRunApiTest` 双线程并发复核同一行恰好一个 `200` 一个 `409`；非 `PENDING_REVIEW` 复核 `409 INVALID_REVIEW_STATE`；`autoVerdict`/`reviewNote` 审计字段完整；最后一条复核完自动 `COMPLETED`；复核前后 `frozen_manifest_json` 字符串完全一致 | 真实 MySQL 中也核实 `auto_verdict='PENDING_REVIEW'`、`reviewed_by`、`reviewed_at` 落库 |
| UC-07 | 未认证 401、USER 角色 403、Worker Bearer 调 admin 401/403、admin 头调 internal 401；Worker token 未配置时 internal 503 `WORKER_API_DISABLED`；插件代理 `/benchmark-runs` 正常而越界/编码穿越 404（前端测试验证 0 次上游触达） | 后端单测 + Compose curl + 前端单测三方一致 |
| SC-004（Worker SIGKILL 故障注入） | 运行执行中（已有 1 题 `PASSED` 落库）对 Worker 容器执行 `docker kill --signal KILL`：退出码 **137**（确认硬杀无 shutdown hook），此时确有 **1 个孤儿沙箱**残留；Worker 宕机期间连续高频请求平台健康/用例/运行接口 **全部 200**、平台 **`RestartCount` 不变**、`grokcli-2api` / `grokcli-2api-postgres` / `grokcli-2api-redis` 状态与重启次数完全不变；重启 Worker 后孤儿沙箱被回收、过期租约被重领且 `epoch+1`、`attempt+1`、已通过的题未被重跑（`pendingCaseIds` 只含 `NOT_RUN`），最终 5 题全部 `PASSED`，**残留沙箱容器 0** | 测试运行 `RUN-4c4d4902a5a4`（缩短其测试租约 2s 过期以免空等 60s；自然 10s 过期已在 UC-05 单独实测） |
| SC-005（代表性并发查询性能） | 10 个运行同时排队/执行（`delayMs=1500`）期间，20 个并发管理员查询线程混合请求 `GET /benchmark-runs?limit=50` 与 `GET /benchmark-runs/{id}?includeResults=false` 共 300 次：**P50 = 29.6ms，P95 = 51.9ms（≤ 1s），max = 74.1ms，5xx = 0，非 2xx = 0** | 实际沙箱并发受默认配置 `WORKER_MAX_CONCURRENT_SANDBOXES=2` 约束（实测峰值沙箱数 = **2**）；未冒充全量 100 账号/20 沙箱并发，按 SC-005 注明的代表性负载口径记录 |

## 4. 真实维护台浏览器 E2E（SC-001 / UC-02 闭环）

- 环境：WSL `Ubuntu-24.04`；DSH Web `0.2.2-rc.5`（`--profile web --patch profiles/web/cordis.patch.yml --host 127.0.0.1 --port 18091`），独立 `DSH_HOME=/home/shenan/.local/share/pa-dsh-home-008-e2e`（预链接仓库 `packages/dsh-benchmark`，**绝不使用/修改用户真实 `~/.dsh`**）；`profiles/web/cordis.patch.yml` 配置 `platformBaseUrl=http://127.0.0.1:18080`、`devAdminUser=admin`、`devAdminRole=ADMIN`；宿主 Chromium headless 经 CDP 驱动真实点击。
- 脚本：`deploy/scripts/verify-benchmark-runs-browser.mjs`（退出码 **0**，`BROWSER_E2E_ALL_PASSED`；完整日志 [verification-assets/evidence/browser-e2e.log](./verification-assets/evidence/browser-e2e.log)）。

| 浏览器步骤 | 实测结果 |
| --- | --- |
| 打开 DSH Web 登录后进入 `Benchmark · 维护台` →「评测运行」 | 列表来自真实 `GET /benchmark-runs`（上一轮真实运行 `RUN-923f9ef7e047` 可见），无 `RUN-2413`/`md-demo` 假数据 |
| 点「发起评测运行」 | 模型下拉全部为启用 `LOCAL_ENDPOINT`（与平台接口核对一致），评测集为已发布 `REGRESSION`；选中 `modelDeploymentId=md-e2e-d7e46ad5`、`suite=SV-2026-12-24-8f392a-v1`、真实 `releaseId` 后提交 |
| 提交与沙箱进度 | 平台真实创建运行并打开详情（`runId=RUN-522c7581492a`）；真实沙箱执行后页面自动轮询到 `待复核(REVIEW_REQUIRED)`，接口核对 `PASSED=2, FAILED=1, PENDING_REVIEW=1, INFRA_ERROR=0, NOT_RUN=0`，`passRate=0.6667`，`[data-review-pass]` 复核按钮数量精确为 1（仅 `PENDING_REVIEW` 行有） |
| 展开「证据/理由」并点「查看原文」 | 经 Host 代理调平台证据接口回读 S3 对象并在弹窗展示原文内容 |
| 填写复核理由并点「复核通过」 | 输入框值正确进入 React 状态（`维护台浏览器端复核：已核对原文与证据`），Toast 提示 `复核已保存，本次运行已全部完成`；接口核对运行 `status=COMPLETED`、该行 `verdict=PASSED` 且 `autoVerdict=PENDING_REVIEW` |
| `F5`（`Page.reload`）刷新 | 重新从平台接口拉取数据，`RUN-522c7581492a` 行状态仍为 `已完成(COMPLETED)`，证明结果不依赖浏览器内存 |
| 取消与复跑按钮 | 对运行点击列表「取消」→ 平台运行变为 `CANCELLED`（`NOT_RUN` 未执行项保留）；点击「复跑」→ 新建运行并弹出详情显示 `复跑自 <原runId>`，与平台 `rerunOfRunId` 一致（测试后已取消该测试复跑行） |
| 控制台与运行时异常 | 全流程 `Runtime.exceptionThrown = 0`、插件 `console.error = 0`（总 0 报错） |

### 真实截图存档

以下截图由 Chromium `Page.captureScreenshot` 实拍生成，位于 `specs/008-benchmark-run-execution/verification-assets/screenshots/`：

- 初始维护台界面：`00-workbench-initial.png`
- 评测运行真实列表：[01-runs-list-real-data.png](./verification-assets/screenshots/01-runs-list-real-data.png)
- 发起评测运行弹窗：[02-new-run-modal.png](./verification-assets/screenshots/02-new-run-modal.png)
- 沙箱跑完待复核详情：[03-run-review-required.png](./verification-assets/screenshots/03-run-review-required.png)
- 证据原文预览：[04-evidence-preview.png](./verification-assets/screenshots/04-evidence-preview.png)
- 复核后运行已完成：[05-run-completed-after-review.png](./verification-assets/screenshots/05-run-completed-after-review.png)
- F5 刷新后状态恢复：[06-after-f5-refresh.png](./verification-assets/screenshots/06-after-f5-refresh.png)
- 浏览器复跑详情：[07-rerun-from-browser.png](./verification-assets/screenshots/07-rerun-from-browser.png)

## 5. SC-001～SC-005 结论对照

- **SC-001（真实入口闭环）**：**PASS**。DSH Web `0.2.2-rc.5` 维护台真实点通「发起 → 沙箱 → 判分/S3 证据 → 进度/详情 → 取消/复跑 → 复核至 `COMPLETED` → F5 恢复」，控制台 0 报错。
- **SC-002（判分口径）**：**PASS**。五态之和恒等于 `totalCount`，`decidableCount == PASSED + FAILED`；`decidableCount=0`（全 `INFRA_ERROR` 或全未跑取消）时 `passRate=null`、前端表格渲染 `—`（单测断言 `—` 与非 `0%`，后端 E2E 验证 `passRate=null`）；清单 `scoringPolicy="RULES_ONLY_DEC04"`、`llmJudgeEnabled=false`，规则判分器零 LLM 调用。
- **SC-003（自动化与实库）**：**PASS**。全反应堆 `mvn verify`（含 InnoDB 并发领取/过期代次/唯一索引与 V003 迁移测试）与前端 `npm run check` + `node --test` 全通过，未删或放宽既有 005/006/007/R15 断言。
- **SC-004（隔离与故障恢复）**：**PASS**。`kill -9` Worker 后平台健康与用例/运行查询持续可用且平台容器 `RestartCount` 不变；重启后按代次与租约规则恢复、孤儿沙箱被清理、0 残留沙箱；`grokcli-2api` 系列容器状态未受任何影响。
- **SC-005（查询性能）**：**PASS（代表性负载）**。10 运行并发在队/执行下 20 并发管理员查询 300 次，P95 = 51.9ms（≤1s）、5xx = 0；实际沙箱并发峰值 2（受默认 `WORKER_MAX_CONCURRENT_SANDBOXES=2` 约束），全量 100 账号与 20 沙箱并发的 7.4 容量压测按规格约定留后续统一执行。

## 6. 实施与联调中发现并修复的真实问题（记录备查）

以下为实施和真实 MySQL/沙箱/浏览器联调中暴露并已在源码修复、通过回归验证的问题（非测试阈值遮掩）：

1. **InnoDB `FOR UPDATE` + `OR` 条件间隙锁死锁**：初版 `lockClaimCandidates` 用非主键 `OR` 范围条件 `FOR UPDATE`，两个并发 `claim` 在 InnoDB 上实测报 `Deadlock found when trying to get lock`。改为无锁扫描候选 ID → 按主键 ID 升序单次 `WHERE id IN (...) FOR UPDATE` → 锁内二次校验租约与状态，并在事务外层加最多 3 次 `ConcurrencyFailureException` 重试（`BenchmarkRunService.claim` / `BenchmarkRunRepository.lockByIdsOrdered`）。
2. **InnoDB `REPEATABLE READ` 幂等竞态快照不可见**：并发同键 `INSERT` 冲突后，原实现直接在同事务内普通 SELECT 查赢家行，因快照早于对方提交而查不到、误抛 409。改为 `TransactionTemplate` 包裹创建事务，`DuplicateKeyException` 在**事务回滚退出后**查最新已提交行并核对 `request_digest`：同参重放 `200`，不同参 `409 IDEMPOTENCY_CONFLICT`。真实 MySQL 并发测试实测 `[202, 200]` 且恰好 1 行落库。
3. **Worker 周期轮询漏写 `scheduleWithFixedDelay`**：`WorkerScheduler.start()` 误写成一次性 `scheduled.schedule(pollSafely, 0, ...)`，导致 Worker 启动后只 `claim` 一次便不再领新运行。改为 `scheduleWithFixedDelay` 并加 `Throwable` 兜底防定时任务静默终止；新增单测 `schedulerPollsRepeatedlyAfterStart` 断言启动后多次轮询。
4. **沙箱 `caseId` 不接受 `@v1` 后缀**：平台 `benchmarkCaseId` 形如 `CE2E-xxx@v1`，006 `SandboxExecutionRequest.InputSpec.caseId` 要求 `[A-Za-z0-9._-]{1,128}`，原样传入被沙箱启动前校验拒绝为 `START_FAILED`。`WorkerRunExecutor.sandboxCaseId` 对沙箱命名专用 ID 做字符清洗与 128 长度截断，同时**回传平台结果的 `benchmarkCaseId` 保持原始 DB ID 不变**（单测与 E2E 双验证）。
5. **平台 `complete` 接口 `outcomeCounts` 字段结构错误**：原实现把 `BenchmarkRunMetrics.compute` 的六键指标 Map（内嵌 `outcomeCounts` 和可空 `passRate`）直接塞进 `CompleteResponse.outcomeCounts`，Worker 解析遇到嵌套对象时报错。平台改为返回纯五态计数映射 `outcomeCountsOnly`，Worker 端 `complete` 解析增加标量类型保护；H2 测试断言响应 `outcomeCounts` 含 `NOT_RUN` 而不含 `totalCount`。
6. **shade 与 Spring Boot 父 POM 配置冲突**：`benchmark-worker` 继承 Spring Boot shade 默认 `transformers` 列表，`<resource>` 被按位置合并进 `ManifestResourceTransformer` 导致打包报错。用 `<transformers combine.self="override">` 覆盖并保留 `ServicesResourceTransformer` 确保 AWS SDK SPI 合并；本地 `java -jar` 冒烟通过。
7. **前端重复 `handleManualReview` 函数遮蔽（假复核）与趋势图 `passRate` 崩溃**：已在 `frontend-verification-report.md` §3 详述修复（删旧内存覆盖函数、趋势图改用后端 `run.passRate` 乘 100 且过滤空值），并将「设为基线」按钮保持禁用显示 R17/R18 说明，`formatPlatformError` 支持字符串形式 `missingDependencies`。

## 7. 代码组织与 `tasks.md` 类名合并说明

`tasks.md` 规划时部分任务按预想类名拆分，实际编码在不改变接口与行为前提下合并到了高内聚类/测试类中（53 项任务的验收行为均已完成并实测，`tasks.md` 已全部勾选 `[X]` 并在末尾附录逐项列出实现位置映射）。主要合并点：

- `RunLeaseService` 及 `domain/ClaimRequest`、`HeartbeatRequest`、`ResultsSubmission`、`CompleteRequest` 等 → `BenchmarkRunService` 的 `claim/heartbeat/submitResults/complete` 方法与 `RunSummary` 内的 record 定义（`InternalExecutorController` 同样使用 `RunSummary` 内 DTO）。
- `Mysql84IntegrationTestSupport` 与 `RunLeaseMysql84Test` → 自包含的 `BenchmarkRunMySqlIntegrationTest`（及 005 既有 `MySql84IntegrationTest`），均在真实临时 `mysql:8.4` 容器上运行。
- `BenchmarkRunCreateApiTest` / `BenchmarkRunQueryApiTest` / `BenchmarkRunCancelRerunApiTest` / `BenchmarkRunReviewEvidenceApiTest` → 合并到 `BenchmarkRunApiTest`（6 个测试方法覆盖 UC-01/03/05/06、分页与参数 422、UC-07 鉴权、证据归属与内联回读）+ `BenchmarkRunWorkerDisabledApiTest`。
- `S3EvidenceArchiver` → `WorkerS3EvidenceUploader`；`RelayBootstrap` / `RunCoordinator` / `OrphanJanitor` → 合并进 `BenchmarkWorkerMain` / `WorkerScheduler` / `WorkerRunExecutor`。
- `T049` 要求的 `deploy/scripts/verify-migrations.py` 为 005 既有脚本，按约定未改动其代码，直接复跑验证 V001/V002→V003；两个新索引名由 `SchemaContractTest`（H2）与 `BenchmarkRunMySqlIntegrationTest`（MySQL 8.4）断言覆盖。

## 8. 本批明确未交付 / 不在范围的边界（未提前标完成）

- **R08 完整账号登录 / CSRF / 角色页面**：本批联调沿用 005 的开发身份头适配器（`PAPER_AGENT_DEV_HEADER_AUTH=true`）与 Worker Bearer；完整登录、CSRF、角色切换仍归 R08。
- **本机问答 UI 接入与阶段 6 模型网关**：`1.7` 中的本机问答调用 UI 属 R12；`/api/v1/model-gateway/**` 网关接口未注册（实测 404）。
- **RSI 用途评测集 / `TRAIN` 运行与候选评测（R04–R06）**：`POST /benchmark-runs` 本批只接受 `purpose='REGRESSION'`（`TRAIN` 提交已验证返回 422）；RSI 用途留待 R04–R06 实验链以 `run_purpose` 接入同一执行底座。
- **完整报告、基线管理与回归/模型对照图表（R17 / R18 / R24）**：本批只交付最小复核闭环与证据查看；基线设置按钮禁用、结果页有明确 R17/R18 提示，未写入伪造基线。
- **Windows DSH Desktop 安装版载体冒烟（父任务 1.0 / 1.6）**：本批只在 WSL Linux 原生 Docker 与 DSH Web `0.2.2-rc.5` 下验收。
- **全量容量压测**：SC-005 已做代表性并发测量，100 账号 / 20 沙箱满载仍按父变更 7.4 留待统一容量验收；OpenSpec 现行总文档（`openspec/specs`、`openspec/design`、`openspec/development`）**未做提前归并**，待整批交付范围完成后按 `$consolidate-openspec-change` 执行。
