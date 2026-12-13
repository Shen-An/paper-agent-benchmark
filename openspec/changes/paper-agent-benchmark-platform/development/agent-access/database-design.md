# 详细设计：数据库设计

> 状态：设计基线。本文覆盖论文 Agent、云端 Benchmark 平台及本机 Host 需要持久化的业务数据。所有字段、类型和 comment 均为逻辑设计；物理迁移脚本由实现阶段按数据库版本单独交付。

## 设计边界

- 云端事实源使用 MySQL 8.4，本机事实源使用 SQLite，Redis 仅缓存会话、速率限制和短期状态，不作为业务事实源。
- 用户在设备本机完成问答、文件处理、写作、会话和任务管理。云端不保存用户工作空间、完整会话、任务、产物或跨设备同步投影。
- 云端首期只承担账户与设备认证、Benchmark/RSI 评测、经评测确认的 Skill/Prompt 发布与短期执行授权、固定语料修订、显式反馈证据和审计。
- 表结构只保留首期闭环实际读写的事实，不为未来协作、通用同步、模型网关或跨设备工作区预建空表；新增能力在对应阶段按真实查询和写入补齐。
- 本机事实源是本机 SQLite、DSH JSONL 会话和用户工作目录。本机工作目录 ID 由客户端生成，不与云端资源映射。
- 云端对象存储只保存发布制品、固定语料快照、Benchmark/RSI 证据和用户逐项确认共享的反馈证据。用户文件正文、完整会话正文、DSH 会话事件、设备凭据和 BYOK Key 不进入云端。
- 阶段 6 模型网关启用前不创建模型目录、配额和用量表；启用时再按实际网关实现补充最小计量表。
- 云端普通表必须包含 `id`、`created_at`、`updated_at`、`deleted_at`。本机 SQLite 普通表遵循相同约定。
- 纯追加流水表的审计字段允许不完整，只强制包含 `id`、`created_at`；业务字段按事件内容保留，整行不得原地更新或软删除。本文以“流水表例外”显式标记。
- 所有 ID 为应用生成的 UUID 字符串。MySQL 使用 `CHAR(36)`，SQLite 使用 `TEXT`。所有时间为 UTC；MySQL 使用 `DATETIME(6)`，SQLite 使用 ISO 8601 UTC `TEXT`。
- `deleted_at IS NULL` 表示记录有效；软删除只用于普通业务记录，历史冻结记录通过状态和保留策略管理，不覆盖原内容。
- JSON 字段只保存结构化元数据。MySQL 使用 `JSON`，SQLite 使用受应用层校验的 JSON `TEXT`。
- 表间关系、唯一性、状态守卫和版本比较由数据库约束与应用事务共同保证。涉及活跃记录唯一性时，应用写入前必须在同一事务中复核。
- 所有列表查询使用稳定的 `(created_at, id)` 或业务序列键游标，不使用易漂移的页码作为公共 API 游标。

## 流水表例外

下列表为纯追加型流水，审计字段只保留 `id` 与 `created_at`，不设置 `updated_at` 和 `deleted_at`：

| 表 | 原因 |
| --- | --- |
| `operation_audit` | 管理和发布操作写入后不可修改。 |
| `benchmark_run_event` | 运行进度事件按执行代次和序号追加。 |
| `evidence_access_audit` | 证据读取审计只追加，不参与业务编辑。 |
| `local_job_event` | 本机任务进度按事件序号追加。 |
| `local_operation_event` | 本机敏感操作审计只追加。 |

## 表清单与取舍

本期数据库共 47 张表：云端 MySQL 32 张，本机 SQLite 15 张。每张表都对应首期必须查询、授权、复现或审计的事实。

| 数据域 | 云端表 |
| --- | --- |
| 身份与安全 | `user_account`、`client_device`、`auth_session`、`signing_key` |
| 审计与对象 | `operation_audit`、`object_blob` |
| Agent 发布与授权 | `agent_registration`、`agent_release`、`agent_release_item`、`execution_lease` |
| 知识库 | `corpus_source`、`corpus_revision`、`paper_source`、`paper_section`、`paper_asset` |
| 反馈 | `answer_feedback`、`feedback_evidence` |
| Benchmark | `benchmark_case`、`benchmark_case_source`、`benchmark_suite`、`benchmark_suite_case`、`benchmark_run`、`benchmark_run_attempt`、`benchmark_run_event`、`benchmark_case_result`、`benchmark_result_evidence`、`benchmark_baseline` |
| RSI | `rsi_experiment`、`rsi_round`、`agent_candidate`、`rsi_optimizer_artifact`、`evidence_access_audit` |

本机表：

| 数据域 | 本机表 |
| --- | --- |
| 本机元数据 | `local_workspace_meta`、`local_schema_migration`、`local_model_endpoint` |
| 会话与引用 | `local_conversation`、`local_message_meta`、`local_citation` |
| 文件与任务 | `local_file`、`local_job`、`local_job_event` |
| 快照与授权 | `local_snapshot_cache`、`local_lease`、`local_signing_public_key` |
| 反馈与审计 | `local_feedback`、`local_feedback_upload`、`local_operation_event` |

已明确不建的表：

- 云端 `workspace`、`workspace_member`、`workspace_sync_*`、`workspace_download_grant`：产品不做云工作空间、协作或跨设备同步。
- `object_upload`：对象暂存状态由 `object_blob.status` 表达，只有反馈证据需要专用上传流程。
- `agent_capability`、`agent_release_capability`：发布授权只需要按 `SKILL` 和 `PROMPT` 列出的可执行项，不需要通用能力目录。
- `agent_corpus_binding`：允许语料和默认语料记录在发布的可查询元数据中，不为首期单 Agent 建立独立绑定关系表。
- `request_idempotency`：运行、实验、反馈和对象发布分别在自己的业务记录上保存操作键、摘要或唯一状态，不需要跨业务通用幂等表。
- `release_audit`、`feedback_review`、`feedback_case_conversion`、`benchmark_case_review`、`benchmark_result_review`：结论和操作人落在业务主表，管理操作写入 `operation_audit`。
- `worker_registration`：首期只运行一个受控评测执行器，执行身份写入 `benchmark_run_attempt.worker_key`，不为单实例建立注册表。
- `corpus_import_event`：导入和校验结果写入 `corpus_revision` 的状态、摘要和失败字段。
- `benchmark_case_version`、`benchmark_suite_version`：用例和评测集每次发布直接新增一条不可变业务记录，以 `业务键 + version_no` 唯一；不再额外维护逻辑目录与版本两层表。
- `rsi_selector_decision`：Selector 结论并入 `rsi_round`，避免同一轮判定拆成两张表。
- `candidate_change`：逐文件差异保存在候选的结构化 Diff 对象中，可查询的变更路径和校验结论保存在候选摘要字段。
- `rsi_memory_version`、`rsi_reflection_version`：两者都是有版本的优化器许可材料，合并为 `rsi_optimizer_artifact` 并按类型区分。
- `rsi_validation_run`、`rsi_independent_test`：验证结论归入对应轮次，独立测试结论归入实验主记录；实际执行与逐例结果仍由 `benchmark_run` 及其明细保存。
- `benchmark_comparison_snapshot`：对照结果由两个运行及其结果实时计算，不持久化派生快照。
- 本机 `local_outbox`、`local_sync_cursor`、`local_upload_staging`：没有通用同步模型，只保留 `local_feedback_upload` 处理用户显式提交的反馈证据。
- 本机 `local_job_input`、`local_artifact`、`local_idempotency`：任务输入保存在 `local_job.inputs_json`，导入文件和任务产物统一由 `local_file` 记录，任务幂等键直接保存在 `local_job`。
- 模型目录、配额和用量四表：阶段 6 启用网关时再设计，不提前占用当前数据库。

## 云端身份、权限与设备

### `user_account`

平台账户主表。首期由部署初始化或管理员预置，用户名不区分大小写且全局唯一。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用户 ID。 |
| `username` | `VARCHAR(64)` | 登录名，全局唯一，保存规范化后的值。 |
| `role_code` | `VARCHAR(24)` | `USER` 或 `ADMIN`；每账户仅有一个角色，仅用于平台鉴权。 |
| `display_name` | `VARCHAR(120)` | 用于页面展示的名称，可为用户姓名或自定义名称；不用于登录、鉴权或权限判断。 |
| `email` | `VARCHAR(254)` | 可选联系邮箱，脱敏展示。 |
| `password_hash` | `VARCHAR(255)` | 经强哈希处理的密码摘要，禁止保存明文。 |
| `password_changed_at` | `DATETIME(6)` | 最近一次密码变更时间。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DISABLED` 或 `LOCKED`。 |
| `locale` | `VARCHAR(16)` | 界面语言，例如 `zh-CN`。 |
| `timezone` | `VARCHAR(64)` | 用户展示时区，存储仍统一为 UTC。 |
| `last_login_at` | `DATETIME(6)` | 最近成功登录时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`username` 全局唯一；`role_code` 仅允许 `USER` 或 `ADMIN`；角色变更写入 `operation_audit`；不得删除或禁用最后一个有效 `ADMIN` 账户。

### `client_device`

用户安装实例对应的设备绑定。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，设备 ID。 |
| `user_id` | `CHAR(36)` | 绑定用户。 |
| `install_id` | `VARCHAR(128)` | 客户端生成的本机安装标识，不包含硬件序列号。 |
| `device_name` | `VARCHAR(160)` | 用户可识别的设备名称。 |
| `client_platform` | `VARCHAR(24)` | `WINDOWS` 或 `LINUX`。 |
| `client_version` | `VARCHAR(64)` | 最近登记的客户端版本。 |
| `device_public_key` | `VARCHAR(1024)` | 可选设备公钥，用于增强本机请求绑定。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`REVOKED` 或 `BLOCKED`。 |
| `authorized_at` | `DATETIME(6)` | 首次绑定授权时间。 |
| `last_seen_at` | `DATETIME(6)` | 最近在线时间。 |
| `revoked_at` | `DATETIME(6)` | 设备撤销时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一 `user_id + install_id` 只保留一个有效绑定；撤销设备必须同时使其会话和 Lease 失效。

### `auth_session`

云端登录会话。只保存令牌摘要，不保存 Cookie 明文。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，会话 ID。 |
| `user_id` | `CHAR(36)` | 会话所属用户。 |
| `device_id` | `CHAR(36)` | 会话绑定的设备。 |
| `session_token_hash` | `VARBINARY(64)` | Session Cookie 摘要。 |
| `csrf_token_hash` | `VARBINARY(64)` | CSRF 令牌摘要。 |
| `ip_address` | `VARCHAR(64)` | 最近请求来源地址，兼容 IPv6。 |
| `user_agent` | `VARCHAR(512)` | 客户端 User-Agent 摘要。 |
| `issued_at` | `DATETIME(6)` | 会话签发时间。 |
| `expires_at` | `DATETIME(6)` | 绝对过期时间。 |
| `last_seen_at` | `DATETIME(6)` | 最近校验时间。 |
| `revoked_at` | `DATETIME(6)` | 登出或强制撤销时间。 |
| `revoke_reason` | `VARCHAR(128)` | 会话撤销原因码。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：令牌摘要唯一；同一设备重新绑定不得复活旧会话。

### `signing_key`

发布清单和执行 Lease 使用的非对称验签公钥登记。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，登记记录 ID。 |
| `key_id` | `VARCHAR(128)` | 对客户端公开的稳定密钥标识。 |
| `key_purpose` | `VARCHAR(32)` | `RELEASE_MANIFEST` 或 `EXECUTION_LEASE`。 |
| `algorithm` | `VARCHAR(32)` | 固定为 `ES384`。 |
| `public_key_ref` | `VARCHAR(512)` | 受控密钥系统中的公钥引用。 |
| `public_key_digest` | `CHAR(64)` | 公钥材料摘要，用于轮换核对。 |
| `status` | `VARCHAR(24)` | `STANDBY`、`ACTIVE`、`RETIRED` 或 `REVOKED`。 |
| `valid_from` | `DATETIME(6)` | 开始签发或验签时间。 |
| `valid_until` | `DATETIME(6)` | 停止签发时间。 |
| `retired_at` | `DATETIME(6)` | 退出活动集合时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；已签发历史引用的记录不得物理删除。 |

约束：同一用途下 `key_id` 唯一；旧公钥并存不少于一个 Lease 周期。

## 云端审计与对象存储

### `operation_audit`

**流水表例外。** 管理、发布、审核和权限治理操作审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，审计事件 ID。 |
| `created_at` | `DATETIME(6)` | 审计事件发生时间，UTC。 |
| `request_id` | `VARCHAR(128)` | 请求关联 ID。 |
| `actor_type` | `VARCHAR(24)` | `USER`、`PLATFORM` 或 `WORKER`。 |
| `actor_id` | `VARCHAR(128)` | 操作者 ID。 |
| `device_id` | `CHAR(36)` | 相关设备，可为空。 |
| `action` | `VARCHAR(96)` | 稳定操作码。 |
| `resource_type` | `VARCHAR(64)` | 被操作资源类型。 |
| `resource_id` | `VARCHAR(128)` | 被操作资源 ID。 |
| `result` | `VARCHAR(24)` | `SUCCEEDED`、`REJECTED` 或 `FAILED`。 |
| `reason_code` | `VARCHAR(96)` | 拒绝或失败原因码。 |
| `summary_json` | `JSON` | 脱敏后的变更摘要，不含正文、凭据或 Key。 |
| `trace_id` | `VARCHAR(128)` | 链路追踪 ID。 |

### `object_blob`

对象存储逻辑对象登记。文件正文不进入本表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，对象 ID。 |
| `owner_user_id` | `CHAR(36)` | 用户私有对象归属用户；平台公共对象可为空。 |
| `purpose` | `VARCHAR(48)` | `FEEDBACK_EVIDENCE`、`CORPUS_SNAPSHOT`、`AGENT_BUNDLE`、`EVAL_IMAGE_MANIFEST`、`BENCHMARK_EVIDENCE` 或 `RSI_ARTIFACT`。 |
| `bucket_key` | `VARCHAR(512)` | 对象存储中的内部键，不向业务响应直接暴露。 |
| `object_version` | `VARCHAR(128)` | 对象存储版本号。 |
| `sha256` | `CHAR(64)` | 对象内容摘要。 |
| `size_bytes` | `BIGINT UNSIGNED` | 对象字节数。 |
| `content_type` | `VARCHAR(160)` | 媒体类型。 |
| `encryption_key_ref` | `VARCHAR(512)` | 服务端加密密钥引用，不保存密钥正文。 |
| `status` | `VARCHAR(24)` | `STAGED`、`AVAILABLE`、`QUARANTINED`、`REVOKED` 或 `EXPIRED`。 |
| `retention_until` | `DATETIME(6)` | 计划保留截止时间。 |
| `legal_hold` | `TINYINT(1)` | 是否受审计或争议保留约束。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`bucket_key + object_version` 唯一；摘要和大小在发布为 `AVAILABLE` 前必须核对；`STAGED` 对象超过 24 小时由清理任务转 `EXPIRED`。

## 云端 Agent、发布与执行许可

### `agent_registration`

论文 Agent 的稳定目录项。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Agent 登记 ID。 |
| `agent_key` | `VARCHAR(64)` | 跨发布稳定的 Agent 标识。 |
| `display_name` | `VARCHAR(160)` | 展示名称。 |
| `description` | `VARCHAR(2000)` | 能力和用途说明。 |
| `enabled` | `TINYINT(1)` | 是否允许签发新 Lease。 |
| `active_release_id` | `CHAR(36)` | 当前面向新会话的发布版本。 |
| `contract_version` | `VARCHAR(32)` | 当前目录契约版本。 |
| `version_lock` | `BIGINT UNSIGNED` | 目录和当前发布切换的乐观锁版本。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有发布历史时不得物理删除。 |

约束：`agent_key` 全局唯一；停用优先级高于旧 Lease 续期。

### `agent_release`

签名 Agent 发布清单与制品登记。发布内容一经启用不得原地改写。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，发布记录 ID。 |
| `agent_registration_id` | `CHAR(36)` | 所属 Agent。 |
| `release_id` | `VARCHAR(128)` | 发布业务标识。 |
| `contract_version` | `VARCHAR(32)` | Agent 与本机 Host 的协议版本。 |
| `manifest_json` | `JSON` | 去除签名字段后的规范化发布清单。 |
| `manifest_sha256` | `CHAR(64)` | 规范化清单摘要。 |
| `bundle_object_id` | `CHAR(36)` | AgentBundle 对象。 |
| `bundle_sha256` | `CHAR(64)` | Bundle 内容摘要。 |
| `eval_image_ref` | `VARCHAR(512)` | 固定评测镜像引用。 |
| `eval_image_digest` | `VARCHAR(128)` | 评测镜像摘要。 |
| `compatibility_json` | `JSON` | 平台、运行器、协议和语料兼容范围。 |
| `allowed_corpus_source_ids_json` | `JSON` | 本发布允许选择的固定知识库来源 ID 列表。 |
| `default_corpus_source_id` | `CHAR(36)` | 新会话默认知识库来源。 |
| `signature` | `VARCHAR(1024)` | ES384 签名的无填充 Base64url 编码。 |
| `signing_key_id` | `VARCHAR(128)` | 验签公钥标识。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`VERIFIED`、`ACTIVE`、`RETIRED` 或 `REVOKED`。 |
| `published_at` | `DATETIME(6)` | 验签通过并登记完成时间。 |
| `retired_at` | `DATETIME(6)` | 停止作为新会话版本的时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；已用于运行或候选的记录不得物理删除。 |

约束：同一 Agent 下 `release_id` 唯一；清单摘要、签名和 Bundle 摘要必须同时匹配；默认知识库必须属于允许列表。

### `agent_release_item`

一次发布中实际可下发的 Skill/Prompt 项。授权按项校验，不建立额外能力目录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，发布项 ID。 |
| `agent_release_id` | `CHAR(36)` | 所属发布。 |
| `item_type` | `VARCHAR(16)` | `SKILL` 或 `PROMPT`。 |
| `item_key` | `VARCHAR(128)` | 发布内稳定项标识。 |
| `version` | `VARCHAR(64)` | Skill 或 Prompt 版本。 |
| `path` | `VARCHAR(1024)` | Bundle 内相对路径，不保存宿主机路径。 |
| `sha256` | `CHAR(64)` | 项内容摘要。 |
| `enabled` | `TINYINT(1)` | 是否允许通过 Lease 下发给本机。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；发布启用后不得删除或改写。 |

约束：同一发布内 `item_type + item_key` 唯一；路径、版本和摘要必须与签名清单一致。

### `execution_lease`

签发给已绑定设备的有时限本机执行许可。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Lease 记录 ID。 |
| `lease_id` | `VARCHAR(128)` | Lease 业务标识。 |
| `user_id` | `CHAR(36)` | 许可用户。 |
| `device_id` | `CHAR(36)` | 许可绑定设备。 |
| `agent_release_id` | `CHAR(36)` | 许可绑定发布。 |
| `corpus_revision_id` | `CHAR(36)` | 许可绑定的固定语料修订。 |
| `authorized_items_json` | `JSON` | 允许本机启用的 `item_type`、`item_key`、`version` 和 `sha256` 列表。 |
| `payload_json` | `JSON` | 去除签名字段后的规范化 Lease 载荷，包含授权项摘要。 |
| `payload_sha256` | `CHAR(64)` | Lease 载荷摘要。 |
| `signature` | `VARCHAR(1024)` | ES384 签名。 |
| `signing_key_id` | `VARCHAR(128)` | 验签公钥标识。 |
| `issued_at` | `DATETIME(6)` | 签发时间。 |
| `expires_at` | `DATETIME(6)` | 许可过期时间，默认不超过 24 小时。 |
| `heartbeat_interval_seconds` | `INT UNSIGNED` | 在线续期间隔，默认 300 秒。 |
| `last_heartbeat_at` | `DATETIME(6)` | 最近成功心跳时间。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`EXPIRED`、`REVOKED` 或 `SUPERSEDED`。 |
| `revoked_at` | `DATETIME(6)` | 强制撤销时间。 |
| `revoke_reason` | `VARCHAR(96)` | `AGENT_DISABLED`、`RELEASE_RETIRED` 或治理原因。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`lease_id` 唯一；同一设备与 Agent 同时最多一个有效 Lease；授权项不得超出签名发布项；撤销后不得续期。

## 云端知识库与语料修订

### `corpus_source`

受控知识库来源登记。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，知识库来源 ID。 |
| `corpus_key` | `VARCHAR(96)` | 稳定知识库标识。 |
| `display_name` | `VARCHAR(160)` | 知识库展示名称。 |
| `adapter_type` | `VARCHAR(48)` | 导入适配器类型，首期为 `okf-git`。 |
| `source_uri` | `VARCHAR(1024)` | 受控来源地址或内部来源标识。 |
| `allowed_ref_pattern` | `VARCHAR(512)` | 允许导入的分支、标签或提交范围规则。 |
| `license_policy_json` | `JSON` | 存储、展示和模型外送许可规则。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DISABLED` 或 `ARCHIVED`。 |
| `version_lock` | `BIGINT UNSIGNED` | 来源配置乐观锁版本。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有历史修订时不得物理删除。 |

约束：`corpus_key` 全局唯一；来源必须处于部署白名单。

### `corpus_revision`

知识库的一次不可变导入修订。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，语料修订 ID。 |
| `corpus_source_id` | `CHAR(36)` | 所属知识库来源。 |
| `git_sha` | `VARCHAR(64)` | 固定提交标识。 |
| `revision_no` | `INT UNSIGNED` | 知识库内递增修订号。 |
| `status` | `VARCHAR(24)` | `QUEUED`、`IMPORTING`、`VALIDATED`、`FAILED` 或 `RETIRED`。 |
| `snapshot_object_id` | `CHAR(36)` | 只读语料快照对象。 |
| `snapshot_sha256` | `CHAR(64)` | 快照内容摘要。 |
| `snapshot_size_bytes` | `BIGINT UNSIGNED` | 快照字节数。 |
| `index_manifest_json` | `JSON` | 文档、章节、图表和来源路径索引清单。 |
| `license_scope_json` | `JSON` | 本修订统一许可范围及例外项。 |
| `validation_summary_json` | `JSON` | 路径逃逸、摘要、归档权限和结构校验结果。 |
| `failure_code` | `VARCHAR(96)` | 导入失败原因码。 |
| `failure_detail` | `VARCHAR(2000)` | 脱敏失败说明。 |
| `imported_at` | `DATETIME(6)` | 导入处理完成时间。 |
| `validated_at` | `DATETIME(6)` | 校验通过时间。 |
| `activated_at` | `DATETIME(6)` | 成为当前生效修订的时间。 |
| `retired_at` | `DATETIME(6)` | 停止新会话使用的时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 导入与激活状态乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；被 Lease、评测或 RSI 引用时不得删除。 |

约束：`corpus_source_id + git_sha` 唯一；只有 `VALIDATED` 可激活；同一来源最多一个活动修订。

### `paper_source`

语料修订中的稳定论文文档索引。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，论文来源 ID。 |
| `corpus_revision_id` | `CHAR(36)` | 所属语料修订。 |
| `paper_key` | `VARCHAR(128)` | 知识库内稳定论文标识。 |
| `title` | `VARCHAR(512)` | 论文标题。 |
| `title_normalized` | `VARCHAR(512)` | 用于目录匹配的规范化标题。 |
| `source_path` | `VARCHAR(1024)` | 快照内相对路径，不泄露宿主机路径。 |
| `language` | `VARCHAR(16)` | 文档主要语言。 |
| `content_sha256` | `CHAR(64)` | 文档内容摘要。 |
| `citation_metadata_json` | `JSON` | 作者、年份、出版信息和外部标识等引用元数据。 |
| `license_scope_json` | `JSON` | 该文档的存储、展示和模型外送许可。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`RESTRICTED` 或 `EXCLUDED`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一修订内 `paper_key` 唯一；每篇论文必须可定位回修订快照。

### `paper_section`

论文标题、章节和可引用片段的检索索引与稳定定位。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，章节索引 ID。 |
| `paper_source_id` | `CHAR(36)` | 所属论文。 |
| `parent_section_id` | `CHAR(36)` | 父章节索引，可为空。 |
| `section_key` | `VARCHAR(160)` | 文档内稳定章节标识。 |
| `heading` | `VARCHAR(512)` | 章节标题。 |
| `heading_level` | `SMALLINT UNSIGNED` | 标题层级。 |
| `order_index` | `INT UNSIGNED` | 文档内顺序。 |
| `locator_json` | `JSON` | 页码、章节号、图表号和字符区间等定位信息。 |
| `search_summary` | `TEXT` | 供首期关键词检索的短摘要或章节摘录。 |
| `content_sha256` | `CHAR(64)` | 片段内容摘要。 |
| `allow_model_send` | `TINYINT(1)` | 是否允许作为模型外送材料。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；被冻结引用使用后不得物理删除。 |

约束：同一论文内 `section_key` 唯一；`allow_model_send` 不得宽于论文和修订许可。

### `paper_asset`

论文图表、表格、算法和附件定位索引。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，论文资产 ID。 |
| `paper_source_id` | `CHAR(36)` | 所属论文。 |
| `paper_section_id` | `CHAR(36)` | 可选所属章节。 |
| `asset_key` | `VARCHAR(160)` | 文档内资产标识。 |
| `asset_type` | `VARCHAR(24)` | `FIGURE`、`TABLE`、`ALGORITHM` 或 `ATTACHMENT`。 |
| `label` | `VARCHAR(160)` | 图表或算法编号。 |
| `caption` | `TEXT` | 资产标题或说明。 |
| `locator_json` | `JSON` | 页码、章节、图表号和快照路径定位。 |
| `object_blob_id` | `CHAR(36)` | 可选独立资产对象；未拆分时为空。 |
| `content_sha256` | `CHAR(64)` | 资产内容摘要。 |
| `license_scope_json` | `JSON` | 该资产允许的存储、展示和模型外送范围。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一论文内 `asset_key` 唯一；引用必须能回到原语料修订和快照路径。

## 云端回答反馈

### `answer_feedback`

用户对本机回答的显式评价。反馈不依赖云端工作空间，按用户、来源设备和本机回答标识去重。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，反馈 ID。 |
| `user_id` | `CHAR(36)` | 评价用户。 |
| `source_device_id` | `CHAR(36)` | 产生回答和提交评价的设备。 |
| `message_id` | `VARCHAR(128)` | 本机回答标识。 |
| `conversation_id` | `VARCHAR(128)` | 本机会话标识，只用于定位，不建立云端会话。 |
| `agent_release_id` | `CHAR(36)` | 回答实际使用的 Agent 发布。 |
| `corpus_revision_id` | `CHAR(36)` | 回答实际使用的语料修订。 |
| `model_mode` | `VARCHAR(32)` | `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`。 |
| `model_provider` | `VARCHAR(96)` | 实际模型供应商标识。 |
| `model_id` | `VARCHAR(128)` | 实际模型版本或部署型号。 |
| `rating` | `VARCHAR(16)` | `UP` 或 `DOWN`。 |
| `consent_scope` | `VARCHAR(48)` | `METADATA_ONLY`、`REASON`、`FRAGMENT` 或 `ARTIFACT`。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`CONVERTED`、`IGNORED` 或 `REVOKED`。 |
| `reviewed_by` | `CHAR(36)` | 处理反馈的管理员，可为空。 |
| `reviewed_at` | `DATETIME(6)` | 处理时间。 |
| `review_reason` | `VARCHAR(2000)` | 处理结论或忽略理由。 |
| `converted_case_id` | `CHAR(36)` | 转换为 Benchmark 草稿用例时的目标记录，可为空。 |
| `last_client_op_id` | `VARCHAR(128)` | 最近一次更新评价的客户端操作。 |
| `last_client_op_digest` | `CHAR(64)` | 最近一次客户端操作的规范化内容摘要，用于识别同操作键异内容。 |
| `version_lock` | `BIGINT UNSIGNED` | 评价与共享范围更新的乐观锁。 |
| `revoked_at` | `DATETIME(6)` | 用户取消共享时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`user_id + source_device_id + message_id` 唯一；同 `last_client_op_id` 同摘要返回原记录，异摘要返回冲突；模型归因必须来自本机 `local_message_meta`；取消共享后立即隐藏对应证据。

### `feedback_evidence`

用户逐项确认共享的短片段、原因或产物证据。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，反馈证据 ID。 |
| `feedback_id` | `CHAR(36)` | 所属反馈。 |
| `evidence_type` | `VARCHAR(32)` | `FRAGMENT`、`REASON`、`FILE` 或 `ARTIFACT`。 |
| `object_blob_id` | `CHAR(36)` | 文件类证据对象，短文本证据可为空。 |
| `excerpt_text` | `TEXT` | 用户确认共享的短片段或原因，可为空。 |
| `locator_json` | `JSON` | 原消息、章节或产物定位。 |
| `sha256` | `CHAR(64)` | 证据内容摘要。 |
| `consent_scope` | `VARCHAR(48)` | 本条证据的授权范围。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`REVOKED` 或 `EXPIRED`。 |
| `revoked_at` | `DATETIME(6)` | 证据撤销时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：证据必须逐项授权；撤销时保留最小审计元数据，但立即隐藏正文和对象访问。

## 云端 Benchmark 用例与评测集

### `benchmark_case`

Benchmark 用例的冻结内容与审核状态。修改用例时新增版本，已有记录不原地改写。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用例记录 ID。 |
| `case_key` | `VARCHAR(128)` | 跨版本稳定用例键。 |
| `version_no` | `INT UNSIGNED` | 同一用例键内递增版本号。 |
| `title` | `VARCHAR(512)` | 用例标题。 |
| `kind` | `VARCHAR(16)` | `QA` 或 `TASK`。 |
| `corpus_revision_id` | `CHAR(36)` | 固定的语料修订。 |
| `input_json` | `JSON` | 问题、任务说明和受控参数。 |
| `expectation_json` | `JSON` | 参考要点、引用规则、产物类型和通过条件。 |
| `rubric_json` | `JSON` | 可核查评分规则和硬失败条件。 |
| `content_digest` | `CHAR(64)` | 规范化用例内容摘要。 |
| `review_status` | `VARCHAR(24)` | `DRAFT`、`IN_REVIEW`、`CHANGES_REQUESTED` 或 `APPROVED`。 |
| `lifecycle_status` | `VARCHAR(24)` | `ACTIVE`、`ARCHIVED` 或 `DISABLED`。 |
| `reviewed_by` | `CHAR(36)` | 最近审核管理员。 |
| `reviewed_at` | `DATETIME(6)` | 最近审核时间。 |
| `review_reason` | `VARCHAR(2000)` | 通过或退回理由。 |
| `version_lock` | `BIGINT UNSIGNED` | 保存草稿和提交审核的乐观锁。 |
| `submitted_at` | `DATETIME(6)` | 提交审核时间。 |
| `approved_at` | `DATETIME(6)` | 审核通过时间。 |
| `locked_at` | `DATETIME(6)` | 内容永久锁定时间。 |
| `created_by` | `CHAR(36)` | 创建管理员。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；进入评测集后不得删除。 |

约束：`case_key + version_no` 唯一；`APPROVED` 后内容字段不可改变；列表中的当前用例取该键下最新 `ACTIVE` 且已批准记录。

### `benchmark_case_source`

用例引用的论文证据和定位。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用例来源关联 ID。 |
| `benchmark_case_id` | `CHAR(36)` | 所属用例记录。 |
| `paper_source_id` | `CHAR(36)` | 引用的论文来源。 |
| `paper_asset_id` | `CHAR(36)` | 可选图表或附件定位。 |
| `source_role` | `VARCHAR(24)` | `PRIMARY`、`SUPPORTING` 或 `NEGATIVE`。 |
| `locator_json` | `JSON` | 章节、页码、图表号或字符区间。 |
| `required` | `TINYINT(1)` | 是否为回答或产物必须引用的证据。 |
| `license_scope_json` | `JSON` | 该来源在用例中的可展示和可外送范围。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；草稿有效期内可删除。 |

约束：来源必须属于该用例固定语料修订；审核后随用例一起锁定。

### `benchmark_suite`

Benchmark 评测集的一次冻结版本。修改成员时新增版本，已发布记录不原地改写。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，评测集记录 ID。 |
| `suite_key` | `VARCHAR(128)` | 跨版本稳定评测集键。 |
| `version_no` | `INT UNSIGNED` | 同一评测集键内递增版本号。 |
| `name` | `VARCHAR(256)` | 评测集名称。 |
| `description` | `VARCHAR(2000)` | 范围和适用说明。 |
| `purpose` | `VARCHAR(24)` | `REGRESSION`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `corpus_revision_id` | `CHAR(36)` | 整个评测集固定的语料修订。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`PUBLISHED`、`RETIRED` 或 `INVALIDATED`。 |
| `case_count` | `INT UNSIGNED` | 冻结成员数。 |
| `manifest_json` | `JSON` | 有序成员、能力要求和兼容约束快照。 |
| `manifest_sha256` | `CHAR(64)` | 冻结清单摘要。 |
| `created_by` | `CHAR(36)` | 创建管理员。 |
| `published_by` | `CHAR(36)` | 发布管理员。 |
| `published_at` | `DATETIME(6)` | 发布时间。 |
| `retired_at` | `DATETIME(6)` | 停止新运行使用的时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 草稿成员和发布状态的乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；被运行引用后不得删除。 |

约束：`suite_key + version_no` 唯一；发布必须非空、成员不重复、全部 `APPROVED` 且同属一个语料修订。

### `benchmark_suite_case`

评测集内的有序用例成员。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，评测集成员 ID。 |
| `benchmark_suite_id` | `CHAR(36)` | 所属评测集记录。 |
| `benchmark_case_id` | `CHAR(36)` | 固定的用例记录。 |
| `order_index` | `INT UNSIGNED` | 运行执行顺序。 |
| `weight` | `DECIMAL(8,4)` | 汇总权重，首期默认相同。 |
| `required` | `TINYINT(1)` | 是否计入首期覆盖率和通过率分母。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；评测集发布后不得删除。 |

约束：同一评测集内用例和顺序序号均唯一。

## 云端 Benchmark 运行与结果

### `benchmark_run`

一次固定配置的 Benchmark、RSI 训练、验证或独立测试运行。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，运行 ID。 |
| `run_key` | `VARCHAR(128)` | 对外稳定运行标识。 |
| `agent_registration_id` | `CHAR(36)` | 被测 Agent。 |
| `agent_release_id` | `CHAR(36)` | 常规评测的正式发布，可为空。 |
| `agent_candidate_id` | `CHAR(36)` | RSI 候选，可为空。 |
| `benchmark_suite_id` | `CHAR(36)` | 固定评测集记录。 |
| `corpus_revision_id` | `CHAR(36)` | 运行时核对的语料修订。 |
| `run_purpose` | `VARCHAR(24)` | `REGRESSION`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `experiment_id` | `CHAR(36)` | 可选所属 RSI 实验。 |
| `frozen_manifest_json` | `JSON` | Agent、镜像、模型、语料、用例、评分和权限冻结清单。 |
| `condition_group_key` | `CHAR(64)` | 可比性条件组键。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`FAILED`、`CANCELLING` 或 `CANCELLED`。 |
| `current_attempt_no` | `INT UNSIGNED` | 当前执行尝试序号。 |
| `epoch` | `BIGINT UNSIGNED` | 执行代次保护的单调纪元。 |
| `total_count` | `INT UNSIGNED` | 冻结用例总数。 |
| `decidable_count` | `INT UNSIGNED` | `PASSED + FAILED` 数量。 |
| `outcome_counts_json` | `JSON` | 五态逐例数量汇总。 |
| `requested_by` | `CHAR(36)` | 发起管理员。 |
| `idempotency_key` | `VARCHAR(128)` | 运行提交幂等键。 |
| `request_digest` | `CHAR(64)` | 提交请求摘要。 |
| `rerun_of_run_id` | `CHAR(36)` | 复跑来源运行，可为空。 |
| `queued_at` | `DATETIME(6)` | 入队时间。 |
| `started_at` | `DATETIME(6)` | 首次开始时间。 |
| `completed_at` | `DATETIME(6)` | 终态完成时间。 |
| `cancel_requested_at` | `DATETIME(6)` | 取消请求时间。 |
| `failure_code` | `VARCHAR(96)` | 运行级致命失败原因码。 |
| `version_lock` | `BIGINT UNSIGNED` | 运行状态和统计的乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`run_key` 唯一；常规回归不得引用 RSI 候选；`agent_release_id` 与 `agent_candidate_id` 至少一个有效；同键同内容复用原运行。

### `benchmark_run_attempt`

评测执行器领取运行后的一次执行尝试。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，执行尝试 ID。 |
| `benchmark_run_id` | `CHAR(36)` | 所属运行。 |
| `attempt_no` | `INT UNSIGNED` | 运行内递增尝试号。 |
| `epoch` | `BIGINT UNSIGNED` | 与运行当前纪元对应的保护值。 |
| `worker_key` | `VARCHAR(128)` | 受控执行器实例标识。 |
| `status` | `VARCHAR(32)` | `CLAIMED`、`RUNNING`、`SUCCEEDED`、`FAILED`、`LOST` 或 `CANCELLED`。 |
| `manifest_sha256` | `CHAR(64)` | 领取时核对清单摘要。 |
| `claimed_at` | `DATETIME(6)` | 领取时间。 |
| `started_at` | `DATETIME(6)` | 沙箱启动时间。 |
| `heartbeat_at` | `DATETIME(6)` | 最近心跳。 |
| `deadline_at` | `DATETIME(6)` | 执行截止时间。 |
| `finished_at` | `DATETIME(6)` | 尝试结束时间。 |
| `error_code` | `VARCHAR(96)` | 执行器或沙箱错误码。 |
| `error_detail` | `VARCHAR(2000)` | 脱敏错误说明，不含用户正文。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一运行内 `attempt_no` 唯一；过期代次只能写审计和失败信息，不能覆盖当前代次结果。

### `benchmark_run_event`

**流水表例外。** 运行和沙箱执行进度事件。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，运行事件 ID。 |
| `created_at` | `DATETIME(6)` | 事件发生时间，UTC。 |
| `benchmark_run_id` | `CHAR(36)` | 所属运行。 |
| `benchmark_run_attempt_id` | `CHAR(36)` | 所属执行尝试。 |
| `event_seq` | `BIGINT UNSIGNED` | 运行内单调递增事件序号。 |
| `event_type` | `VARCHAR(64)` | `QUEUED`、`CLAIMED`、`CASE_STARTED`、`CASE_FINISHED`、`REVIEW_REQUIRED`、`COMPLETED` 等。 |
| `status` | `VARCHAR(32)` | 事件发生后的运行状态。 |
| `case_result_id` | `CHAR(36)` | 相关逐例结果，可为空。 |
| `progress_json` | `JSON` | 总数、完成数、五态计数和耗时。 |
| `detail_json` | `JSON` | 不含输入正文与模型回答的诊断元数据。 |

约束：`benchmark_run_id + event_seq` 唯一且只追加。

### `benchmark_case_result`

运行、执行尝试和用例记录唯一的逐例判定。人工复核结论直接写回本表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，逐例结果 ID。 |
| `benchmark_run_id` | `CHAR(36)` | 所属运行。 |
| `benchmark_run_attempt_id` | `CHAR(36)` | 产生结果的执行尝试。 |
| `benchmark_case_id` | `CHAR(36)` | 固定用例记录。 |
| `order_index` | `INT UNSIGNED` | 评测集内执行顺序快照。 |
| `verdict` | `VARCHAR(24)` | `PASSED`、`FAILED`、`INFRA_ERROR`、`PENDING_REVIEW` 或 `NOT_RUN`。 |
| `raw_verdict` | `VARCHAR(24)` | 自动评分首次判定，保留复核前证据。 |
| `score` | `DECIMAL(8,4)` | 可选的规则或加权得分。 |
| `reason` | `TEXT` | 可核查判定理由，不包含未授权私有正文。 |
| `output_object_id` | `CHAR(36)` | 回答或任务产物证据对象。 |
| `output_sha256` | `CHAR(64)` | 输出内容摘要。 |
| `duration_ms` | `BIGINT UNSIGNED` | 用例执行耗时。 |
| `error_code` | `VARCHAR(96)` | 基础设施或评测错误码。 |
| `model_attribution_json` | `JSON` | 实际模型模式、供应商和型号。 |
| `is_current` | `TINYINT(1)` | 是否为当前代次可见结果。 |
| `reviewed_by` | `CHAR(36)` | 复核管理员，可为空。 |
| `reviewed_at` | `DATETIME(6)` | 复核时间。 |
| `review_reason` | `VARCHAR(2000)` | 复核理由。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；结果历史不得物理删除。 |

约束：`benchmark_run_id + benchmark_case_id + benchmark_run_attempt_id` 唯一；过期代次结果不得设为当前结果；只允许复核当前为 `PENDING_REVIEW` 的结果。

### `benchmark_result_evidence`

逐例判定可访问的回答、评分证据或产物引用。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，结果证据 ID。 |
| `benchmark_case_result_id` | `CHAR(36)` | 所属逐例结果。 |
| `evidence_type` | `VARCHAR(32)` | `ANSWER`、`CITATION`、`ARTIFACT`、`JUDGE_TRACE` 或 `ERROR`。 |
| `object_blob_id` | `CHAR(36)` | 证据对象。 |
| `excerpt_text` | `TEXT` | 报告展示所需短片段，可为空。 |
| `locator_json` | `JSON` | 消息、产物或评分规则定位。 |
| `sha256` | `CHAR(64)` | 证据摘要。 |
| `access_class` | `VARCHAR(24)` | `REPORT`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`REDACTED` 或 `EXPIRED`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；审计保留期内不得物理删除。 |

约束：证据用途不得宽于所属运行；`RSI_VAL` 和 `RSI_TEST` 原始证据不得进入优化器输入。

### `benchmark_baseline`

指定 Agent 与评测集当前使用的基线运行。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，基线记录 ID。 |
| `agent_registration_id` | `CHAR(36)` | 基线对应 Agent。 |
| `benchmark_suite_id` | `CHAR(36)` | 基线对应评测集记录。 |
| `benchmark_run_id` | `CHAR(36)` | 被指定的已完成运行。 |
| `is_active` | `TINYINT(1)` | 是否为当前基线。 |
| `set_by` | `CHAR(36)` | 指定管理员。 |
| `set_at` | `DATETIME(6)` | 指定时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 基线切换乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；历史切换记录保留。 |

约束：同一 `agent_registration_id + benchmark_suite_id` 只允许一个有效基线；基线运行必须 `COMPLETED` 且匹配 Agent 与评测集。

## 云端 RSI 实验与候选采用

### `rsi_experiment`

一场训练、验证和独立测试严格隔离的 RSI 实验。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，实验 ID。 |
| `experiment_key` | `VARCHAR(128)` | 对外稳定实验标识。 |
| `agent_registration_id` | `CHAR(36)` | 被优化 Agent。 |
| `baseline_release_id` | `CHAR(36)` | 实验初始正式发布。 |
| `train_suite_id` | `CHAR(36)` | 固定 `RSI_TRAIN` 评测集记录。 |
| `validation_suite_id` | `CHAR(36)` | 固定 `RSI_VAL` 评测集记录。 |
| `independent_test_suite_id` | `CHAR(36)` | 固定 `RSI_TEST` 评测集记录。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED` 或 `FAILED`。 |
| `target_scope_json` | `JSON` | 允许修改的 Prompt 和 Skill 路径范围。 |
| `regression_policy_json` | `JSON` | 可比、覆盖率不降、零退化和严格提升守卫。 |
| `budget_json` | `JSON` | 轮次、评测次数、时间和 Token 预算。 |
| `reserved_test_budget_json` | `JSON` | 为独立测试硬预留的资源。 |
| `spent_budget_json` | `JSON` | 已消耗资源汇总。 |
| `current_round_no` | `INT UNSIGNED` | 当前轮次。 |
| `final_candidate_id` | `CHAR(36)` | 最终候选。 |
| `independent_test_status` | `VARCHAR(24)` | `NOT_STARTED`、`QUEUED`、`RUNNING`、`COMPLETED`、`INCOMPLETE`、`FAILED` 或 `CANCELLED`。 |
| `independent_baseline_run_id` | `CHAR(36)` | 初始基线在独立测试集上的运行。 |
| `independent_candidate_run_id` | `CHAR(36)` | 最终候选在独立测试集上的运行。 |
| `independent_test_comparable` | `TINYINT(1)` | 两次独立测试运行是否满足可比条件。 |
| `independent_test_metrics_json` | `JSON` | 基线、候选的通过率、覆盖率和可判定集合。 |
| `independent_test_budget_used_json` | `JSON` | 硬预留独立测试预算的实际使用情况。 |
| `independent_test_conclusion` | `VARCHAR(4000)` | 独立测试结论及未完成范围。 |
| `independent_test_started_at` | `DATETIME(6)` | 独立测试开始时间。 |
| `independent_test_finished_at` | `DATETIME(6)` | 独立测试结束时间。 |
| `idempotency_key` | `VARCHAR(128)` | 创建实验幂等键。 |
| `request_digest` | `CHAR(64)` | 实验配置摘要。 |
| `requested_by` | `CHAR(36)` | 发起管理员。 |
| `cancel_reason` | `VARCHAR(2000)` | 中止原因。 |
| `queued_at` | `DATETIME(6)` | 入队时间。 |
| `started_at` | `DATETIME(6)` | 开始时间。 |
| `finished_at` | `DATETIME(6)` | 终态时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 状态和轮次更新乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有轮次或候选时不得物理删除。 |

约束：`experiment_key` 唯一；三个评测集用途必须分别匹配且逻辑用例互斥；每组独立测试运行必须引用 `independent_test_suite_id`。

### `rsi_round`

实验内的父版本、候选生成、训练、验证和 Selector 判定一轮闭环。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，轮次 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `round_no` | `INT UNSIGNED` | 轮次序号。 |
| `parent_candidate_id` | `CHAR(36)` | 本轮起始候选；首轮可为空并指初始正式发布。 |
| `proposed_candidate_id` | `CHAR(36)` | 本轮新候选。 |
| `train_run_id` | `CHAR(36)` | 训练集运行。 |
| `validation_parent_run_id` | `CHAR(36)` | 验证集父版本运行。 |
| `validation_candidate_run_id` | `CHAR(36)` | 验证集候选运行。 |
| `memory_artifact_id` | `CHAR(36)` | 本轮使用的 Memory 版本化材料。 |
| `reflection_artifact_id` | `CHAR(36)` | 本轮使用的 Reflection 版本化材料。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`PROPOSING`、`TRAINING`、`VALIDATING`、`SELECTED`、`REJECTED` 或 `FAILED`。 |
| `comparable` | `TINYINT(1)` | 父版本与候选验证运行是否可比。 |
| `coverage_not_decreased` | `TINYINT(1)` | 可判定覆盖率是否不下降。 |
| `zero_original_regression` | `TINYINT(1)` | 原通过用例是否零退化。 |
| `pass_rate_strictly_improved` | `TINYINT(1)` | 通过率是否严格提高。 |
| `eligible_for_promotion` | `TINYINT(1)` | 四项晋级条件是否全部满足。 |
| `promoted` | `TINYINT(1)` | 候选是否成为下一轮父版本。 |
| `selector_version` | `VARCHAR(64)` | Selector 实现版本。 |
| `selector_reason` | `VARCHAR(4000)` | 四项门槛逐条判定理由。 |
| `metric_delta_json` | `JSON` | 通过率、覆盖率和可判定集合变化。 |
| `diff_summary_json` | `JSON` | 改善、退化、持平和不可比数量。 |
| `actual_model_json` | `JSON` | 优化、被测和评审实际模型归因。 |
| `env_diff_json` | `JSON` | 云端与客户端 OS、模型和 profile 差异。 |
| `spent_budget_json` | `JSON` | 本轮消耗资源。 |
| `decided_at` | `DATETIME(6)` | Selector 决定时间。 |
| `started_at` | `DATETIME(6)` | 本轮开始时间。 |
| `finished_at` | `DATETIME(6)` | 本轮结束时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；历史轮次不得物理删除。 |

约束：同一实验内 `round_no` 唯一；训练和验证运行必须分别匹配实验固定的评测集；Selector 结论只写本表，不另建验证记录表。

### `agent_candidate`

RSI 实验内基于父版本生成的 Agent 候选。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，候选 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `candidate_key` | `VARCHAR(128)` | 实验内候选标识。 |
| `parent_candidate_id` | `CHAR(36)` | 父候选。 |
| `base_release_id` | `CHAR(36)` | 起始正式发布。 |
| `bundle_object_id` | `CHAR(36)` | 候选 AgentBundle 对象。 |
| `bundle_sha256` | `CHAR(64)` | 候选 Bundle 摘要。 |
| `diff_object_id` | `CHAR(36)` | 结构化候选差异对象。 |
| `diff_sha256` | `CHAR(64)` | 差异内容摘要。 |
| `change_scope` | `VARCHAR(32)` | `PROMPT`、`SKILL` 或 `PROMPT_AND_SKILL`。 |
| `changed_paths_json` | `JSON` | 候选涉及的 Prompt 和 Skill 相对路径，供 Target 查询与审计。 |
| `path_validation_summary_json` | `JSON` | 白名单、黑名单、文件数和字节数校验结论。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`VALIDATED`、`REJECTED`、`PROMOTED` 或 `ADOPTED`。 |
| `validation_summary_json` | `JSON` | Target、路径、Bundle 和依赖校验结果。 |
| `created_by` | `VARCHAR(32)` | `PROPOSER` 或 `ADMIN`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有运行证据后不得物理删除。 |

约束：候选只能由所属实验的授权执行器读取；`candidate_key` 在实验内唯一；逐文件差异保存在 `diff_object_id` 指向的结构化对象中。

### `rsi_optimizer_artifact`

优化器使用的版本化 Memory 或 Reflection 材料。两类材料共享版本、来源证据和对象校验，不建立重复表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，优化器材料版本 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `artifact_type` | `VARCHAR(24)` | `MEMORY` 或 `REFLECTION`。 |
| `version_no` | `INT UNSIGNED` | 同一实验和类型内递增版本号。 |
| `parent_artifact_id` | `CHAR(36)` | 上一版本，可为空。 |
| `resource_path` | `VARCHAR(1024)` | Reflection 修订的优化器资源路径；Memory 可为空。 |
| `source_train_run_id` | `CHAR(36)` | 提炼所用训练运行。 |
| `source_evidence_ids_json` | `JSON` | 授权训练证据 ID 列表。 |
| `content_object_id` | `CHAR(36)` | 版本化文本快照对象。 |
| `content_sha256` | `CHAR(64)` | 内容摘要。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`ACTIVE`、`SUPERSEDED` 或 `INVALIDATED`。 |
| `activated_at` | `DATETIME(6)` | 生效时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；被轮次引用后不得物理删除。 |

约束：`rsi_experiment_id + artifact_type + version_no` 唯一；只能引用 `RSI_TRAIN` 证据；`REFLECTION` 的 `resource_path` 必填且只能指向优化器许可资源。

### `evidence_access_audit`

**流水表例外。** 评测证据、验证集和独立测试集的访问审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，证据访问事件 ID。 |
| `created_at` | `DATETIME(6)` | 访问时间，UTC。 |
| `request_id` | `VARCHAR(128)` | 请求关联 ID。 |
| `actor_type` | `VARCHAR(32)` | `ADMIN`、`WORKER`、`PROPOSER`、`MEMORY` 或 `REFLECTION`。 |
| `actor_id` | `VARCHAR(128)` | 访问者 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 相关实验，可为空。 |
| `benchmark_run_id` | `CHAR(36)` | 相关运行。 |
| `evidence_id` | `CHAR(36)` | 相关证据。 |
| `access_purpose` | `VARCHAR(24)` | `REPORT`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `decision` | `VARCHAR(16)` | `ALLOW` 或 `DENY`。 |
| `reason_code` | `VARCHAR(96)` | 允许或拒绝原因码。 |

约束：`RSI_VAL` 与 `RSI_TEST` 原始证据对优化组件必须记录为拒绝；审计不保存证据正文。

## 设备端 SQLite

### `local_workspace_meta`

本机工作目录元数据。`local_workspace_id` 完全由客户端生成，不对应云端工作空间。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地元数据 UUID。 |
| `local_workspace_id` | `TEXT` | 纯本机工作目录 ID，不与云端资源映射。 |
| `platform_user_id` | `TEXT` | 当前登录的平台用户 ID，仅用于本机账户隔离。 |
| `device_id` | `TEXT` | 当前设备 ID。 |
| `display_name` | `TEXT` | 本机工作目录展示名称。 |
| `local_home_ref` | `TEXT` | 本机受控目录引用，仅内部使用。 |
| `schema_version` | `INTEGER` | 当前业务库迁移版本。 |
| `database_generation` | `INTEGER` | 账户数据库代次，用于迁移和恢复核对。 |
| `imported_total_bytes` | `INTEGER` | 当前本机工作目录导入文件总字节数。 |
| `model_mode` | `TEXT` | 默认 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`。 |
| `last_backup_at` | `TEXT` | 最近一致备份时间，ISO 8601 UTC。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`local_workspace_id` 全局唯一；完整文件正文保存在本机目录，不通过云端 API 读写。

### `local_schema_migration`

客户端数据库迁移历史和备份恢复依据。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，迁移记录 UUID。 |
| `migration_version` | `INTEGER` | 递增迁移版本。 |
| `migration_name` | `TEXT` | 迁移名称。 |
| `checksum` | `TEXT` | 迁移内容摘要。 |
| `status` | `TEXT` | `STARTED`、`APPLIED`、`FAILED` 或 `ROLLED_BACK`。 |
| `backup_ref` | `TEXT` | 迁移前一致备份引用。 |
| `applied_at` | `TEXT` | 完成时间，ISO 8601 UTC。 |
| `failure_detail` | `TEXT` | 脱敏失败说明。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`migration_version` 唯一；迁移开始前必须完成一致备份。

### `local_model_endpoint`

本机模型路由配置。BYOK Key 只存操作系统凭据存储，不进入本表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，端点配置 UUID。 |
| `model_mode` | `TEXT` | `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`。 |
| `model_provider` | `TEXT` | 供应商标识。 |
| `model_id` | `TEXT` | 实际模型或部署型号。 |
| `endpoint_ref` | `TEXT` | 本机受控端点引用；BYOK 可保存白名单地址。 |
| `credential_ref` | `TEXT` | 操作系统凭据存储中的引用，不保存 Key 正文。 |
| `is_default` | `INTEGER` | 是否为当前默认模型端点。 |
| `status` | `TEXT` | `ACTIVE`、`DISABLED` 或 `UNVERIFIED`。 |
| `last_verified_at` | `TEXT` | 最近连通性验证时间。 |
| `version_lock` | `INTEGER` | 本地配置乐观锁。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：最多一个默认端点；BYOK 地址必须在白名单内；Key 永不上传云端。

### `local_conversation`

本机会话索引与冻结运行上下文，不复制 DSH 原生消息正文。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地会话 ID。 |
| `conversation_id` | `TEXT` | 本机稳定会话标识。 |
| `local_workspace_id` | `TEXT` | 所属本机工作目录。 |
| `agent_key` | `TEXT` | 会话使用的 Agent。 |
| `agent_release_id` | `TEXT` | 创建时冻结的 Agent 发布。 |
| `corpus_revision_id` | `TEXT` | 冻结语料修订。 |
| `dsh_session_id` | `TEXT` | DSH 会话标识。 |
| `dsh_home_ref` | `TEXT` | 本机内部 DSH home 引用，不通过 API 暴露。 |
| `dsh_workdir_ref` | `TEXT` | 本机内部工作目录引用。 |
| `title` | `TEXT` | 会话标题。 |
| `status` | `TEXT` | `ACTIVE`、`ARCHIVED` 或 `DELETED`。 |
| `last_message_at` | `TEXT` | 最近消息时间。 |
| `version_lock` | `INTEGER` | 会话元数据乐观锁。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`conversation_id` 唯一；`dsh_session_id + dsh_home_ref` 唯一；完整消息事件由本机 DSH 会话目录保存。

### `local_message_meta`

消息的业务索引、实际运行版本和模型归因。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，消息元数据 ID。 |
| `message_id` | `TEXT` | 本机消息稳定标识。 |
| `conversation_id` | `TEXT` | 所属本机会话。 |
| `role` | `TEXT` | `USER` 或 `ASSISTANT`。 |
| `agent_release_id` | `TEXT` | 实际运行发布。 |
| `corpus_revision_id` | `TEXT` | 实际运行语料修订。 |
| `model_mode` | `TEXT` | 实际模型模式。 |
| `model_provider` | `TEXT` | 实际供应商标识。 |
| `model_id` | `TEXT` | 实际模型或部署型号。 |
| `job_id` | `TEXT` | 产生该回答的本机任务，可为空。 |
| `citation_count` | `INTEGER` | 引用数量。 |
| `citations_sha256` | `TEXT` | 引用列表摘要。 |
| `status` | `TEXT` | `STREAMING`、`COMPLETED`、`FAILED` 或 `INTERRUPTED`。 |
| `created_at` | `TEXT` | 消息元数据创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`message_id` 唯一；模型归因三元组必须与本次实际调用一致；正文仍由 DSH 会话事件保存。

### `local_citation`

回答或阅读卡的结构化论文定位。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地引用 ID。 |
| `message_id` | `TEXT` | 所属本机消息。 |
| `paper_key` | `TEXT` | 论文稳定标识。 |
| `paper_source_id` | `TEXT` | 云端论文来源 ID。 |
| `paper_section_id` | `TEXT` | 云端章节索引 ID，可为空。 |
| `paper_asset_id` | `TEXT` | 云端图表资产 ID，可为空。 |
| `corpus_revision_id` | `TEXT` | 引用所属语料修订。 |
| `locator_json` | `TEXT` | 章节、页码、图表号或字符区间 JSON。 |
| `display_excerpt` | `TEXT` | 界面展示的短引用片段。 |
| `excerpt_sha256` | `TEXT` | 展示片段摘要。 |
| `order_index` | `INTEGER` | 回答内引用顺序。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：引用必须能回到冻结修订；不得生成无来源定位的引用。

### `local_file`

本机导入文件和任务产物的统一元数据。正文仍保存在本机工作目录，数据库只保存归属、摘要和受控相对位置。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地文件记录 ID。 |
| `file_id` | `TEXT` | 对外稳定文件 ID。 |
| `local_workspace_id` | `TEXT` | 所属本机工作目录。 |
| `job_id` | `TEXT` | 产生该文件的任务；用户导入文件可为空。 |
| `source_type` | `TEXT` | `USER_IMPORT` 或 `TASK_ARTIFACT`。 |
| `artifact_type` | `TEXT` | `MARKDOWN`、`CSV`、`LATEX`、`PDF` 或 `OTHER`；用户导入文件可为空。 |
| `display_name` | `TEXT` | 用户可见文件名。 |
| `mime_type` | `TEXT` | 识别后的媒体类型。 |
| `size_bytes` | `INTEGER` | 文件字节数。 |
| `sha256` | `TEXT` | 文件内容摘要。 |
| `storage_rel_path` | `TEXT` | 本机工作目录内相对路径，仅内部使用。 |
| `parse_status` | `TEXT` | 导入解析状态 `PENDING`、`VALIDATED`、`REJECTED` 或 `FAILED`；任务产物可为空。 |
| `status` | `TEXT` | `READY`、`REJECTED`、`DELETED` 或 `EXPIRED`。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`file_id` 唯一；文件必须属于同一本机工作目录；导入总量不超过 500 MB；对外响应不得泄露 `storage_rel_path`。

### `local_job`

本机异步任务主记录和幂等状态。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，任务 ID。 |
| `job_id` | `TEXT` | 对外稳定任务 ID。 |
| `local_workspace_id` | `TEXT` | 所属本机工作目录。 |
| `conversation_id` | `TEXT` | 相关本机会话，可为空。 |
| `operation` | `TEXT` | 本机业务操作码。 |
| `task_type` | `TEXT` | `QA`、`READING_CARD`、`LITERATURE_COMPARISON`、`PAPER_DRAFT` 或扩展任务类型。 |
| `idempotency_key` | `TEXT` | 客户端幂等键。 |
| `request_digest` | `TEXT` | 规范化请求摘要。 |
| `request_json` | `TEXT` | 本机任务参数 JSON，不上传完整内容。 |
| `inputs_json` | `TEXT` | 冻结的文件、论文片段和参数引用 JSON，所有引用必须属于同一本机工作目录。 |
| `agent_release_id` | `TEXT` | 冻结 Agent 发布。 |
| `corpus_revision_id` | `TEXT` | 冻结语料修订。 |
| `model_endpoint_id` | `TEXT` | 冻结模型端点配置。 |
| `queue_seq` | `INTEGER` | 本地排队序号。 |
| `epoch` | `INTEGER` | 执行代次。 |
| `status` | `TEXT` | `QUEUED`、`RUNNING`、`CANCELLING`、`SUCCEEDED`、`FAILED`、`TIMED_OUT`、`CANCELLED` 或 `INTERRUPTED`。 |
| `error_code` | `TEXT` | 稳定失败原因码。 |
| `error_detail` | `TEXT` | 脱敏失败说明。 |
| `queued_at` | `TEXT` | 入队时间，ISO 8601 UTC。 |
| `started_at` | `TEXT` | 开始时间，ISO 8601 UTC。 |
| `finished_at` | `TEXT` | 终态时间，ISO 8601 UTC。 |
| `version_lock` | `INTEGER` | 状态和代次更新乐观锁。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`local_workspace_id + operation + idempotency_key` 唯一；终态不得被迟到事件覆盖。

### `local_job_event`

**流水表例外。** 本机任务进度、取消和终态事件。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，任务事件 ID。 |
| `created_at` | `TEXT` | 事件时间，ISO 8601 UTC。 |
| `job_id` | `TEXT` | 所属任务。 |
| `event_seq` | `INTEGER` | 任务内单调递增事件序号。 |
| `epoch` | `INTEGER` | 产生事件的执行代次。 |
| `event_type` | `TEXT` | `QUEUED`、`STARTED`、`PROGRESS`、`OUTPUT_READY`、`SUCCEEDED`、`FAILED`、`CANCELLED` 等。 |
| `status` | `TEXT` | 事件后的任务状态。 |
| `progress_percent` | `INTEGER` | 可选进度，范围 0 到 100。 |
| `output_file_ids_json` | `TEXT` | 本次事件涉及的 `local_file.file_id` 列表 JSON。 |
| `detail_json` | `TEXT` | 脱敏进度或错误细节 JSON。 |

约束：`job_id + event_seq` 唯一且只追加；补读从客户端最后序号继续。

### `local_snapshot_cache`

已下载并校验的只读语料快照缓存。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，缓存记录 ID。 |
| `corpus_source_id` | `TEXT` | 知识库来源 ID。 |
| `corpus_revision_id` | `TEXT` | 语料修订 ID。 |
| `sha256` | `TEXT` | 快照摘要。 |
| `storage_rel_path` | `TEXT` | 本机缓存相对目录。 |
| `size_bytes` | `INTEGER` | 快照字节数。 |
| `ref_count` | `INTEGER` | 当前引用该快照的会话和任务数。 |
| `last_used_at` | `TEXT` | 最近使用时间。 |
| `status` | `TEXT` | `VALID`、`MISSING`、`CORRUPT` 或 `EVICTED`。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`corpus_revision_id + sha256` 唯一；有历史会话引用时清理必须二次确认。

### `local_lease`

本机保存的签名执行许可和时钟校验锚点。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地 Lease 记录 ID。 |
| `lease_id` | `TEXT` | 云端 Lease 标识。 |
| `user_id` | `TEXT` | 许可用户。 |
| `device_id` | `TEXT` | 绑定设备。 |
| `agent_release_id` | `TEXT` | 绑定发布。 |
| `corpus_revision_id` | `TEXT` | 绑定语料修订。 |
| `authorized_items_json` | `TEXT` | 本机获准启用的 Skill/Prompt 项摘要 JSON。 |
| `payload_json` | `TEXT` | 签名载荷 JSON。 |
| `signature` | `TEXT` | ES384 签名。 |
| `signing_key_id` | `TEXT` | 验签公钥标识。 |
| `issued_at` | `TEXT` | 签发时间。 |
| `expires_at` | `TEXT` | 过期时间。 |
| `last_heartbeat_at` | `TEXT` | 最近心跳时间。 |
| `monotonic_anchor` | `INTEGER` | 最近成功校验时的单调时钟锚点。 |
| `last_known_server_time` | `TEXT` | 最近已知云端时间下界。 |
| `status` | `TEXT` | `ACTIVE`、`EXPIRED`、`REVOKED` 或 `CLOCK_INVALID`。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`lease_id` 唯一；本地时钟回拨超过 5 分钟时必须强制联网刷新；授权项不得超出签名载荷。

### `local_signing_public_key`

客户端信任的发布清单和 Lease 验签公钥。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地公钥记录 ID。 |
| `signing_key_id` | `TEXT` | 云端公开密钥标识。 |
| `key_purpose` | `TEXT` | `RELEASE_MANIFEST` 或 `EXECUTION_LEASE`。 |
| `algorithm` | `TEXT` | 固定为 `ES384`。 |
| `public_key_pem` | `TEXT` | P-384 公钥材料。 |
| `public_key_sha256` | `TEXT` | 公钥材料摘要。 |
| `status` | `TEXT` | `PRIMARY`、`STANDBY` 或 `REVOKED`。 |
| `valid_from` | `TEXT` | 开始信任时间。 |
| `valid_until` | `TEXT` | 停止信任时间。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：同一用途下 `signing_key_id` 唯一；未知密钥必须拒绝清单或 Lease。

### `local_feedback`

本机评价草稿和最近一次云端提交状态。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地反馈 ID。 |
| `local_workspace_id` | `TEXT` | 所属本机工作目录。 |
| `message_id` | `TEXT` | 被评价回答。 |
| `conversation_id` | `TEXT` | 所属本机会话。 |
| `agent_release_id` | `TEXT` | 回答实际发布。 |
| `corpus_revision_id` | `TEXT` | 回答实际语料修订。 |
| `model_mode` | `TEXT` | 实际模型模式。 |
| `model_provider` | `TEXT` | 实际供应商标识。 |
| `model_id` | `TEXT` | 实际模型型号。 |
| `rating` | `TEXT` | `UP` 或 `DOWN`。 |
| `shared_reason` | `TEXT` | 用户确认共享的原因，可为空。 |
| `consent_scope` | `TEXT` | `METADATA_ONLY`、`REASON`、`FRAGMENT` 或 `ARTIFACT`。 |
| `cloud_feedback_id` | `TEXT` | 云端确认后返回的反馈 ID。 |
| `status` | `TEXT` | `DRAFT`、`QUEUED`、`SUBMITTED`、`REVOKED` 或 `FAILED`。 |
| `last_client_op_id` | `TEXT` | 最近提交操作标识。 |
| `version_lock` | `INTEGER` | 本地评价乐观锁。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`local_workspace_id + message_id` 唯一；归因三元组取自 `local_message_meta`，不接受 UI 任意覆盖。

### `local_feedback_upload`

用户显式共享的反馈证据在本机的一次上传状态。它不是通用同步队列。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本机上传记录 ID。 |
| `local_feedback_id` | `TEXT` | 所属本机反馈。 |
| `object_blob_id` | `TEXT` | 云端创建的暂存对象 ID。 |
| `evidence_type` | `TEXT` | `FILE` 或 `ARTIFACT`。 |
| `source_rel_path` | `TEXT` | 待上传证据的本机相对路径，仅内部使用。 |
| `sha256` | `TEXT` | 待上传内容摘要。 |
| `size_bytes` | `INTEGER` | 待上传字节数。 |
| `status` | `TEXT` | `PREPARED`、`UPLOADING`、`UPLOADED`、`CONFIRMED`、`EXPIRED` 或 `FAILED`。 |
| `upload_expires_at` | `TEXT` | 云端上传授权过期时间。 |
| `uploaded_at` | `TEXT` | 上传完成时间。 |
| `confirmed_at` | `TEXT` | 云端摘要和大小确认时间。 |
| `last_error_code` | `TEXT` | 最近失败原因码。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`object_blob_id` 唯一；上传前核对摘要与大小；确认后删除本机暂存副本；不承载工作空间文件同步。

### `local_operation_event`

**流水表例外。** 本机敏感操作、账户切换、缓存清理和 Lease 校验审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本机审计事件 ID。 |
| `created_at` | `TEXT` | 事件时间，ISO 8601 UTC。 |
| `local_workspace_id` | `TEXT` | 相关本机工作目录，可为空。 |
| `actor_type` | `TEXT` | `USER`、`HOST`、`JOB_RUNNER` 或 `SYSTEM`。 |
| `actor_id` | `TEXT` | 本机操作者 ID。 |
| `action` | `TEXT` | 稳定操作码。 |
| `resource_type` | `TEXT` | 相关资源类型。 |
| `resource_id` | `TEXT` | 相关资源 ID。 |
| `result` | `TEXT` | `SUCCEEDED`、`REJECTED` 或 `FAILED`。 |
| `reason_code` | `TEXT` | 原因码。 |
| `detail_json` | `TEXT` | 脱敏审计详情 JSON，不含正文、路径明文或凭据。 |

约束：只追加；日志与界面不得泄露私有正文、物理路径或 Key。
