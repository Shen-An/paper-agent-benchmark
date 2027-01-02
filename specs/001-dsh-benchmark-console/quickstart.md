# R01 验收指南

## 启动本机 DSH Web

使用 Linux 上的 DSH `0.2.2-rc.5` 和 pnpm，从仓库根目录运行。先核对版本，再链接当前提交的项目插件。终端会输出本机 Web 地址。[项目验证入口](../../workers/rsi/README.md#加载-dsh-原型插件)

```bash
dsh --version
node --check packages/dsh-benchmark/index.js
node --check packages/dsh-benchmark/src/client/index.js
node --test packages/dsh-benchmark/tests/plugin.test.mjs
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$(pwd)/packages/dsh-benchmark"
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --dump-config
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 0 --no-open
```

## 验收 UC-01

1. 打开终端输出的本机地址，进入 DSH Web。
2. 点击宿主侧栏的 `Paper Agent · 预览` 入口（面板标识 `paper-benchmark-preview`）。对应插件主面板应打开，覆盖 FR-001。
3. 检查 Benchmark 标题和静态评测区域都可见，打开 `评测运行` 页签并点击 `发起评测运行`。确认弹窗中的模型部署为下拉选择，选择与默认值不同的演示模型并提交。
4. 在运行列表确认新运行显示所选模型名称和版本标识；打开运行详情，确认模型条件与提交值一致。记录 DSH 版本、插件提交和页面截图，覆盖 FR-002。
5. 检查启动日志和浏览器控制台，记录装载或渲染错误。如果入口缺失、主面板内容不完整或模型条件无法追溯，以 SC-001 未通过记录观察结果。[R01 需求与用例](spec.md#4-功能需求与用例)

## Windows 载体冒烟

这是阶段验收的 Task 1.0，可与 R01 并行。用同版官方 DSH Desktop Windows x64 安装版，按阶段设计核对安装包 SHA-512 与 Authenticode。将要验证的同一提交打成插件包。[官方安装包与验签来源](../../openspec/changes/paper-agent-benchmark-platform/design.md#dsh-插件与桌面载体调研)

```bash
phase1_plugin_dist="$(mktemp -d)"
npm pack ./packages/dsh-benchmark --ignore-scripts --pack-destination "$phase1_plugin_dist"
```

首次启动 Desktop 后完全退出。在其安装目录的 `resources/runtime/cli/bin/` 中用内置 `dsh.cmd` 运行下面的命令，并填入插件包实际绝对路径。[Desktop 内置 CLI](../../vendor/dsh/apps/desktop/README.zh.md#bundled-command-runtime)

```powershell
.\dsh.cmd plugin --profile desktop add 'C:\path\to\paper-agent-dsh-benchmark-preview-0.1.0.tgz'
```

重开 Desktop，检查侧栏和主面板挂载、宿主 React 及主题和字体联动。记录安装包、签名、DSH 版本、插件提交和实测结果。[阶段验收](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
