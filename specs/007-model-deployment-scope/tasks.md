# Tasks: 模型部署可比作用域、统一模型端口与受控模型通道

**Input**: Design documents from `/specs/007-model-deployment-scope/`
**Prerequisites**: [plan.md](./plan.md) (required), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)
**Field Constraints**: 所有字段约束以 [data-model.md](./data-model.md) 的 `Entity.field` 为唯一规范来源；实现任务显式引用对应 `data-model.md` + `Entity.field`。

**Wave 状态**:
- **Part A（Wave 1，本轮完成）**：`model-channel` 独立纯 Java 模块与全部测试。
- **Part B（Wave 2a，待下一轮执行，全部保持 `[ ]`）**：`platform-app` REST 接入与父 POM 模块登记；本轮严格未触碰 `platform-app/**` 与 `services/benchmark-platform/pom.xml`。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件、无依赖）
- **[Story]**: 用户故事标签（US1=FR-001/FR-002 快照与指纹，US2=FR-003/FR-004/FR-005 模型端口与受控通道，US3=FR-006 可比作用域，US4=FR-007 运行准入）

---

# Part A — Wave 1：`model-channel` 独立核心模块（本轮完成）

## Phase A1: Setup

**Purpose**: 创建纯 Java 库 Maven 模块，不引入 Spring，不触碰父 POM。

- [X] T001 [P] Create `services/benchmark-platform/model-channel/pom.xml`: parent `org.paperagent:benchmark-platform:0.1.0-SNAPSHOT` (`<relativePath>../pom.xml</relativePath>`), artifactId `model-channel`, version `0.1.0-SNAPSHOT`, `packaging=jar`; dependencies `tools.jackson.core:jackson-databind` + test `org.junit.jupiter:junit-jupiter` / `org.assertj:assertj-core`; no Spring dependencies or Spring Boot plugin (per [plan.md](./plan.md) Technical Context).

## Phase A2: Foundational

**Purpose**: 规范化 JSON、异常、快照模型与指纹，被所有故事复用。

- [X] T002 [P] Implement `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/CanonicalJson.java` and `ModelChannelException.java` per [contracts/model-channel-api.md](./contracts/model-channel-api.md) §1: key-sorted canonicalization, BigDecimal `stripTrailingZeros` + scale<0→0 `toPlainString`, SHA-256 64-lowercase-hex, `code()`/`httpStatus()` without leaking credentials.
- [X] T003 [P] [US1] Implement `ModelSnapshot.java` record in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/`: enforce `data-model.md` `ModelSnapshot.id`, `ModelSnapshot.displayName`, `ModelSnapshot.provider`, `ModelSnapshot.modelId`, `ModelSnapshot.modelMode`, `ModelSnapshot.revisionLabel` (null/blank→`"UNPINNED"`), `ModelSnapshot.revisionStatus`, `ModelSnapshot.modelFingerprint`, `ModelSnapshot.parameters` (null→`Map.of()` + `Map.copyOf`), `ModelSnapshot.endpointPolicy` (null→`Map.of()` + `Map.copyOf`), `ModelSnapshot.enabled`; expose `modelDeploymentId()`, `baseUrl()`, 7-key `attribution()`.
- [X] T004 [US1] Implement `ModelFingerprint.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/`: compute SHA-256 over canonical JSON `{modelMode, provider, modelId, revisionLabel, parameters, endpointPolicy}` guaranteeing `data-model.md` `ModelSnapshot.modelFingerprint` is non-empty 64 lowercase hex for both `PINNED` and `UNPINNED`, with `data-model.md` `ModelSnapshot.revisionLabel` normalized to `"UNPINNED"` on blank input.

## Phase A3: US1 — 端点安全与模式校验（FR-001/FR-002/FR-003）

**Goal**: 精确白名单防 SSRF、三枚举校验与运行准入。
**Independent Test**: `ModelEndpointValidatorTest` + `LocalEndpointModelPortTest` SSRF 0 请求断言。

- [X] T005 [US1] Implement `ModelEndpointValidator.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` enforcing `data-model.md` `ModelEndpointValidator.SUPPORTED_MODEL_MODES` / `ModelSnapshot.modelMode`, `ModelEndpointValidator.DEFAULT_ALLOWED_HOSTS`, `ModelEndpointValidator.effectiveAllowedHosts`, `ModelEndpointValidator.validateBaseUrl` for `data-model.md` `ModelSnapshot.endpointPolicy.baseUrl` (exact host equality, no `endsWith`, http/https only, no userinfo, non-ASCII host rejected), and `ModelEndpointValidator.requireUsableForCloudRun` for `data-model.md` `ModelSnapshot.enabled` + `ModelSnapshot.modelMode` returning `422 MODEL_DEPLOYMENT_UNAVAILABLE`.

## Phase A4: US3 — RuntimeProfile 与可比作用域（FR-006 / UC-03）

**Goal**: 确定性 profile 规范化/digest 与五元组 `comparisonScopeKey`。
**Independent Test**: `RuntimeProfileSupportTest` + `ComparisonScopeSupportTest` 全绿。

- [X] T006 [P] [US3] Implement `RuntimeProfileSupport.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` enforcing `data-model.md` `RuntimeProfile.dshVersion`, `RuntimeProfile.toolPolicyVersion`, `RuntimeProfile.networkPolicy`, `RuntimeProfile.cpus`, `RuntimeProfile.memoryMb`, `RuntimeProfile.wallTimeoutSeconds.default`, `RuntimeProfile.wallTimeoutSeconds.byCaseType`, `RuntimeProfile.sandboxMaxConcurrent`, `RuntimeProfile.runtimeProfileDigest`, and `RuntimeProfile.evaluatorVersionId`; `normalize` accepts null/JsonNode/Map/bean, overload with `maxCpus`/`maxMemoryMb`, `resolveWallTimeoutSeconds` selects by caseType then default, `422 INVALID_RUNTIME_PROFILE` / `INVALID_EVALUATOR_VERSION`.
- [X] T007 [P] [US3] Implement `ComparisonScope.java` and `ComparisonScopeSupport.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` enforcing `data-model.md` `ComparisonScope.agentKey`, `ComparisonScope.benchmarkSuiteId`, `ComparisonScope.modelDeploymentId`, `ComparisonScope.runtimeProfileDigest`, `ComparisonScope.evaluatorVersion`, `ComparisonScope.comparisonScopeKey`; `toMap()` returns exactly those 5 keys; all `comparisonScopeKey` overloads hash `CanonicalJson` to 64 lowercase hex.

## Phase A5: US2 — 统一模型端口与受控模型通道（FR-003/FR-004/FR-005 / UC-02/UC-04）

**Goal**: `LOCAL_ENDPOINT` 统一端口实现 + 内嵌 relay（SSE/tool_calls/usage/归因/令牌租约）。
**Independent Test**: `LocalEndpointModelPortTest` + `ChannelTokenRegistryTest` + `ModelRelayServerTest` 全绿。

- [X] T008 [P] [US2] Implement `ModelPort.java`, `ModelCompletionRequest.java` (7-field record + 3-arg convenience ctor), `Usage.java`, `ModelCompletionResponse.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` per `data-model.md` `ModelCompletionRequest.modelDeployment` / `messages` / `idempotencyKey` / `allowedHosts` / `timeout` / `tools` / `toolChoice`, `Usage.promptTokens` / `completionTokens` / `totalTokens`, `ModelCompletionResponse.content` / `usage` / `attribution` / `rawResponseJson` / `durationMs`.
- [X] T009 [US2] Implement `LocalEndpointModelPort.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/`: `complete` + `completeRaw` (returns `UpstreamResult(ObjectNode, Usage, long)`), `HttpClient` `followRedirects(NEVER)` + `HTTP_1_1`, endpoint URL derivation, forced `stream:false` + frozen `model` + generation-parameter whitelist over `data-model.md` `ModelSnapshot.parameters`, optional `Authorization` from `ModelSnapshot.endpointPolicy.apiKey` (never logged), timeout/IO/non-2xx/invalid-JSON errors per `contracts/model-channel-api.md` §5 with `data-model.md` `ModelCompletionRequest.allowedHosts` and `ModelCompletionRequest.timeout`.
- [X] T010 [P] [US2] Implement `ChannelGrantSpec.java`, `ChannelGrant.java`, `ChannelUsage.java`, `ChannelTokenRegistry.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` per `data-model.md`: `ChannelGrantSpec.executionId` / `runId` / `epoch` / `modelSnapshot` / `allowedHosts` / `ttl` / `upstreamTimeout` / `activeCheck`; `ChannelGrant.calls` / `upstreamFailureCount` / `promptTokens` / `completionTokens` / `totalTokens` / `lastUpstreamErrorCode` / `isValidAt` / `usageSnapshot`; `ChannelUsage` 6 fields; `ChannelTokenRegistry` 32B SecureRandom token, same-execution revocation, fail-closed `activeCheck`, `Clock` injection, `issue` / `findValid` / `revoke` / `revokeByExecutionId` / `revokeByRunId` / `cleanupExpired` / `usageOf` / `usageByExecutionId`.
- [X] T011 [US2] Implement `ModelRelayServer.java` in `services/benchmark-platform/model-channel/src/main/java/org/paperagent/model/` (`AutoCloseable`, JDK `HttpServer` + virtual threads) per `contracts/relay-openapi.md` and `data-model.md` `ModelRelayServer.*`: `POST /v1/chat/completions` (+ `/chat/completions`), `GET /v1/models` (+ `/models`), 8 MiB body cap, Bearer token check, `422 MODEL_LOCK_VIOLATION`, forced `temperature` fallback `0.0` + frozen parameter whitelist (sandbox `temperature:1.5` never reaches upstream), `X-Paper-Agent-*` attribution headers, non-stream JSON passthrough, SSE synthesis with `delta.content` / `delta.tool_calls` (`id`, `function.name`, chunked `function.arguments`) / `finish_reason` / `usage` chunk / `[DONE]`, upstream errors 502/503/504 without `choices`, 404 for other routes, metadata-only logging.

## Phase A6: Tests & Verification

- [X] T012 [P] [US1] Write `CanonicalJsonTest.java`, `ModelFingerprintTest.java`, `ModelEndpointValidatorTest.java` in `services/benchmark-platform/model-channel/src/test/java/org/paperagent/model/`: cover `data-model.md` `ModelSnapshot.modelFingerprint`, `ModelSnapshot.revisionStatus`, `ModelSnapshot.parameters` immutability, `ModelSnapshot.modelMode`, `ModelEndpointValidator.validateBaseUrl` (all SSRF/suffix/userinfo/scheme cases), `ModelEndpointValidator.requireUsableForCloudRun`.
- [X] T013 [P] [US3] Write `RuntimeProfileSupportTest.java` and `ComparisonScopeSupportTest.java` in `services/benchmark-platform/model-channel/src/test/java/org/paperagent/model/`: cover `data-model.md` `RuntimeProfile.runtimeProfileDigest` (key order/default/numeric-vs-object timeout equivalence; cpus/memoryMb/wallTimeoutSeconds/toolPolicyVersion changes), limits 422, `resolveWallTimeoutSeconds`, `evaluatorVersionId`, `ComparisonScope.comparisonScopeKey` and exact 5 `toMap()` keys.
- [X] T014 [P] [US2] Write `LocalEndpointModelPortTest.java` in `services/benchmark-platform/model-channel/src/test/java/org/paperagent/model/` using JDK `HttpServer` stub: non-stream content/usage/7-key `attribution`, `stream:false` + frozen `model`, HTTP 500 with fake answer never returned, timeout, connection refused, invalid JSON / missing `choices`, `file:///etc/passwd` 0 upstream calls; assert no `/api/v1/model-gateway/**` route registered in this module.
- [X] T015 [P] [US2] Write `ChannelTokenRegistryTest.java` and `ModelRelayServerTest.java` in `services/benchmark-platform/model-channel/src/test/java/org/paperagent/model/` (real relay + upstream stub + `MutableClock`): non-stream + attribution headers + frozen `temperature`, SSE + `usage` chunk + `[DONE]`, SSE `tool_calls` and `tools` passthrough, `model` tampering 422 0 upstream calls, missing/wrong/expired/revoked/`activeCheck` token 401 with 0 upstream calls, `revokeByRunId`, `usageByExecutionId` after revoke, upstream 500/refused/timeout 502/504 without `choices` + `upstreamFailureCount`, `GET /v1/models` bound model only, unknown path 404, no token leakage in logs.
- [X] T016 Run `source /home/shenan/.local/tools/env.sh && flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/model-channel/pom.xml verify` and `clean verify`; record BUILD SUCCESS, test counts, duration in [quickstart.md](./quickstart.md) and final report.

**Checkpoint (Part A)**: `model-channel` verified independently; `platform-app` and parent POM untouched.

---

# Part B — Wave 2a：`platform-app` 集成（待下一轮执行，全部未勾选）

**Purpose**: 将 `model-channel` 库接入 `platform-app`，落实 REST 契约 FR-001 / FR-002 / FR-007 与 UC-01，并登记父 POM 模块。实际执行前先检查父 POM 是否已有 `<module>model-channel</module>`（若 lead 已添加则不重复添加）。

- [X] T017 Check `services/benchmark-platform/pom.xml`; if `<module>model-channel</module>` is absent, add it to `<modules>` without altering existing modules or properties.
- [X] T018 Add dependency `org.paperagent:model-channel:0.1.0-SNAPSHOT` to `<dependencies>` in `services/benchmark-platform/platform-app/pom.xml`, preserving all existing dependencies, `<resources>` (including `db/schema`) and `spring-boot-maven-plugin`.
- [X] T019 Non-destructively add `paper-agent.model.allowed-hosts: "${PAPER_AGENT_MODEL_ALLOWED_HOSTS:model-stub}"` under `paper-agent:` in `services/benchmark-platform/platform-app/src/main/resources/application.yml`; do not modify 005 storage config (`spring.datasource`, `spring.flyway`, `platform.storage.s3.*`).
- [X] T020 [US1] [US4] Modify `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/ModelDeploymentService.java` and `web/ModelDeploymentController.java` (or response assembly Map/record): enforce `data-model.md` `ModelSnapshot.modelMode` / `ModelEndpointValidator.SUPPORTED_MODEL_MODES` (only `PLATFORM_GATEWAY`/`LOCAL_ENDPOINT`/`BYOK`, otherwise `422 INVALID_MODEL_DEPLOYMENT`); compute non-empty 64-hex `data-model.md` `ModelSnapshot.modelFingerprint` for ALL snapshots including `UNPINNED` via `org.paperagent.model.ModelFingerprint.compute` over canonical JSON `{modelMode, provider, modelId, revisionLabel(归一化), parameters, endpointPolicy}` (never null); `data-model.md` `ModelSnapshot.revisionStatus` = `PINNED` when non-empty non-`UNPINNED` `revisionLabel` (or explicit fixed revision fingerprint + non-UNPINNED label), else `UNPINNED`, with `revisionLabel` default `"UNPINNED"`; validate `endpointPolicy.baseUrl` via `org.paperagent.model.ModelEndpointValidator.validateBaseUrl` with hosts from `paper-agent.model.allowed-hosts` ∪ `DEFAULT_ALLOWED_HOSTS` (`422 INVALID_MODEL_DEPLOYMENT` for `file:///etc/passwd`, non-http/https, non-whitelisted host); immutable snapshot — no PUT/PATCH business field endpoint, duplicate ID POST `409 MODEL_DEPLOYMENT_ALREADY_EXISTS`, GET unknown ID `404 MODEL_DEPLOYMENT_NOT_FOUND`; list/detail responses keep ALL legacy fields (`id`, `parametersJson`, `endpointPolicyJson`, etc.) and add `modelDeploymentId` (=`id`), parsed `parameters`/`endpointPolicy` objects (DB null → `{}`, fixed in contract), `unpinnedWarning` (true when `UNPINNED`), `unpinnedWarningMessage` (non-empty Chinese prompt when `UNPINNED`, null when `PINNED`: 「该模型未固定部署修订（UNPINNED），指纹仅代表配置快照，不完全保证权重级复现」).
- [X] T021 [US4] Expose `ModelDeploymentService.requireUsableForRun(String id, Set<String> allowedHosts)` (plus pure `unavailableReason(ModelDeployment)`) in `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/service/ModelDeploymentService.java` for 008: check snapshot exists, `data-model.md` `ModelSnapshot.enabled=true`, `data-model.md` `ModelSnapshot.modelMode == "LOCAL_ENDPOINT"`, and `ModelEndpointValidator.validateBaseUrl` on `endpointPolicy.baseUrl`; on failure throw `ApiException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", clear Chinese reason)` per `data-model.md` `ModelEndpointValidator.requireUsableForCloudRun`.
- [X] T022 [US1] [US4] Update `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/PlatformApiTest.java` existing model-deployment tests: replace any invalid/legacy `modelMode` fixture with one of the 3 legal enums; change `$.modelFingerprint` `doesNotExist()` assertion in `createsImmutableModelDeploymentSnapshotWithUnpinnedRisk` to non-empty 64 lowercase hex; retain 409/404/auth security assertions without weakening any security check.
- [X] T023 [US1] [US4] Add `services/benchmark-platform/platform-app/src/test/java/org/paperagent/platform/web/ModelDeploymentScopeApiTest.java` covering FR-001, FR-002, FR-007 and UC-01: `TEST_STUB`/blank `modelMode` → `422 INVALID_MODEL_DEPLOYMENT`, `file:///etc/passwd` and non-whitelisted host → `422`, `UNPINNED` two different `temperature` values produce different non-empty fingerprints, `PINNED` non-empty fingerprint + `unpinnedWarning=false`, `UNPINNED` `unpinnedWarning=true` + non-empty `unpinnedWarningMessage`, duplicate ID → `409 MODEL_DEPLOYMENT_ALREADY_EXISTS`, `GET`/`POST /api/v1/model-gateway/chat/completions` → `404`, `requireUsableForRun` unavailable reasons (`enabled=false`, non-`LOCAL_ENDPOINT`, bad `baseUrl`).
- [X] T024 Run `source /home/shenan/.local/tools/env.sh && flock -w 1800 /tmp/pa-mvn-global.lock mvn -f services/benchmark-platform/pom.xml verify`; confirm Wave 2a quickstart checklist in [quickstart.md](./quickstart.md), and report to lead with 006/008 integration notes.

**Checkpoint (Part B)**: 007 full FR-001～FR-007 acceptance; `/api/v1/model-gateway/**` still `404`.

---

## Dependencies & Execution Order

- **Part A**: T001 → T002/T003 → T004/T005/T006/T007/T008 → T009/T010 → T011 → T012–T015 → T016.
- **Part B (Wave 2a)**: T017–T019 (parallel, different files) → T020/T021 → T022/T023 → T024. Part B depends on Part A's verified `model-channel` artifact.
- **Cross-wave safety**: Part A never writes to `platform-app/**`, `services/benchmark-platform/pom.xml`, `005`/`006` directories; Part B owns those files after 005 completes.

## Implementation Strategy

MVP first: Part A US1 + US3 (fingerprint, SSRF, deterministic digests) → Part A US2 (port + relay + SSE/tool_calls) → Wave 2a REST integration. Each phase has independent JUnit verification.
