# Feature Specification · Benchmark 用例审核与评测集发布

**Feature Directory** `specs/004-benchmark-cases-suites`

**Created** 2026-12-23

**Status** 已验证（H2 自动化 `mvn verify` 10/10；锁定版 DSH Web `0.2.2-rc.5` 真实入口完成用例创建/审核/评测集发布/刷新恢复，已通过用例不暴露重复审核按钮；草稿与需修改用例可从用例库行内或详情进入编辑、保存后刷新恢复；评测集用途在界面显示中英文双语，API 枚举值保持不变；真实 MySQL 8.4/Compose 与完整登录/CSRF 待环境联调）

**关联变更** `paper-agent-benchmark-platform / R15`

## 1. 背景

阶段 4 的维护台需要先在云端维护可审核、可版本化的评测用例，再把审核通过的用例发布为冻结评测集。R07 已落地 12 张表、模型部署与 Agent 发布接口；本小需求补齐维护台用例库和评测集页签的真实后端闭环，并在 DSH Web 维护台经同源代理完成创建、审核、发布与刷新恢复联调。

## 2. 范围

### 2.1 本批交付

- 用例接口：
  - `GET /api/v1/admin/benchmark-cases`
  - `POST /api/v1/admin/benchmark-cases`
  - `GET /api/v1/admin/benchmark-cases/{benchmarkCaseId}`
  - `PUT /api/v1/admin/benchmark-cases/{benchmarkCaseId}`
  - `POST /api/v1/admin/benchmark-cases/{benchmarkCaseId}/versions`
  - `POST /api/v1/admin/benchmark-cases/{benchmarkCaseId}/submit`
  - `PUT /api/v1/admin/benchmark-cases/{benchmarkCaseId}/review`
- 评测集接口：
  - `GET /api/v1/admin/benchmark-suites`
  - `POST /api/v1/admin/benchmark-suites`
  - `GET /api/v1/admin/benchmark-suites/{benchmarkSuiteId}`
  - `PUT /api/v1/admin/benchmark-suites/{benchmarkSuiteId}`
  - `POST /api/v1/admin/benchmark-suites/{benchmarkSuiteId}/versions`
- 用例状态：`DRAFT` → `IN_REVIEW` → `APPROVED` / `CHANGES_REQUESTED`；已审核内容锁定，修改必须创建新版本。
- 评测集版本：只有未发布草稿容器可编辑名称/描述；发布新版本时冻结用途、语料修订、有序成员和兼容 Agent。
- 所有跨表引用使用应用层逻辑外键，不创建物理外键。

### 2.2 本批暂不包含

- 评测运行提交、执行器调度、报告、复核、基线和模型矩阵（R16–R18）。
- 真实语料修订导入与管理（R10）。
- 完整登录、CSRF 与角色管理（R08）；沿用 R07 的管理员授权边界和可配置本地测试身份头。

## 3. 数据模型

沿用 `db/schema/V001__initial_schema.sql` 的 `benchmark_cases` 与 `benchmark_suites`：

- 用例版本 ID 为 `case_key@vN`，`case_key + version` 唯一；`case_type` 为 `QA`、`CITATION_CHECK` 或 `TASK`。
- 用例保存 `corpus_rev`、`source_refs`、`prompt`、`expectation`、`rubric`、作者和最近审核信息。
- 评测集以 `id = suite_key-vN` 标识，`suite_key + version_no` 唯一；成员保存在有序 `case_ids` JSON，兼容 Agent 保存在 `compatible_agents` JSON。
- 草稿评测集以空成员、`version_no=0` 保存，API 计算 `status=DRAFT`；发布后成员非空、`status=PUBLISHED`，不可原地修改。

## 4. 验收场景

### UC-01 创建与审核用例

- **WHEN** 管理员创建 `QA` 用例并保存草稿，提交审核后审核通过，**THEN** 用例状态为 `APPROVED`，审核人/时间/理由可查询，再修改内容返回 `409 CASE_VERSION_LOCKED`。

### UC-02 用例退回与修订

- **WHEN** 管理员退回 `IN_REVIEW` 用例且填写理由，**THEN** 状态为 `CHANGES_REQUESTED` 并保存理由；管理员可编辑后重新提交。

### UC-03 发布评测集

- **WHEN** 管理员从已审核且同一语料修订的用例创建评测集版本，**THEN** 平台返回新 `benchmarkSuiteId`，冻结有序成员、用途和兼容 Agent；成员为空、重复或未审核时返回 `422`。

### UC-04 历史版本保留

- **WHEN** 管理员基于已审核用例创建新版本，或基于已发布评测集发布新版本，**THEN** 旧版本仍可查询且旧 ID 不变；修改已发布评测集返回冲突。

## 5. 成功标准

- **SC-001**：完整用例生命周期通过 MockMvc 测试，覆盖草稿、提交、退回、重新提交、批准、锁定和新版本。
- **SC-002**：评测集发布拒绝空集、重复、未审核和跨语料成员，成功发布后可按 ID 和历史版本查询。
- **SC-003**：`mvn -f services/benchmark-platform/pom.xml verify` 通过。
