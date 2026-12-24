package org.paperagent.worker.judge;

/** Uploads large evidence objects to S3; Wave 2b supplies an AWS SDK v2 backed lambda. */
@FunctionalInterface
public interface EvidenceUploader {
    /**
     * Upload bytes under a validated key and return object metadata.
     * Throws RuntimeException on failure so RuleBasedEvaluator can degrade to INFRA_ERROR.
     */
    UploadedEvidence upload(String objectKey, byte[] content, String contentType);

    record UploadedEvidence(String sha256, long sizeBytes, String contentType) {}
}
