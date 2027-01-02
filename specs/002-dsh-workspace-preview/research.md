# R02 技术调研

## 复用一个主面板

**决定** 在 R01 注册的 `main` 条目中渲染 `AppShell`，由同一实例的 React 状态选择 `WorkspaceWorkbench` 或 `PreviewBenchmark`。初始显示 Benchmark，延续 R01 从侧栏进入后的行为。

**依据** R01 使用同一个 `paper-benchmark-preview` 关联侧栏 `id` 与主面板 `key`。DSH 按侧栏的活动标识选择主面板。R02 的切换发生在这个主面板内部，选择值的生命周期与 `AppShell` 实例一致。[插件 Browser 入口](../../packages/dsh-benchmark/src/client/index.js) · [宿主侧栏](../../vendor/dsh/packages/client/ui-sidebar/src/client/index.ts) · [宿主主面板](../../vendor/dsh/packages/client/ui-layout/src/client/AppFrame.tsx) · [阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md)

## 三段式布局

**决定** 前台在同一个视图内分成三段：上方为两栏网格（左 LaTeX 源码、右渲染占位），下方为聊天框。左右两栏各自拥有滚动容器，聊天框固定在下段，不随上方内容滚动。

**依据** 这是「改源码 → 看渲染 → 对话」最直接的对应关系，也避免把编辑器、预览和对话拆成需要来回切换的页签。宿主主面板已提供整块内容区，插件只需在其中做网格布局。阶段 1 不引入编辑器依赖，源码区用只读的等宽文本块呈现，渲染区用静态排版占位。[DSH 共享模块表](../../vendor/dsh/packages/client/web/README.md#the-shared-module-table) · [DSH 样式规范](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/docs/web-styling.md#component-rules)

## 渲染结果在阶段 1 是占位

**决定** 右侧渲染区显示与样例源码对应的静态排版预览，并明确标注未经过 LaTeX 编译；阶段 1 不接入 TeX 引擎。

**依据** 锁定的 DSH `0.2.2-rc.5` 共享模块表只提供 React、Cordis、Zod、TanStack Virtual 与 DSH 自有 UI 包，没有 TeX 编译能力；宿主文档预览也只处理 Markdown、代码、图片、PDF、Office 和 HTML。真实编译需要本机 TeX 发行版或额外的 WASM 引擎，属于新的依赖、安全与验收范围，应在后续阶段单独交付。[共享模块表](../../vendor/dsh/packages/client/web/src/platform.ts) · [文档预览能力](../../vendor/dsh/packages/client/ui-sidebar-documentpreview/README.md)

## 工作区选项读取宿主列表

**决定** 前台底部的工作区选择器读取宿主 `workspaces` 服务的只读列表快照（`items[].workspaceId/title/path`）并订阅其变化，插件卸载时释放订阅；前台不调用创建、重命名、删除或重排接口。

**依据** 宿主已把工作区注册表暴露为客户端服务，侧栏与工作区选择器都消费同一份快照，因此前台的选项与宿主侧栏保持一致。只读消费不会改变宿主的工作区注册状态，也不触碰工作区目录下的真实文件，符合阶段 1「只验证页面结构」的范围。[工作区服务](../../vendor/dsh/packages/api/workspace-controller/src/client/service.ts) · [宿主工作区列表模型](../../vendor/dsh/packages/api/workspace-controller/src/client/model.ts)

## 共享 React 和主题

**决定** 通过宿主模块工厂获取 `createElement`、`useState`、`useEffect` 和 `useSyncExternalStore`。页面及选择控件复用宿主 `--dsw-*` 颜色变量，并继承宿主字体和字号。

**依据** 锁定版宿主向内置和已安装 Browser 插件提供同一个 React 实例，主题通过宿主设置更新。内置插件管理页使用 `--dsw-alias-label-primary` 和 `--dsw-alias-bg-base`，可作为页面标签和背景的参考。[共享模块表](../../vendor/dsh/packages/client/web/README.md#the-shared-module-table) · [宿主主题设置](../../vendor/dsh/packages/client/ui-theme/README.md#use-this-package) · [内置页面样式](../../vendor/dsh/packages/client/ui-plugin-manager/src/client/PluginManagerPage.module.css)

## 验收依赖

**决定** 以通过 R01 验收的插件为基线，在同一次 DSH Web 会话检查前台三段可见、切回后台、工作区切换、单工作区与列表失败回退、窄窗口与主题联动。

**依据** R02 要求前台呈现三段式工作台并支持工作区切换。阶段验收还要求两页截图、浏览器控制台结果和宿主主题联动结果。工作区回退与窄窗口需要在宿主里实际构造（只注册一个工作区、断网或空列表、收窄窗口），因此都是实际宿主中的观察项。[R02 规格](spec.md) · [阶段验收](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
