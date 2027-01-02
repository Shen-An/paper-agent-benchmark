# Tasks · R02 论文 Agent 前台预览

**关联变更** `paper-agent-benchmark-platform / R02`。[用户故事与规格](spec.md) · [实施计划](plan.md) · [主面板视图契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [X] T001 [P] 核对 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 验收记录，确认 SC-001 通过并定位已验证的插件提交 `a909208124`。 [R01 任务清单](../001-dsh-benchmark-console/tasks.md)
- [X] T002 [P] 已按 `vendor/dsh.lock.json` 核对本机 DSH CLI 为 `0.2.2-rc.5`，并复用临时 DSH home 完成 R01 的 Web 实机验收；SC-002、SC-003 仍需另备两个工作区与一个只注册单个工作区的 home。 [R02 验收指南](quickstart.md)

## Phase 2 · 复用 R01 基线

- [X] T003 在 `packages/dsh-benchmark/src/client/index.js` 核对 R01 的侧栏与主面板关联和宿主 React 入口，将单页壳拆分为两个独立侧栏面板（`BenchmarkConsolePanel` 与 `WorkspaceWorkbenchPanel`）。 [R01 宿主契约](../001-dsh-benchmark-console/contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 查看三段式论文工作台

**目标** 通过宿主侧栏独立入口 `论文工作空间` 打开三段式论文工作台（左文件树 + LaTeX 源码、右渲染占位、下聊天框），并能通过侧栏直接切回 `Benchmark · 维护台`。

**独立验收** 以已验收的 R01 为前置，在一次本机 DSH Web 会话中打开前台再切回后台。前台三段同时可见，后台显示 R01 的预览，满足 SC-001。[R02 规格](spec.md)

- [X] T004 [US1] 新增 `packages/dsh-benchmark/src/client/workspace-samples.js`，存放 FR-003、FR-004、FR-005 需要的样例：LaTeX 源码文本、文件树、对应的渲染占位内容、带定位标记的聊天记录样例，以及按工作区映射样例的解析表（`resolveWorkspaceSample`）。 [data-model.md](data-model.md) · [工作台原型](../../docs/prototype/workspace-workbench.html) · [亮色版式参考](../../docs/prototype/ws-light.png) · [暗色版式参考](../../docs/prototype/ws-dark.png)
- [X] T005 [US1] 在 `packages/dsh-benchmark/src/client/workspace-workbench.js` 实现 `WorkspaceWorkbenchPanel`、`FileTree`、`LatexSource`、`RenderedPreview` 与底部聊天/选择器，按 FR-002 组织上中下三段布局；`FileTree` 渲染样例树并高亮当前文件，按 FR-003 至 FR-005 呈现只读源码（含行号/换行开关）、带「未编译」标注的渲染占位和含静态记录的聊天框，全部样式引用宿主 `--dsw-alias-*` / `--ds-font-family-code` 变量。 [主面板视图契约](contracts/host-ui.md)
- [X] T006 [US1] 在 `packages/dsh-benchmark/src/client/index.js` 在宿主侧栏 `sidebar.panellist` 与 `main` 注册 `Benchmark · 维护台`（`paper-benchmark-preview`）和 `论文工作空间`（`paper-workspace-workbench`）两个独立入口，实现由宿主侧栏直接切换两页且保留插件会话内存状态，并通过 `scripts/build-client.mjs` 构建 `dist/client.js`，覆盖 FR-001。 [data-model.md](data-model.md)

## Phase 4 · User Story 2（P2）· 工作区选择

**目标** 前台底部的工作区选择器读取宿主已注册工作区，切换后页面按所选工作区显示内容。

**独立验收** 在宿主注册两个以上工作区的会话中切换选择器，LaTeX 区与渲染区内容随之变化；单工作区与列表失败时回退到默认样例，满足 SC-002、SC-003。[R02 规格](spec.md)

- [X] T007 [US2] 在 `packages/dsh-benchmark/src/client/index.js` 声明必需 `inject: ['slots']` 并通过 `createWorkspaceSourceBridge` 可选桥接宿主 `workspaces` 服务，在 `workspace-workbench.js` 用 `useSyncExternalStore` 订阅宿主 `workspaces.list` 只读快照并在卸载时释放订阅，覆盖 FR-006。 [工作区服务](../../vendor/dsh/packages/api/workspace-controller/src/client/service.ts)
- [X] T008 [US2] 实现插件会话级 `selectedWorkspaceId` 状态：宿主多工作区时切换联动，单工作区时禁用切换，列表加载中/为空/失败时回退默认样例并显示可辨认状态与重试按钮，覆盖 FR-006、FR-007。 [data-model.md](data-model.md)
- [X] T009 [US2] 已在 Windows Node `v22.17.1` 与 WSL Linux Node `v24.19.0` 通过 `npm run check` 与 `node --test`（7/7 通过，覆盖可选 `workspaces` 桥接、多工作区无碰撞切换、单工作区禁用与列表加载/空/失败回退），并在 DSH `0.2.2-rc.5` Web 实机核验工作区切换联动（默认工作区 → 对抗攻击综述）。 [SC-002 验收步骤](quickstart.md#验收工作区切换)

## Phase 5 · User Story 3（P3）· 窄窗口与主题联动

**目标** 三段式布局在窄窗口下保持可用，主题与字体切换后页面随之更新且不丢失当前工作区。

**独立验收** 收窄宿主窗口并切换宿主主题与字体，三段结构、滚动行为和当前工作区选择均保持正确，满足 SC-004。[R02 规格](spec.md)

- [X] T010 [US3] 在 `packages/dsh-benchmark/src/client/styles.js` 补齐 900px/640px 窄窗口堆叠与独立滚动规则，长路径与标题截断并通过 `title` 悬停展示，覆盖 FR-008。 [主面板视图契约](contracts/host-ui.md)
- [X] T011 [US3] 已在 DSH `0.2.2-rc.5` Web 实机通过「设置 → 通用设置 → 外观」切换深色主题并切回 `论文工作空间` 与 `Benchmark · 维护台`，核验两页颜色跟随宿主更新、控制台 0 报错且插件会话级工作区选择不丢失，覆盖 FR-009 与 SC-004。 [SC-004 验收步骤](quickstart.md#验收布局与主题)

## Phase 5b · User Story 4（P1）· 从回答定位到文档

**目标** 回答与文档双向定位，对话区可独占页面阅读长回答。

**独立验收** 点定位标记后源码与渲染同时高亮该处；反向点源码行回到回答；收起文档后可完整阅读回答，满足 SC-005。[R02 规格](spec.md)

- [X] T011a [US4] 已实现回答定位标记（`↗ §3 结论 · L23` 等）与 `locationState`：点击后源码行与渲染段落同时高亮并滚动到视野内，实机 DSH Web 已截图核验，覆盖 FR-012。 [工作台原型](../../docs/prototype/workspace-workbench.html)
- [X] T011b [US4] 已实现反向定位：点击源码行或渲染段落滚动并高亮关联回答，无关联行时弹出提示，覆盖 FR-012。 [主面板视图契约](contracts/host-ui.md)
- [X] T011c [US4] 已实现对话区布局切换：收起文档（`collapsed`）、最大化（`maximized`）、还原分屏（`split`）及分隔条指针拖动调高，覆盖 FR-013。 [工作台原型](../../docs/prototype/workspace-workbench.html)

## Phase 6 · 阶段验收记录

- [X] T012 已对照三段式原型核对文件树、源码、渲染与对话区布局，并在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 同步记录 DSH `0.2.2-rc.5` 实机验收与 7/7 自动化回归结果。 [阶段验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)

## Dependencies & Execution Order

```mermaid
flowchart LR
    R01["R01 通过 SC-001"] --> T001
    T001 --> T003
    T002 --> T003
    T003 --> T004 --> T005 --> T006 --> T009
    T006 --> T007 --> T008 --> T009
    T009 --> T010 --> T011 --> T011a --> T011b --> T011c --> T012
```

T001 核对 R01 基线时，可并行准备 T002 的验证环境。T004 至 T011c 同改 `packages/dsh-benchmark/`，按顺序完成。阶段 1 的 Windows 冒烟使用 OpenSpec Task 1.0 的独立记录。 [OpenSpec 整体验收](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#整体验收)

## Implementation Strategy

接续 R01 的外部插件基线，将原单页切换升级为宿主侧栏双独立入口，并增量交付三段式论文前台与可交互本地假数据维护台。先完成三段布局与静态样例（US1），再接入宿主工作区列表与回退（US2），补齐窄窗口、主题联动与回答↔文档双向定位（US3、US4），按 SC-001 至 SC-005 逐条验收后记录阶段 1 验收结果。
