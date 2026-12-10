# 客户端 Agent 接入与论文问答

## Purpose

让用户从 Windows 桌面客户端或 Linux 本机 DSH Web 进入论文 Agent，会话内提问并核对回答证据。单体平台按统一契约登记和分发 Agent 发布版本，云端评测使用对应的 Docker 运行镜像。

## ADDED Requirements

### Requirement: DSH 插件展示前后台预览

阶段 1 的项目 Cordis 插件 SHALL 可装入本机 DSH Web。维护者 SHALL 能从宿主界面分别打开论文 Agent 前台和 Benchmark 后台，页面使用静态样例或占位内容。

#### Scenario: 从宿主查看两个页面

- **GIVEN** 本机 DSH Web 已加载项目插件
- **WHEN** 维护者从 DSH 侧栏进入并分别选择论文 Agent 前台和 Benchmark 后台
- **THEN** 同一宿主的主面板分别显示对应的页面内容

### Requirement: 按角色开放工作空间与 Benchmark

平台 SHALL 为普通用户和管理员开放各自的 Agent 工作空间。Benchmark 维护台及其 API SHALL 仅向管理员开放，涵盖语料、评测、反馈审核、RSI 和版本采用。

#### Scenario: 普通用户登录后使用 Agent

- **WHEN** 普通用户登录 Windows 桌面客户端或 Linux 本机 DSH Web
- **THEN** 首页显示自己的 Agent 工作空间，导航提供问答、文件、任务和回答评价入口，侧栏隐藏 Benchmark
- **AND** 直接访问 Benchmark 管理接口返回权限错误

#### Scenario: 管理员登录后进入 Benchmark

- **WHEN** 管理员登录并从 DSH 侧栏打开 Benchmark 入口
- **THEN** DSH 在当前窗口的主面板中显示 Benchmark 插件，管理员可查询和管理评测，并可从侧栏返回自己的 Agent 工作空间
- **AND** 访问其他用户的私有工作空间资源仍需要资源级授权

#### Scenario: 维护台访问权限失效

- **GIVEN** 管理员已打开维护台并加载数据
- **WHEN** 当前账号切换为普通用户或会话失效
- **THEN** 主面板和侧栏入口撤下，界面清除旧会话的查询结果和表单
- **AND** 后续管理访问返回权限错误

### Requirement: 统一的 Agent 入口与容器化发布契约

平台 SHALL 通过一个经 Docker 部署的 Spring Boot 应用提供 Agent 目录、能力声明、签名发布和 Benchmark 业务 API。云端评测 SHALL 在受限 Docker 沙箱中执行。客户端 SHALL 展示用户可访问的 Agent、能力和可用状态，在用户设备上运行问答和文件任务，并记录实际使用的 Agent 版本。

#### Scenario: 从目录使用论文 Agent

- **WHEN** 已登录用户打开 Agent 目录并选择可用的论文 Agent
- **THEN** 客户端展示该 Agent 的问答及执行能力，并可建立属于该用户的会话

#### Scenario: 服务不可用或不兼容

- **WHEN** 本机运行器不可用、发布许可失效或 Agent 版本不受支持
- **THEN** 客户端展示明确的不可用状态，并保留已有本机会话记录

### Requirement: Agent 版本独立发布与故障隔离

平台 SHALL 独立于离线评测沙箱启动。论文 Agent 的发布版本 SHALL 可通过配置与发布接口登记、升级、停用或回退，无需重新构建、部署或重启平台。平台 SHALL 以 `agentKey`、AgentBundle 与容器镜像契约提供多 Agent 扩展位置。

发布清单和执行许可 SHALL 分别使用 ES384（ECDSA P-384 `secp384r1` 与 SHA-384）签名。平台和本机 Host SHALL 按签名用途及 `signingKeyId` 选择对应的受信 P-384 公钥。发布签名 SHALL 支持主、备公钥轮换，新旧公钥并存至少一个许可周期。Host SHALL 在加载发布制品或依据许可执行前校验相应签名。

#### Scenario: 主备发布密钥轮换与许可续签

- **GIVEN** 平台与客户端信任主、备两把 P-384 发布公钥及执行许可公钥
- **WHEN** 管理员依次登记由主、备私钥签名的发布清单，客户端获取许可并调用心跳续期
- **THEN** 两份清单均按 `signingKeyId` 验签通过，客户端核验首次签发和续期后的 ES384 许可后可执行任务

#### Scenario: 拒绝无效签名的发布或许可

- **WHEN** 清单摘要或许可字段被篡改，或者使用未知或不匹配的 `signingKeyId`、非 P-384 密钥、非 SHA-384 签名哈希或无效签名格式
- **THEN** 平台拒绝登记或启用无效的发布，Host 返回 `AGENT_UNAVAILABLE` 并拒绝使用对应的清单或许可

#### Scenario: 管理员发布并停用论文 Agent

- **WHEN** 管理员启用通过校验的论文 Agent 发布版本，随后将其停用
- **THEN** 客户端获得许可后可提交论文任务。获知停用或原许可到期时拒绝新任务，取消尚未开始的本机任务，并保留可查询的本机历史
- **AND** 平台保持同一进程

#### Scenario: 评测沙箱未就绪时平台独立运行

- **WHEN** 离线评测容器尚未就绪时启动平台，随后启动沙箱并登记兼容的 Agent 发布
- **THEN** 登录、已同步记录与用例管理从启动后即可访问，平台在同一进程中恢复评测调度与版本分发

#### Scenario: 兼容版本独立升级和回退

- **WHEN** 维护者发布兼容的 Agent 版本或回退到上一版本
- **THEN** 平台使用原部署访问当前可用版本，兼容客户端刷新并核验发布版本后，新会话记录实际加载的版本

#### Scenario: 局部评测沙箱故障

- **WHEN** 云端 Docker 评测沙箱异常退出、响应超时，或客户端入口被停用
- **THEN** 受影响调用返回明确状态，云端登录、已同步历史、用例管理和已有评测报告仍可用，客户端仍可读取本机历史

### Requirement: 可核查的论文回答

论文 Agent SHALL 返回回答及支持其主张的来源。引用 SHALL 可定位至知识库修订内的论文和具体内容。证据不足时 SHALL 明确指出缺失的依据。

#### Scenario: 知识库中有支持证据

- **WHEN** 用户提出能由已导入论文回答的问题
- **THEN** 客户端展示回答、可打开的来源定位及对应语料修订，并保存回答与实际 Agent 版本的关联

#### Scenario: 知识库无法支撑结论

- **WHEN** 用户要求确认一项没有可靠来源支持的论断
- **THEN** 回答标明证据不足，且不会将无关引用展示为该论断的证据

### Requirement: 首期用户容量和任务排队

平台 SHALL 支持首期 100 名用户使用。云端在约定并发下保持 Agent 目录、同步及历史查询可用。客户端在本机维护任务、进度和有界队列。

#### Scenario: 约定负载下 Agent 执行槽用满

- **GIVEN** 平台已创建 100 个账号，测试有 20 个活跃客户端，其中一台设备的执行槽已用满
- **WHEN** 用户并发查询目录和历史、提交任务与查看进度，且执行槽用满
- **THEN** 已受理任务可查询状态，目录和历史仍可访问，同键重试返回原任务，队列满时新提交收到明确的限流错误

### Requirement: Windows 与 Linux 本机入口

Windows SHALL 提供采用 Web 界面的桌面安装入口，优先采用与项目锁定版本相同且通过实机准入的官方 DSH Desktop。Linux SHALL 通过同版的本机 DSH Web 提供入口。客户端 SHALL 在本机执行问答、文件处理和写作，提供本机任务状态和明确的版本兼容提示。

#### Scenario: 在桌面和本机 Web 加载同一插件

- **WHEN** 维护者在候选 Windows 桌面宿主和匹配的 Linux 本机 DSH Web 安装同一插件
- **THEN** 两端可打开侧栏入口和主面板，显示宿主控件和主题，并完成一次经认证的本机操作
- **AND** 记录实际制品、版本、重启和卸载结果，用于确定 Windows 桌面宿主

#### Scenario: 从两端运行论文任务

- **WHEN** 用户分别从 Windows 安装版和 Linux 本机 DSH Web 导入本机资料并提交写作任务
- **THEN** 每台设备的 DSH 只处理本机已授权文件，产物保存在发起任务的设备上
- **AND** 云端评测服务未领取此次用户任务
