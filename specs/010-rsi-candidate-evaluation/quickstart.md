# Phase 1 Quickstart · WSL 端到端验证（R05）

> 全部命令在 WSL `Ubuntu-24.04` 原生 Linux Docker 环境执行；工作目录为 `/home/shenan/github/paper-agent-benchmark`。严禁 `git commit/checkout/branch/switch/reset/stash/clean/push/add`、严禁 Docker `prune`/`down -v`/删除非自己启动的容器；不修改 `vendor/dsh/`、`workers/rsi/.upstream/`。真实密钥只从 gitignored `deploy/compose/.env` 或当前 shell 环境注入，不写入仓库、日志或清单。详见 [contracts/compose-rsi.md](./contracts/compose-rsi.md) 与 [data-model.md](./data-model.md)。

## 0. 工具链与上游校验

```bash
cd /home/shenan/github/paper-agent-benchmark
source /home/shenan/.local/tools/env.sh    # 或显式设 JAVA_HOME=/home/shenan/.local/tools/jdk-21.0.13.1+2
export PATH="/home/shenan/.nvm/versions/node/v24.22.1/bin:/home/shenan/.local/pnpm-11.22.0/bin:$PATH"
export MVN="/home/shenan/.local/tools/apache-maven-3.9.16/bin/mvn -s /home/shenan/.local/tools/mvn-settings-mirror.xml"
node --version            # v24.22.1
pnpm --version            # 11.22.0（必须覆盖默认 pnpm 12）
java -version             # 21.x
git -C workers/rsi/.upstream/arsi-source rev-parse HEAD   # 791be8e7fb9c537e9bf19796a1db289028b24141
```

若 `.upstream/arsi-source/dist/src/index.js` 不存在，用离线缓存/本地锁文件重建（**不联网重装 DSH、不改上游源码**）：

```bash
pnpm --dir workers/rsi/.upstream/arsi-source install --frozen-lockfile
pnpm --dir workers/rsi/.upstream/arsi-source build
```

## 1. 基线组装、离线镜像构建与签名登记

前置：R04（`specs/009-rsi-splits-evidence-isolation/spec.md`）内部接口已就绪；`deploy/compose/.env` 已配置 `PAPER_AGENT_RELEASE_KEY_2026`（由 `ReleaseFixtureTool.java keygen` 生成公钥）、`PAPER_AGENT_WORKER_TOKEN`、`PAPER_AGENT_RSI_TOKEN_SECRET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`、`CORPUS_STORE_HOST_DIR`、`BUNDLE_STORE_HOST_DIR`；宿主目录 `mkdir -p "${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}" "${CORPUS_STORE_HOST_DIR:-/home/shenan/paper-agent-corpora}"`。

```bash
# 1.1 离线构建基线镜像（内部调 prepare-bundle.py 计算 BUNDLE_DIGEST 并写镜像 label）
export DSH_INSTALL_SOURCE=/home/shenan/.local/tools/dsh-0.2.2-rc.5
export BASE_IMAGE_TAG=paper-agent-sandbox:rsi-base
bash services/benchmark-platform/sandbox-runner/scripts/build-image.sh "$BASE_IMAGE_TAG"

# 1.2 校验组装目录摘要 == 镜像 label（三者必须相等）
python3 services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py \
  --bundle-dir services/benchmark-platform/sandbox-runner/target/docker-build-context/bundle --digest-only
docker image inspect "$BASE_IMAGE_TAG" --format '{{index .Config.Labels "paper-agent.bundle-digest"}}'
docker image inspect "$BASE_IMAGE_TAG" --format '{{.Id}}'   # 去掉 sha256: 前缀即 evalImageDigest

# 1.3 基线 zip 上传 S3 + ES384 签名登记 agent_releases + 输出 JSON
python3 deploy/scripts/prepare-rsi-baseline.py \
  --repo-root . \
  --image-ref "$BASE_IMAGE_TAG" \
  --platform-base-url http://127.0.0.1:18080 \
  --s3-endpoint http://127.0.0.1:18333 \
  --bucket paper-agent-evidence \
  --key-dir "${RSI_KEY_DIR:-/home/shenan/.cache/pa-010-e2e-keys}" \
  --out "${RSI_SEED_FILE:-/home/shenan/.cache/pa-010-e2e/baseline.json}"
# 期望输出：{ "baseReleaseId": "...", "baseBundleDigest": "<64hex>", "evalImageDigest": "<64hex>", "imageRef": "..." }
```

`prepare-rsi-baseline.py` 行为：① `prepare-bundle.py` 组装并断言 `prompts/paper-behavior.md`/`AGENTS.md`/`skills/` 存在；② `build-image.sh` 读取镜像 label 与 `evalImageDigest`，断言三者一致；③ 规范 zip 上传 `rsi/base-bundles/<baseBundleDigest>.zip`（S3 凭证来自 `.env`）；④ 参照 `seed-eval-fixtures.py` 与 `ReleaseFixtureTool.java` 用 ES384 私钥签名发布清单并 `POST /api/v1/admin/agents/paper-agent/releases`；⑤ 输出 JSON 供后续实验创建脚本读取。**不把私钥或令牌写进仓库**。

## 2. 启动 Compose 评测栈（R04 + R05 配置）

```bash
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml up -d --build
# 禁止 docker compose down -v 或 docker system prune
curl -fsS http://127.0.0.1:18080/actuator/health
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml ps
```

确认：`platform-app` 中 `PAPER_AGENT_RSI_TOKEN_SECRET` 已加载；`benchmark-worker` 只领 `REGRESSION`，`benchmark-worker-rsi` 领 `RSI_TRAIN,RSI_VAL,RSI_TEST`，两者均挂载 `BUNDLE_STORE_HOST_DIR` 到 `/var/lib/pa-worker/bundles`；`model-stub` 默认 `frozen-model` 行为不变且新增专用 `RSI_PROBE_MODEL_ID=rsi-behavior-probe`。

## 3. Java 单测 / 集成测试 / 真实 Docker IT

```bash
$MVN -f services/benchmark-platform/pom.xml verify
# 关键覆盖：BundleDigestUtil 与 prepare-bundle.py --digest-only 跨语言一致；
# RsiBundleServiceTest (UC-02)；SandboxRunnerValidationTest 候选分支校验；
# SandboxRunnerDockerIT 只读覆盖挂载与 bundle-attribution.json 归因；
# WorkerBundleStoreTest / WorkerRunExecutorRsiTest；SchemaContractTest 12 表/0 FK。
```

## 4. Node 纯逻辑单测与 `validate.mjs`

```bash
export PATH="/home/shenan/.nvm/versions/node/v24.22.1/bin:$PATH"
node --test workers/rsi/test/*.test.mjs
node workers/rsi/validate.mjs
```

`validate.mjs` 期望：退出码 `0`，输出 JSON `{ "recipeId": "paper-agent-wikiskill", "policyId": "policy.paper-wikiskill", "applicationPlugin": "application.harness", "bundleDigest": "<64hex>", "workspace": "..." }`；在 `workers/rsi/.work/validate-<ts>/` 组装完整基线 `baseline` 与动态 `target.yaml`，调 `createRuntime` + `runtime.registry.registerOperation(paperBenchmarkDefinition(agentbenchContract))` + `Recipe.load`，代码与配置中 `createBundleSdk`/`application.agentbundle` 出现次数为 `0`。

## 5. ARSI Spike 验证脚本（真实 `proposer.agent` + `evaluator.paper-benchmark`）

在 `.env` 注入 `PAPER_AGENT_EXPERIMENT_ID`、`PAPER_AGENT_PLATFORM_URL`、`PAPER_AGENT_RSI_RUNNER_TOKEN`（`RSI_RUNNER`）、`OPTIMIZER_MODEL`、`OPTIMIZER_ENDPOINT`、`OPTIMIZER_API_KEY`（可指向工具调用脚本化 OpenAI 兼容桩），并确保 R04 实验已创建且状态为 `RUNNING`：

```bash
node workers/rsi/spike/verify-spike.mjs \
  --experiment-id "$PAPER_AGENT_EXPERIMENT_ID" \
  --seed "${RSI_SEED_FILE:-/home/shenan/.cache/pa-010-e2e/baseline.json}" \
  --out "${RSI_SPIKE_REPORT:-/home/shenan/.cache/pa-010-e2e/spike-report.json}"
```

脚本按 spec §2.1 第 6 节依次验证：
1. `application.harness` 加载与动态 `target.yaml`，初始候选可用，`context.readCandidate` 返回 `artifactRef`/`parentRef`；
2. 四类候选（纯 Prompt、纯指定 Skill 通过；改 `index.js` 或超字节/超文件数被拒）；
3. `proposer.agent`（`delivery: 'files'`、`prompt: ./proposer.md`、`evidenceView: training-summary`）产出白名单内文件修改的 `candidateRef` 与 `diffRef`（不允许 `no-change` 充数）；
4. `evaluator.paper-benchmark` 跑通训练/验证并调 `validateMeasurement` 与 `recordMeasurement`，`readEvidence([...], { view:'training-summary' })` 对训练返回 `passed`/失败 `checks`，对验证/测试不含原始回答正文、`expectation`、`rubric`；
5. 输出结构化报告（含是否使用真实 LLM 优化器的如实标记）。若锁定提交 `791be8e7` 出现不可绕过硬限制，按 `FR-M6-07` 记录最小复现、上游源码位置与报错，报用户确认后才启用降级路线。

## 6. 真实沙箱 UC-01～UC-07 验收

```bash
# 通过平台管理 API 创建 R04 三集实验并用内部状态接口启动为 RUNNING，签发 T_run / T_opt
# 使用验收脚本（组合 008 已有夹具机制与 010 基线 JSON）按序执行：
python3 deploy/scripts/verify-rsi-candidate-e2e.py \
  --base-url http://127.0.0.1:18080 \
  --seed "${RSI_SEED_FILE:-/home/shenan/.cache/pa-010-e2e/baseline.json}" \
  --bundle-store-host-dir "${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}" \
  --model-probe-id rsi-behavior-probe \
  --report "${RSI_E2E_REPORT:-/home/shenan/.cache/pa-010-e2e/e2e-report.json}"
```

逐项判据（对应 [spec.md](./spec.md) §6）：
- **UC-01**：`buildTargetSchema` + `parseTarget` + `verifyCandidateDiff` 全部 11 组输入命中精确 `reasonCode`；`interpolate: false` 保留 `${process.env.PAPER_AGENT_TEST_SECRET}` 字面量。
- **UC-02**：合法 zip 重复上传 `201`→`200`，`bundleDigest` 与 Python/Java 一致且 S3 仅 1 对象；越界/超限 `422 RSI_TARGET_VIOLATION`、`INVALID_BUNDLE_ARCHIVE`；`T_opt`/跨实验 `403`；缺失 S3 对象 `422 BUNDLE_ARTIFACT_MISSING` 且不建 `QUEUED` 行。
- **UC-03**：H0 与 C1 同 `evalImageDigest`/`modelDeploymentId`/参数/`runtimeProfileDigest`；C1 容器 `docker inspect Mounts` 存在 `Destination=/opt/paper-agent-bundle`、`Type=bind`、`RW=false`、`Source=<BUNDLE_STORE_HOST_DIR>/<C1 digest>`，H0 无该挂载；C1 沙箱输出含 `[ALPHA_9_APPLIED]`、H0 不含；`ATTRIBUTION` 项 `summary` 解析后 `paperBehaviorSha256 == containerPaperBehaviorSha256`、`bundleMountMode='bind-readonly'`；无残留容器/命名卷。
- **UC-04**：三类越界/超限候选触发沙箱执行次数增量为 `0`。
- **UC-05**：五态 Mapping、上游 `validateMeasurement` 与 `recordMeasurement` 100% 通过；`INFRA_ERROR` 不进通过率分母；VAL/TEST 零正文泄漏；同 `callId` 重试 `benchmark_runs` 不新增行。
- **UC-06**：`validate.mjs` 退出码 0 + 真实 `proposer.agent` 端到端；`rsi_rounds`/`benchmark_runs` 落库正确，`optimizer_resource` 记录优化器而非目标模型。
- **UC-07**：全 `INFRA_ERROR` 正常 resolve 合法 failed Measurement；`context.signal` abort 后 3 秒内 reject 且平台子运行可级联清理。

## 7. 既有行为回归与验收记录

```bash
# 008 既有回归（默认配置下不回归）
python3 deploy/scripts/seed-eval-fixtures.py --write-env-key   # 仅在需要刷新 008 密钥时执行
# 维护台真实浏览器：打开 http://127.0.0.1:18080 的「反馈与 RSI」「评测运行」页签，F5 刷新后无假数据与控制台报错
# 静态核对
grep -R "createBundleSdk\|application.agentbundle" workers/rsi --exclude-dir=.upstream --exclude-dir=.work || true
git status --short   # 确认 vendor/dsh 与 workers/rsi/.upstream 无本地补丁
```

将实际执行的命令、结果、耗时与待验证项回填 `specs/010-rsi-candidate-evaluation/verification-report.md`（验收阶段创建；本规划阶段不创建）。
