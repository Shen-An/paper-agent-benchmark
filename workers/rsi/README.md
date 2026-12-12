# 项目骨架与 ARSI 接入

ARSI 上游的 DSH WikiSkill、Harness² 和 GEPA 示例通过 `application.agentbundle` 管理候选。其中 WikiSkill 的原始示例使用 Terminal-Bench，示例 Bundle 的上游版本范围为 DSH `>=0.1.6-alpha.1 <0.2`。本项目将论文指令和论文研究 Skills 生成独立 Bundle，原型目标为 `0.2.2-rc.5`。[论文 Agent Skills](../../services/agents/paper-agent/README.md) · [上游 WikiSkill 示例](https://github.com/ARSI-LAB/ARSI/tree/25905ecc6af69b17549a7cf0f6956fc380d621fd/examples/harness/dsh-wikiskill)

| 路径 | 当前入口 |
| --- | --- |
| `services/benchmark-platform/platform-app/` | 早期平台验证骨架，开发端口 `8080`。 |
| `services/agents/paper-agent/paper-agent-app/` | 早期 Agent 验证骨架，开发端口 `8081`（架构收敛前的遗留微服务骨架，目标架构不再部署，由阶段 4 `R07`／任务 `1.3` 移除）。 |
| `services/agents/paper-agent/` | 论文 Agent 的 `AGENTS.md`、`.dsh/skills/` 和 AgentBundle 模板。 |
| `packages/dsh-plugin/` | 阶段 1 DSH Cordis 外部插件包（原 `clients/dsh-plugin/` 迁移而来），提供 Benchmark 后台与论文 Agent 前台静态预览。 |
| `profiles/web/cordis.patch.yml` | 阶段 1 项目级 DSH Web 覆盖配置，启动时通过 `--patch` 显式加载。 |
| `wiki/transferattack-wiki/wiki/` | 本机 TransferAttack Wiki 语料根，版本由项目的 Wiki 来源清单固定。 |
| `workers/rsi/` | ARSI 固定版本、WikiSkill Recipe、Skill 修改范围和论文 Benchmark Evaluator 注册入口。 |

## 验证早期 Java 骨架

使用 JDK 21 和 Maven 3.9，从仓库根目录分别构建。

```bash
mvn -f services/benchmark-platform/pom.xml verify
mvn -f services/agents/paper-agent/pom.xml verify
```

用两个终端分别启动服务。

```bash
java -jar services/benchmark-platform/platform-app/target/platform-app-0.1.0-SNAPSHOT.jar
java -jar services/agents/paper-agent/paper-agent-app/target/paper-agent-app-0.1.0-SNAPSHOT.jar
```

服务默认监听本机回环，分别用 `curl -fsS http://127.0.0.1:8080/actuator/health` 和 `curl -fsS http://127.0.0.1:8081/actuator/health` 检查。现行目标架构已收敛为单体 Benchmark 平台和受限 Docker 沙箱，不再部署独立的 `8081` Agent Java 服务；`paper-agent-app` 仅作早期骨架留存，由阶段 4（`R07`／任务 `1.3`）随 Nacos 依赖一并清理退役。[目标架构](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)

## 加载 DSH 原型插件

在仓库根目录，用 DSH `0.2.2-rc.5` 和 pnpm 在独立的临时 DSH home 验证挂载。预览只显示本机演示文字。管理员入口、数据和权限校验由正式插件的 Spec Kit 实现交付。

同版本的官方源码位于 `vendor/dsh/`，其提交记录在 `vendor/dsh.lock.json`。下方命令使用当前环境已安装的 DSH CLI，运行前用 `dsh --version` 核对版本。[从固定源码启动](../../vendor/README.md#从固定源码启动)

```bash
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile web add "link:$(pwd)/packages/dsh-plugin"
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --dump-config
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 0 --no-open
```

## 准备和验证 ARSI

使用 Node 24、pnpm 11.22.0 和 Git。ARSI 源码检出到本项目的忽略目录，版本以 [arsi.version](arsi.version) 为准。

```bash
bash workers/rsi/bootstrap-arsi.sh
pnpm --dir workers/rsi/.upstream/arsi-source install --frozen-lockfile
pnpm --dir workers/rsi/.upstream/arsi-source build
node workers/rsi/validate.mjs
```

验证入口在 `.work/` 中准备论文 Bundle，调用 AgentBundle SDK 验证清单并计算摘要，再用 ARSI Runtime 注册项目 Evaluator 和加载 WikiSkill Recipe。成功时输出 Recipe、Bundle 摘要和生成目录。校验使用三个占位用例 ID，无需模型凭据。

本机论文语料可用 `node wiki/bootstrap.mjs` 准备。接入真实评测时，Benchmark 按冻结的语料修订提供已获准材料，WikiSkill 的 Memory 在实验目录保存训练经验。当前骨架的 `target.yaml` 仅开放 Bundle 的 Skill 目录。首期实现还需将论文 Agent 的行为 Prompt 接入 DSH、Target 和提议器。[本机知识库](../../wiki/README.md) · [首期优化范围](../../openspec/changes/paper-agent-benchmark-platform/design.md#首期优化范围)

后续集成由 Benchmark 执行器在受限 Docker 沙箱中用冻结的论文用例评估候选，再将逐例结果与证据映射为 ARSI `Measurement`。Evaluator 在桥接尚未接通时会拒绝执行。DSH 模型调用、Docker 沙箱隔离及真实候选评测按分阶段任务验收。[设计与任务](../../openspec/changes/paper-agent-benchmark-platform/tasks.md)

## 验证记录

- 两个 Java 工程通过 Maven `verify`。启动打包后的 JAR，各自的 `/actuator/health` 返回 `UP`。
- Linux DSH `0.2.2-rc.5` 在隔离 profile 安装预览包，认证后的 Web 响应包含该插件的启动记录。侧栏点击、页面渲染和 Windows 联调待实机验证。
- 用 ARSI 锁文件固定修订的 AgentBundle SDK 校验论文 Bundle，并在 Linux DSH `0.2.2-rc.5` 隔离 profile 试装。DSH 逐项读取了 81 个 Skill 正文，也通过运行时文件系统读取了已安装的脚本、LaTeX 与海报模板、证明审计资料和评审连接器。共享指令随启动加载，Skill 正文在调用时加载。`node wiki/bootstrap.mjs` 核对了本机 OKF 固定修订。[论文 Skill 与执行依赖](../../services/agents/paper-agent/README.md#执行工具)
- `cx_verify.py --selftest` 通过 121 项引文比对检查。用合成资料验证了实验清单的种子展开与阶段依赖、评审停止判定、离线 HTML 渲染和 Overleaf 凭据保护。两个评审 MCP 连接器通过本机模拟 API 检查。
- 静态检查核对了 WikiSkill 的 Evaluator 绑定及三组用例互斥。完整 ARSI Runtime 的 Recipe 加载，以及真实评审、联网引文核验、编译、Overleaf 和远程实验待联调。
