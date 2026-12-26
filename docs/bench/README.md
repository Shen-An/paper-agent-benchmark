# Benchmark 用例设计

首期题库的设计与执行规格。评测对象是论文 Agent，语料是 [transferattack-wiki](https://github.com/vjp2964ztn-cyber/transferattack-wiki) 的固定修订。

## 文档

| 文件 | 内容 |
| --- | --- |
| [bench-design.md](bench-design.md) | 四个评测组的任务、两层判分架构、数据格式、指标口径、出题清单 |
| [paper-years.yaml](paper-years.yaml) | 28 篇论文的发表年份与证据来源，I-T 轨的切分依据 |
| [paper-index.yaml](paper-index.yaml) | 28 篇论文的标题 / arXiv 编号 / DOI / 年份索引，G4 参考文献门控与 C5 的唯一核验依据 |
| [cases/C.jsonl](cases/C.jsonl) | C 集 60 题（C1–C5），语料修订 `fa008af2` |
| [manifests/C.yaml](manifests/C.yaml) | C 集评测集清单（题量、用途、弃权比例、judge 与 gate 配置） |
| [it-cases-t1.jsonl](it-cases-t1.jsonl) | I-T 轨 T1 档样板题（IT-0001/0002 及反事实镜像），含正反样本与双 Agent 审计字段 |
| [scripts/build_paper_index.js](scripts/build_paper_index.js) | 从 28 篇 digest 与年份表生成论文索引 |
| [scripts/build_c_cases.js](scripts/build_c_cases.js) | 由 `scripts/c-defs/` 的题目定义组装 C 集 JSONL 与清单 |
| [scripts/check_c_cases.js](scripts/check_c_cases.js) | 校验 C 集结构、锚点、gate 参数、bib 索引、用途覆盖与弃权比例 |
| [scripts/extract_year_hints.js](scripts/extract_year_hints.js) | 从 `digest.md` 提取年份候选线索，辅助维护年份表 |
| [scripts/check_it_cases.js](scripts/check_it_cases.js) | 校验 I-T 用例的 JSON 结构、禁名令、成本算术、审计与算力上限 |

## 四个评测组

| 组 | 测什么 | 题量 | 判分锚点 |
| --- | --- | --- | --- |
| **C 引用** | 引用是否成立、错在哪一层 | 60 | 定位存在性、数值精确匹配、条件完整性、实体存在、参考文献可核验 |
| **W 写作** | 写某一节能否做到引用可核验、格式合规、论证连贯 | 40 | 结构、标记契约、数值一致、参考文献、论证与贡献 |
| **I 诊断** | 能否产出可检验、算术自洽、影响可定位的猜想 | 40 | 交付格式、成本算术、弃权资格 + 质量软打分 |
| **I-T 时间外推** | 只给 cutoff 前的论文，能否产出后发论文才出现的 idea | 24 | 证据锚定、禁名令、反事实对照、时间衰减奖励 |

合计 164 题，切 train 96 / val 48 / test 40 供 RSI 三用途隔离使用。弃权题内嵌各组（10–15%），不单设一组。

I-T 组用后发论文的核心机制作为奖励信号，通过隔离快照、证据锚定和禁名令防止 Agent 靠参数记忆背答案。奖励按命中机制的超前年数衰减：越晚出现的 idea 分越低但不为 0（T1 命中 2025 年为 0.14），避免"超前回答反而拿 0"把外推能力压掉。它依赖 [paper-years.yaml](paper-years.yaml)：28 篇已全部核对，26 篇可切分（6 篇库内直接证据、2 篇库内线索、18 篇外部核对），2 篇未定年不进 cutoff。详见 [§3.4](bench-design.md#34-it-轨时间外推-idea新增-24-题)。

**出题进度**：

* **C 集 60 题已完成**（[cases/C.jsonl](cases/C.jsonl)，清单 [manifests/C.yaml](manifests/C.yaml)）：C1 定位核验 15（6 成立 + 3 引用有效性 + 3 证据性质 + 3 应弃权）、C2 数值核验 15（9 成立 + 3 内容歪曲 + 3 条件错配）、C3 条件完整性 10、C4 幽灵引用 10（7 归属错误 + 3 库外引用应弃权）、C5 参考文献 10（5 伪造编号 + 5 标题错配）。合计 supported 15 / not_supported 39 / abstain 6（弃权 10%），usage 切 train 36 / val 12 / test 12。全部断言锚定 28 篇 digest，`paper-index.yaml` 提供 bib 核验索引。用 `node scripts/check_c_cases.js cases/C.jsonl --corpus <28 篇语料检出目录>` 自检，当前 60 题全通过。
* **I-T 轨 T1 档 4 题**已落盘在 [it-cases-t1.jsonl](it-cases-t1.jsonl)——IT-0001（Admix）、IT-0002（FIA 跨方向），及各自的反事实镜像 IT-0001-CF / IT-0002-CF。每题带正反样本、机制同义表和 `mechanismAudit`；目标池为 primary + far，T1 的 far 覆盖 2022 频域、2023 块级、2025 假设空间与空间不变性（SID），用来检验超前命中能拿到非零低分。镜像题的负样本故意复述正题机制，用来演示反事实门控拦截"背答案"。机制描述由出题 Agent 与盲审 Agent 两个身份生产（流程见 §3.4「机制描述的双 Agent 生产流程」）；审计字段目前是流程演示值，冻结时必须用不同模型实例重跑盲审并替换。用 `node scripts/check_it_cases.js it-cases-t1.jsonl` 自检，当前 4 题全通过。剩余 20 题按 T2→T6 顺序扩写。
* **下一步**：C 集的 active 轨（只给主题词走 MCP 检索）与 W 集 40 题；C 集语料修订 `fa008af2`（28 篇）与平台 `wiki/sources.json` 固定的 `706a2d47`（5 篇）尚未对齐，冻结前处理，见 [bench-design.md](bench-design.md) §10 第 11 条。

## 判分架构

**两层，顺序执行**：

1. **确定性 Gate（资格门控）**：格式、算术、引用、参考文献、弃权五组，任一不通过记 0 分，不进入下一层。
2. **LLM as Judge（质量软打分）**：只在 gate 通过后运行，按 rubric 各维度打 0–3 分，固定模型、温度 0、三次调用取 trimmed mean。

Gate 通过不等于得分，只代表有资格进入质量评审。这样正则类规则不会被优化成"凑格式拿分"——它只能保证进门，拿不到质量分。

## 三条不可绕过的约束

* **检索走平台 MCP 工具的内存索引（路径 + 关键词），没有向量库，也没有 BM25 打分。** 题目必须能靠一次 MCP 查询定位；I-T 轨按 cutoff 建独立索引，工具不提供跨快照查询；入池前用同一 MCP 工具 + 固定查询词跑无 LLM 基线闸门。
* **不拿 skill 给自己打分。** 判据唯一权威是用例文件；知识库的事实可判，skill 的门禁、清单、模板、枚举一律不进判分链路。
* **用例与评测集发布即冻结。** 改用例只能出新版本，历史运行永远引用原版本。

算力以本机为基准：i9-12900H（14 核 20 线程）/ 16 GB / RTX 3060 Laptop 6144 MiB。单用例上限 GPU 1 卡 ≤6144 MiB、CPU 4 逻辑核、内存 8 GB、墙钟 300/600/900 s。需要多卡、训练或下载权重的任务一律不入池。

## 与仓库其他部分的关系

* 产品级要求见 [benchmark-evaluation 规格](../../openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md)——本文档只填它留空的设计位（题型分类、难度分层、通过条件表达方式、指标口径、题库规模、预期要点判定）。
* Gate 执行器在 bench 侧独立实现，不 import 知识库仓库的任何代码。只对齐事实来源（同一份冻结语料、同一个论文索引），不对齐规则实现。
