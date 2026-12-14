# Benchmark 用例设计

首期题库的设计与执行规格。评测对象是论文 Agent，语料是 [transferattack-wiki](https://github.com/vjp2964ztn-cyber/transferattack-wiki) 的固定修订。

## 文档

| 文件 | 内容 |
| --- | --- |
| [bench-design.md](bench-design.md) | 三个评测集的题型、判据、数据格式、指标口径、出题清单 |

## 三个评测集

| 集 | 测什么 | 题量 | 判分锚点 |
| --- | --- | --- | --- |
| **C 引用** | 引用是否成立、错在哪一层 | 60 | 定位存在性、数值精确匹配、条件完整性、实体存在 |
| **W 写作** | 写某一节是否合规 | 40 | 结构、三标记规范、防御性表述规则、引用真实 |
| **I Idea** | 能否产出可检验、成本自洽、影响可定位的猜想 | 40 | 成本算术、影响命中实体、查新记录格式 |

合计 140 题，切 80/40/40 供 RSI 三用途隔离使用。弃权题内嵌各集（10–15%），不单设一集。

## 三条不可绕过的约束

* **正式判分不用 LLM judge。** 所有判据必须是确定性规则或纯算术。
* **单例算力上限：GPU 0、CPU 2 核、内存 4 GB、墙钟 600 s。** 需要训练、下载权重或真实代码仓库复现的任务一律不入池。
* **用例与评测集发布即冻结。** 改用例只能出新版本，历史运行永远引用原版本。

## 与仓库其他部分的关系

* 产品级要求见 [benchmark-evaluation 规格](../../openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md)——本文档只填它留空的设计位（题型分类、难度分层、通过条件表达方式、指标口径、题库规模、预期要点判定）。
* 判据实现不要另写一份，`struct_complete`、`cost_arithmetic`、`impact_resolves` 等直接复用知识库仓库的 `wiki_check.py` 与 `idea_forge.py`，理由见 [bench-design.md §7.1](bench-design.md#71-不要重写判据直接调用仓库的函数)。
