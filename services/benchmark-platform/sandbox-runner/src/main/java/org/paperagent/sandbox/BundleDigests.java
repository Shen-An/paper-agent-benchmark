package org.paperagent.sandbox;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

/**
 * Canonical paper-agent bundle digest utilities (specs/010-rsi-candidate-evaluation).
 *
 * <p>The canonical digest of a bundle file tree is computed by sorting every regular file by
 * relative POSIX path (UTF-8 bytewise, unsigned), then hashing each entry
 * {@code relativePath + "\0" + sha256hex(fileBytes) + "\n"} into an outer SHA-256. This mirrors
 * {@code scripts/prepare-bundle.py} and {@code docker/run-meta.mjs} exactly.</p>
 */
public final class BundleDigests {

    private static final HexFormat HEX = HexFormat.of();

    private BundleDigests() {}

    /**
     * Computes the deterministic bundle digest of the regular files under {@code bundleDir}.
     * Symbolic links or other non-regular files are rejected (matching the original
     * {@link SandboxRunner#computeBundleDigest(Path)} behavior).
     */
    public static String computeBundleDigest(Path bundleDir) {
        try {
            List<String> rels = new ArrayList<>();
            Files.walkFileTree(bundleDir, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                    if (Files.isSymbolicLink(file) || !attrs.isRegularFile()) {
                        throw new IOException("bundle contains non-regular file: " + file);
                    }
                    rels.add(bundleDir.relativize(file).toString().replace('\\', '/'));
                    return FileVisitResult.CONTINUE;
                }
            });
            rels.sort((a, b) -> Arrays.compareUnsigned(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8)));
            MessageDigest outer = MessageDigest.getInstance("SHA-256");
            for (String rel : rels) {
                outer.update(rel.getBytes(StandardCharsets.UTF_8));
                outer.update((byte) 0);
                outer.update(sha256File(bundleDir.resolve(rel)).getBytes(StandardCharsets.US_ASCII));
                outer.update((byte) '\n');
            }
            return HEX.formatHex(outer.digest());
        } catch (IOException | NoSuchAlgorithmException e) {
            throw new IllegalStateException("cannot compute bundle digest for " + bundleDir, e);
        }
    }

    /**
     * Computes the same canonical digest over an in-memory map of relative POSIX path to file bytes.
     *
     * @throws IllegalArgumentException when a key is null, empty, absolute, contains a backslash,
     *         an empty segment, a {@code "."} segment or a {@code ".."} segment; or when a value is null
     */
    public static String computeBundleDigestForFiles(Map<String, byte[]> files) {
        if (files == null) {
            throw new IllegalArgumentException("files must not be null");
        }
        List<String> rels = new ArrayList<>(files.size());
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            String rel = e.getKey();
            validateRelativePath(rel);
            if (e.getValue() == null) {
                throw new IllegalArgumentException("file content must not be null: " + rel);
            }
            rels.add(rel);
        }
        rels.sort((a, b) -> Arrays.compareUnsigned(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8)));
        try {
            MessageDigest outer = MessageDigest.getInstance("SHA-256");
            for (String rel : rels) {
                outer.update(rel.getBytes(StandardCharsets.UTF_8));
                outer.update((byte) 0);
                outer.update(sha256Hex(files.get(rel)).getBytes(StandardCharsets.US_ASCII));
                outer.update((byte) '\n');
            }
            return HEX.formatHex(outer.digest());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static void validateRelativePath(String rel) {
        if (rel == null || rel.isEmpty()) {
            throw new IllegalArgumentException("bundle relative path must not be empty");
        }
        if (rel.indexOf('\0') >= 0 || rel.indexOf('\n') >= 0 || rel.indexOf('\r') >= 0) {
            throw new IllegalArgumentException("bundle relative path must not contain control characters: " + rel);
        }
        if (rel.indexOf('\\') >= 0) {
            throw new IllegalArgumentException("bundle relative path must use '/' separators: " + rel);
        }
        if (rel.startsWith("/") || (rel.length() >= 2 && rel.charAt(1) == ':')) {
            throw new IllegalArgumentException("bundle relative path must not be absolute: " + rel);
        }
        for (String segment : rel.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                throw new IllegalArgumentException("bundle relative path contains an invalid segment: " + rel);
            }
        }
    }

    /** Lowercase hex SHA-256 of {@code bytes}. */
    public static String sha256Hex(byte[] bytes) {
        if (bytes == null) {
            throw new IllegalArgumentException("bytes must not be null");
        }
        try {
            return HEX.formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /** Lowercase hex SHA-256 of the regular file at {@code file}. */
    public static String sha256File(Path file) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = Files.newInputStream(file)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    md.update(buf, 0, n);
                }
            }
            return HEX.formatHex(md.digest());
        } catch (IOException | NoSuchAlgorithmException e) {
            throw new IllegalStateException("cannot hash " + file, e);
        }
    }
}
