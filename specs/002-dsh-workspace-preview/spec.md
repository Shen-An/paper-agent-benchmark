# Feature Specification · 论文 Agent 前台预览

**Feature Directory** `specs/002-dsh-workspace-preview`

**Created** 2026-12-09

**Status** 已验证（DSH Web `0.2.2-rc.5` 实机通过，插件提交 `a909208124`，前后台切换、明暗主题与零控制台报错均已核验）

**关联变更** `paper-agent-benchmark-platform / R02`

阶段 1 在 R01 的同一插件包（`packages/dsh-plugin/src/client/index.js`）中添加论文 Agent 工作空间前台预览，由同一 `AppShell` 主面板实例通过宿主 React `useState` 管理 `benchmark` / `workspace` 视图切换，并复用 DSH `--dsw-alias-*` 主题与字体变量。[R01 规格](../001-dsh-benchmark-console/spec.md) · [插件 Browser 入口](../../packages/dsh-plugin/src/client/index.js) · [阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 在插件中查看论文 Agent 前台 (Priority: P1)

维护者希望从已挂载的插件打开论文工作空间，并能返回 Benchmark 后台预览。

**独立验收** 在已通过 R01 验收的 DSH Web 宿主中，从插件面板打开论文 Agent 前台，再切回后台。

1. **Given** 已装载项目插件，**When** 维护者选择论文 Agent 前台，**Then** 主面板显示论文工作空间标题及问答区域预览。
2. **Given** 正在查看论文 Agent 前台，**When** 维护者选择 Benchmark 后台，**Then** 主面板显示 R01 的后台预览。

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** 同一个插件必须提供论文 Agent 前台与 Benchmark 后台的页面选择。
- **FR-002** 论文 Agent 前台必须显示工作空间标题和问答区域，使用静态样例或占位内容。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** 在一次本机 DSH Web 会话中，从宿主界面先打开前台再打开后台，两页都显示对应标题和内容。覆盖 FR-001 和 FR-002。

## Assumptions

- 复用 R01 已装载的插件和本机测试 Host。[OpenSpec 父需求](../../openspec/changes/paper-agent-benchmark-platform/specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)
