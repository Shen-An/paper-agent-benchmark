# Contract: Compose 部署、环境变量与归因证据

## 1. 新增/使用的环境变量（均从 `deploy/compose/.env` 注入，不写死真实密钥）

| 变量 | 使用方 | 默认值 / 说明 |
| --- | --- | --- |
| `BUNDLE_STORE_HOST_DIR` | Compose / `SandboxRunnerConfig` / `WorkerConfig` | `/var/lib/paper-agent-bundles`（宿主真实目录，须 dockerd 可读、Worker 容器可写；与 `CORPUS_STORE_HOST_DIR` 同原则，不用 WSL `/tmp`） |
| `BUNDLE_STORE_DIR` | Worker 容器内 | `/var/lib/pa-worker/bundles`（由 Compose `"${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}:/var/lib/pa-worker/bundles"` 映射） |
| `WORKER_BUNDLE_CACHE_MAX` | Worker | `64`（LRU 缓存上限，受活动执行引用计数保护） |
| `PAPER_AGENT_RSI_TOKEN_SECRET` | `platform-app` / `workers/rsi` | 无默认（未配置则 `/internal/v1/rsi/**` 全部 `503`）；`rsitok` HMAC 签名密钥 |
| `PAPER_AGENT_RSI_RUNNER_TOKEN` | `evaluator.paper-benchmark` | `runnerTokenEnv` 默认值；绑定本实验的 `RSI_RUNNER` 令牌，由执行器/验收脚本签名或签发后注入环境 |
| `OPTIMIZER_MODEL` / `OPTIMIZER_ENDPOINT` / `OPTIMIZER_API_KEY` | ARSI `agent.pi` | `recipe.yaml` 中以 `${...}` 占位；`api_key` 必须符合上游 `^\$\{[A-Za-z_][A-Za-z0-9_]*\}$`；仅用于沙箱外 Proposer，不写入目标模型字段 |
| `PAPER_AGENT_EXPERIMENT_ID` | `recipe.yaml` 生成 | `${PAPER_AGENT_EXPERIMENT_ID}` 注入 `evaluator.config.experimentId` |
| `PAPER_AGENT_PLATFORM_URL` | `evaluator.config.platformBaseUrl` | `http://127.0.0.1:18080`（WSL 本机） |
| `DSH_INSTALL_SOURCE` | `build-image.sh` | `/home/shenan/.local/tools/dsh-0.2.2-rc.5`（离线缓存，禁止联网重装 DSH） |
| `RSI_PROBE_MODEL_ID` | `model-stub` | `rsi-behavior-probe`（仅此 `modelId` 开启系统提示词标记规则，`frozen-model` 不变） |

## 2. Compose 变更点

- `benchmark-worker` 与 `benchmark-worker-rsi` 均追加环境 `BUNDLE_STORE_DIR=/var/lib/pa-worker/bundles`、`BUNDLE_STORE_HOST_DIR=${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}`、`WORKER_BUNDLE_CACHE_MAX=${WORKER_BUNDLE_CACHE_MAX:-64}`，并追加 bind mount `"${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}:/var/lib/pa-worker/bundles"`。
- `platform-app` 追加 `PAPER_AGENT_RSI_TOKEN_SECRET=${PAPER_AGENT_RSI_TOKEN_SECRET:?...}`（与 R04 对齐）与 `spring.servlet.multipart.max-file-size/max-request-size=32MB`。
- Worker `Dockerfile` 预先 `mkdir -p /var/lib/pa-worker/bundles` 并确保容器运行用户可写；`deploy/scripts/prepare-rsi-baseline.py` 或验收前置 `mkdir -p "$BUNDLE_STORE_HOST_DIR" && chmod 0777` 按需授权。
- `SandboxRunner` 候选模式 `docker run` 追加：`--mount type=bind,source=<BUNDLE_STORE_HOST_DIR>/<bundleDigest>,target=/opt/paper-agent-bundle,readonly`；H0 烘焙模式不追加该挂载。运行结束无残留容器/命名卷。

## 3. 归因证据采集链路

```text
entrypoint.sh (MODE=dsh, DSH 启动前)
  └─ node /opt/paper-agent/bundle-attribution.mjs
       └─ sha256(/opt/paper-agent-bundle/plugins/paper-instructions/prompts/paper-behavior.md)
          sha256(/opt/paper-agent-bundle/plugins/paper-instructions/index.js)
          containerBundleDigest = hashDirManifest('/opt/paper-agent-bundle')
       └─ /workspace/run/bundle-attribution.json (命名卷，UID 10001 可写)
SandboxRunner.runWithSlot
  └─ docker cp <container>:/workspace/run/. → archiveDir/workspace-run
  └─ 解析 stage/bundle-attribution.json + 宿主侧 bundleDir 关键文件 sha256
  └─ SandboxExecutionResult.bundleAttribution (Map<String,Object>) + archiveDir/result.json
WorkerRunExecutor.judgeAndUpload
  └─ 合并归因到 modelAttribution → RuleBasedEvaluator 上传 S3 attribution.json (ATTRIBUTION)
  └─ 追加内联 ev-bundle-attribution (ATTRIBUTION, summary 紧凑 JSON <1000, locator 指向 paper-behavior.md)
  └─ 候选模式归因不符/缺失 → bundleAttributionError → detectInfra 判 INFRA_ERROR
```

`containerPaperBehaviorSha256` 与宿主 `paperBehaviorSha256` 相等且 `containerBundleDigest == bundleDigest` 才允许业务判定；`indexJsSha256` 必须与 H0 基线一致；候选挂载模式 `bundleMountMode='bind-readonly'`、基线 `'baked'`。验收通过 `GET /internal/v1/rsi/runs/{runId}` 的 `caseResults[].evidence` 读取该 `ATTRIBUTION` 项。
