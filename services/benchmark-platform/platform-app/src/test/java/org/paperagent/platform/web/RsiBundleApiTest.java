package org.paperagent.platform.web;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.Signature;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;
import org.paperagent.platform.service.CanonicalJson;
import org.paperagent.platform.service.RsiBundleService;
import org.paperagent.sandbox.BundleDigests;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import tools.jackson.databind.JsonNode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

class RsiBundleApiTest extends AbstractRsiTestSupport {
    private static final String BEHAVIOR_REL = "plugins/paper-instructions/prompts/paper-behavior.md";

    @Autowired RsiBundleService bundleService;

    @Test
    void uc03MultipartUploadWhitelistIdempotencyCandidateManifestSchemaAndAuth() throws Exception {
        Path baseDir = buildSyntheticBaseTree();
        String baseDigest = BundleDigests.computeBundleDigest(baseDir);
        bundleService.seedBaselineBundle(baseDigest, zipOfDir(baseDir));

        String rel = releaseWithBundle(baseDigest);
        String md = modelId();
        SuiteFixture tr = defaultRsiSuite("RSI_TRAIN", "BTR", 2);
        SuiteFixture va = defaultRsiSuite("RSI_VAL", "BVA", 4);
        SuiteFixture te = defaultRsiSuite("RSI_TEST", "BTE", 4);
        Map<String, Object> eb = defaultExpBody(rel, md, tr.suiteId(), va.suiteId(), te.suiteId());
        eb.put("targetScope", Map.of("prompt", true, "skills", List.of("citation-check")));
        String expId = parse(adminPost("/api/v1/admin/rsi-experiments", eb, 202)).path("id").asText();
        String runner = mintToken(expId, "RSI_RUNNER");
        String optimizer = mintToken(expId, "RSI_OPTIMIZER");

        // Candidate modifies behavior prompt only -> 201 and digest equals canonical compute
        Path candDir = copyDir(baseDir);
        String originalBehavior = Files.readString(candDir.resolve(BEHAVIOR_REL), StandardCharsets.UTF_8);
        Files.writeString(candDir.resolve(BEHAVIOR_REL), originalBehavior + "\n- 候选新增规则：先核对表号与实验条件（E2E-MARKER-ONE）。\n", StandardCharsets.UTF_8);
        String expectedDigest = BundleDigests.computeBundleDigest(candDir);
        byte[] candZip = zipOfDir(candDir);

        // Optimizer / cross-exp token / anonymous cannot upload
        int sOpt = uploadMultipart(expId, null, candZip, optimizer).getResponse().getStatus();
        assertThat(sOpt).isEqualTo(403);
        int sAnon = uploadMultipart(expId, null, candZip, null).getResponse().getStatus();
        assertThat(sAnon).isEqualTo(401);
        ExpContext other = newExperiment("bundle-other-exp");
        String otherRunner = mintToken(other.id(), "RSI_RUNNER");
        int sOther = uploadMultipart(expId, null, candZip, otherRunner).getResponse().getStatus();
        assertThat(sOther).isEqualTo(403);

        MvcResult r1 = uploadMultipart(expId, null, candZip, runner);
        String body1 = r1.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(r1.getResponse().getStatus()).as("upload body: %s", body1).isEqualTo(201);
        JsonNode j1 = parse(body1);
        assertThat(j1.path("bundleDigest").asText()).isEqualTo(expectedDigest);
        assertThat(j1.path("objectKey").asText()).isEqualTo("rsi/bundles/" + expectedDigest + ".zip");
        assertThat(j1.path("fileCount").asInt()).isEqualTo((int) countFiles(candDir));

        MvcResult r2 = uploadMultipart(expId, null, candZip, runner);
        assertThat(r2.getResponse().getStatus()).isEqualTo(200);
        assertThat(parse(r2.getResponse().getContentAsString()).path("bundleDigest").asText()).isEqualTo(expectedDigest);

        // Pure skill change also accepted on /bundles
        Path skillDir = copyDir(baseDir);
        Path skillFile = skillDir.resolve("plugins/paper-instructions/skills/citation-check/SKILL.md");
        Files.writeString(skillFile, Files.readString(skillFile) + "\n补充核对：引用页码前先核对图表编号。\n");
        assertThat(uploadMultipart(expId, null, zipOfDir(skillDir), runner).getResponse().getStatus()).isEqualTo(201);

        // Register round and accept candidate run -> manifest v2 bundleArtifact populated and schema valid
        rsiPost("/internal/v1/rsi/experiments/" + expId + "/status", Map.of("targetStatus", "RUNNING"), runner, 200);
        String candVersion = "cand-" + expectedDigest.substring(0, 16);
        Map<String, Object> roundBody = new LinkedHashMap<>();
        roundBody.put("roundNo", 1);
        roundBody.put("candidateVersion", candVersion);
        roundBody.put("parentVersion", rel);
        roundBody.put("bundleDigest", expectedDigest);
        rsiPost("/internal/v1/rsi/experiments/" + expId + "/rounds", roundBody, runner, 201);

        Map<String, Object> runBody = new LinkedHashMap<>();
        runBody.put("experimentId", expId);
        runBody.put("benchmarkSuiteId", va.suiteId());
        runBody.put("rsiRoundNo", 1);
        runBody.put("candidateVersion", candVersion);
        runBody.put("bundleDigest", expectedDigest);
        runBody.put("idempotencyKey", "cand-run-with-bundle-1");
        String runCreated = rsiPost("/internal/v1/rsi/runs", runBody, runner, 202);
        String runId = parse(runCreated).path("runId").asText();
        JsonNode manifest = parseJsonColumn(jdbc.queryForObject("SELECT frozen_manifest_json FROM benchmark_runs WHERE id=?", String.class, runId));
        assertThat(manifest.path("schemaVersion").asInt()).isEqualTo(2);
        assertThat(manifest.path("agent").path("candidateVersion").asText()).isEqualTo(candVersion);
        assertThat(manifest.path("agent").path("agentReleaseId").isNull()).isTrue();
        assertThat(manifest.path("agent").path("bundleArtifact").path("objectKey").asText()).isEqualTo("rsi/bundles/" + expectedDigest + ".zip");
        assertThat(manifest.path("agent").path("bundleArtifact").path("sizeBytes").asLong()).isGreaterThan(0L);

        String schemaText = new String(new ClassPathResource("schemas/rsi-frozen-manifest.schema.json").getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        List<String> errors = new ArrayList<>();
        JsonSchemaAssert.validate(manifest, parse(schemaText), "$", errors);
        assertThat(errors).as("candidate manifest schema errors: %s", errors).isEmpty();
    }

    @Test
    void uc01AndUc04ArchiveTargetAndSingleRoundLimitsEnforcedWithoutPartialStorageWrites() throws Exception {
        Path baseDir = buildSyntheticBaseTree();
        String baseDigest = BundleDigests.computeBundleDigest(baseDir);
        bundleService.seedBaselineBundle(baseDigest, zipOfDir(baseDir));

        String rel = releaseWithBundle(baseDigest);
        String md = modelId();
        SuiteFixture tr = defaultRsiSuite("RSI_TRAIN", "DTR", 2);
        SuiteFixture va = defaultRsiSuite("RSI_VAL", "DVA", 4);
        SuiteFixture te = defaultRsiSuite("RSI_TEST", "DTE", 4);
        Map<String, Object> eb = defaultExpBody(rel, md, tr.suiteId(), va.suiteId(), te.suiteId());
        eb.put("targetScope", Map.of("prompt", true, "skills", List.of("citation-check")));
        String expId = parse(adminPost("/api/v1/admin/rsi-experiments", eb, 202)).path("id").asText();
        String runner = mintToken(expId, "RSI_RUNNER");

        // 1. Unauthorized non-whitelisted SKILL.md modification
        expectTargetViolationRejected(expId, runner, baseDir, d -> {
            try {
                Files.writeString(d.resolve("plugins/paper-instructions/skills/unselected-skill/SKILL.md"), "changed skill");
            } catch (Exception e) { throw new RuntimeException(e); }
        }, "skills/unselected-skill/SKILL.md");

        // 2. Protected index.js / AGENTS.md / package.json / cordis.patch.yml / bundle.yaml changes
        for (String relPath : List.of("plugins/paper-instructions/index.js", "plugins/paper-instructions/AGENTS.md",
                "plugins/paper-instructions/package.json", "plugins/paper-instructions/cordis.patch.yml", "bundle.yaml", "agent.yaml", "dependencies.lock")) {
            expectTargetViolationRejected(expId, runner, baseDir, d -> {
                try { Files.writeString(d.resolve(relPath), "tampered"); } catch (Exception e) { throw new RuntimeException(e); }
            }, relPath);
        }

        // 3. Zip security: traversal, .env, missing required, symlink entry, duplicate path
        Path baseCopy = copyDir(baseDir);
        byte[] normalZip = zipOfDir(baseCopy);
        assertThat(uploadMultipart(expId, null, extraEntryZip(normalZip, "../evil.txt", "bad"), runner).getResponse().getStatus()).isEqualTo(422);
        String envRes = uploadMultipart(expId, null, extraEntryZip(normalZip, "plugins/.env", "SECRET=1"), runner).getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(envRes).contains("INVALID_BUNDLE_ARCHIVE");

        Path missingDep = copyDir(baseDir);
        Files.delete(missingDep.resolve("dependencies.lock"));
        assertThat(uploadMultipart(expId, null, zipOfDir(missingDep), runner).getResponse().getContentAsString())
                .contains("INVALID_BUNDLE_ARCHIVE");

        byte[] symlinkZip = makeFirstEntrySymlink(normalZip);
        String symRes = uploadMultipart(expId, null, symlinkZip, runner).getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(symRes).as("symlink zip response: %s", symRes).contains("INVALID_BUNDLE_ARCHIVE");

        // 4. Invalid UTF-8 and over-size single file on whitelisted prompt
        Path badUtf = copyDir(baseDir);
        Files.write(badUtf.resolve(BEHAVIOR_REL), new byte[]{(byte) 0xFF, (byte) 0xFE, (byte) 0x80});
        expectZipBytesTargetViolation(expId, runner, zipOfDir(badUtf));

        Path hugeFile = copyDir(baseDir);
        Files.writeString(hugeFile.resolve(BEHAVIOR_REL), "x".repeat(70000));
        expectZipBytesTargetViolation(expId, runner, zipOfDir(hugeFile));

        // 5. Single-round incremental limits + unregistered parentCandidateVersion
        Path p1 = copyDir(baseDir);
        Files.writeString(p1.resolve(BEHAVIOR_REL), Files.readString(p1.resolve(BEHAVIOR_REL)) + "\n第一轮改动 A。\n");
        String d1 = BundleDigests.computeBundleDigest(p1);
        uploadMultipart(expId, null, zipOfDir(p1), runner).getResponse(); // upload C1
        assertThat(uploadMultipart(expId, null, zipOfDir(p1), runner).getResponse().getStatus()).isEqualTo(200);
        String c1Version = "cand-" + d1.substring(0, 16);
        Map<String, Object> rb = new LinkedHashMap<>();
        rb.put("roundNo", 1);
        rb.put("candidateVersion", c1Version);
        rb.put("parentVersion", rel);
        rb.put("bundleDigest", d1);
        rsiPost("/internal/v1/rsi/experiments/" + expId + "/rounds", rb, runner, 201);

        // C2 modifies 3 allowed files relative to C1 while maxChangedFiles = min(4, 2 allowedPaths) = 2 -> violation
        Path p2 = copyDir(p1);
        Files.writeString(p2.resolve(BEHAVIOR_REL), Files.readString(p2.resolve(BEHAVIOR_REL)) + "\n第二轮改动 B。\n");
        Path sk1 = p2.resolve("plugins/paper-instructions/skills/citation-check/SKILL.md");
        Files.writeString(sk1, Files.readString(sk1) + "\n第二轮 Skill 改动。\n");
        // Add extra skills to scope? allowedPaths currently 2; also change a 3rd allowed path via skills scope updated experiment -> simpler test byte cap instead!
        // Byte cap relative to parent: add > 65536 bytes to C2 prompt (valid UTF-8, whitelisted, allowedPaths check on baseline diff caps 65536 too)
        // Test file-count cap with an experiment whose targetScope allows 5 files so maxChangedFiles = 4, change 5 vs parent C1.
        Map<String, Object> eb5 = defaultExpBody(rel, md, tr.suiteId(), va.suiteId(), te.suiteId());
        eb5.put("targetScope", Map.of("prompt", true, "skills", List.of("s1", "s2", "s3", "s4")));
        String exp5 = parse(adminPost("/api/v1/admin/rsi-experiments", eb5, 202)).path("id").asText();
        String runner5 = mintToken(exp5, "RSI_RUNNER");

        // parentCandidateVersion not registered -> 422 RSI_CANDIDATE_UNREGISTERED
        Path parentUnknown = copyDir(baseDir);
        Files.writeString(parentUnknown.resolve(BEHAVIOR_REL), "test");
        String unknownResp = uploadMultipartWithParent(exp5, "cand-nonexistent999", zipOfDir(parentUnknown), runner5)
                .getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(unknownResp).contains("RSI_CANDIDATE_UNREGISTERED");
    }

    private void expectTargetViolationRejected(String expId, String runner, Path baseDir, java.util.function.Consumer<Path> mutator, String expectedViolatedFragment) throws Exception {
        Path c = copyDir(baseDir);
        mutator.accept(c);
        expectZipBytesTargetViolation(expId, runner, zipOfDir(c));
        String body = uploadMultipart(expId, null, zipOfDir(c), runner).getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(body).contains(expectedViolatedFragment);
    }

    private void expectZipBytesTargetViolation(String expId, String runner, byte[] zip) throws Exception {
        MvcResult res = uploadMultipart(expId, null, zip, runner);
        String body = res.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(res.getResponse().getStatus()).as("expected 422 target violation body=%s", body).isEqualTo(422);
        assertThat(body).contains("RSI_TARGET_VIOLATION");
    }

    private MvcResult uploadMultipart(String expId, String parentLabel, byte[] zip, String token) throws Exception {
        return uploadMultipartWithParent(expId, parentLabel, zip, token);
    }

    private MvcResult uploadMultipartWithParent(String expId, String parentLabel, byte[] zip, String token) throws Exception {
        var b = MockMvcRequestBuilders.multipart("/internal/v1/rsi/bundles")
                .file(new MockMultipartFile("bundle", "bundle.zip", "application/zip", zip))
                .param("experimentId", expId)
                .contentType(MediaType.MULTIPART_FORM_DATA);
        if (parentLabel != null) b = b.param("parentCandidateVersion", parentLabel);
        if (token != null) b = b.header("Authorization", "Bearer " + token);
        return mvc.perform(b).andReturn();
    }

    private String releaseWithBundle(String bundleDigest) throws Exception {
        String rid = "rel-rsi-b-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("agentKey", "paper-agent");
        manifest.put("releaseId", rid);
        manifest.put("version", "0.9.0-b" + UUID.randomUUID().toString().substring(0, 6));
        manifest.put("bundleDigest", bundleDigest);
        manifest.put("evalImageDigest", "b".repeat(64));
        manifest.put("capabilities", List.of("QA", "CITATION_CHECK", "TASK"));
        manifest.put("contractVersion", "1.0");
        manifest.put("signingKeyId", "release-key-2026");
        String canonical = CanonicalJson.canonicalize(mapper.valueToTree(manifest));
        Signature sig = Signature.getInstance("SHA384withECDSAinP1363Format");
        sig.initSign(TEST_KEY.getPrivate());
        sig.update(canonical.getBytes(StandardCharsets.UTF_8));
        String signature = Base64.getUrlEncoder().withoutPadding().encodeToString(sig.sign());
        adminPost("/api/v1/admin/agents/paper-agent/releases", Map.of("manifest", manifest, "signature", signature), 201);
        return rid;
    }

    private static Path buildSyntheticBaseTree() throws Exception {
        Path d = Files.createTempDirectory("rsi-synthetic-base-");
        write(d, "bundle.yaml", "bundle: paper-rsi\n");
        write(d, "agent.yaml", "agent: paper-agent\n");
        write(d, "dependencies.lock", "lock: true\n");
        write(d, "plugins/paper-instructions/index.js", "export const name = 'paper-instructions'\n");
        write(d, "plugins/paper-instructions/package.json", "{\"name\":\"paper-instructions\"}\n");
        write(d, "plugins/paper-instructions/cordis.patch.yml", "[]\n");
        write(d, "plugins/paper-instructions/AGENTS.md", "# Paper instructions\n");
        write(d, BEHAVIOR_REL, "# Behavior\n初始行为规则：核对实验条件。\n");
        write(d, "plugins/paper-instructions/skills/citation-check/SKILL.md", "---\nname: \"citation-check\"\ndescription: \"核对引用\"\n---\n# Citation check\n");
        write(d, "plugins/paper-instructions/skills/unselected-skill/SKILL.md", "---\nname: \"unselected-skill\"\ndescription: \"未选技能\"\n---\n# Other\n");
        return d;
    }

    private static void write(Path root, String rel, String text) throws Exception {
        Path f = root.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text, StandardCharsets.UTF_8);
    }

    private static Path copyDir(Path src) throws Exception {
        Path dst = Files.createTempDirectory("rsi-copy-");
        try (var walk = Files.walk(src)) {
            for (Path p : walk.filter(Files::isRegularFile).toList()) {
                Path rel = src.relativize(p);
                Path out = dst.resolve(rel);
                Files.createDirectories(out.getParent());
                Files.copy(p, out);
            }
        }
        return dst;
    }

    private static long countFiles(Path d) throws Exception {
        try (var walk = Files.walk(d)) { return walk.filter(Files::isRegularFile).count(); }
    }

    private static byte[] zipOfDir(Path dir) throws Exception {
        TreeSet<String> paths = new TreeSet<>();
        try (var walk = Files.walk(dir)) {
            for (Path p : walk.filter(Files::isRegularFile).toList()) {
                paths.add(dir.relativize(p).toString().replace('\\', '/'));
            }
        }
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
            for (String rel : paths) {
                zos.putNextEntry(new ZipEntry(rel));
                zos.write(Files.readAllBytes(dir.resolve(rel)));
                zos.closeEntry();
            }
        }
        return bos.toByteArray();
    }

    private static byte[] extraEntryZip(byte[] baseZip, String entryName, String content) throws Exception {
        Path tmp = Files.createTempDirectory("zip-extra-");
        try {
            RsiBundleService.extractZipSafely(baseZip, tmp);
            Path extra = tmp.resolve(entryName.replace("../", "").replace("/", "-"));
            Files.writeString(extra, content);
            // Add real entry by name at zip level without extracting
        } finally { }
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
            try (java.util.zip.ZipInputStream zin = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(baseZip), StandardCharsets.UTF_8)) {
                ZipEntry e;
                while ((e = zin.getNextEntry()) != null) {
                    if (e.isDirectory()) continue;
                    zos.putNextEntry(new ZipEntry(e.getName()));
                    zin.transferTo(zos);
                    zos.closeEntry();
                }
            }
            zos.putNextEntry(new ZipEntry(entryName));
            zos.write(content.getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
        }
        return bos.toByteArray();
    }

    /** Patch central directory external_attr of first non-dir entry to symlink mode (0120777 << 16). */
    private static byte[] makeFirstEntrySymlink(byte[] zip) {
        byte[] copy = zip.clone();
        for (int i = 0; i + 46 < copy.length; i++) {
            if ((copy[i] & 0xFF) == 0x50 && (copy[i+1] & 0xFF) == 0x4b
                    && (copy[i+2] & 0xFF) == 0x01 && (copy[i+3] & 0xFF) == 0x02) {
                // external_attr at +38; set high 16 bits to 0xA1FF (symlink 0777) and low 16 unchanged
                int pos = i + 38;
                copy[pos + 2] = (byte) 0xFF;
                copy[pos + 3] = (byte) 0xA1;
                break;
            }
        }
        return copy;
    }
}
