# Tasks · R01 DSH 插件挂载与 Benchmark 后台预览

**关联变更** `paper-agent-benchmark-platform / R01`。[规格 UC-01](spec.md#4-功能需求与用例) · [实施计划](plan.md) · [宿主与插件契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [ ] T001 [P] 按 `vendor/dsh.lock.json` 核对本机 DSH CLI 版本，并按 `specs/001-dsh-benchmark-console/quickstart.md` 为验收准备临时 DSH home。 [Web 启动步骤](quickstart.md#启动本机-dsh-web)
- [ ] T002 [P] 核对 `clients/dsh-plugin/package.json` 的包名、Host 与 Browser 出口和 Web 声明，用 `npm pack --dry-run --json --ignore-scripts ./clients/dsh-plugin` 检查清单、Cordis 补丁和两个入口均进入制品。 [包契约](contracts/host-ui.md)

## Phase 2 · 装载基础

- [ ] T003 根据宿主契约检查 `clients/dsh-plugin/cordis.patch.yml` 与 `clients/dsh-plugin/index.js` 的包映射和 Host 激活入口，修正发现的装载契约偏差。 [宿主与插件契约](contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 从侧栏打开 Benchmark 后台

**目标** 在本机 DSH Web 装载项目插件，并从宿主侧栏打开 Benchmark 静态预览。

**独立验收** 执行 UC-01。锁定版 DSH Web 主面板可从宿主侧栏打开，并显示 Benchmark 标题和静态评测区域，满足 SC-001。[R01 规格](spec.md#4-功能需求与用例)

- [ ] T004 [US1] 沿用 `clients/dsh-plugin/client.js` 的宿主 React 和 `slots` 注册，按 `主面板.面板标识` 关联 `sidebar.panellist.id` 与 `main.key`，覆盖 FR-001。 [data-model.md](data-model.md)
- [ ] T005 [US1] 在 `clients/dsh-plugin/client.js` 将现有预览组件完善为 `PreviewBenchmark`，按 `PreviewBenchmark.页面标题` 和 `PreviewBenchmark.评测预览区域` 实现 FR-002。实现前打开亮暗主题原型 PNG，参考主面板的标题层级、评测卡片边界和留白，用宿主主题与字体呈现静态内容。[data-model.md](data-model.md) · [后台亮色原型](../../docs/prototype/overview.png) · [后台暗色原型](../../docs/prototype/dark.png)
- [ ] T006 [US1] 对 `clients/dsh-plugin/index.js` 和 `clients/dsh-plugin/client.js` 运行 `node --check`，按 `specs/001-dsh-benchmark-console/quickstart.md` 在实际 DSH Web 装载插件、打开侧栏面板并核对 SC-001。截取主面板，按 T005 的原型对照标题与评测区的版式和明暗主题下的可读性。[UC-01 验收步骤](quickstart.md#验收-uc-01)

## Phase 4 · 交付记录

- [ ] T007 在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 条目记录验证入口、实测 DSH 版本、插件提交、页面截图和控制台结果，并按实测进度更新状态。 [OpenSpec 拆分表](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#子需求与实施依赖)

## Dependencies & Execution Order

```mermaid
flowchart LR
    T001 --> T003
    T002 --> T003
    T003 --> T004 --> T005 --> T006 --> T007
```

T001 准备 DSH 临时环境，T002 检查插件制品，两项可并行。T004 与 T005 同改 `clients/dsh-plugin/client.js`，按顺序完成。Windows 载体冒烟按 OpenSpec Task 1.0 执行，可与 R01 并行。 [Windows 验收指南](quickstart.md#windows-载体冒烟) · [OpenSpec 父任务](../../openspec/changes/paper-agent-benchmark-platform/tasks.md#1-客户端载体验证与平台接入)

## Implementation Strategy

先交付通过 UC-01 的后台静态预览作为阶段 1 的独立 MVP。R02 以已通过 SC-001 的插件包和主面板为基础。 [R02 任务清单](../002-dsh-workspace-preview/tasks.md)
