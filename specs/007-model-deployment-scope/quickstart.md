# Quickstart · 007 验证指南

## Wave 1：`model-channel` 独立验证（本轮已完成，立即可跑）

前置：WSL Ubuntu-24.04，`source /home/shenan/.local/tools/env.sh`（JDK 21.0.13、Maven 3.9.16）。与他人共享 `~/.m2`，必须加全局文件锁。

```bash
cd /home/shenan/github/paper-agent-benchmark
source /home/shenan/.local/tools/env.sh
flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/model-channel/pom.xml verify
flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/model-channel/pom.xml clean verify
```

实测结果（2026-12-24）：`mvn verify` BUILD SUCCESS（3.295 s），`mvn clean verify` BUILD SUCCESS（5.199 s），**8 个测试类 / 35 个测试方法，0 failures, 0 errors, 0 skipped**。覆盖：
- `CanonicalJsonTest` / `ModelFingerprintTest`：PINNED/UNPINNED 非空 64 hex、参数差异改指纹、三枚举校验、快照不可变；
- `ModelEndpointValidatorTest`：默认/额外白名单通过、SSRF/后缀欺骗/userinfo/非 HTTP 拒绝、运行准入；
- `RuntimeProfileSupportTest`：键顺序与默认值等价、Four dimensions 改 digest、限额 422、caseType 超时、评分器版本；
- `ComparisonScopeSupportTest`：五元组稳定性与精确字段名；
- `LocalEndpointModelPortTest`：真实 JDK `HttpServer` 桩验证非流式、HTTP 500 无伪答案、超时、连接拒绝、非法响应、SSRF 0 请求；
- `ChannelTokenRegistryTest`：签发/过期/撤销/`activeCheck` fail-closed/用量归档；
- `ModelRelayServerTest`：真实 relay + 上游桩验证非流式、SSE+usage、SSE `tool_calls`、模型篡改 422、鉴权 401 上游 0 请求、撤销与租约失效、上游故障 502/504 与 `upstreamFailureCount`、`GET /v1/models`、未知路径 404。

契约参考：[model-channel-api.md](./contracts/model-channel-api.md)、[relay-openapi.md](./contracts/relay-openapi.md)；约束见 [data-model.md](./data-model.md)。

## Wave 1.5：真实 DSH `0.2.2-rc.5` ↔ `ModelRelayServer` 联测（已完成）

`ModelRelayDshIntegrationTest` 在持久安装 Node 24 + DSH 0.2.2-rc.5 上真实驱动 headless 会话：
- 场景 A：两轮流式 `tool_calls` 驱动真实 `read` 工具读取 `wiki_note.md`，DSH 退出码 0、stdout 含 `FINAL_SANDBOX_ANSWER` 与证据标记、上游收到 2 次 `stream:false` 且 `model=frozen-model` / `temperature=0`，撤销 token 后 401 且上游计数不变。
- 场景 B：上游 HTTP 500 时 DSH 1s 内非零退出（exit=1），stdout 不含 500 桩假回答，`usageByExecutionId.errorCount > 0`。

无持久 DSH 的环境通过 `Assumptions.assumeTrue` 自动跳过。详细实测数据见 [verification-report.md](./verification-report.md)。

## Wave 2a：`platform-app` 集成验证（已完成）

Wave 2a 已正式合并并按下列命令验证通过（含 005 的 `MySql84IntegrationTest` 与 006 的 `SandboxRunnerDockerIT`）：

```bash
source /home/shenan/.local/tools/env.sh
flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/pom.xml verify
```

验收点：
- `PlatformApiTest` 旧夹具按新规格修正（`TEST_STUB` 等非法 mode 改合法枚举，`UNPINNED` `modelFingerprint` 断言改为非空 64 hex，安全断言不放宽）；
- `ModelDeploymentScopeApiTest` 覆盖 FR-001/FR-002/FR-007 与 UC-01（`422 INVALID_MODEL_DEPLOYMENT`、`409 MODEL_DEPLOYMENT_ALREADY_EXISTS`、不同 `temperature` 指纹不同、PINNED 指纹非空、`GET`/`POST /api/v1/model-gateway/chat/completions` 保持 404）；
- `application.yml` 默认 `paper-agent.model.allowed-hosts: "${PAPER_AGENT_MODEL_ALLOWED_HOSTS:model-stub}"`，不破坏 005 存储配置；
- `ModelDeploymentService.requireUsableForRun` 对 `enabled=false` / 非 `LOCAL_ENDPOINT` / 非法 `baseUrl` 抛 `422 MODEL_DEPLOYMENT_UNAVAILABLE`。

## 与 006 / 008 联调说明（后续验收）

- 006：沙箱容器只接 `paper-agent-sandbox-net`（internal），通过 `http://model-relay:8317/v1` 与 `PAPER_AGENT_CHANNEL_TOKEN` 调用 relay；直连公网与平台内部地址失败。
- 008：创建运行时调用 `ModelDeploymentService.requireUsableForRun`、使用 `RuntimeProfileSupport` / `ComparisonScopeSupport` 生成 `runtimeProfileDigest` / `comparisonScopeKey`；执行结束后通过 `ChannelTokenRegistry.usageByExecutionId` 汇总归因用量，依据 `upstreamFailureCount > 0` 判 `INFRA_ERROR`。
