package org.paperagent.platform.storage;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class S3ObjectStoreTest {
    private FakeS3 fake;
    private S3Client s3;
    private S3Presigner presigner;
    private S3ObjectStoreImpl store;

    @BeforeEach
    void setUp() throws Exception {
        fake = new FakeS3();
        fake.start();
        S3StorageProperties properties = new S3StorageProperties();
        properties.setEnabled(true);
        properties.setEndpoint(fake.endpoint());
        properties.setRegion("us-east-1");
        properties.setBucket("paper-agent-evidence");
        properties.setAccessKey("test-access");
        properties.setSecretKey("test-secret");
        S3StorageConfiguration configuration = new S3StorageConfiguration();
        s3 = configuration.s3Client(properties);
        presigner = configuration.s3Presigner(properties);
        store = new S3ObjectStoreImpl(s3, presigner, properties);
        store.afterPropertiesSet();
    }

    @AfterEach
    void tearDown() {
        if (presigner != null) presigner.close();
        if (s3 != null) s3.close();
        if (fake != null) fake.stop();
    }

    @Test
    void ensureBucketIsIdempotentAndCreatesMissingBucketOnce() {
        assertThat(fake.buckets).contains("paper-agent-evidence");
        assertThat(fake.createBucketCalls.get()).isEqualTo(1);
        store.ensureBucket();
        store.ensureBucket();
        assertThat(fake.buckets).contains("paper-agent-evidence");
        assertThat(fake.createBucketCalls.get()).isEqualTo(1);
    }

    @Test
    void putVerifiesMetadataAndGetReturnsBytesWithDigest() {
        byte[] payload = samplePayload(4096);
        String expected = sha256(payload);
        String key = "evidence/runs/run-1/logs/agent-output.bin";
        ObjectStat stat = store.put(key, payload, "application/octet-stream");
        assertThat(stat.key()).isEqualTo(key);
        assertThat(stat.size()).isEqualTo(payload.length);
        assertThat(stat.sha256()).isEqualTo(expected);
        assertThat(stat.contentType()).isEqualTo("application/octet-stream");
        assertThat(fake.metadata.get(key)).isEqualTo(expected);
        assertThat(store.exists(key)).isTrue();
        assertThat(store.stat(key)).isEqualTo(stat);
        StoredObject object = store.get(key);
        assertThat(object.bytes()).isEqualTo(payload);
        assertThat(object.sha256()).isEqualTo(expected);
        assertThat(object.size()).isEqualTo(payload.length);
        assertThat(object.contentType()).isEqualTo("application/octet-stream");
        assertThat(object.key()).isEqualTo(key);
    }

    @Test
    void sameKeyOverwriteReplacesAtomicallyWithVerifiedContent() {
        String key = "artifacts/run-2/report.md";
        byte[] first = "第一版 🧪".getBytes(StandardCharsets.UTF_8);
        byte[] second = samplePayload(2048);
        store.put(key, first, "text/markdown; charset=utf-8");
        assertThat(store.get(key).bytes()).isEqualTo(first);
        ObjectStat replaced = store.put(key, second, "application/octet-stream");
        assertThat(replaced.sha256()).isEqualTo(sha256(second));
        assertThat(store.stat(key).size()).isEqualTo(second.length);
        assertThat(store.get(key).bytes()).isEqualTo(second);
        assertThat(fake.objects.get("paper-agent-evidence/" + key).bytes).isEqualTo(second);
    }

    @Test
    void putFallsBackToReadBackWhenStorageOmitsSha256Metadata() {
        fake.omitMetadataOnHead = true;
        byte[] payload = samplePayload(3000);
        String key = "evidence/runs/run-3/fallback.bin";
        ObjectStat stat = store.put(key, payload, "application/octet-stream");
        assertThat(stat.sha256()).isEqualTo(sha256(payload));
        assertThat(store.stat(key).sha256()).isEqualTo(sha256(payload));
        assertThat(store.stat(key).size()).isEqualTo(payload.length);
        assertThat(store.get(key).bytes()).isEqualTo(payload);
    }

    @Test
    void putRejectsMismatchedMetadataAndDoesNotLeaveVerifiedObject() {
        fake.corruptMetadataOnHead = true;
        String key = "evidence/runs/run-4/corrupt.bin";
        byte[] payload = samplePayload(1024);
        assertThatThrownBy(() -> store.put(key, payload, "application/octet-stream"))
                .isInstanceOf(StorageIntegrityException.class)
                .hasMessageContaining("verification failed");
        assertThat(fake.objects).doesNotContainKey("paper-agent-evidence/" + key);
        assertThat(store.exists(key)).isFalse();
    }

    @Test
    void getDetectsMetadataContentDigestMismatch() {
        String key = "evidence/runs/run-5/tampered.bin";
        byte[] payload = samplePayload(1024);
        store.put(key, payload, "application/octet-stream");
        fake.metadata.put(key, "f".repeat(64));
        assertThatThrownBy(() -> store.get(key))
                .isInstanceOf(StorageIntegrityException.class)
                .hasMessageContaining("integrity failure");
    }

    @Test
    void rejectsInvalidKeysAndPrefixesWithoutIssuingStorageRequests() {
        List<String> invalid = List.of(
                "/evidence/runs/a", "evidence/../secret", "evidence/runs/../../x", "other/prefix/file",
                "evidence\\runs\\a", "evidence//a", "evidence/runs/", "evidence/./a", "evidence/",
                "evidence/runs/a\u0001b", "artifacts/", "evidence", "");
        for (String key : invalid) {
            assertThatThrownBy(() -> store.put(key, new byte[]{1}, "text/plain"))
                    .as("put should reject key: " + key)
                    .isInstanceOf(InvalidObjectKeyException.class);
            assertThatThrownBy(() -> store.get(key))
                    .as("get should reject key: " + key)
                    .isInstanceOf(InvalidObjectKeyException.class);
        }
        assertThatThrownBy(() -> store.put("evidence/" + "a".repeat(1100), new byte[]{1}, "text/plain"))
                .isInstanceOf(InvalidObjectKeyException.class);
        assertThatThrownBy(() -> store.deleteByPrefix("other/"))
                .isInstanceOf(InvalidObjectKeyException.class);
        assertThatThrownBy(() -> store.deleteByPrefix("evidence/../other"))
                .isInstanceOf(InvalidObjectKeyException.class);
        assertThatThrownBy(() -> store.deleteByPrefix("/evidence/runs/"))
                .isInstanceOf(InvalidObjectKeyException.class);
        assertThat(fake.putCalls.get()).isZero();
    }

    @Test
    void deleteByPrefixPaginatesAndDeletesOnlyMatchingObjects() {
        fake.pageSize = 2;
        for (int i = 0; i < 5; i++) {
            store.put("evidence/runs/verify-prefix/object-" + i + ".bin", ("payload-" + i).getBytes(StandardCharsets.UTF_8), "application/octet-stream");
        }
        store.put("evidence/runs/other-object.bin", new byte[]{9}, "application/octet-stream");
        assertThat(store.exists("evidence/runs/verify-prefix/object-0.bin")).isTrue();
        int deleted = store.deleteByPrefix("evidence/runs/verify-prefix/");
        assertThat(deleted).isEqualTo(5);
        assertThat(fake.listCalls.get()).isGreaterThanOrEqualTo(3);
        for (int i = 0; i < 5; i++) {
            assertThat(store.exists("evidence/runs/verify-prefix/object-" + i + ".bin")).isFalse();
        }
        assertThat(store.exists("evidence/runs/other-object.bin")).isTrue();
    }

    @Test
    void deleteAndStatAndGetMissingSemantics() {
        String key = "artifacts/missing.bin";
        assertThat(store.exists(key)).isFalse();
        assertThatThrownBy(() -> store.get(key)).isInstanceOf(StorageObjectNotFoundException.class);
        assertThatThrownBy(() -> store.stat(key)).isInstanceOf(StorageObjectNotFoundException.class);
        store.delete(key);
        store.put(key, new byte[]{1, 2, 3}, "application/octet-stream");
        store.delete(key);
        assertThat(store.exists(key)).isFalse();
    }

    @Test
    void presignGetProducesFetchableUrlAndValidatesTtl() {
        byte[] payload = "预签名内容 🧪".getBytes(StandardCharsets.UTF_8);
        String key = "evidence/runs/run-6/presigned.txt";
        store.put(key, payload, "text/plain; charset=utf-8");
        String url = store.presignGet(key, Duration.ofSeconds(60));
        assertThat(url).startsWith(fake.endpoint()).contains("/paper-agent-evidence/" + key).contains("X-Amz-Signature");
        assertThatThrownBy(() -> store.presignGet(key, Duration.ZERO)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> store.presignGet(key, Duration.ofHours(2))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> store.presignGet("evidence/runs/../escape", Duration.ofSeconds(10)))
                .isInstanceOf(InvalidObjectKeyException.class);
    }

    private static byte[] samplePayload(int size) {
        byte[] bytes = new byte[size];
        byte[] prefix = "评测日志 🧪📄 PDF binary:".getBytes(StandardCharsets.UTF_8);
        System.arraycopy(prefix, 0, bytes, 0, Math.min(prefix.length, size));
        Random random = new Random(20261224L + size);
        byte[] noise = new byte[Math.max(0, size - prefix.length)];
        random.nextBytes(noise);
        System.arraycopy(noise, 0, bytes, Math.min(prefix.length, size), noise.length);
        return bytes;
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    /** Minimal in-memory S3-compatible HTTP server for path-style requests used by the AWS SDK. */
    static final class FakeS3 {
        private HttpServer server;
        final Set<String> buckets = ConcurrentHashMap.newKeySet();
        final Map<String, Stored> objects = new ConcurrentHashMap<>();
        final Map<String, String> metadata = new ConcurrentHashMap<>();
        final AtomicInteger createBucketCalls = new AtomicInteger();
        final AtomicInteger putCalls = new AtomicInteger();
        final AtomicInteger listCalls = new AtomicInteger();
        volatile boolean omitMetadataOnHead;
        volatile boolean corruptMetadataOnHead;
        volatile int pageSize = 1000;

        record Stored(byte[] bytes, String contentType) {}

        void start() throws IOException {
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", this::handle);
            server.start();
        }

        String endpoint() {
            return "http://127.0.0.1:" + server.getAddress().getPort();
        }

        void stop() {
            if (server != null) server.stop(0);
        }

        private void handle(HttpExchange exchange) throws IOException {
            try {
                String path = exchange.getRequestURI().getPath();
                String query = exchange.getRequestURI().getRawQuery();
                String method = exchange.getRequestMethod();
                String[] parts = path.split("/", 3);
                String bucket = parts.length > 1 ? URLDecoder.decode(parts[1], StandardCharsets.UTF_8) : "";
                String key = parts.length > 2 ? URLDecoder.decode(parts[2], StandardCharsets.UTF_8) : "";
                if (key.isEmpty()) {
                    handleBucket(exchange, method, bucket, query);
                } else {
                    handleObject(exchange, method, bucket, key, query);
                }
            } catch (Exception ex) {
                byte[] body = ("<Error><Code>InternalError</Code><Message>" + ex + "</Message></Error>").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/xml");
                exchange.sendResponseHeaders(500, body.length);
                try (OutputStream os = exchange.getResponseBody()) { os.write(body); }
            }
        }

        private void handleBucket(HttpExchange exchange, String method, String bucket, String query) throws IOException {
            if ("HEAD".equals(method)) {
                exchange.sendResponseHeaders(buckets.contains(bucket) ? 200 : 404, -1);
                exchange.close();
                return;
            }
            if ("PUT".equals(method)) {
                exchange.getRequestBody().readAllBytes();
                createBucketCalls.incrementAndGet();
                buckets.add(bucket);
                exchange.sendResponseHeaders(200, -1);
                exchange.close();
                return;
            }
            if ("GET".equals(method)) {
                if (!buckets.contains(bucket)) {
                    sendXml(exchange, 404, "<Error><Code>NoSuchBucket</Code><Message>no bucket</Message></Error>");
                    return;
                }
                listCalls.incrementAndGet();
                Map<String, String> params = parseQuery(query);
                String prefix = params.getOrDefault("prefix", "");
                String token = params.getOrDefault("continuation-token", "0");
                int start = Integer.parseInt(token);
                List<String> matching = new ArrayList<>(new TreeMap<>(objects).keySet().stream()
                        .filter(k -> k.startsWith(bucket + "/"))
                        .map(k -> k.substring(bucket.length() + 1))
                        .filter(k -> k.startsWith(prefix))
                        .toList());
                int end = Math.min(matching.size(), start + pageSize);
                boolean truncated = end < matching.size();
                StringBuilder xml = new StringBuilder("<ListBucketResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">");
                xml.append("<Name>").append(bucket).append("</Name><Prefix>").append(escape(prefix)).append("</Prefix>");
                xml.append("<KeyCount>").append(end - start).append("</KeyCount><MaxKeys>").append(pageSize).append("</MaxKeys>");
                xml.append("<IsTruncated>").append(truncated).append("</IsTruncated>");
                if (truncated) xml.append("<NextContinuationToken>").append(end).append("</NextContinuationToken>");
                for (int i = start; i < end; i++) {
                    String k = matching.get(i);
                    Stored s = objects.get(bucket + "/" + k);
                    xml.append("<Contents><Key>").append(escape(k)).append("</Key><LastModified>2026-12-24T00:00:00.000Z</LastModified><ETag>\"etag\"</ETag><Size>")
                            .append(s.bytes().length).append("</Size><StorageClass>STANDARD</StorageClass></Contents>");
                }
                xml.append("</ListBucketResult>");
                sendXml(exchange, 200, xml.toString());
                return;
            }
            if ("POST".equals(method) && query != null && query.contains("delete")) {
                byte[] body = exchange.getRequestBody().readAllBytes();
                String xml = new String(body, StandardCharsets.UTF_8);
                Matcher matcher = Pattern.compile("<Key>(.*?)</Key>").matcher(xml);
                StringBuilder result = new StringBuilder("<DeleteResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">");
                while (matcher.find()) {
                    String k = matcher.group(1).replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">");
                    objects.remove(bucket + "/" + k);
                    result.append("<Deleted><Key>").append(escape(k)).append("</Key></Deleted>");
                }
                result.append("</DeleteResult>");
                sendXml(exchange, 200, result.toString());
                return;
            }
            sendXml(exchange, 405, "<Error><Code>MethodNotAllowed</Code><Message>unsupported</Message></Error>");
        }

        private void handleObject(HttpExchange exchange, String method, String bucket, String key, String query) throws IOException {
            String full = bucket + "/" + key;
            if ("PUT".equals(method)) {
                byte[] body = exchange.getRequestBody().readAllBytes();
                putCalls.incrementAndGet();
                String metaSha = exchange.getRequestHeaders().getFirst("x-amz-meta-sha256");
                String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
                objects.put(full, new Stored(body, contentType == null ? "application/octet-stream" : contentType));
                if (metaSha != null) metadata.put(key, metaSha);
                exchange.getResponseHeaders().set("ETag", "\"not-a-sha256\"");
                exchange.sendResponseHeaders(200, -1);
                exchange.close();
                return;
            }
            Stored stored = objects.get(full);
            if ("HEAD".equals(method)) {
                if (stored == null) { exchange.sendResponseHeaders(404, -1); exchange.close(); return; }
                exchange.getResponseHeaders().set("Content-Type", stored.contentType());
                exchange.getResponseHeaders().set("Content-Length", String.valueOf(stored.bytes().length));
                exchange.getResponseHeaders().set("ETag", "\"not-a-sha256\"");
                if (!omitMetadataOnHead) {
                    String sha = metadata.getOrDefault(key, "");
                    exchange.getResponseHeaders().set("x-amz-meta-sha256", corruptMetadataOnHead ? "0".repeat(64) : sha);
                }
                exchange.sendResponseHeaders(200, -1);
                exchange.close();
                return;
            }
            if ("GET".equals(method)) {
                if (stored == null) { sendXml(exchange, 404, "<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>"); return; }
                String sha = metadata.getOrDefault(key, "");
                exchange.getResponseHeaders().set("Content-Type", stored.contentType());
                exchange.getResponseHeaders().set("ETag", "\"not-a-sha256\"");
                exchange.getResponseHeaders().set("x-amz-meta-sha256", corruptMetadataOnHead ? "0".repeat(64) : sha);
                exchange.sendResponseHeaders(200, stored.bytes().length);
                try (OutputStream os = exchange.getResponseBody()) { os.write(stored.bytes()); }
                return;
            }
            if ("DELETE".equals(method)) {
                objects.remove(full);
                metadata.remove(key);
                exchange.sendResponseHeaders(204, -1);
                exchange.close();
                return;
            }
            sendXml(exchange, 405, "<Error><Code>MethodNotAllowed</Code><Message>unsupported</Message></Error>");
        }

        private static void sendXml(HttpExchange exchange, int status, String xml) throws IOException {
            byte[] body = xml.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/xml");
            exchange.sendResponseHeaders(status, body.length);
            try (OutputStream os = exchange.getResponseBody()) { os.write(body); }
        }

        private static String escape(String value) {
            return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        }

        private static Map<String, String> parseQuery(String query) {
            Map<String, String> params = new LinkedHashMap<>();
            if (query == null || query.isBlank()) return params;
            for (String pair : query.split("&")) {
                int idx = pair.indexOf('=');
                if (idx > 0) {
                    params.put(URLDecoder.decode(pair.substring(0, idx), StandardCharsets.UTF_8),
                            URLDecoder.decode(pair.substring(idx + 1), StandardCharsets.UTF_8));
                }
            }
            return params;
        }
    }
}
