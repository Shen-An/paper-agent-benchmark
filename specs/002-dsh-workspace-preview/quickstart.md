# R02 验收指南

## 启动同一个 Web 插件

以已通过 SC-001 的 R01 为前置，在包含 R02 的插件版本上运行验收。从仓库根目录检查 Browser 入口语法，再按 R01 指南使用 DSH `0.2.2-rc.5` 和临时 DSH home 启动本机 Web。[R01 启动步骤](../001-dsh-benchmark-console/quickstart.md#启动本机-dsh-web)

```bash
node --check packages/dsh-benchmark/src/client/index.js
node --check packages/dsh-benchmark/src/client/workspace-samples.js
node --test packages/dsh-benchmark/tests/plugin.test.mjs
```

## 验收三段式前台与页面切换

1. 从同一个本机 DSH Web 会话的宿主侧栏打开插件主面板，确认 R01 的后台预览可见。
2. 选择论文 Agent 前台，确认上方左侧是 LaTeX 源码、上方右侧是渲染占位、下方是聊天框，三块同时可见且不互相遮挡，并保存截图。
3. 确认渲染区标注了「未编译 / 占位」，聊天输入区不可发送。
4. 选择 Benchmark 后台，确认同一主面板重新显示 Benchmark 标题和静态评测区域，并保存截图；再切回前台，确认三段式布局恢复。以上满足 R02 的 SC-001。

## 验收工作区切换

5. 在宿主侧栏准备至少两个工作区，回到前台确认底部选择器默认选中宿主当前工作区，并列出另一个工作区。
6. 从选择器改选另一个工作区，确认 LaTeX 区与渲染区切换为该工作区的样例内容，聊天框保留，满足 SC-002。
7. 用只注册一个工作区的临时 DSH home 重新打开前台，确认选择器不可切换且页面正常；再在宿主断开或工作区列表加载失败时打开前台，确认显示状态提示与默认样例，页面不空白，满足 SC-003。

## 验收布局与主题

8. 收窄宿主窗口，确认上中下三段结构不变，左右两栏内容在各自区域内滚动。
9. 在宿主「设置 → 常规 → 外观」切换主题，回到插件分别查看两页，确认颜色跟随宿主且当前工作区选择未丢失；可在同一设置区调整正文字体，确认两页文本沿用宿主设置，满足 SC-004。[宿主主题设置](../../vendor/dsh/packages/client/ui-theme/README.md#use-this-package)
10. 检查浏览器控制台零报错，记录 DSH 版本、插件提交、两页截图、工作区切换与回退结果、主题联动结果。将结果用于阶段整体验收。[R02 规格](spec.md) · [阶段验收标准](../../docs/design/phase1-dsh-benchmark-plugin.md#实施顺序与验收)
