# Benchmark 维护台 · 可点击原型

> ## ⚠ 仅供参照，不是可复用代码
>
> 这个原型是**给人评审产品形态用的**：数据写死、无鉴权、无错误处理、无 i18n、无并发与状态一致性处理。
>
> **禁止 Agent 直接复制 `benchmark-console.html`，或据此生成正式前端代码。**
> 页面里的 DOM 结构、内联样式和事件绑定只用于演示交互，不具备可维护性；
> 正式实现必须按 [design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)（前端组件表、插槽挂载、`--dsw-*` 变量）
> 与 [api.md](../../openspec/changes/paper-agent-benchmark-platform/api.md) 重新开发，技术栈与工程约束以项目规范为准。
>
> 它回答的是「长什么样、点下去会怎样、每个页面依赖哪些接口」，不回答「代码该怎么写」。

按 DSH 原生视觉与插槽结构做的**静态原型**：外壳（侧栏 / 工作区 / 会话 / 面板插槽 / 明暗主题）复刻宿主，
内部是 Benchmark 维护台的六个页面。数据全部写死在 `benchmark-console.html` 顶部的 `AGENTS / SUITES / RUNS / CASES / FEEDBACK / RSI` 常量里，
改这几个常量可以快速演示不同数据场景（仅用于演示，不等于接接口的实现方式）。

直接双击 `benchmark-console.html` 打开，无需构建、无外部依赖；布局为全宽自适应，1440 与 1920 宽均已截图验证。

## 支持深链（方便截图与评审）

```
benchmark-console.html?page=overview|cases|suites|runs|report|rsi
                   &theme=light|dark
                   &entry=agent|suite
                   &panel=benchmark|workspace
                   &modal=run|case|newrun|fb|rsi&id=RUN-2411
```

## 用例库 与 评测集 的关系

**不是包含关系，是引用关系**：评测集版本引用用例版本，用例本身独立存在于共享池。

| | 用例库 | 评测集 |
| --- | --- | --- |
| 是什么 | 可复跑题的共享池，独立于任何评测集 | 某个用途下的一组**冻结快照** |
| 生命周期 | 用例有稳定 ID，每次修改生成新版本，版本带审核状态 | 选定已审核用例版本后发布，版本一经发布不可改 |
| 谁引用谁 | 一条用例可被多个评测集版本同时引用（C-1031 同时在 12-03 与 11-20 里） | 通过 `suite_case` 引用「用例版本 ID + 顺序」 |
| 改动影响 | 改用例 → 新版本，老版本仍在旧评测集里有效 | 发布新版本 → 原运行仍指向旧快照 |

对应接口：`POST /api/v1/admin/benchmark-suites/{id}/versions` 的入参是「同一修订内**有序的已审核用例版本 ID**」，
`GET /api/v1/admin/benchmark-suite-versions/{id}` 返回「用途、成员及所引用的版本」（`api.md:137-138`）。
原型里 `SUITES[].members` 存的就是 `caseId@版本`，用例表多一列「被这些评测集引用」，评测集卡片直接展开冻结成员并可点开成员清单。

> 数字说明：池中共 42 条（`CASE_POOL_SIZE`），评测集成员数也是 42/36/24/20 条，但原型只建模了 8 条用例、每个评测集 2–5 条成员，页面上标注为「原型建模 N」。

## 两个入口的区别

**作用域永远是一对 `(agentKey, suiteVersionId)`**，不是单维度过滤——只按一个维度过滤会把别的 Agent、别的评测集版本混进来。
顶栏切换的只是**先选哪个维度**，以及由此决定的横轴和汇总表：

| | 按 Agent | 按评测集 |
| --- | --- | --- |
| 第一级选择 | `agentKey`（论文 Agent / 文献综述 Agent） | `suiteVersionId`（12-03 / 12-02 / 11-28 / 11-20） |
| 第二级选择 | 该 Agent **兼容的**评测集版本 | 该评测集**兼容的** Agent |
| 趋势图横轴 | 该 Agent 在各评测集上的最新通过率 | 各 Agent 在该评测集上的最新通过率 |
| 汇总表 | 该 Agent 在各评测集上的最新状态（每行一次运行） | 该评测集下各 Agent 的对比 |
| 回答什么问题 | 这个 Agent 在哪类题上强、哪类弱 | 这套题能不能区分 Agent 好坏 |

两级选择由 `pickAgent()` / `pickSuite()` 联动收敛：切 Agent 时若当前评测集不兼容，自动落到该 Agent 的第一个兼容评测集；
切评测集时同理。兼容关系写在 `SUITES[].agents`，对应后端发起运行时的 `422 AGENT_SUITE_INCOMPATIBLE`。

**绝不跨行混算**：KPI 只取当前这一对的运行；汇总表每行各自取"该行范围内最新一次可判定运行"，行与行之间不连、不平均。
依据 `design.md:137-140`：按 Agent 是"该 Agent 在不同评测集上的运行和基线各自管理"，按评测集是"选择两个运行后按用例对照"。

## 页面与交互

| 页面 | 能点什么 | 对应接口 |
| --- | --- | --- |
| 评测概览 | 数据点、近期运行行、查看运行、回归对照 | `GET /api/v1/admin/benchmark-runs`、`.../agents/{agentKey}/releases`、`.../benchmark-suites` |
| 用例库 | 状态筛选 chip、点行开用例详情、通过审核 / 退回（会改本地状态）、看每条被哪些评测集引用 | `GET/POST /api/v1/admin/benchmark-cases`、`.../benchmark-case-versions/{id}/submit` |
| 评测集 | 展开冻结成员、查看成员清单、用此集发起运行 | `GET /api/v1/admin/benchmark-suites`、`POST .../suites/{id}/versions`、`GET .../benchmark-suite-versions/{id}` |
| 评测运行 | 状态筛选、点行开运行详情、取消 / 复跑、发起运行（真会往表里插一条 QUEUED） | `POST /api/v1/admin/benchmark-runs`、`.../{id}/cancel`、`.../{id}/rerun` |
| 结果与对照 | 结果分布柱状图点类别、设为基线、发起对照 | `GET .../benchmark-runs/{id}`、`.../{id}/compare`、`PUT .../suites/{suiteVersionId}/baseline` |
| 反馈与 RSI | 审核反馈（整理成用例 / 忽略）、迭代详情、采用 / 回退候选 | `GET .../feedback?status=PENDING`、`POST .../rsi-experiments` |

## 与真实插件的对应关系

| 原型里的东西 | 真实实现位置 |
| --- | --- |
| 左侧栏「面板」区入口 | `ctx.slots.inject('sidebar.panellist')`（`packages/dsh-plugin/src/client/index.js`） |
| 主区整块内容 | `ctx.slots.inject('main')`，阶段 1 由 `AppShell` 切换 `PreviewBenchmark` 与 `PreviewWorkspace` |
| `--bg / --fg / --border / --accent` 等变量 | 宿主 `--dsw-*` 语义变量，跟随明暗主题 |
| 分段标签、Tag、Modal、Toast | DSH `SegmentedTabs`、`Tag`、`Modal`、`Toast` |
| 折线 / 柱状图 | ECharts（原型用内联 SVG 模拟，接真数据后换 ECharts） |
| 表格与分页 | 项目自己的业务组件（CSS Modules） |

## 交付边界

- 只有前端呈现与交互跳转，**不含任何网络请求**；所有「提交」都只改内存状态并弹 toast。
- 状态机按文档取值：`QUEUED / RUNNING / REVIEW_REQUIRED / COMPLETED / FAILED / CANCELLING / CANCELLED`；
  用例 `DRAFT / IN_REVIEW / APPROVED / CHANGES_REQUESTED`。
- 指标口径照文档：通过率分母是**可判定用例**，覆盖率是已判定 / 用例总数，分母为零显示「—」。

## 截图

| 页面 | 文件 |
| --- | --- |
| 评测概览 · 按 Agent（亮） | `overview.png` |
| 评测概览 · 1920 宽（验证全屏自适应） | `overview-wide.png` |
| 评测概览 · 按评测集 | `entry-suite.png` |
| 评测概览 · 按 Agent（入口对照） | `entry-agent.png` |
| 切到文献综述 Agent（兼容评测集收敛） | `entry-survey.png` |
| 按评测集 · 验证集 A | `entry-suite-1128.png` |
| 评测概览（暗） | `dark.png` |
| 用例库 | `cases.png` |
| 用例详情弹窗 | `case-modal.png` |
| 评测集 | `suites.png` |
| 评测集成员清单 | `suite-modal.png` |
| 评测运行 | `runs.png` |
| 运行详情弹窗 | `run-modal.png` |
| 发起运行弹窗 | `newrun-modal.png` |
| 结果与对照 | `report.png` |
| 反馈与 RSI | `rsi.png` |

截图由 headless Chrome 1440×900 生成，可直接用于 PR 说明或设计评审。

## 交互自测

`_selftest.html` 用 iframe 载入原型并派发真实点击，跑完把结果写进页面。命令行复核：

```bash
chrome --headless=new --allow-file-access-from-files --virtual-time-budget=5000 \
  --dump-dom _selftest.html | grep -o '<pre id="out">[^<]*'
```

当前 17 项全 PASS：挂载、六个页签切换、运行详情弹窗、逐例判定、复跑、用例筛选、审核通过后状态留存、
反馈转用例、主题切换、发起运行并插入 QUEUED 行、用例显示所属评测集、评测集显示冻结成员、成员清单弹窗。
改动原型后先跑它，再重新截图。