# Implementation Plan · Benchmark 用例审核与评测集发布

**Branch** `feature/shenan` · **Date** 2026-12-23 · **Spec** [R15](spec.md)

## Summary

在现有 `platform-app` 的 JDBC 分层上增加 Benchmark 用例与评测集领域：用例支持草稿、审核、退回、锁定和新版本；评测集支持草稿容器、冻结版本发布、历史版本保留和成员校验。

## Technical Context

| 项目 | 计划 |
| --- | --- |
| Language/Version | Java 21 |
| Framework | Spring Boot 4、Spring Web MVC、Spring JDBC、Flyway |
| Database | MySQL 8.4 生产；H2 MySQL 模式自动化测试 |
| API | 用例与评测集管理接口，沿用 `/api/v1/admin/**` 权限边界 |
| State | 用例状态落库；评测集草稿/发布状态由成员和版本号计算，不新增表或列 |
| Verification | JUnit 5 + MockMvc + H2/Flyway；Maven verify |

## Constitution Check

| 原则 | 规划与设计复核 |
| --- | --- |
| I. 需求可验收 | UC-01 至 UC-04 覆盖状态流转、审核锁定、发布校验与历史版本。 |
| II. 改动围绕需求 | 只扩展 `benchmark_cases`/`benchmark_suites` 业务，不改动 R07 的模型部署和发布验签行为。 |
| III. 验证覆盖受影响的行为 | 自动化覆盖成功路径和拒绝路径；真实 MySQL 兼容性继续作为环境待验证项。 |

## Project Structure

```text
services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/
├── domain/        BenchmarkCase, BenchmarkSuite, PageResult
├── repository/    BenchmarkCaseRepository, BenchmarkSuiteRepository
├── service/       BenchmarkCaseService, BenchmarkSuiteService
└── web/           BenchmarkCaseController, BenchmarkSuiteController

services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/
└── web/           BenchmarkCaseSuiteApiTest
```

## Implementation Approach

1. 建立用例 repository，完成 ID/版本号生成、状态条件更新、审核字段写入和分页查询。
2. 实现用例 service/controller，按状态机校验草稿编辑、提交、审核和锁定。
3. 建立评测集 repository，支持草稿容器、版本号递增、发布成员校验和关联用例展开。
4. 实现评测集 service/controller，校验成员唯一、审核通过、语料一致和兼容 Agent。
5. 补充 MockMvc 回归并运行 Maven verify。
