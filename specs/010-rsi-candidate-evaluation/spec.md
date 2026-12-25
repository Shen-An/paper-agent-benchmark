# Feature Specification · ARSI 候选评测接入

**Feature Directory** `specs/010-rsi-candidate-evaluation`

**Created** 2026-12-25

**Status** 待实现（规格已就绪，尚未实施）

**关联变更** `paper-agent-benchmark-platform / R05`（对应父任务 `5.2`、`5.3` 的候选范围/Target/提议指令与沙箱生效部分、`FR-M6-04` 与 `FR-M6-05` 的候选生成与验证接入部分，以及 `AC-M6-02` 第 2 步四类候选验收）

**前置子需求** R04（三集、内部运行受理与凭证权限，见 [009](../009-rsi-splits-evidence-isolation/spec.md)）、R03（Docker 沙箱隔离，见 [006](../006-docker-sandbox-isolation/spec.md)）、R16（Benchmark 运行链与规则判分，见 [008](../008-benchmark-run-execution/spec.md)）、R23（受控模型通道与可比作用域，见 [007](../007-model-deployment-scope/spec.md)）、R15（用例与评测集，见 [004](../004-benchmark-cases-suites/spec.md)），均已交付或随 R04 交付。

**关联阅读** 详细设计：[03 RSI 策略可插拔详细设计](../../docs/design/03-rsi-strategy-pluggable-detailed-design.md)（§4.2 构造 1–4、§6.1、§6.2、§6.4、§6.6）；锁定 ARSI 提交：`791be8e7fb9c537e9bf19796a1db289028b24141`（[workers/rsi/arsi.version](../../workers/rsi/arsi.version)）。

## 1. 背景

R04 把 RSI 的三集准入、内部运行受理和证据权限建起来了，但候选仍然进不了沙箱，ARSI 这边也跑不起来：

1. `workers/rsi/extension/index.mjs` 的 `evaluator.paper-benchmark` 只会 `throw new Error('Paper Benchmark evaluator requires a connected Benchmark worker.')`。
2. `workers/rsi/recipe.yaml` 还写着最新上游已删除的 `application.agentbundle`；`validate.mjs` 还在 `import('agent-bundle-core')` 调 `createBundleSdk()`，按最新 ARSI 跑会直接报错。
3. `workers/rsi/target.yaml` 用目录通配 `plugins/paper-instructions/skills` 开放全部约 81 个 Skill 的增删改，`paper-behavior.md` 还不存在，`index.js` 只读 `AGENTS.md`。
4. 沙箱执行链只认镜像里烘焙的 Bundle：`SandboxRunner` 校验 `bundleDir` 摘要必须等于镜像 label `paper-agent.bundle-digest` 才放行，且不把这个目录挂进容器；`WorkerRunExecutor` 固定传 `new AgentBundle("baked", null, bundleDigest)`。

本小需求把「单候选生成 → 范围护栏校验 → 打包进平台 → 沙箱实际加载该候选做题 → 结果映射成 ARSI 合法 Measurement」这一条链路打通，并用 Spike 证明它能在锁定的 ARSI `application.harness` 下运行。底座仍然只依赖 Benchmark 执行链，不写死具体提议策略；多轮循环、DEC-05 晋级选择、Memory/Reflection 和自动独立测试归 R06。

## 2. 范围

### 2.1 本批交付

#### 1. 行为 Prompt 基线改造与基线发布/镜像同步（一次性工程变更）

- 新增文件 `services/agents/paper-agent/bundle/plugins/paper-instructions/prompts/paper-behavior.md`：初始行为 Prompt 非空、UTF-8，内容承载论文 Agent 可迭代的行为要求（例如引用前核对表号与实验条件、证据不足时显式说明），与 `AGENTS.md`（基础角色、安全与不可改约束）分开。
- 修改 `services/agents/paper-agent/bundle/plugins/paper-instructions/index.js`：保留现有 `ctx.systemPrompt.section({ name: 'paper-agent:instructions', order: 3300, interpolate: false, text: ...AGENTS.md... })` 不变，新增第二个 section：
  - 名称 `paper-agent:behavior`，`order: 3310`（排在基础 instructions 之后），`interpolate: false`（防止候选文本中的 `${...}` 或模板语法被执行插值）；
  - 文本读取 `readFileSync(new URL('./prompts/paper-behavior.md', import.meta.url), 'utf8')`；
  - 不在 `index.js` 里硬编码行为正文，不读取环境变量决定读哪份 Prompt（始终读所在 Bundle 目录内的文件）。
- `prepare-bundle.py` 无需改动组装规则：`shutil.copytree(bundle_src, ...)` 已包含 `plugins/paper-instructions/prompts/paper-behavior.md`；实现时补充一条断言/测试确认组装输出包含 `prompts/paper-behavior.md`、`AGENTS.md` 和 `skills/`。
- 基线发布与镜像配套更新（必须一起做，否则 H0 与候选的加载代码不一致）：
  - 用 `services/benchmark-platform/sandbox-runner/scripts/build-image.sh`（内部调 `prepare-bundle.py` 计算 `BUNDLE_DIGEST` 并通过 `ARG BUNDLE_DIGEST` 写入镜像 label `paper-agent.bundle-digest`）基于更新后的 `services/agents/paper-agent` 构建新评测镜像，记录：
    - 镜像 ID 十六进制摘要 `evalImageDigest`（`docker image inspect <image> --format '{{.Id}}'` 去掉 `sha256:` 前缀的 64 位 hex，与 008 `seed-eval-fixtures.py` 一致）；
    - 镜像 label `paper-agent.bundle-digest`（应等于对组装目录执行 `prepare-bundle.py --bundle-dir ... --digest-only` 得到的摘要）。
  - 参照 `deploy/scripts/seed-eval-fixtures.py` 与 `ReleaseFixtureTool.java` 的 ES384 签名登记流程，登记一个新的基线 `agent_releases`（`version` 递增、`manifest.bundleDigest` 等于上述镜像 label、`manifest.evalImageDigest` 等于上述镜像 ID hex、`capabilities` 与 `contractVersion` 与论文 Agent 一致），通过 `POST /api/v1/admin/agents/paper-agent/releases` 真实接口写入；该发布作为后续 R05/R06 实验的 `baseReleaseId`。
  - 保证不变量：对同一实验中所有运行（H0 的基线运行与任意候选运行），`evalImageDigest` 完全相同；候选资源树只改白名单 Markdown 文件，其 `index.js` 与基线镜像内 `index.js` 字节一致（`sha256` 相等）。

#### 2. 动态 Target 生成与候选范围双检（替换静态全目录通配）

- 移除仓库 `workers/rsi/target.yaml` 中「整目录 `plugins/paper-instructions/skills` + `changes: [create, modify, delete]`」的默认写法，改为：
  - `target.yaml` 是每次实验按 R04 冻结的 `targetScope` 动态生成的产物，存放于该实验独立工作目录（如 `workers/rsi/.work/<experimentId>/target.yaml`，`.work/` 确认列入 `.gitignore`）；仓库根保留一份示例说明或模板，不再被实验默认共用。
  - 生成函数 `buildTargetSchema(targetScope, baselineTree)`（放在 `workers/rsi/` 共享模块，供 Recipe 生成与校验共用）规则：
    - `targetScope.prompt === true` 时加入条目：`path: plugins/paper-instructions/prompts/paper-behavior.md`、`kind: file`、`changes: [modify]`、`include: ['paper-behavior.md']`、`content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }`。
    - `targetScope.skills` 中每个名字 `s` 加入条目：`path: plugins/paper-instructions/skills/<s>/SKILL.md`、`kind: file`、`changes: [modify]`、`include: ['SKILL.md']`、`content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }`；所有条目按 `path` 字典序排序输出，保证生成结果确定。
    - 若所选 Skill 路径在基线资源树（`baselineTree`）中不存在对应文件，生成时即报错拒绝启动实验（错误信息标明缺失的 Skill 路径），不生成指向不存在文件的 Target。
    - `protected` 固定包含：`bundle.yaml`、`agent.yaml`、`dependencies.lock`、`**/AGENTS.md`、`**/package.json`、`**/index.js`、`**/cordis.patch.yml`、`**/.env`、`**/.env.*`（黑名单与 `entries` 无交集，且 `protected` 在 ARSI `checkTarget` 中优先拦截）。
    - `constraints`：`maxChangedFiles` 默认 `4`（可配置更小值 `1..4`；若 `entries` 数小于配置值，取 `min(配置值, entries.length)`，且 `entries` 非空时该值至少为 `1`）、`maxChangedBytes` 默认 `65536`（可配置更小正整数）。不设置 `maxChangedSubtrees`（条目已精确到单文件）。
  - 传给 `proposer` 的输入除 `parent`、`goal`、`evidenceRefs` 外，在 `editConstraints` 中带上 `{ allowedPaths: [全部白名单 entry.path], maxChangedFiles, maxChangedBytes }`（ARSI `ProposerInput` 与 `checkTarget` 原生支持 `editConstraints.allowedPaths/maxChangedFiles/maxChangedBytes`）。
- 提交后独立二次校验 `verifyCandidateDiff(parentFiles, candidateFiles, targetSpec)`（不信任 Proposer 自述，也不只依赖 ARSI 内部 Target）：
  - 输入为两份规范化文件映射 `Map<path, { mode, bytes }>`（来自 ARSI `FileTreeArtifact`，经 `parseFileTree` 校验过路径合法、无重复、非绝对路径、无 `..`、mode 合法），`targetSpec` 含 `{ allowedPaths, protectedPatterns, maxChangedFiles, maxChangedBytes }`：
    1. 集合比对计算 `added`、`deleted`、`modified`（内容字节不同）与 `modeChanged`；候选只允许 `modify`，任何 `added` 或 `deleted` 都判 `passed=false`、`reasonCode='TARGET_CHANGE_TYPE_NOT_ALLOWED'`（删除授权文件在默认限额内也优先命中此码）。
    2. 任一变更文件 `mode` 与父版本不同判越界（`TARGET_MODE_CHANGED`）。
    3. 每个变更路径必须在 `allowedPaths` 中且不匹配 `protectedPatterns`（防止 Target 配置被意外改坏时的双保险），否则 `reasonCode='TARGET_PATH_NOT_ALLOWED'` 并返回具体违规路径列表 `violatedPaths`。
    4. 变更文件总数 `> maxChangedFiles` 判 `TARGET_MAX_FILES_EXCEEDED`；变更后文件的新字节数之和（`added`+`modified` 的新大小加上 `deleted` 的原大小）`> maxChangedBytes` 判 `TARGET_MAX_BYTES_EXCEEDED`（与 ARSI `checkTarget` 的字节统计口径一致）；任一修改/新增后文件为 `0` 字节或非合法 UTF-8（`TextDecoder('utf-8', { fatal: true })`）判 `TARGET_CONTENT_INVALID`。
  - 输出规范对象：`{ passed, reasonCode, changedPaths, addedPaths, deletedPaths, modifiedPaths, violatedPaths, changedBytes, diff }`；`diff` 为按路径排序的数组，每项 `{ path, change: 'modify'|'create'|'delete', beforeSha256, afterSha256, beforeBytes, afterBytes, summary }`（`summary` 为简短变更摘要或统一 diff 片段，单文件摘要截断在 ≤ 2000 字符内，供 `rsi_rounds.candidate_diff` JSON 落库）。判定顺序固定为：增删类型 → `mode` → 路径白名单 → 文件数限额 → 字节限额与 UTF-8/非空，命中哪条返回哪个 `reasonCode`（便于测试稳定断言）。
  - 同时保留 ARSI `application.harness` 自身的提交校验：候选在 `application.harness` 内提交时上游已执行 Target `checkTarget`、`verifyActivation`、`verifyFields` 与 `candidateResourceDigest`（见上游 `src/plugins/application-harness/service.ts` 与 `resources.ts`）；上述二次校验在其之上独立再做一遍全文件集比对，两道都通过才算合规候选。

#### 3. 候选身份、Bundle 打包上传（平台复核入 S3）与 Worker 解包挂载进沙箱

- 候选身份与两种摘要的区分（全项目统一口径）：
  - `bundleDigest`（平台口径，`64` 位小写 hex）：对完整 `/opt/paper-agent-bundle` 等价文件树（含 `bundle.yaml`、`agent.yaml`、`dependencies.lock` 和 `plugins/paper-instructions/...`）执行规范摘要算法（与 `prepare-bundle.py` 和 `SandboxRunner.computeBundleDigest` 完全一致：按相对 POSIX 路径 UTF-8 字节序排序，依次拼接 `rel + "\0" + sha256hex(fileBytes) + "\n"` 后取整体 SHA-256）。它是沙箱挂载与平台运行清单使用的唯一 Bundle 内容地址。
  - `resourceDigest`（ARSI 口径）：`application.harness` 内部 `candidateResourceDigest` 计算的资源摘要，仅用于 ARSI Runtime 内部候选校验；不替代 `bundleDigest` 写入 `benchmark_runs` 清单。
  - `candidateVersion` 标签格式：内容寻址的 `'cand-' + bundleDigest前16位`（共 21 字符，满足 `VARCHAR(64)`）。同一内容在任何轮次都有同一个 `candidateVersion`；`bundleDigest` 一并存储在 `rsi_rounds.bundle_digest` 和运行清单中可进一步核验。当候选文件集 `bundleDigest` 等于基线发布 `bundle_digest`（即初始基线 H0 内容）时，走 `agentReleaseId` 分支。
- 基线 Bundle 获取与准备脚本：
  - 新增运维准备脚本 `deploy/scripts/prepare-rsi-baseline.py`：在 WSL 环境完成①基于当前 `services/agents/paper-agent` 执行 `prepare-bundle.py` 组装基线目录并计算 `bundleDigest`；②调用 `build-image.sh` 构建/获取基线评测镜像并读取 `evalImageDigest` 与镜像 label `paper-agent.bundle-digest`（断言三者一致）；③把组装 Bundle 打包为规范 zip（条目按路径字典序、mtime 固定 `1980-01-01T00:00:00Z`、普通文件 `0644`）上传 S3 `rsi/base-bundles/<bundleDigest>.zip`（使用 S3 应用凭证上传，与 008 Worker 相同桶）；④参照 `seed-eval-fixtures.py` 与 `ReleaseFixtureTool.java` 用 ES384 私钥签名发布清单并通过 `POST /api/v1/admin/agents/paper-agent/releases` 登记新 `agent_releases`；⑤输出 JSON `{ baseReleaseId, baseBundleDigest, evalImageDigest, imageRef }` 供实验创建与验收脚本复用。平台运行时只从 S3 读取基线 zip（平台容器不挂载 `/var/run/docker.sock`）。
  - 平台获取基线文件树内部方法 `loadBaseBundleTree(baseRelease)`：从 S3 读 `rsi/base-bundles/<baseRelease.bundle_digest>.zip`，安全解包并计算摘要必须等于 `baseRelease.bundle_digest`（不等说明基线制品缺失或损坏，抛内部依赖错误或返回 `503`，绝不拿错文件比对）。
- 平台内部候选 Bundle 上传接口 `POST /internal/v1/rsi/bundles`（挂 `/internal/v1/rsi` 前缀，受 R04 `rsitok` 拦截器保护，仅 `RSI_RUNNER` 且 `experimentId == token.experimentId`；`RSI_OPTIMIZER` 返回 `403`，未认证返回 `401`，未配置 `PAPER_AGENT_RSI_TOKEN_SECRET` 返回 `503 RSI_TOKEN_AUTH_DISABLED`）：
  - 传输格式：`multipart/form-data`，字段 `experimentId`（字符串）与 `bundle`（zip 文件）；配置 Spring `spring.servlet.multipart.max-file-size` 与 `max-request-size` 为 `32MB`，接口同时限制 zip ≤ `32MB`、解压后总字节 ≤ `64MB`、文件条目数 ≤ `2000`。可选表单字段 `parentCandidateVersion`（用于按父版本复核单轮变更文件数/字节限额）。
  - 安全与内容校验（平台服务端独立执行，不信客户端自报摘要）：
    1. zip 条目检查：拒绝 `..` 段、反斜杠 `\`、以 `/` 开头、盘符（`^[A-Za-z]:`）、空路径段、重复路径；拒绝软链接或非常规文件条目（Unix mode symlink 位 `0120000` 等，纯目录条目允许并忽略）；拒绝包含 `.git`、`node_modules`、`__pycache__`、`.dsh`、`.rsi`、`.ssh`、`.aws` 等私有状态目录（与 ARSI `checkSourceTree` 对齐）以及 `.env`、`.env.*`、`.npmrc`、私钥文件（`.pem`/`.key`/`id_rsa`）等敏感文件名。
    2. 必需文件齐全：`bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/index.js`、`plugins/paper-instructions/package.json`、`plugins/paper-instructions/AGENTS.md`、`plugins/paper-instructions/prompts/paper-behavior.md` 必须存在且非空，缺一返回 `422 INVALID_BUNDLE_ARCHIVE`。
    3. 解压到平台临时目录，用共享 Java 摘要工具计算 `bundleDigest`。
    4. 基线保护文件与白名单复核：用 `loadBaseBundleTree` 取出该实验基线发布的基线文件树，先确认 `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/index.js`、`package.json`、`cordis.patch.yml`、`AGENTS.md` 在候选中与基线逐字节相同（`sha256` 相等），不相同返回 `422 RSI_TARGET_VIOLATION`（`violatedPaths` 列出这些保护文件）；再比较完整文件集合得到候选相对基线的差异路径集 `diffFromBase`，要求 `diffFromBase` 的每个路径都属于该实验冻结 `targetScope` 展开的白名单路径集（`prompt=true` → `plugins/paper-instructions/prompts/paper-behavior.md`；`skills` 每个 `s` → `plugins/paper-instructions/skills/<s>/SKILL.md`），否则返回 `422 RSI_TARGET_VIOLATION`。若传了 `parentCandidateVersion` 且不等于 `baseReleaseId`，还要求它属于本实验已登记轮次的 `candidate_version`（否则 `422 RSI_CANDIDATE_UNREGISTERED`），并从对应 S3 候选 zip 读取父版本文件树，对「父版本 → 候选」跑一遍 `maxChangedFiles`（默认 4）与 `maxChangedBytes`（默认 65536）限额检查，超限返回 `422 RSI_TARGET_VIOLATION`（附超限说明）。注意：相对基线 `diffFromBase` 可能包含多轮累积改动（第 1 轮改了 Prompt、第 2 轮又改了 Skill），累计改动文件数可以超过单轮限额——只要都在 `targetScope` 白名单内即合法，`maxChangedFiles` 只约束「相对本轮父版本」的单轮增量。单文件大小上限（`content.maxBytes` = `65536`）与 UTF-8 合法性对每个白名单文件本身校验。
    5. 全部通过后，平台把规范 zip（重打包为规范化条目顺序与固定 mtime，确保字节确定）上传到 S3 `rsi/bundles/<bundleDigest>.zip`（若对象已存在且回读摘要一致则不重复上传），返回 `201`（新对象）或 `200`（复用）：`{ bundleDigest, objectKey: "rsi/bundles/<bundleDigest>.zip", sizeBytes, fileCount }`。
  - 代码复用：在 `sandbox-runner` 模块将规范摘要逻辑提供为公开静态工具方法（保留 `SandboxRunner.computeBundleDigest(Path)` 原签名委托给它，另提供对内存文件映射计算的等价重载），`platform-app` 的 `pom.xml` 增加对 `sandbox-runner` 的依赖（该模块为纯 Java 轻量模块，仅依赖 Jackson，无 Spring/Docker 依赖）复用同一实现；加跨语言单测证明 Java 计算结果与 `prepare-bundle.py --digest-only` 完全一致。

- Worker 侧候选 Bundle 解包、核验与只读挂载（打通构造 1）：
  - `WorkerConfig` 新增环境变量配置（与 `CORPUS_STORE_DIR`/`CORPUS_STORE_HOST_DIR` 同风格）：
    - `BUNDLE_STORE_DIR`（Worker 容器内目录，默认 `/var/lib/pa-worker/bundles`）：Worker 解包、算摘要和传给 `SandboxRunner` 做本地摘要校验的路径；
    - `BUNDLE_STORE_HOST_DIR`（Docker 宿主机目录，默认 `/var/lib/paper-agent-bundles`）：传给 `docker run --mount` 的宿主真实路径；
    - `WORKER_BUNDLE_CACHE_MAX`（可选，默认 `64` 个候选包目录，超出按 LRU 清理未在使用中的旧缓存目录）。
  - Compose `deploy/compose/docker-compose.eval.yml` 给常规 `benchmark-worker` 与 `benchmark-worker-rsi` 配置同一宿主目录 bind mount，例如 `"${BUNDLE_STORE_HOST_DIR:-/var/lib/paper-agent-bundles}:/var/lib/pa-worker/bundles"`（并在 `.env.example` 补充 `BUNDLE_STORE_HOST_DIR`）。宿主默认目录固定放在 `/var/lib/paper-agent-bundles`（与 `CORPUS_STORE_HOST_DIR` 一样避开 WSL `/tmp` 的 snap dockerd 命名空间坑；部署脚本/验收前 `mkdir -p` 确保存在且 Worker 容器可写、dockerd 可读）。`WorkerRunExecutor` 传给 `AgentBundle` 第 4 字段的 `hostBindSource` 为 `<BUNDLE_STORE_HOST_DIR>/<bundleDigest>`，`bundleDir` 传 `<BUNDLE_STORE_DIR>/<bundleDigest>` 供本地校验。
  - `WorkerRunExecutor` 按清单分支构造沙箱请求（移除 R04 临时的 `CANDIDATE_BUNDLE_MOUNT_NOT_IMPLEMENTED` 占位）：
    - 普通回归（`manifest.runPurpose == 'REGRESSION'`）与 RSI 基线分支（`runPurpose` 为 `RSI_*` 且 `agent.candidateVersion == null`）：保持现有 `new AgentBundle("baked", null, bundleDigest)` 不变，沙箱继续使用镜像烘焙 Bundle。
    - RSI 候选分支（`runPurpose` 为 `RSI_*` 且 `agent.candidateVersion != null`）：
      1. 从清单 `agent.bundleArtifact.objectKey`（固定为 `rsi/bundles/<bundleDigest>.zip`）从 S3 下载 zip 到 Worker 临时文件；
      2. 在 Worker 侧独立做 zip 安全解包（防穿越、防软链接、大小与条目上限检查，解压到同级临时目录 `<BUNDLE_STORE_DIR>/.tmp-<digest>-<uuid>`）；
      3. 对解包目录运行 `SandboxRunner.computeBundleDigest(dir)`，要求严格等于清单 `agent.bundleDigest`（不一致则该用例判 `INFRA_ERROR`，`reason` 写 `BUNDLE_DIGEST_MISMATCH` 详情，绝不执行来源不明文件）；原子 `rename` 到 `<BUNDLE_STORE_DIR>/<bundleDigest>`（目标已存在时复核目标摘要相等后复用并删除临时目录）；把就位目录内文件设为只读（移除写权限），并用引用计数保护活动执行正在使用的目录不被 LRU 清理。
      4. 构造 `AgentBundle("baked-candidate", localBundleDir, bundleDigest, hostBindSourcePath)`（`SandboxRunner` 判断逻辑以 `hostBindSource` 是否非空为准）。
  - `SandboxExecutionRequest.AgentBundle` 与 `SandboxRunner` 改造：
    - `AgentBundle` record 增加第 4 个字段 `String hostBindSource`，并提供三参数兼容构造器 `AgentBundle(String mode, String bundleDir, String bundleDigest)` 委托四参数 `(mode, bundleDir, bundleDigest, null)`，保证 006/008 既有调用与测试无需改动即可编译。
    - 当 `hostBindSource == null`（`null` 或空白字符串按 `null` 处理）：完全走现有逻辑（镜像 label 相等性校验、不挂载 `bundleDir`），行为逐字节不变。
    - 当 `hostBindSource` 非空白时，依次严格校验（任一不满足抛 `SandboxValidationException` 拒绝启动容器）：
      a. `bundleDir` 非空且为已存在普通目录，本地 `computeBundleDigest(bundleDir)` 等于非空的 `bundle.bundleDigest`（否则 `BUNDLE_DIGEST_MISMATCH`）；
      b. 跳过 `bundleDir` 摘要与镜像 label `paper-agent.bundle-digest` 的相等校验（374–376 行），允许候选 `bundleDigest` 不同于镜像 label；但 `evalImageDigest` 与镜像匹配校验、`LOCKED_DSH_VERSION` 校验（355–357 行）、资源限额/非 root/只读根/禁外网/语料只读等 006 全部约束保持不变；
      c. `Paths.get(hostBindSource).toAbsolutePath().normalize()` 结果 `hostNorm` 必须位于 `SandboxRunnerConfig` 新增的 `bundleStoreHostDir`（同样规范化）之内（`hostNorm.startsWith(bundleStoreHostDirNorm)` 且 `!hostNorm.equals(bundleStoreHostDirNorm)`），且末级目录名 `hostNorm.getFileName().toString()` 等于 `bundle.bundleDigest`（不满足抛 `INVALID_BUNDLE`，说明 `hostBindSource` 越界或目录名不符）。
    - `SandboxRunnerConfig` 增加 `bundleStoreHostDir` 字段与读取 `BUNDLE_STORE_HOST_DIR`（默认 `/var/lib/paper-agent-bundles`）的配置入口；保留原有构造器/工厂方法兼容性（`hostBindSource == null` 时不使用该字段，不影响既有测试）。
    - 容器启动参数（`runWithSlot` 拼 `docker run` 参数处，紧挨现有语料 bind mount 之后）在 `hostBindSource != null` 时追加：`--mount type=bind,source=<hostNorm>,target=/opt/paper-agent-bundle,readonly`。目标路径固定 `/opt/paper-agent-bundle`（与 `buildOverlay` 的 `customSkillDirs: [/opt/paper-agent-bundle/plugins/paper-instructions/skills]` 和插件入口 `/opt/paper-agent-bundle/plugins/paper-instructions/index.js` 精确对齐）。不修改容器内非 root 用户、不加特权、不发布端口。
    - 触发入口隔离：`hostBindSource` 只能由 `WorkerRunExecutor` 在读取平台下发的 `frozenManifest` 后推导——条件为 `manifest.runPurpose` 属于 `{"RSI_TRAIN","RSI_VAL","RSI_TEST"}` 且 `manifest.agent.candidateVersion` 非空。公开 `POST /api/v1/admin/benchmark-runs` 创建的清单 `runPurpose` 恒为 `REGRESSION`，永远进不了该分支；Worker 结果回写接口不接受外部传入 `hostBindSource`。
  - 实际加载证据归因（证明「跑的确实是这个候选」）：
    - `SandboxRunner` 计算沙箱包内关键文件摘要并核对容器内挂载视图：由于容器内非 root 沙箱执行完 DSH 后进程退出无法 `docker exec`，固定采用在沙箱运行脚本包装层（`entrypoint.sh` 启动 DSH 前）计算 `/opt/paper-agent-bundle/plugins/paper-instructions/prompts/paper-behavior.md` 与 `index.js` 的 sha256 并写入命名卷运行目录 `/workspace/run/bundle-attribution.json`，执行结束清理前由 Worker/`SandboxRunner` 从产物收集目录读取。`SandboxExecutionResult` 新增 `bundleAttribution`（`Map<String, Object>`，新增构造参数并提供原签名兼容构造器委托空 Map，避免破坏既有测试编译），内容含：
      - `bundleDigest`（本次执行声明并核验的包摘要）、`evalImageDigest`、`bundleMountMode`（`"baked"` 或 `"bind-readonly"`）、`paperBehaviorSha256`（宿主侧对应 `bundleDir` 或镜像内文件 sha256）、`indexJsSha256`、`containerPaperBehaviorSha256`（容器内 `/opt/paper-agent-bundle/...` 实测 sha256，读自 `bundle-attribution.json`）；候选挂载模式下若 `containerPaperBehaviorSha256` 与 `paperBehaviorSha256` 不等或缺失，Worker 将该用例判 `INFRA_ERROR` 并在 `reason` 标明 `BUNDLE_ATTRIBUTION_MISMATCH`。
    - `WorkerRunExecutor` 为每条沙箱结果向 `evidence` 列表追加一项（满足 008 `EvidenceItem` 结构）：`evidenceId: "ev-bundle-attribution"`、`type: "ATTRIBUTION"`、`summary` 为紧凑 JSON 字符串（含上述全部归因键，总长度 < 1000 字符）、`locator: "plugins/paper-instructions/prompts/paper-behavior.md"`（不带 S3 大对象字段，内联返回）。验收通过运行详情 `caseResults[].evidence` 即可读到。

#### 4. Proposer 指令与 Recipe 目标形态（对齐最新 ARSI）

- `workers/rsi/proposer.md`（新增，基于锁定提交 `791be8e7` 的 `src/policies/wikiskill/proposer.md` 改写）：
  - 明确实验允许修改行为 Prompt `plugins/paper-instructions/prompts/paper-behavior.md` 或指定 `SKILL.md`（覆盖上游默认只改 Skill 的倾向），可改白名单路径与限额以输入中的 `editConstraints` / Target 描述为准；
  - 对应最新 `proposer.agent` 默认 `delivery: files`：直接编辑工作区 `candidate/` 下获准文件，不输出旧版 `edits` JSON；最终回复说明改动动机、引用的训练证据（用例 ID）、与经验模式的关联、适用范围和潜在回归风险；
  - 一次聚焦一个可复用行为机制，不捆绑无关改动；对照训练成功案例检查避免误伤；严禁把某道题的答案、期望值、`check` ID、特定论文 slug/表号/偶发实体硬编码进 Prompt/Skill，不把训练集个案阈值当全局规则；严禁改工具代码、`index.js`、`package.json`、`AGENTS.md`、权限与评测设置；证据不足以支撑改动时不修改任何文件并说明理由（由运行时产生 `no-change`）；
  - 注明 `SKILL.md` frontmatter 的 `name` 与 `description` 必须按上游要求序列化为单行带引号 YAML 字符串，正文非空（满足 `checkHarnessInventory` 的 `validateSkills`）。
- `workers/rsi/recipe.yaml` 更新为最新 `application.harness` 形态，并提供按实验上下文生成实验专属 Recipe 与动态 `target.yaml` 的脚本/函数（R05 支持最小单候选 Spike Policy 与单候选执行入口；完整 `policy.paper-wikiskill` 归 R06）：
  - `schemaVersion: rsi.recipe/v1`，`id: paper-agent-wikiskill`；
  - `application: { plugin: application.harness, config: { target: { schema: <动态 target.yaml 路径> }, baseline: { directory: <基线组装目录> } } }`（`root` 默认 `resources`；不设置 `harness` 字段以避免绑定 ARSI 自带 Solver 沙箱 SDK 资源解析；不设置 `resources`）；
  - `policy`：R05 `recipe.yaml` 的 `policy.id` 写 `policy.paper-wikiskill`（先提供可被 `Recipe.load` 加载的最小步骤骨架或注册路径，R06 替换为完整多轮版本；本批明确不承诺多轮晋级语义）。Spike 测试也可用独立的最小测试 Policy（如 `policy.paper-spike`）直接串联 `propose → validate` 验证桥接；
  - `bindings`：显式绑定 `agent`（`agent.pi`，`model: ${OPTIMIZER_MODEL}`、`base_url: ${OPTIMIZER_ENDPOINT}`、`api_key: ${OPTIMIZER_API_KEY}`、`timeoutMs: 1800000`、`executionTimeoutMs: 3600000`）、`proposer`（`proposer.agent`，`agentRef: agent`、`prompt: ./proposer.md`、`evidenceView: training-summary`、`delivery: files`）、`evaluator`（`evaluator.paper-benchmark`，`config` 含 `platformBaseUrl`、`experimentId`（环境变量占位 `${PAPER_AGENT_EXPERIMENT_ID}`）、`runnerTokenEnv: "PAPER_AGENT_RSI_RUNNER_TOKEN"`、`pollIntervalMs: 3000`、`runTimeoutMs: 3600000`）；R05 最小 Policy 的 `require` 不声明 `selector`（`selector.paper-dec05` 在 R06 实现后绑定）；
  - `budget`：`elapsedWallMs`（默认 `7200000`，Spike 用 `1800000`）、`evaluationRuns`（如 `12`）、`operations`（如 `200`）；
  - `.gitignore` 覆盖 `workers/rsi/.work/`、`workers/rsi/.upstream/`（若上游检出目录在 `workers/rsi/.upstream/arsi-source`，确认 `.upstream/` 已被忽略，以根 `.gitignore` 实际规则为准）；环境变量名与说明写入 `workers/rsi/README.md`，真实密钥/令牌不入库。

#### 5. 真实 `evaluator.paper-benchmark`（替换抛错桩，实现 `contract.agentbench`）

- 接口契约：实现上游导出的 `agentbenchContract`（`contract.agentbench`，保持同一 contract 对象或 schema/digest 完全一致，确保 `require.evaluator.contract: contract.agentbench` 的 `Registry.assertContract` 通过）：
  - `execute(input, context)` 入参严格为 `{ candidateRef: string, taskIds: string[] }`（上游 `additionalProperties: false`，不能在 `with` 里塞 `rsiRoundNo` 等额外字段）；返回严格为 `{ measurementRef: string }`（同样 `additionalProperties: false`）。
  - `configSchema`：`{ type: 'object', additionalProperties: false, required: ['platformBaseUrl','experimentId'], properties: { platformBaseUrl: { type: 'string', minLength: 1 }, experimentId: { type: 'string', minLength: 1 }, runnerTokenEnv: { type: 'string', default: 'PAPER_AGENT_RSI_RUNNER_TOKEN' }, pollIntervalMs: { type: 'integer', minimum: 200 }, runTimeoutMs: { type: 'integer', minimum: 1000 } } }`（`pollIntervalMs` 与 `runTimeoutMs` 代码默认值分别为 `3000` 与 `3600000`）。令牌本体从 `process.env[runnerTokenEnv]` 读取，读不到时在首次执行直接抛 `RUNNER_TOKEN_MISSING`（配置缺失属编排错误，不写成候选业务失败 Measurement）；日志与配置快照绝不打印令牌值。
- 用途与轮次推导（因为 `input` 只有 `candidateRef` 与 `taskIds`）：
  - 用途推导：用 `RSI_RUNNER` 令牌调 R04 `GET /internal/v1/rsi/experiments/{experimentId}`（HTTP 超时 15s，网络瞬断最多重试 3 次），取 `suites.train.benchmarkCaseIds`、`suites.val.benchmarkCaseIds`、`suites.test.benchmarkCaseIds`，把 `input.taskIds` 排序后的数组与三者排序后数组逐一比对，必须精确等于其中一个，对应 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`；都不匹配说明 Policy 传了非冻结集题目，抛错（code `TASK_SET_MISMATCH`，属编排配置错误）。
  - `rsiRoundNo` 推导：用 `context.facts` 持久化每实验执行游标（fact kind `'rsi-paper-bridge-state'`，id = `experimentId`；`read` 因 `ENOENT` 失败时按初始值处理），结合 `context.callId` 保证同一 Evaluator 步骤重试不重复加轮：
    - 初始结构 `{ currentRound: 0, lastTrainCallId: null, baselineValCallId: null, baselineValRunId: null, baselineDurationMs: null }`（后两个字段记录轮前基线验证的平台 `runId` 与实际墙钟毫秒数，供 R06 `budget_guard` 健康检查和测试墙钟预估读取）；
    - `RSI_TRAIN`：若 `callId != lastTrainCallId`，写回 `{ ...state, currentRound: state.currentRound + 1, lastTrainCallId: context.callId }`；`rsiRoundNo = 新 currentRound`（首轮训练为 `1`）；若 `callId == lastTrainCallId` 直接取 `state.currentRound`；
    - `RSI_VAL`：若 `state.baselineValCallId == null`，先写回 `{ ...state, baselineValCallId: context.callId }`，本次 `rsiRoundNo = 0`（拿到 `runId` 后补记 `baselineValRunId = runId`，轮询终态后补记 `baselineDurationMs`）；若 `context.callId == state.baselineValCallId` 也返回 `0`；其余情况 `rsiRoundNo = Math.max(1, state.currentRound)`；
    - `RSI_TEST`：固定 `rsiRoundNo = 0`（R04 规定 `RSI_TEST` 的 `rsi_round_no` 恒为 `0`）；
    - 边界保护：若推导出的 `rsiRoundNo` 超出实验 `maxRounds`（例如异常重试产生了新 `callId` 导致训练轮计数超上限），抛错交上层处理，不静默取模映射到旧轮次。
- 候选解析、护栏、登记与运行提交（幂等）：
  1. `context.signal.throwIfAborted()`；记录 ISO `startedAt`。
  2. `cand = await context.readCandidate(input.candidateRef)`；`candidateTree = parseFileTree(await context.artifacts.readJson(cand.artifactRef))`。计算候选 `bundleDigest`（共享规范摘要 JS 纯函数，按 path UTF-8 字节序排序，算法与 Java 一致）。
  3. 读 `meta = await context.applicationMetadata()`，`initial = await context.readCandidate(meta.initialCandidateRef)` 得初始候选树（缓存一次）及其 `baselineBundleDigest`；读实验上下文取 `baseReleaseId`（及其 `baseBundleDigest`，取实验 `baseBundleDigest`）、`targetScope` 与由 `buildTargetSchema` 同一模块推导的 `targetSpec`（`allowedPaths` 等）。
  4. 判定被测主体 `subject`：
     - 当 `runPurpose == 'RSI_VAL' && rsiRoundNo == 0`（轮前基线验证）或候选 `bundleDigest == baselineBundleDigest`（内容与 H0 完全相同）：`subject = { kind: 'release', agentReleaseId: baseReleaseId, candidateVersion: null, bundleDigest: baseReleaseBundleDigest }`，父/被测标签为 `baseReleaseId`。
     - 其他情况（真实候选分支）：取父版本引用 `parentCandRef = cand.parentRef ?? meta.initialCandidateRef`，从 `parentTree` 计算 `parentBundleDigest` 与父标签（`parentBundleDigest == baselineBundleDigest` 时父标签为 `baseReleaseId`，否则为 `'cand-' + parentBundleDigest.slice(0,16)`）。运行 `verifyCandidateDiff(parentTree, candidateTree, targetSpec)`：若 `passed == false`，执行本节后面的「护栏拒绝 Measurement」分支并返回（不打包、不上传、不跑沙箱）。
     - 真实候选分支的后续动作：`candidateVersion = 'cand-' + candidateBundleDigest.slice(0, 16)`；将候选树打成规范 zip（按路径字典序、固定 mtime `1980-01-01T00:00:00Z`、文件权限 `0644`），用 `multipart/form-data` 调 `POST /internal/v1/rsi/bundles`（附 `experimentId` 与 `parentCandidateVersion = 父标签`）上传并核对返回的 `bundleDigest` 等于本地计算值（不等抛 `BUNDLE_DIGEST_MISMATCH` 实现错误）；`objectKey = "rsi/bundles/" + bundleDigest + ".zip"`。
     - 轮次登记：确定该候选归属的轮次行号 `roundRowNo`：优先在实验详情 `rounds` 中查找已存在 `candidate_version == candidateVersion` 的行并复用其 `round_no`；找不到时用 `Math.max(1, rsiRoundNo)`（`RSI_TEST` 下若 `currentRound > 0` 取 `Math.min(maxRounds, currentRound)`）作为 `roundRowNo`，调 R04 `POST /internal/v1/rsi/experiments/{experimentId}/rounds` 登记 `{ roundNo: roundRowNo, candidateVersion, parentVersion: 父标签, bundleDigest: candidateBundleDigest, candidateDiff: diff结果.diff, status: 'RUNNING' }`（若遇 `409 ROUND_CANDIDATE_CONFLICT`，读取已有行检查：若已有行 `candidate_version` 等于本 `candidateVersion` 则视为成功继续，否则换一个未占用的 `1..maxRounds` 行号重试登记，全部占用则抛编排冲突异常）。`subject = { kind: 'candidate', agentReleaseId: null, candidateVersion, bundleDigest: candidateBundleDigest }`。
  5. 生成平台运行幂等键（长度 ≤ 128）：`idem = 'rsi-' + sha256hex([experimentId, runPurpose, String(rsiRoundNo), subject.agentReleaseId || subject.candidateVersion, subject.bundleDigest, [...input.taskIds].sort().join(',')].join('|')).slice(0, 40)`。调 R04 `POST /internal/v1/rsi/runs`（传 `experimentId`、`benchmarkSuiteId`（按用途取实验 `trainSuiteId`/`valSuiteId`/`testSuiteId`）、`rsiRoundNo`、`agentReleaseId` 或 `candidateVersion`、候选时传 `bundleDigest`、`idempotencyKey: idem`），从响应（`202` 或 `200`）取 `runId`（字段 `runId` 或 `id`）。重复调用命中幂等返回同一 `runId` 不新建运行。
  6. 等待终态：每 `pollIntervalMs` 调 `GET /internal/v1/rsi/runs/{runId}`（单次 HTTP 超时 15s，网络瞬断最多连续重试 3 次，仍失败视为平台不可达向上抛）。每轮循环开始先 `context.signal.throwIfAborted()`；若实验 `executionStatus` 为 `CANCELLING`/`CANCELLED` 或运行 `status` 为 `CANCELLED`，调用 `context.signal.throwIfAborted()`（若信号未 abort 但平台侧已取消，则抛带 `code: 'RUN_CANCELLED'` 的 `Error('Platform run cancelled')` 向上传递取消，不当作普通候选成绩）。停止轮询条件：运行 `status` 进入 `COMPLETED`、`REVIEW_REQUIRED`、`CANCELLED` 或 `FAILED`。超过 `runTimeoutMs` 未进入终态抛 `Error('PLATFORM_RUN_TIMEOUT: ...')`。
  7. 组装 Measurement（规则见下）并调 `await context.recordMeasurement(measurement)` 得到 `measurementRef`，返回 `{ measurementRef }`。

- 平台运行/逐例结果到 `rsi.measurement/v1` 的精确映射（已对照上游 `measurement.ts`、`evaluationFeedbackSchema` 与 `RuntimeFacts.recordMeasurement` 校验逻辑）：
  - 逐例行获取：从 `GET /internal/v1/rsi/runs/{runId}`（`RSI_RUNNER` 视图）拿 `caseResults`（每项含 `benchmarkCaseId`、`caseKey`、`verdict`、`autoVerdict`、`score`、`durationMs`、`reason`、`evidence` 等）；按 `input.taskIds` 构造 `items`，每个 `input.taskIds` 中的 ID 对应一条 `item`（`id = benchmarkCaseId`）；若 `caseResults` 缺某 ID 行，补 `status: 'unknown'`、`coverage: 'none'` 的合成条目并在 `details` 注明 `missing result row`，保证 `items` 的 ID 集合与 `input.taskIds` 严格相等。
  - 每个 item 公共字段：`id`、`subject: { kind: 'task', id: <benchmarkCaseId>, parameters: null }`、`status`、`coverage`、`comparisonKey`（与顶层一致）、`metrics: {}`、`evaluation`（见表）、`evidenceIndexRef`（把该 item 的 `{ schemaVersion: 'rsi.measurement-evidence/v1', entries: [entry] }` `putJson` 得到的 ref；`entry` 字段齐全：`{ id: 'ev-' + idx + '-result', kind: 'platform-case-result', artifactRef: detailsArtifactRef, mediaType: 'application/json', sizeBytes: null, itemId: caseId, attemptId: null, access: <access>, integrity: 'complete' }`，`id` 需在同一 Measurement 内唯一可用 `'ev-item-' + item.id + '-result'` 或 `'ev-' + index + '-result'`）、`details`（`details` TypedArtifact：`putJson` 存 `{ caseId, verdict, score, durationMs, runId, resultId, reason: <仅 RSI_TRAIN 写截断 ≤ 1000 字符；RSI_VAL/RSI_TEST 写 null>, guardReason?: <护栏拒绝时填写> }` 得 `detailsArtifactRef` 后，用 `typedArtifact('rsi.paper-item-details/v1', itemDetailsSchemaObj, detailsArtifactRef)` 包装）。
  - 逐例状态与 access 映射表：

    | 平台逐例 `verdict` | `item.status` | `item.coverage` | `item.metrics` | `item.evaluation` | evidence `access` |
    | --- | --- | --- | --- | --- | --- |
    | `PASSED` | `'succeeded'` | `'complete'` | `{}` | 仅 `RSI_TRAIN` 给 feedback TypedArtifact（`passed: true`）；`RSI_VAL`/`RSI_TEST` 给 `null` | `RSI_TRAIN` → `'execution'`；`RSI_VAL`/`RSI_TEST` → `'private'` |
    | `FAILED` | `'succeeded'` | `'complete'` | `{}` | 仅 `RSI_TRAIN` 给 feedback TypedArtifact（`passed: false` 且含 `checks`）；验证/测试给 `null` | 同上（`FAILED` 是有效业务评估，不是执行失败） |
    | `PENDING_REVIEW` | `'unknown'` | `'none'` | `{}` | `null` | 同上 |
    | `INFRA_ERROR` | `'failed'` | `'none'` | `{}` | `null` | 同上（不进通过率分母） |
    | `NOT_RUN` | `'unknown'` | `'none'` | `{}` | `null` | 同上（不进通过率分母） |

  - `item.evaluation`（训练反馈）精确构造（非空时上游 `projectMeasurementTrainingFeedback` 会强制用 `evaluationFeedbackSchema` 校验其 `artifactRef` 指向的 JSON）：
    - 从上游编译产物导入 `evaluationFeedbackSchema`、`typedArtifact`（若根入口未导出则从 `dist/src/contracts/models/measurement.js` 只读导入，并确保其中的 `digest` 与运行时同源）；
    - `feedback` 对象（严格按 schema 必填键，`additionalProperties: false`）：
      - `schemaVersion: 'rsi.evaluation-feedback/v1'`，`itemId: caseId`，`attemptId: String(runId)`，`executionStatus: verdict`（如 `'PASSED'`/`'FAILED'`）；
      - `scoreStatus: (verdict === 'PASSED' || verdict === 'FAILED') ? 'valid' : 'unknown'`；
      - `passed: verdict === 'PASSED' ? true : verdict === 'FAILED' ? false : null`；
      - `primaryReward: null`、`passThreshold: null`；
      - `checks`：`PASSED` 给 `[]`；`FAILED` 给最多 20 条 `{ id: 'rule-' + idx, status: 'failed', score: null, reason: <reason 或 evidence summary 截断到 ≤ 400 字符，无文本时给通用说明>, source: { artifactRef: detailsArtifactRef, pointer: '/reason' } }`；
      - `checksComplete: true`、`diagnostics: []`、`truncated: false`；
      - `source: { artifactRef: detailsArtifactRef, pointer: '/reason' }`（`pointer` 类型为 `string`，满足 `sourceSchema`）；
    - 先 `const feedbackRef = await context.artifacts.putJson(feedback)`，再 `item.evaluation = typedArtifact('rsi.evaluation-feedback/v1', evaluationFeedbackSchema, feedbackRef)`。
  - 顶层 Measurement 字段（`recordMeasurement` 要求 `measurement.experimentId === context.experimentId`、`measurement.callId === context.callId`）：
    - `schemaVersion: 'rsi.measurement/v1'`、`ref: 'measurement-' + context.callId`（上游重写为规范 ref）、`experimentId: context.experimentId`、`callId: context.callId`、`candidateRef: input.candidateRef`；
    - `evaluator: { pluginId: 'evaluator.paper-benchmark', implementationDigest: 'paper-benchmark-v1' }`（上游 `recordMeasurement` 会按注册信息重写）；
    - `startedAt`、`finishedAt`：ISO-8601 字符串；
    - 计数：`total = input.taskIds.length`，`passed`/`failed`/`pendingReview`/`infraError`/`notRun` 分别为五种 `verdict` 计数，`decidable = passed + failed`，`nonDecidable = total - decidable`：
      - `measurement.status`：运行 `status === 'FAILED'` 时 `'failed'`；否则 `pendingReview > 0` 时 `'unknown'`；否则 `decidable > 0` 时 `'succeeded'`；`decidable === 0` 时 `'failed'`；
      - `measurement.coverage`：`nonDecidable === 0`（`total > 0`）给 `'complete'`，`decidable > 0` 给 `'partial'`，`decidable === 0` 给 `'none'`；
      - 效果：`FAILED` 多但正常判完的运行 `status = 'succeeded'`、`coverage = 'complete'`（有效评估，Selector 因通过率未提升而不晋级）；含 `PENDING_REVIEW` 的运行 `coverage != 'complete'` 或 `status = 'unknown'`，Selector 不晋级；全 `INFRA_ERROR` 时 `status = 'failed'`、`coverage = 'none'`。
    - `comparisonKey`：`conditions.fixed` 非空时填 `digest(conditions.fixed)`（与上游同源 `digest` 函数的 64 hex 输出），否则 `null`；
    - `metrics`：包含 `successRate` 与 `coverageRate` 两个键。指标定义 artifact（缓存只存一次）满足 `metricDefinitionSchema`：`{ id: 'successRate', description: 'Share of decidable cases passing rule checks', unit: 'ratio', valueKind: 'scalar', version: 1, aggregation: 'ratio', mapping: 'PASSED/(PASSED+FAILED)' }`（`coverageRate` 对应 `mapping: '(PASSED+FAILED)/total'`）。先把统计原始值 `{ successRate, coverageRate, counts }` `putJson` 得 `metricsSourceArtifactRef`。观测值：
      - 分母 > 0 时：`{ definitionRef: defRef, status: 'available', value: { kind: 'scalar', value: <数值> }, source: { artifactRef: metricsSourceArtifactRef, pointer: '/successRate' } }`（`coverageRate` 的 `pointer` 为 `'/coverageRate'`——`source` 必须是含 `artifactRef` 与 `pointer` 两个键的对象，且 `artifactRef` 在 artifact store 中存在）；
      - 分母为 0 时：`{ definitionRef: defRef, status: 'unavailable', value: null, reason: 'No decidable cases', source: null }`（`coverageRate` 在 `total > 0` 时恒 `available`）；
    - `conditions`：`putJson({ fixed: { benchmarkSuiteId, suiteVersionNo, corpusRev, evaluatorVersion, scoringPolicy: 'RULES_ONLY_DEC04', llmJudgeEnabled: false, modelDeploymentId, modelId, modelFingerprint, parameters, runtimeProfileDigest, evalImageDigest, dshVersion: '0.2.2-rc.5', revisionStatus }, variable: { runPurpose, rsiRoundNo, candidateVersion, agentReleaseId, bundleDigest } })` 后 `typedArtifact('conditions.paper-benchmark/v1', conditionsSchemaObj, ref)`（`conditionsSchemaObj` 为本地稳定 JSON Schema 常量）；
    - `provenance`：`putJson({ baseReleaseId, candidateVersion, bundleDigest, platformRunId: runId, parentCandidateRef: cand?.parentRef ?? null, arsiCommit: '791be8e7fb9c537e9bf19796a1db289028b24141', bridge: 'evaluator.paper-benchmark/1', optimizerModelLabel: <非密钥优化器模型名或 null> })` 后 `typedArtifact('provenance.paper-benchmark/v1', provenanceSchemaObj, ref)`；
    - `profile`：`putJson({ requestedTaskIds: [...input.taskIds], platformRunId: runId, runStatus: run.status, runPurpose, rsiRoundNo, outcomeCounts, decidableCount: decidable, totalCount: total, passRate: decidable > 0 ? passed / decidable : null, coverageRate: total > 0 ? decidable / total : null, comparisonScopeKey: run.comparisonScopeKey ?? manifest.comparisonScopeKey ?? null, targetGuard: <护栏结果或 null> })` 后 `typedArtifact('profile.paper-benchmark/v1', profileSchemaObj, ref)`（内部 `GET /runs/{runId}` 响应若未含 `comparisonScopeKey` 可写 `null`）；
    - `itemsRef`：`putJson({ schemaVersion: 'rsi.measurement-items/v1', items })`；
    - `evidenceIndexRef`：汇总全部 item 的 evidence entries，加一条顶层运行元信息 entry（`id: 'ev-run-summary'`, `kind: 'platform-run-summary'`, `artifactRef: <顶层 profile 的 artifactRef>`, `mediaType: 'application/json'`, `sizeBytes: null`, `itemId: null`, `attemptId: null`, `access: runPurpose === 'RSI_TRAIN' ? 'execution' : 'private'`, `integrity: 'complete'`），组成 `{ schemaVersion: 'rsi.measurement-evidence/v1', entries }` `putJson`；
    - `diagnosticsRef: null`、`extensions: []`。
  - Target 护栏拒绝时的合成 Measurement（`verifyCandidateDiff` 失败分支）：不调用平台运行接口；构造与 `input.taskIds` 等长且 ID 一一对应的 `items`，每项 `status: 'failed'`、`coverage: 'none'`、`evaluation: null`、`metrics: {}`（`details` 里写 `guardReason: reasonCode` 与 `violatedPaths`，evidence `access` 一律 `'private'`）；顶层 `status: 'failed'`、`coverage: 'none'`、`metrics` 两个指标用 `unavailable` 分支（`reason: 'Candidate rejected by Target guard'`，`source: null`）、`comparisonKey: null`、`profile` 里写 `targetGuard: { passed: false, reasonCode, violatedPaths }`；同样走 `context.recordMeasurement` 并正常返回 `{ measurementRef }`。

- 容错与异常抛出边界（与 §4 FR-011 一致）：
  - 不 `throw` 的情形（写合法 Measurement 并正常返回 `{ measurementRef }`）：候选题目答错（`FAILED`）、题目级 `INFRA_ERROR`、`PENDING_REVIEW`（`REVIEW_REQUIRED`）、Target 护栏或二次差异校验拒绝候选。
  - 允许 `throw` 的情形（原样向上抛）：① `context.signal.throwIfAborted()` 触发或平台实验/子运行已被取消；② 平台控制面持续不可达（重试耗尽仍网络失败或持续 5xx）或内部写接口持续 5xx；③ `runTimeoutMs` 超时仍未终态；④ 编排/实现致命错误（`TASK_SET_MISMATCH`、令牌未配置 `RUNNER_TOKEN_MISSING`、`bundleDigest` 两端计算不一致、推导轮次超 `maxRounds`）。

#### 6. 扩展注册、`validate.mjs` 与 Spike 验收

- `workers/rsi/extension/index.mjs`（可拆分内部子模块，如 `extension/evaluator.mjs`、`extension/measurement.mjs`、`extension/bundles.mjs`）：
  - 导出 `paperBenchmarkDefinition(agentbenchContract)`（保持原有导出名称可用，但现在 `create()` 返回真正调用平台与 `context` 的桥接 `execute`，不再抛 `requires a connected Benchmark worker`）以及统一注册辅助函数 `registerPaperEvaluators(runtime, { agentbenchContract } = {})`（内部用上游 `agentbenchContract` 常量调 `runtime.registry.registerOperation(definition)`，返回注销函数数组）。
  - 上游导入方式：通过动态 `import()` 指向 `workers/rsi/.upstream/arsi-source/dist/src/index.js`（若上游 `package.json` `exports` 有正式入口优先用正式入口）导入 `createRuntime`、`Recipe`、`agentbenchContract`、`defineContract`、`parseFileTree` 等；`validateMeasurement`、`measurementItemsSchema`、`measurementEvidenceSchema`、`evaluationFeedbackSchema`、`typedArtifact` 若未从根入口导出，可从对应已编译 `dist/src/contracts/models/measurement.js` 只读导入（Spike 第一步打印确认实际导出位置并在代码注释记录）；`digest` 使用上游同源 digest 工具（确保 `conditionsSchemaObj` 等的 `schemaDigest` 与 `typedArtifact` 算法一致）。
- 重写 `workers/rsi/validate.mjs`：
  - 删除 `createRequire` 解析 `agent-bundle-core` 与 `createBundleSdk()` 的全部代码；
  - 在 `workers/rsi/.work/validate-<ts>/` 下组装基线 `baseline` 目录（含 `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/{index.js,package.json,cordis.patch.yml,AGENTS.md,prompts/paper-behavior.md,skills/...}`），核对双 section 与 `paper-behavior.md` 存在；
  - 生成示例动态 `target.yaml`（`prompt: true` + 指定 2 个存在的 Skill）与指向 `application.harness` 的 Recipe YAML（引用最小可加载 Policy 定义或显式注册的 Spike Policy）；
  - 调 `createRuntime`（按锁定上游最新签名）并在 `runtime.registry` 上 `registerOperation(paperBenchmarkDefinition(agentbenchContract))`，执行 `await Recipe.load(recipePath, runtime.registry)` 完成加载与契约校验；输出 JSON `{ recipeId, policyId, applicationPlugin: 'application.harness', bundleDigest, workspace }`（不再输出旧 Bundle manifest 字段）；异常时非零退出并打印可读错误。
- Spike 自动化与真实沙箱验收（R05 退出门槛，全部在 WSL `Ubuntu-24.04` 原生 Docker + 真实 MySQL 8.4 环境执行）：
  1. `application.harness` 加载与候选谱系：加载 `application.harness` + 动态 `target.yaml`，初始候选可用；白名单内修改产出的候选能通过 `application.harness` 校验与 `candidateResourceDigest` 计算，`context.readCandidate(candidateRef)` 能读出 `artifactRef` 与 `parentRef`。
  2. 四类候选验收（`AC-M6-02` 第 2 步）：纯 Prompt 候选与纯指定 Skill 候选通过双检并在沙箱实际加载；改 `index.js`（及补测 `AGENTS.md`、`bundle.yaml`、未授权 Skill）和超字节/超文件数候选在 Target/双检或平台层被拒，且不启动沙箱。
  3. 纯 Prompt 候选沙箱生效确定性证明：使用一个可按系统提示词规则响应的 OpenAI 兼容 `LOCAL_ENDPOINT` 模型桩（新增独立模型桩或给 `deploy/compose/model-stub/server.mjs` 增加对特定 `modelId` 的专用规则，保证 008 既有 `frozen-model` 行为完全不变）：当请求系统提示含 `BEHAVIOR_DIRECTIVE_ALPHA_9` 时固定返回含 `[ALPHA_9_APPLIED]` 的回答，否则返回普通对照回答。分别跑基线 H0 和「仅在 `paper-behavior.md` 加入该指令」的候选 C1（两者共用同一 `evalImageDigest` 与同一 `modelDeploymentId`）：H0 沙箱模型输出不含 `[ALPHA_9_APPLIED]`，C1 沙箱模型输出含 `[ALPHA_9_APPLIED]`，且 C1 的 `docker inspect` 确认 `/opt/paper-agent-bundle` 只读 bind 到 C1 目录。这把「候选 Prompt 真进入被测模型输入」变成不依赖 LLM 概率波动的硬断言。
  4. Measurement 闭环：五类 Measurement 全部过 `validateMeasurement` 与 `recordMeasurement`；`readEvidence(..., { view: 'training-summary' })` 对训练返回 `passed`/失败 `checks`，对验证/测试不含原始回答正文。
  5. 真实 `proposer.agent` 提议链路：使用上游 `proposer.agent`（`delivery: files`）+ 项目 `proposer.md`，在锁定 ARSI Runtime 中执行一次真实插件调用（可用 OpenAI 兼容脚本化工具调用模型桩确定性驱动对 `candidate/` 内文件的读取与编辑，确保 100% 产出目标 Prompt 改动；若环境具备真实 LLM 优化器端点，再附加一次真实 LLM 提议记录到验收报告），验证插件产出的 `candidateRef` 对应 `FileTreeArtifact` 只改了白名单内文件，并能交给 `evaluator.paper-benchmark` 跑通沙箱与 `recordMeasurement`。
  6. 降级路线触发条件（对齐 SRS `FR-M6-07` 与 `design.md`）：若 Spike 在锁定提交 `791be8e7` 上发现上游硬限制导致上述 1–5 无法在不改上游源码的前提下满足，须在验收记录给出可复现最小用例、上游源码位置与报错，报用户确认后启用 SRS 预留降级方案：保留本批候选 Bundle 沙箱挂载、平台复核与规则判分底座，由独立实验执行器（`workers/rsi` 进程）直接驱动等价 WikiSkill 循环，不再依赖 ARSI Policy 执行器。未触发时以 ARSI Runtime 路线通过 Spike 为准。

### 2.2 本批暂不包含（明确划给后续小需求）

- 完整多轮 Policy `policy.paper-wikiskill` 的循环控制（`budget_guard` 轮首优雅停止、`persist_round` 每轮收尾落 `rsi_rounds` 与更新 `selected_round_no`、`selector.paper-dec05` 四项 DEC-05 判定）——归 R06。R05 `recipe.yaml` 中 `policy.id` 固定为 `policy.paper-wikiskill`，但 R05 只要求对应 Policy 文件能被 `Recipe.load` 加载及最小单轮提议评测可执行。
- 版本化 Memory（`memory-agent`）与 Reflection 的启用配置、触发与 `memoryVersion`/`reflectionVersion` 写入、`AC-M6-03` 全量输入快照审计——归 R06。
- 顶层状态自动推进到 `INDEPENDENT_TESTING`、自动执行 `test_h0`/`test_ht` 并计算 `testDelta`、置 `executionStatus = COMPLETED` 与 `adoptionStatus = CANDIDATE_READY`（R06）。
- 维护台多轮迭代明细与独立测试 `H0` vs `HT` 对照展示（R06）；ES384 签名采用、切换生效版本与回退（R21，任务 `5.5` 后半段）。
- Harness²、GEPA 的实际策略运行与自动跨方法选择（底座不写死方法，后续方法按 Recipe/Policy 接入）。

## 3. 接口契约汇总

本批新增或变更的接口如下；R04 已定义的接口（`POST /internal/v1/rsi/runs`、轮次预登记、`GET .../comparison`、`GET .../evidence/...`、管理员实验接口）直接复用、语义不变（`POST /internal/v1/rsi/runs` 在本批补齐对候选包 S3 存在性的校验与清单 `agent.bundleArtifact` 字段）。

| 接口 / 模块 | 方法或入口 | 请求 / 输入 | 响应 / 输出 | 关键错误码 / 异常 |
| --- | --- | --- | --- | --- |
| 候选 Bundle 上传（平台内部） | `POST /internal/v1/rsi/bundles`（`RSI_RUNNER` Bearer 令牌） | `multipart/form-data`：`experimentId`、可选 `parentCandidateVersion`、文件字段 `bundle`（zip） | `201`（新写入）或 `200`（同摘要已存在）：`{ bundleDigest, objectKey: "rsi/bundles/<digest>.zip", sizeBytes, fileCount }` | `401`/`403`；`422 INVALID_BUNDLE_ARCHIVE`、`422 RSI_TARGET_VIOLATION`（带 `violatedPaths` 或超限说明）、`422 RSI_CANDIDATE_UNREGISTERED`（父标签未登记）；`503 RSI_TOKEN_AUTH_DISABLED` |
| 内部运行受理 `POST /internal/v1/rsi/runs`（R04 已有，本批细化候选清单） | `POST`（`RSI_RUNNER`） | 同 R04，候选分支传 `candidateVersion` 与 `bundleDigest` | 同 R04；`frozen_manifest_json` 的 `agent` 块在候选分支含 `candidateVersion`、`bundleDigest`、`baseReleaseId`、`agentReleaseId: null`、`bundleArtifact: { objectKey, sizeBytes? }`；基线分支含 `agentReleaseId`、`candidateVersion: null`、`bundleDigest`（基线摘要）、`bundleArtifact: null`（或省略该可空键——固定写 `null` 并在 JSON schema 声明 `type: ['object','null']`） | 同 R04；候选分支若 S3 上不存在 `rsi/bundles/<bundleDigest>.zip` 对象返回 `422 BUNDLE_ARTIFACT_MISSING` 不建 `QUEUED` 任务 |
| `SandboxExecutionRequest.AgentBundle` | Java record | 新增第 4 字段 `String hostBindSource`；三参数构造器保留兼容 | `hostBindSource` 空白 → 原行为；非空 → 候选只读覆盖挂载分支 | `INVALID_BUNDLE`（host 路径越界或目录名非 digest）、`BUNDLE_DIGEST_MISMATCH` |
| `SandboxRunner` / `SandboxRunnerConfig` / `SandboxExecutionResult` | Java 方法与配置 | `SandboxRunnerConfig` 增 `bundleStoreHostDir`（env `BUNDLE_STORE_HOST_DIR`，默认 `/var/lib/paper-agent-bundles`）；`AgentBundle.hostBindSource` 非空时校验本地目录摘要与 host 目录归属，跳过镜像 label 相等性检查 | `docker run` 追加 `--mount type=bind,source=<hostNorm>,target=/opt/paper-agent-bundle,readonly`；`SandboxExecutionResult` 新增 `Map<String, Object> bundleAttribution`（保留原构造器兼容）；沙箱包装在 DSH 启动前把容器内 sha256 写 `bundle-attribution.json` | 路径越界或摘要篡改拒绝启动容器；既有 `REGRESSION` 行为不变 |
| `WorkerConfig` / `WorkerRunExecutor` | 环境变量 + 沙箱请求构造 | `BUNDLE_STORE_DIR`（默认 `/var/lib/pa-worker/bundles`）、`BUNDLE_STORE_HOST_DIR`（默认 `/var/lib/paper-agent-bundles`）、`WORKER_BUNDLE_CACHE_MAX`（默认 `64`） | 候选运行下载 `objectKey`、安全解包复核摘要后放入 `<BUNDLE_STORE_DIR>/<bundleDigest>`，传 `hostBindSource = <BUNDLE_STORE_HOST_DIR>/<bundleDigest>`；每题 `evidence` 追加 `ev-bundle-attribution`（`type='ATTRIBUTION'`，`summary` 为归因 JSON） | 下载/解包/摘要失败或容器内归因不符 → 该用例 `INFRA_ERROR`（`reason` 含 `BUNDLE_FETCH_OR_DIGEST_ERROR`、`BUNDLE_DIGEST_MISMATCH` 或 `BUNDLE_ATTRIBUTION_MISMATCH`） |
| `evaluator.paper-benchmark`（ARSI `OperationDefinition`） | `id: 'evaluator.paper-benchmark'`，`contract: agentbenchContract` | `config: { platformBaseUrl, experimentId, runnerTokenEnv?, pollIntervalMs?, runTimeoutMs? }`；`input: { candidateRef, taskIds }` | `output: { measurementRef }`（`context.recordMeasurement` 返回） | 业务失败/Target 拒绝/题目级 `INFRA_ERROR` 返回正常 `{ measurementRef }`；`context.signal` abort、实验/运行取消、平台持续不可达、超 `runTimeoutMs`、配置/任务集致命错误才 throw |

## 4. 功能需求（FR）

- **FR-001 行为 Prompt 独立加载**：基线 Bundle 包含非空 `plugins/paper-instructions/prompts/paper-behavior.md`；`paper-instructions` 插件同时注册 `paper-agent:instructions`（`AGENTS.md`）与 `paper-agent:behavior`（`paper-behavior.md`）两个系统提示词 section，均 `interpolate: false`、顺序固定，`paper-behavior.md` 内容完全来自文件本身。
- **FR-002 基线镜像与发布配套一致**：用于 RSI 实验的 `baseReleaseId` 的 `bundle_digest` 等于其 `evalImageDigest` 对应镜像 label `paper-agent.bundle-digest`，且基线 zip（S3 `rsi/base-bundles/<bundleDigest>.zip`）内容摘要与两者一致；镜像烘焙 Bundle 含双 section `index.js` 与初始 `paper-behavior.md`。同一实验内所有运行的 `evalImageDigest` 与 `index.js` sha256 保持不变。
- **FR-003 动态精确 Target 与双检**：`buildTargetSchema` 按冻结 `targetScope` 仅生成所选单文件 `modify` 白名单（不含目录通配），`protected` 覆盖元数据/入口/依赖锁/`AGENTS.md` 等，限额 `maxChangedFiles`（默认 4）与 `maxChangedBytes`（默认 65536）生效。Proposer 收到 `editConstraints.allowedPaths`；候选在登记/上传前经 `verifyCandidateDiff` 全文件集二次校验（含 `mode` 不变、仅 `modify`、无 `added`/`deleted`），任一不合规即拒并返回明确 `reasonCode` 和 `violatedPaths`。
- **FR-004 平台候选包硬复核与内容寻址**：`POST /internal/v1/rsi/bundles` 仅允许本实验 `RSI_RUNNER` 调用；平台独立做 zip 安全解包、必需文件检查、基线保护文件字节一致检查、`targetScope` 白名单检查和相对父版本增量限额检查，服务端计算 `bundleDigest` 并按 `rsi/bundles/<bundleDigest>.zip` 幂等存 S3。任一项不合规返回 `422` 且不产生 S3 对象。候选运行受理前平台确认对应 `objectKey` 对象存在，否则 `422 BUNDLE_ARTIFACT_MISSING`。
- **FR-005 候选只读覆盖挂载进沙箱**：候选分支运行从 S3 拉包解包并核对 `computeBundleDigest` 等于清单 `bundleDigest` 后，沙箱以 `--mount type=bind,source=<hostBundleDir>,target=/opt/paper-agent-bundle,readonly` 只读挂载候选目录；`evalImageDigest` 与 DSH 版本检查保持不变，跳过且仅跳过「候选 bundleDigest 必须等于镜像 label」这一条限制。`hostBindSource` 必须规范化后落在 `bundleStoreHostDir` 下且目录名等于 `bundleDigest`；只有清单 `runPurpose` 为 `RSI_*` 且 `candidateVersion` 非空时 Worker 才构造 `hostBindSource`。
- **FR-006 加载归因可核验**：每条候选沙箱执行结果都带 `ev-bundle-attribution` 证据项（含 `bundleDigest`、`paperBehaviorSha256`、`indexJsSha256`、`evalImageDigest`、`containerPaperBehaviorSha256`、`bundleMountMode='bind-readonly'`）；容器内实测 `paperBehaviorSha256` 与候选文件 sha256 相等才允许给出业务判定，不等或缺失则记 `INFRA_ERROR`（`BUNDLE_ATTRIBUTION_MISMATCH`）。
- **FR-007 最新 ARSI 机制与 Proposer 指令**：`workers/rsi` 运行配置与校验脚本使用 `application.harness`、`proposer.agent`（`delivery: files`）与 `registry.registerOperation`，移除运行代码中的 `application.agentbundle` 与 `createBundleSdk()`；`proposer.md` 允许修改行为 Prompt 和指定 Skill 且直接编辑 `candidate/` 文件，禁止硬编码个案答案，能产出 `no-change`。`node workers/rsi/validate.mjs` 通过。
- **FR-008 Evaluator 幂等桥接**：`evaluator.paper-benchmark` 严格实现 `contract.agentbench`；用途由 `input.taskIds` 与实验冻结三集 `benchmarkCaseIds` 精确集合匹配推导；`rsiRoundNo` 按 `context.facts` 游标 + `callId` 幂等推导并落在 R04 区间；平台幂等键稳定覆盖 `(experimentId, runPurpose, rsiRoundNo, subjectKey, bundleDigest, sortedTaskIds)`，同一逻辑评测重试复用原 `runId` 不重复跑沙箱；每次执行评测时调用 `context.charge('evaluationRuns', 1)`。
- **FR-009 Measurement 严格合法**：产出的 Measurement 与全部关联 artifact 通过上游 `validateMeasurement`、`measurementItemsSchema`、`measurementEvidenceSchema`、`evaluationFeedbackSchema`（当 `item.evaluation` 非空）、`metricDefinitionSchema`（当 `metrics` 非空）以及 `recordMeasurement` 的引用存在性检查（`source.artifactRef`、`details.artifactRef`、`evaluation.artifactRef` 等全部已存）。`items` 的 ID 集合与 `input.taskIds` 完全相等；`experimentId`/`callId` 等于上下文值；`metrics.successRate` 与 `metrics.coverageRate` 分母口径正确（`successRate` 分母为 `PASSED + FAILED`，分母 0 用 `unavailable`），`comparisonKey` 由 `conditions.fixed` 的 `digest` 计算。
- **FR-010 证据分级与验证/测试零正文入优化上下文**：`RSI_TRAIN` 的 `item.evaluation` 携带 `passed` 与失败 `checks` 摘要，相关 evidence 条目 `access: 'execution'`；`RSI_VAL` 与 `RSI_TEST` 的所有 `item.evaluation` 均为 `null`、所有 evidence 条目（含顶层汇总）均为 `access: 'private'`，且写入 ARSI artifact store 的 `details`/`profile`/`provenance`/`conditions` 不含模型回答正文、完整轨迹、`expectation` 或 `rubric`。
- **FR-011 容错与取消分离**：候选 `FAILED`、题目级 `INFRA_ERROR`、`PENDING_REVIEW` 或 Target 拒绝均不 `throw`，返回合法 `{ measurementRef }`（聚合 `status`/`coverage` 按规格规则）；`FAILED` 映射为 `item.status: 'succeeded'`、`coverage: 'complete'`，`INFRA_ERROR` 映射为 `item.status: 'failed'`、`coverage: 'none'` 且不进通过率分母。`context.signal` abort、实验/子运行取消、平台持续不可达、超 `runTimeoutMs` 必须向上抛异常，绝不吞成正常候选测量。
- **FR-012 优化器与目标模型归因分离**：沙箱内被测 Agent 仅用冻结 `targetModelDeploymentId` 经 relay 调用；Proposer/优化模型使用沙箱外独立的 `OPTIMIZER_MODEL`/`OPTIMIZER_ENDPOINT` 与配额；优化器模型标识（非密钥）写入 `rsi_experiments.optimizer_resource` 和 Measurement `provenance.optimizerModelLabel`，不写入 `benchmark_runs.model_deployment_id`、`comparisonScope` 或 `conditions.fixed.modelId`；API Key 和令牌不出现在 DB、日志、清单与 artifact 中。

## 5. 数据一致性约束

- 数据库保持 12 张业务表、0 物理外键（R05 不新增 Flyway 迁移；复用 `V004` 的 `rsi_rounds.bundle_digest` 与 `benchmark_runs` 既有列）。
- 候选运行满足 R04 全部不变量：`candidate_version` 与预登记 `rsi_rounds.candidate_version` 一致、`agent_release_id IS NULL`；`frozen_manifest_json` 内 `agent.candidateVersion`、`agent.bundleDigest`、`agent.bundleArtifact.objectKey` 与运行列值一致，`agent.evalImageDigest` 等于实验基线发布的 `eval_image_digest`；清单创建后不可修改（直接对 MySQL 原始列算前后 sha256 验证）。
- 内容寻址轮次复用：`candidateVersion` 是 `bundleDigest` 前缀的纯函数；若同一实验两个不同 `round_no` 登记了相同 `candidate_version`（同内容在不同轮次被再次提议），平台允许（`rsi_rounds` 主键仍是 `(experiment_id, round_no)`），`benchmark_runs` 的候选归属校验按「存在至少一条本实验 `rsi_rounds` 行 `candidate_version` 匹配且 `bundle_digest`（非空时）与请求 `bundleDigest` 一致」判定（R04 原有归属逻辑与此兼容）。
- 候选 `bundleDigest` 在桥接 JS 计算、平台 Java 计算、Worker 解包后计算和沙箱本地计算四处结果必须完全一致（同一文件集合、统一原字节，不做额外换行转换）；上传 zip 与解包文件均逐字节保留内容，禁止自动 CRLF/LF 转换。
- `rsi_experiments.optimizer_resource`（`VARCHAR(256)`）在 R05 执行器/桥接首次启动时若原值为 `NULL` 则写入可审计描述（例如 `optimizer=<OPTIMIZER_MODEL>@<endpointHost>;arsi=791be8e7fb9c`），后续不改写；不得把目标模型 ID 写进该字段。

## 6. 验收场景

### UC-01 动态 Target 生成与二次差异校验（Node/JUnit 单测）

- **Given** 基线资源树含 `prompts/paper-behavior.md`、`AGENTS.md`、`index.js` 与多个 Skill 的 `SKILL.md`，实验 A `targetScope = { prompt: true, skills: ["citation-check", "citation-audit"] }`，实验 B `targetScope = { prompt: false, skills: ["citation-audit"] }`。
- **When** 分别为 A、B 运行 `buildTargetSchema` 并用 ARSI `parseTarget` 解析；构造候选文件树跑 `verifyCandidateDiff`：① A 仅改 `paper-behavior.md`；② B 仅改 `citation-audit/SKILL.md`；③ A 改 `index.js`；④ A 改 `AGENTS.md`；⑤ A 改未授权的其他 Skill `SKILL.md`；⑥ 设 `maxChangedFiles=1` 时 A 改 2 个授权文件（及默认 `maxChangedFiles=4` 下改 5 个授权文件）；⑦ 把授权 `paper-behavior.md` 改成 `65537` 字节；⑧ 删除授权 `SKILL.md` 或新增白名单外文件；⑨ 仅改文件 `mode`；⑩ 候选 `paper-behavior.md` 写入字面量 `${process.env.PAPER_AGENT_TEST_SECRET}`；⑪ 在 `targetScope` 中填基线不存在的 Skill `no-such-skill`。
- **Then** A 生成恰好 3 条 `kind: file`、`changes: [modify]` 的精确路径条目（含 `prompt` 与两个 Skill）、无目录通配且含全部保护项；B 只有 1 条 Skill 条目；⑪ 生成阶段直接报错指出 `no-such-skill` 不存在。①② 返回 `passed: true`（且 `changedPaths` 精确）；③④⑤ 返回 `passed: false` 且 `reasonCode='TARGET_PATH_NOT_ALLOWED'`、`violatedPaths` 含对应文件；⑥⑦⑧⑨ 分别返回 `TARGET_MAX_FILES_EXCEEDED`/`TARGET_MAX_BYTES_EXCEEDED`/`TARGET_CHANGE_TYPE_NOT_ALLOWED`/`TARGET_MODE_CHANGED`。⑩ 经沙箱内插件加载自检（用收集型 `ctx.systemPrompt.section` 调用 `index.js`），`paper-agent:behavior` 的 `text` 原样包含 `${process.env.PAPER_AGENT_TEST_SECRET}` 字面量未被展开，证明 `interpolate: false` 生效。

### UC-02 平台 Bundle 上传硬复核与内容寻址（真实 MySQL + S3）

- **Given** WSL Compose 起真实平台、MySQL 8.4 与 S3，已用 `prepare-rsi-baseline.py` 登记基线发布 `rel-rsi-base` 并把基线 zip 上传到 `rsi/base-bundles/<baseBundleDigest>.zip`；实验 `E1` 创建并启动为 `RUNNING`（`prompt=true, skills=["citation-check"]`），持有 `T_run`（E1 `RSI_RUNNER`）、`T_opt`（E1 `RSI_OPTIMIZER`）和 `T_run2`（E2 `RSI_RUNNER`）。
- **When** ① `T_run` 上传仅改 `paper-behavior.md` 的合法 zip 两次；② 上传改 `index.js` 的 zip；③ 上传改 `AGENTS.md` 的 zip；④ 上传改未授权 `skills/citation-audit/SKILL.md` 的 zip；⑤ 上传含 `../evil` 或软链接条目的 zip；⑥ 上传缺 `dependencies.lock` 的 zip；⑦ 用 `T_opt` 上传合法包；⑧ 用 `T_run2` 传 `experimentId=E1` 上传；⑨ 预登记候选轮次但不实际上传 Bundle（或伪造一个从未上传过的 `bundleDigest`）调 `POST /internal/v1/rsi/runs` 提交候选运行。
- **Then** ① 第一次 `201`、第二次 `200`，`bundleDigest` 等于 `prepare-bundle.py`/`SandboxRunner.computeBundleDigest` 计算值，S3 中只存在 1 个 `rsi/bundles/<bundleDigest>.zip`，下载逐文件哈希与候选一致；②③④ 返回 `422 RSI_TARGET_VIOLATION`（`code='RSI_TARGET_VIOLATION'`），⑤⑥ 返回 `422 INVALID_BUNDLE_ARCHIVE`；这些失败请求的 zip 均未在 `rsi/bundles/` 产生新对象；⑦⑧ 返回 `403 FORBIDDEN`；⑨ 返回 `422 BUNDLE_ARTIFACT_MISSING`（或对应包缺失/摘要不符的 `422` 码，固定以 `BUNDLE_ARTIFACT_MISSING` 为准），不生成 `QUEUED` 行。

### UC-03 候选只读挂载进沙箱与同镜像基线可比（Worker + 真实 Docker 沙箱）

- **Given** 基线发布 `rel-rsi-base` 的镜像含 `paper-behavior.md` 与双 section `index.js`；`benchmark-worker-rsi` 运行中（`WORKER_CLAIM_PURPOSES=RSI_*`）且 `BUNDLE_STORE_HOST_DIR=/var/lib/paper-agent-bundles`（宿主存在且与容器内 `BUNDLE_STORE_DIR` 映射同一目录）；实验 `E1` 启动 `RUNNING`；候选 `C1` 仅修改 `paper-behavior.md` 加入指令标记 `BEHAVIOR_DIRECTIVE_ALPHA_9`（模型桩规则：系统提示含 `BEHAVIOR_DIRECTIVE_ALPHA_9` 时返回含 `[ALPHA_9_APPLIED]` 的回答，否则返回不含该串的普通回答），已上传平台 S3 并登记轮次。`targetModelDeploymentId` 指向该模型桩的 `LOCAL_ENDPOINT` 快照。
- **When** 通过内部受理提交并等待执行完成：① `H0` 验证运行（`agentReleaseId=rel-rsi-base, runPurpose=RSI_VAL, rsiRoundNo=0`）；② `C1` 验证运行（`candidateVersion='cand-'+C1摘要前16位, runPurpose=RSI_VAL, rsiRoundNo=1`）；同时观察运行中沙箱容器的 `docker inspect` Mounts，并在结束后检查 `benchmark_runs`、`benchmark_results` 和 `frozen_manifest_json`。
- **Then** 两运行 `evalImageDigest`、`modelDeploymentId`、冻结生成参数、`runtimeProfileDigest`、`evaluatorVersion` 完全一致，`bundleDigest` 不同且 `C1` 的等于候选摘要；`C1` 沙箱容器存在 `Destination=/opt/paper-agent-bundle`、`Type=bind`、`RW=false` 且 `Source` 为 `<BUNDLE_STORE_HOST_DIR>/<C1 bundleDigest>` 的挂载；`H0` 无覆盖 `/opt/paper-agent-bundle` 的 bind 挂载；`C1` 的沙箱输出包含 `[ALPHA_9_APPLIED]` 而 `H0` 输出不包含（确定性证明 DSH 把候选行为 Prompt 传进了被测模型）；`C1` 结果 `evidence` 中的 `ATTRIBUTION` 项 `summary` 解析后 `paperBehaviorSha256 == containerPaperBehaviorSha256 == sha256(C1 paper-behavior.md)`，`indexJsSha256` 与 `H0` 相同，`bundleMountMode='bind-readonly'`；运行结束后无残留沙箱容器或命名卷，普通 `REGRESSION` 运行行为与 008 完全一致。

### UC-04 越界候选与超限候选零沙箱执行（`AC-M6-02` 第 2 步）

- **Given** 同 UC-03 环境；统计验收前后沙箱启动累计次数（按 `SandboxRunner` 调用计数或 Docker 事件计数）。
- **When** ① 用上游 `application.harness` 提交修改 `index.js` 的候选；② 绕过 ARSI，直接把改了 `bundle.yaml` 或未授权 Skill 的 zip 上传 `POST /internal/v1/rsi/bundles`；③ 构造把 `paper-behavior.md` 改到 `70000` 字节（或单轮超 `maxChangedFiles`）的候选交给 `evaluator.paper-benchmark` 执行。
- **Then** ① 在 ARSI Target/`checkTarget` 阶段抛 `OperationRejectedError` 拒绝登记；② 平台返回 `422 RSI_TARGET_VIOLATION` 且 S3 无该对象；③ `evaluator.paper-benchmark` 正常返回 `{ measurementRef }`（对应 Measurement `status='failed'`，`profile`/`details` 标明 `TARGET_MAX_BYTES_EXCEEDED` 或文件数超限原因）而不提交平台验证运行；三种情况导致的候选验证沙箱启动次数增量均为 `0`。

### UC-05 `evaluator.paper-benchmark` 五态映射、Measurement 契约与证据分级

- **Given** 锁定 ARSI Runtime 已注册真实 `evaluator.paper-benchmark`；实验 `E1` 的验证集 `taskIds` 含 4 题、训练集含 3 题；通过模型桩与故障注入分别让目标运行稳定包含 `PASSED`、`FAILED`、`PENDING_REVIEW`（用含 `requiresHumanReview` 规则的题）和 `INFRA_ERROR`（沙箱超时）组合，以及一个全部正常判分（无 `PENDING_REVIEW`/`INFRA_ERROR`）的运行。
- **When** 在 ARSI Runtime 中调用 Evaluator `execute` 分别跑训练集与验证集；将每次返回的 `measurementRef` 用 `context.readMeasurement` 读出并执行上游 `validateMeasurement`；再调 `context.readEvidence([trainMeasurementRef], { view: 'training-summary' })` 和 `context.readEvidence([valMeasurementRef], { view: 'training-summary' })`；并用相同 `context.callId`（模拟重试）重复调用一次同一输入。
- **Then** `readMeasurement` 与 `validateMeasurement` 全部通过，`context.recordMeasurement` 内部对 `items`、`evaluation`、`details`、`conditions`、`provenance`、`profile`、各 `metrics.definitionRef` 和 `metrics.*.source.artifactRef` 的校验全部成功；`items` 的 ID 集合与传入 `taskIds` 完全相同；正常判完的运行 `measurement.status='succeeded'`、`coverage='complete'`，`FAILED` 条目 `status='succeeded'`、`coverage='complete'` 且训练项 `evaluation` 读出 `passed=false` 与 `checks` 非空；`INFRA_ERROR` 条目 `status='failed'`、`coverage='none'`，`successRate`（若 `available`）严格等于 `PASSED/(PASSED+FAILED)` 不含 `INFRA_ERROR`；含 `PENDING_REVIEW` 的运行 `measurement.status='unknown'` 或 `coverage != 'complete'`。`readEvidence` 训练视图能看到 `evaluation.passed` 与失败 `checks` 摘要；验证视图中 `evaluation` 全为 `null` 且没有任何模型回答正文、`expectation` 或 `rubric`。同 `callId` 重复调用复用同一平台 `runId`，`benchmark_runs` 不新增行。

### UC-06 真实 `proposer.agent`（`delivery: files`）+ `application.harness` 端到端 Spike 与 `validate.mjs`

- **Given** `workers/rsi/.upstream/arsi-source` 已按 `arsi.version`（`791be8e7`）检出构建，`workers/rsi/validate.mjs` 已重写；`workers/rsi/proposer.md` 就位；实验 `E1` 的训练集中有「引错表 2 实验条件」的 `RSI_TRAIN` 失败题；优化器端点 `OPTIMIZER_*` 已配置（用支持工具调用的 OpenAI 兼容脚本化端点桩确定性驱动编辑 `prompts/paper-behavior.md`，并记录是否同时使用真实优化器 LLM 做了附加验证），平台 `RSI_RUNNER` 令牌配置在 `PAPER_AGENT_RSI_RUNNER_TOKEN`。
- **When** ① 运行 `node workers/rsi/validate.mjs`；② 在真实 ARSI Runtime 中以 `application.harness` 加载实验 Recipe，先对 `trainTaskIds` 跑 `evaluator.paper-benchmark` 获得训练 Measurement，再用绑定 `proposer.agent`（`delivery: 'files'`、`prompt: ./proposer.md`、`agentRef: 'agent'`）以 `{ parent, goal, evidenceRefs: [trainMeasurementRef], editConstraints }` 执行一次提议，随后把返回的 `candidateRef` 交给 `evaluator.paper-benchmark` 在 `validationTaskIds` 上评测；③ 查询 `rsi_experiments`、`rsi_rounds` 和本轮所有 `benchmark_runs`。
- **Then** ① 退出码 `0`，成功 `Recipe.load` 且打印 `applicationPlugin: 'application.harness'`，运行代码中无 `createBundleSdk` 调用；② `proposer.agent` 正常结束并返回合法 `ProposerOutput`（产出 `status: 'created'` 的 `candidateRef` 及非空 `diffRef`；测试用提议端必须返回有效文件修改，不接受 `no-change` 充数）；候选 `FileTreeArtifact` 改动的文件全在 `targetScope` 白名单内（本场景至少完成一次纯 `paper-behavior.md` 修改成功的运行），双检通过，平台 `POST /internal/v1/rsi/bundles` 接收成功，沙箱内实际加载了候选 Prompt 并产出 `validateMeasurement` 通过的验证 Measurement；③ `rsi_rounds` 存在该候选行（`candidate_version` 与 `bundle_digest` 正确），该候选运行的 `candidate_version`、`agent_release_id=NULL`、`model_deployment_id=实验冻结目标模型` 落库正确，`rsi_experiments.optimizer_resource` 非空且记录的是优化器模型而非目标模型。

### UC-07 候选 `INFRA_ERROR` 不炸实验、取消信号及时上抛

- **Given** 测试 Policy 仅含顺序步骤（`train` → 测试提议步骤 → `validate` → 后续 `state`/记录步骤，Policy 无 `try/catch`），Evaluator 为真实 `evaluator.paper-benchmark`。
- **When** ① 注入候选验证沙箱 OOM/超时或模型 relay 断开使该验证运行所有题判 `INFRA_ERROR`，让 Policy 完整跑完；② 另跑一次，在验证运行处于 `RUNNING` 时触发 `context.signal` abort。
- **Then** ① `evaluator.paper-benchmark` 的 `execute` 正常 resolve 出 `{ measurementRef }`（不 reject），Measurement 通过 schema 校验且整体 `status='failed'`、`coverage='none'`，后续 Policy 步骤正常执行完毕，对应平台用例 `verdict` 全为 `INFRA_ERROR` 而非 `FAILED`；② `abort` 后 3 秒内 `execute` 以中止错误 reject（不是返回成功 Measurement），ARSI 将该调用标记为取消/中止，平台子运行可通过 R04 取消接口级联清理。

## 7. 成功标准

- **SC-001（Spike 与静态校验全通）**：`node workers/rsi/validate.mjs` 退出码 `0`，`Recipe.load` 成功加载 `application.harness` 与 `evaluator.paper-benchmark`；`workers/` 自有代码与配置（不含 gitignore 的上游源码检出目录和文档历史说明）中 `createBundleSdk`、`application.agentbundle` 出现次数为 `0`。
- **SC-002（候选实效与保护零执行）**：纯 Prompt 与纯 Skill 候选各至少 1 个在真实 Docker 沙箱内被加载并验证文件 sha256 一致；`AC-M6-02` 四类候选（纯 Prompt 生效、纯 Skill 生效、改 `index.js` 拦截、超字节/限额拦截）结果符合预期比例 `100%`，被拦截的越界候选触发沙箱执行次数为 `0`。UC-03 确定性标记测试中基线输出不含目标标记、候选输出含目标标记的比例为 `100%`。
- **SC-003（Measurement 合法与证据隔离）**：五类场景（全判完、含 `FAILED`、含 `PENDING_REVIEW`、含 `INFRA_ERROR`、Target 拒绝）产出的 Measurement 上游 `validateMeasurement` 与 `recordMeasurement` 通过率 `100%`；验证/测试 Measurement 在 ARSI artifact store 与 `training-summary`/`delivery` 投影中的模型原始回答、`expectation`、`rubric` 泄漏条数为 `0`；`INFRA_ERROR` 计入通过率分母次数为 `0`。
- **SC-004（幂等与预算保护）**：同一逻辑评测在重复调用/同 `callId` 重试下，平台 `benchmark_runs` 重复新增行数为 `0`（复用原 `runId`）；已上传候选重复上传 S3 新增对象数为 `0`。
- **SC-005（归因分离与既有测试零回归）**：R05 全部实验运行的 `benchmark_runs.model_deployment_id` 等于实验 `target_model_deployment_id` 的比例为 `100%`；候选包中 `index.js`、`AGENTS.md` 与基线 sha256 不一致的比例为 `0%`；WSL 下 `mvn -f services/benchmark-platform/pom.xml verify` 全部通过，`sandbox-runner` 真实 Docker IT 全部通过，008 既有 E2E 脚本在默认配置下不回归；未修改 `.upstream/arsi-source` 与 `vendor/dsh/` 任何文件（用 `git status`/`git diff` 核对上游检出目录无本地补丁）。

## 8. 边界情况（Edge Cases）与处理约定

- **宿主 Bundle 目录与 snap Docker**：`BUNDLE_STORE_HOST_DIR` 放在宿主真实文件系统目录（默认 `/var/lib/paper-agent-bundles`），不用 WSL `/tmp`；若验收机自定义路径，须保证 dockerd 能读取该路径（与 `CORPUS_STORE_HOST_DIR` 同一原则）。Worker 容器内须对 `BUNDLE_STORE_DIR` 有写权限（实现时核对 Worker 容器运行用户与挂载目录属主）。
- **同 `candidateVersion` 跨轮复用**：`candidateVersion = 'cand-' + bundleDigest前16位` 是内容标签，同一实验不同 `round_no` 若产生完全相同字节文件集，会映射到同一 `candidateVersion`：平台 `POST /rounds` 按 `(experiment_id, round_no)` 行存储不冲突，内部受理校验「存在匹配 `candidate_version`（及 `bundle_digest`）的本实验轮次行」即可通过；`selected_round_no` 指向具体晋级轮次，报告同时展示 `bundleDigest` 消歧。
- **第 2 轮基于第 1 轮候选累积改动**：第 2 轮候选包相对 H0 基线可能累计改了 2 个文件（第 1 轮改了 Prompt，第 2 轮改了 Skill），只要都在 `targetScope` 白名单内且保护文件未变，平台 `/bundles` 对 `diffFromBase` 的白名单检查放行；`maxChangedFiles`（默认 4）只约束「本轮父版本 → 本轮候选」的单轮增量（`parentCandidateVersion` 提供时核对，桥接侧 `verifyCandidateDiff` 相对父树把关）。
- **`PENDING_REVIEW` 与后续人工复核的时间差**：如果验证运行在 Evaluator 轮询时处于 `REVIEW_REQUIRED`，桥接按当时快照产出 Measurement（`status: 'unknown'`，`coverage` 非 `complete`），本轮选择器不晋级（R06 规则）。之后管理员若在 008 接口复核完题目使运行变成 `COMPLETED`，本轮 `rsi_rounds` 当时的判定记录不回溯改写；报告中的差值展示按 `database-design.md` 规则实时计算或读取明确标注的快照。
- **模型 `UNPINNED` 风险**：若实验冻结的 `modelDeploymentId` 标记 `UNPINNED`，允许运行实验，但 Measurement `conditions.fixed` 与报告保留 `revisionStatus: 'UNPINNED'` 与 `modelFingerprint`，最终报告展示不可完全复现提示。
- **`bundleDigest` 与 zip 字节无关**：`bundleDigest` 只取决于「相对路径 + 文件内容字节」，与 zip 压缩级别、mtime、entry 顺序无关；固定规范 zip 只是为了减少重复存储与便于比对，Worker 下载 zip 解包后是在文件树上算 `computeBundleDigest` 核对，不比对 zip 文件本身的 sha256 作为 `bundleDigest`。

## 9. 假设、依赖与待定实施项（不阻塞规格确认）

- **优化器端点形态**：阶段 1–5 用本机或内网 OpenAI 兼容端点或工具调用测试桩，不接 R22 模型网关。验收报告须如实写明 UC-06 中 `proposer.agent` 使用的是真实 LLM 还是脚本化工具调用模型桩；硬门禁要求 `proposer.agent` 真实插件链路产出合规文件修改并跑通沙箱与 Measurement，真实 LLM 的输出文本质量不作确定性门禁（R06 再补一次含 Memory 的真实端点冒烟）。
- **模型桩扩展边界**：UC-03 使用的「按系统提示词标记输出固定文本」规则加在独立测试桩或新增模型标识上，保持 008 现有 `frozen-model` 默认行为不变，防止 008 回归测试受影响。
- **内部接口安全**：`POST /internal/v1/rsi/bundles` 只在 Compose 内部网络或本机回环可达，DSH 插件 Host 代理 `PLATFORM_PROXY_PATHS` 不放行 `/internal/**`；`rsitok` 校验由 R04 拦截器统一完成。
- **与 R06 的接口交接**：R06 复用本批 `buildTargetSchema`、`verifyCandidateDiff`、候选 zip 打包上传器、`evaluator.paper-benchmark` 和 Worker 挂载能力。父任务 `5.2` 在本批全部验收通过后可勾选；`5.3` 因含「父版本继承、持平或退化保留父版本、预算耗尽结束」等 R06 多轮语义，在 R05 验收后保持未勾选并在括号注明已完成的候选范围/纯 Prompt 与 Skill 沙箱生效部分。
