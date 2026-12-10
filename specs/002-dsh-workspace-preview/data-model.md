# R02 数据模型

| 字段 | 字段类型 | comment |
| --- | --- | --- |
| 当前视图 | 枚举 `benchmark`、`workspace` | `AppShell` 中唯一的页面选择状态，初始为 `benchmark`。 |
| 工作空间标题 | 字符串 | 随 `PreviewWorkspace` 打包，标明论文工作空间。 |
| 问答预览区域 | 静态界面内容 | 在工作空间视图显示随包交付的样例或占位内容。 |

选择前台时切换到 `workspace`，选择后台时切回 `benchmark`。重复选择当前视图保持当前内容。状态随主面板实例存在，卸载后由下一次挂载重新初始化。阶段 1 新增持久化字段为 0。[视图选择契约](contracts/host-ui.md)
