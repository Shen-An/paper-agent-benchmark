# Phase 1 Data Model · R06 多轮 RSI 与独立测试

**Feature**: [spec.md](./spec.md) · **Plan**: [plan.md](./plan.md) · **Contracts**: [contracts/](./contracts/)

## 1. 数据范围与不变量

- **零新增迁移**：沿用 V001–V004 的 12 张业务表、0 物理外键；本批只读写 rsi_experiments、rsi_rounds、benchmark_runs、benchmark_results 已有列。
  - rsi_experiments：selected_round_no、execution_status、adoption_status、optimizer_resource、summary、budget_json（只读）、updated_at。
  - rsi_rounds：status、parent_version、candidate_version、bundle_digest、candidate_diff、selector_reason、selector_reason_code、memory_version、reflection_version、summary、updated_at。
- **应用逻辑外键**：selected_round_no 为 NULL 或本实验某条 status='COMPLETED' 且 selector_reason.accepted == true 的 round_no。
- **运行归属**：训练/验证/测试运行不在 rsi_rounds 冗余存 run_id，统一经 benchmark_runs (rsi_experiment_id, rsi_round_no, run_purpose) + 候选版本标签关联；test_h0/test_ht 精确 runId 记入 summary.result.testH0RunId / testHtRunId。
- **冻结清单不可变**：benchmark_runs.frozen_manifest_json 在创建后任何接口均不得修改（测试对其原始列做 SHA-256 断言）。test_h0/test_ht 的清单中 evalImageDigest、model 全块、runtimeProfile/runtimeProfileDigest、evaluatorVersion、suite（同 RSI_TEST 冻结集）完全一致，仅 agent 被测版本字段不同。
- **时间与差值单位**：时间戳 UTC ISO / DATETIME(6)（沿用现有 Clock）；valDelta/testDelta 单位为百分点（2/4=50% → 3/4=75% 时为 25.0），分母为 0 时比率为 null、差值为 null。
- **零自动采用**：任何 R06 路径都不 INSERT/UPDATE agent_releases，不更新 agents.active_release_id，不写 adopted_by/adopted_at；status 派生规则固定为 adoptionStatus == 'NONE' ? executionStatus : adoptionStatus。

## 2. rsi_rounds 字段写入矩阵（按 SELECTED / NO_CHANGE / GUARD_REJECTED 分支）

说明：SELECTED 表示 hasEffectiveChange == true 走 validate → select → persistRound 的正常验证分支，其 accepted 可为 true（晋级）或 false（退化/覆盖率下降/不可比/未改进）；NO_CHANGE 与 GUARD_REJECTED 均不跑 validate，status 仍为 COMPLETED（rsi_rounds.status 无 REJECTED 枚举）。

| 列 | SELECTED（accepted=true） | SELECTED（accepted=false） | NO_CHANGE | GUARD_REJECTED | R05 预登记 RUNNING 行的更新规则 |
| --- | --- | --- | --- | --- | --- |
| experiment_id | 本实验 ID | 本实验 ID | 本实验 ID | 本实验 ID | 不变（按 (experiment_id, round_no) 定位） |
| round_no | input.roundNo（1..maxRounds） | 同左 | 同左 | 同左 | 不变；不存在时由 /rounds/persist 插入 |
| status | COMPLETED | COMPLETED | COMPLETED | COMPLETED | RUNNING → COMPLETED |
| parent_version | input.parentVersion（当前父标签） | 同左 | 同左 | 同左 | 覆盖为请求值（R05 预登记时可能为空或旧值） |
| candidate_version | input.roundCandidateVersion（cand- + digest前16位）；须与已有行相等，否则 409 ROUND_CANDIDATE_CONFLICT | 同左 | input.parentVersion（无新候选，复制父标签） | input.roundCandidateVersion（被拒候选内容标签，仅审计不执行） | 已有行 candidate_version != 请求值 → 409 ROUND_CANDIDATE_CONFLICT 不改库 |
| bundle_digest | 候选内容 64 hex（与 R05 预登记一致时保留） | 同左 | NULL（无新候选） | 被拒候选 64 hex（未上传则 NULL） | 非空则保留并校验一致；空则按请求写入或保持 NULL |
| candidate_diff | JSON.stringify(JSON.parse(input.diffJson))（改动文件数组） | 同左 | [] | JSON.parse(input.diffJson)（被拒改动摘要） | 覆盖为请求值 |
| selector_reason | context.artifacts.readJson(input.selectorDecisionRef) 的紧凑 JSON 字符串，含四项布尔全 true、accepted: true、reasonCode: ACCEPTED | 同左，四项按真实判定、accepted: false、executed: true，对应 reasonCode（REGRESSION_ON_PASSED_CASES / COVERAGE_DECREASED / PASS_RATE_NOT_IMPROVED / NOT_COMPARABLE / CANDIDATE_EVALUATION_FAILED） | 规范 JSON：四项布尔全 false、candidateFeasible: false、accepted: false、reasonCode: NO_EFFECTIVE_CHANGE、executed: false | 规范 JSON：四项布尔全 false、candidateFeasible: false、accepted: false、reasonCode: TARGET_VIOLATION、guardReasonCode: input.guardDetailCode、executed: false | 覆盖；必须是合法 JSON 对象且含布尔 accepted，且与 body.accepted 一致，否则 422 INVALID_SELECTOR_REASON |
| selector_reason_code | 等于 selector_reason.reasonCode（ACCEPTED） | 同左（对应原因码） | NO_EFFECTIVE_CHANGE | TARGET_VIOLATION | 覆盖 |
| memory_version | 从 context.facts 的 evolution-runs + calls 解析的 mem- + sha256(memoryRef).slice(0,12) 或 mem-initial，取不到写 NULL | 同左 | 同左 | 同左 | 请求非空则写入，否则保留原值或置 NULL |
| reflection_version | 开启 Reflection 时 ref- + sha256(proposer.md 内容或 revisionRef).slice(0,12)；关闭写 NULL | 同左 | 同左 | 同左 | 请求非空则写入，否则保留原值或置 NULL |
| summary | JSON 文本对象 { proposeCallId, proposerRevisionRef, memoryVersion, reflectionVersion, optimizerModel }（可取 NULL） | 同左 | 同左 | 同左 | 覆盖 |
| created_at | 新增行写当前 UTC；已有行不变 | 同左 | 同左 | 同左 | 不变 |
| updated_at | 当前 UTC | 同左 | 同左 | 同左 | 当前 UTC |
| deleted_at | NULL | NULL | NULL | NULL | 不变（软删除行不可被 /rounds/persist 复活） |

**平台事务副作用**（POST /internal/v1/rsi/experiments/{id}/rounds/persist）：

1. 校验 roundNo 为 1..budget.maxRounds、parentVersion/candidateVersion 非空且 ≤ 64 字符、selectorReason 合法 JSON 对象且 body.accepted === parsed.accepted。
2. Upsert 轮次行（冲突规则见上表），status 固定写 COMPLETED。
3. accepted == true → 同事务写 rsi_experiments.selected_round_no = roundNo（单调循环下指向最近晋级轮）；accepted == false → 不改 selected_round_no。
4. 实验处于 COMPLETED/COMPLETED_INCOMPLETE_TEST/BUDGET_EXHAUSTED/CANCELLED/FAILED 等终态时收到 persist → 409 INVALID_RSI_TRANSITION，不改历史。

## 3. rsi_experiments 字段写入矩阵

| 列 | POST /status（RUNNING） | POST /status（INDEPENDENT_TESTING） | POST /rounds/persist | POST /finalize | 取消 / 孤儿收敛 |
| --- | --- | --- | --- | --- | --- |
| execution_status | QUEUED → RUNNING（满员 409 RSI_EXPERIMENT_SLOT_BUSY；非法迁移 409 INVALID_RSI_TRANSITION） | RUNNING → INDEPENDENT_TESTING | 不变（须处于 FINALIZE 前段） | INDEPENDENT_TESTING → COMPLETED 或 COMPLETED_INCOMPLETE_TEST；allowFromRunning=true 且为 RUNNING 时同事务先迁 INDEPENDENT_TESTING 再收尾；已 BUDGET_EXHAUSTED 终态不覆盖 | RUNNING/INDEPENDENT_TESTING → CANCELLING → CANCELLED；预算硬顶未测完 → BUDGET_EXHAUSTED |
| adoption_status | NONE（保持） | NONE（保持） | NONE（保持） | bothComplete == true → CANDIDATE_READY；否则保持 NONE | 保持 NONE |
| selected_round_no | 不变 | 不变 | accepted == true 时写 roundNo；否则不变 | 不变（读出用于计算 hTEqualsH0/finalCandidateVersion/valDelta） | 不变（保留已晋级指针） |
| optimizer_resource | 可选 optimizerResource（非空 ≤256 字符，形如 optimizer=MODEL@endpointHost;arsiconf=791be8e7fb9c，不含 API Key）时写入 | 不变 | 不变 | 不变 | 不变 |
| summary | 不变 | 不变 | 不变 | 保留既有 frozen 与 cancelReason，覆盖 result 子对象（见 §5） | 可追加 cancelReason（如 RSI_RUNNER_RESTART_NO_RESUME），不删 frozen/result |
| updated_at | 当前 UTC | 当前 UTC | 仅 accepted == true 时随指针更新 | 当前 UTC | 当前 UTC |
| budget_json | 只读 | 只读 | 只读 | 只读 | 只读 |

## 4. selector_reason JSON Schema（rsi_rounds.selector_reason 列）

规范紧凑 JSON 字符串；可复制的完整 Schema 见 [contracts/selector-reason.schema.json](./contracts/selector-reason.schema.json)。核心必填键：四项布尔判定 + accepted + reasonCode；正常执行 select 的轮次含 parent/candidate 计数、regressedCaseIds、comparisonChecks 与运行 ID；未执行验证的轮次 executed: false。

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "additionalProperties": false,
  "required": ["version", "comparable", "coverageNotDecreased", "zeroRegression", "passRateImproved", "candidateFeasible", "accepted", "reasonCode", "executed"],
  "properties": {
    "version": { "const": 1 },
    "comparable": { "type": "boolean" },
    "coverageNotDecreased": { "type": "boolean" },
    "zeroRegression": { "type": "boolean" },
    "passRateImproved": { "type": "boolean" },
    "candidateFeasible": { "type": "boolean" },
    "accepted": { "type": "boolean" },
    "reasonCode": { "type": "string", "minLength": 1 },
    "executed": { "type": "boolean" },
    "regressionTolerance": { "type": "integer", "minimum": 0 },
    "guardCaseIds": { "type": "array", "items": { "type": "string" } },
    "guardReasonCode": { "type": "string" },
    "parentRunId": { "type": "string" },
    "candidateRunId": { "type": "string" },
    "parent": { "$ref": "#/definitions/counts" },
    "candidate": { "$ref": "#/definitions/counts" },
    "regressedCaseIds": { "type": "array", "items": { "type": "string" } },
    "guardViolations": { "type": "array", "items": { "type": "string" } },
    "comparisonChecks": {
      "type": "object",
      "additionalProperties": false,
      "required": ["runCompleted", "suiteId", "corpusRev", "evaluatorVersion", "executionConditions", "decidableCaseSet"],
      "properties": {
        "runCompleted": { "type": "boolean" },
        "suiteId": { "type": "boolean" },
        "corpusRev": { "type": "boolean" },
        "evaluatorVersion": { "type": "boolean" },
        "executionConditions": { "type": "boolean" },
        "decidableCaseSet": { "type": "boolean" }
      }
    },
    "selection": { "type": "object" },
    "note": { "type": "string" }
  },
  "definitions": {
    "counts": {
      "type": "object",
      "required": ["passed", "failed", "decidable", "total", "passRate", "coverageRate"],
      "properties": {
        "passed": { "type": "integer", "minimum": 0 },
        "failed": { "type": "integer", "minimum": 0 },
        "decidable": { "type": "integer", "minimum": 0 },
        "total": { "type": "integer", "minimum": 0 },
        "passRate": { "type": "number" },
        "coverageRate": { "type": "number" }
      }
    }
  }
}
```

固定 reasonCode 优先级（UC-02 断言稳定原因码）：全部通过 → ACCEPTED；!comparable → (!candidateFeasible ? CANDIDATE_EVALUATION_FAILED : NOT_COMPARABLE)；!coverageNotDecreased → COVERAGE_DECREASED；!zeroRegression → REGRESSION_ON_PASSED_CASES；!passRateImproved → PASS_RATE_NOT_IMPROVED。未执行验证分支固定 NO_EFFECTIVE_CHANGE（NO_CHANGE）与 TARGET_VIOLATION（GUARD_REJECTED，附 guardReasonCode），四项判定键均 false、executed: false。selector_reason_code 列恒等于解析后的 reasonCode。

## 5. summary.result JSON Schema（finalize 时刻审计快照）

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["stopReason", "selectedRoundNo", "finalCandidateVersion", "hTEqualsH0", "valDelta", "testDelta", "testH0RunId", "testHtRunId", "testIncomplete", "warning", "finalizedAt"],
  "properties": {
    "stopReason": { "type": "string", "enum": ["MAX_ROUNDS", "STOP_AT_SCORE", "ITERATION_BUDGET_RESERVE", "BUDGET_HARD_CAP", "PROPOSER_ERROR_STOPPED", ""] },
    "selectedRoundNo": { "type": ["integer", "null"], "minimum": 1 },
    "finalCandidateVersion": { "type": ["string", "null"] },
    "hTEqualsH0": { "type": "boolean" },
    "valDelta": { "type": ["number", "null"], "description": "百分点，四舍五入保留 2 位小数" },
    "testDelta": { "type": ["number", "null"], "description": "百分点；测试未完整完成时必须为 null，绝不复用旧轮次差值" },
    "testH0RunId": { "type": ["string", "null"] },
    "testHtRunId": { "type": ["string", "null"] },
    "testIncomplete": { "type": "boolean" },
    "warning": { "type": ["string", "null"], "description": "testIncomplete 时包含「独立测试验证未完成」" },
    "finalizedAt": { "type": "string", "format": "date-time" }
  }
}
```

summary 顶层同时保留 R04 的 frozen（含 baseReleaseId、三集、reflectionEnabled、regressionTolerance、guardCaseIds 等）与取消时的 cancelReason，finalize 仅写入/覆盖 result 子对象。快照数值不直接供前端展示；前端只使用 §6 的实时派生值。

## 6. independentTest 响应结构（管理员详情实时派生）

完整 Schema 见 [contracts/independent-test.schema.json](./contracts/independent-test.schema.json)。

| 字段 | 类型 | 实时派生口径 |
| --- | --- | --- |
| h0 / ht | RunSummary `| null` | 含 runId、status、passRate、coverageRate、outcomeCounts（五态）、modelDeploymentId、corpusRev、evaluatorVersion；优先按 summary.result.testH0RunId/testHtRunId 定位并校验属于本实验且 run_purpose=RSI_TEST，未传时回退查找；H_T=H_0 时两者 runId 相同 |
| hTEqualsH0 | boolean | selectedRoundNo == null 时为 true |
| selectedRoundNo | integer `| null` | rsi_experiments.selected_round_no |
| finalCandidateVersion | string `| null` | selectedRoundNo 对应轮的 candidate_version；无晋级为 null |
| testDelta | number `| null` | 百分点 (S_test(HT) - S_test(H0)) * 100（2 位小数）；h0.runId == ht.runId 时精确 0.0；executionStatus == COMPLETED_INCOMPLETE_TEST 或测试运行未完整完成时严格 null |
| valDelta | number `| null` | 百分点 (passRateFinalVal - passRateBaseVal) * 100；基线验证为 rsi_round_no=0 的最新有效 RSI_VAL，最终父验证为 selectedRoundNo 对应轮 RSI_VAL（无晋级用基线） |
| testIncomplete | boolean | executionStatus == COMPLETED_INCOMPLETE_TEST 或 h0/ht 未完成 |
| warning | string `| null` | testIncomplete 时固定包含「独立测试验证未完成」 |
| cases | array | h0 与 ht 均存在时按 benchmarkCaseId 对齐：{ benchmarkCaseId, caseKey, h0Verdict, htVerdict, change }；change ∈ improved/regressed/unchanged；不返回回答全文，证据链接由 008 既有运行详情接口查看 |
| snapshot | object | summary.result 的只读审计快照（页面不展示用于数值对比） |

管理员详情同时补 baselineValidation（run 0 的 RSI_VAL 摘要）、rounds[i].valComparison / rounds[i].trainRun、usage.usedCaseExecutions；status 仍按 R04 规则派生。

## 7. 状态迁移表

### 7.1 execution_status（9 态，沿用 api.md / R04）

| 当前态 | 目标态 | 触发条件与写入方 | 守卫 |
| --- | --- | --- | --- |
| QUEUED | RUNNING | rsi-runner 调 POST /status（reason='Runner claimed experiment'，可带 optimizerResource） | 平台事务保证活跃数 ≤ max-active-experiments（默认 1），否则 409 RSI_EXPERIMENT_SLOT_BUSY |
| QUEUED | CANCELLING / CANCELLED | 管理员取消 | R04 既有级联取消 |
| RUNNING | INDEPENDENT_TESTING | Policy 的 enterIndependentTesting 调 POST /status（reason=stopReason）；或 /finalize 带 allowFromRunning=true 同事务补救 | 仅 RSI_RUNNER 本实验令牌 |
| RUNNING | COMPLETED_INCOMPLETE_TEST | 非预算异常中断且非管理员取消（testDelta=null，adoptionStatus=NONE） | 不写 agent_releases |
| RUNNING | BUDGET_EXHAUSTED | 硬预算/墙钟熔断且盲测也无法完整完成（adoptionStatus=NONE） | summary.stopReason=BUDGET_HARD_CAP 等 |
| RUNNING | FAILED | 循环阶段不可恢复控制面/代码致命错误 | 不复用已完成轮次自动续跑 |
| RUNNING | CANCELLING → CANCELLED | 管理员取消 / SIGTERM / rsi-runner 重启孤儿收敛（cancelReason=RSI_RUNNER_RESTART_NO_RESUME） | 级联取消子运行，保留已完成轮次与证据 |
| INDEPENDENT_TESTING | COMPLETED | /finalize 且 bothComplete == true（testH0/testHt 均 COMPLETED、PENDING_REVIEW=0、NOT_RUN=0） | 同事务写 adoption_status=CANDIDATE_READY、summary.result |
| INDEPENDENT_TESTING | COMPLETED_INCOMPLETE_TEST | /finalize 且 bothComplete == false（非预算原因） | adoption_status 保持 NONE、testDelta=null、warning=「独立测试验证未完成」 |
| INDEPENDENT_TESTING | BUDGET_EXHAUSTED | 预算/墙钟硬顶导致独立测试无法完成 | adoption_status 保持 NONE |
| INDEPENDENT_TESTING | FAILED | 独立测试阶段致命控制面/代码错误（按规格优先 COMPLETED_INCOMPLETE_TEST） | 不自动续跑 |
| INDEPENDENT_TESTING | CANCELLING → CANCELLED | 管理员取消 / SIGTERM | 保留已完成轮次 |
| 终态（COMPLETED/COMPLETED_INCOMPLETE_TEST/BUDGET_EXHAUSTED/CANCELLED/FAILED） | 任何 | 禁止改写（幂等查询返回当前态；/rounds/persist 返回 409 INVALID_RSI_TRANSITION；/finalize 对 CANCELLED 等返回 409） | 终态不回退，不自动重入队列 |

### 7.2 adoption_status 与 rsi_rounds.status

- adoption_status：NONE → CANDIDATE_READY 仅由 /finalize 在 bothComplete == true 时写入；COMPLETED_INCOMPLETE_TEST 与 BUDGET_EXHAUSTED 固定保持 NONE；取消/失败保持 NONE；R06 不实现采用/回退（R21）。
- rsi_rounds.status：RUNNING（R05 桥接预登记）→ COMPLETED（/rounds/persist，含晋级、未晋级、NO_CHANGE、GUARD_REJECTED 全部正常完成轮次）；未完成轮次可由异常收尾写 FAILED，取消收尾写 CANCELLED；无 REJECTED 枚举。
