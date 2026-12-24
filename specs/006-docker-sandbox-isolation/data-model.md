# Data Model · R03 Docker 沙箱隔离

**Feature** `specs/006-docker-sandbox-isolation` · 精确 Java 签名见 [contracts/sandbox-runner-api.md](contracts/sandbox-runner-api.md)

本需求不新增数据库表或迁移；数据结构全部是 `org.paperagent.sandbox` 包内的不可变 Java record/枚举，作为 008 Worker 调用 `SandboxRunner` 的内存契约。字段约束以下文的 `Entity.field` 为权威来源，`tasks.md` 的实现任务按 `data-model.md` 的 `Entity.field` 约束引用。

## 1. 实体总览

```mermaid
classDiagram
    class SandboxRunnerConfig {
      +String sandboxImageRef
      +String sandboxNetwork
      +String corpusStoreDir
      +String corpusStoreHostDir
      +int maxConcurrentSandboxes
      +double maxCpus
      +long maxMemoryMb
      +int killGraceSeconds
      +int tmpfsSizeMb
      +String artifactCollectDir
      +String bundleStoreDir
      +Map extraSandboxLabels
    }
    class SandboxExecutionRequest {
      +String executionId
      +long epoch
      +AgentBundle agentBundle
      +String evalImageDigest
      +String corpusRev
      +String dshVersion
      +ModelSpec model
      +RuntimeSpec runtime
      +InputSpec input
    }
    class SandboxExecutionResult {
      +String executionId
      +long epoch
      +SandboxStatus status
      +Integer exitCode
      +long durationMs
      +String answerText
      +String stdout
      +String stderr
      +List~SandboxArtifact~ artifacts
      +String dshVersion
      +String imageDigest
      +String bundleDigest
      +String corpusRev
      +String modelDeploymentId
      +String sessionId
      +boolean skillToolCalled
      +List~String~ skillsLoaded
      +List~SandboxToolCall~ toolCalls
      +boolean oomKilled
      +boolean timedOut
      +boolean cancelled
      +boolean containerRemoved
      +boolean volumeRemoved
      +String archiveDir
      +String errorCode
      +String errorMessage
    }
    class SandboxStatus { <<enumeration>> SUCCEEDED NON_ZERO_EXIT TIMED_OUT OOM START_FAILED CANCELLED }
    class SandboxErrorCode { <<enumeration>> INVALID_REQUEST ... DOCKER_UNAVAILABLE }
    SandboxExecutionRequest --> SandboxExecutionResult : produces
    SandboxRunnerConfig --> SandboxRunner
    SandboxExecutionRequest --> SandboxRunner : execute
```

## 2. SandboxRunnerConfig（构造：`SandboxRunnerConfig.builder()...build()`）

| 字段 | 类型 | 默认 | 约束 / 语义 |
| --- | --- | --- | --- |
| `SandboxRunnerConfig.sandboxImageRef` | String | `paper-agent-sandbox:0.2.2-rc.5` | 非空；本地 `docker image inspect` 解析出的实际镜像 ID 用于摘要比对与 `result.imageDigest` |
| `SandboxRunnerConfig.sandboxNetwork` | String | `paper-agent-sandbox-net` | 非空；生产为 Compose 创建的 `internal:true` 网络，006 测试指向 `pa-r03-test-sandbox-net`；不得为 `host`/`bridge`（由调用方按环境配置） |
| `SandboxRunnerConfig.corpusStoreDir` | String | `/home/shenan/paper-agent-corpora` | 非空；Runner 本机校验快照的根路径（Worker 容器内为 `/corpora`） |
| `SandboxRunnerConfig.corpusStoreHostDir` | String | 同 `corpusStoreDir` | 传给 dockerd 的 bind 源路径前缀（Worker 容器内为 `/home/shenan/paper-agent-corpora`）；实际 bind 源 `<hostDir>/<corpusRev>/wiki` |
| `SandboxRunnerConfig.maxConcurrentSandboxes` | int | `2` | `>=1`；`Semaphore` 公平限流，超出的 `execute` 排队等待 |
| `SandboxRunnerConfig.maxCpus` | double | `4.0` | `(0, 4.0]`；与硬上限 4.0 取小 |
| `SandboxRunnerConfig.maxMemoryMb` | long | `8192` | `[1, 8192]`；与硬上限 8192 取小 |
| `SandboxRunnerConfig.killGraceSeconds` | int | `10` | `[0, 300]`；`docker stop -t <grace>` 的宽限，超时后 `docker kill` |
| `SandboxRunnerConfig.tmpfsSizeMb` | int | `128` | `[1, 4096]`；`/tmp` tmpfs 大小（`rw,noexec,nosuid`） |
| `SandboxRunnerConfig.artifactCollectDir` | String | `/home/shenan/.local/share/pa-sandbox-artifacts` | 非空；宿主归档根，每次执行写 `<dir>/<executionId>/`；**不得在 `/tmp` 下** |
| `SandboxRunnerConfig.bundleStoreDir` | String | `/opt/paper-agent-bundle` | 安全绝对容器路径（不以 `/` 结尾、无空白）；仅作镜像内 Bundle 位置元信息，overlay 固定引用 `/opt/paper-agent-bundle` |
| `SandboxRunnerConfig.dockerBinary` | String | null（自动探测） | 非空时直接使用；否则 `PA_DOCKER_BINARY` env 或依次探测 `/snap/bin/docker`、`/usr/bin/docker`、`/usr/local/bin/docker` |
| `SandboxRunnerConfig.extraSandboxLabels` | Map<String,String> | 空 | 键值非空；**禁止**覆盖保留标签 `paper-agent.sandbox`、`paper-agent.execution-id`、`paper-agent.epoch`（构造时抛 `IllegalArgumentException`）；测试加 `paper-agent.test=r03`，008 可加 `paper-agent.run-id=<runId>` |
| `SandboxRunnerConfig.containerNamePrefix` | String | `pa-sbx-` | 匹配 `[a-z0-9][a-z0-9-]{0,40}` |
| `SandboxRunnerConfig.volumeNamePrefix` | String | `pa-sbx-vol-` | 匹配 `[a-z0-9][a-z0-9-]{0,40}` |
| `SandboxRunnerConfig.maxLogBytes` | int | `262144`（256 KiB） | `>=1024`；`result.stdout`/`stderr` 的有界 tail 字节上限（完整日志始终落 `archiveDir/stdout.log`、`stderr.log`，上限约 4 MiB） |
| `SandboxRunnerConfig.pollIntervalMillis` | int | `150` | `[20, 5000]`；退出/挂起轮询间隔 |
| `SandboxRunnerConfig.selfCheckPlatformHost` | String | null | 可选保留字段（当前未使用） |

派生容器/卷命名：容器 `containerNamePrefix + executionId`（默认 `pa-sbx-<executionId>`）；卷 `volumeNamePrefix + executionId`（默认 `pa-sbx-vol-<executionId>`）。

## 3. SandboxExecutionRequest（不可变 record）

```
SandboxExecutionRequest(String executionId, long epoch, AgentBundle agentBundle, String evalImageDigest,
                        String corpusRev, String dshVersion, ModelSpec model, RuntimeSpec runtime, InputSpec input)
```

| 字段 | 约束（校验失败在创建任何容器/卷之前抛 `SandboxValidationException`） |
| --- | --- |
| `SandboxExecutionRequest.executionId` | 非空，匹配 `[A-Za-z0-9._-]{1,128}`，不得为 `.`/`..`，不得含 `/`、`\`、空白、控制字符 → `INVALID_EXECUTION_ID`；同一 Runner 内并发重复 active 时 `DUPLICATE_ACTIVE_EXECUTION` |
| `SandboxExecutionRequest.epoch` | `>=1` → `INVALID_EPOCH`；写入容器/卷标签 `paper-agent.epoch` |
| `SandboxExecutionRequest.dshVersion` | 必须等于 `"0.2.2-rc.5"` → `UNSUPPORTED_DSH_VERSION` |
| `SandboxExecutionRequest.evalImageDigest` | 非空，`sha256:<64 hex>` 或 `<64 hex>`（大小写不敏感、归一化小写）→ 否则 `INVALID_IMAGE_DIGEST`；与本地镜像 `.Id` 的 hex 部分严格相等（或命中 `RepoDigests` 的 digest hex），不一致 → `IMAGE_DIGEST_MISMATCH`；镜像不存在 → `IMAGE_NOT_FOUND`；Docker 不可用 → `DOCKER_UNAVAILABLE` |
| `SandboxExecutionRequest.corpusRev` | 非空，匹配 `[A-Za-z0-9._-]{1,128}`，拒绝 `.`、`..`、含 `..` 子串、`/`、控制字符 → `INVALID_CORPUS_REV`；在 `<corpusStoreDir>` 下解析 `<rev>/wiki`：必须存在、目录非 symlink、`toRealPath()` 仍位于 `corpusStoreDir.toRealPath()` 下、含非空 `index.md` → 否则 `CORPUS_SNAPSHOT_MISSING`。非法与缺失均不启动容器、不建卷，绝不回退仓库 `wiki/` |
| `SandboxExecutionRequest.agentBundle` | 非 null → 否则 `INVALID_BUNDLE`；`AgentBundle.sourceRef` 备注字段（可空）；`AgentBundle.bundleDir` 可选本地冻结目录（存在、非 null；会按同一算法复算摘要）；`AgentBundle.bundleDigest` 非空时须等于镜像 label `paper-agent.bundle-digest`（以及 `bundleDir` 复算值），不一致 → `BUNDLE_DIGEST_MISMATCH`。批内只支持镜像内烘焙 Bundle；`bundleDir` 不会被挂载进沙箱 |
| `SandboxExecutionRequest.model` | 非 null → `INVALID_MODEL_SPEC`；`ModelSpec.modelDeploymentId` 非空 ≤128 无控制字符；`ModelSpec.modelProvider` 非空 ≤128 无控制字符；`ModelSpec.modelId` 匹配 `[A-Za-z0-9._:-]{1,128}`；`ModelSpec.channelToken` 非空 ≤4096 无控制字符（`<0x20`/`0x7f`）；`ModelSpec.channelEndpoint` 为 `http`/`https` URI，含 host、无 userinfo、无空白/引号/反斜杠/控制字符 |
| `SandboxExecutionRequest.runtime` | 非 null → `INVALID_RUNTIME`；见下表 |
| `SandboxExecutionRequest.input` | 非 null → `INVALID_INPUT`；`InputSpec.caseId` 同 executionId 规则（无 `..`）；`InputSpec.caseType` ∈ `QA`/`CITATION_CHECK`/`TASK`；`InputSpec.prompt` 非空白；`InputSpec.expectation`、`InputSpec.sourceRefs` 为任意 `tools.jackson.databind.JsonNode`（可为 null，原样保存于请求，不参与判分）；`InputSpec.rubric` 任意文本（可空） |

### 3.1 RuntimeSpec（`SandboxExecutionRequest.RuntimeSpec`）

| 字段 | 约束 |
| --- | --- |
| `RuntimeSpec.cpus` | `>0`、有限、`<= min(config.maxCpus, 4.0)` → `INVALID_RUNTIME`；传入 `docker create --cpus <cpus>`（整数省略小数） |
| `RuntimeSpec.memoryMb` | `[16, min(config.maxMemoryMb, 8192)]` → `INVALID_RUNTIME`；且 `<= floor(MemAvailable_MiB * 0.8)`（`/proc/meminfo`）→ 否则 `RESOURCE_BUDGET_EXCEEDED`；`docker create --memory <n>m --memory-swap <n>m`（相等禁止 swap） |
| `RuntimeSpec.wallTimeoutSeconds` | `[1, 86400]` → `INVALID_RUNTIME`（平台 30–1800 准入由 008 执行；006 测试使用 2/10 秒） |
| `RuntimeSpec.dshHomeSubdir` | 匹配 `[A-Za-z0-9._-]{1,128}`，非 `.`/`..`、不含 `..` → `INVALID_DSH_HOME_SUBDIR`；容器内 `DSH_HOME=/workspace/run/<subdir>` |
| `RuntimeSpec.toolPolicy` | 固定 `"restricted-tools-v1"` → `INVALID_TOOL_POLICY`；对应 overlay 内置 `DISABLED_PLUGINS` 19 项 |
| `RuntimeSpec.probeMode` | null/空或 `"NONE"` 视为正式 DSH；允许 `NONE`/`SELF_CHECK`/`OOM`/`HANG`/`CRASH_NONZERO` → 否则 `INVALID_RUNTIME` |

### 3.2 ModelSpec（`SandboxExecutionRequest.ModelSpec`）

| 字段 | 约束 |
| --- | --- |
| `ModelSpec.modelDeploymentId` | 非空 ≤128；仅回传在结果，不发送给模型 |
| `ModelSpec.channelEndpoint` | 如 `http://model-relay:8317/v1`；写入 overlay `baseURL`（双引号包裹）并作为容器 env `PAPER_AGENT_CHANNEL_ENDPOINT`（探针用） |
| `ModelSpec.channelToken` | 仅经 `docker create --env PAPER_AGENT_CHANNEL_TOKEN`（由 docker CLI 进程 env 继承）传入容器；不进 argv、不进 overlay、不进归档/结果（脱敏为 `***REDACTED***`） |
| `ModelSpec.modelProvider` | 元数据（overlay 内 provider 固定别名 `paper-agent-relay`） |
| `ModelSpec.modelId` | 写入 overlay 的 `models[0].id`/`name` 与 `agent-default-model.model` |

### 3.3 InputSpec（`SandboxExecutionRequest.InputSpec`）

| 字段 | 约束 |
| --- | --- |
| `InputSpec.caseId` | 同 executionId 规则；构建容器内产物目录 `/workspace/run/artifacts/<caseId>`（入口脚本 `mkdir -p`）并写入提示上下文「用例编号」 |
| `InputSpec.caseType` | `QA`/`CITATION_CHECK`/`TASK`；写入提示上下文「题型」 |
| `InputSpec.prompt` | 非空白，原文附在 Runner 生成的评测任务上下文之后写入 `/workspace/run/prompt.txt` 并通过 stdin 交给 DSH |
| `InputSpec.expectation` | `JsonNode`，可为 null；原样保存在请求里（不注入 prompt、不参与判分） |
| `InputSpec.rubric` | 可空文本；原样保存在请求里 |
| `InputSpec.sourceRefs` | `JsonNode`（如字符串数组），可为 null；原样保存在请求里 |

## 4. SandboxExecutionResult（不可变 record）

| 字段 | 类型 | 语义 | 取值限制 / 计算规则 |
| --- | --- | --- | --- |
| `SandboxExecutionResult.executionId` | String | 请求 executionId | 非空 |
| `SandboxExecutionResult.epoch` | long | 请求 epoch | `>=1` |
| `SandboxExecutionResult.status` | `SandboxStatus` | 终态 | 见 §5 状态机；`START_FAILED` 伴随 `errorCode` |
| `SandboxExecutionResult.exitCode` | Integer | 容器退出码或终止原因码 | 正常退出 0；超时/强杀后实际 `ExitCode`（实测 137）；从未创建成功时可能为 null |
| `SandboxExecutionResult.durationMs` | long | Runner 开始调度（含排队）到结果归档的毫秒 | `>=0` |
| `SandboxExecutionResult.answerText` | String | 最终回答纯文本 | 取 NDJSON 最后一条 `type=="final"` 的 `text`；无 `final` 时回退最后一条 `type=="text"`；否则空串（`NON_ZERO_EXIT`/`TIMED_OUT` 时可能为空但 `stdout`/归档保留部分日志） |
| `SandboxExecutionResult.stdout` | String | 容器 stdout 的有界 tail | 最多 `maxLogBytes` 字节（按 UTF-8 边界截断）；已 token 脱敏 |
| `SandboxExecutionResult.stderr` | String | 容器 stderr 的有界 tail | 同上；DSH 崩溃时的诊断如 `dsh: fatal uncaught exception: ...` |
| `SandboxExecutionResult.artifacts` | `List<SandboxArtifact>` | 从 `/workspace/run` 收集的产物 | 见 §4.1；按 `relativePath` 字典序，不可变 |
| `SandboxExecutionResult.dshVersion` | String | 沙箱内实际版本 | 读归档的 `run-meta.json.dshPackageVersion`（`/opt/dsh/node_modules/@deepseek-ai/dsh/package.json`），实测 `"0.2.2-rc.5"`；读取失败为 null |
| `SandboxExecutionResult.imageDigest` | String | 实际运行的镜像 ID | `docker image inspect` 的 `.Id`，形如 `sha256:<64hex>` |
| `SandboxExecutionResult.bundleDigest` | String | 校验通过的 Bundle 摘要 | 64 hex，等于镜像 label `paper-agent.bundle-digest`（本次 `1def47de...9642b`） |
| `SandboxExecutionResult.corpusRev` | String | 本次挂载语料修订 | 回显请求值 |
| `SandboxExecutionResult.modelDeploymentId` | String | 回显请求 `model.modelDeploymentId` | 非空 |
| `SandboxExecutionResult.sessionId` | String | DSH 会话 ID | 取 NDJSON `session`/`final` 的 `sessionId`（形如 `session-<uuid>`），未启动 DSH 时为 null |
| `SandboxExecutionResult.skillToolCalled` | boolean | 观察到 `tool_call` 且 `tool=="skill"` | 由归档 stdout 的 NDJSON 事件解析 |
| `SandboxExecutionResult.skillsLoaded` | `List<String>` | `skill` 工具入参 `input.name` 列表（去重） | 实测 `["citation-check"]` |
| `SandboxExecutionResult.toolCalls` | `List<SandboxToolCall>` | 全部 `tool_call` 事件 | `SandboxToolCall(tool, inputJson)`，inputJson 是 `input` JsonNode 的紧凑 JSON |
| `SandboxExecutionResult.oomKilled` | boolean | `docker inspect` 的 `State.OOMKilled` | 实测 OOM 探针为 true |
| `SandboxExecutionResult.timedOut` | boolean | 墙钟超时触发 | 超时终态为 true |
| `SandboxExecutionResult.cancelled` | boolean | 被 `cancel` 标记 | 取消终态为 true |
| `SandboxExecutionResult.containerRemoved` | boolean | Runner 已确认容器不存在 | 清理成功后 true（含从未创建成功的 no-op 情况） |
| `SandboxExecutionResult.volumeRemoved` | boolean | Runner 已确认命名卷不存在 | 清理成功后 true |
| `SandboxExecutionResult.archiveDir` | String | 宿主归档目录绝对路径 | `<artifactCollectDir>/<executionId>`；包含 `stdout.log`、`stderr.log`、`container-inspect.json`、`docker-create.stdout.log`、`docker-create.stderr.log`、`docker-start.*.log`、`workspace-run/`（`cp` 出的完整卷内容）、`result.json` |
| `SandboxExecutionResult.errorCode` | String | 启动失败码 | `VOLUME_CREATE_FAILED`/`CONTAINER_CREATE_FAILED`/`CONTAINER_START_FAILED`/`RUNNER_INTERNAL_ERROR`；成功或其他终态为 null |
| `SandboxExecutionResult.errorMessage` | String | 启动失败诊断 | 已脱敏；其他情况 null |

便利方法：`boolean isCompletedNormally()` ≡ `status == SUCCEEDED`。

### 4.1 SandboxArtifact（`SandboxExecutionResult.SandboxArtifact`）

| 字段 | 类型 | 规则 |
| --- | --- | --- |
| `SandboxArtifact.relativePath` | String | 相对容器 `/workspace/run` 的 POSIX 相对路径（如 `artifacts/transferattack-qa-1/answer.md`、`probe-result.json`） |
| `SandboxArtifact.sizeBytes` | long | 归档在宿主 `workspace-run/` 下文件的字节数 |
| `SandboxArtifact.sha256` | String | 64 hex，对归档文件字节计算的 SHA-256 |
| `SandboxArtifact.stagedPath` | String | 宿主 `archiveDir/workspace-run/<relativePath>` 的绝对路径（位于 `artifactCollectDir`，不随容器/卷删除消失）；调用方负责上传/判分后自行清理 |

**收集规则**（在 `docker rm -f` 与 `docker volume rm` 之前执行）：在容器停止后 `docker cp <cid>:/workspace/run/. <archiveDir>/workspace-run/`；递归枚举普通文件（跳过 symlink），**排除**：顶层目录名等于 `dshHomeSubdir`（默认 `dsh-home`）的全部内容、顶层 `.tmp` 目录（DSH native addon 缓存）、顶层系统文件 `prompt.txt`、`sandbox.patch.yml`、`run-meta.json`。其余文件全部收集（含 `artifacts/<caseId>/*` 与 `/workspace/run` 下任意非系统文件，例如 `probe-result.json`、`probe-ok.txt`）。归档卷内容保留在 `archiveDir/workspace-run/` 直到调用方清理。

## 5. 状态机与终态归类

```mermaid
stateDiagram-v2
    [*] --> Validating: execute(request)
    Validating --> [*]: SandboxValidationException (no Docker resources)
    Validating --> Queued: 校验通过 (等待 Semaphore 槽位)
    Queued --> Cancelled: cancel() 在创建前发生
    Queued --> Creating: 获得槽位
    Creating --> StartFailed: 卷/容器创建或启动失败 (errorCode)
    Creating --> Running: docker start 成功
    Running --> Succeeded: 退出码 0 且未 OOM/超时/取消
    Running --> NonZeroExit: 退出码 != 0 且非 OOM/137/超时/取消
    Running --> Oom: OOMKilled=true 或 退出码 137 (非 CRASH_NONZERO 探针)
    Running --> TimedOut: 墙钟超时 -> stop -t grace -> kill
    Running --> Cancelled: cancel() -> stop -t grace -> kill
    Succeeded --> [*]: 归档日志/产物 -> rm -f 容器 -> 卷 rm
    NonZeroExit --> [*]: 同上
    Oom --> [*]: 同上
    TimedOut --> [*]: 同上
    Cancelled --> [*]: 同上
    StartFailed --> [*]: 清理已创建的部分资源
```

归类优先级（`runWithSlot` 第 8 步）：`cancelled` → `CANCELLED`；`timedOut` → `TIMED_OUT`；`oomKilled || (exitCode==137 && mode!="probe-crash")` → `OOM`；`exitCode==0` → `SUCCEEDED`；其余 `NON_ZERO_EXIT`。`CRASH_NONZERO` 探针故意 `exit 137`，按注入的非零崩溃归类为 `NON_ZERO_EXIT`（UC-03 断言允许 `NON_ZERO_EXIT` 或 `OOM`）。`OOM` 探针在 64 MiB 限额下实测 `status=OOM, exit=137, oomKilled=true`。`HANG` 探针忽略 SIGTERM，`wallTimeout=10`、`killGrace=3` 实测 `status=TIMED_OUT, exit=137, durationMs≈14653, elapsedMs≈14798`，`containerRemoved=true, volumeRemoved=true`。`cancel()` 在 `HANG` 上实测 5019 ms 返回 `CANCELLED`（含 3 秒宽限）。

## 6. SandboxErrorCode（枚举，全部通过 `SandboxValidationException.code()` 暴露）

`INVALID_REQUEST`、`INVALID_EXECUTION_ID`、`INVALID_EPOCH`、`DUPLICATE_ACTIVE_EXECUTION`、`INVALID_CORPUS_REV`、`CORPUS_SNAPSHOT_MISSING`、`INVALID_IMAGE_DIGEST`、`IMAGE_NOT_FOUND`、`IMAGE_DIGEST_MISMATCH`、`UNSUPPORTED_DSH_VERSION`、`INVALID_BUNDLE`、`BUNDLE_DIGEST_MISMATCH`、`INVALID_MODEL_SPEC`、`INVALID_RUNTIME`、`INVALID_TOOL_POLICY`、`INVALID_DSH_HOME_SUBDIR`、`INVALID_INPUT`、`RESOURCE_BUDGET_EXCEEDED`、`DOCKER_UNAVAILABLE`。

`SandboxValidationException extends IllegalArgumentException`：`getMessage()` 为 `<CODE>: <detail>`；`code()` 返回枚举。`execute` 只对校验阶段异常抛出；容器/卷创建之后的所有失败都折叠为 `SandboxExecutionResult`（`START_FAILED` 或相应终态），不向调用方抛运行时异常。

## 7. 标签与资源命名

| 资源 | 名称 | 标签 |
| --- | --- | --- |
| 沙箱容器 | `<containerNamePrefix><executionId>` = `pa-sbx-<executionId>` | `paper-agent.sandbox=true`、`paper-agent.execution-id=<executionId>`、`paper-agent.epoch=<epoch>`，以及 `extraSandboxLabels`（测试 `paper-agent.test=r03`；008 可加 `paper-agent.run-id=<runId>`） |
| 执行命名卷 | `<volumeNamePrefix><executionId>` = `pa-sbx-vol-<executionId>` | 同容器：`paper-agent.sandbox=true`、`paper-agent.execution-id`、`paper-agent.epoch` + extra（供孤儿卷清理精确匹配） |
| 沙箱镜像 | `paper-agent-sandbox:0.2.2-rc.5` | `paper-agent.sandbox-image=true`、`paper-agent.dsh-version=0.2.2-rc.5`、`paper-agent.bundle-digest=1def47de...9642b` |
| 测试夹具容器/网络 | `pa-r03-model-stub-test`、`pa-r03-model-gateway-test`、`pa-r03-platform-listener-test`、`pa-r03-test-sandbox-net`（internal）、`pa-r03-test-platform-net` | `paper-agent.test=r03` |
