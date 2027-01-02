# Research · Benchmark 云端离线评测运行闭环（R16）

**Feature**: `specs/008-benchmark-run-execution/spec.md`
**Date**: 2026-12-24
**Status**: Phase 0 完成，所有技术选型已锁定（无未决澄清项）

## 1. 已核实的真实源码事实（最高依据，规划与实施均以此为准）

| 核实项 | 真实代码位置与结论 |
| --- | --- |
| Java / Maven / Jackson 3 | `services/benchmark-platform/pom.xml`：parent `spring-boot-starter-parent:4.0.0`、`<java.version>21</java.version>`、当前 `<modules>` 仅 `platform-app`；`platform-app/pom.xml` 用 `spring-boot-starter-webmvc`、`spring-boot-starter-jdbc`、`spring-boot-starter-flyway`、`flyway-mysql`、`mysql-connector-j`、test scope `h2`；Jackson 包名为 `tools.jackson.databind.*`（`CanonicalJson` 已用）。 |
| `case_type` 合法枚举 | `BenchmarkCaseService.validateContent`：`List.of("QA", "CITATION_CHECK", "TASK")`，`BenchmarkCase.kind`（DB `benchmark_cases.case_type`）。`expectation` 为 `tools.jackson.databind.JsonNode`，形状仅允许 object/array/null；`sourceIds`（DB `source_refs`）允许 object/array/null；`input` 对应 `prompt TEXT`。 |
| 已发布评测集判定 | `db/schema/V001__initial_schema.sql` 的 `benchmark_suites` **无 `status` 列**；`BenchmarkSuiteRepository.map` 计算 `status = version_no == 0 ? "DRAFT" : "PUBLISHED"`，`published_at` 由 `BenchmarkSuiteService.publishVersion` 写 `Instant.now()`。因此已发布版本的唯一判定是 `version_no > 0 AND published_at IS NOT NULL AND deleted_at IS NULL`，前端下拉过滤 `versionNo > 0 && status !== 'DRAFT' && purpose === 'REGRESSION'`，**不得臆造 `status='PUBLISHED'` 列过滤**。 |
| Agent 发布字段 | `AgentRepository.findRelease` 返回 `AgentRelease` record，含 `releaseId, agentKey, version, manifestJson, manifestSha256, bundleDigest, evalImageDigest, contractVersion, capabilitiesJson, signature, signingKeyId, publishedBy, publishedAt, notes`。`AgentService.registerRelease` 要求 manifest 含 `releaseId, agentKey, version, bundleDigest, evalImageDigest, contractVersion, signingKeyId, capabilities`，ES384 `SHA384withECDSAinP1363Format` 验签。 |
| 错误响应与拦截器 | `ApiError(int status, String code, String title, String detail, String requestId)`；`GlobalExceptionHandler` 当前只处理 `ApiException` 与兜底 `Exception`；`WebConfig` 仅挂 `AdminAuthorizationInterceptor` 到 `/api/v1/admin/**`；`AdminAuthorizer` 需 `X-Paper-Agent-User` + `X-Paper-Agent-Role: ADMIN` 且 `dev-header-auth-enabled=true`；`ActorResolver.userId` 从 `X-Paper-Agent-User` 取，缺省 `admin`。 |
| 表结构 | `V001` 12 张业务表、0 `FOREIGN KEY`；`benchmark_runs.frozen_manifest_json JSON NOT NULL`、`status VARCHAR(24)`、`reason TEXT`（在 `benchmark_results`）、`review_note VARCHAR(1000)`、`score DECIMAL(6,4)`、`duration_ms INT UNSIGNED`、`id VARCHAR(64)`。 |
| 前端代理与构建 | `packages/dsh-benchmark/index.js`：`PLATFORM_PROXY_PREFIX='/paper-agent-platform'`、`PLATFORM_PROXY_PATHS=['/benchmark-cases','/benchmark-suites','/agents','/model-deployments']`，转发到 `${baseUrl}/api/v1/admin${suffix}`，带 `connection.requestRejection` 检查；`scripts/build-client.mjs` 按固定 `MODULE_ORDER` 拼接 `src/client/*.js` 成 `dist/client.js`。 |
| 前端关键函数 | `benchmark-console.js`：`platformRequest(path, options={})`（504 行）、`refreshPlatformData()`（529 行）、`NewRunModal`（133 行）、`handleCreateRun`（668 行，伪造 `RUN-2413`）、`handleCancelRun`（714 行）、`handleRerun`（723 行）、`handleManualReview`（749 行，内存复核）、`renderModal()`（2178 行，含 `modal.type === 'run'` 详情视图）；`benchmark-data.js`：`computeRunMetrics(run)`（431 行，返回百分数 `passRateText`）、`INITIAL_MODEL_DEPLOYMENTS`（160 行）、`formatRunStatus`（475 行）、`adaptPlatformCase`/`adaptPlatformSuite`。 |
| 前端测试机制 | `tests/plugin.test.mjs`：`node:test` + `assert/strict` + 自研 `createMockReact()` 钩子模拟器 + `vm.runInNewContext` 加载 `dist/client.js` + `createPlatformFetchMock()` 假 `fetch`；`package.json` 脚本 `build`、`check`（8 个 `node --check`）、`test`。已有代理测试（1144 行）与依赖 `seedDemoData:true`、`RUN-2413`、`md-demo-*` 的控制台测试（840–1143 行）。 |
| 007 已交付 Java API | `services/benchmark-platform/model-channel`：已有 `RuntimeProfileSupport.normalize/runtimeProfileDigest/resolveWallTimeoutSeconds`、`ComparisonScopeSupport.comparisonScopeKey`、`ModelEndpointValidator.requireUsableForCloudRun/validateBaseUrl/validateModelMode`、`ModelSnapshot`、`ChannelGrantSpec`、`ChannelTokenRegistry.issue/findValid/revoke/revokeByExecutionId/revokeByRunId`、`ChannelGrant.usageSnapshot()`、`ChannelUsage.errorCount`、`ModelRelayServer(bindHost, port, advertisedHost, registry, modelPort)` + `start()/port()/baseUrl()/stop(int)`。 |
| DEC-04 / Gate 口径 | `docs/bench/bench-design.md` §2.5：`GATE_FAILED`（产物违背硬规则）与 `ERROR`（判分器/系统故障）必须分开，judge 只影响质量分不进 gate 通过率；本批正式判分 0 次 LLM Judge 调用，映射为 `FAILED` 与 `INFRA_ERROR`。 |
| 环境事实 | `DSH_SANDBOX_FACTS.md`：SeaweedFS `chrislusf/seaweedfs` S3 在 `http://s3:8333`，`forcePathStyle(true)` + `UrlConnectionHttpClient` 2.40.0，`headObject().metadata().get("sha256")` 与 `contentLength()` 实测可用；`docker:28-cli` 已就绪；DSH headless 恒发 `stream:true`（SSE），relay 对上游发 `stream:false` 再包装 SSE；WSL 浏览器 `/snap/bin/chromium`、`/usr/bin/chromium-browser`。 |

## 2. 规格 vs 详细设计冲突与取舍（以 `spec.md` 为准，记录理由）

| 冲突点 | `docs/design/02-...md` 写法 | `spec.md` / lead 锁定契约 | 取舍与理由 |
| --- | --- | --- | --- |
| 冻结清单用例 ID 列表键名 | `suite.caseIds` | `suite.benchmarkCaseIds` | 采用 `benchmarkCaseIds`，与结果行 `benchmarkCaseId`、`pendingCaseIds` 术语一致；`research.md` 记录，实施不得同时写双份键。 |
| 评分策略字段形状 | `scoringPolicy: {engine:"rules", version:"rules-v1", llmJudgeEnabled:false}`、`variedDimension` | `scoringPolicy: "RULES_ONLY_DEC04"`、独立 `llmJudgeEnabled: false`、`requestedChangeDimension` | 采用 `spec.md` 锁定顶层字段，避免评分策略对象嵌套导致 Worker 解析分歧；`evaluatorVersion`/`evaluatorVersionId` 保留同值别名。 |
| `claim` 时 `epoch` 语义 | 「分配/递增 epoch，首次为 1」 | 首次领取 `epoch` 保持 `1`，过期重领 `epoch = epoch + 1` | 采用显式数值序列 `(1,0) → (1,1) → (2,2) → (3,3)`，与 UC-05 的 Worker-1 `epoch=1`、Worker-2 `epoch=2` 严格对应。 |
| 取消后心跳是否续租 | `CANCELLING` 不再续长租约，以 `lease_expires_at` 为截止 | `CANCELLING` 不刷新 `updated_at`，按 `cancelFallbackSeconds`（默认 30s）或 `lease_owner IS NULL` 兜底 | 采用「`CANCELLING` 不刷新 `updated_at` + 可配 `cancelFallbackSeconds` 兜底」；心跳在 `CANCELLING` 下返回当前 `leaseExpiresAt` 但不延长也不刷 `updated_at`，保留进入取消态的时间基准。 |
| `results` 中 `verdict` 合法值 | 允许 5 态（含 `NOT_RUN`） | 仅 `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`，传 `NOT_RUN` 422 整批回滚 | 采用 4 态；`NOT_RUN` 仅由平台创建/取消兜底写入，Worker 不能主动写 `NOT_RUN`。 |
| `results` 行级覆盖策略 | 同 epoch 内容相同幂等跳过 | 只从 `NOT_RUN` 单向写入一次，其余一律 `skipped++` | 采用单向写入，彻底防重复/乱序覆盖；`reviewed_at IS NOT NULL` 绝不覆盖。 |
| 复核响应形状 | 顶层 `result` + `runStatus`/`outcomeCounts` | `{ result: <对象>, run: { id, runId, status, totalCount, executedCount, decidableCount, passRate, coverageRate, outcomeCounts } }` | 采用嵌套 `run` 契约，前端按 `result` + `run` 读取，减少二次请求。 |
| 证据 SHA-256 响应头 | `X-Content-SHA256` | `X-Paper-Agent-Evidence-Sha256` | 采用 lead 锁定头名。 |
| `claim` 的 `leaseSeconds` 范围 | `[15, 600]` | `[10, 300]` 默认 60 | 采用 `[10, 300]` 与 Worker `WORKER_HEARTBEAT_INTERVAL_SECONDS=15` 留足续租窗口。 |
| 判分器 `PENDING_REVIEW` score | 部分分或 `null` | 有硬规则时给通过比例 4 位小数；无硬规则 `null` | 采用该固定口径并写入 `reason`。 |
| Worker 形态 | Spring Boot 非 Web 或 Java/Python | Java 21 普通 `main` fat jar（`-Xmx256m`），无 Spring 容器，禁 JDBC/MySQL 依赖 | 采用普通 `main` 进程：启动 <1s、内存低、Maven 单仓 `verify` 覆盖 Worker 单测、静态依赖断言保证 Worker 不直连 MySQL。 |
| 前端 `computeRunMetrics` | 保留百分数 `passRateText` + `adaptPlatformRun` | 后端 `0–1` 小数或 `null`；前端 `null → '—'`、非 null `(passRate*100).toFixed(1)+'%'`；`decidableCount = PASSED + FAILED` | 两者兼容：前端统一由 `computeRunMetrics` 从五态计数计算百分数，不直接把 API `0.75` 当 `0.75%`，`basePassed/baseFailed=0` 避免重复计数；API 的 `passRate=null` 必须显示 `'—'`。 |

## 3. 关键技术决策（Decision / Rationale / Alternatives）

### D1 · 事务内 `SELECT ... FOR UPDATE` 统一串行化裁决
- **Decision**：所有涉及 `benchmark_runs` 状态/`epoch`/租约变更的 Service 方法标 `@Transactional`，事务内先 `SELECT ... FROM benchmark_runs WHERE id = ? AND deleted_at IS NULL FOR UPDATE`，再校验并条件更新；`claim` 对扫描到的候选行同样 `FOR UPDATE` 锁定后逐条更新。
- **Rationale**：`SKIP LOCKED` 在 H2 `MODE=MySQL` 下语法/行为不一致，而 `SELECT ... FOR UPDATE` 在 MySQL 8.4 与 H2 均可用；行锁串行化同时解决并发领取抢单、并发复核、过期代次迟到写入三类竞态。
- **Alternatives**：无锁条件 `UPDATE ... WHERE epoch=? AND status=?` 按影响行数判断（可行但对多步状态推进仍需在事务内二次聚合，且 `claim` 需要返回完整清单与 `pendingCaseIds`）；`SKIP LOCKED`（H2 单测不兼容）；Redis 分布式锁（Redis 非事实源，引入额外故障域）。

### D2 · `V003` 只加 6 列 2 索引，清单永不回写
- **Decision**：`ALTER TABLE benchmark_runs ADD COLUMN` 顺序追加 6 列 + 1 唯一索引 + 1 普通索引，不写 `IF NOT EXISTS` 与 `ALGORITHM=`；业务表恒 12 张、物理 FK 恒 0。所有 `UPDATE benchmark_runs` SQL 禁止出现 `frozen_manifest_json`；rerun 对新 `runId` 插入新行复制清单（仅顶层 `runId` 改新值）。
- **Rationale**：`SchemaContractTest` 现有 12 表/0 FK 断言不动即可通过；H2 `MODE=MySQL` 与 MySQL 8.4 同时兼容；清单哈希不变使历史可追溯与复跑可比性可机械验证。
- **Alternatives**：新建 `benchmark_run_attempts`/`benchmark_run_events` 表（违反 12 表口径与 `database-design.md` §7）；把列表/状态放 Redis（Redis 只做通知，不能当账本）。

### D3 · 独立 `benchmark-worker` Maven 模块（非 Spring、无 JDBC）
- **Decision**：`services/benchmark-platform/benchmark-worker/` 为 `org.paperagent:benchmark-worker:0.1.0-SNAPSHOT`，Java 21 普通 `main`（`BenchmarkWorkerMain`）+ `maven-shade-plugin` fat jar（`Main-Class`），`-Xmx256m`；依赖 `model-channel`、`sandbox-runner`、`tools.jackson.core:jackson-databind`、`software.amazon.awssdk:s3:2.40.0` + `url-connection-client:2.40.0`；test scope `junit-jupiter` + `assertj-core`。禁止依赖 `platform-app`、`mysql-connector-j`、`spring-boot-starter-jdbc`、HikariCP，并用依赖断言测试锁死。
- **Rationale**：Worker 通过 HTTP 内部接口与平台解耦，不需要 DB 账号；低内存与秒级启动；父 POM `mvn verify` 一并跑 Worker 单测。
- **Alternatives**：Spring Boot `@Async` 放 `platform-app`（平台重启打断所有沙箱、内存预算冲突）；Python Worker（重复实现 007 `model-channel` 与规则判分，无法复用已交付 Java API）。

### D4 · 规则判分器置于 Worker，零 LLM 调用
- **Decision**：`org.paperagent.worker.judge.RuleBasedEvaluator` 内置于 `benchmark-worker`；严格按 `INFRA_ERROR → FAILED → PENDING_REVIEW → PASSED` 分流；全部硬规则从冻结 `expectation` 与只读语料快照提取，兼容 R15 已有 `expectation` object/array 与文本 `rubric`。
- **Rationale**：DEC-04 与 `docs/bench` §2.5 明确正式 gate 判分不得使用 LLM Judge；把判分放在 Worker 可用沙箱原始输出与语料文件而无需跨网络回传大对象。
- **Alternatives**：平台侧判分（需把回答/日志/产物上传平台，增加带宽与耦合）；LLM-as-Judge（违反 DEC-04）。

### D5 · 模型通道内嵌 Worker，沙箱只认 `model-relay:8317/v1`
- **Decision**：Worker 进程内嵌 `ModelRelayServer` 监听 `0.0.0.0:8317`，Worker 容器在 `paper-agent-sandbox-net` 上配 `aliases: ["model-relay"]`，`activeCheck` 绑定本地 `ActiveRunLease` 的 `!cancelling && !leaseLost`；沙箱只接 `internal: true` 的 `sandbox-net`，不挂 `/var/run/docker.sock`。
- **Rationale**：与 006/007 锁定的双网络与既有 `model-channel` Java API 完全一致；token 撤销与租约失效即时联动；沙箱无法直连 `model-stub`/MySQL/S3/外网。
- **Alternatives**：独立 relay 服务（多一个容器与状态同步）；沙箱直连上游（破坏 SSRF 与冻结参数强制覆盖）。

### D6 · 证据大对象 Worker 直传 S3，MySQL 只存摘要
- **Decision**：`evidence/runs/{runId}/{caseId}/{evidenceId}-<name>`；putObject metadata 带 `sha256`，上传后 `headObject` 核对 `contentLength` 与 `metadata().get("sha256")`；`evidence_json` 只存 `evidenceId/type/summary/locator/objectKey/sha256/sizeBytes/contentType`。
- **Rationale**：SeaweedFS 实测 `HeadObject` 原样返回 `x-amz-meta-sha256` 与 `Content-Length`，无需整对象回读；避免把大回答塞进 MySQL `JSON`/`TEXT` 列。
- **Alternatives**：ETag 当 SHA-256（SeaweedFS ETag 不保证为内容哈希）；平台代理上传（双倍网络与内存开销）。

### D7 · 前端维护台以服务端为唯一真相来源
- **Decision**：`PLATFORM_PROXY_PATHS` 追加 `/benchmark-runs` 并拒绝编码/路径穿越；`runs` 仅由 `GET /benchmark-runs` 覆盖；`NewRunModal` 真实下拉 + 弹窗级幂等键；`3s` 条件轮询与严格 timer 清理；结果五态中文、`passRate: null → '—'`；详情内证据查看与最小复核。
- **Rationale**：`RUN-2413`、`md-demo-standard` 等内存假数据会误导验收；现有测试 harness（`createMockReact` + `vm` + `fetchImpl`）可精确断言请求路径、按钮显隐与定时器清理。
- **Alternatives**：保留 `seedDemoData` 假运行兜底（违反 FR-012 与 SC-001）；复制 `docs/prototype/benchmark-console.html`（FR-M5 红线禁止）。

## 4. 待 Wave 2b 实施时对齐的跨规格源码（不在本轮编写）

1. `services/benchmark-platform/sandbox-runner/` 与 `specs/006-docker-sandbox-isolation/contracts/sandbox-runner-api.md`（006 `impl` 进行中）：SandboxRunner 构造、`SandboxExecutionRequest`/`Result` 精确 record 与 `cleanupOrphans` 签名；规划只依赖 §3 语义字段。
2. 005 已落盘 `org.paperagent.platform.storage.S3ObjectStore`（`put/get/stat/exists/delete/deleteByPrefix/presignGet`；`StoredObject(key, bytes, contentType, sha256, size)`、`ObjectStat(key, size, contentType, sha256)`、`StorageObjectNotFoundException`、`InvalidObjectKeyException`；允许前缀 `evidence/`、`artifacts/`；`platform.storage.s3.*` + `forcePathStyle(true)` + `UrlConnectionHttpClient`），008 证据读取采用 `ObjectProvider<S3ObjectStore>` 可选注入调 `store.get(objectKey)`；005 已添加 `HttpMessageNotReadableException`/`MethodArgumentTypeMismatchException` → 422 处理器，008 不重复注册。
3. 父 POM `<modules>` 由 lead 在 Wave 1 结束时统一加入 `model-channel`、`sandbox-runner`；Wave 2b 首个任务先检查并补齐缺失模块，再加入 `benchmark-worker`。
4. 环境核对：`docker image inspect docker:28-cli`（已就绪）、`chrislusf/seaweedfs:latest`（已就绪）、`documentation` 中的浏览器二进制 `/snap/bin/chromium` 与 `/usr/bin/chromium-browser`（已实测存在）。
