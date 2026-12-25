# syntax=docker/dockerfile:1
# Build context: repository root. Build command (from repo root):
#   docker build -f services/benchmark-platform/platform-app/Dockerfile -t paper-agent-bench/platform-app:0.1.0-SNAPSHOT .
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace

# Resolve dependencies first so source-only changes reuse the cached Maven repository layer.
COPY services/benchmark-platform/pom.xml services/benchmark-platform/pom.xml
COPY db/schema db/schema
COPY services/benchmark-platform/model-channel/pom.xml services/benchmark-platform/model-channel/pom.xml
COPY services/benchmark-platform/platform-app/pom.xml services/benchmark-platform/platform-app/pom.xml
COPY services/benchmark-platform/sandbox-runner/pom.xml services/benchmark-platform/sandbox-runner/pom.xml
COPY deploy/compose/maven-settings.xml /tmp/maven-settings.xml
RUN --mount=type=cache,target=/root/.m2 mvn -B -N -s /tmp/maven-settings.xml -f services/benchmark-platform/pom.xml install
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/model-channel/pom.xml dependency:go-offline -DskipTests
COPY services/benchmark-platform/model-channel/src services/benchmark-platform/model-channel/src
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/model-channel/pom.xml install -DskipTests
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml dependency:go-offline -DskipTests

COPY services/benchmark-platform/sandbox-runner/src services/benchmark-platform/sandbox-runner/src
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/sandbox-runner/pom.xml install -DskipTests
COPY services/benchmark-platform/platform-app/src services/benchmark-platform/platform-app/src
RUN --mount=type=cache,target=/root/.m2 mvn -B -s /tmp/maven-settings.xml -f services/benchmark-platform/platform-app/pom.xml package -DskipTests

FROM eclipse-temurin:21-jre
RUN groupadd --gid 10001 paperagent \
    && useradd --uid 10001 --gid 10001 --home-dir /home/paperagent --create-home --shell /usr/sbin/nologin paperagent \
    && mkdir -p /app && chown paperagent:paperagent /app
WORKDIR /app
COPY --from=build --chown=paperagent:paperagent /workspace/services/benchmark-platform/platform-app/target/platform-app-*.jar /app/app.jar
USER paperagent
ENV JAVA_TOOL_OPTIONS="-Xmx512m"
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD curl -fsS http://127.0.0.1:8080/actuator/health | grep -q '"UP"' || exit 1
ENTRYPOINT ["sh", "-c", "exec java $JAVA_TOOL_OPTIONS -jar /app/app.jar"]
