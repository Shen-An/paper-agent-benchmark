# R01 技术调研

## 宿主与插件装载

**决定** 使用 DSH `0.2.2-rc.5` 的本机 Web 宿主和现有 `clients/dsh-plugin/` 插件包。保留 Cordis 补丁、Host 入口、Browser 入口和 `dsh.client.platform: web` 声明。

**依据** 插件清单已将 `.` 和 `./client` 分别映射到 `index.js` 和 `client.js`。Browser 模块从宿主的共享模块表获取 React。本地开发入口使用 `web` profile 和 `link:`，官方 Windows Desktop 的阶段冒烟使用 `desktop` profile 和插件包制品。[DSH 版本锁](../../vendor/dsh.lock.json) · [插件清单](../../clients/dsh-plugin/package.json) · [宿主共享模块](../../vendor/dsh/packages/client/web/README.md#the-shared-module-table) · [阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md)

## 侧栏和静态预览

**决定** 保留现有 `paper-benchmark-preview` 作为侧栏和主面板的关联标识。在现有 Browser 入口内完善 Benchmark 标题与静态评测区域，并使用宿主主题。

**依据** 宿主按活动面板标识渲染 `main` 的对应条目。现有插件已使用相同值注册 `sidebar.panellist.id` 与 `main.key`，页面内容可随插件包交付。[现有 Browser 入口](../../clients/dsh-plugin/client.js) · [宿主主面板实现](../../vendor/dsh/packages/client/ui-layout/src/client/AppFrame.tsx) · [宿主主题接口](../../vendor/dsh/packages/client/ui-theme/README.md#use-this-package)

## 验证入口

**决定** 用独立临时 DSH home 从仓库链接插件，启动本机 Web 并走实际侧栏入口。Windows Task 1.0 沿用同版官方安装版的内置 CLI。

**核对结果** `node --check` 已通过现有两个 JS 入口。制品试打包确认包含清单、Cordis 补丁及两个入口。锁定源码支持 Web 的 `--host`、`--port` 和 `--no-open`。当前 PATH 中未找到 DSH CLI，侧栏点击、渲染和 Windows 冒烟待实机验证。[本机装载入口](../../workers/rsi/README.md#加载-dsh-原型插件) · [Web 启动参数](../../vendor/dsh/packages/bundle/web-app/src/startup.ts) · [Desktop 内置 CLI](../../vendor/dsh/apps/desktop/README.zh.md#bundled-command-runtime)
