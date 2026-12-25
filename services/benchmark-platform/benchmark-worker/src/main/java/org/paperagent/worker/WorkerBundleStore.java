package org.paperagent.worker;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.paperagent.sandbox.BundleDigests;

/**
 * R05 (010): Worker-side candidate bundle downloader, safe unpacker, digest verifier and LRU cache.
 * Unpacked directories are named &lt;bundleStoreDir&gt;/&lt;bundleDigest&gt; so hostBindSource =
 * &lt;bundleStoreHostDir&gt;/&lt;bundleDigest&gt; points to the same files from the host docker daemon.
 */
public final class WorkerBundleStore {
    private static final long MAX_ZIP_BYTES = 32L * 1024 * 1024;
    private static final long MAX_UNCOMPRESSED_BYTES = 64L * 1024 * 1024;
    private static final int MAX_ENTRIES = 2000;

    public static final class BundlePreparationException extends RuntimeException {
        private final String code;
        public BundlePreparationException(String code, String message, Throwable cause) {
            super(message, cause);
            this.code = code;
        }
        public String code() { return code; }
    }

    public record PreparedBundle(Path localDir, String hostBindSource, String bundleDigest) {}

    private final Path bundleStoreDir;
    private final Path bundleStoreHostDir;
    private final int bundleCacheMax;
    private final Function<String, byte[]> downloader;
    private final Map<String, Long> lastUsed = new HashMap<>();
    private final Set<String> activeDigests = new HashSet<>();
    private final AtomicLong clock = new AtomicLong(System.currentTimeMillis());

    public WorkerBundleStore(String bundleStoreDir, String bundleStoreHostDir, int bundleCacheMax,
                             Function<String, byte[]> downloader) {
        this.bundleStoreDir = Path.of(bundleStoreDir == null || bundleStoreDir.isBlank()
                ? "/var/lib/pa-worker/bundles" : bundleStoreDir).toAbsolutePath().normalize();
        this.bundleStoreHostDir = Path.of(bundleStoreHostDir == null || bundleStoreHostDir.isBlank()
                ? "/home/shenan/paper-agent-bundles" : bundleStoreHostDir).toAbsolutePath().normalize();
        this.bundleCacheMax = Math.max(1, bundleCacheMax);
        this.downloader = downloader;
        // Lazily create bundleStoreDir inside prepare() only when a candidate bundle is actually used.
    }

    public synchronized void retain(String digest) {
        activeDigests.add(digest);
    }

    public synchronized void release(String digest) {
        activeDigests.remove(digest);
        evictIfNeeded();
    }

    /** Download (if not cached), verify canonical digest and atomically place into cache. */
    public synchronized PreparedBundle prepare(String objectKey, String expectedBundleDigest) {
        if (expectedBundleDigest == null || !expectedBundleDigest.matches("^[0-9a-f]{64}$")) {
            throw new BundlePreparationException("BUNDLE_DIGEST_MISMATCH",
                    "候选 bundleDigest 必须为 64 位小写 hex: " + expectedBundleDigest, null);
        }
        if (objectKey == null || !objectKey.startsWith("rsi/bundles/") || !objectKey.endsWith(".zip")
                || objectKey.contains("..") || objectKey.contains("\\")) {
            throw new BundlePreparationException("INVALID_BUNDLE_ARCHIVE", "非法候选包 objectKey: " + objectKey, null);
        }

        Path target = bundleStoreDir.resolve(expectedBundleDigest);
        if (Files.isDirectory(target)) {
            String existingDigest = computeDigest(target);
            if (expectedBundleDigest.equals(existingDigest)) {
                touch(expectedBundleDigest);
                return new PreparedBundle(target, hostPathFor(expectedBundleDigest), expectedBundleDigest);
            }
            deleteTreeQuietly(target);
        }

        byte[] zipBytes;
        try {
            zipBytes = downloader.apply(objectKey);
        } catch (RuntimeException ex) {
            throw new BundlePreparationException("BUNDLE_DOWNLOAD_FAILED",
                    "从对象存储下载候选包失败 " + objectKey + ": " + safeMsg(ex), ex);
        }
        if (zipBytes == null || zipBytes.length == 0 || zipBytes.length > MAX_ZIP_BYTES) {
            throw new BundlePreparationException("INVALID_BUNDLE_ARCHIVE",
                    "下载的候选包大小为空或超过 32MB 上限", null);
        }

        try {
            Files.createDirectories(bundleStoreDir);
        } catch (IOException e) {
            throw new BundlePreparationException("BUNDLE_STORE_UNAVAILABLE", "无法创建候选包缓存目录 " + bundleStoreDir + ": " + safeMsg(e), e);
        }
        Path tmp = bundleStoreDir.resolve(".tmp-" + expectedBundleDigest + "-" + UUID.randomUUID().toString().substring(0, 8));
        try {
            Files.createDirectories(tmp);
            unpackSafely(zipBytes, tmp);
            String actual = computeDigest(tmp);
            if (!expectedBundleDigest.equals(actual)) {
                deleteTreeQuietly(tmp);
                throw new BundlePreparationException("BUNDLE_DIGEST_MISMATCH",
                        "候选包内容摘要与声明 bundleDigest 不一致（期望 " + expectedBundleDigest + "，实际 " + actual + "）", null);
            }
            deleteTreeQuietly(target);
            try {
                Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE);
            } catch (java.nio.file.AtomicMoveNotSupportedException ex) {
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
            }
            touch(expectedBundleDigest);
            evictIfNeeded();
            return new PreparedBundle(target, hostPathFor(expectedBundleDigest), expectedBundleDigest);
        } catch (BundlePreparationException ex) {
            deleteTreeQuietly(tmp);
            throw ex;
        } catch (Exception ex) {
            deleteTreeQuietly(tmp);
            throw new BundlePreparationException("INVALID_BUNDLE_ARCHIVE", "候选包解包失败: " + safeMsg(ex), ex);
        }
    }

    private String hostPathFor(String digest) {
        return bundleStoreHostDir.resolve(digest).normalize().toString();
    }

    private static String computeDigest(Path dir) {
        try {
            return BundleDigests.computeBundleDigest(dir);
        } catch (RuntimeException ex) {
            throw new BundlePreparationException("BUNDLE_DIGEST_MISMATCH", "无法计算目录规范摘要: " + safeMsg(ex), ex);
        }
    }

    private void touch(String digest) {
        lastUsed.put(digest, clock.incrementAndGet());
    }

    private void evictIfNeeded() {
        if (lastUsed.size() <= bundleCacheMax) return;
        List<Map.Entry<String, Long>> entries = new ArrayList<>(lastUsed.entrySet());
        entries.sort(Comparator.comparingLong(Map.Entry::getValue));
        for (Map.Entry<String, Long> e : entries) {
            if (lastUsed.size() <= bundleCacheMax) break;
            String d = e.getKey();
            if (activeDigests.contains(d)) continue;
            deleteTreeQuietly(bundleStoreDir.resolve(d));
            lastUsed.remove(d);
        }
    }

    static void unpackSafely(byte[] zipBytes, Path destDir) {
        Set<String> seen = new HashSet<>();
        long total = 0L;
        int count = 0;
        byte[] buf = new byte[8192];
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zin.getNextEntry()) != null) {
                count++;
                if (count > MAX_ENTRIES) throw new IllegalArgumentException("zip entry count exceeds 2000");
                String name = entry.getName();
                if (name == null || name.isEmpty() || name.startsWith("/") || name.contains("\\")
                        || (name.length() >= 2 && Character.isLetter(name.charAt(0)) && name.charAt(1) == ':')) {
                    throw new IllegalArgumentException("illegal zip entry name: " + name);
                }
                String clean = name.endsWith("/") ? name.substring(0, name.length() - 1) : name;
                for (String seg : clean.split("/", -1)) {
                    if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                        throw new IllegalArgumentException("unsafe zip path segment in: " + name);
                    }
                }
                if (entry.isDirectory() || name.endsWith("/")) continue;
                if (!seen.add(clean)) throw new IllegalArgumentException("duplicate zip entry: " + clean);
                Path out = destDir.resolve(clean).normalize();
                if (!out.startsWith(destDir)) throw new IllegalArgumentException("zip slip: " + name);
                Files.createDirectories(out.getParent());
                try (OutputStream os = Files.newOutputStream(out)) {
                    int n;
                    while ((n = zin.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_UNCOMPRESSED_BYTES) throw new IllegalArgumentException("uncompressed size exceeds 64MB");
                        os.write(buf, 0, n);
                    }
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("zip read failed: " + safeMsg(e), e);
        }
    }

    private static void deleteTreeQuietly(Path dir) {
        if (dir == null) return;
        try {
            if (!Files.exists(dir)) return;
            Files.walkFileTree(dir, new SimpleFileVisitor<Path>() {
                @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                    Files.deleteIfExists(file);
                    return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult postVisitDirectory(Path d, IOException exc) throws IOException {
                    Files.deleteIfExists(d);
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (Exception ignored) { }
    }

    private static String safeMsg(Throwable t) { return t == null || t.getMessage() == null ? String.valueOf(t) : t.getMessage(); }
}
