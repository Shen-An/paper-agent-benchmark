package org.paperagent.model;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/** In-memory high-entropy channel token registry with lease/cancel callbacks (data-model.md §6).
 *  Token plaintext is used only as an in-memory map key and never logged. */
public final class ChannelTokenRegistry {
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Clock clock;
    private final Map<String, ChannelGrant> byToken = new ConcurrentHashMap<>();
    private final Map<String, Set<String>> tokensByExecution = new ConcurrentHashMap<>();
    private final Map<String, Set<String>> tokensByRun = new ConcurrentHashMap<>();
    private final Map<String, ChannelUsage> archivedUsageByToken = new ConcurrentHashMap<>();
    private final Map<String, ChannelUsage> archivedUsageByExecution = new ConcurrentHashMap<>();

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
        Instant expiresAt = clock.instant().plus(spec.ttl());
        ChannelGrant grant = new ChannelGrant(
                spec.executionId(), spec.runId(), spec.epoch(), spec.modelSnapshot(),
                spec.allowedHosts(), expiresAt, spec.upstreamTimeout(), spec.activeCheck(),
                usage -> {
                    archivedUsageByToken.put(token, usage);
                    archivedUsageByExecution.put(spec.executionId(), usage);
                });
        byToken.put(token, grant);
        tokensByExecution.computeIfAbsent(spec.executionId(), k -> ConcurrentHashMap.newKeySet()).add(token);
        if (spec.runId() != null && !spec.runId().isBlank()) {
            tokensByRun.computeIfAbsent(spec.runId(), k -> ConcurrentHashMap.newKeySet()).add(token);
        }
        return token;
    }

    public ChannelGrant findValid(String token) {
        if (token == null || token.isBlank()) return null;
        ChannelGrant grant = byToken.get(token);
        if (grant == null) return null;
        if (!grant.isValidAt(clock.instant()) || !safeCheck(grant.activeCheck())) {
            revoke(token);
            return null;
        }
        return grant;
    }

    public void revoke(String token) {
        if (token == null || token.isBlank()) return;
        ChannelGrant grant = byToken.remove(token);
        if (grant == null) return;
        grant.markRevoked();
        archivedUsageByToken.put(token, grant.usageSnapshot());
        archivedUsageByExecution.put(grant.executionId(), grant.usageSnapshot());
        removeIndex(tokensByExecution, grant.executionId(), token);
        if (grant.runId() != null && !grant.runId().isBlank()) {
            removeIndex(tokensByRun, grant.runId(), token);
        }
    }

    public int revokeByExecutionId(String executionId) {
        if (executionId == null || executionId.isBlank()) return 0;
        return revokeIndexed(tokensByExecution, executionId);
    }

    public int revokeByRunId(String runId) {
        if (runId == null || runId.isBlank()) return 0;
        return revokeIndexed(tokensByRun, runId);
    }

    public int cleanupExpired() {
        Instant now = clock.instant();
        int count = 0;
        for (Map.Entry<String, ChannelGrant> entry : new HashSet<>(byToken.entrySet())) {
            if (!entry.getValue().isValidAt(now)) {
                revoke(entry.getKey());
                count++;
            }
        }
        return count;
    }

    public ChannelUsage usageOf(String token) {
        if (token == null || token.isBlank()) return ChannelUsage.EMPTY;
        ChannelGrant active = byToken.get(token);
        if (active != null) return active.usageSnapshot();
        return archivedUsageByToken.getOrDefault(token, ChannelUsage.EMPTY);
    }

    public ChannelUsage usageByExecutionId(String executionId) {
        if (executionId == null || executionId.isBlank()) return ChannelUsage.EMPTY;
        for (String token : tokensByExecution.getOrDefault(executionId, Set.of())) {
            ChannelGrant active = byToken.get(token);
            if (active != null) return active.usageSnapshot();
        }
        return archivedUsageByExecution.getOrDefault(executionId, ChannelUsage.EMPTY);
    }

    private int revokeIndexed(Map<String, Set<String>> index, String key) {
        Set<String> tokens = index.remove(key);
        if (tokens == null || tokens.isEmpty()) return 0;
        int count = 0;
        for (String token : Set.copyOf(tokens)) {
            if (byToken.containsKey(token)) {
                revoke(token);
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
