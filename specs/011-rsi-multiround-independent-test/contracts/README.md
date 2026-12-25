# Contracts · R06 多轮 RSI 与独立测试

本目录所有 JSON Schema 均为 `draft-07`，与 [spec.md](../spec.md) §2.1/§3.1 和 [data-model.md](../data-model.md) 一一对应；实现代码可直接 `import` 或复制校验。

| 文件 | 用途 | 权威来源 |
| --- | --- | --- |
| rounds-persist.request.schema.json / rounds-persist.response.schema.json | POST /internal/v1/rsi/experiments/{id}/rounds/persist | spec.md §2.1 第 4 节、§3.1 |
| finalize.request.schema.json / finalize.response.schema.json | POST /internal/v1/rsi/experiments/{id}/finalize | spec.md §2.1 第 4 节、§3.1 |
| selector-output.schema.json | `selector.paper-dec05` 十键输出（与上游 `metricSelectorContract.output_schema` 一致） | src/contracts/plugin-types/selector-metrics.ts:37-88 |
| selector-reason.schema.json | `rsi_rounds.selector_reason` 规范 JSON | spec.md §2.1 第 2 节、data-model.md §4 |
| summary-result.schema.json | `rsi_experiments.summary.result` 审计快照 | spec.md §2.1 第 4 节、data-model.md §5 |
| independent-test.schema.json | 管理员详情 `independentTest` 实时派生结构 | spec.md §2.1 第 7 节、data-model.md §6 |
| contract-rsi-budget-guard.json | `defineContract`：contract.rsi-budget-guard | spec.md §2.1 第 3 节表 |
| contract-rsi-target-guard.json | `defineContract`：contract.rsi-target-guard | spec.md §2.1 第 3 节表 |
| contract-rsi-persist-round.json | `defineContract`：contract.rsi-persist-round | spec.md §2.1 第 3 节表 |
| contract-rsi-experiment-status.json | `defineContract`：contract.rsi-experiment-status | spec.md §2.1 第 3 节表 |
| contract-rsi-finalize.json | `defineContract`：contract.rsi-finalize | spec.md §2.1 第 3 节表 |
| examples/*.example.json | persist / finalize / independentTest 示例 | spec.md §2.1、UC-03/UC-06 |

所有内部接口均在 `/internal/v1/rsi` 前缀下，仅接受绑定本实验且未过期的 `RSI_RUNNER` `rsitok`；错误响应沿用 `application/problem+json`（含 code/detail），不返回堆栈或密钥。
