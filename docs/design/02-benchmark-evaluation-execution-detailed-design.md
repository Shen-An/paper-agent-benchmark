# 评测运行执行链与平台容器化详细设计

这份文档接在 [01 Benchmark 平台前后端详细设计](01-benchmark-platform-detailed-design.md) 后面。01 讲的是维护台怎么挂进 DSH、用例和评测集怎么存进平台；这份讲的是**怎么把这些冻结好的评测集送进真正的 Docker 沙箱跑起来，以及平台怎么从 H2 测试库搬到 Docker Compose 的真实存储上**。格式和章节顺序按 01 对齐，方便对着读。

先说明这份文档的性质：**它是实施前的目标设计，不是已交付清单。** 写这份文档时（2026-12-24），评测运行接口、Worker、沙箱执行器和 `V003` 迁移都还没写代码。下面给出的接口路径、请求与响应 JSON、状态流转、默认阈值是实施和验收时要对齐的目标；仓库里已经存在的东西（用例与评测集接口、同源代理、`V001` 建表、`V002` 种子脚本、前端 `benchmarkStore`）都会明确标注「已有」。不要把文档里的示例响应当成已经测出来的运行记录。

这一批交付以后，真正落库的不再只有用例和评测集：每次评测运行（`benchmark_runs`）和每道题的结果（`benchmark_results`）都会写进真实 MySQL 8.4，回答全文、产物文件和沙箱日志存进 S3，浏览器刷新或平台容器重启后都还在。维护台的「评测运行」页签会彻底脱离页面内存模拟，改成真实的发起、进度、详情、取消、复跑和最小人工复核。「结果与对照」的基线管理、回归涨跌结论和 ECharts 趋势图、「反馈与 RSI」的自动改进仍然不在这一批。

所有构建、数据库和沙箱容器都跑在 **WSL `Ubuntu-24.04` 的原生 Linux Docker** 里（实测 snap 版 Docker Engine `29.10.0`、Docker Compose `v5.7.2`、cgroup v2），不开也不用 Windows Docker Desktop，也不用 Windows 的 `java.exe`/`mvn.cmd`/`docker.exe` 跑本批验收。同一台 WSL 上已经有别的项目容器（`grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis`）正在运行，本批 Compose 项目名固定 `paper-agent-bench`，只动自己的容器、网络和卷，绝不碰它们。

## 1. 基本信息

| 项 | 内容 |
| --- | --- |
| 项目 | paper-agent-benchmark · 评测执行链（Docker 沙箱 + 执行器）与真实 MySQL/Compose 联调 |
| 对应 OpenSpec 子需求 | `paper-agent-benchmark-platform` 下的 R07 增量、R03、R23、R16（见 [breakdown.md](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md)） |
| 配套 Spec Kit 规格 | [005 平台 Compose 与真实存储](../../specs/005-mysql-compose-deploy/spec.md)、[006 Docker 沙箱隔离](../../specs/006-docker-sandbox-isolation/spec.md)、[007 模型部署与统一模型端口](../../specs/007-model-deployment-scope/spec.md)、[008 Benchmark 运行闭环](../../specs/008-benchmark-run-execution/spec.md) |
| 人类阅读版导读 | [评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](../requirements/EVAL_RUN_AND_MYSQL_SPEC_human_readable.md) |
| 后端平台 | `services/benchmark-platform/platform-app`，Spring Boot 4.0.0、Java 21、Spring JDBC、Flyway（沿用 01） |
| 评测执行器 | `benchmark-worker`（独立后台进程/容器，建议放 `services/benchmark-platform/benchmark-worker/`，具体模块名在 plan 确认；不对外提供 Web 页面，不直连 MySQL） |
| 沙箱运行时 | 固定 DSH `0.2.2-rc.5` + Node `>=24.9.0`（WSL 可用 nvm 的 `v24.22.1`）+ 论文 Agent Bundle（`services/agents/paper-agent` 的 `AGENTS.md` 与 `.dsh/skills/`） |
| 数据库 | 目标与验收均为 MySQL `8.4`（WSL Compose 真库）；H2 `MODE=MySQL` 只用于 JUnit 单元测试 |
| 缓存与对象存储 | Redis 7（只做唤醒通知/缓存，不当账本）；S3 兼容存储（默认 MinIO，Compose 内部端点 `8333`） |
| 客户端 | DSH `0.2.2-rc.5` Web，插件包 `@paper-agent/dsh-benchmark-preview`（`packages/dsh-benchmark`） |
| 执行环境 | WSL `Ubuntu-24.04`（Linux），原生 Docker `29.10.0`（snap），Compose `v5.7.2`，cgroup `v2`；仓库路径 `/home/shenan/github/paper-agent-benchmark` |
| 默认端口 | Compose 宿主机平台映射 `127.0.0.1:18080 → 8080`；MySQL 内部 `3306`（可选宿主回环 `127.0.0.1:13306`）；Redis `6379`、S3 `8333`、relay 仅容器网络内部可达；沙箱不发布任何端口 |
| 文档日期 | 2026-12-24 |

几个技术选型的理由先交代清楚，后面细节都围绕它们展开：

- **平台继续用 Spring JDBC，不在这一批换 MyBatis。** 01 里说过团队更熟 MyBatis，等 SQL 复杂再迁。这一批新增的 SQL 主要是一行一行的运行状态条件更新、`benchmark_results` 按 `(run_id, case_id)` 更新和五态 `GROUP BY` 聚合，仍然收在 Repository 里用参数绑定就能写清楚。把「迁 ORM」和「沙箱执行链上线」混在一个批次里做，出了问题很难定位。
- **执行器独立成进程（Worker），不塞进 Spring 的 `@Async` 里。** 跑一道题最长可能要几百秒，沙箱容器还得监控和强杀。放在 Web 应用线程池里，重启平台就会把正在跑的任务全打断。拆成 Worker 以后，平台重启只影响心跳那几秒，Worker 按租约续上就行；反过来 Worker 崩了，平台照常提供用例管理和历史查询。
- **运行协调状态放 MySQL `V003` 列，不只放 Redis。** 租约什么时候到期、当前是第几代执行（`epoch`）、已经试了几次，这些直接决定成绩会不会被写脏。MySQL 有事务和行锁，能在一句话里保证「只有当前持有租约的那一代能改成绩」。Redis 只用来喊一嗓子「有活了」和传取消信号，Redis 重启也不会把租约真相弄丢。
- **沙箱可写目录优先用 Docker 命名卷，不用 `/tmp` bind mount。** 本机 WSL 里的 dockerd 是 snap 版，有自己独立的挂载命名空间，WSL shell 里的 `/tmp/xxx` 挂进容器很容易变成空目录。命名卷由 dockerd 自己管，也没有「Worker 容器内路径和宿主机路径对不上」的问题。

## 2. 变更历史

| 阶段 | 日期 | 变化 |
| --- | --- | --- |
| 01 平台与维护台落地 | 2026-12-23 | 用例审核、评测集冻结发布与维护台接入已在 H2 上验证；运行、对照、反馈、RSI 仍是会话内存模拟（见 01） |
| 02 设计定稿（未实施） | 2026-12-24 | 编写本设计：确定 WSL 原生 Docker 部署拓扑、`V003` 运行协调列、Worker 内部接口与令牌隔离、双网络沙箱与受控模型通道、DEC-04 规则判分五态口径，以及维护台「评测运行」页签的真实化改造方案 |

**当前验收状态（重要）**：本批代码尚未实施，以下功能均未跑验收。现在已有的验证结论仍然只到 01 说的那些：`mvn verify` 在 H2 模式通过 10 个测试，插件 `node --test` 通过 11 个测试，R15 的用例审核和评测集发布在 DSH Web `0.2.2-rc.5` 实机点通过。

本批实施完成后，验收记录需要补上下面这几组真实结果（现在留空，不提前填）：

1. **构建与单测**：在 WSL 持久目录的 JDK 21 + Maven 3.9 下执行 `mvn -f services/benchmark-platform/pom.xml verify`；插件目录执行 `npm run check` 与 `node --test`（实际通过数量待填）。
2. **真实 MySQL 8.4 集成测试**：在 Compose 的 MySQL 8.4 上跑运行创建、并发 `claim`、过期 `epoch` 拒绝、复核并发锁和 `V001+V002 → V003` 迁移测试（不能只拿 H2 结果交差）。
3. **Compose 与隔离检查**：起栈后 `GET http://127.0.0.1:18080/actuator/health` 返回 `UP`；`information_schema` 里业务表恰为 12 张、`FOREIGN KEY` 数为 `0`；沙箱内写 `/workspace/wiki/read` 失败、连公网和连 `mysql:3306`/`redis:6379` 失败、经 relay 调模型成功。
4. **真实入口点击**：在锁定版 DSH Web 维护台完成「发起运行 → 沙箱跑完判分 → 查看证据 → 取消保留部分结果 → 复跑 → 人工复核到 `COMPLETED` → F5 刷新恢复」，控制台 0 报错，并用 SQL 核对 MySQL 里的行和 S3 里的对象。
5. **故障注入**：Worker 强杀后按新 `epoch` 重领、旧 `epoch` 迟到结果被 `409` 拒掉；Redis 停机 60 秒平台业务接口 `0` 次 `5xx`；同机 `grokcli-2api*` 三个容器全程状态与数据未受影响。

## 3. 需求描述

管理员已经在用例库审好题、在评测集页签发布了冻结评测集。他想回答的问题从「这批题有没有审好」变成了「这个 Agent 发布配这个模型，到底能做对几道题？我改了一版 Prompt 以后有没有进步？」

一次云端评测从维护台发起，跑在服务器/WSL 的 Docker 沙箱里，跟任何用户自己的电脑无关。提供反馈的用户电脑就算全关机了，考试照样进行。运行里发生的事分两类记清楚：**考生答得对不对**（`PASSED`/`FAILED`/`PENDING_REVIEW`）和**考场设备出故障了**（`INFRA_ERROR`）。按团队已经拍板的 DEC-04，正式通过率只看可核查规则和人工复核，不让大模型当裁判。

下面这张图里，实线框外按区域标明了「01 已有且已落库」「本批新建并落库」「后续批次再做」，避免看着页面六个页签就以为全通了。

```mermaid
flowchart TB
  subgraph Existing["01 已落库（R07 基础 + R15）"]
    direction LR
    UC["用例创建 / 审核 / 版本锁定"] --> SU["冻结评测集发布"]
    MD["模型部署登记"] ~~~ AG["Agent 签名发布与启停"]
  end

  subgraph Batch02["本批交付（R07 增量 005 + R03 006 + R23 007 + R16 008）"]
    direction LR
    SUB["提交运行（冻结清单 + V003 协调列）"] --> CL["Worker 租约领取与心跳"]
    CL --> SB["Docker 沙箱执行 DSH"]
    SB --> ML["受控模型通道（relay）"]
    SB --> GR["规则判分（DEC-04）"]
    GR --> EV["证据存 S3，结果回写 MySQL"]
    EV --> UI["维护台进度 / 取消 / 复跑 / 最小复核"]
    UC01["V001/V002 老库升 V003 + H2 数据迁入"] ~~~ SUB
  end

  subgraph Later["后续批次（不在本批）"]
    direction LR
    R17["完整报告 / 基线 / 回归对照图表（R17/R18/R24）"] ~~~ RSI["RSI 多轮进化与采用回退（R04–R06）"] ~~~ AUTH["完整登录与 CSRF（R08）"] ~~~ GW["平台模型网关（阶段 6 R22）"]
  end

  SU --> SUB
  AG --> SUB
  MD --> SUB
  UI -. "本批只产出真实运行记录，不给涨跌结论" .-> R17
```

### 已知限制

- **完整登录和 CSRF 还没接（R08）**。沿用 01 的规则：开发身份头默认关闭，联调时显式开 `PAPER_AGENT_DEV_HEADER_AUTH=true` 并由 DSH Host 注入。Compose 对外的 `18080` 只绑 `127.0.0.1`，不要绑到 `0.0.0.0` 暴露给局域网或公网。
- **普通运行只收 `REGRESSION` 评测集和 `LOCAL_ENDPOINT` 模型快照。** R15 后端允许用例集用途写 `REGRESSION`、`TRAIN`、`VAL`、`TEST` 或 `RSI_*` 七种字符串，但 `benchmark_runs.run_purpose` 按数据库设计只取 `REGRESSION`、`RSI_TRAIN`、`RSI_VAL`、`RSI_TEST`。本批管理台普通运行只受理 `purpose='REGRESSION'` 的评测集并写 `run_purpose='REGRESSION'`；拿训练/验证/测试用途的评测集或带 `candidateVersion` 来提交，返回 `422 AGENT_SUITE_INCOMPATIBLE`，留给后面的 RSI 执行链处理。
- **人工复核收紧成「一次锁定」，跟现在前端内存版不一样。** 01 前端的 `handleManualReview` 允许对 `COMPLETED` 的运行反复改判；后端按数据库设计和 SRS 规定只接受当前为 `PENDING_REVIEW` 的行，改成 `PASSED` 或 `FAILED` 后再次提交返回 `409 INVALID_REVIEW_STATE`，`auto_verdict` 永远保留机器第一次判的结果。
- **本批复核只是最小闭环。** 只在「评测运行」的详情弹窗里做复核，保证运行能从 `REVIEW_REQUIRED` 走到 `COMPLETED`。完整报告接口 `/report`、把运行设为基线、两次运行的通过率涨跌结论、模型矩阵和 ECharts 趋势图归 R17/R18/R24，不在本批伪装成已完成。
- **语料快照靠预先放到受控目录，在线导入还没做（R10）。** 运行引用的 `corpusRev` 必须能在配置的语料根目录下找到对应的冻结快照目录（如 `vendor/transferattack-wiki.lock.json` 固定 commit `706a2d470bbd97b020012b603d1b82994de0d2ca` 检出的副本）。找不到就拒绝创建运行，绝不偷偷拿当前仓库的最新 wiki 目录去跑。
- **测试桩不是第四种模型模式。** 自动化测试用的 OpenAI 兼容测试桩也登记为 `modelMode=LOCAL_ENDPOINT`，`modelMode` 只有 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK` 三个值。当前 WSL 里 `ollama.service` 是 `inactive`，所以首轮端到端验收默认用测试桩；本地模型服务启动后可换快照走同一接口复测。`/api/v1/model-gateway/**` 在本批依然不注册，访问返回 `404`。
- **`V002` 已经被占用了，运行协调列用 `V003`。** 仓库 `db/schema/` 里已有 `V001__initial_schema.sql` 和 `V002__seed_bootstrap.sql`。`V002` 会插入 `admin`、`researcher-li` 两个用户和 `paper-agent` 一个 Agent 目录项（用 `WHERE NOT EXISTS` 防重复插入）。所以干净空库起栈后 `users` 有 2 行、`agents` 有 1 行是正常的种子数据，用例、评测集、模型部署和运行才是 `0` 行；Flyway 版本号如果写成 `V002` 会直接启动报错，本批用 `V003__benchmark_run_coordination.sql`。
- **Worker 和 relay 都上线前，平台保持可用但考试会排队。** 只起 `platform-app` 加 MySQL/Redis/S3 时，用例和评测集管理照常，提交评测返回 `202 QUEUED` 停在候考区；Worker 起来以后自动领走，不需要重启平台。

## 4. 功能拆分

代码分五块：

| 功能块 | 本批交付 | 本批不做或仍为后续 |
| --- | --- | --- |
| Compose 编排与真实存储 | 平台 Dockerfile、Compose（`paper-agent-bench`）编排平台/MySQL 8.4/Redis/S3、Flyway `V003`、Redis 协调客户端与降级、S3 读写组件、两类迁移脚本与测试 | 完整登录/CSRF（R08）、云端账号配额计费 |
| Docker 沙箱（R03 / 006） | 固定 DSH 评测镜像定义、Sandbox Runner（只读语料、命名卷工作区、内部专网、资源限额、超时强杀、按标签清理与孤儿回收）、受控 DSH profile | 沙箱内 LLM-as-Judge、I-T cutoff 题库出题治理、知识库在线导入 |
| 统一模型端口与 relay（R23 / 007） | `LOCAL_ENDPOINT` 端口实现、`model-relay`（令牌绑定 + 强制模型/参数 + 归因头）、`UNPINNED` 指纹修正、`runtimeProfileDigest` 与 `comparisonScopeKey` | 阶段 6 平台模型网关、配额/熔断、三模式切换 UI、BYOK 本机 Key 管理 |
| 平台运行接口与 Worker（R16 / 008） | `benchmark-runs` 五接口、最小复核与证据接口、`/internal/v1/executor/**` 四接口、`V003` 协调列、Worker 租约/重试/取消/判分/S3 归档 | RSI 多轮实验编排、基线写入与回归对照接口、趋势指标接口 |
| DSH 维护台插件 | 代理白名单加 `/benchmark-runs`、模型部署与发布下拉切真实接口、「评测运行」页签与详情弹窗真实化、轮询与定时器清理、详情内复核与证据查看 | 「结果与对照」的基线涨跌结论与 ECharts 回归图、「反馈与 RSI」的真实后端 |

### 后端：请求从哪进、到哪停

平台代码继续在 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/` 下，沿用 01 的 bootstrap、config、security、web、service、repository、domain 分包。这一批往这几层里加的是下面这些东西（类名在 plan 阶段可微调，接口路径、职责和状态规则不变）：

| 层 | 新增或修改的类（建议命名） | 职责 |
| --- | --- | --- |
| `security` | `WorkerTokenAuthenticator`（或独立 `HandlerInterceptor`） | 只拦 `/internal/v1/executor/**`，校验 `Authorization: Bearer <token>` 与配置的 `PAPER_AGENT_WORKER_TOKEN` 一致；不读 `X-Paper-Agent-User` |
| `config` | `WebConfig`（修改） | 保留 `/api/v1/admin/**` 的 `AdminAuthorizationInterceptor`，追加注册内部 Worker 拦截器（两条路径互不相同） |
| `web` | `BenchmarkRunController` | 挂在 `/api/v1/admin/benchmark-runs`，处理列表、提交、详情、取消、复跑、复核、证据读取 |
| `web` | `InternalExecutorController` | 挂在 `/internal/v1/executor`，处理 `runs/claim`、`runs/{runId}/heartbeat`、`runs/{runId}/results`、`runs/{runId}/complete` |
| `web` | `GlobalExceptionHandler`（沿用并补码） | 继续输出 `application/problem+json`（`status`、`code`、`title`、`detail`、`requestId`），业务 `ApiException` 按码映射 HTTP 状态 |
| `service` | `BenchmarkRunService` | 准入校验、冻结清单构造、`V003` 幂等与预生成 `NOT_RUN` 行、取消/复跑状态机、人工复核与五态聚合 |
| `service` | `RunLeaseService` | 供内部接口调用：事务内原子领取、心跳续租、按代次回写结果与收尾回调 |
| `service` | `RuntimeProfileService` | 默认值补齐、`runtimeProfile` 上限校验、`CanonicalJson` 规范化并算 `runtimeProfileDigest` 与 `comparisonScopeKey` |
| `service` | `RuleEvaluator`（`rules-v1`） | 纯确定性规则判分器，按冻结用例与只读语料输出五态、`score`、`reason` 和证据摘要（Worker 侧或独立评分模块调用） |
| `service` | `ModelDeploymentService`（修改） | `modelMode` 三枚举校验；`UNPINNED` 也计算 `modelFingerprint`；`endpointPolicy.baseUrl` 协议与主机白名单校验 |
| `service` | `S3ObjectStore`、`CoordinationSignalClient` | S3 Put/Get/Delete/Head 与 SHA-256 核对；Redis 唤醒通知（Redis 异常时吞掉连接异常并记 debug/warn，不抛给业务事务） |
| `repository` | `BenchmarkRunRepository`、`BenchmarkResultRepository` | `JdbcTemplate` 参数化 SQL：条件领取更新、按 `epoch` 条件回写、状态统计聚合、游标分页 |
| `domain` | `BenchmarkRun`、`BenchmarkResult`、`FrozenManifest`（或 Map/record 视图）、`RunMetrics` | 不可变值对象与 DTO 视图 |

管理台和 Worker 走的是两条互不重叠的请求管道：

- 管理台请求线：`AdminAuthorizationInterceptor` → `BenchmarkRunController` → `BenchmarkRunService` → `BenchmarkRunRepository` / `BenchmarkResultRepository` → MySQL。拦截器只管是不是管理员；能不能取消、能不能复核，由 Service 里的状态机判断。
- Worker 请求线：`WorkerTokenAuthenticator` → `InternalExecutorController` → `RunLeaseService` → 同一组 Repository → MySQL。Worker 的请求体里带了 `runId` 和 `epoch`，Service 不信任 Worker 自己说的「我还没过期」，每次都去数据库里比当前 `epoch` 和 `lease_owner`。

下面几条规则最容易写错，单独讲透：

**领取运行要靠数据库条件更新防抢单，不能先查出来再 `UPDATE`。** 如果 Worker-A 和 Worker-B 同时查到一条 `QUEUED` 然后去更新，两个人都会以为自己领到了。正确做法是在事务里锁定候选行（MySQL 8.4 用 `SELECT ... WHERE ... FOR UPDATE SKIP LOCKED` 配合 `UPDATE`，或者用带状态条件的原子 `UPDATE` 看影响行数），确认拿到这一行后再递增 `attempt`、设定新的 `epoch` 和 `lease_expires_at`。H2 单测对 `SKIP LOCKED` 语法支持不完全一致，所以跨库单测走状态条件 `UPDATE`（`WHERE id = ? AND (status = 'QUEUED' OR (status = 'RUNNING' AND lease_expires_at < ?))` 按影响行数判断成败），并发抢占测试放在真实 MySQL 8.4 集成测试里跑。

**过期结果拒绝要整批拒绝，不能写一半。** Worker 调 `POST .../results` 时，Service 先查一次当前运行的 `status`、`epoch`、`lease_owner`：只要不是当前持有租约的 `epoch`（或者运行已经是 `COMPLETED`/`CANCELLED`/`FAILED`），立刻抛 `ApiException(409, "STALE_EXECUTION_EPOCH", ...)`，事务直接回滚，这一批里一条结果都不落库。如果通过校验，`UPDATE benchmark_results` 还要带上条件 `reviewed_at IS NULL`（已经被人复核过的行，机器永远不能再覆盖）。同 `epoch` 的网络重试如果结果完全一样，跳过并计入返回的 `skipped`，不报错。

**`frozen_manifest_json` 创建后只读，`epoch` 和租约只改 `V003` 列。** 这样复跑复制清单、算清单哈希、跟历史核对配置时，不会受到「跑到一半重试过一次」的干扰。查询运行详情时，由后端把当前的 `epoch`/`attempt`/`leaseExpiresAt`（可选暴露给管理端排查，Worker 内部接口必返）和冻结清单一起组装返回。

**JSON 列继续保留 01 的二次解析兜底。** 01 提过：H2 用 Spring JDBC 绑定 JSON 字符串后读回来可能是带引号的文本节点，MySQL 8.4 驱动读回来是解析后的文本。`BenchmarkRunRepository` 和 `BenchmarkResultRepository` 的 JSON `parse` 方法沿用 01 的做法——只有当返回字符串去掉首尾空白后以 `{` 或 `[` 开头时才当作 JSON 解析，否则按普通字符串处理。这次要在真实 MySQL 8.4 集成测试里把 `frozen_manifest_json` 和 `evidence_json` 写进去再读出来比对，确认不存在双编码。

**模型部署指纹与可用性。** `ModelDeploymentService.create` 目前只在 `PINNED` 时算 `modelFingerprint`，本批改成所有快照都算：对 `{ modelMode, provider, modelId, revisionLabel, parameters, endpointPolicy }` 跑 `CanonicalJson` 再 SHA-256。`revisionLabel` 为空或 `UNPINNED` 时 `revisionStatus` 仍为 `UNPINNED`，但指纹不为 `null`。`endpointPolicy.baseUrl` 必须是 `http` 或 `https`，且主机名在配置白名单内（默认允许 `localhost`、`127.0.0.1`、`host.docker.internal` 和部署显式配置的模型主机/Compose 服务名），并明确拦截 `169.254.169.254` 这类云元数据地址。

### Worker 与沙箱：一次用例从领取到清理

`benchmark-worker` 是独立进程，内部只有四条线：一个领活循环、一个租约心跳定时器、一组跑沙箱的工作线程（默认上限 `maxConcurrentSandboxes=2`）、一个孤儿清理巡检任务。它需要的配置只有四组：平台内部接口地址（如 `http://platform-app:8080`）与 Worker Token、Docker 连接（挂载 `/var/run/docker.sock`）、S3 连接信息、以及语料快照根目录/镜像仓库映射配置。**Worker 不需要 MySQL 账号密码，也不持有管理员 `devAdminUser`。**

Worker 调 Sandbox Runner 时，把冻结清单里的字段翻译成一组严格的容器启动参数。下面用等价的 `docker` CLI 展示一次沙箱启动长什么样（Worker 代码里用 Docker API 设置同样的 HostConfig/Config 字段，不拼 shell 字符串）：

```bash
docker run -d \
  --name paper-sbx-<executionId> \
  --label paper-agent.sandbox=true \
  --label paper-agent.execution-id=<executionId> \
  --label paper-agent.epoch=<epoch> \
  --label paper-agent.run-id=<runId> \
  --network paper-agent-sandbox-net \
  --network-alias sbx-<executionId> \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=256m \
  --mount type=bind,source=/home/shenan/paper-agent-corpora/706a2d470bbd97b020012b603d1b82994de0d2ca/wiki,target=/workspace/wiki/read,readonly \
  --mount type=volume,source=paper-sbx-work-<executionId>,target=/workspace/run \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --user 10001:10001 \
  --cpus 4.0 \
  --memory 4096m \
  --memory-swap 4096m \
  --pids-limit 512 \
  --env OPENAI_BASE_URL=http://model-relay:8317/v1 \
  --env PAPER_AGENT_CHANNEL_TOKEN=<本次执行一次性令牌> \
  --env PAPER_AGENT_CORPUS_REV=706a2d470bbd97b020012b603d1b82994de0d2ca \
  <evalImageDigest> \
  /opt/paper-agent/sandbox-entrypoint.sh
```

注意上面这段命令里**没有**挂载 `/var/run/docker.sock`，**没有**挂载宿主机用户目录，**没有** `-p` 端口映射，`--env` 里**只有**白名单列出的这几个键——Worker 自己的环境变量（Worker Token、S3 Secret、数据库配置）绝不能整个 `env` 透传给沙箱。`DSH_HOME` 由沙箱入口脚本指向 `/workspace/run/dsh-home`（落在本次执行专属的命名卷里），跑完连卷一起删除。

沙箱入口脚本（`sandbox-entrypoint.sh`）做四件事：

1. 核对环境变量齐全（`OPENAI_BASE_URL`、令牌、`PAPER_AGENT_CORPUS_REV`），校验 `/workspace/wiki/read` 存在且可写性测试失败（确实只读）。
2. 写入一个受控的 DSH profile 和 Cordis 配置：指定 `modelMode=LOCAL_ENDPOINT`、模型 `baseUrl` 为 `OPENAI_BASE_URL`、模型名为冻结模型名；禁用通用 Shell 工具、禁用运行时插件安装、禁用联网工具，关闭 `session-log-deepseek` 等非必要遥测和默认反馈上传。
3. 用锁定版 DSH SDK/CLI 非交互执行单道题（把冻结清单里该题的 `prompt`、`sourceRefs` 等原样传入），工作目录设在 `/workspace/run/work`，预期产物输出到 `/workspace/run/artifacts/`。模型请求发出后由 relay 注入冻结的生成参数。
4. 把最终回答文本、产物文件列表、退出状态写入约定输出文件，并把会话/执行摘要放到 `/workspace/run/result/`。Worker 在容器退出后从这些路径把结果读出来，上传 S3、回写平台，然后删除容器和命名卷。

### 前端：状态放在哪、怎么不丢

前端还在 `packages/dsh-benchmark/src/client/`，`scripts/build-client.mjs` 按固定顺序拼成 `dist/client.js`。当前代码（`benchmark-console.js`）里跟本批直接相关的现状是：

- `BenchmarkConsolePanel` 用 `usePersistedState(store, key, init)` 把状态挂在插件内存对象 `sessionStore` 上，切侧栏页签状态还在，刷新页面清空。
- `refreshPlatformData()`（第 529 行附近）目前只拉 `/benchmark-cases?limit=200` 和 `/benchmark-suites?limit=200`，并过滤掉 `DRAFT` 草稿评测集——所以 `suites` 里已经只有已发布评测集，这点本批可以直接复用。
- `modelDeployments`（第 463 行）现在只有 getter 没有 setter，写死初始化成 `INITIAL_MODEL_DEPLOYMENTS` 演示模型；`NewRunModal` 里找不到模型时还会兜底成 `'md-demo-standard'`。这几处假模型兜底在本批要彻底拔掉。
- `NewRunModal`（第 133 行）的「发布版本」下拉目前只给 `mAgent.releases` 里的版本号字符串，提交时传的 `agentVersion` 不是后端 `agent_releases.id`（也就是接口要的 `agentReleaseId`）。
- `handleCreateRun`（第 668 行）在浏览器里用 `runs.reduce` 算出 `RUN-2413` 塞进 `setRuns`；`handleCancelRun`、`handleRerun`、`handleManualReview` 全都只改 `runs` 内存数组。

本批对前端的改法，围绕「后端是唯一真相来源，会话内缓存只为切页签不闪空」来做：

- **模型下拉接真实接口**：给 `modelDeployments` 补上 `setModelDeployments` 和 `adaptPlatformModelDeployment`（把后端的 `id` 映射成前端用的 `modelDeploymentId`，同时保留 `displayName`、`modelId`、`revisionLabel`、`revisionStatus`、`modelFingerprint`、`enabled`、`modelMode`）。`refreshPlatformData` 或单独 `loadRunFormCatalogs()` 从 `GET /paper-agent-platform/model-deployments?enabled=true` 拉取，只把 `modelMode === 'LOCAL_ENDPOINT'` 的放进发起表单下拉。删去 `'md-demo-standard'` 兜底；没可用模型时下拉显示空态提示「暂无启用的本机端点模型，请先登记模型部署」。
- **发布版本下拉用真实 `agentReleaseId`**：`agents` 继续从 `GET /paper-agent-platform/agents` 获取（不再用 `INITIAL_AGENTS` 演示列表），选定 Agent 后调已有的 `GET /paper-agent-platform/agents/{agentKey}/releases` 拿到 `releaseId`、`version`、`bundleDigest`，下拉 `value` 用 `releaseId`，显示文案用 `${version}（${releaseId}）`。提交给后端的请求体传 `{ agentReleaseId, modelDeploymentId, benchmarkSuiteId, idempotencyKey }`，不传浏览器编造的 `agentKey` 让后端去反推（后端自己从 `agentReleaseId` 查出 `agent_key`）。
- **`runs` 改为服务端同步缓存**：保留 `usePersistedState(store, 'runs', ...)` 这个键，但生产默认初始为 `[]`，挂载、切到 `runs` 页签、以及任何提交/取消/复跑/复核成功后，都通过 `loadRuns()` 请求 `GET /paper-agent-platform/benchmark-runs?limit=50` 覆盖本地状态。当前打开的详情弹窗只存 `selectedRunId`（或复用 `modal` 对象里的 `runId`），详情数据从最新拉取结果或单独 `GET /benchmark-runs/{selectedRunId}` 读取。
- **轮询只在有活跃运行时开**：加一个 `useEffect`，依赖当前 `runs` 和 `activeTab`/`selectedRunId`。当存在 `status` 为 `QUEUED`、`RUNNING` 或 `CANCELLING` 的运行时，每 3 秒拉一次运行列表（`GET /benchmark-runs?limit=50`）和当前打开详情的 `GET /benchmark-runs/{id}`；没有活跃运行就不发请求。effect 的清理函数里 `clearInterval(timer)`，切走页签、关闭详情或组件卸载都会立刻停止轮询，不会出现多个定时器叠加。
- **复核输入框不被轮询冲掉**：详情弹窗里每行的复核理由用弹窗子组件内部的 `useState` 保存，key 用 `resultId`。轮询只更新父组件传进来的 `run` 数据 props，不改变弹窗的 React `key`（像 01 给编辑弹窗加固定业务 key 一样，这里 `key={selectedRunId}` 保持不变），否则用户正在打字理由时，3 秒一次轮询会把输入框清空。
- **幂等键防连点**：`NewRunModal` 每次打开生成一个 `idempotencyKey`（用 `crypto.randomUUID()`，测试环境无此 API 时回退随机字符串）。点「提交运行」后立即禁用提交按钮并显示「提交中…」；网络失败时恢复按钮，重试仍用同一个 key；成功后关闭弹窗。后端同 key 同内容返回 `200` 原运行，前端也能正确处理。
- **指标口径在前端对齐后端**：在 `benchmark-data.js` 里加 `adaptPlatformRun(apiRun)` 和 `adaptPlatformResult(apiItem)`。`adaptPlatformResult` 把后端 5 态映射到现有前端展示词汇：`PASSED → PASS`、`FAILED → FAIL`、`PENDING_REVIEW → NEEDS_REVIEW`、`NOT_RUN → PENDING`、`INFRA_ERROR → INFRA_ERROR`，同时保留原始 `verdict`（或另存 `rawVerdict`）、`resultId`、`benchmarkCaseId`、`reason`、`reviewNote` 和 `evidence` 数组。`adaptPlatformRun` 映射结果后设 `basePassed = 0`、`baseFailed = 0`、`totalCases = apiRun.totalCount`。这样现有的 `computeRunMetrics(run)` 数 `caseResults` 里的 `PASS`/`FAIL`/`NEEDS_REVIEW` 正好得到 `passed = PASSED`、`failed = FAILED`、`decidable = PASSED + FAILED`（`INFRA_ERROR` 和 `PENDING` 自动不进分母），`passRateText` 在分母为 0 时正好是 `'—'`。
  这里有一个单位陷阱要记下来：**后端 API JSON 里的 `passRate` 和 `coverageRate` 是 `0`–`1` 的小数（例如 `0.75`），而前端 `computeRunMetrics` 返回的 `passRate` 是百分数数值（例如 `75`，配 `passRateText: '75.0%'`）。** 前端详情页和列表统一走 `computeRunMetrics(run).passRateText` 渲染，不要直接把 API 的 `0.75` 当 `0.75%` 显示，也不要再混用 `basePassed` 非零值造成重复计数。如果直接展示后端字段（比如导出 JSON），用 `metrics` 原对象并注明比例是 `0`–`1`。
- **状态与标签函数**：`formatRunStatus(status)` 已覆盖 7 种运行状态（排队中、执行中、待复核、已完成、取消中、已取消、失败），直接复用。新增 `formatResultVerdict(verdict)` 负责把前端 `PASS`/`FAIL`/`NEEDS_REVIEW`/`INFRA_ERROR`/`PENDING` 显示成 `通过`/`未通过`/`待复核`/`运行异常`/`未执行`（带 tone 颜色），跟用例审核状态用的 `formatCaseStatus` 分开，不混在一个映射表里。
- **按钮与测试钩子**：保留现有 `data-action="confirm-new-run"`，新增 `data-run-id`、`data-result-id` 以及 `data-action="cancel-run"`、`"rerun-run"`、`"open-run-detail"`、`"review-run-pass"`、`"review-run-fail"`、`"open-evidence"`。插件 `node --test` 继续用 01 已有的 `createMockReact` + `vm.runInNewContext` 方式跑打包后的 `dist/client.js`，mock 掉 `fetch`（或注入 `fetchImpl`）来断言调用了正确的 `/paper-agent-platform/benchmark-runs...` 路径和请求体，并断言非终态按钮、复核按钮的显隐和禁用状态。
- **代理白名单**：`packages/dsh-benchmark/index.js` 的 `PLATFORM_PROXY_PATHS` 从四项改成五项，追加 `'/benchmark-runs'`。`index.js` 里的代理路径校验仍然先匹配前缀列表再拼 `${baseUrl}/api/v1/admin${suffix}`；本批同时给路径检查补一道防线：拒绝 suffix 中出现 `..`、反斜杠或百分号编码的路径分隔符（如 `%2e%2e`、`%2f`、`%5c`），防止有人写 `/paper-agent-platform/benchmark-runs/%2e%2e/...` 绕去别的后端路径。测试里加一条编码穿越请求返回 `404` 的断言。

## 5. 流程图

部署和请求的全貌如下。左边是浏览器和 DSH 宿主，右边全部在 WSL `Ubuntu-24.04` 的 Linux Docker 里。

```mermaid
flowchart TB
  subgraph Device["管理员浏览器（Windows 或 Linux 桌面）"]
    Browser["浏览器\nDSH Web 维护台"]
  end

  subgraph WSL["WSL Ubuntu-24.04（原生 Linux Docker，Compose 项目 paper-agent-bench）"]
    DSH["DSH Web 0.2.2-rc.5 Host\n127.0.0.1:18081\n/paper-agent-platform 同源代理"]

    subgraph PNet["platform-net（内部业务网络）"]
      Platform["platform-app\nSpring Boot 单体平台\n0.0.0.0:8080（宿主 127.0.0.1:18080）"]
      MySQL[("MySQL 8.4\n12 张业务表 + V003 协调列")]
      Redis[("Redis 7\n唤醒通知 / 缓存")]
      S3[("S3 对象存储（MinIO）\n内部端口 8333")]
      Worker["benchmark-worker\n租约 / 沙箱调度 / 规则判分\n挂载 /var/run/docker.sock"]
      ModelStub["model-stub（测试桩）\nOpenAI 兼容 /v1/chat/completions"]
      Platform --> MySQL
      Platform -. "通知可降级" .-> Redis
      Platform --> S3
      Worker -->|"HTTP /internal/v1/executor/**"| Platform
      Worker -->|"PutObject 证据大件"| S3
    end

    subgraph SNet["sandbox-net（internal: true，无外网出口）"]
      Relay["model-relay 受控模型通道\n校验 channelToken\n强制锁定模型与生成参数"]
      SB1["沙箱容器 A\nDSH + Agent Bundle\n只读 /workspace/wiki/read"]
      SB2["沙箱容器 B\n独立命名卷与 DSH_HOME"]
    end

    Worker -->|"Docker API 创建/停止/清理"| SB1
    Worker -->|"Docker API 创建/停止/清理"| SB2
    SB1 -->|"只带一次性 channelToken"| Relay
    SB2 -->|"只带一次性 channelToken"| Relay
    Relay -->|"按冻结快照 model_id 与 parameters"| ModelStub
  end

  Browser -->|"同源 fetch"| DSH
  DSH -->|"HTTP 注入身份头（仅白名单路径）"| Platform
```

`platform-net` 和 `sandbox-net` 是两个独立的 Docker 网络，`sandbox-net` 创建时带 `internal: true`，没有外网网关路由。relay 一个容器接两块网卡（同时在 `platform-net` 和 `sandbox-net` 里），所以它能连到 `platform-net` 里的 `model-stub`（或者通过配置好的宿主网关连本机模型端点），而沙箱在 `sandbox-net` 里看不到 `platform-net` 的任何容器。Worker 本身在 `platform-net`，靠宿主机的 `/var/run/docker.sock` 让 dockerd 把沙箱容器放进 `sandbox-net`——dockerd 是在 WSL 宿主网络命名空间上创建容器的，所以沙箱不需要加入 `platform-net` 就能被 Worker 通过 Docker API 管理。

### 从点击「开始评测」到逐题回写

```mermaid
sequenceDiagram
  actor A as 管理员
  participant B as 浏览器维护台
  participant H as DSH Host 同源代理
  participant P as 平台 BenchmarkRunService
  participant D as MySQL 8.4
  participant W as benchmark-worker
  participant X as Docker 沙箱
  participant R as model-relay
  participant M as 模型测试桩或端点
  participant S as S3 对象存储

  A->>B: 选择发布/评测集/模型，点「提交运行」
  B->>H: POST /paper-agent-platform/benchmark-runs
  H->>P: POST /api/v1/admin/benchmark-runs（注入身份头）
  P->>D: 事务：准入校验 + 写 benchmark_runs + 预插 N 行 NOT_RUN
  P-->>B: 202 { id, runId, status: QUEUED, comparisonScopeKey }
  B->>B: 关闭弹窗，切到评测运行页签，启动 3 秒轮询

  W->>P: POST /internal/v1/executor/runs/claim（Bearer Worker Token）
  P->>D: 条件更新领取：置 RUNNING、epoch=1、attempt=1、写租约
  P-->>W: 200 返回 runId、epoch、leaseExpiresAt、frozenManifest

  loop 租约有效期内（默认每 15 秒）
    W->>P: POST .../heartbeat { workerId, epoch }
    P->>D: 校验当前 epoch 并续期 lease_expires_at
    P-->>W: 200 { status: RUNNING 或 CANCELLING, leaseExpiresAt }
  end

  loop 按 pendingCaseIds 顺序执行（受并发槽限制）
    W->>R: 登记 executionId 的 channelToken 与冻结模型快照
    W->>X: 启动受限沙箱（只读语料、命名卷、限额、sandbox-net）
    X->>R: POST /chat/completions（messages + channelToken）
    R->>R: 校验令牌，强制用冻结 model 与 temperature 覆盖
    R->>M: 转发上游 /v1/chat/completions
    M-->>R: 补全结果与 usage
    R-->>X: 返回补全 + X-Paper-Agent-* 归因响应头
    X-->>W: 退出码、回答/产物文件、日志、耗时
    W->>W: 按 rules-v1 确定性规则判分（不调 LLM）
    W->>S: 上传回答全文/产物/日志到 evidence/runs/{runId}/...
    S-->>W: 200（Worker 核对 SHA-256）
    W->>P: POST .../results { workerId, epoch, results }
    P->>D: 校验当前 epoch 与租约，UPDATE benchmark_results
  end

  W->>P: POST .../complete { workerId, epoch, outcome: FINISHED }
  P->>D: 统计剩余 PENDING_REVIEW：置 REVIEW_REQUIRED 或 COMPLETED
  B->>P: GET /benchmark-runs/{id}（轮询）
  P-->>B: 最新状态、outcomeCounts 与 caseResults
```

### 运行状态流转

```mermaid
stateDiagram-v2
    [*] --> QUEUED: POST /benchmark-runs 成功
    QUEUED --> RUNNING: Worker claim 领取（epoch=1）
    RUNNING --> RUNNING: 租约过期被重领（epoch+1，attempt+1，最多 maxAttempts）
    QUEUED --> CANCELLED: POST /cancel（保留全部 NOT_RUN）
    RUNNING --> CANCELLING: POST /cancel
    CANCELLING --> CANCELLED: Worker 确认收尾或 30 秒兜底超时（未跑保持 NOT_RUN）
    RUNNING --> REVIEW_REQUIRED: complete FINISHED 且剩余 PENDING_REVIEW > 0
    RUNNING --> COMPLETED: complete FINISHED 且剩余 PENDING_REVIEW = 0
    REVIEW_REQUIRED --> COMPLETED: 最后一条 PENDING_REVIEW 复核为 PASSED/FAILED
    RUNNING --> FAILED: 冻结清单损坏等控制面致命错误
    COMPLETED --> COMPLETED: 重复 cancel 幂等返回当前状态（不改）
    CANCELLED --> CANCELLED: 重复 cancel 幂等返回当前状态（不改）
```

注意 `REVIEW_REQUIRED` 和 `CANCELLED` 不会互相转化，取消后已提交的部分结果仍然可以查，但**已取消的运行不能复核改状态**（如果复核接口收到 `CANCELLED` 运行下某条恰好曾是 `PENDING_REVIEW` 的行怎么办？本批规则定死：**只有运行处于 `REVIEW_REQUIRED` 或 `RUNNING` 时才接受复核**，`CANCELLED`、`COMPLETED`（因无可复核项而进入）或其他终态下提交复核返回 `409 INVALID_REVIEW_STATE`。这比只看单条 `verdict` 更严格，避免取消后的结果分母又发生变化）。同理，设基线要 `COMPLETED` 且属于后续 R17 的范围。

### 单题判分五态分流

```mermaid
flowchart TD
  A["沙箱执行结束，Worker 收集退出码/日志/产物/回答"] --> B{"属于基础设施异常？<br/>启动失败、超时、OOM、退出码异常（非业务完成）<br/>模型通道 5xx/超时/不可达、判分器内部 ERROR"}
  B -->|"是"| IE["verdict = INFRA_ERROR<br/>不进通过率分母"]
  B -->|"否（拿到了正常作答或正常产出的文件）"| C{"用例类型"}

  C -->|"QA / CITATION_CHECK"| Q1{"引用定位真实存在？<br/>模型/表格定位非伪造？"}
  Q1 -->|"明确违背"| F1["verdict = FAILED"]
  Q1 -->|"通过或缺失"| Q2{"必备事实点/数值断言、<br/>弃权声明、格式规则是否满足？"}
  Q2 -->|"明确违背"| F1
  Q2 -->|"存在语义多解或用例标了 requiresHumanReview"| PR["verdict = PENDING_REVIEW"]
  Q2 -->|"全部硬规则满足且无歧义"| P1["verdict = PASSED"]

  C -->|"TASK"| T1{"任务终态与产物硬规则：<br/>产物存在、非空、格式/大小合规、必填章节/引用标记命中？"}
  T1 -->|"任一不满足"| F2["verdict = FAILED"]
  T1 -->|"满足但声明需内容抽检复核"| PR
  T1 -->|"满足且无需抽检"| P2["verdict = PASSED"]

  IE --> Z["写入 benchmark_results：<br/>verdict 与 auto_verdict 同写本值"]
  F1 --> Z
  PR --> Z
  P1 --> Z
  F2 --> Z
  P2 --> Z
```

跟 `docs/bench` 的术语对一下口径，后面接题库 Gate 脚本的人不会搞混：`docs/bench` 里的 `GATE_FAILED` 对应上图左边的 `FAILED`（产物本身的硬规则没过）；`docs/bench` 里的 `ERROR`（判分器脚本自身异常、语料读取异常）对应 `INFRA_ERROR`（系统的问题，不能怪模型）。`docs/bench` 的 Stage 2 LLM Judge 不进入这个流程图。

### 失联重领与旧代次迟到结果

```mermaid
sequenceDiagram
  participant WA as Worker-A（先领到的实例）
  participant P as 平台 RunLeaseService
  participant D as MySQL 8.4
  participant WB as Worker-B（接手的实例）

  WA->>P: claim → 拿到 runId=R1, epoch=1, leaseExpiresAt=T+60s
  P->>D: epoch=1, lease_owner=WA, attempt=1, status=RUNNING
  WA->>P: results { epoch: 1, caseId: C1, verdict: PASSED }
  P->>D: 校验通过，写入 C1 结果
  Note over WA: WA 进程卡死 / 被 kill -9，停止心跳
  Note over D: 时间超过 T+60s，租约到期

  WB->>P: claim → 发现 R1 租约已过期且 attempt 未超上限
  P->>D: epoch 改为 2，attempt=2，lease_owner=WB，lease_expires_at 更新
  P-->>WB: 返回 epoch=2 与 pendingCaseIds（不含已完成的 C1，只含剩余 NOT_RUN）

  Note over WA: WA 此刻恢复或旧请求才送达
  WA->>P: results { epoch: 1, caseId: C2, verdict: FAILED }（迟到旧代次）
  P->>D: 检查当前 epoch=2 ≠ 1，整批拒绝
  P-->>WA: 409 STALE_EXECUTION_EPOCH（C2 未被写入）
  WA->>P: complete { epoch: 1, outcome: FINISHED }（迟到收尾）
  P-->>WA: 409 STALE_EXECUTION_EPOCH（运行仍由 epoch=2 持有）

  WB->>P: results { epoch: 2, caseId: C2, ... } 正常回写并 complete
  P->>D: C2 正常落库，运行按规则收尾
```

### 表与对象存储的关系

```mermaid
erDiagram
  users ||--o{ benchmark_runs : "created_by 逻辑引用"
  agents ||--o{ benchmark_runs : "agent_key 逻辑引用"
  agent_releases ||--o{ benchmark_runs : "agent_release_id 逻辑引用"
  model_deployments ||--o{ benchmark_runs : "model_deployment_id 逻辑引用"
  benchmark_suites ||--o{ benchmark_runs : "suite_id 逻辑引用"
  benchmark_cases ||--o{ benchmark_results : "case_id 逻辑引用"
  benchmark_runs ||--o{ benchmark_results : "run_id 逻辑引用"
  benchmark_runs ||--o| benchmark_baselines : "run_id（R17 接管）"
```

所有连线仍然只是应用层逻辑外键，MySQL 里没有 `FOREIGN KEY` 约束。证据大文件不进任何一张表的 BLOB，存在 S3 桶 `paper-agent-evidence` 里；`benchmark_results.evidence_json` 通过 `objectKey` 字符串引用它们，`sha256` 用来核对对象有没有坏。

## 6. 接口设计

这一批有三组 HTTP 接口，鉴权方式完全不同，别混着调：

- **管理台接口**：前缀 `/api/v1/admin`，由现有 `AdminAuthorizationInterceptor` 校验（开发身份头显式开启时要求 `X-Paper-Agent-User` 非空、`X-Paper-Agent-Role: ADMIN`）。浏览器通过 DSH Host 的 `/paper-agent-platform/*` 同源代理访问。
- **Worker 内部接口**：前缀 `/internal/v1/executor`，只认 `Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`，不挂 `/api/v1/admin` 前缀，同源代理也代理不到这里。
- **沙箱模型通道接口**：`model-relay` 上的 `/v1/chat/completions`（以及可选的 `/v1/models`），只在 `sandbox-net` 内网地址上监听，只认单次执行发放的 `channelToken`。

分页规则沿用 01：`limit` 默认 `50`、范围 `1`–`200`，返回 `{ items, nextCursor }`。不过运行列表和结果时间顺序比 ID 字典序重要，所以 `benchmark-runs` 列表按 `created_at DESC, id DESC` 排序，`cursor` 用服务端编码的不透明游标（例如 Base64url 编码的 `<createdAtEpochMicros>_<id>`），前端只负责原样传回 `nextCursor`，不自己拼游标。

出错时统一 `application/problem+json`，字段与 01 一致。下面是一个过期代次回写的真实形状示例：

```json
{
  "status": 409,
  "code": "STALE_EXECUTION_EPOCH",
  "title": "执行代次已过期或运行已结束，结果未写入",
  "detail": "运行 RUN-9f2c1d 当前执行代次为 2，收到旧代次 1 的回写，本次 1 条结果均未落库",
  "requestId": "7c0d1f2a-8b9e-4c31-a5d6-3e4f5a6b7c8d"
}
```

下面按资源给目标请求和响应示例。示例值是为了看清结构编的，字段名和状态码是实施契约。

### 评测运行（管理员接口）

| 方法 | 路径 | 请求体 / 参数 | 成功状态与返回 |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/benchmark-runs` | 查询参数 `agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`status`、`limit`、`cursor` | `200` `{ items: RunSummary[], nextCursor }` |
| POST | `/api/v1/admin/benchmark-runs` | `CreateRunRequest`（或带 `Idempotency-Key` 头） | 新建 `202` `RunView`；幂等命中 `200` `RunView` |
| GET | `/api/v1/admin/benchmark-runs/{id}` | 查询参数 `includeResults`（默认 `true`，可传 `false`） | `200` `RunView`（含 `caseResults`）或摘要 |
| POST | `/api/v1/admin/benchmark-runs/{id}/cancel` | 可选 `{ reason }` | `200` `RunView`（当前状态） |
| POST | `/api/v1/admin/benchmark-runs/{id}/rerun` | 可选 `{ idempotencyKey }` | `202` `RunView`（新 `runId`，`rerunOfRunId` 指向原运行） |

**1. 提交运行 `POST /api/v1/admin/benchmark-runs`**

请求体：

```json
{
  "agentReleaseId": "paper-agent-0.4.2",
  "modelDeploymentId": "md-local-stub-std",
  "benchmarkSuiteId": "SV-2026-12-24-v1",
  "corpusRevisionId": "706a2d470bbd97b020012b603d1b82994de0d2ca",
  "runtimeProfile": {
    "dshVersion": "0.2.2-rc.5",
    "cpus": 4.0,
    "memoryMb": 4096,
    "wallTimeoutSeconds": { "default": 600, "byCaseType": { "QA": 600, "TASK": 900 } },
    "toolPolicyVersion": "restricted-tools-v1",
    "networkPolicy": "ISOLATED",
    "sandboxMaxConcurrent": 2
  },
  "evaluatorVersionId": "rules-v1",
  "changeDimension": "NONE",
  "idempotencyKey": "ui-2f3a8c10-6b41-4d9a-8e12-7a4b9c0d1e2f"
}
```

字段处理规则：

- `agentReleaseId`：必填，对应 `agent_releases.id`（`AgentRelease.releaseId`）。服务端查 `agent_releases` 拿到 `agent_key` 和 `version`，不信任前端另外传的 `agentKey`。
- `modelDeploymentId`：必填，对应 `model_deployments.id`。必须 `enabled = 1` 且 `model_mode = 'LOCAL_ENDPOINT'`（本批云端评测暂不支持 `PLATFORM_GATEWAY`/`BYOK` 快照）。
- `benchmarkSuiteId`：必填，指向 `benchmark_suites.id` 中已发布的版本（`version_no > 0`、`purpose = 'REGRESSION'`）。草稿 `-v0` 或 `TRAIN`/`VAL`/`TEST`/`RSI_*` 用途直接拒绝。
- `corpusRevisionId`：可选。不传时取评测集的 `corpus_rev`；传了就必须和评测集的 `corpus_rev` 完全相等，否则 `422 CORPUS_SOURCE_MISMATCH`。
- `runtimeProfile`：可选，省略时用服务端默认运行 profile。先补齐默认值，再校验上限（`cpus` ≤ 部署上限默认 `4.0`，`memoryMb` ≤ 默认 `8192`，墙钟在 `30`–`1800` 秒范围内），规范化后算 SHA-256 得 `runtimeProfileDigest`。
- `evaluatorVersionId`：可选，默认 `rules-v1`。传了平台不支持的版本名返回 `422`。
- `idempotencyKey`：可选，长度 `1`–`128`。请求体里的值和 `Idempotency-Key` 请求头同时存在时必须相等，否则 `422`。`request_digest` 是对去掉 `idempotencyKey` 后的规范化请求体算的 SHA-256。

服务端的校验顺序固定（任一不过立即返回对应 `4xx`，一个运行行都不插）：

1. 请求体基本形状与 `idempotencyKey` 格式；先查 `(created_by, idempotencyKey)`：已存在且 `request_digest` 相同 → 直接返回原运行（`200`）；已存在但 `request_digest` 不同 → `409 IDEMPOTENCY_CONFLICT`。
2. `agentReleaseId` 存在、对应 Agent 未软删除且 `enabled = 1`（停用返回 `422 AGENT_SUITE_INCOMPATIBLE`）。
3. `benchmarkSuiteId` 已发布且 `purpose = 'REGRESSION'`，`compatibleAgents` 包含该 `agent_key`（若列表非空），请求没有夹带 `candidateVersion`/`rsiExperimentId` → 否则 `422 AGENT_SUITE_INCOMPATIBLE`。
4. 语料修订一致（`422 CORPUS_SOURCE_MISMATCH`），且在语料快照根目录下找到 `corpusRev` 对应的只读快照目录（找不到返回 `422 AGENT_SUITE_INCOMPATIBLE`，`detail` 写明语料快照未准备）。
5. `modelDeploymentId` 存在、`enabled = 1`、`modelMode = 'LOCAL_ENDPOINT'` → 否则 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。
6. `runtimeProfile` 合法（`422 INVALID_RUNTIME_PROFILE`）与 `evaluatorVersionId` 受支持。

校验全部通过后，在**同一个事务**里插入 `benchmark_runs`（状态 `QUEUED`，`epoch` 默认 `1`，`attempt` 默认 `0`，`lease_expires_at` 为 `NULL`）并批量插入 `benchmark_results`（每条用例一行，`verdict = 'NOT_RUN'`，`auto_verdict = 'NOT_RUN'`）。

`frozen_manifest_json` 里的内容示例（存进数据库 JSON 列的完整结构）：

```json
{
  "schemaVersion": 1,
  "runPurpose": "REGRESSION",
  "agent": {
    "agentKey": "paper-agent",
    "agentReleaseId": "paper-agent-0.4.2",
    "version": "0.4.2",
    "bundleDigest": "b9c3...64hex...",
    "evalImageDigest": "sha256:5d8e...64hex...",
    "contractVersion": "1.0",
    "manifestSha256": "2a71...64hex..."
  },
  "model": {
    "modelDeploymentId": "md-local-stub-std",
    "displayName": "本地测试桩 Standard",
    "provider": "stub",
    "modelId": "paper-stub-standard-v1",
    "modelMode": "LOCAL_ENDPOINT",
    "revisionLabel": "stub-v1",
    "revisionStatus": "PINNED",
    "modelFingerprint": "9d41...64hex...",
    "parameters": { "temperature": 0, "top_p": 1 },
    "endpointPolicy": { "baseUrl": "http://model-stub:18099/v1" }
  },
  "suite": {
    "benchmarkSuiteId": "SV-2026-12-24-v1",
    "suiteKey": "SV-2026-12-24",
    "versionNo": 1,
    "purpose": "REGRESSION",
    "corpusRev": "706a2d470bbd97b020012b603d1b82994de0d2ca",
    "caseIds": ["C-1001@v1", "C-1002@v2"],
    "cases": [
      {
        "benchmarkCaseId": "C-1001@v1",
        "caseKey": "C-1001",
        "version": "v1",
        "title": "表 2 实验条件核对",
        "caseType": "CITATION_CHECK",
        "corpusRev": "706a2d470bbd97b020012b603d1b82994de0d2ca",
        "prompt": "论文表 2 的两组结果能直接比较吗？请给出实验条件和出处。",
        "expectation": { "requiredPoints": ["扰动预算", "查询步数"], "citations": [{ "paperSlug": "...", "locator": "表2" }] },
        "rubric": "引用必须指向指定表格，实验条件不可张冠李戴",
        "sourceRefs": []
      }
    ]
  },
  "runtimeProfile": {
    "dshVersion": "0.2.2-rc.5",
    "cpus": 4.0,
    "memoryMb": 4096,
    "wallTimeoutSeconds": { "default": 600, "byCaseType": { "QA": 600, "TASK": 900 } },
    "toolPolicyVersion": "restricted-tools-v1",
    "networkPolicy": "ISOLATED",
    "sandboxMaxConcurrent": 2
  },
  "runtimeProfileDigest": "6e28...64hex...",
  "evaluatorVersion": "rules-v1",
  "comparisonScope": {
    "agentKey": "paper-agent",
    "benchmarkSuiteId": "SV-2026-12-24-v1",
    "modelDeploymentId": "md-local-stub-std",
    "runtimeProfileDigest": "6e28...64hex...",
    "evaluatorVersion": "rules-v1"
  },
  "comparisonScopeKey": "c5a0...64hex...",
  "variedDimension": "NONE",
  "scoringPolicy": { "engine": "rules", "version": "rules-v1", "llmJudgeEnabled": false },
  "authorizationScope": { "corpusRevs": ["706a2d470bbd97b020012b603d1b82994de0d2ca"], "bundleDigests": ["b9c3...64hex..."] },
  "createdBy": "admin",
  "createdAt": "2026-12-24T02:10:00.123456Z"
}
```

注意 `endpointPolicy` 里只保存非敏感的端点策略（`baseUrl` 等）；如果登记模型时传过 `apiKey` 之类的密钥字段，写清单前要剔除，运行期调用由服务端配置注入，密钥不随 `frozen_manifest_json` 落库或返回给前端。

响应 `202`（新建）或 `200`（幂等命中）的 `RunView`（运行视图）：

```json
{
  "id": "RUN-8f3c2a91d4e5",
  "runId": "RUN-8f3c2a91d4e5",
  "agentKey": "paper-agent",
  "agentReleaseId": "paper-agent-0.4.2",
  "agentVersion": "0.4.2",
  "candidateVersion": null,
  "rsiExperimentId": null,
  "runPurpose": "REGRESSION",
  "benchmarkSuiteId": "SV-2026-12-24-v1",
  "suiteVersionId": "SV-2026-12-24-v1",
  "suiteName": "引用核对回归集",
  "modelDeploymentId": "md-local-stub-std",
  "modelLabel": "本地测试桩 Standard",
  "modelName": "本地测试桩 Standard",
  "modelId": "paper-stub-standard-v1",
  "modelProvider": "stub",
  "modelMode": "LOCAL_ENDPOINT",
  "revisionLabel": "stub-v1",
  "revisionStatus": "PINNED",
  "modelFingerprint": "9d41...64hex...",
  "corpusRev": "706a2d470bbd97b020012b603d1b82994de0d2ca",
  "runtimeProfileDigest": "6e28...64hex...",
  "evaluatorVersionId": "rules-v1",
  "evaluatorVersion": "rules-v1",
  "comparisonScopeKey": "c5a0...64hex...",
  "status": "QUEUED",
  "rerunOfRunId": null,
  "createdBy": "admin",
  "createdAt": "2026-12-24T02:10:00.123456Z",
  "startedAt": null,
  "finishedAt": null,
  "totalCount": 2,
  "executedCount": 0,
  "decidableCount": 0,
  "passRate": null,
  "coverageRate": 0.0,
  "outcomeCounts": {
    "PASSED": 0,
    "FAILED": 0,
    "PENDING_REVIEW": 0,
    "INFRA_ERROR": 0,
    "NOT_RUN": 2
  },
  "caseResults": []
}
```

`GET /api/v1/admin/benchmark-runs` 返回的列表项就是 `RunSummary`——上面 `RunView` 去掉 `caseResults`（列表接口本来就不返回 `caseResults`），也不返回整个 `frozenManifest` 大 JSON。`GET /api/v1/admin/benchmark-runs/{id}` 默认多返回 `runtimeProfile` 对象、`frozenManifest`（只读清单对象）和完整 `caseResults` 数组；传 `?includeResults=false` 时不带 `caseResults`（字段省略或空数组均可，响应里统一带 `"resultsIncluded": false` 让前端好判断，前端轮询汇总时用）。

运行中状态下的完整详情（截取了 `caseResults` 展示两种状态，`runtimeProfile` 省略）：

```json
{
  "id": "RUN-8f3c2a91d4e5",
  "runId": "RUN-8f3c2a91d4e5",
  "agentKey": "paper-agent",
  "agentReleaseId": "paper-agent-0.4.2",
  "agentVersion": "0.4.2",
  "benchmarkSuiteId": "SV-2026-12-24-v1",
  "modelDeploymentId": "md-local-stub-std",
  "modelLabel": "本地测试桩 Standard",
  "modelName": "本地测试桩 Standard",
  "modelId": "paper-stub-standard-v1",
  "revisionLabel": "stub-v1",
  "revisionStatus": "PINNED",
  "modelFingerprint": "9d41...64hex...",
  "status": "RUNNING",
  "epoch": 1,
  "attempt": 1,
  "totalCount": 2,
  "executedCount": 1,
  "decidableCount": 1,
  "passRate": 1.0,
  "coverageRate": 0.5,
  "outcomeCounts": {
    "PASSED": 1,
    "FAILED": 0,
    "PENDING_REVIEW": 0,
    "INFRA_ERROR": 0,
    "NOT_RUN": 1
  },
  "caseResults": [
    {
      "resultId": "res-4b21c8a9",
      "benchmarkCaseId": "C-1001@v1",
      "caseKey": "C-1001",
      "title": "表 2 实验条件核对",
      "caseType": "CITATION_CHECK",
      "verdict": "PASSED",
      "autoVerdict": "PASSED",
      "score": 1.0,
      "durationMs": 18340,
      "reason": "引用定位匹配 1/1；必含要点（扰动预算、查询步数）均覆盖；实验条件一致。",
      "evidence": [
        {
          "evidenceId": "ev-01",
          "type": "ANSWER",
          "summary": "两组结果不能直接比较：表 2 上行为扰动预算 ε=8/255、步数 10，下行为 ε=4/255、步数 20……",
          "locator": "wiki/digest/... 表2",
          "objectKey": "evidence/runs/RUN-8f3c2a91d4e5/C-1001@v1/ev-01-answer.txt",
          "sha256": "3f09...64hex...",
          "sizeBytes": 1420,
          "contentType": "text/plain; charset=utf-8"
        }
      ],
      "reviewNote": null,
      "reviewedBy": null,
      "reviewedAt": null
    },
    {
      "resultId": "res-91d0e2b7",
      "benchmarkCaseId": "C-1002@v2",
      "caseKey": "C-1002",
      "title": "章节草稿交付与引用标记",
      "caseType": "TASK",
      "verdict": "NOT_RUN",
      "autoVerdict": "NOT_RUN",
      "score": null,
      "durationMs": null,
      "reason": null,
      "evidence": [],
      "reviewNote": null,
      "reviewedBy": null,
      "reviewedAt": null
    }
  ]
}
```

**2. 取消与复跑**

`POST /api/v1/admin/benchmark-runs/{id}/cancel`：返回 `200` 运行摘要（此时 `status` 为 `CANCELLED` 或 `CANCELLING`，或原终态）。`QUEUED` 立即变 `CANCELLED`；`RUNNING` 变 `CANCELLING`；已经是 `COMPLETED`、`FAILED`、`CANCELLED` 或 `CANCELLING` 的调用一律幂等返回当前状态 `200`，不修改任何结果行。

`POST /api/v1/admin/benchmark-runs/{id}/rerun`：返回 `202` 新运行的 `RunView`，新运行 `rerunOfRunId` 为原 `id`，`frozenManifest` 与原运行一模一样（会重新设置新运行的 `runId`/`createdAt`/`createdBy` 顶层字段，但配置快照完全一致）。复跑前检查：原发布记录、模型快照记录、语料快照目录、评测镜像在本机/仓库是否还能找到。缺了返回：

```json
{
  "status": 409,
  "code": "REPLAY_DEPENDENCY_UNAVAILABLE",
  "title": "复跑所需的冻结依赖不可用",
  "detail": "复跑失败：以下冻结依赖已缺失或不可用，请恢复依赖后重试",
  "missingDependencies": [
    { "type": "CORPUS_SNAPSHOT", "id": "706a2d470bbd97b020012b603d1b82994de0d2ca", "reason": "语料快照目录不存在" }
  ],
  "requestId": "3a9d5e10-7c24-4f68-9b01-8c2d3e4f5a6b"
}
```

**3. 与模型/评测集不兼容时的 `422` 示例**

拿草稿评测集（`versionNo=0`）或 `TRAIN` 用途评测集提交：

```json
{
  "status": 422,
  "code": "AGENT_SUITE_INCOMPATIBLE",
  "title": "Agent、评测集与运行用途不兼容",
  "detail": "仅允许使用已发布且用途为 REGRESSION 的评测集（当前 purpose=TRAIN, versionNo=2）",
  "requestId": "9b18c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
}
```

### 人工复核与证据读取

这两个接口挂在 `/api/v1/admin/benchmark-runs` 下，跟运行详情同属一个 Controller，为了让本批运行详情弹窗能把 `REVIEW_REQUIRED` 复核到 `COMPLETED` 并查看证据原文。

| 方法 | 路径 | 请求体 | 成功状态 |
| --- | --- | --- | --- |
| PUT | `/api/v1/admin/benchmark-runs/{id}/results/{resultId}/review` | `{ verdict: "PASSED"\|"FAILED", reason: string }` | `200` 复核结果与运行最新状态 |
| GET | `/api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` | 无（路径参数三个 ID） | `200` JSON 摘要或文件流 |

复核请求示例：

```json
{
  "verdict": "PASSED",
  "reason": "核对了 wiki 原文表 2 脚注，两组扰动预算一致，模型指出的步数差异不影响本题结论。"
}
```

复核响应 `200`（同时返回运行汇总，前端不用再发一次详情请求也能立刻刷新卡片数字）：

```json
{
  "result": {
    "resultId": "res-77a01c",
    "benchmarkCaseId": "C-1003@v1",
    "verdict": "PASSED",
    "autoVerdict": "PENDING_REVIEW",
    "score": 1.0,
    "reason": "引用定位匹配；硬规则通过但要点表述存在歧义，转人工复核",
    "reviewedBy": "admin",
    "reviewedAt": "2026-12-24T02:18:44.100000Z",
    "reviewNote": "核对了 wiki 原文表 2 脚注，两组扰动预算一致……"
  },
  "runStatus": "COMPLETED",
  "outcomeCounts": { "PASSED": 4, "FAILED": 0, "PENDING_REVIEW": 0, "INFRA_ERROR": 0, "NOT_RUN": 0 },
  "passRate": 1.0,
  "coverageRate": 1.0
}
```

复核守卫条件（不满足一律拒绝）：

- `resultId` 必须属于路径 `id` 对应的运行，否则 `404`（不泄露其他运行的结果 ID 是否存在）。
- `reason` 去空白后非空且长度 ≤ `1000`，否则 `422`；`verdict` 只能是 `PASSED` 或 `FAILED`，否则 `422`。
- 该运行的状态必须是 `RUNNING` 或 `REVIEW_REQUIRED`，且该行当前 `verdict = 'PENDING_REVIEW'`（且 `reviewed_at IS NULL`），否则 `409 INVALID_REVIEW_STATE`。
- SQL 更新带条件 `WHERE id = ? AND verdict = 'PENDING_REVIEW' AND reviewed_at IS NULL`，影响行数为 `0` 说明并发被别的请求抢先复核了，返回 `409 INVALID_REVIEW_STATE`。
- 更新与状态收尾在同一事务：如果运行当前是 `REVIEW_REQUIRED` 且更新后统计 `PENDING_REVIEW` 为 `0`，把运行改为 `COMPLETED` 并写 `finished_at`（若原为 `NULL`）。`auto_verdict` 不改，仍是 `PENDING_REVIEW`。

重复复核返回：

```json
{
  "status": 409,
  "code": "INVALID_REVIEW_STATE",
  "title": "该结果当前不可复核（仅 PENDING_REVIEW 可复核一次）",
  "detail": "结果 res-77a01c 当前 verdict 为 PASSED，已完成复核锁定",
  "requestId": "4e5d6c7b-8a9f-4e1d-2c3b-4a5968778695"
}
```

`GET .../evidence/{evidenceId}` 先查这条结果是否存在，再查它的 `evidence_json` 数组里有没有这个 `evidenceId`（这样拼别的运行的 `evidenceId` 直接 `404`）：

- 该项只有内联 `content`/`summary`（没有 `objectKey`）：返回 `200` JSON `{ evidenceId, type, summary, content, sha256 }`。
- 该项带 `objectKey`：平台用 `S3ObjectStore` 从桶里取出对象，核对大小/SHA-256 后流式返回。文本类（`text/plain`、`text/markdown`、`application/json`）原样返回文本并带 `X-Content-SHA256` 响应头；二进制产物或日志包返回 `application/octet-stream` 或原 `contentType`（加 `Content-Disposition: attachment; filename="..."`），不直接在浏览器里当 HTML 执行。S3 里对象已不存在时返回 `404` `NOT_FOUND`（`detail` 说明证据对象缺失），不抛 `500` 堆栈。

### 执行器内部接口（Worker 专用）

统一前缀 `/internal/v1/executor`。所有请求必须带 `Authorization: Bearer <PAPER_AGENT_WORKER_TOKEN>`。响应与错误格式与管理接口相同（`application/problem+json`），只是走 `WorkerTokenAuthenticator` 鉴权。

| 方法 | 路径（省略前缀） | 请求体 | 成功返回 |
| --- | --- | --- | --- |
| POST | `/runs/claim` | `{ workerId, maxRuns?, leaseSeconds? }` | `200` `{ items: ClaimedRun[] }` |
| POST | `/runs/{runId}/heartbeat` | `{ workerId, epoch, leaseSeconds? }` | `200` `{ runId, epoch, status, leaseExpiresAt }` |
| POST | `/runs/{runId}/results` | `{ workerId, epoch, results: WorkerCaseResult[] }` | `200` `{ accepted, skipped, runStatus }` |
| POST | `/runs/{runId}/complete` | `{ workerId, epoch, outcome, reason? }` | `200` `{ runId, status, outcomeCounts }` |

**1. 领取 `POST /internal/v1/executor/runs/claim`**

请求体：

```json
{
  "workerId": "worker-compose-01",
  "maxRuns": 1,
  "leaseSeconds": 60
}
```

返回 `200`（`items` 为空数组表示当前没可领任务，Worker 隔几秒再试）：

```json
{
  "items": [
    {
      "runId": "RUN-8f3c2a91d4e5",
      "epoch": 1,
      "attempt": 1,
      "leaseExpiresAt": "2026-12-24T02:12:00.000000Z",
      "pendingCaseIds": ["C-1001@v1", "C-1002@v2"],
      "frozenManifest": {
        "schemaVersion": 1,
        "runPurpose": "REGRESSION"
      }
    }
  ]
}
```

（上面示例为省篇幅把 `frozenManifest` 缩写成示意，实际返回第 6.1 节定义的完整冻结清单 JSON。）

平台端规则：领取候选是 `status='QUEUED'` 或（`status='RUNNING'` 且 `lease_expires_at < 当前 UTC 时间`）且 `attempt < maxAttempts` 的运行；`CANCELLING` 的运行**不发给新 Worker**（避免取消中的任务又被新人捡起来接着跑，取消收尾由原持有者或超时兜底处理）。`pendingCaseIds` 只包含数据库里当前仍为 `NOT_RUN` 的用例，按评测集 `case_ids` 顺序排列。`leaseSeconds` 限制在 `[15, 600]` 之间，缺省 `60`。

**2. 心跳 `POST /internal/v1/executor/runs/{runId}/heartbeat`**

请求体：

```json
{ "workerId": "worker-compose-01", "epoch": 1, "leaseSeconds": 60 }
```

正常返回 `200`：

```json
{
  "runId": "RUN-8f3c2a91d4e5",
  "epoch": 1,
  "status": "CANCELLING",
  "leaseExpiresAt": "2026-12-24T02:12:45.000000Z"
}
```

当 `status` 是 `CANCELLING` 时，Worker 收到这个响应后必须停止向这个运行派发新沙箱，并取消当前正在跑的沙箱容器。若 `epoch` 与数据库当前代次不符、`lease_owner` 不是该 `workerId`、或者运行已经到终态，返回 `409 STALE_EXECUTION_EPOCH`（Worker 收到这个错误后立刻放弃该运行在本地的所有后续动作，不再调 results/complete）。

**3. 回写结果 `POST /internal/v1/executor/runs/{runId}/results`**

请求体：

```json
{
  "workerId": "worker-compose-01",
  "epoch": 2,
  "results": [
    {
      "benchmarkCaseId": "C-1002@v2",
      "verdict": "FAILED",
      "score": 0.0,
      "durationMs": 24110,
      "reason": "任务产物 draft.md 缺少必填章节「实验条件」，引用标记计数 1 少于要求 2。",
      "evidence": [
        {
          "evidenceId": "ev-01",
          "type": "ARTIFACT",
          "summary": "产物 draft.md 共 18 行，仅包含 1 处引用标记",
          "locator": "draft.md",
          "objectKey": "evidence/runs/RUN-8f3c2a91d4e5/C-1002@v2/ev-01-artifact-draft.md",
          "sha256": "8c31...64hex...",
          "sizeBytes": 860,
          "contentType": "text/markdown; charset=utf-8"
        }
      ]
    }
  ]
}
```

正常返回 `200`：

```json
{
  "accepted": 1,
  "skipped": 0,
  "runStatus": "RUNNING"
}
```

规则细节：

- `workerId` 不是当前 `lease_owner` → `403 FORBIDDEN`（比 `409` 更清楚地表示「这不是你的任务」；如果 `workerId` 对但 `epoch` 旧 → `409 STALE_EXECUTION_EPOCH`）。
- `verdict` 只能是五种合法值之一（`PASSED`、`FAILED`、`PENDING_REVIEW`、`INFRA_ERROR`、`NOT_RUN`），`benchmarkCaseId` 必须属于该运行的预生成结果行，否则 `422`，整批不写。
- 只更新当前 `verdict = 'NOT_RUN'` 或同一 `epoch` 重试且未被复核的行；已经处于非 `NOT_RUN` 终态且内容相同的行计入 `skipped`（幂等重试），内容不同且已完成的不覆盖（保护已确认结果，计入 `skipped`）。`auto_verdict` 首次从 `NOT_RUN` 变为本次 `verdict` 后不再改。
- `runStatus` 返回写入后运行的最新状态，若运行已是 `CANCELLING`，Worker 据此继续取消收尾。

**4. 收尾 `POST /internal/v1/executor/runs/{runId}/complete`**

请求体：

```json
{ "workerId": "worker-compose-01", "epoch": 2, "outcome": "FINISHED" }
```

`outcome` 三种取值的效果：

- `FINISHED`：把仍为 `NOT_RUN` 的行（理论上 Worker 应已全部回写，若因局部放弃而残留）记为 `INFRA_ERROR`（理由 `EXECUTION_TERMINATED_BEFORE_RUN`），然后按剩余 `PENDING_REVIEW` 有无转 `REVIEW_REQUIRED` 或 `COMPLETED`，写 `finished_at` 并清空租约占用。
- `CANCELLED`：保留已提交的逐例结果，剩余 `NOT_RUN` 保持 `NOT_RUN`，运行置 `CANCELLED` 并写 `finished_at`。
- `FAILED`：仅用于控制面致命错误（如清单损坏），保留已写结果，运行置 `FAILED` 并写 `finished_at`。

如果运行原本已经是 `CANCELLED`（例如平台取消兜底超时先收尾了），同 `epoch` 迟到的 `CANCELLED` complete 幂等返回 `200` 当前状态；其他迟到且代次/持有者不符的返回 `409 STALE_EXECUTION_EPOCH`。

### 模型快照修订与受控模型通道

**1. `POST /api/v1/admin/model-deployments` 行为修订（007 / R23）**

路径和鉴权不变，对返回与校验做三处收紧：

- `modelMode` 只能是 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT`、`BYOK`，传其他值（如 `TEST_STUB`）返回 `422 INVALID_MODEL_DEPLOYMENT`。
- `UNPINNED` 快照也生成非空 `modelFingerprint`；`parameters` 或 `endpointPolicy` 变化必须换一个新 `id` 登记，原 ID 内容不变。
- `endpointPolicy.baseUrl` 必须是 `http`/`https` 且主机在白名单内。

登记 `UNPINNED` 模型的响应 `201` 示例（展示指纹和风险字段）：

```json
{
  "id": "md-local-alias-01",
  "modelDeploymentId": "md-local-alias-01",
  "displayName": "本地别名模型",
  "provider": "local-openai",
  "modelId": "my-local-alias",
  "modelMode": "LOCAL_ENDPOINT",
  "revisionLabel": "UNPINNED",
  "revisionStatus": "UNPINNED",
  "modelFingerprint": "4f8b...64hex...",
  "unpinnedWarning": "无法确认固定模型修订或权重指纹，结果不可完全复现（指纹仅代表配置快照）",
  "parametersJson": "{\"temperature\":0}",
  "endpointPolicyJson": "{\"baseUrl\":\"http://model-stub:18099/v1\"}",
  "parameters": { "temperature": 0 },
  "endpointPolicy": { "baseUrl": "http://model-stub:18099/v1" },
  "enabled": true,
  "createdAt": "2026-12-24T01:55:00.000000Z",
  "updatedAt": "2026-12-24T01:55:00.000000Z"
}
```

原字段 `id`、`parametersJson`、`endpointPolicyJson` 全部保留（01 已有的前端适配代码不会断），新加的 `modelDeploymentId`、解析后的 `parameters`/`endpointPolicy` 和 `unpinnedWarning` 是可选新增字段，符合「兼容变更只加可选字段」的约定。

**2. `model-relay` 对沙箱暴露的接口**

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| POST | `{relayBaseUrl}/chat/completions` | `Authorization: Bearer <channelToken>` | 强制用冻结快照模型与生成参数请求上游，返回 OpenAI 兼容补全 |
| GET | `{relayBaseUrl}/models` | 同上（可选实现） | 只返回当前令牌绑定的那一个冻结模型 |

沙箱发来的请求（和正常 OpenAI SDK 一样）：

```json
{
  "model": "paper-stub-standard-v1",
  "messages": [
    { "role": "system", "content": "你是论文阅读助手……" },
    { "role": "user", "content": "论文表 2 的两组结果能直接比较吗？" }
  ],
  "temperature": 0.8
}
```

relay 的处理：从 `channelToken` 查出本次执行冻结的 `modelId = paper-stub-standard-v1`、`parameters = { temperature: 0, top_p: 1 }`。如果请求体里的 `model` 非空且不等于冻结 `modelId`，直接返回 `422`（错误体 `code: MODEL_NOT_ALLOWED_BY_MANIFEST`）；否则忽略/覆盖请求里的 `temperature`、`top_p`、`max_tokens` 等生成参数，强制使用冻结值，再把请求发给快照 `endpointPolicy.baseUrl` 对应的 `/chat/completions`。

relay 返回给沙箱的响应（HTTP `200`）：

- 响应体：原样透传上游 OpenAI 兼容结构（`id`、`object`、`created`、`model`、`choices`），并确保含 `usage`（若上游没给流式/非流式 usage，非流式必须有；流式在末尾补一块聚合 usage 事件）。
- 额外响应头：
  - `X-Paper-Agent-Model-Deployment-Id: md-local-stub-std`
  - `X-Paper-Agent-Model-Mode: LOCAL_ENDPOINT`
  - `X-Paper-Agent-Model-Provider: stub`
  - `X-Paper-Agent-Model-Id: paper-stub-standard-v1`
  - `X-Paper-Agent-Revision-Status: PINNED`

上游不可达、超时或返回非 2xx 时，relay 返回 `502`/`504` 和 JSON 错误体（`code` 为 `MODEL_ENDPOINT_UNAVAILABLE` 或 `MODEL_UPSTREAM_TIMEOUT`），**不伪造 `choices`**，沙箱 DSH 把这次模型调用失败暴露给 Worker，Worker 将该题记 `INFRA_ERROR`。

### 错误码汇总

01 的 [错误码汇总](01-benchmark-platform-detailed-design.md#错误码汇总) 里的原有 code 全部保留不变，本批新增和扩展使用的 code 如下（实施时合并成完整集合）：

```json
{
  "auth": ["UNAUTHENTICATED", "FORBIDDEN"],
  "common": ["INVALID_LIMIT", "NOT_FOUND", "INTERNAL_ERROR", "IDEMPOTENCY_CONFLICT", "CONCURRENT_MODIFICATION"],
  "modelDeployment": [
    "MODEL_DEPLOYMENT_NOT_FOUND", "MODEL_DEPLOYMENT_ALREADY_EXISTS", "INVALID_MODEL_DEPLOYMENT",
    "MODEL_DEPLOYMENT_UNAVAILABLE"
  ],
  "benchmarkRun": [
    "BENCHMARK_RUN_NOT_FOUND", "INVALID_BENCHMARK_RUN", "INVALID_RUNTIME_PROFILE",
    "AGENT_SUITE_INCOMPATIBLE", "CORPUS_SOURCE_MISMATCH", "REPLAY_DEPENDENCY_UNAVAILABLE",
    "INVALID_RUN_STATE"
  ],
  "benchmarkResultReview": ["RESULT_NOT_FOUND", "INVALID_REVIEW_STATE", "INVALID_REVIEW_VERDICT", "REVIEW_REASON_REQUIRED"],
  "workerInternal": ["STALE_EXECUTION_EPOCH", "WORKER_LEASE_MISMATCH"],
  "modelRelay": ["MODEL_CHANNEL_TOKEN_INVALID", "MODEL_CHANNEL_TOKEN_EXPIRED", "MODEL_NOT_ALLOWED_BY_MANIFEST", "MODEL_ENDPOINT_UNAVAILABLE", "MODEL_UPSTREAM_TIMEOUT"],
  "proxy": ["PLATFORM_PROXY_DISABLED", "PLATFORM_PROXY_UNAVAILABLE", "PLATFORM_UNAVAILABLE", "BODY_TOO_LARGE", "INVALID_PROXY_REQUEST"]
}
```

各码对应的 HTTP 状态速查（实现时以 `GlobalExceptionHandler` 统一映射，别散落手写）：

| HTTP 状态 | code | 触发场景 |
| --- | --- | --- |
| `401` | `UNAUTHENTICATED`、`MODEL_CHANNEL_TOKEN_INVALID`、`MODEL_CHANNEL_TOKEN_EXPIRED` | 管理端未认证；沙箱没带、带错或用过期的 `channelToken` |
| `403` | `FORBIDDEN` | 非管理员访问管理接口；Worker Token 调 `/api/v1/admin/**`；Worker 操作他人持有的租约 |
| `404` | `NOT_FOUND`、`BENCHMARK_RUN_NOT_FOUND`、`RESULT_NOT_FOUND` | 资源不存在、路径 ID 组合不匹配（不泄露他人资源存在性）；白名单外代理路径 |
| `409` | `IDEMPOTENCY_CONFLICT` | 同一幂等键对应不同请求内容 |
| `409` | `STALE_EXECUTION_EPOCH` | 回写/心跳/收尾的 `epoch` 落后于当前代次，或运行已到终态 |
| `409` | `REPLAY_DEPENDENCY_UNAVAILABLE` | 复跑所需语料快照、镜像或冻结记录缺失 |
| `409` | `INVALID_REVIEW_STATE` | 复核非 `PENDING_REVIEW` 记录、并发重复复核、对不允许复核状态的运行做复核 |
| `422` | `AGENT_SUITE_INCOMPATIBLE` | 草稿评测集、非 `REGRESSION` 用途、Agent 与评测集不兼容、Agent 已停用、语料快照未准备、夹带候选 ID |
| `422` | `CORPUS_SOURCE_MISMATCH` | 传入 `corpusRevisionId` 与评测集冻结语料修订不一致 |
| `422` | `MODEL_DEPLOYMENT_UNAVAILABLE` | 模型快照不存在/已停用/模式不是 `LOCAL_ENDPOINT`（或提交方把不存在和停用区分成 `MODEL_DEPLOYMENT_NOT_FOUND`/`MODEL_DEPLOYMENT_UNAVAILABLE`，统一在 `api.md` 约定的 `MODEL_DEPLOYMENT_UNAVAILABLE` 收口） |
| `422` | `INVALID_RUNTIME_PROFILE`、`INVALID_MODEL_DEPLOYMENT`、`INVALID_BENCHMARK_RUN`、`INVALID_REVIEW_VERDICT`、`REVIEW_REASON_REQUIRED` | 请求字段越界、枚举不合法、非白名单上游 URL、复核理由为空等 |
| `502` / `504` | `MODEL_ENDPOINT_UNAVAILABLE` / `MODEL_UPSTREAM_TIMEOUT`（relay 侧） | relay 连不上上游模型或上游超时；平台内接口本身不用这两个码冒充业务失败 |

## 7. 页面设计

这一批页面上真正换引擎的是「评测运行」。其他页签的边界也一并写清楚，免得验收时对着「结果与对照」问为什么还没出基线曲线。

### 先看懂界面

打开 DSH 左侧栏的 `Benchmark · 维护台`，顶部仍是六个页签：评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI。页签上的数字徽标在「评测运行」这里表示当前平台里真实存在的运行条数（本批接接口后，未加筛选时 `runs.length` 就是最近一页的条数；为免超过 50 条时分页页数对不上，徽标显示当前已加载的运行数或后端给的总数——本批简单起见显示 `runs.length`，点进页签看列表底部计数说明）。

第一次接触运行页的人，先记住这几个词：

- **评测运行（Run）**：拿一份固定的评测集、一个固定的 Agent 发布版本和一个固定的模型部署去考一次试的记录。编号形如 `RUN-8f3c2a91d4e5`，由平台生成，不再是浏览器编出来的 `RUN-2413`。
- **冻结运行清单（frozenManifest）**：点「提交」那一刻封存的考卷袋，里面抄好了题目原文、评分标准、模型型号和参数、运行配置。考试中途谁都不能改它。
- **执行代次（epoch）与尝试次数（attempt）**：给技术排查看的概念。第一次领走是第 1 代；如果 Worker 卡住失联被别人接手，代次会变成 2、尝试次数加 1。旧代次的人迟到交卷一律不收。普通用户不用管这两个数字，详情弹窗里放在折叠的「执行详情」里即可。
- **目标模型与 `UNPINNED`**：模型快照显示成「展示名 · 模型 ID · 修订标识」三件套（和 01 的 `modelLabel` 一致）。如果修订标识是 `UNPINNED`，旁边多一个琥珀色的小标签「不可完全复现」，鼠标悬停解释「只能确认模型别名，配置指纹为 xxx（前 8 位）」。
- **基线小标签**：01 页面设计里写过「当前基线那一行带『基线』小标签」。因为本批还没接基线接口（`benchmark_baselines` 的读写归 R17），生产模式下 `baselines` 为空，**本批任何运行旁边都不会挂「基线」标签**，不会拿本地随便挑的一次运行冒充官方基线。

运行状态标签直接复用现有的 `formatRunStatus`，七种状态显示为：`QUEUED` 排队中、`RUNNING` 执行中、`REVIEW_REQUIRED` 待复核、`COMPLETED` 已完成、`CANCELLING` 取消中、`CANCELLED` 已取消、`FAILED` 失败。

逐题结果状态标签用新增的 `formatResultVerdict`：

| 后端值（`verdict`） | 前端内部映射值 | 页面显示文字 | 颜色基调（tone） |
| --- | --- | --- | --- |
| `PASSED` | `PASS` | 通过 | `success`（绿） |
| `FAILED` | `FAIL` | 未通过 | `error`（红） |
| `PENDING_REVIEW` | `NEEDS_REVIEW` | 待复核 | `warn`（琥珀） |
| `INFRA_ERROR` | `INFRA_ERROR` | 运行异常 | `error`（红，图标/说明注明是环境或基建异常） |
| `NOT_RUN` | `PENDING` | 未执行 | `neutral`（灰） |

### 评测运行

这一页是管理员最常盯的地方。顶部左侧一排状态筛选按钮（全部、排队中、执行中、待复核、已完成、已取消、运行异常/失败——`runFilter` 按 `status` 过滤，其中「运行异常」筛选可以把含 `INFRA_ERROR` 用例的运行单独标出来或按 `FAILED` 筛选运行终态，保持简单：筛选按钮按运行 `status` 过滤，逐题异常在表格里看），右侧是「共 N 条运行记录」和主按钮「发起评测运行」。

表格列从左到右依次是：

| 列 | 显示内容 | 说明 |
| --- | --- | --- |
| 运行编号 | `RUN-8f3c2a91`（完整值放 `title` 悬停或复制按钮） | 下方小字显示 `创建于 HH:mm:ss`（或相对时间） |
| Agent 与发布 | `paper-agent` / `0.4.2` | 下面小字 `agentReleaseId` |
| 评测集 | `引用核对回归集` | 下面小字 `SV-2026-12-24-v1` |
| 目标模型 | 展示名 · `modelId` · 修订标识 | `UNPINNED` 时旁边带「不可完全复现」小标签 |
| 进度 | `8 / 10`（`executedCount / totalCount`） | 下面一条细进度条；有 `INFRA_ERROR` 时在旁边小字标 `异常 N` |
| 通过率 / 覆盖率 | `75.0%` / `80.0%` | 分母为 0 显示 `—`；通过率旁小字 `可判定 8` |
| 状态 | 状态彩色标签（`formatRunStatus`） | `CANCELLING` 显示「取消中…」 |
| 操作 | 「详情」按钮，加条件显示的「复跑」「取消」 | `QUEUED`/`RUNNING` 显示「取消」；所有运行显示「复跑」 |

**点「发起评测运行」弹出的表单（改造后的 `NewRunModal`）：**

- 弹窗副标题改成：`提交后平台冻结配置并由云端 Docker 沙箱执行，结果写入数据库，刷新不丢失`。去掉原来那句「阶段 1 本地内存态模拟，提交后立即插入 QUEUED 运行并更新列表」。
- 四个下拉从上到下：
  1. **目标 Agent**：来自 `GET /paper-agent-platform/agents` 返回的真实可用 Agent（显示名称 + `agentKey`），只列启用中的。
  2. **发布版本**：来自 `GET /paper-agent-platform/agents/{agentKey}/releases`，`value` 是 `releaseId`，显示 `${version} · ${releaseId}`。切换 Agent 时重置为第一个可选发布。
  3. **冻结评测集版本**：来自 `suites`（已经是过滤了 `DRAFT` 的已发布集合），再过滤 `purpose === 'REGRESSION'` 且与当前 Agent 兼容（`getCompatibleSuites`）的版本，显示 `${suiteVersionId} · ${name}（N 例）`。选了不兼容组合时前端把无效选项自动收敛到第一个合法项（沿用 `NewRunModal` 第 137–142 行的收敛思路）。
  4. **目标模型部署**：来自真实 `modelDeployments` 中 `enabled` 且 `modelMode === 'LOCAL_ENDPOINT'` 的项，显示 `${displayName} · ${modelId} · ${revisionLabel}`。选中 `UNPINNED` 模型时，下拉框下方出现一条温和的黄色提示：「该模型未固定部署修订，评测结果可能无法完全复现，报告会保留此标记」。
- 高级折叠区（默认收起）：运行 profile 可选覆盖（内存 MB、墙钟秒数），不展开时用服务端默认值，前端不传 `runtimeProfile`（或传空对象让服务端填默认），避免普通用户填错参数把考试全弄成 `INFRA_ERROR`。
- 空态处理：如果四个下拉里有任何一个为空（比如还没发布 `REGRESSION` 评测集、还没登记可用模型、Agent 还没发布版本），弹窗顶部显示一条明确提示，例如「当前没有已发布的回归评测集，请先到「评测集」页签发布」，并禁用「提交运行」按钮，绝不塞 `'md-demo-standard'` 或假 ID 进表单。
- 提交行为：点击「提交运行」后按钮变灰显示「提交中…」，请求 `POST /paper-agent-platform/benchmark-runs`（带弹窗级 `idempotencyKey`）。成功后关闭弹窗、调用 `loadRuns()` 刷新列表、选中刚返回的 `runId` 并弹出详情（或直接切到 `runs` 页签），Toast 提示：`已提交评测运行 RUN-8f3c2a91（排队中）`。如果是幂等命中返回 `200`，Toast 显示 `该请求已受理，对应运行 RUN-8f3c2a91（当前：执行中）`。
- 失败处理：捕获 `platformRequest` 抛出的错误，读取 `error.payload.code` 和 `error.message`（`detail`），在弹窗底部用红色提示条原样展示可读原因。例如模型停用会显示「模型部署不可用：modelDeploymentId=md-xxx 已停用（MODEL_DEPLOYMENT_UNAVAILABLE）」；语料缺失会显示「Agent、评测集与运行用途不兼容：语料快照目录不存在（706a2d4…）」。弹窗保持打开，用户改完选项可以直接再点提交。

**进度轮询体验：**

列表里只要还有 `排队中`、`执行中`、`取消中` 的记录，页面顶部状态栏旁边显示一个低调的小字「自动刷新中 · 3s」，每 3 秒静默拉一次列表（不发 Toast、不把 `platformStatus` 切回 `loading` 闪白屏，`platformStatus` 只在首次加载或手动重连时进入 `loading`）。所有运行都到终态后，小字消失，轮询自动停止。

**点「详情」打开的弹窗（运行详情视图）：**

弹窗比普通表单宽一些（沿用 `ModalFrame` 外框，`pa-modal` 加宽类名），从上到下分四块：

1. **概要卡**：运行编号 + 状态大标签，下面两行写清「Agent：`paper-agent@0.4.2`（发布 ID）」「评测集：`SV-...`（语料修订 `706a2d4…`）」，再一行完整模型条件（展示名 · `modelId` · 修订标签 · 指纹前 8 位）与「可比作用域 `comparisonScopeKey`（前 12 位）」。如果是复跑产生的，显示一行「复跑自：`RUN-xxxx`（点击可切换查看原运行详情）」。右上角放「复跑」按钮和「取消」按钮（仅 `QUEUED`/`RUNNING` 可点取消，`CANCELLING` 置灰显示「取消处理中」）。
2. **指标卡与状态分布**：五张小卡片排一行：总数 `totalCount`、可判定 `decidableCount`（`PASSED+FAILED`）、通过率 `passRateText`、覆盖率 `coverageText`、异常/待复核数（`INFRA_ERROR` 数和 `PENDING_REVIEW` 数分开标注）。下面用五个小色块列出五态计数（通过 X · 未通过 Y · 待复核 Z · 运行异常 W · 未执行 V），数字来自详情接口的 `outcomeCounts`，和下面表格筛完之后的数量一致。
3. **逐题结果表**：每行显示用例编号（`caseKey` + 小字完整 `benchmarkCaseId`）、标题、判定标签（`formatResultVerdict`）、耗时（`durationMs` 换算成秒，如 `18.3s`）、判定理由摘要（`reason` 一行省略，点展开看全文），以及操作按钮「证据」。`caseResults` 按评测集原顺序排，而不是乱序返回。
4. **证据与复核展开区**：点某行的「证据 / 复核」展开这一行下方的面板（手风琴或单条展开都行）：
   - 先显示 `reason` 全文和 `evidence` 列表：每个证据项显示类型、`summary` 摘要和 `locator` 定位，有 `objectKey` 的旁边有「查看原文」按钮——点击后调 `GET /paper-agent-platform/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}`，文本内容放进弹窗内的 `<pre>` 区域用纯文本展示（React 默认转义，不用 `dangerouslySetInnerHTML`），二进制文件则触发下载或提示文件大小和 SHA-256。
   - 只有当该行当前状态是「待复核」（`NEEDS_REVIEW` / 原始 `PENDING_REVIEW`）**且**运行状态是 `REVIEW_REQUIRED` 或 `RUNNING` 时，面板底部显示复核操作区：一个文本框（占位提示「填写复核理由（必填）」）和两个按钮「判定通过」「判定不通过」。理由为空时点击直接 Toast 提示「请先填写复核理由」不发请求。
   - 已经复核过的行（`reviewNote` 非空或 `verdict` 已是通过/未通过但 `reviewedAt` 非空）显示一行灰色小字「已于 HH:mm:ss 由 admin 复核：理由…（机器原判：待复核）」，**不再出现复核按钮**。

**取消与复跑的确认：**

- 点「取消」弹出简单的二次确认（或直接点后在原位置变成「确认取消？」按钮防误触，避免连续叠弹窗）：确认后调 `POST /benchmark-runs/{id}/cancel`，Toast 显示 `已请求取消运行 RUN-xxx（保留已提交结果）`，随后立即刷新列表和详情，看到状态先变 `取消中` 再变 `已取消`。
- 点「复跑」调 `POST /benchmark-runs/{id}/rerun`。成功返回 `202` 后刷新列表，自动打开新运行的详情，Toast 提示：`已按原配置发起复跑：新运行 RUN-new（关联原运行 RUN-old）`。如果后端返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE`，Toast 或弹窗内红条显示 `无法复跑：冻结依赖缺失（缺：语料快照 706a2d4…）`，不新建任何假运行。

### 评测概览、结果与对照和反馈与 RSI（本批边界）

这三页在本批不做完整改版，但要处理好「数据变真了以后别打架」：

- **评测概览**：页面上方模型选择下拉也切到真实 `modelDeployments`，`agents` 切到真实 Agent 列表；共享的 `runs` 现在只装真实运行，所以「最新通过率」「当前范围内的运行次数」「通过率趋势图」只基于真实运行渲染——同一可比条件（同 Agent、同评测集、同模型、同 `runtimeProfileDigest`、同 `evaluatorVersion`）下只有一个点也照实画一个点。`baselines` 在本批为空，所以「当前基线通过率」卡片如实显示 `—` 和「暂未设置基线（基线管理在后续版本开放）」。点运行摘要表的行仍然能弹出同一个真实运行详情弹窗（复用组件）。
- **结果与对照**：不再用会话内存伪造对照结论。两个下拉框列出真实的已完成/待复核运行供挑选，条件标签照实显示（同评测集同模型但不同 Agent 发布显示可比说明，模型不同显示「目标模型不同 · 仅作模型对照」）；**「设为基线」按钮禁用并标注「基线管理将在后续版本开放（R17）」**，通过率差异只列逐题计数（按相同 `benchmarkCaseId` 精确匹配后的改善/退化/持平/不可比计数），在条件不完全一致时不输出「提升 X%」的结论文字，图表区显示提示「回归趋势与基线图表将在后续报告模块交付」。这样既不展示假运行，也不会因为缺后端基线接口而出错。
- **反馈与 RSI**：本批完全不动，生产默认空状态，页面保留现有说明。

页面上所有提示语延续 01 的大白话风格，例如：

- 平台连通：`平台已连接`；平台没起来：`平台未连接，无法发起评测运行`（旁边带重试按钮）。
- 提交成功：`已提交评测运行 RUN-8f3c2a91（排队中）`。
- 取消受理：`已请求取消运行 RUN-8f3c2a91，已产生的结果会保留`。
- 复跑成功：`已按原配置发起复跑：新运行 RUN-b71e04（关联原运行 RUN-8f3c2a91）`。
- 复核成功且运行转完成：`复核已保存，全部用例已判定，运行 RUN-8f3c2a91 已完成`；还有未复核项时：`复核已保存，剩余 2 条待复核`。

## 8. 跑批设计

01 那一批只有「启动时跑 Flyway 迁移」这一个后台动作，没有常驻任务。**这一批开始有常驻后台循环了**，主要分布在 `platform-app` 和 `benchmark-worker` 两个进程里。这一节把每个后台动作什么时候跑、跑多久一次、干什么、失败怎么办列清楚。

### 后台循环总表

| 后台动作 | 所在进程 | 触发方式与默认间隔 | 具体做什么 | 异常时怎么处理 |
| --- | --- | --- | --- | --- |
| Flyway 数据库迁移 | `platform-app` | 进程启动时一次 | 按版本顺序执行 `classpath:db/schema`：`V001` 建 12 表 → `V002` 插种子用户/Agent → `V003` 加协调列与索引 | 校验失败或 SQL 报错则应用启动失败退出（fail-fast），绝不带病启动 |
| S3 证据桶就绪检查 | `platform-app`（或 Compose `s3-init` 一次性容器） | 平台启动就绪前一次（或 Compose 初始化容器） | 检查桶 `paper-agent-evidence` 是否存在，不存在则幂等创建 | 连不上 S3 且存储为必需模式时启动健康检查报 `DOWN`；若配置允许平台先起（无评测请求），仅运行证据写入失败时把对应用例记 `INFRA_ERROR` 并在日志告警。默认 Compose 用健康检查保证 S3 先就绪 |
| 领活循环 | `benchmark-worker` | 有 Redis 通知时事件唤醒 + 3 秒兜底轮询；无 Redis 时固定 3 秒轮询 | 检查本地空闲沙箱槽位（默认上限 2），有空位时调 `POST /runs/claim`（`maxRuns` 按空位算，通常每次领 1 个运行，避免圈占一堆租约再超时） | 网络失败或平台 `5xx` 时指数退避重试（3s → 6s → 15s 封顶），不狂刷接口；`401/403`（Token 配错）打印明确错误并停止领活等运维处理 |
| 租约心跳循环 | `benchmark-worker` | 每个持有中的运行每 `15s` 一次 | 调 `POST .../heartbeat` 续期 `lease_expires_at`；读取返回的 `status`，若是 `CANCELLING` 立刻在本地把该运行标记为取消中 | 连续心跳失败（如平台重启中）在租约到期前重试；收到 `409 STALE_EXECUTION_EPOCH` 立刻放弃本地该运行的所有权，停止派发新题并停止关联沙箱；若到租约截止仍没能续期成功，本地也自动放弃，防止双写 |
| 沙箱执行与超时计时 | `benchmark-worker` 工作线程 | 每次沙箱运行期间 | 启动沙箱并登记 `channelToken`；阻塞等待容器退出并同时检查墙钟 deadline（按题型取 `wallTimeoutSeconds`）；收集产物与日志，执行 `rules-v1` 判分，上传 S3，回写结果 | 到达 deadline 先 `stop`（宽限 10 秒）再 `kill`；读日志/产物失败按 `INFRA_ERROR` 记录；S3 上传失败重试 2 次仍失败则该证据项标上传失败并把该题记 `INFRA_ERROR`（不能声称证据已存实际没存） |
| 取消超时兜底检查 | `platform-app` | 每 `10s` 定时扫描一次（或查询详情时惰性触发，两者取定时扫描为主） | 找出 `status='CANCELLING'` 且 `updated_at < now - cancellingTimeoutSeconds`（默认 30 秒）的运行 | 将其置为 `CANCELLED`、写 `finished_at`；未执行 `NOT_RUN` 保持不变，已提交结果保留。原 Worker 迟到回调因状态已是终态被拒，不会复活运行 |
| 孤儿沙箱巡检 | `benchmark-worker` | Worker 启动时一次，之后每 `60s` 一次 | 调 Docker API 列出 `label=paper-agent.sandbox=true` 的容器；对照内存里当前活跃的执行记录与代次（Worker 重启后内存为空，需结合平台侧租约查询或只允许清理已存在超过宽限期 `120s` 且无对应本地活跃任务的孤儿） | 对确认不属于当前活跃任务的孤儿容器执行 `stop`/`remove(force=true)`，再删除对应的 `paper-sbx-work-*` 命名卷；**只按标签和 `paper-sbx-` 前缀精确匹配，绝不调用 prune，绝不碰任何不带该标签的容器**。清理失败记 warn 日志下轮再试 |

> 关于孤儿巡检与「Worker 重启后其他并行 Worker 的沙箱」：首期 Compose 默认只部署 **1 个 `benchmark-worker` 副本**（单实例多并发槽位）。在这个前提下，Worker 重启时本地没有任何活跃执行任务，上次进程遗留的所有 `paper-agent.sandbox=true` 沙箱都可以安全回收；但为了防止「把别的正在干活的机器上的沙箱误删」，回收条件再加一道确认：只清理标签所属 `runId` 在平台上当前没有有效租约（或租约持有者不是当前活跃 Worker）的容器，或者给每个沙箱打上 `paper-agent.worker-id=<workerId>` 标签，启动时只清理属于本 Worker 上一次进程代次（或租约已失效）的容器。实施时把这条写进 Sandbox Runner 的清理测试，确保多实例未来扩展时不会互杀沙箱。

### 单运行的并发与调度规则

- 一个运行内部按 `pendingCaseIds` 的顺序把任务塞进 Worker 的工作队列；Worker 有全局沙箱并发槽（默认 `2`），被不同运行共享时按运行公平交替取用，避免一个 200 题的大运行把槽位全占满导致后提交的小运行一直 `QUEUED`。
- 同一个 `(runId, caseId)` 在同一时刻最多只允许一个本地工作线程在跑（Worker 内存里维护 `inFlight` 集合），配合平台侧 `epoch` 校验双保险。
- Worker 领到运行后不一次性把整个运行的用例状态改成执行中——`benchmark_results` 里未执行的保持 `NOT_RUN`（所以页面看到进度 0/N 是正常的），只有某题判完回写后那行才变成非 `NOT_RUN`。因此**页面上的「进度」就是已完成判分的题数 / 总题数，不含「正在沙箱里跑还没出结果」的题**。如果希望用户看到「正在执行第 N 题」，详情接口可以在 `caseResults` 里根据 Worker 上报的可选进度信息标注（非必需，首期按 `executedCount` 展示即可，避免为了中间态多写一张表）。

### Compose 起栈与日常运维（全部在 WSL 终端执行）

Compose 文件建议放在 `deploy/compose/docker-compose.yml`（在 plan 阶段确认），固定项目名：

```bash
# 进入 WSL Ubuntu-24.04 仓库根目录
wsl -d Ubuntu-24.04   # 在 Windows 终端里进入 WSL（已经直接在 WSL 终端里则忽略）

cd /home/shenan/github/paper-agent-benchmark

# 准备环境变量（首次复制示例文件并填开发密码，.env 不入库）
cp deploy/compose/.env.example deploy/compose/.env

# 构建平台与 Worker 镜像并启动（默认会拉起 mysql、redis、s3、platform-app、benchmark-worker）
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env -p paper-agent-bench up -d --build

# 查看各服务状态与平台健康检查
docker compose -p paper-agent-bench ps
curl -fsS http://127.0.0.1:18080/actuator/health

# 联调无 Worker 场景（005 验收）：只启动平台与三个存储服务
docker compose -p paper-agent-bench stop benchmark-worker

# 模拟 Redis 故障验证降级（005 / 008 验收）：只停本项目的 redis 服务
docker compose -p paper-agent-bench stop redis
docker compose -p paper-agent-bench start redis

# 查看平台或 Worker 最近日志
docker compose -p paper-agent-bench logs --tail=100 platform-app benchmark-worker

# 正常停止并保留数据卷（数据仍在，下次 up 直接恢复）
docker compose -p paper-agent-bench down
docker compose -p paper-agent-bench up -d
```

**关于 `down -v` 的严厉提醒**：`docker compose -p paper-agent-bench down -v` 会**删除 `paper-agent-bench` 项目的 MySQL、S3 等命名卷**，所有用例、评测集、运行记录和证据都会被清掉。做迁移测试、确认要全新重建时才用它，平时重启验证持久化**绝对不要加 `-v`**。因为固定了 `-p paper-agent-bench`（且 compose 文件里写了 `name: paper-agent-bench`），这些命令只会操作本项目的容器和卷，不会碰到 `grokcli-2api` 等外部容器。

插件侧联调时，`profiles/web/cordis.patch.yml`（或本地覆盖 patch，注意 Cordis patch 是整对象替换，五个键写全）保持 `platformBaseUrl` 指向 Compose 暴露的地址：

```yaml
- id: paper-benchmark-preview
  config:
    profile: web
    defaultView: benchmark
    platformBaseUrl: http://127.0.0.1:18080
    devAdminUser: admin
    devAdminRole: ADMIN
```

Compose 里的 `platform-app` 若要放行这两个开发身份头，必须在环境变量里显式设置 `PAPER_AGENT_DEV_HEADER_AUTH=true`（默认是 `false`）。DSH Web 启动命令仍在 WSL 里跑，注意把 Node 24 放到 PATH 前面：

```bash
export PATH="$HOME/.nvm/versions/node/v24.22.1/bin:$PATH"
cd /home/shenan/github/paper-agent-benchmark
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18081 --no-open
```

（`dsh` 具体来源按本机安装的锁定版本 CLI 或 `vendor/dsh` 本地启动脚本执行，与 01 的启动方式一致。）

### 已有数据迁移步骤

平台升级 SQL 的版本链是 `V001`（12 表结构）→ `V002`（种子用户和 `paper-agent`）→ `V003`（本批给 `benchmark_runs` 加 6 列和 2 个索引）。上线/升级前按下面顺序操作：

1. **先备份 MySQL**（在 WSL 内执行，备份文件写到持久目录如 `$HOME/paper-agent-backups/`，不要写 `/tmp`）：
   ```bash
   mkdir -p "$HOME/paper-agent-backups"
   docker exec paper-agent-bench-mysql-1 mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines paper_agent \
     > "$HOME/paper-agent-backups/before-v003-$(date -u +%Y%m%dT%H%M%SZ).sql"
   ```
   （实际容器名以 `docker compose -p paper-agent-bench ps` 输出为准；`-p` 后接的是变量展开，脚本里先 source 或读 `.env`。）
2. **迁移演练 A（V001+V002 老库 → V003）**：用自动化测试起一个临时 MySQL 8.4 容器（或 Testcontainers），先只挂 `V001` 和 `V002` 跑迁移并插入代表性旧数据，再启动包含 `V003` 的应用触发升级，核对旧行数与原字段值不变。
3. **迁移演练 B（H2 种子数据迁入真实 MySQL）**：把之前 H2 验收库里的用例、评测集、模型部署和已签名发布导出成 JSON/SQL，按依赖顺序（`agents`/`agent_releases` → `model_deployments` → `benchmark_cases` → `benchmark_suites`）导入 Compose MySQL，逐表核对行数和关键字段，再通过管理接口读取验证。注意幂等种子：`V002` 已经插过 `paper-agent`，导入时不要重复插 `agents` 主键，用 `INSERT ... ON DUPLICATE KEY UPDATE` 或先查后插。
4. **迁移失败回滚**：应用启动失败时先修 SQL（Flyway 在社区版 MySQL DDL 自动提交下失败后可能留下未完成的记录，需要先人工核对 schema 状态并清理失败迁移记录或用备份恢复），恢复备份后再启动。

## 9. 数据库设计

目标数据库为 MySQL 8.4（本批验收全部在真实 MySQL 8.4 上做），H2 只跑 JUnit。业务表**仍然是 12 张**，不新建第 13 张表，跨表引用全部逻辑外键、无 `FOREIGN KEY`、无级联删除。普通表都有 `created_at`、`updated_at`、`deleted_at`，查询过滤 `deleted_at IS NULL`，时间列 `DATETIME(6)` 按 UTC 存取。

Flyway 三个版本的职责：

| 版本文件 | 状态 | 作用 |
| --- | --- | --- |
| `V001__initial_schema.sql` | 已有 | 创建 12 张业务表、主键、唯一键和普通索引，无物理外键 |
| `V002__seed_bootstrap.sql` | 已有 | 幂等插入 `admin`、`researcher-li` 两个用户和 `paper-agent` Agent 目录项 |
| `V003__benchmark_run_coordination.sql` | 本批新增（待实施） | 给 `benchmark_runs` 加 6 个运行协调列和 2 个索引（下面用「V003 新增」标出） |

### benchmark_runs（评测运行，本批接入写入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，运行 ID（如 `RUN-8f3c2a91d4e5`） |
| agent_key | VARCHAR(64) NOT NULL | 被测 Agent 键，服务端从发布记录提取，逻辑指向 agents.agent_key |
| agent_release_id | VARCHAR(64) NULL | 正式发布版本 ID，逻辑指向 agent_releases.id |
| candidate_version | VARCHAR(64) NULL | RSI 候选版本，与 agent_release_id 二选一；本批普通运行为 NULL |
| rsi_experiment_id | VARCHAR(64) NULL | 所属 RSI 实验 ID，本批普通运行为 NULL |
| rsi_round_no | INT UNSIGNED NULL | 所属 RSI 轮次号，本批普通运行为 NULL |
| run_purpose | VARCHAR(24) NOT NULL | 运行用途，本批固定写 REGRESSION（预留 RSI_TRAIN、RSI_VAL、RSI_TEST） |
| suite_id | VARCHAR(64) NOT NULL | 冻结评测集版本 ID，逻辑指向 benchmark_suites.id |
| model_deployment_id | VARCHAR(64) NOT NULL | 目标模型部署 ID，逻辑指向 model_deployments.id |
| corpus_rev | VARCHAR(128) NOT NULL | 运行时冻结语料修订，与评测集一致 |
| runtime_profile_digest | VARCHAR(64) NOT NULL | 归一化 runtimeProfile 的 SHA-256（64 位十六进制） |
| evaluator_version | VARCHAR(64) NOT NULL | 评分器版本，本批为 rules-v1 |
| frozen_manifest_json | JSON NOT NULL | 冻结的评测清单快照，创建后任何接口不得 UPDATE |
| status | VARCHAR(24) NOT NULL | 运行状态：QUEUED、RUNNING、REVIEW_REQUIRED、COMPLETED、CANCELLING、CANCELLED、FAILED |
| created_by | VARCHAR(64) NOT NULL | 发起人 ID，逻辑指向 users.id |
| rerun_of_run_id | VARCHAR(64) NULL | 复跑来源运行 ID，逻辑指向 benchmark_runs.id |
| epoch | BIGINT UNSIGNED NOT NULL DEFAULT 1 | **V003 新增**：当前执行代次，每次新租约持有递增 |
| attempt | INT UNSIGNED NOT NULL DEFAULT 0 | **V003 新增**：累计领取尝试次数，上限默认 maxAttempts=3 |
| lease_owner | VARCHAR(128) NULL | **V003 新增**：当前租约持有的 workerId |
| lease_expires_at | DATETIME(6) NULL | **V003 新增**：当前租约到期时间（UTC） |
| idempotency_key | VARCHAR(128) NULL | **V003 新增**：创建运行的幂等键 |
| request_digest | CHAR(64) NULL | **V003 新增**：规范化创建请求（不含幂等键）的 SHA-256 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| started_at | DATETIME(6) NULL | 首次被领取执行的时间 |
| finished_at | DATETIME(6) NULL | 进入 COMPLETED、CANCELLED、FAILED 的时间（REVIEW_REQUIRED 未写完） |
| updated_at | DATETIME(6) NOT NULL | 最近更新时间（取消兜底超时以它为依据） |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

索引：

- 主键 `(id)`；
- 原有 `idx_benchmark_runs_scope (agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version, created_at)`；
- 原有 `idx_benchmark_runs_rsi (rsi_experiment_id, rsi_round_no, run_purpose)`；
- 原有 `idx_benchmark_runs_status (status)`；
- **V003 新增唯一约束** `uk_benchmark_runs_creator_idem (created_by, idempotency_key)`：MySQL 唯一索引允许多个 `NULL`，所以没传幂等键的运行互不冲突；传了幂等键的同一发起人不能插两行同键。
- **V003 新增普通索引** `idx_benchmark_runs_lease (status, lease_expires_at)`：供 Worker `claim` 和平台扫描过期租约、超时 `CANCELLING` 使用。

字段补充说明：

- `finished_at` 在 `COMPLETED`、`CANCELLED`、`FAILED` 时写入；进入 `REVIEW_REQUIRED` 时**不写**（人工复核还没全部结束），等复核清零转 `COMPLETED` 时再写 `finished_at`。
- 取消兜底超时的计时基准：运行从 `RUNNING` 改为 `CANCELLING` 时会刷新 `updated_at`（每次心跳续租也会刷新 `updated_at`）。所以扫描超时 `CANCELLING` 的条件除了看 `updated_at`，更稳妥的条件是看 `lease_expires_at`（若租约已过期且状态为 `CANCELLING`，直接判超时收尾；或记录 `lease_expires_at` 原值不被取消后的心跳无限拉长——规定：进入 `CANCELLING` 后心跳**不再延长租约超过当前剩余时间**，只返回 `CANCELLING` 状态，这样 `lease_expires_at` 天然成为取消截止上限，到点未完成自动 `CANCELLED`）。本设计采用后一条规则：**`CANCELLING` 状态不再续长租约，以 `lease_expires_at` 作为兜底截止时刻**；若取消时原租约为空则设 `now + 30s`。这样超时判断非常干净。

### benchmark_results（逐例结果，本批接入写入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，结果 ID，API 里作为 `resultId`（如 `res-4b21c8a9`） |
| run_id | VARCHAR(64) NOT NULL | 所属运行 ID，逻辑指向 benchmark_runs.id |
| case_id | VARCHAR(64) NOT NULL | 用例版本 ID（如 `C-1001@v1`），逻辑指向 benchmark_cases.id |
| verdict | VARCHAR(24) NOT NULL | 当前最终判定：NOT_RUN、PASSED、FAILED、PENDING_REVIEW、INFRA_ERROR |
| auto_verdict | VARCHAR(24) NOT NULL | 自动规则首次判定，初始 NOT_RUN，判分后写入判定值；人工复核不改此列 |
| score | DECIMAL(6,4) NULL | 规则得分参考值（如硬规则全过 1.0、失败 0.0，PENDING_REVIEW 给部分分或 NULL），不参与通过率计算 |
| duration_ms | INT UNSIGNED NULL | 单题端到端耗时（含沙箱执行），毫秒 |
| reason | TEXT NULL | 规则判定理由或基础设施异常说明（复核不覆盖此列） |
| evidence_json | JSON NULL | 结构化证据数组，元素含 evidenceId、type、summary、locator 和可选 objectKey/sha256/sizeBytes |
| reviewed_by | VARCHAR(64) NULL | 人工复核人，逻辑指向 users.id；NULL 表示未经人工复核 |
| reviewed_at | DATETIME(6) NULL | 人工复核时间；非 NULL 后 Worker 不得再覆盖本行 |
| review_note | VARCHAR(1000) NULL | 复核理由，必填非空 |
| created_at | DATETIME(6) NOT NULL | 预生成该行的时间（运行创建时间） |
| updated_at | DATETIME(6) NOT NULL | 最近判定或复核时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(run_id, case_id)`（保证一个运行 × 一道用例版本只有一行结果）；索引 `(verdict)`。运行详情按 `case_id` 查出全部结果后，由后端按冻结清单里的 `case_ids` 顺序重排，保证表格顺序跟试卷题号一致。

`evidence_json` 里一个元素的完整例子：

```json
{
  "evidenceId": "ev-02",
  "type": "RULE_TRACE",
  "summary": "规则 C3 引用定位：期望命中表 2，实际回答给出「表 2」，在固定语料修订中定位存在",
  "locator": "rubric.rules[0]",
  "content": "匹配详情：paperSlug=... 表2 存在；未执行外部网络请求"
}
```

派生指标的 SQL 计算口径（全部过滤 `deleted_at IS NULL`）：

- `totalCount`：`COUNT(*)`
- `executedCount`：`SUM(verdict <> 'NOT_RUN')`
- `decidableCount`：`SUM(verdict IN ('PASSED', 'FAILED'))`
- `passRate`：`decidableCount > 0 ? PASSED / decidableCount : null`
- `coverageRate`：`totalCount > 0 ? decidableCount / totalCount : null`
- `outcomeCounts`：按 `verdict` 做 `GROUP BY verdict` 后在 Java 侧补齐五个键（没出现的键补 `0`），保证五键永远齐全。

### model_deployments（表结构不变，指纹与校验语义修订）

表字段和索引完全沿用 01（`id`、`display_name`、`provider`、`model_id`、`model_mode`、`revision_label`、`revision_status`、`fingerprint`、JSON 参数与端点策略、`enabled` 和三审计列），不做数据库结构变更。变的是写入和返回规则：

1. `fingerprint` 列（对应 API 的 `modelFingerprint`）在 `UNPINNED` 时也写入非空 64 位 SHA-256，规范化输入为 `{ modelMode, provider, modelId, revisionLabel, parameters, endpointPolicy }`（示例见 6.4 节的规范化键集合）。
2. `revision_status` 仍按是否有可确认的修订/权重标签写 `PINNED` 或 `UNPINNED`，用来提示「模型权重能不能复现」，和 `fingerprint` 表示的「配置内容是什么」各司其职。
3. `endpoint_policy` JSON 里的 `baseUrl` 入库前校验协议（`http`/`https`）和主机白名单。
4. 查询接口在原有字段外补 `modelDeploymentId`（同 `id`）、解析后的 `parameters` 和 `endpointPolicy` 对象，以及 `UNPINNED` 时的 `unpinnedWarning`。

### benchmark_baselines（本批只读预留，不写入）

表结构沿用 01（主键五元组 `agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version` + `run_id` + 审计字段）。**本批没有任何接口往这张表插数据**，因为设置基线、基线对照属于 R17/R18。保留这张表的字段说明在这里，是为了让读设计的人明白：`comparisonScopeKey` 对应的五个维度正好和这张表的主键五列一一对应，R17 将来做基线存储时直接按这五元组 `INSERT ... ON DUPLICATE KEY UPDATE` 即可，不用回头改 `benchmark_runs` 的作用域结构。

### S3 对象布局（对象存桶里，不建数据库表）

默认桶名：`paper-agent-evidence`（可用 `S3_BUCKET` 环境变量覆盖）。所有本批产生的对象都放在约定前缀下，方便以后按运行排查和清理：

| 对象类型 | key 规则 | 说明 |
| --- | --- | --- |
| Agent 回答全文 | `evidence/runs/{runId}/{caseId}/{evidenceId}-answer.txt` | UTF-8 纯文本，`content-type` 为 `text/plain; charset=utf-8` |
| TASK 产物文件 | `evidence/runs/{runId}/{caseId}/{evidenceId}-artifact-{safeFileName}` | 文件名做白名单清洗（去掉路径分隔符与控制字符） |
| 沙箱运行日志包 | `evidence/runs/{runId}/{caseId}/{evidenceId}-sandbox.log.gz` | 标准输出、标准错误和受控执行摘要的归档（gzip） |
| 归因与规则摘要 | 不单独传 S3 | 体积很小，直接内联写在 `evidence_json` 对应元素的 `content` 或 `summary` 字段里 |

`objectKey` 只由 Worker 按上面的模板生成，**API 不接受调用方传任意 `objectKey` 去 S3 下载**（证据接口先查数据库该行 `evidence_json` 里登记的 `objectKey`，防目录穿越和跨桶读文件）。首期历史证据不自动过期删除（SRS 要求历史可追溯）；将来磁盘不够时再由运维按 `evidence/runs/{老runId}/` 前缀在明确备份后清理。

## 10. 安全设计

管理接口沿用 01 的底线：`/api/v1/admin/**`（包括新增的 `/benchmark-runs`）全部经过 `AdminAuthorizationInterceptor`。`paper-agent.security.dev-header-auth-enabled=false` 时直接回 `401 UNAUTHENTICATED`；显式开启后要求 `X-Paper-Agent-User` 非空且 `X-Paper-Agent-Role=ADMIN`。浏览器请求 `/paper-agent-platform/*` 时，Host 代理先做 `connection.requestRejection` 检查，只转发 `accept`、`content-type` 和自己配置的身份头——浏览器自己塞的 `Cookie`、`Authorization` 或伪造的 `X-Paper-Agent-Role` 都到不了平台。代理白名单增加 `/benchmark-runs` 后，匹配规则要求精确等于该前缀或以 `/benchmark-runs/` 开头，并在拼接后端 URL 前拒绝含 `..`、`\`、`%2e`、`%2f`、`%5c` 等编码或路径穿越片段的 suffix，确保浏览器只能调到 `/api/v1/admin/benchmark-runs...`，碰不到平台其他内部路径。

Worker 内部接口是独立的一道门，不与管理员身份混用。`/internal/v1/executor/**` 只由 `WorkerTokenAuthenticator` 处理，检查 `Authorization: Bearer` 后面的 token 是否与环境变量 `PAPER_AGENT_WORKER_TOKEN` 相等（字符串比较用常量时间比较 `MessageDigest.isEqual`，避免时序侧信道）。`PAPER_AGENT_WORKER_TOKEN` 为空或占位默认值时，内部接口一律拒绝（返回 `503` 或 `404` 并记错误日志提示未配置令牌），绝不允许「没配 token 就放行」。反方向也卡死：拿着有效 Worker Token 去调 `/api/v1/admin/**` 时，`AdminAuthorizer` 不认识它，同样返回 `401` 或 `403`。Worker Token 只存在于平台和 Worker 容器的环境变量里，不进数据库、不进 `frozen_manifest_json`、不进日志（打请求日志时过滤 `Authorization` 头），也绝不注入沙箱容器的环境变量。

沙箱内部对 Worker、平台和凭据是完全不可见的，靠的是网络和容器配置双层硬隔离，而不是指望沙箱里的代码自觉：

- **网络层**：沙箱只接入 `internal: true` 的 `sandbox-net`。该网络没有默认外网网关，沙箱主动 `curl` 公网 IP 或域名失败；沙箱也不在 `platform-net` 里，因此解析不到 `mysql`、`redis`、`s3`、`platform-app` 这些 Compose 服务名，即使猜中 IP 也不在一条二层网络上。沙箱没有任何 `-p` 端口映射，外部也连不进沙箱里的临时服务。
- **模型通道层**：沙箱能访问的只有 `model-relay`。`channelToken` 按单次沙箱执行生成（至少 128 位随机熵，例如 32 字节随机数的 Base64url），绑定 `runId`/`executionId`、`epoch` 和到期时间；沙箱退出、取消或租约失效时立刻吊销。relay 只接受冻结快照里的模型名，强制用冻结 `parameters`（如 `temperature=0`）覆盖生成参数，沙箱没法靠改参数刷高分。relay 访问上游的 `baseUrl` 只取数据库快照里的值，且必须过 scheme 和主机白名单，阻断 `file://`、`gopher://`、内网任意 IP 扫描和 `169.254.169.254` 云元数据地址（防 SSRF）。

容器本身的加固参数一项都不能省：根文件系统 `--read-only`，可写空间只有本次执行专属的命名卷 `/workspace/run` 和限额 256 MB 的 `noexec` `/tmp`；语料 `/workspace/wiki/read` 以 `readonly` bind mount，且挂载前校验宿主快照目录确实存在并算过/核对清单；`--user 10001:10001` 非 root 运行；`--cap-drop=ALL` 去掉全部 Linux capability；`--security-opt=no-new-privileges:true` 禁止提权；`--pids-limit 512` 防 fork 炸弹；`--memory` 与 `--memory-swap` 设成相等，防止容器靠吃 swap 绕过内存限额把 WSL 拖死；**绝不挂载 `/var/run/docker.sock`、宿主用户主目录、SSH 密钥或 Docker 配置目录进沙箱**。沙箱内的 DSH profile 禁用通用 Shell 工具、禁用运行时插件安装、禁用联网工具并关闭非必要遥测。

语料路径与证据访问也有明确的边界检查：

- `corpusRev` 必须匹配 `^[A-Za-z0-9._-]{1,128}$`，出现 `/`、`..`、反斜杠或空字符串直接拒绝，拼路径时还会校验解析后的绝对路径确实位于配置的语料根目录之下（防符号链接逃逸到 `/etc` 之类的目录——挂载前用 `realpath` 或 Java `toRealPath()` 验证父目录归属，且快照目录内不跟随指向外部的符号链接，或在准备快照时剔除指向外部的链接）。
- 证据读取接口 `GET .../evidence/{evidenceId}` 必须同时匹配路径上的 `runId`、`resultId` 和该结果 `evidence_json` 中登记的 `evidenceId`，三者任一不符返回 `404`。从 S3 取回的文本用 `<pre>` 纯文本渲染，文件下载强制 `Content-Disposition: attachment` 或安全的 `text/plain`，防止产物里藏 HTML/JS 在管理员浏览器里执行（存储型 XSS）。

防误伤同机其他容器是一条运维红线。WSL 的 Docker 上还跑着 `grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis`。本项目所有 Compose 操作必须带项目名 `paper-agent-bench`（Compose 文件里也写 `name: paper-agent-bench` 双保险）。Worker 回收沙箱和孤儿清理时，必须同时满足：容器标签含 `paper-agent.sandbox=true` 且标签里的 `execution-id`/`epoch` 对应已被确认不再活跃的本地任务；**代码里禁止出现 `docker system prune`、`docker container prune`、`docker volume prune` 或无标签过滤的批量删除调用**。自动化测试里加一条专门断言：在同机另起一个不带本项目标签的对照容器，跑完全部清理流程后该对照容器仍在运行。

数据与凭据管理方面：仓库里只提交 `deploy/compose/.env.example`（示例占位值），真实的 `.env` 放进 `.gitignore`；`V003` 迁移只加列和索引，不写入密码、token 或密钥。平台与 Worker 的 `application/problem+json` 错误响应统一只含 `status`、`code`、`title`、`detail`、`requestId`，不返回 SQL 异常原文或 Java 堆栈。服务端日志记录 `runId`、`caseId`、`epoch`、状态码、耗时、Token 用量和错误类型，不打印模型 API Key、S3 Secret、Worker Token，也不把整段模型对话正文刷到 info 日志里。正式上线前必须按 R08 关掉 `PAPER_AGENT_DEV_HEADER_AUTH` 并接入真实登录和 CSRF，否则任何能访问 DSH 本机端口的人都能以管理员身份发起评测。

## 11. 性能设计

本批还没实施也没做过压测。下面写的是**内存预算、代码里的硬限制和验收时要实测的指标**，不是已经跑出来的性能承诺。参考硬件是 WSL 当前分配到的约 `15.6 GiB` 内存、14 核 CPU（对应基准机 i9-12900H / 16 GB），并且同一台机器上还有 `grokcli-2api*` 等外部容器在占一部分内存。

**各服务的内存预算（Compose 默认上限，为沙箱留空间）：**

| 服务 / 部分 | 建议内存上限（`mem_limit` / 配置） | 估算依据 |
| --- | --- | --- |
| `platform-app` | 容器上限 `1024 MiB`，JVM `-Xmx768m` | Spring Boot + JDBC + 列表序列化足够，预留非堆与线程栈空间 |
| `mysql` | 容器上限 `1024 MiB`，`innodb_buffer_pool_size=256M` | 首期数据量小（百级用例、千级运行行），不需要默认 128M+ 的大缓冲池或额外大连接缓存，预留连接开销 |
| `redis` | 容器上限 `256 MiB`，`maxmemory 128mb` | 只存通知/短缓存，数据极少 |
| `s3`（MinIO） | 容器上限 `512 MiB` | 存小批量证据文本/日志/产物足够 |
| `benchmark-worker` | 容器上限 `768 MiB`，JVM `-Xmx384m`（若用 JVM） | Worker 只调度沙箱和读产物/判分，大日志流式上传不整文件常驻内存 |
| 其他系统与 `grokcli-2api*` 预留 | 至少 `2 GiB` 余量 | 保证 WSL 本身和其他容器不 OOM |
| 沙箱容器 | 默认每个 `4096 MiB`，`maxConcurrentSandboxes=2` → 峰值 `8 GiB` | 上面加起来约 `4.8 GiB + 2 GiB`，`4.8 + 8 = 12.8 GiB` 仍在 `15.6 GiB` 内；若把单个沙箱调到 `8192 MiB`，并发槽必须降为 `1` |

**接口与数据库的硬限制：**

- 运行列表接口分页 `limit` 默认 `50`、最大 `200`，SQL 用 `(created_at, id)` 游标条件而不是深 `OFFSET`。**列表 SQL 明确不 SELECT `frozen_manifest_json`**——一条冻结清单连同几十道题的快照可能有几十到几百 KB，列表每次轮询都把这列拖出来纯属浪费带宽和数据库 IO。列表只查运行主表字段加一条 `GROUP BY verdict` 的计数聚合（用 `LEFT JOIN benchmark_results` 按 `run_id` 聚合，`GROUP BY` 在数据库里完成，不把 N×M 行拉到 Java 里数）。`WHERE` 条件命中 `status`、`(agent_key, suite_id, model_deployment_id, ...)` 或主键，配合 `(created_at, id)` 排序。
- 运行详情接口支持 `?includeResults=false`：轮询概要时只查运行行 + 一次五态 `GROUP BY` 聚合（走 `benchmark_results` 的 `UNIQUE(run_id, case_id)` 索引最左前缀 `run_id`），不查 `evidence_json` 大字段。用户点开详情时才拉全量 `caseResults`（含 `evidence` 摘要数组，但不从 S3 拉原文——原文要点「查看证据」按钮才按需请求）。
- Worker 领取运行走 `idx_benchmark_runs_lease (status, lease_expires_at)`，扫描范围只有 `QUEUED` 和过期 `RUNNING` 的小集合；结果回写每条用例都是主键/唯一键 `(run_id, case_id)` 的点更新，事务短小，和前台查询用例列表互不影响。
- 平台数据库连接池大小有限制（如 HikariCP `maximum-pool-size=20`），避免并发查询和内部接口回写把 MySQL 连接打满。默认 `MySQL max_connections` 保持足够（如 `150`），只有平台和测试连接使用。

**沙箱吞吐的预期与实测项：**

一次单题执行耗时大致是四段相加：`T_total ≈ T_容器启动 + T_DSH初始化与Bundle加载 + T_模型推理与工具循环 + T_判分与S3上传`。其中容器启动和卷挂载通常在秒级，模型推理（尤其真实本地模型逐 token 生成）是大头，且随题目要求输出长度变化很大。所以不能拿测试桩「秒回」的耗时去承诺真实模型的评测速度，验收报告里必须注明本次用的是测试桩还是真实模型端点、模型快照 ID 是什么。

本批验收时需要在真实 Compose + MySQL 8.4 环境里实测并记录下面这组指标（现在留待填）：

| 指标 | 测量方法 | 目标 / 判据 | 实测结果（待填） |
| --- | --- | --- | --- |
| 平台健康与业务查询 P95（评测进行中） | 并行跑至少 2 个沙箱时，20 并发客户端持续 60 秒请求 `/benchmark-runs?limit=50`、`/benchmark-cases?limit=50` | P95 ≤ `1s`，`5xx = 0`（对照 SRS 7.1） | 待填 |
| 轻量轮询详情 P95 | `GET /benchmark-runs/{id}?includeResults=false` 在上述负载下 | P95 ≤ `500ms` | 待填 |
| Redis 停机降级 | `stop redis` 60 秒期间持续业务查询与提交，并观察 Worker 领活 | 平台业务 `5xx = 0`，Worker 通过轮询仍能领到并完成任务 | 待填 |
| Worker 失联恢复时间 | `RUNNING` 后 `kill -9` Worker，再启动新 Worker | 剩余 `NOT_RUN` 题在不超过 `leaseSeconds + 2 × 轮询间隔`（默认约 66 秒内）被接手继续推进；旧代次迟到写入 `100%` 被 `409` 拒 | 待填 |
| 取消响应时间 | 运行中调用 `cancel` 到进入 `CANCELLED` | 正常有 Worker 响应时 ≤ `20s`（含沙箱停止宽限），无 Worker 响应时 ≤ `leaseSeconds`（兜底） | 待填 |
| 沙箱隔离与清理 | 跑完 10 次混合终态执行（成功/失败/超时/OOM）后查标签容器与临时卷 | 残留 `paper-agent.sandbox=true` 容器与本次临时卷数量为 `0`；外部对照容器 100% 未受影响 | 待填 |
| 语料与结果一致性 | 跑完一次运行后重读 `frozen_manifest_json` 哈希，重启 `platform-app` 再查结果 | 清单哈希与创建时一致；重启前后计数、逐例判定与证据引用 100% 一致 | 待填 |

前端本身的性能开销很小：列表固定拉一页（`limit=50`），轮询间隔 3 秒且没有非终态运行就停掉；详情里证据原文不预加载，几十到一两百行 `caseResults` 表格直接渲染没有压力。如果将来一个评测集到 1000 题以上，`caseResults` 再加分页或虚拟滚动，首期评测集规模在几十到一百多题（参考 `docs/bench` 的 164 题规划），一次性渲染逐题行是够用的。
