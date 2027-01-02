# 数据库设计（首期精简版）

> 状态：设计基线（2026-12-16）
>
> 范围：DSH Benchmark 维护台及当前页面闭环所需的平台数据。
>
> 依据：`packages/dsh-benchmark/src/client/benchmark-data.js`、`benchmark-console.js`、`specs/001-dsh-benchmark-console/`、`openspec/changes/paper-agent-benchmark-platform/design.md`、`development/agent-access/api.md`。
>
> 说明：本文替代此前的 47 张表设计，作为首期数据库设计的单一来源；OpenSpec 目录不再保留重复副本。当前插件使用 `sessionStore` 内置假数据，本文定义接入后端后的最小持久化模型，并在必要处保留接口已约定的签名、可比性、反馈归因和 RSI 字段。

## 1. 设计原则

1. **只建当前闭环需要的表。** 先让维护台的六个页签、反馈处理、RSI 候选采用/回退和评测运行跑通，不为尚未出现的功能预建空表。
2. **版本就是新行，不另建版本表。** 用例、评测集、模型部署是不可变记录；修改后生成新记录，旧运行继续引用旧 ID。
3. **小列表用 JSON，不为关联而关联。** 评测集成员顺序、兼容 Agent 列表、运行冻结清单和证据项直接存 JSON，首期不建 `benchmark_suite_cases`、`benchmark_suite_agents`、`benchmark_result_evidences`。
4. **只存事实，不存派生值。** 用例总数、已执行数、通过率、覆盖率、待复核数、RSI 轮次数与验证/测试差值均在查询或 API 层计算，不重复落库；RSI 仅在需要保留“选择当时”快照时保存明确标注的冻结值。
5. **本机数据留在本机。** 论文工作区、文件、DSH 会话、任务和草稿由 DSH/宿主管理，不进入云端数据库；阶段 1 不建本机 SQLite 表。
6. **执行状态和采用状态分开。** RSI 的执行过程与候选采用/回退是两个维度，分别保存，避免一个状态枚举同时承担两种语义。
7. **跨表引用只做逻辑外键。** 所有表均不创建数据库级 `FOREIGN KEY` 或 `ON DELETE CASCADE`；表间引用完整性由应用事务校验，主键、唯一键和普通索引照常保留。历史记录允许指向已软删除的父记录，历史查询与“当前有效引用”校验分开处理。

本设计共 **12 张表**，全部位于云端 MySQL 8.4。Redis/S3 仅作为后续缓存和对象存储接入，不作为以下业务事实的替代。

## 2. 表清单

| 序号 | 表 | 职责 | 主要对应页面 |
| --- | --- | --- | --- |
| 1 | `users` | 账户显示名与 `USER`/`ADMIN` 角色 | 作者、创建人、反馈用户 |
| 2 | `agents` | Agent 目录、启停与当前生效发布 | 顶部 Agent 选择、概览 |
| 3 | `agent_releases` | 带签名清单的 Agent 发布版本 | 发起运行、RSI 采用/回退 |
| 4 | `model_deployments` | 不可变的目标模型部署快照 | 发起运行、运行详情、对照 |
| 5 | `benchmark_cases` | 不可变用例版本及其审核状态 | 用例库、新建用例、反馈转用例 |
| 6 | `benchmark_suites` | 冻结的评测集版本、成员与兼容 Agent | 评测集、发起运行 |
| 7 | `benchmark_runs` | 一次评测运行及其冻结配置 | 评测运行、概览、趋势 |
| 8 | `benchmark_results` | 一次运行内的逐例结果、证据和人工复核 | 运行详情、报告、回归对照 |
| 9 | `benchmark_baselines` | 每个可比作用域的当前基线运行 | 概览基线卡片、设为基线 |
| 10 | `feedback` | 用户授权反馈及转用例状态 | 反馈与 RSI 页签 |
| 11 | `rsi_experiments` | RSI 实验配置、执行与采用状态 | RSI 实验列表和详情 |
| 12 | `rsi_rounds` | RSI 每题迭代记录与候选差异 | RSI 实验详情、逐轮复核 |

### 关系概览

```mermaid
erDiagram
    users ||--o{ benchmark_cases : author
    users ||--o{ benchmark_runs : creates
    users ||--o{ feedback : submits
    agents ||--|{ agent_releases : has
    agents ||--o{ benchmark_runs : runs
    model_deployments ||--o{ benchmark_runs : target
    benchmark_suites ||--o{ benchmark_runs : freezes
    benchmark_runs ||--|{ benchmark_results : contains
    benchmark_cases ||--o{ benchmark_results : evaluates
    benchmark_runs ||--o| benchmark_baselines : is_baseline_of
    agents ||--o{ rsi_experiments : evolves
    rsi_experiments ||--|{ rsi_rounds : has
```

`benchmark_suites.case_ids` 是 `benchmark_cases.id` 的有序 JSON 数组；`benchmark_suites.compatible_agents` 是 `agents.agent_key` 的 JSON 数组。两者在发布评测集时由应用校验并冻结，不建关联表。`rsi_rounds` 不重复保存运行 ID，训练/验证运行通过 `benchmark_runs.rsi_experiment_id + rsi_round_no + run_purpose` 关联。

## 3. 字段约定

- 所有 ID 使用 `VARCHAR(64)` 或 `VARCHAR(128)`，直接使用页面可读标识，例如 `paper-agent`、`paper-agent@0.4.2`、`SV-2026.12-03`、`RUN-2412`、`FB-301`、`RSI-108`，避免再维护一套内部 UUID 和展示 ID。
- 时间统一使用 UTC `DATETIME(6)`。
- **审计字段强制规则：**本文 12 张表均为普通业务表，都必须包含 `created_at DATETIME(6) NOT NULL`、`updated_at DATETIME(6) NOT NULL`、`deleted_at DATETIME(6) NULL`。`deleted_at IS NULL` 表示有效；软删除时写入删除时间并同步更新 `updated_at`，历史冻结记录不得物理删除。普通查询默认过滤 `deleted_at IS NULL`；历史运行、报告和审计查询必须显式包含已软删除记录。`updated_at` 由应用事务在每次状态变化时刷新。仅后续新增的纯追加流水表（如运行事件、审计流水）可按流水表例外，只保留 `created_at`。
- **逻辑外键约定：**下表字段说明中的“逻辑引用”只表示应用层校验关系，不代表 DDL 外键。应用写入时按同一事务校验引用的父记录存在且状态/作用域匹配；查询历史冻结记录（运行、结果、基线、反馈、RSI 轮次）时不得因为父记录已软删除而拒绝读取。JSON 数组中的 `case_ids`、`compatible_agents` 等成员同样由应用在发布时校验并冻结。
- **自然键与软删除：**`agent_releases (agent_key, version)`、`benchmark_cases (case_key, version)`、`benchmark_suites (suite_key, version_no)`、`benchmark_baselines` 五字段主键和 `feedback` 去重键是物理唯一键，绑定到具体业务记录；软删除后自然键原则上永久占用，不得复用原 ID 重建同键记录，需要新版本时创建新行。需要重新启用同一业务含义时使用新的版本号/业务键，不清理旧唯一键。
- JSON 用于不可变参数、有序成员 ID、冻结清单和结构化证据；不用 JSON 保存需要频繁逐项更新、聚合或独立权限控制的事实。
- 草稿可更新；已审核用例、评测集、发布和运行不原地改内容，修改产生新记录；`updated_at`/`deleted_at` 只记录这些记录的元数据和软删除时间。
- 角色、状态、用途和模型模式在应用层校验，数据库使用 `VARCHAR` + 约束/索引，不建枚举字典表。
- `model_deployments` 的已存快照字段不可修改，修改任意快照字段创建新行；`enabled` 是运维开关，可在原行更新。
- 发布清单和冻结运行清单以 JSON 保存原始内容，同时把查询/验签需要的摘要、签名和枚举字段提取为普通列；二者必须由同一次写入产生，不能单独修改。

## 4. 表结构

### 4.1 `users`

业务身份表。密码、设备凭据和登录会话由认证层管理，首期不放进业务表。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 账户 ID / 用户名，如 `admin`、`researcher-li` |
| `display_name` | `VARCHAR(128)` | 页面显示名 |
| `role` | `VARCHAR(16)` | `USER` 或 `ADMIN` |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；非空表示账户已停用/失效 |

### 4.2 `agents`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `agent_key` | `VARCHAR(64)` PK | 稳定标识，如 `paper-agent` |
| `name` | `VARCHAR(128)` | 页面名称 |
| `description` | `VARCHAR(512)` | 页面说明 |
| `enabled` | `TINYINT(1)` | 平台入口是否启用；停用后新任务返回 `AGENT_DISABLED` |
| `disabled_reason` | `VARCHAR(512)` NULL | 停用原因 |
| `active_release_id` | `VARCHAR(64)` NULL，逻辑引用 → `agent_releases.id` | 当前生效发布；新建 Agent 时可为空 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；非空后不再作为可选 Agent |

约束：只能指向当前 `agent_key` 对应的发布；启停和切换当前发布由应用写入，并记录操作人/时间。

### 4.3 `agent_releases`

一行代表一个带签名清单的不可变 Agent 发布。`id` 即 API 的 `releaseId`；采用 RSI 候选时，通过发布检查后在本表登记，再切换 `agents.active_release_id`。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 发布 ID，如 `paper-agent@0.4.2` |
| `agent_key` | `VARCHAR(64)` 逻辑引用 → `agents.agent_key` | 所属 Agent |
| `version` | `VARCHAR(32)` | 发布版本，如 `0.4.2` |
| `manifest_json` | `JSON` | 规范化发布清单（不含 `signature`）；含发布 ID、制品/镜像摘要、能力、契约版本和 `signingKeyId` |
| `manifest_sha256` | `CHAR(64)` | 规范化清单的 SHA-256 |
| `bundle_digest` | `CHAR(64)` | AgentBundle 制品摘要，从清单提取以便查询 |
| `eval_image_digest` | `CHAR(64)` | 评测镜像摘要，从清单提取以便查询 |
| `contract_version` | `VARCHAR(32)` | 契约版本，从清单提取以便兼容筛选 |
| `capabilities_json` | `JSON` | 能力列表，从清单提取以便兼容筛选 |
| `signature` | `TEXT` | ES384 签名（P-384 + SHA-384） |
| `signing_key_id` | `VARCHAR(128)` | 签名公钥标识；公钥配置放部署配置，不建表 |
| `published_by` | `VARCHAR(64)` 逻辑引用 → `users.id` | 发布人 |
| `published_at` | `DATETIME(6)` | 发布时间 |
| `notes` | `VARCHAR(512)` NULL | 发布说明 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间（仅元数据/软删除变更） |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；非空后不再用于新运行 |

约束：唯一键 `(agent_key, version)`；发布清单的摘要、签名和提取列必须与 `manifest_json` 一致；发布后不可修改。

### 4.4 `model_deployments`

不可变模型部署快照。修改模型标识、访问模式、修订或生成参数时创建新行，不原地修改；`enabled` 可单独启停。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 如 `md-demo-standard` |
| `display_name` | `VARCHAR(128)` | 页面展示名称，如 `Demo · Standard` |
| `provider` | `VARCHAR(64)` | 供应商标识，对应 API 的 `modelProvider` |
| `model_id` | `VARCHAR(128)` | 模型标识，如 `local-stub-standard` |
| `model_mode` | `VARCHAR(24)` | `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`；阶段 1 默认 `LOCAL_ENDPOINT` |
| `revision_label` | `VARCHAR(64)` | 修订或指纹标签，如 `stub-v1` |
| `revision_status` | `VARCHAR(16)` | `PINNED` 或 `UNPINNED`；无法固定修订时为 `UNPINNED` |
| `fingerprint` | `CHAR(64)` NULL | 规范化模型配置的稳定摘要；`UNPINNED` 时可为空 |
| `parameters` | `JSON` NULL | 生成参数快照 |
| `endpoint_policy` | `JSON` NULL | 访问模式对应的端点白名单/策略 |
| `enabled` | `TINYINT(1)` | 是否可用于新运行 |
| `created_at` | `DATETIME(6)` | 登记时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；非空后不再作为可选模型 |

### 4.5 `benchmark_cases`

一行代表一个**不可变用例版本**。`C-1031@v3` 是运行和评测集引用的具体记录；修改已审核内容时创建 `C-1031@v4`，旧行不改。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 不可变版本 ID，如 `C-1031@v3` |
| `case_key` | `VARCHAR(32)` | 稳定业务键，如 `C-1031` |
| `version` | `VARCHAR(16)` | 版本显示值，如 `v3` |
| `title` | `VARCHAR(256)` | 用例标题 |
| `case_type` | `VARCHAR(24)` | `QA`（问答核对）、`CITATION_CHECK`（引用核查）、`TASK`（执行任务） |
| `status` | `VARCHAR(24)` | `DRAFT`、`IN_REVIEW`、`CHANGES_REQUESTED`、`APPROVED` |
| `corpus_rev` | `VARCHAR(128)` | 冻结语料修订，如 `transferattack-wiki@706a2d4` |
| `source_refs` | `JSON` NULL | 来源定位：论文、章节/表格、反馈 ID 等 |
| `prompt` | `TEXT` | 评测输入；API 的 `input` 对应本字段 |
| `expectation` | `JSON` NULL | 预期回答要点或预期产物；API 的 `expectation` 对应本字段 |
| `rubric` | `TEXT` | 评分标准和通过条件 |
| `author_id` | `VARCHAR(64)` 逻辑引用 → `users.id` | 作者 |
| `reviewed_by` | `VARCHAR(64)` NULL，逻辑引用 → `users.id` | 最近一次审核人 |
| `reviewed_at` | `DATETIME(6)` NULL | 最近一次审核时间 |
| `review_reason` | `VARCHAR(1000)` NULL | 退回或审核理由 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 草稿或审核状态最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；已发布版本仍由历史运行引用，不物理删除 |

约束：唯一键 `(case_key, version)`；`APPROVED` 后内容字段不可更新，只能新建版本；审核人/时间/理由记录最近一次审核，历史审核如需逐条保留再增加审计结构。

### 4.6 `benchmark_suites`

一行代表一个冻结的评测集版本。`total_cases` 由 `case_ids` 的数组长度得出，不单独存储；`suite_key` + `version_no` 用于把同系列版本归组，不另建评测集主表和版本表。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 不可变评测集版本 ID，如 `SV-2026.12-03`；对应 API 的 `benchmarkSuiteId` |
| `suite_key` | `VARCHAR(64)` | 系列键，如 `SV-2026.12` |
| `version_no` | `INT UNSIGNED` | 系列内版本号，如 `3` |
| `name` | `VARCHAR(256)` | 评测集名称 |
| `description` | `VARCHAR(512)` NULL | 用途说明 |
| `purpose` | `VARCHAR(16)` | `REGRESSION`、`TRAIN`、`VAL`、`TEST` |
| `corpus_rev` | `VARCHAR(128)` | 该版本固定的语料修订 |
| `case_ids` | `JSON` | 有序的 `benchmark_cases.id` 数组；发布后不再修改 |
| `compatible_agents` | `JSON` | 兼容的 `agent_key` 数组；作为发布时兼容快照，不随 Agent 能力自动漂移 |
| `published_by` | `VARCHAR(64)` 逻辑引用 → `users.id` | 发布人 |
| `published_at` | `DATETIME(6)` | 发布时间 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间（仅元数据/软删除变更） |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；已发布版本不物理删除，历史运行仍可读取 |

约束：唯一键 `(suite_key, version_no)`；发布时由应用校验 `case_ids` 中每个用例均存在、为 `APPROVED`，且 `benchmark_cases.corpus_rev = benchmark_suites.corpus_rev`；`compatible_agents` 中的 Agent 均存在；发布后不可原地修改。

### 4.7 `benchmark_runs`

一次评测运行及其冻结配置。运行创建时按评测集成员预生成 `benchmark_results` 行（初始状态 `NOT_RUN`），因此不再存 `total_cases`、`executed_cases`、`passRate` 等冗余计数。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 运行 ID，如 `RUN-2412` |
| `agent_key` | `VARCHAR(64)` 逻辑引用 → `agents.agent_key` | 被测 Agent |
| `agent_release_id` | `VARCHAR(64)` NULL，逻辑引用 → `agent_releases.id` | 常规运行和 RSI 基线运行的正式发布 |
| `candidate_version` | `VARCHAR(64)` NULL | RSI 候选版本标签；候选采用前不在 `agent_releases` |
| `rsi_experiment_id` | `VARCHAR(64)` NULL，逻辑引用 → `rsi_experiments.id` | 所属 RSI 实验 |
| `rsi_round_no` | `INT UNSIGNED` NULL | 所属 RSI 轮次；与 `rsi_experiment_id` 共同引用 `rsi_rounds` |
| `run_purpose` | `VARCHAR(24)` | `REGRESSION`、`RSI_TRAIN`、`RSI_VAL`、`RSI_TEST` |
| `suite_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_suites.id` | 冻结评测集 |
| `model_deployment_id` | `VARCHAR(64)` 逻辑引用 → `model_deployments.id` | 目标模型部署 |
| `corpus_rev` | `VARCHAR(128)` | 从评测集复制的冻结语料修订 |
| `runtime_profile_digest` | `VARCHAR(64)` | 运行环境摘要；当前前端未提供时默认 `default` |
| `evaluator_version` | `VARCHAR(64)` | 评分器/规则版本；当前前端未提供时默认 `rules-v1` |
| `frozen_manifest_json` | `JSON` | 完整冻结清单：实际解析模型、生成参数、用例快照、评分规则、评审模型、镜像、工具权限、预算和访问边界 |
| `status` | `VARCHAR(24)` | `QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`CANCELLING`、`CANCELLED`、`FAILED` |
| `created_by` | `VARCHAR(64)` 逻辑引用 → `users.id` | 发起人 |
| `rerun_of_run_id` | `VARCHAR(64)` NULL，逻辑引用 → `benchmark_runs.id` | 复跑来源运行 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `started_at` | `DATETIME(6)` NULL | 开始执行时间 |
| `finished_at` | `DATETIME(6)` NULL | 完成、取消或失败时间 |
| `updated_at` | `DATETIME(6)` | 最近状态更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；历史运行默认保留，只做软删除 |

约束：

- `agent_release_id` 与 `candidate_version` 二选一：正常 `REGRESSION` 运行和 RSI 基线运行使用 `agent_release_id`；RSI 候选运行使用 `candidate_version`。
- `candidate_version` 非空时必须填写 `rsi_experiment_id`；`run_purpose` 为 `RSI_TRAIN`/`RSI_VAL`/`RSI_TEST` 时必须填写 `rsi_experiment_id` 和 `rsi_round_no`。
- `frozen_manifest_json` 在运行创建后不可修改；复跑复制原运行清单，生成新运行并写入 `rerun_of_run_id`。
- `agent_key`、`corpus_rev`、`runtime_profile_digest`、`evaluator_version` 是从冻结清单/评测集提取的可比性查询列，属于受控快照：写入时必须与 `benchmark_suites` 和 `frozen_manifest_json` 一致，禁止调用方单独修改。若两者不一致，以冻结清单为准并拒绝该写入。

索引：`(agent_key, suite_id, model_deployment_id, created_at)` 用于范围筛选和趋势；`(rsi_experiment_id, rsi_round_no, run_purpose)` 用于 RSI 轮次查询；`(status)` 用于运行列表。

### 4.8 `benchmark_results`

逐例结果。一个运行 × 一个用例只有一行，人工复核更新本行；`auto_verdict` 保留自动判定，当前 `verdict` 为最终展示值。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 稳定结果 ID，对应 API 的 `resultId` |
| `run_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_runs.id` | 所属运行 |
| `case_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_cases.id` | 固定的用例版本 |
| `verdict` | `VARCHAR(24)` | 当前判定：`NOT_RUN`、`PASSED`、`FAILED`、`PENDING_REVIEW`、`INFRA_ERROR` |
| `auto_verdict` | `VARCHAR(24)` | 自动评分首次判定，保留复核前证据 |
| `score` | `DECIMAL(6,4)` NULL | 规则得分；人工复核后可更新 |
| `duration_ms` | `INT UNSIGNED` NULL | 用例执行耗时 |
| `reason` | `TEXT` NULL | 自动评分或规则判定理由 |
| `evidence_json` | `JSON` NULL | 结构化证据数组；每项含 `evidenceId`、类型、摘要和定位，供报告/证据接口按 ID 访问 |
| `reviewed_by` | `VARCHAR(64)` NULL，逻辑引用 → `users.id` | 最近人工复核人 |
| `reviewed_at` | `DATETIME(6)` NULL | 最近复核时间 |
| `review_note` | `VARCHAR(1000)` NULL | 复核理由；不覆盖自动 `reason` 和 `evidence_json` |
| `created_at` | `DATETIME(6)` | 结果行创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；结果历史默认保留，不物理删除 |

约束：唯一键 `(run_id, case_id)`。人工复核遵循 API 约定，只接受 `PENDING_REVIEW` 的记录，更新 `verdict` 后由查询重新计算 `decidableCount`；`decidableCount` 不是数据库列。当前阶段 1 前端假数据允许编辑已完成运行的结果，接入后端时应收窄到该规则。若后续明确允许改判已完成结果，使用 `auto_verdict` 保留原判定、`reviewed_*` 保留最近复核，不另建历史表。

前端当前假数据标签与数据库值的对应关系：

| 前端假数据 | 数据库/API 值 |
| --- | --- |
| `PENDING` | `NOT_RUN` |
| `PASS` | `PASSED` |
| `FAIL` | `FAILED` |
| `NEEDS_REVIEW` | `PENDING_REVIEW` |
| 运行异常（UI 错误态） | `INFRA_ERROR` |

派生口径如下，均由 `benchmark_results` 计算：

- `totalCount` = 该运行的 `benchmark_results` 行数；
- `executedCount` = `verdict <> 'NOT_RUN'` 的行数；
- `decidableCount` = `PASSED` + `FAILED`；
- `passRate` = `PASSED / decidableCount`，分母为 0 时返回 `null`；
- `coverageRate` = `decidableCount / totalCount`，分母为 0 时返回 `null`；
- `needsReview` = `PENDING_REVIEW` 的行数。

### 4.9 `benchmark_baselines`

每个可比作用域只保存一条当前基线；“设为基线”更新对应行，旧运行仍保留在 `benchmark_runs` 中，不另建基线历史表。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `agent_key` | `VARCHAR(64)` PK | Agent |
| `suite_id` | `VARCHAR(64)` PK | 评测集版本 |
| `model_deployment_id` | `VARCHAR(64)` PK | 目标模型部署 |
| `runtime_profile_digest` | `VARCHAR(64)` PK | 运行环境摘要，与运行冻结值一致 |
| `evaluator_version` | `VARCHAR(64)` PK | 评分器/规则版本，与运行冻结值一致 |
| `run_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_runs.id` | 当前基线运行 |
| `set_by` | `VARCHAR(64)` 逻辑引用 → `users.id` | 指定人 |
| `set_at` | `DATETIME(6)` | 指定时间 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；删除当前基线后按作用域回退到无基线或历史运行 |

约束：主键为五字段组合；`run_id` 必须存在、配置与作用域五字段一致，且为 `COMPLETED` 或 `REVIEW_REQUIRED` 并至少有 1 条可判定结果。前端当前的 `agentKey::suiteVersionId::modelDeploymentId` 是这五字段作用域在默认运行配置下的简写。

### 4.10 `feedback`

用户授权反馈。首期把可审核、可脱敏展示的内容保存在一行中，不另建 `feedback_evidence` 表；需要上传原始文件或附件时再增加对象存储字段/证据表。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 反馈 ID，如 `FB-301` |
| `user_id` | `VARCHAR(64)` 逻辑引用 → `users.id` | 提交账户 |
| `agent_key` | `VARCHAR(64)` 逻辑引用 → `agents.agent_key` | 相关 Agent |
| `agent_release_id` | `VARCHAR(64)` NULL，逻辑引用 → `agent_releases.id` | 产生该回答的发布；历史/演示数据可为空 |
| `agent_version` | `VARCHAR(32)` | 产生该回答的 Agent 版本快照 |
| `corpus_rev` | `VARCHAR(128)` | 相关语料修订 |
| `model_deployment_id` | `VARCHAR(64)` NULL，逻辑引用 → `model_deployments.id` | 标准模型部署引用；BYOK 或其他未登记模型可为空 |
| `model_mode` | `VARCHAR(24)` | 必填模型归因：`PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK` |
| `model_provider` | `VARCHAR(64)` | 必填模型供应商快照 |
| `model_id` | `VARCHAR(128)` | 必填模型标识快照 |
| `rating` | `VARCHAR(8)` | `UP` 或 `DOWN` |
| `status` | `VARCHAR(16)` | `PENDING`、`CONVERTED`、`IGNORED`、`REVOKED` |
| `summary` | `VARCHAR(512)` | 列表摘要 |
| `question` | `TEXT` | 已脱敏的用户问题 |
| `evidence_excerpt` | `TEXT` | 已脱敏、用户确认展示的回答/证据片段 |
| `consent_scope` | `JSON` NULL | 用户确认共享的范围：原因、片段、文件/产物等 |
| `source_device_id` | `VARCHAR(64)` NULL | 来源设备；真实客户端提交必填，历史导入可为空 |
| `source_message_id` | `VARCHAR(128)` NULL | 本机回答标识；真实客户端提交必填，历史导入可为空 |
| `client_op_id` | `VARCHAR(128)` NULL | 客户端提交幂等键；真实客户端提交必填，历史导入可为空 |
| `converted_case_id` | `VARCHAR(64)` NULL，逻辑引用 → `benchmark_cases.id` | 已转化出的待审核用例 |
| `revoked_at` | `DATETIME(6)` NULL | 用户撤销共享的时间；非空后不再返回证据正文 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近审核/更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；非空后不进入审核列表，历史标识保留 |

约束与约定：

- 真实客户端提交时，`model_mode`、`model_provider`、`model_id`、`source_device_id`、`source_message_id`、`client_op_id` 必填；API 校验模型三元组与本机记录一致，缺失或不一致返回 `422 INVALID_MODEL_ATTRIBUTION`。
- 唯一索引 `(user_id, source_device_id, source_message_id)` 用于同账户同设备同回答去重；唯一索引 `(source_device_id, client_op_id)` 用于提交重试幂等。空值只用于演示/历史导入，不参与去重。
- `CONVERTED` 时写入 `converted_case_id`；`IGNORED` 后不再进入待审核列表；撤销时写入 `revoked_at` 并将 `status` 置为 `REVOKED`，保留审计记录但隐藏正文与证据。`status = 'REVOKED'` 与 `revoked_at IS NOT NULL` 必须同时成立，不能出现状态与时间不一致。
- `agent_release_id` 非空时，`agent_version` 必须与对应发布版本一致；`model_deployment_id` 非空时，`model_mode`/`model_provider`/`model_id` 必须与该模型部署快照一致。只有历史导入或 BYOK/未登记模型才允许只保留空的部署 ID，并必须填写完整模型三元组。
- 当前前端假数据未携带模型归因和设备幂等字段，接入后端时应补齐；第一版前端可不显示，但提交请求必须携带。

### 4.11 `rsi_experiments`

RSI 离线实验的配置、执行状态与采用状态。`execution_status` 对齐执行器的生命周期，`adoption_status` 对齐维护台的候选采用/回退操作；API 返回的单个 `status` 优先显示采用状态，未进入采用阶段时显示执行状态。

**单一来源约定：**轮次数、候选版本和最终选择理由以 `rsi_rounds` 为准；实验表只保存当前选中的轮次指针与冻结配置。`rounds`、`val_delta_pp`、`test_delta_pp` 不落库，查询时由 `rsi_rounds` / `benchmark_runs` 计算。若为了保留“选择当时已确认的最终结果”需要冻结快照，必须在字段说明中明确标注为 `*_snapshot`；该快照只用于历史复核，不参与实时判定与采用校验。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `VARCHAR(64)` PK | 实验 ID，如 `RSI-108` |
| `agent_key` | `VARCHAR(64)` 逻辑引用 → `agents.agent_key` | 被优化 Agent |
| `base_release_id` | `VARCHAR(64)` 逻辑引用 → `agent_releases.id` | 初始基线发布 |
| `selected_round_no` | `INT UNSIGNED` NULL | 最终选中的 `rsi_rounds.round_no`；未选择候选时为空，候选版本和选择理由从该轮读取 |
| `target_scope` | `VARCHAR(512)` | 允许改动的 Prompt/Skill 范围 |
| `target_model_deployment_id` | `VARCHAR(64)` NOT NULL，逻辑引用 → `model_deployments.id` | 训练、验证、测试共用的固定目标模型 |
| `runtime_profile_digest` | `VARCHAR(64)` | 冻结运行环境摘要 |
| `evaluator_version` | `VARCHAR(64)` | 冻结评分器/规则版本 |
| `optimizer_resource` | `VARCHAR(256)` NULL | Proposer、Memory、Reflection 等优化器资源版本 |
| `train_suite_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_suites.id` | 训练评测集 |
| `val_suite_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_suites.id` | 验证评测集 |
| `test_suite_id` | `VARCHAR(64)` 逻辑引用 → `benchmark_suites.id` | 独立测试评测集 |
| `budget_json` | `JSON` NULL | 轮次、Token、时间或成本预算 |
| `execution_status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED`、`FAILED` |
| `adoption_status` | `VARCHAR(24)` | `NONE`、`CANDIDATE_READY`、`ADOPTED`、`ROLLED_BACK`、`SUPERSEDED` |
| `summary` | `TEXT` NULL | 结论、目标范围说明或失败原因；不承载聚合指标 |
| `created_by` | `VARCHAR(64)` 逻辑引用 → `users.id` | 发起人 |
| `adopted_by` | `VARCHAR(64)` NULL，逻辑引用 → `users.id` | 采用人 |
| `adopted_at` | `DATETIME(6)` NULL | 采用时间 |
| `rolled_back_by` | `VARCHAR(64)` NULL，逻辑引用 → `users.id` | 回退人 |
| `rolled_back_at` | `DATETIME(6)` NULL | 回退时间 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近状态更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；实验历史默认保留，只做软删除 |

约束与流程：

- `target_model_deployment_id`、`runtime_profile_digest`、`evaluator_version`、`created_by` 必填；`train_suite_id`、`val_suite_id`、`test_suite_id` 必须属于对应用途，且逻辑 `case_key` 在三集合中互斥。
- `selected_round_no` 非空时必须指向本实验存在的 `rsi_rounds` 行；对外返回 `candidateVersion`、最终 `selectorReason` 和 `rounds` 时从该轮/轮次集合派生，不接受调用方单独写入。
- `valDelta`、`testDelta` 由初始基线和最终候选在同一评测集内的运行结果计算；计算口径固定为百分点差值（`+6.80`）。如果独立测试中途失败，差值返回 `null` 并显示“未完成”，不得复用上一轮数值。人工复核导致结果变化时，实时查询值随最新 `verdict` 更新；如已展示过选择当时的值，只能读取明确标注的 snapshot，不得把 snapshot 写回实时字段。
- R06 起 `GET /api/v1/admin/rsi-experiments/{id}` 实时派生 `baselineValidation`、`rounds[i].valComparison`/`trainRun`、`independentTest`（`h0`/`ht`/`testDelta`/`valDelta`/`testIncomplete`/`warning`/`cases`/`hTEqualsH0`）与 `usage.usedCaseExecutions`；`test_h0`/`test_ht` 由 `benchmark_runs` 的 `run_purpose='RSI_TEST'` + `rsi_experiment_id` + 候选归属派生，`testDelta` 为百分点差值保留 2 位小数；`testIncomplete=true` 时 `testDelta` 严格为 `null`。`finalize` 在 `INDEPENDENT_TESTING`（或带 `allowFromRunning=true` 的 `RUNNING` 补救路径）下写入终态：测试完整完成 → `COMPLETED` + `CANDIDATE_READY`；测试不完整 → `COMPLETED_INCOMPLETE_TEST` + `NONE`；预算耗尽 → `BUDGET_EXHAUSTED` + `NONE`。内部 `GET /internal/v1/rsi/experiments/{id}` 额外返回只读 `rounds`（供执行器按 `candidate_version` 复用预登记行），不向优化器角色暴露。
- 采用候选时：在 `agent_releases` 中登记候选版本（如尚未存在），更新 `agents.active_release_id`，将本次 `adoption_status` 置为 `ADOPTED`，同一 Agent 之前处于 `ADOPTED` 的实验改为 `SUPERSEDED`，并写入 `adopted_by`/`adopted_at`。
- 回退时：把 `agents.active_release_id` 切回 `base_release_id`，将本次 `adoption_status` 置为 `ROLLED_BACK`，写入 `rolled_back_by`/`rolled_back_at`。
- 阶段 1 未接入真实执行器时，前端演示数据可以只填 `execution_status='RUNNING'`、`adoption_status='NONE'` 及目标模型占位值；接入执行器后由服务端写入完整状态。

### 4.12 `rsi_rounds`

每轮 RSI 迭代的候选、选择理由和差异引用。它只为 RSI 详情接口的“迭代记录/候选差异”提供明细，不承载其他评测运行；验证/独立测试结果通过 `benchmark_runs` 关联计算。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `experiment_id` | `VARCHAR(64)` PK，逻辑引用 → `rsi_experiments.id` | 所属实验 |
| `round_no` | `INT UNSIGNED` PK | 轮次号，从 1 递增 |
| `status` | `VARCHAR(24)` | `RUNNING`、`COMPLETED`、`FAILED`、`CANCELLED` |
| `parent_version` | `VARCHAR(64)` | 本轮父版本标签 |
| `candidate_version` | `VARCHAR(64)` | 本轮候选版本标签；本行是本轮候选身份的唯一来源 |
| `candidate_diff` | `JSON` NULL | 改动文件、Prompt/Skill 路径和变更摘要/差异引用 |
| `selector_reason` | `TEXT` NULL | 本轮晋级/保留/退回原因（如覆盖率、零退化、通过率条件）；不保存派生 `val_delta_pp` |
| `summary` | `TEXT` NULL | 本轮执行摘要 |
| `created_at` | `DATETIME(6)` | 创建时间 |
| `updated_at` | `DATETIME(6)` | 最近更新时间 |
| `deleted_at` | `DATETIME(6)` NULL | 软删除时间；历史轮次默认保留，只做软删除 |

R06 起 `rsi_rounds` 增加以下列（迁移 `V004`）：`bundle_digest CHAR(64) NULL`（全量 Bundle 摘要，与 `benchmark_runs.bundle_digest` 一致）、`memory_version VARCHAR(64) NULL`（`mem-` + Memory 快照摘要前 12 位，无演化快照时为 `mem-initial`）、`reflection_version VARCHAR(64) NULL`（`ref-` + proposer `revisionRef` 摘要前 12 位，Reflection 关闭或未修订为空）、`selector_reason_code VARCHAR(64) NULL`（`ACCEPTED`/`REGRESSION_ON_PASSED_CASES`/`PASS_RATE_NOT_IMPROVED`/`COVERAGE_DECREASED`/`NOT_COMPARABLE`/`CANDIDATE_EVALUATION_FAILED`/`NO_EFFECTIVE_CHANGE`/`TARGET_VIOLATION`）。`candidate_version` 为内容寻址的 `cand-` + 全量 Bundle 摘要前 16 位；`summary` 为本轮提议调用与优化器模型的 JSON 摘要（`proposeCallId`、`proposerRevisionRef`、`outcomeKind`）。轮次行由桥接在候选评测前以 `RUNNING` 预登记，`/rounds/persist` 在 `RUNNING`/`INDEPENDENT_TESTING` 下以相同 `candidate_version` 幂等覆盖为 `COMPLETED`；不同候选复用同一 `round_no` 返回 `409 ROUND_CANDIDATE_CONFLICT`。

约束：主键 `(experiment_id, round_no)`；训练、验证运行通过 `benchmark_runs` 的 `(rsi_experiment_id, rsi_round_no, run_purpose)` 关联，不在本表重复保存运行 ID。验证集/独立测试集差值由关联运行和 `benchmark_results` 实时计算；同一 `(experiment_id, round_no, run_purpose)` 如存在复跑，按运行创建时间取该用途的最终有效运行（或报告显式列出全部复跑），不得在轮次行缓存单一 delta。`rsi_rounds.candidate_diff` 保存候选差异事实，不包含模型/评分派生结果。

## 5. 页面与表的使用关系

| 页面 | 主要读取 | 主要写入 |
| --- | --- | --- |
| 评测概览 | `agents`、`agent_releases`、`benchmark_suites`、`model_deployments`、`benchmark_runs`、`benchmark_results`、`benchmark_baselines` | 无（设置基线从运行/报告页发起） |
| 用例库 | `benchmark_cases`、`benchmark_suites`、`users` | `benchmark_cases` |
| 评测集 | `benchmark_suites`、`benchmark_cases`、`users` | `benchmark_suites` |
| 评测运行 | `benchmark_runs`、`benchmark_results`、`agent_releases`、`model_deployments`、`rsi_experiments`、`rsi_rounds` | `benchmark_runs`、`benchmark_results` |
| 结果与对照 | `benchmark_runs`、`benchmark_results`、`benchmark_baselines` | `benchmark_baselines` |
| 反馈与 RSI | `feedback`、`benchmark_cases`、`rsi_experiments`、`rsi_rounds`、`agents`、`agent_releases`、`model_deployments` | `feedback`、`benchmark_cases`、`rsi_experiments`、`rsi_rounds`、`agent_releases`、`agents` |

### 5.1 前端字段与数据库映射

| 前端对象/字段 | 数据库来源 | 说明 |
| --- | --- | --- |
| `agent.agentKey` / `name` / `description` | `agents.agent_key` / `name` / `description` | 直接对应 |
| `agent.activeRelease` | `agent_releases.version`（通过 `agents.active_release_id` 关联） | 当前发布显示版本；返回时可同时带 `releaseId` |
| `agent.releases[]` | `agent_releases` 中按 `agent_key` 查询的 `version` | 前端展示版本列表，后端按发布时间倒序返回 |
| `case.caseId` / `version` | `benchmark_cases.case_key` / `version`；`benchmark_cases.id` 形如 `C-1031@v3` | 行展示拆成 `caseId` + `version`；评测集成员的 `C-1031@v3` 等于 `id` |
| `case.type` | `benchmark_cases.case_type` | `问答核对→QA`、`引用核查→CITATION_CHECK`、`执行任务→TASK` |
| `case.author` / `updatedAt` | `users.display_name`（`author_id`） / `updated_at` | 返回时展开用户名或显示名 |
| `case.title` / `status` / `corpusRev` / `prompt` / `rubric` | `benchmark_cases.title` / `status` / `corpus_rev` / `prompt` / `rubric` | 直接对应 |
| `suite.suiteVersionId` | `benchmark_suites.id` | 对应 API 的 `benchmarkSuiteId` |
| `suite.name` / `purpose` / `corpusRev` / `publishedAt` | `benchmark_suites.name` / `purpose` / `corpus_rev` / `published_at` | 直接对应 |
| `suite.members[]` | `benchmark_suites.case_ids` JSON 数组 | 数组元素为 `benchmark_cases.id`，保持顺序 |
| `suite.agents[]` | `benchmark_suites.compatible_agents` JSON 数组 | 发布时兼容 Agent 快照 |
| `suite.totalCases` | `JSON_LENGTH(benchmark_suites.case_ids)` | 不落库；真实数据中 `members` 必须包含完整成员 |
| `modelDeployment.*` | `model_deployments.id` / `display_name` / `model_id` / `revision_label` | 其余字段供模型归因和可比性使用 |
| `run.runId` / `status` / `createdAt` | `benchmark_runs.id` / `status` / `created_at` | 运行状态枚举与前端一致 |
| `run.agentKey` / `corpusRev` | `benchmark_runs.agent_key` / `corpus_rev` | 直接对应 |
| `run.agentVersion` | `agent_releases.version`（`agent_release_id`）或 `benchmark_runs.candidate_version` | 正式运行和 RSI 候选运行分别取值 |
| `run.suiteVersionId` | `benchmark_runs.suite_id` | 与 `benchmark_suites.id` 一致 |
| `run.modelDeploymentId` / `modelLabel` / `modelName` / `modelId` / `revisionLabel` | `benchmark_runs.model_deployment_id` / `model_deployments` 对应字段 | `modelLabel` 等展示字段由 `display_name`、`model_id`、`revision_label` 组合 |
| `run.createdBy` / `dateLabel` | `users.display_name`（`created_by`） / `created_at` 格式化 | 返回时展开创建人，日期标签由前端格式化 |
| `run.totalCases` / `executedCases` / `basePassed` / `baseFailed` | `benchmark_results` 聚合 | 不落库；真实运行应返回完整逐例结果，不能只返回展示样例 |
| `run.caseResults[].caseId` / `title` / `score` / `verdict` | 前端 `caseId` 对应 `benchmark_cases.case_key`；结果实际引用 `benchmark_results.case_id`（具体版本 ID） / 关联 `title` / `score` / `verdict` | API 返回时同时带 `benchmarkCaseId`；`verdict` 按前端假数据映射表转换 |
| `run.caseResults[].evidence` | `benchmark_results.evidence_json` 中的 `summary` | 后端可合并为展示文本；人工复核理由单独来自 `review_note` |
| `baselines[scopeKey]` | `benchmark_baselines` 五字段作用域 + `run_id` | 前端 `agentKey::suiteVersionId::modelDeploymentId` 对应默认 `runtime_profile_digest`/`evaluator_version` 下的作用域 |
| `feedback.feedbackId` / `agentVersion` / `createdAt` | `feedback.id` / `agent_version` / `created_at` | `feedback.userLabel` 来自 `users.display_name` |
| `feedback.agentKey` / `corpusRev` / `rating` / `summary` / `question` | `feedback.agent_key` / `corpus_rev` / `rating` / `summary` / `question` | 直接对应 |
| `feedback.sanitizedExcerpt` / `convertedCaseId` | `feedback.evidence_excerpt` / `converted_case_id` | 仅在已授权且未撤销时返回正文 |
| `feedback.status` | `feedback.status` | 前端已有 `PENDING`/`CONVERTED`/`IGNORED`；`REVOKED` 需在接入时补展示/过滤 |
| `rsi.expId` / `agentKey` / `baseVersion` / `candidateVersion` | `rsi_experiments.id` / `agent_key` / `base_release_id` 对应版本 / `rsi_rounds.candidate_version`（通过 `selected_round_no` 定位） | 最终候选版本从选中轮次派生；实验表不重复保存 |
| `rsi.targetScope` / `summary` | `rsi_experiments.target_scope` / `summary` | 直接对应 |
| `rsi.trainSuite` / `valSuite` / `testSuite` | `train_suite_id` / `val_suite_id` / `test_suite_id` | 均为 `benchmark_suites.id` |
| `rsi.valDelta` / `testDelta` | 由 `benchmark_runs` + `benchmark_results` 实时计算 | 数据库不存派生列；冻结选择时可保存明确标注的 snapshot，但不得当作可复算事实 |
| `rsi.status` / `rounds` / `createdAt` | `adoption_status` + `execution_status` 合成 / `COUNT(rsi_rounds)` / `created_at` | 采用状态优先展示；逐轮明细来自 `rsi_rounds` |
| `entryMode`、选中 Agent/评测集/模型、页签和筛选状态 | 不落库 | 仅属于前端会话状态，保存在 `sessionStore` |

### 5.2 接入后端时需要同步的前端适配项

1. **评测集 ID 命名**：前端当前统一叫 `suiteVersionId`，后端返回 `benchmarkSuiteId`（等于 `benchmark_suites.id`）。字段映射可在 API 适配层完成，但不应同时维护两套业务 ID。
2. **假数据中的成员和结果只是展示样例**：例如 `members` 只有 4 条而 `totalCases` 为 42，`caseResults` 只有 4 条而 `executedCases` 为 18。接真实后端时应以完整 `case_ids`/`benchmark_results` 为准；数据库不再保存 `totalCases`、`basePassed`、`baseFailed` 等冗余计数。
3. **结果判定、版本定位和证据结构**：前端 `PASS`/`FAIL`/`NEEDS_REVIEW`/`PENDING` 要映射为 `PASSED`/`FAILED`/`PENDING_REVIEW`/`NOT_RUN`；前端当前 `caseResults[].caseId` 是 `case_key`（如 `C-1031`），而数据库结果引用具体版本 `benchmark_cases.id`（如 `C-1031@v3`）。接后端时结果行需同时返回 `benchmarkCaseId`（或 `caseVersion`）和 `resultId`；`evidence` 字符串由 `evidence_json` 的摘要生成，复核按钮和证据接口使用 `benchmark_results.id` 作为 `resultId`。
4. **可比作用域**：前端当前只按 Agent、评测集、模型三个字段判断 `sameSuite/sameCorpus/sameModel`；后端作用域还包含 `runtime_profile_digest` 和 `evaluator_version`（默认 `default`/`rules-v1`）。出现非默认值时，前端对照页必须展示并参与可比性判断。
5. **反馈字段**：当前前端假数据没有 `model_mode`/`model_provider`/`model_id`，也没有 `source_device_id`/`source_message_id`/`client_op_id`。接后端时这些字段由本机 Host 自动带入，前端至少需要显示模型归因，并处理 `REVOKED` 状态。
6. **RSI 字段**：当前假数据没有目标模型、预算、优化器资源和创建人。未接入真实执行器前，后端创建实验时补默认目标模型和运行配置；前端详情页可继续只显示现有汇总，`rsi_rounds` 的数据按页面需要逐步展示。`rounds`、最终候选版本和选择理由分别从轮次集合/选中轮次派生，不在实验表缓存；如接口为了冻结“选择当时”结果返回 snapshot，字段名和语义必须明确标注。
7. **Agent 发布**：当前前端只显示版本字符串；接后端后版本来自 `agent_releases`，种子数据也要填签名清单/摘要占位值，否则无法通过发布检查。

## 6. 推荐索引

| 表 | 索引/唯一键 | 用途 |
| --- | --- | --- |
| `agent_releases` | `UNIQUE (agent_key, version)`；`INDEX (agent_key, published_at)` | 版本定位、发布历史、兼容筛选 |
| `benchmark_cases` | `UNIQUE (case_key, version)`；`INDEX (status)` | 用例列表、审核筛选、版本定位 |
| `benchmark_suites` | `UNIQUE (suite_key, version_no)`；`INDEX (purpose, published_at)` | 评测集系列、用途/时间筛选 |
| `benchmark_runs` | `INDEX (agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version, created_at)`；`INDEX (rsi_experiment_id, rsi_round_no, run_purpose)`；`INDEX (status)` | 范围筛选、趋势、RSI 轮次和运行列表 |
| `benchmark_results` | 主键 `id`；`UNIQUE (run_id, case_id)`；`INDEX (verdict)` | 运行详情、汇总和对照 |
| `benchmark_baselines` | 主键五字段；`INDEX (run_id)` | 按作用域查基线、反查基线运行 |
| `feedback` | `INDEX (status, revoked_at, created_at)`；`UNIQUE (user_id, source_device_id, source_message_id)`；`UNIQUE (source_device_id, client_op_id)` | 待审核列表、幂等和去重 |
| `rsi_experiments` | `INDEX (agent_key, adoption_status, execution_status)` | RSI 列表和按 Agent 查询 |
| `rsi_rounds` | 主键 `(experiment_id, round_no)` | 按实验读取迭代记录 |
| 所有普通表 | 必须包含 `created_at`、`updated_at`、`deleted_at` | 业务审计与软删除；流水表例外仅适用于后续纯追加事件表 |

## 7. 首期明确不建的表

| 不建的表 | 原因 / 替代方式 |
| --- | --- |
| `workspace`、`workspace_sync_*`、`file`、`conversation`、`task` 等云端表 | 工作区、文件、会话和任务只在用户设备；云端不保存跨设备副本 |
| 阶段 1 本机 SQLite 表 | 当前论文工作台使用 DSH 工作区和宿主会话；阶段 1 不加本地持久化层，后续本机持久化按实际字段另建 |
| `benchmark_case_versions`、`benchmark_suite_versions` | `benchmark_cases` / `benchmark_suites` 每次发布一条不可变记录，`case_key + version` 或 `suite_key + version_no` 已能定位版本 |
| `benchmark_suite_cases`、`benchmark_suite_agents` | `benchmark_suites.case_ids` 和 `compatible_agents` 的 JSON 快照已满足当前页面读取；需要大规模反查或跨表约束时再拆 |
| `benchmark_run_attempts`、`benchmark_run_events` | 当前页面只需要运行状态、逐例结果和时间；执行器重试/事件流接入时再补 |
| `corpus_source`、`corpus_revision`、`paper_source` | 首期在相关行保存 `corpus_rev` 字符串，在用例 `source_refs` 保存来源定位；多知识库管理上线时再引入语料表 |
| `evaluator_version`、`rsi_optimizer_artifact` | 运行/实验保存版本字符串和资源标识即可，不单独建评分器或优化器资源目录 |
| `agent_candidate` | RSI 候选版本和差异保存在 `rsi_rounds`、`benchmark_runs.candidate_version`；`rsi_experiments.selected_round_no` 指向最终选择，采用时才成为 `agent_releases` 行 |
| `answer_feedback`、`feedback_evidence` | 一条 `feedback` 保存已脱敏问题、摘要、证据文本、模型归因和共享范围；上传原始附件时再增加对象存储/证据结构 |
| `operation_audit` | 首期用各表的操作人/时间字段保留必要信息；需要不可变审计流水时再建 |
| `auth_session`、`client_device`、`model_quota_usage`、签名公钥表 | 认证会话/设备由认证和客户端层处理；模型网关配额属于阶段 6；签名公钥放部署配置/KMS，首期不建表 |

## 8. 演进规则

- 新增页面或流程时，先判断能否复用现有表的新字段/JSON；只有出现独立生命周期、独立查询或权限边界时才新增表。
- 任何“版本”需求优先采用“新行 + 新 ID”，不再增加对应的 `*_versions` / `*_items` 表。
- `benchmark_cases` 被 `benchmark_suites.case_ids` 引用后不得删除或改写内容；`benchmark_suites` 发布后修改成员必须发布新版本。
- `agent_releases` 的签名清单、摘要和提取列必须原子写入；验签失败或摘要不一致时不能切换 `agents.active_release_id`。
- RSI 候选在采用前只存在于 `rsi_rounds`、`benchmark_runs.candidate_version`，最终选择由 `rsi_experiments.selected_round_no` 指向轮次；采用时才进入 `agent_releases`，回退只切换 `agents.active_release_id`，不删除历史。
- 人工复核按 API 只处理 `PENDING_REVIEW`；如后续允许复核已完成结果，使用 `auto_verdict`/`reviewed_*` 保留原判定和最近复核信息，再根据审计要求决定是否新增历史表。
- 当评测集成员规模、跨表引用查询、证据对象或审计要求超过 JSON/单表承载能力时，再用真实查询和验收数据拆分关联表或历史表。
