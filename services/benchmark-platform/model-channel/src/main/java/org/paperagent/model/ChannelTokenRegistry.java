package org.paperagent.model;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/** In-memory high-entropy channel token registry with lease/cancel callbacks (data-model.md §6).
 *  Only SHA-256 hashes of tokens are stored as map keys; token plaintext is never retained or logged. */
public final class ChannelTokenRegistry {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int MAX_ARCHIVED_ENTRIES = 1024;

    private final Clock clock;
    private final Map<String, ChannelGrant> byTokenHash = new ConcurrentHashMap<>();
    private final Map<String, Set<String>> hashesByExecution = new ConcurrentHashMap<>();
    private final Map<String, Set<String>> hashesByRun = new ConcurrentHashMap<>();
    private final Map<String, ChannelUsage> archivedUsageByTokenHash = boundedMap();
    private final Map<String, ChannelUsage> archivedUsageByExecution = boundedMap();

    private static Map<String, ChannelUsage> boundedMap() {
        return Collections.synchronizedMap(new LinkedHashMap<>(64, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, ChannelUsage> eldest) {
                return size() > MAX_ARCHIVED_ENTRIES;
            }
        });
    }

    private static String hashToken(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    public ChannelTokenRegistry() {
        this(Clock.systemUTC());
    }

    public ChannelTokenRegistry(Clock clock) {
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    public String issue(ChannelGrantSpec spec) {
        if (spec == null || spec.executionId() == null || spec.executionId().isBlank()) {
            throw new IllegalArgumentException("ChannelGrantSpec.executionId 不能为空");
        }
        if (spec.modelSnapshot() == null) {
            throw new IllegalArgumentException("ChannelGrantSpec.modelSnapshot 不能为空");
        }
        if (spec.ttl() == null || spec.ttl().isNegative() || spec.ttl().isZero()) {
            throw new IllegalArgumentException("ChannelGrantSpec.ttl 必须为正数");
        }
        // One active token per sandbox execution.
        revokeByExecutionId(spec.executionId());

        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String tokenHash = hashToken(token);
        Instant expiresAt = clock.instant().plus(spec.ttl());
        ChannelGrant grant = new ChannelGrant(
                spec.executionId(), spec.runId(), spec.epoch(), spec.modelSnapshot(),
                spec.allowedHosts(), expiresAt, spec.upstreamTimeout(), spec.activeCheck(),
                usage -> {
                    archivedUsageByTokenHash.put(tokenHash, usage);
                    archivedUsageByExecution.put(spec.executionId(), usage);
                });
        byTokenHash.put(tokenHash, grant);
        hashesByExecution.computeIfAbsent(spec.executionId(), k -> ConcurrentHashMap.newKeySet()).add(tokenHash);
        if (spec.runId() != null && !spec.runId().isBlank()) {
            hashesByRun.computeIfAbsent(spec.runId(), k -> ConcurrentHashMap.newKeySet()).add(tokenHash);
        }
        return token;
    }

    public ChannelGrant findValid(String token) {
        if (token == null || token.isBlank()) return null;
        String tokenHash = hashToken(token);
        ChannelGrant grant = byTokenHash.get(tokenHash);
        if (grant == null) return null;
        if (!grant.isValidAt(clock.instant()) || !safeCheck(grant.activeCheck())) {
            revokeByHash(tokenHash);
            return null;
        }
        return grant;
    }

    public void revoke(String token) {
        if (token == null || token.isBlank()) return;
        revokeByHash(hashToken(token));
    }

    private void revokeByHash(String tokenHash) {
        ChannelGrant grant = byTokenHash.remove(tokenHash);
        if (grant == null) return;
        grant.markRevoked();
        archivedUsageByTokenHash.put(tokenHash, grant.usageSnapshot());
        archivedUsageByExecution.put(grant.executionId(), grant.usageSnapshot());
        removeIndex(hashesByExecution, grant.executionId(), tokenHash);
        if (grant.runId() != null && !grant.runId().isBlank()) {
            removeIndex(hashesByRun, grant.runId(), tokenHash);
        }
    }

    public int revokeByExecutionId(String executionId) {
        if (executionId == null || executionId.isBlank()) return 0;
        return revokeIndexed(hashesByExecution, executionId);
    }

    public int revokeByRunId(String runId) {
        if (runId == null || runId.isBlank()) return 0;
        return revokeIndexed(hashesByRun, runId);
    }

    public int cleanupExpired() {
        Instant now = clock.instant();
        int count = 0;
        for (Map.Entry<String, ChannelGrant> entry : new HashSet<>(byTokenHash.entrySet())) {
            if (!entry.getValue().isValidAt(now)) {
                revokeByHash(entry.getKey());
                count++;
            }
        }
        return count;
    }

    public ChannelUsage usageOf(String token) {
        if (token == null || token.isBlank()) return ChannelUsage.EMPTY;
        String tokenHash = hashToken(token);
        ChannelGrant active = byTokenHash.get(tokenHash);
        if (active != null) return active.usageSnapshot();
        return archivedUsageByTokenHash.getOrDefault(tokenHash, ChannelUsage.EMPTY);
    }

    public ChannelUsage usageByExecutionId(String executionId) {
        if (executionId == null || executionId.isBlank()) return ChannelUsage.EMPTY;
        for (String tokenHash : hashesByExecution.getOrDefault(executionId, Set.of())) {
            ChannelGrant active = byTokenHash.get(tokenHash);
            if (active != null) return active.usageSnapshot();
        }
        return archivedUsageByExecution.getOrDefault(executionId, ChannelUsage.EMPTY);
    }

    private int revokeIndexed(Map<String, Set<String>> index, String key) {
        Set<String> hashes = index.remove(key);
        if (hashes == null || hashes.isEmpty()) return 0;
        int count = 0;
        for (String tokenHash : Set.copyOf(hashes)) {
            if (byTokenHash.containsKey(tokenHash)) {
                revokeByHash(tokenHash);
                count++;
            }
        }
        return count;
    }

    private static void removeIndex(Map<String, Set<String>> index, String key, String token) {
        Set<String> tokens = index.get(key);
        if (tokens != null) {
            tokens.remove(token);
            if (tokens.isEmpty()) index.remove(key, tokens);
        }
    }

    private static boolean safeCheck(BooleanSupplier activeCheck) {
        if (activeCheck == null) return true;
        try {
            return activeCheck.getAsBoolean();
        } catch (RuntimeException ex) {
            return false; // fail-closed on lease/cancel callback error
        }
    }
}
