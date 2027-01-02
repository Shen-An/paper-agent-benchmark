# 项目骨架与 ARSI 接入

ARSI 上游的 DSH WikiSkill、Harness² 和 GEPA 示例通过 `application.harness` 管理 DSH 原生插件资源树候选（旧版 `application.agentbundle` 已在提交 `791be8e7fb9` 删除）。其中 WikiSkill 的示例使用 Terminal-Bench。本项目将论文指令和论文研究 Skills 组织为 DSH 原生插件资源树，宿主基线为 `0.4.0-rc.2`；沙箱发布仍使用 AgentBundle 与 ES384 签名清单契约，详见 [03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)。[论文 Agent Skills](../../services/agents/paper-agent/README.md) · [上游 WikiSkill 示例](https://github.com/ARSI-LAB/ARSI/tree/791be8e7fb9c537e9bf19796a1db289028b24141/examples/harness/dsh-wikiskill)

| 路径 | 当前入口 |
| --- | --- |
| `services/benchmark-platform/platform-app/` | Spring Boot 单体平台入口，开发端口 `8080`；已清理 Nacos/Spring Cloud 并接入 MySQL/Flyway。 |
| `services/agents/paper-agent/` | 论文 Agent 的 `AGENTS.md`、`.dsh/skills/` 和 AgentBundle 模板。 |
| `packages/dsh-benchmark/` | 阶段 1 DSH Cordis 外部插件包（原 `clients/dsh-plugin/` 迁移而来），提供 Benchmark 后台与论文 Agent 前台静态预览。 |
| `profiles/web/cordis.patch.yml` | 阶段 1 项目级 DSH Web 覆盖配置，启动时通过 `--patch` 显式加载。 |
| `vendor/transferattack-wiki/wiki/` | 本机 TransferAttack Wiki 语料根，版本由项目的 Wiki 来源清单固定。 |
| `workers/rsi/` | ARSI 固定版本、WikiSkill Recipe、Skill 修改范围和论文 Benchmark Evaluator 注册入口。 |

## 验证早期 Java 骨架

使用 JDK 21 和 Maven 3.9，从仓库根目录构建平台入口：

```bash
mvn -f services/benchmark-platform/pom.xml verify
java -jar services/benchmark-platform/platform-app/target/platform-app-0.1.0-SNAPSHOT.jar
```

平台默认监听本机回环 `8080`，用 `curl -fsS http://127.0.0.1:8080/actuator/health` 检查。本地自动化测试使用 H2 MySQL 模式；连接 MySQL 时设置 `DB_URL`、`DB_USERNAME` 和 `DB_PASSWORD`。独立 `paper-agent-app` 已移除，平台与论文 Agent 目录/发布接口由同一个 Spring Boot 应用提供。[目标架构](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)

## 加载 DSH 原型插件

在仓库根目录，用 DSH `0.4.0-rc.2` 和 pnpm 在独立的临时 DSH home 验证挂载。预览只显示本机演示文字。管理员入口、数据和权限校验由正式插件的 Spec Kit 实现交付。

同版本的官方源码位于 `vendor/dsh/`，当前固定到 `dsh-v0.4.0-rc.2`，提交记录在 `vendor/dsh.lock.json`。下方命令使用当前环境已安装的 DSH CLI，运行前用 `dsh --version` 核对版本。[从固定源码启动](../../vendor/README.md#从固定源码启动)

```bash
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$(pwd)/packages/dsh-benchmark"
dsh plugin --profile web add "link:$(pwd)/packages/dsh-web-bundle"
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --dump-config
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 0 --no-open
```

插件激活时会向 DSH 全局技能注册表注册仓库内的论文 Agent 技能（`services/agents/paper-agent/.dsh/skills`）和项目工程技能（`.agents/skills`）。普通会话无需把技能复制到 `$DSH_HOME/skills`，也不依赖当前工作区是否位于仓库根目录；新增技能目录后重启 DSH Web 即可发现。

## 评测发布版本与评测集发布

平台启动时由 `PaperAgentReleaseBootstrap` 自动登记并激活内置发布版本 `paper-agent@0.4.0-rc.2`，无需手动调用签名接口。默认描述文件位于 `platform-app/src/main/resources/release/paper-agent-release.json`；Compose 同时挂载 `deploy/compose/runtime` 到 `/opt/paper-agent-release`，若 `sandbox-runner/scripts/build-image.sh` 重新构建了 `paper-agent-sandbox:0.4.0-rc.2`，会自动把最新镜像 `Id` 和 bundle digest 写入 `deploy/compose/runtime/sandbox-release.json`，平台重启后按该文件刷新内置发布版本（`signingKeyId=builtin`）。

- 若管理员已通过 `POST /api/v1/admin/agents/paper-agent/releases` 登记了 ES384 签名发布版本（`signingKeyId != builtin`），或已显式把签名版本设为激活版本，自动引导不会覆盖。
- 希望只通过管理接口维护发布版本时，设置 `PAPER_AGENT_RELEASE_BOOTSTRAP_ENABLED=false`。
- 发布或编辑评测集时，已审核用例支持关键字、前缀（如 `C`、`I`、`W`）筛选，以及「全选筛选结果」「取消筛选结果」「清空已选」；新建评测集默认不预选，确认发布前按钮显示实际选中数量。

## 准备和验证 ARSI

使用 Node 24、pnpm 11.22.0 和 Git。ARSI 源码检出到本项目的忽略目录，版本以 [arsi.version](arsi.version) 为准。

```bash
bash workers/rsi/bootstrap-arsi.sh
pnpm --dir workers/rsi/.upstream/arsi-source install --frozen-lockfile
pnpm --dir workers/rsi/.upstream/arsi-source build
node workers/rsi/validate.mjs
```

当前仓库的 `validate.mjs` 仍是早期骨架：它会调用上游已删除的 `agent-bundle-core`（`createBundleSdk()`）校验 Bundle，在当前锁定的 `791be8e7` 提交下运行会失败，同时现有 `extension/index.mjs` 的 Evaluator 也还是抛错桩。这是已知待改造项：按 R05 规格改用 `application.harness` 原生插件资源树校验、重写 `validate.mjs` 与 `evaluator.paper-benchmark`，不在骨架阶段提前宣称通过。

本机论文语料可用 `git submodule update --init -- vendor/transferattack-wiki` 与 `node vendor/verify-transferattack-wiki.mjs` 准备。接入真实评测时，Benchmark 按冻结的语料修订提供已获准材料，WikiSkill 的 Memory 在实验目录保存训练经验。当前骨架的 `target.yaml` 仅开放 Bundle 的 Skill 目录。首期实现还需将论文 Agent 的行为 Prompt 接入 DSH、Target 和提议器。[子模块与知识库维护](../../vendor/README.md) · [首期优化范围](../../openspec/changes/paper-agent-benchmark-platform/design.md#首期优化范围)

后续集成由 Benchmark 执行器在受限 Docker 沙箱中用冻结的论文用例评估候选，再将逐例结果与证据映射为 ARSI `Measurement`。阶段 3 的 Spec Kit 规格已编写（当前状态「待实现」，尚未开始编码实施）：R04 见 [009](../../specs/009-rsi-splits-evidence-isolation/spec.md)（三集与证据隔离），R05 见 [010](../../specs/010-rsi-candidate-evaluation/spec.md)（候选评测接入与 Spike），R06 见 [011](../../specs/011-rsi-multiround-independent-test/spec.md)（多轮循环与独立测试）。[设计与任务](../../openspec/changes/paper-agent-benchmark-platform/tasks.md)

## R06 多轮执行器（`rsi-runner`）

`workers/rsi/runner/` 是 R06 的执行器模块：`index.mjs` 监督进程按 FIFO 轮询 `/internal/v1/rsi/queue`，以单活跃（`RSI_RUNNER_CONCURRENCY=1`）抢占 `QUEUED → RUNNING`；每个实验 fork 一个白名单环境变量子进程（`child-runner.mjs`），通过 IPC 注入内存 `rsitok`（不落盘、不打印），子进程以 `createRuntime({ rootDirectory, directory, homeDirectory: false })` 注册 `extension/` 的 evaluator 与 `operations/` 的自定义插件，加载真实 ARSI `Recipe.load` 并调用 `runtime.manager.run(recipePath, { id: 'arsi-<experimentId>', signal, resume: false })`。`workspace.mjs` 为每个实验生成私有目录（`baseline/` 全量 Bundle、`harness-baseline/` 仅 `plugins/`、`target.yaml`、`proposer.md`、`memory.yaml`、`reflection.yaml`、`recipe.yaml`，顶层 `watchdog: false`）。

环境变量：`PAPER_AGENT_PLATFORM_URL`、`PAPER_AGENT_RSI_TOKEN_SECRET`（仅监督进程持有，用于签发/续签 `rsitok`）、`OPTIMIZER_MODEL`/`OPTIMIZER_ENDPOINT`/`OPTIMIZER_API_KEY`（仅优化器调用，子进程白名单透传）、`RSI_WORK_ROOT`、`RSI_BASELINE_SEED_DIR`、`RSI_RUNNER_POLL_INTERVAL_MS`、`RSI_RUNNER_CONCURRENCY`。真实值只放 gitignored 的 `deploy/compose/.env`。

构建与运行：

```bash
node workers/rsi/runner/prepare-baseline-bundle.mjs   # 生成 .docker-baseline/bundle（摘要与 prepare-bundle.py 一致）
docker build -t paper-agent-bench/rsi-runner:0.1.0-SNAPSHOT -f workers/rsi/Dockerfile workers/rsi
docker compose -p paper-agent-bench --env-file deploy/compose/.env \
  -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.local.yml \
  -f deploy/compose/docker-compose.eval.yml -f deploy/compose/docker-compose.rsi.yml \
  up -d --build rsi-runner
```

注意：`mvn verify` 的 sandbox-runner 测试要求 `services/benchmark-platform/sandbox-runner/target/docker-build-context/bundle` 与默认镜像 `paper-agent-sandbox:0.4.0-rc.2` 的 `paper-agent.bundle-digest` label 一致；构建 RSI 基线镜像（`paper-agent-sandbox:0.4.0-rc.2-rsi`）后需还原该目录再跑 Maven 测试。

验收脚本（宿主 WSL，Node 24）：

```bash
python3 deploy/scripts/verify-rsi-r06-e2e.py            # 真实栈 UC-03 / UC-06-D / UC-04-B（需先部署最新平台 jar、rsi-runner 与 optimizer-tool-stub）
python3 deploy/scripts/verify-rsi-r06-uc05.py           # UC-05 两轮 Memory+Reflection 全开 + 全量请求日志代理/角色感知工具调用桩
python3 deploy/scripts/verify-rsi-r06-uc04-uc06.py      # UC-04 A/C + UC-06 E 真实栈复跑
python3 deploy/scripts/verify-rsi-r06-security.py --experiment-id <UC05_EXP_ID> --optimizer-api-key <KEY>  # T065 负向探测与安全复核
python3 workers/rsi/src/test-fixtures/audit-canaries.py --optimizer-requests-dir /tmp/rsi-optimizer-requests --arsi-work-dir /tmp/rsi-uc05-work --experiment-id <UC05_EXP_ID>  # T056 哨兵审计
node workers/rsi/src/test-fixtures/check-child-env.mjs  # T057 子进程环境白名单校验
bash workers/rsi/src/test-fixtures/inject-test-interruption.sh --experiment <EXP_ID>  # T058 场景 B 故障注入（--restore 恢复）
DSH_WEB_URL="http://127.0.0.1:18091/?token=..." node deploy/scripts/verify-rsi-r06-browser.mjs   # DSH Web 0.4.0-rc.2 实机 UC-07
node workers/rsi/validate.mjs && node --test workers/rsi/test/*.test.mjs
```

真实环境验收结论见 [011 验证报告](../../specs/011-rsi-multiround-independent-test/verification-report.md)。

## 验证记录

- 两个 Java 工程通过 Maven `verify`。启动打包后的 JAR，各自的 `/actuator/health` 返回 `UP`。
- Linux DSH `0.4.0-rc.2` 在隔离 profile 安装预览包，认证后的 Web 响应包含该插件的启动记录。侧栏点击、页面渲染和 Windows 联调待实机验证。
- 用 ARSI 锁文件固定修订的 AgentBundle SDK 校验论文 Bundle，并在 Linux DSH `0.4.0-rc.2` 隔离 profile 试装。DSH 逐项读取了 81 个 Skill 正文，也通过运行时文件系统读取了已安装的脚本、LaTeX 与海报模板、证明审计资料和评审连接器。共享指令随启动加载，Skill 正文在调用时加载。`node vendor/verify-transferattack-wiki.mjs` 核对了本机 OKF 固定修订。[论文 Skill 与执行依赖](../../services/agents/paper-agent/README.md#执行工具)
- `cx_verify.py --selftest` 通过 121 项引文比对检查。用合成资料验证了实验清单的种子展开与阶段依赖、评审停止判定、离线 HTML 渲染和 Overleaf 凭据保护。两个评审 MCP 连接器通过本机模拟 API 检查。
- 静态检查核对了 WikiSkill 的 Evaluator 绑定及三组用例互斥。完整 ARSI Runtime 的 Recipe 加载，以及真实评审、联网引文核验、编译、Overleaf 和远程实验待联调。
