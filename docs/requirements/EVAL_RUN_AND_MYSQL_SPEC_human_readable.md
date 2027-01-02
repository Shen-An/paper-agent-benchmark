# 评测执行链与真实 MySQL/Compose 联调规格（人类友好阅读版 · v1.0）

> [!NOTE]
> **这份文档写给谁看？**
> 写给参与下一批开发的每一位同学——不管你是后端、插件前端、算法、测试，还是刚加入项目想搞清楚「我们到底在搭一台什么机器」的人。
> 读完全文大约 10–15 分钟，你能弄明白：**这一批到底交付什么、老张（管理员）点一下「开始评测」后系统幕后干了什么、为什么沙箱断了外网还能调用大模型、环境崩了和 Agent 答错了怎么分开、数据到底存在哪、哪 4 个小需求先做哪后做，以及团队已经拍死不能碰的红线。**
>
> **它和工程规格是什么关系？**
> 这份是给人读懂全局、评审口径和边界用的「导读与故事版」。真正拆任务、写代码和逐项验收时，以 OpenSpec 父变更 `paper-agent-benchmark-platform` 的 [拆分表 breakdown.md](../../openspec/changes/paper-agent-benchmark-platform/breakdown.md) 和下面 4 份 Spec Kit `spec.md` 为准；两份内容口径一致，如有文字详略差异，以对应小需求 `spec.md` 的字段与状态码定义为准。

| 人类阅读版（本文）对应章节 | 工程执行规格（Spec Kit `spec.md`） | OpenSpec 子需求 | 一句话交付 |
| --- | --- | --- | --- |
| 第七章 · 005 | [specs/005-mysql-compose-deploy/spec.md](../../specs/005-mysql-compose-deploy/spec.md) | `paper-agent-benchmark-platform / R07`（本批增量） | 平台装进 Docker 镜像，用 Compose 连上真 MySQL 8.4、Redis、S3，迁移老数据不丢行 |
| 第七章 · 006 | [specs/006-docker-sandbox-isolation/spec.md](../../specs/006-docker-sandbox-isolation/spec.md) | `paper-agent-benchmark-platform / R03` | 单人单间的封闭 Docker 考场：只读语料、断外网、限资源、互不串台、用完拆干净 |
| 第七章 · 007 | [specs/007-model-deployment-scope/spec.md](../../specs/007-model-deployment-scope/spec.md) | `paper-agent-benchmark-platform / R23` | 考场专用「模型内线电话」、统一模型端口、配置指纹修正与可比作用域五把锁 |
| 第七章 · 008 | [specs/008-benchmark-run-execution/spec.md](../../specs/008-benchmark-run-execution/spec.md) | `paper-agent-benchmark-platform / R16` | 从维护台真实发起考试、Worker 领活跑沙箱、规则判分存证据、取消/复跑/复核闭环 |

- **编写日期**：2026-12-24
- **所属大需求（OpenSpec 变更）**：`paper-agent-benchmark-platform`（沿用现有父变更，不另起新变更；父需求目标未变，本次是把已登记的子需求细化为可执行规格）
- **执行环境基线**：**WSL `Ubuntu-24.04` 内的 Linux 原生环境**（仓库路径 `/home/shenan/github/paper-agent-benchmark`），**不使用 Windows Docker Desktop、Windows JDK/Maven 或 Windows 路径挂载**。

---

## 一、一分钟看懂：这一批之前卡在哪，做完之后是什么样？

### 现在的真实进度（说人话版）

过去两周（12 月 23 日前后合入 PR #14、#15）我们已经把两件事做扎实了：

1. **插件皮相和骨架立住了**：DSH 里有两个侧栏入口，左边能点「论文工作空间」，管理员能进「Benchmark · 维护台」；主题能跟着亮暗切换。
2. **出题、审题、封卷这条线真的落库了**：维护台里能新建用例、改草稿、提交审核、审核通过或退回，再把审核通过的题打包发布成「冻结评测集」，刷新页面还在。

**但是，考场本身还没盖起来。**

你在维护台点「开始评测」，现在跑的是前端页面内存里的模拟流程——刷新一下就没了；「结果与对照」「反馈」「RSI」页签同理。而且后端到现在为止连接的都是 H2 的「MySQL 兼容模式」（一种存在内存里的测试数据库），还没在真正的 MySQL 8.4 上跑过，更没用 Docker Compose 把平台、数据库、存储和执行器一起编排起来过。

### 这一批做完之后

老张在 DSH 维护台里做完「发卷子」，可以直接点进「评测运行」：

> 选一份**已发布的冻结评测集**、选一个**已签名的 Agent 发布版本**、选一个**已登记的模型部署**，点「开始评测」。
> 过几秒，他能看到进度条从 `0/3` 走到 `3/3`：哪题过了、哪题没过、哪题「环境异常（容器超时/崩了）」、哪题「拿不准待人工看看」，每题都能点开看理由和证据原文。
> 考到一半他不耐烦了点「取消」，已经批完的成绩保留，没考的标「未考」，绝不把没考的题算成「答错」。
> 他想原封不动再考一遍，点「按原配置复跑」，系统复印原来的封卷袋另开一场，两场互不覆盖。
> 有题被判了「待复核」，他在运行详情里看了原文点「复核通过」并写上理由，最后一题复核完，整场考试自动变成「已完成（COMPLETED）」。
> **这时候他把浏览器关掉重开、把平台容器重启一遍，这些运行记录、分数和证据都还在。**

用一句话总结这一批：**把「试卷能进考场、沙箱里真做题、客观规则批分、证据能复查、结果进真账本、界面刷新不丢」这一条主血脉打通。**

---

## 二、先统一认识：我们在 WSL 里跑，不在 Windows 里跑

这一点单独成章，是因为项目文件放在 WSL 里，而 DSH 桌面宿主跑在 Windows 上，很容易让人搞混「我的命令到底在哪台机器里执行」。

### 本机环境实测快照（2026-12-24 在 WSL `Ubuntu-24.04` 内实测）

| 项目 | 实测情况 | 对我们意味着什么 |
| --- | --- | --- |
| Docker 引擎 | **WSL 内原生运行的 Docker `29.10.0`**（snap 版，`linux/amd64`，`overlayfs`），`/var/run/docker.sock` 正常 | **直接能用，不需要启动 Windows Docker Desktop**（它现在停着，就让它停着）。一切 `docker` 命令都在 WSL 终端里敲 |
| Docker Compose | WSL 内 `Docker Compose v5.7.2` 可用 | 直接在 WSL 里 `docker compose -f deploy/compose/docker-compose.yml up -d` |
| 当前用户权限 | 用户 `shenan`，已在 `docker` 组 | 跑 docker 不用 `sudo` |
| CPU / 内存 / cgroup | 14 核 / 约 `15.6 GiB` 内存 / cgroup `v2`（`systemd`） | 正是项目基准机档位（i9-12900H / 16GB）；CPU 和内存限额在 cgroup v2 下真实生效 |
| 同机正在跑的其他容器 | `grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis` 正在运行；监听 `3000`、`5432` 端口 | **绝对红线：不许停、删、重启或覆盖它们；绝不跑无过滤的 `docker system prune` / `docker container prune` / `docker volume prune`。** 我们自己的 Compose 固定项目名 `paper-agent-bench` |
| Node | 系统默认 `/usr/local/bin/node` 是老的 `v10.22.1`；但 nvm 里装有 **`v24.22.1`** | DSH `0.2.2-rc.5` 要求 Node `>=24.9.0`，跑 Node 脚本或构建插件前显式用 `~/.nvm/versions/node/v24.22.1/bin` |
| JDK / Maven | WSL 当前 PATH 里**没有** `java`/`mvn`；之前的 `/tmp/pa-tools` 已经随 `/tmp` 重启清空 | 实施时要在 WSL 里把 JDK 21 和 Maven 3.9 装到**持久目录**（如 `/opt/jdk-21`、`/opt/maven` 或 `~/.local/tools`），不要再放 `/tmp` |
| Ollama / 本地模型 | `ollama.service` 当前 `inactive`，`11434` 未监听 | 第一批端到端验收**默认用 OpenAI 兼容测试桩**（模拟模型回答，走同一个模型端口）；以后把本地模型服务启起来，换登记的快照就能用同一套链路再跑 |
| 端口占用 | `18080`、`13306`、`3306` 当前空闲 | Compose 平台对外映射 `127.0.0.1:18080:8080`（对应插件配置的 `http://127.0.0.1:18080`）；MySQL 如需从 WSL 命令行直连可映射回环 `127.0.0.1:13306:3306`，Redis/S3/Worker 内部端口不往宿主机乱发 |

### 本机 snap 版 Docker 的三个「隐形坑」（规格里专门防了）

这台机器的 `dockerd` 是 **snap 安装**的，snap 有它自己的隔离规则，如果不提前知道，实施时会以为是代码写错了：

1. **`/tmp` 不是同一个 `/tmp`**：snap 服务有自己的私有挂载命名空间，你在 WSL shell 里建 `/tmp/foo` 再 `-v /tmp/foo:/x` 挂进容器，dockerd 看到的可能是它自己私有 `/tmp` 下的空目录。而且 WSL 重启 `/tmp` 本来就会清空。
   → **对策**：沙箱的可写工作目录和 `DSH_HOME` **一律用每次执行新建的 Docker 命名卷（named volumes）**，跑完连卷一起删；语料只读挂载从固定的非隐藏快照目录（如 `/var/lib/paper-agent-corpora/<修订>/wiki` 或 `$HOME/paper-agent-corpora/...`）挂，避开 `.cache` 这类点开头的隐藏目录和 `/tmp`。
2. **Worker 容器启动「兄弟沙箱」时的路径错觉**：Worker 容器挂载 `/var/run/docker.sock` 后，它是请 **WSL 宿主机的 dockerd** 帮忙开新容器。所以 Worker 传给 dockerd 的路径必须是 **WSL 宿主机的路径**，不能是 Worker 自己容器内部的路径！
   → **对策**：可写工作区用 Docker 命名卷就没有这个问题（命名卷由 dockerd 自己管，没有宿主路径翻译问题）；所有写进 Compose 和挂载参数的路径只允许 Linux 路径，**绝不出现 `D:\`、`\\wsl.localhost` 这类 Windows 写法**。
3. **容器里的 `127.0.0.1` 是容器自己**：如果模型端点或测试桩跑在 WSL 宿主机回环 `127.0.0.1` 上，沙箱或 Worker 容器里写 `http://127.0.0.1:xxxx` 打到的是容器自己，不是宿主机。
   → **对策**：沙箱只访问内部网络上的「模型内线电话」（relay）地址；relay 去访问上游模型时，由 relay 配置处理宿主机网关映射（`host.docker.internal: host-gateway`）或直接把测试桩放在 Compose 网络里。

---

## 三、这套系统怎么分工？用「一场严格的高考」来理解

核心原则还是那九个字：**私事留本机、公事放云端、出事不连坐。** 这一批搭的是「云端考场」，跟普通用户电脑里的私有笔记完全隔开。

| 角色 | 在现实里的比喻 | 在系统里是谁 | 干什么 | 挂了会怎样？ |
| --- | --- | --- | --- | --- |
| **Spring Boot 平台** | **教务处** | `platform-app`（容器内 `8080`，宿主映射 `18080`） | 管用例、评测集、冻结考卷袋、发号开考、收成绩单入账、判权限 | 它挂了接口才不可用；Worker 或沙箱挂了它照常开门 |
| **MySQL 8.4** | **正式档案账本** | `mysql`（12 张业务表） | 唯一可信的业务事实来源：考卷、运行、每题成绩、冻结清单都记在这 | 账本挂了一切以账本为准的写入等待/报错，绝不拿别的冒充账本 |
| **Redis** | **叫号屏与传呼机** | `redis`（只在内部网络） | 通知 Worker「有新活了」、加速取消信号传递、做短期缓存 | **传呼机坏了不耽误考试**：Worker 改成定时去教务处窗口问（轮询），取消靠心跳回执捎带，成绩一个不丢 |
| **S3 对象存储（默认 MinIO）** | **试卷原件保险柜** | `s3`（内部 S3 端点 `8333`） | 存大件证据：回答全文、写的产物文件、沙箱完整日志包 | 账本里只存「保险柜位置（key）+ 防伪指纹（SHA-256）+ 一句话摘要」，大件本身不进 MySQL |
| **`benchmark-worker`（评测执行器）** | **巡考员 + 客观题阅卷员** | 独立后台进程/容器 | 拿专用工作证去教务处领考卷袋 → 拉沙箱开考 → 收卷按规则判分 → 传证据到保险柜、成绩单回写教务处 | 它晕倒了有「租约闹钟」，别的 Worker 超时接手补考剩余题；它永远不许进教务处办公室乱改表 |
| **Docker 沙箱** | **单人单间封闭考场** | 每次执行临时拉起的受限 Linux 容器 | 里面跑锁定版 DSH `0.2.2-rc.5` 和论文 Agent，只读看冻结语料做题 | 每次考完必拆；某间塌了（OOM/超时）只影响这间里的那一题，隔壁照常考 |
| **受控模型通道（Relay）** | **考场里唯一一部内线电话** | 监听 `sandbox-net` 内部地址的转发服务 | 沙箱只能打这部电话要模型补全；电话那头连哪个模型、用什么参数，由冻结清单锁死 | 电话欠费/上游模型挂了 → 记「基础设施异常 `INFRA_ERROR`」，**不算 Agent 答错** |

```mermaid
flowchart TB
    subgraph WSL["WSL Ubuntu-24.04 · 原生 Linux Docker（Compose 项目名 paper-agent-bench）"]
        Browser["管理员浏览器（DSH Web 维护台）"]

        subgraph PNet["内部业务网络 platform-net（存储与服务内网）"]
            App["platform-app 教务处<br/>宿主 127.0.0.1:18080 → 容器 8080"]
            MySQL[("MySQL 8.4<br/>12 张业务表 + V003 协调列")]
            Redis[("Redis 传呼机<br/>只做通知/缓存，不做账本")]
            S3[("S3 保险柜（MinIO）<br/>内部端口 8333")]
            Worker["benchmark-worker 巡考员<br/>持 Worker Token，挂 docker.sock，不直连 MySQL"]
            Stub["model-stub 测试桩<br/>或外部本机模型端点"]
            App <--> MySQL
            App -. "通知/缓存，可降级" .-> Redis
            App <--> S3
            Worker -->|"HTTP /internal/v1/executor/**"| App
            Worker -->|"上传证据大对象"| S3
        end

        subgraph SNet["沙箱专用网络 sandbox-net（internal: true，无外网路由）"]
            Relay["受控模型通道 model-relay<br/>唯一内线电话 · 校验一次性 channelToken<br/>强制锁定模型与生成参数"]
            S1["沙箱容器 A<br/>DSH 0.2.2-rc.5 + Agent Bundle<br/>只读 /workspace/wiki/read"]
            S2["沙箱容器 B<br/>独立工作卷与 DSH_HOME"]
        end

        Worker -->|"创建/监控/回收沙箱"| S1
        Worker -->|"创建/监控/回收沙箱"| S2
    end

    Relay -->|"作为上游被调用（模型请求唯一出口）"| Stub
    Relay -. "同时接入 sandbox-net 与上游可达网络（受控转发）" .-> PNet
    S1 -->|"只能用内线电话"| Relay
    S2 -->|"只能用内线电话"| Relay
    Browser -->|"HTTPS/HTTP 同源访问 DSH Host"| DSHHost["DSH Host 同源代理<br/>/paper-agent-platform/**"]
    DSHHost -->|"白名单仅放行管理路径<br/>Host 注入身份头"| App
```

看图记住一条最关键的线：**沙箱容器只在下面的 `sandbox-net` 里**。`platform-net` 里的 MySQL、Redis、S3、教务处 API，沙箱在网络上根本够不着；它唯一能对外说话的通道就是 `model-relay` 这部内线电话。`model-stub`（或未来真实模型服务）只跟 relay 说话，不直接暴露给沙箱。

---

## 四、为什么「禁止访问外网」的沙箱还能调用大模型？

第一次看需求的人十有八九会问这句话：**「既然沙箱不让上外网，那沙箱里的 Agent 怎么调 OpenAI 兼容接口生成回答？」**

答案就是上面说的**内线电话（受控模型通道）**，不是靠偷偷给沙箱开外网。

1. **普通 Docker 默认网络其实能上外网**，这是最大的误区。执行 `docker run` 不指定网络时，默认 bridge 带 NAT 网关，容器随便访问公网。所以我们明确给沙箱单独建一个 **`internal: true` 的 Docker 网络 `sandbox-net`**——这个网络没有连向外部互联网的路由，天生出不去。
2. **但「出不去」不等于「找不到内线」**。relay 同时接在 `sandbox-net` 和模型上游所在的网络（或能到达上游的网络接口）上。沙箱里 DSH 的模型地址只配 `http://<relay内部地址>/v1`。
3. **这部电话管得极严，防止沙箱「钻电话线」**：
   - **一次性电话卡**：每次开一场沙箱执行，发一个随机的高强度 `channelToken`，只在这场考试的有效期 + 租约内管用。考试一结束或取消，卡立刻作废。谁捡到旧卡再打，直接拒绝（`401/403`）。
   - **不能自己点歌换歌手**：沙箱在请求体里写 `model="gpt-something-else"` 想换个模型？拒绝或强制用回冻结模型（我们定死：模型名不一致直接拒，生成参数强制以快照覆盖）。沙箱写 `temperature=1.5` 想调大随机性碰运气？电话线强制用封卷袋里冻结的温度（比如 `0`）。**生成参数也是考试条件的一部分，考生不能自己改考规。**
   - **不能拿电话线乱拨别的号码（防 SSRF）**：上游真实地址只从数据库里登记的模型快照配置读取，而且只放行 `http/https` 和白名单内主机（比如 `127.0.0.1`/`localhost`/`host.docker.internal`/Compose 内测试桩服务名，或管理员配置的模型主机）。请求里带 `file:///etc/passwd` 或随便一个陌生域名，直接 `422` 拒掉。

这样，沙箱守住了「零外网、零存储内网访问」的物理隔离，同时模型调用又能**归因到具体模型快照、被冻结参数约束、把 Token 用量记清楚**。而且这套电话线的上游实现用的是「统一模型端口」契约——阶段 6 真要接平台模型网关时，只换实现装配，不改考场和判分的调用代码（今天 `/api/v1/model-gateway/**` 继续保持 `404`，一行路由都不提前开）。

---

## 五、老张点下「开始评测」后，幕后发生的 10 步

```mermaid
sequenceDiagram
    actor Admin as 管理员老张
    participant UI as DSH 维护台插件
    participant Host as DSH Host 同源代理
    participant API as Spring Boot 平台（教务处）
    participant DB as MySQL 8.4（账本）
    participant S3 as S3 保险柜
    participant W as benchmark-worker（巡考员）
    participant Box as Docker 沙箱（单人考场）
    participant Relay as 模型内线电话

    Admin->>UI: 选评测集 + Agent 发布 + 模型部署，点「开始评测」
    UI->>Host: POST /paper-agent-platform/benchmark-runs
    Host->>API: 转发 /api/v1/admin/benchmark-runs（注入身份）
    API->>DB: 事务校验并冻结清单 + 预生成 N 行 NOT_RUN
    API-->>UI: 202 Accepted（新 runId，状态 QUEUED）
    loop 租约内持续心跳
        W->>API: claim 领取运行（带 Worker Token）
        API->>DB: 原子分配 epoch/attempt 与租约，置 RUNNING
        W->>Box: 启动受限沙箱（只读语料、命名卷、限额、内部网络）
        W->>Relay: 登记本次执行 channelToken 与冻结模型快照
        loop 逐题执行
            Box->>Relay: chat/completions（只带 messages）
            Relay->>Relay: 强制套用冻结模型与生成参数，校验 token
            Relay-->>Box: 模型补全 + 归因响应头
            Box-->>W: 产出回答 / 产物文件 / 日志 / 退出状态
            W->>W: 按确定性规则判分（DEC-04，无 LLM Judge）
            W->>S3: 上传回答全文/产物/日志大件并核对 SHA-256
            W->>API: results 回写逐例结果（带当前 epoch）
            API->>DB: 校验 epoch 有效后写 benchmark_results
        end
        W->>API: heartbeat 续租 / complete 收尾
        API->>DB: 按剩余 PENDING_REVIEW 置 REVIEW_REQUIRED 或 COMPLETED
    end
    UI->>Host: 每 3 秒轮询运行详情（有未终态运行时）
    Host->>API: GET /benchmark-runs/{id}
    API-->>UI: 真实计数、模型信息与逐例结果
```

把它拆成 10 句大白话：

1. **选人、选卷、选模型**：下拉框里每一项都是从后端真实查出来的（已发布的评测集、存在的 Agent 发布、启用中的模型部署）。某个列表空了，就老实提示「请先发布评测集/登记模型」，不塞一个假选项糊弄你。
2. **教务处先做「资格审查」**：考卷还是草稿？拒（`422`）。这个 Agent 跟这份评测集不兼容、或者 Agent 已被停用？拒（`422 AGENT_SUITE_INCOMPATIBLE`）。指定的语料修订跟卷子冻结的语料修订不一致？拒（`422 CORPUS_SOURCE_MISMATCH`）。模型被停用了或不是本阶段支持的 `LOCAL_ENDPOINT` 模式？拒（`422 MODEL_DEPLOYMENT_UNAVAILABLE`）。冻结语料快照目录在服务器上根本不存在？直接拒，不让你白排队。想让普通回归考试去跑 RSI 专用训练卷或者塞个未发布的 RSI 候选版本？拒（`422`）。
3. **防手抖重复点（幂等）**：提交时可以带 `idempotencyKey`。同一个管理员拿同一个 key、参数也一样，再点一次不会多开一场考试，直接返回原来那个 `runId`（`200`）；同一个 key 却换了模型参数，返回 `409 IDEMPOTENCY_CONFLICT` 提醒参数冲突。
4. **封死考卷袋，预印答题卡**：审查通过，平台在**同一个数据库事务**里写入 `benchmark_runs`（`status=QUEUED`）并把整份 `frozen_manifest_json` 封存——里面完整抄录当时冻结的模型快照、参数、有序用例列表和每道题的完整题面/评分标准/语料修订、运行环境配置、评分规则版本 `rules-v1` 和可比作用域。**这个 JSON 字段以后任何操作都不许改。** 同时按卷子成员在 `benchmark_results` 里预插好 N 行 `verdict=NOT_RUN`，接口返回 `202`。
5. **巡考员持证领卷，签「限时责任状」（租约）**：Worker 用专用令牌去 `POST /internal/v1/executor/runs/claim` 领活。平台在事务里给它分配代次 `epoch` 和尝试次数 `attempt`，写上 `lease_owner` 和租约截止时间 `lease_expires_at`（默认 60 秒），状态变成 `RUNNING`。**Worker 绝不直连 MySQL 改成绩**；Worker 令牌拿去调 `/api/v1/admin/**` 会被拒，管理员的凭证也不能直接调内部 Worker 接口冒充巡考员。
6. **布置单人考场**：Worker 为每道题（或按用例隔离的执行单元）拉起 006 规格的受限沙箱：只读挂载对应 `corpusRev` 的语料快照到 `/workspace/wiki/read`（找不到这个快照就报错，**绝不偷偷拿仓库当前最新 wiki 顶替**）、全新命名卷给工作目录和 `DSH_HOME`、根文件系统只读、去掉全部 Linux 特权（`cap-drop=ALL`、`no-new-privileges`）、非 root 用户运行、没有 Docker socket、不给外网路由、CPU/内存/PID 和墙钟超时全限额。
7. **做题期间持续「报平安」**：Worker 每 15 秒左右向平台发一次 heartbeat 续租。如果老张中途点了取消，平台就把 `CANCELLING` 状态放在心跳回执里带回给 Worker——**所以就算 Redis 传呼机坏了，取消消息也照样能送达**。Worker 收到后不再发新题，把正在跑的沙箱停掉回收。
8. **收卷先分清「天灾」还是「人祸」（判分最关键的一步）**：下一节专门展开。
9. **大件进保险柜，账本只留索引**：判分器写 `reason`（哪条规则过/没过，人话说明），回答全文、产物文件、沙箱日志打包传到 S3 的 `evidence/runs/{runId}/...` 下，核对 SHA-256 一致后，把 `evidenceId`、类型、摘要、原文定位和 S3 的 `objectKey`/`sha256`/`sizeBytes` 写进 `evidence_json`。在维护台点「查看证据」，后端校验归属后从 S3 取出来给你看。
10. **期末收尾与人工复核**：所有题都跑完后，看还有没有 `PENDING_REVIEW`：没有就直接 `COMPLETED`；有就进 `REVIEW_REQUIRED`（待复核），老张在详情弹窗里逐题点复核并填理由，最后一条复核完的那一刻自动变成 `COMPLETED`。如果运行被取消，进入 `CANCELLED` 并保留已经提交的部分结果；如果控制面清单本身坏掉无法执行，才进 `FAILED`。

---

## 六、判分与算分：为什么不能冤枉 Agent，也不能放水？

### 1. 铁律 DEC-04：首期不用大模型当正式裁判

项目早期 `docs/bench/bench-design.md` 里写过「Stage 1 确定性 Gate + Stage 2 LLM as Judge」两层判分；后来团队在 PRD/SRS 里**正式拍板了 DEC-04**（README、SRS `FR-M5-05`、决策登记表一致确认）：

> **首期 LLM-as-Judge 不参与正式判分。** 正式判定只用「可核查规则判分 + 人工复核」。模型裁判只允许在离线阶段拿人工标注过的样例测一致性，分数不进通过率。

为什么？因为如果大模型既当运动员又当裁判，RSI 进化机制很快就会发现「怎么写能讨好裁判的偏好」，而不是「怎么真的把引用改对」。**所以本批执行链正式判分链路里 `0` 次 LLM-as-Judge 调用。** 我们吸收 `docs/bench` Gate 层的确定性检查思路（格式、引用存在性、数值精确匹配、实验条件完整性、弃权声明），判据只读用例本身和冻结语料，**不拿 Skill 里的检查清单当评分标准给自己打分**。

### 2. 五种逐例判定，各归各的筐

| 逐例判定（后端 `verdict`） | 页面显示 | 什么时候给 | 进通过率分母吗？ |
| --- | --- | --- | --- |
| `PASSED` | 通过 | 硬规则（引用定位真实存在、必含事实点/数值、格式/产物结构、弃权规则等）全部满足且没有语义歧义 | **进（分子和分母都算）** |
| `FAILED` | 未通过 | 明确答错：引错论文/表号、编造不存在的引用、关键数值不符、产物文件缺失或结构违规、证据不足题硬编答案（对应 `bench` Gate 未过 `GATE_FAILED`） | **进（只进分母）** |
| `PENDING_REVIEW` | 待复核 | 硬引用/格式都过了，但开放要点语义边界有歧义，或用例标了 `requiresHumanReview` 需要人工判断内容质量 | **暂不进**（复核成 PASSED/FAILED 后才进） |
| `INFRA_ERROR` | 运行异常（环境异常） | 容器启动失败、OOM、墙钟超时、模型端点挂掉/超时/返回 500、判分器自身出错（对应 `bench` 的 `ERROR`） | **不进** |
| `NOT_RUN` | 未执行 | 还没轮到它、或用户取消后没来得及跑的题 | **不进** |

> **重点区分「未通过」和「环境异常」**：Agent 把表 1 的实验条件安到了表 2 上，这是 `FAILED`（要改 Prompt/Skill 的素材）；Docker 容器因为内存超限被系统杀掉，或者模型服务没响应，这是 `INFRA_ERROR`（该去修基建）。`bench-design.md` 里那句忠告非常对：**「Gate 失败和判分器错误必须分开，混淆会让 RSI 把系统故障当成模型退步。」**

### 3. 通过率、覆盖率与「五把锁」可比作用域

全平台所有地方（列表、详情、后续报告）统一用这一套公式，指标不落冗余数据库列，每次从 `benchmark_results` 实时算：

- **可判定数 `decidableCount` = `PASSED` 的数量 + `FAILED` 的数量**（记住这个定义，全项目唯一口径）；
- **通过率 `passRate` = `PASSED / decidableCount`**，`decidableCount` 为 `0` 时返回 `null`，页面显示 **`—`**，绝不显示 `0%`（没判出分不等于全军覆没）；
- **覆盖率 `coverageRate` = `decidableCount / totalCount`**，`totalCount` 为 `0` 时也返回 `null`；
- **五态计数 `outcomeCounts`**：`PASSED`、`FAILED`、`PENDING_REVIEW`、`INFRA_ERROR`、`NOT_RUN` 五个数字加起来必须恰好等于 `totalCount`。

**算个具体例子**：一份评测集共 **10 题**，跑完结果是 `6 PASSED`、`2 FAILED`、`1 PENDING_REVIEW`、`1 INFRA_ERROR`。

- 可判定数 = `6 + 2 = 8`；
- 通过率 = `6 / 8 = 75%`（不是把 2 个非判定位塞进去算 `60%`）；
- 覆盖率 = `8 / 10 = 80%`；
- 运行状态 = `REVIEW_REQUIRED`，直到那 1 题待复核被人复核完才变 `COMPLETED`。

**可比作用域「五把锁」**：`agentKey`、`benchmarkSuiteId`、`modelDeploymentId`、`runtimeProfileDigest`、`evaluatorVersion` 这五个条件拼出 `comparisonScopeKey`。五把锁全一样，才说明是同一个可比赛道的运行。换了模型，或者把沙箱内存/超时等运行配置改了（`runtimeProfile` 规范化后 SHA-256 变了），自动进入**新赛道**，不会去覆盖原来赛道的基线。

**关于 `UNPINNED` 模型的诚实提示**：如果模型只登记了一个别名（比如 `my-latest-model`），拿不到固定权重哈希或部署修订号，平台照样让你用，但会标 `revisionStatus=UNPINNED`（不可完全复现）并在运行和详情里显示提醒。**这里顺带修一个现有代码的小毛病**：目前 `ModelDeploymentService` 遇到 `UNPINNED` 会把 `fingerprint` 写成 `null`，这不对——按父规格和 `api.md`，配置指纹 `modelFingerprint` 是对「这份模型配置（型号、参数、端点策略等）」算的哈希，不管修订能不能固定都应该有值（修订固定性由 `revisionStatus` 单独表达）。007 会把这里改过来，换参数就出新快照、新指纹，老记录绝不原地改。

---

## 七、出意外了怎么办？（六个「万一」的标准答案）

| 万一发生了什么 | 系统怎么处理（说人话） | 关键状态 / 错误码 |
| --- | --- | --- |
| **万一老张手快点「取消」** | 还在 `QUEUED` 排队：直接变 `CANCELLED`，所有题保持 `NOT_RUN`；正在 `RUNNING`：先变 `CANCELLING`，Worker 停发新题、杀掉正在跑的沙箱，**已经交卷判完的成绩原样保留**，没跑的保持 `NOT_RUN`，确认停妥或超过兜底时间（默认 30 秒）后变 `CANCELLED`。已结束的考试点取消返回 `200` 当前状态，不会把「已完成」改写成「已取消」。 | `CANCELLING → CANCELLED`；`passRate` 分母不含 `NOT_RUN` |
| **万一想按原样再考一次（复跑）** | 点「复跑」就是复印原来的冻结封卷袋开一场新考试：新 `runId`，`rerun_of_run_id` 记下老 `runId`，模型、参数、用例快照、语料修订、运行 profile、判分版本全跟老的一样。复跑前检查依赖：如果语料快照目录或镜像已经没了，拒绝复跑并列出缺什么。注：按 SRS 7.4「停用后已授权复跑可用」，后来 Agent 入口被停用本身不拦历史复跑（复跑查的是物理制品/语料/镜像是否存在可用；新发起考试则要求 Agent 启用中）。 | `202` 新运行；缺依赖 `409 REPLAY_DEPENDENCY_UNAVAILABLE` |
| **万一巡考员（Worker）进程被强杀或宿主机重启** | 账本里记着租约截止时间 `lease_expires_at` 和 `epoch`。Worker 超过租约没来续期，别的 Worker（或重启后的它）可以重新领这场运行，`epoch` 加 1、`attempt` 加 1。**接手后只补考仍是 `NOT_RUN` 的题**，已经写库判完的不重跑。旧 Worker 要是「复活」拿着旧 `epoch` 来交迟到成绩或点完成，平台一律回 `409 STALE_EXECUTION_EPOCH`，数据库新成绩一个标点符号都不改。默认最多允许 3 次尝试（首次 1 次 + 失联重试 2 次，可配），超过上限不再无限重领，剩余没跑的题记 `INFRA_ERROR`（原因写 `WORKER_LEASE_TIMEOUT_MAX_ATTEMPTS`），让运行正常收尾但覆盖率如实降低。 | `epoch` 递增；旧代次 `409 STALE_EXECUTION_EPOCH` |
| **万一 Redis 挂了** | 传呼机坏了而已。Worker 领活和心跳续租本来就是跟平台 HTTP + MySQL 打交道，Redis 挂了改成固定间隔（如每 3 秒）轮询领活；取消通知由心跳响应和结果回写响应顺带返回。期间平台用例、评测集、模型、发布等所有业务接口照常读写，**0 次 5xx**，Redis 恢复后自动重连不用重启平台。 | 降级轮询，账本事实零丢失 |
| **万一执行器还没启动，或 Docker 沙箱大面积故障** | 平台（教务处）跟考场物理隔离：不启动任何 Worker，平台照样健康检查 `UP`，用例审核、评测集发布、历史记录查看全正常。此时提交运行正常受理返回 `202 QUEUED`，在候考区排队，维护台显示「排队中」。单个沙箱崩了/OOM 了/超时了，只把那道题标 `INFRA_ERROR`，其他沙箱继续跑；单个 Worker 挂掉不影响平台进程存活。 | 平台独立可用；单题 `INFRA_ERROR` |
| **万一沙箱考完没收干净，留下孤儿容器** | 每个沙箱容器出生就打专属标签 `paper-agent.sandbox=true` 和执行 ID。执行器启动时和平时定期巡检，只找带这个标签、且不属于当前任何活跃租约/执行的容器，把它们停掉删掉，关联的临时命名卷也删掉。**绝不按镜像名乱匹配，绝不跑全局 `docker container prune` / `docker system prune`**——同一台 Docker 上隔壁项目正在跑的 `grokcli-2api*` 等容器一根汗毛都不能动。 | 残留标签容器数 → `0`；旁车容器零影响 |

---

## 八、数据放在哪、谁能看？（守住 12 张表和隐私底线）

### 1. 还是那 12 张业务表，不另起新表

数据库设计文档早就拍板：首期云端只有 **12 张业务表**，跨表引用用应用层逻辑外键，不建数据库级 `FOREIGN KEY`。这一批继续严格遵守：

- 不为 Worker 重试新建 `benchmark_run_attempts` 表，不为进度新建 `benchmark_run_events` 流水表，不建 `evaluator_version` 目录表（版本号字符串 `rules-v1` 就够）。
- 运行创建时预生成 `benchmark_results` 行，所以总数、通过率、可判定数都不在 `benchmark_runs` 里存冗余列，避免「运行表说过了 5 题、结果表只有 4 题」这种对不上的事。
- `frozen_manifest_json` 封存不改；人工复核只更新 `verdict` 和 `reviewed_by/at/note`，`auto_verdict` 和 `reason` 保留自动判定的原始结论，方便以后审计「机器原本判的什么、人改成了什么」。

### 2. 那为什么还要加一个 `V003` SQL？

因为「两个 Worker 同时来领同一场考试」「租约什么时候到期」「手抖重试的幂等键怎么唯一去重」这些事，要在真实 MySQL 里靠事务和行锁安全裁决，放 Redis 里一旦重启就没保障了。所以我们用 Flyway 增量脚本 **`V003__benchmark_run_coordination.sql`** 在已有的 `benchmark_runs` 表上加几个协调列（只加列，不动旧列，不改表数）：

| `V003` 给 `benchmark_runs` 新增的列 | 类型 | 干什么用 |
| --- | --- | --- |
| `epoch` | `BIGINT UNSIGNED NOT NULL DEFAULT 1` | 执行代次（第几代租约），旧代次结果一律拒收 |
| `attempt` | `INT UNSIGNED NOT NULL DEFAULT 0` | 累计领取尝试次数，防止无限重试 |
| `lease_owner` | `VARCHAR(128) NULL` | 当前是哪位 Worker 拿着租约 |
| `lease_expires_at` | `DATETIME(6) NULL` | 租约闹钟几点响（UTC） |
| `idempotency_key` | `VARCHAR(128) NULL` | 客户端提交的幂等键 |
| `request_digest` | `CHAR(64) NULL` | 规范化创建请求的 SHA-256，用来识别「同 key 异内容」 |

再加两个索引：唯一索引 `(created_by, idempotency_key)`（MySQL 唯一索引允许很多行是 `NULL`，所以没填幂等键的旧记录不会打架）和普通索引 `(status, lease_expires_at)`（方便扫描过期租约）。

为什么编号是 `V003` 而不是 `V002`？因为仓库 `db/schema/` 里已经有 `V002__seed_bootstrap.sql`（它负责预置 `admin`、`researcher-li` 两个用户和 `paper-agent` 这一条 Agent 目录项），Flyway 版本号不能撞车。这也意味着「干净空库起栈」后 `users` 有 2 行、`agents` 有 1 行，是用 V002 预置的目录种子，不算脏数据；用例、评测集和运行才是 0 行。

这恰好给 005 提供了一个**真实的迁移验收素材**：先在一个干净的 MySQL 8.4 上只跑 `V001` 和 `V002` 种子并塞入几条真实的 Agent 发布/模型/用例/评测集/运行旧数据，然后启动带 `V003` 的新平台，验证 Flyway 只补跑 `V003`、旧数据一行不丢一个字段不变；再把本机 H2 里那批已经验过的种子数据导出导入真实 MySQL，核对行数和 JSON 内容一致。

### 3. 权限与隐私的四条硬边界

1. **用户私有东西绝不出设备**：云端沙箱只读挂载的是平台自己准备的冻结公开/获准语料快照，绝不挂载任何用户本机工作空间、私有 PDF 或会话目录（云端本来也不存这些）。
2. **三种身份各走各的门**：
   - **管理员（或联调期由 DSH Host 注入的开发管理员头）**：走 `/api/v1/admin/**`，过现有管理员拦截器（未认证 `401`、非管理员 `403`）。浏览器不存管理员头，全部经 DSH Host 同源代理 `/paper-agent-platform/benchmark-runs` 转发，代理路径白名单严格限制，不能靠 `..` 或编码字符拐到内部接口去。
   - **Worker（巡考员）**：走 `/internal/v1/executor/**`，凭 `Bearer <PAPER_AGENT_WORKER_TOKEN>`。Worker 令牌不能访问 `/admin/**`，浏览器也拿不到 Worker 令牌，沙箱里更没有。未配置 Worker 令牌时内部接口默认关闭不裸奔。
   - **沙箱（考生）**：只在 `sandbox-net` 网络里，没有任何数据库/Redis/S3/平台 API 的网络路由，也没有任何密码或平台令牌，手里只有一张指定给本次执行的、会过期的 `channelToken`（模型内线电话卡），这张卡也调不了任何管理或内部接口。
3. **本阶段身份与 CSRF 的诚实边界**：完整登录、会话 Cookie、CSRF 防护是 R08 的事，**本批不冒充已经做了**。沿用 R07/R15 的机制：本地开发身份头（`X-Paper-Agent-User/Role`）默认关闭（`PAPER_AGENT_DEV_HEADER_AUTH=false`），只有联调环境显式设 `PAPER_AGENT_DEV_HEADER_AUTH=true` 时由 DSH Host 在代理里注入。Compose 的 `.env.example` 给安全的默认配置，`.env` 不进 Git，日志里绝不打印密码、S3 密钥、模型 Key 或 Worker Token。
4. **模型归因与证据保护**：每条运行结果记录实际模型快照与归因（`modelMode/modelProvider/modelId`、修订状态、指纹）；证据读取接口校验 `evidenceId` 确实属于路径里的 `runId` 和 `resultId`，不让改个 ID 就越权翻到别的运行里去（本批全部限管理员角色；未来给 RSI 优化器开放证据读取时，另按 R05/R17 加「只能读所属实验训练集证据」的限制）。

---

## 九、拆成哪四个小需求？先做谁后做谁？

之所以拆成这 4 个而不是只写两个大文档，是因为对照了 `breakdown.md` 里已有的子需求编号和依赖关系：你点名的「Docker 沙箱 + 执行器」和「MySQL/Compose 联调」正好对应已有的 **R03** 和 **R07 未完成部分**；而 R16（Benchmark 运行）在拆分表里写明前置依赖是 `R03、R15、R23`——R15 已经验证，**R23（模型部署与可比作用域）还没写规格**，如果不把它一并补齐，R16 的模型指纹、`runtimeProfileDigest`、可比作用域和受控模型通道就没有着落，前置关系也会自相矛盾。

因此我们**沿用现有父变更 `paper-agent-benchmark-platform` 和原有编号**，把 4 份 Spec Kit 规格按顺序编为 `005`–`008`：

```mermaid
flowchart LR
    R15["R15 用例与评测集<br/>已验证（H2 + 实机）"] --> R16
    R07A["R07 基础后端<br/>H2 部分已验证"] --> R07B["005 · R07 本批增量<br/>Compose + 真 MySQL/Redis/S3"]
    R07B --> R23S["007 · R23<br/>统一模型端口、relay、指纹与可比作用域"]
    R07B --> R03S["006 · R03<br/>Docker 沙箱隔离与受控执行底座"]
    R07A --> R23S
    R15 --> R23S
    R03S --> R16S["008 · R16<br/>Benchmark 运行端到端闭环"]
    R23S --> R03S
    R23S --> R16S
    R07B -->|"顺带在真 MySQL 复验"| R15C["R15 真 MySQL 复验<br/>（登录/CSRF 仍留 R08）"]
```

> 注：上图里 `006` 的独立测试可以先用测试通道跑，所以 `005 → 006` 是存储联调上的协作箭头，`007` 的正式 relay 做好后 `006` 的隔离断言再用正式 relay 复测一遍；`007` 单测不依赖 `006`。实际排期建议：**第一波并行做 005 和 006 的环境/隔离底座；第二波做 007 的模型端口与 relay；第三波汇合做 008 端到端闭环，并在真实 MySQL 上顺手复验 R15。**

### 005 · R07 本批增量：教学楼与真实存储联调

- **规格文件**：[specs/005-mysql-compose-deploy/spec.md](../../specs/005-mysql-compose-deploy/spec.md)
- **干什么**：给平台做生产镜像（容器里监听 `0.0.0.0`），写 Compose 把 `platform-app`、`mysql:8.4`、`redis:7`、S3（默认 MinIO）串起来，配好健康检查顺序和持久数据卷；接上 Redis 客户端（做通知/缓存，不做账本）和 S3 组件（上传/下载/删除，SHA-256 核对）；做两类迁移验证（`V001+V002` 老库升级 `V003` 无损、H2 种子导入真实 MySQL 核对一致）；验证 Redis 停掉 60 秒平台业务接口照样正常、不启动 Worker 时平台独立健康可用。
- **怎么一眼看出真做好了**：
  1. 在 WSL 里干净起栈一次，直接用 SQL 查 MySQL：恰好 12 张业务表、外键数 `0`；中文用例写入再查出来不串码；`docker compose down`（不带 `-v`）再 `up` 数据还在。
  2. `docker compose stop redis` 后连续调用用例/评测集接口全部正常，再 `start redis` 自动恢复，平台容器从头到尾没重启。
  3. 塞入旧数据的 `V001+V002` 库升到 `V003` 后做字段级比对，旧记录差异数为 `0`。
- **不在里面做什么**：完整登录和 CSRF（那是 R08 的，别因为「联调了真实环境」就把 R08 也顺手宣称完成）。

### 006 · R03：单人封闭考场建造与安检

- **规格文件**：[specs/006-docker-sandbox-isolation/spec.md](../../specs/006-docker-sandbox-isolation/spec.md)
- **干什么**：做出包含锁定版 DSH `0.2.2-rc.5`、Node 24 运行时和论文 Agent Bundle 的固定沙箱镜像（非 root 运行）；写出 Sandbox Runner，接收样例冻结执行描述就能拉起受限沙箱跑真实 DSH 会话，不依赖 `benchmark-runs` 数据库接口也能独立验收。实现只读语料挂载、命名卷隔离 `DSH_HOME`、`internal: true` 沙箱网络、一次性模型电话接入、CPU/内存/PID/墙钟限额、禁 Shell 与禁遥测的受控 profile、孤儿容器按标签回收。
- **怎么一眼看出真做好了**：
  1. 在沙箱里做「三连测试」：往 `/workspace/wiki/read` 写文件 → 报只读错误；`curl https://api.openai.com`（或任意公网地址）→ 网络不通；去连 `mysql:3306`/`redis:6379` → 网络不可达；但带着电话卡打 `http://<relay>/v1/chat/completions` → 正常拿到回答。
  2. 同时开两个沙箱写同名文件，内容互不覆盖；把其中一个搞到 OOM 崩溃或跑超 10 秒测试超时，另一个照常跑完。
  3. 直接 `kill -9` 掉执行器进程留下孤儿沙箱，再重启执行器，孤儿容器被自动清干净；同一台机器上 `grokcli-2api*` 容器始终健康在线、不受打扰。

### 007 · R23：模型专线、配置指纹与可比五把锁

- **规格文件**：[specs/007-model-deployment-scope/spec.md](../../specs/007-model-deployment-scope/spec.md)
- **干什么**：修正 `UNPINNED` 模型 `fingerprint=null` 的问题（配置指纹永远非空）；`modelMode` 卡死三枚举（测试桩走 `LOCAL_ENDPOINT`，不开第四个值）；模型快照上游 URL 做协议与主机白名单校验防 SSRF；实现统一模型端口接口的 `LOCAL_ENDPOINT` 提供方（测试桩/本机端点切换零业务代码改动）；实现沙箱专用 `model-relay`（绑定 `channelToken`、锁死模型名与生成参数、返回 `X-Paper-Agent-*` 归因头和 Token 用量）；实现 `runtimeProfile` 规范化与 `runtimeProfileDigest`、五元组 `comparisonScope` 与 `comparisonScopeKey` 计算。
- **怎么一眼看出真做好了**：
  1. 沙箱拿有效电话卡把请求里的 `model` 改成别的、`temperature` 改成 `1.5`，上游测试桩实际收到的永远是冻结快照里的模型和 `temperature=0`；电话卡过期或伪造就吃 `401/403`。
  2. 同一份 `runtimeProfile` 键顺序打乱算出的 digest 完全一样，改 `memoryMb` 后 digest 和 `comparisonScopeKey` 都变。
  3. 检查全平台 `/api/v1/model-gateway/**` 依然返回 `404`——没有偷跑阶段 6 的活。

### 008 · R16：评测运行端到端闭环（本批的主线总成）

- **规格文件**：[specs/008-benchmark-run-execution/spec.md](../../specs/008-benchmark-run-execution/spec.md)
- **干什么**：写 `V003` 迁移和运行五接口（`GET/POST /benchmark-runs`、`GET /{id}`、`cancel`、`rerun`）+ 最小人工复核接口与证据读取接口 + `/internal/v1/executor/**` Worker 内部接口；实现独立 `benchmark-worker`（领取、租约心跳、按 `epoch` 幂等回写、过期代次拒绝、失联重领与次数上限、取消收尾、孤儿清理）；实现 `QA`/`CITATION_CHECK`/`TASK` 确定性规则判分器（`rules-v1`）与 S3 证据归档；把 DSH 插件维护台「评测运行」页签从内存模拟切换成真实后端数据（代理白名单加 `/benchmark-runs`，发起弹窗真实下拉、非终态 3 秒轮询、详情弹窗看证据与最小复核、取消与复跑、刷新恢复）。
- **怎么一眼看出真做好了**（也是本批的联合大验收）：
  1. 在 WSL 起好整套 Compose 与锁定版 DSH Web，管理员从维护台真实点一次评测，看到沙箱真跑、逐题结果和模型信息落进真实 MySQL、证据从 S3 取回；复核完 `PENDING_REVIEW` 自动进入 `COMPLETED`；F5 刷新和重启平台后数据一模一样。
  2. 中途取消保留部分结果（没跑的保持 `NOT_RUN` 不扣通过率分母），再按原配置复跑生成关联的新运行。
  3. 人为让 Worker-1 失联让 Worker-2 按新 `epoch` 接手，然后让 Worker-1 交迟到结果——接口回 `409` 且数据库新成绩不动；全程用户电脑不开机也不影响云端考试。

### 批次整体验收：跨四个小需求一起看

单个 `spec.md` 各自通过还不够（比如 005 库是好的、006 沙箱是好的，但 008 没把取消信号传给沙箱，整链就是断的）。本批设一个**联合整体验收场景**，记在 `breakdown.md` 的「整体验收」里：

> 在 WSL 原生 Docker 与 Compose（`paper-agent-bench`，真 MySQL 8.4 + Redis + S3）上，保持全部用户设备离线：管理员通过 DSH 维护台完成「发布评测集 → 选择模型与发布提交运行 → 沙箱在断外网/只读语料条件下真实执行 → 规则判分与 S3 证据 → 中途取消保留部分结果 → 原配置复跑 → 人工复核清零进入 COMPLETED → 浏览器刷新与平台容器重启后数据完整恢复」全链路；期间注入一次 Worker 失联重领、一次 Redis 停机、一次沙箱超时/OOM，验证旧 `epoch` 结果零覆盖、平台业务零 `5xx`、异常只记 `INFRA_ERROR`、无 LLM 判分参与、同机 `grokcli-2api*` 容器与数据零影响。

---

## 十、这批明确不做什么（防止范围悄悄膨胀）

下面这些事**很重要，但不在这一批**。写清楚是为了避免开发时顺手做一半、验收时以为已经做完：

| 不做的事 | 归哪个后续子需求 / 决策 | 本批怎么处理边界 |
| --- | --- | --- |
| LLM-as-Judge 给正式分数打分 | DEC-04（首期禁用） | 正式判定只用确定性规则 + 人工复核；代码和清单里明确 `llmJudgeEnabled: false` |
| 平台模型网关、按人配额、429 限流、三模式切换 UI、停用网关秒级熔断 | R22（阶段 6，最后插件化插入） | `/api/v1/model-gateway/**` 不注册（保持 `404`）；不建 `model_quota_usage` 表；测试桩只用 `LOCAL_ENDPOINT` |
| 完整登录、账号会话、CSRF、设备绑定与权限矩阵 | R08 | 沿用显式开启的 Host 注入开发身份头（默认关闭）+ 现有管理员拦截器；Worker 用独立内部接口和令牌 |
| RSI 自动进化（训练/验证/测试集互斥、Proposer 候选、Memory、多轮 0 退化筛选、采用回退） | R04、R05、R06 | 普通运行只收 `REGRESSION` 评测集、拒收 RSI 候选 ID；沙箱与 Worker 设计成以后可复用同一执行链 |
| 完整报告页、`GET .../report` 汇总统计报告、基线设定与管理（`benchmark-baselines`）、两版回归对照结论、模型矩阵、ECharts 趋势与对照图 | R17、R18、R24 | 本批只做「评测运行」页签和详情弹窗内的真数据、真进度、真五态计数、真证据查看与最小复核；不给用户画假的基线涨跌结论 |
| 知识库在线导入与多库管理 API | R10 | 本批语料快照按固定修订预先准备在本机受控目录（如 `vendor/transferattack-wiki.lock.json` 固定 commit 的只读副本），执行器按 `corpusRev` 安全解析并挂载 |
| 本机文件任务、多账户本机隔离、Windows DSH Desktop 完整准入 | R11–R13、R20 | 本批验收在 Linux DSH Web（WSL）+ 云端沙箱上完成；论文 Agent Bundle 本身复用现有 `services/agents/paper-agent` |
| 第 13 张业务表、跨设备工作区同步 | 数据库设计 / PRD | 一张新表都不建；不做任何工作区同步 |

---

## 十一、拍板基线与合理默认（评审时重点看这一页）

### 1. 团队已经拍死、本批直接继承的红线

- **DEC-02**：模型接入（方案 C）在阶段 6 最后以插件形式插入；阶段 1–5 只用统一模型端口 + `LOCAL_ENDPOINT`（本机 `127.0.0.1` OpenAI 兼容端点或测试桩），枚举绝不加第四个值。
- **DEC-04**：禁用 LLM-as-Judge 参与正式判分；只用可核查规则 + 人工复核。
- **DEC-06**：Agent 发布清单继续用 ES384 签名验签（R07 已实现，运行选发布时读已验签登记的发布记录，不伪造未登记发布）。
- **Docker 沙箱边界**：只读挂载固定 `wiki/read`、独立工作目录与 `DSH_HOME`、CPU/内存限额、禁止直接访问外网；模型调用只走执行器提供的受控通道；平台独立于执行器与沙箱启动和提供历史服务。
- **数据库设计**：12 张业务表、逻辑外键、不建运行尝试/事件流水表、派生指标实时算、`frozen_manifest_json` 不可变、运行与用例结果软删除保留。
- **原型红线**：正式前端严格按 `api.md`、`design.md` 和现有插件组件重写接入，严禁复制或改写 `docs/prototype/benchmark-console.html`；`vendor/dsh/` 零补丁修改。

### 2. 本批采用的合理默认值（全部集中在配置，方便调整，无需现在拍板阻塞）

这些数值都有明确出处或工程惯例，如果你或团队想改其中某个默认口径，直接指出即可，规格随之微调：

| 项目 | 本批默认取值 | 理由与修改方式 |
| --- | --- | --- |
| 沙箱资源默认 | CPU `4.0` 核（上限 4）、内存 `4096 MiB`（单沙箱上限 `8192`）、PID `512`、墙钟默认 `600s`（可按题型配 `300/600/900`） | 对齐 `docs/bench` §7 算力上限与基准机；16GB 机器跑 8GiB 沙箱太挤，默认 4GiB 更稳；写在 `runtimeProfile` 可覆盖，受服务端上限保护 |
| 默认沙箱并发 | 每执行器 `maxConcurrentSandboxes=2` | 2×4GiB 在 15.6GiB 内存内给平台/MySQL 留足余量；环境变量可调 |
| 租约与心跳 | 租约 `60s`、心跳间隔 `15s`、`maxAttempts=3`（即首次 + 最多 2 次失联重试） | 对应 SRS「默认重试上限 2 次」；可通过平台/Worker 配置调整 |
| 取消宽限与兜底 | 沙箱停止宽限期 `10s`（后 `docker kill`）；`CANCELLING` 平台兜底转 `CANCELLED` 超时 `30s` | 保证取消不会永远卡在中间态；可配置 |
| 运行状态轮询 | 有非终态运行时前端每 `3s` 轮询一次（`includeResults=false` 轻量轮询计数） | 不需要提前引入 WebSocket，够用且简单；切页签/卸载组件自动停表 |
| S3 默认实现与端口 | Compose 默认 MinIO，内部 S3 端点统一 `8333`（桶默认 `paper-agent-evidence`） | 对齐 `api.md` 写的内部端口 `8333`；业务只依赖标准 S3 协议，换 SeaweedFS 等不改代码 |
| 宿主机映射端口 | 平台 `127.0.0.1:18080:8080`；MySQL 可选 `127.0.0.1:13306:3306`；Redis/S3/relay 不对宿主机公网开放 | 避开 WSL 已有的 `3000`、`5432` 和同机 Redis/MySQL 冲突，与插件 `18080` 配置一致 |
| 幂等响应码 | `POST /benchmark-runs` 新建返回 `202`，同幂等键同内容命中返回 `200`（同一 `runId`），异内容 `409 IDEMPOTENCY_CONFLICT` | 语义直观、对调用方明确区分新建与复用；写入 `api.md` 契约 |
| `V003` 加列方案 | 给 `benchmark_runs` 加 `epoch/attempt/lease_owner/lease_expires_at/idempotency_key/request_digest` 六列 + 两个索引 | 不建第 13 张表、不改 `frozen_manifest_json`，同时给 R07 提供真实的 V001/V002→V003 迁移考题；归并时同步 `database-design.md` |

### 3. 实施前需要你知道的两件环境小事（不影响现在确认规格）

1. **WSL 里要补装 JDK 21 和 Maven 3.9 到持久目录**：当前 WSL PATH 里没有 `java`/`mvn`，之前的 `/tmp/pa-tools` 已经随 `/tmp` 重启没了。实施第一天先把它们装到 `/opt` 或 `~/.local/tools`，不要装 `/tmp`。
2. **Docker 命令一律在 WSL 终端执行**：本仓库当前挂载在 Windows 的 DSH 会话下也能看到，但跑 `mvn` 和 `docker compose` 时请进 `wsl -d Ubuntu-24.04` 的 `/home/shenan/github/paper-agent-benchmark` 目录执行；本机 WSL 里的 `grokcli-2api*` 容器和它的 Postgres/Redis 数据请勿触碰。

---

## 十二、下一步怎么走

1. **你审这份人类阅读版和 4 份 `spec.md`**：重点看第十一章的默认取值、第十章的「不做清单」、以及最小人工复核放在 008 里是否合意（如果你想让复核完全留到 R17，也可以把 `PUT .../review` 挪到 R17，只是 `REVIEW_REQUIRED` 的运行在本批结束后会先停在待复核状态）。
2. **确认后按顺序进入 Spec Kit 计划与任务阶段**：对 `005` 起分别运行 `$speckit-plan`、`$speckit-tasks`（运行时带 `SPECIFY_FEATURE_DIRECTORY=specs/005-...` 和 `SPECIFY_FEATURE_NO_PERSIST=1`，沿用当前分支、不写 `.specify/feature.json`），再按 005/006 并行 → 007 → 008 实施与实机验收。
3. **验收通过后归并**：按 `breakdown.md` 的「总文档影响」更新现行设计、API 与数据库文档，把已验证能力归并进 `openspec/specs/`，不在未实施前提前写入现行总文档。
