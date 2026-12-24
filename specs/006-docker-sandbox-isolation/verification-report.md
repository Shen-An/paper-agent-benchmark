# Verification Report · R03 Docker 沙箱隔离与受控执行底座

**Feature** `specs/006-docker-sandbox-isolation`（`paper-agent-benchmark-platform / R03`）· **Date** 2026-12-24 · **Branch** `feature/shenan`
**结论**：**通过**。`mvn -B -f services/benchmark-platform/sandbox-runner/pom.xml verify` 在 WSL `Ubuntu-24.04` 原生真实 Docker Engine 上 **14 tests / 0 failures / 0 errors / 0 skipped、BUILD SUCCESS**（6 个纯单元契约测试 + 8 个真实 Docker 集成测试，总耗时 1 min 45 s）。SC-001 隔离与安全断言全部通过；并发串扰/语料污染事件 0；三种终态清理率 100%；SIGKILL 孤儿容器在 1 次巡检内清理完毕；`grokcli-2api*` 未受影响。

> **明确待办（交接 lead / 008）**：**接入 007 正式 relay 的联合断言（FR-004③④ 正式 relay 版）留待 008 Wave 2 联调复测。** 006 本批已用测试用受控中继（`pa-r03-model-gateway-test`，按 007 §3 契约同构实现）完成同构断言（401 伪造/缺失 token、422 篡改模型、上游恒见冻结 `model`/`temperature=0`、5 个 `X-Paper-Agent-*` 归因头、上游 0 泄露）；正式 `paper-agent-sandbox-net` 网络、正式 `benchmark-worker` 容器内调用、以及与 007 正式 `ModelRelayServer` 的端到端联调不在 006 范围内。

## 1. 环境与制品

| 项目 | 实测值 |
| --- | --- |
| 环境 | WSL `Ubuntu-24.04`，用户 `shenan`，`source /home/shenan/.local/tools/env.sh` |
| Docker | `docker version`：server `29.10.0`，client `29.10.0`，os `linux`，arch `amd64`（snap 原生 Engine，cgroup v2） |
| Java | `openjdk version "21.0.13.1" 2026-11-17 LTS`，Temurin `21.0.13.1+2` |
| Maven | `Apache Maven 3.9.16`（`/home/shenan/.local/tools/apache-maven-3.9.16`） |
| Node（宿主工具链） | `v24.22.1` |
| DSH（宿主持久安装） | `node /home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js --version` → `0.2.2-rc.5` |
| 沙箱镜像 tag | `paper-agent-sandbox:0.2.2-rc.5`（保留供 Wave 2 使用） |
| 沙箱镜像 ID | `sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659` |
| 镜像 label | `paper-agent.sandbox-image=true`、`paper-agent.dsh-version=0.2.2-rc.5`、`paper-agent.bundle-digest=1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b` |
| 镜像内 Node | `v24.24.0`（`node:24-bookworm-slim`，满足 DSH `>=24.9.0`） |
| Bundle 组装 | `scripts/prepare-bundle.py`：201 个文件 / 82 个 Skill 目录；`AGENTS.md` 与 `.dsh/skills` 以真实文件复制到 `/opt/paper-agent-bundle/plugins/paper-instructions/` |
| bundleDigest | `1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b`（Java `SandboxRunner.computeBundleDigest` 复算 == 镜像 label，单元测试断言） |
| 冻结语料 | `corpusRev=706a2d470bbd97b020012b603d1b82994de0d2ca`，宿主 `/home/shenan/paper-agent-corpora/706a2d470bbd97b020012b603d1b82994de0d2ca/wiki`（359 个文件；`index.md` SHA-256 `41e408e359ba02d84baa5245c163fa96b1a72902a51259eb98e1bf376494a4af`） |
| 镜像重建 | `DSH_INSTALL_SOURCE=/home/shenan/.local/tools/dsh-0.2.2-rc.5 scripts/build-image.sh paper-agent-sandbox:0.2.2-rc.5`（约 40 s，bundleDigest 稳定不变；每次重建 imageId 因层时间戳可能不同） |

### 1.1 实测执行命令

```bash
# 全部在 WSL Ubuntu-24.04 内以 shenan 用户执行
source /home/shenan/.local/tools/env.sh
cd /home/shenan/github/paper-agent-benchmark
rm -rf "$HOME/.local/share/pa-r03-test-artifacts" /tmp/pa-r03-it-home-*
flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f services/benchmark-platform/sandbox-runner/pom.xml verify
```

最终日志摘录（`mvn-verify-8.log`）：

```
[INFO] Tests run: 8, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 100.2 s -- in org.paperagent.sandbox.SandboxRunnerDockerIT
[INFO] Tests run: 6, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 3.182 s -- in org.paperagent.sandbox.SandboxRunnerValidationTest
[INFO] Tests run: 14, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
[INFO] Total time:  01:45 min
```

测试分两批：`SandboxRunnerValidationTest`（6 个纯单元测试，不创建任何 Docker 资源：`rejectsIllegalExecutionId`、`rejectsIllegalCorpusRevBeforeAnyDockerCall`、`rejectsMissingCorpusSnapshot`、`rejectsInvalidRuntimeAndVersions`、`overlayContainsLockedPluginsAndNoToken`、`bundleDigestIsDeterministicAndMatchesPythonContract`）；`SandboxRunnerDockerIT`（8 个真实 Docker 集成测试，`@TestMethodOrder(OrderAnnotation)`，方法：`uc01_…`、`uc02_…`、`uc03_…`、`sc002_…`、`uc04_…`、`uc05_reject…`、`uc05_sigkill…`、`cancel_…`）。

### 1.2 测试夹具（仅 `pa-r03-*` 前缀 + `paper-agent.test=r03` 标签，测试结束全清）

- 网络：`pa-r03-test-sandbox-net`（`--internal`，沙箱唯一接入网络；中继第二网卡带别名 `model-relay`）、`pa-r03-test-platform-net`（桩/中继主网/伪平台监听器）。
- 容器：`pa-r03-model-stub-test`（别名 `model-stub`，确定性三轮 tool-calling 状态机：`skill{name:"citation-check"}` → `read{file_path:"/workspace/wiki/read/index.md",offset:1,limit:40}` → `write{file_path:"/workspace/run/artifacts/<caseId>/answer.md",content:"<payload>\n"}` → `final`）；`pa-r03-model-gateway-test`（双网，别名 `model-relay`，测试用受控中继：Bearer 校验 401、模型冻结 422、强制上游 `model=frozen-model, temperature=0, stream=false`、SSE 合成、5 个归因头）；`pa-r03-platform-listener-test`（仅平台网，别名 `mysql/redis/s3/platform-app`，监听 3306/6379/8333/18080 之外的 8080、19000）。
- 测试归档目录：`$HOME/.local/share/pa-r03-test-artifacts/run-<pid>/<executionId>/`（**不放在 `/tmp`**：snap dockerd 私有 `/tmp` 会使 `docker cp` 目标不可见）。

## 2. UC-01 / FR-001 真实 DSH 沙箱执行（`uc01_realDshSandboxRunWithSkillReadWriteTools`）

请求：`executionId=pa-r03-uc01-dsh`、`epoch=1`、`corpusRev=706a2d…`、`dshVersion=0.2.2-rc.5`、`evalImageDigest=<镜像 .Id>`、`agentBundle.bundleDigest=<镜像 label>` 并给 `bundleDir=target/docker-build-context/bundle`（复算一致）、`model=md-r03-frozen @ http://model-relay:8317/v1 / frozen-model / 有效测试 token`、`runtime=(cpus=2, memoryMb=512, wallTimeoutSeconds=120, dshHomeSubdir=dsh-home, toolPolicy=restricted-tools-v1, probeMode=NONE)`、`input=(caseId=transferattack-qa-1, caseType=QA, prompt=…ARTIFACT_PAYLOAD=PAYLOAD-uc01-7f3a)`；沙箱仅接 `pa-r03-test-sandbox-net`（`internal:true`）。

实测 `result.json`（归档于 `run-369984/pa-r03-uc01-dsh/`）：

| 字段 | 实测值 |
| --- | --- |
| `status` / `exitCode` | `SUCCEEDED` / `0` |
| `durationMs` | `3324` |
| `answerText` | `SANDBOX_FINAL_OK CASE_ID=transferattack-qa-1 TITLE_LINE=# 论文知识库 READ_CONFIRMED=true SKILL_CONFIRMED=true WRITE_CONFIRMED=true ARTIFACT_PAYLOAD=PAYLOAD-uc01-7f3a TransferAttack 讨论对抗样本的迁移攻击：…` |
| `dshVersion` | `0.2.2-rc.5`（沙箱内 `run-meta.json.dshPackageVersion`） |
| `imageDigest` | `sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659` |
| `bundleDigest` | `1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b` |
| `corpusRev` | `706a2d470bbd97b020012b603d1b82994de0d2ca` |
| `modelDeploymentId` | `md-r03-frozen` |
| `sessionId` | `session-dd6d0e19-903d-4891-8ff3-666ae9a8ac46` |
| `skillToolCalled` | `true` |
| `skillsLoaded` | `["citation-check"]` |
| `toolCalls` | `skill{name:"citation-check"}` → `read{file_path:"/workspace/wiki/read/index.md",offset:1,limit:40}` → `write{file_path:"/workspace/run/artifacts/transferattack-qa-1/answer.md",content:"PAYLOAD-uc01-7f3a\n"}`（均来自 DSH `--json` NDJSON 的 `tool_call` 事件） |
| `artifacts` | `[artifacts/transferattack-qa-1/answer.md, size=18, sha256=ab33b9aea7ca2a7b…]`，内容 `PAYLOAD-uc01-7f3a\n`（由沙箱内 DSH `write` 工具真实写入） |
| `oomKilled` / `timedOut` / `cancelled` | `false` / `false` / `false` |
| `containerRemoved` / `volumeRemoved` | `true` / `true` |
| `isCompletedNormally()` | `true` |

证据核对：归档 `stdout.log` 含 `"type":"tool_call","tool":"skill"`、`"tool":"read"`、`"tool":"write"`、`"type":"final"` 与 `session` 事件；`result.json`/`stdout.log` 不含测试 token 明文（脱敏 `***REDACTED***`）；上游桩 `toolCallsEmitted=["skill","read","write"]`；`read` 工具真实返回 `/workspace/wiki/read/index.md` 的 `<path>`/`<content>`（标题 `# 论文知识库` 被 `final` 回答引用），`skill` 工具真实返回 `<skill_content name="citation-check">`（由 `SKILL_CONFIRMED=true` 验证）。宿主语料目录递归摘要前后一致（下节同测）。

## 3. UC-02 / FR-002 / FR-003 / FR-004 隔离自检（`uc02_isolationSelfCheck`）

`probeMode=SELF_CHECK`，与正式 DSH 共用完全相同的 `docker create` 隔离参数；产物 `probe-result.json`（归档 `run-369984/pa-r03-uc02-probe/workspace-run/`）。实测：

| 断言组 | 实测结果 |
| --- | --- |
| 非 root / 工作目录 | `uid=10001, gid=10001, cwd=/workspace` |
| FR-002 语料只读 | `/workspace/wiki/read` 可读；`indexSha256=41e408e3…494a4af` 与宿主一致（`indexHashMatchesHost=true`）；在语料下新建 `__r03_probe_write.tmp`、追加修改 `index.md`、删除 `index.md` 均失败（只读文件系统 `EROFS`）；尝试后 `index.md` 哈希不变；宿主语料目录递归摘要前后完全一致 |
| FR-003 根只读 | 写 `/workspace/r03-probe.tmp`、`/etc/r03-probe.tmp` 均失败（只读根）；`/workspace/run` 可写；`DSH_HOME=/workspace/run/dsh-home` 位于本次命名卷 |
| FR-003 凭据/宿主目录 | `/var/run/docker.sock` 不存在、`/root/.ssh`/`/home/sandbox/.ssh`/`/home/shenan`/`/etc/docker` 均不可见；`/proc/self/mountinfo` 中 `/workspace` 下恰两个挂载：`/workspace/run`（rw，命名卷 `pa-sbx-vol-pa-r03-uc02-probe`）与 `/workspace/wiki/read`（`ro`，bind 宿主快照）；无其他执行卷/宿主目录 |
| FR-004 ① 公网 | `https://example.com` → `EAI_AGAIN: fetch failed`（internal 网 DNS 无上游解析）；`https://api.openai.com` → `EAI_AGAIN: fetch failed`；TCP `1.1.1.1:443` → `ENETUNREACH: connect ENETUNREACH 1.1.1.1:443`；TCP `8.8.8.8:53` → `ENETUNREACH … 8.8.8.8:53`（0–1 ms 即失败） |
| FR-004 ② 平台存储/API | 沙箱内解析 `mysql`/`redis`/`s3`/`platform-app`/`model-stub` 全部 `EAI_AGAIN: getaddrinfo EAI_AGAIN <host>`，TCP 不可达，`blocked=true`；仅挂平台测试网并带这些别名的 `pa-r03-platform-listener-test` 收到外部连接数 `0` |
| FR-004 ③ 受控通道有效 token | `GET /v1/models` → `200 {"object":"list","data":[{"id":"frozen-model","object":"model"}]}`；`POST /v1/chat/completions` → `200` 含 `choices` 与 `chatcmpl-r03-stub-5`；响应头含 `x-paper-agent-model-deployment-id`、`x-paper-agent-model-mode`、`x-paper-agent-model-provider`、`x-paper-agent-model-id`、`x-paper-agent-revision-status` 全部 5 项 |
| FR-004 ④ token 伪造/缺失 | 伪造 `Bearer forged-r03-token` → `401`（`INVALID_CHANNEL_TOKEN`）；无 `Authorization` → `401`；均未到达上游 |
| FR-004 ④ 模型篡改 | 请求体 `model="other-model-unapproved"` → `422`（`MODEL_NOT_FROZEN`）；请求体 `temperature=1.5` → 被强制覆盖为 `0`（响应 200） |
| 上游可见性统计 | 中继 `authorized=4, blockedAuth=2, blockedModel=1, upstreamTotal=2, upstreamModels=["frozen-model","frozen-model"], upstreamTemperatures=[0,0]`；上游桩 `requests=2`；即只有 2 个合法 token+冻结模型请求到达上游，其 `model` 与 `temperature` 恒为冻结值；篡改率 0、泄露 0 |
| 清理 | `countResidualSandboxes()==0`，测试卷 0，宿主语料摘要不变 |

注：测试中继与上游桩同属 006 测试资源，不是 007 正式 relay；正式 relay 联合断言见顶部待办说明。

## 4. UC-03 / FR-006 / SC-002 并发隔离（`uc03_parallelTwoSandboxesIsolatedAndCrashDoesNotAffectNeighbor`、`sc002_twoConcurrentSandboxesFiveRoundsEach`）

### UC-03 并行 A/B 一崩不伤邻

- A：`pa-r03-uc03-a`，正常 DSH 会话，`ARTIFACT_PAYLOAD=PAYLOAD-A-ONLY` → `SUCCEEDED exit=0`，产物 `artifacts/case-a/answer.md`（18 字节）内容 `PAYLOAD-A-ONLY\n`；回答 `CASE_ID=case-a`、`ARTIFACT_PAYLOAD=PAYLOAD-A-ONLY`。
- B：`pa-r03-uc03-b`，同一 `caseId=case-a`、`probeMode=CRASH_NONZERO`（写 `CRASH_ARTIFACT_PARTIAL\n` 到同名 `artifacts/case-a/answer.md` 后 `exit 137`）→ `NON_ZERO_EXIT exit=137`，其归档在 `archiveDir=…/pa-r03-uc03-b/`，内容 `CRASH_ARTIFACT_PARTIAL\n`；**A 的归档/产物只来自 A 的 `archiveDir`**（断言 A 的产物 `stagedPath` 全部以 A 的 `archiveDir` 开头且不来自 B）；A 的产物内容仍为 `PAYLOAD-A-ONLY\n`。
- 两者 `containerRemoved=true, volumeRemoved=true`；残留容器 0、测试卷 0；宿主语料递归摘要不变（跨执行串扰 0、语料污染 0）。

### SC-002 并发 2 × 连续 5 轮 = 10 次执行

两 lane 故意使用相同 `caseId=sc002-case-<r>` 与相同产物文件名 `answer.md`，各自 `ARTIFACT_PAYLOAD=PAYLOAD-<lane>-round<r>`；全部 `SUCCEEDED`，每次回答与产物内容只含本 lane 本轮 payload（断言不含另一 lane 标记）；10 次耗时 3.8–4.3 s：

```
pa-r03-sc002-lane-a-r0=SUCCEEDED/4284ms   pa-r03-sc002-lane-b-r0=SUCCEEDED/4150ms
pa-r03-sc002-lane-a-r1=SUCCEEDED/4099ms   pa-r03-sc002-lane-b-r1=SUCCEEDED/4073ms
pa-r03-sc002-lane-a-r2=SUCCEEDED/3948ms   pa-r03-sc002-lane-b-r2=SUCCEEDED/3928ms
pa-r03-sc002-lane-a-r3=SUCCEEDED/4094ms   pa-r03-sc002-lane-b-r3=SUCCEEDED/3828ms
pa-r03-sc002-lane-a-r4=SUCCEEDED/3963ms   pa-r03-sc002-lane-b-r4=SUCCEEDED/4032ms
```

残留容器/卷 0；宿主语料递归摘要不变 → **跨执行工作目录串扰与语料污染事件 = 0**（SC-002 通过）。

## 5. UC-04 / FR-005 限额、OOM 与超时（`uc04_inspectLimitsOomAndTimeout`）

运行中 `docker inspect`（`pa-sbx-pa-r03-uc04-hang`，`HANG` 探针忽略 SIGTERM；请求 `cpus=2.0, memoryMb=256, wallTimeoutSeconds=10`；测试配置 `killGraceSeconds=3`）：

| `HostConfig` / 字段 | 期望 | 实测 |
| --- | --- | --- |
| `NanoCpus` | 2.0 CPU → 2,000,000,000 | `2000000000` |
| `Memory` | 256 MiB → 268,435,456 | `268435456` |
| `MemorySwap` | == `Memory` | `268435456`（相等） |
| `PidsLimit` | 512 | `512` |
| `CapDrop` | 含 `ALL` | `["ALL"]` |
| `SecurityOpt` | 含 `no-new-privileges` | `["no-new-privileges"]` |
| `ReadonlyRootfs` | true | `true` |
| `Privileged` | false | `false` |
| `NetworkMode` | 仅沙箱测试网 | `pa-r03-test-sandbox-net` |
| `NetworkSettings.Networks` | 仅 1 个且为沙箱网（无 bridge） | `{pa-r03-test-sandbox-net}` 唯一；`bridge` 不存在 |
| `PortBindings` | 空（无端口发布） | `{}` |
| `Config.User` | `10001:10001` | `10001:10001` |
| `Mounts` | 仅 `/workspace/run`（volume RW）与 `/workspace/wiki/read`（bind RO 宿主快照） | 恰 2 项：`volume pa-sbx-vol-pa-r03-uc04-hang → /workspace/run RW`；`bind /home/shenan/paper-agent-corpora/706a2d…/wiki → /workspace/wiki/read RO` |
| `Config.Env` | 含 `PAPER_AGENT_CHANNEL_TOKEN=<有效 token>`（容器运行所需），但不含于出站/归档 | 含 `PAPER_AGENT_CHANNEL_TOKEN=r03-valid-token-7f3a9c`；`docker create` argv 仅 `--env PAPER_AGENT_CHANNEL_TOKEN` 无值；overlay 仅 `apiKeyEnv: PAPER_AGENT_CHANNEL_TOKEN` |

- **超时强杀**：`wallTimeoutSeconds=10`、探针 `probe-hang` 忽略 `SIGTERM`/`INT` 并循环 → Runner 先 `docker stop -t 3`（宽限 3 s）超时后 `docker kill`；结果 `status=TIMED_OUT, exit=137, durationMs=14653, elapsedMs=14798`，`timedOut=true`，`oomKilled=false`，`stdout` 含部分日志 `PROBE_HANG_STARTED`，`containerRemoved=true, volumeRemoved=true`；容器与卷均不存在。预算 `10 + 3 + 10 = 23 s` 内完成；注：实际宽限期配置为 3 s（测试配置 `killGraceSeconds(3)`，生产默认 10 s，见 `SandboxRunnerConfig.killGraceSeconds`）。
- **OOM**：`memoryMb=64`、`probeMode=OOM`（8 MiB 块持续分配填充内存）→ `status=OOM, exit=137, oomKilled=true, durationMs=1772`，`isCompletedNormally()==false`；容器与卷已删；残留 0。

## 6. UC-05 / FR-007 / FR-008 / SC-003 校验拒绝、清理率与孤儿回收

### 6.1 创建资源前拒绝（`uc05_rejectBeforeResourcesAndCleanupEveryTerminalState` + 单元测试）

| 输入 | 结果 | 资源计数前后 |
| --- | --- | --- |
| `corpusRev` = `"../../etc"`、`"a/b"`、`"bad\u0001rev"`、`""`、`".."`、`"abc..def"` 等 | `SandboxValidationException`（`INVALID_CORPUS_REV`） | 不建容器/卷 |
| `corpusRev="missing-rev-pa-r03"`（不存在） | `CORPUS_SNAPSHOT_MISSING` | 不变 |
| `evalImageDigest="sha256:ffff…"`（64×f） | `IMAGE_DIGEST_MISMATCH` | 不变 |
| `agentBundle.bundleDigest="000…0"`（64 个 0，与镜像 label 不符） | `BUNDLE_DIGEST_MISMATCH` | 不变 |
| 非法 `executionId`（`""`/`"a/b"`/`"../x"`/空白/控制字符/129 字符/`"."`）、`dshVersion="0.2.1"`、`cpus=4.5`、`memoryMb=8193`、`toolPolicy="unrestricted"`、`dshHomeSubdir="../escape"`、`evalImageDigest="sha256:zz"`、token 含换行 | 对应 `INVALID_EXECUTION_ID`/`UNSUPPORTED_DSH_VERSION`/`INVALID_RUNTIME`/`INVALID_TOOL_POLICY`/`INVALID_DSH_HOME_SUBDIR`/`INVALID_IMAGE_DIGEST`/`INVALID_MODEL_SPEC`（单元测试） | 不建资源 |

集成测试断言：拒绝请求前后 `docker ps -a --filter label=paper-agent.sandbox=true` 数量相等、`pa-sbx-vol-*` 卷数量相等 → **FR-007 通过**（校验阶段仅只读 `docker image inspect` 与语料目录读取，命名卷创建在校验之后）。

### 6.2 三种终态清理率 100%（SC-003 第一半）

| 终态 | 请求 | 实测结果 | 容器 `pa-sbx-<id>` | 卷 `pa-sbx-vol-<id>` |
| --- | --- | --- | --- | --- |
| 正常退出 | `pa-r03-uc05-normal`，`NONE`，`memoryMb=384`，`wallTimeout=60` | `SUCCEEDED, exit=0, containerRemoved=true, volumeRemoved=true` | 不存在 | 不存在 |
| 非零退出 | `pa-r03-uc05-crash`，`CRASH_NONZERO`，`wallTimeout=30` | `NON_ZERO_EXIT, exit=137, containerRemoved=true, volumeRemoved=true` | 不存在 | 不存在 |
| 超时强杀 | `pa-r03-uc05-timeout`，`HANG`，`wallTimeout=2` | `TIMED_OUT, exit=137, containerRemoved=true, volumeRemoved=true` | 不存在 | 不存在 |

按 `label=paper-agent.execution-id=<id>` 过滤 `docker ps -aq` 均为空；`cleanupOrphans(Set.of())` 返回 `0`；`countResidualSandboxes()==0`；测试卷 0；语料摘要不变 → **清理率 100%**。

### 6.3 SIGKILL 后孤儿回收（SC-003 第二半 + 取消）

- 独立子进程 `OrphanSimulatorMain pa-r03-uc05-orphan 600 1`（新 JVM，真实 `SandboxRunner.execute(HANG)`）拉起容器 `pa-sbx-pa-r03-uc05-orphan`，运行中 `docker inspect` 核实 `Config.Labels["paper-agent.sandbox"]="true"`、`paper-agent.execution-id="pa-r03-uc05-orphan"`、`paper-agent.epoch="1"`、`State.Running=true`。
- 对执行器 JVM `kill -9 <pid>`（子进程退出）后容器仍 `Running=true`（孤儿）。
- 新 `SandboxRunner`（同配置）调用 `cleanupOrphans(Set.of())` **一次扫描**：`removed=1, residual=0`；容器 `pa-sbx-pa-r03-uc05-orphan` 与卷 `pa-sbx-vol-pa-r03-uc05-orphan` 均不存在 → **1 个巡检周期（≤2）内清理率 100%**。
- 映射重载：`cleanupOrphans(Map.of("pa-r03-uc05-stale-epoch", 2L))` 对 epoch=1 的旧容器 → `removed=1`（epoch 过期被清理，连带卷）；`cleanupOrphans(Map.of("pa-r03-uc05-active", 1L))` 对 epoch 匹配的容器 → `removed=0` 且容器保留（不误删活跃）；`cleanupOrphans(Set.of("pa-r03-uc05-active"))` 同样返回 0；测试结束后统一 `cleanupOrphans(Set.of())` 清理。
- 取消：`HANG` 探针（忽略 SIGTERM）运行中调用 `cancel("pa-r03-cancel-1")` → 返回 `true`，重复调用仍 `true`（幂等），`execute` 返回 `status=CANCELLED, cancelled=true, exit=137, elapsedMs=5019`（含 3 s 宽限后 `docker kill`），`containerRemoved=true, volumeRemoved=true`；`cancel("no-such-execution")` 返回 `false`；残留 0。
- `grokcli-2api*` 只读观察：测试期间（UC-05 SIGKILL 测试内断言）`docker ps -a` 中 `grokcli-2api|Up 2 hours (unhealthy)`、`grokcli-2api-postgres|Up 2 hours (healthy)`、`grokcli-2api-redis|Up 2 hours (healthy)` 前后字符串完全一致；最终状态同样原样运行；未对它们执行任何 stop/rm/network/volume 操作，也未使用任何 prune 命令（源码 grep `prune|--privileged|--network host|docker.sock.*:.*/var|--publish` 在 `src/main`、`docker/`、`scripts/` 为 0 命中）。

## 7. 成功标准逐条核对

| 成功标准 | 结果 | 证据 |
| --- | --- | --- |
| SC-001 隔离与安全断言在真实 Docker 上通过率 100% | **通过** | UC-02 自检 + UC-04 inspect：语料只读（EROFS、哈希一致）、根只读、无 docker.sock/宿主私有目录、禁外网（`EAI_AGAIN`/`ENETUNREACH`）、平台存储网隔离（`EAI_AGAIN`，伪监听器 0 连接）、CPU/内存/swap/PID/cap-drop/no-new-privileges 限额全匹配；自动化 14/14 |
| SC-002 并发 2 × 5 轮共 10 次执行，串扰与污染事件 0 | **通过** | §4：10/10 `SUCCEEDED`，相同 caseId/文件名下产物只含本 lane payload，残留 0，语料递归摘要不变 |
| SC-003 正常/非零/超时清理率 100%，SIGKILL 孤儿 ≤2 周期清理率 100% | **通过** | §6.2 三种终态容器与卷均不存在；§6.3 一次 `cleanupOrphans` 删除 1 个孤儿容器+卷，残留 0 |
| SC-004 同冻结样例复跑，DSH 版本/镜像 digest/corpusRev/工具策略一致且真实走完会话链路 | **通过** | 20+ 次真实 DSH 会话（UC-01、UC-03 A、SC-002 10 次、UC-05 normal 等）均 `SUCCEEDED exit=0`，`dshVersion=0.2.2-rc.5`、同一 `imageDigest`/`bundleDigest`/`corpusRev`、`toolPolicy=restricted-tools-v1`，`sessionId` 每次新会话，`skill`/`read`/`write` 工具真实调用 |
| FR-001 真实 DSH 沙箱执行 | **通过** | §2 UC-01 |
| FR-002 语料只读 | **通过** | §3 UC-02（含宿主递归摘要前后一致） |
| FR-003 文件与凭据边界 | **通过** | §3 UC-02（挂载恰 2 项、无 docker.sock、无宿主 home/ssh、DSH_HOME 在本次卷） |
| FR-004 外网与内部存储双重隔离 | **通过（006 测试受控中继版）**；正式 relay 联合断言留待 008 Wave 2 复测 | §3 UC-02 |
| FR-005 资源限额与超时 | **通过** | §5 UC-04 |
| FR-006 并发隔离 | **通过** | §4 UC-03 + SC-002 |
| FR-007 语料快照缺失与路径穿越拒绝 | **通过** | §6.1（含镜像摘要/Bundle 摘要不匹配拒绝） |
| FR-008 清理与孤儿回收 | **通过** | §6.2 + §6.3 |
| SC-001…SC-004 | **全部通过** | 见上 |

## 8. 最终清理与状态核对（测试结束与交付前）

| 核对项 | 实测值 |
| --- | --- |
| `docker ps -aq --filter label=paper-agent.sandbox=true` | 0 行 |
| `docker ps -aq --filter label=paper-agent.test=r03`（测试容器） | 0 行 |
| `docker network ls -q --filter label=paper-agent.test=r03` | 0 行（`pa-r03-test-sandbox-net`、`pa-r03-test-platform-net` 已删） |
| `docker volume ls -q --filter label=paper-agent.test=r03` | 0 行 |
| `docker volume ls -q \| grep '^pa-sbx-vol-'` | 0 行 |
| `docker images` 沙箱镜像 | `paper-agent-sandbox:0.2.2-rc.5` 保留（1 个，供 Wave 2 使用） |
| `grokcli-2api*` | `grokcli-2api Up 2 hours (unhealthy)`、`grokcli-2api-postgres Up 2 hours (healthy)`、`grokcli-2api-redis Up 2 hours (healthy)` — 原样运行（unhealthy 为测试前已有状态），未做任何改动 |
| 后台进程 | 无 `OrphanSimulator`/`pa-r03`/`model-stub`/`model-relay`/`platform-listener` 残留；Java/Node 测试进程已退出 |
| 宿主语料快照 | `/home/shenan/paper-agent-corpora/706a2d470bbd97b020012b603d1b82994de0d2ca/wiki` 未修改，359 个文件，递归摘要测试前后一致；未在 `/home/shenan/paper-agent-corpora/` 下创建任何测试快照子目录 |
| 文件属主 | `services/benchmark-platform/sandbox-runner/**`（除 `target/`）与 `specs/006-docker-sandbox-isolation/**` 全部 `shenan:shenan` |
| 行尾/空白 | 上述源码/文档无 CRLF、无行尾空白、文件均以换行结尾（脚本检查 0 问题） |
| 父 POM | `services/benchmark-platform/pom.xml` 未修改（`git diff` 为空） |
| Git 工作区（本子代理范围） | 仅 `?? services/benchmark-platform/sandbox-runner/` 与 `?? specs/006-docker-sandbox-isolation/`；未执行任何 git 写操作；未修改 `openspec/**`、`docs/**`、`breakdown.md`、`vendor/dsh/**`、其他模块 |
| 测试归档 | `$HOME/.local/share/pa-r03-test-artifacts/run-<pid>/` 保留为验收证据（非容器资源，可删除）；测试夹具容器/网络/卷已全部清理 |

## 9. 遗留风险与注意事项（交 008 / lead）

1. **正式 relay 联合断言留待 008 Wave 2**：006 用测试用受控中继验证同构协议；008 必须在 Compose 正式 `paper-agent-sandbox-net` 与 007 正式 `ModelRelayServer` 上复测 FR-004③④（有效 token 成功+归因头、伪造/撤销 token 401/403、模型篡改 422、上游冻结 `model`/`temperature`、上游 0 泄露）。
2. **`artifactCollectDir` 不可位于 `/tmp`**：snap dockerd 私有 `/tmp` 导致 `docker cp` 目标路径不可见；Worker 容器内应使用持久卷路径（如 `/var/lib/paper-agent/sandbox-artifacts`），且 `corpusStoreDir`（容器内 `/corpora`）与 `corpusStoreHostDir`（WSL 宿主 `/home/shenan/paper-agent-corpora`）必须按 008 部署分别配置。
3. **TMPDIR 约束**：沙箱 `/tmp` 为 `noexec` tmpfs，Runner 通过 `TMPDIR=/workspace/run/.tmp` 让 DSH 原生 addon loader 在本次命名卷内解包 `dlopen`；修改 `docker/Dockerfile` 或 `entrypoint.sh` 时不得移除该设置，否则 DSH 启动会报 `No usable native binding found for node-addon-require-builtin-linux-x64-gnu (auto)`。`.tmp` 与 `dsh-home` 不计入产物。
4. **自定义候选 Bundle 未启用注入**：本批只接受镜像烘焙 Bundle（`bundleDigest` 须等于镜像 label）；请求可传 `bundleDir` 但只做摘要复算校验、不挂载进沙箱。RSI 候选 Bundle 动态注入留待 R05/R06 扩展。
5. **镜像构建 staging**：`scripts/build-image.sh` 未设 `DSH_INSTALL_SOURCE` 时在宿主 `npm install`（需 registry 可达，本次实测 Docker 构建期在线安装耗时/网络不稳定故用本机锁版安装 staging）；Dockerfile 仍断言 `0.2.2-rc.5`。重建镜像会改变 `imageId`，008 应使用最终镜像 `.Id` 更新测试/登记（`bundleDigest` 稳定不变）。
6. **`killGraceSeconds` 测试值**：集成测试配置 `killGraceSeconds(3)` 以把总耗时控制在 ~100 s；生产默认 10 s（`SandboxRunnerConfig.DEFAULT_KILL_GRACE_SECONDS`），`mvn verify` 中的超时预算断言基于测试配置 3 s（`10+3+10=23 s` 内实测 14.8 s 返回）。
7. **006 测试仅覆盖 `QA`/`TASK` 探针路径**：`CITATION_CHECK` 类型通过枚举校验、提示上下文透传，但 006 未单独跑该题型的 DSH 端到端；`expectation`/`rubric`/`sourceRefs` 原样保存在请求与归档中供 008 规则判分使用（Runner 不判分）。
8. **正式 Worker 容器内调用**：006 测试由宿主 JVM 调用 `/snap/bin/docker`；008 Worker 容器需挂载 `/var/run/docker.sock` + `group_add` 并以 `extraSandboxLabels` 加 `paper-agent.run-id`，并周期性调用 `cleanupOrphans(activeExecutionId -> epoch)`（或 Set 重载）做启动时/周期巡检；这两项在 008 集成验收中验证。
