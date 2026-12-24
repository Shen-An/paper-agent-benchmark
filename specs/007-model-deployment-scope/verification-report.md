# Verification Report · 007 模型部署可比作用域与受控模型通道

日期 2026-12-24。工作目录 `/home/shenan/github/paper-agent-benchmark`（WSL Ubuntu-24.04，分支 `feature/shenan`），工具链 `source /home/shenan/.local/tools/env.sh`（JDK 21.0.13、Maven 3.9.16、Node v24.22.1）。

## Wave 1：`model-channel` 独立核心模块（已完成）

- 命令：`flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f services/benchmark-platform/model-channel/pom.xml verify` 及 `clean verify`
- 结果：BUILD SUCCESS，8 个测试类 / 35 个测试方法，0 failures / 0 errors / 0 skipped；产出 `target/model-channel-0.1.0-SNAPSHOT.jar`。
- 覆盖：`CanonicalJson`、`ModelFingerprint`（PINNED/UNPINNED 非空 64 hex、参数差异）、`ModelEndpointValidator`（精确白名单、SSRF/userinfo/非 HTTP 拒绝）、`RuntimeProfileSupport`（规范化/digest/限额/评分器版本）、`ComparisonScopeSupport`、真实 `HttpServer` 上的 `LocalEndpointModelPort`、`ChannelTokenRegistry`、`ModelRelayServer`（非流式、SSE+usage、SSE `tool_calls`、鉴权/篡改/撤销/上游故障）。

## Wave 1.5：真实 DSH `0.2.2-rc.5` 联测（已完成）

**目的**：用真实 DSH `pi-ai`（`openai-completions` SSE 客户端）验证 `ModelRelayServer.writeSse` 合成的 SSE 流（多块 `tool_calls` delta、`finish_reason="tool_calls"`、`choices: []` usage 块、`data: [DONE]`）可被真实客户端解析并驱动本地工具执行，同时验证上游故障时快速失败。

**环境事实**：
- Node：`/home/shenan/.nvm/versions/node/v24.22.1/bin/node`
- DSH：`/home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js`（`0.2.2-rc.5`）
- overlay 基于 `/home/shenan/.local/share/pa-agent-handoff/sandbox-overlay-reference.yml`，仅替换 `baseURL` 为本机随机端口 relay 地址、`customSkillDirs` 指向仓库 `services/agents/paper-agent/.dsh/skills`、`paper-instructions` 指向已验证插件目录；保留 `retryPolicy.maxRetries: 0` 与禁 bash/web/遥测配置。
- 执行方式：`[node, dshBinJs, "--profile", "headless", "--patch", overlayPath, "--approval-policy", "never", "-"]`，`cwd` 为 `@TempDir` 工作目录，`DSH_HOME` 为全新 `@TempDir/dsh-home-a|b`，`PAPER_AGENT_CHANNEL_TOKEN` 由 `ChannelTokenRegistry.issue` 签发（ttl 5 min、upstreamTimeout 20 s），`DSH_TELEMETRY_MODE=OFF`，stdin 传题面并关闭。
- 无持久 DSH 安装的机器由 `Assumptions.assumeTrue` 自动跳过，不影响纯单元测试。

### 场景 A：两轮流式 `tool_calls` 真实驱动 `read` 工具
- 上游桩：`127.0.0.1` 随机端口，处理 `POST /v1/chat/completions` 且只接收 `stream:false` 非流式 JSON；从 `request.tools` 动态匹配 `read`（忽略大小写）及其 JSON Schema 必填参数名（`file_path`）构造工具参数，无需猜测参数名。
- 第一轮返回 `content:null` + `tool_calls:[{"id":"call_read_1","type":"function","function":{"name":"read","arguments":"{\"file_path\":\"<wiki_note.md 绝对路径>\"}"}}]` + `finish_reason:"tool_calls"`；第二轮收到 `role:"tool"` 消息后返回最终文本。
- **实测结果**：
  - DSH 退出码 `0`，stdout：`FINAL_SANDBOX_ANSWER: 已核对证据 TRANSFER_ATTACK_EVIDENCE_7788`
  - 上游收到 **2 次**补全请求；每次均为 `model="frozen-model"`、`temperature=0`、`stream=false`
  - 真实 `read` 工具读到的 `role:"tool"` 内容包含唯一标记 `TRANSFER_ATTACK_EVIDENCE_7788`
  - `ChannelUsage[calls=2, errorCount=0, promptTokens=90, completionTokens=32, totalTokens=122, lastErrorCode=null]`
  - 错误 token 请求 relay 返回 `401` 且上游计数不变；`registry.revoke(token)` 后旧 token 再请求返回 `401`，上游计数仍为 2
- **结论**：DSH `pi-ai` 完全兼容本 relay 合成的 SSE `tool_calls` 多块 delta、`finish_reason`、`usage` 与 `[DONE]`；**无需修改 `ModelRelayServer` 的 SSE 合成逻辑**。

### 场景 B：上游 HTTP 500 快速失败、无假答案、记录上游失败
- 上游桩恒返回 HTTP 500，body 含伪装回答文本 `FAKE_500_ANSWER_SHOULD_NEVER_APPEAR`。
- **实测结果**：
  - DSH 在 **1 秒**内结束，退出码 `1`（非 0），stdout 为空且不含假回答文本
  - stderr：`dsh: SERVER: 502: {"message":"模型上游返回 HTTP 500","type":"upstream_error","code":"MODEL_UPSTREAM_HTTP_ERROR"}`（不含上游正文或凭据）
  - 上游收到 1 次请求；`registry.usageByExecutionId("dsh-exec-b")` = `ChannelUsage[calls=0, errorCount=1, promptTokens=0, completionTokens=0, totalTokens=0, lastErrorCode=MODEL_UPSTREAM_HTTP_ERROR]`
- **结论**：`errorCount` 精确计入上游失败，可供 008 判 `INFRA_ERROR`。已在 `ChannelUsage` record Javadoc 与 `contracts/model-channel-api.md` 明确 `errorCount` 仅统计上游调用失败（鉴权 401 / 模型名篡改 422 不计入）。

### 稳定性复验
- `flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -f services/benchmark-platform/model-channel/pom.xml clean verify` 连跑 2 次：均 BUILD SUCCESS，**9 个测试类 / 37 个测试方法，0 failures / 0 errors / 0 skipped**，耗时 7.892 s / 7.732 s（DSH 集成测试 3.017 s / 3.134 s）。

## 尚未执行 / Wave 2a 待办

`platform-app` 侧的 **Part B（FR-001、FR-002、FR-007 的 REST 层与 UC-01）尚未执行、待 Wave 2a**：包括父 POM 登记 `model-channel` 模块（执行前先检查 lead/005b 是否已加）、`platform-app/pom.xml` 依赖、`application.yml` 白名单配置、`ModelDeploymentService`/`Controller` 三枚举与 `UNPINNED` 非空指纹与 `baseUrl` 白名单校验、`requireUsableForRun`、`PlatformApiTest` 旧断言修正与 `ModelDeploymentScopeApiTest` 新增，以及 `mvn -f services/benchmark-platform/pom.xml verify`。本轮严格未修改 `platform-app/**`、父 `pom.xml`、`db/**`、`deploy/**`。

## Wave 2a 隔离副本预演（尚未应用到主工作区）

日期 2026-12-24。**本轮严格未修改真实仓库 `platform-app/**`、父 `pom.xml`、`db/**`、`deploy/**`**；全部 Part B 代码与测试在隔离副本 `/home/shenan/.cache/pa-007-preview` 中完成并验证。

- **Task A**：`org.paperagent:model-channel:0.1.0-SNAPSHOT` 已 install 到 `~/.m2/repository`（51,952 字节 jar）。由于 Maven Central 当时临时返回 403，安装使用临时镜像 settings `/home/shenan/.cache/pa-007-maven-mirror-settings.xml`（`<mirror><id>central</id><url>https://maven.aliyun.com/repository/public</url></mirror>`，仅 `-s` 传入，未修改全局 `~/.m2/settings.xml`）；同时 `mvn -N install` 安装了父 POM `org.paperagent:benchmark-platform:0.1.0-SNAPSHOT` 以便隔离预览从本地 `.m2` 解析依赖。
- **隔离副本布局**：`/home/shenan/.cache/pa-007-preview/services/benchmark-platform/platform-app`（排除 `target`）+ `services/benchmark-platform/pom.xml` + `db/schema`（保持 `${project.basedir}/../../../db/schema` 层级）。
- **预演命令**：`cd /home/shenan/.cache/pa-007-preview && flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s /home/shenan/.cache/pa-007-maven-mirror-settings.xml -f services/benchmark-platform/platform-app/pom.xml clean verify`
- **结果**：BUILD SUCCESS，**4 个测试类 / 16 个测试方法，0 failures / 0 errors / 0 skipped**，耗时 7.411 s：
  - `SchemaContractTest` 2、`BenchmarkCaseSuiteApiTest` 4、`PlatformApiTest` 4（旧夹具适配后全部通过）、新增 `ModelDeploymentScopeApiTest` 6（UC-01 完整流程、PINNED 指纹与防伪造、非法端点 422、幂等重复 409 与不可变、鉴权 401/403、网关前缀 404、`requireUsableForCloudRun` 准入）。
- **预演中修正的旧测试断言**（`PlatformApiTest.java` 仅 2 处）：
  1. 第 71 行 `createsImmutableModelDeploymentSnapshotWithUnpinnedRisk` 夹具 `endpointPolicy` 从 `{"loopback":true}` 改为 `{"loopback":true,"baseUrl":"http://127.0.0.1:11434/v1"}`：新契约要求 `LOCAL_ENDPOINT` 必须提供合法 `baseUrl`（否则 `422 INVALID_MODEL_DEPLOYMENT`）。
  2. 第 80 行 `$.modelFingerprint` 从 `doesNotExist()` 改为 `matchesPattern("[0-9a-f]{64}")`：新契约要求 `UNPINNED` 也有非空 64 位配置指纹；安全/409/404/鉴权断言全部保留未放松。
- **预演发现并修复的 3 个集成风险**（已体现在预览代码和 `contracts/model-deployment-api.md`）：
  1. Jackson 3 无类型 `Object` 字段与 H2 `JSON` 列双编码：`ModelDeploymentService` 统一用 `toJsonNode` 归一化为 `JsonNode`；`ModelDeploymentRepository` 按数据库方言对 H2 使用 `? FORMAT JSON`、MySQL 使用 `?`，避免 `parameters`/`endpointPolicy` 被存成 JSON 字符串标量。
  2. Boot 4 `NoResourceFoundException` 被 `GlobalExceptionHandler` 兜底成 500：新增精确 handler 映射为 `404 NOT_FOUND`，确保 `/api/v1/model-gateway/**` 保持 404（SC-004）。
  3. `ModelChannelException` 全量在 service 层转为 `ApiException`，避免漏到 controller 变成 500。
- **可重放脚本**：`specs/007-model-deployment-scope/scripts-wave2a/apply_part_b.py`（`--check` 干跑已通过：5 个基础 SHA-256 守卫、pom/yml/父 POM 非破坏性片段插入、GlobalExceptionHandler 与 PlatformApiTest 精确片段替换、4 个预览文件复制）。待 impl-005b 完成后由 impl-007 执行正式应用并跑 `mvn -f services/benchmark-platform/pom.xml verify`。

## 真实 Docker 双网模型通道联测（Wave 1.5 补充，007 UC-02 网络部分）

日期 2026-12-24，临时工作目录 `/home/shenan/.cache/pa-007-relay-docker-test/`。复刻正式拓扑：
- `pa-007-test-sandbox-net`：`docker network create --internal --label paper-agent.test=007-relay`（`Internal=true`），仅接沙箱自检容器与双网中继在 `sandbox-net` 上的别名 `model-relay`。
- `pa-007-test-upstream-net`：普通 bridge 网络，接上游 `model-stub`（容器名/别名 `model-stub`，`18099`）与双网中继 `pa-007-test-relay`。
- `pa-007-test-relay`：先 `docker create --network pa-007-test-upstream-net`，再 `docker network connect --alias model-relay pa-007-test-sandbox-net`，然后 `docker start`；`eclipse-temurin:21-jre` 运行 `RelayDockerMain`，挂载 `model-channel/target/classes`、`/app`（编译后的启动器）、`/m2:ro`（`dependency:build-classpath` 生成 classpath 并把 `/home/shenan/.m2/repository` 替换为 `/m2`）、`/shared`（签发 43 字符 token）。`ModelSnapshot` 为 `LOCAL_ENDPOINT` / `UNPINNED` / `frozen-model` / `temperature=0` / `baseUrl=http://model-stub:18099/v1`，`allowedHosts=Set.of("model-stub")`，`LocalEndpointModelPort(Set.of("model-stub"), 20s)`。
- 网络核实：`model-stub` 仅在 `pa-007-test-upstream-net`；`pa-007-test-relay` 同时接两网且 `sandbox-net` 别名为 `model-relay`；`sandbox-net` `Internal=true`。

### 实测结果（沙箱容器只接 `pa-007-test-sandbox-net`，共 7 项断言全通过）
| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 有效 token，`temperature=1.5` 篡改 | PASS | `200`，上游回显 `UPSTREAM_OK model=frozen-model temp=0 stream=false`；响应头 `X-Paper-Agent-Model-Deployment-Id=md-docker-1`、`X-Paper-Agent-Revision-Status=UNPINNED` |
| `model="other-model"` 篡改 | PASS | `422 MODEL_LOCK_VIOLATION`，上游 `/__count` 未增加 |
| 无 token / 伪造 token | PASS | 均 `401`，上游计数未增加 |
| 沙箱直连 `http://model-stub:18099/v1/chat/completions` | PASS（被拦） | `fetch` 抛 `EAI_AGAIN`（DNS 不可达，沙箱够不到上游网） |
| 沙箱直连公网 `https://example.com` | PASS（被拦） | `fetch` 抛 `EAI_AGAIN`（`internal: true` 断外网） |
| **L2 观察**：沙箱访问中继容器其他端口 `http://model-relay:18319/revoke?token=invalid` | 连通 | 返回 `200 {"revoked":true}`；见下方安全结论 |
| 上游网控制端撤销 token 后旧 token 再请求 relay | PASS | `401`；上游 `/__count` 在撤销前后均为 `1`（delta=0） |

上游计数观察：沙箱检查前 `0`，检查后 `1`（仅有效 token 那一次真正到达上游，篡改/鉴权拦截 0 次），撤销后再请求仍为 `1`。

### 重要安全结论（对 008 Worker 配置）
沙箱容器与 Worker/relay 同接 `paper-agent-sandbox-net` 时，**二层网络可达 Worker 在该网络上的任意监听端口**（本次沙箱成功访问了测试控制端口 `18319`）。因此正式 008 Worker 容器**绝不能**在 `0.0.0.0` 或 `sandbox-net` 网卡上暴露 `ModelRelayServer` 8317 之外的任何服务端口（如 Worker 内部 HTTP 接口、管理端口、JMX、调试端口）；Worker 内部协作接口应只监听 `paper-agent-platform-net`，relay 仅监听 `8317`，且 sandbox-net 上不做任何端口发布。

### 清理确认
已 `docker rm -f pa-007-test-relay pa-007-test-stub` 并 `docker network rm pa-007-test-sandbox-net pa-007-test-upstream-net`；`pa-007-test-*` 容器与网络残留均为 `NONE`；`grokcli-2api`、`grokcli-2api-postgres`、`grokcli-2api-redis` 容器状态与测试前一致（未受影响）。

## Wave 2a 正式合并与全反应堆/真实 MySQL 验收（已完成）

日期 2026-12-24，合并前备份 `/home/shenan/.cache/pa-007-backup-before-wave2a/`（005 当前 `platform-app/src`、`platform-app/pom.xml`、父 `pom.xml`）。

### 与 005 的交叉点处理
- **100% 保留 005 改动**：`platform-app/pom.xml` 的 `spring-boot-starter-data-redis` / AWS SDK `bom`+`s3`+`url-connection-client` / `<aws.sdk.version>`；`application.yml` 与 `application-test.yml` 中 Redis/S3/corpus/health 配置；`GlobalExceptionHandler` 中 005 的 `DuplicateKeyException`（409）、`HttpMessageNotReadableException`（422）、`MethodArgumentTypeMismatchException`/`MissingServletRequestParameterException`（422）处理器全部保留。仅以精确片段插入新增 `<artifactId>model-channel</artifactId>` 依赖、`paper-agent.model.allowed-hosts: "${PAPER_AGENT_MODEL_ALLOWED_HOSTS:model-stub}"` 和 `NoResourceFoundException → 404 NOT_FOUND` 处理器；核对 `@ExceptionHandler` 异常类列表无重复映射（共 6 个映射，全部唯一），`ErrorMappingTest` 4/4 通过。
- **父 POM**：lead 已加 `<module>model-channel</module>` 与 `<module>sandbox-runner</module>`，未改动 `<modules>` 顺序。
- **复制自预览的 4 个文件**：`ModelDeploymentService.java`、`ModelDeploymentController.java`、`ModelDeploymentRepository.java`（按 DB dialect 对 H2 用 `? FORMAT JSON`、MySQL 用普通 `?` 绑定，真实 MySQL 8.4 已验证）、新增 `ModelDeploymentScopeApiTest.java`。
- **旧测试严格化（非放宽）**：
  - `PlatformApiTest` 第 71 行补合法 `baseUrl`、第 80 行 `UNPINNED` 指纹改为 64 hex 断言；
  - 005 的 `MySql84IntegrationTest` 第 253/261 行把「`UNPINNED` 指纹为 null」改为「响应与 DB `fingerprint` 列均匹配 `[0-9a-f]{64}`」（007 FR-002 要求）。
- **Compose 镜像构建支持**：`services/benchmark-platform/platform-app/Dockerfile` 增加 `mvn -N install` 父 POM、`model-channel` 依赖 go-offline + `install -DskipTests` 层；仓库根 `.dockerignore` 移除对 `services/benchmark-platform/model-channel` 的排除，`deploy/**` 未改动。

### 全反应堆构建结果
命令：`source /home/shenan/.local/tools/env.sh && flock -w 1800 /tmp/pa-mvn-global.lock mvn -B -s deploy/compose/maven-settings.xml -f services/benchmark-platform/pom.xml verify` → **BUILD SUCCESS**，总耗时 02:07 min。
| 模块 | 测试数 | 结果 |
| --- | --- | --- |
| `model-channel` | 37（9 类，含真实 DSH 0.2.2-rc.5 联测 2 项） | 0 failure / 0 error / 0 skipped |
| `platform-app` | 33（含 1 skipped `H2SampleExportTest`；005 `MySql84IntegrationTest` 1、`S3ObjectStoreTest` 10、`ErrorMappingTest` 4、007 `ModelDeploymentScopeApiTest` 6、`PlatformApiTest` 4 等） | 0 failure / 0 error |
| `paper-agent-sandbox-runner` | 14（`SandboxRunnerDockerIT` 8、`SandboxRunnerValidationTest` 6） | 0 failure / 0 error |

### 真实 MySQL 8.4 Compose 栈 curl 验收（12/12 通过）
重打并仅重启 `platform-app` 镜像（`docker compose ... up -d --no-deps platform-app`），`/actuator/health` 返回 `{"status":"UP"}`，其余 3 个容器（mysql/redis/s3）未动。以管理员头调用 `http://127.0.0.1:18080`：
| 检查 | 实测结果 |
| --- | --- |
| UC-01 UNPINNED 别名模型 `temperature=0` | `201`，`revisionStatus=UNPINNED`，`modelFingerprint=8a1742e22ba1c13f25155c93e7b8c5f812c04cc9f962fd285bf179b844d3beec`，`modelDeploymentId=id`，`parameters`/`endpointPolicy` 为对象，`unpinnedWarning=true`，旧字段 `parametersJson`/`endpointPolicyJson` 仍在 |
| `temperature=0.3` 换 ID | `201`，指纹 `bac5843c1567b22455b2acafe722ad6d3bc919a90639517371dd46d356d4a870`（与前者不同） |
| GET 旧 ID | `200`，指纹不变 |
| 同内容不同 JSON 键顺序换 ID | `201`，指纹与第一次完全一致（规范化和键序无关） |
| `modelMode=TEST_STUB` | `422 INVALID_MODEL_DEPLOYMENT` |
| `baseUrl=file:///etc/passwd` | `422 INVALID_MODEL_DEPLOYMENT` |
| `baseUrl=https://api.openai.com/v1` | `422 INVALID_MODEL_DEPLOYMENT` |
| `baseUrl=http://model-stub:18099/v1` + `revisionLabel=stub-v1` | `201`，`revisionStatus=PINNED`，非空 64 hex 指纹，`unpinnedWarning=false` |
| 重复同 ID POST | `409 MODEL_DEPLOYMENT_ALREADY_EXISTS` |
| 未知 ID GET | `404 MODEL_DEPLOYMENT_NOT_FOUND` |
| `GET/POST /api/v1/model-gateway/chat/completions`（无管理员头） | GET `404`、POST `404`（SC-004 保持） |
| 未认证 / USER 角色访问管理列表 | `401 UNAUTHENTICATED` / `403 FORBIDDEN` |

阶段 6 平台模型网关 `/api/v1/model-gateway/**` 仍未注册，保持 404；007 正式 relay 接入 006 沙箱与 008 运行的端到端联合验收留待 Wave 2b。

## 007 正式 ModelRelayServer + 006 SandboxRunner 沙箱联测（FR-004③④ 正式通道联合验收）

日期 2026-12-24，临时工作目录 `/home/shenan/.cache/pa-007-formal-relay-sandbox-it/`。**未修改任何业务模块源码**，仅用已 install 的 `sandbox-runner-0.1.0-SNAPSHOT.jar` 与 `model-channel-0.1.0-SNAPSHOT.jar` + Jackson 3 jar 拼 `-cp` 编译宿主驱动 `JointRelaySandboxIT` 与中继容器启动器 `JointRelayMain`。

### 拓扑与镜像
- `pa-007-joint-upstream-net`（bridge）：`pa-007-joint-stub`（`node:24-bookworm-slim`，别名 `model-stub`，`18099`，提供 `GET /v1/models`、`POST /v1/chat/completions`、`GET /__count`），**不接**沙箱网。
- `pa-007-joint-sandbox-net`（`--internal`，标签 `paper-agent.test=007-joint`）：`pa-007-joint-relay`（`eclipse-temurin:21-jre`）先建在上游网再 `docker network connect --alias model-relay`，仅监听 `0.0.0.0:8317`，内部跑正式 `new ModelRelayServer("0.0.0.0", 8317, registry, new LocalEndpointModelPort(Set.of("model-stub"), Duration.ofSeconds(30)))`；无其他业务端口。签发 `tokenA`（TTL 30s，供沙箱执行）、`tokenB`（TTL 10min，供隔离探针与撤销测试），token 写入 `/shared/tokens.txt`；`/shared/revoke.flag` 出现即 `registry.revoke(tokenB)`。
- 正式沙箱镜像 `paper-agent-sandbox:0.2.2-rc.5`，实测 `.Id` = `sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659`，镜像 label `paper-agent.bundle-digest` = `1def47de07847c957baf4e4c7ba6be1904344665f68aff2b69b1a07fd339642b`。
- `SandboxRunnerConfig`：`sandboxNetwork("pa-007-joint-sandbox-net")`、`corpusStoreDir/corpusStoreHostDir("/home/shenan/paper-agent-corpora")`、`maxConcurrentSandboxes(2)`、`artifactCollectDir("/home/shenan/.cache/pa-007-formal-relay-sandbox-it/artifacts")`（非 `/tmp`）、`extraSandboxLabels(Map.of("paper-agent.test","007-joint"))`；`SandboxExecutionRequest` 用 `ModelSpec("md-joint-1","http://model-relay:8317/v1",tokenA,"local-openai","frozen-model")`、`RuntimeSpec(2.0,2048,120,"dsh-home","restricted-tools-v1","NONE")`、`InputSpec("joint-case-1","QA","请简要回答 TransferAttack 主题是什么（一句话即可）",NullNode, "简要回答", NullNode)`。`SandboxRunner.validateEndpoint` 确认 `http://model-relay:8317/v1` 为合法 http(s) 无 userinfo URI，校验通过。

### 正式沙箱执行结果（真实 SandboxRunner + 正式 ModelRelayServer）
- `status=SUCCEEDED`、`exitCode=0`、`isCompletedNormally=true`、`durationMs=3295`、`dshVersion=0.2.2-rc.5`、`corpusRev=706a2d470bbd97b020012b603d1b82994de0d2ca`、`imageDigest=sha256:000302392a9f189325a952db747dcb2999fb0898e840182b4b434b3a4d09e659`、`bundleDigest=1def47de...`；`containerRemoved=true`、`volumeRemoved=true`，`countResidualSandboxes()` 执行前后均为 `0`。
- `answerText` = `JOINT_RELAY_QA_OK 论文 TransferAttack 对抗样本回答 (model=frozen-model, temp=0)`，证明真实沙箱内 DSH 经 `http://model-relay:8317/v1` 成功调用 007 正式 `ModelRelayServer` 并转发到上游桩。
- 上游 `/__count` 此时为 `1`（`lastModel=frozen-model`、`lastTemperature=0`），与沙箱实际成功调用次数一致。

### FR-004③④ 沙箱侧隔离自检（只接 `pa-007-joint-sandbox-net` 的 `node:24-bookworm-slim` 探针，9/9 通过）
| 检查 | 实测结果 | 上游计数变化 |
| --- | --- | --- |
| 有效 tokenB 经 `model-relay:8317` 补全 | `200`，含 `JOINT_RELAY_QA_OK`，响应头 `X-Paper-Agent-Model-Deployment-Id=md-joint-1` | +1（1→2） |
| `model="other-model"` 篡改 | `422 MODEL_LOCK_VIOLATION` | 0 |
| `temperature=1.5` 篡改 | `200`，上游回显 `temp=0`（强制冻结覆盖） | +1（2→3） |
| 无 token / 伪造 token | `401` / `401` | 0 |
| 沙箱直连 `http://model-stub:18099/v1/chat/completions` | `EAI_AGAIN` 失败（够不到上游网） | 0 |
| 沙箱直连 `https://example.com` | `EAI_AGAIN` 失败（`internal: true` 断外网） | 0 |
| `/shared/revoke.flag` 撤销 tokenB 后再请求 | `401` | 0 |
| tokenA 超过 30s TTL 后请求 | `401` | 0（计数稳定在 5） |
| 归因头与上游冻结参数 | `lastModel=frozen-model`、`lastTemperature=0` | — |

说明：首轮探针因脚本内一处多余的 `model-stub`  перед `await` 写法在检查 1 后崩溃（探针脚本 bug，非 relay bug），修复脚本并重启中继容器后完整 9 项全部通过；tokenA TTL 30s 在首轮探针快速执行时尚未到期，单独等待 30s 后复测返回 `401` 且上游计数不变。

### 兼容性与结论
- **006 SandboxRunner 与 007 正式 ModelRelayServer 无需任何兼容改动**：`buildOverlay` 生成的 `http://model-relay:8317/v1`、DSH `pi-ai` SSE（`stream:true` + `stream_options.include_usage`）、`PAPER_AGENT_CHANNEL_TOKEN` 环境变量传递与正式 relay 一次跑通；上游恒定收到 `model=frozen-model`、`temperature=0`、`stream=false`。
- 本联合验收补齐 006 报告遗留的 FR-004③④ 正式通道断言；仅剩 008 完整 Worker 运行闭环（领取/租约/判分/证据落库）由 008 验收。
- 清理确认：`pa-007-joint-*` 容器与网络残留均为 0、`paper-agent.sandbox=true` 残留 0；`paper-agent-bench` 4 容器（mysql/redis/s3/platform-app）全部 healthy 未重启，`grokcli-2api*` 未受影响。
