# R01 数据模型

R01 的显示内容随插件包交付。插件持久化表和字段均为 0。

| 字段 | 字段类型 | comment |
| --- | --- | --- |
| 面板标识 | 字符串常量 | 沿用 `paper-benchmark-preview`，同时作为宿主侧栏 `id` 和主面板 `key`。 |
| 页面标题 | 字符串 | 标明当前页面为 Benchmark 后台预览。 |
| 评测预览区域 | 静态界面内容 | 与标题一起随 Browser 模块打包，展示评测样例或可辨认的占位内容。 |
| 演示模型部署 | `{ modelDeploymentId, displayName, modelId, revisionLabel }` | 发起运行弹窗的可选项，表示阶段 1 本地演示模型；`revisionLabel` 标记可复现版本或 `UNPINNED`。 |
| 运行模型引用 | `{ modelDeploymentId, displayName, modelId, revisionLabel }` | 写入新运行并由原配置复跑复制；评测运行列表和运行详情展示，不把模型折叠进 Agent 版本。 |

同一个面板标识关联宿主入口和后台预览。标题和评测区域都必须可见；发起运行弹窗必须提供模型下拉选择，创建后的运行列表与结果详情必须显示同一模型名称和版本标识，由实际装载后的主面板验收。[宿主与插件契约](contracts/host-ui.md)
