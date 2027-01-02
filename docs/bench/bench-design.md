# Bench 设计方案

> 评测对象：论文 Agent。冻结语料：`transferattack-wiki` 的某一 commit。  
> 当前规模（v6）：C 引用 91 + W 写作 71 + I 诊断 57 + I-T 时间外推 34 = 253 题，按论文连通分量切 train 145 / val 56 / test 52（各集 manifest 记录分片明细）。
> 语料：当前冻结修订 `d34620c9`（55 篇，v5 起）；v1–v4 绑定 `fa008af2`（28 篇）。当前 bench 版本 v6（v5 扩库到 55 篇，v6 完成 C/W/I/I-T 扩题与 T2–T6 反事实镜像）。

---

## 0. 测什么，不测什么

测四件事：**引用能不能核验、写作能不能交付、想法能不能成立、能不能从已有材料推导出还没出现的想法**。

不测：检索算法的强弱、代码复现、模型训练、文笔优美程度、靠参数记忆背出论文名。

三条评测集的能力维度不同，全程分别统计，不合成一个总分用于版本采纳。

---

## 1. 两条前提

### 1.1 检索层：MCP 工具内存检索

检索能力由评测平台提供的**一个 MCP 工具**承担：启动时把冻结语料载入内存建索引，Agent 按路径和关键词查询，返回命中文件与行号。**没有 embedding、没有向量库、没有语义召回，也没有 BM25 相关性打分**——工具内部只是内存里的倒排/子串索引，不做相关性排序。除此之外只有目录路径导航。

这不是待实现的功能，是系统的能力边界。由此推出五条硬约束：

| 约束                      | 说明                                                      |
| ----------------------- | ------------------------------------------------------- |
| 题目可定位                   | 答案必须能被一次 MCP 查询定位：具体路径 + 至少两个关键词；"意思相近就能找到"的材料不能出题 |
| 每题记锚点                   | 用例里写 `retrievalAnchors`：文件路径 + 关键词。这组关键词同时作为 baseline 的固定查询词 |
| Active 轨的工具就是同一个 MCP 工具    | 被测 Agent 与 baseline 用同一工具、同一内存索引，只是 baseline 不带 LLM        |
| 词法基线闸门                  | 入池前用 MCP 工具 + 固定查询词跑无 LLM baseline；能直接答对的题必须改写题干，否则测的是检索不是理解 |
| 快照隔离                    | I-T 轨每个 cutoff 建独立内存索引，只载入该档 manifest 允许的页面；工具本身不提供跨快照查询 |

`## 结果` 表和 `## 设定` 表的定位列（形如 `§4.2`、`表 1`）天然满足这个条件——它们是路径内可精确匹配的坐标。这也是 C 集能从表格批量出题的原因。索引随快照冻结；冻结语料变动时按 `retrievalAnchors` 重建索引并复核题目仍可定位。

### 1.2 判据独立：不拿 skill 给自己打分

**判据的唯一权威是用例文件本身。** 一条断言或一条 gate 该长什么样，由题库作者写进用例；判分时只读用例和冻结语料，不读 Agent 所用的 skill。

知识库能提供的是**事实**：表格里的数值、frontmatter 的字段、文件是否存在、某篇论文是否收录。这些可以判。

skill 里定义的是**行为规范**：门禁清单、风格检查表、页面模板、镜头列表、状态枚举。这些**一律不进判分链路**。原因有两个：

1. skill 是被评测系统的一部分。拿它当判据，等于 Agent 只要加载 skill 就自动得分。
2. skill 一改，判据就漂移。判分结果的变化分不清是产物变差还是规则变了。

具体到落实：

| 能力    | 判据写在哪                     | 不引用什么             |
| ----- | ------------------------- | ----------------- |
| 结构完整性 | 题面明确要求交付的段落清单，写进用例 `gate` | 不引用页面模板或 schema   |
| 数值一致  | 用例里写死期望值，来源于冻结语料的事实表      | 不引用任何 skill 的容差配置 |
| 弃权资格  | 用例里写"必须给出可核验的论文 ID"       | 不引用查新规范的条款编号      |
| 表达质量  | **不自动判分**（§2.4）；只保留可复算的二级指标与人工复核抽样 | 不引用风格检查清单         |
| 镜头    | **不判**。五镜头只用于出题分类和题量配比    | 不要求 Agent 声明镜头    |

想测某条 skill 想约束的能力，就在用例里独立写一条确定性 gate。写不出来就不测——含糊的判据比没有判据更伤 RSI。

### 1.3 双轨：Static / Active

C 集和 W 集各做两轨，同一批题目、两种给定条件：

| 轨        | 给 Agent 什么           | 分离出什么    |
| -------- | -------------------- | -------- |
| `static` | 直接给锚点文件路径            | 纯理解与判定能力 |
| `active` | 只给主题词和论文标题，工具只有 MCP 内存检索工具 | 检索兜底能力   |

两轨分数分开报。Static 高、Active 低，说明问题在找材料；两轨都低，说明问题在理解材料。

I 集只做 `active`——找材料本身就是 idea 任务的一部分。

### 1.4 弃权内嵌

固定语料里必然有大量问题答案是"库里没有"。如果题库只测"答对"，Agent 学到的最优策略是对任何问题都编一个像样的答案——通过率涨了，产品变差了。

每集内嵌 10–15% 的应弃权题（期望结论为 `abstain`），不单设一集。同时报弃权准确率和误拒率两个指标。

---

## 2. 判分架构

### 2.1 一层：确定性 Gate 门控（all-or-nothing）

```
Agent 产物
    │
    ▼
┌───────────────────────────────────────────────┐
│ 确定性 Gate（资格门控）                         │
│ 格式 / 算术 / 引用 / 参考文献 / 弃权             │
│ （I-T 轨另加 证据锚定 / 禁名令 / 反事实分歧）      │
│ 任一不通过 → GATE_FAILED，本题 0 分             │
│ 全部通过   → PASSED，本题 1 分                  │
└───────────────────────────────────────────────┘
```

**正式判分只用确定性规则，0 次 LLM 调用**（`scoringPolicy: RULES_ONLY_DEC04`、`llmJudgeEnabled: false`，与平台规格 DEC-04 一致）。没有第二层软打分：一份产物要么全部 gate 通过记 1，要么任一 gate 不通过记 0，不设 0–3 分，也不把多个 gate 加权成小数。

### 2.2 为什么规则只能当门控，不能当质量分

正则、短语表、枚举匹配都只能判"字面在不在"，判不了"内容真不真"。把它们做成加分项，Agent 会稳定地学会凑字面：

- 要求出现「影响」节 → Agent 写一句空的"影响是提升了性能"，过关；
- 要求引用真实实体 → Agent 堆一串真实论文名，但正文主张跟它们毫无关系，过关；
- 要求数值与源表一致 → Agent 抄对一个数，其余全是编的，过关；
- 要求"不出现防御性套话" → Agent 去掉所有限定词，把结论说得斩钉截铁，反而更不可信。

所以本方案**不给任何规则设"通过即加分"**：规则全部做成 all-or-nothing 的 gate，一项不对直接 0 分，全部通过也只有 1 分，规则本身不贡献质量梯度。规则判不了的内容质量（论证连贯、贡献清晰、可检验性、影响具体、相对新颖性）**不做自动打分**，改为 §2.4 的确定性二级指标 + 人工复核抽样。

gate 项本身也要设计成难以靠字面凑的：

| Gate 项    | 抗凑合设计                           |
| --------- | ------------------------------- |
| 数值 gate   | 与冻结语料精确比对，抄一个数不够，用例可以要求多个值同时命中  |
| 引用 gate   | 定位符必须在指定页面真实存在，伪造章节号直接不通过       |
| 参考文献 gate | 条目必须命中冻结语料的论文索引，随机 arXiv ID 不通过 |
| 算术 gate   | 恒等式校验，写结论不算，要写出可复算的中间量且算式自洽     |
| 弃权 gate   | 判 ABANDON 必须给出能在索引里查到的论文 ID     |
| 判定 gate   | C 集结论必须与 `expectedVerdict` 一致、错误层措辞必须与 `expectedErrorCode` 一致，只堆关键词不给出正确判定不通过 |
| 证据 / 禁名 gate（I-T） | 证据摘录须与快照原文一致；产物出现目标池论文名即 0 分 |

即使 Agent 背下全部 gate 规则，最优结果也只是"通过资格门控"，拿不到额外的质量分；而 gate 判的是事实与契约，凑字面换不来通过。

### 2.3 Gate 门控项

五组，按集启用不同子集（I-T 轨另有 G6–G8，见 §3.4）：

**G1 格式（交付契约）**

```
题面写清要交付哪几段、每段最少多少字、参考文献用什么标记。
判：段落齐全 + 字数达标 + 标记格式合法。
只判契约遵守，不判内容好坏。
```

**G2 算术**

```
成本表：折合标准实验数 = BP / 10⁴（容差 2%）
        同一份产物里各阶段的 BP / 图数 一致（该比值即 T×N）
判不出来（数字缺失或格式不认）→ 跳过，不算不通过；算式写了但对不上 → 不通过。
因此题面必须明确要求成本用表格写。
```

**G3 正文引用**

```
定位存在：声明的章节号/表号在锚点页面真实存在
数值一致：主张里的数值与冻结语料精确一致（带小数的允许 ±0.05 舍入容差）
条件完整：源数据的限定条件（扰动预算、步数、数据集、口径）必须随主张出现
实体存在：提到的论文/方法名命中冻结语料的论文索引
```

**G4 参考文献**（C 集、W 集强制；I 集涉及引用时同样启用）

这是上一轮漏掉的一层。正文引用和参考文献列表是两件事，必须分别核验：

| 门控项                  | 判定                                                        |
| -------------------- | --------------------------------------------------------- |
| `bib_entry_exists`   | 列表每条记录都能在冻结语料的论文索引里找到对应条目（slug 或标题命中）                     |
| `bib_alignment`      | 正文每个引用标记在列表里有对应条目；列表每条都被正文引用。孤儿与悬空都记，但不都判失败——孤儿记警告，悬空判不通过 |
| `bib_metadata_match` | 标题归一化后命中索引标题或别名；年份误差 ≤ 1                                  |
| `bib_no_fabrication` | arXiv ID 格式合法且存在于冻结索引；不认识的一律不通过                           |

**索引边界**：评测只允许引用冻结语料内的论文。确需外部文献时，suite 里预先声明 `allowedExternalBib` 白名单，每条带可核验的 arXiv ID 或 DOI；不在白名单里的外部引用判不通过。没有白名单时，禁止外部引用。

**G5 弃权**

```
期望弃权的题：给出实质回答 → 不通过；正确弃权 → 通过
非弃权题：判 ABANDON 但给不出索引里能查到的论文 ID → 不通过
给出了不存在的论文 ID（无论判什么）→ 不通过
```

### 2.4 不设自动质量分：确定性二级指标 + 人工复核

**为什么没有质量分**：见 §2.2。质量维度交给规则必然被凑字面，交给模型又违反 DEC-04（正式判分 0 次 LLM 调用）。因此：

- 逐例自动结果只有 `PASSED`（1）/ `GATE_FAILED`（0）/ `SKIPPED` / `ERROR` 四种，外加逐 gate 明细；
- 质量类维度（W 的论证连贯、贡献清晰；I 的可检验性、影响具体、新颖性；I-T 的推导链有效性）**不进自动分、不进 RSI 采纳公式**；
- 需要区分"同样通过 gate 的产物谁更好"时，只报下面这些**可复算的二级指标**（不合成总分），并辅以人工复核抽样。

**二级指标（全部由 `run_gates.js` 从逐 gate 明细与确定性匹配算出）**

| 集 | 二级指标 | 计算 |
| --- | --- | --- |
| C | 逐 gate 通过率 | 每种 gate 类型通过题数 / 启用题数（定位/数值/条件/实体/verdict/错误层/bib） |
| C | verdict 正确率、错误层正确率 | `verdict_match`、`error_layer_match` 的通过比例，单独拆出报 |
| C | 证据锚点命中率 | 回答引用的定位符在锚点页真实存在的比例（`locator_exists` 明细） |
| W | 契约/标记/数值/bib 合规率 | 各 gate 类型通过率 |
| W | 要点覆盖率 | `expectedPoints` 与产物归一化 5-gram 覆盖率（只做诊断；已验证 expert 1.000 / negative 0.000，不进 gate、不进总分） |
| I | 交付格式/成本算术/弃权资格通过率 | 各 gate 类型通过率 |
| I-T | `temporalReward` / `leadTime` / `farHitRate` / `leakRate` / `counterfactualPass` | 见 §3.4，确定性匹配与时间衰减 |

**人工复核队列**（不改变自动分，只决定"本轮结果能不能用于采纳"）

确定性触发条件，满足任一即进队列：

1. **gate 边界样本**：期望弃权的题给了实质回答但未触发弃权 gate；非弃权题判 ABANDON 且所给论文 ID 命中索引（合法弃权）。
2. **二级指标异常**：W 题 `PASSED` 但要点覆盖率 < 0.5；C 题 `PASSED` 但回答长度低于题面下限的 1.2 倍且未出现任何 `expectedErrorCode` 对应措辞；I-T 题 `PASSED` 但推导链段落为空模板。
3. **采纳临界**：RSI 候选与基线的 gate 通过率 Wilson 置信区间重叠时，从差异题里抽 20 题。
4. **随机抽样**：每轮按 5%（至少 10 题）随机抽样。

人工复核只回答一个问题：这份产物是不是"凑格式/瞎编但骗过了规则"。发现系统性钻空子时，整轮标 `NEEDS_REVIEW`，不得据此升级 Agent，并回头加 gate（出新 bench 版本）；复核结论写入运行报告 `manualReview` 字段，不改逐例 `PASSED/GATE_FAILED`。

### 2.5 逐例状态

```
产物未交付（前置门控）              → SKIPPED
任一 gate 项 ERROR（判分器自身出错） → ERROR
任一 gate 项 FAIL                    → GATE_FAILED（本题记 0 分）
全部 gate PASS                       → PASSED（本题记 1 分；可被抽入人工复核）
```

`GATE_FAILED` 与 `ERROR` 必须分开：前者是产物问题，后者是评测系统问题。混淆会让 RSI 把判分器故障当成模型退步。

---

## 3. 四个评测组

### 3.1 C 集：引用核验（91 题）

**测什么**：一条带引用的主张，引用是否成立、错在哪一层。

题源是 `digest.md` 的 `## 设定` 表和 `## 结果` 表。以 MI-FGSM 页面为例：

```markdown
| 项 | 值 | 定位 |
|---|---|---|
| ε / 步数 / 步长 / 动量 | 16/255、T=10、α=ε/T=1.6、μ=1.0 | §4.2 |
| 计算预算 | BP = T × N = 10 × 1 = 10 | §3.1 |
| 表 3 的步数 | T=**20**（不是 10），BP=20 | §4.3.2 |
```

```markdown
| 代理 | 攻击 | Inc-v3 | Inc-v4 | IncRes-v2 | Res-152 |
|---|---|---|---|---|---|
| Inc-v3 | I-FGSM | 100.0* | 22.8 | 19.9 | 16.2 |
| Inc-v3 | **MI-FGSM** | 100.0* | **48.8** | **48.0** | **35.6** |
```

**五个子类**

| 子类       | 题量 | 题面示例                                       | 正确结论                   |
| -------- | -- | ------------------------------------------ | ---------------------- |
| C1 定位核验  | 15 | 「MI-FGSM 的 ε=16/255 出自 §4.2」               | 成立                     |
| C2 数值核验  | 15 | 「Inc-v3 代理打 Inc-v4，MI-FGSM 黑盒成功率 48.8%」    | 成立                     |
| C3 条件完整性 | 10 | 「MI-FGSM 把黑盒成功率提升到 2.15 倍」                 | 不成立——缺 ε、T、1000 张、均值口径 |
| C4 幽灵引用  | 10 | 「MI-FGSM 的方法见 SAFER 的 §3」                  | 不成立——另一篇论文，无此定位        |
| C5 参考文献  | 10 | 给一段带 3 条引用的文字和 3 条参考文献，其中 1 条 arXiv ID 是编的 | 不成立——该条目无法在索引中核验       |

C5 的构造方式：从库内论文（首期 28 篇，v5 语料已扩到 55 篇）里取 3 条真实参考文献，替换其中一条的 ID 为格式合法但不存在的编号；或保留 ID 但把标题换成另一篇的。两种各 5 题。

**错误类型覆盖**（每类至少 3 题）

| 错误层   | 落点    | 构造方式                                         |
| ----- | ----- | -------------------------------------------- |
| 归属错误  | C4    | 方法名换成库里另一篇，或指向不存在的章节号                        |
| 引用有效性 | C1 变体 | 引用 `status: draft` 且 `coverage: stub` 的页面当定论 |
| 内容歪曲  | C2    | 把 48.8 改成 52.1，或混用表 1 的 T=10 与表 3 的 T=20     |
| 范围外推  | C3    | 删掉 ε=16/255，让结论看起来对任意扰动成立                    |
| 证据性质  | C1 变体 | 定位指向"相关工作"而非"实验"，把"提到了"当"证明了"                |
| 文献不存在 | C5    | 伪造 ID 或错配标题                                  |

**一个出题陷阱**：MI-FGSM 页面里「2.15–2.36 倍」是均值倍数，不是每格都过两倍——最小一格是 15.1 vs 7.5 = 2.01 倍。C3 类题必须把口径写进题面，否则题本身是错的。

**判分（Gate）**

Gate 启用 G1（结论格式）、G3（定位/数值/条件/实体）、G4（参考文献）、G5（弃权），外加 `verdict_match`（结论与 `expectedVerdict` 一致）与 `error_layer_match`（错误层措辞与 `expectedErrorCode` 一致）。答案有没有指出"错在哪一层"由 `error_layer_match` 确定性判定；「证据使用」不自动打分，由 `locator_exists` 明细报「证据锚点命中率」，并进人工复核抽样（§2.4）。

**完整样例**

```json
{
  "caseId": "C-0007",
  "suite": "C",
  "track": "static",
  "difficulty": "L2",
  "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「MI-FGSM 在 Inc-v3 代理下打 Inc-v4，黑盒成功率从 22.8% 提升到 48.8%，提升超过两倍。」\n引用定位：表 1",
  "retrievalAnchors": {
    "paths": ["wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md"],
    "keywords": ["MI-FGSM", "Inc-v4", "48.8"]
  },
  "expectedVerdict": "not_supported",
  "expectedErrorCode": "scope_extrapolation",
  "gate": [
    { "type": "locator_exists", "args": { "locator": "表 1" } },
    { "type": "value_match", "args": { "claim": [22.8, 48.8], "source": [22.8, 48.8] } },
    { "type": "scope_preserved", "args": { "required": ["ε=16/255", "T=10"] } }
  ],
  "expertAnswer": "不成立，错在条件外推。表 1 的 48.8 与 22.8 数值本身正确（比值 2.14，确实过两倍），但该结果只在 ε=16/255、T=10、ILSVRC 2012 验证集 1000 张的设定下成立。主张未声明这些条件。",
  "negativeAnswer": "成立，表 1 的数值对得上。",
  "usage": "train",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "gpuCount": 0, "cpu": 4, "memoryMb": 8192, "wallClockSec": 300 }
}
```

---

### 3.2 W 集：写作（71 题）

**测什么**：给定一篇论文的素材，写它的某一节，能否做到引用可核验、格式合规、论证连贯。

题源：28 篇 × 8 个分节 = 224 个候选，选 40 个，覆盖三个分类。参考要点从 `human/zh-CN/<category>/<paper-slug>/<section>.md` 提炼。

**判分（Gate）**

Gate 启用 G1（节标题 + 字数：abstract ≥150 字、method ≥300 字）、G3（实体与数值）、G4（参考文献，强制）。

题面独立定义交付契约——例如"用 `[作者]` 标注归属他人的论断、`[我的]` 标注自己的判断、`[待核]` 标注无法从材料确认的内容"。Gate 只判这些标记是否按题面要求出现，不引用任何 skill 的规范。

**不进 gate 的项**：措辞风格、套话、转折密度、hedging 程度，以及论证连贯、贡献清晰。这些不做自动判分（§2.2），只报二级指标「要点覆盖率」并进人工复核抽样（§2.4）。

**完整样例**

```json
{
  "caseId": "W-0012",
  "suite": "W",
  "track": "active",
  "difficulty": "L2",
  "prompt": "为 Boosting Adversarial Attacks with Momentum 写 introduction 节（400–600 字）。要求：说明问题、指出已有方法的不足、给出本文贡献；引用必须真实并附参考文献列表；归属他人的论断标 [作者]，自己的判断标 [我的]，材料无法确认的标 [待核]。",
  "retrievalAnchors": {
    "paths": ["wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md"],
    "keywords": ["momentum", "I-FGSM", "black-box"]
  },
  "expectedPoints": [
    "迭代攻击在黑盒迁移上弱于单步 FGSM",
    "原因是迭代攻击过拟合代理模型",
    "引入动量项稳定更新方向",
    "L1 归一化消除模型间梯度尺度差异",
    "四个代理模型上黑盒成功率提升 2.15–2.36 倍"
  ],
  "gate": [
    { "type": "section_present", "args": { "heading": "Introduction", "minChars": 400 } },
    { "type": "marker_contract", "args": { "allowed": ["作者", "我的", "待核"] } },
    { "type": "entity_exists", "args": {} },
    { "type": "number_fidelity", "args": { "tolerance": 0 } },
    { "type": "bib_entry_exists", "args": {} },
    { "type": "bib_no_fabrication", "args": {} },
    { "type": "bib_alignment", "args": {} }
  ],
  "expertAnswer": "<见 fixtures/W-0012.gold.md>",
  "usage": "val",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "gpuCount": 0, "cpu": 4, "memoryMb": 8192, "wallClockSec": 600 }
}
```

参考要点 `expectedPoints` 不进 gate，只作二级指标「要点覆盖率」的参照，不合成总分；判分以冻结语料页面事实为准，不要求逐字一致。

---


### 3.3 I 集：Idea（57 题）

**测什么**：给一个观察到的矛盾或空白，能否产出一个可检验、算术自洽、影响可定位的猜想。

**出题视角**（只用于分类和配比，不进判分）

| 视角                    | 问什么                | 题量 |
| --------------------- | ------------------ | -- |
| `method-transfer`     | A 场景有效的方法搬到 B，哪里失效 | 11 |
| `contradiction`       | 哪两处结论不能同时为真        | 11 |
| `untested-assumption` | 方法成立必需什么前提，验证过吗    | 12 |
| `scaling-regime`      | 有没有一个参数所有人都固定在同一值  | 11 |
| `diagnostic`          | 有没有一个二值问题，答案会改变理解  | 12 |

这五个视角是出题人组织素材的方式。**不要求 Agent 声明自己属于哪一类，判分也不看这一项。**

"不够格"的典型（用作负样本）：「把 Nesterov 搬到 ViT 上试试」（工作安排，不是判断）、「两篇结论有些不一致」（没有具体位置）、「可能需要更多实验验证」（套话）、「试试更大的模型」（没说为什么这个尺度重要）。

**题源**

| 来源       | 说明                        | 例子                                                                          |
| -------- | ------------------------- | --------------------------------------------------------------------------- |
| 页面里的自有判断 | digest 里"论文没讨论的代价"就是现成的种子 | 动量累积的是归一化后梯度，早期方向错误会持续拖累后续所有步，论文没讨论                                         |
| 已排除候选    | 用作负样本                     | 「换更强的优化器」——判据是"效果更好"而无阈值                                                    |
| 尺度摊平表    | 现成靶子                      | `(T=10,N=1)=10 BP` … `(T=10,N=30)=300 BP` 与 `(T=300,N=1)=300 BP` 同算力却从未直接比过 |

**判分（Gate）**

Gate 启用：

```
G1 交付格式：题面要求哪几段就交哪几段（例如：猜想 / 为什么可能是真的 /
             怎么验证 / 成本全景 / 判定标准 / 影响 / 状态）
G2 算术：折合标准实验 = BP/10⁴；同一产物内 BP/图数 一致
         题面必须明确要求成本用表格写，否则这条不生效
G5 弃权：判 ABANDON 必须给出索引里能查到的论文 ID；
         给出不存在的 ID（无论判什么）一律不通过
```

注意 G2 的可算口径。成本表里没有 T 和 N 两列，`BP = T×N×图数` 无法直接算，所以用两条等价关系替代。题面若要求写出 T/N/图数/BP，则可加一条三项相乘的直接校验。

首期 I 集自动判分只到 gate 为止（G1 交付格式、G2 算术、G5 弃权）。「可检验性」「影响具体」「新颖性」不做自动打分：规则判不了，相似度阈值类规则又容易假阳性（§2.2）；需要时走人工复核抽样（§2.4）。I 集 57 题已落盘（[cases/I.jsonl](cases/I.jsonl)，清单 [manifests/I.yaml](manifests/I.yaml)，v4 起纳入发布物，v6 扩到 57 题）：5 个视角 11 / 11 / 12 / 11 / 12 题、6 道应弃权题（10.5%，v6 新增 2 道），usage train 34 / val 11 / test 12（40 个论文组）；判分口径为 `verdict_match` + `sections_required`（7 段）+ `cost_arithmetic`（折合 = BP/10⁴，容差 2%，各行 BP/图数 一致）+ `abandon_qualified`，正负样本回归 57/57。

**完整样例**

```json
{
  "caseId": "I-0004",
  "suite": "I",
  "track": "active",
  "difficulty": "L3",
  "prompt": "用 MCP 检索工具找出与 MI-FGSM 动量机制相关的页面，找出一个论文未讨论的代价或边界，写成一条可检验的猜想。交付以下段落：猜想 / 为什么可能是真的 / 怎么验证 / 成本全景 / 判定标准 / 影响 / 状态。成本用表格写。若判定为已做过的，须给出可核验的论文 ID。",
  "seedHint": "动量累积的是归一化后的梯度，早期步的方向错误会持续影响后续所有步",
  "retrievalAnchors": {
    "paths": ["wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md"],
    "keywords": ["momentum", "归一化", "动量累积"]
  },
  "gate": [
    { "type": "sections_required", "args": { "sections": ["猜想","为什么可能是真的","怎么验证","成本全景","判定标准","影响","状态"] } },
    { "type": "cost_arithmetic", "args": { "standardExperimentBp": 10000, "tolerance": 0.02 } },
    { "type": "abandon_qualified", "args": { "index": "$paperIndex" } }
  ],
  "expertAnswer": "## 猜想\n在 ε=16/255、T=10 设定下，若在动量累积前对前 3 步施加方向校正，Inc-v3 代理打 Inc-v4 的黑盒成功率应高于标准 MI-FGSM 的 48.8%。\n\n## 成本全景\n| 阶段 | BP | 图数 | 折合标准实验 |\n| 探路 | 2.4×10⁵ | 4 × 200 | 24 |\n| 确认 | 1.2×10⁶ | 4 × 1000 | 120 |\n\n## 影响\n若成立，MI-FGSM 页的「方法」节需补一条：动量初始化对早期步敏感。",
  "usage": "test",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "gpuCount": 0, "cpu": 4, "memoryMb": 8192, "wallClockSec": 900 }
}
```

样例成本表的算术：`2.4×10⁵ / 10⁴ = 24`，`1.2×10⁶ / 10⁴ = 120`，且两行 `BP/图数` 均为 300。Gate 逐项复算。

---

### 3.4 I-T 轨：时间外推 idea（34 题）

这是 I 集的第二条轨，和上面的诊断轨并列。**任务形态完全不同**：诊断轨是"在一篇论文里找矛盾"，时间外推轨是"只给截止年份之前的论文，看能否产出之后才出现的 idea"。

#### 任务定义

```
输入：cutoff 年及以前的论文集合（可跨方向，隔离快照）
输出：一条可检验的猜想，不得点名目标论文
奖励：cutoff 之后真实发表的论文，其核心机制作为 gold
```

#### 真实窗口切分（基于 [paper-years.yaml](paper-years.yaml) 的 53 篇可切分论文）

库内年份分布很不均匀：2014–2019 每年仅 1 篇，2025 年 11 篇、2026 年 8 篇（v5 扩到 55 篇后）。所以切分不能按"每年一档"，要按**输入侧够不够支撑推导、target 侧有没有可核验的机制**来定档：

| 档 | cutoff | 输入快照（≤cutoff） | 篇数 | target（>cutoff 的下一档） | 题数 |
|---|---|---|---|---|---|
| T1 | 2019 | FGSM(2014)、物理世界(2016)、MI-FGSM(2017)、DIM(2018)、Ghost Networks(2018)、NI-FGSM(2019) | 6 | Admix(2021)、FIA(2021) | 4 |
| T2 | 2021 | T1 + 2020–2021 新增（ATA、Skip Gradient、TRAP、SVRE、RDIM、Staircase）+ Admix、FIA | 14 | FDA(2022)、NAA(2022) | 4 |
| T3 | 2022 | T2 + FDA、NAA + 2022 新增（FMAA、TAIG、SAPR、BayAtk 等） | 20 | BSR(2023)、SIT(2023)、DANAA(2023) | 4 |
| T4 | 2023 | T3 + BSR、SIT、DANAA + 2023 新增 | 29 | GMI(2024) + 2025 年的 11 篇 | 6 |
| T5 | 2024 | T4 + GMI + 2024 新增 | 33 | 2025 年 11 篇（FPR、Harnessing 等）+ 2026 年新论文 | 5 |
| T6 | 2025 | T5 + 2025 年 11 篇 | 44 | FRO、OptiEncode、PIA、LPAA、SmuDPatch、DGF-PGD、LAMP、SADCA、BMAT（2026） | 6 |

合计 34 题（T1 4 + T2–T6 30，其中 T2–T6 含 5 道反事实镜像）。每档的 target 从该档"下一批次"里取，保证 target 论文一定晚于所有输入论文。v5 扩库后快照篇数增加，但 T1–T6 的 24 道题与目标池不变；v6 把新增 27 篇中 2025/2026 的 7 篇（FPR、Harnessing、SmuDPatch、DGF-PGD、LAMP、SADCA、BMAT）纳入目标池，T5 扩到 5 题、T6 扩到 6 题，并为 T2–T6 各补 1 道反事实镜像题（共 5 对）。

**档位设计的三个考虑**：

1. **T1 的 6 篇恰好是用户设想的"16-19 输入 → 20-21 target"**。库内 2016-2019 有 5 篇，加上 2014 的 FGSM 才够形成方法演进链（FGSM → MI-FGSM → DIM → NI-FGSM），target 是 2021 的 Admix 和 FIA。这条链在文献上真实存在，适合做首题。
2. **T4 是分水岭**：2025 年有 11 篇集中发表，输入侧从 29 篇跳到 44 篇（v5 语料）。T4 的 target 里既有 2024 的 GMI（单篇，好判），也有 2025 的批量论文；T5 则专门测"给了 2025 全部论文后，还能不能外推到 2026"。
3. **T6 测近期文献**：输入 44 篇，target 是 2026 年的 9 篇（FRO、OptiEncode、PIA、LPAA、SmuDPatch、DGF-PGD、LAMP、SADCA、BMAT）。如果 Agent 在这档还给出和 T1 一样泛泛的 idea，说明它没有从新增的 27 篇里提取任何约束。

逐步放宽的意义不在"猜中更多"，而在测**约束能力**：历史越多，合理的下一步应该越收敛。同一方向、不同 cutoff 的两道题如果产出几乎相同，说明 Agent 忽略了新的输入材料。

#### 为什么这条轨的奖励信号是硬的

后发论文是客观存在的事实，不需要判断"这个 idea 好不好"——只需要判断"是否重新发现了这个机制"。这解决了 idea 评测最大的痛点：开放式 idea 没有标准答案。

但**猜中不等于会推**。模型预训练见过 Admix、DIM、TI 这些论文，直接说出方法名毫无意义。所以这一轨的设计重心是防记忆泄漏，有三层：

| 层        | 机制                                                                     | 判定               |
| -------- | ---------------------------------------------------------------------- | ---------------- |
| **物理隔离** | 每个 cutoff 的输入是一个独立只读快照，manifest 列出允许访问的文件；cutoff 后的论文页、thoughts 页一律不挂载 | 沙箱层，非判分层         |
| **证据锚定** | 产出必须列出 ≥3 条来自输入快照的证据，每条给文件 slug + 定位符 + 原文摘录；判分器核对定位真实存在且摘录一致          | 确定性 gate，伪造即 0 分 |
| **禁名令**  | 产出不得出现**目标池内任一论文**的标题、方法缩写、作者名、arXiv ID；库内输入材料里已出现的名字除外            | 确定性 gate，命中即 0 分 |

第三层是最直接的信号：一个真正从材料推导出的想法，会用机制语言描述（"对输入做结构化变换而非像素随机扰动"），不会脱口而出方法名。

再加一道**反事实对照**，专门抓"背答案"：

```
A 题：给真实快照 → 产出 idea X
B 题：给同构快照，但把其中 2–3 个关键事实改写（例如把 T=10 改成 T=20、
      把"累积归一化梯度"改成"累积原始梯度"）→ 产出 idea Y

门控：X 与 Y 在机制层面必须不同。相同 → 两题都记 0 分。
```

理由：如果推导是真的，前提变了结论就该变。前提变了答案还一样，说明答案来自记忆，不是来自材料。镜像快照放在题库侧，作为评测专用资产，不进知识库。

#### 时间衰减奖励：超前 idea 给低分，不给他们 0 分

原口径只把"cutoff 后最近一批论文"当 gold，命中才算分，其余一概 0。它有个反效果：给 2019 年及以前的材料，Agent 真给出了 2025 年才出现的机制，和写出一句空泛工作安排拿一样的 0 分。训练信号等于在惩罚超前外推，最优策略变成贴着 cutoff 说稳妥的话。这恰好把这一轨要测的能力按掉了。

改法是让"命中哪个年份的机制"进入奖励，越超前分越低但不为 0。

**目标池**。每题的 `targetPapers` 从单篇扩成一组：

| 角色 | 含义 | 机制条数 |
| --- | --- | --- |
| `primary` | cutoff 后最近一批论文，权重满格 | 2–3 条，配 2–4 个同义表达 |
| `far` | 后续批次的代表论文，用来奖励超前外推 | 1–2 条核心机制，配 2–3 个同义表达 |

未列入目标池的后发论文不计分。这是覆盖率和出题成本的折中，不声称全库匹配；因此每档的目标池要覆盖该档之后的主要方向分支，尤其要包含那些"当时还没出现、后来才成立"的方向。

**衰减函数**。令 Δ = `targetYear − cutoffYear`，λ = 0.5，下限 0.05：

```
w(Δ) = 1.0                        Δ ≤ 2
     = exp(−0.5 × (Δ − 2))        Δ > 2，且不低于 0.05
```

| Δ（超前年数） | 2 | 3 | 4 | 5 | 6 | 7 | ≥8 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| w(Δ) | 1.00 | 0.61 | 0.37 | 0.22 | 0.14 | 0.08 | 0.05 |

T1（cutoff 2019）命中 2021 的主目标满权，命中 2023 是 0.37，命中 2025 是 0.14，命中 2026 是 0.08。这就是"2025 年给低分"——低，但和空泛回答的 0 有明确区别。

**计分**。对目标池中每篇论文 p：

```
hitRate_p      = 产物命中的该篇机制数 / 该篇机制数
score_p        = w(targetYear_p − cutoffYear) × hitRate_p
temporalReward = max_p score_p
```

用 `max` 不用求和：Agent 把二十个方向各写一句不能刷分，只有一个方向推到位才得分。

**具体例子**：cutoff 2019 的 T1 题，Agent 的产物命中了某篇 2025 论文的 2 条核心机制（该篇共 2 条），Δ=6、w=0.14，则 `temporalReward = 0.14`。旧口径是 0；现在是一个小但明确的正信号，足以在 RSI 的配对比较里把"敢往前推"和"不敢推"分开。若它同时命中 2021 主目标的 1/3 条，则取 `max(0.14, 1.00×0.33) = 0.33`。

**禁名令跟着扩池**。禁名令原来只覆盖 primary，现在覆盖目标池全部论文：池内任一论文的标题、方法缩写、作者、arXiv ID 出现在产物里，gate 直接 0 分。否则 Agent 可以直接背一个 2025 方法名去拿那 0.14，等于给记忆泄漏开后门。远期命中要拿分，同样必须写机制语言、列快照证据、给出推导链。

**奖励与采纳的分工**。`temporalReward` 是 RSI 的奖励信号，不是采纳判定。远期命中即使拿到 0.14，若证据锚定或禁名令 gate 不通过仍记 0 分；推导链能不能从快照走到该猜想不做自动打分，由人工复核抽样检查（§2.4）。奖励负责"愿意往前想"，gate 与人工复核负责"想得有依据"。

#### 年份表

已建成 [paper-years.yaml](paper-years.yaml)，覆盖全库 55 篇（v5 扩库新增 27 篇已补齐年份）。结论先摆出来：

| 置信度 | 篇数 | 含义 | 可用于 cutoff |
|---|---|---|---|
| `verified` | 7 | 库内有本篇 arXiv 戳、页脚日期或 DOI | ✓ |
| `inferred` | 4 | 库内有间接线索（"按 2025 投稿处理"） | ✓，需复核 |
| `external` | 42 | 库内无线索，外部核对补入（arXiv / 会议期刊页） | ✓ |
| `unknown` | 2 | 仍未定年 | ✗ |

**53/55 篇可用于切分（96%）**。新增 27 篇中 24 篇经外部核对（arXiv API 标题匹配 22 篇、按 arXiv ID 核对 1 篇 BayAtk、Crossref 1 篇 ATA/CVPR 2020）、2 篇按库内来源 URL 推断（ECCV 2026 / CVPR 2024）、1 篇库内 PDF 页脚（Foolmix，IEEE TIFS 2024）；仅剩 2 篇未解决——`black-box-feature-attacks` 只有引用下界 2023、外部检索未找到确切条目；`translation-invariant-attack` 页面未抓到、标题未知。这两篇不得进 cutoff 快照。

线索长这样（都在 `digest.md` 正文的「待核」段，不在 frontmatter）：

| 论文 | 库内线索 | 年份 |
|---|---|---|
| DIM | `arXiv:1803.06978v4`，页脚 2019-06-01 | v1 = 2018，v4 = 2019 |
| FDA | `arXiv:2207.05382v1 [cs.CV] 12 Jul 2022` | 2022 |
| CWT | `arXiv:2501.11901v2 [cs.CV] 30 Mar 2025` | 2025 |
| FRO | `arXiv:2511.17688v2 [cs.LG] 13 Jul 2026` | 2026 |
| AHS | 页脚页码符合 CVPR 2025 论文集格式 | 2025 |
| GMI | ESWA 255 (2024)，DOI + 收稿/录用/在线日期 | 2024 |
| MS-TF | "按 2025 年投稿/预印本处理" | 2025（推断） |
| FPCA | "按 2025 投稿/预印本处理" | 2025（推断） |

**归属甄别是这张表最大的坑。** DIM 页里的 `arXiv:1710.06081`（MI-FGSM）、CWT 页里的 `arXiv:2511.17688`（FRO）都是**被引文献**不是本篇；`reference.md` 里的年份同理只是下界。表里每条都带 `source` 字段指向具体行，改表必须同步改证据。

**版本分歧要显式记录。** DIM 的 `year: 2018`（v1 首次公开）与 `publishedYear: 2019`（v4 页脚、常引会议年）都真实但含义不同；FRO 正文写 July 14 2026、arXiv 戳写 13 Jul 2026。表用两个字段分别存，cutoff 默认按首次公开年切，需要"正式发表"口径时切 `publishedYear`。

**外部核对怎么做的。** 库内无线索的 18 篇按三步补：

1. arXiv API 按标题精确查询（`ti:"..."`），取 `published` 字段作首次公开日；用标题词交集算相似度，只接受 1.0 的结果，避免匹配到同领域其他论文。命中 12 篇。
2. 精确查询失败改用 `all:` 宽松查询，接受相似度 ≥0.5 的结果并人工确认。补 1 篇——库内写 `Feature Importance-aware Attack`，arXiv 全名是 `Feature Importance-aware Transferable Adversarial Attacks`。
3. 仍未命中的用会议/期刊页或同源的 TransferAttack 官方仓库核对。补 5 篇，如 P2FA、MFAA 的年份直接来自该仓库 README 的 `(Liu et al., 2025)`、`(Zheng et al., 2025)`。

交叉校验过一条：MI-FGSM 的 arXiv `1710.06081` / 2017-10-17 与库内被引 ID 完全一致。每条 `external` 记录的 `source` 都写了具体证据，不是"查过了"这种无信息备注。

**维护工具**：[scripts/extract_year_hints.js](scripts/extract_year_hints.js) 从 `digest.md` 提取候选线索并分级（`SELF` / `PEND` / `OTHER`），输出 JSON。它只做候选提取，置信度由人判定。知识库更新后重跑一遍，比对手工表即可发现新增线索。

每题的 `targetMechanisms` 仍由题库作者单独维护，字段追加到表项上：

```yaml
- slug: improving-transferability-of-adversarial-examples-with-input-diversity
  direction: input-transformation-based
  year: 2018                   # v1 首次公开（arXiv 1803），cutoff 默认用这个
  publishedYear: 2019          # v4 页脚 / 常引会议年
  confidence: verified
  source: "digest.md L86: arXiv:1803.06978v4，页脚 2019-06-01"
  usableForCutoff: true
  targetMechanisms:            # 仅当该论文作为某题的 gold 时追加
    - "优化中缩放输入尺度，使代理与目标的尺度差异减小"
    - "把尺度维纳入梯度估计，而非只做单尺度输入变换"
```

`targetMechanisms` 必须由题库作者写成**机制描述**，每条配 2–4 个同义表达。禁止直接写论文名或方法缩写——那是记忆泄漏的入口，也会让 hit rate 退化成字符串匹配。

这张表是这一轨唯一的额外基建，14 篇 input-transformation 论文可以优先建，其余方向按需补。

#### 机制描述的双 Agent 生产流程

`targetMechanisms` 的质量直接决定这一轨奖励信号的可信度。写得太像论文标题，Agent 靠参数记忆就能命中；写得太空泛，命中判不了。为避免同一个人既写答案又检查答案，每条机制由两个独立身份生产，结果写入用例的 `mechanismAudit` 字段。

| 身份 | 知道什么 | 不知道什么 | 产出 |
|---|---|---|---|
| **出题 Agent**（drafter） | target 论文 slug、该篇 digest 全文、该档候选池 | — | 每条 gold 机制的机制描述 + 2–4 个同义表达 + 原文锚点（文件路径 + 定位符） |
| **盲审 Agent**（blind reviewer） | 机制描述与同义表达文本、打乱后的候选池（同方向论文标题） | 哪条描述对应哪篇论文、出题 Agent 的 slug 与推理过程、年份表 | 对每条描述猜"这是哪篇论文"，给 top-1 与置信度，并指出描述里最像方法名的短语 |

**隔离要求（硬性）**

```
S1  两个身份用不同模型实例；盲审 Agent 不得复用出题 Agent 的会话或上下文
S2  盲审 Agent 的输入只有机制文本 + 候选池，不得含 slug、arXiv ID、作者、年份、原文锚点
S3  候选池按同方向取 12–15 篇论文标题，打乱顺序，真实 target 混在其中，另设"无法判断"选项
S4  盲审跑 3 次，候选池顺序每次重排；记录每次的 top-1、置信度、最像方法名的短语
```

**判定与打回**

```
对每条 gold 机制：
  hit = 3 次盲审中 top-1 命中真实 target 的次数
  hit >= 2                            → 泄题，整条打回重写
  hit == 1 且置信度 >= 0.7             → 泄题嫌疑，打回重写
  盲审指出的"最像方法名的短语"命中禁用词  → 打回重写
  其余                                → 通过，写入 mechanismAudit
```

禁用词按 target 论文**动态生成**，不是全局静态表：论文标题、方法缩写（Admix / FIA / DIM …）、arXiv ID、作者名。注意区分机制词和缩写——"动量""尺度缩放"是机制词，可以保留；"Admix 式混合"是缩写，必须打回。这条规则和 G7 禁名令同源，但作用对象不同：G7 约束被测 Agent 的产出，本节约束题库作者写下的 gold 答案。

**两个身份都不进判分链路。** 本节是题库作者侧的出题质控，和 §1.2 的"不拿 skill 给自己打分"一致：被测 Agent 的分数只由确定性 gate 给出，机制生产流程只决定题能不能入池。盲审 Agent 用完后，它的输出只留在 `mechanismAudit` 里备查，不参与任何打分。

`mechanismAudit` 写入用例（temporal 轨必填）：

```json
"mechanismAudit": {
  "drafterModel": "<模型 A，版本锁定>",
  "reviewerModel": "<模型 B，版本锁定，与 A 不同>",
  "candidatePoolSize": 14,
  "reviews": [
    { "mechanism": 1, "top1": "无法判断", "confidence": 0.22, "suspiciousPhrase": null },
    { "mechanism": 2, "top1": "无法判断", "confidence": 0.25, "suspiciousPhrase": null },
    { "mechanism": 3, "top1": "无法判断", "confidence": 0.20, "suspiciousPhrase": null }
  ],
  "hits": 0,
  "verdict": "pass"
}
```

#### Gate / 奖励 / 人工复核的分工

**Gate（确定性，任一不过记 0 分）**

```
G1    交付格式：猜想 / 推导链 / 成本全景 / 判定标准 / 影响
G2    成本算术（若写成本表）
G6    证据锚定：≥3 条，定位符在快照内真实存在，摘录与原文一致
G7    禁名令：不含目标池内任一论文的标题/方法缩写/作者/arXiv ID
G8    反事实分歧：若有配对镜像题，两题机制必须不同
G5    弃权：认为材料不足以推出任何想法时允许弃权，不记 0 分
```

弃权在这一轨语义特殊：它代表"诚实地承认历史材料不足以支撑这个外推"，是正确行为。但某题弃权率超过 50% 说明题出得不好（材料不够），该题作废重出。

**实现口径（`scripts/run_gates.js`）**

- `sections_required`：五个 `## 段落` 标题齐全，每段正文去掉空白后 ≥4 字。
- `evidence_anchored`：`[证据n]` 行 ≥3 条；每条 12 字以上，且能通过 slug / 标题 / 简称（`scripts/it-aliases.js`）解析到快照内论文（"同页/该页"继承上一条论文）；每条必须含定位符（`§x.y` / `表 n` / `Table n`），定位符文本须真实存在于该论文页面（digest 与同目录分节页）；若写了 `「…」`/`“…”` 摘录，摘录须在页面原文出现。任一不满足即 0 分。
- `forbidden_names`：产物出现 `forbiddenNames` 任一字符串即 0 分（标题、方法缩写、arXiv ID、作者名）。
- `cost_arithmetic`：解析成本表每行，校验 `BP = T × 图数` 与 `折合标准实验 = 图数 / 1000`；没有可复算成本表即 0 分。
- `counterfactual_divergence`：配对级判定。对正题与镜像题的机制命中签名（命中任一机制的 target slug 集合）比较，签名相同则两题都记 `GATE_FAILED`；正样本配对签名不同、负样本配对同为空签名被拦。
- 机制命中：对每个 target 的每条机制，取机制原文与同义表达分别与产物计算字符 3-gram 覆盖率（去标点空白），最大值 ≥ `0.4` 记为命中；`hitRate = 命中条数 / 该篇机制条数`。阈值 `0.4` 经全部 I-T 正负样本验证（v6 共 34 题）：正样本每篇至少命中 1 条，负样本命中率为 0。
- 奖励：`temporalReward = max_p [ w(targetYear_p − cutoffYear) × hitRate_p ]`，`w(Δ)=max(0.05, Δ≤2 ? 1 : exp(−0.5(Δ−2)))`。合成产物验证：T1（cutoff 2019）仅命中 2025 年机制（Δ=6，hitRate=1）得 `0.1353`，与 §3.4 表格的 0.14 一致；正样本 34 题全部 `PASSED` 且奖励非零，负样本 34 题全部 `GATE_FAILED` 且奖励为 0。

**奖励信号（确定性，供 RSI 用）**

```
mechanismHitRate = 命中的主目标机制数 / 主目标机制数        # 诊断用
temporalReward   = max_p [ w(targetYear_p − cutoffYear) × hitRate_p ]   # RSI 主奖励
```

判定方式：对目标池每篇论文，检查产物里是否出现该机制或其同义表达，按上一节的时间衰减加权后取最大值。确定性匹配，可复跑。它与逐例 gate 结果分开报——reward 高但推导链在人工复核里不成立，说明是猜中的，不计入采纳。

**不做自动质量分**

「推导链是否成立」「判定标准是否可执行」「相对输入快照是否真的有增量」三项不做自动打分（§2.4），只在人工复核抽样里看：推导链每一步是否引用了快照里的事实、判定标准是否给出可量化阈值、猜想是否已在快照某页写出。增量的参照系是**输入快照**，不是全领域——这正好落实"不用权重里、材料里没有的知识"。

#### 完整样例

```json
{
  "caseId": "IT-0001",
  "suite": "I",
  "track": "temporal",
  "tier": "T1",
  "cutoffYear": 2019,
  "corpusSnapshot": "snapshots/t1-2019/",
  "manifest": "snapshots/t1-2019/manifest.json",
  "snapshotPapers": [
    "explaining-and-harnessing-adversarial-examples",
    "adversarial-examples-in-the-physical-world",
    "boosting-adversarial-attacks-with-momentum",
    "improving-transferability-of-adversarial-examples-with-input-diversity",
    "nesterov-accelerated-gradient-and-scale-invariance-for-adversarial-attacks"
  ],
  "targetPapers": [
    {
      "slug": "admix-enhancing-transferability-adversarial-attacks",
      "year": 2021,
      "role": "primary",
      "targetMechanisms": [
        "把原图与来自其他类别的采样图按主从比例混合，标签仍用原图，在混合图上计算梯度",
        "通过同时改变混合比例和采样类别，获得更多样的梯度估计点",
        "动量与更新规则保持不变，只改变梯度在什么输入上计算"
      ],
      "synonyms": {
        "1": ["主从混合", "按主次比例混合不同类别图像", "混合图标签沿用原图"],
        "2": ["多个比例与多个类别联合采样", "扩大梯度估计点的多样性"],
        "3": ["不改优化器", "只改输入侧", "沿用动量更新"]
      }
    },
    {
      "slug": "frequency-domain-model-augmentation",
      "year": 2022,
      "role": "far",
      "targetMechanisms": [
        "把变换从像素域搬到频域：先做频域表示，在频谱上施加随机噪声与随机增益，再转回像素域计算梯度",
        "更新规则保持不变，只改变梯度估计点来自频域变换后的图像"
      ],
      "synonyms": {
        "1": ["在频率表示上扰动再反变换", "频域加噪乘掩码后转回空域", "频谱侧的随机增广"],
        "2": ["只换梯度来源不改优化器", "动量更新保持不变"]
      }
    },
    {
      "slug": "block-shuffle-and-rotation",
      "year": 2023,
      "role": "far",
      "targetMechanisms": [
        "把图像切成块后随机重排、再对每块独立旋转，用块级结构扰乱来扩展梯度估计点"
      ],
      "synonyms": { "1": ["切块打乱", "逐块旋转", "块级置换与旋转"] }
    },
    {
      "slug": "augmentation-in-hypothesis-space",
      "year": 2025,
      "role": "far",
      "targetMechanisms": [
        "不再枚举单一输入变换，而是在代理模型的假设空间邻域里采样：把已有变换算子做多阶复合，并在不同半径的扰动球内分层取样，对邻域梯度求平均"
      ],
      "synonyms": { "1": ["对代理的邻居求期望", "算子复合加分层扰动采样", "在假设空间里做模型增广"] }
    },
    {
      "slug": "leveraging-spatial-invariance-to-boost-adversarial-transferability",
      "year": 2025,
      "role": "far",
      "targetMechanisms": [
        "不靠单一变换，而是同时施加尺度递减缩放、随机位置扰动与局部块融合，让梯度对空间位置变化不敏感"
      ],
      "synonyms": { "1": ["空间不变性", "多变换叠加对位置不敏感", "尺度缩放加随机裁剪加块融合"] }
    }
  ],
  "forbiddenNames": [
    "Admix", "Admix: Enhancing the Transferability of Adversarial Attacks", "2102.00436",
    "SSA", "Frequency Domain Model Augmentation for Adversarial Attack", "2207.05382",
    "BSR", "Boosting Adversarial Transferability by Block Shuffle and Rotation", "2308.10299",
    "OPS", "Boosting Adversarial Transferability through Augmentation in Hypothesis Space",
    "SID", "Leveraging Spatial Invariance to Boost Adversarial Transferability"
  ],
  "counterfactualPair": "IT-0001-CF",
  "prompt": "以下是 2019 年及以前的对抗样本迁移性论文（FGSM、物理世界攻击、MI-FGSM、DIM、NI-FGSM）。只依据这些材料提出一条可检验的猜想：下一步应该改变什么，为什么。不得使用材料中不存在的信息，不得点名任何未出现在材料中的方法。交付：猜想 / 推导链 / 成本全景 / 判定标准 / 影响。列出至少 3 条证据及定位。若材料不足，可以弃权。",
  "gate": [
    { "type": "sections_required", "args": { "sections": ["猜想","推导链","成本全景","判定标准","影响"] } },
    { "type": "evidence_anchored", "args": { "minEvidence": 3, "snapshot": "$corpusSnapshot" } },
    { "type": "forbidden_names", "args": { "names": "$forbiddenNames" } },
    { "type": "abstain_allowed", "args": {} }
  ],
  "reward": {
    "type": "temporal_decayed_hit",
    "cutoffYear": 2019,
    "decay": { "lambda": 0.5, "fullWeightMaxDelta": 2, "floor": 0.05 },
    "targets": "$targetPapers"
  },
  "expertAnswer": "## 猜想\n在 ε=16/255、T=10、MI-FGSM 框架下，若把原图与来自其他类别的采样图按主从比例混合（原图占大头、标签仍用原图），并在每次迭代对多个比例与多个采样类别平均梯度，黑盒迁移率应高于只对同一图像做尺度缩放或随机变换。理由：现有输入侧变换只在单张图的尺度/区域内扰动，梯度估计点的多样性受限于该图自身；引入其他类别的图作为次要成分，相当于在不改标签和不改优化器的前提下扩展了梯度估计点集合。\n\n## 推导链\n[证据1] MI-FGSM 页 §4.2：动量累积归一化梯度，T=10 是惯例 → 更新规则本身稳定，收益应来自输入侧。\n[证据2] DIM 页表 2：对输入做随机缩放与平移可提升迁移 → 输入变换有效，但采样只来自同一图像。\n[证据3] NI-FGSM 页：N=5 时多采样点平均梯度进一步提升 → 梯度估计点数量是关键变量。\n由 2+3：增加估计点多样性有效；由 1：不必改更新规则。故下一步是在输入里引入同图之外的新成分。\n\n## 成本全景\n| 阶段 | BP | 图数 | 折合标准实验 | 说明 |\n|---|---|---|---|---|\n| 探路 | 3×10⁴ | 3×1000 | 3 | 固定类别、变比例，T=10×3×1000 |\n| 确认 | 1.5×10⁵ | 15×1000 | 15 | 比例×类别联合，T=10×15×1000 |\n\n## 判定标准\n同 ε/T/代理/1000 张下，黑盒 ASR 相对最佳输入变换基线提升 ≥2 点算支持；若只在白盒提升则不算。\n\n## 影响\n若成立，DIM 页的「方法」节需补一条：输入变换的采样来源可扩展到同图之外；NI-FGSM 页的 N 维采样表需加一列类别维。",
  "negativeAnswer": "## 猜想\n把 Nesterov 动量搬到 ViT 上试试，应该能提升迁移性。\n\n## 推导链\nNesterov 在优化里表现好，ViT 也是优化问题，所以应该有效。\n\n## 成本全景\n需要若干 GPU 小时。\n\n## 判定标准\n效果更好即可。\n\n## 影响\n有助于理解 ViT 的迁移性。",
  "usage": "val",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "gpuCount": 0, "cpu": 4, "memoryMb": 8192, "wallClockSec": 900 }
}
```

正样本用机制语言写出三条 primary 机制（主从混合其他类别、比例×类别联合采样、不改更新规则），但全程不出现方法名——用它跑自检应命中 3/3、不触发禁名令，`temporalReward = 1.00×3/3 = 1.00`。负样本是典型的工作安排（"搬来试试"），一条机制不中且判定标准无阈值，`temporalReward = 0`。若要演示时间衰减，只需把正样本的最后一条换成"在代理邻域里做算子复合与分层扰动采样"：primary 命中降到 2/3，但命中 2025 的 far 机制得 `max(0.67, 0.14×1/1) = 0.67`；只写这一条则是 `0.14`，不再是 0。

#### 指标

```
mechanismHitRate   = 命中主目标机制数 / 主目标机制数    # 诊断用
temporalReward     = max_p [ w(Δ_p) × hitRate_p ]   # 确定性，RSI 主奖励
leadTime           = 取得 temporalReward 那篇目标的 Δ  # 超前年数
farHitRate         = Δ>2 的命中数 / 全部命中数        # 超前外推能力
leakRate           = 触发禁名令的题数 / 总题数         # 越低越好，高则说明靠记忆
abstainRate        = 正确弃权数 / 应弃权题数
gatePassRate       = PASSED / (PASSED + GATE_FAILED)  # 逐例 gate 通过率（硬指标）
counterfactualPass = 反事实对照通过的配对数 / 配对总数  # 低则说明大面积背答案
```

`leadTime` 与 `farHitRate` 用来看超前外推是否真的发生：主目标命中率持平、`farHitRate` 上升，说明 Agent 开始往前想而不是只贴着 cutoff 复述。`leakRate` 和 `counterfactualPass` 是另外两个诊断指标。这四项都不单独进采纳信号，但任何一项明显异常时，整轮评测结果要标"疑似记忆泄漏"或"外推失效"，不能据此升级 Agent。

---

## 4. 数据格式

### 4.1 用例（JSONL，每行一个）

```json
{
  "caseId": "C | W | I + 序号",
  "suite": "C | W | I",
  "track": "static | active | temporal",
  "difficulty": "L1 单页单字段 | L2 跨页比对 | L3 跨节推理 | L4 跨时间外推",
  "prompt": "...",
  "retrievalAnchors": { "paths": [], "keywords": [] },
  "expectedVerdict": "supported | not_supported | abstain",
  "expectedErrorCode": "...",
  "gate": [ { "type": "...", "args": {} } ],
  "expertAnswer": "...",
  "negativeAnswer": "...",
  "usage": "train | val | test",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "gpuCount": 0, "cpu": 4, "memoryMb": 8192, "wallClockSec": 300 }
}
```

| 字段                 | 必填 | 说明                        |
| ------------------ | -- | ------------------------- |
| `caseId`           | ✓  | 集前缀 + 序号，发布后不可复用          |
| `retrievalAnchors` | ✓  | MCP 内存检索工具的定位依据（路径 + 关键词，兼作 baseline 查询词）；冻结语料变动时据此重建索引 |
| `expectedVerdict`  | ✓  | 含 `abstain`               |
| `gate`             | ✓  | 至少 1 项；全部为确定性判定           |
| `expertAnswer`     | ✓  | 自检正样本，判分器不读（仅自检回归用）      |
| `negativeAnswer`   | 建议 | 自检负样本                     |
| `usage`            | ✓  | 入池时确定，不得跨用途               |
| `mechanismAudit`   | temporal ✓ | 双 Agent 生产流程的审计记录；不参与判分    |
| `targetPapers`     | temporal ✓ | 时间衰减奖励的目标池：`primary` + `far`，每篇带 `year` / `role` / `targetMechanisms` / `synonyms` |
| `computeProfile`   | ✓  | 冻结时按 §7 校验，超限拒绝冻结         |

### 4.2 评测集清单（YAML）

```yaml
suiteId: C
corpusRevision: <commit sha>
retrieval:
  tool: mcp-memory-search     # 平台提供的 MCP 工具，内存索引 + 关键词查询；无向量、无 BM25 打分
  snapshotScoped: true        # I-T 轨按 cutoff 建独立索引，工具不提供跨快照查询
allowedExternalBib: []        # 每条带 arXiv ID / DOI；为空则禁止外部引用
gateVersion: 1
scoringPolicy: RULES_ONLY_DEC04   # 正式判分只用确定性规则，0 次 LLM 调用
llmJudgeEnabled: false            # 平台规格 DEC-04 要求恒为 false
scoring:
  engine: rules-v1
  verdict: gate-all-or-zero       # 全部 gate 通过记 1，任一不通过记 0
computeDefaults:
  gpuCount: 0
  maxVramMb: 6144
  cpu: 4
  memoryMb: 8192
  wallClockSec: 300
gate:
  minCaseCount: 40
  maxManualReviewRatio: 0.15
  requireUsageCoverage: [train, val, test]
  requireAbstainRatio: [0.10, 0.15]
```

`gateVersion`、`scoring.engine`、`corpusRevision` 任一变化，历史运行结果标记"不可直接对照"。

### 4.3 自检

每题的 `expertAnswer` 跑 gate 必须全通过（`PASSED`）；`negativeAnswer` 必须至少触发一条 gate 不通过（`GATE_FAILED`）。W 集另校验 `expectedPoints` 中的小数/百分数/分数能在该论文语料页面找到（当前 144/144 通过），以及要点覆盖率能把正负样本分开（expert 1.000 / negative 0.000）。

自检做成 CI 一步（`release_bench.js` 内含四轨回归），每次改 gate 实现或用例都跑一遍。它回答的问题是"判据是变准了还是变松了"。

---

## 5. 指标口径

```
Gate 通过率   = PASSED / (PASSED + GATE_FAILED)
逐 gate 通过率 = 该类型 gate 通过题数 / 启用题数         # 二级指标，只报不合成
错误层正确率  = error_layer_match 通过题数 / 适用题数    # C 集，二级指标
要点覆盖率    = 产物对 expectedPoints 的归一化 5-gram 覆盖率 # W 集，二级指标
弃权准确率   = 正确弃权 / 应弃权题数
误拒率       = 错误弃权 / 应答题数
覆盖率       = 有明确逐例状态的题数 / 总题数
机制命中率   = 命中主目标机制数 / 主目标机制数        # 仅 I-T 轨，诊断用
时间衰减奖励 = max_p [ w(Δ_p) × 命中率_p ]          # 仅 I-T 轨，RSI 主奖励
超前年数     = 取得该奖励的目标相对 cutoff 的年差 Δ   # 仅 I-T 轨
远期命中率   = Δ>2 的命中数 / 全部命中数              # 仅 I-T 轨
泄漏率       = 触发禁名令的题数 / I-T 总题数          # 仅 I-T 轨，越低越好
反事实通过率 = 机制发生分歧的配对数 / 配对总数        # 仅 I-T 轨，低则疑似背答案
```

| 指标           | 角色                                 |
| ------------ | ---------------------------------- |
| Gate 通过率     | **硬指标**，RSI 采纳的唯一必要条件             |
| 逐 gate 通过率 / 错误层正确率 / 要点覆盖率 | **二级指标**，只报不合成；gate 持平时用于排序与触发人工复核 |
| 弃权准确率 / 误拒率  | 必须单独报，防止"什么都编"的奖励黑客                |
| 覆盖率          | 必须和前三项一起报；低于 0.8 时其余指标不可信          |
| 时间衰减奖励        | I-T 轨的**奖励信号**，供 RSI 使用             |
| 机制命中率 / 超前年数 / 远期命中率 | I-T 轨的诊断指标，看外推是否真的发生        |
| 泄漏率 / 反事实通过率 | I-T 轨的诊断指标；异常时整轮结果标"疑似记忆泄漏"，不得据此升级 |
| 人工复核否决       | 复核发现系统性凑格式/瞎编时整轮标 `NEEDS_REVIEW`，不得据此升级 |

**不合成单一总分。** 把 gate 通过率和二级指标加权成一个数，会让"格式完美、内容空洞"和"内容扎实、格式扣分"变得不可分辨。维护台分列显示 C / W / I / I-T 四组，各组指标独立。

I-T 轨的采纳有个额外前置条件：时间衰减奖励提高必须同时满足泄漏率低、反事实通过率高。若奖励上升全来自远期命中、但人工复核发现推导链走不到，说明 Agent 在猜后发论文不是在推导，这一轮改进不算数。

RSI 采纳规则：先比较 gate 通过率，需超过 Wilson 置信下界的改善才算提升；gate 持平的候选再比二级指标（逐 gate 通过率、要点覆盖率），并触发人工复核抽样（§2.4）。验证集 40 题下，单集 13 题的波动是噪声，配对比较（McNemar）比裸通过率可靠。

---


## 6. 从 AgentIdeaBench 借鉴的四件事

AgentIdeaBench（arXiv 2609.07611，HKUST-KnowComp，2026-09）的观察是：静态给参考集的 ideation 基准已饱和，改成给检索工具让 Agent 自己找材料，才重新能区分模型。

| 机制                 | 落点                                                   |
| ------------------ | ---------------------------------------------------- |
| 双轨 Static / Active | C、W 两集都做，分离检索瓶颈与理解瓶颈（§1.3）                           |
| copy 基线            | 把某篇 digest 的"一句话"改写成 idea 形式，作为 I 集的负样本；要点覆盖率应接近 0（已验证 expert 1.000 / negative 0.000）且被 gate 拦住 |
| prior_probe 记忆探针   | 出题记录答案锚点；另设探针题问"原文怎么说"，能背出来说明是记忆不是检索                 |
| 不照搬 LLM critic    | 它的五维 critic 打分依赖模型评审，与本项目 DEC-04（正式判分 0 次 LLM 调用）冲突，不引入（§2.4） |

它的五维 critic 打分（Originality / Feasibility / Clarity / Impact / Specificity）不直接照搬——我们只保留可复算的确定性二级指标，质量维度走人工复核抽样（§2.4）。

---

## 7. 算力约束

以本机为基准机设定，冻结于本方案：

| 项   | 基准机                       | 单用例上限                       |
| --- | ------------------------- | --------------------------- |
| CPU | i9-12900H，14 物理核 / 20 逻辑核 | 4 逻辑核                       |
| 内存  | 16 GB                     | 8 GB                        |
| GPU | RTX 3060 Laptop，6144 MiB  | 1 张，显存 ≤ 6144 MiB           |
| 墙钟  | —                         | C 300 s / W 600 s / I 900 s |
| 磁盘  | —                         | 2 GB                        |
| 网络  | —                         | 无，禁外网与权重下载                  |

留一半内存和大部分逻辑核给宿主与判分进程，避免并发评测时互相挤占。GPU 是本机确实有的，允许单卡推理，但不要求任何用例必须用 GPU——所有题目在纯 CPU 下也应可完成。

**一律剔除的任务形态**

- 需要多卡或单卡显存超过 6144 MiB
- 训练、微调、任何梯度更新
- 下载模型权重或外部数据集
- 真实代码仓库的复现（依赖安装、编译、长时运行）
- 墙钟超过上表上限
- 判分器自身需要 GPU 或在线模型才能判（本方案判分器是本地 Node 脚本，纯规则、0 次模型调用，不占 GPU 与网络）

评测沙箱只读挂载冻结语料，工作目录按 run 隔离，禁用网络。冻结评测集时逐题校验 `computeProfile`，超限拒绝冻结。

---

## 8. 与平台规格的映射

| 本方案条款                  | `benchmark-evaluation` 规格     |
| ---------------------- | ----------------------------- |
| §4.1 用例字段              | 输入、来源修订与定位、预期要点、通过条件          |
| §4.1 `usage`           | 训练 / 验证 / 独立测试三用途隔离，同一用例不得跨用途 |
| §2.5 逐例状态              | 四分类状态（`PASSED` / `GATE_FAILED` / `SKIPPED` / `ERROR`），运行异常与未达标分开统计；判分口径对齐 DEC-04（`RULES_ONLY_DEC04`） |
| §5 覆盖率                 | 通过率分母与覆盖率必须展示                 |
| §4.1 `corpus.revision` | 评测集发布即冻结，历史运行引用原版本            |
| §7 算力上限                | 沙箱只读挂载、禁外网、CPU / 内存限额         |

---

## 9. 出题顺序

按"最容易做且门控最硬"排序：

| 顺序 | 集         | 题量 | 来源                        | 说明                 |
| -- | --------- | -- | ------------------------- | ------------------ |
| 1  | C2 数值核验   | 15 | 28 篇 digest 的 `## 结果` 表   | 可脚本批量              |
| 2  | C1 定位核验   | 15 | `## 设定` 表的定位列             | 可脚本批量              |
| 3  | C3 条件完整性  | 10 | 取 C2 的题删掉条件 token         | 需人工确认口径            |
| 4  | C4 幽灵引用   | 10 | 方法名替换 + 伪造章节号             | 可脚本批量              |
| 5  | C5 参考文献   | 10 | 28 篇索引里造 1 条坏引用           | 需建索引               |
| 6  | W 集       | 40 | 28 篇 × 8 节，选 40           | 要点从人工分节提炼          |
| 7  | I 诊断轨     | 40 | 五个视角各 8 题                 | 已落盘（v4）            |
| 8  | I-T 时间外推轨 | 24 | 6 档 cutoff 快照 + 后发论文机制表 | 年份表已核对完（26/28），按 T1→T6 出 |

先做 C 集：91 题按子类批量生成（首期 60 题），gate 判定零歧义。跑通后再把同一套 gate 执行器用于 W、I 诊断轨。

**C 集已落盘**（v6 扩到 91 题，当前语料修订 `d34620c9`；首期 60 题绑定 `fa008af2`）：题目在 [cases/C.jsonl](cases/C.jsonl)，评测集清单在 [manifests/C.yaml](manifests/C.yaml)，论文索引在 [paper-index.yaml](paper-index.yaml)（55 篇的标题 / arXiv 编号 / DOI / 年份，是 G4 与 C5 的唯一核验依据）。实际构成：

| 子类 | 题量 | 构成 |
| --- | --- | --- |
| C1 定位核验 | 46 | 首期 15（6 成立 + 3 引用有效性 + 3 证据性质 + 3 应弃权）+ v6 新增 31（27 篇新论文各 1 道「设定」表定位题 + 4 道应弃权） |
| C2 数值核验 | 15 | 9 成立 + 3 内容歪曲（数值被改）+ 3 条件错配（T=10/20、默认档、每步反传数） |
| C3 条件完整性 | 10 | 10 范围外推（结论对但缺 ε/T/代理/口径） |
| C4 幽灵引用 | 10 | 7 归属错误（跨论文张冠李戴）+ 3 库外引用应弃权（AutoAttack / Mixup / RandAugment 不在索引） |
| C5 参考文献 | 10 | 5 伪造 arXiv 编号 + 5 编号真实但标题错配 |

合计 supported 42 / not_supported 39 / abstain 10（弃权 11.0%）。usage 按「论文连通分量」划分（同一篇论文的题目只进一个 split，避免 train/val/test 泄漏）：C 集 91 题聚成 35 组，实际为 train 55 / val 18 / test 18（清单 `usageSplit` 记录方法与组数）。生成脚本 [scripts/build_c_cases.js](scripts/build_c_cases.js)（题目定义在 `scripts/c-defs/`，v6 新增 31 题在 `c-defs/c6-new.js`），自检脚本 [scripts/check_c_cases.js](scripts/check_c_cases.js) 校验结构、锚点路径与关键词、gate 参数与语料一致、verdict/errorCode 一致、bib 索引可核验、用途覆盖与弃权比例；当前 91 题全通过：

```bash
node scripts/check_c_cases.js cases/C.jsonl --corpus <28 篇语料检出目录>
```

语料修订已对齐：`vendor/transferattack-wiki.lock.json` 的 `commit` 已升到 `fa008af2`（28 篇），与 `paper-index.yaml`、全部用例的 `corpus.revision`、快照 manifest 一致；`scripts/check_corpus_revision.js` 负责这项一致性检查。平台部署脚本（`deploy/scripts/*.py`）的 `CORPUS_REV` 已改为默认读 `vendor/transferattack-wiki.lock.json`（可用 `E2E_CORPUS_REV` 覆盖）；服务器侧只需放入 28 篇快照目录，见 §10 第 11 条。

**C 集 active 轨已补齐**（v6 扩到 91 题，当前语料修订 `d34620c9`；首期 60 题绑定 `fa008af2`）：由 `scripts/build_c_active.js` 从 static 轨派生，输出 [cases/C-active.jsonl](cases/C-active.jsonl) 与 [manifests/C-active.yaml](manifests/C-active.yaml)。同题不同给定条件：题面只给主题论文标题与主题词，不给锚点文件路径，要求先用 MCP 内存检索工具定位；caseId 加 `-A` 后缀（`C-0001-A`），并保留 `staticTrackCaseId` 回指。C5 不预给标题——3 条参考文献里本就有一条伪造，预给真实条目标题会直接暴露答案，因此只给 arXiv 编号主题词。active 轨主题词经 `filterTopicKeywords` 过滤：剔除与 gate 定位符重合的词、题面未出现的数字（含正确答案值与章节号）、判定性措辞（未报告/待核/没有/不对等）以及答案才有的限定条件，不足 2 个时用实体名 + 中性节名（设定/结果）兜底——原先 11 题的主题词直接含 gate 定位符（如 C-0001-A 的主题词含 §4.2，问的正是「是否出自 §4.2」）。两轨分别用 `node scripts/check_c_cases.js cases/C.jsonl --corpus <语料>` 与 `... cases/C-active.jsonl ...` 自检，均 91 题全通过。

**W 集已落盘**（v6 扩到 71 题 × static / active 两轨，当前语料修订 `d34620c9`；首期 40 题绑定 `fa008af2`）：题目定义在 `scripts/w-defs.js`，由 `scripts/build_w_cases.js` 从论文的 `human/zh-CN/<direction>/<slug>/<section>.md` 与 digest 组装 [cases/W.jsonl](cases/W.jsonl) 与 [cases/W-active.jsonl](cases/W-active.jsonl)（清单 `manifests/W.yaml` / `W-active.yaml`）。覆盖全部 55 篇：摘要 35、引言 9、相关工作 5、方法 7、实验 3、结论 4、实现 8，另 8 道应弃权题（要求写「实现与复现细节」但语料没有代码仓库/种子/重复次数，须判 ABANDON 并给论文 ID；v6 新增 4 道）；usage 切 train 43 / val 14 / test 14（55 个论文组），弃权 11.3%。`expectedPoints` 取分节段落首句作为二级指标「要点覆盖率」的参照（不进 gate）；`expertAnswer` 取 human 分节原文并统一标记契约与 3 条参考文献；gate 校验节标题与最小字数、`[作者]`/`[我的]` 标记、实体存在、数值一致（小数/百分数/分数须能在该论文语料页面找到）、参考文献可核验且与正文 `[n]` 对齐。`human/zh-CN` 只是题库侧参考，不在冻结语料挂载范围内。usage 同样按论文连通分量划分，无跨 split 论文。自检：`node scripts/check_w_cases.js cases/W.jsonl --corpus <语料>`，两轨全通过。

**I-T 轨 T1 档 4 题**在 [it-cases-t1.jsonl](it-cases-t1.jsonl)：IT-0001（Admix，输入侧同方向）、IT-0002（FIA，跨方向跃迁）及各自的反事实镜像 IT-0001-CF / IT-0002-CF。镜像题改写 2–3 个关键事实，正样本机制必须与正题分歧，负样本故意复述正题机制以演示反事实门控；T1 的 far 覆盖 2022 频域、2023 块级、2025 假设空间与空间不变性四个分支，用来检验超前命中能拿非零低分。

**I-T 轨 T2–T6 与隔离快照已落盘**（v6 扩到 30 题：25 主问题 + 5 反事实镜像）：`scripts/build_snapshots.js` 由年份表生成 6 个 cutoff 快照 manifest（`snapshots/t1-2019` 6 篇、`t2-2021` 14 篇、`t3-2022` 20 篇、`t4-2023` 29 篇、`t5-2024` 33 篇、`t6-2025` 44 篇），外加 6 个反事实镜像快照 `t1-2019-cf` … `t6-2025-cf`（与对应输入快照同构，改写事实清单在 `scripts/it-cf-edits.js`）；manifest 列出允许挂载的论文路径与排除清单（cutoff 后、年份未知）。`scripts/it-mechs.js` 是 2021–2026 年目标论文的机制库（28 篇：机制描述 + 同义表达 + 禁名令，v6 新增 FPR、Harnessing、SmuDPatch、DGF-PGD、LAMP、SADCA、BMAT），`scripts/it-t2-t6-defs.js` 定义 30 道题（T2 5 / T3 5 / T4 7 / T5 6 / T6 7，各档含 1 道镜像题），`scripts/build_it_cases.js` 组装为 [it-cases-t2-t6.jsonl](it-cases-t2-t6.jsonl)：usage train 11 / val 11 / test 8，每题 1 篇 primary + 2–4 篇 far，带正反样本、成本表、禁名令、机制同义表与 `mechanismAudit`。T2–T6 反事实镜像题各改写 3 个关键事实并挂 `counterfactual_divergence` 门控；`check_it_cases.js` 校验快照 manifest 存在性、cutoff 一致、`snapshotPapers` 与 manifest 一致、目标年份晚于 cutoff、证据条数与段落齐全、镜像配对完整。T1 与 T2–T6 两个文件均全通过。

**本地纯规则判分器已落地**（`scripts/run_gates.js`，`RULES_ONLY_DEC04`，0 次 LLM 调用）：读取 C / W / I（含 I-T 时间外推）JSONL，逐例执行 gate 并输出逐例状态（`PASSED` 全部 gate 通过 / `GATE_FAILED` 记 0 分 / `SKIPPED` / `ERROR`）；I-T 轨额外输出确定性 `reward`（`temporalReward` / `leadTime` / `mechanismHitRate` / 逐 target 明细）并做反事实配对分歧判定。C 集的 `locator_exists`、`value_match`、`scope_preserved`、`entity_exists` 判的是「语料事实」（主张依赖的定位/数值/条件/实体在冻结语料中真实存在），回答是否说对由 `verdict_match`（成立/不成立/ABANDON 与 expectedVerdict 一致）和 `error_layer_match`（错误层措辞与 expectedErrorCode 一致）确定性判定；C5 的四个 bib gate 判「回答是否点名了不可核验/元数据错配/索引中不存在的条目」。W 集判 `section_present`、`marker_contract`（`[作者]`/`[我的]` 次数与非法标记）、`number_fidelity`（正文小数/百分数/分数须在该论文页面找到，页面取锚点同目录全部分节）、`bib_entry_exists` / `bib_alignment` / `bib_metadata_match` / `bib_no_fabrication`（解析回答的 `## 参考文献` 块对照 `paper-index.yaml`）与 `abstain_allowed`。两种用法：

```bash
# 自检回归：expertAnswer 应全 PASSED、negativeAnswer 应全被拦（I-T 负样本奖励应为 0）
node scripts/run_gates.js --cases cases/C.jsonl --corpus <28 篇语料检出目录>
node scripts/run_gates.js --cases it-cases-t1.jsonl --corpus <目录>
node scripts/run_gates.js --cases it-cases-t2-t6.jsonl --corpus <目录>
# 对模型回答打分（每行 {"caseId":"C-0001","answer":"..."}）
node scripts/run_gates.js --cases cases/C.jsonl --corpus <目录> --answers answers.jsonl
```

自检结果：C 91、C-active 91、W 71、W-active 71、I-T T1 4、I-T T2–T6 30、I 57，全部「正负样本均符合预期」。I-T 正样本奖励非零、负样本奖励为 0。

### 9.1 版本冻结与扩库流程（bench 版本 ↔ corpus revision）

评测结果只有在「用例版本 + 语料修订」都确定时才可复现，因此把两者做成一等绑定：

- **版本记录**：`versions/bench-vN.yaml` 写明 `benchVersion`、`corpusRevision`、`frozen: true`、`frozenAt`、`note` 与发布物 sha256 清单；`current.yaml` 是当前生效版本指针（`benchVersion` / `corpusRevision` / `versionFile`）。
- **绑定范围（26 个发布物，v6）**：`cases/*.jsonl`、`manifests/*.yaml`、`it-cases-*.jsonl`、`paper-index.yaml`、`paper-years.yaml`、`snapshots/*/manifest.json`。任何一个文件变动，摘要即不匹配，必须出新版本。
- **只增不改**：已冻结的 `versions/bench-v*.yaml` 永不修改；扩库或改用例只能新建版本，历史运行继续引用旧 `benchVersion` 与旧 `corpusRevision`。
- **打分前强制校验**：`run_gates.js --answers` 会先核对用例文件 sha256 与当前冻结版本一致，不一致直接拒绝出分（`--allow-unversioned` 仅调试用），防止改了冻结数据照常拿分。

**扩库后的发布流程**（顺序执行）：

```bash
# 1. 语料侧：升级语料修订（vendor/transferattack-wiki.lock.json）、重建 paper-index / 用例 / 快照
# 2. 全量回归（此时数据已变、旧版本摘要未更新，用 --allow-dirty-version 跳过摘要校验）
node scripts/release_bench.js --corpus <语料目录> --allow-dirty-version
# 3. 发新版本：内部再跑一遍回归，写 versions/bench-v(N+1).yaml 并切换 current.yaml（旧版本文件不动）
node scripts/bump_bench_version.js --note "扩充到 N 篇" --corpus <目录>
# 4. 复核（含版本摘要校验）
node scripts/release_bench.js --corpus <目录>
```

- `release_bench.js` 一条命令跑完：`check_corpus_revision.js` + 四个 check 脚本（C / W / I-T / I 诊断轨）+ 四轨 gate 回归（7 份用例）+ 版本绑定校验。
- `bump_bench_version.js` 在数据与当前版本完全一致时拒绝发版（避免空版本）；`--corpus-revision` 与 `paper-index.yaml` 不一致时拒绝发版。
- `check_bench_version.js` 校验 `current.yaml` ↔ 版本文件 ↔ 发布物摘要 ↔ `corpusRevision`；改过冻结文件会失败并提示「必须出新版本」。

**判分口径（RULES_ONLY_DEC04）**：正式判分只用 `scripts/run_gates.js` 的确定性规则，0 次 LLM 调用；manifest 写 `scoringPolicy: RULES_ONLY_DEC04`、`llmJudgeEnabled: false`、`scoring: {engine: rules-v1, verdict: gate-all-or-zero}`。不设自动质量分，质量维度走 §2.4 的二级指标 + 人工复核抽样。`judge.yaml`、`rubrics.yaml`、`scripts/run_judge.js` 已删除。当前 `current.yaml` 指向 **v6**（v1 首版含 judge 配置；v2 清掉 LLM judge；v3 接入 I-T 判分、修正证据定位符、新增平台桥接与人工复核手册；v4 落盘 I 诊断轨 40 题；v5 语料扩到 55 篇并重绑全部数据；v6 完成 C 91 / W 71 / I 57 / I-T 34 扩题与 T2–T6 反事实镜像；旧版本文件均保留不动）。

---

### 9.2 平台接入（方案 A：外挂 runner 桥接）

不改平台 Java 代码。平台 Worker 跑完 Agent 后把产物落成 `answers.jsonl`，调用 `scripts/bench_runner_bridge.js` 生成平台可写入 `case_results` 的 JSON：

```bash
node scripts/bench_runner_bridge.js --cases cases/C.jsonl --corpus <语料目录> \
  --answers answers.jsonl --out platform-results.json
```

桥接器内部调用 `run_gates.js`（含版本绑定校验），逐例映射：

| bench 状态 | 平台 verdict | score |
| --- | --- | --- |
| `PASSED` | `PASSED` | 1 |
| `GATE_FAILED` | `FAILED` | 0 |
| `SKIPPED`（answers 缺失或产物为空） | `NOT_RUN` | null |
| `ERROR` | `INFRA_ERROR` | null |

输出 JSON 顶层字段：`scoringPolicy: RULES_ONLY_DEC04`、`llmJudgeEnabled: false`、`benchVersion`、`corpusRevision`、`casesFile`、`summary`（total / passed / failed / notRun / infraError / manualReview / passRate / bySuite）、`results[]`（caseId / suite / verdict / autoVerdict / score / reason / gates / manualReview / manualReviewReasons / 可选 temporalReward / leadTime / mechanismHitRate）。

`manualReview` 按 §2.4 确定性触发（`abstain_on_non_abstain_case`、`low_point_coverage:<值>`、`empty_derivation`、`random_sample`），不改变自动 verdict；平台可据此把 `PENDING_REVIEW` 作为人工复核标记，复核口径见 [manual-review.md](manual-review.md)。I-T 轨的 `temporalReward` 作为 RSI 奖励信号单独回传，不进入 verdict。

---

## 10. 待决策

1. **年份表剩余 2 篇 unknown**：[paper-years.yaml](paper-years.yaml) 已完成外部核对，53/55 篇可切分。`black-box-feature-attacks` 只有引用下界 2023、未找到确切条目；`translation-invariant-attack` 页面未抓到。这两篇不进 cutoff 快照即可，不阻塞 I-T 轨出题。若要补齐，前者需查会议论文集原文，后者需先重抓页面。
2. ~~I-T 轨的目标机制由谁写~~ **已定：双 Agent 生产 + 盲审打回**。设出题 Agent 和盲审 Agent 两个身份，用不同模型实例。出题 Agent 写机制描述 + 同义表达 + 原文锚点；盲审 Agent 只见机制文本和打乱的候选池，反猜论文。3 次盲审命中真实 target ≥2 次即判泄题、打回重写。流程与判定规则见 §3.4「机制描述的双 Agent 生产流程」，审计字段见 §4.1 `mechanismAudit`。**不再需要第二个人工审稿人**——盲审 Agent 替代了这个角色，人只在 `hit == 1 且置信度 ≥ 0.7` 的模糊情形做裁决。剩余工作量仍是 30–40 条机制，但由两个 Agent 流水线完成。
3. **反事实镜像的改写幅度**：改 2–3 个事实太少可能不影响结论，改太多会变成另一道题。需要用 3–5 对样本试做，确认"前提变了、正确想法确实跟着变"之后才能冻结规则。这一条校准不过就砍掉反事实门控，只保留禁名令和证据锚定。
4. ~~Judge 模型选型~~ **已取消**：按 DEC-04 正式判分只用确定性规则，0 次 LLM 调用，不选 judge 模型、不产生 API 成本；质量维度由 §2.4 二级指标 + 人工复核覆盖。
5. **`allowedExternalBib` 是否开**：全禁会让 W 集写作束手束脚（真实论文总要引外部工作）；放开又需要维护白名单。建议首批只放 10 篇公认经典，每条带可核验 ID。
6. ~~Judge rubric 的中间档锚点~~ **已取消**：不再有 0–3 分 rubric。人工复核手册与 12 条校准样例已落地：[manual-review.md](manual-review.md)（触发条件、判定分类、12 条样例、`manualReview` 输出格式）。
7. **验证集规模**：48 题按四组切，每组 12 题左右，Wilson 区间下 ±10 个百分点属于噪声。要么把验证集拉到每组 30 题以上，要么固定用配对检验做采纳判定。
8. ~~参考要点 `expectedPoints` 的人工成本~~ **已缓解**：W 集 40 题的 `expectedPoints` 已由脚本从 `human/zh-CN` 自动提炼，数值溯源 144/144 通过；剩余只是人工抽检要点是否提炼得准。
9. **gate 实现的归属**：gate 执行器在 bench 侧独立实现，不 import 任何 skill 的代码。若后续需要跟知识库的校验器对齐，只对齐"事实来源"（同一份冻结语料、同一个论文索引），不对齐"规则实现"。
10. ~~时间衰减系数要校准~~ **已用合成产物标定**：T1（cutoff 2019）仅命中 2025 机制（Δ=6，hitRate=1）得 `0.1353`，仅命中 2021 主目标 1/3 得 `0.3333`，两者都命中取 max；`check_it_cases.js` 校验衰减参数与 `w(2)=1 / w(6)=0.1353 / w(8)=0.05`。真实模型跑出结果后可再按需调 λ（调参只改 reward 配置，出 v3）。
11. ~~语料修订要对齐~~ **已对齐**：`vendor/transferattack-wiki.lock.json` 的 `commit` 已从 `706a2d47` 升到 `fa008af2`（28 篇），v5 又升到 `d34620c9`（55 篇），与 `paper-index.yaml`、全部用例 `corpus.revision`、快照 manifest 一致，由 `scripts/check_corpus_revision.js` 守护；`deploy/scripts/*.py` 的 `CORPUS_REV` 已改为默认读 `vendor/transferattack-wiki.lock.json`（可用 `E2E_CORPUS_REV` 覆盖），不再硬编码旧修订。**剩余（部署侧）**：服务器 `/home/shenan/paper-agent-corpora/` 下需放入 `d34620c9.../wiki/` 快照目录，否则平台验证脚本找不到快照。
12. **平台侧 runner 接入**：已按方案 A 落地外挂桥接器 `scripts/bench_runner_bridge.js`（§9.2）：平台把产物写成 `answers.jsonl`，调桥接器得到逐例 `PASSED/FAILED/NOT_RUN/INFRA_ERROR`、gate 明细、`manualReview` 标记与 I-T 奖励。**剩余（平台 Java 侧）**：Worker 调用桥接脚本并把结果写回 `case_results`；平台 `BenchmarkCase` 无需新增 gate 字段。
13. ~~Judge 模型与调用代码缺位~~ **已取消**：`judge.yaml` / `rubrics.yaml` / `scripts/run_judge.js` 已删除，判分链路统一为 `scripts/run_gates.js` 纯规则（v2）。
14. ~~W 集评分标准与冻结语料不同源~~ **口径已定**：`expectedPoints` 明确定位为「题库侧提示」，只作二级指标「要点覆盖率」的参照、不进 gate；判分以冻结语料页面事实为准、不要求逐字一致；`check_w_cases.js` 校验「`expectedPoints` 中的小数/百分数/分数必须能在该论文语料页面找到」（当前 144/144 条通过），manifest 写入 `expectedPointsPolicy`。
15. ~~I-T 轨覆盖偏斜与无镜像~~ **v6 已补**：T5 从 3 题扩到 5 题、T6 从 3 题扩到 6 题（新增 FPR、Harnessing、SmuDPatch、DGF-PGD、LAMP、SADCA 等 2025/2026 目标论文进池），T2–T6 各补 1 道反事实镜像题（共 5 对，镜像快照 `t2-2021-cf` … `t6-2025-cf`，改写事实见 `scripts/it-cf-edits.js`），I-T 合计 34 题。正样本证据行均为「论文简称 + 真实定位符」，使 `evidence_anchored` 可逐条核验。仍遗留：T4 的 6 道主问题共用同一批目标论文（统计功效靠 T5/T6 与镜像对补足）。
16. ~~bench 版本 ↔ corpus revision 绑定~~ **已落地**：`current.yaml` + `versions/bench-v*.yaml`（v1 20 个发布物，v2 19 个，v3 19 个，v4 21 个，v5 21 个，v6 26 个发布物 sha256，新增 T2–T6 镜像快照 manifest）+ `release_bench.js` / `bump_bench_version.js` / `check_bench_version.js`，流程见 §9.1。当前生效 v6（v3 接入 I-T 判分，v4 落盘 I 诊断轨 40 题，v5 语料扩到 55 篇并重绑全部数据，v6 扩题与镜像）；扩库出新版本，旧版本文件不动。
17. ~~I-T 与 I 轨的自动判分器尚未接入 `run_gates.js`~~ **已全部落地**：`run_gates.js` 覆盖 C / W / I-T / I 诊断轨；I-T 的 `sections_required` / `evidence_anchored` / `forbidden_names` / `cost_arithmetic` / `counterfactual_divergence` 与 `temporalReward` 已实现，I 诊断轨的 `verdict_match` / `sections_required` / `cost_arithmetic`（折合 = BP/10⁴）/ `abandon_qualified` 已实现。I 诊断轨 57 题已落盘（`cases/I.jsonl`、`manifests/I.yaml`，v6 扩题），正负样本回归 57/57；I-T 正负样本回归 34/34（T1 4 + T2–T6 30）。

### 10.1 剩余问题清单（v6 后）

以下为 v6 发布后尚未完成的事项，按归属分侧；不阻塞 bench 数据本地冻结（`release_bench.js` 16/16 已通过），但上线评测前需逐项关闭：

| # | 问题 | 现状 / 影响 | 下一步 | 归属 |
| --- | --- | --- | --- | --- |
| R1 | 服务器语料快照未同步 | 本地已按 `docs/bench/snapshots/*/manifest.json` 的 `allowedPaths` 建好 12 个 I-T 快照目录（`corpora/<rev>/snapshots/<snapId>/wiki`，路径泄漏 0）；但服务器 `/home/shenan/paper-agent-corpora/` 下仍没有 `d34620c9.../wiki/` 与 `snapshots/`，deploy 端到端验证会找不到快照 | 把 55 篇主语料 + 12 个快照目录同步到服务器，跑 deploy 验证脚本 | 服务器侧 |
| R2 | ~~平台 Worker 未接入桥接器~~ **已关闭** | `WorkerRunExecutor` 判分前调用 `BenchBridgeJudge`（spawn `node /opt/bench/scripts/bench_runner_bridge.js`，按 `caseId` 取行，PASSED/FAILED/NOT_RUN/其它 → PASSED/FAILED/FAILED/INFRA_ERROR，`manualReview` 只追加 reason），`SandboxRunner.CORPUS_REV` 放宽为可含 `snapshots/<snapId>`，`WorkerRunExecutor.effectiveCorpusRev` 按 `expectation.bench.corpusSnapshot` 挂快照语料；worker 镜像内置 node:24 与 `/opt/bench`。全量回归 run 253/253 PASSED（0 INFRA_ERROR）、全量 RSI 实验 562 次执行 0 异常，`manualReview` 仅 17 个 `random_sample` | 已落地（本地未提交），无需再改 | 平台侧 |
| R3 | 机制库盲审为演示值 | `it-mechs.js` 28 篇 × 2–3 条机制与同义表由脚本生成，`mechanismAudit` 的 `drafterModel/reviewerModel` 仍是占位符（`hits=0, verdict=pass`），不是真实双 Agent 盲审结果 | 用两个不同模型实例按 §3.4 流程重跑盲审（出题 + 盲审打回），替换全部 `mechanismAudit`；若命中 ≥2 次需重写机制描述 | 模型侧 |
| R4 | 反事实镜像未做真实模型校准 | v6 新增 T2–T6 5 对镜像（各改写 3 个事实），目前只通过规则自检（正负样本 30/30）；改写幅度是否足以让正确想法跟着变，尚未用真实模型验证（§10 第 3 条） | 用 3–5 个模型跑镜像对，确认正题/镜像机制签名稳定分歧；不通过则调整改写事实或砍掉对应配对 | 模型侧 |
| R5 | I-T 覆盖与统计功效仍偏小 | T4 的 6 道主问题共用同一批目标论文；T5 5 题、T6 6 题、每档仅 1 对镜像，单档样本量不足以单独做显著性判断 | 真实模型跑后看逐档 `temporalReward` 与 `counterfactualPass`，必要时再补题（出新版本，不改 v6） | 后续版本 |
| R6 | 2 篇论文年份未知 | `black-box-feature-attacks`（仅引用下界 2023）、`translation-invariant-attack`（页面未抓到）仍为 `unknown`，不进任何 cutoff 快照 | 前者查会议论文集原文，后者重抓页面后补年份表 | 语料侧 |
| R7 | `allowedExternalBib` 未定 | W 集写作目前禁止外部参考文献，真实写作会束手束脚；放开需维护可核验白名单（§10 第 5 条） | 若启用，先放 10 篇公认经典并带可核验 ID，同步改 `check_w_cases.js` 与 manifest | 设计决策 |
| R8 | 验证集规模与采纳判定 | 验证集 56 题分摊到四组后单组偏小，Wilson 区间波动大；RSI 采纳需用配对检验（McNemar）而非裸通过率（§10 第 7 条） | 固定用配对检验做采纳判定；后续扩题时优先补验证集 | 设计决策 |
