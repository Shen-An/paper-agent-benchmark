# 阶段 1 需求规格 · DSH 插件挂载与前后台预览

**Feature Directory** `specs/001-dsh-benchmark-console`

**Created** 2026-12-09

**Status** 已验证（DSH Web `0.2.2-rc.5` 实机通过，插件提交 `a909208124`；Windows Task 1.0 冒烟另行跟踪）

**关联变更** `paper-agent-benchmark-platform / R01`

## 1. 背景

仓库原有的 `clients/dsh-plugin/` 插件原型仅包含宿主侧栏入口和最小占位页。阶段 1 要在本机 DSH Web 验证正式外部插件包的装载、项目级 Web 配置覆盖以及前后台两页的展示路径，为论文工作空间与 Benchmark 后台建立共同入口。两页展示随包交付的静态样例内容，已登录账号均可打开后台预览，不执行真实后端或评测操作。[插件源码入口](../../packages/dsh-plugin/src/client/index.js) · [OpenSpec 父需求](../../openspec/changes/paper-agent-benchmark-platform/specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)

## 2. 架构

使用项目锁定的 DSH `0.2.2-rc.5`。R01 已将原 `clients/dsh-plugin/` 原型整理迁入 `packages/dsh-plugin/` 外部插件包，并在仓库根目录新增 `profiles/web/cordis.patch.yml` 存放项目 Web 覆盖配置：

- **包清单与随包补丁**：`packages/dsh-plugin/package.json`（包名 `@paper-agent/dsh-benchmark-preview`，`.` 指向 `./index.js`，`./client` 指向 `./src/client/index.js`，`dsh.bundle.patch` 指向 `./cordis.patch.yml`，`dsh.client.platform: web`）；`packages/dsh-plugin/cordis.patch.yml` 负责安装注册及 Web/Desktop 共用默认值（`profile: shared`、`defaultView: benchmark`）。
- **Host 激活入口与项目覆盖**：`packages/dsh-plugin/index.js` 导出 `name`、`DEFAULT_CONFIG`、`resolvePluginConfig` 与 `apply(ctx, config)`，零外部依赖接收 Cordis 传入的配置；`profiles/web/cordis.patch.yml` 按 `id: paper-benchmark-preview` 重写完整 `config`（`profile: web`、`defaultView: benchmark`），启动时通过 `dsh --profile web --patch` 显式传入。
- **Browser 模块与主题隔离**：DSH `0.2.2-rc.5` 通过 `/plugins/??...` 经典脚本路由直接下发 `./client`，因此 `packages/dsh-plugin/src/client/index.js` 采用零构建、无 ESM `import`/`export` 的经典脚本格式调用 `window.__ModuleLoader__.load(...)`，复用宿主 React（`createElement`、`useState`）与 `slots`。插件通过 `ctx.effect` 挂载和卸载作用域 `<style data-paper-agent-plugin-style="@paper-agent/dsh-benchmark-preview">`，颜色、边框与字体全部引用宿主已核验的 `--dsw-alias-*` 与 `--dsw-font*`/`--dsh-content-font-size` 变量（零硬编码色值），主面板外层采用 `flex: 1; min-height: 0; overflow-y: auto` 适配 DSH `AppFrame` 的 `.mainPanel` 滚动容器。切换视图时保留同一个 `AppShell` 主面板实例。[插件与配置目录示例](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置) · [阶段 1 页面设计](../../docs/design/phase1-dsh-benchmark-plugin.md#模块)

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
        workspace["R02 · 论文 Agent 前台预览"]

        entry -->|注册| sidebar
        entry -->|注册| panel
        sidebar -->|打开| panel
        panel -->|渲染| benchmark
        panel -->|渲染| workspace
    end
    profiles -->|"--patch"| host
    host -->|按包内补丁启用| plugin
    plugin -->|提供 Browser 模块| entry
```

## 3. 数据库设计

阶段 1 新增数据库表和持久化字段均为 0。下表列出预览使用的数据及其存放位置。

| 字段 | 字段类型 | comment |
| --- | --- | --- |
| 页面标题 | 字符串 | Benchmark 后台和论文工作空间各有一个标题，随各自的预览组件打包。 |
| 当前视图（R02） | 枚举（Benchmark 后台、论文 Agent 前台） | 保存在当前 `AppShell` 实例的内存中，随页面选择更新。 |

## 4. 功能需求与用例

### 功能需求拆分

本规格是 R01 的实施与验收依据。R02 在 R01 的主面板上增加前台预览，按其独立规格实施和验收。[需求拆分表](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) · [R02 规格](../002-dsh-workspace-preview/spec.md)

| 编号 | 功能需求 | 用例 |
| --- | --- | --- |
| R01 / FR-001 | 本机 DSH Web 必须通过官方入口装载项目插件包和 Web 覆盖配置，并在宿主侧栏提供可打开主面板的入口。项目插件和覆盖配置随 Paper Agent 仓库维护，DSH 子模块源码以版本锁为准。 | UC-01 |
| R01 / FR-002 | 主面板必须显示 Benchmark 后台标题和静态评测区域。 | UC-01 |
| R02 | 在同一主面板打开论文工作空间预览，并能切回 Benchmark 后台。 | UC-02 |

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
| UC-02 · R02 前后台切换 | R01 已通过验收，插件主面板已打开。 | 在同一次 DSH Web 会话中打开论文 Agent 前台，再切回 Benchmark 后台。 | 前台显示工作空间标题与问答区域，切回后台后显示 Benchmark 标题与评测区域，满足 R02 / SC-001。 |

**DSH Web 阶段验收** 执行 UC-01 和 UC-02，确认浏览器控制台零报错，切换前后台后页面仍随宿主主题更新。记录实测 DSH 版本、插件提交、Web 覆盖文件及其加载结果、前后台各一张截图。[本机验证入口](../../openspec/changes/paper-agent-benchmark-platform/architecture.md#dsh-外部插件与项目配置)

**Windows 载体验证（Task 1.0）** 可与 R01 并行。首次启动并退出同版本官方 DSH Desktop Windows x64 后，用 `desktop` profile 安装同一插件并重启。验证侧栏和主面板插槽、宿主 React、主题及字体联动，记录安装包、签名和实测版本。[阶段 1 验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
