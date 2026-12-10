# Feature Specification · DSH 插件挂载与 Benchmark 后台预览

**Feature Directory** `specs/001-dsh-benchmark-console`

**Created** 2026-12-09

**Status** 待实施规划

**关联变更** `paper-agent-benchmark-platform / R01`

阶段 1 先让 DSH Web 装载项目插件并显示 Benchmark 后台预览。[阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md) · [OpenSpec 父需求](../../openspec/changes/paper-agent-benchmark-platform/specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 在宿主中查看 Benchmark 后台预览 (Priority: P1)

维护者希望从 DSH 侧栏打开插件，确认后台页面在宿主主面板正常显示。

**独立验收** 使用本机测试 DSH 安装或链接插件，启动 DSH Web，从侧栏打开后台预览。

1. **Given** 本机 DSH Web 装载了项目插件，**When** 维护者点击插件侧栏入口，**Then** 主面板显示 Benchmark 后台预览的标题和评测区域。

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** 项目插件必须能在本机 DSH Web 装载，并提供可打开主面板的侧栏入口。
- **FR-002** 主面板必须显示可辨认的 Benchmark 后台预览。评测区域使用静态样例或占位内容。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** 在锁定版本的 DSH Web 中通过常规插件入口完成一次装载和点击，能在主面板看到 Benchmark 标题与评测区域。覆盖 FR-001 和 FR-002。

## Assumptions

- 使用仓库已有的本机 DSH Web 插件验证入口，页面读取静态内容。[加载 DSH 原型插件](../../workers/rsi/README.md#加载-dsh-原型插件)
- 阶段 1 不做角色门控：任意已登录账号都能打开后台预览，只为验证挂载与渲染。按角色隐藏后台入口由 `R08`（阶段 4）实现，本规格不覆盖 `ADMIN`/`USER` 的可见性差异。
- 目录名沿用 `001-dsh-benchmark-console`（历史命名），文档内语义为「后台预览」，不代表阶段 1 交付完整维护台。
