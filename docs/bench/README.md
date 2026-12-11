# Benchmark 用例设计文档

首期题库的设计依据、数据格式与测试流程。上游要求见 [benchmark-evaluation 能力规格](../../openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md)。

## 1. 文档分工

| 文档 | 回答的问题 | 读者 |
| --- | --- | --- |
| [reference-benchmarks.md](reference-benchmarks.md) | 外部基准各自测什么、怎么设计，哪些可搬、哪些不要学 | 设计题库前通读 |
| [design-notes.md](design-notes.md) | 断言原子模型、难度分层、指标口径的取舍理由，以及与现有规格的张力 | 需要改动设计时查阅 |
| [design-evolution.md](design-evolution.md) | 六个评测集如何从外部机制演化而来，附完整判定示例 | 出题人、判分器实现者 |
| [test-spec.md](test-spec.md) | 用例与评测集的数据格式、判分规则、指标口径、运行流程 | 平台与执行器实现者 |

推荐阅读顺序：`reference-benchmarks` → `design-notes` → `design-evolution` → `test-spec`。

## 2. 六个评测集

| 编号 | 名称 | 测什么 | 题量 |
| --- | --- | --- | --- |
| B0 | 冒烟集 | 判分链路与沙箱是否健康，不测质量 | 12 |
| B1 | 论文问答 | 能否在固定语料中定位证据并覆盖要点 | 50 |
| B2 | 引用核验 | 能否判断引用错在哪一层 | 45 |
| B3 | 资料整理 | 能否交付结构正确的产物 | 30 |
| B4 | 草稿生成 | 能否产出结构合规、引用真实的草稿 | 25 |
| B5 | 边界弃权 | 该弃权时会不会编造 | 40 |

题库总量 200 题（含 10 题预留），按 `usage` 分层切分为 train 120 / val 40 / test 40。

## 3. 三条不可绕过的约束

1. **正式判分不用 LLM judge**（DEC-04）。所有断言必须是确定性规则。
2. **单例 GPU 需求为 0**，墙钟时间上限 600 s。需训练模型、下载权重或真实代码复现的任务一律不入池，细则见 [test-spec.md](test-spec.md) §3.6。
3. **用例与评测集发布即冻结**，改动只能出新版本；训练、验证、测试三用途不得混用同一用例。

## 4. 与其他文档的关系

* 产品级要求：`openspec/changes/paper-agent-benchmark-platform/`（proposal / design / specs）
* 阶段化设计：`docs/design/`
* 维护台交互参考：`docs/prototype/benchmark-console.html`（仅作参考，禁止复制为正式代码）

> [!IMPORTANT]
> 本文档集定义的是**首期**题库。题库规模、断言类型与指标口径在 v0 基线跑出后需要复核，复核结论应回写到 [test-spec.md](test-spec.md) 的「待决策」一节，而不是另起文档。
