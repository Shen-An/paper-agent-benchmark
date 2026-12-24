---
description: "Task list for R03 Docker 沙箱隔离与受控执行底座"
---

# Tasks: R03 Docker 沙箱隔离与受控执行底座（`paper-agent-benchmark-platform`）

**Input**: Design documents from `/specs/006-docker-sandbox-isolation/`

**Prerequisites**: [plan.md](plan.md) (required), [spec.md](spec.md) (required for user stories), [research.md](research.md), [data-model.md](data-model.md), [contracts/sandbox-runner-api.md](contracts/sandbox-runner-api.md), [quickstart.md](quickstart.md)

**Tests**: 必须包含（规格 §4 FR-001–FR-008、§5 UC-01–UC-05、§6 SC-001–SC-004 要求自动化集成验收）；已随本文件同批实现并在真实 Docker 上验证通过。

**Organization**: 按 User Story 分阶段，每个故事可独立验收；字段约束以 `data-model.md` 的 `Entity.field` 为权威来源。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可与同阶段其他任务并行（不同文件、无未完成依赖）
- **[Story]**: 所属用户故事 US1..US5（仅 User Story 阶段携带；Setup/Foundational/Polish 不带）
- 每个任务包含精确文件路径；`[X]` 仅标记已实现并经 `mvn verify`（真实 Docker）验证通过的任务

## Path Conventions

- 模块根：`services/benchmark-platform/sandbox-runner/`
- Java 源码：`src/main/java/org/paperagent/sandbox/`；测试：`src/test/java/org/paperagent/sandbox/`；测试夹具：`src/test/resources/helper/`
- 镜像与入口：`docker/`；Bundle/镜像脚本：`scripts/`；规格产物：`specs/006-docker-sandbox-isolation/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 新建独立 Maven 库模块、Bundle 组装脚本与沙箱镜像构建定义

- [X] T001 Create `services/benchmark-platform/sandbox-runner/pom.xml`（`org.paperagent:sandbox-runner:0.1.0-SNAPSHOT`，`packaging=jar`，parent `org.paperagent:benchmark-platform:0.1.0-SNAPSHOT` + `<relativePath>../pom.xml</relativePath>`，依赖 `tools.jackson.core:jackson-databind` 与 test scope `org.junit.jupiter:junit-jupiter`、`org.assertj:assertj-core`；不修改父 POM，不引入 Spring 依赖或 Boot 插件）
- [X] T002 Write `services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py`：按 `workers/rsi/validate.mjs` 已验证逻辑组装论文 Bundle，并按 [contracts/sandbox-runner-api.md §6](contracts/sandbox-runner-api.md) 的确定性算法输出 `bundleDigest`；本次实测 `bundleDigest=1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b`（201 文件 / 82 Skill 目录），记录 `data-model.md` 的 `SandboxExecutionRequest.agentBundle` 摘要约束
- [X] T003 Write `services/benchmark-platform/sandbox-runner/docker/Dockerfile`：`node:24-bookworm-slim`（实测 Node `v24.24.0 >= 24.9.0`）、`/opt/dsh` 锁定 DSH `0.2.2-rc.5` 并断言版本、`spawn-helper` chmod 0755、`/opt/paper-agent-bundle` 真实文件拷贝、`groupadd/useradd 10001`、`/workspace/run` 属主 `10001:10001`（无 `VOLUME`）、`USER 10001:10001`、`LABEL paper-agent.sandbox-image/dsh-version/bundle-digest`
- [X] T004 Write `services/benchmark-platform/sandbox-runner/scripts/build-image.sh`：重建 `target/docker-build-context/`（`prepare-bundle.py` + 复制 docker 文件 + staging `dsh-install/` 校验版本与 spawn-helper 权限），拒绝非 `0.2.2-rc.5`，`docker build` 传递 `BUNDLE_DIGEST`；实测产出 `paper-agent-sandbox:0.2.2-rc.5`，最终镜像 ID `sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 公共数据类型、配置、受控镜像入口与受控测试夹具 — 所有用户故事的前置

- [X] T005 [P] Create `src/main/java/org/paperagent/sandbox/SandboxStatus.java` 与 `SandboxErrorCode.java`：终态枚举 6 项（`SUCCEEDED`/`NON_ZERO_EXIT`/`TIMED_OUT`/`OOM`/`START_FAILED`/`CANCELLED`），校验错误码枚举 19 项（见 `data-model.md` §6 与 `SandboxErrorCode` 清单）
- [X] T006 [P] Create `src/main/java/org/paperagent/sandbox/SandboxValidationException.java`：`extends IllegalArgumentException`，`code()` 返回 `SandboxErrorCode`，消息形如 `"<CODE>: <detail>"`
- [X] T007 Create `src/main/java/org/paperagent/sandbox/SandboxRunnerConfig.java`：不可变 builder 配置；落实 `data-model.md` 的 `SandboxRunnerConfig.sandboxImageRef`、`SandboxRunnerConfig.sandboxNetwork`、`SandboxRunnerConfig.corpusStoreDir`、`SandboxRunnerConfig.corpusStoreHostDir`、`SandboxRunnerConfig.maxConcurrentSandboxes`、`SandboxRunnerConfig.maxCpus`、`SandboxRunnerConfig.maxMemoryMb`、`SandboxRunnerConfig.killGraceSeconds`、`SandboxRunnerConfig.tmpfsSizeMb`、`SandboxRunnerConfig.artifactCollectDir`、`SandboxRunnerConfig.bundleStoreDir`、`SandboxRunnerConfig.dockerBinary`、`SandboxRunnerConfig.extraSandboxLabels`（禁止覆盖保留标签）、`SandboxRunnerConfig.containerNamePrefix`、`SandboxRunnerConfig.volumeNamePrefix`、`SandboxRunnerConfig.maxLogBytes`、`SandboxRunnerConfig.pollIntervalMillis`、`SandboxRunnerConfig.selfCheckPlatformHost` 约束与默认值
- [X] T008 Create `src/main/java/org/paperagent/sandbox/SandboxExecutionRequest.java`：不可变 record 及嵌套 `AgentBundle`/`ModelSpec`/`RuntimeSpec`（含 `TOOL_POLICY_RESTRICTED="restricted-tools-v1"`、`defaults()`）/`InputSpec`，字段与 [contracts/sandbox-runner-api.md §2](contracts/sandbox-runner-api.md) 精确一致
- [X] T009 Create `src/main/java/org/paperagent/sandbox/SandboxExecutionResult.java`：不可变 record 及嵌套 `SandboxArtifact(relativePath,sizeBytes,sha256,stagedPath)`、`SandboxToolCall(tool,inputJson)`、便利方法 `isCompletedNormally()`，字段与 [contracts/sandbox-runner-api.md §3](contracts/sandbox-runner-api.md) 精确一致
- [X] T010 [P] Write `services/benchmark-platform/sandbox-runner/docker/entrypoint.sh`、`docker/run-meta.mjs` 与 `docker/probe-selfcheck.mjs`：非 root 入口先 `mkdir -p "$DSH_HOME" "$TMPDIR"`（`TMPDIR=/workspace/run/.tmp` 规避 `/tmp noexec` 下 DSH 原生 addon `dlopen` 失败），从 env 写 `prompt.txt`/`sandbox.patch.yml`，`dsh` 模式以 `--json` 运行锁定 DSH；`run-meta.mjs` 记录 `dshPackageVersion`/`uid`/挂载并复算 bundle 摘要；自检探针覆盖语料只读、根只读、凭据边界、公网/平台网络隔离、受控中继 401/422/归因头（不修改语料）
- [X] T011 [P] Write `services/benchmark-platform/sandbox-runner/src/test/resources/helper/model-stub.mjs`、`model-relay.mjs`、`platform-listener.mjs` 与 `src/test/java/org/paperagent/sandbox/R03TestSupport.java`：`pa-r03-test-sandbox-net`（internal）+ `pa-r03-test-platform-net` 双网拓扑、三轮 tool-calling 状态机桩（`skill` → `read(file_path=/workspace/wiki/read/index.md)` → `write(/workspace/run/artifacts/<caseId>/answer.md)` → `final`）、测试中继（401/422/强制冻结 model+temperature/SSE 合成/5 个 `X-Paper-Agent-*` 归因头/`/__test/stats`）、伪平台监听器；夹具创建/清理前均校验 `paper-agent.test=r03` 标签，测试归档目录用 `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>`（非 `/tmp`）

**Checkpoint**: 类型/配置/入口/夹具就绪 — 用户故事实现可开始

---

## Phase 3: User Story 1 - 冻结样例在沙箱内跑通真实 DSH 论文问答（Priority: P1）🎯 MVP

**Goal**: FR-001 / UC-01：给定合法冻结执行描述，在只接 internal 测试网的沙箱内真实启动 DSH `0.2.2-rc.5`，加载论文指令/Skill，返回非空回答、产物与元数据。

**Independent Test**: `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc01_realDshSandboxRunWithSkillReadWriteTools`

### Tests for User Story 1

- [X] T012 [P] [US1] Add integration test `uc01_realDshSandboxRunWithSkillReadWriteTools` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：断言 `SUCCEEDED`/`exitCode=0`、`answerText` 含 `SANDBOX_FINAL_OK`/`CASE_ID`/`TITLE_LINE=# 论文知识库`/`READ_CONFIRMED=true`/`SKILL_CONFIRMED=true`/`WRITE_CONFIRMED=true`、`dshVersion="0.2.2-rc.5"`、`imageDigest` 等于本地镜像 `.Id`、`bundleDigest` 等于镜像 label、`sessionId`、`skillToolCalled=true`、`skillsLoaded=["citation-check"]`、`toolCalls=[skill,read,write]`、`artifacts` 含 `artifacts/transferattack-qa-1/answer.md` 且内容由 DSH `write` 工具写入、`containerRemoved/volumeRemoved=true`、归档 `stdout.log`/`result.json` 不含 channelToken、宿主语料递归摘要不变、桩统计 `toolCallsEmitted` 含 `skill/read/write`

### Implementation for User Story 1

- [X] T013 [US1] Implement `src/main/java/org/paperagent/sandbox/SandboxRunner.java` 的 `execute` 正路径（`docker volume create` → `docker create` 参数向量 → `docker start` → 轮询 `docker inspect` → `docker logs` 归档 → `docker cp` 收集产物 → 解析 `--json` NDJSON → `docker rm -f` + `docker volume rm`）与 `buildOverlay(ModelSpec)`（按 lead 已验证配方生成 `llm-pi-ai`/`agent-default-model`/`skill-filesystem`/`- insert: paper-instructions` 与 19 项禁用插件，overlay 不含 token），落实 `data-model.md` 的 `SandboxExecutionRequest.model`（`ModelSpec.channelEndpoint`/`channelToken`/`modelId`）与 `SandboxExecutionResult.answerText`（取最后 `final.text`，回退最后 `text`）、`SandboxExecutionResult.dshVersion`、`SandboxExecutionResult.imageDigest`、`SandboxExecutionResult.bundleDigest`、`SandboxExecutionResult.sessionId`、`SandboxExecutionResult.skillToolCalled`、`SandboxExecutionResult.skillsLoaded`、`SandboxExecutionResult.toolCalls` 语义
- [X] T014 [US1] Implement 产物收集与归档（`collectArtifacts`/`archiveDir`/`result.json`）：在删除容器和命名卷**之前** `docker cp` 到 `archiveDir/workspace-run/`；排除 `SandboxExecutionRequest.runtime` 的 `dshHomeSubdir` 目录、`.tmp`、`prompt.txt`、`sandbox.patch.yml`、`run-meta.json`；`SandboxArtifact.relativePath`/`sizeBytes`/`sha256`/`stagedPath` 按 `data-model.md` §4.1 填充；归档文本对 token 脱敏；落实 `SandboxExecutionResult.archiveDir`、`SandboxExecutionResult.artifacts`、`SandboxExecutionResult.containerRemoved`、`SandboxExecutionResult.volumeRemoved`
- [X] T015 [US1] Implement `SandboxRunner.computeBundleDigest(Path)` 与 Bundle 摘要校验（镜像 label / 可选本地 `bundleDir` 复算），与 `scripts/prepare-bundle.py` 同算法，落实 `SandboxExecutionRequest.agentBundle`（`AgentBundle.bundleDigest`/`bundleDir`）约束
- [X] T016 [US1] Implement `SandboxRunnerConfig.extraSandboxLabels` 附加到容器与卷，落实 `SandboxExecutionResult.modelDeploymentId`/`corpusRev` 回显与 `buildPrompt` 评测任务上下文包装（保留 `InputSpec.prompt` 原文）

**Checkpoint**: UC-01 在真实 Docker 上通过（`SUCCEEDED exit=0 durationMs=3324`，`skill/read/write` 真实调用）

---

## Phase 4: User Story 2 - 改语料、连外网、连数据库三连拦截与受控模型通道（Priority: P2）

**Goal**: FR-002 / FR-003 / FR-004 / UC-02：同一受控探针模式与正式执行共用 `docker create` 隔离参数，验证语料只读、根只读、凭据边界、公网与平台存储网不可达、受控中继鉴权/冻结/归因。

**Independent Test**: `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc02_isolationSelfCheck`

### Tests for User Story 2

- [X] T017 [P] [US2] Add integration test `uc02_isolationSelfCheck` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：断言 `uid=10001`、`corpusHashMatchesHost` 且宿主 `index.md` SHA-256 一致、语料新建/修改/删除失败且哈希不变、根文件系统 `/workspace/r03-probe.tmp` 与 `/etc/...` 写入失败、`/workspace/run` 可写、`DSH_HOME=/workspace/run/dsh-home`、无 `/var/run/docker.sock`/宿主 `~/.ssh`/`/home/shenan`/`/etc/docker`、`workspaceMountsExact=[/workspace/run,/workspace/wiki/read]` 且语料挂载 `ro`/卷挂载 `rw`；`https://example.com`/`https://api.openai.com` 与 `1.1.1.1:443`/`8.8.8.8:53` 均失败（`EAI_AGAIN`/`ENETUNREACH`）；`mysql/redis/s3/platform-app/model-stub` 均不可解析/不可连接且伪平台监听器外部连接数 `0`；中继 `models=200 valid=200 badToken=401 missingToken=401 tamperedModel=422 tamperedTemperature=200`、响应含 5 个 `x-paper-agent-*` 归因头、`blockedAuth>=2`、`blockedModel>=1`、`upstreamTotal==2`、上游模型恒 `frozen-model` 且 temperature 恒 `0`、上游桩请求数 == 中继 `upstreamTotal`；结束后 `countResidualSandboxes()==0` 且测试卷 0

### Implementation for User Story 2

- [X] T018 [US2] Implement `RuntimeSpec.probeMode` 映射到入口 `PAPER_AGENT_MODE`（`NONE→dsh`、`SELF_CHECK→probe-selfcheck` 等），确保探针与正式 DSH 共用同一 `buildCreateArgs` 隔离参数向量（`--read-only`、`--tmpfs /tmp:rw,noexec,nosuid,size=<tmpfsSizeMb>m`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`、`--cpus/--memory/--memory-swap/--pids-limit 512`、`--user 10001:10001`、`--workdir /workspace`、命名卷 `/workspace/run`、语料只读 bind `/workspace/wiki/read`、3 个项目标签，无 `--privileged`/host 网络/docker.sock/端口映射），落实 `data-model.md` 的 `RuntimeSpec.probeMode` 与 `SandboxRunnerConfig.tmpfsSizeMb`
- [X] T019 [US2] Validate 语料快照安全：`SandboxExecutionRequest.corpusRev` 正则/拒绝 `..`/`.`/`..`/控制字符/路径分隔符 → `INVALID_CORPUS_REV`；`<corpusStoreDir>/<corpusRev>/wiki` 存在性、非 symlink、`toRealPath()` 落在 `corpusStoreDir` 内、含非空 `index.md` → `CORPUS_SNAPSHOT_MISSING`；`SandboxExecutionRequest.runtime.dshHomeSubdir` 安全校验 → `INVALID_DSH_HOME_SUBDIR`；非法时在创建任何容器/卷/归档前抛 `SandboxValidationException`
- [X] T020 [US2] Implement 凭据脱敏：`ModelSpec.channelToken` 仅经 `PAPER_AGENT_CHANNEL_TOKEN` 环境变量继承传入（`--env PAPER_AGENT_CHANNEL_TOKEN` 不带值），不写入 `docker create` argv、overlay、`prompt.txt`、`result.json`、`stdout.log`/`stderr.log`、`errorMessage`；归档/结果中的 token 子串替换为 `***REDACTED***`

**Checkpoint**: UC-02 在真实 Docker 上通过；语料摘要不变；无外部/平台网络可达；受控中继隔离断言通过

---

## Phase 5: User Story 3 - 并行两题互不串台、一崩不伤邻（Priority: P3）

**Goal**: FR-006 / UC-03 / SC-002：两个沙箱并行（独立 `DSH_HOME` 与命名卷），同名文件与同 caseId 不串扰；一个注入崩溃不影响另一个；2 并发连续 10 次执行零串扰、零语料污染。

**Independent Test**: `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc03_parallelTwoSandboxesIsolatedAndCrashDoesNotAffectNeighbor+sc002_twoConcurrentSandboxesFiveRoundsEach`

### Tests for User Story 3

- [X] T021 [P] [US3] Add integration test `uc03_parallelTwoSandboxesIsolatedAndCrashDoesNotAffectNeighbor` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：A 正常写 `artifacts/case-a/answer.md=PAYLOAD-A-ONLY`（`SUCCEEDED`）；B 用同一 `caseId=case-a` 以 `probeMode=CRASH_NONZERO` 写入 `CRASH_ARTIFACT_PARTIAL` 后 `exit 137` → `NON_ZERO_EXIT`/`OOM`；断言各自归档目录独立、A 的 `artifacts` 只来自 A 的 `archiveDir`、B 的容器/卷已删、残留 0、语料摘要不变
- [X] T022 [P] [US3] Add integration test `sc002_twoConcurrentSandboxesFiveRoundsEach` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：2 线程 × 5 轮共 10 次 `execute`（两 lane 故意使用同一 `caseId` 与 `answer.md`），断言每次 `SUCCEEDED`、回答与产物只含本 lane 本轮 `PAYLOAD-<lane>-round<r>`、不出现另一 lane 标记、`containerRemoved/volumeRemoved=true`、残留容器/卷 0、宿主语料递归摘要不变（串扰/污染事件 0）

### Implementation for User Story 3

- [X] T023 [US3] Implement 并发槽位与目录隔离：`SandboxRunner` 构造 `Semaphore(maxConcurrentSandboxes, fair=true)` 限制同时运行沙箱并在超出时排队；`SandboxRunnerConfig.maxConcurrentSandboxes`、`SandboxRunnerConfig.containerNamePrefix`、`SandboxRunnerConfig.volumeNamePrefix` 派生每执行唯一容器名/卷名；`SandboxExecutionRequest.runtime.dshHomeSubdir` 位于本次执行专属卷 `/workspace/run/<dshHomeSubdir>`；`SandboxExecutionRequest.executionId` 并发活跃去重（`DUPLICATE_ACTIVE_EXECUTION`）；`SandboxExecutionResult.containerRemoved`/`volumeRemoved` 在返回前按 `docker inspect` 确认
- [X] T024 [US3] Implement 崩溃注入探针 `probeMode=CRASH_NONZERO`（`entrypoint.sh` `probe-crash` 写部分 `artifacts/<caseId>/answer.md` 后 `exit 137`）并在终态归类中把 `probe-crash` 的 137 归为 `NON_ZERO_EXIT`（而非 OOM），落实 `SandboxExecutionResult.status`/`exitCode`/`oomKilled` 语义

**Checkpoint**: UC-03 与 SC-002 在真实 Docker 上通过（10 次执行全部 `SUCCEEDED`，每次 3.8–4.3 s）

---

## Phase 6: User Story 4 - 资源限额、超时强杀与 OOM 归类（Priority: P4）

**Goal**: FR-005 / UC-04：`docker inspect` 证实 CPU/内存/swap/PID/cap-drop/no-new-privileges/根只读/网络/端口/挂载限额；超内存被 OOM 终止并归类 `OOM`；死循环忽略 SIGTERM 时先优雅 stop 后 `docker kill`，在 `wallTimeoutSeconds + killGraceSeconds + 清理裕量` 内返回 `TIMED_OUT` 与部分日志。

**Independent Test**: `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc04_inspectLimitsOomAndTimeout`

### Tests for User Story 4

- [X] T025 [P] [US4] Add integration test `uc04_inspectLimitsOomAndTimeout` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：运行中 `docker inspect` 断言 `HostConfig.NanoCpus=2000000000`、`Memory=268435456`、`MemorySwap==Memory`、`PidsLimit=512`、`CapDrop` 含 `ALL`、`SecurityOpt` 含 `no-new-privileges`、`ReadonlyRootfs=true`、`Privileged=false`、`NetworkMode=pa-r03-test-sandbox-net`、`NetworkSettings.Networks` 仅该网（无 bridge）、`PortBindings` 空、`Config.User=10001:10001`、挂载恰为 `/workspace/run`（volume RW）与 `/workspace/wiki/read`（bind RO 到宿主快照）；`HANG`（`wallTimeout=10`、`killGrace=3`）断言 `TIMED_OUT`、`exit!=0`、`elapsedMs` 在 `[9s,23s]`、`stdout` 含 `PROBE_HANG_STARTED`、容器/卷已删；`OOM`（`memoryMb=64`）断言 `status=OOM`、`oomKilled || exitCode==137`、`isCompletedNormally()==false`、容器/卷已删、残留 0

### Implementation for User Story 4

- [X] T026 [US4] Implement `RuntimeSpec.cpus`（`--cpus`，整数省略小数）、`RuntimeSpec.memoryMb`（`--memory` 与 `--memory-swap` 同值）、`--pids-limit 512`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`、`--read-only` 资源/安全参数，以及校验：`RuntimeSpec.cpus ∈ (0,min(maxCpus,4.0)]`、`RuntimeSpec.memoryMb ∈ [16,min(maxMemoryMb,8192)]` 且 `<= floor(MemAvailable_MiB*0.8)`（`RESOURCE_BUDGET_EXCEEDED`）、`RuntimeSpec.wallTimeoutSeconds ∈ [1,86400]`、`RuntimeSpec.toolPolicy=="restricted-tools-v1"`，落实 `data-model.md` 的 `RuntimeSpec.cpus`/`memoryMb`/`wallTimeoutSeconds`/`toolPolicy` 与 `SandboxExecutionResult.exitCode`
- [X] T027 [US4] Implement 墙钟超时与终止升级：轮询循环过 `wallTimeoutSeconds` 截止时间后设置 `timedOut`，调用 `performStopThenKill`（`docker stop -t killGraceSeconds` → `docker inspect` 仍 Running 则 `docker kill`）→ `sandbox.stop` 返回后收集 `stdout`/`stderr` 部分日志与产物 → 归类 `SandboxExecutionResult.status=TIMED_OUT`、`timedOut=true`；落实 `SandboxRunnerConfig.killGraceSeconds` 与 `pollIntervalMillis`
- [X] T028 [US4] Implement OOM 检测与归类：读取 `docker inspect --format '{{json .State}}'` 的 `OOMKilled`/`ExitCode`，`OOMKilled || (exitCode==137 && mode!="probe-crash")` → `SandboxStatus.OOM`；`probeMode=OOM` 入口以 8 MiB 块持续分配触摸内存触发 cgroup OOM；`SandboxExecutionResult.oomKilled` 与 `SandboxExecutionResult.status` 按实测填充

**Checkpoint**: UC-04 在真实 Docker 上通过（`TIMED_OUT exit=137 durationMs=14653 elapsedMs=14798`；`OOM exit=137 oomKilled=true durationMs=1772`）

---

## Phase 7: User Story 5 - 校验拒绝、清理率 100% 与 SIGKILL 孤儿回收（Priority: P5）

**Goal**: FR-007 / FR-008 / UC-05 / SC-003：非法 `corpusRev`/缺失快照/错误镜像摘要/Bundle 摘要在创建任何容器与卷之前拒绝；三种终态清理率 100%；执行器被 `SIGKILL` 后新 Runner 一次巡检清理全部孤儿；按活跃映射 epoch 保留当前代次容器；支持 `cancel`。

**Independent Test**: `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc05_rejectBeforeResourcesAndCleanupEveryTerminalState+uc05_sigkillExecutorLeavesOrphanThenNewRunnerCleansItWithinOneSweep+cancel_marksExecutionCancelledAndStopsContainer`

### Tests for User Story 5

- [X] T029 [P] [US5] Add unit tests in `src/test/java/org/paperagent/sandbox/SandboxRunnerValidationTest.java`（6 个）：非法 `executionId`、非法 `corpusRev`（`""`/`".."`/`"../x"`/`"../../etc"`/`"a/b"`/控制字符/超长/含 `..`）→ `INVALID_CORPUS_REV`、缺失快照 → `CORPUS_SNAPSHOT_MISSING`、版本/CPU/内存/toolPolicy/dshHomeSubdir/digest/token 校验错误码、overlay 含锁定插件与禁用清单且不含 token、`computeBundleDigest` 确定性且等于镜像 label
- [X] T030 [P] [US5] Add integration test `uc05_rejectBeforeResourcesAndCleanupEveryTerminalState` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：非法 `corpusRev`/缺失快照/错误 `evalImageDigest`/错误 `bundleDigest` 被 `SandboxValidationException` 拒绝且 `countSandboxContainers()` 与 `pa-sbx-vol-*` 数量前后不变；正常退出、`CRASH_NONZERO` 非零、`HANG` 超时三种终态后对应 `pa-sbx-pa-r03-uc05-*` 容器与 `pa-sbx-vol-pa-r03-uc05-*` 卷均不存在、按 execution-id 过滤 `docker ps -aq` 为空、`cleanupOrphans(Set.of())==0`、`countResidualSandboxes()==0`、测试卷 0、语料摘要不变
- [X] T031 [P] [US5] Add integration test `uc05_sigkillExecutorLeavesOrphanThenNewRunnerCleansItWithinOneSweep` + helper `src/test/java/org/paperagent/sandbox/OrphanSimulatorMain.java` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：独立 JVM 调 `execute(HANG)` 拉起带 3 个规格标签的沙箱 → `kill -9` 执行器 JVM → 容器仍 `Running=true` → 新 `SandboxRunner.cleanupOrphans(Set.of())` 返回 `1`、`countResidualSandboxes()==0`、容器与卷均不存在；`cleanupOrphans(Map.of(staleId,2L))` 清理 epoch=1 旧容器（返回 1）；`cleanupOrphans(Map.of(liveId,1L))` 保留活跃容器（返回 0）；`grokcli-2api*` 三个容器 `docker ps -a` 状态前后完全一致
- [X] T032 [P] [US5] Add integration test `cancel_marksExecutionCancelledAndStopsContainer` in `src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java`：`HANG` 探针（忽略 SIGTERM）运行中调用 `cancel("pa-r03-cancel-1")` 返回 `true`、重复调用幂等 `true`、未知 id 返回 `false`；`execute` 返回 `CANCELLED`、`cancelled=true`、`containerRemoved/volumeRemoved=true`、耗时 `<15s`（实测 ~5 s 含 3 s 宽限）、残留 0

### Implementation for User Story 5

- [X] T033 [US5] Implement 校验阶段（`validate`）所有拒绝路径在任何 Docker 资源创建之前触发：`SandboxExecutionRequest.executionId`/`epoch`/`dshVersion`/`evalImageDigest`/`corpusRev`/`agentBundle`/`model`/`runtime`/`input` 全部字段校验与 `SandboxErrorCode` 一一对应；镜像摘要匹配规则（归一化 `sha256:` 可选前缀小写 hex，等于本地镜像 `.Id` hex 或在其 `RepoDigests` 中；`IMAGE_NOT_FOUND`/`IMAGE_DIGEST_MISMATCH`/`DOCKER_UNAVAILABLE`）；Docker 可执行文件自动探测（`/snap/bin/docker`、`/usr/bin/docker`、`/usr/local/bin/docker` 或 `PA_DOCKER_BINARY`/`dockerBinary`）
- [X] T034 [US5] Implement 清理：`cleanupContainerAndVolume` 对容器最多 3 次 `docker rm -f` 并 `inspect` 复核、对卷 `docker volume rm` 并复核，失败打印带 `executionId` 的 `System.err` 日志重试不静默吞掉；`execute` 的 `finally` 确保任何终态（含 `START_FAILED`/取消）都清理容器和本次命名卷，返回 `SandboxExecutionResult.containerRemoved`/`volumeRemoved`；落实 `SandboxExecutionResult.errorCode`（`VOLUME_CREATE_FAILED`/`CONTAINER_CREATE_FAILED`/`CONTAINER_START_FAILED`/`RUNNER_INTERNAL_ERROR`）与 `SandboxExecutionResult.errorMessage`
- [X] T035 [US5] Implement `cleanupOrphans(Set<String>)` / `cleanupOrphans(Map<String,Long>)`：仅枚举 `label=paper-agent.sandbox=true` 容器，逐个 inspect 校验 `paper-agent.sandbox=="true"`、`paper-agent.execution-id`、`paper-agent.epoch`；按活跃集合/epoch 匹配判定孤儿；`docker stop -t grace` → 最多 3 次 `docker rm -f` + inspect 复核；仅删除同 execution-id+epoch 标签匹配的孤儿卷 `pa-sbx-vol-<executionId>`；**绝不**调用任何 prune、绝不按镜像名/容器名前缀匹配非标签资源；实现 `countResidualSandboxes()`；落实 `SandboxRunnerConfig.extraSandboxLabels` 标签附加与 `data-model.md` §7 标签约定
- [X] T036 [US5] Implement `cancel(String executionId)`：活跃映射查找、`cancelled` 标志、持锁 `docker stop -t killGraceSeconds` 后仍运行则 `docker kill`、幂等返回、排队中取消不乱建资源；与 `execute` 清理通过 `ReentrantLock` 串行化，落实 `SandboxExecutionResult.cancelled` 与 `SandboxExecutionResult.status=CANCELLED`
- [X] T037 [US5] Implement 进程执行辅助 `docker(List<String>, extraEnv, timeoutSeconds, stdoutArchive, stderrArchive, tailBytes)`：`ProcessBuilder` 逐参数列表（无 shell）、`PATH` 注入 `/snap/bin`、独立线程完整消费 stdout/stderr 防管道阻塞、有界 tail（`maxLogBytes`，UTF-8 边界截断）与完整归档文件、强制超时销毁并 `waitFor`；`run-meta.mjs` 与探针结果对 `docker create` 参数无敏感泄露

**Checkpoint**: UC-05 在真实 Docker 上通过；残留容器/卷 0；`grokcli-2api*` 状态不变

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: 验证收口、规格产物与 008 对接文档

- [X] T038 Run `flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f services/benchmark-platform/sandbox-runner/pom.xml verify`（WSL JDK 21.0.13.1+2 + Maven 3.9.16 + Docker 29.10.0，不构建父反应堆）；结果 `Tests run: 14, Failures: 0, Errors: 0, Skipped: 0`、`BUILD SUCCESS`（6 单元 + 8 真实 Docker 集成，约 100 s）
- [X] T039 Verify clean state after tests in WSL：`docker ps -aq --filter label=paper-agent.sandbox=true` 为空、`label=paper-agent.test=r03` 容器/网络/卷均为 0、无遗留 `OrphanSimulator`/`pa-r03` 进程、`grokcli-2api`/`grokcli-2api-postgres`/`grokcli-2api-redis` 原样运行、宿主语料快照未变（359 文件，递归摘要前后一致）
- [X] T040 Write Spec Kit artifacts for R03 in `specs/006-docker-sandbox-isolation/`：`plan.md`、`research.md`、`data-model.md`、`contracts/sandbox-runner-api.md`（与最终 Java 源码逐项一致）、`quickstart.md`、`verification-report.md`；`.specify/extensions.yml` 不存在，扩展 hooks 按要求跳过；不修改 `openspec/**`、`docs/**`、`breakdown.md`、父 POM、`vendor/dsh/**`
- [X] T041 [P] Review code and docs for scope/standards compliance in `services/benchmark-platform/sandbox-runner/`：`git diff --check`（含未跟踪文件无行尾空白）、无 `prune`/无 `--privileged`/无 host 网络/无 docker.sock 挂载/无端口映射、token 不进归档/argv/overlay、测试与夹具资源仅 `pa-r03-*` + `paper-agent.test=r03`、文件属主 `shenan:shenan`；确认与 007 正式 relay 的联合断言留待 008 Wave 2 并写入 `specs/006-docker-sandbox-isolation/verification-report.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖（T001–T004 可并行写文件）
- **Foundational (Phase 2)**: 依赖 Setup（T007–T009 依赖 T001；T010 依赖 T003；T011 依赖 T001）— 阻塞全部用户故事
- **User Stories (Phase 3–7)**: 均依赖 Foundational 完成；实现集中在 `SandboxRunner.java`（T013/T014/T015/T016 → T018/T019/T020 → T023/T024 → T026/T027/T028 → T033/T034/T035/T036/T037），同一文件任务按 TDD 顺序串行；各故事测试方法相互独立
- **Polish (Phase 8)**: 依赖所有用户故事实现完成

### User Story Dependencies

- **US1 (P1)**: Foundational 后可独立实现与测试；产出 `execute` 正路径、NDJSON 解析、产物归档，是后续故事的运行基础
- **US2 (P2)**: 依赖 US1 的 `execute` 与 `buildCreateArgs` 共用；独立验收探针
- **US3 (P3)**: 依赖 US1/US2 的容器参数与卷隔离；独立验收并发与崩溃隔离
- **US4 (P4)**: 依赖 US1 的 `execute` 轮询；独立验收 inspect/OOM/超时
- **US5 (P5)**: 依赖 US1 的 `execute` 清理路径；独立验收拒绝/清理/孤儿/取消

### Within Each User Story

- 测试先写（T012、T017、T021–T022、T025、T029–T032）→ 对应实现（T013–T016、T018–T020、T023–T024、T026–T028、T033–T037）→ 真实 Docker 验证 → 标记 `[X]`
- 同一文件的实现任务串行（均在 `SandboxRunner.java`），测试文件 `SandboxRunnerDockerIT.java` 的测试方法按 `@Order` 串行执行

### Parallel Opportunities

- Setup：T002、T003、T004 脚本/镜像文件相互独立
- Foundational：T005/T006、T010、T011 可并行
- US1 测试与实现：T012 先写，T013–T016 同文件串行
- US5：T029（ValidationTest）、T030/T031/T032（DockerIT 不同方法）可并行准备；T033–T037 同文件串行
- Polish：T041 可与 T040 文档校对并行

---

## Parallel Example: User Story 5

```bash
# 并行准备 US5 的测试（不同文件/方法）：
Task: "Add SandboxRunnerValidationTest unit tests in src/test/java/org/paperagent/sandbox/SandboxRunnerValidationTest.java"
Task: "Add OrphanSimulatorMain + SIGKILL orphan test in src/test/java/org/paperagent/sandbox/SandboxRunnerDockerIT.java"
# 之后串行实现 SandboxRunner.java 的 validate/cleanupOrphans/cancel/docker 辅助
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. 完成 Phase 1 Setup（T001–T004）→ 构建 `paper-agent-sandbox:0.2.2-rc.5`
2. 完成 Phase 2 Foundational（T005–T011）→ 类型/配置/入口/夹具就绪
3. 完成 Phase 3 US1（T012–T016）→ 在 WSL 真实 Docker 上验证 UC-01（`SUCCEEDED`，真实 `skill`/`read`/`write`）
4. **STOP and VALIDATE**：`mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify -Dtest=SandboxRunnerDockerIT#uc01_realDshSandboxRunWithSkillReadWriteTools`

### Incremental Delivery

1. Setup + Foundational → 类型/配置/入口/夹具可编译
2. US1 → 真实 DSH 问答与产物归档（MVP，UC-01）
3. US2 → 隔离自检（UC-02）
4. US3 → 并行隔离与 SC-002（UC-03）
5. US4 → 限额/OOM/超时（UC-04）
6. US5 → 拒绝/清理/孤儿/取消（UC-05）
7. Polish → 全量 `mvn verify` 14/14 绿、清理核对、文档与验证报告

---

## Notes

- `[P]` 任务 = 不同文件、无未完成依赖；`[Story]` 标签映射到 spec.md 的 UC-01–UC-05
- 所有真实 Docker 验证必须在 WSL `Ubuntu-24.04` 内执行（`source /home/shenan/.local/tools/env.sh`），`mvn` 调用带 `flock -w 1800 /tmp/pa-mvn-global.lock`
- 严禁修改父 `services/benchmark-platform/pom.xml`（lead 统一注册模块）、`openspec/**`、`docs/**`、`breakdown.md`、`vendor/dsh/**`；严禁 git 写操作（暂存/提交/推送/分支）
- 严禁对非自己创建/非 `paper-agent.test=r03` 的资源执行任何停止/删除/prune；`grokcli-2api*` 仅只读观察
- 本次已全部完成并经 `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify` 验证（14 tests，0 failures，0 errors）；详见 [verification-report.md](verification-report.md)
