# R02 技术调研

## 复用一个主面板

**决定** 在 R01 注册的 `main` 条目中渲染 `AppShell`，由同一实例的 React 状态选择 `PreviewWorkspace` 或 `PreviewBenchmark`。初始显示 Benchmark，延续 R01 从侧栏进入后的行为。

**依据** R01 使用同一个 `paper-benchmark-preview` 关联侧栏 `id` 与主面板 `key`。DSH 按侧栏的活动标识选择主面板。R02 的切换发生在这个主面板内部，选择值的生命周期与 `AppShell` 实例一致。[现有插件入口](../../clients/dsh-plugin/client.js) · [宿主侧栏](../../vendor/dsh/packages/client/ui-sidebar/src/client/index.ts) · [宿主主面板](../../vendor/dsh/packages/client/ui-layout/src/client/AppFrame.tsx) · [阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md)

## 共享 React 和主题

**决定** 通过宿主模块工厂获取 `createElement` 和 `useState`。页面及选择控件复用宿主 `--dsw-*` 颜色变量，并继承宿主字体和字号。

**依据** 锁定版宿主向内置和已安装 Browser 插件提供同一个 React 实例，主题通过宿主设置更新。内置插件管理页使用 `--dsw-alias-label-primary` 和 `--dsw-alias-bg-base`，可作为页面标签和背景的参考。[共享模块表](../../vendor/dsh/packages/client/web/README.md#the-shared-module-table) · [宿主主题设置](../../vendor/dsh/packages/client/ui-theme/README.md#use-this-package) · [内置页面样式](../../vendor/dsh/packages/client/ui-plugin-manager/src/client/PluginManagerPage.module.css)

## 验收依赖

**决定** 以通过 R01 验收的插件为基线，在同一次 DSH Web 会话检查前台打开、切回后台及主题联动。通过宿主设置的「常规 → 外观」切换主题，回到同一个插件入口检查页面。

**依据** R02 要求展示工作空间标题和问答区域并可返回后台。阶段验收还要求两页截图、浏览器控制台结果和宿主主题联动结果。这些都是实际宿主中的观察项。[R02 规格](spec.md) · [阶段验收](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
