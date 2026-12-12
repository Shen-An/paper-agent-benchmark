# 阶段 1 详细设计 · DSH 插件前后台页面

在本机 DSH Web 中加载 `packages/dsh-plugin/` 的项目 Cordis 插件，并通过 `profiles/web/cordis.patch.yml` 显式传入项目级 Web 覆盖。从宿主侧栏进入主面板，可打开论文 Agent 工作空间前台预览和 Benchmark 后台预览。两个页面显示静态样例或占位内容，**不提供任何真实业务操作**。[六阶段路线图](README.md) · [OpenSpec 子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 模块

| 模块 | 阶段 1 设计 |
| --- | --- |
| 插件清单与 Host 入口 | 位于 `packages/dsh-plugin/`（`package.json`、`cordis.patch.yml`、`index.js`），配套仓库根目录 `profiles/web/cordis.patch.yml` Web 覆盖。Cordis 按补丁装载插件，Host 的 `apply(ctx, config)` 零依赖解析默认与覆盖配置。 |
| Browser 入口 | `packages/dsh-plugin/src/client/index.js` 为无构建依赖的经典脚本模块工厂，复用宿主 React 实例与 `slots`。侧栏用 `sidebar.panellist`，页面用 `main`，作用域 `<style>` 随 `ctx.effect` 挂载/卸载。 |
| 论文 Agent 前台 | 显示论文工作空间标题和问答区域预览。 |
| Benchmark 后台 | 显示 Benchmark 标题和评测区域预览。 |

两页使用同一个插件包和同一个主面板。页面各自提供预览组件，Browser 入口根据当前选择渲染对应组件。挂载方式以锁定的 DSH `0.2.2-rc.5` 为准。[插件清单](../../packages/dsh-plugin/package.json) · [Browser 入口](../../packages/dsh-plugin/src/client/index.js) · [项目 Web 覆盖](../../profiles/web/cordis.patch.yml) · [DSH 锁文件](../../vendor/dsh.lock.json)

**组件与状态约定。** 阶段 1 只有三个组件：`AppShell`（主面板外壳，持有当前视图状态）、`PreviewWorkspace`（论文前台占位）、`PreviewBenchmark`（Benchmark 后台占位）。视图切换状态保存在 `AppShell` 内，切换不重建插件、不重置外壳；所有颜色、间距和字体引用宿主 `--dsw-*` 变量，不写死主题色值。后台入口的可见性暂不做角色门控，阶段 4 由 `R08` 补齐。

**阶段 1 明确不做**：平台 HTTPS 调用、账号与角色门控、本机任务与文件桥接、知识库与语料、评测与 RSI 操作、Windows 安装包打包、完整 5 项载体硬准入。这些分别归入 `R07`–`R21`。

后续的正式权限、Host 业务 API、评测操作和 Windows 适配分别按子需求实现。[子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 实施顺序与验收

1. **Task 1.0（载体冒烟，可与 R01 并行）** 用项目锁定的官方 DSH Desktop `0.2.2-rc.5` Windows x64 安装包。先启动并退出 Desktop，再用其自带的 `dsh plugin --profile desktop add <插件包>` 安装插件，重启后验证插槽挂载与宿主主题。遇到阻塞时用同版官方源码定位。[官方制品与装载方式](../../openspec/changes/paper-agent-benchmark-platform/design.md#dsh-插件与桌面载体调研)
2. **R01** 在本机 DSH Web 装载项目插件，从侧栏进入主面板，看到 Benchmark 后台预览。[R01 规格](../../specs/001-dsh-benchmark-console/spec.md)
3. **R02** 在同一个插件面板加入论文 Agent 前台预览。在宿主里依次打开前台、后台，两页均呈现对应标题和内容。[R02 规格](../../specs/002-dsh-workspace-preview/spec.md)

验收沿用现有的本机启动入口，使用临时 DSH home 安装或链接插件，打开 DSH Web 后实际点击侧栏和页面选择。使用静态内容完成验收，记录运行的 DSH 版本和两页的显示结果。[加载 DSH 原型插件](../../workers/rsi/README.md#加载-dsh-原型插件)

阶段 1 验收记录须包含四项：实际 DSH 版本与插件提交；两页各一张截图；浏览器控制台零报错；切换前后台后宿主主题切换仍生效。缺任一项视为未通过，且不得以此结论替代 `R20` 的载体准入。
