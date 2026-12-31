# syntax=docker/dockerfile:1
# Build context: repository root.
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY deploy/compose/maven-settings.xml /tmp/maven-settings.xml
COPY services/benchmark-platform/pom.xml services/benchmark-platform/pom.xml
COPY services/benchmark-platform/model-channel services/benchmark-platform/model-channel
COPY services/benchmark-platform/sandbox-runner services/benchmark-platform/sandbox-runner
COPY services/benchmark-platform/benchmark-worker services/benchmark-platform/benchmark-worker
# Parent reactor lists platform-app as a module; Maven requires its pom.xml to exist during model resolution.
COPY services/benchmark-platform/platform-app/pom.xml services/benchmark-platform/platform-app/pom.xml
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/pom.xml -pl benchmark-worker -am package -DskipTests

FROM node:24-bookworm-slim AS node-runtime

FROM eclipse-temurin:21-jre
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
# R2: bench v6 确定性 gate 判分桥接需要 Node 24 运行时与 docs/bench 数据（cases/versions/snapshots/scripts）
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
RUN mkdir -p /app /opt/bench /var/lib/pa-worker/artifacts/.tmp
COPY --from=build /build/services/benchmark-platform/benchmark-worker/target/benchmark-worker-0.1.0-SNAPSHOT.jar /app/benchmark-worker.jar
COPY docs/bench /opt/bench
ENV JAVA_TOOL_OPTIONS="-Xmx384m -Djava.io.tmpdir=/var/lib/pa-worker/artifacts/.tmp" \
    BENCH_ROOT_DIR="/opt/bench" \
    BENCH_NODE_BIN="/usr/local/bin/node"
ENTRYPOINT ["java", "-Xmx384m", "-Djava.io.tmpdir=/var/lib/pa-worker/artifacts/.tmp", "-jar", "/app/benchmark-worker.jar"]
