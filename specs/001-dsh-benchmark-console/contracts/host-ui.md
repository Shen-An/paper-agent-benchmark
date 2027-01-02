# R01 宿主与插件契约

| 接入点 | 宿主与插件约定 |
| --- | --- |
| 插件包 | 位于 `packages/dsh-benchmark/`，沿用包名 `@paper-agent/dsh-benchmark-preview`。`dsh.bundle.patch` 指向 `./cordis.patch.yml`，`.` 指向 `./index.js`，`./client` 指向零依赖构建产物 `./dist/client.js`，Browser 声明 `platform: web`，`files` 仅包含正式运行文件（排除 `tests/` 与 `src/`）。 |
| 配置与覆盖 | 包内 `cordis.patch.yml` 插入 `id: paper-benchmark-preview` 及默认 `config`（`profile: shared`、`defaultView: benchmark`）。仓库 `profiles/web/cordis.patch.yml` 通过 `id: paper-benchmark-preview` 重写完整 `config`（`profile: web`、`defaultView: benchmark`），由 `--patch` 显式加载。Host `index.js` 无外部依赖接收并解析 `config`。 |
| Browser 模块 | `dist/client.js` 由 `scripts/build-client.mjs` 从 `src/client/*.js` 构建，为无 ESM `import`/`export` 的经典脚本（适配 DSH `/plugins/??...` 路由且通过 `node --check`），通过 `window.__ModuleLoader__.load` 按包名注册，声明必需 `slots` 服务并可选桥接宿主 `workspaces` 服务。作用域 `<style>` 随 `ctx.effect` 与引用计数挂载/卸载。 |
| 双侧栏与主面板 | 在 `sidebar.panellist` 与 `main` 注册两个独立条目：`paper-benchmark-preview`（`Benchmark · 维护台`）与 `paper-workspace-workbench`（`论文工作空间`），点击宿主侧栏直接切换对应主面板，跨面板本地状态保留在插件会话内存中。 |
| Benchmark 维护台 | 基于内置假数据实现 6 大页签（评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI）、按 Agent/按评测集双入口、SVG 通过率趋势图及全部基础按钮/弹窗交互（发起运行、取消、复跑、人工复核、新建/审核用例、发布评测集、反馈转用例、RSI 采用/回退），不发送后端请求。发起运行弹窗使用演示模型部署下拉框；运行列表和结果详情展示模型名称、模型标识与修订/指纹标识。全部颜色与字体引用宿主 `--dsw-alias-*` / `--dsw-font*` / `--ds-font-family-code` / `--dsh-content-font-size` 变量。 |

用 DSH `0.2.2-rc.5` 验证以上约定，并辅以 `packages/dsh-benchmark/tests/plugin.test.mjs` 做自动化契约回归。[插件清单](../../../packages/dsh-benchmark/package.json) · [Browser 源码入口](../../../packages/dsh-benchmark/src/client/index.js) · [项目 Web 覆盖](../../../profiles/web/cordis.patch.yml) · [验收步骤](../quickstart.md)
