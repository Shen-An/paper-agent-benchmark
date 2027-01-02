# Feature Specification · Benchmark 云端离线评测运行闭环

**Feature Directory** `specs/008-benchmark-run-execution`

**Created** 2026-12-24

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R16`（对应父任务 `4.2`、`FR-M5-04` 与 `FR-M5-05` 的自动规则判分部分）

**前置子需求** R03（沙箱，见 [006](../006-docker-sandbox-isolation/spec.md)）、R15（用例与评测集，见 [004](../004-benchmark-cases-suites/spec.md)，已验证）、R23（模型部署与可比作用域，见 [007](../007-model-deployment-scope/spec.md)）；存储与 Compose 底座依赖 R07 本批增量（见 [005](../005-mysql-compose-deploy/spec.md)）。

**关联阅读** 人类友好阅读版：[评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](../../docs/requirements/EVAL_RUN_AND_MYSQL_SPEC_human_readable.md)；数据库映射：[docs/design/database-design.md](../../docs/design/database-design.md) §4.7–4.9、§6。

## 1. 背景

维护台的「评测运行」页签现在只有页面内存里的模拟流程：刷新就丢、后端不存、也没有真正拉沙箱做题。R15 已经把「用例审核 → 评测集冻结发布」打通落库，R07 的 12 张表里 `benchmark_runs`、`benchmark_results`、`benchmark_baselines` 三张表已经建好但还没有写入逻辑。

本小需求把「发起一次云端离线考试」从按钮到沙箱再到分数真正打通：管理员在 DSH 维护台选择已发布评测集、Agent 发布版本和目标模型部署提交运行 → 平台在 MySQL 冻结运行清单并预生成逐例行 → `benchmark-worker` 领取运行、按冻结清单拉起受限 Docker 沙箱做题 → 按**可核查规则**（DEC-04，不用 LLM 当正式裁判）判分、把证据大对象存 S3、逐例回写 MySQL → 维护台轮询进度、查看逐例结果与证据摘要、取消或复跑，遇到 `PENDING_REVIEW` 能在运行详情里完成最小人工复核并进入 `COMPLETED`。全程跑在 WSL 的真实 MySQL 8.4 + Compose 环境中，刷新页面或重启平台后结果完整恢复。

## 2. 范围

### 2.1 本批交付

- **平台运行管理接口（`/api/v1/admin/benchmark-runs/**`）**：
  - `GET /api/v1/admin/benchmark-runs`：运行列表（筛选、分页、进度与五态计数、模型展示信息）；
  - `POST /api/v1/admin/benchmark-runs`：提交评测运行（`202` 异步受理、幂等键、准入与兼容性校验、冻结清单生成、预生成 `NOT_RUN` 逐例行）；
  - `GET /api/v1/admin/benchmark-runs/{id}`：运行详情（冻结配置、模型快照/修订/指纹/`UNPINNED` 提示、可比作用域、状态、派生指标、五态计数与 `caseResults`；支持 `?includeResults=false` 轻量轮询只返回汇总不拉逐例数组）；
  - `POST /api/v1/admin/benchmark-runs/{id}/cancel`：取消未完成运行（保留已提交结果，未跑保持 `NOT_RUN`）；
  - `POST /api/v1/admin/benchmark-runs/{id}/rerun`：按原冻结清单复跑（新运行 ID、`rerun_of_run_id` 指向原运行、依赖失效返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE`）。
- **最小人工复核闭环接口**（打通 `REVIEW_REQUIRED → COMPLETED` 状态机与维护台详情弹窗内的基础复核，不含 R17 完整报告页）：
  - `PUT /api/v1/admin/benchmark-runs/{id}/results/{resultId}/review`：仅允许把当前为 `PENDING_REVIEW` 的结果复核为 `PASSED` 或 `FAILED`（必填 `reason`），保留 `auto_verdict` 不变；复核完成后若运行已跑完所有用例且剩余 `PENDING_REVIEW == 0`，自动从 `REVIEW_REQUIRED` 转为 `COMPLETED`。
- **Worker 内部协作接口（`/internal/v1/executor/**`）与身份隔离**：
  - 供 `benchmark-worker` 调用：领取运行（分配/递增 `epoch` 与 `attempt`、签发租约）、心跳续租（同时返回运行最新状态如是否进入 `CANCELLING`）、回写逐例结果（严格校验 `epoch` 与租约，过期代次拒绝覆盖）、完成/异常/取消收尾回调；
  - **身份隔离硬约束**：`/internal/v1/executor/**` 使用独立的 Worker 凭证（`Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`），不使用 `X-Paper-Agent-User` 开发身份头；Worker 令牌访问 `/api/v1/admin/**` 一律拒绝（`401`/`403`），管理员身份头也不因路径相似而能调用 `/internal/v1/executor/**`（避免混淆主体）。未配置 `PAPER_AGENT_WORKER_TOKEN` 时内部执行器接口默认不开放（返回 `503` 或 `404` 并保持关闭，不得裸奔）。Worker 令牌永不下发给浏览器或沙箱。
  - Worker **不直连平台 MySQL 写业务表**，所有状态推进通过上述 HTTP 接口由平台在数据库事务内裁决（符合 SRS 权限矩阵「Worker 禁止访问 `/api/v1/admin/**`、按代次回写」）。
- **`V003` 数据库增量迁移（保持 12 张业务表不变，不建 attempts/events 表）**：
  - 新增 `db/schema/V003__benchmark_run_coordination.sql`（与 005 的 V001/V002→V003 迁移场景 A 对接），对 `benchmark_runs` 做增量 `ALTER TABLE ADD COLUMN`：
    - `epoch BIGINT UNSIGNED NOT NULL DEFAULT 1`：当前执行代次（首次领取为 1，租约过期重领时递增）；
    - `attempt INT UNSIGNED NOT NULL DEFAULT 0`：累计领取尝试次数（每次领取/重领 +1）；
    - `lease_owner VARCHAR(128) NULL`：当前租约持有 Worker 标识；
    - `lease_expires_at DATETIME(6) NULL`：当前租约到期时间（UTC）；
    - `idempotency_key VARCHAR(128) NULL`：创建运行的幂等键；
    - `request_digest CHAR(64) NULL`：规范化创建请求内容的 SHA-256，用于「同幂等键同内容复用、异内容冲突」判定；
    - 唯一索引 `uk_benchmark_runs_creator_idem (created_by, idempotency_key)`（利用 MySQL 唯一索引允许多个 `NULL` 的特性，`idempotency_key` 为 `NULL` 的内部/历史运行互不冲突）；
    - 普通索引 `idx_benchmark_runs_lease (status, lease_expires_at)` 供过期租约扫描。
  - `frozen_manifest_json` **创建后永不修改**（复跑时复制并写新行的 `frozen_manifest_json`，运行期 `epoch`/`lease` 变化只更新上述协调列，不回写清单）；不新增 `benchmark_run_attempts`、`benchmark_run_events` 或其他业务表。
- **`benchmark-worker` 后台执行进程**：
  - 独立可执行进程（Java Spring Boot 非 Web 应用或 Java/Python 服务，建议沿用仓库 JVM 技术栈放在 `services/benchmark-platform/benchmark-worker/` 或 plan 确认的模块，含独立 Dockerfile 或 Compose 构建配置）；Worker 通过 HTTP 调平台 `/internal/v1/executor/**`，直接调用 Docker API 启动 006 沙箱，并直连 S3 上传大证据对象（使用 S3 应用凭证，桶内前缀限定 `evidence/runs/{runId}/`）；Worker 不需要也不持有平台管理员令牌。
  - **调度与租约**：
    - 轮询或事件唤醒（Redis 通知可用时加速唤醒，Redis 不可用时按轮询间隔如 `3s` 兜底，功能不受影响）从平台领取 `QUEUED` 运行或租约已过期的 `RUNNING` 运行；
    - 领取成功后平台在事务内把状态置 `RUNNING`（首次写 `started_at`）、递增 `attempt`、设置 `epoch`（首次保持 `1` 或分配单调递增代次，同一运行每次新租约持有者递增 `epoch`）与 `lease_expires_at`（默认租约时长 `60s`）；Worker 在租约到期前按心跳间隔（默认 `15s`）调用 heartbeat 续租；
    - 并发控制：Worker 本地按配置上限并发调度沙箱（与 006 `maxConcurrentSandboxes` 一致，默认 `2`），其余已领取运行的用例在 Worker 内排队或按运行分批领取（避免一次把所有 `QUEUED` 全圈到自己名下导致租约超时——采用按运行容量小批量领取，每次最多领取可立即调度的用例/运行）；
    - 断点续跑语义：租约过期重领或 Worker 重启恢复时，**只调度 `verdict='NOT_RUN'` 的用例**；已经成功写入终态（`PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`）的用例保留原结果不重跑；
    - 失联与重试上限：`attempt` 默认上限 `maxAttempts=3`（首次 1 次 + 失联重试最多 2 次，与 SRS「默认上限 2 次」的重试语义一致，可配置）；当一次重领使 `attempt` 将超过 `maxAttempts` 时不再重领执行，而把该运行仍为 `NOT_RUN` 的用例批量标记为 `INFRA_ERROR`（理由写明 `WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），随后按运行收尾规则推进状态（无 `PENDING_REVIEW` 则进入 `COMPLETED`，覆盖率如实降低，**不把未跑题算作 `FAILED` 扣通过率分母**，同时也不冒充已覆盖）。仅当冻结清单本身损坏无法解析等控制面致命错误时才把运行整体置 `FAILED`。
  - **取消与兜底**：
    - 收到平台运行状态为 `CANCELLING`（通过心跳响应或结果回写响应获知）后：停止派发新用例，正在运行的沙箱立即发送终止并在宽限期后强杀回收；已实际跑完并完成判分的用例结果允许正常回写（平台在 `CANCELLING` 状态下仍接收已执行完成的用例结果，以「保留部分结果」），未跑用例保持 `NOT_RUN`；
    - Worker 完成清理后调用 complete 接口使运行进入 `CANCELLED`（写 `finished_at`）；
    - 平台侧兜底：进入 `CANCELLING` 超过兜底超时（默认 `30s` 可配）仍未收到 Worker 收尾回调，或没有任何有效租约时，由平台的惰性检查（查询/详情读取时或定时协调任务触发）自动转为 `CANCELLED`，未跑项保持 `NOT_RUN`。
- **按冻结清单执行与规则判分（DEC-04）**：
  - **运行准入**（`POST /api/v1/admin/benchmark-runs` 时校验）：
    - `agentReleaseId` 必填，必须存在于 `agent_releases` 且对应 Agent 存在、未软删除、当前处于启用状态（`agents.enabled=1`）；提交时 Agent 被停用返回 `422 AGENT_SUITE_INCOMPATIBLE`（说明 Agent 已停用）。从发布记录推导 `agent_key` 与 `capabilities`，不接受调用方单独伪造 `agentKey` 与发布不一致。
    - `benchmarkSuiteId` 必填，必须指向**已发布**评测集版本（`version_no > 0`、`status=PUBLISHED`）；草稿容器或不存在返回 `422`（草稿返 `422 AGENT_SUITE_INCOMPATIBLE` 或专门 `SUITE_NOT_PUBLISHED` 422 码，选定一个并在测试中固定，推荐统一 `422 AGENT_SUITE_INCOMPATIBLE` 携带 `detail` 说明，与 `api.md` 184 对齐）。
    - 兼容性与语料：所选评测集 `compatible_agents` 包含该 `agent_key`（若 `compatible_agents` 非空校验包含关系；R15 发布默认填 `["paper-agent"]`，为空列表按不限制处理并在 plan 统一）、评测集能力要求与 Agent 发布 `capabilities`/`contractVersion` 兼容，不匹配返回 `422 AGENT_SUITE_INCOMPATIBLE`；请求传入的 `corpusRevisionId`（可选）若与评测集冻结 `corpus_rev` 不一致返回 `422 CORPUS_SOURCE_MISMATCH`，未传则自动取评测集 `corpus_rev`。
    - 评测集用途：维护台普通运行只接受 `purpose='REGRESSION'` 的已发布评测集，写入 `run_purpose='REGRESSION'`、`rsi_experiment_id=NULL`、`candidate_version=NULL`；传 `TRAIN`/`VAL`/`TEST`/`RSI_*` 用途的评测集（R15 代码允许这些 purpose 值）或请求体携带非空 `candidateVersion`/`rsiExperimentId` → 返回 `422 AGENT_SUITE_INCOMPATIBLE`（`FR-M5-04`：常规运行拒绝 RSI 候选与跨用途混用）。
    - 模型部署：`modelDeploymentId` 必填，快照存在且 `enabled=true`，且 `modelMode` 为本批云端评测支持的 `LOCAL_ENDPOINT`（007），否则返回 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。
    - 语料快照与制品预检：平台根据部署配置检查该 `corpus_rev` 对应的只读快照目录已存在（不存在返回 `422` 或运行前依赖不可用错误——**采用创建时预检：快照目录不存在返回 `422 AGENT_SUITE_INCOMPATIBLE` 并注明语料快照缺失，不创建永远跑不起来的排队任务**；复跑时同样缺失则按 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 处理）。若 `agent_releases.eval_image_digest` 非空，沙箱侧启动时严格按 digest 匹配镜像（006）。
    - `idempotencyKey` 处理：从请求体 `idempotencyKey` 或请求头 `Idempotency-Key` 读取（同传须一致，长度 `1`–`128`）；同一 `created_by + idempotency_key` 已存在时比较 `request_digest`（规范化请求参数不含幂等键本身的哈希）：一致则直接返回原运行（HTTP `200` 或 `202` 均可，选定 `200` 并在响应带原运行 `runId`/`id` 及原状态，契约写明幂等命中返回 `200`）且不新建行；不一致返回 `409 IDEMPOTENCY_CONFLICT`。
  - **冻结清单内容（`frozen_manifest_json`）**：
    - 至少包含：`schemaVersion`（`1`）、`runId`、`runPurpose`（`REGRESSION`）、`agent`（`agentKey`、`agentReleaseId`、`version`、`bundleDigest`、`evalImageDigest`、`contractVersion`、`manifestSha256`）、`model`（快照完整只读副本：`modelDeploymentId`、`displayName`、`provider`、`modelId`、`modelMode`、`revisionLabel`、`revisionStatus`、`modelFingerprint`、`parameters`、`endpointPolicy` 解析后的非敏感配置；**若 `endpointPolicy` 中含密钥字段，入库清单前剔除或脱敏**）、`suite`（`benchmarkSuiteId`、`suiteKey`、`versionNo`、`purpose`、`corpusRev`、有序 `benchmarkCaseId` 列表及每个用例的完整快照 `{ id, caseKey, version, title, caseType, corpusRev, prompt, expectation, rubric, sourceRefs }`）、`runtimeProfile`（归一化后）与 `runtimeProfileDigest`、`evaluatorVersion`、`comparisonScope` 五字段与 `comparisonScopeKey`、`requestedChangeDimension`（可选）、`scoringPolicy`（`"RULES_ONLY_DEC04"`，明确 `llmJudgeEnabled: false`）、`authorizationScope`（允许访问的制品/语料范围）、`createdBy` 与 `createdAt`。
    - 清单里同时内嵌完整用例快照，保证之后即使有人对同一 `case_key` 发了新版本，历史运行与复跑仍严格按冻结时的原用例内容执行（当然结果行 `case_id` 仍引用不可变的 `benchmark_cases.id`，该 ID 本身也永不改写）。
  - **沙箱执行与结果采集**：Worker 对运行中每个 `NOT_RUN` 用例调用 006 Sandbox Runner（传入冻结清单内该用例的快照、`corpus_rev`、Agent 发布制品信息、运行 profile、镜像 digest 与受控 `channelToken`），拿到原始回答/产物/日志/退出状态与耗时。沙箱内 `TASK` 产物（预期文件）从本次执行专属可写产物卷中收集。
  - **确定性规则判分（`evaluator_version = rules-v1` 或指定支持版本）**：
    - 判分依据**只读冻结用例快照中的 `expectation`/`rubric`/`sourceRefs` 与只读语料快照**，不读取 Agent 的 Skill 规则当判据（对齐 `docs/bench` §1.2「不拿 skill 给自己打分」），**绝不调用 LLM-as-Judge 参与正式判定**（`docs/bench` 中的 Stage 2 LLM Judge 层不接入正式判分链路）。
    - `QA` / `CITATION_CHECK` 类：
      - 基础设施失败先行：沙箱启动失败、超时、OOM、崩溃退出码非 0（非 Agent 主动完成的业务输出）、模型通道不可用/超时/5xx、判分器自身执行异常（对应 `docs/bench` Gate 的 `ERROR`）→ `verdict='INFRA_ERROR'`（理由写明基础设施异常类别），**不进通过率分母**。
      - 硬规则提取（依据用例 `expectation`/`rubric` 的结构化字段与可解析规则，plan 固定字段 Schema 并向后兼容 R15 已保存的文本/JSON）：① 引用定位规则（要求出现的论文标识、`corpus_rev`/修订号、章节/表格/页码定位，且该定位在冻结语料快照中真实存在）；② 必备事实点/关键词/数值精确匹配或正则断言；③ 预期产物/结构格式要求；④ 弃权/证据不足题的拒答或「证据不足」缺口声明规则；⑤ 禁用错误模式（如明确出现不存在的伪造论文/表号、引用与题目指定论文不符）。规则判分器若消费 `docs/bench` 的 Gate 项，映射为：`GATE_FAILED`（产物违背硬规则）→ `FAILED`，Gate `ERROR`（判分器故障）→ `INFRA_ERROR`，`GATE_PASS` 且无内容歧义 → 进入下一步。
      - 判定分流：明确违背任一硬规则 → `FAILED`；全部硬规则通过且无歧义标记 → `PASSED`；硬引用/格式通过但用例配置声明了需语义复核的开放要点、关键条件比对存在多解、或 `rubric`/`expectation` 标记 `requiresHumanReview: true` / 含无法确定性判定的自然语言主观项 → `PENDING_REVIEW`。
    - `TASK` 类：
      - 基础设施异常（容器崩溃、超时、OOM、模型通道故障）→ `INFRA_ERROR`；
      - Agent 任务执行结束但未达到预期终态（若用例要求 `SUCCEEDED` 而 DSH 报任务失败）、预期产物文件不存在/为空/格式或大小不符、必填章节/字段/引用标记缺失 → `FAILED`；
      - 产物结构硬规则全部通过但声明需要内容抽检 → `PENDING_REVIEW`；否则 → `PASSED`。
    - `score`：规则得分（如硬规则全过得 `1.0`，硬规则失败 `0.0`，`PENDING_REVIEW` 可给硬规则通过比例或 `null`，口径在 plan 固定并写入 `reason`；`score` 仅作参考，**通过率只用 `PASSED` 计数计算，不用 `score` 均值**）。
  - **证据落库与 S3 分工**：
    - `benchmark_results` 每个 `(run_id, case_id)` 唯一一行：运行创建时预插入 `verdict='NOT_RUN'`、`auto_verdict='NOT_RUN'`、`score=NULL`；
    - 自动判分写回时（仅当行未被人工复核锁定且当前代次有效）：设置 `verdict` 与 `auto_verdict`（均为本次自动判定值）、`score`、`duration_ms`、`reason`（具体哪条规则通过/失败/异常的可读说明）、`evidence_json`；
    - `evidence_json` 为结构化数组（与 `database-design.md` 252 行一致），每项含：`evidenceId`（字符串 ID）、`type`（`ANSWER`/`ARTIFACT`/`LOG`/`CITATION_CHECK`/`RULE_TRACE`/`ATTRIBUTION`）、`summary`（短文本摘要，截断在合理长度内如 ≤1000 字符）、`locator`（可选：论文 slug/章节/表号/文件名/行号或路径定位）、以及大对象引用字段（若有）：`objectKey`（S3 key）、`sha256`、`sizeBytes`、`contentType`；
    - 回答全文、生成的产物文件内容、沙箱完整日志归档等大内容上传到 S3 `evidence/runs/{runId}/{caseId}/{evidenceId}-<name>`，上传后校验 SHA-256 一致再把引用写入 `evidence_json`；**小摘要与定位可直接放 `evidence_json`，大对象绝不整段塞进 MySQL `TEXT`/JSON 里**；
    - 为便于本批在维护台查看证据原文（不依赖 R17 独立报告页），提供一个受权限保护的原文读取入口：`GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`（校验 `evidenceId` 确实属于该 `runId`+`resultId` 的 `evidence_json`，若含 `objectKey` 则从 S3 读取返回并带正确 `content-type` 与 `Content-Disposition: attachment` 或文本预览头，若是内联摘要则返回 JSON；越权/不存在返回 `404`，本批全部归属管理员校验，不开放给沙箱或 Worker 令牌）。
- **派生指标与状态机口径（全项目唯一口径）**：
  - 所有计数均由 `benchmark_results` 实时聚合计算，不在 `benchmark_runs` 落冗余计数列：
    - `totalCount` = 该运行未软删除结果行总数；
    - `executedCount` = `verdict <> 'NOT_RUN'` 的行数（进度展示）；
    - `decidableCount`（可判定数）= **`PASSED + FAILED`**（凡「已判定用例数」一律指此）；
    - `passRate` = `PASSED / decidableCount`（`0`–`1` 小数，`decidableCount=0` 返回 `null`，前端显示 `—`）；
    - `coverageRate` = `decidableCount / totalCount`（`0`–`1` 小数，`totalCount=0` 返回 `null`）；
    - `outcomeCounts` = `{ "PASSED": n1, "FAILED": n2, "PENDING_REVIEW": n3, "INFRA_ERROR": n4, "NOT_RUN": n5 }`，五键齐全且 `n1+n2+n3+n4+n5 == totalCount`。
  - 运行 `status` 严格使用 7 态：`QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`CANCELLING`、`CANCELLED`、`FAILED`：
    - 创建 → `QUEUED`；Worker 领取 → `RUNNING`（写 `started_at`）；
    - 全部用例都不再是 `NOT_RUN` 且 Worker 正常收尾：剩余 `PENDING_REVIEW > 0` → `REVIEW_REQUIRED`；否则 → `COMPLETED`（写 `finished_at`）；
    - 取消：`QUEUED` → 立即 `CANCELLED`（保留全部 `NOT_RUN` 行）；`RUNNING` → `CANCELLING` →（Worker 确认或兜底超时）→ `CANCELLED`；对终态运行调用 `cancel` **幂等返回 `200` 与当前状态**，不修改已有结果，也不把已 `COMPLETED` 的运行改成 `CANCELLED`；对 `CANCELLING` 重复 `cancel` 同样返回 `200` 当前状态；
    - `REVIEW_REQUIRED` 中最后一条 `PENDING_REVIEW` 被复核为 `PASSED`/`FAILED` 后 → 同事务自动转 `COMPLETED`；`RUNNING` 期间管理员也可提前复核已产出的 `PENDING_REVIEW` 行（只改该行 `verdict`，运行保持 `RUNNING` 直到用例全部执行完再按上述规则收尾）；**只有运行处于 `RUNNING` 或 `REVIEW_REQUIRED` 时才接受复核**，`CANCELLED`、`COMPLETED`、`FAILED` 等终态下的复核请求一律返回 `409 INVALID_REVIEW_STATE`（避免已结束统计再次变动）。
- **前端维护台接入（DSH 插件）**：
  - Host 代理白名单：`packages/dsh-benchmark/index.js` 的 `PLATFORM_PROXY_PATHS` 在保留 `/benchmark-cases`、`/benchmark-suites`、`/agents`、`/model-deployments` 的基础上新增 `/benchmark-runs`；代理继续由 DSH Host 注入管理员身份头（同源 Cookie/连接校验沿用现有逻辑），浏览器端不保存平台管理员头；不在本批代理 `/internal/v1/executor/**`（代理只允许 `/api/v1/admin` 前缀，本就拼不出来，写测试断言 `/paper-agent-platform/../internal/...` 或编码路径不能逃逸白名单）。
  - 「评测运行」页签与发起弹窗改为真实数据流（遵循 `FR-M5` 红线，**禁止复制或改写 `docs/prototype/benchmark-console.html`**，沿用现有 `packages/dsh-benchmark/src/client/` 组件与 `--dsw-*` 主题）：
    - 下拉数据源真实拉取：已发布评测集（`GET /benchmark-suites` 过滤 `status='PUBLISHED'` 与 `purpose='REGRESSION'`）、Agent 与可运行发布（`GET /agents`、`GET /agents/{agentKey}/releases` 已存在路由）、启用中的模型部署（`GET /model-deployments?enabled=true` 且 `modelMode='LOCAL_ENDPOINT'`）；下拉选项显示可读名称而非裸 UUID，模型旁显示 `modelId` 与 `UNPINNED` 不可完全复现标记；无可选发布/模型/评测集时给出明确空态指引（先去发布评测集或登记模型部署），不伪造默认选项。
    - 提交调 `POST /benchmark-runs`：成功（`202` 新建或 `200` 幂等命中）后刷新列表并选中新运行；`409`/`422` 显示后端 `problem+json` 的 `code` 与 `detail`（如语料快照缺失、Agent 与评测集不兼容、模型已停用），不弹含糊的「未知错误」。
    - 运行列表：展示运行 ID、`agentReleaseId`/版本、`benchmarkSuiteId`、模型展示名称与 `revisionLabel`/`UNPINNED` 徽标、状态、`executedCount/totalCount` 进度、五态计数摘要、`passRate`（`null` 显示 `—`）、`createdAt`；当列表中存在非终态运行（`QUEUED`/`RUNNING`/`CANCELLING`/`REVIEW_REQUIRED` 按策略：`QUEUED`/`RUNNING`/`CANCELLING` 活跃轮询，间隔 `3s`）时自动轮询，组件卸载或切离页签时清理定时器。
    - 运行详情弹窗/视图：展示冻结配置摘要、可比作用域、`rerunOfRunId`（若有）、`outcomeCounts` 与 `passRate`/`coverageRate`（注明 `decidableCount = PASSED + FAILED`），以及完整 `caseResults` 列表（状态映射展示：`PASSED`→通过、`FAILED`→未通过、`PENDING_REVIEW`→待复核、`INFRA_ERROR`→运行异常、`NOT_RUN`→未执行；`database-design.md` 455 行前端简写映射与后端 5 态一致，界面直接显示中文+原始枚举更清晰）。
    - 证据查看与最小复核：每条非 `NOT_RUN` 结果可展开查看 `reason` 和 `evidence` 摘要/定位，点击证据项调 `GET .../evidence/{evidenceId}` 查看原文（文本弹窗展示，二进制产物提示下载或显示元信息）；对 `PENDING_REVIEW` 行提供「复核通过」「复核不通过」按钮和理由输入框，提交后局部刷新结果与运行状态；非 `PENDING_REVIEW` 行不显示复核提交按钮（若后端仍收到重复复核返回 `409 INVALID_REVIEW_STATE` 并提示已复核）。
    - 取消与复跑：非终态（`QUEUED`/`RUNNING`）显示「取消」（`CANCELLING` 显示取消中禁用重复点击）；详情提供「按原配置复跑」按钮，调 `rerun` 后选中新运行并高亮它关联的原运行；`409 REPLAY_DEPENDENCY_UNAVAILABLE` 展示缺失依赖列表。
    - 刷新与离线：浏览器刷新后运行列表、计数和逐例结果从 MySQL 完整恢复；被测用户设备全部离线不影响云端运行（沙箱跑在服务器/WSL Docker 内）。
  - 「结果与对照」「反馈与 RSI」「评测概览」页签边界：本批**不改造成完整报告页**——「结果与对照」里原有的基线设定、双运行回归对比、模型矩阵与 ECharts 图表属 R17/R18；为防止「假运行混在真运行里误导」，「评测运行」页签完全不产生内存假运行；「结果与对照」若读取共享运行状态，只允许展示真实已完成运行或保持其独立未接入标识，不得把本批真实运行自动连成伪造的基线对照结论（可在页面保留清晰的「基线与对照图表将在 R17/R18 提供」提示或仅显示真实运行计数入口）。

### 2.2 本批暂不包含（明确划给后续小需求）

- 完整评测报告页与报告接口的汇总扩展（`GET .../report` 的完整统计状态）、双入口基线管理（`GET/PUT /benchmark-baselines`）、基线/候选与模型回归对照（`GET /benchmark-comparisons`）、趋势/分布/回归差异 ECharts 图表（`GET /benchmark-metrics/trend`）——归 **R17、R18、R24**。注：`PUT .../review` 与 `GET .../evidence/{eid}` 的基础闭环为本批打通状态机和查看证据所必需的最小实现，R17 在其上完善报告与复核界面并复用接口，不推倒重做。
- RSI 实验创建、三集互斥、候选 Bundle 生成与多轮进化（R04–R06）；本批只为未来 RSI 保留沙箱/运行表字段兼容（`run_purpose`、`rsi_experiment_id` 等列维持原样，本批普通运行只写 `REGRESSION`）。
- 知识库导入与管理 API（R10，语料快照通过部署目录准备）、反馈转用例（R19）、完整登录/CSRF/设备绑定（R08，沿用 R07/R15 身份头适配器与管理员拦截器）、Windows DSH Desktop 准入（R20）、平台模型网关（R22，阶段 6）。

## 3. 接口契约汇总

管理员接口（`/api/v1/admin` 下，`WebConfig` 现有拦截器覆盖，插件经 `/paper-agent-platform/benchmark-runs...` 同源代理访问）：

| 方法与路径 | 请求 | 响应 | 关键错误码 |
| --- | --- | --- | --- |
| `GET /benchmark-runs` | 查询参数 `agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`status`、`limit`（默认 50，1–200）、`cursor` | `200` `{ items: [...], nextCursor }`；每项含 `id` 与 `runId`（同值）、`agentKey`、`agentReleaseId`、`agentVersion`、`benchmarkSuiteId`（及兼容字段 `suiteVersionId`）、`modelDeploymentId`、模型展示字段（`modelLabel`/`modelName`/`modelId`/`revisionLabel`/`revisionStatus`/`modelFingerprint`）、`status`、`runPurpose`、`corpusRev`、`comparisonScopeKey`、`createdAt`/`startedAt`/`finishedAt`、`totalCount`/`executedCount`/`decidableCount`/`passRate`/`coverageRate`/`outcomeCounts` | 401/403；非法 `status` 或 `limit` 返 `422` |
| `POST /benchmark-runs` | JSON `{ agentReleaseId, modelDeploymentId, benchmarkSuiteId, corpusRevisionId?, runtimeProfile?, evaluatorVersionId?, changeDimension?, idempotencyKey? }`（也兼容 `Idempotency-Key` 头） | 新建 `202`、幂等命中 `200`：运行对象（含 `id`/`runId`、`comparisonScopeKey`、`comparisonScope`、`status`、`frozenManifest` 或其可读摘要） | `422 AGENT_SUITE_INCOMPATIBLE` / `422 MODEL_DEPLOYMENT_UNAVAILABLE` / `422 CORPUS_SOURCE_MISMATCH` / `422 INVALID_RUNTIME_PROFILE`；`409 IDEMPOTENCY_CONFLICT` |
| `GET /benchmark-runs/{id}` | 路径 `id`；可选 `?includeResults=false` | `200` 运行详情：上述全部字段 + `rerunOfRunId`、`runPurpose`、`evaluatorVersionId`、`runtimeProfileDigest`、`runtimeProfile`、`frozenManifest`（或完整清单查看入口）、`caseResults`（默认包含，完整逐例数组：`resultId`、`benchmarkCaseId`、`caseKey`、`title`、`caseType`、`verdict`、`autoVerdict`、`score`、`durationMs`、`reason`、`evidence`、`reviewNote`、`reviewedBy`、`reviewedAt`）；`includeResults=false` 时不带 `caseResults` 或返回空数组并标明 | `404 BENCHMARK_RUN_NOT_FOUND`（或 `NOT_FOUND`，统一沿用项目既有风格） |
| `POST /benchmark-runs/{id}/cancel` | 可选 `{ reason }` | `200` 当前运行详情摘要（`status` 为 `CANCELLED` 或 `CANCELLING` 或原终态） | `404` |
| `POST /benchmark-runs/{id}/rerun` | 可选 `{ idempotencyKey }` | `202` 新运行对象（新 `id`/`runId`，`rerunOfRunId`=原 `id`，`status=QUEUED`） | `404`；`409 REPLAY_DEPENDENCY_UNAVAILABLE`（带 `missingDependencies` 数组说明缺失镜像/语料/快照） |
| `PUT /benchmark-runs/{id}/results/{resultId}/review` | `{ verdict: "PASSED"\|"FAILED", reason: "非空" }` | `200` 更新后的结果对象及当前运行 `status`/`outcomeCounts` | `404`（不属于该运行）；`409 INVALID_REVIEW_STATE`（非 `PENDING_REVIEW` 或运行不在 `RUNNING`/`REVIEW_REQUIRED`）；`422`（`verdict` 非法或 `reason` 空） |
| `GET /benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` | 路径三 ID | `200` 证据内容（文本/JSON 或二进制流，带 `sha256` 或元信息） | `404`（`evidenceId` 不属于该结果或对象不存在） |

Worker 内部接口（`/internal/v1/executor` 前缀，`Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`，**不**挂 `/api/v1/admin` 前缀，浏览器代理白名单不可达）：

| 方法与路径 | 请求 | 响应与语义 |
| --- | --- | --- |
| `POST /internal/v1/executor/runs/claim` | `{ workerId, maxRuns?, leaseSeconds? }` | `200` `{ items: [ { runId, epoch, attempt, leaseExpiresAt, frozenManifest, pendingCaseIds } ] }`；原子领取 `QUEUED` 及租约已过期且可重领的运行，事务内递增 `epoch`/`attempt`、写 `lease_owner`/`lease_expires_at`、置 `RUNNING`；无可领运行返回空 `items`（`200`） |
| `POST /internal/v1/executor/runs/{runId}/heartbeat` | `{ workerId, epoch, leaseSeconds? }` | `200` `{ runId, epoch, status, leaseExpiresAt }`（续租成功，`status` 告知当前是 `RUNNING` 还是 `CANCELLING`）；若租约已过期被他人重领、`epoch` 落后则返回 `409 STALE_EXECUTION_EPOCH` |
| `POST /internal/v1/executor/runs/{runId}/results` | `{ workerId, epoch, results: [ { benchmarkCaseId, verdict, score?, durationMs?, reason, evidence?: [...] } ] }` | 校验 `workerId` 为当前 `lease_owner` 且 `epoch` 等于当前 `epoch`：运行状态 `RUNNING` 或 `CANCELLING` 时接收结果（条件更新：`WHERE id=? AND run_id=? AND verdict <> '...已复核锁定...'`，已写入且同 epoch 的重复相同结果幂等跳过；**已有人工复核的行 `reviewed_at IS NOT NULL` 绝不覆盖**）；全部写入在事务中完成并返回 `{ accepted, skipped, runStatus }`；`epoch` 小于当前 `epoch`、或运行已是 `COMPLETED`/`CANCELLED`/`FAILED` → **返回 `409 STALE_EXECUTION_EPOCH` 且数据库一行不改** |
| `POST /internal/v1/executor/runs/{runId}/complete` | `{ workerId, epoch, outcome: "FINISHED"\|"CANCELLED"\|"FAILED", reason? }` | 校验当前 `workerId`+`epoch`（`CANCELLING` 下 `CANCELLED` 也接受）：`FINISHED` 时若仍有 `NOT_RUN`（因部分失败）按口径处理或将未跑置 `INFRA_ERROR`（明确：只有已实际执行或明确判过异常的可离开 `NOT_RUN`，Worker 收尾 `FINISHED` 必须已对所有未跑项给出结果或补写 `NOT_RUN` 原因——**本规格固定：正常 `FINISHED` 时未执行的剩余 `NOT_RUN` 若因运行提前终止则记 `INFRA_ERROR` 理由 `EXECUTION_TERMINATED_BEFORE_RUN`，但用户主动取消导致的 `CANCELLED` 保持 `NOT_RUN` 不动**），再按剩余 `PENDING_REVIEW` 决定 `REVIEW_REQUIRED` 或 `COMPLETED`；`CANCELLED` → 保持未跑 `NOT_RUN` 并置 `CANCELLED`；`FAILED` → 置 `FAILED`；写 `finished_at` 并清空/结束租约；过期 `epoch` 返回 `409 STALE_EXECUTION_EPOCH` 不改库 |

通用约定：所有写接口幂等友好；Worker 内部接口错误同样使用 `application/problem+json`；运行列表按 `created_at DESC, id DESC` 稳定排序，`cursor` 为不透明分页游标。

## 4. 功能需求（FR）

- **FR-001 运行受理与原子冻结**：管理员提交合法组合后，平台在同一事务内写入 `benchmark_runs`（`QUEUED`）并预生成与评测集成员一一对应的 `benchmark_results`（全部 `NOT_RUN`），`frozen_manifest_json` 内嵌模型快照、用例快照、语料修订、运行/评分配置与五元组 `comparisonScope`；此后任何运行操作不得修改 `frozen_manifest_json`。
- **FR-002 准入与用途隔离**：提交时校验发布归属与启用状态、评测集已发布且能力兼容、语料修订与评测集一致、模型快照启用且为 `LOCAL_ENDPOINT`、语料快照目录存在；本批普通运行只受理 `REGRESSION` 评测集并拒绝 `candidateVersion`/`rsiExperimentId`，违规返回对应 `422` 且不产生运行行。
- **FR-003 幂等创建**：同一 `created_by + idempotencyKey` 下，`request_digest` 相同的重试复用原 `runId`（`200`）不新增行；`request_digest` 不同返回 `409 IDEMPOTENCY_CONFLICT`；未提供 `idempotencyKey` 的多次合法提交创建相互独立的运行。
- **FR-004 列表、详情与进度查询**：`GET /benchmark-runs` 支持 `agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`status` 筛选与游标分页，返回模型名称/修订/指纹与五态计数；`GET /benchmark-runs/{id}` 默认返回完整 `caseResults`，`?includeResults=false` 只返回汇总。
- **FR-005 派生指标唯一口径**：`totalCount`、`executedCount`、`decidableCount`（`PASSED + FAILED`）、`passRate`、`coverageRate` 与 `outcomeCounts` 全部由 `benchmark_results` 实时计算；分母为 `0` 时比例返回 `null`，五态计数之和恒等于 `totalCount`。
- **FR-006 Worker 身份与接口隔离**：`/internal/v1/executor/**` 只接受有效 Worker Bearer Token，未配置 Token 默认关闭；Worker Token 调 `/admin/**` 与管理员头调 `/internal/**` 均拒绝；Worker 不直连 MySQL 写业务表；Host 代理只放行 `/benchmark-runs` 等白名单路径，拒绝逃逸到 `/internal/**`。
- **FR-007 租约、代次与防旧结果覆盖**：平台以事务原子完成领取、分配/递增 `epoch` 与 `attempt`、记录 `lease_owner`/`lease_expires_at`；结果与收尾回调只在 `workerId` 匹配且 `epoch` 为当前代次、状态允许时生效；过期 `epoch` 或终态运行的写入返回 `409 STALE_EXECUTION_EPOCH` 且零字段变更。
- **FR-008 断点恢复与失联上限**：心跳续租响应与结果响应捎带运行最新状态（含 `CANCELLING`）；租约过期重领只调度 `NOT_RUN` 用例；重试超过 `maxAttempts`（默认首次 + 2 次重试）后剩余 `NOT_RUN` 用例置 `INFRA_ERROR`（`WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`）并正常收尾，不无限重领。
- **FR-009 取消与部分结果保留**：取消将 `QUEUED` 直接置 `CANCELLED`，将 `RUNNING` 置 `CANCELLING`（Worker 停发新题、回收沙箱、保留已提交结果、未跑保持 `NOT_RUN`，确认或兜底超时后转 `CANCELLED`）；终态重复取消幂等返回 `200` 且不改状态。
- **FR-010 原配置复跑与依赖检查**：复跑复制原冻结清单到新 `runId`（`rerun_of_run_id` 关联原运行，独立 `epoch`/`attempt` 与预生成 `NOT_RUN` 行）；冻结制品、语料快照或镜像缺失返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并列出缺失依赖，不创建新运行。
- **FR-011 规则判分与证据归档**：沙箱在只读语料、禁外网、独立工作卷与模型受控通道条件下执行 DSH；判分只执行确定性规则（`llmJudgeEnabled=false`，调用 LLM 次数为 `0`），按 `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR` 五态分流，`auto_verdict` 记录首次自动判定；证据摘要用 `evidence_json`、大对象上传 S3 并校验 SHA-256，证据接口按归属校验返回原文。
- **FR-012 最小人工复核闭环与前端接入**：`PUT .../results/{resultId}/review` 仅在运行处于 `RUNNING`/`REVIEW_REQUIRED` 时复核 `PENDING_REVIEW` 为 `PASSED`/`FAILED`（其余 `409 INVALID_REVIEW_STATE`，并发仅一次成功），`REVIEW_REQUIRED` 下清零自动转 `COMPLETED`；维护台「评测运行」页签使用真实接口（真实下拉、非终态轮询、五态与 `null` 显示 `—`、证据查看、复核、取消/复跑、刷新恢复），不产生内存假运行且不复制原型代码。

## 5. 数据一致性约束

- `benchmark_runs`：
  - `agent_key` 从 `agent_releases` 推导，`suite_id = benchmarkSuiteId`，`corpus_rev` 与评测集一致，`model_deployment_id` 与清单 `model.modelDeploymentId` 一致，`runtime_profile_digest`/`evaluator_version` 与清单内值一致（`database-design.md` 234 行的受控快照约束）。
  - `frozen_manifest_json` 创建后任何接口（包括 `cancel`、`rerun`、review、Worker 回写）都不得 `UPDATE` 它；自动化测试直接读 MySQL 原始列比对前后哈希验证。
- `benchmark_results`：
  - 创建运行时在同一事务内按评测集 `case_ids` 顺序逐行插入（顺序可用查询按 `case_ids` 顺序重排保证展示顺序一致，或在 `evidence_json`/排序中处理，关键是集合与成员 ID 精确相等），`UNIQUE(run_id, case_id)` 防重复；
  - `auto_verdict` 记录首次自动判定值，人工复核只改 `verdict`/`reviewed_by`/`reviewed_at`/`review_note` 不覆盖 `auto_verdict` 和 `reason`；
  - 软删除列 `deleted_at` 默认 `NULL`，聚合查询显式带 `deleted_at IS NULL`。

## 6. 验收场景

### UC-01 提交运行与幂等、准入校验（API 级）

- **Given** 平台已连真实 MySQL，存在已启用 Agent `paper-agent` 的签名发布 `rel-1`、启用模型快照 `md-1`（`LOCAL_ENDPOINT`）、冻结语料快照目录和已发布 `REGRESSION` 评测集 `suite-v1`（含 3 个 `APPROVED` 用例），执行器尚未启动，
- **When** 管理员调用 `POST /benchmark-runs`（带 `idempotencyKey="k-001"`）两次相同请求，再用同一 `"k-001"` 改 `modelDeploymentId` 提交第三次，并分别尝试：草稿评测集、不兼容 `agent`、错误 `corpusRevisionId`、停用模型、`TRAIN` 用途评测集、带 `candidateVersion` 的请求，
- **Then** 第一次返回 `202` 新 `runId`（状态 `QUEUED`），`benchmark_results` 恰好预生成 3 行 `NOT_RUN`；第二次返回 `200` 同一个 `runId` 且不新增行；第三次返回 `409 IDEMPOTENCY_CONFLICT`；六类非法请求全部返回对应 `422` 且 `benchmark_runs` 无新增脏行。因 Worker 未启动，合法运行停在 `QUEUED`，同时用例与历史查询接口照常可用。

### UC-02 从维护台发起真实沙箱评测并刷新恢复（端到端）

- **Given** 在 WSL 内 Compose 已起 `platform-app`（连真实 MySQL 8.4/Redis/S3）、`benchmark-worker`（或 Worker 进程已连平台）与 `model-stub`（OpenAI 兼容测试桩已登记为 `LOCAL_ENDPOINT` 快照），DSH Web `0.2.2-rc.5` 已加载本插件，用例库中已有包含硬规则通过样例与至少 1 道预期触发 `PENDING_REVIEW` 或指定规则断言的审核通过用例并发布为评测集，
- **When** 管理员在维护台「评测运行」页签打开发起弹窗，选中该评测集、`rel-1` 和该模型部署，点击开始评测；观察列表与详情进度直至运行进入终态，随后按 F5 刷新浏览器，
- **Then** 全程无内存假数据编号；运行状态经历 `QUEUED → RUNNING → (COMPLETED 或 REVIEW_REQUIRED)`；运行列表显示所选模型的展示名称、`modelId`、修订标签；详情显示完整 `caseResults` 与真实计数（`totalCount` 等于评测集成员数，五态计数之和等于 `totalCount`），每条已执行用例都有非空 `reason`、耗时和可点开查看的证据；沙箱日志/证据表明 DSH 在受限 Docker 沙箱内运行（只读 `wiki/read`、无外网），且使用了清单指定的模型快照；刷新页面后所有状态、计数与逐例结果与刷新前完全一致（真实存于 MySQL，证据原文可从 S3 经接口取回且 SHA-256 匹配）。

### UC-03 取消保留部分结果、未跑不扣分母，再按原配置复跑

- **Given** 一个包含较多用例（如 10 题，测试桩设置适当单题延迟使其可中途取消）的运行正在 `RUNNING`，已完成若干题（其中有 `PASSED` 也有 `FAILED`）且剩余部分仍为 `NOT_RUN`，
- **When** 管理员调用取消（在维护台点「取消」），等待进入 `CANCELLED`；随后在维护台点击「按原配置复跑」，
- **Then** 原运行进入 `CANCELLED` 且保留取消前已提交的结果（已提交的 `PASSED`/`FAILED` 数量不减少、不被改写成 `NOT_RUN`），未执行用例保持 `NOT_RUN` 且 `decidableCount` 只统计 `PASSED+FAILED`，`coverageRate` 如实反映未覆盖比例；复跑产生全新 `runId`、`rerunOfRunId` 等于原 `runId`、`frozen_manifest_json` 的模型/评测集/用例快照/运行 profile 与原运行完全一致而 `epoch`/`attempt` 为新运行的独立计数；复跑正常执行完成。
- **复跑依赖失效分支**：若将运行清单依赖的本地语料快照临时移走（或删除测试用镜像标签）后再请求复跑，接口返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并在响应中指明缺失项，不产生 `QUEUED` 僵尸行（测试后恢复环境）。

### UC-04 沙箱故障与用户设备离线不影响他人和判分口径

- **Given** 评测集包含若干正常题，用户本机 DSH 全部离线（根本不启动用户设备插件客户端），且 Worker 对一个注入容器启动失败/超时/OOM 的用例批次执行评测（可通过单独并行启动的故障注入沙箱或独立运行模拟）；
- **When** 两个运行并行执行，其中一个运行内的部分沙箱被故意制造超时/OOM/崩溃，
- **Then** 出故障的用例判为 `INFRA_ERROR` 而非 `FAILED`，`reason` 标明基础设施异常；正常用例继续判为 `PASSED`/`FAILED`，不受并行故障沙箱影响；运行结束时五态计数与 `outcomeCounts` 一致，`passRate` 分母仅为 `PASSED+FAILED`（异常题不计入分母），`coverageRate` 体现异常与未覆盖比例；期间平台用例库、模型目录查询接口 P95 响应正常、无 `5xx`；被测用户设备全程未收到任何任务下发。

### UC-05 Worker 失联重领与过期代次不得覆盖新结果

- **Given** 运行 R 被 Worker-1 以 `epoch=1` 领取并处理中（部分用例已提交），通过测试钩子或暂停 Worker-1 使其停止心跳直至 `lease_expires_at` 过期，
- **When** Worker-2 调用 `claim` 重领该运行（`epoch` 变为 `2`，`attempt` 增加），只领取并回写剩余 `NOT_RUN` 用例得到新结果；随后用 Worker-1 的旧 `epoch=1` 凭证提交迟到结果和 complete 回调；另测连续失联直到超过 `maxAttempts`（默认最多重试 2 次）的场景，
- **Then** Worker-2 不重复执行已由新代次/前一租约确认写入终态的用例（已落库终态保留）；Worker-1 迟到的 `results` 与 `complete` 请求均返回 `409 STALE_EXECUTION_EPOCH`，数据库中的新结果、运行 `epoch` 和状态一个字段都不变；超过最大尝试次数后剩余未跑 `NOT_RUN` 用例转为 `INFRA_ERROR`（`reason` 标明 `WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），不会无限重领。

### UC-06 人工复核闭环与不可变约束

- **Given** 一次运行结束进入 `REVIEW_REQUIRED`，存在 `PENDING_REVIEW` 行（其 `auto_verdict='PENDING_REVIEW'`），以及已有 `PASSED`/`FAILED`/`INFRA_ERROR` 行，
- **When** 管理员：① 对一条 `PASSED` 行调用复核接口；② 对一条 `PENDING_REVIEW` 行提交 `{ verdict: "PASSED", reason: "原文表2条件一致" }`；③ 对同一行再次提交不同判定；④ 复核剩余全部 `PENDING_REVIEW` 行；随后检查该运行 `frozen_manifest_json` 的 SHA-256 与创建时是否一致，
- **Then** ① 返回 `409 INVALID_REVIEW_STATE`；② 成功，该行 `verdict` 变为 `PASSED`、`auto_verdict` 仍为 `PENDING_REVIEW`、`review_note` 与 `reviewed_by`/`reviewed_at` 落库，`decidableCount` 和 `passRate` 即时重算；③ 返回 `409 INVALID_REVIEW_STATE`（并发两个不同复核同时提交时恰有一个成功，另一个 `409`）；④ 最后一条复核提交后运行状态在同一事务内自动变为 `COMPLETED` 并写 `finished_at`；⑤ `frozen_manifest_json` 哈希与创建时完全相同，MySQL 表中仍只有 12 张业务表。

### UC-07 权限与代理边界

- **Given** 平台默认配置（开发身份头开关按测试场景显式控制）与 Worker 令牌 `T_worker`，
- **When** ① 未认证访问 `/api/v1/admin/benchmark-runs`；② 普通用户（非 ADMIN 角色）访问运行列表/提交/复核；③ 仅持 `T_worker`（Bearer）调用 `/api/v1/admin/benchmark-runs`；④ 持管理员身份头调用 `/internal/v1/executor/runs/claim`；⑤ 浏览器请求 `/paper-agent-platform/benchmark-runs` 正常代理而请求 `/paper-agent-platform/internal/...` 或路径穿越形式；⑥ Worker 使用错误 `workerId` 续租或回写别的 Worker 持有的运行，
- **Then** ① `401`、② `403`、③ `401` 或 `403`（拒绝）、④ 拒绝（`401`/`403`）、⑤ `/benchmark-runs` 代理成功而越界路径返回 `404` 且上游平台内部接口未被触达、⑥ 返回 `403 FORBIDDEN` 或 `409`（拒绝操作他人租约，不改数据）。

## 7. 成功标准

- **SC-001（真实入口闭环）**：在 WSL `Ubuntu-24.04` 原生 Docker 环境 + 真实 MySQL 8.4 上，从 DSH Web `0.2.2-rc.5` 维护台真实入口完成「发起运行 → 沙箱做题 → 判分与 S3 证据 → 进度与详情 → 取消/复跑 → 人工复核至 `COMPLETED` → 刷新恢复」全流程，控制台 `0` 报错，结果不依赖浏览器内存。
- **SC-002（判分口径）**：所有接口与详情返回中，`outcomeCounts` 五键之和 `100%` 等于 `totalCount`；`decidableCount == PASSED + FAILED` 恒成立；构造 `decidableCount=0`（全 `INFRA_ERROR` 或全 `NOT_RUN` 已取消）运行时 `passRate` 返回 `null` 且页面显示 `—` 而非 `0%`；正式判分过程 `0` 次调用 LLM-as-Judge。
- **SC-003（自动化与实库）**：在 WSL 内使用持久目录的 JDK 21 + Maven 3.9 执行 `mvn -f services/benchmark-platform/pom.xml verify`，既有测试与新增运行/Worker/判分/迁移测试全部通过；并在 Compose 真实 MySQL 8.4 上执行上述并发领取、过期代次拒绝、唯一约束和 V001/V002→V003 迁移测试（MySQL 专属行为不得只用 H2 代替）。Worker/平台集成测试与插件 `npm run check` + `node --test` 全部通过。
- **SC-004（隔离与故障恢复）**：Worker 进程被强制结束（模拟宕机）后，平台健康检查、用例管理、历史运行和报告查询持续可用（不出现平台容器重启）；重启 Worker 后未过期/已过期租约按规则恢复，最终 `docker ps -a --filter label=paper-agent.sandbox=true` 无残留运行容器，同机其他项目容器（如 `grokcli-2api*`）状态不受影响。
- **SC-005（性能与响应不卡死）**：在 10 个并发运行排队、20 个沙箱用例并发推进的负载下，平台运行列表与详情查询接口（`includeResults=false`）在 20 个并发管理员查询下 P95 ≤ 1 秒、5xx 为 `0`（参考 SRS 7.1 线上/离线隔离要求；小规模内测可用代表性并发测试代替全量 100 账号压测，全量 7.4 容量验收留后续统一执行并在验收记录注明实际并发数）。

## 8. 假设、依赖与待定实施项（不阻塞规格确认）

- **默认假设（实施 plan 时按此细化，除非用户另有指定）**：
  1. 运行协调字段采用 `V003__benchmark_run_coordination.sql` 增量加列方案（不新增表、不改 `frozen_manifest_json`），保持 12 张业务表口径；交付归并时同步更新 `docs/design/database-design.md` §4.7 与 §7 的说明。
  2. `benchmark-worker` 与 `platform-app` 同属 `services/benchmark-platform` 工程下的独立模块/进程（具体 Maven 模块或独立服务形态在 plan 确定），通过 `/internal/v1/executor/**` HTTP 与平台解耦，Worker 不直连 MySQL；大证据对象由 Worker 直传 S3、元数据经平台写入 MySQL。
  3. 人工复核的最小接口与详情弹窗复核按钮提前在本批交付，以保证 `REVIEW_REQUIRED → COMPLETED` 闭环；完整报告、基线与对照图表留给 R17/R18，不在本批提前宣称完成。
  4. 常规运行 `POST /benchmark-runs` 本批只受理 `purpose='REGRESSION'` 评测集与 `LOCAL_ENDPOINT` 模型快照；RSI 用途评测集留待 R04–R06 由实验执行链以 `RSI_*` `run_purpose` 使用同一沙箱与 Worker 执行能力。
- **WSL 环境与安全基线**：执行环境为 WSL `Ubuntu-24.04` 原生 Docker（snap `29.10.0`、Compose `v5.7.2`、cgroup v2）与 WSL 持久目录 JDK 21/Maven 3.9。Compose 项目名固定 `paper-agent-bench`，平台宿主端口默认 `127.0.0.1:18080`，MySQL 宿主映射可选 `127.0.0.1:13306:3306`，Worker/模型测试桩/relay 的内部通信全部在 Compose 与沙箱内部网络中完成，不占宿主机 `3000`、`5432` 等已用端口。日志与接口错误信息不打印模型 API Key、S3 Secret 或 Worker Token；开发身份头仅在显式开启 `PAPER_AGENT_DEV_HEADER_AUTH=true` 的本机联调配置中生效。
