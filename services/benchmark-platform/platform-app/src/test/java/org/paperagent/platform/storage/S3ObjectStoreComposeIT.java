package org.paperagent.platform.storage;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Random;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Cross-check of S3ObjectStore against the real Compose SeaweedFS S3 endpoint.
 * Only runs when -DpaperAgent.s3.compose.endpoint=http://127.0.0.1:18333 is provided;
 * credentials come from system properties or S3_ACCESS_KEY/S3_SECRET_KEY env vars.
 * Writes a JSON report (key, size, sha256, contentType) to -DpaperAgent.s3.compose.report.
 */
@EnabledIfSystemProperty(named = "paperAgent.s3.compose.endpoint", matches = ".+")
class S3ObjectStoreComposeIT {
    @Test
    void putsLargeMultilingualBinaryObjectIntoRealComposeS3() throws Exception {
        String endpoint = System.getProperty("paperAgent.s3.compose.endpoint");
        String accessKey = System.getProperty("paperAgent.s3.compose.accessKey",
                System.getenv().getOrDefault("S3_ACCESS_KEY", "paper-agent-dev-access-key"));
        String secretKey = System.getProperty("paperAgent.s3.compose.secretKey",
                System.getenv().getOrDefault("S3_SECRET_KEY", "paper-agent-dev-secret-key-2026"));
        String bucket = System.getProperty("paperAgent.s3.compose.bucket", "paper-agent-evidence");
        String reportPath = System.getProperty("paperAgent.s3.compose.report");
        assertThat(reportPath).isNotBlank();

        S3StorageProperties properties = new S3StorageProperties();
        properties.setEnabled(true);
        properties.setEndpoint(endpoint);
        properties.setRegion("us-east-1");
        properties.setBucket(bucket);
        properties.setAccessKey(accessKey);
        properties.setSecretKey(secretKey);
        S3StorageConfiguration configuration = new S3StorageConfiguration();
        try (S3Client s3 = configuration.s3Client(properties); S3Presigner presigner = configuration.s3Presigner(properties)) {
            S3ObjectStoreImpl store = new S3ObjectStoreImpl(s3, presigner, properties);
            store.afterPropertiesSet();
            store.ensureBucket();

            String runId = "verify-" + Long.toString(System.currentTimeMillis(), 36);
            String key = "evidence/runs/" + runId + "/platform-upload.bin";
            byte[] payload = buildPayload(1_310_720, 20261224L);
            String contentType = "application/vnd.paper-agent.evidence+bin";
            ObjectStat stat = store.put(key, payload, contentType);
            assertThat(stat.key()).isEqualTo(key);
            assertThat(stat.size()).isEqualTo(payload.length).isGreaterThan(1_048_576);
            assertThat(stat.contentType()).isEqualTo(contentType);
            String expectedSha = S3ObjectStoreImpl.sha256Hex(payload);
            assertThat(stat.sha256()).isEqualTo(expectedSha);
            assertThat(store.exists(key)).isTrue();
            assertThat(store.stat(key)).isEqualTo(stat);
            StoredObject back = store.get(key);
            assertThat(back.bytes()).isEqualTo(payload);
            assertThat(back.sha256()).isEqualTo(expectedSha);
            assertThat(back.size()).isEqualTo(payload.length);
            assertThat(store.presignGet(key, java.time.Duration.ofSeconds(120))).contains("/" + bucket + "/" + key).contains("X-Amz-Signature");

            String report = "{\"key\":\"" + key + "\",\"size\":" + stat.size()
                    + ",\"sha256\":\"" + expectedSha + "\",\"contentType\":\"" + contentType + "\",\"runId\":\"" + runId + "\"}\n";
            Files.writeString(Path.of(reportPath), report, StandardCharsets.UTF_8);
            System.out.println("S3_COMPOSE_IT_OK " + report.trim());
        }
    }

    @Test
    void deletesBatchByPrefixOnRealComposeS3() throws Exception {
        String endpoint = System.getProperty("paperAgent.s3.compose.endpoint");
        String accessKey = System.getProperty("paperAgent.s3.compose.accessKey",
                System.getenv().getOrDefault("S3_ACCESS_KEY", "paper-agent-dev-access-key"));
        String secretKey = System.getProperty("paperAgent.s3.compose.secretKey",
                System.getenv().getOrDefault("S3_SECRET_KEY", "paper-agent-dev-secret-key-2026"));
        String bucket = System.getProperty("paperAgent.s3.compose.bucket", "paper-agent-evidence");
        String reportPath = System.getProperty("paperAgent.s3.compose.report");
        assertThat(reportPath).isNotBlank();
        S3StorageProperties properties = new S3StorageProperties();
        properties.setEnabled(true);
        properties.setEndpoint(endpoint);
        properties.setRegion("us-east-1");
        properties.setBucket(bucket);
        properties.setAccessKey(accessKey);
        properties.setSecretKey(secretKey);
        S3StorageConfiguration configuration = new S3StorageConfiguration();
        try (S3Client s3 = configuration.s3Client(properties); S3Presigner presigner = configuration.s3Presigner(properties)) {
            S3ObjectStoreImpl store = new S3ObjectStoreImpl(s3, presigner, properties);
            store.afterPropertiesSet();
            String runId = "verify-del-" + Long.toString(System.currentTimeMillis(), 36);
            String prefix = "evidence/runs/" + runId + "/";
            for (int i = 0; i < 3; i++) {
                byte[] body = ("平台批量删除校验 " + i + " 🧪").getBytes(StandardCharsets.UTF_8);
                store.put(prefix + "part-" + i + ".txt", body, "text/plain; charset=utf-8");
            }
            store.put("artifacts/" + runId + "/keep.txt", "keep".getBytes(StandardCharsets.UTF_8), "text/plain; charset=utf-8");
            assertThat(store.exists(prefix + "part-0.txt")).isTrue();
            int deleted = store.deleteByPrefix(prefix);
            assertThat(deleted).isEqualTo(3);
            assertThat(store.exists(prefix + "part-0.txt")).isFalse();
            assertThat(store.exists("artifacts/" + runId + "/keep.txt")).isTrue();
            store.delete("artifacts/" + runId + "/keep.txt");
            Files.writeString(Path.of(reportPath + ".delete.json"), "{\"prefix\":\"" + prefix + "\",\"deleted\":" + deleted + "}\n", StandardCharsets.UTF_8);
            System.out.println("S3_COMPOSE_DELETE_IT_OK prefix=" + prefix + " deleted=" + deleted);
        }
    }

    private static byte[] buildPayload(int size, long seed) {
        byte[] bytes = new byte[size];
        byte[] header = "评测日志 evidence payload 🧪📄 — 中文+emoji+二进制 ".getBytes(StandardCharsets.UTF_8);
        System.arraycopy(header, 0, bytes, 0, header.length);
        byte[] random = new byte[size - header.length];
        new Random(seed).nextBytes(random);
        System.arraycopy(random, 0, bytes, header.length, random.length);
        // Deterministic integrity marker at the tail.
        byte[] marker = ("\nEND:" + Base64.getEncoder().encodeToString(new byte[]{1, 2, 3, 4, 5, 6})).getBytes(StandardCharsets.UTF_8);
        System.arraycopy(marker, 0, bytes, size - marker.length, marker.length);
        return bytes;
    }
}
