# Research · R07 平台后端基础

## Decision: 采用 Spring JDBC + 显式 SQL，不引入 JPA 自动 DDL

- 理由：数据库设计明确禁止物理外键，并要求显式控制快照、软删除和索引；JDBC 能保证 schema 由 `db/schema/` 单一来源管理，避免 JPA 隐式建表或级联。
- 备选：JPA/Hibernate 会引入实体关系映射和隐式 DDL 风险；MyBatis 增加 XML/映射维护成本，当前切片数据访问简单。

## Decision: Flyway 读取打包后的 `db/schema` 资源

- 理由：仓库根 `db/schema/` 是编号 SQL 的权威位置，Maven 资源配置将其打入平台应用 classpath，Flyway 只读取这一份 SQL，避免复制两份。
- 备选：在 `platform-app/src/main/resources/db/migration/` 再放一份会造成漂移。

## Decision: ES384 验签使用 P1363 格式 + RFC 8785 规范化

- 理由：接口契约规定签名是 `r||s` 96 字节无填充 Base64url，Java 21 的 `SHA384withECDSAinP1363Format` 可直接验证；RFC 8785 规范化保证平台和客户端输入字节一致。
- 备选：ASN.1 DER 需要在签发端额外转换，不符合已定契约；不验签只登记会伪造发布。

## Decision: 管理权限先提供可替换的 `AdminAuthorizer`

- 理由：R07 不负责完整登录/CSRF/设备绑定；先用统一授权接口拦截 `/api/v1/admin/**`，默认拒绝未认证请求，测试可通过明确配置的本地身份头验证 401/403。
- 备选：直接引入 Spring Security 内存用户会与 R08 的会话/CSRF/设备契约冲突，且扩大当前切片范围。

## Decision: H2 MySQL 模式做自动化 SQL/接口回归，真实 MySQL 留待 Compose 验收

- 理由：当前环境没有 MySQL 服务，H2 可在 CI 快速验证 12 张表、无物理外键和接口行为；MySQL 8.4 的类型、索引和迁移兼容性需要在真实库上另行验证。
