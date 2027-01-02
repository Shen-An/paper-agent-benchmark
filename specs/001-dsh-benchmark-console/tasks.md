# Tasks · R01 DSH 插件挂载与 Benchmark 后台预览

**关联变更** `paper-agent-benchmark-platform / R01`。[规格 UC-01](spec.md#4-功能需求与用例) · [实施计划](plan.md) · [宿主与插件契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [X] T001 [P] 已按 `vendor/dsh.lock.json` 初始化 `vendor/dsh` 子模块至锁定提交 `9c2670d3bce5275e0d1610272958121af87787bb`，并在 WSL Linux（Node `v24.19.0`、`pnpm 11.7.0`）安装锁定版 `@deepseek-ai/dsh@0.2.2-rc.5` CLI（`dsh --version` → `0.2.2-rc.5`）及准备临时 `DSH_HOME`。 [Web 启动步骤](quickstart.md#启动本机-dsh-web)
- [X] T002 [P] 将原原型迁入 `packages/dsh-benchmark/`，核对 `packages/dsh-benchmark/package.json` 的包名、Host 与 Browser 出口和 Web 声明，用 `npm pack --dry-run --json --ignore-scripts ./packages/dsh-benchmark` 验证清单、Cordis 补丁和两个入口均进入制品（且排除测试文件）。 [包契约](contracts/host-ui.md)

## Phase 2 · 装载基础

- [X] T003 根据宿主契约与最新 `spec.md` 完成 `packages/dsh-benchmark/cordis.patch.yml`、`profiles/web/cordis.patch.yml` 与 `packages/dsh-benchmark/index.js` 的包映射、完整配置覆盖和 Host 激活入口，并补充 `packages/dsh-benchmark/tests/plugin.test.mjs` 自动化校验。 [宿主与插件契约](contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 从侧栏打开 Benchmark 后台

**目标** 在本机 DSH Web 装载项目插件，并从宿主侧栏打开 Benchmark 静态预览。

**独立验收** 执行 UC-01。锁定版 DSH Web 主面板可从宿主侧栏打开，并显示 Benchmark 标题和静态评测区域，满足 SC-001。[R01 规格](spec.md#4-功能需求与用例)

- [X] T004 [US1] 在 `packages/dsh-benchmark/src/client/index.js` 沿用宿主 React 和 `slots` 注册，按 `主面板.面板标识` 关联 `sidebar.panellist.id` 与 `main.key`（均为 `paper-benchmark-preview`），并通过 `ctx.effect` 与引用计数挂载/卸载作用域主题样式，覆盖 FR-001。 [data-model.md](data-model.md)
- [X] T005 [US1] 在 `packages/dsh-benchmark/src/client/index.js` 实现 `PreviewBenchmark`，按 `PreviewBenchmark.页面标题` 和 `PreviewBenchmark.评测预览区域` 覆盖 FR-002。已打开亮暗主题原型 PNG 参考标题层级、卡片边界与留白，全部颜色与字体引用 DSH `--dsw-alias-*` / `--dsw-font*` / `--ds-font-family-code` / `--dsh-content-font-size` 变量（零硬编码色值）。[data-model.md](data-model.md) · [后台亮色原型](../../docs/prototype/overview.png) · [后台暗色原型](../../docs/prototype/dark.png)
- [X] T006 [US1] 已在 Windows Node `v22.17.1` 与 WSL Linux Node `v24.19.0` 通过 `node --check` 与 `node --test packages/dsh-benchmark/tests/plugin.test.mjs`（5/5 通过），并在锁定版 DSH `0.2.2-rc.5` 实机通过 `dsh plugin --profile web add link:...`、`--dump-config`（确认 `profiles/web/cordis.patch.yml` 覆盖生效）及浏览器 UC-01 验收（侧栏打开、亮暗主题版式与可读性达标、控制台 0 报错）。[UC-01 验收步骤](quickstart.md#验收-uc-01)

## Phase 4 · 交付记录

- [X] T007 已在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 条目记录实测 DSH `0.2.2-rc.5` 版本、插件提交 `a909208124`、`--dump-config` 结果、浏览器实机验收与零控制台报错结论（四张亮/暗截图随阶段 1 PR 附带）。 [OpenSpec 拆分表](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#子需求与实施依赖)

## Phase 5 · 模型选择与结果展示增量

- [X] T008 [US1] 在 `NewRunModal` 中把模型端口自由文本改为演示模型部署下拉选择，提交时传入 `modelDeploymentId`、`displayName`、`modelId` 和 `revisionLabel`；同步扩展会话假数据、模型筛选和重跑复制逻辑，覆盖 FR-002。
- [X] T009 [US1] 在评测运行表和结果详情显示模型名称、模型标识及修订/指纹标识，并让对照摘要明确当前所选运行的模型条件。已通过 `npm run check` 与 `node --test`（8/8），并在锁定版 DSH Web `0.2.2-rc.5` 实机点击复验：运行列表和详情显示 `Demo · Reasoning · local-stub-reasoning · stub-v2`，同评测集 Standard/Reasoning 对照摘要同时展示两模型条件并标记“目标模型不同 · 仅作模型对照”，控制台 0 报错；本机验收截图 `/tmp/pa-final-r01-runs.png`、`/tmp/pa-final-r01-report.png`、`/tmp/pa-final-r01-model-compare.png`（未入库）。
- [X] T010 生产模式不再自动注入演示业务数据：运行、基线、反馈、RSI、用例与评测集默认从空状态开始，后三者继续由 Spring 平台刷新；演示夹具仅在测试显式传入 `seedDemoData: true` 时加载。`npm run check`、`node --test`（11/11）通过；锁定版 DSH Web `0.2.2-rc.5` 实机确认用例库/评测集/评测运行/反馈与 RSI 均为 0，运行页显示“共 0 条运行记录”，6 个页签无演示编号、控制台 0 报错。

## Dependencies & Execution Order

```mermaid
flowchart LR
    T001 --> T003
    T002 --> T003
    T003 --> T004 --> T005 --> T006 --> T007 --> T008 --> T009
```

T001 准备 DSH 临时环境，T002 检查插件制品，两项可并行。T004 与 T005 同改 `packages/dsh-benchmark/src/client/index.js`，按顺序完成。T008 与 T009 是模型选择与结果展示的增量，完成后需要撤回并重建 R01 的完整验收证据。Windows 载体冒烟按 OpenSpec Task 1.0 执行，可与 R01 并行。 [Windows 验收指南](quickstart.md#windows-载体冒烟) · [OpenSpec 父任务](../../openspec/changes/paper-agent-benchmark-platform/tasks.md#1-客户端载体验证与平台接入)

## Implementation Strategy

先交付通过 UC-01 的后台静态预览作为阶段 1 的独立 MVP。R02 以已通过 SC-001 的插件包和主面板为基础。 [R02 任务清单](../002-dsh-workspace-preview/tasks.md)
