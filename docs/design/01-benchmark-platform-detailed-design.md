# Benchmark 平台前后端详细设计

这套系统分两边。一边是 Spring Boot 后端，管 Agent 目录、模型部署、评测用例和评测集；另一边是挂在 DSH 上的插件，提供维护台和论文工作台两个侧栏入口。浏览器只访问 DSH 的同源地址，所有平台请求由插件代理转发到后端。

真正落库的只有用例和评测集。从创建、编辑、提交审核、审核通过或退回，到冻结发布评测集、刷新页面后重新加载，这一圈都通了。评测运行、结果与对照、反馈、RSI 这四个页签还是页面内存里的模拟流程，一刷新就没。登录和 CSRF 还没接，管理接口靠本地开发身份头放行。MySQL、Compose、Redis、S3 没联调，执行器和 Docker 沙箱没做，Windows 上的 DSH Desktop 也没上机验过。自动化和本机验收跑的是 H2 的 MySQL 模式。

## 1. 基本信息

| 项 | 内容 |
| --- | --- |
| 项目 | paper-agent-benchmark，Benchmark 平台与 DSH 维护台插件 |
| 后端 | `services/benchmark-platform/platform-app`，Spring Boot 4.0.0、Java 21、Spring JDBC、Flyway |
| 数据库 | MySQL 8.4（目标），H2 2.4.240 `MODE=MySQL`（自动化与本机验收） |
| 客户端 | DSH `0.2.2-rc.5`，插件包 `@paper-agent/dsh-benchmark-preview` |
| 插件入口 | Host `packages/dsh-benchmark/index.js`，浏览器 `packages/dsh-benchmark/dist/client.js` |
| 默认端口 | 后端 8080，DSH Web 本机验收 18081 |
| 文档日期 | 2026-12-23 |

文中出现的源码路径都相对仓库根目录。

持久层先选了 Spring JDBC，表结构交给 Flyway。SQL 集中在四个 Repository 里，二十来条单表语句，没有复杂联查，用 JdbcTemplate 参数绑定就够了，省掉 mapper XML、接口扫描和 JSON TypeHandler。Flyway 直接跑纯 SQL，MySQL 和 H2 共用一套脚本，启动时做版本校验。

团队更熟 MyBatis。等接上执行器、报表查询和批量写入，SQL 变复杂了就迁过去。SQL 已经收在 Repository 里，替换成本不大；动手前先确认 MyBatis 启动器与 Spring Boot 4.0 的兼容版本。

## 2. 变更历史

| 阶段 | 日期 | 变化 |
| --- | --- | --- |
| 数据库设计与前端映射收敛 | 2026-12-16 | 12 张表口径、逻辑外键和管理台字段映射定稿 |
| 平台后端落地 | 2026-12-23 | 完成 Flyway 迁移、Agent 签名发布、模型部署目录、用例审核与评测集冻结发布接口，移除遗留的独立 Agent 微服务骨架 |
| 维护台接入与交互补齐 | 2026-12-23 | 完成同源代理、用例编辑、模型条件对照、用途中英双语、生产空业务数据状态，并补齐实机验收 |
| 设计文档整理 | 2026-12-23 | 按当前实现整理这份设计文档 |

这里记的是功能演进，不涉及代码仓库的提交记录。

验收结果：后端 `mvn -f services/benchmark-platform/pom.xml verify` 10 个测试通过；插件 `npm run check` 与 `node --test tests/plugin.test.mjs` 11 个测试通过。锁定版 DSH `0.2.2-rc.5` 从真实入口点过一轮：用例创建、退回、编辑、审核，评测集发布和刷新恢复，模型对照，用途双语，空数据状态，控制台 0 报错。

几个具体检查结果：后端 health 返回 `{"groups":["liveness","readiness"],"status":"UP"}`，`--dump-config` 确认 `platformBaseUrl: http://127.0.0.1:18080` 生效；审核通过后不再出现重复审核按钮；同一评测集下 Standard/Reasoning 对照显示两组模型条件，并标出「目标模型不同 · 仅作模型对照」；清空 H2 重启后用例和评测集都是 0。

## 3. 需求描述

管理员在 DSH 维护台里审用例、发评测集，是这一批交付的主线。用例从草稿提交审核，审核通过的版本就锁住。冻结评测集只收已审核通过、且语料修订一致的用例版本，发布后成员不可改。前端不再预置演示运行和反馈，第一次打开看到的是干净的空界面。

维护台现在的真实使用者是管理员。图分成两块：上面一框里的用例已经接了数据库，下面一框里的还在会话内存里跑，刷新就没了。

```mermaid
flowchart TB
  Admin((管理员))
  subgraph BackendCases["已接平台数据库"]
    direction LR
    UC1["UC-01 创建并提交用例"] --> UC2["UC-02 编辑退回用例"] --> UC3["UC-03 审核通过或退回"] --> UC4["UC-04 发布冻结评测集"] --> UC5["UC-05 刷新恢复用例与评测集"]
    UC6["UC-06 注册签名 Agent 发布"] ~~~ UC7["UC-07 管理模型部署目录"]
  end
  subgraph LocalCases["会话内存模拟"]
    direction LR
    UC8["UC-08 发起/取消/复跑评测运行"] ~~~ UC9["UC-09 逐例人工复核与对照"] ~~~ UC10["UC-10 反馈转用例与 RSI 采用回退"]
  end
  Admin --> BackendCases
  BackendCases ~~~ LocalCases
```

| 用例 | 入口 | 前置条件 | 结果 |
| --- | --- | --- | --- |
| UC-01 创建并提交用例 | 用例库「新建用例」 | 平台已连接 | 生成 `C-xxxx@v1`，状态 `IN_REVIEW`，刷新后仍在 |
| UC-02 编辑退回用例 | 行内或详情「编辑」 | 状态为 `DRAFT` 或 `CHANGES_REQUESTED` | `PUT` 保存成功，状态回到 `DRAFT`，退回理由清空 |
| UC-03 审核 | 详情「退回修改」/「通过审核」 | 状态 `IN_REVIEW` | 状态变 `CHANGES_REQUESTED` 或 `APPROVED`，记录审核人与时间 |
| UC-04 发布评测集 | 评测集「发布新评测集版本」 | 至少 1 条 `APPROVED` 用例，语料一致 | 生成 `SV-xxxx-vN`，冻结成员、用途、语料和兼容 Agent |
| UC-05 刷新恢复 | 浏览器刷新 | 平台已连接 | 用例与评测集从后端重新加载 |
| UC-06 注册 Agent 发布 | `POST /api/v1/admin/agents/{key}/releases` | 已配置 P-384 公钥，清单签名合法 | 发布入库，可切换到 active |
| UC-07 模型部署目录 | `POST /api/v1/admin/model-deployments` | 三元组必填 | 生成 PINNED 指纹或 UNPINNED 标记 |
| UC-08 评测运行 | 概览/运行页「发起评测运行」 | 会话内有兼容评测集 | 插入 `QUEUED` 运行，可取消和复跑，仅存内存 |
| UC-09 人工复核与对照 | 运行详情 / 结果与对照 | 运行状态 `REVIEW_REQUIRED` 或 `COMPLETED` | 更新逐例 verdict，显示条件一致或模型对照标签 |
| UC-10 反馈与 RSI | 反馈与 RSI 页签 | 会话内存有样例 | 反馈转用例、RSI 采用或回退，仅存内存 |

UC-01 到 UC-05 是这条主流程，本机实机验收按这个顺序点下来。UC-08 到 UC-10 目前只在测试夹具里跑完整交互，生产界面默认不注入演示数据。

### 已知限制

- 管理接口默认拒绝访问。开发身份头只在显式打开 `PAPER_AGENT_DEV_HEADER_AUTH` 后生效，别在公网开。
- Cordis patch 替换整个 config 对象，插件包和 Web 覆盖的五个键必须齐。
- 编辑退回用例会把状态重置为 `DRAFT` 并清空退回理由，用户需要再提交一次审核。
- 新建用例是创建加提交两次请求；发布评测集是创建草稿加发布版本两次请求，中间失败会留 `v0` 草稿。
- 前端 Agent 目录和目标模型部署下拉仍用演示数据，后端接口已经就绪但页面还没切过去。
- 运行、结果对照、反馈、RSI 是会话内存模拟，页面刷新或 DSH 重启清空；生产模式默认不注入演示记录，免得新用户一进来就看到一堆假数据。
- H2 的 JSON 读取行为和 MySQL 不一样，仓储层做了二次解析兜底；真 MySQL 8.4 和 Compose 还没联调。

## 4. 功能拆分

代码分三块：

| 功能块 | 已实现 | 未实现或仍为模拟 |
| --- | --- | --- |
| DSH 插件挂载与维护台 | 双侧栏入口、6 页签、同源代理、模型条件展示与对照、生产空状态 | 运行执行器、反馈/RSI 落库、Windows 载体准入 |
| Spring Boot 单体平台 | 12 张表迁移、Agent 签名发布与目录、模型部署、fail-closed 鉴权 | 真实登录/会话/CSRF、Compose/Redis/S3 |
| 用例审核与评测集发布 | 用例创建/编辑/提交/审核/新版本、评测集草稿与冻结发布、刷新恢复 | 评测集发布的服务端单事务编排 |

### 后端：请求从哪进、到哪停

后端全在 `services/benchmark-platform/platform-app/src/main/java/org/paperagent/platform/`，按 bootstrap、config、security、web、service、repository、domain 分包。请求顺序很直白：拦截器 → Controller → Service → Repository → 数据库。几个关键规则值得单独说清楚。

鉴权开关 `paper-agent.security.dev-header-auth-enabled` 默认为 false。关着的时候，`AdminAuthorizer` 直接回 401 `UNAUTHENTICATED`，连请求头都不看。打开后要求 `X-Paper-Agent-User` 非空且 `X-Paper-Agent-Role` 等于 `ADMIN`，缺用户回 401，角色不对回 403。只有 `application-test.yml` 和本地验收命令会打开它。

Agent 发布清单要过验签。`CanonicalJson` 先把 JSON 对象的键递归排序再序列化，消除键顺序差异；`ReleaseSignatureVerifier` 用配置的 P-384 EC 公钥验 96 字节 Base64url 签名，算法 `SHA384withECDSAinP1363Format`。签名长度不对、公钥 ID 不认识、清单被改过一个字节，都回 422。模型部署的 PINNED 指纹用的是同一个规范化函数算 SHA-256。

用例编辑先查状态再动 SQL。`APPROVED` 回 409 `CASE_VERSION_LOCKED`，`IN_REVIEW` 回 409 `CASE_IN_REVIEW`；查过之后如果 `UPDATE` 影响 0 行，回 409 `CASE_CONCURRENT_MODIFICATION`。想改已审核用例，只能调 `POST /{id}/versions`：按 `caseKey` 取最大版本号加一，插新行，旧行不动，已发布评测集对旧版本的引用也不受影响。

评测集发布按固定顺序短路：先查空集和用途，再查语料和成员，最后查兼容 Agent。任何一步失败都回 422 和具体的 code，不会插半条数据。

还有一处不那么显眼但必须留着的处理：H2 通过 Spring JDBC 绑定 JSON 字符串时，读回来可能是带引号的文本节点，MySQL 返回的则是解析后的 JSON。两个 Repository 的 `parse` 方法只在文本以 `[` 或 `{` 开头时再解析一次，这样两种库映射出的对象才一致。

### 前端：状态放在哪、怎么不丢

前端文件在 `packages/dsh-benchmark/src/client/`，最后拼成一个 `dist/client.js`。`createPlugin(React, options)` 挂样式、桥接宿主 `workspaces`、注册两个面板。所有会话状态挂在插件内存对象 `benchmarkStore` 上，用 `usePersistedState(store, key, init)` 读写：键已存在就取旧值，否则用 init 初始化，再在 effect 里写回。

所以切侧栏页签时状态不丢，刷新页面或重启 DSH 就清空。20 个状态键分三组：

- 业务数据：`agents`、`cases`、`suites`、`modelDeployments`、`runs`、`baselines`、`feedbacks`、`rsiList`。
- 当前选中：`entryMode`、`selectedAgentKey`、`selectedSuiteId`、`selectedModelDeploymentId`、`activeTab`、`trendWindow`。
- 筛选和展开：`caseFilter`、`caseSearch`、`runFilter`、`expandedSuites`、`compareBaseId`、`compareCandId`、`compareCatFilter`、`fbFilter`。

生产模式下业务数据那七组列表都是空，选中项也是空串或空对象。只有 `agents` 和 `modelDeployments` 还用演示选项，因为运行表单还没切到后端的目录接口。测试显式传 `seedDemoData: true` 时才会加载老的演示夹具，历史回归测试照常跑。

弹窗外框由 `ModalFrame` 管，负责 backdrop 点击关闭、自动聚焦和 Escape 关闭。`NewRunModal`、`NewCaseModal`、`NewSuiteModal` 把表单状态留在自己组件里，父组件重渲染不会清掉输入。编辑弹窗带 `key=edit-case-${benchmarkCaseId}`，切换用例时会重新初始化。按钮上都挂了 `data-*` 属性（如 `data-case-edit`、`data-action=confirm-new-case`），测试用 `createMockReact` 和 `vm.runInNewContext` 真实执行 `dist/client.js`，靠这些属性驱动点击和断言。

论文工作台是另一个面板。`WorkspaceWorkbenchPanel` 接收 `workspaceSource` 和 `sessionStore`，挂载时先同步取一次 `getSnapshot`，再通过 `ctx.inject(['workspaces'], ...)` 订阅后续变化，卸载时退订。宿主列表加载中或报错就回退 `FALLBACK_WORKSPACES`，界面显示「工作区列表加载中 · 显示默认样例」或「宿主工作区列表加载失败 · 已回退默认样例」，后者带重连按钮调 `workspaceSource.refresh()`。只有一个工作区时选择器禁用，切换工作区会清空 `currentFile` 和 `locationState`。

回答里的定位标记写成 `loc.file:loc.line`，点一下就把对话区恢复成 `split` 并滚到对应源码行和渲染段落；反过来点源码行或渲染段落可以反查关联回答，找不到就 Toast「第 N 行暂无关联回答」。对话区支持收起文档、最大化、拖动高度（160–520 px，上下键 ±24 px），卸载时执行 `dragCleanupRef.current()` 清掉 pointer 监听。底部输入框是静态占位，发送按钮禁用。

指标计算集中在 `computeRunMetrics(run)`：把基础通过/失败数和 `caseResults` 增量相加，`passed = basePassed + PASS 数`，`failed = baseFailed + FAIL 数`，`decidable = passed + failed`，`passRate = passed / decidable`，`coverage = decidable / totalCases`，分母为 0 时显示 `—`。`canSetBaseline(run)` 要求状态是 `COMPLETED` 或 `REVIEW_REQUIRED`，且 `decidable > 0`。基线键 `scopeKey` 是 `agentKey::suiteVersionId::modelDeploymentId`。状态标签和用途中英双语由 `formatRunStatus`、`formatCaseStatus`、`formatSuitePurpose` 映射，七种用途都覆盖，发布弹窗只露出前四种。

## 5. 流程图

用户机器上跑 DSH Web（或 Desktop），项目插件挂在 DSH 宿主上。浏览器打开维护台，所有对平台的请求都走 DSH 同源路径 `/paper-agent-platform/*`，由宿主转发到 Spring 平台。浏览器不直接连平台，也不持有管理员身份头。

```mermaid
flowchart LR
  subgraph Local["用户设备"]
    Browser["浏览器\nBenchmark 维护台 / 论文工作台"]
    DSH["DSH Host\nCordis 容器 + webServer"]
    HostPlugin["packages/dsh-benchmark/index.js\n同源代理"]
    Client["dist/client.js\n两个侧栏面板"]
    Browser --> Client
    Client -->|同源 fetch| DSH
    DSH --> HostPlugin
  end
  subgraph Platform["Spring Boot 单体平台"]
    Interceptor["AdminAuthorizationInterceptor"]
    Controller["Web 层 Controller"]
    Service["Service 层\n状态机 / 校验 / 签名 / 指纹"]
    Repo["Repository 层\nJdbcTemplate"]
    DB[("MySQL 8.4 / H2 MySQL 模式\nFlyway 12 张表")]
    Interceptor --> Controller --> Service --> Repo --> DB
  end
  HostPlugin -->|HTTP + 开发身份头| Interceptor
```

DSH 锁定在 `0.2.2-rc.5`（`vendor/dsh.lock.json`），没有改 `vendor/dsh/` 源码。Spring 平台是单体应用，默认只监听 `127.0.0.1:8080`，Actuator 只暴露 health。

分工是这样：浏览器管表单、筛选、状态展示和会话内存；同源代理管白名单、请求体上限、超时和身份头注入；平台管鉴权、校验、状态机、版本和落库。运行、对照、反馈、RSI 这四个页签目前只改会话内存，表已经建好，还没接执行器。

### 插件怎么挂上去

`packages/dsh-benchmark/cordis.patch.yml` 用 `- insert` 注册插件，给五个默认键：`profile=shared`、`defaultView=benchmark`、空的 `platformBaseUrl`、`devAdminUser`、`devAdminRole`。项目级覆盖在 `profiles/web/cordis.patch.yml`，用 `- id: paper-benchmark-preview` 把 `config` 整块换成：

```yaml
- id: paper-benchmark-preview
  config:
    profile: web
    defaultView: benchmark
    platformBaseUrl: http://127.0.0.1:18080
    devAdminUser: admin
    devAdminRole: ADMIN
```

Cordis 应用 patch 时是替换整个 config 对象，不是按键合并。这两份文件必须把五个键都写全，漏一个就会丢配置；插件测试里专门有一条校验两边的键集合一致。启动命令要带 `--patch`：

```bash
dsh --profile web --patch "$(pwd)/profiles/web/cordis.patch.yml" --host 127.0.0.1 --port 18081 --no-open
```

`resolvePluginConfig` 对配置做保守归一化：`profile` 空值回退 `shared`，`defaultView` 只认 `benchmark` 和 `workspace`，`platformBaseUrl` 去掉尾部斜杠，空字符串表示禁用代理。

`packages/dsh-benchmark/index.js` 的 `apply(ctx, config)` 注入 `webServer`，注册 `{ kind: 'prefix', path: '/paper-agent-platform', handler }`，返回 void（Cordis fiber 的约定）。`createPlatformProxyHandler` 按这个顺序处理请求：

1. `platformBaseUrl` 为空，返回 503 `PLATFORM_PROXY_DISABLED`。
2. 调 `connection.requestRejection(request)`，宿主说不行就按它的状态码回 401 或 403，不往下走。
3. 去掉 `/paper-agent-platform` 前缀后，suffix 必须等于或始于四个白名单之一：`/benchmark-cases`、`/benchmark-suites`、`/agents`、`/model-deployments`。其他路径 404。
4. GET/HEAD 不读请求体。其他方法流式读，超过 1 MiB 报 413 `BODY_TOO_LARGE`，读失败报 400。
5. 转发头只保留 `accept` 和 `content-type`，再加配置里的 `X-Paper-Agent-User`、`X-Paper-Agent-Role`。浏览器的 Cookie、Authorization 一律不转发，也覆盖不了这两个身份头。
6. 目标地址拼成 `${platformBaseUrl}/api/v1/admin${suffix}${search}`，默认 15 秒超时。
7. 透传上游状态码和 content-type，固定加 `cache-control: no-store`。fetch 异常统一 502 `PLATFORM_UNAVAILABLE`。

这套代理只解决真实登录接入前的开发联调。真上线得关掉 `PAPER_AGENT_DEV_HEADER_AUTH`，换真实登录态，别把 `devAdminUser=admin` 带到公网。

浏览器产物由 `packages/dsh-benchmark/scripts/build-client.mjs` 按固定顺序拼 `src/client/*.js`：`styles.js`、`benchmark-data.js`、`workspace-samples.js`、`benchmark-console.js`、`workspace-workbench.js`、`index.js`。拼接时只剥相对 import 和 export 前缀，残留 ESM 语法直接报错。产物包进 `window.__ModuleLoader__.load({ id, factory(require, options) { ... } })`，最后用 `new vm.Script` 检查语法。宿主生产环境只调 `factory(require)`，options 为 undefined；改过前端源码要跑 `npm --prefix packages/dsh-benchmark run build`，否则 `dist/client.js` 和源码对不上，单测第一条就会失败。

样式挂载用 `data-paper-agent-plugin-style` 和引用计数 `data-paper-agent-ref-count` 管 `<style>` 节点：重复挂载加计数，卸载减计数，归零才删节点，HMR 下不会残留重复样式。

### 浏览器到平台的一次请求

```mermaid
sequenceDiagram
  participant U as 管理员
  participant B as 浏览器维护台
  participant H as DSH Host 代理
  participant S as Spring 平台
  participant D as 数据库
  U->>B: 点击「保存修改」
  B->>H: PUT /paper-agent-platform/benchmark-cases/C-1234@v1
  H->>H: requestRejection + 注入开发身份头 + 1MiB 检查
  H->>S: PUT /api/v1/admin/benchmark-cases/C-1234@v1
  S->>S: AdminAuthorizer + 状态机 + 内容校验
  S->>D: UPDATE benchmark_cases SET status='DRAFT', review_reason=NULL ...
  D-->>S: 影响 1 行
  S-->>H: 200 BenchmarkCase JSON
  H-->>B: 200 + no-store
  B->>H: GET benchmark-cases?limit=200
  B->>H: GET benchmark-suites?limit=200
  H-->>B: 最新列表
  B-->>U: Toast「已保存用例 C-1234 的修改，当前状态：草稿」
```

### 用例状态流转

```mermaid
stateDiagram-v2
    [*] --> DRAFT: POST /benchmark-cases
    DRAFT --> DRAFT: PUT /{id}
    CHANGES_REQUESTED --> DRAFT: PUT /{id} 清除 review_reason
    DRAFT --> IN_REVIEW: POST /{id}/submit
    CHANGES_REQUESTED --> IN_REVIEW: POST /{id}/submit
    IN_REVIEW --> APPROVED: PUT /{id}/review APPROVED
    IN_REVIEW --> CHANGES_REQUESTED: PUT /{id}/review CHANGES_REQUESTED + reason
    APPROVED --> DRAFT: POST /{id}/versions 生成 vN+1
```

审核通过的版本不能原地改。想改内容，只能从 APPROVED 版本派生新版本，旧版本继续给已发布的评测集引用。

### 评测集从草稿到冻结

```mermaid
flowchart TD
  A["前端勾选 APPROVED 用例"] --> B["检查语料修订一致"]
  B -->|不一致| X["Toast 拒绝，不发请求"]
  B -->|一致| C["POST /benchmark-suites 建 v0 草稿"]
  C --> D["POST /benchmark-suites/{draftId}/versions"]
  D --> E["服务端按顺序校验用途/语料/成员/兼容 Agent"]
  E -->|通过| F["插入 suiteKey-vN，status=PUBLISHED"]
  E -->|失败| G["返回 422 problem+json"]
  F --> H["refreshPlatformData 重载列表"]
  H --> I["选中新版本并切到评测集页签"]
```

第 C 步和第 D 步是两次 HTTP 调用，没有后端事务包着。如果 D 失败，库里会留下一个 `v0` 草稿容器，目前没有清理任务。这是已知的短板，后面应该合成一个服务端事务。

### 表之间的数据关系

```mermaid
erDiagram
  users ||--o{ feedback : "user_id 逻辑引用"
  agents ||--o{ agent_releases : "agent_key 逻辑引用"
  agents ||--o{ benchmark_runs : "agent_key 逻辑引用"
  agents ||--o{ rsi_experiments : "agent_key 逻辑引用"
  model_deployments ||--o{ benchmark_runs : "model_deployment_id 逻辑引用"
  benchmark_cases ||--o{ benchmark_suites : "case_ids JSON 有序快照"
  benchmark_suites ||--o{ benchmark_runs : "suite_id 逻辑引用"
  benchmark_runs ||--o{ benchmark_results : "run_id 逻辑引用"
  benchmark_runs ||--o{ benchmark_baselines : "run_id 逻辑引用"
  rsi_experiments ||--o{ rsi_rounds : "experiment_id 逻辑引用"
```

图里的连线都是逻辑引用。数据库没有外键，也没有级联删除，删不删、怎么删由服务层决定。

## 6. 接口设计

管理接口前缀 `/api/v1/admin`，公开接口只有 `GET /api/v1/agents`。请求头 `X-Paper-Agent-User` 和 `X-Paper-Agent-Role: ADMIN` 由同源代理注入，浏览器自己带的不算数。

分页参数 `limit` 默认 50、范围 1–200，`cursor` 填上一页最后一条 `id`，SQL 条件是 `id > cursor`，返回 `{ items, nextCursor }`。

出错时统一返回 `application/problem+json`，四个字段固定：

```json
{
  "status": 409,
  "code": "CASE_VERSION_LOCKED",
  "title": "已审核用例不可修改，请创建新版本",
  "detail": "已审核用例不可修改，请创建新版本",
  "requestId": "f2b0f6a1-9c44-4b8e-8a21-6c3f0d1e7a90"
}
```

下面按资源给真实请求和响应。为了避免反复贴同一个十几字段的大对象，状态变化只列出变化后的关键字段，其余字段和前一条相同。

### Agent 目录与发布

| 方法 | 路径 | 请求体 | 成功状态 |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/agents` | 无 | 200 `{ items: AgentSummary[] }` |
| GET | `/api/v1/admin/agents/{agentKey}/releases` | 无 | 200 `{ items: ReleaseView[] }` |
| POST | `/api/v1/admin/agents/{agentKey}/releases` | `ReleaseRequest` | 201 `ReleaseView` |
| PUT | `/api/v1/admin/agents/{agentKey}/availability` | `{ enabled, reason }` | 200 `AgentSummary` |
| PUT | `/api/v1/admin/agents/{agentKey}/active-release` | `{ releaseId, reason }` | 200 `AgentSummary` |
| GET | `/api/v1/agents` | 无 | 200 `{ items: PublicAgent[] }` |

`GET /api/v1/admin/agents` 的返回示例：

```json
{
  "items": [
    {
      "agentKey": "paper-agent",
      "name": "论文 Agent",
      "description": "论文阅读、引用核对、实验追溯与写作改进 Agent",
      "enabled": true,
      "disabledReason": null,
      "activeReleaseId": "rel-2026-12-01",
      "activeVersion": "0.4.2",
      "releases": [
        {
          "releaseId": "rel-2026-12-01",
          "version": "0.4.2",
          "contractVersion": "1.0",
          "capabilities": ["citation-check", "latex-edit"],
          "bundleDigest": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          "evalImageDigest": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
          "verified": true
        }
      ]
    }
  ]
}
```

注册新发布版本 `POST /api/v1/admin/agents/paper-agent/releases`：

```json
{
  "manifest": {
    "releaseId": "rel-2026-12-02",
    "agentKey": "paper-agent",
    "version": "0.4.3",
    "bundleDigest": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "evalImageDigest": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
    "contractVersion": "1.0",
    "capabilities": ["citation-check"],
    "signingKeyId": "release-key-2026"
  },
  "signature": "<Base64url 编码的 96 字节 P-384 ES384 签名>",
  "notes": "修复引用核对边界条件"
}
```

成功返回 201：

```json
{
  "releaseId": "rel-2026-12-02",
  "version": "0.4.3",
  "contractVersion": "1.0",
  "capabilities": ["citation-check"],
  "bundleDigest": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "evalImageDigest": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
  "verified": true
}
```

签名被改一个字符回 422：

```json
{
  "status": 422,
  "code": "INVALID_RELEASE_SIGNATURE",
  "title": "发布清单 ES384 签名无效",
  "detail": "发布清单 ES384 签名无效",
  "requestId": "6d3a7c21-1b8e-4f0a-9d55-7e2c4b8a1f03"
}
```

`signingKeyId` 没配公钥回 422 `UNKNOWN_SIGNING_KEY`，重复 `releaseId` 回 409 `RELEASE_ALREADY_EXISTS`，错误体结构相同。

停用 Agent 调 `PUT /api/v1/admin/agents/paper-agent/availability`：

```json
{ "enabled": false, "reason": "发现引用漏检" }
```

返回 200：

```json
{
  "agentKey": "paper-agent",
  "name": "论文 Agent",
  "description": "论文阅读、引用核对、实验追溯与写作改进 Agent",
  "enabled": false,
  "disabledReason": "发现引用漏检",
  "activeReleaseId": "rel-2026-12-01",
  "activeVersion": "0.4.2",
  "releases": [
    {
      "releaseId": "rel-2026-12-01",
      "version": "0.4.2",
      "contractVersion": "1.0",
      "capabilities": ["citation-check", "latex-edit"],
      "bundleDigest": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "evalImageDigest": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
      "verified": true
    }
  ]
}
```

`enabled=false` 但没填 reason 回 422 `DISABLE_REASON_REQUIRED`。停用期间 `GET /api/v1/agents` 不返回该 Agent，可用状态长这样：

```json
{
  "items": [
    {
      "agentKey": "paper-agent",
      "name": "论文 Agent",
      "description": "论文阅读、引用核对、实验追溯与写作改进 Agent",
      "releaseId": "rel-2026-12-01",
      "version": "0.4.2",
      "contractVersion": "1.0",
      "capabilities": ["citation-check", "latex-edit"]
    }
  ]
}
```

### 模型部署

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/model-deployments` | 过滤 `modelMode`、`provider`、`enabled`、`revisionStatus` |
| POST | `/api/v1/admin/model-deployments` | 创建，201 |
| GET | `/api/v1/admin/model-deployments/{id}` | 查询，不存在 404 |

创建 PINNED 部署（给了 `revisionLabel`）：

```json
{
  "modelMode": "local",
  "provider": "custom",
  "modelId": "deepseek-v4.1-flash",
  "displayName": "DeepSeek V4.1 Flash",
  "revisionLabel": "2026-12-01",
  "parameters": { "temperature": 0.2 },
  "endpointPolicy": { "timeoutMs": 30000 },
  "enabled": true
}
```

返回 201：

```json
{
  "id": "md-7f3a91c2e4b0",
  "displayName": "DeepSeek V4.1 Flash",
  "provider": "custom",
  "modelId": "deepseek-v4.1-flash",
  "modelMode": "local",
  "revisionLabel": "2026-12-01",
  "revisionStatus": "PINNED",
  "fingerprint": "a3f1c0...（64 位十六进制 SHA-256）",
  "parameters": { "temperature": 0.2 },
  "endpointPolicy": { "timeoutMs": 30000 },
  "enabled": true,
  "createdAt": "2026-12-23T12:00:00Z",
  "updatedAt": "2026-12-23T12:00:00Z"
}
```

把 `revisionLabel`、`fingerprint`、`parameters`、`endpointPolicy` 都留空，返回的是 UNPINNED 部署：

```json
{
  "id": "md-9c10e4b7a2f1",
  "displayName": "deepseek-v4.1-flash",
  "provider": "custom",
  "modelId": "deepseek-v4.1-flash",
  "modelMode": "local",
  "revisionLabel": "UNPINNED",
  "revisionStatus": "UNPINNED",
  "fingerprint": null,
  "parameters": null,
  "endpointPolicy": null,
  "enabled": true,
  "createdAt": "2026-12-23T12:01:00Z",
  "updatedAt": "2026-12-23T12:01:00Z"
}
```

列表接口 `GET /api/v1/admin/model-deployments?enabled=true` 返回：

```json
{
  "items": [
    {
      "id": "md-7f3a91c2e4b0",
      "displayName": "DeepSeek V4.1 Flash",
      "provider": "custom",
      "modelId": "deepseek-v4.1-flash",
      "modelMode": "local",
      "revisionLabel": "2026-12-01",
      "revisionStatus": "PINNED",
      "fingerprint": "a3f1c0...（64 位十六进制 SHA-256）",
      "parameters": { "temperature": 0.2 },
      "endpointPolicy": { "timeoutMs": 30000 },
      "enabled": true,
      "createdAt": "2026-12-23T12:00:00Z",
      "updatedAt": "2026-12-23T12:00:00Z"
    }
  ],
  "nextCursor": null
}
```

重复 ID 回 409 `MODEL_DEPLOYMENT_ALREADY_EXISTS`：

```json
{
  "status": 409,
  "code": "MODEL_DEPLOYMENT_ALREADY_EXISTS",
  "title": "模型部署 ID 已存在",
  "detail": "模型部署 ID 已存在",
  "requestId": "b7e1a940-3c22-4d51-8f60-2a9c1d4e7b82"
}
```

### Benchmark 用例

| 方法 | 路径 | 请求体 | 成功状态 |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/benchmark-cases` | 查询参数 `status`、`limit`、`cursor` | 200 `{ items, nextCursor }` |
| POST | `/api/v1/admin/benchmark-cases` | `CreateRequest` | 201 `BenchmarkCase` |
| GET | `/api/v1/admin/benchmark-cases/{id}` | 无 | 200 `BenchmarkCase` |
| PUT | `/api/v1/admin/benchmark-cases/{id}` | `UpdateRequest` | 200 `BenchmarkCase` |
| POST | `/api/v1/admin/benchmark-cases/{id}/versions` | `UpdateRequest`（可空） | 201 `BenchmarkCase` |
| POST | `/api/v1/admin/benchmark-cases/{id}/submit` | 无 | 200 `BenchmarkCase` |
| PUT | `/api/v1/admin/benchmark-cases/{id}/review` | `{ decision, reason }` | 200 `BenchmarkCase` |

创建用例：

```json
{
  "title": "核对表 2 中 DI-FGSM 迁移成功率",
  "kind": "QA",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请依据 TransferAttack Wiki 对比 MI-FGSM 与 DI-FGSM 的迁移成功率，并标注出处。",
  "expectation": {},
  "rubric": "必须引用具体表格数值与对应 wiki 文件路径。"
}
```

返回 201，此时状态是 `DRAFT`：

```json
{
  "benchmarkCaseId": "C-4821@v1",
  "caseKey": "C-4821",
  "version": "v1",
  "title": "核对表 2 中 DI-FGSM 迁移成功率",
  "kind": "QA",
  "status": "DRAFT",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请依据 TransferAttack Wiki 对比 MI-FGSM 与 DI-FGSM 的迁移成功率，并标注出处。",
  "expectation": {},
  "rubric": "必须引用具体表格数值与对应 wiki 文件路径。",
  "author": "admin",
  "reviewedBy": null,
  "reviewedAt": null,
  "reviewReason": null,
  "createdAt": "2026-12-23T12:00:00Z",
  "updatedAt": "2026-12-23T12:00:00Z"
}
```

紧接着 `POST /api/v1/admin/benchmark-cases/C-4821@v1/submit` 返回 200，状态变成 `IN_REVIEW`：

```json
{
  "benchmarkCaseId": "C-4821@v1",
  "caseKey": "C-4821",
  "version": "v1",
  "title": "核对表 2 中 DI-FGSM 迁移成功率",
  "kind": "QA",
  "status": "IN_REVIEW",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请依据 TransferAttack Wiki 对比 MI-FGSM 与 DI-FGSM 的迁移成功率，并标注出处。",
  "expectation": {},
  "rubric": "必须引用具体表格数值与对应 wiki 文件路径。",
  "author": "admin",
  "reviewedBy": null,
  "reviewedAt": null,
  "reviewReason": null,
  "createdAt": "2026-12-23T12:00:00Z",
  "updatedAt": "2026-12-23T12:00:30Z"
}
```

前端「新建用例」就是创建加提交这两步连着调。编辑请求 `PUT /api/v1/admin/benchmark-cases/C-4821@v1`：

```json
{
  "title": "核对表 2 中 DI-FGSM 迁移成功率（修订）",
  "kind": "CITATION_CHECK",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请核对 DI-FGSM 的表格数值并给出原文路径。",
  "expectation": {},
  "rubric": "必须给出表格数值、出处与扰动预算。"
}
```

成功返回 200。注意 `status` 是 `DRAFT` 而不是 `CHANGES_REQUESTED`，`reviewReason` 已清空：

```json
{
  "benchmarkCaseId": "C-4821@v1",
  "caseKey": "C-4821",
  "version": "v1",
  "title": "核对表 2 中 DI-FGSM 迁移成功率（修订）",
  "kind": "CITATION_CHECK",
  "status": "DRAFT",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请核对 DI-FGSM 的表格数值并给出原文路径。",
  "expectation": {},
  "rubric": "必须给出表格数值、出处与扰动预算。",
  "author": "admin",
  "reviewedBy": null,
  "reviewedAt": null,
  "reviewReason": null,
  "createdAt": "2026-12-23T12:00:00Z",
  "updatedAt": "2026-12-23T12:05:00Z"
}
```

审核请求 `PUT /api/v1/admin/benchmark-cases/C-4821@v1/review`：

```json
{ "decision": "APPROVED", "reason": "维护台审核通过" }
```

审核通过返回 200：

```json
{
  "benchmarkCaseId": "C-4821@v1",
  "caseKey": "C-4821",
  "version": "v1",
  "title": "核对表 2 中 DI-FGSM 迁移成功率（修订）",
  "kind": "CITATION_CHECK",
  "status": "APPROVED",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "sourceIds": [],
  "input": "请核对 DI-FGSM 的表格数值并给出原文路径。",
  "expectation": {},
  "rubric": "必须给出表格数值、出处与扰动预算。",
  "author": "admin",
  "reviewedBy": "admin",
  "reviewedAt": "2026-12-23T12:10:00Z",
  "reviewReason": "维护台审核通过",
  "createdAt": "2026-12-23T12:00:00Z",
  "updatedAt": "2026-12-23T12:10:00Z"
}
```

退回传 `{"decision": "CHANGES_REQUESTED", "reason": "需补充扰动预算"}`，返回同一个对象，`status` 是 `CHANGES_REQUESTED`、`reviewReason` 是退回理由。reason 为空回 422 `REVIEW_REASON_REQUIRED`，审核通过后再次 PUT 回 409 `CASE_VERSION_LOCKED`（响应体见本节开头）。

列表查询 `GET /api/v1/admin/benchmark-cases?status=APPROVED&limit=50` 返回：

```json
{
  "items": [
    { "benchmarkCaseId": "C-4821@v1", "caseKey": "C-4821", "version": "v1", "title": "核对表 2 中 DI-FGSM 迁移成功率", "kind": "QA", "status": "APPROVED", "corpusRevisionId": "transferattack-wiki@706a2d4", "input": "...", "rubric": "...", "author": "admin", "reviewedBy": "admin", "reviewedAt": "2026-12-23T12:10:00Z", "reviewReason": null }
  ],
  "nextCursor": null
}
```

### Benchmark 评测集

| 方法 | 路径 | 请求体 | 成功状态 |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/benchmark-suites` | 查询参数 `agentKey`、`purpose`、`name`、`limit`、`cursor` | 200 `{ items, nextCursor }` |
| POST | `/api/v1/admin/benchmark-suites` | `{ name, description }` | 201 `BenchmarkSuite`（`v0` 草稿） |
| GET | `/api/v1/admin/benchmark-suites/{id}` | 无 | 200 `BenchmarkSuite`（展开 `cases`） |
| PUT | `/api/v1/admin/benchmark-suites/{id}` | `{ name, description, caseIds, compatibleAgents }` | 200 `BenchmarkSuite` |
| POST | `/api/v1/admin/benchmark-suites/{id}/versions` | `PublishRequest` | 201 `BenchmarkSuite`（`vN` 冻结） |

先建 `v0` 草稿：

```json
{
  "name": "公式与定理复核集",
  "description": "维护台发布，包含 1 条已审核用例"
}
```

返回 201：

```json
{
  "benchmarkSuiteId": "SV-2026-12-23-v0",
  "suiteKey": "SV-2026-12-23",
  "versionNo": 0,
  "name": "公式与定理复核集",
  "description": "维护台发布，包含 1 条已审核用例",
  "purpose": "REGRESSION",
  "corpusRevisionId": "",
  "status": "DRAFT",
  "caseIds": [],
  "cases": [],
  "compatibleAgents": [],
  "publishedBy": "admin",
  "publishedAt": null,
  "createdAt": "2026-12-23T12:11:00Z",
  "updatedAt": "2026-12-23T12:11:00Z"
}
```

`PUT /api/v1/admin/benchmark-suites/SV-2026-12-23-v0` 可以改草稿的名称、描述、成员和兼容 Agent：

```json
{
  "name": "公式与定理复核集",
  "description": "维护台发布，包含 1 条已审核用例",
  "caseIds": ["C-4821@v1"],
  "compatibleAgents": ["paper-agent"]
}
```

成功返回 200，结构与建草稿的响应相同，只是 `caseIds` 和 `compatibleAgents` 填上了。对已发布版本调用这个 PUT 回 409 `SUITE_VERSION_LOCKED`。

发布冻结版本 `POST /api/v1/admin/benchmark-suites/SV-2026-12-23-v0/versions`：

```json
{
  "purpose": "REGRESSION",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "caseIds": ["C-4821@v1"],
  "compatibleAgents": ["paper-agent"]
}
```

返回 201，状态变 `PUBLISHED`，`cases` 带上成员用例快照：

```json
{
  "benchmarkSuiteId": "SV-2026-12-23-v1",
  "suiteKey": "SV-2026-12-23",
  "versionNo": 1,
  "name": "公式与定理复核集",
  "description": "维护台发布，包含 1 条已审核用例",
  "purpose": "REGRESSION",
  "corpusRevisionId": "transferattack-wiki@706a2d4",
  "status": "PUBLISHED",
  "caseIds": ["C-4821@v1"],
  "cases": [
    { "benchmarkCaseId": "C-4821@v1", "title": "核对表 2 中 DI-FGSM 迁移成功率", "status": "APPROVED", "kind": "QA" }
  ],
  "compatibleAgents": ["paper-agent"],
  "publishedBy": "admin",
  "publishedAt": "2026-12-23T12:12:00Z",
  "createdAt": "2026-12-23T12:11:00Z",
  "updatedAt": "2026-12-23T12:12:00Z"
}
```

成员没审核时回 422：

```json
{
  "status": 422,
  "code": "SUITE_CASE_NOT_APPROVED",
  "title": "评测集成员必须全部为 APPROVED: C-4822@v1",
  "detail": "评测集成员必须全部为 APPROVED: C-4822@v1",
  "requestId": "4c9d8e72-6f31-4a05-bc18-9d2e5f7a3c10"
}
```

列表接口 `GET /api/v1/admin/benchmark-suites?purpose=REGRESSION&limit=50` 返回 `{ "items": [ ... ], "nextCursor": null }`。列表不展开 `cases`，只给 `caseIds`；`GET /api/v1/admin/benchmark-suites/SV-2026-12-23-v1` 才带成员快照。

后端没启用开发身份头时，所有管理接口先返回 401：

```json
{
  "status": 401,
  "code": "UNAUTHENTICATED",
  "title": "需要登录",
  "detail": "真实登录尚未接入，管理接口默认拒绝访问",
  "requestId": "e1b7a4c0-82d5-4f39-9a16-0c5d3e8b7a21"
}
```

### 错误码汇总

错误码都放在响应体的 `code` 字段里，按领域分组：

```json
{
  "auth": ["UNAUTHENTICATED", "FORBIDDEN"],
  "common": ["INVALID_LIMIT", "NOT_FOUND", "INTERNAL_ERROR"],
  "agent": ["AGENT_NOT_FOUND", "INVALID_RELEASE_MANIFEST", "UNKNOWN_SIGNING_KEY", "INVALID_RELEASE_SIGNATURE", "RELEASE_AGENT_MISMATCH", "RELEASE_ALREADY_EXISTS", "DISABLE_REASON_REQUIRED", "RELEASE_NOT_FOUND_FOR_AGENT", "INVALID_STORED_MANIFEST"],
  "modelDeployment": ["MODEL_DEPLOYMENT_NOT_FOUND", "MODEL_DEPLOYMENT_ALREADY_EXISTS", "INVALID_MODEL_DEPLOYMENT"],
  "benchmarkCase": ["BENCHMARK_CASE_NOT_FOUND", "INVALID_BENCHMARK_CASE", "CASE_VERSION_EXISTS", "CASE_VERSION_LOCKED", "CASE_IN_REVIEW", "CASE_NOT_EDITABLE", "CASE_NOT_IN_REVIEW", "INVALID_REVIEW_DECISION", "REVIEW_REASON_REQUIRED", "INVALID_REVIEW_REASON", "CASE_CONCURRENT_MODIFICATION", "INVALID_STORED_CASE"],
  "benchmarkSuite": ["BENCHMARK_SUITE_NOT_FOUND", "INVALID_BENCHMARK_SUITE", "BENCHMARK_SUITE_ALREADY_EXISTS", "SUITE_VERSION_LOCKED", "SUITE_CONCURRENT_MODIFICATION", "EMPTY_SUITE", "INVALID_SUITE_PURPOSE", "INVALID_SUITE_CORPUS", "DUPLICATE_SUITE_CASE", "SUITE_CASE_NOT_FOUND", "SUITE_CASE_NOT_APPROVED", "SUITE_CASE_CORPUS_MISMATCH", "INVALID_SUITE_AGENT", "DUPLICATE_SUITE_AGENT", "SUITE_AGENT_NOT_FOUND", "INVALID_STORED_SUITE", "INVALID_SUITE_JSON"],
  "proxy": ["PLATFORM_PROXY_DISABLED", "PLATFORM_PROXY_UNAVAILABLE", "PLATFORM_UNAVAILABLE", "BODY_TOO_LARGE", "INVALID_PROXY_REQUEST"]
}
```

## 7. 页面设计

### 先看懂界面

打开 DSH 后，左侧栏有两个入口：`Benchmark · 维护台` 和 `论文工作空间`。点 `Benchmark · 维护台` 进入这一节说的维护台。页面顶部是一排页签：评测概览、用例库、评测集、评测运行、结果与对照、反馈与 RSI。页签后面的数字表示当前有多少条记录，比如「用例库 3」就是库里有 3 道题。页签下面有一条状态提示，绿色 `平台已连接` 表示后台数据库能用；如果显示平台不可用，说明后端服务没启动或地址没配好，这时只能看，不能保存。

第一次接触这个项目，先记住几个词：

- 用例：一道评测题，包含题目说明（Prompt）、怎么打分（评分标准）、适用的论文资料版本，以及审核状态。编号长得像 `C-4821@v1`，`@` 后面是版本号。
- 评测集：把若干道已经审核通过的题冻成一份固定试卷，发布后不能改。编号长得像 `SV-2026-12-23-v1`。
- 语料修订：论文资料的某个固定版本，比如 `transferattack-wiki@706a2d4`。同一份评测集里的题必须来自同一个语料版本，不然分数没法比。
- 评测运行：拿一份评测集去跑一次 Agent 和模型，产生一份结果记录。
- 基线：选一次已完成或待复核的运行当参照，后面新跑的结果跟它比。

用例的状态有四种，页面上用不同颜色的小标签表示：`草稿` 是刚建好还没送审；`待审核` 是等管理员决定；`需修改` 是审核没过、被退回；`已通过` 是内容锁定，可以放进评测集。运行的状态有 `排队中`、`执行中`、`待复核`、`已完成`、`已取消`。

### 评测概览

这一页回答「现在跑到哪了」。进去先看右上两个按钮：`全部运行` 跳到运行列表，`发起评测运行` 打开新建运行的弹窗。

页面上方可以切换查看角度。默认按 Agent 看：先选一个 Agent（比如「论文 Agent · 0.4.2」），再选它兼容的评测集，最后选目标模型。也可以切到按评测集看，顺序变成先选评测集、再选兼容 Agent、最后选模型。选了一个之后，另一个列表会自动只留下能配对的选项。

中间四张数字卡分别显示最新通过率、当前基线通过率、待复核的用例数、当前范围内的运行次数。没有可判定结果时显示 `—` 和「暂无可判定运行」，这是空状态，不是报错。再往下是一条通过率趋势图和一张运行摘要表，点折线上的点或表格里的行，都会弹出那次运行的详情。

### 用例库

这一页管所有题目。右上角有搜索框和「新建用例」按钮。搜索框支持输入编号、标题或类型，比如输入「引用」就能筛出引用核查类的题。下面一排状态按钮（全部、已通过、待审核、需修改、草稿）用来按状态过滤，右边显示「共匹配 N / M 条用例」。

表格每一行是一道用例，列出编号、标题、类型、状态、被哪些评测集引用，以及操作按钮。刚接触时最需要注意的是操作列：只有 `草稿` 和 `需修改` 的题旁边才有「编辑」按钮；`待审核` 和 `已通过` 的题没有编辑入口，因为内容已经进入审核或锁定阶段。`已通过` 的题要改内容，得先基于它生成一个新版本，而不是改原来那条。

点「新建用例」会弹出表单，填标题、类型、评测输入 Prompt 和评分标准，点「保存到平台并提交审核」。保存后这道题直接进入「待审核」，不会停在草稿。

点「编辑」会打开同一个表单，四个字段会预填当前内容。改完点「保存修改」，页面会提示「已保存用例 C-4821 的修改，当前状态：草稿」。这里新人容易疑惑：为什么原来标着「需修改」，保存后变成「草稿」了？因为后端规定，退回后的题一旦重新编辑，就当作重新起草，退回理由也会清空，需要再点一次「提交审核」才能重新送审。

点「详情 / 审核」打开详情弹窗，能看到完整 Prompt 和评分标准。底部按钮按状态变化：草稿或需修改给「提交审核」，待审核给「退回修改」和「通过审核」，已通过没有按钮。退回或通过后列表会立刻刷新，状态标签跟着变。

### 评测集

这一页把审好的题组成固定试卷。每张卡片是一份发布出去的评测集版本，标题形如 `SV-2026-12-23-v1 · 公式与定理复核集`，下面一行写明用途、语料修订、包含多少道题、什么时候发布。用途同时给中文和英文，例如「回归评测（REGRESSION）」，英文是给程序用的，看中文即可。

「展开成员」能在卡片里直接看这套卷子有哪些题，「成员清单」弹窗也是看同一份内容。已经发布的版本不能修改，这是为了保证以前跑过的分数以后还能对得上。

点右上角「发布新评测集版本」打开表单。弹窗只列出 `已通过` 的用例，默认全选，可以取消勾选。接着填名字，选用途：`回归评测（REGRESSION）` 用于检查改动有没有把原来会做的题做坏，日常默认选它；`训练集（TRAIN）`、`验证集（VAL）`、`测试集（TEST）` 留给后续自动改进流程分别做学习、调参筛选和最终验收。用途只是给这套卷子分类，选错不会立刻影响普通运行，但后续流程会依赖它。

点「发布版本（N 例）」时，前端先检查所选的题是不是来自同一个语料版本，不一致会直接提示并停止；一致的话就保存并冻结，随后刷新页面，新版本会出现在列表里。发布成功后 Toast 显示「已发布冻结评测集版本 SV-2026-12-23-v1（含 1 条用例）」。

### 评测运行

这一页看评测任务队列。顶部可以按状态筛选，右侧显示「共 N 条运行记录」。表格列出运行编号、用的 Agent 和版本、哪份评测集、目标模型、通过率、覆盖率、状态、以及「详情」「复跑」「取消」按钮。当前基线那一行会在编号旁边带一个「基线」小标签。

点「发起评测运行」弹出表单，依次选目标 Agent、发布版本、兼容的评测集版本、目标模型部署。提交后列表最前面会多出一条 `排队中` 的运行，包含所选评测集里的每道题，并提示「已发起评测运行 RUN-2413（状态：QUEUED）」。这一步目前只在页面内存里造出运行记录，没有真正把任务送进 Docker 沙箱执行，刷新页面或重启 DSH 后这些模拟运行会消失。

排队中或执行中的运行可以点「取消」。任何运行都能点「复跑」，会按原来的 Agent、评测集和模型重新生成一条新编号的运行。「详情」弹窗里能看到逐题的证据和判定，可以对 `待复核` 或 `已完成` 的运行做逐例人工复核（判定通过或判定失败），也可以把这次运行设为当前基线；排队中的运行不能设为基线，按钮是灰的。

### 结果与对照

这一页比较两次运行，回答「新版本是变好了还是变差了」。上方两个下拉框分别选「基线运行」和「候选运行」，点「交换对照」可以对调两者。如果候选运行满足设为基线的条件，右侧还能直接把它设为基线。

下拉框下面有一条醒目的条件标签，读的时候先看它：

- `条件一致 · 可直接对照`：两次跑的是同一份评测集、同一语料版本、同一个模型快照，分数可以直接比。
- `目标模型不同 · 仅作模型对照`：评测集和语料一样，但模型不同，只能看模型之间的差异，不能当成 Agent 版本改进。
- `评测集或语料修订不一致 · 仅供参考`：连卷子或资料版本都不一样，分数只能随便看看。

标签下面的摘要会把基线和候选的完整模型条件都写出来，格式是「模型名称 · 模型标识 · 修订标识」，方便确认到底比的是什么。再往下是逐题差异表，把每道题标成改善、回归、待复核、未判定或没变化，可以按类别过滤，比如只看「较基线回归失败」的题。

### 反馈与 RSI

这一页处理用户反馈和自动改进实验，目前也是页面内存模拟，生产界面默认没有数据，看起来会是空的。

上半部分是用户授权反馈审核，可以按「全部 / 待审核 / 已转用例 / 已忽略」筛选。点开一条反馈能看到脱敏后的问题和摘要；「忽略」把它标记成已忽略，「整理为待审核用例」会据此生成一道新的待审核题并放进用例库。

下半部分是 RSI 实验列表，记录基线版本到候选版本的迭代。点「发起新 RSI 实验」会生成一条占位实验；状态为「候选就绪」时可以「采用候选」，采用后 Agent 的当前版本会切换过去，同 Agent 之前采用的实验会标成「已被替代」；也可以「回退至基线」把版本切回来。

### 论文工作空间

这是左侧栏的第二个入口，和评测数据没有直接关系，给写论文时用。页面分三块：左边是文件树和带行号的 LaTeX 源码，右边是排版预览占位（标明未编译），下方是聊天区和工作区选择器。

工作区列表来自 DSH 宿主，加载中或加载失败时会显示对应提示并回退到内置样例，失败时旁边有重连按钮。有多个工作区时，底部的工作区名称可以点开切换；只有一个工作区时选择器是禁用的。

聊天回答里带位置标记，点一下就会跳到对应的源码行；反过来，点源码行或预览里的段落，也会滚回对应的回答。找不到关联回答时会提示「第 N 行暂无关联回答」。聊天区可以「收起文档」「最大化」，也可以拖动中间分隔条调高度（范围 160 到 520 像素）。底部输入框目前是占位，发送按钮是灰的，还没有接模型调用。

页面上的提示语都是大白话：平台连通时顶部显示「平台已连接」；保存编辑后提示「已保存用例 C-4821 的修改，当前状态：草稿」；发布评测集后提示「已发布冻结评测集版本 SV-2026-12-23-v1（含 1 条用例）」；平台没连接时提示「平台未连接，无法编辑用例 C-4821」并说明要先启动后端。

## 8. 跑批设计

没有定时任务，也没有后台批处理。按计划触发的动作只有两类：应用启动时 Flyway 执行 `classpath:db/schema` 下的迁移，以及构建阶段跑的测试套件。

评测运行、RSI 轮次推进这类真正需要异步执行的工作，表结构已经预留（`benchmark_runs`、`benchmark_results`、`rsi_rounds`），但运行入口只在维护台会话内存里插一条 `QUEUED` 占位，还没有执行器去领走它。后面接执行器时，建议守住这几条：

- 执行器按 `benchmark_runs.id` 领任务，用 `status` 和 `started_at` 抢占，避免同一运行被两个 worker 同时跑。
- 每个运行单独分配工作目录，只读挂载冻结语料和评测集快照。结果按 `(run_id, case_id)` 唯一约束写入 `benchmark_results`，重跑生成新 `run_id`，不覆盖旧结果。
- 超时、取消、OOM 和沙箱异常都要写回 `status` 与 `finished_at`，不能让运行停在 `RUNNING`。
- RSI 轮次的结果差值从关联运行实时算，不在 `rsi_experiments` 里缓存派生列，数据库契约校验会检查这一点。

这些是后续约束，不是已实现的功能。批次调度框架、并发度、重试次数和死信处理都得等执行器定下来再定。

## 9. 数据库设计

目标数据库是 MySQL 8.4，自动化和本机验收用 H2 的 MySQL 兼容模式。12 张表，跨表引用都是应用层逻辑外键，不建数据库级 `FOREIGN KEY`，也不做级联删除。普通表都带 `created_at`、`updated_at`、`deleted_at` 三列，查询一律过滤 `deleted_at IS NULL`；时间列用 `DATETIME(6)`，Java 侧统一用 `Instant`，JVM 默认时区设为 UTC。

下面按表列出字段名、类型和说明。说明里出现的「逻辑指向」表示这列存的是另一张表的主键，由程序保证引用有效，数据库不强制检查。

### users（业务身份）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，业务身份 ID，如 admin、researcher-li |
| display_name | VARCHAR(128) NOT NULL | 显示名称 |
| role | VARCHAR(16) NOT NULL | 角色，ADMIN 或 USER |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

初始化只插入两个业务身份，不保存登录密码或会话信息。

### agents（Agent 目录）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| agent_key | VARCHAR(64) NOT NULL | 主键，Agent 唯一键，如 paper-agent |
| name | VARCHAR(128) NOT NULL | Agent 名称 |
| description | VARCHAR(512) NULL | Agent 描述 |
| enabled | TINYINT(1) NOT NULL DEFAULT 1 | 是否启用，0 表示停用并从公开目录隐藏 |
| disabled_reason | VARCHAR(512) NULL | 停用原因，停用必填，启用时清空 |
| active_release_id | VARCHAR(64) NULL | 当前激活的发布版本 ID，逻辑指向 agent_releases.id |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

初始化插入一条 paper-agent 目录记录。

### agent_releases（Agent 签名发布）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，发布 ID，来自清单 releaseId |
| agent_key | VARCHAR(64) NOT NULL | 所属 Agent 键，逻辑指向 agents.agent_key |
| version | VARCHAR(32) NOT NULL | 版本号，与 agent_key 联合唯一 |
| manifest_json | JSON NOT NULL | 规范化后的发布清单 JSON |
| manifest_sha256 | CHAR(64) NOT NULL | 规范化清单的 SHA-256 摘要 |
| bundle_digest | CHAR(64) NOT NULL | Agent Bundle 摘要 |
| eval_image_digest | CHAR(64) NOT NULL | 评测镜像摘要 |
| contract_version | VARCHAR(32) NOT NULL | 契约版本 |
| capabilities_json | JSON NOT NULL | 能力列表快照 |
| signature | TEXT NOT NULL | Base64url 编码的 ES384 签名 |
| signing_key_id | VARCHAR(128) NOT NULL | 验签公钥 ID |
| published_by | VARCHAR(64) NOT NULL | 发布操作人 |
| published_at | DATETIME(6) NOT NULL | 发布时间 |
| notes | VARCHAR(512) NULL | 发布备注 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(agent_key, version)`；索引 `(agent_key, published_at)` 用于按 Agent 查发布列表。

### model_deployments（模型部署目录）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，缺省生成 md- 加 12 位随机字符 |
| display_name | VARCHAR(128) NOT NULL | 展示名称，未填时取 model_id |
| provider | VARCHAR(64) NOT NULL | 模型供应商，必填 |
| model_id | VARCHAR(128) NOT NULL | 模型标识，必填 |
| model_mode | VARCHAR(24) NOT NULL | 模型模式，必填 |
| revision_label | VARCHAR(64) NOT NULL | 版本标签，空值写 UNPINNED |
| revision_status | VARCHAR(16) NOT NULL | 锁定状态，PINNED 或 UNPINNED |
| fingerprint | CHAR(64) NULL | PINNED 时的规范化 SHA-256 指纹，UNPINNED 时为 NULL |
| parameters | JSON NULL | 模型参数快照，参与指纹计算 |
| endpoint_policy | JSON NULL | 端点策略快照，参与指纹计算 |
| enabled | TINYINT(1) NOT NULL DEFAULT 1 | 是否启用 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

索引 `(model_mode, provider, enabled, revision_status)` 用于按条件过滤部署。

### benchmark_cases（评测用例）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，用例版本 ID，格式 caseKey@vN |
| case_key | VARCHAR(32) NOT NULL | 用例键，最长 32 字符且不含 @，与 version 联合唯一 |
| version | VARCHAR(16) NOT NULL | 版本号，如 v1、v2 |
| title | VARCHAR(256) NOT NULL | 用例标题，必填且不超过 256 字符 |
| case_type | VARCHAR(24) NOT NULL | 用例类型，QA、CITATION_CHECK 或 TASK |
| status | VARCHAR(24) NOT NULL | 状态，DRAFT、IN_REVIEW、APPROVED 或 CHANGES_REQUESTED |
| corpus_rev | VARCHAR(128) NOT NULL | 语料修订，必填且不超过 128 字符 |
| source_refs | JSON NULL | 来源引用，数组或对象 |
| prompt | TEXT NOT NULL | 评测输入 Prompt，必填 |
| expectation | JSON NULL | 期望结果结构，数组或对象 |
| rubric | TEXT NOT NULL | 评分标准，必填 |
| author_id | VARCHAR(64) NOT NULL | 创建人或新版本作者 |
| reviewed_by | VARCHAR(64) NULL | 最近审核人 |
| reviewed_at | DATETIME(6) NULL | 最近审核时间 |
| review_reason | VARCHAR(1000) NULL | 审核意见或退回理由，编辑后清空 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(case_key, version)`；索引 `(status)`。审核通过的版本锁定，修改必须生成新版本。

### benchmark_suites（评测集）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，评测集版本 ID，格式 suiteKey-vN |
| suite_key | VARCHAR(64) NOT NULL | 评测集系列键，与 version_no 联合唯一 |
| version_no | INT UNSIGNED NOT NULL | 版本号，0 表示草稿容器，大于等于 1 表示冻结发布 |
| name | VARCHAR(256) NOT NULL | 评测集名称，必填且不超过 256 字符 |
| description | VARCHAR(512) NULL | 评测集描述 |
| purpose | VARCHAR(16) NOT NULL | 用途，REGRESSION、TRAIN、VAL、TEST、RSI_TRAIN、RSI_VAL 或 RSI_TEST |
| corpus_rev | VARCHAR(128) NOT NULL | 语料修订，发布时必填，成员必须一致 |
| case_ids | JSON NOT NULL | 有序用例版本 ID 数组 |
| compatible_agents | JSON NOT NULL | 兼容 Agent 键数组 |
| published_by | VARCHAR(64) NOT NULL | 发布操作人 |
| published_at | DATETIME(6) NOT NULL | 发布时间 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(suite_key, version_no)`；索引 `(purpose, published_at)`。状态不存列里，由 version_no 算：0 为 DRAFT，大于等于 1 为 PUBLISHED。已发布版本不可修改。

### benchmark_runs（评测运行，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，运行 ID |
| agent_key | VARCHAR(64) NOT NULL | 被测 Agent 键，逻辑指向 agents.agent_key |
| agent_release_id | VARCHAR(64) NULL | 正式发布版本 ID，逻辑指向 agent_releases.id |
| candidate_version | VARCHAR(64) NULL | RSI 候选版本，与 agent_release_id 二选一 |
| rsi_experiment_id | VARCHAR(64) NULL | 所属 RSI 实验 ID |
| rsi_round_no | INT UNSIGNED NULL | 所属 RSI 轮次号 |
| run_purpose | VARCHAR(24) NOT NULL | 运行用途，REGRESSION 或 RSI_TRAIN、RSI_VAL、RSI_TEST |
| suite_id | VARCHAR(64) NOT NULL | 使用的评测集版本 ID，逻辑指向 benchmark_suites.id |
| model_deployment_id | VARCHAR(64) NOT NULL | 目标模型部署 ID，逻辑指向 model_deployments.id |
| corpus_rev | VARCHAR(128) NOT NULL | 运行时语料修订 |
| runtime_profile_digest | VARCHAR(64) NOT NULL | 运行环境摘要，保证可比组一致 |
| evaluator_version | VARCHAR(64) NOT NULL | 评分器版本 |
| frozen_manifest_json | JSON NOT NULL | 冻结的评测清单快照 |
| status | VARCHAR(24) NOT NULL | 运行状态 |
| created_by | VARCHAR(64) NOT NULL | 发起人 |
| rerun_of_run_id | VARCHAR(64) NULL | 复跑来源运行 ID |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| started_at | DATETIME(6) NULL | 开始时间 |
| finished_at | DATETIME(6) NULL | 结束时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

索引 `(agent_key, suite_id, model_deployment_id, runtime_profile_digest, evaluator_version, created_at)`、`(rsi_experiment_id, rsi_round_no, run_purpose)`、`(status)`。

### benchmark_results（逐例结果，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，结果 ID |
| run_id | VARCHAR(64) NOT NULL | 所属运行 ID，逻辑指向 benchmark_runs.id |
| case_id | VARCHAR(64) NOT NULL | 用例版本 ID，逻辑指向 benchmark_cases.id |
| verdict | VARCHAR(24) NOT NULL | 最终判定，自动判定经人工复核后的结果 |
| auto_verdict | VARCHAR(24) NOT NULL | 自动判定，人工复核不覆盖此列 |
| score | DECIMAL(6,4) NULL | 得分 |
| duration_ms | INT UNSIGNED NULL | 单题耗时，毫秒 |
| reason | TEXT NULL | 判定理由 |
| evidence_json | JSON NULL | 证据快照 |
| reviewed_by | VARCHAR(64) NULL | 人工复核人 |
| reviewed_at | DATETIME(6) NULL | 人工复核时间 |
| review_note | VARCHAR(1000) NULL | 复核备注 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(run_id, case_id)`；索引 `(verdict)`。

### benchmark_baselines（基线指针，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| agent_key | VARCHAR(64) NOT NULL | 主键组成部分，Agent 键 |
| suite_id | VARCHAR(64) NOT NULL | 主键组成部分，评测集版本 ID |
| model_deployment_id | VARCHAR(64) NOT NULL | 主键组成部分，模型部署 ID |
| runtime_profile_digest | VARCHAR(64) NOT NULL | 主键组成部分，运行环境摘要 |
| evaluator_version | VARCHAR(64) NOT NULL | 主键组成部分，评分器版本 |
| run_id | VARCHAR(64) NOT NULL | 当前基线运行 ID，逻辑指向 benchmark_runs.id |
| set_by | VARCHAR(64) NOT NULL | 设置基线的人 |
| set_at | DATETIME(6) NOT NULL | 设置基线的时间 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

主键是前五列的组合，表示基线按完整可比组唯一确定；索引 `(run_id)`。

### feedback（用户反馈，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，反馈 ID |
| user_id | VARCHAR(64) NOT NULL | 提交用户 ID，逻辑指向 users.id |
| agent_key | VARCHAR(64) NOT NULL | 反馈涉及的 Agent 键 |
| agent_release_id | VARCHAR(64) NULL | 反馈涉及的发布版本 ID |
| agent_version | VARCHAR(32) NOT NULL | 反馈涉及的 Agent 版本号 |
| corpus_rev | VARCHAR(128) NOT NULL | 反馈涉及的语料修订 |
| model_deployment_id | VARCHAR(64) NULL | 反馈涉及的模型部署 ID |
| model_mode | VARCHAR(24) NOT NULL | 模型模式 |
| model_provider | VARCHAR(64) NOT NULL | 模型供应商 |
| model_id | VARCHAR(128) NOT NULL | 模型标识 |
| rating | VARCHAR(8) NOT NULL | 用户评分 |
| status | VARCHAR(16) NOT NULL | 处理状态 |
| summary | VARCHAR(512) NOT NULL | 反馈摘要 |
| question | TEXT NOT NULL | 用户问题原文 |
| evidence_excerpt | TEXT NOT NULL | 证据摘录 |
| consent_scope | JSON NULL | 用户授权范围 |
| source_device_id | VARCHAR(64) NULL | 来源设备 ID |
| source_message_id | VARCHAR(128) NULL | 来源消息 ID |
| client_op_id | VARCHAR(128) NULL | 客户端幂等操作 ID |
| converted_case_id | VARCHAR(64) NULL | 转成用例后的用例版本 ID |
| revoked_at | DATETIME(6) NULL | 用户撤回时间 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

唯一约束 `(user_id, source_device_id, source_message_id)` 与 `(source_device_id, client_op_id)` 用于去重；索引 `(status, revoked_at, created_at)`。

### rsi_experiments（RSI 实验，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| id | VARCHAR(64) NOT NULL | 主键，实验 ID |
| agent_key | VARCHAR(64) NOT NULL | 所属 Agent 键 |
| base_release_id | VARCHAR(64) NOT NULL | 基线发布版本 ID |
| selected_round_no | INT UNSIGNED NULL | 当前选中的轮次号，不缓存轮次派生数据 |
| target_scope | VARCHAR(512) NOT NULL | 允许修改的 Skill 或 Prompt 范围 |
| target_model_deployment_id | VARCHAR(64) NOT NULL | 目标模型部署 ID |
| runtime_profile_digest | VARCHAR(64) NOT NULL | 运行环境摘要 |
| evaluator_version | VARCHAR(64) NOT NULL | 评分器版本 |
| optimizer_resource | VARCHAR(256) NULL | 优化器资源标识 |
| train_suite_id | VARCHAR(64) NOT NULL | 训练评测集 ID |
| val_suite_id | VARCHAR(64) NOT NULL | 验证评测集 ID |
| test_suite_id | VARCHAR(64) NOT NULL | 独立测试评测集 ID |
| budget_json | JSON NULL | 实验预算配置 |
| execution_status | VARCHAR(32) NOT NULL | 执行状态 |
| adoption_status | VARCHAR(24) NOT NULL | 采用状态 |
| summary | TEXT NULL | 实验结论 |
| created_by | VARCHAR(64) NOT NULL | 发起人 |
| adopted_by | VARCHAR(64) NULL | 采用操作人 |
| adopted_at | DATETIME(6) NULL | 采用时间 |
| rolled_back_by | VARCHAR(64) NULL | 回退操作人 |
| rolled_back_at | DATETIME(6) NULL | 回退时间 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

索引 `(agent_key, adoption_status, execution_status)`。三套评测集必须属于对应用途且题目互斥，差值从关联运行实时计算，不在此表缓存。

### rsi_rounds（RSI 轮次，表已建待接入）

| 字段名 | 类型 | comment |
| --- | --- | --- |
| experiment_id | VARCHAR(64) NOT NULL | 主键组成部分，所属实验 ID，逻辑指向 rsi_experiments.id |
| round_no | INT UNSIGNED NOT NULL | 主键组成部分，轮次号 |
| status | VARCHAR(24) NOT NULL | 轮次状态 |
| parent_version | VARCHAR(64) NOT NULL | 父版本 |
| candidate_version | VARCHAR(64) NOT NULL | 候选版本 |
| candidate_diff | JSON NULL | 候选差异事实 |
| selector_reason | TEXT NULL | 选择该候选的理由 |
| summary | TEXT NULL | 轮次结论 |
| created_at | DATETIME(6) NOT NULL | 创建时间 |
| updated_at | DATETIME(6) NOT NULL | 更新时间 |
| deleted_at | DATETIME(6) NULL | 软删除时间，NULL 表示有效 |

主键 `(experiment_id, round_no)`；索引 `(status)`。

H2 和 MySQL 在 JSON 字段读取上有差异：H2 通过 Spring JDBC 绑定 JSON 字符串时可能读回带引号的文本节点，MySQL 返回解析后的 JSON。仓储层只在文本以 `[` 或 `{` 开头时再解析一次，保证两种库映射出的对象一致。

## 10. 安全设计

管理接口默认拒绝访问。`/api/v1/admin/**` 全部经过 `AdminAuthorizationInterceptor`。`paper-agent.security.dev-header-auth-enabled=false` 时，`AdminAuthorizer` 直接回 401 `UNAUTHENTICATED`，连 header 都不读。打开开关后要求 `X-Paper-Agent-User` 非空且 `X-Paper-Agent-Role=ADMIN`，否则 401 或 403。业务 actor 从 `X-Paper-Agent-User` 取，目前固定由同源代理注入；浏览器自己带这个头无效，代理第 5 步会覆盖，并只放行白名单路径。

发布签名是另一道边界。Agent 发布清单用 P-384 EC 公钥验 ES384 签名，算法 `SHA384withECDSAinP1363Format`，签名长度必须是 96 字节，公钥通过 `PAPER_AGENT_RELEASE_KEY_2026` 配置。没配公钥时任何发布注册都失败。清单内容经 `CanonicalJson` 规范化后验签，改一个字节就拒。

数据访问全部用 `JdbcTemplate` 参数化 SQL，没有字符串拼接用户输入；分页的 `limit` 限制在 1–200；代理请求体上限 1 MiB；上游调用 15 秒超时。错误响应只返回 `status`、`code`、`title`、`detail`、`requestId`，未知异常统一 500 `INTERNAL_ERROR`，不回传堆栈或 SQL 细节。

用户信息方面，`V002` 只写业务身份种子，不保存密码和会话；反馈表设计了 `consent_scope` 和 `revoked_at`，但反馈接口还没实现。上线前必须关掉开发身份头开关，接入真实登录、设备校验和 CSRF，否则任何能访问 DSH 本机端口的人都能以 admin 调管理接口。

## 11. 性能设计

没做过压测。下面这些是代码里的硬限制和已知开销，不是性能承诺。

代理每次非 GET 请求最多读 1 MiB 请求体，上游 fetch 默认 15 秒超时；平台的列表接口 `limit` 默认 50、最大 200，返回 `nextCursor` 做键集分页，避免深翻页 OFFSET。评测集按 `agentKey` 过滤时先在内存过滤 JSON 列再截断，防止短页，但候选集变大时会多读行。

维护台挂载时并行拉一次用例和评测集，固定 `limit=200`。超过 200 条用例或评测集时，当前前端不会自动翻页，后面要接游标加载。前端会话数据留在 DSH 插件内存里，不写 localStorage，也不加后端缓存；页面刷新后由平台重新加载，一致性优先于响应速度。

数据库索引按查询路径建：`benchmark_cases(status)`、`benchmark_suites(purpose, published_at)`、`agent_releases(agent_key, published_at)`、`model_deployments(model_mode, provider, enabled, revision_status)`、`benchmark_runs` 三组复合索引。JSON 列（`case_ids`、`compatible_agents`）不做数据库索引，评测集按 Agent 过滤的开销随候选集线性增长。

H2 只用于自动化和本机验收，不能拿它的耗时推断 MySQL 表现。等 Compose 联调起来后，需要单独测用例列表、评测集发布和批量成员校验在真实 MySQL 下的响应时间，再决定要不要加 JSON 生成列或缓存。
