# Implementation Plan · R02 论文 Agent 前台预览

**Branch** `main` · **Date** 2026-12-10 · **Spec** [R02 需求规格](spec.md)

**关联变更** `paper-agent-benchmark-platform / R02`。[OpenSpec 拆分记录](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## Summary

在 R01 已通过验收的插件主面板中加入论文工作空间预览。由同一个 `AppShell` 管理页面选择，打开后先显示 R01 的 Benchmark 后台。维护者可以在同一次 DSH Web 会话打开论文 Agent 前台并切回后台。[R01 计划](../001-dsh-benchmark-console/plan.md)

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | 现有 Browser 模块内的零构建经典脚本 JavaScript（无 ESM `import`/`export`，通过 `window.__ModuleLoader__.load` 注册）。 |
| Primary Dependencies | R01 的插件包与插槽注册、DSH `0.2.2-rc.5` 的共享 React 和主题变量。 |
| Storage | 当前视图存于 `AppShell` 实例内存。两页内容随插件包交付。 |
| Testing | `node --check` 校验语法、`node --test` 校验双向切换与主题令牌，并在一次本机 DSH Web 会话执行 R02 的 SC-001 和阶段主题检查。 |
| Target Platform | 已通过 R01 验收的 Linux 本机 DSH Web。 |
| Project Type | 同一 DSH Cordis 插件的主面板与静态视图。 |
| Performance Goals | 通过当前面板状态切换页面，保留现有插件和面板实例。 |
| Constraints | 沿用 R01 的侧栏标识、主面板插槽和启动入口，显示内容使用宿主主题及字体。 |
| Scale/Scope | 两个页面选择与一个新增的静态工作空间预览页。 |

## Constitution Check

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | SC-001 对应 FR-001 的双向切换和 FR-002 的静态问答预览。 |
| II. 改动围绕需求 | `AppShell` 复用已有插件和主面板，继承 R01 的后台显示行为。两个视图共享一个内存选择值。 |
| III. 验证覆盖受影响的行为 | 在真实 DSH Web 中从侧栏进入并完成前台与后台切换，同时复查原后台内容、主题联动与控制台。 |

## Project Structure

### Documentation (this feature)

```text
specs/002-dsh-workspace-preview/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/host-ui.md
└── quickstart.md
```

### Source Code (repository root)

```text
packages/dsh-plugin/
├── src/
│   └── client/
│       └── index.js
└── tests/
    └── plugin.test.mjs
```

**Structure Decision** 在 R01 迁移后的 `packages/dsh-plugin/src/client/index.js` 经典脚本 Browser 模块中组织 `AppShell`、`PreviewBenchmark` 与 `PreviewWorkspace`，同用 R01 的宿主挂载契约与作用域 `--dsw-alias-*` 样式，并复用 `packages/dsh-plugin/tests/plugin.test.mjs` 验证双向切换与幂等选择。[Browser 入口](../../packages/dsh-plugin/src/client/index.js)

## Implementation Approach

1. **FR-001 主面板和选择** 在原 `main` 条目挂载 `AppShell`，使用宿主 React 的 `useState` 保存当前视图。初始选择 `benchmark`。用同一面板内的两个选择控件切换当前内容。
2. **FR-002 前台预览** 添加 `PreviewWorkspace`，显示工作空间标题与静态问答区域。后台继续渲染 R01 的 `PreviewBenchmark`。页面与选择控件沿用宿主主题和字体。
3. **SC-001 联调与验收** 在一次 Web 会话进入同一主面板，先打开前台、再切回后台。确认两页内容分别正确，检查宿主主题联动并记录阶段验收证据。

调研核对了共享 React 与主题接口，数据模型和契约定义状态与切换结果，验收指南给出 DSH Web 验证步骤。[调研](research.md) · [数据模型](data-model.md) · [视图契约](contracts/host-ui.md) · [验收指南](quickstart.md)
