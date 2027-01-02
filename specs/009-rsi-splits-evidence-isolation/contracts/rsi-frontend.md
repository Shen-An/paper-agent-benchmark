# Contract · 维护台代理与「反馈与 RSI」只读接入

**Feature**: R04（`specs/009-rsi-splits-evidence-isolation`）
**Canonical 约束**: [spec.md](../spec.md) §2.1（维护台插件代理与「反馈与 RSI」去假数据）、§6 UC-06；[research.md](../research.md) D14、D16；响应字段见 [rsi-admin-api.md](./rsi-admin-api.md)
**相关实现（落盘目标）**: `packages/dsh-benchmark/index.js`、`src/client/benchmark-data.js`、`src/client/benchmark-console.js`、`tests/plugin.test.mjs`、`dist/client.js`（`npm run build` 重生成）

## 1. Host 代理（`packages/dsh-benchmark/index.js`）

- `PLATFORM_PROXY_PATHS` 追加 `'/rsi-experiments'`（完整：`['/benchmark-cases','/benchmark-suites','/agents','/model-deployments','/benchmark-runs','/rsi-experiments']`）。
- 沿用 `allowedProxyPath(pathname)`：先拒绝含 `..`、`\`、`%2e`、`%2f`、`%5c` 的路径（404），再按白名单前缀匹配；转发目标 `${baseUrl}/api/v1/admin${suffix}${search}`，Host 注入 `devAdminUser`/`devAdminRole`（管理员头），浏览器不持有管理员头。
- **不代理** `/internal/v1/rsi/**`、`/internal/v1/executor/**`；对 `/paper-agent-platform/internal/v1/rsi/...` 与任何穿越变体返回 `404`，上游 `fetchImpl` 调用次数为 0。
- 允许的示例：`GET /paper-agent-platform/rsi-experiments?limit=200&executionStatus=QUEUED` → `GET ${baseUrl}/api/v1/admin/rsi-experiments?limit=200&executionStatus=QUEUED`；`GET /paper-agent-platform/rsi-experiments/RSI-0123456789ab` → `GET ${baseUrl}/api/v1/admin/rsi-experiments/RSI-0123456789ab`；`POST .../rsi-experiments/RSI-.../cancel` 原样转发 body。
- `connection.requestRejection` 检查、1 MiB body 限制、`cache-control: no-store`、`PLATFORM_PROXY_DISABLED`/`PLATFORM_UNAVAILABLE` 行为不变。

## 2. 数据适配（`src/client/benchmark-data.js`）

新增纯函数（不依赖 React/DOM，可在 `node --test` 直接单测）：

| 函数 | 行为 |
| --- | --- |
| `adaptPlatformRsiExperiment(raw)` | 映射 API `RsiExperimentView`：`id`（兼容 `expId` 仅作旧键回退，不生成假 ID）、`agentKey`、`baseReleaseId`、`targetModelDeploymentId`、`runtimeProfileDigest`、`evaluatorVersion`、`policyId`、`targetScope`（对象；若为字符串则 `JSON.parse` 兜底）、`budget`（对象）、`trainSuiteId`、`valSuiteId`、`testSuiteId`、`selectedRoundNo`（`null` 保留）、`executionStatus`、`adoptionStatus`、`status`（`adoptionStatus === 'NONE' ? executionStatus : adoptionStatus`，若后端已给 `status` 则优先用后端值）、`optimizerResource`、`summary`（对象或 `null`）、`rounds`（数组，逐项映射 `roundNo/status/parentVersion/candidateVersion/bundleDigest/candidateDiff/selectorReason/summary/memoryVersion/reflectionVersion/selectorReasonCode`）、`selectedCandidate`（对象或 `null`）、`createdAt`、`updatedAt`、`createdBy` |
| `adaptPlatformRsiRound(raw)` | 轮次字段映射；`candidateDiff`/`summary` 若为字符串 JSON 则解析，解析失败保留原字符串 |
| `isActiveRsiStatus(s)` | `QUEUED`/`RUNNING`/`INDEPENDENT_TESTING`/`CANCELLING` → true；其余（终态）→ false |
| `formatRsiStatus(s)` | 9 态中文/英文可读标签（如 `QUEUED→排队中`、`RUNNING→运行中`、`INDEPENDENT_TESTING→独立测试中`、`COMPLETED→已完成`、`COMPLETED_INCOMPLETE_TEST→已完成（独立测试不完整）`、`BUDGET_EXHAUSTED→预算耗尽`、`CANCELLING→取消中`、`CANCELLED→已取消`、`FAILED→失败`），未知值原样返回；保留 API 值在 `data-*`/`value` 中 |
| `formatRsiAdoptionStatus(s)` | `NONE→未采用`（其余预留标签）；未知值原样返回 |
| `formatRsiTargetScope(scope)` | 把 `{prompt, skills}` 格式化为只读文本（如 `Prompt + citation-check`），不修改数据 |

- 保留 `INITIAL_RSI_EXPERIMENTS` 导出（避免破坏其它 import），但**维护台初始状态不再使用它**；`seedDemoData` 只影响既有演示数据（agents/cases/suites/baselines/feedbacks），不影响 RSI 列表。

## 3. 维护台状态与副作用（`src/client/benchmark-console.js`）

- 删除 `INITIAL_RSI_EXPERIMENTS` 的 import 与所有引用。
- 状态：
  - `const [rsiList, setRsiList] = usePersistedState(store, 'rsiList', () => [])`（初始恒为空数组，不再取假数据）。
  - 新增 `rsiError`（string，默认 `''`）、`rsiDetail`（object|null，默认 `null`）、`rsiLoading`（boolean，默认 `false`）。
  - `modal` 复用 `{ type: 'rsi', expId }`（详情弹窗仍按 `expId` 找 `rsiList` 项或 `rsiDetail`）。
- 函数：
  - `loadRsiExperiments()`：`setRsiLoading(true)`；`const page = await platformRequest('/paper-agent-platform/rsi-experiments?limit=200')`；`setRsiList((page?.items || []).map(adaptPlatformRsiExperiment))`；`setRsiError('')`；catch → `setRsiError(formatPlatformError(error))`（显示后端 `code`/`detail`，不抛到控制台导致 unhandled rejection）；finally `setRsiLoading(false)`。**失败时保留 `rsiList` 为空数组/上次成功数据，不回退到假数据**。
  - `loadRsiDetail(id)`：`const detail = await platformRequest('/paper-agent-platform/rsi-experiments/' + encodeURIComponent(id))`；`setRsiDetail(adaptPlatformRsiExperiment(detail))`；catch → `setRsiError(formatPlatformError(error))`。成功时同步更新 `rsiList` 中对应项。
  - `loadRuns(query = '')`：改为固定 `platformRequest('/paper-agent-platform/benchmark-runs?limit=200&runPurpose=REGRESSION' + (query ? '&' + query : ''))`（列表与弹窗只取常规回归运行）。
  - 删除 `handleRsiAdopt`、`handleRsiRollback`、`handleStartRsi`（不再伪造 `agents.activeRelease`、不再生成 `RSI-1xx`）。
  - 保留 `handleConvertFeedback`/`handleIgnoreFeedback` 与反馈审核卡片不变（R14/R19 范围）。
- 副作用（`useEffect`）：
  - `activeTab === 'rsi'` 时进入即 `loadRsiExperiments()`；当 `rsiList` 中存在 `isActiveRsiStatus(executionStatus)` 的实验，或 `modal?.type === 'rsi'` 且 `rsiDetail`/对应项为非终态时，建立 `setInterval(() => { loadRsiExperiments(); if (modalRsiId) loadRsiDetail(modalRsiId) }, 3000)`；依赖 `[activeTab, rsiActive, modalRsiId]`；cleanup `clearInterval`（切离页签/卸载/终态后停止）。不得与「评测运行」页签的轮询 timer 冲突（各自独立 effect/cleanup）。
  - 打开 RSI 详情弹窗时若 `rsiDetail?.id !== modal.expId` 调 `loadRsiDetail(modal.expId)`；关闭时清 `rsiDetail`。
  - `refreshPlatformData()` 保持调用 `loadRuns()`（已带 `runPurpose=REGRESSION`）；不因 RSI 加载失败把整体 `platformStatus` 置为 `unavailable`（RSI 错误单独显示在 RSI 页签）。

## 4. 只读 UI 契约（`renderRsi()` 与 `modal.type === 'rsi'`）

- 页面标题/副标题保留「反馈与 RSI」；**不渲染**「采用候选」「回退基线」「回退至基线」按钮，**不渲染** `data-rsi-adopt`、`data-rsi-rollback`、`data-action="start-rsi"` 的假操作（若保留「发起新 RSI 实验」入口，仅打开只读说明弹窗：「本批页面不提供本地假创建，发起实验通过管理员 API `POST /api/v1/admin/rsi-experiments` 完成」，不得写 `rsiList`）。
- 列表（`data-benchmark-page="rsi"` 内，沿用 `pa-card`/`pa-table`/`pa-badge` 与 `--dsw-*` 主题）：
  - 列：实验（`exp.id`，等宽）、方法（`exp.policyId`）、三套评测集（`exp.trainSuiteId` / `exp.valSuiteId` / `exp.testSuiteId`）、执行状态（`formatRsiStatus(exp.executionStatus)`，`data-rsi-status` 保留 API 值）、采用状态（`formatRsiAdoptionStatus(exp.adoptionStatus)`）、选中轮次（`exp.selectedRoundNo ?? '—'`）、轮次数（`exp.rounds.length`）、操作（「详情」按钮 → `setModal({ type: 'rsi', expId: exp.id })`）。
  - 空态：`rsiList.length === 0` 时显示「暂无 RSI 实验（通过管理员 API 创建）」；若 `rsiError` 非空显示错误条（含后端 `code`/`detail`，`data-testid="rsi-error"`）。
  - 加载中：`rsiLoading` 为真时显示「加载中…」（不阻塞既有反馈卡片）。
- 详情弹窗（`modal.type === 'rsi'`）：
  - 标题 `RSI 实验详情 · ${exp.id}`；副标题仅显示真实 `policyId` 与 `formatRsiStatus(exp.executionStatus)`，**不显示** `baseVersion → candidateVersion` 假占位。
  - 只读展示：`policyId`、基线发布 `baseReleaseId`、`targetModelDeploymentId`、`trainSuiteId`/`valSuiteId`/`testSuiteId`、`targetScope`（`formatRsiTargetScope`）、`executionStatus`、`adoptionStatus`、`selectedRoundNo ?? '—'`、`rounds` 列表（每轮 `roundNo`、`status`、`parentVersion → candidateVersion`、`bundleDigest` 短摘要、`candidateDiff` 摘要、`selectorReason`）、`selectedCandidate`：非空时显示 `roundNo/candidateVersion/parentVersion/bundleDigest/selectorReason`；为空时显示「尚未选中候选（H_T = H_0 或实验未结束）」。
  - 不提供任何采用/回退/编辑/创建按钮；关闭按钮沿用 `ModalFrame`。
- 「评测运行」页签：列表请求固定带 `runPurpose=REGRESSION`；不展示 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 运行；发起运行弹窗的评测集下拉仍只列 `purpose=REGRESSION` 的已发布评测集（既有行为不变）。

## 5. 测试契约（`packages/dsh-benchmark/tests/plugin.test.mjs`）

- 代理测试（扩展现有 1320/1516 行风格）：
  - `GET ${PLATFORM_PROXY_PREFIX}/rsi-experiments?limit=5` → `200`，上游 URL `http://127.0.0.1:18080/api/v1/admin/rsi-experiments?limit=5`；`POST .../rsi-experiments/RSI-x/cancel` 带 body 转发；`GET .../rsi-experiments/RSI-0123456789ab` 转发。
  - 拒绝并返回 `404` 且上游 0 次调用：`/paper-agent-platform/internal/v1/rsi/experiments`、`/paper-agent-platform/internal/v1/rsi/queue`、`/paper-agent-platform/../internal/v1/rsi/runs`、`/paper-agent-platform/%2e%2e/internal/v1/rsi/runs`、`/paper-agent-platform/rsi-experiments/..%2fbenchmark-runs`、含反斜杠路径。
- `createPlatformFetchMock()` 扩展：新增 `rsiExperiments` Map（默认空）；处理 `GET /rsi-experiments`（返回 `{items, nextCursor:null}`，支持 query 过滤可选）、`GET /rsi-experiments/{id}`（存在返回详情，否则 404 `RSI_EXPERIMENT_NOT_FOUND`）、`POST /rsi-experiments/{id}/cancel`（更新 mock 状态并返回详情）；记录 `requests` 供断言；测试可通过 hook 注入 `GET /rsi-experiments` 返回 `422 INVALID_RSI_FILTER` 或 500 错误体以验证错误提示。
- 既有测试更新：
  - 989 行 `production console starts with empty business data...` 保持通过（RSI tab 初始计数 0，无 `RSI-109`）。
  - 1013 行测试中 RSI 段（原 adopt/rollback/start 假流程）改写为：切到 RSI tab 后 mock 返回 2 条真实实验（一条 `RUNNING`、一条 `CANCELLED`）；断言列表显示真实 `id`/`policyId`/三集/状态/轮次数、无 `data-rsi-adopt`/`data-rsi-rollback`/`data-action="start-rsi"`、无 `RSI-108`/`RSI-109`；点详情断言展示 `policyId`/`baseReleaseId`/`targetModelDeploymentId`/三集/`targetScope`/状态/`rounds`，`selectedCandidate:null` 时显示「尚未选中候选（H_T = H_0 或实验未结束）」；刷新/重挂载后列表来自后端 mock（非 session 假数据）。
- 新增测试：
  - 「RSI tab 真实加载、加载失败显示后端 code/detail 且不回退假数据」：mock 首次返回 `422 {code:'INVALID_RSI_FILTER', detail:'...'}` → 页面出现 `INVALID_RSI_FILTER`/detail 文本且列表为空、无 `RSI-109`。
  - 「非终态 3s 轮询、切页/卸载清理」：用可控假定时器（或在 mock React 的 effects/cleanup 上断言）确认 `activeTab==='rsi'` 且存在 `RUNNING`/`QUEUED` 时注册 `3000ms` interval；切到 `runs`/卸载后 cleanup 被调用；全终态时不注册 interval；打开非终态详情轮询详情。
  - 「`runPurpose=REGRESSION` 防混」：渲染后断言 `platform.requests` 中所有 `/benchmark-runs` 请求 URL 均含 `runPurpose=REGRESSION`，且 mock 只返回 `REGRESSION` 运行。
  - 「反馈审核部分不受影响」：保留既有 `data-fb-convert`/`data-fb-ignore` 断言。
- 运行：`cd packages/dsh-benchmark && npm run build && npm run check && node --test tests/plugin.test.mjs`（`npm run check` 覆盖 `index.js`、`dist/client.js`、`scripts/build-client.mjs`、`src/client/index.js`、`styles.js`、`benchmark-data.js`、`benchmark-console.js`、`workspace-samples.js`、`workspace-workbench.js` 的 `node --check`）。
- 真实入口验收（UC-06）见 [quickstart.md](../quickstart.md) §5：DSH Web `0.2.2-rc.5` + `profiles/web/cordis.patch.yml` + Chromium，控制台 0 报错、F5 恢复、代理穿越 404、无假按钮/假编号、评测运行页签只显示 `REGRESSION`。
