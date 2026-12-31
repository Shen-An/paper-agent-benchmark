package org.paperagent.platform.storage;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.InitializingBean;
import software.amazon.awssdk.core.ResponseBytes;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.BucketAlreadyExistsException;
import software.amazon.awssdk.services.s3.model.BucketAlreadyOwnedByYouException;
import software.amazon.awssdk.services.s3.model.CreateBucketRequest;
import software.amazon.awssdk.services.s3.model.Delete;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.HeadBucketRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.S3Object;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedGetObjectRequest;

/**
 * Synchronous AWS SDK v2 S3 implementation backed by SeaweedFS or any S3-compatible store.
 * Uses path-style access, verifies SHA-256 via object metadata (falling back to a full read-back),
 * and treats same-key puts as atomic overwrites.
 */
public class S3ObjectStoreImpl implements S3ObjectStore, InitializingBean {
    private static final Logger log = LoggerFactory.getLogger(S3ObjectStoreImpl.class);
    private static final List<String> ALLOWED_PREFIXES = List.of("evidence/", "artifacts/", "rsi/");
    private static final String SHA256_METADATA = "sha256";
    private static final Duration MAX_PRESIGN_TTL = Duration.ofHours(1);
    private static final String DEFAULT_CONTENT_TYPE = "application/octet-stream";

    private final S3Client s3;
    private final S3Presigner presigner;
    private final String bucket;

    public S3ObjectStoreImpl(S3Client s3, S3Presigner presigner, S3StorageProperties properties) {
        this.s3 = s3;
        this.presigner = presigner;
        this.bucket = properties.getBucket().trim();
    }

    @Override
    public void afterPropertiesSet() {
        try {
            ensureBucket();
        } catch (RuntimeException ex) {
            log.error("S3 bucket initialization failed for bucket '{}': {}", bucket, ex.getMessage());
            throw new IllegalStateException("S3 bucket initialization failed: " + ex.getMessage(), ex);
        }
    }

    @Override
    public void ensureBucket() {
        try {
            s3.headBucket(HeadBucketRequest.builder().bucket(bucket).build());
            return;
        } catch (NoSuchBucketException ex) {
            // fall through to create
        } catch (S3Exception ex) {
            if (ex.statusCode() != 404) {
                throw new StorageException("Unable to check S3 bucket '" + bucket + "': " + ex.getMessage(), ex);
            }
        } catch (RuntimeException ex) {
            throw new StorageException("Unable to reach S3 at bucket check: " + ex.getMessage(), ex);
        }
        try {
            s3.createBucket(CreateBucketRequest.builder().bucket(bucket).build());
            log.info("Created S3 bucket '{}'", bucket);
        } catch (BucketAlreadyOwnedByYouException | BucketAlreadyExistsException ex) {
            // another instance created it concurrently
        } catch (S3Exception ex) {
            if (ex.statusCode() != 409) {
                throw new StorageException("Unable to create S3 bucket '" + bucket + "': " + ex.getMessage(), ex);
            }
        }
    }

    @Override
    public ObjectStat put(String key, byte[] bytes, String contentType) {
        validateKey(key);
        if (bytes == null) {
            throw new IllegalArgumentException("bytes must not be null");
        }
        String actualContentType = contentType == null || contentType.isBlank() ? DEFAULT_CONTENT_TYPE : contentType;
        String sha256 = sha256Hex(bytes);
        try {
            PutObjectRequest request = PutObjectRequest.builder()
                    .bucket(bucket)
                    .key(key)
                    .contentType(actualContentType)
                    .contentLength((long) bytes.length)
                    .metadata(Map.of(SHA256_METADATA, sha256))
                    .build();
            PutObjectResponse response = s3.putObject(request, RequestBody.fromBytes(bytes));
            if (response.sdkHttpResponse() != null && Boolean.FALSE.equals(response.sdkHttpResponse().isSuccessful())) {
                throw new StorageIntegrityException("S3 put did not report success for key " + key);
            }
            HeadObjectResponse head = head(key);
            long storedSize = head.contentLength() == null ? -1 : head.contentLength();
            String storedSha = metadataSha256(head.metadata());
            if (storedSha != null) {
                if (!storedSha.equalsIgnoreCase(sha256) || storedSize != bytes.length) {
                    discard(key);
                    throw new StorageIntegrityException("S3 put verification failed for key " + key
                            + ": expected size=" + bytes.length + " sha256=" + sha256
                            + ", head reported size=" + storedSize + " sha256=" + storedSha);
                }
                return new ObjectStat(key, storedSize, actualContentType, sha256);
            }
            StoredObject readBack = get(key);
            String readSha = sha256Hex(readBack.bytes());
            if (readBack.bytes().length != bytes.length || !readSha.equals(sha256)) {
                discard(key);
                throw new StorageIntegrityException("S3 put read-back verification failed for key " + key
                        + ": expected size=" + bytes.length + " sha256=" + sha256
                        + ", read back size=" + readBack.bytes().length + " sha256=" + readSha);
            }
            return new ObjectStat(key, readBack.bytes().length, actualContentType, sha256);
        } catch (StorageException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            throw new StorageException("S3 put failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    @Override
    public StoredObject get(String key) {
        validateKey(key);
        try {
            ResponseBytes<GetObjectResponse> responseBytes = s3.getObjectAsBytes(
                    GetObjectRequest.builder().bucket(bucket).key(key).build());
            GetObjectResponse response = responseBytes.response();
            byte[] data = responseBytes.asByteArray();
            long reportedLength = response.contentLength() == null ? data.length : response.contentLength();
            if (reportedLength != data.length) {
                throw new StorageIntegrityException("S3 get size mismatch for key " + key
                        + ": reported=" + reportedLength + " actual=" + data.length);
            }
            String recomputed = sha256Hex(data);
            String metadataSha = metadataSha256(response.metadata());
            if (metadataSha != null && !metadataSha.equalsIgnoreCase(recomputed)) {
                throw new StorageIntegrityException("S3 get integrity failure for key " + key
                        + ": metadata sha256=" + metadataSha + " does not match content sha256=" + recomputed);
            }
            String contentType = response.contentType() == null ? DEFAULT_CONTENT_TYPE : response.contentType();
            return new StoredObject(key, data, contentType, recomputed, data.length);
        } catch (StorageException ex) {
            throw ex;
        } catch (NoSuchKeyException ex) {
            throw new StorageObjectNotFoundException("Object not found: " + key, ex);
        } catch (S3Exception ex) {
            if (ex.statusCode() == 404) {
                throw new StorageObjectNotFoundException("Object not found: " + key, ex);
            }
            throw new StorageException("S3 get failed for key " + key + ": " + ex.getMessage(), ex);
        } catch (RuntimeException ex) {
            throw new StorageException("S3 get failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    @Override
    public boolean exists(String key) {
        validateKey(key);
        try {
            head(key);
            return true;
        } catch (StorageObjectNotFoundException ex) {
            return false;
        }
    }

    @Override
    public ObjectStat stat(String key) {
        validateKey(key);
        try {
            HeadObjectResponse head = head(key);
            long size = head.contentLength() == null ? 0 : head.contentLength();
            String sha = metadataSha256(head.metadata());
            String contentType = head.contentType() == null ? DEFAULT_CONTENT_TYPE : head.contentType();
            if (sha == null) {
                StoredObject readBack = get(key);
                sha = readBack.sha256();
                size = readBack.size();
            }
            return new ObjectStat(key, size, contentType, sha.toLowerCase());
        } catch (StorageException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            throw new StorageException("S3 stat failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    @Override
    public void delete(String key) {
        validateKey(key);
        try {
            s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
        } catch (RuntimeException ex) {
            throw new StorageException("S3 delete failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    @Override
    public int deleteByPrefix(String prefix) {
        validatePrefix(prefix);
        int deleted = 0;
        try {
            // List a bounded page, delete it, then re-list from the start: deleting while
            // paging would invalidate continuation cursors and could skip objects.
            while (true) {
                ListObjectsV2Response page = s3.listObjectsV2(ListObjectsV2Request.builder()
                        .bucket(bucket).prefix(prefix).maxKeys(1000).build());
                List<S3Object> contents = page.contents();
                List<ObjectIdentifier> batch = new ArrayList<>();
                for (S3Object object : contents) {
                    if (object.key() != null && object.key().startsWith(prefix)) {
                        batch.add(ObjectIdentifier.builder().key(object.key()).build());
                    }
                }
                if (batch.isEmpty()) {
                    break;
                }
                for (int i = 0; i < batch.size(); i += 1000) {
                    List<ObjectIdentifier> chunk = batch.subList(i, Math.min(i + 1000, batch.size()));
                    var resp = s3.deleteObjects(DeleteObjectsRequest.builder().bucket(bucket)
                            .delete(Delete.builder().objects(chunk).quiet(true).build()).build());
                    if (resp != null && resp.hasErrors() && !resp.errors().isEmpty()) {
                        var first = resp.errors().get(0);
                        throw new StorageException("S3 deleteObjects failed for prefix " + prefix
                                + " (" + resp.errors().size() + " errors), first key=" + first.key()
                                + " code=" + first.code() + " message=" + first.message());
                    }
                    deleted += chunk.size();
                }
            }
            return deleted;
        } catch (RuntimeException ex) {
            throw new StorageException("S3 deleteByPrefix failed for prefix " + prefix + ": " + ex.getMessage(), ex);
        }
    }

    @Override
    public String presignGet(String key, Duration ttl) {
        validateKey(key);
        if (ttl == null || ttl.isZero() || ttl.isNegative() || ttl.compareTo(MAX_PRESIGN_TTL) > 0) {
            throw new IllegalArgumentException("presignGet ttl must be positive and at most one hour");
        }
        try {
            PresignedGetObjectRequest presigned = presigner.presignGetObject(GetObjectPresignRequest.builder()
                    .signatureDuration(ttl)
                    .getObjectRequest(GetObjectRequest.builder().bucket(bucket).key(key).build())
                    .build());
            return presigned.url().toString();
        } catch (RuntimeException ex) {
            throw new StorageException("S3 presign failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    private HeadObjectResponse head(String key) {
        try {
            return s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build());
        } catch (NoSuchKeyException ex) {
            throw new StorageObjectNotFoundException("Object not found: " + key, ex);
        } catch (S3Exception ex) {
            if (ex.statusCode() == 404) {
                throw new StorageObjectNotFoundException("Object not found: " + key, ex);
            }
            throw new StorageException("S3 head failed for key " + key + ": " + ex.getMessage(), ex);
        } catch (RuntimeException ex) {
            throw new StorageException("S3 head failed for key " + key + ": " + ex.getMessage(), ex);
        }
    }

    private void discard(String key) {
        try {
            s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
        } catch (RuntimeException cleanupFailure) {
            log.warn("Failed to clean up unverified S3 object '{}': {}", key, cleanupFailure.getMessage());
        }
    }

    private static String metadataSha256(Map<String, String> metadata) {
        if (metadata == null) {
            return null;
        }
        String value = metadata.get(SHA256_METADATA);
        if (value == null) {
            for (Map.Entry<String, String> entry : metadata.entrySet()) {
                if (SHA256_METADATA.equalsIgnoreCase(entry.getKey())) {
                    value = entry.getValue();
                    break;
                }
            }
        }
        if (value == null) {
            return null;
        }
        String trimmed = value.trim().toLowerCase();
        return trimmed.matches("[0-9a-f]{64}") ? trimmed : null;
    }

    public static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 is not available", ex);
        }
    }

    /**
     * Validates a business key: must start with evidence/ or artifacts/, must not contain
     * backslashes, control characters, leading slash, empty path segments or dot segments.
     */
    public static void validateKey(String key) {
        if (key == null || key.isBlank()) {
            throw new InvalidObjectKeyException("Object key must not be blank");
        }
        if (key.length() > 1024) {
            throw new InvalidObjectKeyException("Object key is too long");
        }
        if (key.startsWith("/")) {
            throw new InvalidObjectKeyException("Object key must not start with '/'");
        }
        if (key.contains("\\")) {
            throw new InvalidObjectKeyException("Object key must not contain backslashes");
        }
        for (int i = 0; i < key.length(); i++) {
            char c = key.charAt(i);
            if (c < 0x20 || c == 0x7F) {
                throw new InvalidObjectKeyException("Object key must not contain control characters");
            }
        }
        boolean allowed = false;
        for (String prefix : ALLOWED_PREFIXES) {
            if (key.startsWith(prefix) && key.length() > prefix.length()) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            throw new InvalidObjectKeyException("Object key must start with evidence/, artifacts/ or rsi/");
        }
        String[] segments = key.split("/", -1);
        for (String segment : segments) {
            if (segment.isEmpty()) {
                throw new InvalidObjectKeyException("Object key must not contain empty path segments");
            }
            if (".".equals(segment) || "..".equals(segment)) {
                throw new InvalidObjectKeyException("Object key must not contain '.' or '..' path segments");
            }
        }
    }

    private static void validatePrefix(String prefix) {
        if (prefix == null || prefix.isBlank()) {
            throw new InvalidObjectKeyException("Prefix must not be blank");
        }
        if (prefix.startsWith("/") || prefix.contains("\\")) {
            throw new InvalidObjectKeyException("Prefix must not start with '/' or contain backslashes");
        }
        boolean allowed = false;
        for (String allowedPrefix : ALLOWED_PREFIXES) {
            if (prefix.startsWith(allowedPrefix)) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            throw new InvalidObjectKeyException("Prefix must start with evidence/, artifacts/ or rsi/");
        }
        String[] segments = prefix.split("/", -1);
        for (String segment : segments) {
            if (".".equals(segment) || "..".equals(segment)) {
                throw new InvalidObjectKeyException("Prefix must not contain '.' or '..' path segments");
            }
        }
    }
}
