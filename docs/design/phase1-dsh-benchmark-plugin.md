# 阶段 1 代码级详细设计：DSH 插件挂载 Benchmark

| 文档属性 | 内容 |
| --- | --- |
| **目标阶段** | 阶段 1：DSH 插件挂载 Benchmark（独立可运行、零补丁修改 `vendor/dsh/`） |
| **锁定宿主基线** | `vendor/dsh/` `0.2.2-rc.5`（commit `9c2670d3bce5275e0d1610272958121af87787bb`） |
| **参考源码依据** | `vendor/dsh/packages/client/web/src/platform.ts`、`tsdown.client.ts`、`ui-plugin-manager/src/client/index.ts`、`ui-primitives/README.md`、`ui-theme/src/client/index.ts`、`client/connection/src/rpc-host.ts` & `rpc.ts` |
| **接口契约对齐** | [api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)（阶段 1 用 Host 内置 Fixture Provider 跑通，阶段 4 无缝切 Spring 单体 HTTPS Provider） |
| **前端实现红线** | 严禁复制或改写 [docs/prototype/benchmark-console.html](../prototype/benchmark-console.html)；全部按 DSH 共享控件、CSS Modules、`--dsw-*` 变量与 ECharts 重新开发 |

---

## 1. 阶段 1 范围、目标与架构边界

### 1.1 阶段 1 要做到什么程度
在**无需等待阶段 4 Spring 后端就绪**的前提下，把 `clients/dsh-plugin/` 从当前的 35 行占位预览升级为一个**完整、可装入真实 DSH 宿主（Linux `dsh web` 与 Windows 社区 DSH Desktop Next）运行**的正式 Cordis 插件：
1. **原生宿主挂载**：在 DSH 左侧栏注册 Benchmark 入口（`sidebar.panellist`），在主面板区域渲染完整维护台（`main`），支持权限门控、卸载重载与宿主主题/字体实时联动；
2. **载体无关 Host ↔ Browser 通信**：复用 DSH 原生 `ctx.connection.rpc` 通道注册 `/paper-benchmark`，零补丁同时兼容 Linux `dsh web`（HTTP + Cookie/Origin 围栏）与 Windows Electron（IPC 桥接）；
3. **可插拔数据源（`BenchmarkDataProvider`）**：阶段 1 在 Host 侧内置可持久化的 `LocalFixtureProvider`（支持真实增删改查、状态流转、审核锁定、运行模拟进度与复跑），阶段 4 只需新增 `SpringHttpProvider` 实现同一接口即可零改动切到云端 Spring Boot 单体；
4. **完整 6 视图 + 5 弹窗 + 3 类 ECharts 图表**：实现评测概览、用例库、评测集、评测运行、结果与回归对照、反馈与 RSI 的完整交互闭环与双入口作用域收敛。

### 1.2 阶段 1 模块交互架构

```mermaid
flowchart LR
    subgraph Browser["浏览器侧 (clients/dsh-plugin/lib/client.js)"]
        Entry["src/client/index.ts (apply / inject)"]
        Store["benchmarkStore (@deepseek-ai/dsh-client-store)"]
        Slots["DSH Slots：sidebar.panellist & main"]
        Page["BenchmarkPage.tsx (纯 Props，零 ctx)"]
        Charts["ECharts 3 组件 (echarts/core 按需打包)"]
        Theme["ctx.theme -> theme/change -> CSS 变量读取"]
        Entry --> Store
        Entry --> Slots --> Page --> Charts
        Entry --> Theme --> Store
    end

    subgraph DshConn["DSH 原生载体无关通道 (vendor/dsh 内置)"]
        Rpc["ctx.connection.rpc：/paper-benchmark（Linux HTTP+Cookie+Origin / Win Electron IPC）"]
    end

    subgraph Host["Node Host 侧 (clients/dsh-plugin/lib/index.js)"]
        HostEntry["src/host/index.ts (inject: ['connection'])"]
        Router["Zod 请求校验 + 18 个 RPC Endpoint 路由"]
        Provider["BenchmarkDataProvider 接口"]
        LocalP["阶段 1：LocalFixtureProvider（内存 + 本地 JSON 持久化）"]
        SpringP["阶段 4 预留：SpringHttpProvider（HTTPS + Cookie + CSRF）"]
        HostEntry --> Router --> Provider
        Provider --> LocalP
        Provider -. 阶段 4 切换 .-> SpringP
    end

    Entry <-->|"ctx.connection.rpc.call('/paper-benchmark', endpoint, payload, signal)"| Rpc
    Rpc <-->|"ctx.connection.rpc.handle('/paper-benchmark', handler)"| HostEntry
```

---

## 2. DSH `0.2.2-rc.5` 真实装载机制与构建设计

以下每一条均直接核对自仓库内 `vendor/dsh/` 源码，避免踩构建和运行时加载坑。

### 2.1 包结构与目录树（自包含单一可安装插件包）
为保证 `dsh plugin --profile web add "link:$(pwd)/clients/dsh-plugin"` 与后续打包发布路径简单稳定，阶段 1 将插件源码收口在 `clients/dsh-plugin/` 内（待后续需要抽离独立共享 UI 库时再拆分）：

```text
clients/dsh-plugin/
├── package.json                        # Cordis 插件清单、exports、dsh.bundle/dsh.client 声明
├── cordis.patch.yml                    # DSH profile 挂载补丁
├── tsconfig.json                       # 严格 TypeScript 配置 (NodeNext + React JSX)
├── tsdown.config.ts                    # 双面构建：Node Host (ESM) + Browser Client (CJS 工厂包裹)
├── vitest.config.ts                    # 单元与组件测试配置 (node + jsdom)
├── src/
│   ├── shared/                         # Host 与 Client 共享的纯类型、Zod Schema、常量与错误码（零 Node/DOM 依赖）
│   │   ├── rpc-contract.ts             # 18 个 RPC 方法名、入参 Zod Schema、返回类型定义
│   │   ├── domain-types.ts             # Agent / Case / Suite / Run / Report / Comparison / Feedback / RSI 类型
│   │   ├── scope-convergence.ts        # 双入口 (agentKey, suiteVersionId) 联动收敛纯函数
│   │   └── error-codes.ts              # 统一稳定错误码与 Problem 语义结构
│   ├── host/                           # Node 侧插件（仅访问 Node API 与 Cordis Host 服务）
│   │   ├── index.ts                    # Host apply(ctx)：注册 ctx.connection.rpc.handle('/paper-benchmark', ...)
│   │   ├── router.ts                   # Endpoint 分发、Zod 参数校验、异常到 ConnectionRpcFailure 映射
│   │   ├── provider.ts                 # BenchmarkDataProvider 接口定义
│   │   ├── local-fixture-provider.ts   # 阶段 1 完整可交互本地 Provider（含种子数据、审核锁、运行模拟进度）
│   │   └── spring-http-provider.ts     # 阶段 4 预留适配器骨架（按 api.md 映射 /api/v1/admin/**）
│   └── client/                         # Browser 侧插件（严格遵守 DSH 客户端分层纪律）
│       ├── index.ts                    # Client apply(ctx)：注册 slots、theme 监听、RPC 动作注入（仅此处接触 ctx）
│       ├── store/
│       │   └── benchmark-store.ts      # createBenchmarkStore() 工厂（基于 @deepseek-ai/dsh-client-store）
│       ├── rpc/
│       │   └── client-api.ts           # 强类型封装 ctx.connection.rpc.call('/paper-benchmark', ...)
│       ├── theme/
│       │   └── chart-tokens.ts         # 读取 document.body 实时 --dsw-* 计算值生成 ECharts 主题配置
│       ├── components/
│       │   ├── BenchmarkIcon.tsx       # 侧栏图标组件（遵循 currentColor，16x16 viewBox）
│       │   ├── DataTable.tsx           # 自研语义化表格 + 横向滚动 + 游标分页（CSS Modules）
│       │   ├── KpiCard.tsx             # KPI 指标卡（分母为 0 严格展示 —）
│       │   ├── ScopeToolbar.tsx        # 顶栏双入口切换（按 Agent / 按评测集）+ 二级联动选择器
│       │   ├── StatusBadge.tsx         # 统一映射 7 运行态 / 5 逐例态 / 4 用例态 -> DSH Tag / StateDot
│       │   └── charts/
│       │       ├── echarts-setup.ts    # 按需注册 echarts/core（LineChart, BarChart, Grid, Tooltip, Legend, CanvasRenderer）
│       │       ├── TrendLineChart.tsx  # 评测概览：按 conditionGroupKey 断线的通过率/覆盖率折线图
│       │       ├── OutcomeBarChart.tsx # 运行详情：5 态逐例分布条形图（点击联动筛选）
│       │       └── ComparisonDiffChart.tsx # 回归对照：4 类差异计数条形图（点击联动筛选）
│       ├── views/
│       │   ├── BenchmarkPage.tsx       # 维护台主容器（6 页签 SegmentedTabs + Toast + 弹窗宿主）
│       │   ├── OverviewTab.tsx         # 评测概览页
│       │   ├── CasesTab.tsx            # 用例库页（共享池 + 被引用评测集列）
│       │   ├── SuitesTab.tsx           # 评测集页（冻结快照展开）
│       │   ├── RunsTab.tsx             # 评测运行页（发起 / 取消 / 复跑 / 轮询）
│       │   ├── ReportCompareTab.tsx    # 结果报告、基线指定与回归对照页
│       │   └── FeedbackRsiTab.tsx      # 反馈审核转用例与 RSI 实验展示页
│       ├── modals/
│       │   ├── CaseDetailModal.tsx     # 用例查看 / 新建草稿 / 提交审核 / 通过或带理由退回
│       │   ├── SuiteMembersModal.tsx   # 冻结评测集有序成员清单弹窗
│       │   ├── NewSuiteVersionModal.tsx# 选择已审核用例发布冻结评测集版本弹窗
│       │   ├── RunDetailModal.tsx      # 运行配置 + 5 态图 + 逐例结果 + PENDING_REVIEW 人工复核
│       │   ├── NewRunModal.tsx         # 发起评测运行（兼容预检 + 幂等键）
│       │   └── FeedbackConvertModal.tsx# 点踩脱敏转待审核用例弹窗
│       └── styles/
│           └── benchmark.module.css    # 全量消费宿主 --dsw-* 语义令牌，零硬编码字面颜色
└── tests/
    ├── host/                           # Host RPC 路由、Zod 校验、LocalFixtureProvider 业务规则单测
    └── client/                         # 组件渲染、双入口收敛、图表数据处理、主题切换重绘单测（jsdom）
```

### 2.2 `package.json` 与 `cordis.patch.yml` 精确规范
核对自 `vendor/dsh/packages/client/ui-plugin-manager/package.json` 与 `clients/dsh-plugin/package.json`：

```json
{
  "name": "@paper-agent/dsh-benchmark",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js",
    "./package.json": "./package.json"
  },
  "files": ["lib/index.js", "lib/client.js", "lib/client.js.map", "cordis.patch.yml"],
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml"
    },
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-connection",
        "@deepseek-ai/dsh-client-ui-layout",
        "@deepseek-ai/dsh-client-ui-sidebar",
        "@deepseek-ai/dsh-client-ui-theme"
      ]
    }
  },
  "scripts": {
    "build": "tsdown",
    "watch": "tsdown --watch",
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

`cordis.patch.yml`：
```yaml
- insert:
    - id: paper-benchmark
      name: '@paper-agent/dsh-benchmark'
```

### 2.3 共享模块表与 `tsdown.config.ts` 精确打包规则
核对自 `vendor/dsh/packages/client/web/src/platform.ts` 与 `tsdown.client.ts:778-950`：

1. **必须保持 External（走宿主 `require(...)`）的 11 个共享模块（`PLATFORM_MODULES`）**：
   * `react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`。
2. **必须私有 Inline 进 `lib/client.js` 的第三方依赖**：
   * `echarts`（仅按需导入 `echarts/core` + `LineChart` + `BarChart` + `GridComponent` + `TooltipComponent` + `LegendComponent` + `CanvasRenderer`，避免全量打包 bloat）、`clsx`。
   * **原因**：DSH 模块加载器对任何不在 `PLATFORM_MODULES` 且未由其他动态插件提供的 `require(...)` 会当场抛出运行时异常（`tsdown.client.ts:813-816`）。
3. **Browser Bundle 精确包裹格式（`tsdown.config.ts`）**：
   * `format: 'cjs'`、`platform: 'browser'`、`minify: { compress: false, mangle: false }`（避免破坏生成器 `yield*`）；
   * `outputOptions.banner`：`window.__ModuleLoader__.load({ id: "@paper-agent/dsh-benchmark", factory: (require) => {`；
   * `outputOptions.intro`：`var module = { exports: {} }; var exports = module.exports;`；
   * `outputOptions.footer`：`return module.exports; } });`；
   * CSS Modules 插件：使用 `lightningcss` 编译 `.module.css` 生成 `[hash]_[local]` 映射，并在工厂执行时向 `document.head` 注入带 `data-plugin="@paper-agent/dsh-benchmark"` 与 `data-plugin-css="..."` 标记的 `<style>` 标签（卸载时随宿主清理）。
4. **Host Bundle（`lib/index.js`）**：
   * `format: ['esm']`、`platform: 'node'`、`target: 'es2024'`，外置 Node 内置模块与 `@deepseek-ai/cordis`、`zod`。

---

## 3. Host ↔ Browser 通信协议详细设计

### 3.1 为什么选用 `ctx.connection.rpc` 而不是自建 HTTP 端口或修改 `dsh-api-remotes`
通过阅读 `vendor/dsh` 源码确认了三条硬约束：
1. `@deepseek-ai/dsh-api-remotes` 的能力集在编译期静态固定（`packages/api/remotes/README.md:77`），外部安装插件不能动态往 `ctx.remote` 里插新命名空间；
2. 直接往 `ctx.webServer.register(...)` 挂原始路由仅在 `dsh web`（HTTP 模式）存在，在 Windows Electron 桌面版（`file://` + IPC 桥接）上不可用；
3. DSH 原生内置的 **`ctx.connection.rpc`**（`packages/client/connection/src/rpc-host.ts:105` & `rpc.ts:295`）是**载体无关的通用安全 RPC 通道**：
   * Host 侧：`export const inject = ['connection']`，通过 `ctx.effect(() => ctx.connection.rpc.handle('/paper-benchmark', handler))` 注册；
   * Browser 侧：`export const inject = ['slots', 'theme', 'layout', 'connection']`，通过 `ctx.connection.rpc.call('/paper-benchmark', endpoint, payload, signal)` 调用；
   * **安全复用**：在 `dsh web` 下自动受宿主 `connection.admit(req)` 保护（强制校验 `Host`/`Origin` 防 DNS Rebinding + 登录 Cookie 认证）；在 Electron 下自动走私有 IPC 桥接，**零代码分支兼容双端，零补丁修改 `vendor/dsh/`**。

### 3.2 阶段 1 全量 RPC Endpoint 契约（18 个方法）

全部请求由 Host 侧 `router.ts` 经 `zod` 校验；所有失败统一返回 `ConnectionRpcFailure`：
`{ ok: false, error: { code: StableErrorCode, message: string, details: { httpStatus?: number, fieldErrors?: Record<string, string>, missingDependencies?: string[] } } }`。

| 域 | Endpoint 名称 | 对应阶段 4 Spring 接口（[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)） | 请求 Payload 核心字段 | 响应 Value 核心字段 |
| --- | --- | --- | --- | --- |
| **会话与上下文** | `session.getContext` | `GET /api/v1/me` + `GET /api/v1/admin/agents` | `{}` | `{ user, role: 'ADMIN'\|'USER', dataSourceMode: 'local-fixture'\|'spring-http', agents, suites }` |
| **概览与趋势** | `metrics.getTrend` | `GET /api/v1/admin/benchmark-metrics/trend` | `{ agentKey, suiteVersionId, from?, to? }` | `{ items: TrendPoint[] }`（含 `conditionGroupKey`、`passRate: number\|null`、`coverageRate`、`decidableCount`、`totalCount`） |
| **双入口汇总** | `overview.getSummary` | 聚合 `runs` + `baselines` + `suites` | `{ entryMode: 'agent'\|'suite', agentKey, suiteVersionId }` | `{ kpi, latestRowsByPeer[], recentRuns[] }`（严禁跨行平均） |
| **用例库** | `cases.list` | `GET /api/v1/admin/benchmark-cases` | `{ reviewStatus?, kind?, q?, cursor?, limit? }` | `{ items: CaseSummary[], nextCursor }`（含 `referencedSuites[]`） |
| | `cases.getVersion` | `GET /api/v1/admin/benchmark-case-versions/{id}` | `{ caseVersionId }` | `CaseVersionDetail`（含来源定位、预期、rubric、审核记录） |
| | `cases.create` | `POST /api/v1/admin/benchmark-cases` | `{ kind, corpusRevisionId, sourceIds, input, expectation, rubric }` | `{ caseId, caseVersionId, reviewStatus: 'DRAFT' }` |
| | `cases.updateDraft` | `PUT /api/v1/admin/benchmark-case-versions/{id}` | `{ caseVersionId, expectedVersionLock, input, expectation, rubric }` | `CaseVersionDetail`（已审核返 `CASE_VERSION_LOCKED`） |
| | `cases.createVersion` | `POST /api/v1/admin/benchmark-cases/{id}/versions` | `{ caseId, baseCaseVersionId, input, expectation, rubric }` | `{ caseVersionId, versionNo, reviewStatus: 'DRAFT' }` |
| | `cases.submitReview` | `POST /api/v1/admin/benchmark-case-versions/{id}/submit` | `{ caseVersionId }` | `{ caseVersionId, reviewStatus: 'IN_REVIEW' }` |
| | `cases.review` | `PUT /api/v1/admin/benchmark-case-versions/{id}/review` | `{ caseVersionId, decision: 'APPROVED'\|'CHANGES_REQUESTED', reason }` | `CaseVersionDetail`（退回必填理由） |
| **评测集** | `suites.list` | `GET /api/v1/admin/benchmark-suites` | `{ agentKey?, purpose?, q? }` | `{ items: SuiteVersionSummary[] }` |
| | `suites.getVersion` | `GET /api/v1/admin/benchmark-suite-versions/{id}` | `{ suiteVersionId }` | `SuiteVersionDetail`（含按 `orderIndex` 冻结的 `members[]`） |
| | `suites.publishVersion` | `POST /api/v1/admin/benchmark-suites/{id}/versions` | `{ suiteId?, name?, purpose, corpusRevisionId, caseVersionIds[] }` | `SuiteVersionDetail`（空/重复/未审/跨修订返 `422`） |
| **运行管理** | `runs.list` | `GET /api/v1/admin/benchmark-runs` | `{ agentKey?, suiteVersionId?, status?, cursor? }` | `{ items: RunSummary[], nextCursor }` |
| | `runs.create` | `POST /api/v1/admin/benchmark-runs` | `{ agentKey, agentReleaseId, suiteVersionId, corpusRevisionId, idempotencyKey, config }` | `{ runId, status: 'QUEUED' }`（兼容失败返 `AGENT_SUITE_INCOMPATIBLE`） |
| | `runs.getDetail` | `GET /api/v1/admin/benchmark-runs/{id}` + `/report` + `/results` | `{ runId, verdictFilter?, kindFilter?, cursor? }` | `{ run, report, results, nextCursor }` |
| | `runs.cancel` / `runs.rerun` | `POST .../cancel` & `POST .../rerun` | `{ runId, idempotencyKey? }` | `{ runId, status }`（缺依赖返 `REPLAY_DEPENDENCY_UNAVAILABLE`） |
| **复核/基线/对照/反馈** | `results.review` / `baselines.set` / `comparisons.get` / `feedback.list` / `feedback.convertToCase` / `rsi.listExperiments` | 对应 `api.md` 同名接口 | 严格按 `api.md` 字段校验 | 严格返回 `outcomeCounts`、`diffCounts`、`comparable`、`incomparabilityReasons` |

### 3.3 Host 侧 `BenchmarkDataProvider` 双实现策略
* **接口隔离**：`router.ts` 只依赖 `BenchmarkDataProvider` 接口，不感知底层是内存/本地文件还是远程 Spring 服务；
* **阶段 1 实现（`LocalFixtureProvider`）**：
  * 预置贴合真实 TransferAttack Wiki 场景的种子数据：2 个 Agent（论文 Agent 含 v1.0 / v1.1 两个发布版 + 预留综述 Agent 验证双入口收敛）、4 个冻结评测集（覆盖普通回归、RSI 训练/验证/独立测试）、12 条覆盖 `QA`/`TASK` 与 4 种审核态的用例、多条涵盖 `COMPLETED`/`REVIEW_REQUIRED`/`RUNNING`/`CANCELLED` 及全 `INFRA_ERROR`（分母为 0）的运行、待审核点踩反馈与 2 轮 RSI 实验记录；
  * 真实执行所有业务校验逻辑（编辑 `APPROVED` 抛 `CASE_VERSION_LOCKED`、不兼容组合抛 `AGENT_SUITE_INCOMPATIBLE`、非 `PENDING_REVIEW` 复核抛 `INVALID_REVIEW_STATE`、复核完最后一条自动将 `REVIEW_REQUIRED -> COMPLETED`、发起新运行后后台定时器模拟 `QUEUED -> RUNNING -> COMPLETED` 进度推进），并将变更落盘至 `$DSH_HOME/paper-benchmark-stage1.json` 以便重启宿主后保留状态；
* **阶段 4 切换（`SpringHttpProvider`）**：通过插件配置切换 `mode: 'spring'` 与 `platformBaseUrl`，直接转发至单体 Spring Boot 的 `/api/v1/admin/**`，浏览器侧 UI 代码**一行不改**。

---

## 4. Client 侧插槽挂载、Store 与主题联动设计（代码级）

严格遵守 `vendor/dsh/packages/client/AGENTS.md` 中的 4 条硬纪律：**组件零接触 `ctx`、零 React Context、零手写 `useSyncExternalStore`、状态走声明式 Store**。

### 4.1 `src/client/index.ts` 精确挂载与清理设计

```ts
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import { createBenchmarkStore } from './store/benchmark-store.ts'
import { createBenchmarkRpcClient } from './rpc/client-api.ts'
import { BenchmarkPage } from './views/BenchmarkPage.tsx'
import { BenchmarkIcon } from './components/BenchmarkIcon.tsx'

export const PANEL_ID = 'paper-benchmark' as MainPanelId

export const inject = ['slots', 'theme', 'layout', 'connection'] as const

export function apply(ctx: ClientContext): void {
  const api = createBenchmarkRpcClient(ctx.connection.rpc)
  const storeHandle = createBenchmarkStore()
  const storeInstance = storeHandle.create()
  const sharedStore: typeof storeHandle = { ...storeHandle, create: () => storeInstance }

  // 1. 同步宿主主题与字体变化（供 ECharts 实时重绘，零 DOM 轮询）
  const syncTheme = (snap: ThemeSnapshot): void => {
    storeInstance.actions.syncTheme({
      colorScheme: snap.active.colorScheme,
      revision: snap.revision,
      contentFontSize: snap.fontSizes.text,
      textFontFamily: snap.fontFamilies.text,
    })
  }
  syncTheme(ctx.theme.getTheme())

  ctx.effect(function* () {
    yield ctx.on('theme/change', syncTheme)

    // 2. 监听面板激活态：首次打开或切回面板时加载上下文，离开时停止活跃运行轮询
    let pollTimer: ReturnType<typeof setInterval> | undefined
    const stopPolling = (): void => {
      if (pollTimer !== undefined) { clearInterval(pollTimer); pollTimer = undefined }
    }
    yield () => { stopPolling() }

    yield ctx.layout.panelInfo.subscribe(() => {
      const active = ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID
      storeInstance.actions.setPanelVisible(active)
      if (active) {
        void bootstrapAndRefresh(api, storeInstance)
        if (pollTimer === undefined) {
          pollTimer = setInterval(() => {
            if (storeInstance.getSnapshot().hasActiveRuns) {
              void refreshRunsAndOverview(api, storeInstance)
            }
          }, 3_000)
        }
      } else {
        stopPolling()
      }
    })

    // 3. 原子注册主面板与侧栏入口（按角色守卫动态挂载/卸载）
    // 阶段 1 LocalFixtureProvider 默认返回 ADMIN；阶段 4 接 Spring 后随登录角色动态控制
    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      store: sharedStore,
      inject: () => createBenchmarkActionsFace(api, storeInstance),
    }, BenchmarkPage))

    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 10,
      label: () => 'Benchmark',
    }, BenchmarkIcon))
  }, 'paper-benchmark: mount')
}
```

> **为什么这样写最稳**：
> * `ctx.effect(function* () { ... })` 保证插件禁用、卸载或 HMR 重载时，所有监听、轮询定时器、`main` 与 `sidebar.panellist` 插槽以及样式标签全部原子撤回，零泄漏；
> * `sharedStore` 跨重挂载保持当前筛选条件与激活页签，切换宿主明暗主题或字体后完全不丢失页面状态。

### 4.2 声明式 Store 状态与双入口联动收敛纯函数
基于 `@deepseek-ai/dsh-client-store` 的 `defineStore` 定义 `BenchmarkStoreState`：
```ts
export interface BenchmarkStoreState {
  // 宿主联动
  readonly panelVisible: boolean
  readonly themeRevision: number
  readonly colorScheme: 'light' | 'dark'
  readonly contentFontSize: number

  // 导航与双入口作用域（永远收敛到合法的 (agentKey, suiteVersionId) 对）
  readonly activeTab: 'overview' | 'cases' | 'suites' | 'runs' | 'report' | 'rsi'
  readonly entryMode: 'agent' | 'suite'
  readonly selectedAgentKey: string
  readonly selectedSuiteVersionId: string

  // 业务数据切片与加载态
  readonly loading: boolean
  readonly error: { code: string; message: string } | null
  readonly dataSourceMode: 'local-fixture' | 'spring-http'
  readonly agents: readonly AgentOption[]
  readonly suites: readonly SuiteVersionSummary[]
  readonly trendPoints: readonly TrendPoint[]
  readonly overviewSummary: OverviewSummary | null
  readonly cases: readonly CaseSummary[]
  readonly runs: readonly RunSummary[]
  readonly comparison: ComparisonReport | null
  readonly feedbackItems: readonly FeedbackItem[]
  readonly rsiExperiments: readonly RsiExperimentSummary[]

  // 页内筛选与弹窗状态
  readonly caseFilters: { reviewStatus: string | 'ALL'; kind: 'QA' | 'TASK' | 'ALL'; q: string }
  readonly runFilters: { status: string | 'ALL'; outcomeFilter?: string }
  readonly compareSelection: { baselineRunId: string | null; candidateRunId: string | null; diffFilter: string | 'ALL' }
  readonly modal:
    | { kind: 'none' }
    | { kind: 'case-detail'; caseVersionId: string | null; mode: 'view' | 'create' | 'edit' }
    | { kind: 'suite-members'; suiteVersionId: string }
    | { kind: 'new-suite-version' }
    | { kind: 'run-detail'; runId: string }
    | { kind: 'new-run'; presetSuiteVersionId?: string }
    | { kind: 'feedback-convert'; feedbackId: string }
  readonly toast: { id: number; text: string; tone: 'info' | 'error' } | null
}
```

**双入口联动收敛纯函数（`src/shared/scope-convergence.ts`）**：
* `pickAgent(agentKey, currentSuiteId, suites)`：检查 `currentSuiteId` 是否兼容 `agentKey`；若不兼容，自动收敛为 `suites.find(s => s.compatibleAgents.includes(agentKey))?.suiteVersionId ?? ''`；
* `pickSuite(suiteId, currentAgentKey, suites)`：检查 `currentAgentKey` 是否兼容 `suiteId`；若不兼容，自动收敛为 `suite.compatibleAgents[0] ?? ''`；
* 纯函数 100% 单测覆盖，杜绝非法 `(agentKey, suiteVersionId)` 组合发往 Host。

---

## 5. DSH 原生控件复用、`--dsw-*` 主题与 ECharts 桥接

### 5.1 `@deepseek-ai/dsh-client-ui-primitives` 控件选用表（杜绝重复造轮子）
全部核对自 `vendor/dsh/packages/client/ui-primitives/README.md`：

| 维护台 UI 元素 | 使用的 DSH 原生控件 | 关键规范与易错点提醒 |
| --- | --- | --- |
| 6 大页签导航 | `SegmentedTabs`（`size="sm"`，34px 高） | 遵循左右键、Home/End 键盘导航；传入受控 `value`/`onChange` |
| 「按 Agent / 按评测集」切换 | `SegmentedControl` | 互斥双态切换，提供 `id` 与无障碍 `label` |
| 筛选状态芯片（用例态/运行态/差异态） | `Pill`（带 `active` + `onClick`） | **区分 `Pill` 与 `Tag`**：可点击筛选用 `Pill`，只读状态徽标用 `Tag` |
| 状态徽标（`APPROVED`/`COMPLETED`/`INFRA_ERROR` 等） | `Tag` + `StateDot` | `StateDot` 状态映射：`RUNNING`/`QUEUED`→`ongoing`、`COMPLETED`/`PASSED`→`done`、`FAILED`/`INFRA_ERROR`→`error`、`REVIEW_REQUIRED`→`warning`、`CANCELLED`/`NOT_RUN`→`idle` |
| 搜索框与表单输入 | `Input` | 严禁在 `Modal` 内用 React `autoFocus`，改用 `data-modal-autofocus` |
| 主操作与次操作按钮 | `Button`（`primary`/`outline`/`ghost`, `size="sm"`） | 复用宿主圆角与 0.5px hairline 边框 |
| 下拉选择器 / 行更多操作 | `Menu` + `MenuItemButton`（`portal`） | 开启 `portal` 防被表格滚动容器裁切 |
| 5 个业务弹窗 | `Modal` | 复用宿主 top-layer Escape/Tab 焦点回退机制，所有文案通过完整 label prop 传入 |
| 操作结果提示 | `Toast` | 动态 `holdMs = Math.min(8000, Math.max(3000, text.length * 80))`（参照 `PluginManagerPage.tsx:148`） |
| 逐例回答与 Diff 证据预览 | `MarkdownText`、`JsonBlock`、`DiffBlock` | 原生防 XSS 且自动跟随宿主代码字体与亮暗主题 |
| 业务表格与分页 | 自研 `DataTable.tsx`（CSS Modules） | 遵循 `docs/web-styling.md`：无第三方组件库、无 Tailwind、窄屏横向滚动 |

### 5.2 真实 `--dsw-*` 语义令牌与 ECharts 主题桥接
核对自 `vendor/dsh/packages/client/ui-theme/src/styles/design-platform.css`：

```ts
// src/client/theme/chart-tokens.ts
export interface ChartThemeTokens {
  readonly bg: string
  readonly surface: string
  readonly border: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly textTertiary: string
  readonly pass: string       // PASSED / IMPROVED
  readonly fail: string       // FAILED / REGRESSED
  readonly warn: string       // PENDING_REVIEW
  readonly infra: string      // INFRA_ERROR
  readonly idle: string       // NOT_RUN / UNCHANGED
  readonly accent: string     // 趋势主线
  readonly fontFamily: string
  readonly fontSize: number
}

export function readChartThemeTokens(): ChartThemeTokens {
  const s = getComputedStyle(document.body)
  const get = (v: string, fb: string): string => s.getPropertyValue(v).trim() || fb
  return {
    bg:            get('--dsw-alias-bg-base', '#ffffff'),
    surface:       get('--dsw-alias-card-fill', '#fafafa'),
    border:        get('--dsw-alias-border-l2', 'rgba(0,0,0,0.1)'),
    textPrimary:   get('--dsw-alias-label-primary', '#0f1115'),
    textSecondary: get('--dsw-alias-label-secondary', '#61666b'),
    textTertiary:  get('--dsw-alias-label-tertiary', '#81858c'),
    pass:          get('--dsw-alias-state-success-primary', '#22c55e'),
    fail:          get('--dsw-alias-state-error-primary', '#ec1313'),
    warn:          get('--dsw-alias-state-warn-primary', '#f59e0b'),
    infra:         get('--dsw-alias-state-done-primary', '#7c3aed'),
    idle:          get('--dsw-alias-state-idle-primary', '#d4d4d4'),
    accent:        get('--dsw-alias-state-business-primary', '#4176e6'),
    fontFamily:    get('--dsw-font-family', 'system-ui, sans-serif'),
    fontSize:      Number.parseInt(get('--dsh-content-font-size', '14'), 10) || 14,
  }
}
```

### 5.3 三类 ECharts 组件精确实现规则
1. **`TrendLineChart.tsx`（概览页历史趋势折线图）**：
   * 仅展示当前 `(agentKey, suiteVersionId)` 下 `COMPLETED` 运行按 `completedAt` 升序排列的数据；
   * 按 `conditionGroupKey` 分组构造独立 `series`（同条件连线，不同条件断开，杜绝误导性连线）；`passRate === null`（分母为 0）传 `null` 且设 `connectNulls: false` 留空；
   * Tooltip 展示：完成时间、发布版本 `agentReleaseId`、通过率（`passed / decidable`）、覆盖率（`decidable / total`）；点击数据点调用 `onSelectRun(runId)` 打开运行详情弹窗。
2. **`OutcomeBarChart.tsx`（运行详情 / 报告结果分布柱状图）**：
   * 固定 5 类柱条：`PASSED`、`FAILED`、`INFRA_ERROR`、`PENDING_REVIEW`、`NOT_RUN`，合计等于 `totalCases`；点击任意柱条调用 `onFilterVerdict(verdict)` 联动筛选下方逐例结果表（再次点击清除筛选）。
3. **`ComparisonDiffChart.tsx`（回归对照差异计数柱状图）**：
   * 消费全量 `comparison.diffCounts`（`improved`、`regressed`、`unchanged`、`incomparable`），不受逐例表分页和筛选影响；点击联动筛选逐例差异表。
4. **生命周期管理**：三类组件均通过 `ResizeObserver` 监听容器尺寸调用 `chart.resize()`；依赖 `[option, themeRevision]` 更新；组件 `unmount` 时必调 `chart.dispose()` 与 `observer.disconnect()`。

---

## 6. 六大视图与五个弹窗的详细交互设计

| 视图 / 弹窗 | 核心区域与展示内容 | 关键交互与状态守卫 |
| --- | --- | --- |
| **顶栏 `ScopeToolbar`** | 左侧 `SegmentedControl`（按 Agent / 按评测集）+ 两个联动下拉 `Menu` + 右侧数据源徽标（`Local Fixture` / `Spring`）与刷新按钮 | 切换一级维度自动调用 `pickAgent`/`pickSuite` 收敛二级维度，触发当前页重拉 |
| **1. `OverviewTab`（评测概览）** | 4 张 `KpiCard`（当前基线通过率、最新通过率、最新覆盖率、近期待复核数）+ `TrendLineChart` + 双入口独立汇总表（按 Agent 看各评测集 / 按评测集看各发布版本，严禁跨行求平均）+ 近期运行列表 | 点击趋势点或运行行打开 `RunDetailModal`；分母为 0 显示 `—` |
| **2. `CasesTab`（用例库）** | 状态 `Pill` 筛选（全部/草稿/待审/已通过/已退回）+ 类型筛选（`QA`/`TASK`）+ 搜索 `Input` + 「新建用例」按钮 + `DataTable`（含「被哪些评测集引用」列） | 点击行开 `CaseDetailModal`；已审核用例锁定编辑，提供「基于此版新建草稿版本」入口 |
| **3. `SuitesTab`（评测集）** | 用途筛选（普通回归 / RSI 训练 / 验证 / 独立测试）+ 「发布新评测集版本」按钮 + 冻结评测集卡片列表（展示语料修订、成员数、兼容 Agent） | 展开卡片预览冻结成员，点击「成员清单」开 `SuiteMembersModal`；点击「以此集发起运行」直达 `NewRunModal` 并预填 |
| **4. `RunsTab`（评测运行）** | 运行状态 `Pill` 筛选 + 「发起运行」按钮 + `DataTable`（运行 ID、发布版本、冻结集、进度计数、通过率/覆盖率、耗时、操作列） | 进行中运行每 3 秒自动轮询更新；支持一键「取消」与「按原清单复跑」（依赖缺失弹出 Toast 列出缺失项） |
| **5. `ReportCompareTab`（结果与对照）** | 基线卡片（「将已完成运行设为基线」按钮，仅 `COMPLETED` 可选）+ 两次运行选择器 + **可比性守卫横幅**（不可比时明确列出 5 项差异原因，隐藏汇总涨跌）+ `ComparisonDiffChart` + 逐例差异表 | 点击柱条筛选差异表；点击任意逐例行展开原始回答、引用定位与 `DiffBlock` 对比 |
| **6. `FeedbackRsiTab`（反馈与 RSI）** | 上区：待审核点踩列表（展示授权范围、版本与模型来源标签，操作「脱敏转用例 / 忽略」）；下区：RSI 实验卡片与轮次记录（展示父版本、候选 Diff 摘要、选择理由与独立测试对照） | 阶段 1 在本地 Fixture 中完整验证反馈转用例入库与 RSI 实验详情查看；阶段 3/4 接入真实 ARSI 引擎 |

---

## 7. 阶段 1 实施拆分与双端验证清单

### 7.1 建议实施顺序（6 个原子提交步骤）
1. **S1 · 插件工程与 `tsdown` 构建基线**：配置 `clients/dsh-plugin/package.json`、`tsconfig.json`、`tsdown.config.ts`（复刻 `PLATFORM_MODULES` external + CJS 工厂包裹 + LightningCSS CSS Modules），编译出可被 `dsh web` 加载的最小 React + `ui-primitives` 面板。
2. **S2 · 共享契约与 Host RPC 引擎**：落地 `src/shared/*`、`src/host/index.ts`、`router.ts` 与 `local-fixture-provider.ts`（18 个 RPC 方法 + 业务校验 + 本地持久化），补齐 Host 单测。
3. **S3 · Client Store、双入口收敛与主题桥接**：落地 `benchmark-store.ts`、`client-api.ts`、`chart-tokens.ts` 与 `ScopeToolbar.tsx`，验证 `ctx.theme` 实时联动。
4. **S4 · ECharts 3 组件与前 3 个视图**：落地 `TrendLineChart`、`OutcomeBarChart`、`ComparisonDiffChart`、`OverviewTab`、`CasesTab`、`SuitesTab` 及对应弹窗。
5. **S5 · 后 3 个视图与弹窗闭环**：落地 `RunsTab`（含轮询/取消/复跑）、`ReportCompareTab`（含可比性守卫与人工复核）、`FeedbackRsiTab` 及剩余弹窗。
6. **S6 · 双端实机挂载验证与测试补齐**：在 Linux `dsh web` 与 Windows 社区 DSH Desktop Next 完成 10 项验收并记录版本与实测结果。

### 7.2 本地构建、挂载与验收命令

```bash
# 1. 构建并跑阶段 1 插件单测（Node 24 + pnpm 11.x）
pnpm --dir clients/dsh-plugin install --frozen-lockfile
pnpm --dir clients/dsh-plugin run typecheck
pnpm --dir clients/dsh-plugin run test
pnpm --dir clients/dsh-plugin run build

# 2. 在隔离临时 DSH_HOME 挂载并启动 Linux dsh web 验证
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$(pwd)/clients/dsh-plugin"
dsh web --host 127.0.0.1 --port 3080
# 或使用固定源码 vendor/dsh/ 启动（见 vendor/README.md）
```

### 7.3 阶段 1 完成验收清单（10 项必过）
1. **挂载与卸载**：Linux `dsh web` 与 Windows 社区 `DSH-NEXT-2.0.24-next` 侧栏出现 `Benchmark` 入口，点击在 `main` 区域无报错渲染；禁用/卸载插件后侧栏与 `<style data-plugin="...">` 干净移除、零报错；
2. **主题与字体跟随**：在 DSH Settings 切换浅色/深色/跟随系统主题及调整字号，6 个视图、弹窗与 3 类 ECharts 图表同步重绘且当前筛选条件与激活页签不丢失；
3. **载体无关 RPC 安全**：浏览器 DevTools 确认全部请求走 DSH 原生 `/api` 连接通道（无自建裸 HTTP 端口），跨站 Origin 请求被宿主 `connection.admit` 拒绝；
4. **双入口收敛**：切换 Agent / 评测集时二级选项自动收敛为合法兼容项，概览表绝不跨评测集求平均；
5. **用例审核与锁定**：新建草稿 → 提交审核 → 退回（必填理由）→ 修订再通过；编辑已审核用例收到 `CASE_VERSION_LOCKED` 提示并可创建新草稿版本；
6. **评测集冻结**：发布含空集/未审核用例被拒绝，发布合规评测集后可在成员弹窗查看冻结有序列表，用例表反向显示被引用评测集；
7. **运行与复跑**：发起新运行插入 `QUEUED` 并自动轮询推进至完成；支持取消保留部分结果；模拟缺失依赖复跑弹出明确缺失项提示；
8. **人工复核与基线**：在 `REVIEW_REQUIRED` 运行中复核最后一条 `PENDING_REVIEW` 用例后，运行自动转 `COMPLETED` 且禁止二次复核，并可设为基线；
9. **可比性守卫与图表联动**：不可比运行拒绝输出通过率涨跌并列明原因；分母为 0 展示 `—` 且折线留空；点击结果柱图与差异柱图正确联动筛选表格；
10. **状态持久与窄屏适配**：重启 DSH Host 后本地 Fixture 改动保持可恢复；768px 窄窗口下表格横向滚动、弹窗焦点捕获与 Escape 关闭正常。
