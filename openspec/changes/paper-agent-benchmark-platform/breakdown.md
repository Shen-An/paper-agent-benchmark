# paper-agent-benchmark-platform 拆分记录

大需求按可验收的交付拆成子需求。当前开发范围为阶段 1 的 R01 和 R02，先验收插件挂载和后台预览，再验收同一插件中的前台预览。后续子需求按阶段细化各自的 Spec Kit 规格。[六阶段路线图](../../../docs/design/README.md) · [父需求与整体验收](proposal.md)

> **模型接入（R22）排在最后**：阶段 1–5 一律用本机 `127.0.0.1` 端点或测试桩，不实现模式切换、平台网关、配额与熔断。[模型接入设计](design.md#模型接入阶段-6-插件化)

## 子需求与实施依赖

| 编号 | 阶段 | 可独立验收的交付 | 父需求及任务 | 前置子需求 | Spec Kit 规格与状态 |
| --- | --- | --- | --- | --- | --- |
| R01 | 1 | DSH 插件挂载与 Benchmark 后台预览。在锁定版 DSH Web 装载项目插件，从宿主侧栏打开主面板，看到 Benchmark 标题和静态评测区域。 | [DSH 插件展示前后台预览](specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)，任务 1.1 的挂载与后台预览 | — | [spec.md](../../../specs/001-dsh-benchmark-console/spec.md) · [plan.md](../../../specs/001-dsh-benchmark-console/plan.md) · 已验证（插件提交 `a909208124`，DSH Web `0.2.2-rc.5` 官方 npm 制品 / WSL Node `v24.19.0` 实机通过；`--dump-config` 核验 `profiles/web/cordis.patch.yml` 生效；UC-01 亮/暗截图随阶段 1 PR 附带且控制台 0 报错；`node --test` 5/5 通过；Windows Task 1.0 另行跟踪） |
| R02 | 1 | 论文 Agent 前台预览。在 R01 的同一插件和主面板中打开三段式工作台（左文件树 + LaTeX 源码、右渲染占位、下方带工作区选择的聊天框），回答与文档双向定位，工作区选项来自宿主已注册工作区并支持切换，再切回 Benchmark 后台并看到 R01 的预览。 | [DSH 插件展示前后台预览](specs/agent-access/spec.md#requirement-dsh-插件展示前后台预览)，任务 1.1 的前台预览与切换 | R01 | [spec.md](../../../specs/002-dsh-workspace-preview/spec.md) · [plan.md](../../../specs/002-dsh-workspace-preview/plan.md) · 待实现（`a909208124` 已在 DSH Web `0.2.2-rc.5` 同会话验证旧前台「标题 + 问答占位」的前后台双向切换、亮/深色主题联动与两页截图，控制台 0 报错；本行改为三段式工作台并加入工作区选择后，需按新 SC-001 至 SC-004 重新实施与验收） |
| R03 | 2 | Docker 沙箱隔离。用冻结样例运行 DSH，检查语料只读、禁止直接访问外网、资源限额、并发目录隔离和失败清理。 | [云端评测与用户设备隔离](specs/benchmark-evaluation/spec.md#requirement-云端评测与用户设备隔离)、[Agent 入口与发布契约](specs/agent-access/spec.md#requirement-统一的-agent-入口与容器化发布契约)，任务 1.4 | — | 待规格 |
| R04 | 3 | RSI 评测集划分。固定训练、验证和独立测试用例及修订，用重复成员和未授权读取验证证据隔离。 | [RSI 评测用途和证据隔离](specs/benchmark-evaluation/spec.md#requirement-rsi-评测用途和证据隔离)，任务 4.3 | — | 待规格 |
| R05 | 3 | ARSI 候选评测接入。用同一 Docker 评测链评价基线与 Prompt 或 Skill 候选，核对 Target 校验、模型调用和证据映射。 | [多轮离线改进](specs/agent-improvement/spec.md#requirement-从失败样本运行多轮离线改进)，任务 5.2、5.3 的候选范围 | R03、R04 | 待规格 |
| R06 | 3 | 多轮 RSI 与独立测试。用受控论文用例运行至少两轮实验，核对候选选择、版本化训练经验、预算停止及独立测试对照。 | [多轮离线改进](specs/agent-improvement/spec.md#requirement-从失败样本运行多轮离线改进)、[版本化训练经验](specs/agent-improvement/spec.md#requirement-改进过程使用版本化训练经验)、[离线候选验证与采用](specs/agent-improvement/spec.md#requirement-离线候选验证与采用)，任务 5.3、5.4、5.5 的离线评测 | R05 | 待规格 |
| R07 | 4 | Spring Boot 单体平台与容器化部署。沿用 `platform-app` 构建平台镜像，清理 Nacos 与 Spring Cloud 依赖并移除废弃的 `paper-agent-app` 微服务骨架，用 Compose 验证业务 API 由同一个应用提供，并联调 MySQL、Redis、S3、已有数据迁移和执行器缺席时的启动。 | [Agent 入口与发布契约](specs/agent-access/spec.md#requirement-统一的-agent-入口与容器化发布契约)、[版本发布与故障隔离](specs/agent-access/spec.md#requirement-agent-版本独立发布与故障隔离)，任务 1.3 的平台与存储 | — | 待规格 |
| R08 | 4 | 账号权限及插件 API。普通用户进入自己的工作区，管理员经 Host 调用获准的维护台接口，角色或会话变化后更新入口并清理旧数据。 | [按角色开放工作空间与 Benchmark](specs/agent-access/spec.md#requirement-按角色开放工作空间与-benchmark)，任务 1.2、1.5 的身份和平台接口 | R02、R07 | 待规格 |
| R09 | 4 | Agent 版本发布。登记、分发和验证 ES384 签名清单与许可，测试 P-384 主备轮换、无效签名拒绝、启用、停用、许可到期、回退及历史可追溯。 | [Agent 入口与发布契约](specs/agent-access/spec.md#requirement-统一的-agent-入口与容器化发布契约)、[版本发布与故障隔离](specs/agent-access/spec.md#requirement-agent-版本独立发布与故障隔离)，任务 1.3 的版本发布、3.2 的验签与许可 | R08 | 待规格 |
| R10 | 4 | 知识库与语料修订。导入两份知识库并绑定 Agent，按授权选择修订，更新后可回查历史来源。 | [知识库登记与绑定](specs/paper-knowledge/spec.md#requirement-多知识库登记与-agent-绑定)、[固定修订获取](specs/paper-knowledge/spec.md#requirement-从指定修订获取论文资料)、[历史修订](specs/paper-knowledge/spec.md#requirement-保留知识库更新前的可复核内容)、[设备侧修订](specs/paper-knowledge/spec.md#requirement-在设备使用固定语料修订)，任务 2.1、2.3 | R09 | 待规格 |
| R11 | 4 | 本机工作空间隔离。用两个账户验证同名文件、目录、任务和凭据隔离，迁移及恢复时可继续读取本机历史。 | [工作空间和任务访问隔离](specs/workspace-execution/spec.md#requirement-工作空间和任务访问隔离)，任务 3.1、3.6 | R08 | 待规格 |
| R12 | 4 | 本机论文问答。用已授权语料回答问题，显示可追溯引用与实际版本，证据不足时给出提示。 | [可核查的论文回答](specs/agent-access/spec.md#requirement-可核查的论文回答)、[设备侧修订](specs/paper-knowledge/spec.md#requirement-在设备使用固定语料修订)，任务 2.2 | R10、R11 | 待规格 |
| R13 | 4 | 本机文件任务及恢复。用获准文件生成阅读卡、文献对照和草稿，验证任务进度、队列限额、取消、重试和重启后的任务历史。 | [本机文件导入和处理](specs/workspace-execution/spec.md#requirement-本机文件导入和处理)、[论文任务的状态和产物](specs/workspace-execution/spec.md#requirement-论文任务的状态和产物)、[容量与队列](specs/agent-access/spec.md#requirement-首期用户容量和任务排队)，任务 1.5 的进度、3.2 的本机执行、3.3、3.4 | R10、R11 | 待规格 |
| R14 | 4 | 反馈证据提交与撤销。仅提交用户逐项确认的原因或证据，验证断线重试、幂等、撤销及未确认内容保留本机。 | [本机数据边界与账户切换](specs/workspace-execution/spec.md#requirement-本机数据边界与账户切换)，任务 3.5 | R13 | 待规格 |
| R15 | 4 | 评测用例审核与发布。提交问答和执行用例审核，由已通过的版本发布冻结评测集，回查历史成员及来源。 | [可审核和版本化的评测用例](specs/benchmark-evaluation/spec.md#requirement-可审核和版本化的评测用例)，任务 4.1 | R10 | 待规格 |
| R16 | 4 | Benchmark 运行。由维护台按冻结清单提交 Docker 评测，验证进度、取消保留部分结果及按原配置复跑。 | [客户端评测运行管理](specs/benchmark-evaluation/spec.md#requirement-客户端评测运行管理)、[冻结输入和逐例结果](specs/benchmark-evaluation/spec.md#requirement-固定评测运行的输入和逐例结果)、[云端评测与用户设备隔离](specs/benchmark-evaluation/spec.md#requirement-云端评测与用户设备隔离)，任务 4.2 | R03、R15 | 待规格 |
| R17 | 4 | 报告与人工复核。查看逐例证据，提交人工判定后核对状态、计数、通过率、覆盖率和审核记录。 | [评测报告和评分复核](specs/benchmark-evaluation/spec.md#requirement-评测报告和评分复核)，任务 4.4 的报告与复核 | R16 | 待规格 |
| R18 | 4 | 双入口、基线和回归图表。通过两个入口查看各自的基线与指标，用两个版本检验回归差异、不可比原因和图表联动。 | [按 Agent 与评测集管理评测](specs/benchmark-evaluation/spec.md#requirement-按-agent-与按评测集管理评测)、[在一致条件下比较版本](specs/benchmark-evaluation/spec.md#requirement-在一致条件下比较版本)、[评测图表与报告一致](specs/benchmark-evaluation/spec.md#requirement-评测图表与报告一致)，任务 4.4 的对照、4.5、4.6 | R17 | 待规格 |
| R19 | 4 | 反馈授权与转用例。核对点赞点踩的版本归因，验证共享预览、逐项授权、脱敏、撤销及转用例。 | [可追溯的回答评价](specs/agent-improvement/spec.md#requirement-可追溯的回答评价)、[显式共享反馈材料](specs/agent-improvement/spec.md#requirement-显式共享反馈材料)，任务 5.1 | R12、R15 | 待规格 |
| R20 | 4 | Windows 桌面载体适配。优先用项目锁版本的官方 DSH Desktop，与同版 Linux DSH Web 验收同一插件，核对页面挂载、文件桥接、受控执行及重启。完成 **DEC-01 完整 5 项硬准入**，阶段 1 的 `Task 1.0` 先验证前 2 项。 | [Windows 与 Linux 本机入口](specs/agent-access/spec.md#requirement-windows-与-linux-本机入口)，任务 1.6 | R02、R13 | 待规格 |
| R21 | 5 | 论文工具链与候选版本采用。挂载选定工具及进化后的 Skill 和 Prompt，验证按 R09 契约签名发布，以及采用与回退对新旧会话和实际工具调用的影响。 | [离线候选验证与采用](specs/agent-improvement/spec.md#requirement-离线候选验证与采用)、[版本发布与故障隔离](specs/agent-access/spec.md#requirement-agent-版本独立发布与故障隔离)，任务 3.2 的工具与 profile、5.5 的采用和回退、5.6 | R06、R12、R20 | 待规格 |
| R22 | 6 | 模型接入插件。把平台网关装配进同一个应用，补齐三模式切换与归因，用本机模拟端点验证配额、熔断与零正文落盘；插入后回归问答归因、评测可比与 RSI 链路，业务代码零改动。 | [模型接入设计](design.md#模型接入阶段-6-插件化)、[网关接口](development/agent-access/api.md#模型透传网关方案-c)，任务 6.1–6.4 | `Task 1.7` 端口契约、R05、R06、R16 | 待规格 |

阶段 1 开发从 R01 的实际宿主入口开始，`Task 1.0` 的载体冒烟与 R01 并行。R01 与 R02 的挂载方式、页面组件和验收步骤在同一份设计中说明。[阶段 1 详细设计](../../../docs/design/phase1-dsh-benchmark-plugin.md)

**阶段与首期的关系**：R01–R22 全部交付才算首期完成；阶段 1 只覆盖 R01、R02，不承担首期功能验收。阶段 1–5 使用本机端点或测试桩，R22（阶段 6）插入平台网关后再回归评测与 RSI。

## 整体验收

- **阶段 1** 在本机 DSH Web 装载插件，从宿主侧栏进入同一主面板，打开论文 Agent 前台（左 LaTeX、右渲染占位、下方带工作区选择的聊天框）并切换工作区，再切回 Benchmark 后台。记录 DSH 版本、插件提交、两页截图、工作区切换与回退结果、控制台与主题联动检查结果。在同版官方 Windows DSH Desktop 完成插槽挂载与宿主主题两项冒烟。账号权限、本机任务、评测与 RSI 随各自子需求验收。
- **全项目** 在对应子需求交付后验证双端的本机执行、反馈证据提交与撤销、知识库更新与评测复跑、授权反馈到 RSI 采用及回退、并发容量和评测对照。容量以 R07、R13 和 R16 为基础，统一按任务 6.4 验收。[整体验收任务](tasks.md#7-整体验收)；模型接入的配额与吞吐在 R22 交付后按任务 6.4 补测。

## 总文档影响

阶段 1 验收证据用于归并 `agent-access` 的插件装载与页面展示。后续按各子需求实际交付的行为、设计和开发接口归并五项能力。[OpenSpec 总文档影响](proposal.md#总文档影响)

## 归并记录

R01、R02 已关联规格。实施后在相应条目补录验证方式、结果和归并来源。
