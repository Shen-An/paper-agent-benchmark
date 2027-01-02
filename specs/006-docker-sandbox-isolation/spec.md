# Feature Specification · Docker 沙箱隔离与受控执行底座

**Feature Directory** `specs/006-docker-sandbox-isolation`

**Created** 2026-12-24

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R03`（阶段 2 核心，对应父任务 `1.4`）

**关联阅读** 人类友好阅读版：[评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版）](../../docs/requirements/EVAL_RUN_AND_MYSQL_SPEC_human_readable.md)；前置协作：模型受控通道与快照契约见 [specs/007-model-deployment-scope/spec.md](../007-model-deployment-scope/spec.md)，上层运行编排见 [specs/008-benchmark-run-execution/spec.md](../008-benchmark-run-execution/spec.md)

## 1. 背景

平台已经能在数据库里管理已审核用例和冻结评测集，但「让论文 Agent 在一个安全、可复现的容器里真正做题」还没有物理底座。论文 Agent 会加载工具与 Skill、读写工作文件、调用模型端点；如果在宿主机或普通 Docker 默认网络上直接跑，会出现四个致命问题：改掉共享知识库导致后续考试失真、并发运行互相覆盖 `DSH_HOME` 与工作文件、沙箱直连外网泄露题目或拉取 cutoff 之后的资料、一个跑飞的容器吃光 CPU/内存拖垮线上平台。

本小需求交付可独立验收的 **Docker 沙箱隔离与单容器执行能力**：给定一份样例冻结执行描述（不依赖平台 `benchmark-runs` 接口也能单独测），拉起受限 Linux 容器运行锁定版 DSH（`0.2.2-rc.5`）与论文 Agent Bundle，验证语料只读、禁止直接外网但可经受控模型通道调用模型、资源与超时限额、并发目录隔离、故障与孤儿容器清理。008 将把这套能力接入完整的云端运行状态机。

## 2. 范围

### 2.1 本批交付

- **固定沙箱运行镜像**：提供构建/获取云端评测沙箱镜像的定义，镜像内包含：
  - 满足 DSH `0.2.2-rc.5` 要求锁定版本的运行时（Node `>=24.9.0` 及所需依赖），与 `design.md` 锁定的 DSH 版本一致；
  - 论文 Agent Bundle 运行所需内容：由 `services/agents/paper-agent/` 的 `AGENTS.md` 与 `.dsh/skills/` 生成的 `plugins/paper-instructions/`（或等价标准 Bundle 安装方式），在沙箱启动时按发布/样例清单指定的版本就位；
  - 非 root 运行用户（默认 `UID 10001`），禁止以 root 在沙箱内执行业务进程；
  - 镜像构建后记录镜像 digest（`sha256:...`），供冻结清单与 `agent_releases.eval_image_digest` 比对。
- **沙箱执行器模块（Sandbox Runner）**：供 Worker（008）调用、也可被 R03 自身集成测试直接调用的执行接口。输入为一次单用例或单批次沙箱执行请求，至少包含：`executionId`（或 `runId`）、`epoch`、用例输入快照、`corpusRev`、只读语料快照宿主路径解析结果、`evalImageDigest`、`runtimeProfile`（含 `cpus`、`memoryMb`、`wallTimeoutSeconds` 等）、受控模型通道地址与本次执行专用的 `channelToken`。输出包含：沙箱终态（正常退出/非零退出/超时/OOM/启动失败）、退出码、耗时、标准输出与标准错误归档、工作目录中产生的产物文件引用，以及实际加载的 DSH 版本、镜像 digest、挂载的语料修订。
- **只读语料快照解析与挂载**：
  - `corpusRev` 只允许匹配 `^[A-Za-z0-9._-]{1,128}$`，拒绝 `..`、路径分隔符、控制字符；不合法时在启动容器前直接拒绝；
  - 执行器通过受控配置（如 `CORPUS_STORE_DIR` 指向本机/服务器冻结语料根目录）将 `corpusRev` 解析为宿主机快照目录 `<corpusStore>/<corpusRev>/wiki`（或配置明确的等价映射）；目录必须已存在且非空（含预期入口文件或冻结清单校验），找不到对应快照时**拒绝启动沙箱**，返回明确的语料快照缺失错误，**绝不回退挂载当前仓库工作目录或最新 checkout**；
  - 挂载方式：只读 bind mount 到沙箱固定路径 `/workspace/wiki/read`（`ro`）；沙箱内不存在其他宿主机目录的挂载，尤其不挂载宿主用户主目录、SSH 密钥、Docker socket（`/var/run/docker.sock`）或其他运行的目录。
- **文件系统隔离**：
  - 沙箱根文件系统默认只读（`read-only`），仅挂载本次执行专属的独立可写目录（如 `/workspace/run`）以及 `/tmp` 临时内存盘（限额大小、`noexec`/`nosuid`）；
  - 每次执行分配独立的 `DSH_HOME`（位于本次执行可写目录内），严禁两个执行共享同一个 `DSH_HOME` 或 `~/.dsh`；
  - 单用例产物写入本次执行专属产物子目录（如 `/workspace/run/artifacts/<caseId>`），退出前由执行器收集归档后清理。
- **网络隔离与受控模型通道接入**（双网络拓扑）：
  - 评测沙箱**只**接入专用 Docker 网络（如 `sandbox-net`，创建时 `internal: true`，无默认外网网关/NAT 出口），不接入平台 MySQL/Redis/S3/API 所在的内部网络，也不使用默认 bridge 网络；
  - 沙箱内禁止直接访问公网（IPv4/IPv6 外网地址、外部域名解析外网服务均不可达），也禁止访问平台 MySQL、Redis、S3 与平台管理/内部 API 的地址；
  - 沙箱内 DSH 的模型请求地址（OpenAI 兼容 `baseUrl`）配置为执行器提供的受控模型通道地址（如 `http://model-relay:8317/v1`，具体端口可在 plan 固定），凭据为本次执行下发的短期 `channelToken`；受控模型通道的具体契约（模型锁定、生成参数锁定、归因返回）见 007；
  - 沙箱本身不监听任何对外发布端口（`ports` 映射为空），不与宿主机端口冲突。
- **受控 DSH 运行 profile**：
  - 沙箱内以非交互、指定会话隔离的方式驱动 DSH（Python SDK 或锁定 CLI/headless 入口，具体在 plan 固定并锁定依赖），加载指定 Agent Bundle 与工具白名单；
  - 沙箱内禁用通用 Shell 工具、禁止运行时安装插件、禁止联网检索/联网工具、关闭非必要遥测（如 `session-log-deepseek`）与默认反馈上传（对齐 SRS `FR-M4-02` 及 §343 的安全约束）；
  - 检索只针对本次挂载的 `/workspace/wiki/read` 冻结快照（本地只读文件检索或绑定该快照的只读检索工具），不支持跨快照查询。
- **资源限额与超时**：
  - 每次沙箱启动显式设置：CPU 限额 `--cpus`（默认 `4.0`，上限对齐题库算力约束不超过 `4.0`，除非清单另有更低值）、内存限额（`memoryMb`，默认 `4096`，单沙箱上限 `8192`）、`memory-swap` 与内存限额一致（禁止用 swap 绕过内存上限）、PID 限额（`--pids-limit`，默认 `512`）；
  - 安全选项：`--cap-drop=ALL`、`--security-opt=no-new-privileges`；
  - 墙钟超时按 `wallTimeoutSeconds` 执行（支持按题型 `300`/`600`/`900` 秒配置，默认 `600` 秒）；超时后先优雅终止、宽限期（默认 `10` 秒）后强制 `docker kill`，并将该次执行标记为超时终态；
  - 并发槽位可配置：默认单执行器同时运行的沙箱数 `maxConcurrentSandboxes=2`（考虑 16 GiB 基准宿主机内存，若每个沙箱配 8 GiB 应把并发调为 1；运行时按 `min(配置上限, 宿主机可用资源估算)` 保守调度或严格按配置并发数上限排队）。
- **故障隔离与清理**：
  - 单次执行无论以成功、非零退出、超时、OOM、取消还是执行器异常结束，都必须回收该次沙箱容器（`--rm` 等价或显式 `rm -f`）并清理本次临时可写工作目录（在证据与日志已归档到调用方之后）；
  - 每个沙箱容器打标签：`paper-agent.sandbox=true`、`paper-agent.execution-id=<executionId>`、`paper-agent.epoch=<epoch>`（008 接入后另带 `paper-agent.run-id=<runId>`）；
  - 执行器启动时及周期性巡检时，只扫描带 `paper-agent.sandbox=true` 标签的孤儿容器：对不属于任何活跃执行记录（或代次已过期）的容器执行停止与删除，防止 Worker/宿主重启后残留容器永久占用 CPU/内存。孤儿清理条件必须同时匹配项目专属标签与执行标识，**严禁按镜像名模糊匹配、严禁调用 `docker container prune` / `docker system prune` 等全局清理命令**，绝不触碰同一 Docker 守护进程上其他项目的容器（如同机正在运行的 `grokcli-2api*`）与命名卷；
  - 清理失败时输出带 `executionId` 的错误日志并重试，不得静默吞掉；提供查询当前残留沙箱数量的自检方法供验收使用。

### 2.2 本批暂不包含

- 平台 `benchmark_runs` 提交、Worker 领取、租约回写与 MySQL 状态机（008 / R16）。
- LLM-as-Judge 判分或完整规则判分引擎（本批沙箱只负责「把 DSH 跑起来并返回原始回答/产物/日志/退出状态」，判分在 008 按确定性规则完成）。
- RSI 候选生成与候选 Bundle 动态打包（R05/R06）；但沙箱接口设计上接受「指定 Bundle 内容/摘要 + 镜像 digest」，为未来 RSI 候选复用同一沙箱预留入参位置，且本批支持传入本地冻结候选 Bundle 目录运行。
- 知识库在线导入与多库管理 API（R10）；本批只消费已按固定修订准备好并可通过 `corpusRev` 定位的本地快照目录（验收可直接使用 `vendor/transferattack-wiki.lock.json` 固定 commit `706a2d470bbd97b020012b603d1b82994de0d2ca` 检出的只读副本或专用测试快照）。
- I-T 时间外推题库 cutoff 索引裁剪与禁名令出题治理（`docs/bench` 题库侧职责）；本批保证「只挂载清单指定快照目录」这一物理边界，配合后续题库按 cutoff 准备的独立快照目录即可满足物理隔离。
- 平台模型网关（`/api/v1/model-gateway/**`）与配额/熔断（阶段 6 / R22）。

## 3. 样例冻结执行描述（用于 R03 独立验收）

R03 不依赖 R16 数据库接口，使用如下逻辑字段的样例 JSON（字段名可在 plan 固定为不可变 record，但语义不得删减）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `executionId` | 是 | 本次执行唯一标识（字符串） |
| `epoch` | 是 | 执行代次正整数（首次为 1） |
| `agentBundle` | 是 | `{ sourceRef 或 bundleDir, bundleDigest }`；样例可用本地构建的论文 Bundle |
| `evalImageDigest` | 是 | 沙箱镜像摘要（`sha256:...`）或本地已构建镜像 ID 加摘要记录；与本地实际运行镜像不一致时拒绝启动 |
| `corpusRev` | 是 | 冻结语料修订标识（安全字符串） |
| `dshVersion` | 是 | 固定 `0.2.2-rc.5` |
| `model` | 是 | `{ modelDeploymentId, channelEndpoint, channelToken, modelProvider, modelId }`（通道与令牌由 007 端口/通道或测试通道发放） |
| `runtime` | 是 | `{ cpus, memoryMb, wallTimeoutSeconds, dshHomeSubdir, toolPolicy: "restricted-tools-v1" }` |
| `input` | 是 | `{ caseId, caseType: "QA"\|"CITATION_CHECK"\|"TASK", prompt, expectation, rubric, sourceRefs }`（用例快照原样传入） |

## 4. 功能需求与验收

- **FR-001 真实 DSH 沙箱执行**：给定合法样例冻结执行描述与可用的受控模型通道，沙箱内实际启动 DSH `0.2.2-rc.5` 并加载论文 Agent Bundle 运行一道 `QA` 用例；返回结果包含非空 Agent 输出、实际 DSH 版本、镜像 digest、语料修订和耗时，而不只是执行一段硬编码 `echo` 脚本。自动化无 GPU 环境下允许模型通道上游指向 OpenAI 兼容测试桩，但沙箱内 DSH 的会话循环与 Skill/指令加载必须真实发生（可通过 DSH 会话记录或执行日志验证）。
- **FR-002 语料只读**：挂载后 `/workspace/wiki/read` 可读、内容 SHA-256 与宿主快照目录一致；在沙箱内尝试新建、修改、删除该目录下任意文件均失败（只读文件系统错误）；一次运行结束后宿主快照目录哈希不变。
- **FR-003 文件与凭据边界**：沙箱根文件系统只读；沙箱内访问不到宿主用户目录、`~/.ssh`、`/var/run/docker.sock`、平台数据库配置文件或其他运行的可写目录；`DSH_HOME` 指向本次执行专属目录。
- **FR-004 外网与内部存储双重隔离**：在沙箱内通过测试探针（仅用于隔离自检的受控探针模式，或独立自检容器使用相同沙箱启动参数）尝试：① 直连公网 IP/公网域名（如 `https://example.com`、`https://api.openai.com`）→ 失败（无路由/连接拒绝/超时）；② 连接平台 MySQL（`mysql:3306`）、Redis（`redis:6379`）、S3 与平台 API 内部地址 → 失败（网络不可达）；③ 访问受控模型通道地址并携带有效 `channelToken` → 成功返回模型响应；④ 携带无效/伪造 `channelToken` 或试图在请求中改换其他模型端点 → 被受控通道拒绝（与 007 联合断言）。
- **FR-005 资源限额与超时**：沙箱 `docker inspect` 中 `NanoCpus`、`Memory`、`MemorySwap`、`PidsLimit`、`CapDrop`、`ReadonlyRootfs` 与请求配置一致；构造死循环或超 内存负载用例验证：超限内存被执行环境终止（记 OOM/非零退出）、超时用例在 `wallTimeoutSeconds + 宽限期` 内被强制结束，两者均返回明确终态而非无限挂起。
- **FR-006 并发隔离**：两个沙箱并行执行，各自写入同名文件（如 `answer.md`）和同名会话目录，两边内容互不覆盖；向其中一个沙箱注入崩溃（非零退出或 OOM），另一个沙箱仍正常完成并输出正确结果。
- **FR-007 语料快照缺失与路径穿越拒绝**：传入不存在的 `corpusRev`、`corpusRev="../../etc"` 或带 `/` 的非法修订值时，不创建任何沙箱容器，直接返回参数/依赖错误；传入与本地实际镜像摘要不符的 `evalImageDigest` 时拒绝启动。
- **FR-008 清理与孤儿回收**：正常与异常执行结束后，按执行 ID 过滤的残留容器数为 `0`；模拟 `SIGKILL` 杀掉执行器进程（留下运行中的沙箱孤儿容器）后重启执行器，孤儿容器在约定的巡检周期内被识别并清理完毕。

## 5. 验收场景

### UC-01 冻结样例在沙箱内跑通论文问答

- **Given** 已构建固定版本沙箱镜像、准备好 `vendor/transferattack-wiki.lock.json` 对应修订（或带明确修订号的测试快照）的只读目录，且受控模型通道已就绪（上游为测试桩或本机 `LOCAL_ENDPOINT`），
- **When** 提交一道来自 TransferAttack Wiki 的问答样例执行请求，
- **Then** 沙箱内 DSH 真实启动并加载论文指令/Skill，返回模型回答与执行元数据；回答中的引用定位可在本次只读挂载的 `wiki/read` 中核对；宿主快照目录内容哈希前后不变。

### UC-02 改语料、连外网、连数据库三连拦截

- **Given** 沙箱以正式隔离参数启动，
- **When** 沙箱内依次尝试向 `/workspace/wiki/read` 写入标记文件、请求公网 HTTPS 地址、连接平台 MySQL/Redis 地址，
- **Then** 三项操作全部失败，且宿主语料目录无任何变化，平台 MySQL/Redis 连接日志无来自沙箱网络的连接。

### UC-03 并行两题互不串台、一崩不伤邻

- **Given** 两个并行执行请求 A、B（各自独立 `DSH_HOME` 与可写工作目录），
- **When** A 正常执行并在工作目录写入产物，B 在启动后模拟容器 OOM 或 `exit 137` 异常终止，
- **Then** A 正常完成且产物内容只属于 A 的题目与上下文；B 返回崩溃/OOM 类终态（属于执行环境异常，不等同于模型答错）；B 的容器与临时目录随后被清理，A 不受影响。

### UC-04 超时强杀与限额核实

- **Given** 某执行请求配置 `wallTimeoutSeconds=10`（测试值），容器命令模拟永不退出的循环，
- **When** 执行器启动沙箱并计时，
- **Then** 在不超过 `10 + 宽限期 + 清理裕量`（默认宽限 10 秒）的时间内沙箱被停止并回收，返回超时终态与已收集的部分日志；`docker inspect` 证实该容器在运行期间的 CPU/内存/PID 限额均已生效。

### UC-05 执行器被强杀后的孤儿清理

- **Given** 一个长耗时沙箱正在运行（容器带 `paper-agent.sandbox=true` 标签），
- **When** 对执行器宿主进程发送 `SIGKILL`（容器未被自动回收），随后重新启动执行器并触发孤儿扫描，
- **Then** 重启后新执行器在无对应活跃租约/执行记录的前提下识别该孤儿容器，将其停止并删除；最终按标签查询残留容器数为 `0`。

## 6. 成功标准

- **SC-001**：上述隔离与安全断言（语料只读、根只读、无 Docker socket、无宿主私有目录、禁外网、隔离平台存储网络、CPU/内存/PID 限额）在真实 Docker 守护进程上的自动化集成测试通过率为 `100%`；未通过其中任何一项安全断言不得标记 R03 已验证。
- **SC-002**：并行 2 个沙箱各连续执行 5 次（共 10 次执行），跨执行工作目录串扰与语料污染事件为 `0`。
- **SC-003**：单次沙箱正常退出、非零退出、超时强杀三种终态的容器清理率均为 `100%`；模拟强杀执行器后的孤儿容器在 2 个巡检周期内清理率 `100%`。
- **SC-004**：同一冻结样例在模型测试桩固定回复与相同快照下复跑，沙箱加载的 DSH 版本、镜像 digest、`corpusRev` 与工具策略完全一致，输入相同问题能真实走完 DSH 会话链路。

## 7. 假设、前置与边界说明

- **Docker 环境（WSL 原生，不用 Windows Docker Desktop）**：本规格验收统一在 WSL `Ubuntu-24.04` 内使用其原生运行的 Docker Engine（实测 snap 版 `29.10.0`，`linux/amd64`，cgroup v2，Compose `v5.7.2`，`dockerd` 数据目录 `/var/snap/docker/common/var-lib-docker`）。命令执行前须确保处于 WSL Linux shell（仓库路径 `/home/shenan/github/paper-agent-benchmark`），不得调用 Windows `docker.exe` 或挂载 Windows 盘符路径。
- **snap 版 dockerd 的路径与权限陷阱（本机实测约束）**：
  - snap 版 `dockerd` 拥有独立的挂载命名空间，**不要把 WSL `/tmp/...` 直接 bind mount 给沙箱**（极易挂到 snap 私有 `/tmp` 下的空目录或触发权限拒绝）；
  - 沙箱临时可写工作目录与 `DSH_HOME` **优先使用每次执行独立创建的 Docker 命名卷**（随执行清理一并 `docker volume rm`），其次才考虑已确认 dockerd 可读写的非隐藏宿主目录；
  - 语料只读 bind mount 的源目录必须是 WSL Linux 下 dockerd（含 snap AppArmor `home` 接口约束）可读的绝对路径，避开 `.cache` 等点开头的隐藏目录；建议由执行器配置固定的语料快照根目录（如 `/var/lib/paper-agent-corpora/<corpusRev>/wiki` 或 `$HOME/paper-agent-corpora/<corpusRev>/wiki`），准备快照时先放入该目录再挂载；
  - 因本机 dockerd 直接运行在 WSL VM 内，Worker 若以容器形态运行并挂载 `/var/run/docker.sock` 来启动「兄弟沙箱容器」，则 Worker 传给 dockerd 的任何 bind 路径都是 **WSL 宿主机（VM）路径**，不是 Worker 容器内部路径——这也是本规格推荐沙箱可写卷使用 **Docker 命名卷** 的原因（命名卷天然没有容器内外路径错位问题）。
- **Worker 与 Docker 的权限关系**：只有执行器（Worker 或 R03 Runner）有权访问 Docker API 启动沙箱；沙箱内部永远没有 Docker socket 或 Docker API 访问能力。执行器容器挂载 `/var/run/docker.sock` 时，需通过 `group_add` 配置与 socket 一致的 `docker` 组 GID 使非 root Worker 进程可访问，且**只把 socket 挂载给执行器，绝不挂载进任何沙箱容器**。
- **模型通道解耦与 `127.0.0.1` 语义**：R03 独立测试可以注入一个最小的测试用受控模型通道（只监听 `sandbox-net` 内部地址、校验测试 token、转发到测试桩）完成隔离测试；007 交付正式统一模型端口与受控通道后，008 使用正式通道，R03 的隔离断言保持同样通过。注意：沙箱容器里的 `127.0.0.1` 是沙箱自身，Worker/relay 容器里的 `127.0.0.1` 是容器自身；若模型端点跑在 WSL 宿主机回环（如本机 Ollama/vLLM/测试桩监听 `127.0.0.1:端口`），relay 所在容器须通过 `host.docker.internal:host-gateway`（Docker 20.10+ `extra_hosts` 配置，需确认本地服务同时监听容器网关可达地址或做回环转发，具体在 plan 明确）或显式宿主网关地址访问上游，上游真实地址只对 relay/执行器可见，沙箱只见到 `sandbox-net` 内部 relay 地址。当前 WSL 内 `ollama.service` 为 `inactive`、默认未监听 `11434`，因此自动化验收默认使用 OpenAI 兼容测试桩。
- **沙箱内 CLI 与 Skill 外部依赖**：论文 Bundle 有 81 项 Skill，其中涉及联网检索、LaTeX 编译、远程实验、Overleaf 的工具与脚本在隔离沙箱中本来就无外网或缺凭据，本批只要求论文 Agent 在受控工具集下完成 `QA`/`CITATION_CHECK`/`TASK` 问答与文件类任务；不可用的外部服务按受控工具不可用处理，不得因此给沙箱开外网。
