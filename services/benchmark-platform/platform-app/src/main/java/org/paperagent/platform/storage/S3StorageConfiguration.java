package org.paperagent.platform.storage;

import java.net.URI;
import java.time.Duration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

@Configuration
@EnableConfigurationProperties(S3StorageProperties.class)
public class S3StorageConfiguration {
    static final Duration API_CALL_TIMEOUT = Duration.ofSeconds(30);
    static final Duration API_CALL_ATTEMPT_TIMEOUT = Duration.ofSeconds(10);

    @Bean
    @ConditionalOnProperty(prefix = "platform.storage.s3", name = "enabled", havingValue = "true")
    public S3Client s3Client(S3StorageProperties properties) {
        validate(properties);
        return S3Client.builder()
                .httpClientBuilder(UrlConnectionHttpClient.builder()
                        .connectionTimeout(Duration.ofSeconds(5))
                        .socketTimeout(Duration.ofSeconds(30)))
                .endpointOverride(URI.create(properties.getEndpoint().trim()))
                .region(Region.of(properties.getRegion().trim()))
                .credentialsProvider(credentials(properties))
                .serviceConfiguration(S3Configuration.builder()
                        .pathStyleAccessEnabled(true)
                        .chunkedEncodingEnabled(false)
                        .build())
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .overrideConfiguration(ClientOverrideConfiguration.builder()
                        .apiCallTimeout(API_CALL_TIMEOUT)
                        .apiCallAttemptTimeout(API_CALL_ATTEMPT_TIMEOUT)
                        .build())
                .build();
    }

    @Bean
    @ConditionalOnProperty(prefix = "platform.storage.s3", name = "enabled", havingValue = "true")
    public S3Presigner s3Presigner(S3StorageProperties properties) {
        validate(properties);
        return S3Presigner.builder()
                .endpointOverride(URI.create(properties.getEndpoint().trim()))
                .region(Region.of(properties.getRegion().trim()))
                .credentialsProvider(credentials(properties))
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }

    @Bean
    @ConditionalOnProperty(prefix = "platform.storage.s3", name = "enabled", havingValue = "true")
    public S3ObjectStore s3ObjectStore(S3Client s3Client, S3Presigner s3Presigner, S3StorageProperties properties) {
        return new S3ObjectStoreImpl(s3Client, s3Presigner, properties);
    }

    private static StaticCredentialsProvider credentials(S3StorageProperties properties) {
        return StaticCredentialsProvider.create(AwsBasicCredentials.create(
                properties.getAccessKey().trim(), properties.getSecretKey().trim()));
    }

    static void validate(S3StorageProperties properties) {
        if (properties.getEndpoint() == null || properties.getEndpoint().isBlank()) {
            throw new IllegalStateException("platform.storage.s3.endpoint must not be blank when S3 is enabled");
        }
        try {
            URI uri = URI.create(properties.getEndpoint().trim());
            if (uri.getScheme() == null || uri.getHost() == null) {
                throw new IllegalArgumentException("missing scheme or host");
            }
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException("platform.storage.s3.endpoint is not a valid http(s) URI", ex);
        }
        if (properties.getBucket() == null || properties.getBucket().isBlank()) {
            throw new IllegalStateException("platform.storage.s3.bucket must not be blank when S3 is enabled");
        }
        if (properties.getRegion() == null || properties.getRegion().isBlank()) {
            throw new IllegalStateException("platform.storage.s3.region must not be blank when S3 is enabled");
        }
        if (properties.getAccessKey() == null || properties.getAccessKey().isBlank()
                || properties.getSecretKey() == null || properties.getSecretKey().isBlank()) {
            throw new IllegalStateException("S3 credentials are missing: set S3_ACCESS_KEY and S3_SECRET_KEY when S3_ENABLED=true");
        }
    }
}
