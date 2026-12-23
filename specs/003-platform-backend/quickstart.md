# Quickstart · R07 平台后端基础

## 构建与自动化验证

```bash
JAVA_HOME=/tmp/pa-tools \
  /tmp/pa-tools/maven/bin/mvn -f services/benchmark-platform/pom.xml verify
```

测试使用 H2 MySQL 模式和 Flyway 读取 `db/schema/`，验证：

1. 空库迁移创建 12 张表；
2. SQL 中不存在物理 `FOREIGN KEY`；
3. 模型部署登记、查询和不可变约束；
4. Agent 发布 ES384 验签、启停与当前发布切换；
5. `/api/v1/admin/**` 的 401/403 边界与公开目录差异。

## 本机 MySQL/Compose 联调（待环境就绪）

```bash
export DB_URL='jdbc:mysql://127.0.0.1:3306/paper_agent?useUnicode=true&characterEncoding=utf8'
export DB_USERNAME='paper_agent'
export DB_PASSWORD='replace-me'
JAVA_HOME=/tmp/pa-tools \
  /tmp/pa-tools/maven/bin/mvn -f services/benchmark-platform/pom.xml -pl platform-app spring-boot:run
curl -fsS http://127.0.0.1:8080/actuator/health
```

真实 MySQL 8.4、Compose、Redis 和 S3 联调尚未在当前环境执行，验收时需核对迁移、索引和启动降级行为。
