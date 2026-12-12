# Tasks · R02 论文 Agent 前台预览

**关联变更** `paper-agent-benchmark-platform / R02`。[用户故事与规格](spec.md) · [实施计划](plan.md) · [主面板视图契约](contracts/host-ui.md)

## Phase 1 · 环境准备

- [X] T001 [P] 核对 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 的 R01 验收记录，确认 SC-001 通过并定位已验证的插件提交 `a909208124`。 [R01 任务清单](../001-dsh-benchmark-console/tasks.md)
- [X] T002 [P] 已按 `vendor/dsh.lock.json` 核对本机 DSH CLI 为 `0.2.2-rc.5`，并复用临时 DSH home 完成 R01 的 Web 实机验收；SC-002、SC-003 仍需另备两个工作区与一个只注册单个工作区的 home。 [R02 验收指南](quickstart.md)

## Phase 2 · 复用 R01 基线

- [X] T003 在 `packages/dsh-plugin/src/client/index.js` 核对 R01 的侧栏与主面板关联、宿主 React 入口和 `PreviewBenchmark` 组件，确定沿用的插槽注册和后台内容。 [R01 宿主契约](../001-dsh-benchmark-console/contracts/host-ui.md)

## Phase 3 · User Story 1（P1）· 查看三段式论文工作台

**目标** 在同一插件主面板中打开论文 Agent 前台，看到左 LaTeX、右渲染占位、下聊天框的三段式布局，并能切回 R01 的 Benchmark 后台。

**独立验收** 以已验收的 R01 为前置，在一次本机 DSH Web 会话中打开前台再切回后台。前台三段同时可见，后台显示 R01 的预览，满足 SC-001。[R02 规格](spec.md)

- [ ] T004 [US1] 新增 `packages/dsh-plugin/src/client/workspace-samples.js`，存放 FR-003、FR-004、FR-005 需要的样例：LaTeX 源码文本、对应的渲染占位内容、聊天记录样例，以及按工作区映射样例的默认表。实现前打开工作台原型 `docs/prototype/workspace-workbench.html` 与其亮暗截图，参考文件树/源码/渲染三栏的比例、标题层级、内容留白和容器边界。 [data-model.md](data-model.md) · [工作台原型](../../docs/prototype/workspace-workbench.html) · [亮色版式参考](../../docs/prototype/ws-light.png) · [暗色版式参考](../../docs/prototype/ws-dark.png)
- [ ] T005 [US1] 在 `packages/dsh-plugin/src/client/index.js` 添加 `WorkspaceWorkbench`、`FileTree`、`LatexSource`、`RenderedPreview`、`ChatComposer` 五个组件，按 FR-002 组织上中下三段布局；`FileTree` 渲染随包交付的样例树并高亮当前文件，按 FR-003 至 FR-005 呈现只读源码、带「未编译」标注的渲染占位和含静态记录的聊天框。样式引用宿主 `--dsw-*` 变量。 [主面板视图契约](contracts/host-ui.md)
- [ ] T006 [US1] 在 `packages/dsh-plugin/src/client/index.js` 的原 `main` 条目挂载 `AppShell`，使用宿主 React 的 `useState` 实现 `AppShell.当前视图`，在同一个面板实例提供前后台选择，覆盖 FR-001。 [data-model.md](data-model.md)

## Phase 4 · User Story 2（P2）· 工作区选择

**目标** 前台底部的工作区选择器读取宿主已注册工作区，切换后页面按所选工作区显示内容。

**独立验收** 在宿主注册两个以上工作区的会话中切换选择器，LaTeX 区与渲染区内容随之变化；单工作区与列表失败时回退到默认样例，满足 SC-002、SC-003。[R02 规格](spec.md)

- [ ] T007 [US2] 在 `packages/dsh-plugin/src/client/index.js` 声明对宿主 `workspaces` 服务的依赖，读取其只读列表快照并订阅变化，用 `useSyncExternalStore` 驱动选择器，插件卸载时释放订阅，覆盖 FR-006。 [工作区服务](../../vendor/dsh/packages/api/workspace-controller/src/client/service.ts)
- [ ] T008 [US2] 实现 `AppShell.当前工作区`：默认取宿主当前工作区，切换后按所选工作区从样例表取内容；列表为空、未就绪或失败时回退到默认样例并显示可辨认的状态，覆盖 FR-006、FR-007。 [data-model.md](data-model.md)
- [ ] T009 [US2] 对 `packages/dsh-plugin/src/client/index.js` 和 `packages/dsh-plugin/src/client/workspace-samples.js` 运行 `node --check` 与 `node --test`，再按 `specs/002-dsh-workspace-preview/quickstart.md` 第 5 至 7 步核对工作区切换与回退。 [SC-002 验收步骤](quickstart.md#验收工作区切换)

## Phase 5 · User Story 3（P3）· 窄窗口与主题联动

**目标** 三段式布局在窄窗口下保持可用，主题与字体切换后页面随之更新且不丢失当前工作区。

**独立验收** 收窄宿主窗口并切换宿主主题与字体，三段结构、滚动行为和当前工作区选择均保持正确，满足 SC-004。[R02 规格](spec.md)

- [ ] T010 [US3] 为三段式布局补齐窄窗口规则：上中下三段结构不变，左右两栏各自滚动，长路径与长标题在选择器中截断并可通过悬停或键盘焦点查看完整值，覆盖 FR-008。 [主面板视图契约](contracts/host-ui.md)
- [ ] T011 [US3] 按 `quickstart.md` 第 8 至 10 步检查窄窗口、宿主主题与字体联动和浏览器控制台，确认主题切换后当前工作区选择不丢失，覆盖 FR-009 与 SC-004。 [SC-004 验收步骤](quickstart.md#验收布局与主题)

## Phase 5b · User Story 4（P1）· 从回答定位到文档

**目标** 回答与文档双向定位，对话区可独占页面阅读长回答。

**独立验收** 点定位标记后源码与渲染同时高亮该处；反向点源码行回到回答；收起文档后可完整阅读回答，满足 SC-005。[R02 规格](spec.md)

- [ ] T011a [US4] 为每条回答实现定位标记（文件 + 行号）与 `AppShell.定位状态`：点击后滚动并高亮源码行、高亮渲染对应段落并标记该回答，覆盖 FR-012。 [工作台原型](../../docs/prototype/workspace-workbench.html)
- [ ] T011b [US4] 实现反向定位：点击源码行或渲染段落时滚动聊天区并高亮关联回答，无关联时提示，覆盖 FR-012。 [主面板视图契约](contracts/host-ui.md)
- [ ] T011c [US4] 实现对话区布局切换：收起文档、最大化对话区、拖动分隔条调整高度，覆盖 FR-013。 [工作台原型](../../docs/prototype/workspace-workbench.html)

## Phase 6 · 阶段验收记录

- [ ] T012 对照 `docs/prototype/workspace-workbench.html` 核对文件树、源码、渲染三栏的比例与三段的标题层级、内容边距，在 `openspec/changes/paper-agent-benchmark-platform/breakdown.md` 记录版本、插件提交、截图、工作区切换与回退结果、主题联动结果，并更新 R02 状态。 [阶段验收要求](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)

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

T001 核对 R01 基线时，可并行准备 T002 的验证环境。T004 至 T011c 同改 `packages/dsh-plugin/`，按顺序完成。阶段 1 的 Windows 冒烟使用 OpenSpec Task 1.0 的独立记录。 [OpenSpec 整体验收](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md#整体验收)

## Implementation Strategy

接续 R01 的独立后台预览，在原主面板内增量交付三段式前台。先完成三段布局与静态样例（US1），再接入宿主工作区列表与回退（US2），最后补窄窗口与主题联动（US3）。按 SC-001 至 SC-004 逐条验收这一增量后，再记录阶段 1 的宿主主题与控制台检查结果。
