# Contract · 确定性规则判分 Schema 与 `RuleBasedEvaluator`

**实现位置**：`services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/judge/RuleBasedEvaluator.java`（包 `org.paperagent.worker.judge`）。纯逻辑核心与 15 项 JUnit 单测已预写预验于 [verification-assets/java-preview](../verification-assets/java-preview/org/paperagent/worker/judge/RuleBasedEvaluator.java)；Wave 2b 拷入目标包路径并接上真实 `EvidenceUploader`（S3）与 `SandboxRunner` 适配层后仍需跑反应堆 `mvn verify` 与 Compose E2E 复验。
**硬约束**：DEC-04 —— 正式判分**零 LLM 调用**（`llmJudgeEnabled=false`）；判分依据只读冻结用例快照的 `expectation`/`rubric`/`sourceRefs` 与只读语料快照，**不读取 Agent Skill 规则当判据**。
**对应关系**：`docs/bench/bench-design.md` §2.5 的 `GATE_FAILED`（产物违背硬规则）→ `FAILED`，Gate `ERROR`（判分器/系统故障）→ `INFRA_ERROR`；`docs/bench` 的 Stage 2 LLM Judge 层不接入正式判分链路。

## 1. 向后兼容范围（R15 已保存用例）

`BenchmarkCaseService.validateJsonShape` 允许 `expectation` 为 object/array/null、`sourceIds`（清单中 `sourceRefs`）为 object/array/null，`rubric` 为 TEXT，`kind`（清单 `caseType`）仅 `QA`/`CITATION_CHECK`/`TASK`。因此判分器必须：
- `expectation` 为 `null` 或空对象 → 视作无结构化硬规则；`expectation` 为**非空字符串数组** → 兼容视为 `requiredKeywords`（`hasMachineRules=true`）；
- 同时兼容已有文本/JSON 键（如 R15 测试夹具中的 `points`、`artifact`、`keywords`、`reviewRequired`、`expectedArtifactPath`、`expectedTaskStatus`、`taskSuccessRequired`）；
- 忽略未知键（不因此报错），但把未知键列入 `reason` 说明「未参与自动判分」；
- `rubric` 为非空自然语言文本且无结构化规则键 → 基础非空/引用格式通过后判 `PENDING_REVIEW`。

## 2. `expectation` 结构化字段 Schema（权威约束见 `data-model.md` `RuleExpectation.*`）

| 键 | 类型 | 语义与判定 | 兼容别名 |
| --- | --- | --- | --- |
| `requiredKeywords` | `string[]` | 答案须包含每个关键词（大小写不敏感子串） | `keywords`、`requiredPoints`、`points` |
| `patterns` | `string[]` | Java 正则，每条须在答案中命中；正则编译失败 → `INFRA_ERROR` | `regexes` |
| `forbiddenKeywords` | `string[]` | 出现任一 → `FAILED` | `forbiddenPoints` |
| `forbiddenPatterns` | `string[]` | Java 正则，命中任一 → `FAILED` | — |
| `requiredCitations` | `string[]` | 答案须包含每个引用定位子串（论文标识/章节/表号/页码） | `citations`（字符串元素时取 `locator` 或字符串本身） |
| `requiredCorpusPaths` | `string[]` | 相对语料 `wiki` 根的文件路径；元素禁止 `..` 与前导 `/`；须在冻结语料快照中**真实存在**且答案提及对应文件名/路径标识 | — |
| `requiredNumbers` | `(string\|number)[]` | 答案须精确包含每个数值/字符串（按字符串表示比对） | `numbers` |
| `refusalExpected` | `boolean` | 要求答案含以下固定标记词之一（不区分大小写）：`证据不足`、`无法确定`、`无法确认`、`未找到相关`、`缺乏足够`、`insufficient evidence`、`cannot determine`、`not enough evidence` | — |
| `minLength` | `int` | 默认 `1`，答案 trim 后字符数下限 | — |
| `expectedArtifact` | `ExpectedArtifact` | `{path?, minBytes?(默认1), format?:"markdown"|"json"|"text", requiredSections?:string[], requiredFields?:string[]}` | `expectedArtifactPath`（字符串 → 转 `path`） |
| `requiresHumanReview` | `boolean` | `true` 时硬规则全过后转 `PENDING_REVIEW` | `reviewRequired` |
| `expectedTaskStatus` | `string NULL` | 如 `SUCCEEDED`；Agent 明确声明失败且 `taskSuccessRequired=true` → `FAILED` | — |
| `taskSuccessRequired` | `boolean` | 是否启用任务成功终态断言 | — |

`ExpectedArtifact` 校验：`path` 禁止 `..`/绝对路径；`minBytes` 默认 1；`format=markdown` 检查扩展名或内容结构、`format=json` 须可解析为 JSON 对象、`format=text` 仅检查非空；`requiredSections` 检查 Markdown 标题文本；`requiredFields` 检查 JSON 顶层字段名。产物缺失、为空、格式/大小不符、必填章节/字段缺失 → `FAILED`（`TASK` 类或任意声明 `expectedArtifact` 的用例）。

## 3. 分流优先级（严格按顺序，禁止颠倒）

1. **`INFRA_ERROR`**（`score = null`，不进通过率分母）当任一成立：
   - `input.sandboxStatus()` 为 `TIMED_OUT`、`OOM`、`START_FAILED`、`CANCELLED`，或 `timedOut == true`、`oomKilled == true`，或 `exitCode != null && exitCode != 0`（任何非零崩溃退出码属执行环境异常，非 Agent 正常完成输出，按 008 规格归 `INFRA_ERROR`）；
   - `modelChannelFailureCount > 0`（007 `ChannelUsage.errorCount()`）或 `stderr` 含 `MODEL_UPSTREAM_TIMEOUT`/`MODEL_ENDPOINT_UNAVAILABLE`/`MODEL_UPSTREAM_HTTP_ERROR`/`MODEL_UPSTREAM_INVALID_RESPONSE`：**当** `sandboxStatus != SUCCEEDED` 或回答为 null/blank 时 → `INFRA_ERROR`；若 `SUCCEEDED`、exit 0 且回答非空，说明 DSH 上游重试后已成功产出回答，正常继续跑硬规则并在 `reason` 注明曾发生上游抖动；
   - 判分器自身异常（如 `PatternSyntaxException`、语料路径 IO 异常）或 `EvidenceUploader.upload` 抛异常/返回 sha256 与 size 不一致 → `INFRA_ERROR`，`reason` 以 `RULE_EVALUATOR_ERROR:` 开头，**绝不抛出未捕获异常**；上传失败时 evidence 仅保留内联项，**不得伪造 `objectKey`**。
2. **`FAILED`**（`score = 0.0`）当沙箱正常完成（`SUCCEEDED` 且 `exitCode == 0`）且任一硬规则失败：必备关键词/正则/数值/引用定位/语料路径/拒答标记缺失、禁用词或禁用正则命中、产物缺失或结构不符、或 `taskSuccessRequired=true` 且 Agent 明确声明任务失败。
3. **`PENDING_REVIEW`** 当硬规则全过且：
   - `requiresHumanReview == true`（或兼容别名 `reviewRequired == true`）；**或**
   - 无任何机器可判定结构化规则键（`expectation` 为 `null`/空对象/无上表实质规则键；`minLength` 与 `NON_EMPTY_ANSWER` 基础检查不算实质机器规则）且 `rubric` 为非空自然语言文本（纯主观 rubric）；**或**
   - 无任何结构化判据且 `rubric` 也为空（保守转人工，绝不盲目 `PASSED`）。
   - `score`：有实质机器规则且全过为 `1.0`，无实质机器规则为 `null`。
4. **`PASSED`**（`score = 1.0`）硬规则（含 `NON_EMPTY_ANSWER` 基础检查）全过且不需人工复核。

## 4. `reason` 与证据产出

- `reason`：中文可读说明哪条规则通过/失败/异常，≤1000 字，超长截断；每类结果（含 `INFRA_ERROR`）均非空。
- `evidence`：六项类型仅 `ANSWER`/`ARTIFACT`/`LOG`/`CITATION_CHECK`/`RULE_TRACE`/`ATTRIBUTION`；每项 `evidenceId = "ev-" + 12位hex`（同结果内唯一）、`type`、`summary`（≤1000 字）、可选 `locator`、`objectKey`/`sha256`/`sizeBytes`/`contentType`。
- Worker 上传 S3 的大对象：回答全文 `.md`、沙箱日志 `.log`/`.jsonl`、规则追踪 JSON、产物文件、归因 JSON；MySQL `evidence_json` 只存摘要/定位/key/sha256/sizeBytes，绝不塞大全文（见 [s3-evidence-layout.md](./s3-evidence-layout.md)）。
- `RuleEvaluation` 字段约束见 `data-model.md` §4.9；`RuleTrace` 用于 `reason` 与 `RULE_TRACE` 证据项。

## 5. 已验证纯逻辑接口与派生指标口径

- **EvidenceUploader**（`org.paperagent.worker.judge.EvidenceUploader`）：`@FunctionalInterface`，`UploadedEvidence upload(String objectKey, byte[] content, String contentType)` 返回 `UploadedEvidence(sha256, sizeBytes, contentType)`；判分器负责生成 key `"evidence/runs/" + runId + "/" + safeSegment(caseId) + "/" + evidenceId + "-" + name`（`safeSegment` 仅保留 `[A-Za-z0-9._-]`）、`evidenceId = "ev-" + 12位hex`、本地 SHA-256 与 size 核对；Wave 2b 提供 AWS SDK v2 lambda（`forcePathStyle(true)` + `headObject` 核对）即可。
- **`RuleEvaluationInput` / `RuleEvaluationResult`**：纯 record，零 Spring/SandboxRunner/AWS 类型；`verdict` 恒在 `PASSED`/`FAILED`/`PENDING_REVIEW`/`INFRA_ERROR` 四态；`reason` ≤1000 且非空；`evidence` 至少 1 项且 `type` 仅限六枚举；`durationMs` 透传输入。
- **`BenchmarkRunMetrics.compute(Map<String,Integer>)`**（`org.paperagent.platform.service`）：固定 LinkedHashMap 顺序输出 `totalCount`/`executedCount`/`decidableCount`/`passRate`/`coverageRate`/`outcomeCounts`（计数统一 `long`、五键齐全）；`passRate` 与 `coverageRate` 按 `BigDecimal.divide(..., 4, HALF_UP).doubleValue()` 保留 4 位小数，分母为 0 返回 `null`；**`coverageRate = decidableCount / totalCount`（`spec.md:96`），不是 `executedCount / totalCount`**（全 `INFRA_ERROR` 或全 `NOT_RUN` 时 `coverageRate=0.0`、`passRate=null`，前端分别展示 `0.0%` 与 `—`）。
- 预验结果：隔离工程 `pa-008-judge-preview` 连续 3 次 `mvn verify` 均 **15/15 通过**（`BenchmarkRunMetricsTest` 5、`RuleBasedEvaluatorTest` 10）。
