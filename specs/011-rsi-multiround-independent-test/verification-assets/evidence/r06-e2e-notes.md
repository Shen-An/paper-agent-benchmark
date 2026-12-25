# R06（011）多轮 RSI 与独立测试真实环境验证记录

- 总体结果：**PASS**
- 开始：2026-12-25T08:08:22Z　结束：2026-12-25T08:12:20Z
- 真实入口：宿主 `rsi-runner` 监督进程 + 每实验 fork 子进程 + 真实 ARSI `runtime.manager.run`（Recipe `watchdog:false`）+ 真实 Docker 沙箱 + 真实平台 `/rounds/persist` 与 `/finalize`。

## 逐项检查结果

- [x] **platform-R06-endpoints-deployed**：`{"base": "http://127.0.0.1:18080"}`
- [x] **model-stub-regression-route-configured**：`{"mode": "r1-accept-r2-regress"}`
- [x] **rsi-runner-supervisor-running**：`{"pid": 884624, "optimizerPid": 884623, "workRoot": "/tmp/rsi-runner-e2e-work"}`
- [x] **UC03-two-rounds-R1-accept-R2-regression-rejected**：`{"rounds": 2, "codes": ["ACCEPTED", "REGRESSION_ON_PASSED_CASES"], "selectedRoundNo": 1, "executionStatus": "COMPLETED", "adoptionStatus": "CANDIDATE_READY", "seen": ["COMPLETED", "INDEPENDENT_TESTING", "QUEUED", "RUNNING"], "roundPaths": [["plugins/paper-instructions/prompts/paper-behavior.md"], ["plugins/paper-instructions/prompts/paper-behavior.md"]]}`
- [x] **UC03-independent-test-completed-with-real-testDelta**：`{"testDelta": 50.0, "valDelta": 50.0, "h0RunId": "RUN-0c548055c922", "htRunId": "RUN-6dc391a93e15", "casesCount": 4, "selectionChecks": ["mem-initial", "mem-initial"]}`
- [x] **R21-adoption-boundary-not-crossed**：`{"adopted_by/adopted_at": "NULL\tNULL"}`
- [x] **UC06-scenario-D-no-promotion-H_T-equals-H_0**：`{"rounds": 2, "codes": ["NO_EFFECTIVE_CHANGE", "PASS_RATE_NOT_IMPROVED"], "selectedRoundNo": null, "hTEqualsH0": true, "testDelta": 0.0, "h0RunId": "RUN-7d7a0a9b918a", "htRunId": "RUN-7d7a0a9b918a", "seen": ["COMPLETED", "INDEPENDENT_TESTING", "QUEUED", "RUNNING"]}`
- [x] **UC04-scenario-B-incomplete-test-warning-and-null-delta**：`{"executionStatus": "COMPLETED_INCOMPLETE_TEST", "adoptionStatus": "NONE", "testIncomplete": true, "testDelta": null, "warning": "独立测试验证未完成：H_0 与 H_T 的独立测试未全部完整完成，不计算 testDelta", "seen": ["COMPLETED_INCOMPLETE_TEST", "INDEPENDENT_TESTING", "QUEUED", "RUNNING"]}`
- [x] **frozen-target-model-used-throughout-all-rounds**：`{"distinctModelDeployments": ["md-r06-probe-9eafb6", "md-r06-probe-9bcbc9", "md-r06-probe-528c46"]}`

## 真实对象 ID

```json
{
  "uc03ExperimentId": "RSI-3a310b9b2b99",
  "ucdExperimentId": "RSI-3895746f6940",
  "ucbExperimentId": "RSI-0240f6b8966b"
}
```
