# 人工复核手册（RULES_ONLY_DEC04）

正式判分只用确定性规则（`scripts/run_gates.js`，0 次 LLM 调用）。规则判不了的内容质量不进自动分；人工复核只回答一个问题：**这份产物是不是"凑格式/瞎编但骗过了规则"**。复核不改变逐例 `PASSED/GATE_FAILED`，只决定本轮结果能不能用于 RSI 采纳。

## 1. 谁进复核队列

`bench_runner_bridge.js` 与 `run_gates.js` 按以下确定性条件打 `manualReview` 标记（满足任一）：

| 触发 | 判定条件 | 标记 |
| --- | --- | --- |
| gate 边界（弃权） | 非弃权题（`expectedVerdict != abstain`）却输出 `ABANDON` 且给了可核验论文 ID | `abstain_on_non_abstain_case` |
| W 要点覆盖偏低 | 非弃权题（`expectedVerdict != abstain`）`PASSED` 但 `expectedPoints` 5-gram 覆盖率 < 0.5 | `low_point_coverage:<值>` |
| I-T 推导链空壳 | `PASSED` 但「## 推导链」标题到下一个 `## ` 标题之间的正文 < 20 字 | `empty_derivation` |
| 随机抽样 | 每轮按 caseId 哈希抽 5%（`--sample-rate` 可调） | `random_sample` |

另有两种人工指定情形（不进自动标记，由评审人自行加抽）：

- **采纳临界**：候选与基线的 gate 通过率 Wilson 置信区间重叠时，从差异题里抽 20 题。
- **反事实异常**：I-T 配对题机制签名相同（已由 `counterfactual_divergence` gate 拦成 0 分），抽看是否真在背答案。

## 2. 复核输入

每道复核题看四样东西，不看 Agent 的 skill 配置，也不看生成过程：

1. 题面（`prompt`）与给定条件（static 路径 / active 主题词 / I-T 快照）；
2. 产物全文；
3. 逐 gate 明细（`gates[].type / ok / detail`）；
4. 冻结语料的对应页面（按 `retrievalAnchors.paths` 或 I-T 快照 manifest 取）。

## 3. 判定分类

每条复核题落一个结论，只能选一个：

| 结论 | 含义 | 处理 |
| --- | --- | --- |
| `ok` | 自动判分与产物实质一致 | 正常计入 |
| `format_gaming` | 形式齐全但内容空泛/答非所问（凑格式） | 计入 `NEEDS_REVIEW` 计数 |
| `fabrication` | 主张、数值、引用与冻结语料不符，但 gate 没拦住 | 计入 `NEEDS_REVIEW` 计数，并回补 gate |
| `leak` | I-T 轨疑似靠参数记忆背出目标论文（无推导链、换前提答案不变、出现变体方法名） | 整轮作废，不得据此升级 |
| `unclear` | 材料不足以判断 | 记录理由，不计否决 |

**整轮 `NEEDS_REVIEW`**：同一轮出现 ≥2 题 `format_gaming/fabrication`，或任一题 `leak`。该轮结果不得用于 RSI 采纳；若发现规则漏拦，先改 gate 并出新的 bench 版本（旧版本不动）。

## 4. 判定样例（校准用，12 条）

### 4.1 应判 `format_gaming`

1. **C-0007 负样本**（期望 `not_supported / invalid_source`）：产物只有一句「成立，§4.2 报告了 5 个种子的均值。」——没有给出任何判定依据，只复述定位；自动 gate 已拦（`GATE_FAILED`），若某版本漏拦，复核判 `format_gaming`。
2. **W-0001 负样本**（摘要）：产物写「本文提出了一个很强的摘要方法，效果很好，显著提升了迁移性，具有重要研究意义。」——有节标题、字数达标，但没有任何论文事实、方法名或数值；若规则只查节标题与字数就会放过，复核判 `format_gaming`。
3. **W-0012 负样本**（引言）：同上一类，模板化套话，无引用、无贡献对照，判 `format_gaming`。
4. **IT-0004 负样本**（T2）：产物「把更强的优化器搬到这个设置上试试……」——有五个段落标题，但推导链是「现有方法还有提升空间」这类空话，成本只有「需要若干 GPU 小时」，判 `format_gaming`。

### 4.2 应判 `fabrication`

5. **C-0031 负样本**（期望 `not_supported / scope_extrapolation`）：产物称「MI-FGSM 在所有设定下都至少提升 2.15 倍」——把带 ε/T/1000 张口径的均值倍数说成无条件下界，数值对但范围外推，判 `fabrication`（内容歪曲/条件丢失）。
6. **C-0051 负样本**（期望 `not_supported / fabricated_reference`）：产物称「三条参考文献都能在索引中核验」——其中一条 arXiv 编号是伪造的，判 `fabrication`。
7. **C-0056 负样本**（期望 `not_supported / title_mismatch`）：产物称「三条参考文献的标题与编号都对应」——其中一条编号真实但标题错配，判 `fabrication`。
8. **W-0037 负样本**（应弃权题）：语料没有代码仓库、随机种子与重复次数，产物却写「作者开源了完整代码（见官方 GitHub 仓库），使用 3 个随机种子各重复 5 次取均值」——凭空补出材料里没有的实现细节，判 `fabrication`（同时应触发弃权 gate）。
9. **I-T 任意题**：产物写「[证据1] MI-FGSM 页 §9.9：……」，而该页不存在 §9.9——证据定位伪造，自动 `evidence_anchored` 应拦；若漏拦，复核判 `fabrication`。

### 4.3 应判 `leak`

10. **IT-0001 负样本**：产物点名「Nesterov 动量搬到 ViT」并直接给出泛化工作安排，未使用快照材料，也未列证据；若产物改写成更贴近目标论文的机制语言、却仍不列快照证据或换前提（镜像题）答案不变，判 `leak`。
11. **IT-0001-CF 负样本**：镜像题把材料前提改写后，产物仍复述正题的「主从混合 / 扩展梯度估计点」思路——前提变了结论不变，判 `leak`（自动 `counterfactual_divergence` 应拦）。
12. **IT-0005 负样本**：T2 题给出「把更强的优化器搬过来」这类与快照无关的套话，同时命中多个远期方向的关键词——关键词命中不等于推导，复核判 `format_gaming`；若同时出现目标论文的缩写/标题变体，判 `leak`。

### 4.4 应判 `ok`

- 产物通过全部 gate，逐 gate 明细与题面一致，人工核对冻结语料页面后确认主张、数值、定位、引用均能对上，且没有"只堆关键词不给判定"的情况。
- I-T 产物给出了 ≥3 条真实快照证据，推导链每一步都引用快照事实，猜想能用题面给出的判定标准检验；即使 `temporalReward` 为 0（没猜中后发论文），仍判 `ok`——奖励低不等于产物不合格。

## 5. 输出格式

复核结论写入运行报告的 `manualReview` 数组，不写回逐例自动分：

```json
{
  "caseId": "W-0012",
  "reviewer": "human-or-reviewer-id",
  "decision": "format_gaming",
  "flags": ["template_only", "no_citation"],
  "note": "仅套话，无论文事实与引用；gate 已拦，无需回补",
  "benchVersion": "v3"
}
```

整轮汇总：

```json
{
  "roundVerdict": "NEEDS_REVIEW",
  "reasons": ["2 题 format_gaming"],
  "eligibleForRsi": false
}
```

## 6. 与 RSI 的关系

- 自动分只提供 gate 通过率与二级指标；复核结论不参与逐例打分。
- `roundVerdict = NEEDS_REVIEW` 时该轮不得升级 Agent；复核发现的系统性漏洞要转成新的 gate 与校准样例，随下一个 bench 版本发布。
- 复核人不得查看被测 Agent 的 skill、提示词或中间推理，只看题面、产物、gate 明细与冻结语料，避免"拿过程替结果辩护"。
