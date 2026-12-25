# Phase 0 Research & Design Decisions · R05 候选评测接入

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **锁定 ARSI**: `791be8e7fb9c537e9bf19796a1db289028b24141` | **锁定 DSH**: `0.2.2-rc.5`

> 所有引用均为本次实际读取的仓库/上游源码位置；上游 `.upstream/arsi-source` 只读，未做任何修改。所有导出键由 Node `24.22.1` 对 `dist/src/index.js` 与 `dist/src/contracts/index.js` 动态 `import()` 实测确认。

## 1. `index.js` sha256 与基线镜像一致性方案

- **Decision**: 双 section 一次性烘焙进基线镜像，并用「同一组装目录 → 同一 `bundleDigest` → 镜像 label → 签名发布清单 → 基线 zip」五点一致性闭环；候选挂载分支强制 `index.js` 与基线逐字节相同，并以 `indexJsSha256` 在 `ATTRIBUTION` 证据中可核验。
- **Rationale**:
  1. `services/agents/paper-agent/bundle/plugins/paper-instructions/index.js` 现仅注册 `paper-agent:instructions`（`order: 3300`, `interpolate: false`），文本来自同目录 `AGENTS.md`。R05 新增 `prompts/paper-behavior.md` 并追加 `ctx.systemPrompt.section({ name: 'paper-agent:behavior', order: 3310, interpolate: false, text: readFileSync(new URL('./prompts/paper-behavior.md', import.meta.url), 'utf8') })`；原 section 原样保留。不在 `index.js` 中硬编码行为正文，也不按环境变量选择 Prompt 文件，保证读的是所在 Bundle 目录内的文件。
  2. `prepare-bundle.py` 的 `shutil.copytree(bundle_src, ...)` 已递归复制 `prompts/`，无需改组装规则；仅补充断言 `prompts/paper-behavior.md`、`AGENTS.md`、`skills/` 存在且非空。
  3. `build-image.sh` 调 `prepare-bundle.py` 计算 `BUNDLE_DIGEST` 并以 `--build-arg BUNDLE_DIGEST` / `--label paper-agent.bundle-digest=<DIGEST>` 写入镜像，`Dockerfile` 执行 `COPY bundle/ /opt/paper-agent-bundle/` 并 `chmod -R a-w`。离线构建：`DSH_INSTALL_SOURCE=/home/shenan/.local/tools/dsh-0.2.2-rc.5 bash services/benchmark-platform/sandbox-runner/scripts/build-image.sh paper-agent-sandbox:rsi-base`；`docker image inspect --format '{{.Id}}'` 去掉 `sha256:` 得 64 hex `evalImageDigest`。
  4. `deploy/scripts/prepare-rsi-baseline.py` 断言三者相等：`prepare-bundle.py --digest-only` 输出 == 镜像 label `paper-agent.bundle-digest` == 上传 S3 `rsi/base-bundles/<baseBundleDigest>.zip` 的解包摘要；再用 `ReleaseFixtureTool.java`（`keygen`/`write-manifest`/`sign`，ES384 P-384，`SHA384withECDSAinP1363Format`）签名并 `POST /api/v1/admin/agents/paper-agent/releases` 登记发布清单（`bundleDigest` + `evalImageDigest` + `capabilities` + `contractVersion`），复用 `seed-eval-fixtures.py` 的既有流程与密钥目录。
  5. 同一实验内所有运行固定同一 `evalImageDigest`，候选只覆盖 `/opt/paper-agent-bundle` 资源树，且平台 `/bundles` 与 upstream `protected` 均锁死 `**/index.js`、`**/AGENTS.md`、`**/package.json`、`**/cordis.patch.yml`、`bundle.yaml`、`agent.yaml`、`dependencies.lock`；`SandboxRunner` 校验 `LOCKED_DSH_VERSION` (`0.2.2-rc.5`) 与 `evalImageDigest` 不变。
- **Alternatives considered**:
  - 每个候选重 build 镜像：会改变 `evalImageDigest`，破坏可比性（R04 明确要求同实验 `eval_image_digest` 冻结），否决。
  - 在 `index.js` 用环境变量切换 Prompt：会让候选绕开文件树白名单并扩大攻击面，否决。
  - 用 `sed`/patch 修改镜像内文件：需 `docker exec` 或特权，违反 006 非 root/只读根约束，否决。

## 2. `bundleDigest` 跨 JS / Java / Python 算法一致实现

- **Decision**: 统一采用「完整文件集合、相对 POSIX 路径按 UTF-8 字节序升序；对每条拼 `rel + "\0" + sha256hex(fileBytes) + "\n"`；对整体取 SHA-256 得 64 位小写 hex」，不改换行、不按 zip 字节算摘要。
- **Rationale**: 与 `scripts/prepare-bundle.py::compute_bundle_digest`（`files.sort(key=lambda s: s.encode("utf-8"))`）、`SandboxRunner.computeBundleDigest(Path)`（`rels.sort(Arrays.compareUnsigned(a.getBytes(UTF_8), b.getBytes(UTF_8)))`）及 `docker/run-meta.mjs::hashDirManifest`（`files.sort((a,b)=>Buffer.compare(Buffer.from(a,'utf8'),Buffer.from(b,'utf8')))`）已实现算法逐字节一致；Java 将其抽为 `BundleDigestUtil.computeBundleDigest(Path)` 与 `computeBundleDigest(Map<String, byte[]>)` 两个公开静态方法，`SandboxRunner.computeBundleDigest` 原签名委托之，`platform-app` 通过新增 `sandbox-runner` 依赖复用同一实现（该模块仅依赖 Jackson）。
  - JS 侧新增 `workers/rsi/digest.mjs`：`computeBundleDigest(Map<path, Uint8Array>)` 按 `Buffer.compare(Buffer.from(path, 'utf8'), ...)` 排序，`Buffer.concat([Buffer.from(rel,'utf8'), Buffer.from([0]), Buffer.from(sha256hex,'ascii'), Buffer.from('\n')])` 逐条喂给 `createHash('sha256')`；与 `run-meta.mjs` 一致。
  - 四处核对点：桥接 JS 上传前计算 → 平台 Java 服务端解压后计算 → Worker 解包后计算 → 容器内 `run-meta.mjs` `bundleDigestLocal` 计算（归因证据）。
- **Alternatives considered**:
  - 直接哈希 zip 字节：zip 压缩级别、mtime、entry 顺序会改变摘要，与既有 `prepare-bundle.py`/镜像 label 不兼容，否决。
  - 用 ARSI `candidateResourceDigest` 代替 `bundleDigest`：上游 `resources.ts` 基于 `arsi-evaluator` 的 `readSkillSnapshot`（仅 Skill 快照），不含 `bundle.yaml`/`agent.yaml`/`dependencies.lock`/`prompts/`，与镜像 label 口径不同；只作 ARSI 内部候选校验，不写 `benchmark_runs` 清单（对齐 spec §2.1 第 3 节）。
  - 让 JS 直调 Java：跨语言进程耦合，否决。

## 3. `baseline.directory` 用完整组装目录的兼容性

- **Decision**: `application.harness` 的 `config.baseline.directory` 指向 `prepare-bundle.py` 组装出的完整 Bundle 根目录（含 `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/...`），`target.yaml` 的 `entries.path` 相对该根目录（`plugins/paper-instructions/prompts/paper-behavior.md` 与 `plugins/paper-instructions/skills/<s>/SKILL.md`）。
- **Rationale**: 实际阅读上游 `src/plugins/application-harness/service.ts` 与 `src/plugins/shared/file-application/files.ts::initialize`：`baseline.directory` 经 `resolve(services.rootDirectory, string(baseline.directory))` 解析，`backend.beforeCapture(directory, context)` 在 `root='resources'` 时调用 `candidateResourceDigest(directory, config.harness, context.signal)`，进而 `activeDirectory` → `checkHarnessInventory(directory, signal)` → `checkSourceTree` + `validateSkills`，随后 `services.artifacts.capture(directory)` 把整目录捕获为 `FileTreeArtifact`，并逐条校验 `target.entries` 中的 `kind: file && !changes.includes('create')` 文件在基线中存在。完整组装目录满足 `validateSkills`（所有 `**/skills/**/SKILL.md` 均有 `name`/`description` 单行 YAML frontmatter 与非空正文）与 `checkSourceTree`（无符号链接/特殊文件/私有状态目录），且候选树可直接只读 bind 到 `/opt/paper-agent-bundle`，无需二次拼目录。
  - `config.root` 默认 `resources`；**不设置** `harness` 字段（避免绑定 ARSI 自带 Solver 沙箱 SDK 资源解析）、**不设置** `resources` 字段（`root !== 'project'` 时设置会报错）。
  - `buildTargetSchema` 生成的目标 YAML 必须满足上游 `parseTarget`（`src/plugins/shared/file-application/target.ts`）：`schemaVersion: rsi.target/v1`、`id` 必填非空、`entries[].description` 必填非空、`kind: file`、`changes: [modify]`、`include: ['paper-behavior.md'|'SKILL.md']`、`content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }`；`protected` 覆盖 `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`**/AGENTS.md`、`**/package.json`、`**/index.js`、`**/cordis.patch.yml`、`**/.env`、`**/.env.*`；`constraints` 仅 `maxChangedFiles`/`maxChangedBytes`，不设 `maxChangedSubtrees`；所有条目按 `path` 字典序排序；`targetScope.skills` 中含基线不存在的 Skill 时生成阶段直接报错。
  - `editConstraints` 由 Policy/Recipe 传入 `proposer.agent`，`checkTarget` 原生支持 `allowedPaths`/`maxChangedFiles`/`maxChangedBytes`（`unknownKeys` 拒绝其他键）。候选 `application.harness` 提交时上游还会执行 `verifyActivation`、`verifyFields`、`checkBaselineChanges` 与 `candidateResourceDigest`。
- **Alternatives considered**:
  - 只把 `plugins/paper-instructions` 作为 `baseline.directory`：候选树无 `bundle.yaml`/`agent.yaml`/`dependencies.lock`，挂载后 `computeBundleDigest` 与镜像 label/平台必需文件检查全部失败，否决。
  - 用 `baseline.artifactRef`：需要预先把基线 capture 进 ARSI artifact store，增加与 S3 基线 zip 的双源同步风险，否决。

## 4. `SandboxRunner` 候选覆盖挂载参数与容器内 sha256 采集链路

- **Decision**: `SandboxExecutionRequest.AgentBundle` 增加第 4 字段 `String hostBindSource`（保留三参数兼容构造器委托 `null`）；`SandboxRunnerConfig` 增加 `bundleStoreHostDir`（env `BUNDLE_STORE_HOST_DIR`，默认 `/var/lib/paper-agent-bundles`）；`hostBindSource` 非空白时严格校验并追加只读 bind，跳过且仅跳过镜像 label 相等性校验。归因通过 `entrypoint.sh` → `bundle-attribution.mjs` → `/workspace/run/bundle-attribution.json` → `docker cp` → `SandboxRunner` 产物收集目录 → `SandboxExecutionResult.bundleAttribution` → `WorkerRunExecutor` 的 `ATTRIBUTION` 证据项回传。
- **Rationale（逐行核对现有代码，链路可行）**:
  1. **校验分支**（`SandboxRunner.java:359-389`）：`hostBindSource == null` 时原逻辑逐字节不变；非空白时依次校验 (a) `bundleDir` 是已存在普通目录且 `computeBundleDigest(bundleDir)` 等于非空 `bundle.bundleDigest`（否则 `BUNDLE_DIGEST_MISMATCH`）；(b) 跳过 374–376 行「`bundleDir` 摘要 == 镜像 label」检查，但 350–357 行 `evalImageDigest` 与 `LOCKED_DSH_VERSION` 校验、资源限额/非 root/只读根/禁外网/语料只读保持不变；(c) `hostNorm = Paths.get(hostBindSource).toAbsolutePath().normalize()` 必须严格位于 `bundleStoreHostDirNorm` 之下且 `hostNorm.getFileName().toString().equals(bundle.bundleDigest)`，否则 `INVALID_BUNDLE`。
  2. **容器启动参数**（`SandboxRunner.java:785-820` `createArgs`）：在 800 行语料 `--mount type=bind,source=<corpus>,target=/workspace/wiki/read,readonly` 之后追加 `--mount type=bind,source=<hostNorm>,target=/opt/paper-agent-bundle,readonly`；与 `buildOverlay(model)`（521 行，`customSkillDirs: [/opt/paper-agent-bundle/plugins/paper-instructions/skills]`）及插件入口 `/opt/paper-agent-bundle/plugins/paper-instructions/index.js` 精确对齐。不加特权、不发布端口、不改 `USER 10001:10001`。
  3. **宿主侧关键文件 sha256**：在 `SandboxRunner` 校验通过后，从 `bundleDir`（候选模式）计算 `paperBehaviorSha256 = sha256File(bundleDir.resolve("plugins/paper-instructions/prompts/paper-behavior.md"))` 与 `indexJsSha256 = sha256File(bundleDir.resolve("plugins/paper-instructions/index.js"))`。baked 模式（`hostBindSource == null`）没有 `bundleDir`，以容器内归因文件实测值作为 `paperBehaviorSha256`/`indexJsSha256`（并在 `run-meta.json` 的 `bundleDigestLocal` 与镜像 label 一致性上保持原有强校验），`bundleMountMode="baked"`。
  4. **容器内采集**：`entrypoint.sh` 在 `MODE=dsh` 且启动 DSH 前调用 `node /opt/paper-agent/bundle-attribution.mjs`（随 `Dockerfile` 新增 `COPY bundle-attribution.mjs /opt/paper-agent/`，`chmod 0755`）；脚本只读 `/opt/paper-agent-bundle/plugins/paper-instructions/prompts/paper-behavior.md` 与 `index.js`，用 `node:crypto` 计算 `sha256` 并复用 `run-meta.mjs` 的 `hashDirManifest('/opt/paper-agent-bundle')` 逻辑得 `containerBundleDigest`，写入可写命名卷 `/workspace/run/bundle-attribution.json`（字段 `paperBehaviorSha256`、`indexJsSha256`、`containerBundleDigest`、`capturedAt`、`mountPath`）。因为 `--mount ... readonly` 挂载的是宿主目录，容器内非 root 仍可只读读取；`/workspace/run` 是卷，UID 10001 可写。`bundle-attribution.json` 不在 `SYSTEM_FILES`（`prompt.txt`, `sandbox.patch.yml`, `run-meta.json`）与 `SYSTEM_DIRS`（`.tmp`）中，也不会被 `dshHomeSubdir` 过滤，因此 `collectArtifacts(stage, dshHomeSubdir)` 会将其作为普通产物收录到 `SandboxExecutionResult.artifacts`。
  5. **回传 `SandboxExecutionResult`**：`SandboxRunner.runWithSlot` 第 707–715 行 `docker cp containerId:/workspace/run/. → archiveDir/workspace-run` 后，716–727 行读取 `stage.resolve("run-meta.json")`；紧挨此处新增读取 `stage.resolve("bundle-attribution.json")` 并解析 JSON（仅在文件存在且合法时），与宿主侧 `paperBehaviorSha256`/`indexJsSha256` 合并为 `Map<String,Object> bundleAttribution`（含 `bundleDigest`、`evalImageDigest`、`bundleMountMode`、`paperBehaviorSha256`、`indexJsSha256`、`containerPaperBehaviorSha256`、`containerIndexJsSha256`、`containerBundleDigest`），作为 `SandboxExecutionResult` 新增字段传入 `finish(...)`（845–870 行）；保留原构造器重载委托空 Map，避免破坏既有测试。`archiveDir` 中的 `result.json` 与 `workspace-run/bundle-attribution.json` 同时留档供验收核查。
  6. **Worker 归因与证据**：`WorkerRunExecutor.judgeAndUpload` 把 `result.bundleAttribution()` 合并进 `modelAttribution` map（已由 `RuleBasedEvaluator.assembleEvidence` 第 399–410 行上传 `attribution.json`（`type='ATTRIBUTION'`）；同时在 `judged.evidence()` 追加内联项 `evidenceId="ev-bundle-attribution"`、`type="ATTRIBUTION"`、`summary` 为紧凑归因 JSON（`<1000` 字符）、`locator="plugins/paper-instructions/prompts/paper-behavior.md"`，无 `objectKey`/`sha256`/`sizeBytes`）。候选挂载模式下若 `containerPaperBehaviorSha256` 缺失或不等于 `paperBehaviorSha256`（且 `containerBundleDigest` 不等于 `bundleDigest`），向 `RuleEvaluationInput.modelAttribution` 注入 `bundleAttributionError="BUNDLE_ATTRIBUTION_MISMATCH"`，`RuleBasedEvaluator.detectInfra` 新增优先级 1 规则将其判 `INFRA_ERROR`（`reason` 标明 `BUNDLE_ATTRIBUTION_MISMATCH`），绝不冒充 `FAILED`。
- **Alternatives considered**:
  - 执行结束后 `docker exec` 读取容器文件：容器内非 root DSH 进程退出后容器已停止/清理，不可行（spec 已指出）。
  - 由 Worker 直接读宿主 `<BUNDLE_STORE_HOST_DIR>/<digest>` 当作「容器内实测」：只能证明宿主文件正确，不能证明容器实际挂载视图，不满足归因硬断言。
  - 在 `SandboxRunner` 侧执行 `docker run --rm --entrypoint sha256sum` 额外起容器：增加启动次数、影响 UC-04「零沙箱执行」计数，否决。
  - 在 overlay 环境变量里传sha256：可被伪造且与容器实际文件脱钩，否决。

## 5. Evaluator `taskIds` → 用途匹配与 `context.facts` 轮次游标

- **Decision**: 用途由 `input.taskIds` 排序后与 R04 `GET /internal/v1/rsi/experiments/{id}` 的 `suites.{train,val,test}.benchmarkCaseIds` 排序后精确集合比对推导；`rsiRoundNo` 由 `context.facts` 中 kind `'rsi-paper-bridge-state'`、id = `experimentId` 的持久化游标与 `context.callId` 幂等推导。
- **Rationale**: 实测 `agentbenchContract.input_schema` 只有 `candidateRef` 与 `taskIds`（`additionalProperties: false`），无法在 `with` 中传 `rsiRoundNo`。`context.facts` 是 `FactStore`（`read`/`write`/`list`，`src/contracts/runtime/services.ts`），`context.callId`/`idempotencyKey`/`experimentId`/`signal` 由 `src/contracts/runtime/execution.ts` 声明合并提供；`signal` 为原生 `AbortSignal`，Node 24 具备 `throwIfAborted()`。
  - 初始 state：`{ currentRound: 0, lastTrainCallId: null, baselineValCallId: null, baselineValRunId: null, baselineDurationMs: null }`；`read` 遇 `ENOENT` 按初始值处理。
  - `RSI_TRAIN`：`callId != lastTrainCallId` → `currentRound + 1` 并写回 `lastTrainCallId`；否则取 `currentRound`。首轮训练为 1，落在 R04 `1..maxRounds`。
  - `RSI_VAL`：`baselineValCallId == null` 或 `callId == baselineValCallId` → `rsiRoundNo = 0`（首次写回 `baselineValCallId`，拿到 runId 后补记 `baselineValRunId`，轮询终态后补记 `baselineDurationMs`）；其余 `Math.max(1, currentRound)`，落在 `0..maxRounds`。
  - `RSI_TEST`：恒 `0`（R04 规定）。
  - 超出 `maxRounds` 直接抛错（不取模）；三集都不匹配抛 `TASK_SET_MISMATCH`（编排配置错误，不写候选失败 Measurement）。
  - 平台运行幂等键：`'rsi-' + sha256hex([experimentId, runPurpose, String(rsiRoundNo), subject.agentReleaseId || subject.candidateVersion, subject.bundleDigest, [...taskIds].sort().join(',')].join('|')).slice(0, 40)`（≤128 字符），确保同 `callId` 重试复用原 `runId`。
- **Alternatives considered**:
  - 在 Policy `invoke.with` 附加 `rsiRoundNo`：违反 `agentbenchContract.input_schema` 的 `additionalProperties: false`，会被 `Registry.registerOperation` 的 `validate(contract.input_schema, input)` 拒绝，否决。
  - 用全局内存变量存轮次：进程重启/重试丢失，否决。
  - 反推 `rsi_rounds` 行数：轮次行登记与运行用途不一一对应（H1 第 2 轮训练 `rsi_round_no=2` 但 `rsi_rounds.round_no=1`），否决。

## 6. `recordMeasurement` 所需 `source` / `evaluation` / `details` artifact 组装步骤

实测依据：`src/contracts/models/measurement.ts`、`src/runtime/manager/facts.ts::recordMeasurement` 与 `validateArtifacts`、`src/runtime/services/facts/evidence.ts::projectEvidence`。`recordMeasurement` 会按 `measurementReference(ctx.idempotencyKey, measurement)` 重写 `ref`、重写 `evaluator`，`validateMeasurement` 后调用 `validateArtifacts` 逐个 `artifacts.readJson(ref)` 校验引用存在与 schema 合法。

- **Decision**: 所有引用对象先 `await context.artifacts.putJson(...)` 落库，再以 `typedArtifact(schemaId, schemaObj, ref)` 包装（其中 `schemaDigest = digest(schemaObj)`，来自上游 `dist/src/shared/json.js` 或同源实现）：
  1. `metricDefinitionSchema` 定义对象：`successRate`（`mapping: 'PASSED/(PASSED+FAILED)'`）与 `coverageRate`（`mapping: '(PASSED+FAILED)/total'`），各 `putJson` 得 `successRateDefRef`/`coverageRateDefRef`，缓存只存一次。
  2. 统计原始值 `{ successRate, coverageRate, counts }` `putJson` 得 `metricsSourceArtifactRef`；`measurement.metrics.successRate`/`coverageRate` 的 `available` 分支必须含 `definitionRef`、`status: 'available'`、`value: { kind: 'scalar', value: number }`、`source: { artifactRef: metricsSourceArtifactRef, pointer: '/successRate' | '/coverageRate' }`；分母 `PASSED+FAILED == 0` 时用 `unavailable` 分支（`value: null, reason: 'No decidable cases', source: null`）。
  3. 每个 `item.details`：`putJson({ caseId, verdict, score, durationMs, runId, resultId, reason: RSI_TRAIN ? truncate(≤1000) : null, guardReason? })` 得 `detailsArtifactRef`，`typedArtifact('rsi.paper-item-details/v1', itemDetailsSchemaObj, detailsArtifactRef)`；`item.evidenceIndexRef` 指向 `putJson({ schemaVersion: 'rsi.measurement-evidence/v1', entries: [{ id: 'ev-item-' + item.id + '-result', kind: 'platform-case-result', artifactRef: detailsArtifactRef, mediaType: 'application/json', sizeBytes: null, itemId: caseId, attemptId: null, access: 'execution'(RSI_TRAIN) | 'private'(VAL/TEST), integrity: 'complete' }] })`。
  4. `item.evaluation`（仅 `RSI_TRAIN` 且 `PASSED`/`FAILED`）：构造严格符合 `evaluationFeedbackSchema` 的 `feedback` 对象（`schemaVersion: 'rsi.evaluation-feedback/v1'`, `itemId`, `attemptId: String(runId)`, `executionStatus: verdict`, `scoreStatus: 'valid'|'unknown'`, `passed: true|false|null`, `primaryReward: null`, `passThreshold: null`, `checks`: PASSED 给 `[]`/FAILED 给 ≤20 条 `{ id:'rule-'+idx, status:'failed', score:null, reason:≤400字, source: { artifactRef: detailsArtifactRef, pointer:'/reason' } }`, `checksComplete: true`, `diagnostics: []`, `truncated: false`, `source: { artifactRef: detailsArtifactRef, pointer: '/reason' }`）；`putJson(feedback)` 得 `feedbackRef`，`typedArtifact('rsi.evaluation-feedback/v1', evaluationFeedbackSchema, feedbackRef)`；`RSI_VAL`/`RSI_TEST` 与其他 verdict 一律 `null`。
  5. 顶层 `conditions`/`provenance`/`profile` 各自 `putJson` 后以稳定本地 JSON Schema 常量经 `typedArtifact` 包装；`comparisonKey = conditions.fixed 非空 ? digest(conditions.fixed) : null`（上游同源 `digest`）。
  6. `itemsRef = putJson({ schemaVersion: 'rsi.measurement-items/v1', items })`；顶层 `evidenceIndexRef = putJson({ schemaVersion: 'rsi.measurement-evidence/v1', entries: [...全部 item entries, 'ev-run-summary' 顶层汇总 entry] })`；`diagnosticsRef: null`、`extensions: []`。
  7. 顶层计数：`total=taskIds.length`；`decidable=PASSED+FAILED`；`measurement.status` 与 `coverage` 按 spec §2.1 第 5 节五态规则；`items` 的 ID 集合与 `input.taskIds` 严格相等（缺行补合成 `unknown`/`none` 条目）。
- **Rationale（证据隔离）**: 实测 `projectEvidence` 在 `view='training-summary'` 时通过 `projectMeasurementTrainingFeedback` 读取全部 `item.evaluation` 并强制过 `evaluationFeedbackSchema`，同时对 `evidenceIndexRef` 中 `access ∈ {'execution','delivery'}` 且 `kind ∈ {'trajectory','final-text','delivery'}` 的条目生成预览。因此 `RSI_VAL`/`RSI_TEST` 必须 `evaluation = null` 且所有证据条目 `access = 'private'`、`kind` 用 `platform-case-result`/`platform-run-summary`，`details`/`profile`/`provenance`/`conditions` 也绝不写模型回答正文、`expectation`、`rubric`，从而让优化器上下文零正文泄漏。
- **Alternatives considered**:
  - 把 `reason` 全文写进 `details` 与 `feedback.checks`：会泄漏验证/测试回答与判分依据，违反 FR-010，否决。
  - 复用 008 `comparisonScopeKey` 当 `measurement.comparisonKey`：口径不同（007 五元组 vs `conditions.fixed` 的 `digest`），会导致跨条件误比，否决。

## 7. 确定性模型桩按系统提示标记输出的实现位置

- **Decision**: 在 `deploy/compose/model-stub/server.mjs` 中新增「仅对专用 `modelId`」生效的系统提示词规则，默认 `frozen-model` 行为完全不变。
- **Rationale**:
  1. 现有 `chooseRoute(body)` 只扫描 `userMessages(body)`，且 `recordRequest` 记录 `promptPreview = lastUserPrompt(body).slice(0,300)`；`POST /__admin/behavior` 支持 `routes[{matchPromptContains, reply, delayMs, status, echoPrompt}]`。008 全部测试依赖 `frozen-model` 默认路由与 `/__admin/behavior` 注入，不能改动其默认语义。
  2. 新增 `systemMessages(body)` 提取与 `matchSystemPromptContains` 可选路由字段（同步扩展 `validateBehavior`/`normalizeRoutes`）；**仅当** `body?.model === process.env.RSI_PROBE_MODEL_ID || 'rsi-behavior-probe'` 时启用系统提示词匹配与内置规则：系统提示含 `BEHAVIOR_DIRECTIVE_ALPHA_9` → 固定返回含 `[ALPHA_9_APPLIED]` 的回答；否则返回普通对照回答（不含该标记）。`recordRequest` 仅新增布尔 `systemPromptMatched`，不落系统提示全文。
  3. 在 `deploy/compose/docker-compose.eval.yml` 的 `model-stub` 服务增加 `RSI_PROBE_MODEL_ID` 环境变量；UC-03 创建专用 `LOCAL_ENDPOINT` 模型部署（`modelId='rsi-behavior-probe'`）并冻结到实验 `targetModelDeploymentId`，H0 与 C1 共用同一 `modelDeploymentId` 与 `evalImageDigest`，从而把「候选 Prompt 真进入被测模型输入」变成不依赖 LLM 概率波动的硬断言。
  4. UC-06 的 `proposer.agent` 真实插件链路还需要支持工具调用的 OpenAI 兼容脚本化端点：由验收脚本在本机启动独立小型 HTTP 服务端（不属于 `model-stub/server.mjs` 默认行为），按预置脚本返回 `tool_calls` 编辑 `candidate/prompts/paper-behavior.md`，`OPTIMIZER_ENDPOINT`/`OPTIMIZER_MODEL`/`OPTIMIZER_API_KEY` 指向它，保证 100% 产出目标改动并记录真实 LLM 是否附加验证。
- **Alternatives considered**:
  - 直接改 `frozen-model` 默认路由：会污染 008 既有 E2E 判分，否决。
  - 起第二个模型桩容器：增加 Compose 服务与端口，且 `PAPER_AGENT_MODEL_ALLOWED_HOSTS` 需同步扩充，收益有限，否决。

## 8. 已核实的规格与上游/仓库代码冲突点（只汇报，不改 spec）

| # | 冲突/偏差 | 实际证据 | 规划处理（不改 spec） |
| --- | --- | --- | --- |
| C1 | `evaluator.paper-benchmark` 导入路径：spec §2.1 第 5/6 节写「从根入口导入 `parseFileTree`、`validateMeasurement`、`typedArtifact`、`digest`」 | 实测 `dist/src/index.js` 根导出不含 `parseFileTree`/`validateMeasurement`/`typedArtifact`/`digest`/`evaluationFeedbackSchema`/`measurementItemsSchema`；`dist/src/contracts/index.js` 导出前者除 `digest` 外全部；`digest` 仅在 `dist/src/shared/json.js` | plan.md 与 `research.md` 写准三处已验证路径；实现从 `arsi/contracts` 与 `dist/src/shared/json.js` 只读导入；若根入口同名字典因后续变动不符，以 `Registry.assertContract` 校验为准 |
| C2 | `target.yaml` 条目字段不完整 | 上游 `parseTarget`（`src/plugins/shared/file-application/target.ts:60-120`）要求顶层 `schemaVersion: 'rsi.target/v1'` 与 `id`，且每个 `entry.description` 必填非空；010 spec §2.1 第 2 节的条目示例未列出 `schemaVersion`/`id`/`description` | `contracts/rsi-target-contract.md` 给出可过 `parseTarget` 的完整字段；行为语义完全按 spec，补齐必填元信息 |
| C3 | `S3ObjectStoreImpl.ALLOWED_PREFIXES` 只放行 `evidence/`、`artifacts/` | `platform-app/.../storage/S3ObjectStoreImpl.java:47`，`validateKey` 白名单校验会拒绝 `rsi/bundles/...` 与 `rsi/base-bundles/...` | A 组任务显式扩展为 `List.of("evidence/", "artifacts/", "rsi/base-bundles/", "rsi/bundles/")` 并加单测；否则 UC-02/UC-03 全部失败 |
| C4 | `EvidenceItem.evidenceId` 格式口径差异 | 008 `data-model.md` §4.6 写 `"ev-" + 12位hex`；010 spec §2.1 第 3 节写固定 `"ev-bundle-attribution"`。平台实际校验（`BenchmarkRunService.java:1013`）仅要求非空、≤64 且 `type ∈ EVIDENCE_TYPES`（含 `ATTRIBUTION`） | 采用 spec 的固定 `"ev-bundle-attribution"`（平台校验可通过）；建议后续同步 008 文档措辞，本批不改 spec |
| C5 | `EvidenceItem.summary` 内联 `ATTRIBUTION` 与 `RuleBasedEvaluator` 已有 S3 `attribution.json` 并存 | `RuleBasedEvaluator.java:399-410` 已上传 `attribution.json`（`type='ATTRIBUTION'`，带 `objectKey`）；010 spec 要求额外内联 `ev-bundle-attribution`（不带 S3 大对象字段） | 两者并存：S3 归因对象承载模型归因，内联项承载 Bundle 归因紧凑 JSON；注意 `WorkerRunExecutor` 追加时不得与既有 `newEvidenceId()` 冲突 |
| C6 | `model-stub` 匹配只看 user prompt | `deploy/compose/model-stub/server.mjs::chooseRoute` 仅扫描 `userMessages`，无法响应 `paper-behavior.md` 系统提示词变化 | 按 §7 对专用 `modelId` 扩展 `matchSystemPromptContains`，`frozen-model` 零回归 |
| C7 | 009 `rsi-frozen-manifest.schema.json` 尚未落盘 | `specs/009-rsi-splits-evidence-isolation/` 目录目前仅 `spec.md` + 未填写的 `plan.md`；R04 团队并行开发中 | R05 按 009 spec §2.1 的 `schemaVersion: 2` 契约编写扩展片段；A 组与 R04 对接时以最终落盘的 009 schema 为准同步可选 `agent.bundleArtifact`，不修改 008 `schemaVersion: 1` 文件 |
| C8 | `baseline.directory` 相对路径基准 | 上游 `files.ts::initialize` 用 `resolve(services.rootDirectory, baseline.directory)`，而 `Recipe.load` 的 `target.schema` 相对 recipe 所在目录解析 | `recipe-generator.mjs` 生成实验专属 recipe 时，把 `baseline.directory` 写成相对于 `createRuntime({ rootDirectory })` 的正确路径（或绝对路径），并在 `validate.mjs` 中显式传 `rootDirectory: workspace`；`contracts/rsi-target-contract.md` 记录该差异 |
| C9 | `context.signal.throwIfAborted()` | 上游 `RuntimeContext.signal` 类型为 `AbortSignal`（非自定义对象）；Node 24 的 `AbortSignal.prototype.throwIfAborted()` 存在 | 可直接使用；仅在运行取消场景额外抛带 `code:'RUN_CANCELLED'` 的 Error 以区分平台取消与本地 abort |
| C10 | `checkTarget` 对 mode-only 变更的口径 | 上游 `checkTarget` 将 `mode` 变化视为 `modify` 并可能放行（仍在 `changes:[modify]` 与限额内）；010 spec 要求 `verifyCandidateDiff` 判 `TARGET_MODE_CHANGED` | 两道校验并存：上游 `application.harness` 先过，桥接侧 `verifyCandidateDiff` 独立全文件比对兜底，命中 `TARGET_MODE_CHANGED` 并写护栏拒绝 Measurement（不启动沙箱） |
| C11 | 规则判分 `INFRA_ERROR` 入口 | `RuleBasedEvaluator.detectInfra` 目前只看超时/OOM/启动失败/非零退出/模型通道失败，不识别归因不符 | 在 `detectInfra` 增加优先级 1 的 `bundleAttributionError` 分支；无该键时 008 行为逐字节不变 |
