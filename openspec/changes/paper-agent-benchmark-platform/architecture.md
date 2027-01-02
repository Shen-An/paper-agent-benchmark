# 平台架构与仓库目录

## 部署和依赖边界

```mermaid
flowchart LR
    subgraph Device["用户设备"]
        Win["Windows 桌面壳"]
        Linux["Linux DSH Web，回环监听"]
        UI["DSH 侧栏与主面板插件 · React · ECharts"]
        Host["DSH Host 插件"]
        Local["本机论文 DSH 运行器"]
        Files[("SQLite · 文件 · DSH 会话")]
        Win --> UI
        Linux --> UI
        UI -->|"本机认证接口"| Host
        Host --> Local
        Host --> Files
        Local --> Files
    end
    subgraph Cloud["云端容器化部署 (Docker Compose)"]
        Platform["Spring Boot Benchmark 平台"]
        Gateway["模型接入插件（阶段 6）· 鉴权/配额/熔断 · 正文不落盘"]
        Data[("MySQL 8.4 · Redis · S3")]
        Worker["Benchmark 评测执行器"]
        RSI["ARSI RSI 执行器"]
        Eval["Docker 隔离沙箱（固定只读 wiki/read · 禁止访问外网 · 并发隔离 DSH）"]
        Platform --> Gateway
        Platform --> Data
        Platform <-->|"冻结运行清单、结果和证据"| Worker
        Platform -->|"实验配置"| RSI
        RSI -->|"提交候选评测"| Worker
        Worker -->|"拉起隔离沙箱容器"| Eval
    end
    Host -->|"HTTPS 登录、版本、固定语料、反馈和维护台"| Platform
    Local -->|"默认模式：标准化请求经网关"| Gateway
    Local -->|"LOCAL_ENDPOINT / BYOK：直连本机或白名单端点"| Model["配置的模型端点"]
    Gateway -->|"转发、只记用量元数据"| Model
```

- **用户设备。** Windows 优先使用与项目版本锁一致的官方 DSH Desktop，通过 `desktop` profile 加载项目插件。Linux 通过同版的本机 `dsh web` 和 `web` profile 加载同一插件。插件注册 DSH 侧栏和主面板，Benchmark 复用宿主的 React、组件及主题。Host 侧插件处理设备授权、资料导入和本机任务，并用 HTTPS 调用云端平台。Windows 备选 Electron 壳启动同版 DSH Web Host。DSH 运行器使用论文专用 profile，进程与 UI 分开。[载体调研与验证条件](design.md#dsh-插件与桌面载体调研)
- **云端容器化。** Docker Compose 部署一个 Spring Boot Benchmark 平台应用，统一管理账号、Agent 目录与发布版本、模型部署快照、固定语料、用户逐项确认的反馈证据和评测审计。客户端通过平台 HTTPS 访问云端。评测执行器作为后台进程按需启动 Docker 沙箱，平台在执行器或沙箱不可用时继续提供登录、用例和历史报告。
- **模型接入（阶段 6，插件化插入）。** 阶段 1–5 只依赖一个统一模型端口，实现在本机（`127.0.0.1` 端点或测试桩），先把问答、评测与 RSI 链路跑通；此时云端没有网关节点，也没有三模式切换。阶段 6 再把 `model-gateway` 以模块装配方式插入同一个 Spring Boot 应用——它不是独立服务：校验会话与设备、按人核算配额、转发到清单内的标准模型，只落 `userId`/`modelId`/Token 数/耗时，不保留正文。插入后默认 `PLATFORM_GATEWAY` 与云端考场使用同一模型部署，`LOCAL_ENDPOINT` 与 `BYOK` 仍由本机运行器直连用户配置的端点；账号或 Agent 停用时网关立即熔断，避免「平台已停用但仍能调用模型」的空窗。[模型接入设计](design.md#模型接入阶段-6-插件化) · [网关接口](development/agent-access/api.md#模型透传网关方案-c)
- **离线评测和 RSI。** Benchmark 执行器从平台领取冻结清单，按需拉起受限 Docker 沙箱（只读挂载 `wiki/read`、禁止外网访问、资源与并发隔离）运行云端用例，汇总评分和证据并写回平台。RSI 执行器沿用同一套 Docker 沙箱评测链，提交经登记和校验的实验候选，跑出不同版本的 Skill 与提示词后交由平台发布。论文 Agent 的客户端制品和云端评测制品共享指令及 Skills。平台能在用户设备离线时运行评测和查看报告。

## DSH 外部插件与项目配置

Paper Agent 的插件代码放在仓库根目录的 `packages/`，按宿主使用的 Cordis 配置放在 `profiles/`。DSH `0.2.2-rc.5` 通过官方插件管理和配置覆盖入口加载两者，`vendor/dsh/` 提供锁定的官方运行时源码。[DSH 组合包与配置层](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/architecture.zh.md#profile-与组合包) · [官方 CLI 参考](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/reference/README.zh.md)

- R01 将现有预览原型整理成 `packages/` 下的外部插件包。包内 `src/client/` 存放客户端源码，包根存放 `package.json` 和随包交付的 `cordis.patch.yml`。沿用包名 `@paper-agent/dsh-benchmark-preview`、Host 出口 `.`、Browser 出口 `./client` 和 `dsh.client.platform: web`。Browser 出口指向客户端入口或其构建产物，`dsh.bundle.patch` 指向包内注册补丁。R02 在同一个包内增加前台预览。[插件清单](../../../packages/dsh-benchmark/package.json) · [R01 规格](../../../specs/001-dsh-benchmark-console/spec.md)
- 项目级 Cordis 覆盖放在仓库根目录的 `profiles/`，Web 启动命令通过 `--patch` 显式加载。DSH 依次应用组合包、运行时 profile 补丁、home 补丁和项目覆盖。覆盖条目通过 `id` 定位，更新 `config` 时提供该条目所需的完整配置。插件安装记录、运行时依赖、设备偏好及凭据由 `$DSH_HOME` 或系统凭据库管理。[配置层顺序与检查命令](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/reference/README.zh.md)

下列命令使用 `packages/dsh-benchmark/` 和 `profiles/web/cordis.patch.yml` 作为示例。R01 实施后，用锁定版 DSH 和 `PATH` 上的 `pnpm`，从仓库根目录在临时 DSH home 按实际路径运行。`--dump-config` 会显示生效条目及其来源。

```bash
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$PWD/packages/dsh-benchmark"
dsh --profile web --patch "$PWD/profiles/web/cordis.patch.yml" --dump-config
dsh --profile web --patch "$PWD/profiles/web/cordis.patch.yml" --no-open --host 127.0.0.1 --port 0
```

用 DSH `0.2.2-rc.5` 在临时目录验证了外部插件链接和项目配置覆盖。`--dump-config` 显示了外部插件条目和项目覆盖来源，Host 插件读取到覆盖值，DSH Web 首页返回 HTTP 200。阶段 1 按 R01 和 Task 1.0 验收侧栏、主面板和 Windows 安装版。[R01 验收](../../../specs/001-dsh-benchmark-console/spec.md#4-功能需求与用例)

首次启动官方 Windows Desktop 会初始化 `desktop` profile。完全退出应用后，用安装版自带的 `dsh plugin --profile desktop add <插件包>` 安装插件制品，再打开 Desktop 验证。共用注册由包内组合补丁提供，桌面本机覆盖由运行时的 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 管理。[官方 Desktop 插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/README.zh.md#bundled-command-runtime)

## Agent 版本登记、知识库与停用

1. **版本登记与发布。** 平台通过部署配置与数据库登记稳定的 `agentKey`、能力描述、签名发布清单和评测镜像摘要。管理员管理生效版本、知识库绑定和启用状态。RSI 候选通过采用检查后按同一契约登记为发布版本。
2. **绑定语料。** 知识库自身有稳定的 `corpusId` 和独立修订。论文 Agent 可绑定多个兼容知识库，管理员可指定默认库。首期一次会话或独立任务选择一个绑定知识库，开立时固定其修订。上下文、访问权限与引用始终带库和修订标识。不同格式通过语料导入适配器统一为可版本化内容与引用。TransferAttack Wiki 使用首个 OKF/Git 适配器。
3. **停用。** 平台停止发放执行许可。客户端一旦刷新到停用状态或原许可到期，拒绝新提交并取消尚未领取的本机任务，已执行任务按本机时限收尾。本机历史和云端报告继续可查。停用控制客户端入口，云端评测和历史复跑按各自的冻结清单检查制品、语料及授权。

首期只交付论文 Agent 和 TransferAttack Wiki。用同一 Agent 的多套发布版本（含 RSI 产出）验证版本登记、切换、停用与回退，用第二份测试语料验证知识库选择与修订固定。后续接入新 Agent 时只需新增对应的 `agentKey`、AgentBundle 与评测容器镜像。[详细设计](design.md) · [Agent 管理与 API](development/agent-access/api.md#agent-版本与知识库绑定)

## Benchmark 的两个管理入口

| 入口 | 固定上下文 | 可以做什么 |
| --- | --- | --- |
| 按 Agent 管理 | `agentKey`，可按发布版本和目标模型部署筛选 | 查看该 Agent 获准使用的多个评测集、各集合下的运行和基线，可对某集合发起回归。报告按评测集及可比作用域分别归档。 |
| 按评测集管理 | `benchmarkSuiteId`，固定语料修订、用例、评分规则和评审资源 | 首期查看论文 Agent 的多个发布版本与模型部署，运行并查看逐例差异或模型矩阵。查询保留 `agentKey`，供后续加入更多 Agent 时使用。 |

两个入口读取同一套评测记录。运行固定 `agentKey`、Agent 发布版本、目标模型部署、评测集业务记录、运行配置、评分器及语料修订。基线按 `(agentKey, benchmarkSuiteId, modelDeploymentId, runtimeProfileDigest, evaluatorVersionId)` 可比作用域保存，更换模型部署不会覆盖原基线。Agent 版本对照固定模型，模型对照固定 Agent；两种对照都列出固定维度、变化维度及不可比原因，并展示实际发布、模型名称、修订或指纹与其他执行条件。按 Agent 查看多个评测集或模型时分别呈现各自的通过率和覆盖率，不把不同模型连接成单一提升曲线。[详细设计](design.md#评测身份模型部署与可比组) · [Benchmark 双入口接口](development/agent-access/api.md#benchmark-双入口)

## 仓库目录

以下为**目标目录**和模块职责。**现状与目标不同**：仓库目前除 `services/benchmark-platform/pom.xml`（聚合 POM，`spring-boot 4.0.0`、JDK 21）与 `platform-app` 一个启动模块（依赖 `starter-webmvc`、`actuator`、`nacos-discovery`）外，`services/agents/paper-agent/` 下还保留着架构收敛前的 `pom.xml` 与 `paper-agent-app`（`8081` 独立 Agent 微服务骨架，同样含 `nacos-discovery`）；而目标目录中的 `platform-web`、`platform-core`、`platform-infrastructure`、`benchmark-worker` 以及 `apps/`、`clients/local-runtime/`、`contracts/`、`db/schema/`、`deploy/` 均尚未创建。阶段 4（`R07`／任务 `1.3`）沿用现有 `platform-app` 构建单体平台镜像，清理平台 POM 与配置中的 `spring-cloud`、`nacos-discovery` 依赖，并同步移除已废弃的 `services/agents/paper-agent/pom.xml` 与 `paper-agent-app/`（与「不再引入 Nacos 或独立 Agent 微服务」一致）。平台 Web、业务和存储模块随同一个应用部署，论文 Agent 目录仅提供 DSH 指令、Skills、AgentBundle 和评测镜像。[平台 Maven 模块](../../../services/benchmark-platform/platform-app/pom.xml)

```text
paper-agent-benchmark/
├── apps/
│   └── client-ui/                              DSH 插件使用的 React 业务组件
│       ├── package.json
│       ├── vite.config.ts
│       ├── src/
│       │   ├── App.tsx                        插件业务界面
│       │   ├── router/                         路由和角色守卫
│       │   ├── layouts/                        工作空间和维护台外壳
│       │   ├── stores/                         会话、用户与任务状态
│       │   ├── api/                            按业务封装本机调用、订阅和云端请求
│       │   ├── views/
│       │   │   ├── auth/
│       │   │   ├── agent/
│       │   │   ├── workspace/
│       │   │   └── benchmark/
│       │   ├── components/                     论文引用、任务状态、评测差异
│       │   │   └── charts/                     Benchmark 的 ECharts 图表
│       │   └── styles/                         DSH 主题变量与业务组件样式
│       └── tests/
├── packages/                                  项目插件包
│   └── dsh-benchmark/                            插件包目录示例
│       ├── package.json                       Cordis 组合包和 dsh.client 声明
│       ├── cordis.patch.yml                   安装注册和共用默认值
│       ├── index.js                           Host 激活入口示例
│       └── src/
│           └── client/                        客户端源码，含侧栏和主面板
├── profiles/                                  项目级 Cordis 配置
│   └── web/                                   Web 覆盖目录示例
│       └── cordis.patch.yml                   由 Web CLI 显式加载的配置示例
├── clients/
│   ├── local-runtime/
│   │   └── src/
│   │       ├── dsh/                           SDK 与论文 profile 启动
│   │       ├── workspace/                     账户目录和文件授权
│   │       ├── jobs/                          本机队列、任务事件与取消
│   │       ├── storage/                       SQLite 与数据迁移
│   │       └── feedback/                      反馈草稿、证据上传及重试
│   └── desktop/                               启用独立 Electron 备选时创建
│       └── src/                               启动 DSH Web Host 的外壳与打包入口
├── services/
│   ├── benchmark-platform/
│   │   ├── platform-app/                      Spring Boot 启动与容器构建入口
│   │   ├── platform-web/                      HTTP API、权限校验和请求契约
│   │   ├── platform-core/                     账号、版本、知识库、模型网关配额、评测与 RSI 业务
│   │   ├── platform-infrastructure/           MySQL、Redis 与对象存储适配
│   │   └── benchmark-worker/                  Docker 调度、逐例评分与结果回写
│   └── agents/
│       └── paper-agent/
│           ├── AGENTS.md                      论文 Agent 的通用指令
│           ├── .dsh/
│           │   ├── cordis.patch.yml           论文 Agent 的 DSH 配置补丁
│           │   └── skills/
│           │       ├── paper-reading/SKILL.md
│           │       ├── citation-check/SKILL.md
│           │       ├── literature-comparison/SKILL.md
│           │       ├── paper-drafting/SKILL.md
│           │       └── …                     选题、方法、实验、评审及交付 Skill
│           ├── runtime/dsh/                    仅云端评测用的 Python SDK 执行器与运行镜像
│           └── bundle/                         AgentBundle 清单与发布资源映射
├── workers/
│   └── rsi/                                    ARSI 对接、迭代与候选包管理
├── vendor/
│   ├── dsh/                                    固定到选定官方提交的 Git 子模块
│   ├── dsh.lock.json                           上游来源、tag 和固定提交
│   ├── transferattack-wiki/                    TransferAttack Wiki 知识库子模块
│   ├── transferattack-wiki.lock.json           知识库来源、固定提交与 OKF 语料根
│   └── verify-transferattack-wiki.mjs          核验知识库子模块与语料入口
├── packages/
│   └── transferattack-wiki -> ../vendor/transferattack-wiki   知识库项目入口
├── contracts/
│   ├── platform-api/                           客户端使用的云端 OpenAPI
│   └── local-client-api/                       UI 和本机 Host 的契约
├── db/
│   └── schema/                                 平台 MySQL 编号 SQL
├── deploy/
│   └── compose/                                平台、存储与 Docker 评测沙箱的本地部署
├── openspec/
└── .specify/
```

- **单体平台模块。** `platform-app` 是云端业务 API 的部署入口。HTTP 模块处理请求和鉴权，业务模块管理 Agent 登记、发布及评测记录，存储适配模块连接 MySQL、Redis 和对象存储。
- **离线执行。** `benchmark-worker` 作为后台执行进程，领取平台授权的冻结清单，直接启动、跟踪或终止 Docker 沙箱并回写结果。ARSI 执行器以同一契约提交候选评测。论文 Agent 发布版本由 AgentBundle 和评测镜像组成。[执行契约](development/agent-access/api.md#评测执行器与-docker-沙箱契约)
- **DSH 依赖。** `vendor/dsh/` 子模块提供调试和构建所用的固定源码，`dsh-mirror` 跟踪官方历史。客户端和云端各自验证所选 DSH 制品的版本、构建来源及兼容性。[子模块维护](../../../vendor/README.md)
- **知识库目录。** `vendor/transferattack-wiki.lock.json` 记录首个语料的来源、固定修订、OKF 语料根和检出路径。开发检出的 OKF 根为 `vendor/transferattack-wiki/wiki/`。评测执行器使用平台发布的对应只读快照，WikiSkill Memory 保存在实验目录。[子模块与知识库维护](../../../vendor/README.md)
- Compose 先启动平台及其存储，后台执行器就绪后再领取评测。平台 MySQL 脚本集中在 `db/schema/`。客户端管理本机 SQLite、工作空间和会话，云端管理评测卷、发布制品、固定语料及用户逐项确认的反馈证据对象。
- 契约测试以论文 Agent 核对制品兼容性、冻结清单、提交幂等、进度、取消、引用和产物。后续 Agent 在 `services/agents/<agent-key>/` 提供发布资源和评测镜像。

当前仓库提供早期 Java 骨架的本机验证入口。[骨架验证记录](../../../workers/rsi/README.md#验证早期-java-骨架)

## 论文 Agent 的 DSH 配置与指令

- **`AGENTS.md`** 告诉论文 Agent 怎样查证引用、处理证据不足，以及如何组织阅读卡、对照表和草稿。DSH 的默认指令文件名用复数 `AGENTS.md`。仓库根目录同名文件用于团队开发，论文 Agent 发布包携带的是服务目录中的这一份。[DSH 指令加载](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/context/agent-instructions/README.md)
- **`.dsh/skills/<name>/SKILL.md`** 存放论文专用流程。DSH 默认以最近的 `.git` 为项目根，论文 Agent 的 Skill 随 Bundle 打包。Bundle 的 Cordis 补丁在论文 profile 内将原生文件系统加载器配置为 `includeDefaultRoots: false`，用 `customSkillDirs` 指向安装后的论文 Skill 目录。DSH 注册名称和描述，调用时加载正文。正式本机和云端运行器按同一规则加载各自选择的发布快照。[DSH Skill 发现规则](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/skill/skill-filesystem/README.md) · [Bundle 加载配置](../../../services/agents/paper-agent/bundle/plugins/paper-instructions/cordis.patch.yml)
- **研究流程。** 使用绑定的 OKF 修订和授权工作空间文件，从阅读、选题和方法设计接到实验、结果分析、写作和自动评审。远程实验、书目交叉核验、LaTeX 编译与 Overleaf 同步使用各自配置的工具。[Skill 清单及接入状态](../../../services/agents/paper-agent/README.md)
- **发布资源与运行数据。** 运行器把发布包中的服务级 `AGENTS.md` 以只读方式提供给运行器隔离的 `$DSH_HOME/AGENTS.md`。指令加载器使用独立的 `DSH_AGENTS_HOME`，并将 `instructionFileCandidates` 和 `localInstructionFileCandidates` 设为空列表，避免任务工作目录提供额外指令。本机任务与云端评测从各自选定的发布快照读取同一布局的指令、Skill 和配置。本机运行数据按设备和应用账户隔离，云端评测运行数据按评测隔离。恢复本机会话时使用原 DSH home、工作路径和会话 ID。
- **RSI 候选。** `bundle/` 的发布映射把论文行为 Prompt 和 Skill 纳入 AgentBundle。RSI 按 Target 修改离线候选快照中的获准文件。云端评测与客户端发布使用相同的 Prompt 和 Skill 资源，并核对实际载入版本。工具和运行权限由发布配置固定。[首期优化范围](design.md#首期优化范围)
