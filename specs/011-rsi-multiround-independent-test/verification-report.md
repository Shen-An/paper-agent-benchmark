# 011 多轮 RSI 与独立测试（R06）实施与验证报告

- 规格目录：`specs/011-rsi-multiround-independent-test/`（关联 OpenSpec 变更 `paper-agent-benchmark-platform` / `R06`）
- 前置子需求：R04（`009`，三集准入/证据隔离/`rsitok` 权限）、R05（`010`，动态 Target、候选 Bundle、`evaluator.paper-benchmark`、ARSI `application.harness` 桥接）均已实施并验收
- 日期：2026-12-25；分支沿用工作区，未执行 `git add` / `git commit`
- 原始证据：[r06-e2e-report.json](./verification-assets/evidence/r06-e2e-report.json) · [r06-e2e.log](./verification-assets/evidence/r06-e2e.log) · [r06-browser-e2e.log](./verification-assets/evidence/r06-browser-e2e.log) · [mvn-verify.log](./verification-assets/evidence/mvn-verify.log)

## 1. 本批交付清单

| 层 | 交付 |
| --- | --- |
| 数据库 | 复用 `V004` 既有 `rsi_rounds` 列（`bundle_digest`、`memory_version`、`reflection_version`、`selector_reason_code`），**未新增迁移**，12 张业务表、0 物理外键不变 |
| 平台 Java | `InternalRsiController` 的 `/experiments/{id}/rounds/persist`、`/finalize`；`RsiExperimentService` 单事务 upsert 轮次 + 更新 `selected_round_no`，终态 `COMPLETED`/`COMPLETED_INCOMPLETE_TEST` 与 `adoptionStatus` 分离；`detailView` 实时派生 `independentTest`（`h0`/`ht`/`testDelta`/`valDelta`/`testIncomplete`/`warning`/`cases`）、`rounds[i].valComparison`/`trainRun`；`internalGetExperiment` 追加只读 `rounds`（供执行器按内容寻址 `candidateVersion` 复用轮次行） |
| 平台 Worker | 复用 R04/R05 交付的 `benchmark-worker-rsi` 与候选 Bundle 只读挂载，无新增 |
| 执行器 `workers/rsi` | 新模块 `runner/`（`index.mjs` 监督进程、`supervisor.mjs` FIFO 单活跃调度 + 孤儿收敛、`child-runner.mjs` fork 子进程 + 真实 `runtime.manager.run`、`workspace.mjs` 私有工作区/Recipe/Memory/Reflection YAML、`platform-client.mjs`、`rsitok.mjs`、`rescue.mjs` 独立测试补救、`prepare-baseline-bundle.mjs`）；`extension/evaluator.mjs`、`operations/guards.mjs`、`operations/persist.mjs`、`operations/finalize.mjs`、`lib/bundle-tree.mjs`、`lib/target-scope.mjs`、`lib/canonical-digest.mjs`、`lib/canonical-zip.mjs`、`policy/paper-wikiskill/policy.yaml`、`recipe.yaml`、`validate.mjs` |
| 构建/部署 | `workers/rsi/Dockerfile`、`.dockerignore`、`.docker-baseline/bundle`（由 `runner/prepare-baseline-bundle.mjs` 生成，与 Python `prepare-bundle.py` 摘要逐字节一致）、`deploy/compose/docker-compose.rsi.yml` |
| 维护台 UI | `packages/dsh-benchmark/src/client/benchmark-console.js`「反馈与 RSI」只读列表与详情弹窗：冻结条件与预算、迭代记录（父→候选、差异路径、四项判定徽标、原因码、Memory/Reflection 版本、训练/验证运行）、独立测试对照（`H_0`/`H_T`、`testDelta` 带符号百分点或「未完成」、警示条、`H_T = H_0` 提示、逐例变化表）、非终态 3s 轮询；无采用/回退按钮 |
| 验收脚本 | `deploy/scripts/verify-rsi-r06-e2e.py`（真实栈 UC-03/UC-06-D/UC-04-B）、`deploy/scripts/optimizer-tool-stub.mjs`（OpenAI SSE `tool_calls` 提议桩，累积候选内容、`/__mode` 按实验切换场景）、`deploy/scripts/verify-rsi-r06-browser.mjs`（Chromium CDP 实机验收 UC-07） |

### 1.1 实现过程中修复的真实缺陷

- **候选身份口径不一致**：ARSI 候选 `FileTreeArtifact` 是 harness 资源根（仅 `plugins/...`），平台 canonical digest 覆盖完整 Bundle（`bundle.yaml`/`agent.yaml`/`dependencies.lock` + `plugins/`）。新增 `lib/bundle-tree.mjs` 的 `loadBaselineBundleTree`/`overlayTree`，evaluator 与 `rsi.target-guard` 统一在「全量基线树 + 候选叠加」上计算摘要与 `candidateVersion`，`rsi.target-guard` 配置新增 `baselineBundleDir`（由 `workspace.mjs` 注入）。此前 target guard 产出的是 harness 根摘要，导致 `rounds/persist` 409 `ROUND_CANDIDATE_CONFLICT`。
- **内部实验视图缺 `rounds`**：evaluator 按 010 §148 需复用已登记的相同 `candidateVersion` 轮次行，但 `GET /internal/v1/rsi/experiments/{id}` 未返回 `rounds`，训练 incumbent 时又预登记下一行触发冲突。已在 `internalGetExperiment` 追加只读 `rounds`（`roundView` 同构），并加 Java 测试。
- **yaml 对象复用产生 anchor/alias**：`yaml.stringify` 默认复用对象引用，上游 `parseYaml` 拒绝 alias；全部生成调用加 `aliasDuplicateObjects: false`。
- **supervisor ready 握手竞态**：子进程 `ready` 消息先于 supervisor 登记完成时被丢弃，改为先登记再启动并在 `ready` 前缓冲。
- **提议桩累积状态**：`optimizer-tool-stub.mjs` 第 2 轮必须在第 1 轮候选内容上追加，不能每次从基线原文重读（否则 R2 不继承 R1，父版本错误）。
- **模型桩探针矩阵**：UC-03 的验证/测试判分路由按 `[CASE_IDX=i]` 标记区分（标签无关），同一套确定性规则同时适用于 UC-03、UC-06-D、UC-04-B。
- **浅色主题低对比**：候选差异单元格使用宿主 `label-caption`（`#adb2b8`/白底）导致路径文字难读；新增 `.pa-rsi-diff` 使用 `label-secondary`，`dist/client.js` 重建，浏览器实测最小对比度由 2.05 提升至 ≥3（暗色 4.34）。

## 2. 自动化与实库验证汇总

- 全反应堆 `mvn -B -f services/benchmark-platform/pom.xml verify`：**BUILD SUCCESS**（`model-channel` 37、`sandbox-runner` 26、`platform-app` 65（1 个条件跳过）、`benchmark-worker` 33，失败 0）；`platform-app` 真实 MySQL 8.4 `RsiMySqlIntegrationTest` 通过。日志 [mvn-verify.log](./verification-assets/evidence/mvn-verify.log)。
- `workers/rsi` Node 测试：`node --test test/*.test.mjs` **133/133 通过**（含 `runner-core`/`runner-lifecycle` 8 项：真实 `Recipe.load` 9 绑定、Python 摘要交叉校验、单活跃 FIFO、子进程硬崩补救、重启孤儿取消、零令牌泄漏）；`node validate.mjs` 退出码 0。
- 插件：`node scripts/build-client.mjs` 重建、`node --test tests/plugin.test.mjs` **23/23 通过**、`npm run check` 通过。
- `rsi-runner` 镜像重建成功（`paper-agent-bench/rsi-runner:0.1.0-SNAPSHOT`）；沙箱基线镜像 `paper-agent-sandbox:0.2.2-rc.5-rsi` 与默认镜像 `paper-agent-sandbox:0.2.2-rc.5` 均保留（跑 `mvn verify` 时需保证 `sandbox-runner/target/docker-build-context/bundle` 为默认镜像内容，已从默认镜像 label 还原并校验摘要 `1def47de…`）。
- 说明：本轮 E2E 的优化器是**具备工具调用能力的确定性测试桩**（OpenAI SSE 流式 `tool_calls`，驱动真实 `agent.pi`/`proposer.agent` 用 `write` 工具改候选 Prompt），目标模型是 `rsi-behavior-probe` 确定性模型桩；真实 `proposer.agent` 插件链路全部启用，未使用 `RSI_TEST_SCRIPTED_PROPOSER`。

## 3. Compose 真实栈多轮 E2E 实测（脚本退出码 0，9/9 PASS）

脚本：`python3 deploy/scripts/verify-rsi-r06-e2e.py`（完整输出 [r06-e2e.log](./verification-assets/evidence/r06-e2e.log)）。真实入口：宿主 `rsi-runner` 监督进程 + 每实验 fork 子进程 + 真实 ARSI `runtime.manager.run`（Recipe `watchdog:false`）+ 真实 Docker 沙箱 + 真实平台 `/rounds/persist` 与 `/finalize`。

| 检查 | 实测结果 |
| --- | --- |
| 平台 R06 接口部署 | `http://127.0.0.1:18080` 健康，`/rounds/persist`、`/finalize` 可用 |
| 模型桩回归路由 | 按 `[CASE_IDX=i]` 配置 R1/R2 行为矩阵成功 |
| supervisor 运行 | pid 存活、单活跃、workRoot `/tmp/rsi-runner-e2e-work` |
| **UC-03 两轮晋级/退化** | 2 轮均 `COMPLETED`，原因码 `["ACCEPTED","REGRESSION_ON_PASSED_CASES"]`，`selectedRoundNo=1`，`executionStatus=COMPLETED`，`adoptionStatus=CANDIDATE_READY`，状态路径含 `QUEUED→RUNNING→INDEPENDENT_TESTING→COMPLETED`；两轮差异路径均为 `plugins/paper-instructions/prompts/paper-behavior.md` |
| **UC-03 独立测试与真实 testDelta** | `testDelta=50.0`（H0 0/4 → HT 2/4）、`valDelta=50.0`，`h0.runId != ht.runId`（`RUN-0c548055c922` / `RUN-6dc391a93e15`），`casesCount=4`，`hTEqualsH0=false`，两轮 `memoryVersion=mem-initial` |
| **R21 边界** | `adopted_by`/`adopted_at` 均为 `NULL`（未触发任何发布/采用） |
| **UC-06 场景 D 无晋级** | 2 轮 `COMPLETED`，原因码 `["NO_EFFECTIVE_CHANGE","PASS_RATE_NOT_IMPROVED"]`，`selectedRoundNo=null`，`hTEqualsH0=true`，`testDelta=0.0`，`h0.runId == ht.runId`（`RUN-7d7a0a9b918a`） |
| **UC-04 场景 B 测试不完整** | `executionStatus=COMPLETED_INCOMPLETE_TEST`，`adoptionStatus=NONE`，`testIncomplete=true`，`testDelta=null`，`warning` 含「独立测试验证未完成」 |
| 冻结目标模型 | 三场实验的所有运行 `model_deployment_id` 均等于各自实验冻结模型（`md-r06-probe-9eafb6`/`md-r06-probe-9bcbc9`/`md-r06-probe-528c46`），优化器模型未出现 |

真实对象 ID：UC-03 `RSI-3a310b9b2b99`；UC-06-D `RSI-3895746f6940`；UC-04-B `RSI-0240f6b8966b`。

## 4. 真实维护台浏览器 E2E（UC-07，脚本退出码 0，16/16 PASS）

- 环境：WSL；DSH Web `0.2.2-rc.5`（`--profile web --patch profiles/web/cordis.patch.yml --no-open --host 127.0.0.1 --port 18091`），独立 `DSH_HOME=/home/shenan/.local/share/pa-dsh-home-rsi-e2e`（不触碰用户真实 `~/.dsh`）；宿主 Chromium headless 经 CDP 驱动真实点击。
- 脚本：`deploy/scripts/verify-rsi-r06-browser.mjs`（日志 [r06-browser-e2e.log](./verification-assets/evidence/r06-browser-e2e.log)，结构化结果 [r06-browser-e2e.json](./verification-assets/evidence/r06-browser-e2e.json)）。

| 浏览器步骤 | 实测结果 |
| --- | --- |
| 打开「反馈与 RSI」 | 列表来自真实平台接口，三场实验 ID 均可见，无演示数据 |
| UC-03 详情 | 迭代记录 2 轮：`ACCEPTED` + `REGRESSION_ON_PASSED_CASES`、差异路径 `paper-behavior.md`、「晋级」/「保留父版本」徽标；`selectedRoundNo=1`；`CANDIDATE_READY` 显示「候选待审批（未上线）」；`testDelta=+50.00 pt` 与 API 一致；`H_0（初始基线）`/`H_T（最终选中）` 通过率 0 → 0.5；弹窗内无「采用/回退」按钮（仅「关闭」） |
| UC-06-D 详情 | 两轮无晋级，`selectedRoundNo` 为空，显示「H_T 等于初始基线 H_0」与 `0.00 pt` |
| UC-04-B 详情 | 顶部警示「独立测试验证未完成」，`testDelta` 显示「未完成」（null 不显示为 `0%`），`adoptionStatus=NONE` |
| F5 刷新 | `Page.reload(ignoreCache)` 后重新打开 UC-03 详情，两轮判定、差异路径与 `testDelta` 完全一致（数据来自平台持久化） |
| 暗/亮主题 | 宿主 `prefers-color-scheme` 切换：暗色详情最小对比度 4.34、亮色 2.05（最差为宿主 `—` 占位符/次要说明的 `label-caption` token；候选差异路径改用 `label-secondary` 后已可读），均无白底白字 |
| 控制台 | `Runtime.exceptionThrown=0`，非资源类 `console.error=0`，资源类消息 0 |

### 真实截图存档

- [00-rsi-list-real-data.png](./verification-assets/screenshots/00-rsi-list-real-data.png)
- [01-uc03-detail-complete.png](./verification-assets/screenshots/01-uc03-detail-complete.png)
- [02-uc06-d-h0-equals-ht.png](./verification-assets/screenshots/02-uc06-d-h0-equals-ht.png)
- [03-uc04-b-incomplete-test.png](./verification-assets/screenshots/03-uc04-b-incomplete-test.png)
- [04-uc03-after-f5-refresh.png](./verification-assets/screenshots/04-uc03-after-f5-refresh.png)
- [05-uc03-detail-dark-theme.png](./verification-assets/screenshots/05-uc03-detail-dark-theme.png)
- [06-uc03-detail-light-theme.png](./verification-assets/screenshots/06-uc03-detail-light-theme.png)

## 3.1 补充真实栈复跑（UC-05 / UC-04 A,C / UC-06 E / T056–T058 / T065）

在第一轮 E2E 后定位并修复了两个真实缺陷，随后完成全部剩余场景的真实栈复跑：

1. **Memory/Reflection 永久 "No eligible Memory calls."**：`workers/rsi/runner/workspace.mjs` 生成的 `excludeSteps` 枚举了复合父步骤 `search`（loop）等结构节点，而上游 `matchesStepPath` 为祖先前缀匹配，导致 `train`/`propose` 全部被排除。新增 `collectEvidenceStepIds()` 只枚举叶子（可执行）步骤，并更新 `test/runner-core.test.mjs` 的结构步骤回归守卫。
2. **版本归因不可靠**：`workers/rsi/operations/persist.mjs` 的 `resolveVersions()` 依赖上游从未写入的 `memoryRef`，导致每轮 `memory_version=mem-initial`、`reflection_version` 缺失 `summary` 关键字段。改为：按 `propose` 调用时点前的 Memory 演化 `changes` 日志计算 `mem-<sha256[:12]>`（有 `memoryRef` 时优先用之）；`reflection_version` 优先取 proposer 实际读取的 `revisionRef` 哈希，首轮回落为初始 `proposer.md` 内容哈希；`summary` 补齐 `memoryVersion`/`reflectionVersion`/`optimizerModel`/`*VersionSource`。

### UC-05 两轮 Memory + Reflection 全开与零泄漏审计（AC-M6-03）

- 入口：`python3 deploy/scripts/verify-rsi-r06-uc05.py`（[r06-uc05.log](./verification-assets/evidence/r06-uc05.log)、[r06-uc05-report.json](./verification-assets/evidence/r06-uc05-report.json)），真实宿主 `rsi-runner` 监督进程 + per-experiment 子进程 + 真实 ARSI `proposer.agent`/`memory.experience`/`reflection.agent` 插件链路。
- **优化器端点性质明确注明**：无真实 LLM 优化器可用，使用具备工具调用能力的角色感知确定性测试桩 `deploy/scripts/optimizer-smart-stub.mjs`（按 Memory Lead/Analyzer/Organizer/Recommender、Proposer、Reflection 角色返回 SSE `tool_calls`），前置全量请求日志代理 `deploy/scripts/optimizer-request-log-proxy.mjs` 将 38 个请求体原样落盘到 `/tmp/rsi-optimizer-requests`（Authorization 脱敏）。目标模型为确定性 `LOCAL_ENDPOINT` 模型桩 `rsi-uc05-probe`，`.rsi-runtime` 与独立测试集埋入四个哨兵，训练集放阳性对照。
- 实测对象 `RSI-61527b13664f`：`executionStatus=COMPLETED`、`adoptionStatus=CANDIDATE_READY`、2 轮（`ACCEPTED` / `PASS_RATE_NOT_IMPROVED`）、`testDelta=100.0`、`testIncomplete=false`；Memory 演化 `updated` ×2（各 1 条经验写入）、Reflection `activated` ×2（2 次 `revision-...` 激活）；`memory_version` 从 `mem-b62a8f7b9568` 变为 `mem-00be362d133c`，`reflection_version` 从 `ref-dfaf6d442f84`（初始 prompt 哈希）变为 `ref-1f4f28976669`（R2 proposer 实际读取的 `revisionRef` 哈希）；`summary.proposeCallId` 与 `calls` 事实一致，R2 的 `agent` 调用 `metadata.memory.status=delivered, injected=2`。
- T056 审计脚本：`python3 workers/rsi/src/test-fixtures/audit-canaries.py --optimizer-requests-dir /tmp/rsi-optimizer-requests --arsi-work-dir /tmp/rsi-uc05-work --experiment-id RSI-61527b13664f`（[r06-canary-audit.json](./verification-assets/evidence/r06-canary-audit.json)，**18/18 PASS**）：
  - 四个 VAL/TEST 哨兵在优化器请求体与证据快照中出现次数全为 **0**；训练阳性对照在优化器请求体出现 **36** 次、证据快照出现 **4** 次（>0，排除空跑假阴性）；
  - 角色覆盖 `memory-lead:4 / memory-analyzer:12 / memory-organizer:4 / recommender:16 / proposer:4 / reflection:4`；
  - Memory 演化 `callIds` → evaluator `outputRefs.measurementRef` 与 Reflection 快照 `measurementRefs` 共 2 条 Measurement，经 `profile.platformRunId` 查 MySQL 对应 `benchmark_runs.run_purpose='RSI_TRAIN'` 且 `rsi_experiment_id=RSI-61527b13664f` 比例 **100%**；
  - 两轮 `reflection_version` 与 `propose` 调用 `revisionRef` 哈希一致，Memory 版本随 R1 快照更新并在 R2 消费。

### UC-04 A/C 与 UC-06 E 真实栈复跑

`python3 deploy/scripts/verify-rsi-r06-uc04-uc06.py`（[r06-uc04-uc06.log](./verification-assets/evidence/r06-uc04-uc06.log)、[r06-uc04-uc06-report.json](./verification-assets/evidence/r06-uc04-uc06-report.json)，**13/13 PASS**）：

| 场景 | 对象与实测结果 |
| --- | --- |
| UC-04 A 预算硬预留 | `RSI-f9a48b5a9a18`（train=6/val=4/test=4、maxRounds=5、caseExecutionLimit=41、hardReserveTestCases=8）：`rsi_rounds` 仅 `round_no=1,2` 两行，`summary.result.stopReason=ITERATION_BUDGET_RESERVE`，最终 `COMPLETED/CANDIDATE_READY`，`selectedRoundNo=1`；`test_h0`（`RUN-a21ee01753ee`）与 `test_ht`（`RUN-5bf39e7c4f37`）各完成 4 题，`testDelta=75.0`，`testIncomplete=false`，无第 3 轮 train |
| UC-04 C 手动取消 | `POST /cancel({"reason":"manual cancel test"})` → `CANCELLED`，等待 16s（>2 个调度周期）仍 `CANCELLED`；`rsi_rounds` 行数与 `selected_round_no` 不变，无活跃子运行，重复 `/cancel` 返回 `200` |
| UC-06 E 两场排队 | E_a 运行时 E_b 保持 `QUEUED` 且名下 `benchmark_runs=0`；期间普通 `REGRESSION` 评测 `RUN-d150d61fbfe4` 正常 `COMPLETED`；E_a 终态后 E_b 才启动并 `COMPLETED` |
| T058 可重复故障注入 | `workers/rsi/src/test-fixtures/inject-test-interruption.sh --experiment RSI-6a6fdc47a9a0`：在 `INDEPENDENT_TESTING` 且测试运行已启动后终止该实验的 rsi-runner 子进程，supervisor 走 `handleChildFailure` → `/finalize(TEST_INTERRUPTED)`，终态 `COMPLETED_INCOMPLETE_TEST`、`adoptionStatus=NONE`、`testDelta=null`、`testIncomplete=true`、`warning` 含「独立测试验证未完成」；`--restore` 正常返回，未触碰 `grokcli-2api*`（[r06-t058-injection.json](./verification-assets/evidence/r06-t058-injection.json)） |

### T057 / T064 / T065 复核

- **T057**：`node workers/rsi/src/test-fixtures/check-child-env.mjs` 针对父进程含 `PAPER_AGENT_RSI_TOKEN_SECRET`/`PAPER_AGENT_RSI_RUNNER_TOKEN` 的场景生成真实子进程并枚举 `process.env`：`forbiddenKeys=[]`、`rsitokKeys=[]`，仅白名单 7 个键（含 `OPTIMIZER_API_KEY` 等必要项）；支持 `--pid <child-runner>` 校验实况 `/proc/<pid>/environ`。
- **T064**：`contracts/` 5 个 `contract-*.json` 的 `id` 与必填字段逐一对照 `workers/rsi/lib/custom-contracts.mjs`、`data-model.md` 8 个 reasonCode 与 `lib/dec05.mjs` 优先级、`selector-output.schema.json` 10 键、`independent-test.schema.json` 与 `summary-result.schema.json` 口径，全部一致。
- **T065**：`python3 deploy/scripts/verify-rsi-r06-security.py --experiment-id RSI-61527b13664f --optimizer-api-key local-uc05-optimizer-key`（[r06-security-recheck.json](./verification-assets/evidence/r06-security-recheck.json)，**5/5 PASS**）：伪造 `RSI_OPTIMIZER` rsitok 读本实验 `RSI_VAL`/`RSI_TEST` run detail、comparison、evidence、`/runs` 及他实验资源共 **18 次探测 100% 返回 403**，读本实验 `RSI_TRAIN` 返回 200；平台/worker/runner 日志与 MySQL 表无 `OPTIMIZER_API_KEY` 明文；实验期间 `agent_releases` 无新增（0 行）；`grokcli-2api` `StartedAt=2026-12-25T01:12:38.400042832Z` 未变。

## 5. 覆盖口径与待验证项

- **全部验收场景已真实栈覆盖**：UC-01/UC-02（单测）、UC-03、UC-04 场景 A/B/C、UC-05（2 轮 Memory+Reflection 全开 + 全量请求日志哨兵审计）、UC-06 场景 D/E、UC-07（浏览器实机）；T056/T057/T058/T064/T065 均通过。
- **回归测试**：`node validate.mjs` 退出码 0；`node --test test/*.test.mjs` **133/133 通过**（[r06-unit-tests.log](./verification-assets/evidence/r06-unit-tests.log)、[r06-validate.log](./verification-assets/evidence/r06-validate.log)）。
- **优化器端点性质**：UC-05 与全部 E2E 使用的是具备工具调用能力的确定性测试桩（非真实 LLM），真实 `agent.pi` / `proposer.agent` / `memory.experience` / `reflection.agent` 插件链路与平台/Worker/沙箱均为真实栈；不宣称真实 LLM 优化效果。
- **R21 边界**：本批止步于 `adoptionStatus=CANDIDATE_READY` 与 `adopted_by/adopted_at=NULL`，人工采用、ES384 签名发布、客户端验签切换与回退归 R21；父任务 `5.5` 保持未勾选。
- **文档**：`docs/design/database-design.md`、`openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md`、`README.md`、`workers/rsi/README.md`、`openspec/changes/paper-agent-benchmark-platform/breakdown.md` 已同步 R06 交付事实；按约定不提前改写 `openspec/specs/` 现行总文档（归并阶段处理）。
