# Contract · `org.paperagent.sandbox.SandboxRunner` Java API (R03)

**Module**: `services/benchmark-platform/sandbox-runner`（Maven `org.paperagent:sandbox-runner:0.1.0-SNAPSHOT`，`packaging=jar`，普通库，无 Spring 依赖）
**Consumer**: 008 `benchmark-worker`（及任何 R03 验收程序）直接 `new SandboxRunner(config)` 并调用下列方法；源码位于 `src/main/java/org/paperagent/sandbox/`，本文件与源码逐项一致。
**Dependencies needed by consumer**: `tools.jackson.core:jackson-databind`（Jackson 3 包名 `tools.jackson.databind.*`）会作为传递依赖带入（compile scope）；`SandboxRunner` 运行时需要 WSL 原生 `docker` CLI 可执行文件（`/snap/bin/docker` 或 `/usr/bin/docker`）与可达的 dockerd。

## 1. 构造与配置：`SandboxRunnerConfig`

`final class SandboxRunnerConfig`，不可变，只能通过 builder 构造：

```java
SandboxRunnerConfig cfg = SandboxRunnerConfig.builder()
        .sandboxImageRef("paper-agent-sandbox:0.2.2-rc.5")      // 默认
        .sandboxNetwork("paper-agent-sandbox-net")               // 默认；006 测试用 "pa-r03-test-sandbox-net"
        .corpusStoreDir("/home/shenan/paper-agent-corpora")      // 默认
        .corpusStoreHostDir("/home/shenan/paper-agent-corpora")  // 默认同 corpusStoreDir；Worker 容器内传宿主路径
        .maxConcurrentSandboxes(2)                               // 默认 2
        .maxCpus(4.0)                                            // 默认 4.0，范围 (0,4.0]
        .maxMemoryMb(8192)                                       // 默认 8192，范围 [1,8192]
        .killGraceSeconds(10)                                    // 默认 10
        .tmpfsSizeMb(128)                                        // 默认 128
        .artifactCollectDir("/home/shenan/.local/share/pa-sandbox-artifacts") // 默认；不得位于 /tmp
        .bundleStoreDir("/opt/paper-agent-bundle")               // 默认
        .dockerBinary(null)                                      // 默认自动探测 /snap/bin/docker,/usr/bin/docker,/usr/local/bin/docker；或 env PA_DOCKER_BINARY
        .extraSandboxLabels(Map.of("paper-agent.test", "r03"))   // 默认空；禁止覆盖 paper-agent.sandbox/execution-id/epoch
        .containerNamePrefix("pa-sbx-")                          // 默认
        .volumeNamePrefix("pa-sbx-vol-")                         // 默认
        .maxLogBytes(262144)                                     // 默认 256 KiB
        .pollIntervalMillis(150)                                 // 默认 150
        .build();
```

完整字段约束见 [data-model.md §2](../data-model.md)。构造器 `new SandboxRunner(SandboxRunnerConfig config)`；`public SandboxRunnerConfig config()` 返回配置。`sandboxImageRef` 为空或配置非法时 builder 的 `build()` 抛 `IllegalArgumentException`。

## 2. 请求数据：`SandboxExecutionRequest`（不可变 record）

```java
public record SandboxExecutionRequest(
        String executionId,          // [A-Za-z0-9._-]{1,128}，非 "."/".."；还用作容器/卷名后缀
        long epoch,                  // >= 1；写入 paper-agent.epoch 标签
        AgentBundle agentBundle,     // 冻结 Bundle 身份
        String evalImageDigest,      // sha256:<64hex> 或 <64hex>
        String corpusRev,            // [A-Za-z0-9._-]{1,128}，不含 ".."；定位 <corpusStoreDir>/<rev>/wiki
        String dshVersion,           // 必须 "0.2.2-rc.5"
        ModelSpec model,
        RuntimeSpec runtime,
        InputSpec input
) {
    public record AgentBundle(String sourceRef, String bundleDir, String bundleDigest) {}
    public record ModelSpec(String modelDeploymentId, String channelEndpoint, String channelToken,
                            String modelProvider, String modelId) {}
    public record RuntimeSpec(double cpus, long memoryMb, int wallTimeoutSeconds, String dshHomeSubdir,
                              String toolPolicy, String probeMode) {
        public static final String TOOL_POLICY_RESTRICTED = "restricted-tools-v1";
        public static RuntimeSpec defaults(); // (4.0, 4096, 600, "dsh-home", "restricted-tools-v1", "NONE")
    }
    public record InputSpec(String caseId, String caseType, String prompt,
                            tools.jackson.databind.JsonNode expectation, String rubric,
                            tools.jackson.databind.JsonNode sourceRefs) {}
}
```

- `agentBundle`：本批只支持镜像内烘焙 Bundle。`bundleDigest` 必须等于镜像 label `paper-agent.bundle-digest`（不传/null 也按镜像 label 接受）；`bundleDir` 可选，传了则用同一算法复算文件摘要，必须同时等于 `bundleDigest`（若给）与镜像 label，否则 `BUNDLE_DIGEST_MISMATCH`；`bundleDir` 不会被挂载进沙箱。`sourceRef` 仅备注。
- `model.channelEndpoint` 为 `http(s)://host[:port]/v1` 形式（如 `http://model-relay:8317/v1`），无 userinfo。`channelToken` 只作为容器环境变量 `PAPER_AGENT_CHANNEL_TOKEN` 传入，**不**出现在 `docker create` argv、overlay 文本、结果对象或归档文件中（归档文本做 `***REDACTED***` 脱敏）。
- `runtime.probeMode`：`null`/空/`"NONE"` 为正式 DSH 运行（默认）；受控自检模式 `"SELF_CHECK"`、`"OOM"`、`"HANG"`、`"CRASH_NONZERO"` 仅改变容器入口的 `PAPER_AGENT_MODE`，其他 `docker create` 隔离参数与正式执行完全相同。`wallTimeoutSeconds` 在 Runner 层允许 `[1,86400]`（008 负责平台准入 30–1800）；`cpus ∈ (0,min(config.maxCpus,4.0)]`；`memoryMb ∈ [16,min(config.maxMemoryMb,8192)]` 且不超过宿主机 `MemAvailable*0.8`；`toolPolicy` 必须等于 `"restricted-tools-v1"`；`dshHomeSubdir` 必须匹配 `[A-Za-z0-9._-]{1,128}` 且不含 `..`。
- `input.sourceRefs` 与 `input.expectation` 均为 `tools.jackson.databind.JsonNode`（可 null；`sourceRefs` 约定为字符串数组，但不强制）；`rubric` 可空字符串。`input.caseId` 同 executionId 字符规则且不含 `..`；`caseType ∈ {QA, CITATION_CHECK, TASK}`；`prompt` 非空白。Runner 原样保存输入快照，不判分、不改写。

## 3. 结果数据：`SandboxExecutionResult`（不可变 record）

```java
public record SandboxExecutionResult(
        String executionId, long epoch, SandboxStatus status, Integer exitCode, long durationMs,
        String answerText, String stdout, String stderr,
        List<SandboxArtifact> artifacts,
        String dshVersion, String imageDigest, String bundleDigest,
        String corpusRev, String modelDeploymentId,
        String sessionId, boolean skillToolCalled, List<String> skillsLoaded, List<SandboxToolCall> toolCalls,
        boolean oomKilled, boolean timedOut, boolean cancelled,
        boolean containerRemoved, boolean volumeRemoved,
        String archiveDir, String errorCode, String errorMessage
) {
    public boolean isCompletedNormally(); // status == SUCCEEDED
    public record SandboxArtifact(String relativePath, long sizeBytes, String sha256, String stagedPath) {}
    public record SandboxToolCall(String tool, String inputJson) {}
}
```

字段语义与取值规则见 [data-model.md §4](../data-model.md)。要点：

- `status` 是 `org.paperagent.sandbox.SandboxStatus`：`SUCCEEDED`、`NON_ZERO_EXIT`、`TIMED_OUT`、`OOM`、`START_FAILED`、`CANCELLED`。008 应把 `SUCCEEDED` 交给规则判分；其余终态按业务映射为 `INFRA_ERROR`（`TIMED_OUT`/`OOM`/`NON_ZERO_EXIT`/`START_FAILED`/`CANCELLED`）。
- `answerText`：DSH NDJSON 中最后一条 `{"type":"final","text":...}` 的 `text`；没有 `final` 时回退最后一条 `{"type":"text"}`；否则 `""`。是纯回答文本（不是整个 NDJSON）。
- `stdout`/`stderr`：容器原始输出的有界 tail（各 ≤ `maxLogBytes` 字节，已脱敏）；完整日志在 `archiveDir/stdout.log` 与 `archiveDir/stderr.log`（上限约 4 MiB，已脱敏）。
- `artifacts`：见 §7 收集规则；`stagedPath` 位于宿主 `archiveDir/workspace-run/` 下，删除容器和卷之后仍可读取。
- `imageDigest`：实际运行镜像的 `sha256:<64hex>` `.Id`；`dshVersion`：沙箱内 `/opt/dsh/node_modules/@deepseek-ai/dsh/package.json.version`（经 `run-meta.json` 读出，实测 `0.2.2-rc.5`）；`bundleDigest`：64 hex；`corpusRev` 与 `modelDeploymentId` 回显请求。
- `skillToolCalled` / `skillsLoaded` / `toolCalls` / `sessionId`：从完整归档 stdout NDJSON 解析。`tool_calls` 观测到 `tool=="skill"` 即 `skillToolCalled=true`，`skillsLoaded` 取 `input.name`（去重）；`toolCalls` 含所有工具（如 `skill`、`read`、`write`），`inputJson` 为紧凑 JSON。
- 清理状态：`containerRemoved`、`volumeRemoved` 表示 Runner 在返回前已通过 `docker inspect` 确认该容器/卷不存在。`containerRemoved=false` 或 `volumeRemoved=false` 时应按错误日志中的 `executionId` 排查并重试清理。
- `archiveDir`：`<artifactCollectDir>/<executionId>`，含 `stdout.log`、`stderr.log`、`container-inspect.json`、`docker-create.stdout.log`、`docker-create.stderr.log`、`docker-start.stdout.log`、`docker-start.stderr.log`、`workspace-run/`、`result.json`。调用方负责在证据上传后清理该归档目录。
- `errorCode`（仅 `START_FAILED` 时非空）：`VOLUME_CREATE_FAILED`、`CONTAINER_CREATE_FAILED`、`CONTAINER_START_FAILED`、`RUNNER_INTERNAL_ERROR`；`errorMessage` 为已脱敏诊断文本。

## 4. 公共方法精确签名：`SandboxRunner`

```java
public final class SandboxRunner {
    public static final String LOCKED_DSH_VERSION = "0.2.2-rc.5";
    public static final String LABEL_SANDBOX = "paper-agent.sandbox";
    public static final String LABEL_EXECUTION_ID = "paper-agent.execution-id";
    public static final String LABEL_EPOCH = "paper-agent.epoch";
    public static final String LABEL_BUNDLE_DIGEST = "paper-agent.bundle-digest";
    public static final String LABEL_DSH_VERSION = "paper-agent.dsh-version";
    public static final String CONTAINER_CORPUS_MOUNT = "/workspace/wiki/read";
    public static final String CONTAINER_RUN_DIR = "/workspace/run";

    public SandboxRunner(SandboxRunnerConfig config);

    /** Thread-safe; blocks for a concurrency slot; validates before creating any Docker resource. */
    public SandboxExecutionResult execute(SandboxExecutionRequest request);

    /** Idempotent; returns false when no execution with this id is active in this runner. */
    public boolean cancel(String executionId);

    /** Set-based orphan cleanup; returns number of containers removed. */
    public int cleanupOrphans(java.util.Set<String> activeExecutionIds);

    /** Epoch-aware orphan cleanup; returns number of containers removed. */
    public int cleanupOrphans(java.util.Map<String, Long> activeExecutionEpochs);

    /** Number of containers (running or stopped) carrying label paper-agent.sandbox=true. */
    public int countResidualSandboxes();

    public SandboxRunnerConfig config();

    /** Deterministic bundle digest (see section 6). */
    public static String computeBundleDigest(java.nio.file.Path bundleDir);

    /** Overlay YAML template generator (no credentials inside). */
    public static String buildOverlay(SandboxExecutionRequest.ModelSpec model);
}
```

### 4.1 `execute` 的校验与异常

`execute(null)` → `NullPointerException`。参数/镜像/快照/Bundle 校验失败、或在 Docker 资源创建前发现 Docker 不可用 → 抛 `SandboxValidationException`（`extends IllegalArgumentException`，`code()` 返回 `SandboxErrorCode`，`getMessage()` 形如 `"<CODE>: <detail>"`）：

| `SandboxErrorCode` | 触发条件（均在创建命名卷或容器之前） |
| --- | --- |
| `INVALID_EXECUTION_ID` | executionId 不合法 |
| `INVALID_EPOCH` | epoch < 1 |
| `DUPLICATE_ACTIVE_EXECUTION` | 同一 Runner 已有同 executionId 正在排队/执行 |
| `UNSUPPORTED_DSH_VERSION` | `dshVersion` ≠ `0.2.2-rc.5` 或镜像 label 声明了其他版本 |
| `INVALID_CORPUS_REV` | corpusRev 正则不匹配 / 含 `..` / 为 `.` 或 `..` / 含控制字符 / 路径分隔符 |
| `CORPUS_SNAPSHOT_MISSING` | `<corpusStoreDir>/<rev>` 不存在或非目录、是 symlink、`wiki` 缺失或 `toRealPath()` 逃出 store、`index.md` 缺失或为空、解析 IO 失败 |
| `INVALID_IMAGE_DIGEST` | `evalImageDigest` 空或不是 `sha256:<64hex>` / `<64hex>` |
| `IMAGE_NOT_FOUND` | `sandboxImageRef` 本地镜像不存在 |
| `IMAGE_DIGEST_MISMATCH` | 归一化后的请求 digest 既不等于镜像 `.Id` 的 hex，也不在镜像 `RepoDigests` 的 `@sha256:<hex>` 列表中 |
| `DOCKER_UNAVAILABLE` | `docker image inspect` 失败且不是 No such image，或输出无法解析 |
| `INVALID_BUNDLE` | agentBundle 为 null，或 `bundleDir` 不存在，或无法确定摘要（镜像无 label 且请求无 digest） |
| `BUNDLE_DIGEST_MISMATCH` | 请求 `bundleDigest`（或 `bundleDir` 复算值）与镜像 label `paper-agent.bundle-digest` 不一致，或 `bundleDir` 复算值与请求 digest 不一致 |
| `INVALID_MODEL_SPEC` | model 缺失、任一字段空/超长/含控制字符、`modelId` 不匹配 `[A-Za-z0-9._:-]{1,128}`、`channelToken` 空或含控制字符、`channelEndpoint` 非 http(s) URI/无 host/带 userinfo/含空白引号反斜杠 |
| `INVALID_RUNTIME` | runtime 缺失、cpus 越界/NaN/无限、memoryMb 越界、wallTimeoutSeconds 越界、probeMode 非法 |
| `RESOURCE_BUDGET_EXCEEDED` | memoryMb > `floor(MemAvailable_MiB * 0.8)`（宿主机内存保护） |
| `INVALID_DSH_HOME_SUBDIR` | dshHomeSubdir 不合法或含 `..` |
| `INVALID_TOOL_POLICY` | toolPolicy ≠ `restricted-tools-v1` |
| `INVALID_INPUT` | input 缺失、caseId 不合法、caseType 非法、prompt 空白 |

校验阶段只做只读的 `docker image inspect` 与语料目录读取，**不会**创建容器、命名卷或归档目录（校验在 `active` 注册与 Semaphore 之前执行）；被拒绝时 `docker ps -a --filter label=paper-agent.sandbox=true` 数量与 `pa-sbx-vol-*` 卷数量保持不变。

校验通过之后，任何容器创建/启动/运行期失败都不抛异常，而是返回 `SandboxExecutionResult`：`START_FAILED`（带 `errorCode`/`errorMessage`）或对应终态（`NON_ZERO_EXIT`/`TIMED_OUT`/`OOM`/`CANCELLED`），且已执行清理（`containerRemoved`/`volumeRemoved`）。`execute` 阻塞直到终态、证据归档与清理全部完成；并发调用超过 `maxConcurrentSandboxes` 时在 Semaphore 上排队（此时 `cancel(executionId)` 可把它标记取消，得到槽位后直接返回 `CANCELLED`，不创建资源）。

### 4.2 `cancel(String executionId)`

- 找到本 Runner 活跃映射中的 executionId：置取消标志；若已有容器 id，则持锁执行 `docker stop -t <config.killGraceSeconds()> <cid>`，随后 `docker inspect` 仍在运行时 `docker kill <cid>`。`execute` 的轮询循环观察取消标志并返回 `SandboxStatus.CANCELLED`（`cancelled=true`），之后照常归档、`rm -f` 容器与 `volume rm`。
- 幂等：执行仍在清理/运行期间重复调用返回 `true`；未知或已结束的 executionId 返回 `false`。排队中（尚无容器）调用返回 `true` 且该 `execute` 最终返回 `CANCELLED`。并发安全：`cancel` 与 `execute` 的清理通过 `ReentrantLock` + `AtomicBoolean containerRemoved` 串行化，不重复删除。

### 4.3 `cleanupOrphans(Set<String> activeExecutionIds)`

- `docker ps -aq --filter label=paper-agent.sandbox=true` 枚举全部带项目标签的容器（运行中与已退出未删）。
- 对每个容器 `docker inspect --format '{{json .Config.Labels}}' <id>`：仅当 `labels["paper-agent.sandbox"]=="true"`、存在合法 `paper-agent.execution-id`、存在可解析的长整型 `paper-agent.epoch`，且 `executionId ∉ activeExecutionIds` 时才视为孤儿。
- 孤儿处理：`docker stop -t <grace> <id>` → 最多 3 次 `docker rm -f <id>` 并 `docker inspect` 确认消失；随后仅当命名卷 `pa-sbx-vol-<executionId>` 存在且其 Labels 同时满足 `paper-agent.sandbox=true`、`paper-agent.execution-id==<executionId>`、`paper-agent.epoch==<epoch>` 时 `docker volume rm` 该卷。任何一次重试仍失败会打印带 `executionId` 的 `System.err` 日志，最终抛 `IllegalStateException`（不静默吞掉）。
- 返回被成功删除的容器数量。**绝不**调用 `docker container prune`/`docker system prune`/`docker volume prune`/`docker network prune`/`docker image prune`，**绝不**按镜像名/容器名前缀匹配，**绝不**触碰没有上述标签的容器（如 `grokcli-2api*`）。

### 4.4 `cleanupOrphans(Map<String, Long> activeExecutionEpochs)`

- 同样仅扫描 `paper-agent.sandbox=true` 容器。容器视为活跃当且仅当 `activeExecutionEpochs.get(executionId)` 存在且 `== 容器 paper-agent.epoch`（long 相等）。executionId 不在映射中、或映射到不同 epoch（例如 008 重领后新 epoch=2 而旧容器仍为 1）→ 视为孤儿清理，并连带清理标签匹配的孤儿卷。返回删除数量。008 周期性巡检建议传入当前活跃运行 `executionId -> epoch` 映射；简单场景用 Set 重载。

### 4.5 `countResidualSandboxes()`

`docker ps -aq --filter label=paper-agent.sandbox=true` 的非空行数（运行中 + 已退出未删），供 SC 断言；`docker ps` 失败抛 `IllegalStateException`。

## 5. `evalImageDigest` 匹配规则（精确）

1. 请求 `evalImageDigest` 去首尾空白、转小写；若有 `sha256:` 前缀去掉；必须是 64 位 `[0-9a-f]`，否则 `INVALID_IMAGE_DIGEST`。
2. Runner 对 `config.sandboxImageRef` 执行 `docker image inspect <ref>`，取 `.Id`（`sha256:<hex>`）并去前缀得到 `idHex`；同时收集 `.RepoDigests` 中每个 `name@sha256:<hex>` 的 `<hex>`（本地 `docker build` 的镜像通常没有 `RepoDigests`，仅 `.Id`）。
3. 当且仅当请求 hex 等于 `idHex` **或** 在 `RepoDigests` hex 集合中时通过；否则 `IMAGE_DIGEST_MISMATCH`。不匹配时**不创建任何容器或命名卷**（卷创建发生在校验与镜像检查之后）。
4. 通过后 `SandboxExecutionResult.imageDigest` 返回完整 `.Id`（`sha256:...`，即实际运行的镜像本地 ID）。`agent_releases.eval_image_digest` 存 64 hex（不带前缀）也可直接传入。
5. 镜像 label `paper-agent.dsh-version`（若存在）必须等于 `0.2.2-rc.5`，否则 `UNSUPPORTED_DSH_VERSION`。

## 6. `bundleDigest` 算法（`scripts/prepare-bundle.py` 与 `SandboxRunner.computeBundleDigest(Path)` 共同实现）

1. 组装（`prepare-bundle.py --repo-root <repo> --out <dir>`，输出到 `<dir>/bundle`，会先清空 `<dir>`）：
   - 复制 `services/agents/paper-agent/bundle` 整棵树到 `<out>/bundle`（含 `agent.yaml`、`bundle.yaml`、`dependencies.lock`、`plugins/paper-instructions/{index.js,package.json,cordis.patch.yml}`）；
   - 复制 `services/agents/paper-agent/AGENTS.md` → `<out>/bundle/plugins/paper-instructions/AGENTS.md`（真实文件）；
   - 递归复制 `services/agents/paper-agent/.dsh/skills` → `<out>/bundle/plugins/paper-instructions/skills`（真实文件，82 个 Skill 目录）。
2. 对 `<bundleDir>` 下所有普通文件：相对路径使用 POSIX `/` 分隔；按相对路径的 UTF-8 字节序（无符号字节）排序；symlink/非常规文件会被拒绝。
3. 令 `outer = SHA-256()`；对每个排序后的文件依次 `outer.update(relPath.getBytes(UTF_8)); outer.update((byte)0); outer.update(sha256hex(fileBytes).getBytes(US_ASCII)); outer.update((byte)'\n')`；最终 `bundleDigest = hex(outer.digest())`（64 位小写十六进制）。
4. 本次交付实测：`bundleDigest = 1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b`（201 个文件 / 82 个 Skill 目录），同时写入镜像 `LABEL paper-agent.bundle-digest`；`SandboxRunnerValidationTest.bundleDigestIsDeterministicAndMatchesPythonContract` 断言 Java 复算值等于镜像 label。
5. `prepare-bundle.py --bundle-dir <assembled-dir> --digest-only` 可直接打印相同摘要，供 008/工具核对。

## 7. `artifacts` 收集规则（精确）

执行顺序（在删除任何资源之前）：容器退出 → `docker logs` 归档完整 stdout/stderr（≤4 MiB tail + 脱敏）→ `docker inspect` 归档 → `docker cp <cid>:/workspace/run/. <archiveDir>/workspace-run/`（此时容器已退出但尚未删除，卷也已挂载可读）→ 枚举归档文件 → 解析 NDJSON → 归类终态 → `docker rm -f` → `docker volume rm` → 写 `result.json` → 返回。

`artifacts` 包含 `workspace-run/` 下所有普通非 symlink 文件，**排除**：

- 第一段路径等于 `runtime.dshHomeSubdir`（默认 `dsh-home`）的所有内容（`DSH_HOME` 会话状态不进产物）；
- 第一段路径等于 `.tmp` 的所有内容（DSH native addon 缓存）；
- 顶层系统文件 `prompt.txt`、`sandbox.patch.yml`、`run-meta.json`（`run-meta.json` 仅供 Runner 读取 `dshVersion`）。

其余全部收集，包括 `artifacts/<caseId>/**`（如 `answer.md`）以及 `/workspace/run` 下的其他任务产物（如探针结果 `probe-result.json`、`probe-ok.txt`）。每项：`relativePath` 为相对 `/workspace/run` 的 POSIX 路径；`sizeBytes` 为归档文件字节数；`sha256` 为对归档文件字节的 SHA-256 hex；`stagedPath` 为宿主 `archiveDir/workspace-run/<relativePath>` 绝对路径。列表按 `relativePath` 字典序。归档目录按 `artifactCollectDir/<executionId>/` 组织；同一 executionId 重跑会覆盖上次归档（`workspace-run/` 先清空再 `cp`）。

## 8. 容器创建参数向量（`SandboxRunner.buildCreateArgs` 逐项可审计）

`docker create` 参数（全部通过 `ProcessBuilder` 参数列表，无 shell）：

```
--name pa-sbx-<executionId>
--network <config.sandboxNetwork>
--read-only
--tmpfs /tmp:rw,noexec,nosuid,size=<tmpfsSizeMb>m
--cap-drop=ALL
--security-opt=no-new-privileges
--cpus <cpus>                       # 整数时省略小数，如 2；小数如 1.5
--memory <memoryMb>m
--memory-swap <memoryMb>m           # 与 --memory 相等，禁止 swap
--pids-limit 512
--user 10001:10001
--workdir /workspace
--mount type=volume,source=pa-sbx-vol-<executionId>,target=/workspace/run
--mount type=bind,source=<corpusStoreHostDir>/<corpusRev>/wiki,target=/workspace/wiki/read,readonly
--label paper-agent.sandbox=true
--label paper-agent.execution-id=<executionId>
--label paper-agent.epoch=<epoch>
[--label <k>=<v> for extraSandboxLabels]
--env DSH_HOME=/workspace/run/<dshHomeSubdir>
--env TMPDIR=/workspace/run/.tmp
--env DSH_TELEMETRY_MODE=OFF
--env DSH_VERSION_EXPECTED=0.2.2-rc.5
--env PAPER_AGENT_MODE=<dsh|probe-selfcheck|probe-oom|probe-hang|probe-crash>
--env PAPER_AGENT_CASE_ID=<caseId>
--env PAPER_AGENT_DSH_HOME_SUBDIR=<dshHomeSubdir>
--env PAPER_AGENT_MODEL_ID=<modelId>
--env PAPER_AGENT_CHANNEL_ENDPOINT=<channelEndpoint>
--env PAPER_AGENT_PROMPT=<generated prompt or empty for probes>
--env PAPER_AGENT_OVERLAY_YML=<overlay YAML>
--env PAPER_AGENT_PROBE_INDEX_SHA256=<host index.md sha256>
--env PAPER_AGENT_CHANNEL_TOKEN        # value inherited from docker CLI process env; never in argv
paper-agent-sandbox:0.2.2-rc.5          # config.sandboxImageRef
```

- **绝不**使用的参数：`--privileged`、`--network host`、`--network bridge`、`-v /var/run/docker.sock:...`、任何 `-p/--publish`/`-P`、任何宿主 home/ssh/仓库路径 bind、任何 prune。
- 容器入口 `/opt/paper-agent/entrypoint.sh`（`USER 10001:10001`）：
  - 所有模式先 `mkdir -p "$DSH_HOME" "$RUN_DIR/artifacts" "${RUN_DIR}/artifacts/<caseId>" "$TMPDIR"`（`TMPDIR=/workspace/run/.tmp`），用 `node -e` 从 env 写 `/workspace/run/prompt.txt` 与 `/workspace/run/sandbox.patch.yml`（仅当非空）。
  - `dsh` 模式：`run-meta.mjs dsh start` → `node /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile headless --patch /workspace/run/sandbox.patch.yml --approval-policy never --json - < /workspace/run/prompt.txt` → `run-meta.mjs dsh end` → 以 DSH 退出码退出。`prompt.txt` 或 overlay 为空时退出 78。
  - 探针模式：`probe-selfcheck` 运行镜像内 `/opt/paper-agent/probe-selfcheck.mjs` 写出 `/workspace/run/probe-result.json`；`probe-oom` 以 8 MiB 块持续分配并填充内存直到 cgroup 杀死；`probe-hang` 忽略 SIGTERM/INT 并循环 sleep（迫使 Runner 从 `docker stop` 升级到 `docker kill`）；`probe-crash` 写 `artifacts/<caseId>/answer.md`（`PAPER_AGENT_CRASH_MARKER`，默认 `CRASH_ARTIFACT_PARTIAL`）后 `exit 137`。
- Overlay（`SandboxRunner.buildOverlay(ModelSpec)`，写入 `/workspace/run/sandbox.patch.yml`）包含：`llm-pi-ai` provider `paper-agent-relay`（`displayName: Paper Agent Relay`、`apiKeyEnv: PAPER_AGENT_CHANNEL_TOKEN`、`api: openai-completions`、`baseURL: "<channelEndpoint>"`、`defaultContextWindow: 131072`、`defaultMaxTokens: 4096`、`compat.maxTokensField: max_tokens`、`retryPolicy.mode: normal`、`retryPolicy.maxRetries: 0`、`models: [{id/name: "<modelId>", reasoning: false}]`）；`agent-default-model`（provider `paper-agent-relay`，model `<modelId>`）；`skill-filesystem`（`providerName: paper-agent-bundle`、`includeDefaultRoots: false`、`customSkillDirs: [/opt/paper-agent-bundle/plugins/paper-instructions/skills]`、`watch: false`）；`- insert:` `{id: paper-instructions, name: /opt/paper-agent-bundle/plugins/paper-instructions/index.js}`；19 个禁用插件 `disabled: true`：`tool-bash`、`tool-pwsh`、`tool-web`、`web`、`web-deepseek-api`、`web-search-deepseek`、`web-fetch-http`、`session-log-deepseek`、`session-telemetry-otel`、`otel`、`tool-subagent`、`tool-subagent-fork`、`tool-subagent-control`、`subagent-spawn-in-process`、`subagent-fork-in-process`、`session-title-llm`、`command-feedback`、`plugin-manager`、`tool-plugin-manager`。overlay 内**不含**任何 token/密钥。
- 不覆盖 `sandbox-policy`：`--workdir /workspace` 使 DSH 默认 workspace root 为 `/workspace`，实测可经 `read` 工具读取 `/workspace/wiki/read/index.md` 并经 `write` 工具写入 `/workspace/run/artifacts/<caseId>/answer.md`。
- Runner 生成给 DSH 的 prompt（仅 `probeMode=NONE`）：以「【评测任务上下文】题型：<caseType> 用例编号：<caseId> 冻结语料修订：<corpusRev> 你只能使用只读目录 /workspace/wiki/read 中的冻结语料回答问题，引用时注明来源路径与标题；可在 /workspace/run/artifacts/<caseId> 写入任务要求的产物文件；不要尝试联网或执行 shell 命令。【题目】」包裹 `input.prompt` 原文；`input.expectation` 与 `input.rubric` 不进入 prompt。

## 9. 008 Worker 集成示例

```java
SandboxRunnerConfig cfg = SandboxRunnerConfig.builder()
        .sandboxNetwork("paper-agent-sandbox-net")
        .corpusStoreDir("/corpora")                                   // Worker 容器内校验路径
        .corpusStoreHostDir("/home/shenan/paper-agent-corpora")       // 传给 dockerd 的宿主路径
        .artifactCollectDir("/var/lib/paper-agent/sandbox-artifacts") // 非 /tmp 的持久目录
        .extraSandboxLabels(Map.of("paper-agent.run-id", runId))
        .build();
SandboxRunner runner = new SandboxRunner(cfg);
// 周期巡检（启动时 + 每 N 秒）：
Map<String, Long> active = activeRuns; // executionId -> 当前 epoch
runner.cleanupOrphans(active);
// 执行单个用例（建议在最多 maxConcurrentSandboxes 的线程池中调用）：
SandboxExecutionResult r = runner.execute(new SandboxExecutionRequest(
        executionId, epoch,
        new SandboxExecutionRequest.AgentBundle(release.sourceRefOrNull(), null, release.bundleDigest()),
        release.evalImageDigest(), caseSnapshot.corpusRev(), "0.2.2-rc.5",
        new SandboxExecutionRequest.ModelSpec(modelDeploymentId, "http://model-relay:8317/v1", shortLivedChannelToken,
                modelProvider, modelId),
        new SandboxExecutionRequest.RuntimeSpec(runtimeProfile.cpus(), runtimeProfile.memoryMb(),
                runtimeProfile.wallTimeoutSeconds(), "dsh-home", "restricted-tools-v1", "NONE"),
        new SandboxExecutionRequest.InputSpec(caseSnapshot.caseKey(), caseSnapshot.caseType(), caseSnapshot.prompt(),
                caseSnapshot.expectation(), caseSnapshot.rubric(), caseSnapshot.sourceRefs())));
// 取消（来自心跳的 CANCELLING）：runner.cancel(executionId);
// 结果：r.status()==SUCCEEDED → answerText / artifacts / archiveDir；其余 → INFRA_ERROR（原因 r.status()/exitCode）
```

`channelToken` 由 008 的 relay 按执行签发短期令牌；Runner 不校验令牌内容，只透传。正式 relay 契约见 `specs/007-model-deployment-scope/spec.md` §3。006 已用测试用受控中继完成同构断言（401 伪造/缺失 token、422 篡改模型、上游恒见冻结 model 与 temperature=0、5 个 `X-Paper-Agent-*` 归因头），与 007 正式 relay 的联合断言按 lead 安排留待 008 Wave 2 联调复测。

## 10. 测试辅助（仅 test scope，不属于公共契约）

- `src/test/java/org/paperagent/sandbox/R03TestSupport.java`：创建/清理 `pa-r03-test-sandbox-net`（internal）、`pa-r03-test-platform-net`、三个 `pa-r03-*` helper 容器与 `paper-agent.test=r03` 标签；所有清理操作前先 `inspect` 校验 `paper-agent.test=r03`，仅允许删除自己创建的资源。
- `OrphanSimulatorMain`：独立 JVM 调 `SandboxRunner.execute(HANG)`，供 SIGKILL 孤儿测试。
- helper 脚本：`src/test/resources/helper/{model-stub.mjs,model-relay.mjs,platform-listener.mjs}`；通过 `docker cp` 进入 helper 容器 `/tmp/` 运行，不挂载任何仓库路径。
- 测试默认归档目录 `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>`；测试结束 `stopFixtures()` 删除自己创建的容器/网络/测试卷（通过标签 `paper-agent.test=r03` 校验）。
