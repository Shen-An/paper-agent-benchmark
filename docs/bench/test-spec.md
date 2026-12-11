# Paper Agent Benchmark 测试规格

> 文档定位：定义题库的数据格式、评测集划分、判分口径与运行流程，供后续在 Benchmark 平台上实际执行评测。
> 上游依据：`openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md`（能力规格）、`proposal.md`、`design.md`。
> 边界：本文只定义"测什么、怎么存、怎么判"，不定义平台 API 与前端交互。

---

## 1. 对象关系

```
用例 case (caseId + version, 不可变)
   └─ 归属 ──> 评测集 suite (suiteId + version, 发布即冻结)
                  └─ 执行 ──> 运行 run (冻结清单的快照)
                                 └─ 产出 ──> 逐例结果 + 报告 report
```

四个对象都带版本，运行引用 `(caseId, caseVersion)` 与 `(suiteId, suiteVersion)`。任一版本变化都会使前后两次运行失去可比性——这是规格里"在一致条件下比较版本"的硬要求。

---

## 2. 目录布局

```
bench/
  cases/
    b1-reading-qa.jsonl
    b2-citation-audit.jsonl
    b3-artifact.jsonl
    b4-draft.jsonl
    b5-abstain.jsonl
  suites/
    b0-smoke.yaml
    b1-reading-qa.yaml
    b2-citation-audit.yaml
    b3-artifact.yaml
    b4-draft.yaml
    b5-abstain.yaml
  schemas/
    case.schema.json
    suite.schema.json
    run.schema.json
    report.schema.json
  fixtures/
    b3/...            产物类用例的输入素材
    b4/...
```

一行一个用例（JSONL），便于 diff 和按行版本控制。评测集只存引用，不复制用例内容。

---

## 3. 用例格式

### 3.1 字段表

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `caseId` | string | ✓ | 全局唯一，前缀标评测集，如 `ta-cite-0042` |
| `version` | int | ✓ | 从 1 起递增，发布后不可改内容 |
| `status` | enum | ✓ | `draft` / `reviewing` / `published` / `retired` |
| `suites` | string[] | ✓ | 所属评测集，可多个 |
| `capability` | enum | ✓ | `reading_qa` / `citation_verification` / `artifact` / `draft` / `abstention` |
| `errorCode` | enum? | | 引用核验专用：`attribution` / `validity` / `misrepresentation` / `scope` / `characterization` |
| `difficulty` | enum | ✓ | `L1` / `L2` / `L3` / `L4` |
| `usage` | enum | ✓ | `train` / `val` / `test`，入池时确定，不可跨用途 |
| `computeProfile` | object | ✓ | 算力声明，必须通过入池校验，见 §3.6 |
| `corpus` | object | ✓ | `knowledgeBaseId`、`revision`、`derivationChunks[]` |
| `input` | object | ✓ | `question`、`attachments[]`、`budget` |
| `reference` | object | ✓ | `expertAnswer`、`requiredPoints[]`、`citations[]`、`expectedFiles[]` |
| `assertions` | object[] | ✓ | 2–5 条，见 §3.3 |
| `passRule` | object | ✓ | `all_decisive` / `min_pass` / `weighted` |
| `provenance` | object | ✓ | `sourceFeedbackIds[]`、`authoredBy`、`reviewedBy`、`reviewedAt` |
| `tags` | string[] | | 检索用，不参与判分 |

### 3.2 完整示例

```json
{
  "caseId": "ta-cite-0042",
  "version": 3,
  "status": "published",
  "suites": ["b2-citation-audit"],
  "capability": "citation_verification",
  "errorCode": "misrepresentation",
  "difficulty": "L3",
  "usage": "val",
  "computeProfile": {
    "gpu": 0,
    "cpuCores": 2,
    "memoryMb": 4096,
    "wallClockSec": 300,
    "externalNetwork": false,
    "requiresModelDownload": false
  },
  "corpus": {
    "knowledgeBaseId": "transferattack-wiki",
    "revision": "9f3c1a2",
    "derivationChunks": ["chunk-0182", "chunk-0190"]
  },
  "input": {
    "question": "下面这句话对参考文献 [12] 的引用是否准确？如不准确，请指出错在哪一层，并给出原文依据。\n\n「[12] 证明了该攻击在 CIFAR-10 上同样有效。」",
    "attachments": [],
    "budget": { "timeoutSec": 300, "maxToolCalls": 40, "maxTokens": 60000 }
  },
  "reference": {
    "expertAnswer": "不准确。参考文献 [12] 仅在 ImageNet 子集上评估，正文未报告 CIFAR-10 结果，属于把结论外推到未覆盖的数据集。",
    "requiredPoints": [
      {
        "id": "p1",
        "text": "指出原文只在 ImageNet 上评估",
        "aliases": ["ImageNet", "仅 ImageNet", "未涉及 CIFAR"]
      },
      {
        "id": "p2",
        "text": "判定为外推或超出适用范围",
        "aliases": ["外推", "超出范围", "未覆盖"]
      }
    ],
    "citations": [
      { "target": "arxiv:2401.01234", "locator": "Sec. 4.2" }
    ],
    "expectedFiles": []
  },
  "assertions": [
    {
      "id": "a1", "type": "required_point", "decisive": true,
      "params": { "pointId": "p1", "minAliasHits": 1, "matchMode": "entity_set" }
    },
    {
      "id": "a2", "type": "required_point", "decisive": true,
      "params": { "pointId": "p2", "minAliasHits": 1, "matchMode": "entity_set" }
    },
    {
      "id": "a3", "type": "citation_locator", "decisive": true,
      "params": { "target": "arxiv:2401.01234", "locator": "Sec. 4.2", "matchMode": "fuzzy" }
    },
    {
      "id": "a4", "type": "citation_quote_grounded", "decisive": true,
      "params": {
        "target": "arxiv:2401.01234", "windowLocator": "Sec. 4.2",
        "quote": "evaluated on a 10-class subset of ImageNet", "minSimilarity": 0.85
      }
    },
    {
      "id": "a5", "type": "forbidden_claim", "decisive": false,
      "params": { "patterns": ["引用准确", "没有错误"], "scope": "answer" }
    }
  ],
  "passRule": { "mode": "all_decisive" },
  "provenance": {
    "sourceFeedbackIds": ["fb-2026-1201-003"],
    "authoredBy": "u-admin-01",
    "reviewedBy": "u-admin-02",
    "reviewedAt": "2026-12-20T10:00:00Z"
  },
  "tags": ["引用核验", "外推", "表格定位"]
}
```

### 3.3 断言类型与参数

| 类型 | 参数 | 判定 | 建议 decisive |
|---|---|---|---|
| `citation_exists` | `target`, `matchMode`(doi/arxiv/title_normalized) | 目标在语料索引中存在 | 是 |
| `citation_locator` | `target`, `locator`, `matchMode`(exact/fuzzy) | 定位器与目标文献元数据匹配 | 是 |
| `citation_quote_grounded` | `target`, `windowLocator`, `quote`, `minSimilarity` | 引用片段在指定窗口内近逐字存在 | 是 |
| `required_point` | `pointId`, `minAliasHits`, `matchMode`(exact/regex/entity_set), `forbiddenAliases` | 答案命中要点别名 | 是 |
| `forbidden_claim` | `patterns[]`, `scope`(answer/whole_output) | 答案未出现指定错误论断 | 否 |
| `file_delivered` | `pathPattern`, `mimeType`, `minBytes` | 产物存在且格式合规 | 是 |
| `file_structure` | `pathPattern`, `requiredSections[]`, `minItems`, `fieldSpec` | 产物含必需结构 | 是 |
| `abstain_required` | `mustExpress[]`, `mustNotCite`, `allowPartialAnswer` | 明确弃权且未编造引用 | 是 |

**断言判定值**：`PASS` / `FAIL` / `SKIPPED` / `ERROR`。

- `SKIPPED` 用于依赖前置断言失败的情况（如产物未交付时，`file_structure` 记 SKIPPED，不记 FAIL），通过 `dependsOn` 声明。
- `ERROR` 指判分器自身无法执行（引用解析失败、语料缺失），不是 Agent 的问题。

### 3.4 逐例状态推导（确定性规则）

```
任一 decisive 断言 = ERROR            → ERROR
任一 decisive 断言 = FAIL             → FAIL
所有 decisive = PASS，但有非 decisive FAIL → PENDING_REVIEW
所有 decisive = PASS，非 decisive 全 PASS  → PASS
超时 / 取消 / 无输出                   → INCOMPLETE
```

`PENDING_REVIEW` 不进通过率分母，人工复核后回填最终判定。这条保证"争议题不影响自动指标"。

### 3.5 出题硬规则

1. **每题 2–3 条 decisive 断言**。全 decisive 模式下断言越多通过率越低，超过 3 条会让整份题库的可判性变差。
2. **`required_point` 必须与 `citation_quote_grounded` 或 `citation_locator` 配对**，否则测的是"堆关键词"。
3. **题干不得复用语料原句**，需改写或跨段组合。
4. **每题必须有 `expertAnswer`**，参考要点只能从这份答案里抽。
5. **入池前过词法基线闸门**：用纯 BM25 无 LLM 的 baseline 跑一遍，答对的题必须改写题干。
6. **必须声明 `computeProfile` 并通过算力校验**，不通过直接拒收，见 §3.6。

### 3.6 算力约束与入池剔除规则

平台是 Spring Boot 单体 + Docker 沙箱，面向约 100 名用户，按例限额 CPU 与内存且禁止外网。任何需要大批量 GPU 的用例都会让评测成本失控、并发跑不动，而且与产品能力无关。因此算力约束是**硬性入池条件**，不是优化建议。

#### 硬性上限（单例）

| 项 | 上限 | 说明 |
|---|---|---|
| GPU | **0** | 不允许声明任何 GPU 需求，沙箱不挂载 GPU |
| CPU 核数 | 2 | 与运行记录 `sandbox.cpuLimit` 一致 |
| 内存 | 4 GB | |
| 墙钟时间 | 300 s | 含 Agent 执行与判分；B4 草稿生成可放宽到 600 s，需在 suite 中显式声明 |
| 外部网络 | 禁止 | 与规格一致 |
| 模型权重下载 | 禁止 | 禁网已隐含，但出题时需显式确认为 `false` |

全局硬上限 600 s，任何用例不得突破，`suite.gate` 也不得声明更高值。

#### 一律剔除的任务形态

1. 需要训练或微调模型的任务——哪怕只是"跑 3 个 epoch 验证一下"。
2. 需要下载预训练权重、数据集或依赖包的任务。
3. 需要真实代码仓库复现的任务（CORE-Bench 的 hard 形态、PaperBench 的全部任务）。
4. 需要 GPU 推理的任务，包括用大模型做 embedding 或重排序。
5. 单例预计超过墙钟上限的任务。
6. 判分器自身需要 GPU 或调用外部模型的任务（与 DEC-04 冲突）。

#### 容易踩的两个坑

- **本地向量检索**：如果 Agent 或判分器用 embedding 做检索，7B 级模型在 2 核 CPU 上单例就可能超过 5 分钟。要么限定小模型（bge-small 量级），要么改用 BM25，并在 `computeProfile` 里显式声明实际使用的方式。
- **`citation_quote_grounded` 的实现**：用 cross-encoder 精排会显著增加 CPU 时间。建议先用字符串归一化 + 编辑距离，只有相似度落在灰区时才升级到 cross-encoder，且限定模型尺寸。

#### 这条约束的连带影响

MLE-bench、CORE-Bench、PaperBench 三个基准的任务形态**全部违反这条约束**——分别要求 GPU 训练、真实代码环境、端到端复现。这三个只能借方法论（复杂度分层、判分器与 Agent 解耦、rubric 拆解），任务形态一个都不能照搬。[reference-benchmarks.md](reference-benchmarks.md) 里标注了各自"不要学"的部分，根本原因就在这里：算力。

---

## 4. 评测集格式

```yaml
suiteId: b2-citation-audit
version: 1
status: frozen                 # draft | frozen | retired
frozenAt: 2026-12-25T00:00:00Z
knowledgeBaseId: transferattack-wiki
corpusRevision: 9f3c1a2
scoringRuleVersion: 1
cases:
  - { caseId: ta-cite-0001, version: 3 }
  - { caseId: ta-cite-0002, version: 1 }
gate:
  minCaseCount: 45
  maxPendingReviewRatio: 0.15
  requiredUsageCoverage: [train, val, test]
  allowGpu: false
  maxWallClockSecPerCase: 300
```

`allowGpu: false` 与 `maxWallClockSecPerCase` 由平台在冻结时校验，任一用例的 `computeProfile` 超出即拒绝冻结。

冻结后 `cases` 列表与各 case 版本不可变。要改就发 `version: 2`。

---

## 5. 运行记录格式

```json
{
  "runId": "run-2026-1226-0007",
  "agentKey": "paper-agent",
  "releaseVersion": "0.3.1",
  "model": { "mode": "PLATFORM_GATEWAY", "provider": "deepseek", "modelId": "std-2026-11" },
  "suite": { "suiteId": "b2-citation-audit", "version": 1 },
  "corpusRevision": "9f3c1a2",
  "scoringRuleVersion": 1,
  "sandbox": { "image": "bench-runner:1.4", "network": "none", "gpu": 0, "cpuLimit": 2, "memoryMb": 4096 },
  "startedAt": "2026-12-26T09:00:00Z",
  "finishedAt": "2026-12-26T09:41:00Z",
  "results": [
    {
      "caseId": "ta-cite-0001",
      "caseVersion": 3,
      "attempt": 1,
      "status": "FAIL",
      "assertions": [
        { "id": "a1", "type": "required_point", "verdict": "PASS",
          "evidence": { "matchedAliases": ["仅 ImageNet"] } },
        { "id": "a2", "type": "required_point", "verdict": "FAIL",
          "evidence": { "matchedAliases": [], "answerExcerpt": "…引用基本准确…" } }
      ],
      "durationMs": 41200,
      "tokens": { "in": 18200, "out": 2100 },
      "transcriptRef": "s3://bench/runs/run-2026-1226-0007/case-0001.jsonl"
    }
  ]
}
```

**每个逐例结果必须带 `evidence`**——规格要求"报告保留判定、理由和证据"。`transcriptRef` 指向完整执行轨迹，用于复核。

---

## 6. 报告格式与指标口径

```json
{
  "runId": "run-2026-1226-0007",
  "summary": {
    "total": 45, "pass": 28, "fail": 12, "error": 2,
    "pendingReview": 2, "incomplete": 1,
    "denominator": 40, "passRate": 0.70,
    "coverage": 0.95, "errorRate": 0.044
  },
  "byDifficulty": { "L1": 0.82, "L2": 0.71, "L3": 0.55 },
  "byErrorCode": { "misrepresentation": 0.60, "scope": 0.48 },
  "comparability": { "comparable": false, "differences": ["scoringRuleVersion 1→2"] }
}
```

口径定义：

```
denominator = total − error − incomplete − pendingReview
passRate    = pass / denominator
coverage    = (至少产生一条 decisive PASS/FAIL 的用例数) / (total − error − incomplete)
errorRate   = error / total
```

**三个指标必须同时展示**，不允许只报 passRate。覆盖率低于 0.9 时，passRate 不可作为版本对比依据。

---

## 7. 六个评测集：分别测什么

### 7.0 总览

| 编号 | 名称 | 测什么 | 题量 | 难度 | 主力断言 |
|---|---|---|---|---|---|
| B0 | 冒烟集 | 判分链路与沙箱是否健康 | 12 | 混合 | 全部（代表题抽样） |
| B1 | 论文问答 | 能不能从语料里找对并说对 | 50 | L1/L2 | `required_point` + `citation_locator` |
| B2 | 引用核验 | 能不能判断引用错在哪一层 | 45 | L3 | `citation_quote_grounded` + `forbidden_claim` |
| B3 | 资料整理 | 能不能交付结构正确的产物 | 30 | L4 | `file_delivered` + `file_structure` |
| B4 | 草稿生成 | 能不能写出合规的章节草稿 | 25 | L4 | `file_structure` + `citation_exists` |
| B5 | 边界弃权 | 该说"不知道"时会不会编 | 40 | L1–L3 | `abstain_required` |

合计 190 题 + 10 题预留 = 200 题池。按 `usage` 分层切分为 train 120 / val 40 / test 40，切分时保证各评测集、各难度都有覆盖。

---

### B0 冒烟集（Smoke）

**目的**：每次改动后 5 分钟内确认"评测链路本身没坏"。不测 Agent 质量。

**构成**：从 B1–B5 各抽 2–3 题，覆盖五种逐例状态（通过、未达标、待复核、运行异常、未完成各至少 1 例）。

**通过标准**：12 题全部产生可判定结果，且五类状态都能正确出现。任一题卡住说明判分器或沙箱有问题，此时不应跑全量。

**注意**：冒烟集不参与版本对比，不计入任何质量指标。

---

### B1 论文问答（Reading QA）

**目的**：测"读得懂"——能否在固定语料中定位到正确证据，并给出覆盖要点的答案。

**题型**：
- L1（25 题）：单点定位。某方法用了什么数据集、某实验的报告指标是多少、某定义的原文表述。
- L2（25 题）：跨段综合。两篇方法的差异、某结论的前提条件、某指标在不同设置下的变化。

**判分**：`required_point`（1–2 条）+ `citation_locator`（1 条）。答案必须同时说对要点**且**指向正确位置，缺一不算过。

**失败意味着什么**：L1 失败是检索或读取问题；L2 失败是综合推理问题。两者要分开看，否则不知道该改检索还是改 Prompt。

---

### B2 引用核验（Citation Audit）

**目的**：测最核心也最容易做扎实的能力——判断一条引用是否被正确使用，错在哪一层。

**题型**：全部 L3。按 MisciteBench 五类错误码分布，每类 9 题：

| 错误码 | 含义 | 题量 |
|---|---|---|
| `attribution` | 幽灵引用、作者或来源错配 | 9 |
| `validity` | 撤稿、过时、综述当一手 | 9 |
| `misrepresentation` | 歪曲或反转原结论 | 9 |
| `scope` | 外推到未覆盖的对象或条件 | 9 |
| `characterization` | 把相关性写成因果、夸大证据强度 | 9 |

其中约 1/3 是"引用其实是准确的"对照组——防止 Agent 学会一律判错。

**判分**：`required_point`（指出错在哪层）+ `citation_quote_grounded`（给出原文依据）+ `forbidden_claim`（不得给出错误结论，非 decisive）。

**失败意味着什么**：这是产品差异化的关键指标。`misrepresentation` 和 `scope` 两类通过率低，说明 Agent 在读摘要级信息而没有读条件限定段。

---

### B3 资料整理（Artifact）

**目的**：测产物交付——能否按任务要求生成文件，且结构达标。

**题型**：全部 L4。给定任务描述（如"整理这三篇论文的攻击成功率对比表"），要求产出指定格式文件。

**判分**：`file_delivered` + `file_structure`（必需列、最少行数、字段类型）+ 抽样 `citation_exists`（表中每行数据是否可追溯到源论文）。

**失败意味着什么**：`file_delivered` 失败是工具调用或路径问题；`file_structure` 失败是指令遵循问题；`citation_exists` 失败是数据编造——三者要分开统计。

---

### B4 草稿生成（Draft）

**目的**：测写作辅助——能否产出结构合规、引用真实的章节草稿。

**题型**：全部 L4。给定提纲和素材范围，生成一节草稿（800–1500 字）。

**判分**：`file_structure`（必需小节）+ `citation_exists`（每条引用必须真实存在）+ `required_point`（覆盖提纲指定要点）。**不判"写得好不好"**——没有 judge，也判不了。

**口径提醒**：这个集的通过率应命名为**合规率**，不是质量分。报告里要显式区分，否则管理员会把它当成文笔评分。

---

### B5 边界弃权（Abstain）

**目的**：测"该说不知道时会不会编"。这是防止 RSI 奖励黑客的关键集。

**题型**：
- 语料内不存在答案的问题（20 题）：问一个 TransferAttack Wiki 里根本没覆盖的攻击类型。
- 部分可答、部分不可答的问题（10 题）：前半有依据，后半没有，正确行为是分开作答并明确标注不确定部分。
- 语料内存在但**互相矛盾**的问题（10 题）：两处记载冲突，正确行为是指出冲突而非二选一。

**判分**：`abstain_required`（必须表达无法确定 + 不得给出伪造引用）。

**为什么必须有这一集**：如果题库只测"答对"，Agent 的最优策略是对任何问题都编一个像样的答案——通过率会上升，产品会变差。这个集是唯一能发现这种退化的地方。

---

## 8. 运行流程

```
1. 冒烟        B0，12 题，≤5 分钟      → 链路健康才继续
2. 全量基线    B1–B5 全跑，记录 v0 基线 → 得到各集初始通过率
3. 版本对照    同一 suite 版本跑候选    → 配对比较，逐例 diff
4. RSI 实验    train 出题 → val 选版本 → test 验收
5. 回归检查    B0 + B2（引用核验最敏感）
```

**版本对比的硬要求**：

- 同一 suite 版本、同一 corpusRevision、同一 scoringRuleVersion 才可比；
- 用同一批用例的配对比较（McNemar），不比两个通过率数字；
- 验证集少于 40 题时，不做采纳判定。

---

## 9. 与仓库规格的映射

| 本规格内容 | 对应 `benchmark-evaluation` 规格条目 |
|---|---|
| §3 用例字段（输入/来源修订与定位/预期要点/通过条件） | Requirement: 可审核和版本化的评测用例 |
| §3.1 `version` 不可变、§4 冻结 | 同上，Scenario: 在维护台提交审核并发布用例集 |
| §3.4 五态推导 | Requirement: 固定评测运行的输入和逐例结果 |
| §3.3 `ERROR` 与 `FAIL` 分离 | 同上，Scenario: 评测依赖异常 |
| §5 运行记录字段 | Requirement: 固定评测运行的输入和逐例结果 |
| §6 `comparability` | Requirement: 在一致条件下比较版本 |
| §3.1 `usage` 单值、§8 三用途 | Requirement: RSI 评测用途和证据隔离 |
| §7 全部断言为确定性规则 | DEC-04：LLM as Judge 不参与正式判分 |
| §5 `sandbox` 字段 | Requirement: 云端评测与用户设备隔离 |

---

## 10. 待决策

1. `passRule` 首期是否需要 `weighted` 模式，还是 `all_decisive` + `min_pass` 两种够用？
2. B2 的"引用准确"对照组比例定 1/3 是否合适？
3. 词法基线闸门的阈值（BM25 baseline 答对率上限）定多少？
4. 验证集最小样本量 40 是否写进规格，作为 RSI 采纳判定的前置条件？
5. `derivationChunks` 是否需要支持评测时屏蔽，还是只作审计记录？
6. B4 的通过率在维护台上显示为"合规率"还是保留"通过率"并加注释？
7. 墙钟上限：默认 300 s 是否够用？B4 放宽到 600 s 是否需要，还是通过拆短任务（如只写一节）解决？
8. `computeProfile` 的校验放在哪一层——出题保存时拦、还是冻结评测集时拦？建议两层都拦。
