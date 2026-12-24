# Implementation Plan: Docker 沙箱隔离与受控执行底座（R03）

**Branch**: `feature/shenan` | **Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/006-docker-sandbox-isolation/spec.md`

## Summary

在 `services/benchmark-platform/sandbox-runner` 新增一个普通 Java 21 库模块（非 Spring Boot fat jar），通过 `ProcessBuilder` 逐 token 调用 WSL 原生 `docker` CLI 管理「每次执行独立命名卷 + 只读根文件系统 + 只接 internal 沙箱网 + 只读语料 bind mount」的单容器 DSH `0.2.2-rc.5` 会话；同时交付由 `scripts/prepare-bundle.py` 与 `docker/Dockerfile` 构建的固定沙箱镜像 `paper-agent-sandbox:0.2.2-rc.5`（内嵌论文 Agent Bundle 与确定性 `bundleDigest`）。Runner 负责参数/镜像摘要/Bundle 摘要/语料快照校验（创建任何容器与卷之前）、墙钟超时与取消、资源限额、OOM/超时/非零终态归类、产物归档、容器与卷清理及基于标签的孤儿回收。008 Worker 在 Wave 2 直接以 `new SandboxRunner(config)` 实例化并调用 `execute/cancel/cleanupOrphans/countResidualSandboxes`。

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | Java 21（Temurin `21.0.13.1+2`，启用 records / switch 表达式） |
| Module | Maven `org.paperagent:sandbox-runner:0.1.0-SNAPSHOT`，`packaging=jar`，parent `org.paperagent:benchmark-platform:0.1.0-SNAPSHOT`（`../pom.xml`，不修改父 POM 的 `<modules>`） |
| Dependencies | `tools.jackson.core:jackson-databind`（Jackson 3，版本由 Spring Boot 4.0.0 parent 管理）；test：`org.junit.jupiter:junit-jupiter`、`org.assertj:assertj-core`。无 Spring 依赖 |
| Docker 接入 | `ProcessBuilder` 直接调用 Docker CLI（自动探测 `/snap/bin/docker`、`/usr/bin/docker`、`/usr/local/bin/docker`，或配置 `dockerBinary` / 环境变量 `PA_DOCKER_BINARY`），兼容 Docker Engine `29.10.0`；每条外部命令有超时并完整消费 stdout/stderr（有界 tail + 完整归档文件） |
| Sandbox image | `paper-agent-sandbox:0.2.2-rc.5`，基于 `node:24-bookworm-slim`（实际 Node `v24.24.0`），内嵌 `/opt/dsh`（DSH `0.2.2-rc.5`）与 `/opt/paper-agent-bundle`（组装后的论文 Bundle + 82 个 Skill 目录 / 201 个文件），非 root `10001:10001`，无 `VOLUME` 指令 |
| DSH execution | 镜像内 `node /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile headless --patch /workspace/run/sandbox.patch.yml --approval-policy never --json -`，stdin 为 `/workspace/run/prompt.txt`；overlay 由 Runner 按 lead 已验证配方生成并通过环境变量传入容器（token 只经独立 env `PAPER_AGENT_CHANNEL_TOKEN`，不进 overlay/argv/归档） |
| Storage | 每次执行一个 Docker 命名卷 `pa-sbx-vol-<executionId>`（挂 `/workspace/run`）；语料只读 bind `<corpusStoreHostDir>/<corpusRev>/wiki` → `/workspace/wiki/read`；宿主归档目录 `artifactCollectDir/<executionId>/`（生产默认 `/home/shenan/.local/share/pa-sandbox-artifacts`，测试用 `~/.local/share/pa-r03-test-artifacts/run-<pid>`；**不得位于 `/tmp`**，snap dockerd 私有 `/tmp` 导致 `docker cp` 目标不可见） |
| Testing | JUnit 5 + AssertJ；`flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify` 在 WSL 原生 Docker 上执行 6 个纯单元契约测试 + 8 个真实 Docker 集成测试（surefire 显式 include `*Test.java` 与 `*IT.java`） |
| Target Platform | WSL `Ubuntu-24.04` 原生 Docker Engine 29.10.0（snap，cgroup v2，amd64）；Runner 自身可运行于 Worker 容器（经挂载的 docker.sock）或宿主机 JVM |
| Performance Goals | 空载单次 DSH `QA` 会话约 3.2–4.3 s；并发 2 个沙箱 10 次执行总耗时约 40 s（完整 `mvn verify` 约 100 s）；超时任务在 `wallTimeout + grace + ~2 s` 内回收 |
| Constraints | `executionId`/`corpusRev` 正则 `[A-Za-z0-9._-]{1,128}` 且拒绝 `..`；`cpus ∈ (0,4.0]`、`memoryMb ∈ [16, min(配置上限,8192)]` 并受 `/proc/meminfo` `MemAvailable*0.8` 保护；`wallTimeoutSeconds ∈ [1,86400]`（Runner 层，平台 30–1800 准入由 008 做）；`toolPolicy` 固定 `restricted-tools-v1`；`dshVersion` 固定 `0.2.2-rc.5`；无端口映射、无 `--privileged`、无 host 网络、无 docker.sock 挂载 |
| Scale/Scope | 并发上限默认 2（`Semaphore` + 活跃映射），孤儿清理单次 `docker ps -aq --filter label=paper-agent.sandbox=true` 全量扫描；不触碰 `grokcli-2api*` 等非标签容器 |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | spec 的 FR-001–FR-008、UC-01–UC-05、SC-001–SC-004 全部映射到 `SandboxRunnerDockerIT`（真实 Docker）和 `SandboxRunnerValidationTest`（纯校验）的断言；`verification-report.md` 记录真实数值。 |
| II. 改动围绕需求 | 仅新增 `services/benchmark-platform/sandbox-runner/**` 与 `specs/006-docker-sandbox-isolation/**`；不改父 POM、不改 007/008/005 代码、不改 `vendor/dsh/`；Bundle 组装复用 `workers/rsi/validate.mjs` 已验证的 cp 逻辑并在脚本中注释；overlay 复用 lead 实测配方。 |
| III. 验证覆盖受影响的行为 | `mvn -f services/benchmark-platform/sandbox-runner/pom.xml verify` 全绿（14 测试，真实 Docker）；覆盖非法输入不建资源、三种终态清理、SIGKILL 孤儿回收、只读语料、网络隔离、token/模型防篡改、超时/取消/OOM；真实 relay 联合断言留待 008 复测并记录。 |

**Post-design re-check**：设计无新增违反项；未修改任何现有模块或共享配置，无复杂度例外需要豁免。

## Project Structure

### Documentation (this feature)

```text
specs/006-docker-sandbox-isolation/
├── spec.md                      # 已就绪（只读，不修改）
├── plan.md                      # 本文件
├── research.md                  # Phase 0 决策与替代方案
├── data-model.md                # Phase 1 实体、字段约束与状态机
├── contracts/
│   └── sandbox-runner-api.md    # 008 Worker 对接的精确 Java 契约
├── quickstart.md                # 构建镜像 + 运行验证指南
├── tasks.md                     # Spec Kit 任务清单
└── verification-report.md       # 真实验收证据与数值
```

### Source Code (module `services/benchmark-platform/sandbox-runner`)

```text
services/benchmark-platform/sandbox-runner/
├── pom.xml
├── docker/
│   ├── Dockerfile               # node:24-bookworm-slim + /opt/dsh + /opt/paper-agent-bundle，USER 10001:10001
│   ├── entrypoint.sh            # dsh / probe-selfcheck / probe-oom / probe-hang / probe-crash 模式；TMPDIR 指向卷
│   ├── run-meta.mjs             # 写 /workspace/run/run-meta.json（DSH 包版本、uid、挂载、bundleDigest 复算）
│   └── probe-selfcheck.mjs      # UC-02 受控隔离自检探针
├── scripts/
│   ├── prepare-bundle.py        # Bundle 组装 + 确定性 bundleDigest
│   └── build-image.sh           # 准备 build context（bundle + dsh-install）并 docker build
├── src/main/java/org/paperagent/sandbox/
│   ├── SandboxRunnerConfig.java
│   ├── SandboxExecutionRequest.java
│   ├── SandboxExecutionResult.java
│   ├── SandboxStatus.java
│   ├── SandboxErrorCode.java
│   ├── SandboxValidationException.java
│   └── SandboxRunner.java
└── src/test/
    ├── java/org/paperagent/sandbox/
    │   ├── R03TestSupport.java
    │   ├── SandboxRunnerValidationTest.java
    │   ├── SandboxRunnerDockerIT.java
    │   └── OrphanSimulatorMain.java
    └── resources/helper/
        ├── model-stub.mjs       # 确定性两/三轮 tool-calling 上游桩（skill → read → write → final）
        ├── model-relay.mjs      # 测试用受控中继（token 401 / 模型篡改 422 / 强制冻结 model+temperature / SSE 合成 / 归因头）
        └── platform-listener.mjs # 仅挂平台测试网的伪 mysql/redis/s3/platform-app 监听器
```

**Structure Decision**: 独立 Maven 子模块 `sandbox-runner`（jar 库），不注册进父 POM（由 lead 统一注册）；镜像与 Bundle 构建脚本、受控入口脚本全部收拢在该模块内，使 006 新增内容自包含且不越界。

## Phase 0 / Phase 1 decisions (summary)

见 [research.md](research.md) 的 9 条决策：Docker CLI 而非 SDK、命名卷而非 `/tmp` bind、`TMPDIR` 指向卷（`/tmp` `noexec` 会导致 DSH 原生 addon dlopen 失败）、独立 `docker create/start/inspect/logs/cp/rm` 而非 `--rm`、`--json` NDJSON 解析、镜像内烘焙 Bundle 且摘要强校验、探针模式受控复用同一 `docker create` 参数、测试受控中继双网拓扑 + 确定性 tool-calling 桩、孤儿清理严格按标签。精确 Java 签名与错误码见 [contracts/sandbox-runner-api.md](contracts/sandbox-runner-api.md)；字段约束见 [data-model.md](data-model.md)；运行验证步骤见 [quickstart.md](quickstart.md)。

## Complexity Tracking

无章程违规项，无需豁免。
