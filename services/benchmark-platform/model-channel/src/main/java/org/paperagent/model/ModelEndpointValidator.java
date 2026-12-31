package org.paperagent.model;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/** SSRF-safe endpoint and model-mode validation (data-model.md ModelEndpointValidator.*). */
public final class ModelEndpointValidator {
    public static final Set<String> DEFAULT_ALLOWED_HOSTS = Set.of(
            "127.0.0.1", "localhost", "host.docker.internal");
    public static final Set<String> SUPPORTED_MODEL_MODES = Set.of(
            "PLATFORM_GATEWAY", "LOCAL_ENDPOINT", "BYOK");

    private ModelEndpointValidator() {}

    public static Set<String> effectiveAllowedHosts(Set<String> additionalAllowedHosts) {
        Set<String> hosts = new LinkedHashSet<>(DEFAULT_ALLOWED_HOSTS);
        if (additionalAllowedHosts != null) {
            for (String raw : additionalAllowedHosts) {
                if (raw == null || raw.isBlank()) continue;
                String host = normalizeHost(raw.trim());
                if (!host.isEmpty()) hosts.add(host);
            }
        }
        return Collections.unmodifiableSet(hosts);
    }

    public static void validateModelMode(String modelMode) {
        if (modelMode == null || !SUPPORTED_MODEL_MODES.contains(modelMode)) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "不支持的 modelMode，仅允许 PLATFORM_GATEWAY、LOCAL_ENDPOINT、BYOK，实际="
                            + (modelMode == null ? "null" : modelMode));
        }
    }

    public static void validateBaseUrl(String baseUrl, Set<String> additionalAllowedHosts) {
        if (baseUrl == null || baseUrl.isBlank()) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", "endpointPolicy.baseUrl 不能为空");
        }
        URI uri;
        try {
            uri = new URI(baseUrl.trim());
        } catch (Exception ex) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT", "endpointPolicy.baseUrl 不是合法 URI");
        }
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.baseUrl 仅允许 http/https 协议，实际=" + (scheme == null ? "null" : scheme));
        }
        if (uri.getUserInfo() != null) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.baseUrl 不允许包含 userinfo");
        }
        String rawHost = uri.getHost();
        if (rawHost == null || rawHost.isBlank()) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.baseUrl 缺少合法主机");
        }
        String host = normalizeHost(rawHost);
        if (!isAscii(host)) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.baseUrl 主机名不允许非 ASCII 字符");
        }
        // Exact host equality only; never endsWith / suffix matching (SSRF defense).
        if (!effectiveAllowedHosts(additionalAllowedHosts).contains(host)) {
            throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                    "endpointPolicy.baseUrl 主机不在安全白名单内: " + host);
        }
        // Reject link-local (including cloud metadata 169.254.169.254), multicast, and unspecified addresses.
        try {
            InetAddress[] resolved = InetAddress.getAllByName(host);
            for (InetAddress addr : resolved) {
                if (addr.isLinkLocalAddress() || addr.isMulticastAddress() || addr.isAnyLocalAddress()) {
                    throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                            "endpointPolicy.baseUrl 解析到受禁地址: " + host);
                }
            }
        } catch (UnknownHostException ignored) {
            // Unresolvable host will fail at connection time; whitelist check already passed.
        }
    }

    public static void requireUsableForCloudRun(ModelSnapshot snapshot, Set<String> additionalAllowedHosts) {
        if (snapshot == null || !snapshot.enabled()) {
            throw new ModelChannelException(422, "MODEL_DEPLOYMENT_UNAVAILABLE", "模型快照不存在或已停用");
        }
        if (!"LOCAL_ENDPOINT".equals(snapshot.modelMode())) {
            throw new ModelChannelException(422, "MODEL_DEPLOYMENT_UNAVAILABLE",
                    "当前云端评测仅支持 LOCAL_ENDPOINT 模型快照，实际模式=" + snapshot.modelMode());
        }
        try {
            validateBaseUrl(snapshot.baseUrl(), additionalAllowedHosts);
        } catch (ModelChannelException ex) {
            throw new ModelChannelException(422, "MODEL_DEPLOYMENT_UNAVAILABLE",
                    "模型端点地址不符合安全白名单要求: " + ex.getMessage());
        }
    }

    private static String normalizeHost(String raw) {
        String host = raw.trim().toLowerCase(Locale.ROOT);
        if (host.startsWith("[") && host.endsWith("]") && host.length() > 2) {
            host = host.substring(1, host.length() - 1);
        }
        if (host.indexOf(':') >= 0) {
            try {
                InetAddress addr = InetAddress.getByName(host);
                if (addr instanceof Inet4Address v4) {
                    return v4.getHostAddress();
                }
                if (addr instanceof Inet6Address v6) {
                    byte[] bytes = v6.getAddress();
                    // Check IPv4-mapped IPv6 (::ffff:a.b.c.d)
                    boolean v4Mapped = true;
                    for (int i = 0; i < 10; i++) {
                        if (bytes[i] != 0) { v4Mapped = false; break; }
                    }
                    if (v4Mapped && bytes[10] == (byte) 0xff && bytes[11] == (byte) 0xff) {
                        return (bytes[12] & 0xff) + "." + (bytes[13] & 0xff) + "."
                                + (bytes[14] & 0xff) + "." + (bytes[15] & 0xff);
                    }
                    return v6.getHostAddress().toLowerCase(Locale.ROOT);
                }
            } catch (UnknownHostException ignored) {
                // fall back to original normalized string
            }
        }
        if (host.startsWith("::ffff:") && host.length() > 7) {
            String tail = host.substring(7);
            if (tail.matches("[0-9a-f]{1,4}:[0-9a-f]{1,4}")) {
                String[] parts = tail.split(":");
                int hi = Integer.parseInt(parts[0], 16);
                int lo = Integer.parseInt(parts[1], 16);
                host = ((hi >> 8) & 0xff) + "." + (hi & 0xff) + "."
                        + ((lo >> 8) & 0xff) + "." + (lo & 0xff);
            }
        }
        return host;
    }

    private static boolean isAscii(String value) {
        for (int i = 0; i < value.length(); i++) {
            if (value.charAt(i) > 0x7f) return false;
        }
        return true;
    }
}
