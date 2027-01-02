# DSH 子模块与镜像

`vendor/dsh/` 是指向 DeepSeek Harness 官方仓库的 Git 子模块。主仓库记录子模块提交，当前基线为 `dsh-v0.4.0-rc.2`，与论文 AgentBundle、沙箱镜像及项目运行时一致。`dsh.lock.json` 同步记录官方来源、版本、tag 和完整提交号。[子模块配置](../.gitmodules) · [版本锁定](dsh.lock.json) · [论文 AgentBundle](../services/agents/paper-agent/bundle/bundle.yaml)

## 初始化工作区

新克隆可使用 `git clone --recurse-submodules`。已有工作区和 CI 在检出项目提交后，从仓库根目录运行下列命令。

```bash
git submodule update --init --recursive -- vendor/dsh vendor/dsh-claude-style
git submodule status -- vendor/dsh vendor/dsh-claude-style
```

若旧工作区迁移后因 `vendor/dsh/` 残留本地文件而提示目录非空，先把该目录移到仓库外的备份位置，再初始化子模块。

## 更新项目使用的版本

检查子模块工作区和暂存区，确认可切换后选定要验收的官方 tag。把下列 `dsh_tag` 改为该 tag，从仓库根目录执行。

```bash
dsh_tag=dsh-v0.4.0-rc.2
git -C vendor/dsh fetch origin tag "$dsh_tag"
git -C vendor/dsh switch --detach "refs/tags/$dsh_tag"
git -C vendor/dsh rev-parse HEAD
git diff --submodule=log -- vendor/dsh
```

同步更新 `dsh.lock.json` 与实际受影响的 AgentBundle 兼容声明、启动和发布配置。验证插件挂载、论文 AgentBundle 和 Benchmark 回归，记录客户端与云端使用的版本。验收通过后，在同一提交纳入 `vendor/dsh` 的指针、锁文件和配套改动。切换到已迁移的历史版本后，可用初始化命令恢复该版本记录的子模块提交。[开发验证入口](../workers/rsi/README.md#加载-dsh-原型插件)

## 同步镜像

`dsh-mirror` 是保存官方 `master` 历史的独立分支，和项目使用的子模块版本分别更新。获准同步镜像时，从官方仓库快进 `dsh-mirror`。发布镜像时核对 `origin`，按本次授权推送。

```bash
git fetch --no-tags --no-write-fetch-head https://github.com/deepseek-ai/deepseek-harness.git refs/heads/master:refs/heads/dsh-mirror
git log -1 --oneline dsh-mirror
```

## Claude Style 皮肤插件

`vendor/dsh-claude-style/` 是指向第三方 DSH Web 皮肤上游仓库的 Git 子模块，和 `vendor/dsh/` 同样管理，当前固定到 `v0.25.0`（MIT，要求 DSH `>=0.4.0-rc.2`），来源、tag 和完整提交号记录在 [dsh-claude-style.lock.json](dsh-claude-style.lock.json)。上游源码自带预构建的 `lib/`，挂载无需额外构建。

皮肤由 `packages/dsh-web-bundle/`（`paper-agent-web-bundle`）聚合：bundle 的 `dependencies` 声明皮肤包（`link:../dsh-claude-style`，指向子模块工作区），并自带 Cordis 补丁注册 `ui-skin-claude-style` 行。补丁分支让 DSH 安装本体把该 bundle 声明为 `apps/cli` 依赖，因此插件管理器将其列为安装内置（不可卸载），被聚合的皮肤包不出现在可卸载列表中。新克隆后在仓库根执行 `pnpm --dir packages/dsh-web-bundle install` 建立 bundle 的本地依赖链接（`node_modules/` 已忽略）。

挂载入口与 `packages/dsh-plugin` 平齐，在仓库根目录对目标 profile 执行：

```bash
dsh plugin --profile web add "link:$(pwd)/packages/dsh-web-bundle"
```

升级皮肤时，把子模块切到新的官方 tag 并更新锁定文件，再在 `packages/dsh-web-bundle/` 重新执行本地安装；聚合包与补丁分支无需变动。[插件主页](https://github.com/Nwflower/dsh-claude-style#readme)

### npm 安装的 DSH 运行时（无需编译）

也可以直接使用 npm 发布的官方预编译 `@deepseek-ai/dsh@0.4.0-rc.2`（任意 `npm install` 目录），对其安装清单做与源码补丁等价的修改，不需要 C 编译器：

1. 在 `<dsh 安装前缀>/node_modules/@deepseek-ai/dsh/package.json` 的 `dependencies` 中加入 `"paper-agent-web-bundle": "link:<仓库根>/packages/dsh-web-bundle"`（仓库根用绝对路径）；
2. 在 `<dsh 安装前缀>/node_modules/` 下建符号链接 `paper-agent-web-bundle -> <仓库根>/packages/dsh-web-bundle`；
3. 用该 CLI 挂载 profile：`node <dsh 安装前缀>/node_modules/@deepseek-ai/dsh/lib/bin.js plugin --profile web add "link:<仓库根>/packages/dsh-web-bundle"`；
4. 启动：`node <dsh 安装前缀>/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --patch "<仓库根>/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18091 --no-open`。

效果与源码补丁一致：插件管理页里 `paper-agent-web-bundle` 详情显示「代码来源：内置」，操作只有「停用插件 / 设置」，没有卸载按钮；皮肤组件 `ui-skin-claude-style` 状态为运行中。npm 运行时升级或重装后需重新打这处清单补丁。

## 从固定源码启动

从仓库根目录对已初始化的 `vendor/dsh/` 执行下列命令。Linux 构建需要本机 C 编译器（`sudo apt install build-essential`）：native addon（flock）在源码构建时本机编译；npm 安装的 DSH 使用官方预编译二进制，无需编译器。Node.js 和 pnpm 版本以当前检出的清单为准。安装步骤使用 `CI=true` 跳过 DSH 的 Git hooks 安装。[上游构建说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.2/README.md#run-from-source) · [工具链版本](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.2/package.json)

```bash
export DSH_HOME="$(mktemp -d)"
CI=true pnpm --dir vendor/dsh install --frozen-lockfile
pnpm --dir vendor/dsh run build
pnpm --dir vendor/dsh dsh plugin --profile web add "link:$(pwd)/packages/dsh-plugin"
pnpm --dir vendor/dsh dsh plugin --profile web add "link:$(pwd)/packages/dsh-web-bundle"
pnpm --dir vendor/dsh dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --no-open --host 127.0.0.1 --port 0
```

## 维护项目补丁

当前补丁：`paper-agent/dsh-v0.4.0-rc.2`，基线 tag `dsh-v0.4.0-rc.2`，补丁提交与基线记录在 [dsh.lock.json](dsh.lock.json)。补丁在 `apps/cli/package.json` 声明 `paper-agent-web-bundle`（link 到仓库根 `packages/dsh-web-bundle`），使聚合包随安装本体分发、插件管理器不可卸载；pnpm 对工作区外 `link:` 依赖写相对符号链接时少算一层目录，声明路径因此多用一层 `../`（`link:../../../../packages/dsh-web-bundle`），以安装后的实际链接落点为准。

Agent 拟修改 DSH 源码时，先向用户说明文件、原因、扩展点为何无法满足需求、预期影响和验证方法，并取得确认。获准后从所选官方提交创建独立补丁分支，记录基线和补丁提交号。项目选用补丁时，确认子模块配置的远端可检出该补丁提交。`dsh-mirror` 始终保留官方历史。[软件工程规范](../.agents/skills/software-standards/SKILL.md)
