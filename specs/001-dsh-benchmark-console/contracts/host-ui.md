# R01 宿主与插件契约

| 接入点 | 宿主与插件约定 |
| --- | --- |
| 插件包 | 沿用 `@paper-agent/dsh-benchmark-preview`。`dsh.bundle.patch` 指向 Cordis 补丁。`.`、`./client` 分别提供 Host 和 Browser 入口，Browser 声明 `platform: web`。 |
| Browser 模块 | 模块工厂按包名注册，使用宿主提供的 React 和 `slots`。 |
| 侧栏与主面板 | `sidebar.panellist.id` 和 `main.key` 均为 `paper-benchmark-preview`。点击同标识的侧栏入口时，宿主显示对应主面板。 |
| Benchmark 预览 | 打开面板后可看到 Benchmark 标题和评测区域。评测区域使用随包交付的静态内容，样式沿用宿主主题和字体。 |

用 DSH `0.2.2-rc.5` 验证以上约定。宿主加载失败、侧栏缺失或无法打开对应主面板时，记录 CLI 输出与浏览器错误，作为 SC-001 的失败证据。[插件清单](../../../clients/dsh-plugin/package.json) · [Browser 入口](../../../clients/dsh-plugin/client.js) · [验收步骤](../quickstart.md)
