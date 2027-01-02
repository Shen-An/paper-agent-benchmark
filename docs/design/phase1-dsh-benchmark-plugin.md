# 阶段 1 详细设计 · DSH 插件前后台页面

在本机 DSH Web 中加载 `packages/dsh-benchmark/` 的项目 Cordis 插件，并通过 `profiles/web/cordis.patch.yml` 显式传入项目级 Web 覆盖。插件在宿主左侧栏注册 **`Benchmark · 维护台`** 与 **`论文工作空间`** 两个独立选项，由宿主侧栏直接切换两页。Benchmark 维护台基于本地假数据实现 6 大页签、双入口与全部基础按钮/弹窗交互（暂不接后端与数据库）；论文前台是三段式工作台（左文件树与 LaTeX 源码、右静态渲染占位、下方带工作区选择的聊天框），支持双向定位与对话区收起/最大化。[六阶段路线图](README.md) · [OpenSpec 子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 模块

| 模块 | 阶段 1 设计 |
| --- | --- |
| 插件清单与 Host 入口 | 沿用 `package.json`、`cordis.patch.yml` 和 `index.js`，配套 `profiles/web/cordis.patch.yml` Web 覆盖与零依赖构建脚本 `scripts/build-client.mjs`（将 `src/client/*.js` 打包为经典脚本 `dist/client.js`）。 |
| Browser 入口 | `src/client/index.js` 声明必需服务 `inject: ['slots']` 并通过 `ctx.get('workspaces')` + `ctx.inject(['workspaces'], ...)` 可选桥接宿主工作区服务，在 `sidebar.panellist` 与 `main` 分别注册 `paper-benchmark-preview`（`Benchmark · 维护台`）与 `paper-workspace-workbench`（`论文工作空间`），并通过插件会话内存保持跨面板状态。 |
| 论文 Agent 前台 | `src/client/workspace-workbench.js` + `workspace-samples.js`：三段式工作台（左侧文件树 + 带行号/换行只读 LaTeX 源码、右侧带缩放与「未编译」标注的渲染占位、下方带宿主工作区选择器的聊天框），支持回答↔文档双向定位、对话区收起/最大化及高度拖动。 |
| Benchmark 后台 | `src/client/benchmark-console.js` + `benchmark-data.js`：基于本地假数据的可交互 6 页签维护台（评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI），含双入口切换、SVG 趋势图、发起运行/取消/复跑/人工复核/用例审核/发布评测集/反馈转用例/RSI 采用回退按钮与弹窗。 |

两页由同一个插件包提供，但在宿主左侧栏 `sidebar.panellist` 与主面板 `main` 分别注册为两个独立面板条目，直接由宿主侧栏切换两页而不在单页内嵌切换栏。挂载方式以锁定的 DSH `0.2.2-rc.5` 为准。[插件清单](../../packages/dsh-benchmark/package.json) · [Browser 入口](../../packages/dsh-benchmark/src/client/index.js) · [项目 Web 覆盖](../../profiles/web/cordis.patch.yml) · [DSH 锁文件](../../vendor/dsh.lock.json)

**组件与状态约定。** 阶段 1 拆分为两大独立面板组件与共享会话内存：`BenchmarkConsolePanel`（`paper-benchmark-preview` 面板，包含 6 页签、双入口、SVG 图表与本地交互弹窗）与 `WorkspaceWorkbenchPanel`（`paper-workspace-workbench` 面板，内含 `FileTree`、`LatexSource`、`RenderedPreview` 与底部聊天/工作区选择器）。跨面板切换由宿主侧栏驱动，页面本地状态（当前维护台页签/假数据变更、论文工作台选中工作区/文件/行号/布局）保存在插件会话内存 `sessionStore` 中，切回时不丢失状态；所有颜色、间距和字体引用宿主 `--dsw-alias-*` / `--ds-font-family-code` 变量，不写死主题色值。工作区选项只读自宿主 `workspaces` 服务的列表快照（未就绪或缺失时优雅回退默认样例），插件卸载时释放订阅；前台不创建、重命名或删除工作区，也不读取工作区目录下的真实文件。后台入口的可见性暂不做角色门控，阶段 4 由 `R08` 补齐。

**阶段 1 明确不做**：LaTeX 编辑与保存、真实 LaTeX 编译与写回文件、后端接口与数据库落盘（维护台按钮交互仅作用于前端会话假数据）、平台 HTTPS 调用、账号与角色门控、本机任务与文件桥接、知识库与语料、真实 Docker 评测与 RSI 调度、Windows 安装包打包、完整 5 项载体硬准入。渲染区只是与样例源码对应的排版占位：锁定的 DSH 共享模块表没有 TeX 编译能力，真实编译需要本机 TeX 发行版或额外的 WASM 引擎，属于新的依赖、安全与验收范围。其余项分别归入 `R07`–`R21`。

后续的正式权限、Host 业务 API、评测操作和 Windows 适配分别按子需求实现。[子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 实施顺序与验收

1. **Task 1.0（载体冒烟，可与 R01 并行）** 用项目锁定的官方 DSH Desktop `0.2.2-rc.5` Windows x64 安装包。先启动并退出 Desktop，再用其自带的 `dsh plugin --profile desktop add <插件包>` 安装插件，重启后验证插槽挂载与宿主主题。遇到阻塞时用同版官方源码定位。[官方制品与装载方式](../../openspec/changes/paper-agent-benchmark-platform/design.md#dsh-插件与桌面载体调研)
2. **R01** 在本机 DSH Web 装载项目插件，从侧栏 `Benchmark · 维护台` 进入维护台面板，核验 6 页签、双入口与本地假数据按钮交互。[R01 规格](../../specs/001-dsh-benchmark-console/spec.md)
3. **R02** 在同一插件包内注册独立侧栏入口 `论文工作空间`。在宿主侧栏依次切换前后台，前台呈现左文件树 + LaTeX 源码、右渲染占位、下方聊天框的三段式布局，支持回答↔文档双向定位、对话区收起/最大化以及工作区切换联动。[R02 规格](../../specs/002-dsh-workspace-preview/spec.md)

验收沿用现有的本机启动入口，使用临时 DSH home 安装或链接插件，打开 DSH Web 后实际点击侧栏和页面选择。工作区切换与回退需要宿主里至少两个工作区，以及一个只注册单个工作区的 home。使用静态内容完成验收，记录运行的 DSH 版本和两页的显示结果。[加载 DSH 原型插件](../../workers/rsi/README.md#加载-dsh-原型插件)

阶段 1 验收记录须包含四项：实际 DSH 版本与插件提交；两页各一张截图；浏览器控制台零报错；切换前后台后宿主主题切换仍生效。另需记录工作区切换与「单工作区 / 列表失败回退」的检查结果。缺任一项视为未通过，且不得以此结论替代 `R20` 的载体准入。
