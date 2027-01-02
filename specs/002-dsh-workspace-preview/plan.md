# Implementation Plan · R02 论文 Agent 前台预览

**Branch** `main` · **Date** 2026-12-10 · **Spec** [R02 需求规格](spec.md)

**关联变更** `paper-agent-benchmark-platform / R02`。[OpenSpec 拆分记录](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## Summary

在 R01 已通过验收的插件主面板中加入论文工作台预览。由同一个 `AppShell` 管理页面选择，打开后先显示 R01 的 Benchmark 后台。论文前台采用三段式布局：上方左侧 LaTeX 源码、上方右侧渲染占位，下方聊天框带工作区选择器。工作区选项读取宿主已注册的工作区列表，切换后页面按所选工作区显示样例内容。[R01 计划](../001-dsh-benchmark-console/plan.md)

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | 现有 Browser 模块内的零构建经典脚本 JavaScript（无 ESM `import`/`export`，通过 `window.__ModuleLoader__.load` 注册）。 |
| Primary Dependencies | R01 的插件包与插槽注册、DSH `0.2.2-rc.5` 的共享 React 和主题变量、宿主 `workspaces` 服务的只读列表。 |
| Storage | 当前视图与所选工作区存于 `AppShell` 实例内存。LaTeX、渲染占位和聊天样例随插件包交付。 |
| Testing | `node --check` 校验语法、`node --test` 校验切换与工作区选择，并在一次本机 DSH Web 会话执行 R02 的 SC-001 至 SC-004 和阶段主题检查。 |
| Target Platform | 已通过 R01 验收的 Linux 本机 DSH Web。 |
| Project Type | 同一 DSH Cordis 插件的主面板与静态视图。 |
| Performance Goals | 通过当前面板状态切换页面与工作区，保留现有插件和面板实例；工作区切换不触发文件读取或编译。 |
| Constraints | 沿用 R01 的侧栏标识、主面板插槽和启动入口（`profiles/web/cordis.patch.yml`）；所有颜色、间距和字体引用宿主 `--dsw-*` 变量；不引入 TeX 引擎、编辑器依赖或对 `vendor/dsh/` 的改动。 |
| Scale/Scope | 两个页面选择、一个三段式工作台视图、一个读取宿主工作区列表的只读选择器。 |

## Constitution Check

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | SC-001 对应 FR-001 至 FR-005 的页面选择与三段式布局；SC-002 对应 FR-006 的工作区切换；SC-003 对应 FR-007 的回退；SC-004 对应 FR-009 的主题联动。 |
| II. 改动围绕需求 | `AppShell` 复用已有插件和主面板，继承 R01 的后台显示行为；工作区列表只读，不引入新的持久化、编译或文件访问路径。 |
| III. 验证覆盖受影响的行为 | 在真实 DSH Web 中从侧栏进入，完成前台与后台切换、工作区切换、单工作区与列表失败回退、窄窗口和主题联动检查。 |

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
packages/dsh-benchmark/
├── src/
│   └── client/
│       ├── index.js
│       └── workspace-samples.js
└── tests/
    └── plugin.test.mjs
```

**Structure Decision** 在 R01 迁移后的 `packages/dsh-benchmark/src/client/index.js` 经典脚本 Browser 模块中组织 `AppShell` 与三段式工作台组件，同用 R01 的宿主挂载契约与作用域 `--dsw-alias-*` 样式；样例内容（LaTeX 源码、文件树、渲染占位、聊天记录）放在同目录的 `workspace-samples.js`，避免预览组件与样例文本混在一处，并复用 `packages/dsh-benchmark/tests/plugin.test.mjs` 验证切换与工作区选择。[Browser 入口](../../packages/dsh-benchmark/src/client/index.js)

## Implementation Approach

1. **FR-001 主面板和选择** 在原 `main` 条目挂载 `AppShell`，使用宿主 React 的 `useState` 保存当前视图。初始选择 `benchmark`。用同一面板内的两个选择控件切换当前内容。
2. **FR-002 至 FR-005、FR-010、FR-011 三段式工作台** 添加 `WorkspaceWorkbench`：上方用两栏网格排布源码区与 `RenderedPreview`，源码区内部再分 `FileTree` 与 `LatexSource` 两栏（源码带行号），下方固定为 `ChatComposer`。LaTeX 区以等宽字体显示源码并标注只读；渲染区显示排版占位并标注「未编译」；聊天区含工作区选择、静态记录与占位输入。后台继续渲染 R01 的 `PreviewBenchmark`。
3. **FR-006 与 FR-007 工作区选择** 插件声明对宿主 `workspaces` 服务的依赖，读取其只读列表快照与订阅，并在卸载时释放订阅。选择器默认取宿主当前工作区；列表为空、未就绪或失败时回退到随包交付的默认样例并显示状态。
4. **FR-012 与 FR-013 定位与对话区布局** 每条回答带定位标记，点击后设置 `AppShell.定位状态` 并驱动源码滚动高亮与渲染段落高亮；源码行与渲染段落反向定位回聊天。对话区支持收起与最大化，并允许拖动分隔条调高。
5. **FR-008 与 FR-009 布局与主题** 用容器查询或窗口宽度断点维持上中下三段结构，两栏内容各自滚动；所有样式引用 `--dsw-*` 变量，工作区选择与当前视图在主题切换后保持不变。
6. **SC-001 至 SC-005 联调与验收** 在一次 Web 会话进入同一主面板，依次核对前台三段可见、切回后台、切换工作区、单工作区与失败回退、窄窗口和主题联动，记录阶段验收证据。

调研核对了共享 React、宿主工作区列表接口与主题变量，数据模型和契约定义状态、工作区选项与切换结果，验收指南给出 DSH Web 验证步骤。[调研](research.md) · [数据模型](data-model.md) · [视图契约](contracts/host-ui.md) · [验收指南](quickstart.md)
