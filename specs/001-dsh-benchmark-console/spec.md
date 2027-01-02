# 阶段 1 需求规格 · DSH 插件挂载与前后台预览

**Feature Directory** `specs/001-dsh-benchmark-console`

**Created** 2026-12-09

**Status** 已验证（DSH Web `0.2.2-rc.5` 已实机复验双侧栏入口、6 页签与基础交互；模型选择、运行列表/详情模型名称与标识、同评测集异模型对照摘要已通过 `npm run check`、`node --test` 与页面点击/截图复验；生产模式默认不注入演示运行/反馈等业务数据，空状态 6 页签已实机验证；Windows Task 1.0 仍另行跟踪）

**关联变更** `paper-agent-benchmark-platform / R01`

## 1. 背景

仓库原有的 `clients/dsh-plugin/` 插件原型仅包含单一占位页，R01 已将其整理迁入 `packages/dsh-benchmark/` 外部插件包。阶段 1 在本机 DSH Web 验证插件装载与**双侧栏独立面板入口**的展示与交互链路：左侧栏注册 `Benchmark · 维护台` 与 `论文工作空间` 两个独立选项，由宿主侧栏直接切换两页。Benchmark 维护台基于内置本地假数据实现 6 大页签、双入口与按钮/弹窗交互（暂不接后端与数据库）；发起评测时可从演示模型部署中选择目标模型，运行列表与结果详情显示模型名称和版本标识。论文前台是三段式工作台（左文件树与 LaTeX 源码、右渲染占位、下方带工作区选择的聊天框）。[插件源码入口](../../packages/dsh-benchmark/src/client/index.js) · [OpenSpec 父需求](../../openspec/changes/paper-agent-benchmark-platform/specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览) · [模型部署与可比组](../../openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md#requirement-模型部署与可比组)

## 2. 架构

使用项目锁定的 DSH `0.2.2-rc.5`。R01 已将预览原型整理迁入 `packages/dsh-benchmark/` 外部插件包：模块源码拆分在 `src/client/`（维护台数据/视图、工作台样例/视图、样式与入口），由零外部依赖脚本 `scripts/build-client.mjs` 构建经典脚本产物 `dist/client.js`（`exports["./client"]` 指向 `./dist/client.js`）；包清单与随包注册补丁放在包根，项目 Web 覆盖放在仓库根目录的 `profiles/web/cordis.patch.yml`。维护者将插件链接到临时 DSH home 的 `web` profile，通过 `dsh --profile web --patch` 显式传入覆盖文件。[插件与配置目录示例](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置)

Browser 模块复用宿主 React 与 `workspaces` 服务，两页通过 `--dsw-alias-*` / `--ds-font-family-code` 变量沿用宿主主题和字体。插件在宿主侧栏 `sidebar.panellist` 与主面板 `main` 分别注册两个独立条目（`paper-benchmark-preview` 对应 `Benchmark · 维护台`，`paper-workspace-workbench` 对应 `论文工作空间`），由宿主侧栏直接切换页面，并通过插件会话级内存存储保留跨面板切换时的本地状态。[阶段 1 页面设计](../../docs/design/phase1-dsh-benchmark-plugin.md#模块)

```mermaid
flowchart TB
    profiles["项目 Web 覆盖 · profiles/"]
    host["本机 DSH Host"]
    plugin["项目 Cordis 插件包 · packages/dsh-benchmark"]
    subgraph web["DSH Web 浏览器界面"]
        entry["Browser 入口 · dist/client.js"]
        sb1["宿主侧栏 · Benchmark · 维护台"]
        sb2["宿主侧栏 · 论文工作空间"]
        benchmark["R01 · Benchmark 维护台（6 页签 + 本地交互）"]
        workspace["R02 · 三段式论文工作台"]
        latex["文件树 + LaTeX 源码区"]
        render["渲染占位区"]
        chat["聊天框 · 宿主工作区选择"]

        entry -->|注册| sb1
        entry -->|注册| sb2
        sb1 -->|切换 main| benchmark
        sb2 -->|切换 main| workspace
        workspace --> latex
        workspace --> render
        workspace --> chat
    end
    profiles -->|"--patch"| host
    host -->|按包内补丁启用| plugin
    plugin -->|提供 Browser 模块| entry
```

## 3. 数据库设计

阶段 1 新增数据库表和持久化字段均为 0。下表列出预览使用的数据及其存放位置。

| 字段 | 字段类型 | comment |
| --- | --- | --- |
| 维护台会话假数据（R01） | 插件会话内存对象 | 保存在 `sessionStore` 中（含演示模型部署、运行列表、用例库、评测集、反馈、RSI 迭代及筛选/对照状态），跨面板切换不丢失，页面刷新后恢复内置初始样例。 |
| 演示模型部署（R01） | `{modelDeploymentId, displayName, modelId, revisionLabel}` | 仅用于阶段 1 本地预览。发起运行弹窗以下拉框选择，提交后所选模型部署 ID、展示名称与版本标识写入新运行记录。 |
| 运行模型展示（R01） | 运行记录中的模型部署引用 | 运行列表、结果详情及对照摘要展示模型名称与修订/指纹标识；不同模型不合并为同一 Agent 改进序列。 |
| 当前工作区与工作台状态（R02） | 工作区标识与布局枚举 | 保存在 `sessionStore` 中，默认取宿主当前工作区；选项只读自宿主工作区列表（服务缺失或异常时回退默认样例）。 |

## 4. 功能需求与用例

### 功能需求拆分

本规格是 R01 的实施与验收依据。R02 在同一插件包内新增独立侧栏入口 `论文工作空间` 与三段式前台，按其独立规格实施和验收。[需求拆分表](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) · [R02 规格](../002-dsh-workspace-preview/spec.md)

| 编号 | 功能需求 | 用例 |
| --- | --- | --- |
| R01 / FR-001 | 本机 DSH Web 必须通过官方入口装载项目插件包和 Web 覆盖配置，并在宿主侧栏注册独立的 `Benchmark · 维护台` 入口及对应主面板。项目插件和覆盖配置随 Paper Agent 仓库维护，DSH 子模块源码以版本锁为准。 | UC-01 |
| R01 / FR-002 | `Benchmark · 维护台` 必须基于本地假数据展示 6 大页签（评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI）、双入口切换，并支持发起评测运行、取消/复跑、人工复核、设为基线、用例审核/新建、发布评测集、反馈转用例/忽略、RSI 采用/回退等基础按钮交互。发起评测运行弹窗必须提供模型部署下拉选择，运行列表与结果详情必须显示所选模型名称和版本标识。 | UC-01 |
| R02 | 在同一插件的宿主左侧栏注册独立的 `论文工作空间` 入口，打开三段式论文工作台（左文件树 + LaTeX 源码、右渲染占位、下方聊天框与工作区选择），并能通过侧栏直接切回 `Benchmark · 维护台`。 | UC-02 |

### 用例图

```mermaid
flowchart LR
    maintainer["维护者"]
    subgraph plugin["阶段 1 · DSH 插件"]
        uc01(["UC-01 打开 Benchmark 维护台并操作本地按钮"])
        uc02(["UC-02 通过侧栏切换论文工作空间并返回维护台"])
    end
    maintainer --- uc01
    maintainer --- uc02
```

### 用例描述

| 用例 | 前置条件 | 操作 | 预期结果 |
| --- | --- | --- | --- |
| UC-01 · R01 维护台与本地交互 | 锁定版 DSH Web、`PATH` 上的 `pnpm`、临时 DSH home、项目包与 Web 覆盖文件可用。 | 通过 `web` profile 链接插件，用 `--patch` 加载项目文件。用 `--dump-config` 核对生效配置来源，启动后从宿主侧栏点击 `Benchmark · 维护台`，依次切换页签/入口，发起一次选择不同演示模型的运行，再操作用例审核、反馈转用例与 RSI 采用等按钮。 | 配置中可识别项目插件和 Web 覆盖来源，侧栏呈现独立维护台入口，6 页签与全部本地按钮/弹窗交互闭环生效；发起运行弹窗可选模型，运行列表和结果详情显示对应模型名称与版本标识，`vendor/dsh/` 工作树与锁定提交一致，满足 R01 / SC-001。 |
| UC-02 · R02 双侧栏切换 | R01 已通过验收，宿主已注册至少一个工作区。 | 在同一次 DSH Web 会话中点击宿主侧栏 `论文工作空间`，用底部选择器切换工作区并验证定位/折叠交互，再点击侧栏 `Benchmark · 维护台` 切回。 | 前台同时显示左文件树 + LaTeX 源码、右渲染占位和下方聊天框，切换工作区后两栏内容随之变化，切回维护台后保留先前本地状态，满足 R02 / SC-001 至 SC-005。 |

**DSH Web 阶段验收** 执行 UC-01 和 UC-02，确认浏览器控制台零报错，切换前后台后页面仍随宿主主题更新。记录实测 DSH 版本、插件提交、Web 覆盖文件及其加载结果、前后台各一张截图，以及工作区切换与回退的检查结果。[本机验证入口](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置)

**Windows 载体验证（Task 1.0）** 可与 R01 并行。首次启动并退出同版本官方 DSH Desktop Windows x64 后，用 `desktop` profile 安装同一插件并重启。验证侧栏和主面板插槽、宿主 React、主题及字体联动，记录安装包、签名和实测版本。[阶段 1 验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
