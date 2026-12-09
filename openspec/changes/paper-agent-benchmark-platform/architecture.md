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
        Platform["Spring Boot Benchmark 平台（单体服务）"]
        Data[("MySQL 8.4 · Redis · S3")]
        Worker["Benchmark 评测执行器"]
        RSI["ARSI RSI 执行器"]
        Eval["Docker 隔离沙箱（固定只读 wiki/read · 禁网 · 并发隔离 DSH）"]
        Platform --> Data
        Platform -->|"冻结用例与评测配置"| Worker
        Platform -->|"实验配置"| RSI
        RSI -->|"提交候选评测"| Worker
        Worker -->|"拉起隔离沙箱容器"| Eval
    end
    Host -->|"HTTPS 登录、版本、语料、授权同步和维护台"| Platform
    Local -->|"模型输入经授权发送"| Model["配置的模型端点"]
```

- **用户设备。** Windows 优先验证 DSH 桌面宿主，以社区版 Next 安装包开展首轮联调，Linux 通过本机 `dsh web` 启动。同一插件注册 DSH 侧栏和主面板。Benchmark 复用宿主的 React、组件及主题。Host 侧插件处理设备授权、资料导入和本机任务，并用 HTTPS 调用云端 Spring Boot。Windows 独立 Electron 备选启动兼容的 DSH Web Host，复用同一插件。DSH 运行器使用论文专用 profile，进程与 UI 分开。[载体调研与验证条件](design.md#dsh-插件与桌面载体调研)
- **云端容器化。** 云端采用**单体 Spring Boot 平台 + Docker 沙箱容器化隔离**，不再拆分为微服务也不引入 Nacos。Benchmark 平台统一管理账号、Agent 目录与发布版本清单、语料、批准同步的信息和评测审计。用户设备出站访问平台 HTTPS；离线评测与并发 runtime 隔离由受限 Docker 沙箱容器承担。
- **离线评测和 RSI。** Benchmark 执行器从平台领取冻结清单，按需拉起受限 Docker 沙箱（只读挂载 `wiki/read`、禁止外网访问、资源与并发隔离）运行云端用例，汇总评分和证据并写回平台。RSI 执行器沿用同一套 Docker 沙箱评测链，提交经登记和校验的实验候选，跑出不同版本的 Skill 与提示词后交由平台发布。论文 Agent 的客户端制品和云端评测制品共享指令及 Skills。平台能在用户设备离线时运行评测和查看报告。

## Agent 版本登记、知识库与停用

1. **版本登记与发布。** 平台通过部署配置与数据库直接登记稳定的 `agentKey`、能力描述与 AgentBundle 发布版本（含 RSI 产出的候选发布），管理员维护生效版本、知识库绑定和启用状态，不再依赖 Nacos 服务发现。目录与历史由平台持久化。
2. **绑定语料。** 知识库自身有稳定的 `corpusId` 和独立修订。论文 Agent 可绑定多个兼容知识库，管理员可指定默认库。首期一次会话或独立任务选择一个绑定知识库，开立时固定其修订。上下文、访问权限与引用始终带库和修订标识。不同格式通过语料导入适配器统一为可版本化内容与引用。TransferAttack Wiki 使用首个 OKF/Git 适配器。
3. **停用。** 平台停止发放执行许可。客户端一旦刷新到停用状态或原许可到期，拒绝新提交并取消尚未领取的本机任务，已执行任务按本机时限收尾。本机历史和云端报告继续可查。停用控制客户端入口，云端评测和历史复跑按各自的冻结清单检查制品、语料及授权。

首期只交付论文 Agent 和 TransferAttack Wiki。用同一 Agent 的多套发布版本（含 RSI 产出）验证版本登记、切换、停用与回退，用第二份测试语料验证知识库选择与修订固定。后续接入新 Agent 时只需新增对应的 `agentKey`、AgentBundle 与评测容器镜像。[详细设计](design.md) · [Agent 管理与 API](development/agent-access/api.md#agent-版本与知识库绑定)

## Benchmark 的两个管理入口

| 入口 | 固定上下文 | 可以做什么 |
| --- | --- | --- |
| 按 Agent 管理 | `agentKey`，可按发布版本筛选 | 查看该 Agent 获准使用的多个评测集、各集合下的运行和基线，可对某集合发起回归。报告按评测集分别归档。 |
| 按评测集管理 | `suiteVersionId`，固定语料修订、用例与评分规则 | 首期查看论文 Agent 的多个发布版本，运行并查看逐例差异。查询保留 `agentKey`，供后续加入更多 Agent 时使用。 |

两个入口读取同一套评测记录。运行固定 `agentKey`、Agent 发布版本、评测集版本及语料修订。基线按 `(agentKey, suiteVersionId)` 保存。首期对照选择论文 Agent 的两个运行，固定同一评测集版本、语料、评分、覆盖及预算，并展示实际发布、模型与其他执行条件。测试条件有差异时标记可比性。按 Agent 查看多个评测集时分别呈现各自的通过率和覆盖率。[详细设计](design.md#benchmark-维护台) · [Benchmark 双入口接口](development/agent-access/api.md#benchmark-双入口)

## 仓库目录

平台和论文 Agent 各自是一个 Maven 多模块工程。目录树中的 Java 路径从各模块根目录展开，Spring Boot 启动类和资源与对应的应用一起打包。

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
├── clients/
│   ├── dsh-plugin/
│   │   ├── package.json                       Cordis 包及 dsh.client 声明
│   │   ├── cordis.patch.yml                   客户端插件挂载与能力配置
│   │   └── src/
│   │       ├── host/                          Host RPC、文件选择与平台连接
│   │       └── client/                        DSH 侧栏和主面板注册
│   ├── local-runtime/
│   │   └── src/
│   │       ├── dsh/                           SDK 与论文 profile 启动
│   │       ├── workspace/                     账户目录和文件授权
│   │       ├── jobs/                          本机队列、任务事件与取消
│   │       ├── storage/                       SQLite 与数据迁移
│   │       └── sync/                          授权同步及重试
│   └── desktop/                               启用独立 Electron 备选时创建
│       └── src/                               启动 DSH Web Host 的外壳与打包入口
├── services/
│   ├── benchmark-platform/
│   │   ├── pom.xml                             平台聚合与依赖管理
│   │   ├── mvnw
│   │   ├── .mvn/wrapper/
│   │   ├── platform-app/
│   │   │   ├── pom.xml                         Spring Boot 启动模块
│   │   │   ├── src/main/java/org/paperagent/platform/bootstrap/
│   │   │   │   ├── BenchmarkPlatformApplication.java
│   │   │   │   └── config/
│   │   │   ├── src/main/resources/application.yml
│   │   │   └── src/test/java/org/paperagent/platform/
│   │   ├── platform-web/
│   │   │   ├── pom.xml
│   │   │   └── src/main/java/org/paperagent/platform/web/
│   │   │       ├── auth/
│   │   │       ├── agent/
│   │   │       ├── workspace/                  云端投影和同步
│   │   │       ├── corpus/
│   │   │       ├── benchmark/                  Controller、请求与响应 DTO
│   │   │       ├── improvement/
│   │   │       └── error/
│   │   ├── platform-core/
│   │   │   ├── pom.xml
│   │   │   ├── src/main/java/org/paperagent/platform/core/
│   │   │   │   ├── identity/
│   │   │   │   ├── registry/
│   │   │   │   ├── workspace/
│   │   │   │   ├── corpus/
│   │   │   │   ├── benchmark/                  应用服务、领域模型、依赖端口
│   │   │   │   └── improvement/
│   │   │   └── src/test/java/org/paperagent/platform/core/
│   │   ├── platform-infrastructure/
│   │   │   ├── pom.xml
│   │   │   ├── src/main/java/org/paperagent/platform/infrastructure/
│   │   │   │   ├── persistence/                Spring JDBC 仓储与事务
│   │   │   │   ├── sandbox/                    Docker 沙箱调度客户端
│   │   │   │   ├── corpus/                     OKF/Git 导入适配器
│   │   │   │   ├── storage/                    对象存储
│   │   │   │   └── events/                     Redis 与事件通知
│   │   │   └── src/test/java/org/paperagent/platform/infrastructure/
│   │   └── benchmark-worker/
│   │       ├── pom.xml                         独立启动的离线评测执行器
│   │       ├── src/main/java/org/paperagent/benchmark/worker/
│   │       │   ├── BenchmarkWorkerApplication.java
│   │       │   ├── client/
│   │       │   ├── execution/
│   │       │   └── scoring/
│   │       └── src/main/resources/application.yml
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
│           ├── pom.xml                         论文 Agent 聚合与依赖管理
│           ├── mvnw
│           ├── .mvn/wrapper/
│           ├── paper-agent-app/
│           │   ├── pom.xml                     Agent 适配器/发布模块（容器化部署，不再依赖 Spring Cloud）
│           │   ├── src/main/java/org/paperagent/agent/paper/
│           │   │   ├── bootstrap/
│           │   │   │   ├── PaperAgentApplication.java
│           │   │   │   └── config/
│           │   │   └── web/                    发布清单、能力及评测运行接口
│           │   ├── src/main/resources/application.yml
│           │   └── src/test/java/org/paperagent/agent/paper/
│           ├── paper-agent-core/
│           │   ├── pom.xml
│           │   └── src/main/java/org/paperagent/agent/paper/core/
│           │       ├── capability/
│           │       ├── execution/
│           │       ├── release/
│           │       └── port/
│           ├── paper-agent-infrastructure/
│           │   ├── pom.xml
│           │   └── src/main/java/org/paperagent/agent/paper/infrastructure/
│           │       ├── runner/                 云端隔离评测运行器
│           │       ├── platform/               评测授权及证据访问
│           │       └── bundle/                 DSH 发布资源加载
│           ├── runtime/dsh/                    仅云端评测用的 Python SDK 执行器与运行镜像
│           └── bundle/                         AgentBundle 清单与发布资源映射
├── workers/
│   └── rsi/                                    ARSI 对接、迭代与候选包管理
├── vendor/
│   ├── dsh/                                    项目选用的 DSH 官方源码
│   └── dsh.lock.json                           上游来源、tag 和固定提交
├── wiki/
│   ├── sources.json                            本机知识库来源和固定 Git 修订
│   ├── bootstrap.mjs                           检出并核验本机语料
│   └── transferattack-wiki/wiki/                本机 OKF 语料根
├── contracts/
│   ├── platform-api/                           客户端使用的云端 OpenAPI
│   ├── local-client-api/                       UI 和本机 Host 的契约
│   └── agent-api/                              版本化 Agent HTTP 接口、示例和契约测试
├── db/
│   └── schema/                                 平台 MySQL 编号 SQL
├── deploy/
│   └── compose/                                平台、存储与 Docker 评测沙箱的本地部署
├── openspec/
└── .specify/
```

- **平台 Maven 依赖。** `platform-app` 组装 `platform-web` 与 `platform-infrastructure`，后二者依赖 `platform-core`。Web 模块处理 HTTP 和权限入口，业务模块负责用例及其规则，基础设施模块实现 JDBC、Docker 沙箱调度、Redis、对象存储等端口。各业务包按功能聚合，内部再按需拆分应用服务、领域模型和端口。
- **论文 Agent Maven 依赖。** `paper-agent-app` 组装 `paper-agent-core` 和 `paper-agent-infrastructure`，基础设施模块依赖核心接口。核心定义能力、发布、评测运行和授权端口，基础设施实现隔离 DSH 启动和评测证据访问。平台与 Agent 通过 `contracts/agent-api/` 对齐 HTTP，独立构建、启动和发布。
- **Spring Boot 组装。** 应用启动模块显式导入对应的 Web、业务和基础设施配置，由各模块配置声明控制器和 Bean 的注册范围。平台 API、论文 Agent 和评测执行器使用各自的启动类、配置文件及可执行包。
- **离线执行。** `benchmark-worker` 随平台 Maven 工程构建为独立启动的应用，通过平台内部接口领取评测清单和回写结果，通过 Agent 内部接口受理、查询及取消用例执行。ARSI 适配部署在独立进程中。平台、论文 Agent、评测执行器各有自己的应用配置。
- **DSH 依赖。** `vendor/dsh/` 提供调试和构建所用的固定源码，`dsh-mirror` 跟踪官方历史。客户端和云端各自验证所选 DSH 制品的版本、构建来源及兼容性。[镜像维护](../../../vendor/README.md)
- **知识库目录。** `wiki/sources.json` 记录首个语料的来源、固定修订和本机位置。开发检出的 OKF 根为 `wiki/transferattack-wiki/wiki/`。评测执行器使用平台发布的对应只读快照，WikiSkill Memory 保存在实验目录。[本机知识库](../../../wiki/README.md)
- Compose 允许先启动平台及其存储，再启动 Agent 适配器和运行环境。平台 MySQL 脚本集中在 `db/schema/`。本机 SQLite、工作空间和会话由客户端管理，云端评测卷及授权同步对象由服务部署管理。
- 契约测试以论文 Agent 验证能力协商、提交幂等、进度、取消、引用和产物。未来 Agent 可在 `services/agents/<agent-key>/` 自建 Maven 工程，并复用同一份 HTTP 契约。

实施后的独立构建入口如下。

```bash
(cd services/benchmark-platform && ./mvnw -pl platform-app -am verify)
(cd services/benchmark-platform && ./mvnw -pl benchmark-worker -am verify)
(cd services/agents/paper-agent && ./mvnw -pl paper-agent-app -am verify)
```

## 论文 Agent 的 DSH 配置与指令

- **`AGENTS.md`** 告诉论文 Agent 怎样查证引用、处理证据不足，以及如何组织阅读卡、对照表和草稿。DSH 的默认指令文件名用复数 `AGENTS.md`。仓库根目录同名文件用于团队开发，论文 Agent 发布包携带的是服务目录中的这一份。[DSH 指令加载](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/context/agent-instructions/README.md)
- **`.dsh/skills/<name>/SKILL.md`** 存放论文专用流程。DSH 默认以最近的 `.git` 为项目根，论文 Agent 的 Skill 随 Bundle 打包。Bundle 的 Cordis 补丁在论文 profile 内将原生文件系统加载器配置为 `includeDefaultRoots: false`，用 `customSkillDirs` 指向安装后的论文 Skill 目录。DSH 注册名称和描述，调用时加载正文。正式本机和云端运行器按同一规则加载各自选择的发布快照。[DSH Skill 发现规则](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/skill/skill-filesystem/README.md) · [Bundle 加载配置](../../../services/agents/paper-agent/bundle/plugins/paper-instructions/cordis.patch.yml)
- **研究流程。** 使用绑定的 OKF 修订和授权工作空间文件，从阅读、选题和方法设计接到实验、结果分析、写作和自动评审。远程实验、书目交叉核验、LaTeX 编译与 Overleaf 同步使用各自配置的工具。[Skill 清单及接入状态](../../../services/agents/paper-agent/README.md)
- **发布资源与运行数据。** 运行器把发布包中的服务级 `AGENTS.md` 以只读方式提供给运行器隔离的 `$DSH_HOME/AGENTS.md`。指令加载器使用独立的 `DSH_AGENTS_HOME`，并将 `instructionFileCandidates` 和 `localInstructionFileCandidates` 设为空列表，避免任务工作目录提供额外指令。本机任务与云端评测从各自选定的发布快照读取同一布局的指令、Skill 和配置。本机运行数据按设备和应用账户隔离，云端评测运行数据按评测隔离。恢复本机会话时使用原 DSH home、工作路径和会话 ID。
- **RSI 候选。** `bundle/` 的发布映射把论文行为 Prompt 和 Skill 纳入 AgentBundle。RSI 按 Target 修改离线候选快照中的获准文件。云端评测与客户端发布使用相同的 Prompt 和 Skill 资源，并核对实际载入版本。工具和运行权限由发布配置固定。[首期优化范围](design.md#首期优化范围)
