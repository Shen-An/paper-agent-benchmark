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

FROM eclipse-temurin:21-jre
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
RUN mkdir -p /app /var/lib/pa-worker/artifacts/.tmp
COPY --from=build /build/services/benchmark-platform/benchmark-worker/target/benchmark-worker-0.1.0-SNAPSHOT.jar /app/benchmark-worker.jar
ENV JAVA_TOOL_OPTIONS="-Xmx384m -Djava.io.tmpdir=/var/lib/pa-worker/artifacts/.tmp"
ENTRYPOINT ["java", "-Xmx384m", "-Djava.io.tmpdir=/var/lib/pa-worker/artifacts/.tmp", "-jar", "/app/benchmark-worker.jar"]
