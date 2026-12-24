# Research · R03 Docker 沙箱隔离

**Feature** `specs/006-docker-sandbox-isolation` · **Date** 2026-12-24

本文件记录 Phase 0 的设计决策、替代方案以及实测踩坑；所有结论均来自 WSL `Ubuntu-24.04` 原生 Docker `29.10.0`（snap、cgroup v2、amd64）上的真实执行。

## D1 · 通过 Docker CLI + `ProcessBuilder` 访问 Docker，而不是 Docker Java SDK

- **Decision**: `SandboxRunner` 以固定参数数组直接调用 `docker` 可执行文件（自动探测 `/snap/bin/docker` 或 `/usr/bin/docker`，可配置覆盖），用 Jackson 3 `ObjectMapper` 解析 `docker inspect` JSON。
- **Rationale**: Docker Engine `29.10.0` 对该仓库可选的老 `docker-java` SDK 存在 API 版本协商风险；CLI 与快照/dockerd 版本完全一致，且参数逐 token 传递不存在 shell 注入面。
- **Alternatives considered**: `docker-java`（版本兼容风险和额外传递依赖）；Docker REST API over unix socket（需自写 HTTP over UDS 与 API 版本管理，收益与风险不成比例）。

## D2 · 每次执行独立 Docker 命名卷，不使用 `/tmp` 或仓库路径 bind mount

- **Decision**: `pa-sbx-vol-<executionId>` 命名卷挂载到 `/workspace/run`（承载 `DSH_HOME=/workspace/run/<dshHomeSubdir>`、`prompt.txt`、`sandbox.patch.yml`、`artifacts/<caseId>/`、`run-meta.json`）；语料只读 bind mount `<corpusStoreHostDir>/<corpusRev>/wiki` → `/workspace/wiki/read`。
- **Rationale**: snap 版 dockerd 有私有挂载命名空间，tracking 到 `/tmp` 的 bind mount 不可靠；命名卷天然没有 Worker 容器内外路径错位问题。
- **Alternatives considered**: 宿主目录 bind `/tmp/...`（snap 私有 `/tmp` 失效）；tmpfs 挂载 `/workspace/run`（无法用 `docker cp` 在容器退出后归档产物，且容量受内存限额挤占）。

## D3 · `TMPDIR` 必须指向可写命名卷（关键实测坑）

- **Decision**: `docker create` 传入 `TMPDIR=/workspace/run/.tmp`，入口脚本先 `mkdir -p "$TMPDIR"`；`/tmp` 保持 `--tmpfs /tmp:rw,noexec,nosuid,size=<tmpfsSizeMb>m`。
- **Rationale**: DSH `0.2.2-rc.5` 依赖 `node-addon-require-builtin-linux-x64-gnu`，其 loader（`node-addon-native-custom-loader`）把预编译 `.node` 复制到 `os.tmpdir()/node-addon-native-custom-loader-<uid>/native-cache` 再 `dlopen`；`/tmp` 的 `noexec` 导致 `failed to map segment from shared object`，DSH 报 `No usable native binding found for node-addon-require-builtin-linux-x64-gnu (auto)` 并退出 1。改为卷内 `TMPDIR` 后加载成功（`PAPER_AGENT_MODE=dsh` 真实会话退出码 0）。`.tmp` 目录不计入产物收集。
- **Alternatives considered**: 放宽 `/tmp` 去 `noexec`（违反规格 `noexec`/`nosuid` 要求）；重新编译 addon（无必要，且 DSH 包已带 linux-x64 预编译件）。

## D4 · 独立 `docker create` + `docker start` + 轮询 `inspect` + `docker logs` + `docker cp` + `rm -f`

- **Decision**: 慢路径显式管理容器生命周期，不用 `docker run --rm`。退出后用 `docker logs`（stdout/stderr 分别归档并取有界 tail）、`docker inspect`、`docker cp <cid>:/workspace/run/. <archive>/workspace-run/` 归档证据，最后 `docker rm -f` + `docker volume rm`。
- **Rationale**: 需要精确读取 `State.ExitCode`/`State.OOMKilled`、在超时/取消时先 `docker stop -t <graceSeconds>` 再 `docker kill`、并在删除容器/卷之前完成产物的宿主归档。`--rm` 会在退出瞬间删容器导致 `docker cp`/`inspect` 竞态。
- **注意**: 宿主归档目录绝不能位于 `/tmp`：snap 版 dockerd 的 `docker cp` 目标路径解析在私有 `/tmp` 命名空间中，对宿主 `/tmp/...` 报 `invalid output path: directory "..." does not exist`。因此默认归档 `/home/shenan/.local/share/pa-sandbox-artifacts`，测试用 `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>`。

## D5 · `--json` NDJSON 作为会话事件与最终回答来源

- **Decision**: 容器内执行 `node /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile headless --patch /workspace/run/sandbox.patch.yml --approval-policy never --json -`，stdin 重定向 `/workspace/run/prompt.txt`。Runner 解析 NDJSON：`session` → `sessionId`；`tool_call` → `toolCalls`（`skill` 工具计为 `skillToolCalled=true` 且收集 `input.name` 到 `skillsLoaded`）；`text` → 候选文本；`final` → `answerText`（为空则回退最后一条 `text`）。
- **Rationale**: `--json` 投影由 DSH 持久会话事件产生（已读 `dsh-headless/lib/json-stream-*.js` 源码核实）；不含 `--json` 时 stdout 是纯文本回答但没有工具事件。NDJSON 的工具事件名与字段（`tool/call` → `type:"tool_call", tool, input`；`tool/result` → `type:"tool_result"`）已在宿主机原型和最终集成测试（`skill`/`read`/`write` 三次工具调用）中实证。
- **Alternatives considered**: 纯文本 stdout（无法证明 Skill 工具真实调用）；读取会话 JSONL 文件（需额外解析 DSH 内部持久化格式，且 `--json` 已给出所需投影）。

## D6 · DSH 镜像内烘焙固定 Bundle，摘要强制校验

- **Decision**: `scripts/prepare-bundle.py` 按 `workers/rsi/validate.mjs` 的已验证逻辑组装 Bundle（`bundle/` + `AGENTS.md` → `plugins/paper-instructions/AGENTS.md` + `.dsh/skills` → `plugins/paper-instructions/skills`），输出到 `target/docker-build-context/bundle`，Dockerfile 以真实文件 `COPY bundle/ /opt/paper-agent-bundle/`。摘要算法见契约 §bundleDigest。镜像 label `paper-agent.bundle-digest` 固化摘要（本次 201 文件 / 82 个 Skill 目录 → `1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b`）。
- **Rationale**: 满足「不额外 bind mount 宿主机文件进沙箱」红线；请求 `agentBundle.bundleDigest`（以及可选 `bundleDir` 复算摘要）必须等于镜像 label，否则在创建任何资源前以 `BUNDLE_DIGEST_MISMATCH` 拒绝；批内不支持自定义候选 Bundle 注入沙箱（接口预留 `bundleDir`/`sourceRef` 位置，RSI 后续可扩展）。
- **Alternatives considered**: 每次执行用 helper 容器把候选 Bundle 拷入命名卷（批内 RSI 尚未交付，先不引入未验证路径）；Dockerfile 内 `npm install` 在线安装 DSH（构建期实测 registry 拉取慢且与测试容器资源争用，见 D9）。

## D7 · 受控探针模式与正式执行共用同一 `docker create` 参数向量

- **Decision**: `RuntimeSpec.probeMode` ∈ `NONE`（默认，真实 DSH）/`SELF_CHECK`/`OOM`/`HANG`/`CRASH_NONZERO`，仅改变传入容器的 `PAPER_AGENT_MODE`，其余所有隔离参数（网络、只读根、cap-drop、security-opt、限额、挂载、标签、用户）完全一致；`SELF_CHECK` 运行镜像内 `probe-selfcheck.mjs` 并写出 `/workspace/run/probe-result.json`，作为普通产物收集。
- **Rationale**: 规格 UC-02 允许「受控探针模式或独立自检容器使用相同沙箱启动参数」；共用参数向量才能证明正式 DSH 会话与自检所用隔离完全相同。`HANG` 忽略 SIGTERM，用于证明先 `stop -t grace` 后 `kill` 的升级路径；`OOM` 按 8 MiB 块持续分配触摸内存直至 cgroup OOM；`CRASH_NONZERO` 写部分产物后 `exit 137` 用于崩溃隔离与清理。
- **Alternatives considered**: 在测试中另起 `docker run` 硬编码参数（会与 Runner 实际参数漂移）。

## D8 · 确定性两/三轮 tool-calling 测试桩 + 双网测试中继

- **Decision**: 测试夹具创建两个专用网络 `pa-r03-test-sandbox-net`（`--internal`，仅沙箱与中继第二网卡）与 `pa-r03-test-platform-net`（桩与中继主网）；`pa-r03-model-stub-test`（别名 `model-stub`，`/v1/chat/completions` 与 `/v1/models`、`/__test/stats`）是 tool-calling 状态机：历史无 `tool` 消息 → `skill{name:"citation-check"}`；1 条 → `read{file_path:"/workspace/wiki/read/index.md",offset:1,limit:40}`；2 条且 prompt 含 `ARTIFACT_PAYLOAD=` → `write{file_path:"/workspace/run/artifacts/<caseId>/answer.md",content:...}`；否则输出最终回答（从 tool 消息提取 `<skill_content name="citation-check">`、`/workspace/wiki/read/index.md` 标题行、`Created file` 证明）。`pa-r03-model-gateway-test`（别名 `model-relay`，仅中继有该别名；双网）校验 `Authorization: Bearer <token>`（失败 401 且不转上游）、冻结模型不一致 422、向下游始终以 `stream:false` 请求上游并强制 `model=frozen-model, temperature=0`；对客户端请求 `stream:true` 合成 OpenAI SSE（role/tool_calls/content/finish_reason+usage/`[DONE]`）并附 5 个 `X-Paper-Agent-*` 归因头；`/__test/stats` 与 `/__test/reset` 供断言。`pa-r03-platform-listener-test` 仅接平台测试网并带 `mysql/redis/s3/platform-app` 别名，监听 3306/6379/8333/8080/19000，统计外部连接数并断言为 0。
- **Rationale**: 真实 DSH `pi-ai` 的 `openai-completions` 适配器始终向上游发 `stream:true` SSE（见 handoff facts 与实测）；工具 schema 由 DSH 请求自带，桩只发 `tool_calls` 即可驱动 DSH 真正执行 `skill`/`read`/`write`（实测 `role:"tool"` 返回内容被下一轮收到）。中继自身不发布任何宿主端口。
- **Alternatives considered**: 宿主机 `127.0.0.1` 桩（沙箱只接 internal 网络不可达，且 WSL 回环与 Docker 网关语义复杂）；固定 echo 桩（无法证明真实工具/指令加载）。

## D9 · 沙箱镜像内 DSH 安装采用「宿主预安装目录 staging」+ Dockerfile 版本断言

- **Decision**: `scripts/build-image.sh` 支持 `DSH_INSTALL_SOURCE` 指定已安装目录（本次用持久目录 `/home/shenan/.local/tools/dsh-0.2.2-rc.5`，版本 `0.2.2-rc.5`）复制 `node_modules` 到 build context `dsh-install/`，Dockerfile 仍保留 `COPY dsh-install/ /opt/dsh/` + `node -e` 断言 `package.json.version === "0.2.2-rc.5"` + `spawn-helper` chmod 0755。未设置 `DSH_INSTALL_SOURCE` 时脚本在宿主 `npm install --prefix <context>/dsh-install @deepseek-ai/dsh@0.2.2-rc.5 --no-audit --no-fund`。
- **Rationale**: Docker 构建期在线 `npm install`（669 个嵌套包）在本机实测 260 s 超时/网络失败且与测试辅助容器争抢资源；宿主机具 registry 可达且已锁定安装，staging 后镜像构建 ~40 s。锁版在脚本入口（拒绝非 `0.2.2-rc.5`）、staging 后与镜像构建期三处断言。
- **Alternatives considered**: 在 Dockerfile 内 `npm install`（实测失败）；只 `COPY /home/shenan/.local/tools/...` 直接绝对路径（Dockerfile 无构建上下文可移植性）；发布私有 npm 镜像（超出范围）。

## D10 · 资源默认值、宿主机内存保护与并发

- **Decision**: `maxConcurrentSandboxes=2`（`Semaphore` 公平排队）；`cpus ∈ (0, min(配置 maxCpus, 4.0)]`；`memoryMb ∈ [16, min(配置 maxMemoryMb, 8192)]`，且不得超过 `/proc/meminfo` `MemAvailable * 0.8`（超出抛 `RESOURCE_BUDGET_EXCEEDED`）；`wallTimeoutSeconds ∈ [1, 86400]`；`killGraceSeconds` 默认 10（测试重点用 3 缩短总时长；UC-04 提前断言 inspect 后仍按 3 秒宽限并记录）；`tmpfsSizeMb=128`；`pidsLimit=512`；`user=10001:10001`；`--memory-swap == --memory`；`--read-only`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`。
- **Rationale**: 对齐规格 §2.1/FR-005 与 008 的准入边界；Runner 允许 `wallTimeoutSeconds=1` 以便 006 的 10 秒与 2 秒超时测试直接调用，30–1800 平台准入留给 008。`docker inspect` 实测 `NanoCpus=2000000000`、`Memory=268435456`、`MemorySwap=268435456`、`PidsLimit=512`、`CapDrop=["ALL"]`、`SecurityOpt=["no-new-privileges"]`、`ReadonlyRootfs=true`。
- **Alternatives considered**: 不设宿主机内存守卫（并发 2×8192 MiB 可能压垮 16 GiB 宿主）；固定不允许 10 秒以内超时（无法测试 UC-04）。

## D11 · 孤儿清理仅按项目标签与 execution-id/epoch 匹配

- **Decision**: `cleanupOrphans(Set<String> activeExecutionIds)` 与 `cleanupOrphans(Map<String,Long> activeExecutionEpochs)` 均执行 `docker ps -aq --filter label=paper-agent.sandbox=true`，逐个 `docker inspect` 校验 `Config.Labels["paper-agent.sandbox"]=="true"` 且存在合法 `paper-agent.execution-id` 与数值 `paper-agent.epoch`；仅清理不在活跃集合中（或 epoch 不等于活跃映射值）的容器：`docker stop -t <grace>` → 最多 3 次 `docker rm -f <cid>` 并 `inspect` 复核；成功后仅当卷同时带 `paper-agent.sandbox=true`、匹配 execution-id 与 epoch 标签才 `docker volume rm` 该卷。永不调用任何 `* prune`，永不按镜像名或名称模糊匹配。
- **Rationale**: 规格 FR-008 与同机 `grokcli-2api*` 红线；映射重载用于 008 新 epoch 重领后旧容器（epoch 过期）的回收，同时避免误删当前代次活跃容器。测试实测：SIGKILL 模拟执行器后新 Runner 一次 `cleanupOrphans(Set.of())` 删除 1 个孤儿容器及其卷，残留 0；映射 epoch=2 时 epoch=1 容器被删；epoch 匹配时保留；`grokcli-2api*` 三个容器状态前后一致。
- **Alternatives considered**: 按容器名前缀 `pa-sbx-` 扫描（可能与用户手工同名容器冲突）；cron 脚本 `docker container prune`（红线禁止）。

## D12 · 凭据与日志脱敏

- **Decision**: `channelToken` 通过 `PAPER_AGENT_CHANNEL_TOKEN` 环境变量由 `docker` CLI 进程继承并传入容器（`--env PAPER_AGENT_CHANNEL_TOKEN` 不带值），不进入 `docker create` argv、不进入 overlay 文本、不写入 `result.json`/`prompt.txt`/日志归档；Runner 对所有归档文本与 `stdout`/`stderr`/`errorMessage` 做 token 字符串替换脱敏（`***REDACTED***`）。
- **Rationale**: 规格 FR-004/§安全约束与 007/008 的密钥不进日志要求；测试断言归档日志与结果文件不含测试 token，同时容器 `env` 中确实含该 env（沙箱内 DSH 需要）。
- **Alternatives considered**: 通过 stdin 传 token（容器入口只读 prompt stdin；`docker create` 阶段无 stdin）；临时文件（需挂载或写入镜像外卷，增加泄露面）。

## D13 · 镜像构建上下文与 `--label` 传递

- **Decision**: `scripts/build-image.sh` 每次都重建 `target/docker-build-context/`（`prepare-bundle.py --out` 会清空并重新组装），复制 `docker/Dockerfile`、`entrypoint.sh`、`run-meta.mjs`、`probe-selfcheck.mjs` 到上下文根，并 `docker build --build-arg BUNDLE_DIGEST=<digest> --label paper-agent.bundle-digest=<digest> --label paper-agent.dsh-version=0.2.2-rc.5 -t <ref> <ctx>`。Dockerfile 中 `LABEL paper-agent.bundle-digest="${BUNDLE_DIGEST}"`（BuildKit 实际写入最终镜像 label，实测 `docker image inspect` 可读出摘要）。
- **Rationale**: 构建上下文自包含且可重复；不依赖仓库根 context 或跨目录 `COPY`。最终镜像 ID：`sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659`（每次重建因层时间戳等会有新 ID，但 `bundleDigest` 稳定不变）。
- **注意**: Dockerfile 中 `COPY` 源路径必须是上下文根相对路径（`entrypoint.sh` 等），不能写成 `docker/entrypoint.sh`；镜像不使用 `VOLUME` 指令，使空命名卷挂载到 `/workspace/run` 时继承镜像层属主 `10001:10001`（实测非 root 用户可直接写）。
