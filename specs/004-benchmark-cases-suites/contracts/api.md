# Benchmark Case and Suite API Contract · R15

完整公共约定沿用 `specs/003-platform-backend/contracts/platform-api.md` 与 OpenSpec `api.md`。本批新增接口如下。

## 用例

- `GET /api/v1/admin/benchmark-cases?status=&limit=&cursor=`：返回 `items` 与 `nextCursor`。
- `POST /api/v1/admin/benchmark-cases`：请求 `kind`、`title`、`corpusRevisionId`、`sourceIds`、`input`、`expectation`、`rubric`；返回 `201` 和 `benchmarkCaseId`。
- `GET /api/v1/admin/benchmark-cases/{id}`：返回用例版本与审核信息。
- `PUT /api/v1/admin/benchmark-cases/{id}`：仅 `DRAFT` 或 `CHANGES_REQUESTED` 可修改；`IN_REVIEW` 返回 `409 CASE_IN_REVIEW`，`APPROVED` 返回 `409 CASE_VERSION_LOCKED`。
- `POST /api/v1/admin/benchmark-cases/{id}/versions`：克隆为新版本 `caseKey@vN+1`，状态 `DRAFT`。
- `POST /api/v1/admin/benchmark-cases/{id}/submit`：`DRAFT`/`CHANGES_REQUESTED` → `IN_REVIEW`。
- `PUT /api/v1/admin/benchmark-cases/{id}/review`：`decision=APPROVED|CHANGES_REQUESTED`；退回必须提供 `reason`。

## 评测集

- `GET /api/v1/admin/benchmark-suites?agentKey=&purpose=&name=&limit=&cursor=`：返回集合与计算状态。
- `POST /api/v1/admin/benchmark-suites`：请求名称、描述；创建 `versionNo=0` 草稿容器。
- `GET /api/v1/admin/benchmark-suites/{id}`：返回集合成员及展开的用例记录。
- `PUT /api/v1/admin/benchmark-suites/{id}`：只允许编辑草稿容器。
- `POST /api/v1/admin/benchmark-suites/{id}/versions`：请求 `purpose`、`corpusRevisionId`、`caseIds`、可选 `compatibleAgents`；发布新版本并返回 `201`。成员为空、重复、未审核或语料不一致返回 `422`。
