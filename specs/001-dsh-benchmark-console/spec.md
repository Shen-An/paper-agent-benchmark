# 阶段 1 需求规格 · DSH 插件挂载与前后台预览

**Feature Directory** `specs/001-dsh-benchmark-console`

**Created** 2026-12-09

**Status** 已验证（DSH Web `0.2.2-rc.5` 实机通过，插件提交 `a909208124`；Windows Task 1.0 冒烟另行跟踪）

**关联变更** `paper-agent-benchmark-platform / R01`

## 1. 背景

仓库原有的 `clients/dsh-plugin/` 插件原型仅包含宿主侧栏入口和最小占位页，R01 已将其整理迁入 `packages/dsh-plugin/` 外部插件包。阶段 1 要在本机 DSH Web 验证插件装载和两页的展示路径，为论文工作空间与 Benchmark 后台建立共同入口。论文前台是三段式工作台（左 LaTeX 源码、右渲染占位、下方带工作区选择的聊天框），Benchmark 后台展示静态评测区域；两页内容均为静态样例或占位，已登录账号均可打开后台预览。[插件源码入口](../../packages/dsh-plugin/src/client/index.js) · [OpenSpec 父需求](../../openspec/changes/paper-agent-benchmark-platform/specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)

## 2. 架构

使用项目锁定的 DSH `0.2.2-rc.5`。R01 已将 `clients/dsh-plugin/` 的预览原型整理迁入 `packages/dsh-plugin/` 外部插件包。客户端源码放在包内的 `src/client/`，包清单与随包注册补丁放在包根，项目 Web 覆盖放在仓库根目录的 `profiles/`。架构以 `packages/dsh-plugin/` 和 `profiles/web/cordis.patch.yml` 为例。维护者按实际路径将插件链接到临时 DSH home 的 `web` profile，通过 `dsh --profile web --patch` 显式传入覆盖文件。[插件与配置目录示例](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置)

Browser 模块复用宿主 React，两页通过 `--dsw-*` 变量沿用宿主主题和字体。切换视图时保留同一个 `AppShell` 主面板实例。[阶段 1 页面设计](../../docs/design/phase1-dsh-benchmark-plugin.md#模块)

```mermaid
flowchart TB
    profiles["项目 Web 覆盖 · profiles/"]
    host["本机 DSH Host"]
    plugin["项目 Cordis 插件包 · packages/"]
    subgraph web["DSH Web 浏览器界面"]
        entry["Browser 入口"]
        sidebar["宿主侧栏 · sidebar.panellist"]
        panel["宿主主面板 · main / AppShell"]
        benchmark["R01 · Benchmark 后台预览"]
        workspace["R02 · 三段式论文工作台"]
        latex["LaTeX 源码区"]
        render["渲染占位区"]
        chat["聊天框 · 工作区选择"]

        entry -->|注册| sidebar
        entry -->|注册| panel
        sidebar -->|打开| panel
        panel -->|渲染| benchmark
        panel -->|渲染| workspace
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
| 页面标题 | 字符串 | Benchmark 后台有一个标题；论文工作台由三段区域各自的标题区分，均随预览组件打包。 |
| 当前视图（R02） | 枚举（Benchmark 后台、论文 Agent 前台） | 保存在当前 `AppShell` 实例的内存中，随页面选择更新。 |
| 当前工作区（R02） | 工作区标识或默认样例标识 | 保存在当前 `AppShell` 实例的内存中，默认取宿主当前工作区；选项只读自宿主工作区列表。 |

## 4. 功能需求与用例

### 功能需求拆分

本规格是 R01 的实施与验收依据。R02 在 R01 的主面板上增加前台预览，按其独立规格实施和验收。[需求拆分表](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) · [R02 规格](../002-dsh-workspace-preview/spec.md)

| 编号 | 功能需求 | 用例 |
| --- | --- | --- |
| R01 / FR-001 | 本机 DSH Web 必须通过官方入口装载项目插件包和 Web 覆盖配置，并在宿主侧栏提供可打开主面板的入口。项目插件和覆盖配置随 Paper Agent 仓库维护，DSH 子模块源码以版本锁为准。 | UC-01 |
| R01 / FR-002 | 主面板必须显示 Benchmark 后台标题和静态评测区域。 | UC-01 |
| R02 | 在同一主面板打开三段式论文工作台预览（左 LaTeX、右渲染占位、下方聊天框与工作区选择），并能切回 Benchmark 后台。 | UC-02 |

### 用例图

```mermaid
flowchart LR
    maintainer["维护者"]
    subgraph plugin["阶段 1 · DSH 插件"]
        uc01(["UC-01 打开 Benchmark 后台预览"])
        uc02(["UC-02 查看论文 Agent 前台并切回后台"])
    end
    maintainer --- uc01
    maintainer --- uc02
```

### 用例描述

| 用例 | 前置条件 | 操作 | 预期结果 |
| --- | --- | --- | --- |
| UC-01 · R01 后台预览 | 锁定版 DSH Web、`PATH` 上的 `pnpm`、临时 DSH home、项目包与 Web 覆盖文件可用。 | 通过 `web` profile 链接插件，用 `--patch` 加载项目文件。用 `--dump-config` 核对生效配置来源，启动后从宿主侧栏进入主面板。 | 配置中可识别项目插件和 Web 覆盖来源，主面板显示 Benchmark 标题和静态评测区域，`vendor/dsh/` 工作树与锁定提交一致，满足 R01 / SC-001。 |
| UC-02 · R02 前后台切换 | R01 已通过验收，插件主面板已打开，宿主已注册至少一个工作区。 | 在同一次 DSH Web 会话中打开论文 Agent 前台，用底部选择器切换工作区，再切回 Benchmark 后台。 | 前台同时显示左 LaTeX 源码、右渲染占位和下方聊天框，切换工作区后两栏内容随之变化，切回后台后显示 Benchmark 标题与评测区域，满足 R02 / SC-001 至 SC-003。 |

**DSH Web 阶段验收** 执行 UC-01 和 UC-02，确认浏览器控制台零报错，切换前后台后页面仍随宿主主题更新。记录实测 DSH 版本、插件提交、Web 覆盖文件及其加载结果、前后台各一张截图，以及工作区切换与回退的检查结果。[本机验证入口](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置)

**Windows 载体验证（Task 1.0）** 可与 R01 并行。首次启动并退出同版本官方 DSH Desktop Windows x64 后，用 `desktop` profile 安装同一插件并重启。验证侧栏和主面板插槽、宿主 React、主题及字体联动，记录安装包、签名和实测版本。[阶段 1 验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
