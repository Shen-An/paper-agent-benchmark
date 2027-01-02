# R01 技术调研

## 宿主与插件装载

**决定** 使用 DSH `0.2.2-rc.5` 的本机 Web 宿主，并将原 `clients/dsh-plugin/` 迁入 `packages/dsh-benchmark/` 插件包，同时在仓库根目录新增 `profiles/web/cordis.patch.yml` 作为项目级 Web 覆盖。保留 Cordis 补丁、Host 入口、零构建经典脚本 Browser 入口和 `dsh.client.platform: web` 声明。

**依据** 插件清单将 `.` 和 `./client` 分别映射到 `./index.js` 和 `./src/client/index.js`。DSH `/plugins/??...` 路由以经典 `<script>` 下发 `./client`，因此 `src/client/index.js` 不使用 ESM `import`/`export` 而直接调用 `window.__ModuleLoader__.load`，从宿主共享模块表获取 React。Cordis 应用 `--patch` 时会整块替换目标 `id` 的 `config`，故 `profiles/web/cordis.patch.yml` 需重申 `profile` 与 `defaultView` 全量键。本地开发入口使用 `web` profile、`link:` 与 `--patch`，官方 Windows Desktop 的阶段冒烟使用 `desktop` profile 和插件包制品。[DSH 版本锁](../../vendor/dsh.lock.json) · [插件清单](../../packages/dsh-benchmark/package.json) · [项目 Web 覆盖](../../profiles/web/cordis.patch.yml) · [阶段 1 设计](../../docs/design/phase1-dsh-benchmark-plugin.md)

## 侧栏和静态预览

**决定** 保留现有 `paper-benchmark-preview` 作为侧栏和主面板的关联标识。在 `packages/dsh-benchmark/src/client/index.js` 实现 Benchmark 标题与静态评测区域，通过 `ctx.effect` 挂载/卸载作用域 `<style>` 并使用已核验的 `--dsw-alias-*` 宿主主题变量，外层提供 `flex: 1; min-height: 0; overflow-y: auto` 滚动容器以适配 DSH `AppFrame`。

**依据** 宿主按活动面板标识渲染 `main` 的对应条目，`.mainPanel` 处于 `overflow: hidden` 的中心列中，因此插件主面板需自带纵向滚动。现有插件使用相同值注册 `sidebar.panellist.id` 与 `main.key`，页面内容随插件包交付。[Browser 入口](../../packages/dsh-benchmark/src/client/index.js)

## 验证入口

**决定** 用独立临时 DSH home 从仓库链接 `packages/dsh-benchmark`，通过 `--patch` 加载 `profiles/web/cordis.patch.yml`，启动本机 Web 并走实际侧栏入口；同时以 `packages/dsh-benchmark/tests/plugin.test.mjs` 提供无需联网与外部依赖的自动化契约测试。Windows Task 1.0 沿用同版官方安装版的内置 CLI。

**核对结果** 已初始化 `vendor/dsh/` 子模块至锁定提交 `9c2670d3bce5275e0d1610272958121af87787bb`（工作树零改动），在 Windows Node `v22.17.1` 与 WSL Linux Node `v24.19.0` 均通过 `node --check`、`npm pack --dry-run --json --ignore-scripts ./packages/dsh-benchmark` 及 `node --test packages/dsh-benchmark/tests/plugin.test.mjs`（5/5 通过）。在 WSL Linux（Node `v24.19.0`、`pnpm 11.7.0`）安装同版本官方 npm 制品 `@deepseek-ai/dsh@0.2.2-rc.5` 实机完成 `dsh plugin --profile web add link:...`、`--dump-config`（确认 `profiles/web/cordis.patch.yml` 覆盖生效）及本机 Web 浏览器 UC-01 / UC-02 与亮暗主题可视化验收，浏览器控制台 0 报错（注：本次未从 `vendor/dsh/` 源码重编；若按 `vendor/README.md` 从源码执行 `pnpm install --frozen-lockfile`，需启用 `corepack` 对齐 `pnpm@11.28.5`）。官方 Windows Desktop（Task 1.0）冒烟待在 Windows 安装同版官方安装包后复核。[本机装载入口](../../workers/rsi/README.md#加载-dsh-原型插件)
