# Paper Agent Benchmark 用例设计建议

> 依据：`openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md`（能力规格）、`design.md`、`proposal.md`，以及 SurveyBench（arXiv 2510.03120）、BibAgent/MisciteBench（arXiv 2601.16993）、CORE-Bench（arXiv 2409.11363）三篇工作。
> 定位：填 `benchmark_case` 字段级设计与判分机制这两块空白，不重复已冻结的产品级要求。

---

## 1. 已被规格冻结的约束（设计边界）

| 约束 | 出处 | 对设计的影响 |
|---|---|---|
| 用例必含：输入、来源修订与定位、预期要点/预期产物、通过条件 | spec「可审核和版本化的评测用例」 | 字段设计不得少于这四项 |
| 用例不可变，改动出新版本；评测集发布即冻结 | 同上 | case 主键必须带 version，运行引用 (caseId, version) |
| 逐例状态五分类：通过/未达标/运行异常/待复核/未完成 | spec「固定评测运行的输入和逐例结果」 | 判分器只能产出这五种之一 |
| 运行异常与未达标分开统计 | 同上 | 基础设施失败不进通过率分母 |
| 可比性：评测集/评分规则/语料/执行条件/可判定集合任一不同即不可对照 | spec「在一致条件下比较版本」 | 每个运行需记录 scoringRuleVersion |
| RSI 训练/验证/测试三用途，同一用例不得跨用途 | spec「RSI 评测用途和证据隔离」 | 用例入池时即打 usage 标签 |
| 沙箱只读挂载 `wiki/read`、禁外网、独立工作目录、资源限额 | spec「云端评测与用户设备隔离」 | 判分器不能依赖网络或外部服务 |
| 首期正式判分不用 LLM judge（DEC-04） | README / design.md | 所有判分逻辑必须是确定性规则 |
| 单例 GPU 需求为 0，墙钟 ≤ 600 s | 项目约束（本次补充） | 用例必须声明 `computeProfile`；需训练、需下载权重、需真实代码复现的任务一律不入池 |

---

## 2. 核心设计：断言原子模型

一个用例 = **1 个输入 + N 条断言**。判分不针对"整段回答"，而是逐条断言独立判定，再按通过规则汇总。

这样做的三个理由：

1. 规格里"通过条件"天然适合表达成断言列表，不需要新概念；
2. 报告能定位到"这题差在哪一条"，而不是只给一个红叉——这直接决定 RSI 能不能拿到有效训练信号；
3. 每条断言有确定的判定器，满足 DEC-04，不需要 judge。

```
用例 ──> 断言 a1..aN ──> 每条 PASS/FAIL ──> 按 passRule 汇总 ──> 通过 / 未达标 / 待复核
```

### 2.1 断言类型（首期八类，全部确定性判定）

| 类型 | 判定方式 | 决定性 | 建议 decisive |
|---|---|---|---|
| `citation_exists` | 引用目标 ID（DOI / arXiv ID / 标题归一化）在语料索引中存在 | 完全确定 | 是 |
| `citation_locator` | 定位器（图表号、章节名、页码）与目标文献元数据匹配 | 完全确定 | 是 |
| `citation_quote_grounded` | 引用的支撑片段在目标文献指定窗口内近逐字存在（归一化后编辑距离阈值） | 完全确定 | 是 |
| `required_point` | 答案命中该要点的任一别名（精确串 / 正则 / 实体集合召回） | 确定（偏粗糙） | 是 |
| `forbidden_claim` | 答案不得出现指定错误论断的触发式 | 确定（易误伤） | 否 |
| `file_delivered` | 产物存在、命名、格式符合预期 | 完全确定 | 是 |
| `file_structure` | 产物含必需小节 / 字段 / 最小条目数 | 完全确定 | 是 |
| `abstain_required` | 语料无答案时，答案明确弃权且未编造引用 | 完全确定 | 是 |

**关于 `decisive` 标记**：只有 decisive 断言参与自动判分与通过率。非 decisive（如 `forbidden_claim`）只写入报告供人工参考，不进分母。这一条是为了防止误伤把通过率打歪。

**关于 `required_point` 的粗糙性**：别名命中只能测"提到了"，测不了"理解对了"。所以它必须和 `citation_quote_grounded` 配对使用——提到要点且引用有据，才算这条过。单靠别名命中会被"堆关键词"骗过。

### 2.2 `abstain_required` 是首期最该有、但最容易漏的一类

固定语料里必然有大量问题答案不在库中。如果题库只测"答对"，Agent 学会的最优策略是**对任何问题都编一个像样的答案**——通过率会上升，产品会变差。

这是 RSI 闭环里最危险的奖励黑客路径：验证集上通过率涨了，实际是把"该弃权"的题也蒙对了。

因此建议：首期题库固定留 **15% 左右的拒答题**，分布在各难度层。断言写成"答案必须明确表达无法确定，且不得给出任何 `citation_exists` 为真的伪造引用"。

---

## 3. 难度分层与题型配比

借 CORE-Bench 的三级分层，扩成四级（多一级对应你的产物交付任务）：

| 层级 | 定义 | 典型任务 | 判分主力断言 |
|---|---|---|---|
| L1 单点定位 | 答案在单一 chunk 内 | 某论文用了什么数据集/指标 | `required_point` + `citation_locator` |
| L2 跨段综合 | 需跨 2–3 个 chunk 或多篇归纳 | 两篇方法的核心差异 | `required_point` ×2–3 |
| L3 冲突判定 | 需比较、指出矛盾、审计引用 | 这条引用是否歪曲了原结论 | `citation_quote_grounded` + `forbidden_claim` |
| L4 产物交付 | 产出文件 | 生成提纲 / 章节草稿 / 资料表 | `file_delivered` + `file_structure` |

**首期 100 题建议配比**：L1 25 / L2 35 / L3 25 / L4 15，其中拒答题约 15 题分布在各层。

**引用核验单独成组**，直接采用 MisciteBench 的五类错误码作为 `capability` 子标签：

- `attribution` 幽灵引用 / 作者错配
- `validity` 撤稿、过时、综述当一手
- `misrepresentation` 歪曲或反转结论
- `scope` 外推适用范围
- `characterization` 把相关性写成因果

这五类正好能把用户点踩反馈聚类进去，出题时不用另造分类法。

---

## 4. 指标口径

规格只写了"展示通过率分母、覆盖率"，需要定死：

```
通过率 = PASS 用例数
       / (总用例数 − 运行异常 − 未完成 − 待复核)
```

三个必须分开报的辅助指标：

- **弃权率** = `abstain_required` 通过的用例 / 该类用例总数（单列，防止被平均掉）
- **覆盖率** = 至少产生一条 decisive 判定的用例数 / 可运行用例数（衡量判分器本身是否卡住）
- **异常率** = 运行异常 / 总用例数（不进通过率分母，但必须显著展示）

**版本对比不能比两个通过率数字**。RSI 的采纳判定要用同一批用例、同 seed 的配对比较（McNemar），或要求提升超过 Wilson 置信下界。裸比较 `S_val(候选) > S_val(当前)` 在小验证集上会被噪声主导。

---

## 5. 出题流程（对应"从知识库出题"）

1. **失败聚类**：点踩反馈先归到上面的五类错误码 + 三类回答错误（漏要点 / 引错位置 / 该弃权未弃权），不直接变成题目
2. **写专家答案**：管理员必须先写出人类参考答案，参考要点从这份答案里抽，不能边出题边想要点
3. **双人审核**：出题人与复核人分离，避免个人理解偏差固化成标准答案
4. **词法基线闸门**（关键）：入池前用一个纯 BM25、无 LLM 的 baseline 跑一遍。若它能答对超过阈值，说明这题靠关键词就能过，必须改写题干
5. **入池打标**：`capability` / `difficulty` / `usage`(train|val|test) / `derivationChunks`

第 4 步是针对你"题库与语料同源"这个结构性风险的直接对策。不做这一步，测的是检索不是理解。

---

## 6. 与现有规格的两处张力

### 6.1 「待复核」比例可能压垮闭环

规格把争议题送人工复核，但没有上限。若待复核率超过 15%，RSI 每轮都要人工兜底，闭环跑不起来。

**建议**：用 `decisive` 标记控制自动判分覆盖面，非 decisive 断言只进复核队列、不影响通过率。这样自动判分率可控，人工只处理真正有争议的少数。

### 6.2 「同一用例不得跨用途」+ 100 题 = 验证集太小

按 100 题三份切分，验证集只剩 30 题左右，RSI 的选择信号会非常不稳。

**建议**：题库起步做到 200 题（train 120 / val 40 / test 40）；同时把规格里的"同一用例"明确定义为 `caseId`，允许**同一 chunk 出不同问法**的变体分属不同用途——这不是泄漏，因为变体之间答案要点不同，但仍需在用例里记录 `derivationChunks` 以便审计。

---

## 7. 用例 schema 草案

```json
{
  "caseId": "ta-cite-0042",
  "version": 3,
  "status": "published",
  "capability": "citation_verification",
  "errorCode": "misrepresentation",
  "difficulty": "L3",
  "usage": "val",
  "corpus": {
    "knowledgeBaseId": "transferattack-wiki",
    "revision": "9f3c1a2",
    "derivationChunks": ["chunk-0182", "chunk-0190"]
  },
  "input": {
    "question": "...",
    "attachments": [],
    "budget": { "timeoutSec": 300, "maxToolCalls": 40 }
  },
  "reference": {
    "expertAnswer": "...",
    "requiredPoints": [
      { "id": "p1", "text": "该方法在 ImageNet 上报告 top-1 下降 3.2 点",
        "aliases": ["3.2", "3.2 个百分点", "top-1 下降 3.2"] }
    ],
    "citations": [
      { "target": "arxiv:2401.01234", "locator": "Table 2" }
    ]
  },
  "assertions": [
    { "id": "a1", "type": "citation_exists", "decisive": true,
      "params": { "target": "arxiv:2401.01234" } },
    { "id": "a2", "type": "citation_locator", "decisive": true,
      "params": { "target": "arxiv:2401.01234", "locator": "Table 2" } },
    { "id": "a3", "type": "required_point", "decisive": true,
      "params": { "pointId": "p1", "minAliasHits": 1 } },
    { "id": "a4", "type": "forbidden_claim", "decisive": false,
      "params": { "patterns": ["在 CIFAR 上", "提升 3.2"] } }
  ],
  "passRule": { "mode": "all_decisive" },
  "tags": ["引用核验", "表格定位"],
  "authoredBy": "u-admin-01",
  "reviewedBy": "u-admin-02",
  "reviewedAt": "2026-12-20T10:00:00Z"
}
```

`passRule.mode` 建议首期只支持两种：`all_decisive`（全过才算过）和 `weighted`（decisive 断言加权，阈值判定）。后者留给 L4 交付类用例。

---

## 8. 待决策清单

1. `passRule` 首期是否支持部分得分？还是二元通过即可？
2. 拒答题比例定多少？15% 是否合适？
3. 词法基线闸门的阈值定多少算"太容易被检索命中"？
4. 验证集的最小样本量是否写进规格（影响 RSI 采纳判定的合法性）？
5. `derivationChunks` 是否需要支持"评测时屏蔽"模式，还是只作为审计记录？
6. 首期题库 100 题还是 200 题？（直接决定 RSI 能否跑出可信信号）
