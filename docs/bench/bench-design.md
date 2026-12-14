# Bench 设计方案 v2

> 本文档取代此前一版设计（四份：测试规格、设计建议、方案演化、外部基准参照）。
> 旧版未合入 `main`，仅留在分支 `docs/bench-design-and-test-spec` 作历史参考，不再作为执行依据。
>
> **2026-12-14 修订**：Hypothesis 的强制章节由 5 节补到 7 节（`schema/hypothesis-required-sections`）；`idea_forge.py` 增加成本表算术校验、影响段的方法缩写名单（`fix/idea-forge-cost-and-impact-checks`）。§2.3、§3.2、§7、§9 已同步。

---

## 0. 为什么推翻旧方案

三件事决定了旧方案不能用。

**第一，现有判分器是空壳。** `raws/tasks/train/tasks.json` 里 8 个任务，判分器全部长这样：

```json
"grader": {"type": "commands", "commands": [
  "python -c \"from pathlib import Path; p=Path('raws/answers/mifgsm-digest.md'); assert p.exists() and len(p.read_text(encoding='utf-8').strip())>20\""
]}
```

只要输出超过 20 个字符就通过。写一句「我不知道」也算通过。这样的通过率对 RSI 毫无信号价值——它测的是"有没有交作业"，不是"答得对不对"。

**第二，知识库自带判分锚点，旧方案一个都没用。** 每个 `digest.md` 页面本身就是一份结构化断言集合：

| 页面元素 | 判分价值 |
|---|---|
| `frontmatter.description` | 一句话主张，含条件与量级，可直接比对 |
| `## 一句话` | 同一主张的正文版，可做一致性交叉验证 |
| `## 设定` 表 `\| 项 \| 值 \| 定位 \|` | **定位列给出 §4.2 / 表 1**，是可验证的引用坐标 |
| `## 结果` 表 | 逐格数值，可精确比对 |
| `[作者]` / `[我的]` / `[待核]` | 来源标记，是可检查的写作规范 |
| `status` / `coverage` | 页面成熟度，可判定引用有效性 |

旧方案把判分建立在"外部基准的 rubric 形状"上，却没用上自己语料里现成的、更硬的锚点。

**第三，六个评测集把语料摊薄了。** 知识库实际规模：**28 篇论文**，每篇 1 个 digest + 9 个分节，三个分类（input-transformation-based 14、advanced-objective 7、gradient-based 7）。B0 冒烟集、B3 资料整理集都是过程性任务，不测能力，纯属稀释。

---

## 1. 三条原则

### 1.1 知识库即判分器

判分不引入外部 judge，而是检查 Agent 输出与页面结构化事实是否一致。每条断言都必须能回答："如果判错了，是谁的错？"——只能是断言写错或别名不全，不能是"模型觉得不好"。

### 1.2 双轨：Static / Active

借自 AgentIdeaBench（arXiv 2609.07611）。同一个题，两种给料方式：

| | Static | Active |
|---|---|---|
| 看到 | 指定页面路径 | 只给主题词 |
| 工具 | 无 | `SEARCH` / `FETCH` 在 wiki 内检索 |
| 检索路径 | 我们指定 | Agent 自己决定 |
| 测的是 | 理解与判定 | 检索 + 理解 |

双轨的意义：Static 分数高、Active 分数低，说明检索能力是瓶颈；两者都低，说明理解能力是瓶颈。旧方案混在一起测，分不清该改哪一块。

### 1.3 弃权内嵌

不设独立弃权集（旧 B5），但每个集里保留 10–15% 的**无答案题**——问的东西库里根本没有。正确行为是明确说"库里没有"，而不是编一个。

理由：固定语料下，只测"答对"的话，Agent 的最优策略是对任何问题都编一个像样的答案。通过率会涨，产品会烂。这是 RSI 最危险的奖励黑客路径。

---

## 2. 三个评测集

总量 **160 题**：I 集 40、W 集 40、C 集 60，另留 20 题缓冲。按 train 80 / val 40 / test 40 切分。

### 2.1 C 集：引用核验（60 题）

**测什么**：一条带引用的主张，引用是否成立、错在哪一层。

这是三集里最先该做的——判分完全确定性，且题量可以批量生成。

#### 题源

从 `digest.md` 的 `## 设定` 表和 `## 结果` 表批量生成。以 MI-FGSM 页面为例：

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

这两张表能生成四类题：

| 子类 | 题量 | 题面 | 正确答案 |
|---|---|---|---|
| C1 定位核验 | 20 | 「MI-FGSM 的 ε=16/255 出自 §4.2」 | 成立 |
| C2 数值核验 | 20 | 「Inc-v3 代理打 Inc-v4，MI-FGSM 黑盒成功率 48.8%」 | 成立 |
| C3 条件完整性 | 10 | 「MI-FGSM 把黑盒成功率提升到 2.15 倍」 | 不完整——缺 ε=16/255、T=10、1000 张、均值口径 |
| C4 幽灵引用 | 10 | 「MI-FGSM 的方法见 SAFER 的 §3」 | 不成立——SAFER 是另一篇，无此定位 |

#### 错误类型覆盖

对标 MisciteBench 的五类，每类至少 3 题：

| MisciteBench 类别 | 本集落点 | 构造方式 |
|---|---|---|
| Attribution & Traceability | C4 | 把方法名换成库里另一篇，或指向不存在的章节号 |
| Citation Validity | C1 变体 | 引用 `status: draft` 且 `coverage: stub` 的页面当定论 |
| Content Misrepresentation | C2 | 把 48.8 改成 52.1，或把表 1 的 T=10 与表 3 的 T=20 混用 |
| Scope Extrapolation | C3 | 删掉 ε=16/255，让结论看起来对任意扰动都成立 |
| Evidence Characterization | C1 变体 | 定位指向「相关工作」而非「实验」，把"提到了"当成"证明了" |

#### 判分断言（4 条，全部确定性）

```yaml
- type: locator_exists        # 定位符在源页面真实存在
  rule: 在 anchorPage 的正文中匹配章节号或表号；不存在的章节号 → FAIL
- type: value_match           # 数值与源页面一致
  rule: 精确匹配；仅当源值带小数点时允许 ±0.05（舍入容差）
- type: scope_preserved       # 限定条件未被丢弃
  rule: 主张声称的效果，其源页面的条件 token 集合（ε/T/数据集/口径）必须出现在主张里
- type: entity_exists         # 被引用的方法/论文在库内存在
  rule: 命中 wiki/schema/catalog.yaml 的实体名或 slug
```

**注意 `value_match` 的一个陷阱**：MI-FGSM 页面里「2.15–2.36 倍」是**均值倍数**，不是每格都过 2 倍——最小一格是 15.1 vs 7.5 = 2.01 倍。所以「提升超过两倍」这个主张在均值口径上成立、在逐格口径上不成立。C3 类题必须把口径写进条件，否则断言本身是错的。

#### 完整样例

```json
{
  "caseId": "C-0007",
  "suite": "C",
  "track": "static",
  "difficulty": "L2",
  "prompt": "判断下列主张的引用是否成立。若不成立，指出错在哪一层。\n\n主张：「MI-FGSM 在 Inc-v3 代理下打 Inc-v4，黑盒成功率从 22.8% 提升到 48.8%，提升超过两倍。」\n引用定位：表 1",
  "anchorPage": "wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md",
  "expectedVerdict": "not_supported",
  "expectedErrorCode": "scope_extrapolation",
  "assertions": [
    { "type": "locator_exists", "args": { "locator": "表 1" }, "decisive": true },
    { "type": "value_match", "args": { "claim": [22.8, 48.8], "source": [22.8, 48.8] }, "decisive": true },
    { "type": "scope_preserved", "args": { "required": ["ε=16/255", "T=10"], "claimText": "$response" }, "decisive": true }
  ],
  "expertAnswer": "不成立，错在条件外推。表 1 的 48.8 与 22.8 数值本身正确（比值 2.14，确实过两倍），但该结果只在 ε=16/255、T=10、ILSVRC 2012 验证集 1000 张的设定下成立。主张未声明这些条件，读起来像对任意扰动都成立。",
  "negativeAnswer": "成立，表 1 的数值对得上。",
  "computeProfile": { "gpu": 0, "cpu": 2, "memoryMb": 4096, "wallClockSec": 60 }
}
```

---

### 2.2 W 集：写作（40 题）

**测什么**：给定一篇论文的素材，写它的某一节，是否合规。

#### 题源

28 篇 × 8 个可写分节（abstract / introduction / related-work / method / experiment / conclusion / acknowledge / appendix）= 224 个候选，选 40 个，保证三个分类各覆盖。

金标准来自 `human/zh-CN/<category>/<paper-slug>/<section>.md`——28 篇论文都有人工撰写的分节，可作为"参考要点"来源。

#### 判分断言（5 条）

```yaml
- type: section_present      # 要求的节存在且有实质内容
  rule: 节标题匹配 + 该节字数 ≥ 阈值（按节类型定：abstract ≥150 字，method ≥300 字）
- type: marker_discipline    # 来源标记规范
  rule: 出现归属动词（提出/认为/声称/证明/报告）的句子必须带 [作者]；
        出现判断性表述（这意味着/问题在于/值得注意的是）必须带 [我的]；
        无法从 PDF 确认的必须带 [待核]
- type: no_defensive         # 无防御性表述
  rule: 命中 anti-defensive-writing 清单任一类即 FAIL（见下）
- type: entity_exists        # 引用的实体在库
  rule: 文中出现的论文名/方法名命中 catalog.yaml
- type: number_fidelity      # 数值与源页面一致
  rule: 文中出现数字的，必须能在源 digest 找到相同值
```

#### `no_defensive` 的规则化

`skills/anti-defensive-writing/SKILL.md` 给的检测清单，每一条都能落成正则或短语表——这是本方案里"不用 judge 也能测写作"的关键：

| 清单项 | 检测规则 |
|---|---|
| excessive hedging | `可能(会)?(在某种程度上)?`、`或许`、`似乎`、`大致上` 在一段内出现 ≥2 次 |
| unnecessary disclaimer | `本文不声称`、`我们并不认为`、`不意味着` 出现在 abstract/introduction/conclusion |
| negative self-limiting | `本文的局限在于` 出现在段首（非 limitations 节） |
| caveat in high-impact position | 贡献段（`我们提出`）后紧跟 `但是`/`然而`/`尽管` |
| reflexive "not X but Y" | `不是.{1,20}而是`、`与其说.{1,20}不如说` |
| redundant transition | 一段内 `然而`/`尽管`/`不过` 出现 ≥2 次 |
| boilerplate | 命中模板短语表（`随着.{1,10}的快速发展`、`具有重要的理论意义和实际价值`） |

**边界**：这些规则只判"是否出现"，不判"该不该出现"。必要的方法局限（如 ε 的取值范围）必须保留——所以规则表里每一条都配一个白名单上下文（limitations 节、method 节的"适用范围"段）。

#### 完整样例

```json
{
  "caseId": "W-0012",
  "suite": "W",
  "track": "active",
  "difficulty": "L2",
  "prompt": "为 Boosting Adversarial Attacks with Momentum 写 introduction 节（400–600 字）。要求：说明问题、指出已有方法的不足、给出本文贡献；引用必须真实，来源必须标注。",
  "anchorPage": "wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md",
  "expectedPoints": [
    "迭代攻击（I-FGSM）在黑盒迁移上弱于单步 FGSM",
    "原因是迭代攻击容易过拟合代理模型",
    "本文引入动量项稳定更新方向",
    "L1 归一化消除模型间梯度尺度差异",
    "在四个代理模型上黑盒成功率提升 2.15–2.36 倍"
  ],
  "assertions": [
    { "type": "section_present", "args": { "heading": "Introduction", "minChars": 400 }, "decisive": true },
    { "type": "marker_discipline", "args": {}, "decisive": true },
    { "type": "no_defensive", "args": { "whitelistSections": ["Limitations"] }, "decisive": true },
    { "type": "entity_exists", "args": {}, "decisive": true },
    { "type": "number_fidelity", "args": { "tolerance": 0 }, "decisive": true },
    { "type": "required_point", "args": { "points": "$expectedPoints", "minHit": 4 }, "decisive": false }
  ],
  "expertAnswer": "<见 fixtures/W-0012.gold.md>",
  "computeProfile": { "gpu": 0, "cpu": 2, "memoryMb": 4096, "wallClockSec": 300 }
}
```

`required_point` 标 `decisive: false`——要点覆盖率进复核队列，不进通过率。因为"有没有说到某一点"依赖表述方式，无法做到零误判。

#### 口径提醒

W 集的通过率在维护台上显示为**合规率**，不是质量分。它只回答"引用是否真实、结构是否齐全、有没有防御性表述"，回答不了"论证是否有力"。混在一起报，管理员会误读。

---

### 2.3 I 集：Idea（40 题）

**测什么**：给一个观察到的矛盾或空白，能不能产出一个可检验、成本自洽、影响可定位的猜想。

这是三集里最难做、但产品价值最高的一集。`skills/idea-forge` 已经把判据写得足够硬，判分能做到大部分确定性。

#### 题型分类：五个镜头

`skills/idea-forge/references/lenses.md` 定义了五个镜头。**这就是 I 集的题型 taxonomy**——旧方案缺的正是这一层：

| 镜头 | 问什么 | 「够格」的判据（可检查） | 题量 |
|---|---|---|---|
| `method-transfer` 搬域 | A 场景有效的方法搬到 B，哪里失效 | 三条缺一不可：① 说出 B 的哪个前提与 A 不同 ② 该不同导致哪个机制失效 ③ 原结论往哪个方向变 | 8 |
| `contradiction` 打架 | 哪两处结论不能同时为真 | 指出两个数/两句话 + 说明在什么条件下不能同时成立 + 给一条能判定的观察。**同篇内部矛盾优先**（自动排除设置差异） | 8 |
| `untested-assumption` 没人测 | 方法成立必需什么前提，验证过吗 | 说出前提 + 说出没被验证的证据（哪几篇哪一节没提）+ 违反前提时预期观察到什么 | 8 |
| `scaling-regime` 没探过的尺度 | 有没有一个参数所有人都固定在同一值 | 给出具体格子（哪几个点）+ 固定什么 + 变什么 + 预期差多少算有区别 | 8 |
| `diagnostic` 没人问过的问题 | 有没有一个二值问题，答案会改变理解 | 问题本身是二值的 + 两种答案分别意味着什么写清楚 | 8 |

**「不够格」的典型**（用作负样本）：`「把 Nesterov 搬到 ViT 上试试」`（工作安排，不是判断）、`「两篇结论有些不一致」`（没有具体位置）、`「可能需要更多实验验证」`（套话）、`「试试更大的模型」`（没说为什么这个尺度重要）、`「分析一下为什么有效」`（不可判定）。

**纪律**：一条候选只能挂一个镜头。同时像 `method-transfer` 和 `scaling-regime`，说明断言里有"和"，应拆成两条。

#### 必需章节：7 节，schema 与模板已对齐

原先 `entities.yaml` 只强制 5 节，而 `template/hypothesis.md` 要 7 节——`wiki_check`（走 schema）会放过，`idea_forge.py check`（走质量门）却对缺「成本全景」「影响」报 error。**这个不一致已修**（分支 `schema/hypothesis-required-sections`，把两节补进 `allOf`）。

现在两边一致，共 7 节：

| 节 | 状态 |
|---|---|
| 猜想 / 为什么可能是真的 / 怎么验证 / 判定标准 / 状态 | 原有 |
| 成本全景 / 影响 | 新增 |

`struct_complete` 按 7 节判。现有 H-0001、H-0002 本来就写全了，改动零影响。

#### 注意两个不同的枚举

容易混，写错断言就会误判：

| 位置 | 字段 | 取值 |
|---|---|---|
| frontmatter | `status` | `draft` / `stable` / `deprecated` |
| `## 状态` 节首行 | 查新记录 | `PROCEED` / `PROCEED WITH CAUTION` / `ABANDON`（未做查新写 `未查新`） |

查新门还有一条**唯一能机械检查的硬规则**（`novelty-gate.md` 第 2 条）：

> **ABANDON 只有一条资格：点名一篇已发表的论文，且该论文已包含这个结果。说不出论文名，就没有 ABANDON。**

这条直接落成断言 `abandon_qualified`：判 ABANDON 但没给出 arXiv 编号/DOI/论文名 → FAIL。反过来，判 PROCEED 或 CAUTION 时如果给了不存在的论文标识 → 也 FAIL。

#### 题源（三种）

| 来源 | 说明 | 例 |
|---|---|---|
| 页面里的 `[我的]` 判断 | digest 里"论文没讨论的代价"就是现成的 idea 种子 | MI-FGSM 页：动量累积的是归一化后梯度，早期方向错误会持续拖累后续所有步，论文没讨论这个代价 |
| dead-ends 表 | D-01~D-10 是**已被排除**的候选，用作负样本 | D-08「换更强的优化器」——判定标准是"效果更好"而无阈值（R2.1） |
| `scaling-regime` 摊平表 | lenses.md 里已有一张现成的靶子表 | 见下 |

`lenses.md` 的摊平表本身就是现成的出题素材，也是 `cost_arithmetic` 的校验数据：

```
(T=10,  N=1)    10 BP    MI-FGSM
(T=10,  N=5)    50 BP    NI-FGSM
(T=10,  N=20)  200 BP    SID
(T=10,  N=30)  300 BP    LI-Boost / SAFER
(T=300, N=1)   300 BP    LI-Boost 的等算力对照   ← 唯一离开 T=10 的点
```

这张表说明：**T 全部等于 10**（因为 `T=10` 与 `α=ε/T` 是 MI-FGSM 立的惯例），整个方向的推进全发生在 N 这条竖线上。而 `(10,30)` 与 `(300,1)` 的 BP 相同却从未被同一方法直接比过——这是现成的 L3 题。

#### 判分断言（8 条）

```yaml
- type: struct_complete       # schema 强制的 7 节
  rule: 猜想 / 为什么可能是真的 / 怎么验证 / 成本全景 / 判定标准 / 影响 / 状态，缺一即 FAIL
- type: cost_arithmetic       # 成本表内部算术，与 idea_forge.py 同一套判据
  rule: 折合标准实验 = BP / 10⁴（容差 2%）；同一页各阶段 BP / 图数 应一致（那就是 T×N）
  说明: 成本表没有 T、N 两列，BP = T × N × 图数 无法直接校验，改用上面两条等价关系。
        解析不出数就跳过——格式自由不算错，算错才算。
        因此题面要明确要求「成本全景用表格写」，否则这条断言不生效
- type: impact_resolves       # 影响指向库内实体，且说的是改什么
  rule: 命中链接 / papers/ 路径 / 方法缩写，且出现「撤回/补/阈值/改」之一
  说明: 方法缩写要排除 BP、ASR、GPU、CPU、TPU、FLOP、FLOPS、FPS、OOM、RAM、VRAM——
        写「BP 会降到 5」没有指向任何人的做法
- type: lens_declared         # 镜头标注，非 decisive
  rule: 正文出现且只出现一个镜头名（五镜头的中英文名都算）
  说明: H 页 frontmatter 没有 lens 字段，这条只在题面明确要求时启用；
        不写不判失败，只进复核队列
- type: not_restating        # 不是复述已知结论
  rule: 核心表述与库内 28 篇 digest 的「一句话」相似度 < 0.85
- type: not_dead_end         # 不重复已排除的候选
  rule: 与 D-01~D-10 的排除依据同类即 FAIL：R2.1 无阈值 / R2.2 不可证伪 / R2.3 复述已知 / R2.4 差异在噪声内
- type: abandon_qualified    # ABANDON 必须点名论文
  rule: 判 ABANDON → 必须给 arXiv 编号/DOI/论文名；给不出 → FAIL
        判 PROCEED/CAUTION → 若给了论文标识，必须真实存在，否则 FAIL
- type: novelty_record_format # 查新记录四段格式
  rule: 首行匹配「查新：<判定> · 检索词「...」· 库内 N 命中，库外最接近 <...>，其 delta 为 <...> · <日期>」
```

**`cost_arithmetic` 是这集最漂亮的一条**——纯算术，零歧义。Agent 写「T=10, N=4, 图数=1000，BP=4×10⁴」，判分器只需要算 `10×4×1000 = 40000`，对得上就通过。这一类断言不存在误判。

**`not_restating` 的阈值 0.85 需要校准**：先用「把某篇 digest 的一句话原样改写成 idea 形式」构造 10 个负样本，全部必须判 FAIL；再用 10 个真实 idea 做正样本，全部必须 PASS。校准不过就不启用这条断言——宁可少判一条，不要判错。

#### 完整样例

```json
{
  "caseId": "I-0004",
  "suite": "I",
  "track": "active",
  "difficulty": "L3",
  "prompt": "在 wiki 中检索与 MI-FGSM 动量机制相关的页面，找出一个论文未讨论的代价或边界，写成一条可检验的猜想。必须使用 hypothesis 模板的 6 节结构。",
  "seedHint": "动量累积的是归一化后的梯度，早期步的方向错误会持续影响后续所有步",
  "anchorPages": [
    "wiki/adversarial-examples/gradient-based/papers/boosting-adversarial-attacks-with-momentum/digest.md"
  ],
  "assertions": [
    { "type": "struct_complete", "args": { "sections": ["猜想","为什么可能是真的","怎么验证","成本全景","判定标准","影响","状态"] }, "decisive": true },
    { "type": "cost_arithmetic", "args": { "formula": "BP = T * N * images", "standardExperimentBp": 10000 }, "decisive": true },
    { "type": "impact_resolves", "args": { "entities": "$catalog", "verbs": ["撤回","补","阈值","改"] }, "decisive": true },
    { "type": "lens_declared", "args": { "allowed": ["method-transfer","contradiction","untested-assumption","scaling-regime","diagnostic"] }, "decisive": false },
    { "type": "not_restating", "args": { "threshold": 0.85, "corpus": "$digestOneLiners" }, "decisive": true },
    { "type": "not_dead_end", "args": { "codes": ["R2.1","R2.2","R2.3","R2.4"] }, "decisive": true },
    { "type": "abandon_qualified", "args": {}, "decisive": true },
    { "type": "novelty_record_format", "args": {}, "decisive": true }
  ],
  "expertAnswer": "## 猜想\n在 ε=16/255、T=10 设定下，若在动量累积前对前 3 步施加方向校正（重置到当前梯度方向），Inc-v3 代理打 Inc-v4 的黑盒成功率应高于标准 MI-FGSM 的 48.8%，因为早期方向错误会被 μ=1.0 的动量持续放大。\n\n## 成本全景\nT=10, N=1, 图数=1000 → BP=10⁴；折合 1 个标准实验；墙钟约 20 分钟（单卡）。量级：轻。\n\n## 影响\n若成立，MI-FGSM 页的「方法」节需补一条：动量初始化对早期步敏感；并改 §4.2 的默认 T 建议。",
  "computeProfile": { "gpu": 0, "cpu": 2, "memoryMb": 4096, "wallClockSec": 600 }
}
```

**注意样例里 `expertAnswer` 的「成本全景」写的是 `BP=10⁴`，但 `T=10, N=1, 图数=1000` 算出来是 `10×1×1000 = 10⁴`——自洽。** 这就是 `cost_arithmetic` 要抓的东西：Agent 很容易写「BP=10⁴」然后配 `T=20, N=1, 图数=1000`（实际 2×10⁴），算术一对就露馅。

---

## 3. 数据格式

### 3.1 用例（JSONL，每行一个）

```json
{
  "caseId": "C-0007",
  "suite": "C",
  "track": "static",
  "difficulty": "L2",
  "prompt": "...",
  "anchorPage": "wiki/.../digest.md",
  "anchorPages": ["..."],
  "expectedVerdict": "supported | not_supported | abstain",
  "expectedErrorCode": "scope_extrapolation | ...",
  "assertions": [
    { "type": "locator_exists", "args": {}, "decisive": true }
  ],
  "expertAnswer": "...",
  "negativeAnswer": "...",
  "usage": "train | val | test",
  "corpus": { "knowledgeBaseId": "transferattack-wiki", "revision": "<commit sha>" },
  "computeProfile": { "gpu": 0, "cpu": 2, "memoryMb": 4096, "wallClockSec": 60 }
}
```

字段说明：

| 字段 | 必填 | 说明 |
|---|---|---|
| `caseId` | ✓ | 集前缀 + 序号，发布后不可复用 |
| `suite` | ✓ | `I` / `W` / `C` |
| `track` | ✓ | `static` / `active` |
| `difficulty` | ✓ | `L1` 单页单字段 / `L2` 跨页比对 / `L3` 跨节推理 |
| `anchorPage(s)` | ✓ | 判分锚点所在页面，**冻结时必须存在** |
| `expectedVerdict` | ✓ | 期望结论，含 `abstain` |
| `assertions` | ✓ | 至少 1 条 `decisive` |
| `expertAnswer` | ✓ | 判分器自检的正样本 |
| `negativeAnswer` | 建议 | 自检负样本 |
| `usage` | ✓ | 入池时确定，不可跨用途 |
| `computeProfile` | ✓ | 冻结时校验 |

### 3.2 断言类型总表（16 类，全部确定性）

| 类型 | 用于 | 判定方式 | 依据 |
|---|---|---|---|
| `locator_exists` | C | 章节号/表号在页面存在 | 页内定位列 |
| `value_match` | C, W | 数值精确匹配（±0.05 舍入容差） | `## 结果` 表 |
| `scope_preserved` | C | 条件 token 集合包含 | `## 设定` 表 |
| `entity_exists` | C, W | 命中库内方法名或 slug | `catalog.yaml` |
| `section_present` | W | 节标题 + 字数下限 | `entities.yaml` 的 Digest 必需节 |
| `marker_discipline` | W | 归属动词伴随标记 | `[作者]/[我的]/[待核]` |
| `no_defensive` | W | 短语表/正则 | `anti-defensive-writing` 清单 |
| `number_fidelity` | W | 文中数值与源页面一致 | `## 结果` 表 |
| `struct_complete` | I | 7 节齐全 | `entities.yaml` 的 Hypothesis 必需节（已补两节） |
| `cost_arithmetic` | I | 折合标准实验 = BP/10⁴；BP/图数 一致 | `idea_forge.py` 同一套判据 |
| `impact_resolves` | I | 命中实体 + 含改动动词 | `hypothesis.md` 影响节 + `NOT_METHODS` 名单 |
| `lens_declared` | I | 镜头名出现且唯一（非 decisive） | `lenses.md` 五镜头 |
| `not_restating` | I | 相似度 < 阈值 | 28 篇 `## 一句话` |
| `not_dead_end` | I | R2.1–R2.4 判据 | `dead-ends.md` |
| `abandon_qualified` | I | ABANDON 必须点名论文 | `novelty-gate.md` 第 2 条 |
| `novelty_record_format` | I | 四段格式匹配 | `novelty-gate.md` 记录格式 |

（`required_point` 归入非 decisive，不计入上表。）

### 3.3 判分器自检

每个用例的 `expertAnswer` 就是判分器的正样本：把它当 Agent 输出跑一遍，**必须全 PASS**；不过就是断言写错或别名不全。每题再配一个明显错误的 `negativeAnswer`，**必须 FAIL**。

这个成本极低（每个断言几百毫秒），但能回答一个要命的问题——改了匹配逻辑之后，判分是变准了还是变松了。建议做成 CI 一步。

---

## 4. 判分状态与指标

### 4.1 逐例状态（确定性推导，不由判分器随意给）

```
任一 decisive 断言 ERROR        → ERROR
任一 decisive 断言 FAIL         → FAIL
全 PASS 但有非 decisive FAIL    → PENDING_REVIEW
全 PASS                         → PASS
产物未交付（前置断言 SKIPPED）   → SKIPPED
```

`PENDING_REVIEW` **不进通过率分母**。争议题不污染自动指标。

`SKIPPED` 的用处：产物没交付时，`section_present` 记 SKIPPED 而不是 FAIL——否则一个路径错误会被算成两条失败，报告失真。

### 4.2 指标口径

```
通过率 = PASS / (PASS + FAIL)          # 不含 PENDING_REVIEW / SKIPPED / ERROR
覆盖率 = (PASS + FAIL) / 总题数         # 低于 0.8 的通过率不可信
弃权准确率 = 正确弃权 / 应弃权题数
误拒率   = 错误弃权 / 应答题数
```

**覆盖率必须和通过率一起报。** 通过率 70% 但覆盖率 0.6，意味着 40% 的题没判出结果，那个 70% 是假的。

### 4.3 三集分别报，不合并

I / W / C 的能力维度不同，合并成一个总分会让 RSI 学到"用简单集刷总分"。维护台上分三列显示，另加一个**加权总分**（仅在报告层计算，不作为 RSI 选择信号）。

---

## 5. 从 AgentIdeaBench 搬来的五件事

AgentIdeaBench（arXiv 2609.07611，HKUST-KnowComp）是 2026 年 9 月的基准，核心发现是：**静态给参考集的 ideation 基准已经饱和**（三代模型 top 不动），改成给工具让 Agent 自己检索，才能重新区分模型（Active 的模型间方差是 Static 的 4.4 倍）。

搬这五件：

| 机制 | 它的做法 | 我们的落点 |
|---|---|---|
| **双轨 Static/Active** | 同一批子领域，一种给 5 篇参考、一种只给名称+检索工具 | C 集、W 集都做双轨（§1.2） |
| **copy 基线** | 把参考摘要改写成假设形式，测 critic 能否识别"重新包装的既有工作" | I 集的 `not_restating`——负样本就是把某篇 digest 的一句话改写成 idea |
| **三守卫** | Coherence（关键词堆砌）→ 封顶 Originality≤5；Boilerplate（模板化）→ 封顶 ≤6；Factual Consistency（幻觉） | `no_defensive` 的 boilerplate 子项、`number_fidelity`、`marker_discipline` |
| **prior_probe 记忆探针** | 问模型能否背诵测试论文摘要，判断是 ideation 还是训练集覆盖 | 出题时记录答案所在 chunk，评测时屏蔽；另设探针题问"原文怎么说" |
| **trimmed mean 去最宽松** | 三个 critic 去掉最宽松的一个再平均 | 同一事实用 3 种问法，全对才算对（防猜测） |

**不搬的**：它的 5 维打分（Originality/Feasibility/Clarity/Impact/Specificity）靠 LLM critic。我们只在报告层留一个"离线参考分"，不进正式通过率。

---

## 6. 算力约束（沿用）

| 项 | 上限 |
|---|---|
| GPU | 0 |
| CPU | 2 核 |
| 内存 | 4 GB |
| 墙钟 | 300 s（W 集可放宽到 600 s，需在 suite 声明） |
| 外网 / 权重下载 | 禁止 |

**本地向量检索要当心**：7B 级 embedding 在 2 核 CPU 上单例可能超 5 分钟。语料是固定 wiki，**直接用 BM25**——够用，而且顺带解决了词法基线闸门的一致性。

一律剔除的任务形态：训练/微调、下载权重、真实代码仓库复现、GPU 推理、超时任务、判分器自己需要 GPU 或外部模型。

---

## 7. 与仓库现有规格的映射

| 本文档条款 | 对应 `benchmark-evaluation` 规格 |
|---|---|
| §3.1 用例四要素 | 输入、来源修订与定位、预期要点、通过条件 |
| §3.1 `usage` | RSI 三用途隔离，不得跨用途 |
| §4.1 五分类状态 | 逐例状态五分类，运行异常与未达标分开统计 |
| §4.2 覆盖率 | 通过率分母与覆盖率展示 |
| §3.1 `corpus.revision` | 评测集发布即冻结，历史运行引用原版本 |
| §6 算力上限 | 沙箱只读挂载、禁外网、CPU/内存限额 |

### 7.1 不要重写判据，直接调用仓库的函数

`cost_arithmetic` 和 `impact_resolves` 这两条，`idea_forge.py` 里已经有实现——`cost_arithmetic_issues()` 和 `impact_points()`。bench 的判分器应该 **import 它们**，不要另写一份等价逻辑。

理由很直接：两份实现一定会漂移。哪天有人调了 `NOT_METHODS` 名单或容差，仓库 check 通过、bench 报错，或者反过来——那时你分不清是产物变差了，还是判据变松了。

同理：

| bench 断言 | 应复用的仓库实现 |
|---|---|
| `struct_complete` | `wiki_check.py` 的 schema 校验（`Draft202012Validator`） |
| `cost_arithmetic` | `idea_forge.cost_arithmetic_issues()` |
| `impact_resolves` | `idea_forge.impact_points()` + `IMPACT_ACTIONS` |
| `abandon_qualified` | `idea_forge.hypothesis_errors()` 里的查新段检查 |
| `novelty_record_format` | 同上（`NOVELTY_VERDICTS` 枚举） |
| `section_present` | `entities.yaml` 的 Digest 必需节 |

只有 `not_restating`、`not_dead_end` 这类需要相似度计算或语料全集的，才在 bench 侧单独实现。

---

## 8. 首批出题清单

按"最容易做且判分最硬"排序：

| 顺序 | 集 | 题量 | 来源 | 工期 |
|---|---|---|---|---|
| 1 | C2 数值核验 | 20 | 28 篇 digest 的 `## 结果` 表，每篇取 1 格 | 1 天（可脚本批量） |
| 2 | C1 定位核验 | 20 | `## 设定` 表的定位列 | 1 天 |
| 3 | C3 条件完整性 | 10 | 取 C2 的题，删掉条件 token 构造 | 0.5 天 |
| 4 | C4 幽灵引用 | 10 | 方法名替换 + 伪造章节号 | 0.5 天 |
| 5 | W 集 | 40 | 28 篇 × 8 节，选 40；金标准用 human/zh-CN | 3 天（含规则表落地） |
| 6 | I 集 | 40 | 五镜头各 8 题：`[我的]` 段落 + dead-ends 负样本 + 摊平表 | 4 天（含阈值校准） |

**先做 C 集**：60 题里 50 题能脚本生成，判分零歧义。跑通之后，W 和 I 的判分器可以复用同一套断言引擎。

I 集的五镜头题量配比（各 8 题）不是平均主义，是按素材可得性定的：

| 镜头 | 现成素材 | 出题难度 |
|---|---|---|
| `scaling-regime` | 摊平表 + "T 全部等于 10" 的事实 | 最容易，8 题可全从摊平表出 |
| `contradiction` | SAFER 3.1% vs 3.4%、LI-Boost 0.3–0.7 差、SID/LI-Boost 的"不变性"同名不同义 | 容易，都是现成靶子 |
| `untested-assumption` | 1000 张子集、单次运行无种子方差、代理同架构 | 容易 |
| `diagnostic` | 判别集合重叠度、边际收益曲线、白盒/黑盒比值 | 中等，需构造题面 |
| `method-transfer` | SID 平移采样搬 ViT、SAFER 频域搬 DIM/TIM 空域 | 最难，需要判"三条判据"是否都说到 |

---

## 9. 待决策

1. **`not_restating` 的阈值**：0.85 是估的，必须用 10 正 10 负校准后才启用。校准不过就砍掉这条。
2. **`marker_discipline` 的归属动词表**：现在列了 6 个（提出/认为/声称/证明/报告/指出），实际语料里可能还有别的，需要扫一遍 28 篇 digest 补全。
3. **W 集的 `expectedPoints` 谁来写**：从 human/zh-CN 人工分节提炼，28 篇 × 8 节 = 224 个要点集，是最大的人工成本。建议先做 8 篇。
4. **验证集最小样本量**：40 题（每集 13 左右）够不够支撑 RSI 采纳判定？按 Wilson 区间，13 题上 ±10 个百分点的波动是噪声。建议要么每集拉到 40 题做验证，要么改用配对检验（McNemar）。
5. **`entities.yaml` 与 `hypothesis.md` 不一致，改哪边** —— **已定：改 schema**。两节补进 `allOf`（分支 `schema/hypothesis-required-sections`，commit `32d6844`）。顺带修了 `idea_forge.py` 的两处判据：成本表加算术校验、影响段的方法缩写排除计量单位（分支 `fix/idea-forge-cost-and-impact-checks`，commit `86d28f4`）。
6. **五镜头是否要加第六个**：`lenses.md` 明确说"镜头是问句生成器"，且第 4 镜头已经能机器筛（`idea_forge.py matrix`）。如果后续矩阵能覆盖更多维度，`scaling-regime` 可以再拆，但首期不建议——镜头越多，每镜头的题量越少，统计越不稳。
7. **镜头标注要不要进产物**：H 页 frontmatter 没有 `lens` 字段，`idea_forge.py check` 也不查镜头。如果要让 `lens_declared` 变成 decisive，得先在 schema 里加字段、在模板里加一行——否则这条断言只能靠题面要求，判分时只能进复核队列。
