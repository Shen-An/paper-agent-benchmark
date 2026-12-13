# 详细设计：数据库设计

> 状态：设计基线。本文覆盖论文 Agent、云端 Benchmark 平台及本机 Host 需要持久化的业务数据。所有字段、类型和 comment 均为逻辑设计；物理迁移脚本由实现阶段按数据库版本单独交付。

## 设计边界

- 云端事实源使用 MySQL 8.4，本机事实源使用 SQLite，Redis 仅缓存会话、速率限制和短期状态，不作为业务事实源。
- 论文原文、用户文件正文、完整会话正文、DSH 会话事件、设备凭据和 BYOK Key 不进入云端业务表。云端对象存储只保存用户明确授权共享的文件、语料快照、发布制品和评测证据。
- 模型网关只保存调用元数据和 Token 用量，不保存 Prompt、消息正文、模型回答或错误上下文中的正文。
- 云端普通表必须包含 `id`、`created_at`、`updated_at`、`deleted_at`。本机 SQLite 普通表遵循相同约定。
- 纯追加流水表的审计字段允许不完整，只强制包含 `id`、`created_at`；业务字段按事件内容保留，整行不得原地更新或软删除。本文以“流水表例外”显式标记。
- 所有 ID 为应用生成的 UUID 字符串。MySQL 使用 `CHAR(36)`，SQLite 使用 `TEXT`。所有时间为 UTC；MySQL 使用 `DATETIME(6)`，SQLite 使用 ISO 8601 UTC `TEXT`。
- `deleted_at IS NULL` 表示记录有效；软删除只用于普通业务记录，历史冻结记录通过状态和保留策略管理，不覆盖原内容。
- JSON 字段只保存结构化元数据。MySQL 使用 `JSON`，SQLite 使用受应用层校验的 JSON `TEXT`。
- 表间关系、唯一性、状态守卫和版本比较由数据库约束与应用事务共同保证。涉及活跃记录唯一性时，应用写入前必须在同一事务中复核。
- 所有列表查询使用稳定的 `(created_at, id)` 或业务序列键游标，不使用易漂移的页码作为公共 API 游标。

## 流水表例外

下列表为纯追加型流水，审计字段只保留 `id` 与 `created_at`，不设置 `updated_at` 和 `deleted_at`；业务主体、操作者和结果仍通过各自的业务字段表达：

| 表 | 原因 |
| --- | --- |
| `operation_audit` | 审计事件写入后不可修改。 |
| `workspace_sync_event` | 跨设备补读事件按单调序号追加。 |
| `corpus_import_event` | 导入过程事件用于追踪，最终状态落修订主表。 |
| `benchmark_run_event` | 运行进度事件按执行代次和序号追加。 |
| `evidence_access_audit` | 证据读取审计只追加，不参与业务编辑。 |
| `model_usage_event` | 每次模型调用的计量事件只追加。 |
| `local_job_event` | 本机任务进度按事件序号追加。 |
| `local_operation_event` | 本机敏感操作审计只追加。 |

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

约束：`username` 全局唯一；`role_code` 仅允许 `USER` 或 `ADMIN`；角色变更写入 `operation_audit`；不得删除或禁用最后一个有效 `ADMIN` 账户；禁用账户保留历史但不得创建会话、任务或 Lease。

### `workspace`

用户论文工作空间的云端目录。完整文件与对话仍保留在原设备。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，工作空间 ID。 |
| `owner_user_id` | `CHAR(36)` | 工作空间所有者用户 ID。 |
| `name` | `VARCHAR(160)` | 工作空间名称。 |
| `description` | `VARCHAR(1000)` | 可选说明，不包含私有正文。 |
| `default_corpus_id` | `CHAR(36)` | 可选默认知识库 ID。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`SUSPENDED` 或 `DELETED`。 |
| `version_lock` | `BIGINT UNSIGNED` | 乐观锁版本，每次可更新字段变化时递增。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：所有者默认是首个成员；跨账户读取统一返回不可见。

### `workspace_member`

工作空间成员与资源级访问关系。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，成员关系 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `user_id` | `CHAR(36)` | 成员用户。 |
| `member_role` | `VARCHAR(24)` | 首期为 `OWNER` 或 `VIEWER`，为后续协作预留。 |
| `status` | `VARCHAR(24)` | `INVITED`、`ACTIVE`、`REVOKED`。 |
| `invited_by` | `CHAR(36)` | 邀请人用户 ID。 |
| `joined_at` | `DATETIME(6)` | 正式加入时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 成员关系乐观锁版本。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一工作空间内每个用户只保留一个有效成员关系。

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
| `key_id` | `VARCHAR(128)` | 对客户端公开的稳定密钥标识 `signingKeyId`。 |
| `key_purpose` | `VARCHAR(32)` | `RELEASE_MANIFEST` 或 `EXECUTION_LEASE`。 |
| `algorithm` | `VARCHAR(32)` | 固定为 `ES384`。 |
| `public_key_ref` | `VARCHAR(512)` | 受控密钥系统中的公钥引用。 |
| `public_key_digest` | `CHAR(64)` | 公钥材料摘要，用于轮换核对。 |
| `status` | `VARCHAR(24)` | `STANDBY`、`ACTIVE`、`RETIRED` 或 `REVOKED`。 |
| `valid_from` | `DATETIME(6)` | 开始签发或验签时间。 |
| `valid_until` | `DATETIME(6)` | 停止签发时间，历史验签规则另行保留。 |
| `retired_at` | `DATETIME(6)` | 退出活动集合时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；已签发历史引用的记录不得物理删除。 |

约束：同一用途下 `key_id` 唯一；轮换时至少保留一个备用公钥，旧公钥并存不少于一个 Lease 周期。

## 云端审计、幂等与对象存储

### `operation_audit`

**流水表例外。** 管理、发布、评审、配额策略和权限治理操作审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，审计事件 ID。 |
| `created_at` | `DATETIME(6)` | 审计事件发生时间，UTC。 |
| `request_id` | `VARCHAR(128)` | 请求关联 ID。 |
| `actor_type` | `VARCHAR(24)` | `USER`、`PLATFORM` 或 `WORKER`。 |
| `actor_id` | `VARCHAR(128)` | 操作者 ID。 |
| `workspace_id` | `CHAR(36)` | 相关工作空间，可为空。 |
| `device_id` | `CHAR(36)` | 相关设备，可为空。 |
| `action` | `VARCHAR(96)` | 稳定操作码。 |
| `resource_type` | `VARCHAR(64)` | 被操作资源类型。 |
| `resource_id` | `VARCHAR(128)` | 被操作资源 ID。 |
| `result` | `VARCHAR(24)` | `SUCCEEDED`、`REJECTED` 或 `FAILED`。 |
| `reason_code` | `VARCHAR(96)` | 拒绝或失败原因码。 |
| `summary_json` | `JSON` | 脱敏后的变更摘要，不含正文、凭据或 Key。 |
| `trace_id` | `VARCHAR(128)` | 链路追踪 ID。 |

### `request_idempotency`

云端写操作的幂等记录。按调用者、操作与幂等键去重。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，幂等记录 ID。 |
| `principal_type` | `VARCHAR(24)` | 调用者类型。 |
| `principal_id` | `VARCHAR(128)` | 调用者 ID。 |
| `scope_id` | `VARCHAR(128)` | 工作空间、运行或实验等作用域 ID。 |
| `operation` | `VARCHAR(96)` | 稳定业务操作码。 |
| `idempotency_key` | `VARCHAR(128)` | 客户端提供的幂等键。 |
| `request_digest` | `CHAR(64)` | 规范化请求内容摘要。 |
| `status` | `VARCHAR(24)` | `IN_PROGRESS`、`SUCCEEDED`、`CONFLICT` 或 `FAILED`。 |
| `resource_type` | `VARCHAR(64)` | 首次受理产生的资源类型。 |
| `resource_id` | `VARCHAR(128)` | 首次受理产生的资源 ID。 |
| `response_code` | `INT` | 可供重放的状态码。 |
| `response_json` | `JSON` | 已脱敏的可重放响应元数据。 |
| `expires_at` | `DATETIME(6)` | 幂等窗口结束时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一 `principal + scope + operation + idempotency_key` 只允许一个有效记录；摘要不同必须返回冲突。

### `object_blob`

对象存储逻辑对象登记。文件正文不进入本表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，对象 ID。 |
| `owner_user_id` | `CHAR(36)` | 对象归属用户，平台公共对象可为空。 |
| `workspace_id` | `CHAR(36)` | 对象所属工作空间，平台公共对象可为空。 |
| `purpose` | `VARCHAR(48)` | `SYNC_FILE`、`FEEDBACK_EVIDENCE`、`CORPUS_SNAPSHOT`、`AGENT_BUNDLE`、`EVAL_IMAGE_MANIFEST`、`BENCHMARK_EVIDENCE` 或 `RSI_ARTIFACT`。 |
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

约束：`bucket_key + object_version` 唯一；摘要和大小在发布为 `AVAILABLE` 前必须核对。

### `object_upload`

两阶段上传的暂存与确认记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，上传会话 ID。 |
| `workspace_id` | `CHAR(36)` | 上传目标工作空间。 |
| `device_id` | `CHAR(36)` | 发起设备。 |
| `object_blob_id` | `CHAR(36)` | 确认后对应的对象记录。 |
| `purpose` | `VARCHAR(48)` | 上传用途。 |
| `status` | `VARCHAR(24)` | `PENDING`、`UPLOADED`、`CONFIRMED`、`EXPIRED` 或 `REJECTED`。 |
| `expected_size_bytes` | `BIGINT UNSIGNED` | 客户端声明的字节数。 |
| `expected_sha256` | `CHAR(64)` | 客户端声明的摘要。 |
| `staging_key` | `VARCHAR(512)` | 暂存对象键。 |
| `grant_token_hash` | `VARBINARY(64)` | 上传授权令牌摘要。 |
| `expires_at` | `DATETIME(6)` | 上传授权失效时间。 |
| `confirmed_at` | `DATETIME(6)` | 摘要和大小核对完成时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：过期待确认对象按 24 小时窗口清理；确认后不得修改摘要、大小或对象用途。

## 云端 Agent、发布与执行许可

### `agent_registration`

论文 Agent 的稳定目录项。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Agent 登记 ID。 |
| `agent_key` | `VARCHAR(64)` | 跨发布稳定的 Agent 标识。 |
| `display_name` | `VARCHAR(160)` | 展示名称。 |
| `description` | `VARCHAR(2000)` | 能力和用途说明。 |
| `enabled` | `TINYINT(1)` | 是否允许签发新 Lease 和受理新会话。 |
| `active_release_id` | `CHAR(36)` | 当前面向新会话的发布版本。 |
| `contract_version` | `VARCHAR(32)` | 当前目录契约版本。 |
| `version_lock` | `BIGINT UNSIGNED` | 目录和当前发布切换的乐观锁版本。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有发布历史时不得物理删除。 |

约束：`agent_key` 全局唯一；停用优先级高于旧会话续期。

### `agent_capability`

Agent 对外声明能力的版本化目录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，能力记录 ID。 |
| `agent_registration_id` | `CHAR(36)` | 所属 Agent。 |
| `capability_key` | `VARCHAR(96)` | 能力标识，例如问答、写作或评测。 |
| `contract_version` | `VARCHAR(32)` | 能力契约版本。 |
| `input_schema_json` | `JSON` | 输入结构说明。 |
| `output_schema_json` | `JSON` | 输出结构说明。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DEPRECATED` 或 `DISABLED`。 |
| `effective_from` | `DATETIME(6)` | 生效时间。 |
| `effective_until` | `DATETIME(6)` | 失效时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一 Agent 下能力键与契约版本组合唯一。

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
| `signature` | `VARCHAR(1024)` | ES384 签名的无填充 Base64url 编码。 |
| `signing_key_id` | `VARCHAR(128)` | 验签公钥标识。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`VERIFIED`、`ACTIVE`、`RETIRED` 或 `REVOKED`。 |
| `published_at` | `DATETIME(6)` | 验签通过并登记完成时间。 |
| `retired_at` | `DATETIME(6)` | 停止作为新会话版本的时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；已用于运行或候选的记录不得物理删除。 |

约束：同一 Agent 下 `release_id` 唯一；清单摘要、签名和 Bundle 摘要必须同时匹配。

### `agent_release_capability`

某次 Agent 发布实际声明的运行能力快照。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，发布能力 ID。 |
| `agent_release_id` | `CHAR(36)` | 所属发布。 |
| `capability_key` | `VARCHAR(96)` | 发布内能力标识。 |
| `contract_version` | `VARCHAR(32)` | 能力契约版本。 |
| `runtime_requirements_json` | `JSON` | 工具、模型和资源要求。 |
| `enabled` | `TINYINT(1)` | 该发布是否允许使用此能力。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一发布内能力键唯一；必须与签名清单内容一致。

### `agent_corpus_binding`

Agent 与知识库的允许绑定及默认库。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，绑定 ID。 |
| `agent_registration_id` | `CHAR(36)` | 所属 Agent。 |
| `corpus_id` | `CHAR(36)` | 绑定的知识库。 |
| `is_default` | `TINYINT(1)` | 是否为新会话默认库。 |
| `enabled` | `TINYINT(1)` | 是否允许新会话和新任务使用此绑定。 |
| `binding_order` | `INT` | 目录展示顺序。 |
| `version_lock` | `BIGINT UNSIGNED` | 绑定集合更新乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一 Agent 与知识库只保留一个有效绑定；最多一个默认库；已开立会话继续使用冻结修订。

### `execution_lease`

签发给已绑定设备的有时限本机执行许可。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Lease 记录 ID。 |
| `lease_id` | `VARCHAR(128)` | Lease 业务标识。 |
| `user_id` | `CHAR(36)` | 许可用户。 |
| `device_id` | `CHAR(36)` | 许可绑定设备。 |
| `agent_release_id` | `CHAR(36)` | 许可绑定发布。 |
| `payload_json` | `JSON` | 去除签名字段后的规范化 Lease 载荷。 |
| `payload_sha256` | `CHAR(64)` | Lease 载荷摘要。 |
| `signature` | `VARCHAR(1024)` | ES384 签名。 |
| `signing_key_id` | `VARCHAR(128)` | 验签公钥标识。 |
| `issued_at` | `DATETIME(6)` | 签发时间。 |
| `expires_at` | `DATETIME(6)` | 许可过期时间，默认不超过 24 小时。 |
| `heartbeat_interval_seconds` | `INT UNSIGNED` | 在线续期间隔，默认 300 秒。 |
| `last_heartbeat_at` | `DATETIME(6)` | 最近成功心跳时间。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`EXPIRED`、`REVOKED` 或 `SUPERSEDED`。 |
| `revoked_at` | `DATETIME(6)` | 强制撤销时间。 |
| `revoke_reason` | `VARCHAR(96)` | `AGENT_DISABLED`、`RELEASE_LEASE_EXPIRED` 或治理原因。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`lease_id` 唯一；同一设备与 Agent 同时最多一个有效 Lease；撤销后不得续期。

### `release_audit`

Agent 启用、发布切换、知识库绑定和回退的治理记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，发布治理记录 ID。 |
| `agent_registration_id` | `CHAR(36)` | 所属 Agent。 |
| `action` | `VARCHAR(48)` | `ENABLE`、`DISABLE`、`PUBLISH`、`ACTIVATE`、`ROLLBACK` 或 `BIND_CORPUS`。 |
| `previous_release_id` | `CHAR(36)` | 变更前发布。 |
| `new_release_id` | `CHAR(36)` | 变更后发布。 |
| `actor_user_id` | `CHAR(36)` | 操作管理员。 |
| `reason` | `VARCHAR(2000)` | 人工操作理由。 |
| `result` | `VARCHAR(24)` | `SUCCEEDED` 或 `FAILED`。 |
| `detail_json` | `JSON` | 不含凭据的治理上下文。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；治理历史不得物理删除。 |

### `worker_registration`

评测与 RSI 后台执行器实例登记。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，执行器 ID。 |
| `worker_key` | `VARCHAR(128)` | 执行器稳定标识。 |
| `worker_version` | `VARCHAR(64)` | 执行器版本。 |
| `capabilities_json` | `JSON` | 支持的沙箱、镜像和任务类型。 |
| `max_concurrency` | `INT UNSIGNED` | 最大并发运行数。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DRAINING`、`DISABLED` 或 `UNHEALTHY`。 |
| `last_heartbeat_at` | `DATETIME(6)` | 最近心跳时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`worker_key` 唯一；失联执行器的在途代次只能由重领机制接管，旧代次结果不得覆盖新代次。

## 云端知识库与语料修订

### `corpus_source`

受控知识库来源登记。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，知识库 ID。 |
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
| `corpus_source_id` | `CHAR(36)` | 所属知识库。 |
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
| `deleted_at` | `DATETIME(6)` | 软删除时间；被会话、评测或 RSI 引用时不得删除。 |

约束：`corpus_source_id + git_sha` 唯一；只有 `VALIDATED` 可激活；同一知识库最多一个活动修订。

### `corpus_import_event`

**流水表例外。** 语料导入过程事件，用于恢复和排障。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，导入事件 ID。 |
| `created_at` | `DATETIME(6)` | 事件时间，UTC。 |
| `corpus_revision_id` | `CHAR(36)` | 对应导入修订。 |
| `event_seq` | `BIGINT UNSIGNED` | 修订内单调递增事件序号。 |
| `event_type` | `VARCHAR(64)` | `QUEUED`、`CHECKED_OUT`、`PARSED`、`VALIDATED`、`FAILED` 等。 |
| `status` | `VARCHAR(24)` | 事件发生后的导入状态。 |
| `progress_percent` | `DECIMAL(5,2)` | 可选进度百分比，范围 0 到 100。 |
| `message` | `VARCHAR(1000)` | 脱敏过程说明。 |
| `detail_json` | `JSON` | 路径、计数和校验摘要，不含语料全文。 |

约束：`corpus_revision_id + event_seq` 唯一且只追加。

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

## 云端工作空间同步

### `workspace_sync_item`

用户明确选择共享到云端的跨设备历史投影。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，同步项目 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `source_device_id` | `CHAR(36)` | 首次发布该项目的设备。 |
| `resource_type` | `VARCHAR(48)` | `CONVERSATION_SUMMARY`、`MESSAGE_SUMMARY`、`ANSWER`、`ARTIFACT`、`FILE` 或 `TASK_RESULT`。 |
| `resource_id` | `VARCHAR(128)` | 原设备内部资源 ID。 |
| `client_op_id` | `VARCHAR(128)` | 首次发布操作标识。 |
| `title` | `VARCHAR(512)` | 跨设备列表标题。 |
| `summary` | `TEXT` | 经用户确认共享的摘要，不是完整会话。 |
| `object_blob_id` | `CHAR(36)` | 文件或结果对象，可为空。 |
| `object_sha256` | `CHAR(64)` | 共享对象摘要。 |
| `consent_scope` | `VARCHAR(48)` | `METADATA_ONLY`、`SUMMARY`、`SELECTED_FRAGMENT` 或 `OBJECT`。 |
| `visibility` | `VARCHAR(24)` | `PRIVATE`、`WORKSPACE` 或 `REVOKED`。 |
| `status` | `VARCHAR(24)` | `PENDING`、`ACTIVE`、`REVOKED` 或 `DELETED`。 |
| `resource_version` | `BIGINT UNSIGNED` | 云端投影当前版本。 |
| `last_event_seq` | `BIGINT UNSIGNED` | 最近一次影响该项目的同步事件序号。 |
| `version_lock` | `BIGINT UNSIGNED` | 并发更新乐观锁。 |
| `revoked_at` | `DATETIME(6)` | 用户撤销共享时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一工作空间内 `source_device_id + resource_type + resource_id` 只保留一个有效投影；撤销后停止签发下载授权。

### `workspace_sync_operation`

同步发布、更新和撤销操作的云端幂等账本。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，同步操作 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `device_id` | `CHAR(36)` | 发起设备。 |
| `client_op_id` | `VARCHAR(128)` | 客户端操作标识。 |
| `sync_item_id` | `CHAR(36)` | 目标同步项目。 |
| `operation_type` | `VARCHAR(32)` | `PUBLISH`、`UPDATE`、`REVOKE` 或 `DELETE`。 |
| `expected_version` | `BIGINT UNSIGNED` | 客户端期望的项目版本。 |
| `request_digest` | `CHAR(64)` | 规范化操作内容摘要。 |
| `status` | `VARCHAR(24)` | `ACCEPTED`、`CONFLICT`、`REJECTED` 或 `REVOKED`。 |
| `resulting_version` | `BIGINT UNSIGNED` | 成功后的项目版本。 |
| `result_event_seq` | `BIGINT UNSIGNED` | 成功操作产生的事件序号。 |
| `error_code` | `VARCHAR(96)` | `SYNC_CONFLICT`、`SYNC_OBJECT_INVALID` 等原因码。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一账户、设备与 `client_op_id` 唯一；同键异内容必须返回冲突且不产生新事件。

### `workspace_sync_event`

**流水表例外。** 跨设备补读和撤销广播的追加事件。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，同步事件 ID。 |
| `created_at` | `DATETIME(6)` | 事件发生时间，UTC。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `event_seq` | `BIGINT UNSIGNED` | 工作空间内单调递增事件序号。 |
| `sync_item_id` | `CHAR(36)` | 相关同步项目。 |
| `sync_operation_id` | `CHAR(36)` | 产生该事件的操作。 |
| `actor_device_id` | `CHAR(36)` | 操作设备。 |
| `event_type` | `VARCHAR(32)` | `CREATED`、`UPDATED`、`REVOKED` 或 `DELETED`。 |
| `resource_version` | `BIGINT UNSIGNED` | 事件对应的项目版本。 |
| `projection_json` | `JSON` | 可跨设备读取的授权投影元数据。 |

约束：`workspace_id + event_seq` 唯一且只追加；投影不得包含未授权正文或物理路径。

### `workspace_sync_cursor`

每个设备对工作空间同步事件的处理边界。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，游标记录 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `device_id` | `CHAR(36)` | 对应设备。 |
| `last_ack_event_seq` | `BIGINT UNSIGNED` | 设备已确认处理到的事件序号。 |
| `last_pull_at` | `DATETIME(6)` | 最近读取事件时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一工作空间与设备唯一；游标只允许单调前进。

### `workspace_sync_upload`

同步项目和反馈证据的两阶段上传登记。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，同步上传 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `device_id` | `CHAR(36)` | 上传设备。 |
| `sync_item_id` | `CHAR(36)` | 可选目标同步项目。 |
| `object_upload_id` | `CHAR(36)` | 通用上传会话。 |
| `purpose` | `VARCHAR(48)` | `SYNC_FILE` 或 `FEEDBACK_EVIDENCE`。 |
| `status` | `VARCHAR(24)` | `PENDING`、`UPLOADED`、`CONFIRMED`、`EXPIRED` 或 `REJECTED`。 |
| `expected_sha256` | `CHAR(64)` | 预期对象摘要。 |
| `expected_size_bytes` | `BIGINT UNSIGNED` | 预期对象大小。 |
| `confirmed_at` | `DATETIME(6)` | 上传确认时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：确认前必须核对归属、大小、摘要和许可用途；未确认暂存对象 24 小时后清理。

### `workspace_download_grant`

已共享项目的短期下载授权记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，下载授权 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `sync_item_id` | `CHAR(36)` | 目标同步项目。 |
| `device_id` | `CHAR(36)` | 请求设备。 |
| `object_blob_id` | `CHAR(36)` | 目标对象。 |
| `grant_token_hash` | `VARBINARY(64)` | 下载授权令牌摘要。 |
| `issued_at` | `DATETIME(6)` | 授权签发时间。 |
| `expires_at` | `DATETIME(6)` | 授权过期时间。 |
| `used_at` | `DATETIME(6)` | 首次使用时间。 |
| `revoked_at` | `DATETIME(6)` | 撤销时间。 |
| `status` | `VARCHAR(24)` | `ISSUED`、`USED`、`EXPIRED` 或 `REVOKED`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：项目撤销后立即停止签发新授权；旧授权仅按短有效期自然失效。

## 云端回答反馈

### `answer_feedback`

用户回答评价、模型归因和可撤回共享范围的云端主记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，反馈 ID。 |
| `workspace_id` | `CHAR(36)` | 所属工作空间。 |
| `user_id` | `CHAR(36)` | 评价用户。 |
| `source_device_id` | `CHAR(36)` | 产生回答的设备。 |
| `message_id` | `VARCHAR(128)` | 原设备回答 ID。 |
| `conversation_id` | `VARCHAR(128)` | 原设备会话 ID。 |
| `agent_release_id` | `CHAR(36)` | 实际运行 Agent 发布。 |
| `corpus_revision_id` | `CHAR(36)` | 实际运行语料修订。 |
| `model_mode` | `VARCHAR(32)` | `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`。 |
| `model_provider` | `VARCHAR(96)` | 实际模型供应商标识。 |
| `model_id` | `VARCHAR(128)` | 实际模型版本或部署型号。 |
| `rating` | `VARCHAR(16)` | `UP` 或 `DOWN`。 |
| `shared_reason` | `TEXT` | 用户明确同意共享的原因文本，可为空。 |
| `consent_scope` | `VARCHAR(48)` | `METADATA_ONLY`、`REASON`、`FRAGMENT` 或 `ARTIFACT`。 |
| `status` | `VARCHAR(24)` | `PENDING`、`CONVERTED`、`IGNORED` 或 `REVOKED`。 |
| `last_client_op_id` | `VARCHAR(128)` | 最近一次更新评价的客户端操作。 |
| `version_lock` | `BIGINT UNSIGNED` | 评价与共享范围更新的乐观锁。 |
| `revoked_at` | `DATETIME(6)` | 用户取消共享时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`workspace_id + message_id` 唯一；模型归因三元组必须来自本机记录；取消共享后管理端不可见对应证据。

### `feedback_evidence`

用户明确授权共享的片段、原因或产物证据。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，反馈证据 ID。 |
| `feedback_id` | `CHAR(36)` | 所属反馈。 |
| `evidence_type` | `VARCHAR(32)` | `FRAGMENT`、`REASON`、`FILE` 或 `ARTIFACT`。 |
| `object_blob_id` | `CHAR(36)` | 文件类证据对象。 |
| `excerpt_text` | `TEXT` | 用户确认共享的短片段或原因，可为空。 |
| `locator_json` | `JSON` | 原会话消息、章节或产物定位。 |
| `sha256` | `CHAR(64)` | 证据内容摘要。 |
| `consent_scope` | `VARCHAR(48)` | 本条证据的授权范围。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`REVOKED` 或 `EXPIRED`。 |
| `revoked_at` | `DATETIME(6)` | 证据撤销时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：证据必须逐项授权；撤销时保留最小审计元数据，但立即隐藏正文和对象访问。

### `feedback_review`

管理员审核反馈的可追溯记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，反馈审核 ID。 |
| `feedback_id` | `CHAR(36)` | 待审核反馈。 |
| `reviewer_user_id` | `CHAR(36)` | 审核管理员。 |
| `decision` | `VARCHAR(24)` | `CONVERT`、`IGNORE` 或 `REQUEST_MORE_INFO`。 |
| `previous_status` | `VARCHAR(24)` | 审核前状态。 |
| `new_status` | `VARCHAR(24)` | 审核后状态。 |
| `reason` | `VARCHAR(2000)` | 审核理由和脱敏判断。 |
| `model_attribution_class` | `VARCHAR(32)` | `STANDARD_GATEWAY` 或 `NON_STANDARD_MODEL`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；审核历史不得物理删除。 |

### `feedback_case_conversion`

反馈脱敏后转换为 Benchmark 草稿用例的关联。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，转换记录 ID。 |
| `feedback_id` | `CHAR(36)` | 来源反馈。 |
| `feedback_review_id` | `CHAR(36)` | 审核决定。 |
| `benchmark_case_id` | `CHAR(36)` | 生成或复用的逻辑用例。 |
| `benchmark_case_version_id` | `CHAR(36)` | 生成的具体草稿版本。 |
| `redaction_summary` | `VARCHAR(2000)` | 脱敏项和保留证据说明。 |
| `converted_by` | `CHAR(36)` | 执行转换的管理员。 |
| `status` | `VARCHAR(24)` | `CREATED`、`REUSED`、`FAILED` 或 `REVERTED`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；已转换历史不得物理删除。 |

约束：同一反馈与审核决定只能产生一个有效草稿版本；生成内容仍须经过用例审核。

## 云端 Benchmark 用例与评测集

### `benchmark_case`

Benchmark 逻辑用例的稳定目录，不承载可修改内容。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，逻辑用例 ID。 |
| `case_key` | `VARCHAR(128)` | 跨版本稳定用例键。 |
| `title` | `VARCHAR(512)` | 用例标题。 |
| `current_version_id` | `CHAR(36)` | 当前草稿或最新版本。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`ARCHIVED` 或 `DISABLED`。 |
| `created_by` | `CHAR(36)` | 创建管理员。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有评测引用时不得物理删除。 |

约束：`case_key` 全局唯一；逻辑用例不直接保存输入、预期或评分规则。

### `benchmark_case_version`

用例内容、评分规则和审核状态的不可变版本。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用例版本 ID。 |
| `benchmark_case_id` | `CHAR(36)` | 所属逻辑用例。 |
| `version_no` | `INT UNSIGNED` | 用例内递增版本号。 |
| `kind` | `VARCHAR(16)` | `QA` 或 `TASK`。 |
| `corpus_revision_id` | `CHAR(36)` | 固定的语料修订。 |
| `input_json` | `JSON` | 问题、任务说明和受控参数。 |
| `expectation_json` | `JSON` | 参考要点、引用规则、产物类型和通过条件。 |
| `rubric_json` | `JSON` | 可核查评分规则和硬失败条件。 |
| `content_digest` | `CHAR(64)` | 规范化版本内容摘要。 |
| `review_status` | `VARCHAR(24)` | `DRAFT`、`IN_REVIEW`、`CHANGES_REQUESTED` 或 `APPROVED`。 |
| `version_lock` | `BIGINT UNSIGNED` | 保存草稿和提交审核的乐观锁。 |
| `submitted_at` | `DATETIME(6)` | 提交审核时间。 |
| `approved_at` | `DATETIME(6)` | 审核通过时间。 |
| `locked_at` | `DATETIME(6)` | 内容永久锁定时间。 |
| `created_by` | `CHAR(36)` | 版本创建管理员。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；进入评测集后不得删除。 |

约束：同一用例内 `version_no` 唯一；`APPROVED` 后 `input_json`、`expectation_json`、`rubric_json`、`corpus_revision_id` 和 `content_digest` 不可改变。

### `benchmark_case_source`

用例版本引用的论文证据和定位。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用例来源关联 ID。 |
| `benchmark_case_version_id` | `CHAR(36)` | 所属用例版本。 |
| `paper_source_id` | `CHAR(36)` | 引用的论文来源。 |
| `paper_asset_id` | `CHAR(36)` | 可选图表或附件定位。 |
| `source_role` | `VARCHAR(24)` | `PRIMARY`、`SUPPORTING` 或 `NEGATIVE`。 |
| `locator_json` | `JSON` | 章节、页码、图表号或字符区间。 |
| `required` | `TINYINT(1)` | 是否为回答或产物必须引用的证据。 |
| `license_scope_json` | `JSON` | 该来源在用例中的可展示和可外送范围。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；草稿有效期内可删除。 |

约束：来源必须属于该版本固定语料修订；审核后随版本一起锁定。

### `benchmark_case_review`

用例版本的提交、退回和通过审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用例审核 ID。 |
| `benchmark_case_version_id` | `CHAR(36)` | 被审核版本。 |
| `reviewer_user_id` | `CHAR(36)` | 审核管理员。 |
| `decision` | `VARCHAR(24)` | `APPROVE`、`REQUEST_CHANGES` 或 `WITHDRAW`。 |
| `previous_status` | `VARCHAR(24)` | 审核前状态。 |
| `new_status` | `VARCHAR(24)` | 审核后状态。 |
| `reason` | `VARCHAR(2000)` | 必填的退回或通过理由。 |
| `content_digest` | `CHAR(64)` | 审核时冻结的内容摘要。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；审核历史不得物理删除。 |

### `benchmark_suite`

Benchmark 评测集稳定目录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，评测集 ID。 |
| `suite_key` | `VARCHAR(128)` | 跨版本稳定评测集键。 |
| `name` | `VARCHAR(256)` | 评测集名称。 |
| `description` | `VARCHAR(2000)` | 范围和适用说明。 |
| `current_version_id` | `CHAR(36)` | 当前发布版本。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`ARCHIVED` 或 `DISABLED`。 |
| `created_by` | `CHAR(36)` | 创建管理员。 |
| `version_lock` | `BIGINT UNSIGNED` | 评测集元数据乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有历史版本时不得物理删除。 |

约束：`suite_key` 全局唯一。

### `benchmark_suite_version`

发布后永久冻结的评测集版本。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，评测集版本 ID。 |
| `benchmark_suite_id` | `CHAR(36)` | 所属评测集。 |
| `version_no` | `INT UNSIGNED` | 评测集内递增版本号。 |
| `purpose` | `VARCHAR(24)` | `REGRESSION`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `corpus_revision_id` | `CHAR(36)` | 整个版本固定的语料修订。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`PUBLISHED`、`RETIRED` 或 `INVALIDATED`。 |
| `case_count` | `INT UNSIGNED` | 冻结成员数。 |
| `manifest_json` | `JSON` | 有序成员、能力要求和兼容约束快照。 |
| `manifest_sha256` | `CHAR(64)` | 冻结清单摘要。 |
| `published_by` | `CHAR(36)` | 发布管理员。 |
| `published_at` | `DATETIME(6)` | 发布时间。 |
| `retired_at` | `DATETIME(6)` | 停止新运行使用的时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；被运行引用后不得删除。 |

约束：同一评测集内 `version_no` 唯一；发布必须非空、成员不重复、全部 `APPROVED` 且同属一个语料修订。

### `benchmark_suite_case`

评测集版本内的有序用例成员。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，评测集成员 ID。 |
| `benchmark_suite_version_id` | `CHAR(36)` | 所属评测集版本。 |
| `benchmark_case_version_id` | `CHAR(36)` | 固定的用例版本。 |
| `order_index` | `INT UNSIGNED` | 运行执行顺序。 |
| `weight` | `DECIMAL(8,4)` | 汇总权重，首期默认相同。 |
| `required` | `TINYINT(1)` | 是否计入首期覆盖率和通过率分母。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；评测集发布后不得删除。 |

约束：同一评测集版本内用例版本和顺序序号均唯一。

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
| `benchmark_suite_version_id` | `CHAR(36)` | 固定评测集版本。 |
| `corpus_revision_id` | `CHAR(36)` | 运行时核对的语料修订。 |
| `run_purpose` | `VARCHAR(24)` | `REGRESSION`、`RSI_TRAIN`、`RSI_VAL` 或 `RSI_TEST`。 |
| `experiment_id` | `CHAR(36)` | 可选所属 RSI 实验。 |
| `frozen_manifest_json` | `JSON` | Agent、镜像、模型、语料、用例、评分、执行器和权限冻结清单。 |
| `condition_group_key` | `CHAR(64)` | 可比性条件组键。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`FAILED`、`CANCELLING` 或 `CANCELLED`。 |
| `current_attempt_no` | `INT UNSIGNED` | 当前执行代次。 |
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

执行器领取运行后的一次执行代次。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，执行尝试 ID。 |
| `benchmark_run_id` | `CHAR(36)` | 所属运行。 |
| `attempt_no` | `INT UNSIGNED` | 运行内递增尝试号。 |
| `epoch` | `BIGINT UNSIGNED` | 与运行当前纪元对应的保护值。 |
| `worker_id` | `CHAR(36)` | 领取执行器。 |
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

运行、执行尝试和用例版本唯一的逐例判定。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，逐例结果 ID。 |
| `benchmark_run_id` | `CHAR(36)` | 所属运行。 |
| `benchmark_run_attempt_id` | `CHAR(36)` | 产生结果的执行尝试。 |
| `benchmark_case_version_id` | `CHAR(36)` | 固定用例版本。 |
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
| `reviewed` | `TINYINT(1)` | 是否发生人工复核。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；结果历史不得物理删除。 |

约束：`benchmark_run_id + benchmark_case_version_id + benchmark_run_attempt_id` 唯一；过期代次结果不得设为当前结果。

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

### `benchmark_result_review`

待复核逐例结果的人工判定与锁定记录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，结果复核 ID。 |
| `benchmark_case_result_id` | `CHAR(36)` | 被复核结果。 |
| `reviewer_user_id` | `CHAR(36)` | 复核管理员。 |
| `previous_verdict` | `VARCHAR(24)` | 复核前判定。 |
| `new_verdict` | `VARCHAR(24)` | `PASSED` 或 `FAILED`。 |
| `reason` | `VARCHAR(2000)` | 必填复核理由。 |
| `reviewed_at` | `DATETIME(6)` | 复核提交时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；复核历史不得物理删除。 |

约束：只允许复核当前为 `PENDING_REVIEW` 的结果；提交后永久锁定。

### `benchmark_baseline`

指定 Agent 与评测集版本当前使用的基线运行。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，基线记录 ID。 |
| `agent_registration_id` | `CHAR(36)` | 基线对应 Agent。 |
| `benchmark_suite_version_id` | `CHAR(36)` | 基线对应评测集版本。 |
| `benchmark_run_id` | `CHAR(36)` | 被指定的已完成运行。 |
| `is_active` | `TINYINT(1)` | 是否为当前基线。 |
| `set_by` | `CHAR(36)` | 指定管理员。 |
| `set_at` | `DATETIME(6)` | 指定时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 基线切换乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；历史切换记录保留。 |

约束：同一 `agent_registration_id + benchmark_suite_version_id` 只允许一个有效基线；基线运行必须 `COMPLETED` 且匹配 Agent 与评测集。

### `benchmark_comparison_snapshot`

两个已完运行的可复现对照汇总和历史差异计数。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，对照快照 ID。 |
| `baseline_run_id` | `CHAR(36)` | 基线一侧运行。 |
| `candidate_run_id` | `CHAR(36)` | 候选一侧运行。 |
| `comparable` | `TINYINT(1)` | 五项可比性守卫是否全部通过。 |
| `condition_diff_json` | `JSON` | 评测集、语料、评分、执行条件和可判定集合差异。 |
| `diff_counts_json` | `JSON` | 改善、退化、持平和不可比总数。 |
| `metric_delta_json` | `JSON` | 可比时保存通过率和覆盖率变化。 |
| `snapshot_sha256` | `CHAR(64)` | 对照数据摘要。 |
| `generated_by` | `CHAR(36)` | 请求管理员。 |
| `generated_at` | `DATETIME(6)` | 快照生成时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一对运行只保留一个有效快照；不可比运行不得输出汇总涨跌结论。

## 云端 RSI 实验与候选采用

### `rsi_experiment`

一场训练、验证和独立测试严格隔离的 RSI 实验。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，实验 ID。 |
| `experiment_key` | `VARCHAR(128)` | 对外稳定实验标识。 |
| `agent_registration_id` | `CHAR(36)` | 被优化 Agent。 |
| `baseline_release_id` | `CHAR(36)` | 实验初始正式发布。 |
| `train_suite_version_id` | `CHAR(36)` | 固定训练集版本。 |
| `validation_suite_version_id` | `CHAR(36)` | 固定验证集版本。 |
| `independent_test_suite_version_id` | `CHAR(36)` | 固定独立测试集版本。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`INDEPENDENT_TESTING`、`COMPLETED`、`COMPLETED_INCOMPLETE_TEST`、`BUDGET_EXHAUSTED`、`CANCELLING`、`CANCELLED` 或 `FAILED`。 |
| `target_scope_json` | `JSON` | 允许修改的 Prompt 和 Skill 路径范围。 |
| `regression_policy_json` | `JSON` | 可比、覆盖率不降、零退化和严格提升守卫。 |
| `budget_json` | `JSON` | 轮次、评测次数、时间和 Token 预算。 |
| `reserved_test_budget_json` | `JSON` | 为独立测试硬预留的资源。 |
| `spent_budget_json` | `JSON` | 已消耗资源汇总。 |
| `current_round_no` | `INT UNSIGNED` | 当前轮次。 |
| `final_candidate_id` | `CHAR(36)` | 最终候选。 |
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

约束：`experiment_key` 唯一；三个评测集用途必须分别匹配且逻辑 `case_id` 互斥；三个集合各自固定语料修订。

### `rsi_round`

实验内的父版本、候选生成、训练和验证一轮闭环。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，轮次 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `round_no` | `INT UNSIGNED` | 轮次序号。 |
| `parent_candidate_id` | `CHAR(36)` | 本轮起始候选。 |
| `proposed_candidate_id` | `CHAR(36)` | 本轮新候选。 |
| `train_run_id` | `CHAR(36)` | 训练集运行。 |
| `validation_baseline_run_id` | `CHAR(36)` | 验证集父版本运行。 |
| `validation_candidate_run_id` | `CHAR(36)` | 验证集候选运行。 |
| `memory_version_id` | `CHAR(36)` | 本轮使用的 Memory 快照。 |
| `reflection_version_id` | `CHAR(36)` | 本轮使用的 Reflection 快照。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`PROPOSING`、`TRAINING`、`VALIDATING`、`SELECTED`、`REJECTED` 或 `FAILED`。 |
| `actual_model_json` | `JSON` | 优化、被测和评审实际模型归因。 |
| `env_diff_json` | `JSON` | 云端与客户端 OS、模型和 profile 差异。 |
| `spent_budget_json` | `JSON` | 本轮消耗资源。 |
| `started_at` | `DATETIME(6)` | 本轮开始时间。 |
| `finished_at` | `DATETIME(6)` | 本轮结束时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；历史轮次不得物理删除。 |

约束：同一实验内 `round_no` 唯一；每轮必须保存父版本、候选、Diff、证据和选择理由。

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
| `status` | `VARCHAR(24)` | `DRAFT`、`VALIDATED`、`REJECTED`、`PROMOTED` 或 `ADOPTED`。 |
| `validation_summary_json` | `JSON` | Target、路径、Bundle 和依赖校验结果。 |
| `created_by` | `VARCHAR(32)` | `PROPOSER` 或 `ADMIN`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有运行证据后不得物理删除。 |

约束：候选只能由所属实验的授权执行器读取；`candidate_key` 在实验内唯一。

### `candidate_change`

候选中逐文件、逐路径的允许变更及校验结果。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，候选变更 ID。 |
| `agent_candidate_id` | `CHAR(36)` | 所属候选。 |
| `change_type` | `VARCHAR(24)` | `PROMPT` 或 `SKILL`。 |
| `path` | `VARCHAR(1024)` | 发布包内相对路径。 |
| `operation` | `VARCHAR(16)` | `CREATE`、`MODIFY` 或 `DELETE`。 |
| `before_sha256` | `CHAR(64)` | 变更前摘要，可为空。 |
| `after_sha256` | `CHAR(64)` | 变更后摘要，可为空。 |
| `patch_object_id` | `CHAR(36)` | 单文件差异对象。 |
| `within_target_scope` | `TINYINT(1)` | 是否命中 Target 白名单。 |
| `policy_result` | `VARCHAR(24)` | `ALLOWED`、`DENIED` 或 `INVALID`。 |
| `policy_reason` | `VARCHAR(1000)` | 路径或内容校验理由。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：每次变更必须落在实验目标范围；工具、权限、加载配置和依赖锁不得被候选修改。

### `rsi_memory_version`

仅由授权训练证据提炼的版本化 Memory 快照。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Memory 版本 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `version_no` | `INT UNSIGNED` | 实验内版本号。 |
| `parent_memory_version_id` | `CHAR(36)` | 上一版本。 |
| `content_object_id` | `CHAR(36)` | 版本化文本快照对象。 |
| `content_sha256` | `CHAR(64)` | Memory 内容摘要。 |
| `source_train_run_id` | `CHAR(36)` | 提炼所用训练运行。 |
| `source_evidence_ids_json` | `JSON` | 授权训练证据 ID 列表。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`SUPERSEDED` 或 `INVALIDATED`。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：只能读取 `RSI_TRAIN` 证据；不得引用验证集或独立测试原文、样本和评分细节。

### `rsi_reflection_version`

优化器自身许可资源的版本化 Reflection 快照。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Reflection 版本 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `version_no` | `INT UNSIGNED` | 实验内版本号。 |
| `parent_reflection_version_id` | `CHAR(36)` | 上一版本。 |
| `resource_path` | `VARCHAR(1024)` | 被修订的优化器资源路径。 |
| `content_object_id` | `CHAR(36)` | 版本化内容对象。 |
| `content_sha256` | `CHAR(64)` | 内容摘要。 |
| `source_train_run_id` | `CHAR(36)` | 提炼所用训练运行。 |
| `status` | `VARCHAR(24)` | `DRAFT`、`ACTIVE`、`SUPERSEDED` 或 `INVALIDATED`。 |
| `activated_at` | `DATETIME(6)` | 生效时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：Reflection 只修改优化器许可资源，不得修改被测 Agent Bundle、工具、权限或加载配置。

### `rsi_validation_run`

候选在固定验证集上的可比性、证入门槛和父版本对照。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，验证记录 ID。 |
| `rsi_round_id` | `CHAR(36)` | 所属轮次。 |
| `parent_candidate_id` | `CHAR(36)` | 父候选。 |
| `candidate_id` | `CHAR(36)` | 待选候选。 |
| `parent_run_id` | `CHAR(36)` | 父版本验证运行。 |
| `candidate_run_id` | `CHAR(36)` | 候选验证运行。 |
| `benchmark_suite_version_id` | `CHAR(36)` | 固定验证集版本。 |
| `comparable` | `TINYINT(1)` | 五项可比性守卫是否通过。 |
| `coverage_not_decreased` | `TINYINT(1)` | 可判定覆盖率是否不下降。 |
| `zero_original_regression` | `TINYINT(1)` | 原通过题是否零退化。 |
| `pass_rate_strictly_improved` | `TINYINT(1)` | 通过率是否严格提高。 |
| `eligible_for_promotion` | `TINYINT(1)` | 四项是否全部满足。 |
| `metric_delta_json` | `JSON` | 通过率、覆盖率和可判定集合变化。 |
| `diff_summary_json` | `JSON` | 改善、退化、持平和不可比数量。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：同一轮次与候选只保留一个有效验证结论；验证集内部必须使用同一语料修订。

### `rsi_selector_decision`

Selector 对候选是否进入下一轮的完整判定。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，Selector 决定 ID。 |
| `rsi_round_id` | `CHAR(36)` | 所属轮次。 |
| `rsi_validation_run_id` | `CHAR(36)` | 验证证据。 |
| `parent_candidate_id` | `CHAR(36)` | 父版本。 |
| `candidate_id` | `CHAR(36)` | 候选。 |
| `promoted` | `TINYINT(1)` | 是否成为下一轮父版本。 |
| `selector_version` | `VARCHAR(64)` | Selector 实现版本。 |
| `selector_reason` | `VARCHAR(4000)` | 四项门槛逐条判定理由。 |
| `decision_json` | `JSON` | 机器可读的决定与指标快照。 |
| `decided_at` | `DATETIME(6)` | 决定时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：决定必须引用可比验证记录；持平、退化、不可比或无有效改动时不得晋级。

### `rsi_independent_test`

最终候选与初始基线在硬预留独立测试预算下的盲测对照。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，独立测试 ID。 |
| `rsi_experiment_id` | `CHAR(36)` | 所属实验。 |
| `benchmark_suite_version_id` | `CHAR(36)` | 固定独立测试集版本。 |
| `baseline_release_id` | `CHAR(36)` | 初始基线发布。 |
| `final_candidate_id` | `CHAR(36)` | 最终候选。 |
| `baseline_run_id` | `CHAR(36)` | 基线独立测试运行。 |
| `candidate_run_id` | `CHAR(36)` | 最终候选独立测试运行。 |
| `status` | `VARCHAR(32)` | `QUEUED`、`RUNNING`、`COMPLETED`、`INCOMPLETE`、`FAILED` 或 `CANCELLED`。 |
| `comparable` | `TINYINT(1)` | 独立测试内部是否可比。 |
| `metric_summary_json` | `JSON` | 两侧通过率、覆盖率和可判定集合。 |
| `reserved_budget_used_json` | `JSON` | 测试预算实际使用情况。 |
| `conclusion` | `VARCHAR(4000)` | 独立测试结论和未完成范围。 |
| `started_at` | `DATETIME(6)` | 开始时间。 |
| `finished_at` | `DATETIME(6)` | 结束时间。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；测试历史不得物理删除。 |

约束：独立测试只允许实验执行器和授权管理员读取；中断时保留已产生结果并标记不完整。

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

## 云端模型网关目录、配额与用量

### `model_catalog`

平台允许转发的标准模型目录。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，模型目录 ID。 |
| `model_key` | `VARCHAR(96)` | 平台稳定模型键。 |
| `model_provider` | `VARCHAR(96)` | 供应商标识。 |
| `model_id` | `VARCHAR(128)` | 实际部署型号。 |
| `model_mode` | `VARCHAR(32)` | 固定为 `PLATFORM_GATEWAY`。 |
| `modalities_json` | `JSON` | 支持的输入输出模态。 |
| `context_window_tokens` | `INT UNSIGNED` | 最大上下文 Token 数。 |
| `generation_limits_json` | `JSON` | 温度、最大输出等允许参数范围。 |
| `routing_policy_json` | `JSON` | 上游路由、超时和熔断策略，不包含任意用户 URL。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DISABLED` 或 `RETIRED`。 |
| `effective_from` | `DATETIME(6)` | 生效时间。 |
| `effective_until` | `DATETIME(6)` | 失效时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 模型配置乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有历史用量时不得物理删除。 |

约束：`model_key + model_provider + model_id` 唯一；只允许清单内目标，不接受调用方提供上游地址。

### `model_quota_policy`

用户与后台执行器分开核算的模型配额策略。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，配额策略 ID。 |
| `policy_key` | `VARCHAR(128)` | 策略稳定标识。 |
| `principal_type` | `VARCHAR(24)` | `USER` 或 `WORKER`。 |
| `principal_scope_id` | `VARCHAR(128)` | 用户 ID、执行器 ID 或分组 ID。 |
| `model_catalog_id` | `CHAR(36)` | 可选模型级策略；为空时适用于全部允许模型。 |
| `period_type` | `VARCHAR(24)` | `DAILY`、`MONTHLY` 或 `EXPERIMENT`。 |
| `period_timezone` | `VARCHAR(64)` | 计费周期使用的时区。 |
| `max_input_tokens` | `BIGINT UNSIGNED` | 周期输入 Token 上限。 |
| `max_output_tokens` | `BIGINT UNSIGNED` | 周期输出 Token 上限。 |
| `max_requests` | `BIGINT UNSIGNED` | 周期请求次数上限。 |
| `max_concurrency` | `INT UNSIGNED` | 最大并发请求数。 |
| `status` | `VARCHAR(24)` | `ACTIVE`、`DISABLED` 或 `SUPERSEDED`。 |
| `effective_from` | `DATETIME(6)` | 生效时间。 |
| `effective_until` | `DATETIME(6)` | 失效时间。 |
| `version_lock` | `BIGINT UNSIGNED` | 策略修改乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有历史周期引用时不得物理删除。 |

约束：同一主体、模型和周期只保留一个有效策略；用户与执行器配额不得互相占用。

### `model_quota_usage`

按主体、周期和模型聚合的配额用量事实表。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，配额用量 ID。 |
| `principal_type` | `VARCHAR(24)` | `USER` 或 `WORKER`。 |
| `principal_id` | `VARCHAR(128)` | 用户或执行器 ID。 |
| `model_catalog_id` | `CHAR(36)` | 实际模型。 |
| `period_key` | `VARCHAR(32)` | 规范化计费周期键。 |
| `policy_id` | `CHAR(36)` | 本周期应用策略。 |
| `input_tokens` | `BIGINT UNSIGNED` | 累计输入 Token。 |
| `output_tokens` | `BIGINT UNSIGNED` | 累计输出 Token。 |
| `cached_input_tokens` | `BIGINT UNSIGNED` | 累计缓存命中输入 Token。 |
| `request_count` | `BIGINT UNSIGNED` | 累计请求次数。 |
| `failed_request_count` | `BIGINT UNSIGNED` | 累计失败请求次数。 |
| `last_request_at` | `DATETIME(6)` | 最近一次记账时间。 |
| `status` | `VARCHAR(24)` | `OPEN`、`LIMIT_EXCEEDED` 或 `CLOSED`。 |
| `version_lock` | `BIGINT UNSIGNED` | 并发记账乐观锁。 |
| `created_at` | `DATETIME(6)` | 创建时间，UTC。 |
| `updated_at` | `DATETIME(6)` | 最近更新时间，UTC。 |
| `deleted_at` | `DATETIME(6)` | 软删除时间；有效记录为 `NULL`。 |

约束：`principal_type + principal_id + model_catalog_id + period_key` 唯一；本表严禁增加 Prompt、消息或回答正文字段。

### `model_usage_event`

**流水表例外。** 单次模型调用的计量和结算事件。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `CHAR(36)` | 主键，用量事件 ID。 |
| `created_at` | `DATETIME(6)` | 调用记账时间，UTC。 |
| `event_key` | `VARCHAR(128)` | 网关内部幂等事件键。 |
| `request_id` | `VARCHAR(128)` | 请求关联 ID。 |
| `principal_type` | `VARCHAR(24)` | `USER` 或 `WORKER`。 |
| `principal_id` | `VARCHAR(128)` | 用户或执行器 ID。 |
| `workspace_id` | `CHAR(36)` | 相关工作空间，可为空。 |
| `device_id` | `CHAR(36)` | 相关设备，可为空。 |
| `model_catalog_id` | `CHAR(36)` | 实际模型。 |
| `model_mode` | `VARCHAR(32)` | 固定为 `PLATFORM_GATEWAY`。 |
| `period_key` | `VARCHAR(32)` | 记账周期键。 |
| `input_tokens` | `BIGINT UNSIGNED` | 本次输入 Token。 |
| `output_tokens` | `BIGINT UNSIGNED` | 本次输出 Token。 |
| `cached_input_tokens` | `BIGINT UNSIGNED` | 本次缓存输入 Token。 |
| `streaming` | `TINYINT(1)` | 是否为流式请求。 |
| `client_disconnected` | `TINYINT(1)` | 客户端是否中途断开。 |
| `upstream_completed` | `TINYINT(1)` | 上游是否完整结束。 |
| `latency_ms` | `BIGINT UNSIGNED` | 网关附加耗时或总耗时，按实现固定口径。 |
| `result_status` | `VARCHAR(24)` | `SUCCEEDED`、`UPSTREAM_ERROR`、`CLIENT_ABORTED` 或 `QUOTA_EXCEEDED`。 |
| `error_code` | `VARCHAR(96)` | 脱敏错误码。 |

约束：`event_key` 唯一且只追加；只记 Token、耗时与状态，严禁记录请求或响应正文。

## 设备端 SQLite

### `local_workspace_meta`

单个账户与设备隔离数据库的工作空间元数据。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地记录 UUID。 |
| `workspace_id` | `TEXT` | 云端工作空间 ID。 |
| `account_id` | `TEXT` | 本机应用账户 ID。 |
| `device_id` | `TEXT` | 设备 ID。 |
| `schema_version` | `INTEGER` | 当前业务库迁移版本。 |
| `database_generation` | `INTEGER` | 账户数据库代次，用于迁移和恢复核对。 |
| `imported_total_bytes` | `INTEGER` | 当前工作空间导入文件总字节数。 |
| `model_mode` | `TEXT` | 默认 `PLATFORM_GATEWAY`、`LOCAL_ENDPOINT` 或 `BYOK`。 |
| `last_backup_at` | `TEXT` | 最近一致备份时间，ISO 8601 UTC。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：数据库按 `(account_id, device_id)` 物理隔离；一个数据库可登记一个当前工作空间。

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
| `endpoint_ref` | `TEXT` | 本机受控 endpoint 引用；BYOK 可直接保存白名单地址。 |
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
| `id` | `TEXT` | 主键，会话 ID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `agent_key` | `TEXT` | 会话使用的 Agent。 |
| `agent_release_id` | `TEXT` | 创建时冻结的 Agent 发布。 |
| `corpus_id` | `TEXT` | 冻结知识库。 |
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

约束：`dsh_session_id + dsh_home_ref` 唯一；完整消息事件由本机 DSH 会话目录保存。

### `local_message_meta`

消息的业务索引、实际运行版本和模型归因。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，消息元数据 ID。 |
| `message_id` | `TEXT` | 本机消息稳定标识。 |
| `conversation_id` | `TEXT` | 所属会话。 |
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

本机导入文件的元数据与账户内相对位置。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，文件记录 ID。 |
| `file_id` | `TEXT` | 对外稳定文件 ID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `display_name` | `TEXT` | 用户可见文件名。 |
| `mime_type` | `TEXT` | 识别后的媒体类型。 |
| `size_bytes` | `INTEGER` | 文件字节数。 |
| `sha256` | `TEXT` | 文件内容摘要。 |
| `storage_rel_path` | `TEXT` | 账户工作目录内相对路径，仅内部使用。 |
| `source_type` | `TEXT` | `USER_IMPORT` 或 `TASK_ARTIFACT`。 |
| `parse_status` | `TEXT` | `PENDING`、`VALIDATED`、`REJECTED` 或 `FAILED`。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`file_id` 唯一；导入总量不超过 500 MB；对外响应不得泄露 `storage_rel_path`。

### `local_job`

本机异步任务主记录和幂等状态。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，任务 ID。 |
| `job_id` | `TEXT` | 对外稳定任务 ID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `conversation_id` | `TEXT` | 相关会话，可为空。 |
| `operation` | `TEXT` | 本机业务操作码。 |
| `task_type` | `TEXT` | `QA`、`READING_CARD`、`LITERATURE_COMPARISON`、`PAPER_DRAFT` 或扩展任务类型。 |
| `idempotency_key` | `TEXT` | 客户端幂等键。 |
| `request_digest` | `TEXT` | 规范化请求摘要。 |
| `request_json` | `TEXT` | 本机任务参数 JSON，不上传完整内容。 |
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

约束：`workspace_id + operation + idempotency_key` 唯一；终态不得被迟到事件覆盖。

### `local_job_input`

任务冻结的输入文件、论文片段和参数引用。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，任务输入 ID。 |
| `job_id` | `TEXT` | 所属任务。 |
| `input_type` | `TEXT` | `FILE`、`PAPER_SECTION`、`PAPER_ASSET` 或 `CONVERSATION_MESSAGE`。 |
| `local_file_id` | `TEXT` | 输入文件。 |
| `paper_source_id` | `TEXT` | 输入论文。 |
| `paper_section_id` | `TEXT` | 输入章节。 |
| `paper_asset_id` | `TEXT` | 输入图表资产。 |
| `corpus_revision_id` | `TEXT` | 输入所属语料修订。 |
| `locator_json` | `TEXT` | 输入定位 JSON。 |
| `input_order` | `INTEGER` | 组合输入顺序。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：文件输入必须属于当前工作空间；语料输入必须属于任务冻结修订和允许外送范围。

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
| `artifact_ids_json` | `TEXT` | 本次事件涉及的产物 ID JSON。 |
| `detail_json` | `TEXT` | 脱敏进度或错误细节 JSON。 |

约束：`job_id + event_seq` 唯一且只追加；补读从客户端最后序号继续。

### `local_artifact`

本机任务生成的产物元数据。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，产物记录 ID。 |
| `artifact_id` | `TEXT` | 对外稳定产物 ID。 |
| `job_id` | `TEXT` | 产生任务。 |
| `artifact_type` | `TEXT` | `MARKDOWN`、`CSV`、`LATEX`、`PDF` 或 `OTHER`。 |
| `display_name` | `TEXT` | 用户可见名称。 |
| `mime_type` | `TEXT` | 媒体类型。 |
| `size_bytes` | `INTEGER` | 产物字节数。 |
| `sha256` | `TEXT` | 产物内容摘要。 |
| `storage_rel_path` | `TEXT` | 工作空间内相对路径，仅内部使用。 |
| `status` | `TEXT` | `READY`、`REJECTED`、`DELETED` 或 `EXPIRED`。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`artifact_id` 唯一；原子提交前必须完成路径、类型、大小和摘要校验。

### `local_outbox`

账户隔离的持久化同步队列。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，Outbox 记录 ID。 |
| `client_op_id` | `TEXT` | 客户端操作 UUID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `device_id` | `TEXT` | 当前设备。 |
| `op_type` | `TEXT` | `SYNC_ITEM`、`REVOKE` 或 `FEEDBACK`。 |
| `resource_type` | `TEXT` | 目标业务资源类型。 |
| `resource_id` | `TEXT` | 目标资源 ID。 |
| `expected_version` | `INTEGER` | 客户端预期云端版本。 |
| `payload_json` | `TEXT` | 经用户确认的待发送字段或对象摘要。 |
| `payload_digest` | `TEXT` | 规范化载荷摘要。 |
| `status` | `TEXT` | `PENDING`、`SYNCING`、`SYNCED`、`CONFLICT`、`REJECTED` 或 `REVOKED`。 |
| `retry_count` | `INTEGER` | 已重试次数。 |
| `next_attempt_at` | `TEXT` | 下次退避重试时间。 |
| `last_error_code` | `TEXT` | 最近同步错误码。 |
| `last_error_detail` | `TEXT` | 脱敏错误说明。 |
| `synced_at` | `TEXT` | 云端确认时间。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`client_op_id` 唯一；必须先提交本表再发起云端请求；切换账户不得复用待发送记录。

### `local_sync_cursor`

本设备对工作空间云端同步事件的补读边界。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，游标记录 ID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `device_id` | `TEXT` | 本设备。 |
| `last_event_seq` | `INTEGER` | 最近成功处理事件序号。 |
| `last_pull_at` | `TEXT` | 最近读取时间。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：工作空间与设备组合唯一；游标只能单调前进。

### `local_snapshot_cache`

已下载并校验的只读语料快照缓存。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，缓存记录 ID。 |
| `corpus_id` | `TEXT` | 知识库 ID。 |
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
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `device_id` | `TEXT` | 绑定设备。 |
| `agent_release_id` | `TEXT` | 绑定发布。 |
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

约束：`lease_id` 唯一；本地时钟回拨超过 5 分钟时必须强制联网刷新。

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

### `local_upload_staging`

本机待上传对象的暂存、摘要和过期状态。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，暂存记录 ID。 |
| `outbox_id` | `TEXT` | 对应 Outbox 操作。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `upload_id` | `TEXT` | 云端上传会话 ID。 |
| `object_type` | `TEXT` | `SYNC_FILE` 或 `FEEDBACK_EVIDENCE`。 |
| `sha256` | `TEXT` | 文件摘要。 |
| `size_bytes` | `INTEGER` | 文件大小。 |
| `staging_rel_path` | `TEXT` | 本机暂存相对路径。 |
| `status` | `TEXT` | `PREPARED`、`UPLOADING`、`UPLOADED`、`CONFIRMED`、`EXPIRED` 或 `FAILED`。 |
| `expires_at` | `TEXT` | 暂存过期时间。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`outbox_id` 唯一；上传前核对摘要与大小，确认后清理暂存。

### `local_idempotency`

本机任务、工具调用和本机写操作的幂等账本。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地幂等记录 ID。 |
| `scope_id` | `TEXT` | 工作空间、会话或任务作用域。 |
| `operation` | `TEXT` | 稳定业务操作码。 |
| `idempotency_key` | `TEXT` | 客户端幂等键。 |
| `request_digest` | `TEXT` | 规范化请求摘要。 |
| `status` | `TEXT` | `IN_PROGRESS`、`SUCCEEDED`、`CONFLICT` 或 `FAILED`。 |
| `resource_type` | `TEXT` | 首次产生资源类型。 |
| `resource_id` | `TEXT` | 首次产生资源 ID。 |
| `response_json` | `TEXT` | 可重放的脱敏响应元数据。 |
| `expires_at` | `TEXT` | 幂等窗口结束时间。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：`scope_id + operation + idempotency_key` 唯一；同键异内容不得重跑任务。

### `local_feedback`

本机评价草稿和最近一次同步状态。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本地反馈 ID。 |
| `workspace_id` | `TEXT` | 所属工作空间。 |
| `message_id` | `TEXT` | 被评价回答。 |
| `agent_release_id` | `TEXT` | 回答实际发布。 |
| `corpus_revision_id` | `TEXT` | 回答实际语料修订。 |
| `model_mode` | `TEXT` | 实际模型模式。 |
| `model_provider` | `TEXT` | 实际供应商标识。 |
| `model_id` | `TEXT` | 实际模型型号。 |
| `rating` | `TEXT` | `UP` 或 `DOWN`。 |
| `shared_reason` | `TEXT` | 用户确认共享的原因，可为空。 |
| `consent_scope` | `TEXT` | `METADATA_ONLY`、`REASON`、`FRAGMENT` 或 `ARTIFACT`。 |
| `status` | `TEXT` | `DRAFT`、`QUEUED`、`SYNCED`、`REVOKED` 或 `FAILED`。 |
| `last_client_op_id` | `TEXT` | 最近同步操作标识。 |
| `version_lock` | `INTEGER` | 本地评价乐观锁。 |
| `created_at` | `TEXT` | 创建时间，ISO 8601 UTC。 |
| `updated_at` | `TEXT` | 最近更新时间，ISO 8601 UTC。 |
| `deleted_at` | `TEXT` | 软删除时间；有效记录为 `NULL`。 |

约束：工作空间与消息组合唯一；归因三元组取自 `local_message_meta`，不接受 UI 任意覆盖。

### `local_operation_event`

**流水表例外。** 本机敏感操作、账户切换、缓存清理和 Lease 校验审计。

| 字段 | 类型 | comment |
| --- | --- | --- |
| `id` | `TEXT` | 主键，本机审计事件 ID。 |
| `created_at` | `TEXT` | 事件时间，ISO 8601 UTC。 |
| `workspace_id` | `TEXT` | 相关工作空间，可为空。 |
| `actor_type` | `TEXT` | `USER`、`HOST`、`JOB_RUNNER` 或 `SYSTEM`。 |
| `actor_id` | `TEXT` | 本机操作者 ID。 |
| `action` | `TEXT` | 稳定操作码。 |
| `resource_type` | `TEXT` | 相关资源类型。 |
| `resource_id` | `TEXT` | 相关资源 ID。 |
| `result` | `TEXT` | `SUCCEEDED`、`REJECTED` 或 `FAILED`。 |
| `reason_code` | `TEXT` | 原因码。 |
| `detail_json` | `TEXT` | 脱敏审计详情 JSON，不含正文、路径明文或凭据。 |

约束：只追加；日志与界面不得泄露私有正文、物理路径或 Key。
