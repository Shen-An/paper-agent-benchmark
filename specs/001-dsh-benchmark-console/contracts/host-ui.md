# R01 宿主与插件契约

| 接入点 | 宿主与插件约定 |
| --- | --- |
| 插件包 | 位于 `packages/dsh-plugin/`，沿用包名 `@paper-agent/dsh-benchmark-preview`。`dsh.bundle.patch` 指向 `./cordis.patch.yml`，`.` 指向 `./index.js`，`./client` 指向 `./src/client/index.js`，Browser 声明 `platform: web`，`files` 仅包含正式运行文件（排除 `tests/`）。 |
| 配置与覆盖 | 包内 `cordis.patch.yml` 插入 `id: paper-benchmark-preview` 及默认 `config`（`profile: shared`、`defaultView: benchmark`）。仓库 `profiles/web/cordis.patch.yml` 通过 `id: paper-benchmark-preview` 重写完整 `config`（`profile: web`、`defaultView: benchmark`），由 `--patch` 显式加载。Host `index.js` 无外部依赖接收并解析 `config`。 |
| Browser 模块 | `src/client/index.js` 为无 ESM `import`/`export` 的经典脚本（适配 DSH `/plugins/??...` 路由且通过 `node --check`），通过 `window.__ModuleLoader__.load` 按包名注册，使用宿主提供的 React 和 `slots`。作用域 `<style>` 随 `ctx.effect` 挂载与卸载。 |
| 侧栏与主面板 | `sidebar.panellist.id` 和 `main.key` 均为 `paper-benchmark-preview`。点击同标识的侧栏入口时，宿主显示对应主面板。 |
| Benchmark 预览 | 打开面板后可看到 Benchmark 标题和静态评测区域（KPI 概览、样例运行表、基线摘要）。内容随插件包交付，全部颜色与字体引用宿主 `--dsw-alias-*` / `--dsw-font*` / `--dsh-content-font-size` 变量，主内容区自带纵向滚动适配 DSH `AppFrame`。 |

用 DSH `0.2.2-rc.5` 验证以上约定，并辅以 `packages/dsh-plugin/tests/plugin.test.mjs` 做自动化契约回归。宿主加载失败、侧栏缺失或无法打开对应主面板时，记录 CLI 输出与浏览器错误，作为 SC-001 的失败证据。[插件清单](../../../packages/dsh-plugin/package.json) · [Browser 入口](../../../packages/dsh-plugin/src/client/index.js) · [项目 Web 覆盖](../../../profiles/web/cordis.patch.yml) · [验收步骤](../quickstart.md)
