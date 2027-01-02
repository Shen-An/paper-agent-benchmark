# 008 前端与插件接入验证报告（R16 / US6）

日期：2026-12-24　执行者：lead　模块：`packages/dsh-benchmark`

## 1. 自动化测试命令与结果

```
cd packages/dsh-benchmark
npm run build     # exit 0
npm run check     # exit 0
node --test tests/plugin.test.mjs   # exit 0
```

实测结果：`tests 16, pass 16, fail 0`（耗时约 0.49s，无遗留定时器挂起进程）。完整通过清单见 [verification-assets/evidence/frontend-tests-summary.txt](./verification-assets/evidence/frontend-tests-summary.txt)。

## 2. 前端改动与测试覆盖

- **代理白名单（`index.js`）**：`PLATFORM_PROXY_PATHS` 增加 `/benchmark-runs`；`allowedProxyPath` 明确拒绝 `..`、反斜杠与 `%2e`/`%2f`/`%5c` 编码穿越。测试验证 `/paper-agent-platform/benchmark-runs` 正常代理且注入开发管理员头，而 `/internal/...`、`..`、`%2e%2e`、`..%2f` 越界一律 `404` 且 `fetchImpl` 不被触达。
- **数据映射与指标口径（`benchmark-data.js`）**：`adaptPlatformRun`/`adaptPlatformResult` 映射后端 `RunView`（`id/runId`、`modelLabel`/`modelId`/`revisionLabel`/`revisionStatus`/`modelFingerprint`/`unpinnedWarning`、`outcomeCounts`、`passRate`、`coverageRate`、`frozenManifest` 等）；`passRate` 保持 `0`–`1` 小数，展示经 `formatRunRate` 转百分比，`null` 显示 `'—'` 而不是 `'0%'`；`computeRunMetrics` 的 `decidable` 严格只含 `PASSED + FAILED`（`INFRA_ERROR`/`PENDING_REVIEW` 不进分母）。`formatPlatformError` 输出 `[code] detail` 并兼容字符串或对象形式的 `missingDependencies`。
- **运行列表与弹窗（`benchmark-console.js`）**：
  - 「评测运行」页签数据来自 `GET /paper-agent-platform/benchmark-runs` 与详情接口，不使用本地伪造 `RUN-24xx` 运行；
  - 新建弹窗下拉：仅 `purpose='REGRESSION'` 且已发布（`versionNo>0`/`PUBLISHED`）且兼容当前 Agent 的评测集、仅 `enabled` 的 `LOCAL_ENDPOINT` 模型（BYOK/停用模型被过滤），发布版本用真实 `releaseId`（显示 `version`），模型 `UNPINNED` 时显示风险标记；无可用项时显示空态提示并禁用提交，无 `md-demo` 兜底；
  - 提交带 `idempotencyKey`（参数指纹不变时复用同一 key），支持 `202`/`200` 与 `422`/`409` 错误提示；成功后刷新列表并选中新运行打开详情；
  - 详情弹窗显示五态计数、通过率/覆盖率/可判定数、`frozenManifest` 冻结摘要；仅 `RUNNING`/`REVIEW_REQUIRED` 且 `verdict==='PENDING_REVIEW'` 的行显示复核理由输入与复核按钮；「证据/理由」展开后可调 `GET .../evidence/{id}` 查看原文；
  - 活跃运行（列表或当前详情为 `QUEUED`/`RUNNING`/`CANCELLING`）每 3s 轮询刷新，轮询不覆盖正在输入的 `reviewDrafts`；终态或切换页签清理定时器；
  - `QUEUED`/`RUNNING` 显示取消，`CANCELLING` 显示禁用「取消中…」，所有状态可复跑（复跑前依赖失败显示 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 与缺失依赖详情）；复核 409 提示「该结果已被复核或运行状态已变化」并刷新详情；
  - 「结果与对照」页保留清晰 R17/R18 范围说明，「设为基线」按钮禁用且不写入浏览器内存假基线。

## 3. 审读中修复的真实组件缺陷（详见总体验证报告 §6）

1. **重复函数声明覆盖导致「假复核」**：第 917 行真实 API 复核 `async function handleManualReview` 被同作用域第 1002 行遗留的内存 `function handleManualReview` 提升覆盖——页面点「复核通过」实际只改内存不调后端。已删除旧的内存实现，统一走 `PUT .../review`。
2. **趋势图对 `null`/`0`–`1` `passRate` 崩溃**：`trendPoints` 使用 `computeRunMetrics(run).passRate`（列表项 `caseResults` 为空时算出 `null`），随后 `TrendChart` 调 `pt.passRate.toFixed(1)` 使整个维护台面板渲染崩溃。已改为取后端运行自带 `run.passRate`（`0`–`1` 乘 100 转百分比）并过滤 `null` 点，`TrendChart` 加数值保护。

## 4. 真实浏览器验证

维护台真实浏览器闭环（DSH Web `0.2.2-rc.5` + Chromium headless CDP，非 mock）已全 PASS 且 0 控制台报错，详见 [verification-report.md](./verification-report.md) §5 与截图目录 [verification-assets/screenshots/](./verification-assets/screenshots/)。
