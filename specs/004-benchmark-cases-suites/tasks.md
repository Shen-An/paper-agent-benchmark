# Tasks · R15 Benchmark 用例审核与评测集发布

**关联变更** `paper-agent-benchmark-platform / R15`。[规格](spec.md) · [计划](plan.md)

## Phase 1 · 用例领域

- [X] T001 新增 `BenchmarkCase`、分页结果领域对象和 `BenchmarkCaseRepository`，实现创建、查询、草稿更新、提交、审核和版本克隆 SQL。
- [X] T002 实现 `BenchmarkCaseService` 的状态机、必填校验、版本递增和错误码。
- [X] T003 实现 `BenchmarkCaseController` 的列表、创建、详情、草稿更新、版本、提交和审核接口。

## Phase 2 · 评测集领域

- [X] T004 实现 `BenchmarkSuiteRepository`，支持草稿容器、版本发布、列表/详情和 JSON 成员读取。
- [X] T005 实现 `BenchmarkSuiteService`，校验成员非空、无重复、全部 `APPROVED`、同一 `corpus_rev`，并计算草稿/发布状态。
- [X] T006 实现 `BenchmarkSuiteController` 的列表、创建、详情、草稿更新和版本发布接口。

## Phase 3 · 验证与文档

- [X] T007 新增 `BenchmarkCaseSuiteApiTest`，覆盖用例生命周期、锁定、新版本、评测集发布校验和历史版本。
- [X] T008 运行 `JAVA_HOME=/tmp/pa-tools /tmp/pa-tools/maven/bin/mvn -f services/benchmark-platform/pom.xml verify`。
- [X] T009 更新 `breakdown.md` 的 R15 规格链接、状态和验证记录。
- [X] T010 接入 DSH Web 维护台同源代理：浏览器经 `/paper-agent-platform` 调用 Spring 平台，创建/提交/审核用例与发布评测集后刷新可从后端重新读取；补充 `node --test`（8/8）并在锁定版 DSH Web `0.2.2-rc.5` 实机复验创建→提交→审核→发布→刷新恢复，已通过用例不暴露重复审核按钮，控制台 0 报错。
- [X] T011 补齐用例库编辑入口：`DRAFT` / `CHANGES_REQUESTED` 用例在操作列与详情弹窗显示“编辑”，表单预填标题、类型、Prompt、评分标准并通过既有 `PUT /benchmark-cases/{id}` 保存；保留语料修订、来源与预期字段，后端保存后回到 `DRAFT` 并清除退回理由，`IN_REVIEW` / `APPROVED` 不显示编辑。`npm run check`、`node --test`（9/9）通过；在锁定版 DSH Web `0.2.2-rc.5` 真实入口验证行内/详情入口、修改保存、刷新恢复、元数据保留与控制台 0 报错，并已恢复被验证用例的原内容与退回修改状态。
- [X] T012 用途枚举改为中英双语展示：发布弹窗选项渲染为“回归评测（REGRESSION）/ 训练集（TRAIN）/ 验证集（VAL）/ 测试集（TEST）”，评测集卡片同步显示中文名称与英文枚举；提交与存储仍保持原枚举值，RSI 用途预留对应双语标签。`npm run check`、`node --test`（10/10）通过；锁定版 DSH Web `0.2.2-rc.5` 真实发布弹窗确认四项双语标签与稳定枚举值一致，控制台 0 报错。

## Dependencies & Execution Order

```mermaid
flowchart LR
    T001 --> T002 --> T003
    T004 --> T005 --> T006
    T003 --> T007
    T006 --> T007 --> T008 --> T009
```
