# R02 验收指南

## 启动同一个 Web 插件

以已通过 SC-001 的 R01 为前置，在包含 R02 的插件版本上运行验收。从仓库根目录检查 Browser 入口语法，再按 R01 指南使用 DSH `0.2.2-rc.5` 和临时 DSH home 启动本机 Web。[R01 启动步骤](../001-dsh-benchmark-console/quickstart.md#启动本机-dsh-web)

```bash
node --check packages/dsh-plugin/src/client/index.js
node --test packages/dsh-plugin/tests/plugin.test.mjs
```

## 验收前后台切换

1. 从同一个本机 DSH Web 会话的宿主侧栏打开插件主面板，确认 R01 的后台预览可见。
2. 选择论文 Agent 前台，确认主面板显示工作空间标题和静态问答区域，并保存截图。
3. 选择 Benchmark 后台，确认同一主面板重新显示 Benchmark 标题和静态评测区域，并保存截图。前后台均正确显示时满足 R02 的 SC-001。
4. 在宿主「设置 → 常规 → 外观」切换主题，回到插件分别查看两页，确认颜色跟随宿主。可在同一设置区调整正文字体，确认两页文本沿用宿主设置。[宿主主题设置](../../vendor/dsh/packages/client/ui-theme/README.md#use-this-package)
5. 检查浏览器控制台零报错，记录 DSH 版本、插件提交、两页截图与主题联动结果。将结果用于阶段整体验收。[R02 规格](spec.md) · [阶段验收标准](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
