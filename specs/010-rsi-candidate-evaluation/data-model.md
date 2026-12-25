# Phase 1 Data Model · R05 候选评测接入

> 所有约束以本文件为唯一权威；`tasks.md` 对受限字段使用 `data-model.md` 的 `Entity.field` 引用。数据库沿用 12 张业务表、0 物理外键，R05 不新增 Flyway 迁移；与 008（`schemaVersion: 1`）和 009（`schemaVersion: 2`）契约兼容。

## 1. 文件树与 `FileTreeArtifact`

### 1.1 规范文件映射 `NormalizedFileMap`

`Map<path, { mode: number, bytes: Uint8Array }>`，由 ARSI `FileTreeArtifact` 经 `parseFileTree`（`arsi/contracts`）转换得到：

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `path` | `string` | 相对 POSIX 路径；禁止 `\`、`\0`、盘符 `^[A-Za-z]:`、绝对路径、空段、`.`、`..`；无重复（`parseFileTree.validateFileTreePath`） |
| `mode` | `integer` | `0..0o777`（`parseFileTree`）；候选与父版本同名文件的 `mode` 必须相等，否则 `TARGET_MODE_CHANGED` |
| `bytes` | `Uint8Array` | 原字节，不做 CRLF/LF 转换；白名单修改后文件须为合法 UTF-8（`TextDecoder('utf-8',{fatal:true})`）且 `1 ≤ byteLength ≤ 65536` |

### 1.2 上游 `FileTreeArtifact`（只读契约）

```json
{
  "kind": "file-tree",
  "files": [
    { "path": "bundle.yaml", "mode": 420, "base64": "..." },
    { "path": "plugins/paper-instructions/prompts/paper-behavior.md", "mode": 420, "base64": "..." }
  ]
}
```

- `files[].base64` 必须是规范 base64（`Buffer.from(s,'base64').toString('base64') === s`）；`files[].path` 唯一且合法；`files[].mode ∈ [0, 0o777]`。
- `Candidate` 对象：`{ ref, artifactRef, parentRef: string|null, experimentId }`，由 `context.readCandidate(candidateRef)` 返回；初始候选 `parentRef = null`。
- `bundleDigest`（平台口径）：对 `NormalizedFileMap` 中全部路径按 UTF-8 字节序升序，逐条拼接 `path + "\0" + sha256hex(bytes) + "\n"`，整体 SHA-256 得 64 位小写 hex；与 `prepare-bundle.py`、`SandboxRunner.computeBundleDigest`、`run-meta.mjs` 完全一致。`bundleDigest` 与 zip 字节无关。
- `candidateVersion`：`'cand-' + bundleDigest.slice(0, 16)`（21 字符，≤ `VARCHAR(64)`）；内容寻址，同一实验不同轮次同内容复用同一标签。
- `resourceDigest`（ARSI 口径）：`application.harness` 内部 `candidateResourceDigest` 计算，仅用于 ARSI Runtime 候选校验，不写入 `benchmark_runs` 清单。

### 1.3 基线必需文件与保护文件

| 类别 | 相对路径 | 约束 |
| --- | --- | --- |
| 必需且非空 | `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`plugins/paper-instructions/index.js`、`plugins/paper-instructions/package.json`、`plugins/paper-instructions/AGENTS.md`、`plugins/paper-instructions/prompts/paper-behavior.md` | 缺失或空 → `422 INVALID_BUNDLE_ARCHIVE` |
| 基线保护（逐字节不变） | 上述全部 + `plugins/paper-instructions/cordis.patch.yml` | 候选与基线 `sha256` 不等 → `422 RSI_TARGET_VIOLATION` / `TARGET_PATH_NOT_ALLOWED` |
| 动态可改白名单 | `plugins/paper-instructions/prompts/paper-behavior.md`（`targetScope.prompt=true`）、`plugins/paper-instructions/skills/<s>/SKILL.md`（`s ∈ targetScope.skills`） | 仅 `modify`；存在性由 `baselineTree` 校验；`SKILL.md` 须有单行带引号 YAML frontmatter `name`/`description` 及非空正文 |

### 1.4 `TargetSpec` 与 `CandidateDiff`

`buildTargetSchema(targetScope, baselineTree)` 派生的 `TargetSpec`：

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `allowedPaths` | `string[]` | 精确白名单路径，按 path 字典序；无目录通配；`entries` 非空 |
| `protectedPatterns` | `string[]` | `bundle.yaml`、`agent.yaml`、`dependencies.lock`、`**/AGENTS.md`、`**/package.json`、`**/index.js`、`**/cordis.patch.yml`、`**/.env`、`**/.env.*` |
| `maxChangedFiles` | `integer` | 默认 `4`，可配 `1..4`；`min(配置值, allowedPaths.length)`，`≥1` |
| `maxChangedBytes` | `integer` | 默认 `65536`，可配正整数 |

`verifyCandidateDiff(parentFiles, candidateFiles, targetSpec)` 输出 `{ passed, reasonCode, changedPaths, addedPaths, deletedPaths, modifiedPaths, violatedPaths, changedBytes, diff }`；`reasonCode` 判定顺序固定：增删类型（`TARGET_CHANGE_TYPE_NOT_ALLOWED`）→ `mode`（`TARGET_MODE_CHANGED`）→ 白名单/保护（`TARGET_PATH_NOT_ALLOWED`）→ 文件数（`TARGET_MAX_FILES_EXCEEDED`）→ 字节/UTF-8/非空（`TARGET_MAX_BYTES_EXCEEDED` / `TARGET_CONTENT_INVALID`）。`diff[]` 按路径排序，每项 `{ path, change:'modify'|'create'|'delete', beforeSha256, afterSha256, beforeBytes, afterBytes, summary }`，单文件 `summary` ≤ 2000 字符，整体作为 `rsi_rounds.candidate_diff` JSON 落库。

## 2. S3 对象布局

| 对象键 | 写入方 | 读取方 | 内容 / 约束 |
| --- | --- | --- | --- |
| `rsi/base-bundles/<baseBundleDigest>.zip` | `deploy/scripts/prepare-rsi-baseline.py` | 平台 `loadBaseBundleTree(baseRelease)` | 基线完整组装目录的规范 zip；解包摘要必须等于 `baseRelease.bundle_digest`，不等抛内部依赖错误/503 |
| `rsi/bundles/<bundleDigest>.zip` | 平台 `POST /internal/v1/rsi/bundles` | Worker `WorkerBundleStore`、平台 `/bundles` 父版本复核 | 候选完整组装目录的规范 zip（条目按路径字典序、mtime `1980-01-01T00:00:00Z`、普通文件 `0644`）；幂等覆盖同摘要对象；zip ≤ 32MB、解压 ≤ 64MB、条目 ≤ 2000 |
| `evidence/runs/<runId>/<resultId>/...` | Worker（沿用 008） | 平台证据读取接口 / 管理员 / RSI_RUNNER | 既有 `attribution.json`（`type='ATTRIBUTION'`）等大对象；R05 在 `attribution.json` 中追加 `bundleAttribution` 键，并额外内联 `ev-bundle-attribution` 证据项 |

`S3ObjectStoreImpl.ALLOWED_PREFIXES` 需由 `["evidence/", "artifacts/"]` 扩展为 `["evidence/", "artifacts/", "rsi/base-bundles/", "rsi/bundles/"]`；`WorkerS3EvidenceUploader` 的 `evidence/runs/` 前缀白名单保持不变。宿主 Bundle 缓存目录：Worker 容器内 `<BUNDLE_STORE_DIR>/<bundleDigest>`（默认 `/var/lib/pa-worker/bundles/<digest>`，设只读），对应宿主 `<BUNDLE_STORE_HOST_DIR>/<bundleDigest>`（默认 `/var/lib/paper-agent-bundles/<digest>`）；`WORKER_BUNDLE_CACHE_MAX` 默认 `64`，按 LRU 清理未被活动执行引用的目录。

## 3. Manifest `schemaVersion: 2` 的 `agent` 字段变化与 009 对齐

008 的 `specs/008-benchmark-run-execution/contracts/frozen-manifest.schema.json`（`schemaVersion: 1`, `runPurpose: "REGRESSION"`）**原文件不改**。009 定义 `schemaVersion: 2` 独立清单；R05 在 009 `agent` 块上**仅扩充候选分支的可空字段 `bundleArtifact`**，其余必填字段与含义完全沿用 009：

| `agent` 字段 | 基线分支（`candidateVersion == null`） | 候选分支（`agentReleaseId == null`） | 来源 / 对齐说明 |
| --- | --- | --- | --- |
| `agentKey` | 非空 | 同基线 | 009 必填 |
| `baseReleaseId` | 等于实验 `base_release_id` | 同基线 | 009 必填，供继承镜像信息 |
| `agentReleaseId` | 等于实验 `base_release_id` | **`null`** | 009 必填（可空） |
| `candidateVersion` | **`null`** | `'cand-' + bundleDigest.slice(0,16)` | 009 必填（可空）；与 `benchmark_runs.candidate_version` 一致 |
| `version` | 基线发布版本 | 与基线发布版本一致 | 009 必填 |
| `bundleDigest` | 基线 `bundle_digest`（== 镜像 label） | 候选 64 位小写 hex（≠ 镜像 label） | 009 必填；与 `rsi_rounds.bundle_digest`、请求 `bundleDigest` 一致 |
| `evalImageDigest` | 基线发布 `eval_image_digest`（64 hex） | **完全等于基线发布 `eval_image_digest`** | 009 必填；同实验所有运行不变 |
| `contractVersion` / `manifestSha256` | 同基线 | 同基线 | 009 必填 |
| **`bundleArtifact`**（R05 扩充，可选且固定写 `null` 或对象） | **`null`** | `{ objectKey: "rsi/bundles/<bundleDigest>.zip", sizeBytes?: long }` | 009 schema 中声明 `type: ['object','null']`、`additionalProperties: false`；候选分支对象非空且 `objectKey` 必须匹配 `^rsi/bundles/[0-9a-f]{64}\.zip$`；实现时由 R04/R05 同步更新 009 schema；创建后不可 `UPDATE` |

清单其他字段（`runPurpose`、`suite`、`model`、`runtimeProfile`、`runtimeProfileDigest`、`evaluatorVersion`、`comparisonScope`、`comparisonScopeKey`、`scoringPolicy:'RULES_ONLY_DEC04'`、`llmJudgeEnabled:false`、`rsi`、`authorizationScope`、`createdBy`、`createdAt`）严格按 009 §2.1 与 `rsi-frozen-manifest.schema.json` 落盘，不增密钥或令牌。

## 4. `benchmark_results.evidence_json` 的 `ATTRIBUTION` 项结构

沿用 008 `EvidenceItem` 字段（`evidenceId`、`type`、`summary`、`locator` 与可选 S3 字段）。R05 新增内联项（不带 `objectKey`/`sha256`/`sizeBytes`/`contentType`）：

```json
{
  "evidenceId": "ev-bundle-attribution",
  "type": "ATTRIBUTION",
  "summary": "{\"bundleDigest\":\"<64hex>\",\"evalImageDigest\":\"<64hex>\",\"bundleMountMode\":\"bind-readonly\",\"paperBehaviorSha256\":\"<64hex>\",\"indexJsSha256\":\"<64hex>\",\"containerPaperBehaviorSha256\":\"<64hex>\",\"containerIndexJsSha256\":\"<64hex>\",\"containerBundleDigest\":\"<64hex>\"}",
  "locator": "plugins/paper-instructions/prompts/paper-behavior.md"
}
```

| 字段 | 约束 |
| --- | --- |
| `evidenceId` | 固定 `"ev-bundle-attribution"`；平台校验仅要求非空、≤64、`type ∈ EVIDENCE_TYPES`（`ATTRIBUTION` 已在列）；同一结果内唯一（与既有 `newEvidenceId()` 不冲突） |
| `type` | `"ATTRIBUTION"` |
| `summary` | 紧凑 JSON 字符串（无多余空格），所有键值总长度 `< 1000` 字符；候选模式下 `bundleMountMode="bind-readonly"`、基线模式 `"baked"`；`paperBehaviorSha256 == containerPaperBehaviorSha256 == sha256(C1 paper-behavior.md)`，`indexJsSha256` 与 H0 相同 |
| `locator` | 固定 `"plugins/paper-instructions/prompts/paper-behavior.md"` |
| S3 字段 | 全部省略（内联返回，避免与 008 已有的 S3 `attribution.json` 重复） |

容器内 `/workspace/run/bundle-attribution.json`（由 `entrypoint.sh` + `bundle-attribution.mjs` 写入，经 `docker cp` 落到 `archiveDir/workspace-run/`）字段：`{ paperBehaviorSha256, indexJsSha256, containerBundleDigest, capturedAt, mountPath }`；宿主 `SandboxExecutionResult.bundleAttribution` 为 `Map<String,Object>`，含上表 `summary` 全部键（兼容构造器委托空 Map）。归因不符或缺失 → `INFRA_ERROR` + `reason` 含 `BUNDLE_ATTRIBUTION_MISMATCH`。

## 5. Measurement Artifact JSON 结构（`rsi.measurement/v1`）

顶层 `Measurement` 严格遵循上游 `measurementSchema`；以下为各项 `TypedArtifact` 指向的 JSON 结构（`schemaDigest = digest(schema)`）。

### 5.1 `conditions.paper-benchmark/v1` 指向对象

```json
{
  "fixed": {
    "benchmarkSuiteId": "...", "suiteVersionNo": 1, "corpusRev": "...",
    "evaluatorVersion": "rules-v1", "scoringPolicy": "RULES_ONLY_DEC04",
    "llmJudgeEnabled": false, "modelDeploymentId": "...", "modelId": "...",
    "modelFingerprint": "...", "parameters": {}, "runtimeProfileDigest": "...",
    "evalImageDigest": "...", "dshVersion": "0.2.2-rc.5", "revisionStatus": "PINNED"
  },
  "variable": {
    "runPurpose": "RSI_TRAIN|RSI_VAL|RSI_TEST", "rsiRoundNo": 0,
    "candidateVersion": null, "agentReleaseId": "...", "bundleDigest": "..."
  }
}
```

`comparisonKey = digest(conditions.fixed)`（64 hex，`digest` 与上游同源）；优化器模型标识绝不进入 `fixed.modelId`。

### 5.2 `provenance.paper-benchmark/v1`、`profile.paper-benchmark/v1`

```json
{
  "provenance": {
    "baseReleaseId": "...", "candidateVersion": null, "bundleDigest": "...",
    "platformRunId": "...", "parentCandidateRef": null,
    "arsiCommit": "791be8e7fb9c537e9bf19796a1db289028b24141",
    "bridge": "evaluator.paper-benchmark/1", "optimizerModelLabel": null
  },
  "profile": {
    "requestedTaskIds": ["C-101@v1"], "platformRunId": "...", "runStatus": "COMPLETED",
    "runPurpose": "RSI_VAL", "rsiRoundNo": 0, "outcomeCounts": {"PASSED":0,"FAILED":0,"PENDING_REVIEW":0,"INFRA_ERROR":0,"NOT_RUN":0},
    "decidableCount": 0, "totalCount": 1, "passRate": null, "coverageRate": 0,
    "comparisonScopeKey": null,
    "targetGuard": null
  }
}
```

`RSI_VAL`/`RSI_TEST` 的 `profile` 与 `provenance` 不含模型回答正文、`expectation`、`rubric`；`targetGuard` 在护栏拒绝时为 `{ passed:false, reasonCode, violatedPaths }`。

### 5.3 `item.details`、`evaluationFeedback`、`evidenceIndex`、`metrics`

| Artifact | 结构要点 |
| --- | --- |
| `rsi.paper-item-details/v1` | `{ caseId, verdict, score, durationMs, runId, resultId, reason: RSI_TRAIN ? truncate≤1000 : null, guardReason? }`；`reason` 在 VAL/TEST 固定 `null` |
| `rsi.evaluation-feedback/v1` | 严格符合上游 `evaluationFeedbackSchema`：`schemaVersion`, `itemId`, `attemptId:String(runId)`, `executionStatus:verdict`, `scoreStatus:'valid'|'unknown'`, `passed:true/false/null`, `primaryReward:null`, `passThreshold:null`, `checks` ≤20 条 `{id,status:'failed',score:null,reason≤400,source:{artifactRef,pointer:'/reason'}}`, `checksComplete:true`, `diagnostics:[]`, `truncated:false`, `source:{artifactRef:detailsArtifactRef,pointer:'/reason'}`；**仅 RSI_TRAIN 且 PASSED/FAILED 非空**，其余 `item.evaluation = null` |
| `rsi.measurement-evidence/v1` | `{ schemaVersion:'rsi.measurement-evidence/v1', entries:[{ id, kind:'platform-case-result'|'platform-run-summary', artifactRef, mediaType:'application/json', sizeBytes:null, itemId, attemptId:null, access:'execution'|'private', integrity:'complete' }] }`；`RSI_TRAIN` → `'execution'`，`RSI_VAL`/`RSI_TEST` → `'private'`；顶层汇总 entry `id:'ev-run-summary'`, `artifactRef:profile.artifactRef`, `itemId:null` |
| `metricDefinitionSchema` 定义 | `{ id:'successRate'|'coverageRate', description, unit:'ratio', valueKind:'scalar', version:1, aggregation:'ratio', mapping:'PASSED/(PASSED+FAILED)' | '(PASSED+FAILED)/total' }`；`metrics.*.source` 在 `available` 分支为 `{ artifactRef:metricsSourceArtifactRef, pointer:'/successRate'|'/coverageRate' }`；分母 0 的 `successRate` 为 `unavailable`（`value:null, reason:'No decidable cases', source:null`） |

`items` 的 ID 集合与 `input.taskIds` 严格相等；`measurement.experimentId === context.experimentId`、`measurement.callId === context.callId`；`startedAt`/`finishedAt` 为 ISO-8601；`diagnosticsRef: null`、`extensions: []`。

## 6. 状态与派生规则

| 实体 / 字段 | 状态或约束 |
| --- | --- |
| `experiment.executionStatus` | 沿用 009 九态；R05 运行受理仅 `RUNNING`（`RSI_TRAIN`/`RSI_VAL`）与 `INDEPENDENT_TESTING`（仅 `RSI_TEST`）；`CANCELLING`/`CANCELLED` 触发桥接上抛 |
| `rsi_rounds` | 主键 `(experiment_id, round_no)`；`roundNo ∈ 1..maxRounds`；`candidate_version` 与 `bundle_digest` 一致；内容寻址允许同候选跨轮复用 |
| `benchmark_runs` | `agent_release_id` 与 `candidate_version` 严格二选一；`model_deployment_id == experiment.target_model_deployment_id`；`frozen_manifest_json` 创建后不可变；候选分支 `agent.bundleArtifact.objectKey` 必须在 S3 存在 |
| `benchmark_results.verdict` | `PASSED`/`FAILED` → `item.status:'succeeded'`、`coverage:'complete'`；`PENDING_REVIEW`/`NOT_RUN` → `'unknown'`/`'none'`；`INFRA_ERROR` → `'failed'`/`'none'` 且不进通过率分母 |
| Measurement 顶层 | 运行 `FAILED` 或 `decidable == 0` → `status:'failed'`；`pendingReview > 0` → `'unknown'`；其余 `decidable > 0` → `'succeeded'`；`coverage`：`nonDecidable == 0` → `'complete'`、`decidable > 0` → `'partial'`、否则 `'none'` |
| 游标 `rsi-paper-bridge-state` | `context.facts` kind + `id = experimentId`；`{ currentRound, lastTrainCallId, baselineValCallId, baselineValRunId, baselineDurationMs }`；超 `maxRounds` 抛错不取模 |
