# Paper Agent 界面原型（Benchmark 维护台 + 论文工作台）

本目录有两份独立的可点击原型：

| 文件 | 内容 |
| --- | --- |
| `benchmark-console.html` | Benchmark 维护台六页 |
| `workspace-workbench.html` | 论文工作空间三段式前台（左 LaTeX 源码 / 右渲染占位 / 下方聊天框与工作区选择） |

以下先讲维护台原型；论文工作台的说明见文末[论文工作台原型](#论文工作台原型)。

> ## ⚠ 仅供参照，不是可复用代码
>
> 这个原型是**给人评审产品形态用的**：数据写死、无鉴权、无错误处理、无 i18n、无并发与状态一致性处理。
>
> **禁止 Agent 直接复制 `benchmark-console.html`，或据此生成正式前端代码。**
> 页面里的 DOM 结构、内联样式和事件绑定只用于演示交互，不具备可维护性；
> 正式实现必须按 [design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)（前端组件表、插槽挂载、`--dsw-*` 变量）
> 与 [api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) 重新开发，技术栈与工程约束以项目规范为准。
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

**不是包含关系，是引用关系**：评测集业务记录引用具体用例业务记录，用例本身独立存在于共享池。

| | 用例库 | 评测集 |
| --- | --- | --- |
| 是什么 | 可复跑题的共享池，独立于任何评测集 | 某个用途下的一组**冻结清单** |
| 生命周期 | 用例以稳定 `caseKey` 归组，每条可审核记录有自己的 `benchmarkCaseId` 和 `versionNo` | 选定已审核用例业务记录后发布，发布记录不可改 |
| 谁引用谁 | 一条用例业务记录可被多个评测集业务记录同时引用（C-1031 同时在 12-03 与 11-20 里） | 通过 `benchmark_suites.case_ids` 有序 JSON 引用「`benchmarkCaseId` + 顺序」 |
| 改动影响 | 改用例 → 新业务记录和新 `benchmarkCaseId`，旧记录仍在旧评测集里有效 | 修改评测集 → 新业务记录和新 `benchmarkSuiteId`，原运行仍指向旧快照 |

对应接口：`POST /api/v1/admin/benchmark-suites/{benchmarkSuiteId}/versions` 的入参是「同一修订内**有序的已审核 `benchmarkCaseId`**」，返回新的 `benchmarkSuiteId`；
`GET /api/v1/admin/benchmark-suites/{benchmarkSuiteId}` 返回「用途、成员及所引用的用例记录」。
原型里 `SUITES[].members` 存的就是 `benchmarkCaseId@versionNo`，用例表多一列「被这些评测集引用」，评测集卡片直接展开冻结成员并可点开成员清单。

> 数字说明：池中共 42 条（`CASE_POOL_SIZE`），评测集成员数也是 42/36/24/20 条，但原型只建模了 8 条用例、每个评测集 2–5 条成员，页面上标注为「原型建模 N」。

## 两个入口的区别

**作用域永远是一对 `(agentKey, benchmarkSuiteId)`**，不是单维度过滤——只按一个维度过滤会把别的 Agent、别的评测集记录混进来。
顶栏切换的只是**先选哪个维度**，以及由此决定的横轴和汇总表：

| | 按 Agent | 按评测集 |
| --- | --- | --- |
| 第一级选择 | `agentKey`（论文 Agent / 文献综述 Agent） | `benchmarkSuiteId`（12-03 / 12-02 / 11-28 / 11-20） |
| 第二级选择 | 该 Agent **兼容的**评测集业务记录 | 该评测集**兼容的** Agent |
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
| 用例库 | 状态筛选 chip、点行开用例详情、通过审核 / 退回（会改本地状态）、看每条被哪些评测集引用 | `GET/POST /api/v1/admin/benchmark-cases`、`.../benchmark-cases/{benchmarkCaseId}/submit`、`.../review` |
| 评测集 | 展开冻结成员、查看成员清单、用此集发起运行 | `GET /api/v1/admin/benchmark-suites`、`GET/PUT .../benchmark-suites/{benchmarkSuiteId}`、`POST .../versions` |
| 评测运行 | 状态筛选、点行开运行详情、取消 / 复跑、发起运行（真会往表里插一条 QUEUED） | `POST /api/v1/admin/benchmark-runs`、`.../{id}/cancel`、`.../{id}/rerun` |
| 结果与对照 | 结果分布柱状图点类别、设为基线、发起对照 | `GET .../benchmark-runs/{id}`、`.../{id}/compare`、`PUT .../benchmark-baselines/{agentKey}/suites/{benchmarkSuiteId}` |
| 反馈与 RSI | 审核反馈（整理成用例 / 忽略）、迭代详情、采用 / 回退候选 | `GET .../feedback?status=ACTIVE`、`POST .../rsi-experiments` |

## 与真实插件的对应关系

| 原型里的东西 | 真实实现位置 |
| --- | --- |
| 左侧栏「面板」区入口 | `ctx.slots.inject('sidebar.panellist')`（`packages/dsh-benchmark/src/client/index.js`） |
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

---

# 论文工作台原型

`workspace-workbench.html` 是阶段 1 论文 Agent 前台的界面原型，对应 [R02 规格](../../specs/002-dsh-workspace-preview/spec.md)。同样**仅供评审产品形态**，数据写死、无鉴权、右侧渲染是静态排版占位，**不执行真实 LaTeX 编译**。

## 版式

上中下三段：上方左右并排两个 pane（左 LaTeX 源码、右渲染结果），下方是聊天框，聊天框内嵌工作区选择器。对应 FR-002。

左侧源码 pane 内部再分两栏：**文件树**（资源管理器，列出该工作区的 `.tex`、`.bib`、图片与样式文件，当前文件高亮）+ **带行号的源码**。点文件树切换当前文件。

**回答与文档双向定位**（解决「看回答要自己找位置」）：每条 AI 回答带 `↗ 文件 · 行号` 定位标记，点击后源码与渲染同时高亮该处；反向点源码行或渲染段落，聊天区会滚回并高亮对应回答。对话区支持收起文档与最大化，也可拖动分隔条调高度。

## 支持深链

```
workspace-workbench.html?theme=light|dark
                       &ws=<workspaceId>
                       &list=ok|empty|error|loading
                       &menu=1
```

## 可演示的交互

| 交互 | 预期结果 |
| --- | --- |
| 点侧栏工作区或底部选择器 | 源码与渲染同时切换为该工作区的样例，选择器显示新工作区（FR-006） |
| 选择器菜单里的「模拟：工作区列表加载失败」 | 回退到默认样例并显示状态提示，页面不空白（FR-007） |
| 选择器菜单里的「模拟：宿主无已注册工作区」 | 同上，显示空列表状态 |
| 顶栏主题按钮 / `?theme=dark` | 明暗切换，当前工作区选择不丢失（FR-009） |
| 点回答里的 `↗ §3 结论 · L23` 定位标记 | 左侧源码滚到并高亮该行，右侧渲染高亮对应段落，该条回答加标记（回答 → 文档） |
| 点源码某一行 | 若该行关联了回答，右侧聊天滚回并高亮那条回答（文档 → 回答）；无关联则提示 |
| 点渲染区某段 | 同上，按段落定位回回答 |
| 「收起文档」按钮 | 隐藏上方源码与渲染，对话区独占页面，便于读长回答 |
| 「最大化」按钮 | 对话区扩展到接近整屏 |
| 拖动两栏与对话之间的分隔条 | 手动调整对话区高度 |
| 点文件树里的文件 | 选中态转移到该文件（原型只有一份源码样例，切换文件仅演示选中态） |
| 源码区「行号」「换行」 | 行号显示与自动换行开关 |
| 渲染区「如何启用编译」 | 提示原型不编译，真实编译属后续阶段（FR-004） |
| 收窄窗口到 900px 以下 | 左右两栏改为上下堆叠，三段结构保持（FR-008） |

## 与真实实现的对应关系

| 原型里的东西 | 真实实现位置 |
| --- | --- |
| 左侧栏「论文工作空间」 | `sidebar.panellist`，面板标识 `paper-benchmark-preview` |
| 三段式区域 | `packages/dsh-benchmark/src/client/index.js` 的 `WorkspaceWorkbench` |
| 文件树 | 阶段 1 为随包交付的样例树；真实读取工作区目录属后续的文件桥接（R13） |
| 工作区选择器选项 | 宿主 `workspaces` 服务的只读列表快照（`items[].workspaceId/title/path`） |
| 颜色与字体变量 | 宿主 `--dsw-*` 语义变量 |

## 交付边界

- 右侧渲染是静态排版占位，**不接 TeX 引擎**；LaTeX 编辑与写回文件也不在阶段 1 范围。
- 工作区列表是写死的样例；真实实现只读取宿主列表，不创建、重命名或删除工作区。
- 聊天记录是静态样例，输入区不可发送。

## 截图

| 场景 | 文件 |
| --- | --- |
| 亮色 · 默认工作区 | `ws-light.png` |
| 点击定位标记后（源码 L23 与 §3 结论同时高亮） | `ws-located.png` |
| 深色 · 工作区选择器展开 | `ws-dark.png` |
| 窄窗口（760 宽）· 两栏上下堆叠 | `ws-narrow.png` |

## 交互自测

```bash
chromium --headless=new --no-sandbox --allow-file-access-from-files \
  --virtual-time-budget=8000 --dump-dom _ws_selftest.html \
  | sed -n 's/.*<div id="out">\(.*\)<\/div>.*/\1/p'
```

当前 37 项全 PASS：三段结构、文件树条目与当前文件高亮、源码行数与语法高亮、渲染占位标注、
选择器默认值、工作区切换联动、文件点击选中态、列表失败与空列表回退、主题切换、行号开关，
以及回答→源码/渲染定位、源码行→回答反查、收起文档、最大化对话区。
改动原型后先跑它，再重新截图。
