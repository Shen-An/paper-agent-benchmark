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
        boolean explicitlyAllowed = effectiveAllowedHosts(additionalAllowedHosts).contains(host);
        if (!explicitlyAllowed) {
            // Public model APIs may be configured without a deployment-level host list,
            // but only over HTTPS and only when every resolved address is public.
            if (!"https".equalsIgnoreCase(scheme)) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.baseUrl 非白名单主机仅允许 https 协议: " + host);
            }
            try {
                InetAddress[] resolved = InetAddress.getAllByName(host);
                if (resolved.length == 0) {
                    throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                            "endpointPolicy.baseUrl 主机无法解析: " + host);
                }
                for (InetAddress addr : resolved) {
                    if (!isPublicRoutable(addr)) {
                        throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                                "endpointPolicy.baseUrl 解析到非公网地址: " + host);
                    }
                }
            } catch (UnknownHostException ex) {
                throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                        "endpointPolicy.baseUrl 主机无法解析: " + host);
            }
            return;
        }
        // Whitelisted hosts may be local/private, but still reject link-local
        // (including cloud metadata 169.254.169.254), multicast, and unspecified addresses.
        try {
            InetAddress[] resolved = InetAddress.getAllByName(host);
            for (InetAddress addr : resolved) {
                if (addr.isLinkLocalAddress() || addr.isMulticastAddress() || addr.isAnyLocalAddress()) {
                    throw new ModelChannelException(422, "INVALID_MODEL_DEPLOYMENT",
                            "endpointPolicy.baseUrl 解析到受禁地址: " + host);
                }
            }
        } catch (UnknownHostException ignored) {
            // Unresolvable whitelisted host will fail at connection time; whitelist check already passed.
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

    /** True only for globally routable unicast addresses; blocks private, loopback, CGNAT and special ranges. */
    private static boolean isPublicRoutable(InetAddress addr) {
        if (addr == null || addr.isAnyLocalAddress() || addr.isLoopbackAddress() || addr.isLinkLocalAddress()
                || addr.isMulticastAddress() || addr.isSiteLocalAddress()) {
            return false;
        }
        byte[] bytes = addr.getAddress();
        if (addr instanceof Inet4Address) return isPublicIpv4(bytes, 0);
        if (addr instanceof Inet6Address) {
            int first = bytes[0] & 0xff;
            // Transparent local proxies (e.g. Clash fake-IP mode) map public hostnames
            // into a well-known ULA prefix; keep rejecting other unique-local addresses.
            if (isProxyFakeIpv6(bytes)) return true;
            if ((first & 0xfe) == 0xfc) return false; // fc00::/7 unique local
            boolean v4Mapped = true;
            for (int i = 0; i < 10; i++) {
                if (bytes[i] != 0) { v4Mapped = false; break; }
            }
            if (v4Mapped && bytes[10] == (byte) 0xff && bytes[11] == (byte) 0xff) {
                return isPublicIpv4(bytes, 12);
            }
            return true;
        }
        return false;
    }

    private static boolean isPublicIpv4(byte[] bytes, int offset) {
        int b0 = bytes[offset] & 0xff;
        int b1 = bytes[offset + 1] & 0xff;
        if (b0 == 0 || b0 == 10 || b0 == 127 || b0 >= 224) return false;
        if (b0 == 169 && b1 == 254) return false;
        if (b0 == 172 && b1 >= 16 && b1 <= 31) return false;
        if (b0 == 192 && b1 == 168) return false;
        if (b0 == 100 && b1 >= 64 && b1 <= 127) return false; // CGNAT 100.64.0.0/10
        // 198.18.0.0/15 is commonly used as the fake-IP pool of local transparent
        // proxies for public hostnames; private/loopback ranges remain blocked above.
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true;
        return true;
    }

    private static boolean isProxyFakeIpv6(byte[] bytes) {
        // Clash fake-IPv6 prefix: fdfe:dcba:9876::/48
        return bytes.length == 16
                && (bytes[0] & 0xff) == 0xfd && (bytes[1] & 0xff) == 0xfe
                && (bytes[2] & 0xff) == 0xdc && (bytes[3] & 0xff) == 0xba
                && (bytes[4] & 0xff) == 0x98 && (bytes[5] & 0xff) == 0x76;
    }
}
