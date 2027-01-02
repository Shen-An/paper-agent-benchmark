# Contract · E2E 部署编排（`model-stub` + `docker-compose.eval.yml` + Worker Dockerfile + fixture）

**双网络与项目名（lead 锁定，005/006/007/008 必须一致）**：
- Compose 项目名固定 `paper-agent-bench`（compose 文件顶层 `name: paper-agent-bench`）。
- 平台内部网固定 `name: paper-agent-platform-net`：`platform-app`(8080)、`mysql`(3306)、`redis`(6379)、`s3`(8333)、`model-stub`(18099)、`benchmark-worker` 上游侧。平台业务网服务**绝不**接 `sandbox-net`。
- 沙箱专用网固定 `name: paper-agent-sandbox-net`，**`internal: true`**；沙箱容器只接此网，模型 baseUrl 固定 `http://model-relay:8317/v1`（由 Worker 容器在该网上的 alias `model-relay` 解析）。
- 宿主映射平台 `127.0.0.1:18080:8080`；`model-stub` 仅回环 `127.0.0.1:18099:18099`；Worker 与 relay **无 `ports:`**；沙箱无任何端口映射。
- 语料快照宿主路径 `/home/shenan/paper-agent-corpora`（`CORPUS_STORE_HOST_DIR`），容器内只读挂载 `/corpora`（`CORPUS_STORE_DIR=/corpora`），布局 `<store>/<corpusRev>/wiki`（含 `index.md`）。

## 1. `model-stub`（`deploy/compose/model-stub/server.mjs`，Wave 2b 新建）

Node 24 无依赖脚本，镜像 `node:24-bookworm-slim`，只读挂载仓库 Linux 绝对路径到 `/opt/model-stub/server.mjs`，`command: ["node", "/opt/model-stub/server.mjs"]`，healthcheck `node -e "fetch('http://127.0.0.1:18099/v1/models').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`，网络只接 `paper-agent-platform-net`（**绝不接 `sandbox-net`**）。

已验证实现见 [verification-assets/model-stub-server.mjs](../verification-assets/model-stub-server.mjs)（Wave 2b 原样复制到 `deploy/compose/model-stub/server.mjs`；监听 `PORT || 18099`、`HOST || 0.0.0.0`，零外部依赖 Node 24，收 `SIGTERM`/`SIGINT` 优雅退出）。

| 方法与路径 | 请求 / 响应 | 用途 |
| --- | --- | --- |
| `GET /v1/models` | `{"object":"list","data":[{"id":"frozen-model","object":"model","created":1700000000,"owned_by":"local-stub"}]}`；若 `defaultModelId` 改过则一并返回该值 | 007 relay 模型发现 |
| `POST /v1/chat/completions` | 兼容 `stream:false`（OpenAI `chat.completion` JSON）与 `stream:true`（SSE 增量 `delta` 块 + 可选 `usage` 块 + `data: [DONE]`）；接受带或不带 Bearer token；按 `routes` 顺序匹配首个 `matchPromptContains` 命中的 user 消息（兼容数组 text 块），`reply` 支持 `${lastUserPrompt}` 与 `route.echoPrompt=true`；非 2xx 返回 `error.code="STUB_FORCED_ERROR"` 与干扰字段 `fakeAnswer:"这段假文本绝不应被判成模型回答"`；`requests` 最多保留最近 2000 条 | 按 `/__admin/behavior` 生成回复；测 PASS/FAIL/REVIEW/TASK、延迟、上游故障与参数强制覆盖 |
| `POST /__admin/behavior` | 部分字段更新 `{ routes?, defaultReply?, defaultDelayMs?, defaultStatus?, defaultModelId? }`，`routes` 整体替换（每项 `matchPromptContains` 字符串、`reply` 默认 `""`、`delayMs` 默认 `0`、`status` 默认 `200`）；非法 JSON/字段 `400` | 测 PASS/FAIL/REVIEW/TASK、延迟取消与强制错误 |
| `GET /__admin/behavior` | 当前行为配置（出厂默认 `routes:[]`、`defaultReply:"默认测试回答"`、`defaultDelayMs:0`、`defaultStatus:200`） | 验收核对 |
| `GET /__admin/requests` | `{ count, items }`；每项含 `at`、`model`、`temperature`、`top_p`、`max_tokens`、`max_completion_tokens`、`stream`、`toolsCount`、`promptPreview`（≤300）、`matchedRoute` | 断言冻结模型与参数覆盖 |
| `POST /__admin/requests/clear` | `{ ok:true, count:0 }`，仅清请求记录不清 behavior | 分场景统计 |
| `POST /__admin/reset` | `{ ok:true }`，重置 behavior 为出厂默认并清空 requests | 场景隔离 |

## 2. `benchmark-worker/Dockerfile`（Wave 2b 新建）

```dockerfile
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY . .
RUN mvn -B -f services/benchmark-platform/pom.xml -pl benchmark-worker -am package -DskipTests

FROM eclipse-temurin:21-jre
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /build/services/benchmark-platform/benchmark-worker/target/benchmark-worker-0.1.0-SNAPSHOT.jar /opt/benchmark-worker.jar
ENV JAVA_TOOL_OPTIONS="-Xmx256m"
ENTRYPOINT ["java", "-jar", "/opt/benchmark-worker.jar"]
```

- `docker:28-cli` 已在本机 Docker 镜像库（digest `sha256:625d943...`）；Wave 2b 开始前 `docker image inspect docker:28-cli`，缺失则 `docker pull docker:28-cli`。
- Worker 通过 `/var/run/docker.sock` 起兄弟沙箱容器；`group_add: ["${DOCKER_GID:-1001}"]`（宿主 docker.sock `root:1001`）；沙箱容器**绝不**挂 docker.sock。

## 3. `deploy/compose/docker-compose.eval.yml`（Wave 2b 新建，不改 005 的 `docker-compose.yml`）

- 顶层 `name: paper-agent-bench`，网络声明与 005 实际 compose 文件合并兼容（先读 005 落盘文件核对 `paper-agent-platform-net` 与 `paper-agent-sandbox-net` 的 `name`/`internal` 声明，确保 `docker compose -f docker-compose.yml -f docker-compose.eval.yml config` 合法；若两文件都声明同名网络，合并字段不得冲突）。
- `platform-app` override environment 追加：`PAPER_AGENT_WORKER_TOKEN=${PAPER_AGENT_WORKER_TOKEN}`、`PAPER_AGENT_DEV_HEADER_AUTH=true`、`PAPER_AGENT_MODEL_ALLOWED_HOSTS=model-stub,127.0.0.1,localhost,host.docker.internal`、`PAPER_AGENT_RELEASE_KEY_2026=${PAPER_AGENT_RELEASE_KEY_2026:-}`、`PAPER_AGENT_CORPUS_STORE_DIR=/corpora`、`PAPER_AGENT_WORKER_MAX_ATTEMPTS=3`、`PAPER_AGENT_RUN_CANCEL_FALLBACK_SECONDS=30`、`S3_ENDPOINT=http://s3:8333`、`S3_REGION=us-east-1`、`S3_BUCKET=paper-agent-evidence`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`。确认 005 已将 `/corpora:ro` 挂好。
- `model-stub` 服务如上；`benchmark-worker` 服务：build `services/benchmark-platform/benchmark-worker/Dockerfile`（context `../..`），networks 接 `paper-agent-platform-net` 与 `paper-agent-sandbox-net`（后者 `aliases: ["model-relay"]`），**无 `ports:`**，volumes `{ /var/run/docker.sock:/var/run/docker.sock, ${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}:/corpora:ro }`，`group_add: ["${DOCKER_GID:-1001}"]`，`depends_on: platform-app: condition: service_healthy` 与 `model-stub: condition: service_healthy`。

## 4. Worker 环境变量总表

| env | 默认值 | 含义 |
| --- | --- | --- |
| `PAPER_AGENT_PLATFORM_URL` | `http://127.0.0.1:18080` | 内部接口地址；Compose 传 `http://platform-app:8080` |
| `PAPER_AGENT_WORKER_TOKEN` | （必填非空） | 与平台共享的 Worker Bearer Token；空则 Worker 启动失败并清晰报错 |
| `WORKER_ID` | `worker-<hostname>` | 租约持有者标识，1–128 字符 |
| `WORKER_POLL_INTERVAL_MS` | `3000` | 主循环轮询间隔 |
| `WORKER_LEASE_SECONDS` | `60` | claim/heartbeat 租约时长 |
| `WORKER_HEARTBEAT_INTERVAL_SECONDS` | `15` | 心跳间隔 |
| `WORKER_MAX_CONCURRENT_SANDBOXES` | `2` | 全局沙箱并发槽，与 claim `maxRuns` 剩余容量一致 |
| `MODEL_RELAY_ENDPOINT` | `http://model-relay:8317/v1` | 传给沙箱的模型通道地址 |
| `MODEL_RELAY_BIND_HOST` / `MODEL_RELAY_PORT` | `0.0.0.0` / `8317` | 内嵌 `ModelRelayServer` 监听 |
| `PAPER_AGENT_MODEL_ALLOWED_HOSTS` | `model-stub,host.docker.internal,127.0.0.1,localhost` | 007 上游 SSRF 白名单 |
| `CORPUS_STORE_DIR` | `/corpora`（容器）/ `/home/shenan/paper-agent-corpora`（本地） | Worker 本地判分核对语料根 |
| `CORPUS_STORE_HOST_DIR` | `/home/shenan/paper-agent-corpora` | 传给 dockerd 做沙箱 bind 源的宿主路径 |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `http://s3:8333` / `us-east-1` / `paper-agent-evidence` / — / — | 证据直传 SeaweedFS |
| `SANDBOX_IMAGE_REF` | `paper-agent-sandbox:0.2.2-rc.5` | 本地沙箱镜像名，用于 digest 比对 |

## 5. 签名发布与测试数据 fixture（`deploy/scripts/seed-eval-fixtures.py`，Wave 2b 新建）

1. 生成 ES384 P-384 密钥对，公钥 Base64 DER 或 PEM 配置进 `PAPER_AGENT_RELEASE_KEY_2026`（与 `AgentService.registerRelease` 验签一致）。
2. `POST /api/v1/admin/agents/paper-agent/releases` 注册签名 release：manifest 含 `releaseId`、`agentKey:"paper-agent"`、`version`、`bundleDigest`（按 006 契约算法对准备 bundle 算 sha256）、`evalImageDigest`（`docker image inspect -f '{{.Id}}'` 沙箱镜像去 `sha256:` 的 64 hex）、`contractVersion`（参考 `AgentService`/`PlatformApiTest` 夹具已有 `"1.0"`）、`signingKeyId:"release-key-2026"`、`capabilities:["QA","CITATION_CHECK","TASK"]`；用 `CanonicalJson` 规范化后 `SHA384withECDSAinP1363Format` 签名 base64url（96 字节）。可调用 `PUT /api/v1/admin/agents/paper-agent/active-release` 激活。
3. `POST /api/v1/admin/model-deployments` 登记模型：`{modelMode:"LOCAL_ENDPOINT", provider:"local-openai", modelId:"frozen-model", displayName:"本地测试桩 frozen-model", revisionLabel:"stub-v1", parameters:{temperature:0}, endpointPolicy:{baseUrl:"http://model-stub:18099/v1"}, enabled:true}`。
4. 创建并审核通过 4 类用例，全部 `corpusRevisionId="706a2d470bbd97b020012b603d1b82994de0d2ca"`（`kind` 仅 `QA`/`CITATION_CHECK`/`TASK`）：
   - **PASS**：`expectation: {requiredKeywords: ["<桩 reply 关键词>"]}`；
   - **FAIL**：`expectation: {requiredKeywords: ["<桩 reply 不含的关键词>"]}`；
   - **REVIEW**：`expectation: {requiresHumanReview: true, requiredKeywords: ["<桩 reply 关键词>"]}` 或纯主观 `rubric`；
   - **TASK**（可选）：`expectation: {expectedArtifact: {path: "draft.md", minBytes: 1, format: "markdown"}}`。
5. 用 R15 发布接口 `POST /benchmark-suites` 建草稿、`PUT /{id}` 填 `caseIds`/`compatibleAgents:["paper-agent"]`、`POST /{id}/versions` 以 `purpose:"REGRESSION"` 发布冻结版本。
6. 通过 `/__admin/behavior` 配置每条路由的 `matchPromptContains`/`reply`/`delayMs`，UC-03 取消场景设 10 题与适当延迟。

## 6. DSH Web 验收入口

- Node24: `/home/shenan/.nvm/versions/node/v24.22.1/bin`；DSH `0.2.2-rc.5`: `/home/shenan/.local/tools/dsh-0.2.2-rc.5`；`DSH_HOME` 用非 `/tmp` 的持久目录 `/home/shenan/.local/share/pa-dsh-home-008-e2e`。
- `profiles/web/cordis.patch.yml` 已配 `platformBaseUrl: http://127.0.0.1:18080`、`devAdminUser: admin`、`devAdminRole: ADMIN`，与 eval Compose `PAPER_AGENT_DEV_HEADER_AUTH=true` 对齐。
- 插件加载：`dsh plugin --profile web add "link:/home/shenan/github/paper-agent-benchmark/packages/dsh-benchmark"`（PATH 含 nvm pnpm）或 `--patch` overlay；浏览器 `/snap/bin/chromium --headless --no-sandbox --disable-gpu`（`/usr/bin/chromium-browser` 亦存在）或 CDP 验证页面与控制台 `0` 报错。

## 7. 禁止项

- 禁止修改 005 的 `docker-compose.yml`、`seaweedfs-s3.json`；禁止 `docker compose down -v`（除明确清卷重建）；禁止 `docker system prune` / `container prune` / `volume prune`；禁止把 `PAPER_AGENT_WORKER_TOKEN`、S3 Secret 或任何密钥写入 `frozen_manifest_json`、日志或沙箱环境变量。
