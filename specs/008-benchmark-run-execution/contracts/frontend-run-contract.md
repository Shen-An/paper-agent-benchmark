# Contract · 维护台「评测运行」真实数据流（`packages/dsh-benchmark`）

**红线**：禁止复制或改写 `docs/prototype/benchmark-console.html`；沿用 `src/client/` 现有 React 组件与 `--dsw-*` 主题；`runs` 页签不产生内存假编号（无 `RUN-2413`、无 `md-demo-standard` 假兜底）。
**构建与校验**：改 `src/client/*.js` 后必须在 Node 24（`source /home/shenan/.local/tools/env.sh`）执行 `npm run build` 重生成 `dist/client.js`，再执行 `npm run check` 与 `node --test tests/plugin.test.mjs`。

## 1. 已核实的真实代码位置（行号基于本轮源码）

| 文件 | 函数 / 常量 | 当前位置与签名 | 本批改动 |
| --- | --- | --- | --- |
| `index.js` | `PLATFORM_PROXY_PREFIX` / `PLATFORM_PROXY_PATHS` | `'/paper-agent-platform'`；`['/benchmark-cases','/benchmark-suites','/agents','/model-deployments']` | 保留旧 4 项，追加 `'/benchmark-runs'`；`allowedProxyPath` 追加拒绝 `..`、`\`、`%2e`、`%2f`、`%5c` 及编码路径分隔符 |
| `src/client/benchmark-console.js` | `platformRequest(path, options = {})` | 504 行；`fetch(path, {credentials:'same-origin', headers:{accept, content-type?}, ...options})`，解析 JSON，`!response.ok` 抛带 `status`/`payload` 的 Error | 保持不变，复用其 `error.payload.code`/`detail` 展示 problem+json；新增可选 `rawResponse` 支持证据流下载 |
| `src/client/benchmark-console.js` | `refreshPlatformData()` | 529 行；仅拉 `/benchmark-cases?limit=200` 与 `/benchmark-suites?limit=200`，过滤 `status !== 'DRAFT' && (versionNo ?? 1) > 0` | 扩展拉取 `/agents`、`/agents/{agentKey}/releases`、`/model-deployments?enabled=true`、`/benchmark-runs?limit=50`；或拆 `loadRunFormCatalogs()` + `loadRuns()`；轮询时不把 `platformStatus` 切回 `loading` 闪白屏 |
| `src/client/benchmark-console.js` | `NewRunModal` | 133 行；props `{agents, suites, modelDeployments, initialAgentKey, initialSuiteId, initialModelDeploymentId, onClose, onSubmit}`；当前 `mRelease` 为版本字符串、模型缺省 `'md-demo-standard'` | 发布版本 `value` 改真实 `releaseId`、显示 `${version} · ${releaseId}`；模型去掉假兜底；新增弹窗级 `idempotencyKey`（`crypto.randomUUID()` 或测试环境回退随机串，内容未变重试复用，内容变更重新生成）；提交禁用显示「提交中…」；空态中文指引并禁用提交 |
| `src/client/benchmark-console.js` | `handleCreateRun` | 668 行；`runs.reduce` 生成 `RUN-2413` 并 `setRuns` | 改为 `await platformRequest('/paper-agent-platform/benchmark-runs', {method:'POST', body: JSON.stringify({agentReleaseId, modelDeploymentId, benchmarkSuiteId, idempotencyKey})})`；`202`/`200` 成功 `await loadRuns()` 并选中 `id || runId`；失败展示 `code + detail`（含 `missingDependencies`） |
| `src/client/benchmark-console.js` | `handleCancelRun`、`handleRerun`、`handleManualReview` | 714 / 723 / 749 行；纯内存改写 | `handleCancelRun` → `POST /benchmark-runs/{id}/cancel`；`handleRerun` → `POST /benchmark-runs/{id}/rerun`，`409 REPLAY_DEPENDENCY_UNAVAILABLE` 展示 `missingDependencies`；`handleManualReview` → `PUT /benchmark-runs/{id}/results/{resultId}/review`（body `{verdict:'PASSED'|'FAILED', reason}`），读 `{result, run}` 局部更新，429/409 `INVALID_REVIEW_STATE` 提示并刷新 |
| `src/client/benchmark-console.js` | `renderModal()` `modal.type === 'run'` | 2178 行起；现有 `allowManualReview = run.status === 'REVIEW_REQUIRED' || 'COMPLETED'`、按钮 `data-review-pass`/`data-review-fail`、`data-modal-set-baseline` | 改真实详情视图；`allowManualReview` 仅 `RUNNING`/`REVIEW_REQUIRED` 且行 `verdict === 'PENDING_REVIEW'`；理由草稿存组件 state map keyed by `resultId`；取消按钮仅 `QUEUED`/`RUNNING`，`CANCELLING` 禁用显示「取消中…」；「设为当前基线」禁用并标注 R17 |
| `src/client/benchmark-data.js` | `computeRunMetrics(run)` | 431 行；从 `caseResults` 统计 `PASS`/`FAIL`/`NEEDS_REVIEW`，返回百分数 `passRate` 与 `passRateText` | 适配后端五态：`PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR`/`NOT_RUN`；`decidableCount = PASSED + FAILED`；`basePassed/baseFailed=0`；`passRate`/`coverageRate` 为 `null` → `'—'`（**不是 `0%`**），非 null → `(x * 100).toFixed(1) + '%'`；或直接使用后端 `0–1` 小数字段按同公式格式化，禁止把 `0.75` 显示成 `0.75%` |
| `src/client/benchmark-data.js` | `formatRunStatus`、`INITIAL_MODEL_DEPLOYMENTS` | 475 行 / 160 行 | 复用 `formatRunStatus` 7 态；新增 `formatResultVerdict(verdict)` 五态映射；`INITIAL_*` 仅保留给 `seedDemoData` 测试夹具，生产 `runs` 初始 `[]` |
| `tests/plugin.test.mjs` | `createMockReact()`、`loadClientBundle()`、`createPlatformFetchMock()` | `node:test` + `vm.runInNewContext(dist/client.js)` + 自研 hook 模拟器 + 假 `fetch`；1144 行代理测试、840–1143 行控制台测试 | 扩展 `createPlatformFetchMock` 支持 `/benchmark-runs`、`/agents`、`/agents/{key}/releases`、`/model-deployments` 与证据接口；新增/更新断言如下 §5 |

## 2. 代理白名单与防逃逸（`index.js`）

- `/paper-agent-platform/benchmark-runs` → `${baseUrl}/api/v1/admin/benchmark-runs...`，注入 `X-Paper-Agent-User`/`X-Paper-Agent-Role`，保留 `connection.requestRejection` 同源检查。
- 以下请求必须返回 `404` 且 `fetchImpl` 调用次数为 `0`：`/paper-agent-platform/internal/v1/executor/runs/claim`、`/paper-agent-platform/../internal/...`、`/paper-agent-platform/benchmark-runs/%2e%2e/internal/...`、`/paper-agent-platform/benchmark-runs/..%2f...`、`/paper-agent-platform/benchmark-runs/..%5c...`。

## 3. 下拉真实来源与空态

| 下拉 | 真实来源 | 过滤与显示 |
| --- | --- | --- |
| 评测集 | `GET /paper-agent-platform/benchmark-suites?limit=200` | `status !== 'DRAFT' && (versionNo ?? 0) > 0 && purpose === 'REGRESSION'`（源码 `BenchmarkSuiteRepository.map` 已按 `version_no==0?'DRAFT':'PUBLISHED'` 派生 `status`）；显示 `${benchmarkSuiteId} · ${name}（${totalCases} 例）`；空态「暂无已发布的 REGRESSION 评测集，请先在用例与评测集页发布评测集」 |
| Agent 发布 | `GET /paper-agent-platform/agents` 与 `GET /paper-agent-platform/agents/{agentKey}/releases` | 仅启用 Agent（`enabled !== false`）；`releaseId` 为 `value`，显示 `${version} · ${releaseId}`；空态「暂无启用发布版本，请先登记发布」 |
| 模型部署 | `GET /paper-agent-platform/model-deployments?enabled=true` | `enabled !== false && modelMode === 'LOCAL_ENDPOINT'`；显示 `${displayName} · ${modelId} · ${revisionLabel}`；`revisionStatus === 'UNPINNED'` 显示「UNPINNED · 不可完全复现」徽标；空态「暂无可用 LOCAL_ENDPOINT 模型快照，请先登记模型部署」 |

任一下拉为空时禁用「提交运行」，绝不塞 `'md-demo-standard'` 或假 UUID。

## 4. 轮询、结果与复核契约

- **轮询**：仅当 `activeTab === 'runs'` 且 `runs` 中存在 `QUEUED`/`RUNNING`/`CANCELLING` 时启动 `3s` 递归 `setTimeout`（或 `setInterval`，选定一种并在测试中验证）；切离页签、无活跃运行、关闭详情/卸载时清理 timer 置 `null`；详情打开时同步刷新该运行详情（`includeResults=false` 刷顶部计数，必要时拉完整 `caseResults`），**不冲掉用户正在输入的复核理由草稿**（草稿存详情组件 state map keyed by `resultId`，仅当对应行已非 `PENDING_REVIEW` 时清除该草稿；详情弹窗 `key={selectedRunId}` 保持稳定）。
- **指标展示**：`null` → `'—'`，非 null → `(passRate * 100).toFixed(1) + '%'`；`outcomeCounts` 五态中文+枚举映射：`PASSED`→通过、`FAILED`→未通过、`PENDING_REVIEW`→待复核、`INFRA_ERROR`→运行异常、`NOT_RUN`→未执行；注明分母 `decidableCount = PASSED + FAILED`。
- **详情视图**：冻结配置摘要（模型 displayName/modelId/revisionLabel/fingerprint 前 8 位/`UNPINNED` 提示、Agent version/releaseId、评测集、corpusRev、runtimeProfileDigest、evaluatorVersionId、comparisonScopeKey、`rerunOfRunId`）、`outcomeCounts` 与指标、`caseResults` 列表（按 `suite.benchmarkCaseIds` 顺序）；非 `NOT_RUN` 行展开 `reason` 与 `evidence` 摘要/locator，点证据调 `GET /paper-agent-platform/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`（JSON/text `<pre>` 纯文本预览；二进制元信息或 Blob 下载并 `revokeObjectURL`）。
- **复核**：仅 `PENDING_REVIEW` 行在 `RUNNING`/`REVIEW_REQUIRED` 下显示理由输入框与「复核通过」「复核不通过」按钮；理由空禁用/提示；成功局部更新 `{result, run}` 并刷新状态徽标；`409 INVALID_REVIEW_STATE` 提示并刷新；非 `PENDING_REVIEW` 不显示复核按钮。
- **取消与复跑**：`QUEUED`/`RUNNING` 显示「取消」（带二次确认）；`CANCELLING` 显示「取消中…」禁用；其他无取消按钮；「按原配置复跑」调 `rerun` 成功后选中新运行并高亮 `rerunOfRunId`；`409 REPLAY_DEPENDENCY_UNAVAILABLE` 展示 `missingDependencies`。
- **其他页签边界**：「结果与对照」不把真实运行自动连成伪造基线对照，保留提示「基线与对照图表将在 R17/R18 提供」；「设为当前基线」禁用并说明 R17；「评测概览」只基于真实运行展示，基线卡片显示 `—`。

## 5. `tests/plugin.test.mjs` 真实测试机制与用例规划

现有 harness：`node:test` + `createMockReact()`（状态/effect/memo hook 模拟 + `renderTree` 节点收集）+ `vm.runInNewContext(dist/client.js)` + `createPlatformFetchMock()`；`collectNodes(tree, predicate)` / `collectText(tree)`；代理测试通过 `createPlatformProxyHandler(config, {fetchImpl})` 与假 `req`/`res` 断言 URL、身份头与状态码。

新增与更新用例：
1. **代理白名单与防逃逸**：`/benchmark-runs` 正常代理；`/internal/v1/executor/runs/claim`、`/../internal/...`、`%2e%2e`、`%2f`、`%5c` 变体返回 `404` 且 `fetchImpl` 调用次数 `0`；不删 1144 行既有 `requestRejection`/`413` 安全断言。
2. **下拉真实来源与空态**：`createPlatformFetchMock` 返回真实 `agents`/`releases`/`model-deployments`（含 `UNPINNED`），断言选项显示可读名称、`releaseId` 作 value、`UNPINNED` 徽标；无已发布 `REGRESSION` 评测集/无发布/无 `LOCAL_ENDPOINT` 模型时显示对应中文空态且禁用提交；断言文本不含 `md-demo-standard`。
3. **发起真实 POST 与幂等**：`data-action="confirm-new-run"` 触发 `POST /paper-agent-platform/benchmark-runs`，body 含 4 字段与 `idempotencyKey`；`202`/`200` 后刷新列表并选中 `id || runId`；`422 AGENT_SUITE_INCOMPATIBLE` 与 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 展示 `code + detail`（含 `missingDependencies`）；断言列表无 `RUN-2413`。
4. **指标单位与 `null`**：`computeRunMetrics` 在 `decidableCount=0` 时 `passRate === null` 且页面显示 `'—'`，后端 `passRate: 0.75` 显示为 `75.0%` 而非 `0.75%`；`INFRA_ERROR`/`PENDING_REVIEW` 不进分母。
5. **轮询与 timer 清理**：存在 `QUEUED`/`RUNNING`/`CANCELLING` 时触发 3s 轮询；无活跃运行或切离 `runs` 页签/卸载时不发请求且 timer 被清理（`clearTimeout`/`clearInterval` 调用断言）。
6. **复核条件渲染与 409**：`PENDING_REVIEW` 行在 `RUNNING`/`REVIEW_REQUIRED` 下显示复核按钮与理由框；非 `PENDING_REVIEW` 或终态不显示；`409 INVALID_REVIEW_STATE` 提示已复核并刷新；复核草稿在轮询后仍保留。
7. **证据查看**：点证据项调 `/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`；文本在 `<pre>` 中预览、二进制触发下载元信息。
8. **既有断言更新（必须明确列出）**：`tests/plugin.test.mjs` 840–1143 行的大控制台测试以 `factoryOptions: { seedDemoData: true }` 运行，断言 `modelSelect.props.children.length >= 3`「demo options」、`/Demo · Long Context · test-double-long-context · UNPINNED/`、`/RUN-2413/`、`collectNodes(..., 'data-review-pass')` 与内存复核按钮禁用态，以及 1091 行 `candidateSelectAfterSameModel.props.onChange({target:{value:'RUN-2413'}})`。Wave 2b 实施时**不删测试文件、不放宽安全断言**，而是把这些依赖假数据的断言改写成真实接口行为：用 `createPlatformFetchMock` 注入真实运行/发布/模型，`data-action="confirm-new-run"` 返回真实 `RUN-...` 并断言 `POST` 请求体；内存复核断言改为 `PUT .../review` 请求与 `409` 处理；在 `verification-report` 逐条说明更新原因（移除 `RUN-2413`/`md-demo-*` 是 FR-012/SC-001 硬要求）。
