# Contract: 平台运行结果 → `rsi.measurement/v1` 映射

上游依据：`arsi/contracts`（`dist/src/contracts/index.js`）的 `validateMeasurement`、`measurementItemsSchema`、`measurementEvidenceSchema`、`evaluationFeedbackSchema`、`metricDefinitionSchema`、`typedArtifact`；`dist/src/shared/json.js` 的 `digest`；`dist/src/runtime/manager/facts.js` 的 `recordMeasurement` / `validateArtifacts`。

## 1. 用途与轮次推导

- 用途：`input.taskIds` 排序后与 R04 `GET /internal/v1/rsi/experiments/{id}` 的 `suites.train/val/test.benchmarkCaseIds` 排序后精确集合比对，分别得 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST`；均不匹配抛 `TASK_SET_MISMATCH`。
- 轮次：`context.facts` kind `'rsi-paper-bridge-state'`、id = `experimentId`，结构 `{ currentRound:0, lastTrainCallId:null, baselineValCallId:null, baselineValRunId:null, baselineDurationMs:null }`；配合 `context.callId` 幂等推导（TRAIN 新 callId +1；VAL 首次/基线 callId = 0；TEST 恒 0）；超过 `maxRounds` 抛错不取模。

## 2. 逐例五态映射与证据分级

| 平台 `verdict` | `item.status` | `item.coverage` | `item.evaluation` | `evidence.access` |
| --- | --- | --- | --- | --- |
| `PASSED` | `succeeded` | `complete` | 仅 `RSI_TRAIN`：`evaluationFeedback` TypedArtifact（`passed:true`, `checks:[]`）；VAL/TEST `null` | TRAIN `execution`；VAL/TEST `private` |
| `FAILED` | `succeeded` | `complete` | 仅 `RSI_TRAIN`：`evaluationFeedback` TypedArtifact（`passed:false`, `checks` ≤20 条）；VAL/TEST `null` | 同上 |
| `PENDING_REVIEW` | `unknown` | `none` | `null` | 同上 |
| `INFRA_ERROR` | `failed` | `none` | `null` | 同上（不进通过率分母） |
| `NOT_RUN` | `unknown` | `none` | `null` | 同上（不进通过率分母） |

所有 `item` 公共字段：`id`（= `benchmarkCaseId`，与 `input.taskIds` 严格一一对应）、`subject: { kind:'task', id, parameters:null }`、`status`、`coverage`、`comparisonKey`（与顶层一致）、`metrics: {}`、`evaluation`、`evidenceIndexRef`、`details`。缺失结果行补合成 `unknown`/`none` 条目并在 `details` 注明 `missing result row`。

## 3. `recordMeasurement` 必过引用组装

1. 先 `putJson` 两个 `metricDefinitionSchema` 定义（`successRate` mapping `PASSED/(PASSED+FAILED)`；`coverageRate` mapping `(PASSED+FAILED)/total`）与统计原始值 `{ successRate, coverageRate, counts }`；`available` 分支 `source = { artifactRef: metricsSourceArtifactRef, pointer: '/successRate'|'/coverageRate' }`；`successRate` 分母 0 用 `unavailable`（`value:null, reason:'No decidable cases', source:null`）。
2. 每个 item `details` 与（仅 TRAIN 的 PASSED/FAILED）`evaluationFeedback` 分别 `putJson` 后 `typedArtifact` 包装；`feedback.source` 与每条 `check.source` 为 `{ artifactRef: detailsArtifactRef, pointer:'/reason' }`；`checks` 最多 20 条且 `reason` ≤400 字符；`details.reason` 仅 TRAIN 写截断 ≤1000 字符，VAL/TEST 固定 `null`。
3. 顶层 `conditions`/`provenance`/`profile` 各 `putJson` + `typedArtifact`；`comparisonKey = conditions.fixed 非空 ? digest(conditions.fixed) : null`。`conditions.fixed.modelId` 只写冻结目标模型，不写优化器模型。
4. `itemsRef` → `{ schemaVersion:'rsi.measurement-items/v1', items }`；顶层 `evidenceIndexRef` → `{ schemaVersion:'rsi.measurement-evidence/v1', entries: [...全部 item entries, ev-run-summary] }`，每个 entry 的 `artifactRef` 必须已存在；entry `kind` 使用 `platform-case-result` / `platform-run-summary`。
5. 顶层 `status`/`coverage`：`decidable = passed + failed`、`nonDecidable = total - decidable`；运行 `FAILED` 或 `decidable == 0` → `status='failed'`；`pendingReview > 0` → `'unknown'`；否则 `decidable > 0` → `'succeeded'`；`coverage`：`nonDecidable == 0` → `'complete'`、`decidable > 0` → `'partial'`、否则 `'none'`。
6. `experimentId === context.experimentId`、`callId === context.callId`、`diagnosticsRef: null`、`extensions: []`；调 `await context.recordMeasurement(measurement)` 返回 `measurementRef`，`execute` 返回 `{ measurementRef }`。

## 4. Target 护栏拒绝与错误边界

`verifyCandidateDiff` 失败时不调用平台运行接口；构造与 `input.taskIds` 等长且 ID 对应的 `items`（`status:'failed'`, `coverage:'none'`, `evaluation:null`, `metrics:{}`, `details.guardReason`, evidence `access:'private'`），顶层 `status:'failed'`, `coverage:'none'`, `metrics` 走 `unavailable`（`reason:'Candidate rejected by Target guard'`），`profile.targetGuard = { passed:false, reasonCode, violatedPaths }`，正常返回 `{ measurementRef }`。

允许 `throw`：`context.signal.throwIfAborted()` 触发、实验/运行取消（`RUN_CANCELLED`）、平台控制面持续不可达、超 `runTimeoutMs`（`PLATFORM_RUN_TIMEOUT`）、`TASK_SET_MISMATCH`/`RUNNER_TOKEN_MISSING`/`BUNDLE_DIGEST_MISMATCH`/推导轮次超 `maxRounds`。绝不把这些吞成候选成功 Measurement。
