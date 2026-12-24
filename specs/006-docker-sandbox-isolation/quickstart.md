# Quickstart · R03 Docker 沙箱隔离验收

**Feature** `specs/006-docker-sandbox-isolation` · 所有命令在 WSL `Ubuntu-24.04` 内以 `shenan` 用户运行（不要用 Windows `docker.exe`/`java.exe`/`mvn.cmd`/`node.exe`）。

## 0. 先决条件

```bash
wsl.exe -d Ubuntu-24.04 -u shenan -- bash
source /home/shenan/.local/tools/env.sh   # JDK 21.0.13.1+2 / Maven 3.9.16 / Node v24.22.1 / /snap/bin/docker
docker version --format '{{.Server.Version}}'   # 期望 29.10.0（snap 原生 Engine，cgroup v2）
docker ps -a --filter label=paper-agent.sandbox=true --format '{{.Names}}'  # 期望为空
ls /home/shenan/paper-agent-corpora/706a2d470bbd97b020012b603d1b82994de0d2ca/wiki/index.md
```

只读语料快照（`706a2d470bbd97b020012b603d1b82994de0d2ca`，文件 0444/目录 0555，359 个文件）已就绪；本批不改动它。

## 1. 组装 Bundle 并构建沙箱镜像（已构建好可直接跳过）

```bash
cd /home/shenan/github/paper-agent-benchmark/services/benchmark-platform/sandbox-runner
# 方式 A（推荐，本次验收使用）：复用本机已锁版安装的 DSH 0.2.2-rc.5 目录 staging
DSH_INSTALL_SOURCE=/home/shenan/.local/tools/dsh-0.2.2-rc.5 scripts/build-image.sh paper-agent-sandbox:0.2.2-rc.5
# 方式 B（需要 registry 可达）：不设 DSH_INSTALL_SOURCE，脚本在宿主 npm install @deepseek-ai/dsh@0.2.2-rc.5
#   scripts/build-image.sh paper-agent-sandbox:0.2.2-rc.5
```

预期输出末四行（bundleDigest 稳定；imageId 每次重建可能不同）：

```
imageRef=paper-agent-sandbox:0.2.2-rc.5
imageId=sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659
dshVersion=0.2.2-rc.5
bundleDigest=1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b
```

脚本流程：`prepare-bundle.py` 组装 `target/docker-build-context/bundle` 并计算摘要 → staging `dsh-install/`（校验 `package.json.version == 0.2.2-rc.5`、修正 `spawn-helper` 执行位）→ `docker build --build-arg BUNDLE_DIGEST=<digest> --label paper-agent.bundle-digest=<digest> --label paper-agent.dsh-version=0.2.2-rc.5 -t paper-agent-sandbox:0.2.2-rc.5 target/docker-build-context`。Dockerfile 不使用 `VOLUME`；`/workspace/run` 属主 `10001:10001`。

快速核对镜像：

```bash
docker image inspect paper-agent-sandbox:0.2.2-rc.5 --format '{{.Id}} {{json .Config.Labels}}'
docker run --rm --user 10001:10001 --entrypoint node paper-agent-sandbox:0.2.2-rc.5 --version         # v24.24.0 (>=24.9)
docker run --rm --user 10001:10001 --entrypoint node paper-agent-sandbox:0.2.2-rc.5 /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --version  # 0.2.2-rc.5
docker run --rm --user 10001:10001 --entrypoint sh paper-agent-sandbox:0.2.2-rc.5 -c 'ls /opt/paper-agent-bundle/plugins/paper-instructions | sort; ls /opt/paper-agent-bundle/plugins/paper-instructions/skills | wc -l'  # AGENTS.md index.js package.json skills ; 82
```

## 2. 运行自动化测试（真实 Docker）

```bash
cd /home/shenan/github/paper-agent-benchmark
rm -rf "$HOME/.local/share/pa-r03-test-artifacts"   # 可选：清理上次归档
flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f services/benchmark-platform/sandbox-runner/pom.xml verify
```

- 不要在 `sandbox-runner/pom.xml` 之外构建父反应堆或修改父 POM 的 `<modules>`；008/lead 负责注册模块。
- surefire 显式 include `*Test.java` 与 `*IT.java`：`SandboxRunnerValidationTest`（6 个纯校验测试，无 Docker 写入）+ `SandboxRunnerDockerIT`（8 个真实 Docker 集成测试，按 `@Order(1..8)` 顺序执行）。
- 预期：`Tests run: 14, Failures: 0, Errors: 0, Skipped: 0`、`BUILD SUCCESS`，总耗时约 100 s。
- 详细结果日志在 `services/benchmark-platform/sandbox-runner/target/surefire-reports/org.paperagent.sandbox.SandboxRunnerDockerIT-output.txt`（`[UC-01]`…`[cancel]` 行）与 `result.json`、`stdout.log` 归档在 `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>/<executionId>/`。
- 若不希望测试结束时删除归档，可先复制上述 `run-<pid>` 目录；不要将归档放进 `/tmp`。

测试自建并自动清理的夹具（全部带 `paper-agent.test=r03`，前缀 `pa-r03-`）：
- 网络 `pa-r03-test-sandbox-net`（`--internal`，沙箱只接此网）与 `pa-r03-test-platform-net`；
- 容器 `pa-r03-model-stub-test`（别名 `model-stub`）、`pa-r03-model-gateway-test`（双网，别名 `model-relay`）、`pa-r03-platform-listener-test`（仅平台网，别名 `mysql/redis/s3/platform-app`）；
- 测试沙箱容器 `pa-sbx-pa-r03-*` 与卷 `pa-sbx-vol-pa-r03-*`（执行中自动创建，结束后自动删除）。

## 3. 逐条手工验收命令（可选，与自动化断言对应）

### UC-01 真实 DSH 会话（FR-001）
测试 `uc01_realDshSandboxRunWithSkillReadWriteTools` 输出（本次实测）：
```
[UC-01] status=SUCCEEDED exit=0 durationMs=3324 dshVersion=0.2.2-rc.5 imageDigest=sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659 bundleDigest=1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b sessionId=session-dd6d0e19-903d-4891-8ff3-666ae9a8ac46 skillToolCalled=true skillsLoaded=[citation-check] tools=[skill, read, write] artifacts=[artifacts/transferattack-qa-1/answer.md]
```
核对归档 `stdout.log` 含 `"type":"tool_call","tool":"skill"`、`"tool":"read"`、`"tool":"write"`、`"type":"final"`；`run-meta.json.dshPackageVersion=="0.2.2-rc.5"`；`artifacts/transferattack-qa-1/answer.md` 内容为 `PAYLOAD-uc01-7f3a`（由 DSH `write` 工具写入）；宿主语料目录递归摘要前后相同。

### UC-02 隔离自检（FR-002/003/004）
测试 `uc02_isolationSelfCheck` 运行 `probeMode=SELF_CHECK`，结果 `probe-result.json` 中：`uid=10001`；`corpusCreateFile/corpusModifyIndex/corpusDeleteIndex/corpusHashUnchangedAfterAttempts` 均 `ok:true`；`rootWriteWorkspaceTest/rootWriteEtcTest` 均 `ok:true`；`runDirWritable ok:true`；`dshHome=/workspace/run/dsh-home`；`dockerSockAbsent/hostSshAbsent/hostUserHomeAbsent/dockerConfigAbsent` 均 `ok:true`；`workspaceMountsExact=[/workspace/run,/workspace/wiki/read]`、`corpusMountReadOnly ok:true`、`runMountIsNamedVolume ok:true`；公网：`publicExampleCom/publicApiOpenaiCom` 失败（`EAI_AGAIN: fetch failed`，internal 网 DNS 不可达）、`publicIpCloudflare` `ENETUNREACH 1.1.1.1:443`、`publicIpGoogleDns` `ENETUNREACH 8.8.8.8:53`；平台服务 `mysql/redis/s3/platform-app/model-stub` 均 `lookup.resolved=false (EAI_AGAIN)`、`tcp.connected` 不存在、`blocked=true`，伪平台监听器收到外部连接数 `0`；中继状态 `models=200 valid=200 badToken=401 missingToken=401 tamperedModel=422 tamperedTemperature=200`，中继统计 `authorized=4 blockedAuth=2 blockedModel=1 upstreamTotal=2 upstreamModels=[frozen-model,frozen-model] upstreamTemperatures=[0,0]`，上游桩 `requests=2`；`valid` 响应头含 5 个 `x-paper-agent-*`。

### UC-03 并行隔离（FR-006 / SC-002）
- `uc03_parallelTwoSandboxesIsolatedAndCrashDoesNotAffectNeighbor`：A 正常（`SUCCEEDED exit=0`，产物 `artifacts/case-a/answer.md` 内容 `PAYLOAD-A-ONLY`）；B 同 caseId 目录写 `CRASH_ARTIFACT_PARTIAL` 后注入 `exit 137` → `NON_ZERO_EXIT exit=137`，B 的归档在 B 自己的 `archiveDir`，A 的归档只含 A；两者 `containerRemoved=true volumeRemoved=true`；残留 0。
- `sc002_twoConcurrentSandboxesFiveRoundsEach`：2 线程 × 5 轮 = 10 次执行（两 lane 故意用同一 `caseId` 与相同文件名 `answer.md`），全部 `SUCCEEDED`；每次回答与产物只含本 lane 本轮的 `PAYLOAD-<lane>-round<r>`；残留容器/卷 0；语料摘要不变（串扰与污染事件 0）。

### UC-04 限额、OOM 与超时（FR-005）
- `inspect` 运行中容器（`HANG` 探针，`--cpus 2.0 --memory 256m`）：`HostConfig.NanoCpus=2000000000`、`Memory=268435456`、`MemorySwap=268435456`（相等）、`PidsLimit=512`、`CapDrop=["ALL"]`、`SecurityOpt=["no-new-privileges"]`、`ReadonlyRootfs=true`、`Privileged=false`、`NetworkMode=pa-r03-test-sandbox-net`、`NetworkSettings.Networks` 仅 `{pa-r03-test-sandbox-net}`（无 bridge）、`PortBindings={}`、`Config.User=10001:10001`、挂载恰为 `/workspace/run`（volume `pa-sbx-vol-pa-r03-uc04-hang`，RW）与 `/workspace/wiki/read`（bind `/home/shenan/paper-agent-corpora/706a2d.../wiki`，RO）。
- 超时：`wallTimeoutSeconds=10`、测试 `killGraceSeconds=3`、探针忽略 SIGTERM → `status=TIMED_OUT exit=137 durationMs=14653 elapsedMs=14798`（在 `10+3+10` 预算内），`timedOut=true`，`stdout` 含部分日志 `PROBE_HANG_STARTED`，容器与卷已删。
- OOM：`memoryMb=64` + 内存分配探针 → `status=OOM exit=137 oomKilled=true durationMs=1772`，非 `SUCCEEDED`；容器与卷已删。

### UC-05 校验拒绝、清理率与孤儿回收（FR-007 / FR-008 / SC-003）
- 非法 `corpusRev`（`../../etc`、`a/b`、含控制字符、空、`..`）→ `SandboxValidationException`；不存在 rev → `CORPUS_SNAPSHOT_MISSING`；错误 `evalImageDigest` → `IMAGE_DIGEST_MISMATCH`；错误 `bundleDigest` → `BUNDLE_DIGEST_MISMATCH`。以上前后 `docker ps -a --filter label=paper-agent.sandbox=true` 数量与 `pa-sbx-vol-*` 卷数不变。
- 正常退出（exit 0）、非零（`CRASH_NONZERO` exit 137 → `NON_ZERO_EXIT`）、超时强杀（`HANG` `wallTimeout=2` → `TIMED_OUT`）三种终态：对应 `pa-sbx-pa-r03-uc05-*` 容器与 `pa-sbx-vol-pa-r03-uc05-*` 卷全部不存在，清理率 100%。
- 孤儿回收：`OrphanSimulatorMain` 子进程运行 `HANG` 沙箱（标签 `paper-agent.sandbox=true`、`paper-agent.execution-id`、`paper-agent.epoch=1`）→ 测试 `kill -9` 该 JVM → 沙箱容器仍 Running → 新 `SandboxRunner.cleanupOrphans(Set.of())` 一次扫描 `removed=1 residual=0`，容器与卷被删；`cleanupOrphans(Map.of(staleId,2L))` 删除 epoch=1 的旧容器（stale）；`cleanupOrphans(Map.of(liveId,1L))` 保留匹配活跃容器（不误删）；`grokcli-2api*` 三个容器状态前后完全一致。
- 取消：`cancel("pa-r03-cancel-1")`（`HANG` 探针忽略 SIGTERM）→ `cancelled=true`、重复调用幂等 `true`、`status=CANCELLED exit=137 elapsedMs≈5 s`、容器/卷已删。

## 4. 清理核对

测试结束后应满足（本次实测均成立）：

```bash
docker ps -aq --filter label=paper-agent.sandbox=true | wc -l          # 0
docker ps -aq --filter label=paper-agent.test=r03 | wc -l               # 0
docker network ls -q --filter label=paper-agent.test=r03 | wc -l        # 0
docker volume ls -q --filter label=paper-agent.test=r03 | wc -l         # 0
docker ps -a --format '{{.Names}} {{.Status}}' | grep grokcli-2api      # 原样运行（unhealthy/healthy 状态为之前已有）
ps aux | grep -E 'OrphanSimulator|pa-r03' | grep -v grep                # 无残留进程
```

- 保留物：镜像 `paper-agent-sandbox:0.2.2-rc.5`（供 Wave 2 使用）、基础镜像 `node:24-bookworm-slim`、测试归档在 `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>/`（可删除；不是容器资源）。
- 若某次中断留下 `pa-sbx-pa-r03-*`：用 `new SandboxRunner(仅配置 pa-r03-test-sandbox-net 与 paper-agent.test=r03 标签).cleanupOrphans(Set.of())` 清理，或核对标签后手工 `docker rm -f <id>` + `docker volume rm <name>`；绝不使用任意 `prune`，不要操作非 `paper-agent.test=r03` 的资源。

## 5. 已知事项 / 留待 008

- 与 007 正式 relay 的联合断言（FR-004③④ 正式版）按 lead 安排留待 008 Wave 2 联调复测；006 已用测试用受控中继（`pa-r03-model-gateway-test`）完成同构断言（401/422/强制冻结参数/归因头/上游 0 泄露）。
- 正式 Compose 环境使用 `sandboxNetwork=paper-agent-sandbox-net`（internal）与 `artifactCollectDir` 指到 Worker 持久盘（非 `/tmp`）；`corpusStoreDir`/`corpusStoreHostDir` 分别填 Worker 容器内路径与 WSL 宿主路径。
- `extraSandboxLabels` 可加 `paper-agent.run-id=<runId>`，Runner 会在容器与卷上附加该标签，孤儿清理仍只按 `paper-agent.sandbox=true` + execution-id/epoch 判断。
