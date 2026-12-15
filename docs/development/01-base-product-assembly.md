# BASE 产品系统组装与模块接入

## 目的与边界

本指南适用于从 BASE 快照组装可独立构建、部署的产品系统。BASE 提供认证、用户、权限、菜单、布局和公共组件，产品保存自己的业务代码、数据库和运行配置。产品以本地 Maven reactor 和前端扩展 manifest 组合依赖，不假定 BASE 已发布为 Maven/NPM 公共包。

示例中的 `newsys` 代表实际产品编码。部署边界是产品独立的服务端口、MySQL、Redis、存储卷和凭据。不要依赖另一个产品的数据库或 Redis，也不要将产品启动器建立在 BASE 可执行 app 上。

## 目录与版本基线

建议保留 BASE 后端和前端快照，并与产品代码并列：

```text
NEWSYS/
├── base-backend/                 # BASE 模块快照
├── base-front/                   # BASE 前端快照
├── newsys-backend/               # 产品 reactor、业务、迁移、启动器
├── newsys-front/                 # 产品页面、API、manifest、store
├── compose.yaml
└── docs/
```

组装前记录 BASE 后端 commit、BASE 前端 commit、产品源版本、JDK/Node/package manager、数据库版本和配置来源。替换快照前检查 BASE 目录的本地改动，并确认产品使用的扩展契约与目标 BASE 快照兼容。若产品确实需要修改 BASE 源码，按 BASE 仓库约定单独回推并记录所用 commit，避免下次快照更新覆盖改动。

## 后端 Maven reactor

聚合根只纳入产品需要的 BASE 库模块和产品模块。BASE 的 `platform-base-app` 是独立启动器，不应进入产品 reactor。产品启动器依赖 BASE 的 REST、认证等公共能力和产品自有模块，并开启 Spring Boot repackage。业务代码放在 `com.company.platform.<product>`，启动扫描覆盖 `com.company.platform`。

产品自己的配置文件应在产品启动模块维护。至少明确 `APP_CODE`、HTTP 端口、MySQL、Redis、上传目录和 token 密钥。密码与 token secret 通过部署环境注入，不能写进版本控制。数据库、缓存、端口和凭据应归产品独占。

产品菜单行的 `app_code` 必须与服务端 `APP_CODE` 和产品 manifest `id` 一致。动态路由接口的产品过滤由服务端配置完成，客户端请求参数不能用于切换身份或扩大菜单范围。管理 API 需另行按权限和产品范围校验，不能推断动态路由的过滤自动覆盖所有端点。

## 数据库迁移

产品迁移放在产品自己的迁移模块，Flyway 同时读取 BASE 公共迁移和产品迁移。BASE 已发布的迁移保持不变。产品开始编号前检查所有目标环境的 `flyway_schema_history` 和所有迁移目录。不同产品的迁移号不可从示例复制。

不修改已经执行过的迁移文件。表、索引和种子数据通过新增版本迁移创建。对于已经部署的数据库，验证迁移校验和、外键引用、菜单角色关联和升级路径。使用 Expand-Contract 时，只有读写入口均迁移并通过业务回归后才能安排后续退役版本。

## 前端扩展契约

产品前端只保存自身功能，并由 manifest 声明稳定小写 `id`、路由、菜单视图、namespaced store 和必要的初始化扩展。动态菜单的 component key 要与 manifest `menuViews` 完全一致。产品 API 复用 BASE request 客户端，以保留 token、401 和错误处理契约。

前端路由守卫用于改善导航体验，不能替代后端 `@PreAuthorize`。产品菜单过滤也不能替代服务端权限校验。接入第三方登录时必须实现与 BASE 一致的 token/session 契约。

## 钉钉及其它外部集成

需要钉钉时沿用 BASE 的配置、加密和“预览—确认—应用”组织同步流程。密钥用环境注入并使用项目规定的加密密钥保护。验收应覆盖无凭据、配置错误、预览和正式应用路径。联调前使用测试组织和获授权账号，避免测试过程向真实群组或用户触发副作用。

## 构建和部署验收

1. 记录采用的 BASE commit 和产品模块清单。
2. 在干净工作区构建 Maven reactor 和前端产品入口。
3. 在空数据库验证 Flyway 初始化，在代表性旧版本数据库验证升级。
4. 检查服务端 `APP_CODE`、菜单 `app_code`、manifest `id` 和菜单 component key 一致。
5. 使用隔离数据库、Redis、端口和数据卷启动产品服务。
6. 验证登录、退出、动态路由、无权端点拒绝、产品页面/API、静态资源和健康检查。
7. 验证密钥不会出现在仓库、响应、日志或浏览器资源中。
8. 记录确实运行的命令、环境版本、结果、未覆盖项和回滚步骤。

## 原始资料

[BASE 业务系统组装指南](../BASE业务系统组装指南.md)、[BASE 业务模块接入配置指南](../BASE业务模块接入配置指南.md)、[BASE 首页注册与切换指南](../BASE首页注册与切换指南.md)、[BASE 钉钉集成指南](../BASE钉钉集成指南.md)。
