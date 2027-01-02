# Quickstart · R06 多轮 RSI 与独立测试（WSL Ubuntu-24.04）

本指南只给**验证入口与分步命令**；实现细节见 [plan.md](./plan.md)、[research.md](./research.md)、[data-model.md](./data-model.md) 与 [contracts/](./contracts/)。

## 0. 安全红线（每次执行前复读）

- 允许：`docker compose ... up -d --build`、`docker compose ... ps/logs/exec/restart`、Maven verify、Node 单测、Playwright 验收。
- **严禁**：`docker compose down -v`、`docker system prune`、`docker volume prune`、`docker rm -f` 任何与本项目无关的容器；严禁触碰 `grokcli-2api*` 容器与卷；严禁任何 git commit/checkout/branch/switch/reset/stash/clean/push/add；严禁修改 `vendor/dsh/` 与 `workers/rsi/.upstream/` 上游源码。
- 全部命令在 WSL `Ubuntu-24.04` 原生终端执行，工作目录 `/home/shenan/github/paper-agent-benchmark`；文件行尾统一 LF。

## 1. 前置工具链与环境

```bash
source /home/shenan/.local/tools/env.sh
export PATH="/home/shenan/.nvm/versions/node/v24.22.1/bin:/home/shenan/.local/pnpm-11.22.0/bin:/home/shenan/.local/tools/apache-maven-3.9.16/bin:$PATH"
node --version    # v24.22.1（ARSI engines >=24.22.1 <25）
pnpm --version    # 11.22.0
java -version     # 21
mvn -version
git -C workers/rsi/.upstream/arsi-source rev-parse HEAD
# 期望 791be8e7fb9c537e9bf19796a1db289028b24141
```

## 2. 配置密钥与优化器变量（gitignored .env）

复制模板并只在 `deploy/compose/.env`（被 .gitignore 忽略）填写真实值，绝不入库、不打印到日志：

```bash
cp deploy/compose/.env.example deploy/compose/.env
python3 - <<'PY'
import pathlib, secrets
p = pathlib.Path('deploy/compose/.env')
lines = p.read_text(encoding='utf-8').splitlines()
extra = {
  'PAPER_AGENT_RSI_TOKEN_SECRET': secrets.token_urlsafe(48),
  'PAPER_AGENT_WORKER_TOKEN': 'local-dev-worker-token-rsi-2026',
  'PAPER_AGENT_DEV_HEADER_AUTH': 'true',
  'OPTIMIZER_MODEL': 'optimizer-test-model',
  'OPTIMIZER_ENDPOINT': 'http://host.docker.internal:18099/v1',
  'OPTIMIZER_API_KEY': 'local-dev-optimizer-key',
  'RSI_RUNNER_POLL_INTERVAL_MS': '5000',
  'RSI_RUNNER_CONCURRENCY': '1',
  'SANDBOX_IMAGE_REF': 'paper-agent-sandbox:0.2.2-rc.5',
}
keys = {l.split('=',1)[0] for l in lines if '=' in l and not l.startswith('#')}
for k, v in extra.items():
    if k in keys:
        lines = [(f'{k}={v}' if l.startswith(k+'=') else l) for l in lines]
    else:
        lines.append(f'{k}={v}')
p.write_text('\n'.join(lines) + '\n', encoding='utf-8')
print('updated deploy/compose/.env (secrets not printed)')
PY
```

要点：
- `PAPER_AGENT_RSI_TOKEN_SECRET` 必须由 `platform-app` 与 `rsi-runner` 共享同一值（R04 的 `rsitok` HMAC 签名/验签）；仅 `rsi-runner` 监督进程持有，不注入实验子进程 env。
- `OPTIMIZER_MODEL` / `OPTIMIZER_ENDPOINT` / `OPTIMIZER_API_KEY` 仅优化器（Proposer/Memory/Reflection）使用，不传给沙箱；目标模型由实验冻结的 `targetModelDeploymentId` 与 `LOCAL_ENDPOINT` 模型桩提供。
- `rsi-runner` 不配置任何管理员 `X-Paper-Agent-*` 头，不挂载 `PAPER_AGENT_WORKER_TOKEN`，不挂 docker.sock、不连 sandbox-net。

## 3. 构建 rsi-runner 镜像（上下文 workers/rsi）

宿主先确认只读上游已构建（镜像构建不联网 clone，也不做 esbuild 内联）：

```bash
bash workers/rsi/bootstrap-arsi.sh
pnpm --dir workers/rsi/.upstream/arsi-source install --frozen-lockfile
pnpm --dir workers/rsi/.upstream/arsi-source build
ls -l workers/rsi/.upstream/arsi-source/dist/src/index.js
# 构建上下文为 workers/rsi（根 .dockerignore 排除了 workers/）
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.rsi.yml \
  build rsi-runner
```

构建期 Dockerfile 会做 `import('/app/arsi/dist/src/index.js')` 导出自检（createRuntime/Recipe/defineContract）与 `arsi.version` 锁定提交校验；失败时先核对宿主 `dist` 与 `workers/rsi/.dockerignore` 是否放行 `node_modules`。

## 4. 起全栈（叠四份 Compose）

```bash
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml \
  -f deploy/compose/docker-compose.rsi.yml \
  up -d --build

docker compose -p paper-agent-bench ps
curl -fsS http://127.0.0.1:18080/actuator/health
docker compose -p paper-agent-bench logs --tail=80 rsi-runner
```

`docker-compose.rsi.yml` 提供 `rsi-runner`（restart: unless-stopped，只接 platform-net，挂命名卷 rsi-runner-work 到 /app/.work）并向 `platform-app` 透传 `PAPER_AGENT_RSI_TOKEN_SECRET`；`docker-compose.eval.yml` 提供 `benchmark-worker-rsi`（WORKER_CLAIM_PURPOSES=RSI_TRAIN,RSI_VAL,RSI_TEST，沙箱并发 1）。不要执行 `down -v`，MySQL 卷 V001→V004 在线迁移。

## 5. 代码级前置检查（UC-01 / UC-02）

```bash
mvn -s /home/shenan/.local/tools/mvn-settings-mirror.xml -f services/benchmark-platform/pom.xml verify
npm --prefix packages/dsh-benchmark run check
npm --prefix packages/dsh-benchmark test
node workers/rsi/validate.mjs
node --test workers/rsi/tests/*.test.mjs
```

期望：Policy 加载通过（无 undeclared dependency / unavailable output steps.* / state.* not declared / assertContract digest 不一致），故意把某步 `use` 改成未声明名时按预期报 undeclared dependency；选择器 UC-02 八种组合全部符合 [spec.md](./spec.md) §6 UC-02 断言；memory.yaml/reflection.yaml 的 includeSteps ∪ excludeSteps 恰为 policy.yaml 全部步骤 ID（交集仅 train）。

## 6. 跑确定性 AC-M6-04 主流程（UC-03）

准备三集（RSI_TRAIN 6 题、RSI_VAL 4 题、RSI_TEST 4 题，caseKey 两两互斥，硬规则可判）、基线发布 rel-rsi-base（含 paper-behavior.md）与 LOCAL_ENDPOINT 确定性模型桩；在 rsi-runner 开启测试专用 `RSI_TEST_SCRIPTED_PROPOSER=1`（生产默认关闭）。按 [spec.md](./spec.md) §6 UC-03 约定配置脚本化提议：R1 追加规则甲使验证集 3/4 且保留原通过题；R2 追加规则乙使验证集 4/4 但把原 PASSED 的 C-2042@v1 改坏为 FAILED。

```bash
# 管理员创建入口（PAPER_AGENT_DEV_HEADER_AUTH=true 下带本地开发管理员身份头）
EXP_ID=$(curl -fsS -X POST http://127.0.0.1:18080/api/v1/admin/rsi-experiments \
  -H 'Content-Type: application/json' \
  -H 'X-Paper-Agent-User: admin-local' \
  -d '{
    "baseReleaseId": "rel-rsi-base",
    "targetModelDeploymentId": "MD-RSI-LOCAL-STUB",
    "trainSuiteId": "<RSI_TRAIN_SUITE_ID>",
    "valSuiteId": "<RSI_VAL_SUITE_ID>",
    "testSuiteId": "<RSI_TEST_SUITE_ID>",
    "targetScope": {"prompt": true, "skills": []},
    "budget": {"maxRounds": 2, "caseExecutionLimit": 64},
    "policyId": "policy.paper-wikiskill",
    "reflectionEnabled": false,
    "regressionTolerance": 0,
    "guardCaseIds": []
  }' | python3 -c 'import sys,json; print(json.load(sys.stdin)["experimentId"])')
echo "EXP_ID=$EXP_ID"

# 轮询到终态
for i in $(seq 1 180); do
  curl -fsS "http://127.0.0.1:18080/api/v1/admin/rsi-experiments/$EXP_ID" \
    -H 'X-Paper-Agent-User: admin-local' > /tmp/rsi-uc03.json
  ST=$(python3 -c 'import json;print(json.load(open("/tmp/rsi-uc03.json")).get("executionStatus"))')
  echo "poll $i: $ST"
  case "$ST" in COMPLETED|COMPLETED_INCOMPLETE_TEST|BUDGET_EXHAUSTED|CANCELLED|FAILED) break;; esac
  sleep 5
done
python3 -c 'import json;d=json.load(open("/tmp/rsi-uc03.json"));print(json.dumps({k:d.get(k) for k in ["executionStatus","adoptionStatus","status","selectedRoundNo","independentTest"]},ensure_ascii=False,indent=2))'
```

断言要点（详见 [contracts/independent-test.schema.json](./contracts/independent-test.schema.json)）：
- 状态路径 QUEUED → RUNNING → INDEPENDENT_TESTING → COMPLETED；executionStatus=COMPLETED、adoptionStatus=CANDIDATE_READY、status=CANDIDATE_READY、adopted_by/adopted_at 为 NULL。
- 第 1 轮 selector_reason.accepted=true、reasonCode=ACCEPTED、四项布尔全 true；第 2 轮 parent_version 等于 R1 候选标签、status=COMPLETED、accepted=false、zeroRegression=false、passRateImproved=true、reasonCode=REGRESSION_ON_PASSED_CASES、regressedCaseIds 含 C-2042@v1；selected_round_no 仍为 1。
- 独立测试 testDelta == (htPassRate - h0PassRate) * 100（精确到 2 位小数）；test_h0/test_ht 的 evalImageDigest、模型部署与参数、runtimeProfileDigest、evaluatorVersion 完全一致；agent_releases 行数未增、agents.active_release_id 未变、frozen_manifest_json SHA-256 未变。

## 7. 预算、取消与中断（UC-04）

```bash
# 场景 A：预算硬预留（train=6, val=4, test=4, maxRounds=5, caseExecutionLimit=41）
# 在创建请求 budget 中设 caseExecutionLimit=41；观察只跑 2 轮，stopReason=ITERATION_BUDGET_RESERVE，
# test_h0/test_ht 各 4 题在 2×testCount=8 硬预留内完成，最终 COMPLETED/CANDIDATE_READY。
curl -fsS "http://127.0.0.1:18080/api/v1/admin/rsi-experiments/$EXP_A" \
  -H 'X-Paper-Agent-User: admin-local' | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["executionStatus"], d["summary"]["result"]["stopReason"], len(d["rounds"]))'

# 场景 B：独立测试中断（故障注入脚本，测完必须恢复 Worker）
bash workers/rsi/src/test-fixtures/inject-test-interruption.sh --experiment "$EXP_B"
# 期望 COMPLETED_INCOMPLETE_TEST、adoptionStatus=NONE、independentTest.testDelta=null、
# testIncomplete=true、warning 含「独立测试验证未完成」
bash workers/rsi/src/test-fixtures/inject-test-interruption.sh --restore

# 场景 C：手动取消且不续跑
curl -fsS -X POST "http://127.0.0.1:18080/api/v1/admin/rsi-experiments/$EXP_C/cancel" \
  -H 'Content-Type: application/json' -H 'X-Paper-Agent-User: admin-local' \
  -d '{"reason":"manual cancel test"}'
sleep 15
curl -fsS "http://127.0.0.1:18080/api/v1/admin/rsi-experiments/$EXP_C" \
  -H 'X-Paper-Agent-User: admin-local' | python3 -c 'import sys,json;print(json.load(sys.stdin)["executionStatus"])'
# 期望 CANCELLED；等待超过 2 个调度轮询周期仍 CANCELLED，无自动续跑
```

场景 A 的精确账本见 [spec.md](./spec.md) §6 UC-04：基线 4 + 2 轮 × 10 = 24，已用 24 + 硬预留 8 = 32，第 3 轮 24+10+8=42 > 41 被预算守卫优雅拒绝。

## 8. AC-M6-03 零泄漏审计与哨兵（UC-05）

1. 启动全量请求日志代理（OpenAI 兼容转发，完整落盘请求体不修改内容），把 `OPTIMIZER_ENDPOINT` 指向代理，代理转发到真实优化器或具备工具调用能力的智能测试桩；验收报告注明端点性质。
2. 在验证/测试题 expectation 埋入 `VAL_SECRET_CANARY_8F21C4` / `TEST_SECRET_CANARY_6B09D3`，模型桩回答追加 `VAL_ANS_CANARY_5A1B` / `TEST_ANS_CANARY_9C3D`；训练集放阳性对照 `TRAIN_KNOWN_FACT_MARK_2E7A`。
3. 以 `reflectionEnabled: true`、`maxRounds: 2`、关闭脚本化提议（真实 `proposer.agent` + `memory.experience` + `reflection.agent`）创建实验并等终态。
4. 执行审计脚本：

```bash
python3 workers/rsi/src/test-fixtures/audit-canaries.py \
  --optimizer-requests-dir /tmp/rsi-optimizer-requests \
  --arsi-work-dir /tmp/rsi-uc05-work \
  --experiment-id "$EXP_UC05"
# 期望：4 个 VAL/TEST 哨兵出现总数为 0；TRAIN_KNOWN_FACT_MARK_2E7A 出现 > 0；
# Memory/Reflection 证据快照 measurementRefs 对应的 benchmark_runs.run_purpose 100% = RSI_TRAIN；
# 每轮 memory_version/reflection_version 与 calls 事实中 propose 实际读取版本一致。
# 一键跑通上述 UC-05 全链路（含 optimizer-smart-stub.mjs + optimizer-request-log-proxy.mjs）：
python3 deploy/scripts/verify-rsi-r06-uc05.py
# 一键跑通 UC-04 A/C + UC-06 E：
python3 deploy/scripts/verify-rsi-r06-uc04-uc06.py
# 安全复核与 RSI_OPTIMIZER 403 负向探测：
python3 deploy/scripts/verify-rsi-r06-security.py --experiment-id "$EXP_UC05" --optimizer-api-key local-uc05-optimizer-key
# 子进程环境检查（宿主或容器内均可）：
node workers/rsi/src/test-fixtures/check-child-env.mjs
# 期望：实验子进程 process.env 键集合不含 PAPER_AGENT_RSI_TOKEN_SECRET、
# PAPER_AGENT_RSI_RUNNER_TOKEN 与任何 rsitok 值
```

负向探测：用本地签发的 `RSI_OPTIMIZER` 令牌请求本实验 `RSI_VAL`/`RSI_TEST` 证据、/comparison 与他实验证据，断言 100% 返回 403；日志与数据库中无 OPTIMIZER_API_KEY 明文。

## 9. 无晋级与排队（UC-06）及浏览器验收（UC-07）

- 场景 D（无晋级）：提议桩两轮分别 no-change 与通过率持平，断言 selected_round_no=NULL、hTEqualsH0=true、h0.runId == ht.runId、testDelta=0.0、页面显示「H_T 等于初始基线 H_0」与 0.00 pt。
- 场景 E（两场排队）：默认 max-active-experiments=1 下同时提交 E_a、E_b，观察 E_b 在 E_a 终态前保持 QUEUED 且名下 benchmark_runs 数为 0，常规 REGRESSION 评测仍正常完成。
- 浏览器验收：用 008 同款 Playwright/Chromium 脚本连接锁定版 DSH Web `0.2.2-rc.5`，打开「反馈与 RSI」页签，依次点开 UC-03 / UC-04 场景 B / UC-06 场景 D 三场实验详情并截图到 `specs/011-rsi-multiround-independent-test/verification-assets/`（验收时创建，规格阶段不预建空目录）；按 F5 刷新后断言内容一致、控制台 0 报错、明暗主题文字可读、页面无可点击的「采用」「回退」按钮。

## 10. 验收记录

将实际执行的命令、输出摘要、哨兵/权限计数、截图路径与待验证项写入 `specs/011-rsi-multiround-independent-test/verification-report.md`，并按 [spec.md](./spec.md) §7 SC-006 在 breakdown.md 回填证据时明确 R21 边界（5.5 采用/回退未勾选）。
