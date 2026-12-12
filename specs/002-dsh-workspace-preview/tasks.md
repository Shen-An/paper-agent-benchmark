# Tasks · R02 论文 Agent 前台预览

**关联变更** `paper-agent-benchmark-platform / R02`。[用户故事与规格](spec.md) · [实施计划](plan.md) · [主面板视图契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [X] T001 [P] 已核对 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 验收记录，确认锁定版 DSH `0.2.2-rc.5` Web 实机 SC-001 已通过，定位已验证插件提交 `a909208124`。 [R01 任务清单](../001-dsh-benchmark-console/tasks.md)
- [X] T002 [P] 已按 `vendor/dsh.lock.json` 核对 WSL Linux DSH CLI 版本为 `0.2.2-rc.5`，并复用临时 `DSH_HOME` 与内置浏览器完成实机 Web 验收。 [R02 验收指南](quickstart.md)

## Phase 2 · 复用 R01 基线

- [X] T003 在 `packages/dsh-plugin/src/client/index.js` 核对 R01 的侧栏与主面板关联（`paper-benchmark-preview`）、宿主 React 入口和 `PreviewBenchmark` 组件，确定沿用的插槽注册和后台内容。 [R01 宿主契约](../001-dsh-benchmark-console/contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 查看工作空间并切回后台

**目标** 在同一插件主面板中打开论文 Agent 前台预览，并能切回 R01 的 Benchmark 后台。

**独立验收** 以已验收的 R01 为前置，在一次本机 DSH Web 会话中打开前台再切回后台。两页显示各自的标题与静态预览区域，满足 SC-001。[R02 规格](spec.md)

- [X] T004 [US1] 在 `packages/dsh-plugin/src/client/index.js` 实现 `PreviewWorkspace`，按 `PreviewWorkspace.工作空间标题` 与 `PreviewWorkspace.问答预览区域` 覆盖 FR-002。已打开亮暗主题原型 PNG 参考主面板标题层级、内容留白和容器边界，全部样式复用宿主 `--dsw-alias-*` 主题与字体变量。[data-model.md](data-model.md) · [亮色版式参考](../../docs/prototype/overview.png) · [暗色版式参考](../../docs/prototype/dark.png)
- [X] T005 [US1] 在 `packages/dsh-plugin/src/client/index.js` 的原 `main` 条目挂载 `AppShell`，使用宿主 React 的 `useState` 实现 `AppShell.当前视图`。在同一面板实例提供无障碍 `tablist` 与键盘导航（`ArrowLeft`/`ArrowRight`/`Home`/`End` + roving `tabIndex`）的前后台选择控件，覆盖 FR-001，并由 `packages/dsh-plugin/tests/plugin.test.mjs` 验证双向切换与重复选择幂等性。 [data-model.md](data-model.md) · [主面板视图契约](contracts/host-ui.md)
- [X] T006 [US1] 已在 Windows Node `v22.17.1` 与 WSL Linux Node `v24.19.0` 通过 `node --check` 与 `node --test`（5/5 通过），并在锁定版 DSH `0.2.2-rc.5` Web 实机同一会话完成前后台双向切换、核对 SC-001 并分别截取亮/暗两套主题下的两页截图。 [SC-001 验收步骤](quickstart.md#验收前后台切换)

## Phase 4 · 阶段验收记录

- [X] T007 已在锁定版 DSH `0.2.2-rc.5` Web 通过「设置 → 通用设置 → 外观」切换亮色/深色主题，核对两页标题层级、卡片边界与颜色联动均生效且浏览器控制台 0 报错、0 失败请求；已在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 同步记录阶段验收结果与插件提交 `a909208124`（两页亮/暗截图随阶段 1 PR 附带，Windows Desktop Task 1.0 另行独立记录）。[阶段验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)

## Dependencies & Execution Order

```mermaid
flowchart LR
    R01["R01 通过 SC-001"] --> T001
    T001 --> T003
    T002 --> T003
    T003 --> T004 --> T005 --> T006 --> T007
```

T001 核对 R01 基线时，可并行准备 T002 的验证环境。T004 与 T005 同改 `packages/dsh-plugin/src/client/index.js`，按顺序完成。阶段 1 的 Windows 冒烟使用 OpenSpec Task 1.0 的独立记录。 [OpenSpec 整体验收](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#整体验收)

## Implementation Strategy

接续 R01 的独立后台预览，在原主面板内增量交付前台内容和双向切换。按 SC-001 验收这一增量后，再记录阶段 1 的宿主主题与控制台检查结果。
