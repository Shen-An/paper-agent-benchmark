package org.paperagent.worker;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.Map;
import org.paperagent.worker.judge.EvidenceUploader;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

/** Worker direct-to-S3 evidence uploader (SeaweedFS / S3 compatible, AWS SDK v2.40 config per 005). */
public final class WorkerS3EvidenceUploader implements EvidenceUploader, AutoCloseable {
    private final S3Client s3;
    private final String bucket;

    public WorkerS3EvidenceUploader(WorkerConfig config) {
        this.bucket = config.s3Bucket();
        this.s3 = S3Client.builder()
                .httpClientBuilder(UrlConnectionHttpClient.builder()
                        .connectionTimeout(Duration.ofSeconds(5)).socketTimeout(Duration.ofSeconds(30)))
                .endpointOverride(URI.create(config.s3Endpoint()))
                .region(Region.of(config.s3Region()))
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create(config.s3AccessKey(), config.s3SecretKey())))
                .serviceConfiguration(S3Configuration.builder()
                        .pathStyleAccessEnabled(true).chunkedEncodingEnabled(false).build())
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .overrideConfiguration(ClientOverrideConfiguration.builder()
                        .apiCallTimeout(Duration.ofSeconds(60)).apiCallAttemptTimeout(Duration.ofSeconds(20)).build())
                .build();
    }

    public WorkerS3EvidenceUploader(S3Client client, String bucket) {
        this.s3 = client;
        this.bucket = bucket;
    }

    @Override
    public UploadedEvidence upload(String objectKey, byte[] content, String contentType) {
        if (objectKey == null || !objectKey.startsWith("evidence/runs/")
                || objectKey.contains("..") || objectKey.startsWith("/")) {
            throw new IllegalArgumentException("Evidence key must start with evidence/runs/ and be safe");
        }
        if (content == null) throw new IllegalArgumentException("content must not be null");
        String sha = sha256Hex(content);
        String ct = contentType == null || contentType.isBlank() ? "application/octet-stream" : contentType;
        s3.putObject(PutObjectRequest.builder().bucket(bucket).key(objectKey)
                        .contentType(ct).metadata(Map.of("sha256", sha)).build(),
                RequestBody.fromBytes(content));
        HeadObjectResponse head = s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(objectKey).build());
        if (head.contentLength() == null || head.contentLength() != content.length) {
            throw new IllegalStateException("S3 size verification failed for uploaded evidence");
        }
        String metaSha = head.metadata() == null ? null : head.metadata().get("sha256");
        if (metaSha != null && !metaSha.equalsIgnoreCase(sha)) {
            throw new IllegalStateException("S3 sha256 metadata mismatch for uploaded evidence");
        }
        if (metaSha == null) {
            byte[] readBack;
            try (var in = s3.getObject(GetObjectRequest.builder().bucket(bucket).key(objectKey).build())) {
                readBack = in.readAllBytes();
            } catch (java.io.IOException io) {
                throw new IllegalStateException("S3 read-back failed", io);
            }
            if (!sha.equals(sha256Hex(readBack))) throw new IllegalStateException("S3 read-back hash mismatch");
        }
        return new UploadedEvidence(sha, content.length, ct);
    }

    private static String sha256Hex(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    /** R05: download candidate bundle zip from S3 (rsi/bundles/ only, <=32MB). */
    public byte[] download(String key) {
        if (key == null || !key.startsWith("rsi/bundles/") || !key.endsWith(".zip")
                || key.contains("..") || key.contains("\\") || key.startsWith("/")) {
            throw new IllegalArgumentException("Bundle S3 key must be a safe rsi/bundles/*.zip key");
        }
        try (var in = s3.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build())) {
            byte[] bytes = in.readNBytes(32 * 1024 * 1024 + 1);
            if (bytes.length == 0 || bytes.length > 32 * 1024 * 1024) {
                throw new IllegalStateException("Bundle object size invalid: " + bytes.length);
            }
            return bytes;
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Bundle S3 download read failed for " + key, e);
        }
    }

    @Override public void close() { s3.close(); }
}
