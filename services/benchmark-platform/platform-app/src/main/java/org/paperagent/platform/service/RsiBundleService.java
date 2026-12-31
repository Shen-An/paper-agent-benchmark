package org.paperagent.platform.service;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import org.paperagent.platform.domain.AgentRelease;
import org.paperagent.platform.domain.RsiExperiment;
import org.paperagent.platform.domain.RsiRound;
import org.paperagent.platform.repository.AgentRepository;
import org.paperagent.platform.repository.RsiExperimentRepository;
import org.paperagent.platform.repository.RsiRoundRepository;
import org.paperagent.platform.security.RsiTokenService;
import org.paperagent.platform.storage.S3ObjectStore;
import org.paperagent.platform.web.ApiException;
import org.paperagent.sandbox.BundleDigests;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** R05 (010): Candidate bundle upload, independent zip/diff/Target verification and S3 persistence. */
@Service
public class RsiBundleService {
    private static final long MAX_ZIP_BYTES = 32L * 1024 * 1024;
    private static final long MAX_UNCOMPRESSED_BYTES = 64L * 1024 * 1024;
    private static final int MAX_ENTRIES = 2000;
    private static final long MAX_SINGLE_FILE_BYTES = 65536L;
    private static final List<String> REQUIRED_FILES = List.of(
            "bundle.yaml", "agent.yaml", "dependencies.lock",
            "plugins/paper-instructions/index.js", "plugins/paper-instructions/package.json",
            "plugins/paper-instructions/AGENTS.md", "plugins/paper-instructions/prompts/paper-behavior.md");
    private static final List<String> PROTECTED_PATTERNS = List.of(
            "bundle.yaml", "agent.yaml", "dependencies.lock", "**/AGENTS.md", "**/package.json",
            "**/index.js", "**/cordis.patch.yml", "**/.env", "**/.env.*");
    private static final Set<String> FORBIDDEN_SEGMENTS = Set.of(
            ".git", "node_modules", "__pycache__", ".dsh", ".rsi", ".ssh", ".aws");
    private static final String BEHAVIOR_REL = "plugins/paper-instructions/prompts/paper-behavior.md";

    private final RsiExperimentRepository rsi;
    private final RsiRoundRepository rounds;
    private final AgentRepository agents;
    private final ObjectMapper mapper;
    private final BundleObjectStore store;

    public RsiBundleService(RsiExperimentRepository rsi, RsiRoundRepository rounds, AgentRepository agents,
                            ObjectProvider<S3ObjectStore> s3Provider, ObjectMapper mapper,
                            @Value("${paper-agent.rsi.local-bundle-store-dir:}") String localStoreDir) {
        this.rsi = rsi;
        this.rounds = rounds;
        this.agents = agents;
        this.mapper = mapper;
        S3ObjectStore s3 = s3Provider.getIfAvailable();
        if (s3 != null) {
            this.store = new S3BackedStore(s3);
        } else {
            Path rootDir;
            try {
                rootDir = localStoreDir != null && !localStoreDir.isBlank()
                        ? Path.of(localStoreDir).toAbsolutePath().normalize()
                        : Files.createTempDirectory("pa-rsi-bundle-local-store");
                Files.createDirectories(rootDir);
            } catch (IOException e) {
                throw new IllegalStateException("Cannot initialize local bundle store", e);
            }
            this.store = new LocalBackedStore(rootDir);
        }
    }

    public record BundleUploadResult(boolean created, Map<String, Object> body) {}

    interface BundleObjectStore {
        boolean exists(String key);
        long size(String key);
        String sha256(String key);
        byte[] get(String key);
        void put(String key, byte[] bytes);
    }

    private static final class S3BackedStore implements BundleObjectStore {
        private final S3ObjectStore s3;
        S3BackedStore(S3ObjectStore s3) { this.s3 = s3; }
        @Override public boolean exists(String key) { return s3.exists(key); }
        @Override public long size(String key) { return s3.stat(key).size(); }
        @Override public String sha256(String key) { return s3.stat(key).sha256(); }
        @Override public byte[] get(String key) { return s3.get(key).bytes(); }
        @Override public void put(String key, byte[] bytes) { s3.put(key, bytes, "application/zip"); }
    }

    private static final class LocalBackedStore implements BundleObjectStore {
        private final Path root;
        LocalBackedStore(Path root) { this.root = root; }
        private Path resolve(String key) {
            if (key == null || key.startsWith("/") || key.contains("..") || key.contains("\\")) {
                throw new IllegalArgumentException("unsafe bundle object key");
            }
            Path p = root.resolve(key).normalize();
            if (!p.startsWith(root)) throw new IllegalArgumentException("bundle key escapes store root");
            return p;
        }
        @Override public boolean exists(String key) { return Files.isRegularFile(resolve(key)); }
        @Override public long size(String key) {
            try { return Files.size(resolve(key)); } catch (IOException e) { throw new IllegalStateException(e); }
        }
        @Override public String sha256(String key) {
            return BundleDigests.sha256File(resolve(key));
        }
        @Override public byte[] get(String key) {
            try { return Files.readAllBytes(resolve(key)); } catch (IOException e) { throw new IllegalStateException(e); }
        }
        @Override public void put(String key, byte[] bytes) {
            try {
                Path p = resolve(key);
                Files.createDirectories(p.getParent());
                Path tmp = p.resolveSibling(p.getFileName() + ".tmp-" + System.nanoTime());
                Files.write(tmp, bytes);
                try {
                    Files.move(tmp, p, java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                            java.nio.file.StandardCopyOption.ATOMIC_MOVE);
                } catch (java.nio.file.AtomicMoveNotSupportedException ex) {
                    Files.move(tmp, p, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
            } catch (IOException e) { throw new IllegalStateException(e); }
        }
    }

    public void seedBaselineBundle(String bundleDigest, byte[] baselineZipBytes) {
        String key = "rsi/base-bundles/" + bundleDigest + ".zip";
        if (!store.exists(key)) store.put(key, baselineZipBytes);
    }

    public Map<String, Object> requireCandidateArtifact(String bundleDigest) {
        String key = "rsi/bundles/" + bundleDigest + ".zip";
        if (!store.exists(key)) {
            throw new ApiException(422, "BUNDLE_ARTIFACT_MISSING",
                    "候选 Bundle 未在对象存储中找到（请先上传 /internal/v1/rsi/bundles）: " + key,
                    Map.of("objectKey", key));
        }
        long size;
        try {
            size = store.size(key);
        } catch (RuntimeException ex) {
            throw new ApiException(422, "BUNDLE_ARTIFACT_MISSING", "候选 Bundle 对象元数据不可读: " + key);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("objectKey", key);
        out.put("sizeBytes", Math.max(1L, size));
        return out;
    }

    public BundleUploadResult upload(String experimentId, String parentCandidateVersion, MultipartFile file,
                                     RsiTokenService.RsiAuth auth) {
        if (auth == null || !RsiTokenService.ROLE_RUNNER.equals(auth.role())) {
            throw new ApiException(403, "FORBIDDEN", "上传候选 Bundle 需要本实验 RSI_RUNNER 令牌");
        }
        if (experimentId == null || experimentId.isBlank() || !experimentId.equals(auth.experimentId())) {
            throw new ApiException(403, "FORBIDDEN", "experimentId 与令牌绑定实验不一致");
        }
        RsiExperiment exp = rsi.findById(experimentId);
        if (exp == null) throw new ApiException(404, "RSI_EXPERIMENT_NOT_FOUND", "RSI 实验不存在: " + experimentId);
        if (Set.of("COMPLETED", "FAILED", "CANCELLED").contains(exp.executionStatus())) {
            throw new ApiException(409, "INVALID_RSI_TRANSITION", "实验已处于终态，不能继续上传候选 Bundle: " + exp.executionStatus());
        }
        if (file == null || file.isEmpty()) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "bundle 文件字段不能为空");
        }
        byte[] zipBytes;
        try {
            zipBytes = file.getBytes();
        } catch (IOException e) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "读取 bundle 上传内容失败");
        }

        AgentRelease baseRelease = agents.findRelease(exp.baseReleaseId());
        if (baseRelease == null || baseRelease.bundleDigest() == null) {
            throw new ApiException(422, "AGENT_SUITE_INCOMPATIBLE", "实验基线发布不存在或缺少 bundleDigest");
        }

        Path candDir = null;
        Path baseDir = null;
        Path parentDir = null;
        try {
            candDir = Files.createTempDirectory("rsi-cand-unpack-");
            Set<String> candFiles = extractZipSafely(zipBytes, candDir);

            String bundleDigest = BundleDigests.computeBundleDigest(candDir);
            List<String> allowedPaths = allowedPathsForScope(exp.targetScope());

            String baseKey = "rsi/base-bundles/" + baseRelease.bundleDigest() + ".zip";
            if (!store.exists(baseKey)) {
                throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE",
                        "平台缺少基线参考 Bundle（请先上传 " + baseKey + "，可运行 prepare-rsi-baseline.py）");
            }
            baseDir = Files.createTempDirectory("rsi-base-unpack-");
            extractZipSafely(store.get(baseKey), baseDir);
            String actualBaseDigest = BundleDigests.computeBundleDigest(baseDir);
            if (!baseRelease.bundleDigest().equals(actualBaseDigest)) {
                throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "基线参考包摘要与发布 bundleDigest 不一致");
            }

            List<String> diffFromBase = diffPaths(baseDir, candDir);
            List<String> violated = new ArrayList<>();
            for (String p : diffFromBase) {
                if (!allowedPaths.contains(p) || isProtectedPath(p)) violated.add(p);
            }
            for (String p : diffFromBase) {
                if (!allowedPaths.contains(p)) continue;
                Path f = candDir.resolve(p);
                long size;
                try { size = Files.size(f); } catch (IOException e) { size = -1; }
                if (size <= 0 || size > MAX_SINGLE_FILE_BYTES || !isValidUtf8(f)) {
                    if (!violated.contains(p)) violated.add(p);
                }
            }
            if (!violated.isEmpty()) {
                Collections.sort(violated);
                Map<String, Object> ext = new LinkedHashMap<>();
                ext.put("violatedPaths", violated);
                throw new ApiException(422, "RSI_TARGET_VIOLATION",
                        "候选修改了保护文件或非白名单路径: " + String.join(", ", violated.stream().limit(5).toList()), ext);
            }

            int maxChangedFiles = Math.max(1, Math.min(4, allowedPaths.size()));
            String parentLabel = parentCandidateVersion == null ? null : parentCandidateVersion.trim();
            boolean parentIsBaseline = parentLabel == null || parentLabel.isEmpty()
                    || parentLabel.equals(baseRelease.releaseId()) || parentLabel.equals(baseRelease.version());
            if (!parentIsBaseline) {
                RsiRound parentRound = rounds.findByCandidate(experimentId, parentLabel);
                if (parentRound == null) {
                    throw new ApiException(422, "RSI_CANDIDATE_UNREGISTERED",
                            "parentCandidateVersion 未在本实验轮次中登记: " + parentLabel);
                }
                String parentDigest = parentRound.bundleDigest();
                if (parentDigest == null || parentDigest.isBlank()
                        || !store.exists("rsi/bundles/" + parentDigest + ".zip")) {
                    throw new ApiException(422, "RSI_CANDIDATE_UNREGISTERED",
                            "父候选 Bundle 对象不存在，无法做增量复核: " + parentLabel);
                }
                parentDir = Files.createTempDirectory("rsi-parent-unpack-");
                extractZipSafely(store.get("rsi/bundles/" + parentDigest + ".zip"), parentDir);
                String computedParentDigest = BundleDigests.computeBundleDigest(parentDir);
                if (!parentDigest.equals(computedParentDigest)) {
                    throw new ApiException(422, "BUNDLE_DIGEST_MISMATCH", "父候选 Bundle 实际摘要与轮次登记不一致");
                }
                List<String> stepDiff = diffPaths(parentDir, candDir);
                long changedBytes = 0;
                for (String p : stepDiff) {
                    Path pf = parentDir.resolve(p);
                    Path cf = candDir.resolve(p);
                    if (Files.isRegularFile(cf)) changedBytes += Files.size(cf);
                    else if (Files.isRegularFile(pf)) changedBytes += Files.size(pf);
                }
                if (stepDiff.size() > maxChangedFiles || changedBytes > MAX_SINGLE_FILE_BYTES) {
                    Map<String, Object> ext = new LinkedHashMap<>();
                    ext.put("violatedPaths", stepDiff);
                    ext.put("changedFiles", stepDiff.size());
                    ext.put("maxChangedFiles", maxChangedFiles);
                    ext.put("changedBytes", changedBytes);
                    ext.put("maxChangedBytes", MAX_SINGLE_FILE_BYTES);
                    throw new ApiException(422, "RSI_TARGET_VIOLATION",
                            "单轮增量超限（文件数 " + stepDiff.size() + "/" + maxChangedFiles
                                    + "，字节 " + changedBytes + "/" + MAX_SINGLE_FILE_BYTES + "）", ext);
                }
            }

            byte[] canonicalZip = buildCanonicalZipFromDir(candDir, candFiles);
            zipBytes = null;
            String canonicalSha = org.paperagent.platform.storage.S3ObjectStoreImpl.sha256Hex(canonicalZip);
            String objectKey = "rsi/bundles/" + bundleDigest + ".zip";
            boolean created = true;
            if (store.exists(objectKey)) {
                String existingSha = store.sha256(objectKey);
                if (canonicalSha.equalsIgnoreCase(existingSha)) {
                    created = false;
                } else {
                    store.put(objectKey, canonicalZip);
                }
            } else {
                store.put(objectKey, canonicalZip);
            }
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("bundleDigest", bundleDigest);
            body.put("objectKey", objectKey);
            body.put("sizeBytes", canonicalZip.length);
            body.put("fileCount", candFiles.size());
            return new BundleUploadResult(created, body);
        } catch (ApiException ex) {
            throw ex;
        } catch (IOException e) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "解压或读取 Bundle 失败: " + safe(e.getMessage()));
        } catch (RuntimeException ex) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "处理 Bundle 失败: " + safe(ex.getMessage()));
        } finally {
            deleteTreeQuietly(candDir);
            deleteTreeQuietly(baseDir);
            deleteTreeQuietly(parentDir);
        }
    }

    private static String safe(String s) { return s == null ? "unknown" : s.substring(0, Math.min(200, s.length())); }

    public static Set<String> extractZipSafely(byte[] zipBytes, Path destDir) {
        if (zipBytes == null || zipBytes.length == 0 || zipBytes.length > MAX_ZIP_BYTES) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 大小超限或为空（上限 32MB）");
        }
        Map<String, Integer> unixModes = readUnixModesFromCentralDirectory(zipBytes);
        Set<String> files = new TreeSet<>();
        long totalBytes = 0L;
        int entryCount = 0;
        byte[] buffer = new byte[8192];
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(zipBytes), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zin.getNextEntry()) != null) {
                entryCount++;
                if (entryCount > MAX_ENTRIES) {
                    throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 条目数超过 2000 上限");
                }
                String rawName = entry.getName();
                validateEntryPath(rawName);
                String normName = rawName.endsWith("/") ? rawName.substring(0, rawName.length() - 1) : rawName;
                boolean isDirEntry = entry.isDirectory() || rawName.endsWith("/");
                Integer mode = unixModes.get(normName);
                if (mode != null) {
                    int fileType = (mode >>> 16) & 0xF000;
                    boolean allowedDir = isDirEntry && (fileType == 0 || fileType == 0x4000);
                    boolean allowedFile = !isDirEntry && (fileType == 0 || fileType == 0x8000);
                    if (!allowedDir && !allowedFile) {
                        throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE",
                                "拒绝软链接或非常规文件类型条目: " + rawName);
                    }
                }
                if (isDirEntry) {
                    continue;
                }
                if (!files.add(normName)) {
                    throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 含重复路径条目: " + normName);
                }
                Path out = destDir.resolve(normName).normalize();
                if (!out.startsWith(destDir)) {
                    throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 路径逃逸: " + rawName);
                }
                Files.createDirectories(out.getParent());
                try (OutputStream os = Files.newOutputStream(out)) {
                    int n;
                    while ((n = zin.read(buffer)) != -1) {
                        totalBytes += n;
                        if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
                            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 解压总字节超过 64MB 上限");
                        }
                        os.write(buffer, 0, n);
                    }
                }
            }
        } catch (ApiException ex) {
            throw ex;
        } catch (IOException e) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 损坏或无法读取: " + safe(e.getMessage()));
        }

        for (String required : REQUIRED_FILES) {
            if (!files.contains(required)) {
                throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "候选包缺少必需文件: " + required);
            }
            try {
                if (Files.size(destDir.resolve(required)) <= 0) {
                    throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "候选包必需文件为空: " + required);
                }
            } catch (IOException e) {
                throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "读取必需文件失败: " + required);
            }
        }
        return files;
    }

    private static void validateEntryPath(String name) {
        if (name == null || name.isEmpty() || name.startsWith("/") || name.contains("\\")) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "非法 zip 路径: " + name);
        }
        if (name.length() >= 2 && Character.isLetter(name.charAt(0)) && name.charAt(1) == ':') {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "非法盘符路径: " + name);
        }
        String trimmed = name.endsWith("/") ? name.substring(0, name.length() - 1) : name;
        if (trimmed.isEmpty()) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "非法空目录条目");
        }
        String[] segs = trimmed.split("/", -1);
        for (String seg : segs) {
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 路径包含空段/点段: " + name);
            }
            if (FORBIDDEN_SEGMENTS.contains(seg)) {
                throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 路径包含禁用目录: " + name);
            }
        }
        String leaf = segs[segs.length - 1];
        if (leaf.equals(".env") || leaf.startsWith(".env.") || leaf.equals(".npmrc") || leaf.equals("id_rsa")
                || leaf.endsWith(".pem") || leaf.endsWith(".key")) {
            throw new ApiException(422, "INVALID_BUNDLE_ARCHIVE", "zip 包含敏感配置文件: " + name);
        }
    }

    private static Map<String, Integer> readUnixModesFromCentralDirectory(byte[] zip) {
        Map<String, Integer> out = new HashMap<>();
        int eocd = -1;
        int start = Math.max(0, zip.length - 65558);
        for (int i = zip.length - 22; i >= start; i--) {
            if (le32(zip, i) == 0x06054b50L) { eocd = i; break; }
        }
        if (eocd < 0) return out;
        int count = (int) le16(zip, eocd + 10);
        long offset = le32(zip, eocd + 16);
        int pos = (int) offset;
        for (int i = 0; i < count && pos + 46 <= zip.length; i++) {
            if (le32(zip, pos) != 0x02014b50L) break;
            int nameLen = (int) le16(zip, pos + 28);
            int extraLen = (int) le16(zip, pos + 30);
            int commentLen = (int) le16(zip, pos + 32);
            int attrs = (int) le32(zip, pos + 38);
            if (pos + 46 + nameLen <= zip.length) {
                String name = new String(zip, pos + 46, nameLen, StandardCharsets.UTF_8);
                String norm = name.endsWith("/") ? name.substring(0, name.length() - 1) : name;
                out.put(norm, attrs);
            }
            pos += 46 + nameLen + extraLen + commentLen;
        }
        return out;
    }

    private static long le16(byte[] b, int off) {
        if (off < 0 || off + 2 > b.length) return -1;
        return (b[off] & 0xFFL) | ((b[off + 1] & 0xFFL) << 8);
    }
    private static long le32(byte[] b, int off) {
        if (off < 0 || off + 4 > b.length) return -1;
        return (b[off] & 0xFFL) | ((b[off + 1] & 0xFFL) << 8) | ((b[off + 2] & 0xFFL) << 16) | ((b[off + 3] & 0xFFL) << 24);
    }

    public static List<String> diffPaths(Path baseDir, Path candDir) throws IOException {
        Set<String> all = new TreeSet<>();
        all.addAll(listRelativeFiles(baseDir));
        all.addAll(listRelativeFiles(candDir));
        List<String> out = new ArrayList<>();
        for (String rel : all) {
            Path a = baseDir.resolve(rel);
            Path b = candDir.resolve(rel);
            boolean aExists = Files.isRegularFile(a);
            boolean bExists = Files.isRegularFile(b);
            if (aExists != bExists || (aExists && Files.mismatch(a, b) != -1L)) out.add(rel);
        }
        return out;
    }

    private static Set<String> listRelativeFiles(Path root) throws IOException {
        Set<String> out = new TreeSet<>();
        Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
                String rel = root.relativize(file).toString().replace('\\', '/');
                out.add(rel);
                return FileVisitResult.CONTINUE;
            }
        });
        return out;
    }

    static List<String> allowedPathsForScope(String targetScopeJson) {
        List<String> out = new ArrayList<>();
        try {
            ObjectMapper m = new ObjectMapper();
            JsonNode node = m.readTree(targetScopeJson);
            if (node != null && node.has("prompt") && node.path("prompt").asBoolean()) out.add(BEHAVIOR_REL);
            if (node != null && node.path("skills").isArray()) {
                List<String> skills = new ArrayList<>();
                for (JsonNode s : node.path("skills")) {
                    String name = s.asText();
                    if (!name.isBlank() && Pattern.matches("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", name) && !name.contains("..")) {
                        skills.add(name);
                    }
                }
                Collections.sort(skills);
                for (String sk : skills) out.add("plugins/paper-instructions/skills/" + sk + "/SKILL.md");
            }
        } catch (Exception ignored) { }
        return out;
    }

    static boolean isProtectedPath(String path) {
        for (String pattern : PROTECTED_PATTERNS) if (matchesGlob(path, pattern)) return true;
        return false;
    }

    public static boolean matchesGlob(String path, String pattern) {
        StringBuilder sb = new StringBuilder("^");
        for (int i = 0; i < pattern.length(); i++) {
            char c = pattern.charAt(i);
            if (c == '*') {
                if (i + 1 < pattern.length() && pattern.charAt(i + 1) == '*') {
                    if (i + 2 < pattern.length() && pattern.charAt(i + 2) == '/') {
                        sb.append("(?:[^/]+/)*");
                        i += 2;
                    } else {
                        sb.append(".*");
                        i += 1;
                    }
                } else {
                    sb.append("[^/]*");
                }
            } else if (c == '?') {
                sb.append("[^/]");
            } else {
                if ("\\.^$|()[]{}+".indexOf(c) >= 0) sb.append('\\');
                sb.append(c);
            }
        }
        sb.append('$');
        return path.matches(sb.toString());
    }

    private static boolean isValidUtf8(Path file) {
        try {
            byte[] bytes = Files.readAllBytes(file);
            StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes));
            return true;
        } catch (IOException ex) {
            return false;
        }
    }

    public static byte[] buildCanonicalZipFromDir(Path root, Set<String> filePaths) throws IOException {
        List<String> sorted = new ArrayList<>(filePaths);
        sorted.sort((a, b) -> Arrays.compareUnsigned(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8)));
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
            for (String rel : sorted) {
                byte[] content = Files.readAllBytes(root.resolve(rel));
                ZipEntry ze = new ZipEntry(rel);
                ze.setMethod(ZipEntry.STORED);
                ze.setTimeLocal(LocalDateTime.of(1980, 1, 1, 0, 0));
                ze.setSize(content.length);
                CRC32 crc = new CRC32();
                crc.update(content);
                ze.setCrc(crc.getValue());
                zos.putNextEntry(ze);
                zos.write(content);
                zos.closeEntry();
            }
        }
        return bos.toByteArray();
    }

    private static void deleteTreeQuietly(Path dir) {
        if (dir == null) return;
        try {
            if (!Files.exists(dir)) return;
            Files.walkFileTree(dir, new SimpleFileVisitor<Path>() {
                @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                    Files.deleteIfExists(file); return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult postVisitDirectory(Path d, IOException exc) throws IOException {
                    Files.deleteIfExists(d); return FileVisitResult.CONTINUE;
                }
            });
        } catch (Exception ignored) { }
    }
}
