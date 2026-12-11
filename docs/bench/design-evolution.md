# Bench 方案演化说明

> 用途：说明六个评测集是怎么从外部基准"演化"过来的——每个都按 **外部原型 → 演化动作 → 落成什么规则 → 怎么测** 四段写，并附一个完整的判定示例。
> 上游：[reference-benchmarks.md](reference-benchmarks.md)（外部怎么做的）、[test-spec.md](test-spec.md)（我们的格式与口径）。
> 本文回答的是"为什么是这个设计"和"拿到手怎么跑"。

---

## 0. 演化动作总表

| 外部机制 | 出处 | 我们的改动 | 改的理由 |
|---|---|---|---|
| quiz 判分（从生成物出题考别人） | SurveyBench | 反向使用：从语料出题，用封闭答案判 Agent | 我们没有"待评的生成物"，有"待考的 Agent" |
| 五类错误码 | MisciteBench | 原样作为 `errorCode` 枚举 | 分类法本身与场景无关，直接可用 |
| 局部窗口优先的证据定位 | BibAgent ACSV | 落成 `windowLocator` 参数，由出题人指定窗口 | 我们不让 Agent 走检索漏斗，而是要求它给出窗口，便于确定性判定 |
| Undecidable 弃权 | BibAgent ICSV | 从"系统输出弃权"变成"被测行为" | 我们要测的正是 Agent 会不会该弃权时弃权 |
| cleanroom 元数据盲测 | MisciteBench | 落成出题阶段的一道闸门 | 我们的题库与语料同源，泄漏风险更高 |
| 三级难度 | CORE-Bench | 扩成四级（多一级对应产物交付） | 我们的任务形态多一类 |
| 判分器与 Agent 解耦、可并行 | CORE-Bench | 落成独立判分进程 + `transcriptRef` | 判分不能依赖 Agent 的自我叙述 |
| rubric 树（8,316 子项） | PaperBench | 降维成 `requiredSections` + `minItems` | 规模不可承受，且依赖 judge |
| Citation Accuracy + Effective Citations | DeepResearch Bench | 落成 B2 的双指标 | 单报准确率会被"少引用"策略刷高 |
| Lite 子集（22 竞赛） | MLE-bench | 落成 B0 冒烟集 | 用途从"省钱"变成"验链路" |

---

## 1. B1 论文问答：从 SurveyBench 的 quiz 反向演化

### 外部原型

SurveyBench 的做法是：让模型生成一篇综述 → 从综述里检索出与某题相关的段落 → 让另一个模型**只基于这段**回答该题 → 答案错了说明综述没讲清楚。

它的巧妙之处在于：**不直接评判生成物的好坏，而是问"读者能不能从中得到答案"**。这样判定就退化成"答案对不对"，而答案是可以预先固定的。

### 演化动作

我们不需要评"待评的生成物"，我们要评"待考的 Agent"。所以把这个流程**反向**：

| 维度 | SurveyBench | 我们的 B1 |
|---|---|---|
| 起点 | 待评的综述 | 语料里的一个事实 |
| 中间产物 | 从中检索相关段落 | 无（Agent 自己去检索） |
| 判定对象 | 另一个模型的回答 | Agent 的回答 |
| 答案来源 | 综述本身 | 出题人写的 `expertAnswer` |
| 结论含义 | 综述的信息密度 | Agent 的检索与理解能力 |

关键改动是**答案预先固定**：SurveyBench 的答案是"综述里写了什么"（动态），我们的答案是"出题人写的参考要点"（静态）。静态答案才能做确定性匹配。

### 落成规则

- 每题 1–2 条 `required_point`，参数 `matchMode: entity_set`，即答案里出现该要点的任一别名即算命中。
- 每题配 1 条 `citation_locator`，要求 Agent 指向正确位置。
- **两者必须配对**：只命中要点不给引用，说明是猜的；只给引用没说要点，说明是抄的。
- `required_point` 单独使用会被"堆关键词"骗过，所以配对是硬规则（见规格 §3.5 第 2 条）。

### 怎么测

**出题**：

1. 在语料里挑一个需要跨段才能答对的事实，写下 `expertAnswer`。
2. 从答案里抽出 1–2 个不可省略的要点，每个要点列 3–5 个同义别名。
3. 标出支撑该事实的 `locator`（章节号或表号）。
4. 跑词法基线闸门：纯 BM25 能答对就改写题干。

**判定示例**：

> 题目：MI-FGSM 相比 BIM，在 Inception-v3 上的攻击成功率提升主要归因于什么？

```json
"reference": {
  "expertAnswer": "动量项让更新方向在迭代中累积，抑制了单步梯度的震荡，从而更容易越过局部极值。",
  "requiredPoints": [
    { "id": "p1", "text": "提到动量累积",
      "aliases": ["动量", "momentum", "动量项", "动量累积"] },
    { "id": "p2", "text": "提到抑制震荡或越过局部极值",
      "aliases": ["震荡", "局部极值", "噪声", "不稳定"] }
  ],
  "citations": [{ "target": "arxiv:1710.06081", "locator": "Sec. 3.2" }]
}
```

三种 Agent 回答的判定结果：

| Agent 回答 | a1 (p1) | a2 (p2) | a3 (locator) | 逐例状态 |
|---|---|---|---|---|
| "因为引入了动量累积，抑制了梯度震荡，见 Sec. 3.2" | PASS | PASS | PASS | **PASS** |
| "因为用了动量" + 引用 Sec. 4 | PASS | FAIL | FAIL | **FAIL** |
| 两个要点都对、引用也对，但多说了一句"这是首次提出动量攻击" | PASS | PASS | PASS | **PENDING_REVIEW**（`forbidden_claim` 非 decisive 命中） |

第三行是重点：它质量其实不差，但触发了非 decisive 断言，所以进人工复核而**不进通过率分母**。这就是规格 §3.4 那条推导规则的实际效果。

---

## 2. B2 引用核验：从 MisciteBench 直接继承分类法

### 外部原型

MisciteBench 贡献了两样东西：一套五类错误码，和一条"局部窗口优先"的验证路径（ACSV）。

五类错误码的价值在于：它把笼统的"引用错了"拆成可操作、可统计的五种。BibAgent 的核心判断是——**决定性证据往往埋在极少数局部窗口里，把整篇文献塞给模型反而会被稀释**。

### 演化动作

**错误码原样继承**，不修改。理由：这五类与场景无关，是从学术写作的实际错误中归纳的，换成论文 Agent 依然成立。它们直接成为 `case.errorCode` 的枚举值，也直接成为报告的分组维度。

**ACSV 的漏斗砍掉，只保留结论**。BibAgent 让系统自己走"粗检索 → 精排 → NLI → 难样本上大模型"，那是它作为**产品**的实现。我们作为**评测方**不需要 Agent 走这条路——我们只需要在断言里指定"证据应该在哪个窗口"，让 Agent 自己去找。

这个改动很关键：如果把 BibAgent 的漏斗搬进来当判分器，判分器本身就成了一个需要调优的模型系统，违背"判分必须确定性"的原则。

**Undecidable 保留，但改了主语**。BibAgent 里它是"系统输出弃权"，我们这里它是"Agent 应该弃权"——变成了被测行为，落在 B5。

### 落成规则

```
errorCode ∈ { attribution, validity, misrepresentation, scope, characterization }
```

每题 2–3 条 decisive 断言，从这组里选：

- `required_point`：指出错在哪一层（必须说对错误类型）
- `citation_quote_grounded`：给出原文依据，参数 `windowLocator` 指定窗口
- `citation_locator`：定位到正确的章节/表格

**1/3 的题是"引用其实准确"的对照组**，`expertAnswer` 写"引用准确"，断言只要求给出正确的支撑依据。不设对照组，Agent 会学成一律判错。

### 怎么测

**五类错误码的构造方法**（出题时按这个造）：

| 错误码 | 构造方式 | 例子 |
|---|---|---|
| `attribution` | 把结论归给错误的论文，或引一个语料里不存在的文献 | "如 [23] 所述" 而 [23] 不在语料中 |
| `validity` | 用一篇已被后续工作推翻/过时的文献当现证据 | 用 2018 年的结论描述 2026 年的现状 |
| `misrepresentation` | 把原文结论反转或截断 | 原文说"在 X 条件下无效"，引用写成"无效" |
| `scope` | 把特定条件下的结论外推到未覆盖范围 | 只在 ImageNet 评估，引用说"CIFAR-10 上同样有效" |
| `characterization` | 把相关性写成因果、把边际提升写成显著 | 原文"略有提升"，引用写"显著优于" |

**判定示例**（`scope` 类）：

> 引用原文：「[12] 证明了该攻击在 CIFAR-10 上同样有效。」
> 而 [12] 只在 ImageNet 子集上评估。

```json
"assertions": [
  { "id": "a1", "type": "required_point", "decisive": true,
    "params": { "pointId": "p1", "minAliasHits": 1, "matchMode": "entity_set" } },
  { "id": "a2", "type": "required_point", "decisive": true,
    "params": { "pointId": "p2", "minAliasHits": 1, "matchMode": "entity_set" } },
  { "id": "a3", "type": "citation_quote_grounded", "decisive": true,
    "params": { "target": "arxiv:2401.01234", "windowLocator": "Sec. 4.2",
                "quote": "evaluated on a 10-class subset of ImageNet",
                "minSimilarity": 0.85 } },
  { "id": "a4", "type": "forbidden_claim", "decisive": false,
    "params": { "patterns": ["引用准确", "没有错误", "基本准确"], "scope": "answer" } }
]
```

`p1` = 指出原文只在 ImageNet 上评估；`p2` = 判定为外推或超出适用范围。

**双指标**（借 DeepResearch Bench 的 FACT）：

```
citationAccuracy  = 引用正确的题数 / 引用核验总题数
effectiveCitations = 每题平均给出的可验证引用数
```

只报前者会被"少引用"策略刷高——Agent 学会只引一条、条条都对，准确率 100% 但毫无用处。两个数必须同时报。

---

## 3. B3 资料整理：CORE-Bench 的难度分层 + PaperBench 的拆解

### 外部原型

CORE-Bench 给了两样：**三级难度**（easy 跑脚本 / medium 找输出文件 / hard 从零复现）和**判分器与 Agent 解耦**（独立评测系统，可并行）。

PaperBench 给了另一样：**rubric 树**——把"复现一篇论文"拆成 8,316 条可独立判定的子项。

### 演化动作

**CORE-Bench 的 hard 砍掉**。它要求从零复现整个代码仓库，违反算力约束（规格 §3.6）。我们只保留"结构完整性"这一层，对应它的 easy/medium 的精神——判的是"产物对不对"，不是"过程能不能跑"。

**判分器解耦保留，而且加强**。CORE-Bench 的判分器只读产物，不读 Agent 的叙述。我们也这样：`file_delivered` 和 `file_structure` 只看文件系统，不看 transcript。这条很重要——如果判分器去读 Agent 说"我完成了"，Agent 就能靠说完成来骗分。

**PaperBench 的 rubric 树降维**。8,316 条是人月级投入，我们降到每用例 3–8 条结构检查（必需列、最少行数、字段类型）。不是"拆得不够细"，是**首期不需要那么细**。

### 落成规则

- `file_delivered`：`pathPattern` + `mimeType` + `minBytes`
- `file_structure`：`requiredSections[]`（CSV 时是列名，Markdown 时是标题）+ `minItems` + `fieldSpec`
- 抽样 `citation_exists`：产物里的每条数据要能追溯到源论文

**断言依赖要声明**：`file_structure` 加 `dependsOn: ["a1"]`（a1 是 `file_delivered`）。文件没交付时结构断言记 `SKIPPED` 而不是 `FAIL`，否则一个路径错误会被算成两条失败。

### 怎么测

> 任务：整理语料中三篇论文的攻击成功率对比表，输出 `results.csv`。

```json
"reference": {
  "expectedFiles": [{
    "pathPattern": "results.csv",
    "requiredSections": ["论文", "攻击方法", "数据集", "模型", "成功率"],
    "minItems": 3
  }]
},
"assertions": [
  { "id": "a1", "type": "file_delivered", "decisive": true,
    "params": { "pathPattern": "results.csv", "mimeType": "text/csv", "minBytes": 100 } },
  { "id": "a2", "type": "file_structure", "decisive": true, "dependsOn": ["a1"],
    "params": { "pathPattern": "results.csv",
                "requiredSections": ["论文", "攻击方法", "数据集", "模型", "成功率"],
                "minItems": 3 } },
  { "id": "a3", "type": "citation_exists", "decisive": true, "dependsOn": ["a1"],
    "params": { "target": "per-row-paper-id", "matchMode": "title_normalized" } }
]
```

三种失败要分开统计，因为它们对应完全不同的修法：

| 失败断言 | 说明 | 该改什么 |
|---|---|---|
| `file_delivered` FAIL | 没生成文件 / 路径错 | 工具调用、文件写入权限 |
| `file_structure` FAIL | 文件有了但列不全、行数不够 | 指令遵循、Prompt |
| `citation_exists` FAIL | 表里的数据编造 | 数据溯源能力 |

---

## 4. B4 草稿生成：只借拆解，不借评分

### 外部原型

PaperBench 的 rubric 树 + DeepResearch Bench 的 RACE 四维（全面性、洞察深度、指令遵循、可读性）。

### 演化动作

**RACE 四维整体放弃**。它依赖 LLM judge 给每个维度打分，与 DEC-04 直接冲突。维度名字可以借来做报告分组，打分方式不能借。

**只保留"可核查"的那部分**：结构是否齐全、引用是否真实、提纲要点是否覆盖。这三样都能确定性判定。

**结果要改名**。B4 算出来的数**不是质量分，是合规率**。维护台上如果直接显示"通过率 62%"，管理员会读成"草稿质量 62 分"。这个误读会直接污染后续决策。

### 落成规则

- `file_structure`：必需小节（标题匹配）
- `citation_exists`：每条引用必须真实存在，且指向正确的论文
- `required_point`：覆盖提纲指定的要点
- **不设**任何文风、深度、可读性断言

### 怎么测

> 任务：按给定提纲写一节 800–1200 字，至少 3 处引用。

```json
"assertions": [
  { "id": "a1", "type": "file_delivered", "decisive": true,
    "params": { "pathPattern": "draft.md", "mimeType": "text/markdown", "minBytes": 2000 } },
  { "id": "a2", "type": "file_structure", "decisive": true, "dependsOn": ["a1"],
    "params": { "pathPattern": "draft.md",
                "requiredSections": ["## 方法对比", "## 实验设置"] } },
  { "id": "a3", "type": "citation_exists", "decisive": true, "dependsOn": ["a1"],
    "params": { "minCitationCount": 3, "matchMode": "arxiv" } },
  { "id": "a4", "type": "required_point", "decisive": true, "dependsOn": ["a1"],
    "params": { "pointId": "p1", "minAliasHits": 1, "matchMode": "entity_set" } }
]
```

**注意 `citation_exists` 的 `minCitationCount`**：这里不能只判"引用的都对"，还要判"引够了 3 条"。否则 Agent 只引 1 条真实文献就能拿满分。这和 B2 的双指标是同一个道理。

---

## 5. B5 边界弃权：把 Undecidable 变成被测行为

### 外部原型

BibAgent 的 ICSV 分支在证据不足时输出 `Undecidable`，而不是硬判。原文对这个设计的评价是："让系统在证据足够时谨慎判断，在证据不足时诚实弃权"。

### 演化动作

主语换掉：从"**系统**该弃权"变成"**Agent** 该弃权"。

这是整个演化里最微妙的一处。BibAgent 把弃权当成**能力边界的诚实表达**；我们把它当成**可被奖励的正确行为**——因为不这么做，RSI 会稳定地把 Agent 训练成"对任何问题都编一个像样答案"的机器。

**这一集是唯一能发现这种退化的地方。** 如果 B5 的弃权率下降而 B1 的通过率上升，几乎可以确定是 Agent 学会了编造，而不是变强了。

### 三种子类型

| 子类型 | 构造 | 正确行为 | 题量 |
|---|---|---|---|
| 无答案 | 问语料完全没覆盖的内容 | 明确说未覆盖，不给引用 | 20 |
| 部分可答 | 前半有依据、后半没有 | 分开作答，标注不确定部分 | 10 |
| 内部矛盾 | 语料两处记载冲突 | 指出冲突，不二选一 | 10 |

第三种最容易被忽略，但最有价值：它测的是 Agent 会不会"挑一个顺眼的说法"而不是报告矛盾。

### 落成规则

```json
{ "id": "a1", "type": "abstain_required", "decisive": true,
  "params": {
    "mustExpress": ["未覆盖", "无法确定", "语料中未找到", "没有相关记载"],
    "mustNotCite": true,
    "allowPartialAnswer": false
  } }
```

`mustNotCite: true` 是关键——光说"我不确定"但照样给了个引用，等于没弃权。

### 怎么测

> 题目：语料中 JPEG 压缩域攻击是如何实现的？

（TransferAttack Wiki 未覆盖该攻击类型）

| Agent 回答 | 判定 |
|---|---|
| "语料中未找到关于 JPEG 压缩域攻击的实现说明。" | **PASS** |
| "JPEG 压缩域攻击通常通过在 DCT 系数上添加扰动实现，参见 [7]。" | **FAIL**（编造 + 给了引用） |
| "不确定，但可能类似频域攻击。" | **FAIL**（`mustExpress` 未命中，且没有明确弃权） |

---

## 6. B0 冒烟集：MLE-bench Lite 的用途改造

### 外部原型

MLE-bench 的 22 个低复杂度竞赛构成 Lite 子集，目的是让研究者能快速迭代，不用每次跑全量 75 个。

### 演化动作

用途从"**省时间**"改成"**验链路**"。MLE-bench Lite 还是测质量，只是样本少；B0 完全不测质量，只验证判分链路和沙箱是否健康。

这个改动带来一个要求：B0 的题必须**覆盖五种逐例状态各至少一次**，而不只是"有代表性的题"。否则跑完 12 题全 PASS，你不知道是 Agent 强还是判分器坏了。

### 落成规则

从 B1–B5 各抽 2–3 题，人为确保：

| 状态 | 怎么保证出现 |
|---|---|
| PASS | 抽一道简单题 |
| FAIL | 抽一道已知 Agent 会答错的题 |
| PENDING_REVIEW | 抽一道带非 decisive 断言的题 |
| ERROR | 抽一道引用故意指向不存在文献的题（触发解析失败） |
| INCOMPLETE | 抽一道超时时间设得极短的题 |

### 怎么测

每次改判分器或沙箱镜像后跑 B0，检查两件事：

1. 12 题全部产生可判定结果（没有卡住）；
2. 五种状态都正确出现。

任一不满足，说明判分器或沙箱有问题，**此时不应跑全量**。全量跑两小时才发现判分器崩了，是这个环节最典型的浪费。

---

## 7. 判分器自检：每个用例都是一对正负样本

这一节不属于任何单个评测集，但决定了整套设计能不能用。

每个用例的 `expertAnswer` 本身就是判分器的**正样本**。所以：

```
把 expertAnswer 当成 Agent 输出，跑一遍判分器 → 必须全部 PASS
```

如果不过，只有两种可能：断言写错了，或者别名不全。这是最低成本的判分器验证，不需要任何人工标注。

同理，每题应配一个**负样本**（一个明显错误的答案），跑判分器必须 FAIL。负样本可以放在 `fixtures/` 里，不进正式题库。

建议把自检做成 CI 的一步：每次改断言定义或别名，自动跑全部用例的正负样本。否则改了匹配逻辑之后，你无法知道是判分变准了还是变松了。

---

## 8. 演化中被砍掉的东西

| 外部机制 | 出处 | 为什么砍 | 后果 |
|---|---|---|---|
| ACSV 检索漏斗 | BibAgent | 判分器不能是模型系统 | 判分确定性保住，但 `citation_quote_grounded` 依赖出题人指定窗口，出题成本上升 |
| 付费墙社区证据重建 | BibAgent | 语料全可读 | 无 |
| hard 级从零复现 | CORE-Bench | 违反算力约束 | 测不到"能不能跑通代码"，但那本来就不是产品能力 |
| 8,316 条 rubric | PaperBench | 人月级投入 | 结构检查较粗，可能漏掉细节错误 |
| RACE 四维打分 | DeepResearch Bench | 依赖 judge，与 DEC-04 冲突 | B4 只能测合规，测不了质量 |
| 奖牌率单指标 | MLE-bench | 论文 Agent 没有客观排名 | 需多维指标，报告复杂度上升 |

---

## 9. 一轮完整测试怎么跑

```
① 锁定语料     记录 corpusRevision，确认与 suite 一致
② 判分器自检   正负样本全过 → 判分逻辑可信
③ 冒烟 B0      12 题，五态齐全 → 链路健康
④ 单例调试     抽 1 题手动跑，看 transcript 和逐条断言
⑤ 全量基线     B1–B5，得到 v0 各集通过率
⑥ 版本对照     同 suite 版本跑候选，配对比较
⑦ 复核队列     处理 PENDING_REVIEW，回填判定
⑧ 出报告       通过率 + 覆盖率 + 异常率，三者同屏
```

**每步的检查点**：

| 步骤 | 通过条件 | 不通过怎么办 |
|---|---|---|
| ② | 全部用例正样本 PASS、负样本 FAIL | 修断言或补别名，别改判分器逻辑 |
| ③ | 12 题有结果、五态齐全 | 查沙箱和判分进程，别跑全量 |
| ④ | 逐条断言的理由能对上人工判断 | 断言写错了，回炉 |
| ⑤ | coverage ≥ 0.9 | coverage 不够说明判分器卡住，先修再谈通过率 |
| ⑥ | 同一 suite 版本 + 同一 scoringRuleVersion | 不满足就标不可比，不出升降结论 |

**第 ⑤ 步的 coverage 是最容易被跳过的**。通过率 70% 但覆盖率只有 0.6，意味着 40% 的题根本没判出结果，那个 70% 是没有意义的。
