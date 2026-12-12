# 阶段 1 详细设计 · DSH 插件前后台页面

在本机 DSH Web 中加载 `packages/dsh-plugin/` 的项目 Cordis 插件，并通过 `profiles/web/cordis.patch.yml` 显式传入项目级 Web 覆盖。从宿主侧栏进入主面板，可打开论文 Agent 工作空间前台预览和 Benchmark 后台预览。论文前台是三段式工作台：上方左侧是论文的 LaTeX 源码，上方右侧是渲染结果，下方是带工作区选择的聊天框。渲染结果在阶段 1 是静态排版占位，两页均**不提供任何真实业务操作**。[六阶段路线图](README.md) · [OpenSpec 子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 模块

| 模块 | 阶段 1 设计 |
| --- | --- |
| 插件清单与 Host 入口 | 沿用 `package.json`、`cordis.patch.yml` 和 `index.js`。Cordis 按补丁装载插件，Host 的 `apply` 提供最小激活入口。 |
| Browser 入口 | 沿用 `client.js` 的模块工厂和宿主 React 实例。侧栏用 `sidebar.panellist`，页面用 `main`。面板提供前台和后台的选择。 |
| 论文 Agent 前台 | 三段式工作台：左侧文件树 + 只读 LaTeX 源码区（带行号）、右侧渲染结果区（静态排版占位，标注未编译）、下方聊天框（工作区选择器 + 带定位标记的静态对话记录 + 占位输入）。回答与文档双向定位，对话区可收起文档或最大化。版式见[工作台原型](../../docs/prototype/workspace-workbench.html)。 |
| Benchmark 后台 | 显示 Benchmark 标题和评测区域预览。 |

两页使用同一个插件包和同一个主面板。页面各自提供预览组件，Browser 入口根据当前选择渲染对应组件。挂载方式以锁定的 DSH `0.2.2-rc.5` 为准。[插件清单](../../packages/dsh-plugin/package.json) · [Browser 入口](../../packages/dsh-plugin/src/client/index.js) · [项目 Web 覆盖](../../profiles/web/cordis.patch.yml) · [DSH 锁文件](../../vendor/dsh.lock.json)

**组件与状态约定。** 阶段 1 只有一组组件：`AppShell`（主面板外壳，持有当前视图与当前工作区状态）、`WorkspaceWorkbench`（论文前台三段式外壳）、`FileTree`（样例文件树，高亮当前文件）、`LatexSource`（只读源码区，带行号）、`RenderedPreview`（渲染占位区）、`ChatComposer`（聊天框、工作区选择器与对话区布局切换）、`PreviewBenchmark`（Benchmark 后台占位）。视图与工作区切换状态保存在 `AppShell` 内，切换不重建插件、不重置外壳；所有颜色、间距和字体引用宿主 `--dsw-*` 变量，不写死主题色值。工作区选项只读自宿主 `workspaces` 服务的列表快照，插件卸载时释放订阅；前台不创建、重命名或删除工作区，也不读取工作区目录下的真实文件。后台入口的可见性暂不做角色门控，阶段 4 由 `R08` 补齐。

**阶段 1 明确不做**：LaTeX 编辑与保存、真实 LaTeX 编译与写回文件、平台 HTTPS 调用、账号与角色门控、本机任务与文件桥接、知识库与语料、评测与 RSI 操作、Windows 安装包打包、完整 5 项载体硬准入。渲染区只是与样例源码对应的排版占位：锁定的 DSH 共享模块表没有 TeX 编译能力，真实编译需要本机 TeX 发行版或额外的 WASM 引擎，属于新的依赖、安全与验收范围。其余项分别归入 `R07`–`R21`。

后续的正式权限、Host 业务 API、评测操作和 Windows 适配分别按子需求实现。[子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 实施顺序与验收

1. **Task 1.0（载体冒烟，可与 R01 并行）** 用项目锁定的官方 DSH Desktop `0.2.2-rc.5` Windows x64 安装包。先启动并退出 Desktop，再用其自带的 `dsh plugin --profile desktop add <插件包>` 安装插件，重启后验证插槽挂载与宿主主题。遇到阻塞时用同版官方源码定位。[官方制品与装载方式](../../openspec/changes/paper-agent-benchmark-platform/design.md#dsh-插件与桌面载体调研)
2. **R01** 在本机 DSH Web 装载项目插件，从侧栏进入主面板，看到 Benchmark 后台预览。[R01 规格](../../specs/001-dsh-benchmark-console/spec.md)
3. **R02** 在同一个插件面板加入论文 Agent 前台预览。在宿主里依次打开前台、后台，前台呈现左 LaTeX、右渲染占位、下方聊天框的三段式布局，切换工作区后两栏内容随之变化。[R02 规格](../../specs/002-dsh-workspace-preview/spec.md)

验收沿用现有的本机启动入口，使用临时 DSH home 安装或链接插件，打开 DSH Web 后实际点击侧栏和页面选择。工作区切换与回退需要宿主里至少两个工作区，以及一个只注册单个工作区的 home。使用静态内容完成验收，记录运行的 DSH 版本和两页的显示结果。[加载 DSH 原型插件](../../workers/rsi/README.md#加载-dsh-原型插件)

阶段 1 验收记录须包含四项：实际 DSH 版本与插件提交；两页各一张截图；浏览器控制台零报错；切换前后台后宿主主题切换仍生效。另需记录工作区切换与「单工作区 / 列表失败回退」的检查结果。缺任一项视为未通过，且不得以此结论替代 `R20` 的载体准入。
