# Tasks · R02 论文 Agent 前台预览

**关联变更** `paper-agent-benchmark-platform / R02`。[用户故事与规格](spec.md) · [实施计划](plan.md) · [主面板视图契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [ ] T001 [P] 核对 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 验收记录，确认 SC-001 通过并定位已验证的插件提交。 [R01 任务清单](../001-dsh-benchmark-console/tasks.md)
- [ ] T002 [P] 核对 `vendor/dsh.lock.json` 与本机 DSH CLI 版本，为 `specs/002-dsh-workspace-preview/quickstart.md` 中的 Web 验收准备临时 DSH home，确认浏览器可用。 [R02 验收指南](quickstart.md)

## Phase 2 · 复用 R01 基线

- [ ] T003 在 `clients/dsh-plugin/client.js` 核对 R01 的侧栏与主面板关联、宿主 React 入口和 `PreviewBenchmark` 组件，确定沿用的插槽注册和后台内容。 [R01 宿主契约](../001-dsh-benchmark-console/contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 查看工作空间并切回后台

**目标** 在同一插件主面板中打开论文 Agent 前台预览，并能切回 R01 的 Benchmark 后台。

**独立验收** 以已验收的 R01 为前置，在一次本机 DSH Web 会话中打开前台再切回后台。两页显示各自的标题与静态预览区域，满足 SC-001。[R02 规格](spec.md)

- [ ] T004 [US1] 在 `clients/dsh-plugin/client.js` 添加 `PreviewWorkspace`，按 `PreviewWorkspace.工作空间标题` 与 `PreviewWorkspace.问答预览区域` 实现 FR-002。实现前打开亮暗主题原型 PNG，参考主面板标题层级、内容留白和容器边界，用宿主主题与字体呈现静态前台。[data-model.md](data-model.md) · [亮色版式参考](../../docs/prototype/overview.png) · [暗色版式参考](../../docs/prototype/dark.png)
- [ ] T005 [US1] 在 `clients/dsh-plugin/client.js` 的原 `main` 条目挂载 `AppShell`，使用宿主 React 的 `useState` 实现 `AppShell.当前视图`。在同一个面板实例提供前后台选择，控件沿用宿主主题与字体，覆盖 FR-001。 [data-model.md](data-model.md) · [主面板视图契约](contracts/host-ui.md)
- [ ] T006 [US1] 对 `clients/dsh-plugin/client.js` 运行 `node --check`，再按 `specs/002-dsh-workspace-preview/quickstart.md` 在实际 DSH Web 会话执行前后台切换，核对 SC-001 并分别截取两页。 [SC-001 验收步骤](quickstart.md#验收前后台切换)

## Phase 4 · 阶段验收记录

- [ ] T007 按 `specs/002-dsh-workspace-preview/quickstart.md` 检查主题与字体联动和浏览器控制台，对照 T004 的原型核对两页的标题层级与内容边距。在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 记录版本、插件提交、截图和阶段验收结果，并更新 R02 状态。[阶段验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)

## Dependencies & Execution Order

```mermaid
flowchart LR
    R01["R01 通过 SC-001"] --> T001
    T001 --> T003
    T002 --> T003
    T003 --> T004 --> T005 --> T006 --> T007
```

T001 核对 R01 基线时，可并行准备 T002 的验证环境。T004 与 T005 同改 `clients/dsh-plugin/client.js`，按顺序完成。阶段 1 的 Windows 冒烟使用 OpenSpec Task 1.0 的独立记录。 [OpenSpec 整体验收](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#整体验收)

## Implementation Strategy

接续 R01 的独立后台预览，在原主面板内增量交付前台内容和双向切换。按 SC-001 验收这一增量后，再记录阶段 1 的宿主主题与控制台检查结果。
