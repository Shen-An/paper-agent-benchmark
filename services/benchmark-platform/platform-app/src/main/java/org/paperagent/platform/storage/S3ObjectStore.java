package org.paperagent.platform.storage;

import java.time.Duration;

/**
 * Platform-side S3 object storage component for evidence and artifact objects.
 * Registered only when platform.storage.s3.enabled=true; callers may inject it via
 * ObjectProvider&lt;S3ObjectStore&gt;.
 */
public interface S3ObjectStore {
    /** Idempotently ensure the configured bucket exists. */
    void ensureBucket();

    /**
     * Upload bytes under a validated business key and verify size/SHA-256 before returning.
     * Uploading to an existing key overwrites it atomically (same-key overwrite policy).
     */
    ObjectStat put(String key, byte[] bytes, String contentType);

    /** Read the complete object back; throws StorageObjectNotFoundException when absent. */
    StoredObject get(String key);

    /** Report whether the object exists. */
    boolean exists(String key);

    /** Head the object and return size/contentType/sha256; throws StorageObjectNotFoundException when absent. */
    ObjectStat stat(String key);

    /** Delete one object; deleting a missing key is idempotent. */
    void delete(String key);

    /** Delete every object under a validated business prefix (paginated listObjectsV2); returns deleted count. */
    int deleteByPrefix(String prefix);

    /** Create a short-lived presigned GET URL (ttl must be positive and at most one hour). */
    String presignGet(String key, Duration ttl);
}
