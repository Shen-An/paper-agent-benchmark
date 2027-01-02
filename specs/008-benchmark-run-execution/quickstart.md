# Quickstart · Benchmark 云端离线评测运行闭环（Wave 2b 验证指南）

> 本文件是**可运行的验证命令与预期结果指南**，不是实现代码；实现路径与字段约束见 [plan.md](./plan.md)、[data-model.md](./data-model.md)、[tasks.md](./tasks.md)。完整端到端验收见 [verification-plan.md](./verification-plan.md)。

## 0. 前置环境（WSL Ubuntu-24.04）

```bash
source /home/shenan/.local/tools/env.sh   # JDK 21.0.13 / Maven 3.9.16 / Node v24.22.1
cd /home/shenan/github/paper-agent-benchmark
docker image inspect docker:28-cli chrislusf/seaweedfs:latest mysql:8.4 >/dev/null
```

## 1. 后端构建、H2 契约与真实 MySQL 8.4 集成测试

```bash
mvn -f services/benchmark-platform/pom.xml verify
```

预期：`platform-app`（含 `SchemaContractTest` 12 表/0 FK + V003 6 列 2 索引断言、运行 API 契约、状态机/租约/epoch/并发复核、`frozen_manifest_json` 哈希不变）、`model-channel`、`sandbox-runner`、`benchmark-worker`（含零 JDBC 依赖断言、`RuleBasedEvaluator` 五态与 `decidableCount=0`、租约丢失/取消/断点只跑 `NOT_RUN`）全部通过；真实 MySQL 8.4 测试覆盖并发 claim、过期 epoch 拒写、唯一幂等索引与迁移场景 A。

单跑 H2 契约与运行测试示例：

```bash
mvn -f services/benchmark-platform/pom.xml -pl platform-app -am test \
  -Dtest=SchemaContractTest,BenchmarkRunApiTest,RunLeaseServiceTest
```

## 2. 前端插件构建、静态检查与单元测试

```bash
cd packages/dsh-benchmark
npm run build           # 更新 dist/client.js（src/client 修改后必须执行）
npm run check           # 8 个 node --check
node --test tests/plugin.test.mjs
```

预期：代理白名单 `/benchmark-runs` 正常、越界与编码穿越 `404` 且 `fetchImpl` 0 次；下拉真实来源与空态、`POST /benchmark-runs` 202/200/422/409、`passRate:null → '—'`、条件轮询与 timer 清理、复核按钮条件渲染与 409、复核草稿保留全部通过。

## 3. Compose 起栈与迁移场景 A

```bash
cd /home/shenan/github/paper-agent-benchmark
cp deploy/compose/.env.example deploy/compose/.env   # 填入开发密钥（.env 不入库）
docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.eval.yml \
  --env-file deploy/compose/.env -p paper-agent-bench config
docker compose -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.eval.yml \
  --env-file deploy/compose/.env -p paper-agent-bench up -d --build
curl -fsS http://127.0.0.1:18080/actuator/health
```

预期：`status=UP`；`information_schema` 业务表 12 张、外键 0；`flyway_schema_history` 含 `V003` 成功记录；`V001+V002 → V003` 旧数据 100% 不变（`deploy/scripts/verify-migrations.py`）。停 Redis 60s 期间业务接口 0 次 5xx；不启动 Worker 时平台照常可用、运行停在 `QUEUED`。

## 4. Seed 数据与真实入口冒烟

```bash
python3 deploy/scripts/seed-eval-fixtures.py     # ES384 签名发布 + LOCAL_ENDPOINT 模型 + 4 类用例 + REGRESSION 评测集
curl -fsS -X POST http://127.0.0.1:18080/api/v1/admin/benchmark-runs \
  -H 'X-Paper-Agent-User: admin' -H 'X-Paper-Agent-Role: ADMIN' \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: smoke-001' \
  -d '{"agentReleaseId":"<fixture-release>","modelDeploymentId":"<fixture-model>","benchmarkSuiteId":"<fixture-suite>"}'
```

预期：`202` 返回新 `runId` + `comparisonScopeKey`；同键同参重试 `200` 同 `runId`；同键改 `modelDeploymentId` `409 IDEMPOTENCY_CONFLICT`。Worker 自动领取并推进至 `COMPLETED` 或 `REVIEW_REQUIRED`；`GET /api/v1/admin/benchmark-runs/{id}` 返回五态计数、逐例 `reason` 与 `evidence`；证据原文接口带 `X-Paper-Agent-Evidence-Sha256` 且 SHA-256 与 S3 一致。

## 5. DSH Web 真实入口

```bash
export PATH="/home/shenan/.nvm/versions/node/v24.22.1/bin:$PATH"
export DSH_HOME=/home/shenan/.local/share/pa-dsh-home-008-e2e
node /home/shenan/.local/tools/dsh-0.2.2-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js \
  --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18081 --no-open
/snap/bin/chromium --headless --no-sandbox --disable-gpu --dump-dom http://127.0.0.1:18081/
```

预期：维护台「评测运行」页签真实下拉、无 `RUN-2413`/`md-demo-standard`、轮询进度、证据查看、复核至 `COMPLETED`、取消/复跑、F5 刷新后状态与计数完全恢复，控制台 0 报错。

> 无 GPU 模型端点时上游用 `model-stub` 以 `LOCAL_ENDPOINT` 快照登记（007 规格与部署说明明确允许）；判分全程 0 次 LLM Judge 调用。

## 6. Wave 2b 可直接复用的已验证资产

以下资产已在 WSL 内真实运行验证，**尚在 `specs/008-benchmark-run-execution/verification-assets/`，Wave 2b 复制或引用即可，不要提前标记实现任务完成**：

| 资产 | 已验证结果 | Wave 2b 目标位置 / 用法 |
| --- | --- | --- |
| `verification-assets/model-stub-server.mjs` | Node 24 `node --test test-model-stub.mjs` **8/8 通过**（模型列表、路由并发隔离、300ms 延迟与断连存活、500 `STUB_FORCED_ERROR`+`fakeAnswer`、SSE `[DONE]`、冻结参数记录与 `/clear`、`/reset`、404/400） | 原样复制到 `deploy/compose/model-stub/server.mjs` |
| `verification-assets/test-model-stub.mjs` | 子进程随机端口启动 + `SIGTERM` 清理，0 残留进程 | 复制到 `deploy/compose/model-stub/test-model-stub.mjs` 或直接复用断言 |
| `verification-assets/ReleaseFixtureTool.java` | Java 21 单文件零外部依赖；`test-release-fixture.sh` **5/5 通过**：P-384 keygen（私钥 0600、幂等不覆盖）、`contractVersion` 默认 `"1.0"`、`write-manifest`/`sign`（96 字节 `SHA384withECDSAinP1363Format`、base64url 无 padding、本地自检）、`verify` 与篡改拒绝、且与真实 `platform-app` `CanonicalJson` 输出字节一致（含数字/转义/Unicode 边界用例） | 直接 `java .../ReleaseFixtureTool.java keygen/sign/write-manifest` 生成签名发布；或由 `deploy/scripts/seed-eval-fixtures.py` 调用 |
| `verification-assets/test-release-fixture.sh` | 自测脚本全通过，临时文件 `trap` 清理 | 作为 Wave 2b 签名发布前置检查复用 |

Compose `.env` 填法：`PAPER_AGENT_RELEASE_KEY_2026=<release-p384-public.x509.b64 文件的单行 Base64 X.509 DER 内容>`（不含换行），与 `ReleaseSignatureVerifier.parseKey` 一致；`signingKeyId` 固定 `release-key-2026`。
