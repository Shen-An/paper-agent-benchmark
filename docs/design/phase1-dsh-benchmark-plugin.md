# 阶段 1 详细设计 · DSH 插件前后台页面

在本机 DSH Web 中加载 `clients/dsh-plugin/` 的项目 Cordis 插件。从宿主侧栏进入主面板，可打开论文 Agent 工作空间前台和 Benchmark 维护台后台。两个页面显示静态样例或占位内容。[五阶段路线图](README.md) · [OpenSpec 子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 模块

| 模块 | 阶段 1 设计 |
| --- | --- |
| 插件清单与 Host 入口 | 沿用 `package.json`、`cordis.patch.yml` 和 `index.js`。Cordis 按补丁装载插件，Host 的 `apply` 提供最小激活入口。 |
| Browser 入口 | 沿用 `client.js` 的模块工厂和宿主 React 实例。侧栏用 `sidebar.panellist`，页面用 `main`。面板提供前台和后台的选择。 |
| 论文 Agent 前台 | 显示论文工作空间标题和问答区域预览。 |
| Benchmark 后台 | 显示 Benchmark 标题和评测区域预览。 |

两页使用同一个插件包和同一个主面板。页面各自提供预览组件，Browser 入口根据当前选择渲染对应组件。挂载方式以现有预览和锁定的 DSH `0.2.2-rc.5` 为准。[插件清单](../../clients/dsh-plugin/package.json) · [Browser 入口](../../clients/dsh-plugin/client.js) · [DSH 锁文件](../../vendor/dsh.lock.json)

后续的正式权限、Host 业务 API、评测操作和 Windows 适配分别按子需求实现。[子需求拆分](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)

## 实施顺序与验收

1. **R01** 在本机 DSH Web 装载项目插件，从侧栏进入主面板，看到 Benchmark 后台预览。[R01 规格](../../specs/001-dsh-benchmark-console/spec.md)
2. **R02** 在同一个插件面板加入论文 Agent 前台预览。在宿主里依次打开前台、后台，两页均呈现对应标题和内容。[R02 规格](../../specs/002-dsh-workspace-preview/spec.md)

验收沿用现有的本机启动入口，使用临时 DSH home 安装或链接插件，打开 DSH Web 后实际点击侧栏和页面选择。使用静态内容完成验收，记录运行的 DSH 版本和两页的显示结果。[加载 DSH 原型插件](../../workers/rsi/README.md#加载-dsh-原型插件)
