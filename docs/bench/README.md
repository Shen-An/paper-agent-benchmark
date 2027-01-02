# Benchmark 用例设计

首期题库的设计与执行规格。评测对象是论文 Agent，语料是 [transferattack-wiki](https://github.com/vjp2964ztn-cyber/transferattack-wiki) 的固定修订。

## 文档

| 文件 | 内容 |
| --- | --- |
| [bench-design.md](bench-design.md) | 四个评测组的任务、纯规则判分架构、数据格式、指标口径、出题清单 |
| [manual-review.md](manual-review.md) | 人工复核手册：触发条件、判定分类、12 条校准样例、输出格式 |
| [paper-years.yaml](paper-years.yaml) | 55 篇论文的发表年份与证据来源，I-T 轨的切分依据 |
| [paper-index.yaml](paper-index.yaml) | 55 篇论文的标题 / arXiv 编号 / DOI / 年份索引，G4 参考文献门控与 C5 的唯一核验依据 |
| [cases/C.jsonl](cases/C.jsonl) | C 集 91 题 static 轨（C1–C5，给锚点路径），语料修订 `d34620c9` |
| [cases/C-active.jsonl](cases/C-active.jsonl) | C 集 91 题 active 轨（同题不给路径，只给主题论文标题与主题词） |
| [manifests/C.yaml](manifests/C.yaml)、[manifests/C-active.yaml](manifests/C-active.yaml) | C 集两轨清单（题量、用途、弃权比例、判分口径与 gate 配置） |
| [cases/W.jsonl](cases/W.jsonl) | W 集 71 题 static 轨（写作，给材料路径），含 8 道应弃权题 |
| [cases/W-active.jsonl](cases/W-active.jsonl) | W 集 71 题 active 轨（只给主题论文标题与主题词） |
| [manifests/W.yaml](manifests/W.yaml)、[manifests/W-active.yaml](manifests/W-active.yaml) | W 集两轨清单 |
| [cases/I.jsonl](cases/I.jsonl) | I 诊断轨 57 题（5 视角 11/11/12/11/12，含 6 道应弃权题），语料修订 `d34620c9` |
| [manifests/I.yaml](manifests/I.yaml) | I 诊断轨清单（视角/用途配比、弃权比例、判分口径与 gate 配置） |
| [it-cases-t1.jsonl](it-cases-t1.jsonl) | I-T 轨 T1 档 4 题（IT-0001/0002 及反事实镜像），含正反样本与双 Agent 审计字段 |
| [it-cases-t2-t6.jsonl](it-cases-t2-t6.jsonl) | I-T 轨 T2–T6 共 30 题（25 主问题：T2 4 / T3 4 / T4 6 / T5 5 / T6 6 + 5 道反事实镜像） |
| [snapshots/](snapshots/) | 6 个 cutoff 隔离快照 manifest（t1-2019 … t6-2025）与 6 个反事实镜像快照（t1-2019-cf … t6-2025-cf） |
| [scripts/build_paper_index.js](scripts/build_paper_index.js) | 从 55 篇 digest 与年份表生成论文索引 |
| [scripts/build_c_cases.js](scripts/build_c_cases.js)、[scripts/build_c_active.js](scripts/build_c_active.js) | 组装 C 集 static 轨 / 由 static 派生 active 轨 |
| [scripts/check_c_cases.js](scripts/check_c_cases.js) | 校验 C 集两轨结构、锚点、gate 参数、bib 索引、用途覆盖与弃权比例 |
| [scripts/w-defs.js](scripts/w-defs.js)、[scripts/build_w_cases.js](scripts/build_w_cases.js) | W 集题目定义与两轨组装（从 human/zh-CN 分节提炼参考要点与正样本） |
| [scripts/check_w_cases.js](scripts/check_w_cases.js) | 校验 W 集两轨结构、标记契约、数值一致、参考文献与弃权 |
| [scripts/i-defs.js](scripts/i-defs.js)、[scripts/build_i_cases.js](scripts/build_i_cases.js) | I 诊断轨 57 题定义与组装（七段正样本、成本表、弃权题） |
| [scripts/check_i_cases.js](scripts/check_i_cases.js) | 校验 I 诊断轨结构、视角配比、锚点、七段产物、成本表自洽与弃权 |
| [scripts/build_snapshots.js](scripts/build_snapshots.js)、[scripts/it-cf-edits.js](scripts/it-cf-edits.js) | 由年份表生成 6 个 cutoff 快照 manifest 与 6 个反事实镜像快照（改写事实清单） |
| [scripts/it-mechs.js](scripts/it-mechs.js)、[scripts/it-t2-t6-defs.js](scripts/it-t2-t6-defs.js)、[scripts/build_it_cases.js](scripts/build_it_cases.js) | I-T 目标论文机制库（28 篇）、T2–T6 题目定义（25 主问题 + 5 镜像）与组装 |
| [scripts/c-defs/c6-new.js](scripts/c-defs/c6-new.js) | C 集 v6 新增 31 题（27 篇新论文各 1 道定位题 + 4 道弃权题） |
| [scripts/extract_year_hints.js](scripts/extract_year_hints.js) | 从 `digest.md` 提取年份候选线索，辅助维护年份表 |
| [scripts/check_it_cases.js](scripts/check_it_cases.js) | 校验 I-T 用例的 JSON 结构、快照 manifest、禁名令、成本算术、审计与算力上限 |
| [scripts/run_gates.js](scripts/run_gates.js) | 本地纯规则判分器（`RULES_ONLY_DEC04`，0 次 LLM 调用）：覆盖 C / W / I-T / I 诊断轨，执行确定性门控、输出逐例状态与 I-T 奖励，支持自检回归与对模型回答打分 |
| [scripts/it-aliases.js](scripts/it-aliases.js) | I-T 证据门控的论文简称/中文指代 → slug 映射 |
| [scripts/bench_runner_bridge.js](scripts/bench_runner_bridge.js) | 平台结果桥接：调 `run_gates.js` 并把结果转成平台 `case_results` 可写的 JSON（含 `manualReview` 与 I-T 奖励） |
| [scripts/usage_split.js](scripts/usage_split.js) | 按论文连通分量划分 train/val/test，避免同篇论文跨 split 泄漏 |
| [scripts/check_corpus_revision.js](scripts/check_corpus_revision.js) | 校验 `vendor/transferattack-wiki.lock.json` 与 bench 数据、快照 manifest 的语料修订一致 |
| [current.yaml](current.yaml)、[versions/](versions/) | 当前生效的 bench 版本指针与冻结版本记录（bench 版本 ↔ corpus revision ↔ 发布物 sha256） |
| [scripts/bench_version.js](scripts/bench_version.js) | 版本绑定库（摘要计算、版本读取与校验） |
| [scripts/release_bench.js](scripts/release_bench.js) | 发布回归：语料修订一致性 + 全部 check 脚本 + 四轨 gate 回归（7 份用例）+ 版本绑定校验，一条命令跑完 |
| [scripts/bump_bench_version.js](scripts/bump_bench_version.js) | 扩库/改用例后发新版本：跑回归 → 写 `versions/bench-vN.yaml` → 切 `current.yaml`（旧版本文件不动） |
| [scripts/check_bench_version.js](scripts/check_bench_version.js) | 校验 current.yaml ↔ 版本文件 ↔ 发布物摘要 ↔ corpusRevision |

## 四个评测组

| 组 | 测什么 | 题量 | 判分锚点 |
| --- | --- | --- | --- |
| **C 引用** | 引用是否成立、错在哪一层 | 91 | 定位存在性、数值精确匹配、条件完整性、实体存在、参考文献可核验 |
| **W 写作** | 写某一节能否做到引用可核验、格式合规 | 71 | 结构、标记契约、数值一致、参考文献（+ 要点覆盖率二级指标） |
| **I 诊断** | 能否产出可检验、算术自洽、影响可定位的猜想 | 57 | 交付格式、成本算术、弃权资格（纯规则门控，不做自动质量分） |
| **I-T 时间外推** | 只给 cutoff 前的论文，能否产出后发论文才出现的 idea | 34 | 证据锚定、禁名令、反事实对照、时间衰减奖励 |

合计 253 题，按论文连通分量切 train / val / test 供 RSI 三用途隔离使用（C 55/18/18、W 43/14/14、I 34/11/12、I-T T2–T6 11/11/8、T1 2/2/0，合计 145/56/52），同一篇论文的题目只进一个 split。弃权题内嵌各组（10–15%），不单设一组。

I-T 组用后发论文的核心机制作为奖励信号，通过隔离快照、证据锚定和禁名令防止 Agent 靠参数记忆背答案。奖励按命中机制的超前年数衰减：越晚出现的 idea 分越低但不为 0（T1 命中 2025 年为 0.14），避免"超前回答反而拿 0"把外推能力压掉。它依赖 [paper-years.yaml](paper-years.yaml)：55 篇已全部核对，53 篇可切分（7 篇库内直接证据、4 篇库内线索、42 篇外部核对），2 篇未定年不进 cutoff。详见 [§3.4](bench-design.md#34-it-轨时间外推-idea34-题)。

**出题进度**：

* **C 集 91 题两轨已完成（v6）**：static 轨 [cases/C.jsonl](cases/C.jsonl) + active 轨 [cases/C-active.jsonl](cases/C-active.jsonl)（caseId 加 `-A` 后缀，题面只给主题论文标题与主题词、不含锚点路径；C5 不预给标题，避免暴露哪条是伪造文献）。构成：C1 定位核验 46（首期 15 + v6 新增 27 篇各 1 道定位题 + 4 道应弃权）、C2 数值核验 15、C3 条件完整性 10、C4 幽灵引用 10、C5 参考文献 10；supported 42 / not_supported 39 / abstain 10（11.0%），usage 按论文连通分量划分为 train 55 / val 18 / test 18（35 个论文组，无跨 split 论文）。active 轨主题词已过滤掉 gate 定位符、题面未出现的数字与判定性措辞，不再泄题。`paper-index.yaml` 是 bib 核验索引（55 篇）。自检：`node scripts/check_c_cases.js cases/C.jsonl --corpus <语料目录>`（active 同理），两轨各 91 题全通过；`node scripts/run_gates.js --cases cases/C.jsonl --corpus <目录>` 正负样本回归 91/91 符合预期。
* **W 集 71 题两轨已完成（v6）**：static 轨 [cases/W.jsonl](cases/W.jsonl) + active 轨 [cases/W-active.jsonl](cases/W-active.jsonl)，覆盖全部 55 篇论文。分节 abstract 35 / introduction 9 / related-work 5 / method 7 / experiment 3 / conclusion 4 / implementation 8，另 8 道应弃权题（要求写「实现与复现细节」但语料未提供代码仓库/种子/重复次数，须判 ABANDON 并给论文 ID；v6 新增 4 道）；usage 按论文连通分量划分为 train 43 / val 14 / test 14（55 组，无跨 split 论文），弃权 11.3%。参考要点与正样本从 `human/zh-CN` 分节提炼（该目录不在冻结语料挂载范围内，仅作题库侧参考）。Gate 校验节标题与字数、`[作者]`/`[我的]` 标记契约、实体存在、数值一致（小数/百分数/分数必须能在论文语料页面找到）、3 条参考文献可核验且与正文 `[n]` 对齐。自检：`node scripts/check_w_cases.js cases/W.jsonl --corpus <语料目录>`，两轨全通过；`node scripts/run_gates.js --cases cases/W.jsonl --corpus <目录>` 正负样本回归 71/71 符合预期。
* **I-T 轨 34 题与 12 个快照已完成（v6）**：T1 档 4 题在 [it-cases-t1.jsonl](it-cases-t1.jsonl)（IT-0001/0002 及反事实镜像），T2–T6 共 30 题在 [it-cases-t2-t6.jsonl](it-cases-t2-t6.jsonl)（25 主问题：T2 4 / T3 4 / T4 6 / T5 5 / T6 6 + 5 道反事实镜像；usage train 11 / val 11 / test 8）。快照 manifest 在 [snapshots/](snapshots/)：t1-2019（6 篇）、t2-2021（14）、t3-2022（20）、t4-2023（29）、t5-2024（33）、t6-2025（44），外加 6 个反事实镜像快照 t1-2019-cf … t6-2025-cf（改写事实见 `scripts/it-cf-edits.js`）。T2–T6 覆盖 2022–2026 年的 28 篇目标论文（v6 新增 FPR、Harnessing、SmuDPatch、DGF-PGD、LAMP、SADCA、BMAT），每题带 primary + far 目标池、禁名令、成本表、机制同义表与 `mechanismAudit`；T2–T6 镜像题各改写 3 个关键事实并挂 `counterfactual_divergence` 门控。自检：`node scripts/check_it_cases.js it-cases-t1.jsonl` 与 `it-cases-t2-t6.jsonl` 全通过。审计字段目前为流程演示值，冻结时必须用不同模型实例重跑盲审替换。
* **语料已扩到 55 篇（v5）并完成扩题（v6）**：`vendor/transferattack-wiki.lock.json` 的 `commit` 升到 `d34620c9`；`paper-years.yaml` 补齐新增 27 篇（53/55 可切分，2 篇 unknown），`paper-index.yaml` 重建为 55 篇，6 档 I-T 快照重建（t1-2019 6 篇、t2-2021 14、t3-2022 20、t4-2023 29、t5-2024 33、t6-2025 44）。v6 为新增 27 篇补 C（+31 题）、W（+31 题）、I（+17 题）、I-T（目标池 +7 篇、T5/T6 扩题、T2–T6 镜像 +5 题），全部用例统一重绑 `d34620c9` 并回归通过。
* **I 诊断轨 57 题已完成（v6）**：[cases/I.jsonl](cases/I.jsonl) + [manifests/I.yaml](manifests/I.yaml)，5 视角（method-transfer / contradiction / untested-assumption / scaling-regime / diagnostic）11 / 11 / 12 / 11 / 12 题，6 道应弃权题（10.5%），usage train 34 / val 11 / test 12（40 个论文组）。正样本给七段产物与 6 列成本表（`折合标准实验 = BP/10⁴`，容差 2%，各行 BP/图数 一致）；弃权题正样本为 `ABANDON` + 论文 ID。自检：`node scripts/check_i_cases.js cases/I.jsonl --corpus <语料目录>` 全通过；`run_gates.js --cases cases/I.jsonl --corpus <目录>` 正负样本回归 57/57。
* **本地纯规则判分器已落地**：[scripts/run_gates.js](scripts/run_gates.js) 实现 C/W 全部 gate 与 verdict/错误层一致性检查，并接入 I-T 的禁名令、证据锚定、反事实分歧与 `temporalReward`，以及 I 诊断轨的 `verdict_match` / 七段 / 诊断轨成本表 / 弃权资格（`RULES_ONLY_DEC04`，0 次 LLM 调用），输出逐例状态（`PASSED` 全部 gate 通过 / `GATE_FAILED` 记 0 分 / `SKIPPED` / `ERROR`）；自检回归 C 91、C-active 91、W 71、W-active 71、I-T T1 4、I-T T2–T6 30、I 57 全部「正负样本均符合预期」（I-T 负样本奖励为 0）。`vendor/transferattack-wiki.lock.json` 的 `gitSha` 已升到 `d34620c9`（55 篇），`scripts/check_corpus_revision.js` 守护一致性；`deploy/scripts/*.py` 的 `CORPUS_REV` 改为默认读 `vendor/transferattack-wiki.lock.json`。
* **当前版本 `v6`**：`current.yaml` 指向 `versions/bench-v6.yaml`（26 个发布物）；v2 清掉 LLM judge 并改为 `RULES_ONLY_DEC04` / `llmJudgeEnabled: false`；v3 接入 I-T 判分、把 I-T 正样本证据行补齐为「论文简称 + 真实定位符」、新增平台桥接脚本与人工复核手册；v4 落盘 I 诊断轨 40 题；v5 语料扩到 55 篇（`d34620c9`）并重绑全部数据；v6 完成 C 91 / W 71 / I 57 / I-T 34 扩题与 T2–T6 反事实镜像。`release_bench.js` 16/16 通过（含版本绑定校验）；v1–v5 文件保留不动。
* **下一步（剩余问题见 bench-design.md §10.1）**：R1 服务器放入 `d34620c9` 语料快照目录并跑 deploy 端到端验证；R2 平台 Worker 调用 `bench_runner_bridge.js` 写回 `case_results`；R3 用不同模型实例真跑盲审替换 `mechanismAudit` 演示值；R4 用真实模型校准 T2–T6 镜像改写幅度；R5 I-T 单档统计功效偏小（后续版本按需补题）；R6 2 篇论文年份未知；R7 `allowedExternalBib` 未定；R8 验证集规模与采纳判定需固定用配对检验。

## 版本冻结与扩库流程

bench 版本与语料修订一一绑定：`current.yaml` 指向 `versions/bench-vN.yaml`，后者记录绑定的 `corpusRevision` 与全部发布物的 sha256（当前 v6 为 26 个）。扩库后必须出新版本，旧版本文件不动：

```bash
node scripts/release_bench.js --corpus <语料目录> --allow-dirty-version   # 全量回归
node scripts/bump_bench_version.js --note "扩充到 N 篇" --corpus <目录>        # 发新版本（内部再跑一遍回归）
node scripts/release_bench.js --corpus <目录>                                 # 复核（含版本摘要校验）
```

`run_gates.js --answers` 打分前会校验用例文件摘要与当前冻结版本一致，改过冻结数据会直接拒绝出分。详见 [bench-design.md](bench-design.md) §9.1。

## 判分架构

**一层，纯规则 all-or-nothing**（`scoringPolicy: RULES_ONLY_DEC04`，0 次 LLM 调用）：

1. **确定性 Gate（资格门控）**：格式、算术、引用、参考文献、弃权五组（I-T 轨另加证据锚定、禁名令、反事实分歧），任一不通过记 0 分，全部通过记 1 分。
2. **不做自动质量分**：论证连贯、贡献清晰、可检验性、新颖性等规则判不了的维度不进自动分；只报可复算的二级指标（逐 gate 通过率、错误层正确率、要点覆盖率、`temporalReward`），并辅以人工复核抽样（触发条件见 bench-design.md §2.4、[manual-review.md](manual-review.md)）。
3. **平台桥接**：[scripts/bench_runner_bridge.js](scripts/bench_runner_bridge.js) 把逐例结果转成 `PASSED/FAILED/NOT_RUN/INFRA_ERROR`、`manualReview` 标记与 I-T 奖励，契约见 bench-design.md §9.2。

规则只做门控、不做加分项，"凑格式"换不来额外分数；gate 项本身按事实与契约设计（定位真实存在、数值精确匹配、bib 命中索引、算术恒等式、判定与错误层一致）。

> **平台权威对齐说明（DEC-04）**：正式评测平台以 [RuleBasedEvaluator](../../services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/judge/RuleBasedEvaluator.java)（`rules-v1`）与 [BenchBridgeJudge](../../services/benchmark-platform/benchmark-worker/src/main/java/org/paperagent/worker/judge/BenchBridgeJudge.java)（`expectation.bench` 指向本目录用例时经 `bench_runner_bridge.js` 调用 `run_gates.js`）为准，**正式判分链路不调用 LLM Judge**（零外部/模型判分依赖）。本目录的 `docs/bench/*.jsonl` 题库也可通过兼容转换脚本 [convert-bench-jsonl.mjs](../../deploy/scripts/convert-bench-jsonl.mjs) 导入平台：其中确定性 `gate` 子句（如 `locator_exists`、`entity_exists`、`sections_required`、`forbidden_names`、`bib_entry_exists`、`number_fidelity`、`cost_arithmetic`）映射到 `expectation` 硬规则，语料路径统一转为只读挂载 `/workspace/wiki/read` 的相对路径；涉及 `judgeRubric` 或开放语义判定的条目一律标记 `requiresHumanReview: true` 转人工复核（`PENDING_REVIEW`），不自动调用 LLM 打分。

## 三条不可绕过的约束

* **检索走平台 MCP 工具的内存索引（路径 + 关键词），没有向量库，也没有 BM25 打分。** 题目必须能靠一次 MCP 查询定位；I-T 轨按 cutoff 建独立索引，工具不提供跨快照查询；入池前用同一 MCP 工具 + 固定查询词跑无 LLM 基线闸门。
* **不拿 skill 给自己打分。** 判据唯一权威是用例文件；知识库的事实可判，skill 的门禁、清单、模板、枚举一律不进判分链路。
* **用例与评测集发布即冻结。** 改用例只能出新版本，历史运行永远引用原版本。

算力以本机为基准：i9-12900H（14 核 20 线程）/ 16 GB / RTX 3060 Laptop 6144 MiB。单用例上限 GPU 1 卡 ≤6144 MiB、CPU 4 逻辑核、内存 8 GB、墙钟 300/600/900 s。需要多卡、训练或下载权重的任务一律不入池。

## 与仓库其他部分的关系

* 产品级要求见 [benchmark-evaluation 规格](../../openspec/changes/paper-agent-benchmark-platform/specs/benchmark-evaluation/spec.md)——本文档只填它留空的设计位（题型分类、难度分层、通过条件表达方式、指标口径、题库规模、预期要点判定）。
* Gate 执行器在 bench 侧独立实现，不 import 知识库仓库的任何代码。只对齐事实来源（同一份冻结语料、同一个论文索引），不对齐规则实现。
