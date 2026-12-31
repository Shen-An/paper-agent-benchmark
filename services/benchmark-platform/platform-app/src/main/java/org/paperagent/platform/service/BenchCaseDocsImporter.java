package org.paperagent.platform.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.paperagent.platform.web.ApiException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Reads and converts the repository's docs/bench JSONL cases into platform case payloads. */
@Component
public class BenchCaseDocsImporter {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    static final String DEFAULT_RUBRIC =
            "依据 docs/bench 文档题库契约进行确定性规则判分（DEC-04，不启用 LLM 判分）；无法自动判定的部分进入人工复核。";
    private final Path docsRoot;

    public BenchCaseDocsImporter(@Value("${paper-agent.bench-docs.dir:docs/bench}") String docsDir) {
        this.docsRoot = Path.of(docsDir == null || docsDir.isBlank() ? "docs/bench" : docsDir)
                .toAbsolutePath().normalize();
    }

    public List<SourceView> listSources() {
        if (!Files.isDirectory(docsRoot)) return List.of();
        try (Stream<Path> stream = Files.walk(docsRoot, 4)) {
            return stream.filter(Files::isRegularFile)
                    .filter(path -> path.getFileName().toString().endsWith(".jsonl"))
                    .map(path -> {
                        String relative = docsRoot.relativize(path).toString().replace('\\', '/');
                        return new SourceView(relative, path.getFileName().toString(), labelFor(relative), countRows(path));
                    })
                    .sorted(Comparator.comparing(SourceView::source))
                    .toList();
        } catch (IOException ex) {
            throw new ApiException(500, "BENCH_DOCS_UNAVAILABLE", "无法读取文档题库目录");
        }
    }

    public List<ConvertedCase> readSource(String source) {
        Path file = resolveSource(source);
        List<ConvertedCase> converted = new ArrayList<>();
        try {
            String[] lines = Files.readString(file, StandardCharsets.UTF_8).split("\\R", -1);
            for (int i = 0; i < lines.length; i++) {
                String line = lines[i].trim();
                if (line.isEmpty()) continue;
                try {
                    JsonNode row = MAPPER.readTree(line);
                    converted.add(convert(row));
                } catch (RuntimeException ex) {
                    throw new ApiException(422, "INVALID_BENCH_IMPORT",
                            "第 " + (i + 1) + " 行导入失败: " + ex.getMessage());
                } catch (Exception ex) {
                    throw new ApiException(422, "INVALID_BENCH_IMPORT",
                            "第 " + (i + 1) + " 行不是合法 JSON");
                }
            }
        } catch (IOException ex) {
            throw new ApiException(422, "INVALID_BENCH_IMPORT_SOURCE", "无法读取文档题库文件");
        }
        if (converted.isEmpty()) {
            throw new ApiException(422, "EMPTY_BENCH_IMPORT_SOURCE", "文档题库文件没有用例");
        }
        return converted;
    }

    private Path resolveSource(String source) {
        if (!Files.isDirectory(docsRoot)) {
            throw new ApiException(422, "BENCH_DOCS_UNAVAILABLE", "文档题库目录未配置或不存在");
        }
        if (source == null || source.isBlank()) {
            throw new ApiException(422, "INVALID_BENCH_IMPORT_SOURCE", "source 必填");
        }
        String relative = source.trim().replace('\\', '/');
        while (relative.startsWith("./")) relative = relative.substring(2);
        if (relative.startsWith("/") || relative.contains("..") || relative.indexOf('\0') >= 0
                || !relative.endsWith(".jsonl")) {
            throw new ApiException(422, "INVALID_BENCH_IMPORT_SOURCE", "source 必须是 docs/bench 下的 JSONL 文件");
        }
        Path file = docsRoot.resolve(relative).normalize();
        if (!file.startsWith(docsRoot) || !Files.isRegularFile(file)) {
            throw new ApiException(422, "INVALID_BENCH_IMPORT_SOURCE", "文档题库文件不存在: " + relative);
        }
        return file;
    }

    private static int countRows(Path path) {
        try (Stream<String> lines = Files.lines(path, StandardCharsets.UTF_8)) {
            return (int) lines.filter(line -> !line.isBlank()).count();
        } catch (IOException ex) {
            throw new ApiException(500, "BENCH_DOCS_UNAVAILABLE", "无法读取文档题库文件: " + path.getFileName());
        }
    }

    static ConvertedCase convert(JsonNode row) {
        if (row == null || !row.isObject()) throw new IllegalArgumentException("必须是 JSON 对象");
        String caseId = text(row, "caseId");
        String prompt = text(row, "prompt");
        if (caseId.isEmpty() || prompt.isEmpty()) {
            throw new IllegalArgumentException("caseId 和 prompt 必填");
        }
        String title = text(row, "title");
        if (title.isEmpty()) title = caseId;
        String suite = text(row, "suite").toUpperCase(java.util.Locale.ROOT);
        String kind = "C".equals(suite) ? "CITATION_CHECK" : ("W".equals(suite) ? "TASK" : "QA");
        JsonNode corpus = row.path("corpus");
        String revision = corpus.isObject() ? text(corpus, "revision") : "";
        if (revision.isEmpty()) {
            throw new IllegalArgumentException("corpus.revision 必填");
        }
        if (revision.length() > 128) {
            throw new IllegalArgumentException("corpus.revision 最长 128 字符");
        }

        LinkedHashMap<String, Object> expectation = buildExpectation(row);
        List<String> sourceIds = new ArrayList<>();
        JsonNode pathsNode = row.path("retrievalAnchors").path("paths");
        if (pathsNode.isArray()) {
            for (JsonNode path : pathsNode) {
                if (path.isTextual()) {
                    String normalized = normalizeCorpusPath(path.textValue());
                    if (!normalized.isEmpty()) sourceIds.add(normalized);
                }
            }
        }
        return new ConvertedCase(caseId, title, kind, revision, sourceIds,
                MAPPER.valueToTree(sourceIds), prompt, MAPPER.valueToTree(expectation), buildRubric(row));
    }

    private static LinkedHashMap<String, Object> buildExpectation(JsonNode row) {
        LinkedHashMap<String, Object> exp = new LinkedHashMap<>();
        LinkedHashSet<String> requiredKeywords = new LinkedHashSet<>();
        LinkedHashSet<String> requiredCitations = new LinkedHashSet<>();
        LinkedHashSet<String> requiredCorpusPaths = new LinkedHashSet<>();
        LinkedHashSet<String> forbiddenKeywords = new LinkedHashSet<>();
        LinkedHashMap<String, Object> gateCompat = new LinkedHashMap<>();

        JsonNode anchors = row.path("retrievalAnchors");
        JsonNode anchorPaths = anchors.path("paths");
        if (anchorPaths.isArray()) {
            for (JsonNode path : anchorPaths) {
                if (!path.isTextual()) continue;
                String norm = normalizeCorpusPath(path.textValue());
                if (!norm.isEmpty() && !norm.endsWith("/") && !norm.contains("..")) {
                    requiredCorpusPaths.add(norm);
                }
            }
        }
        for (String keyword : stringList(anchors.path("keywords"))) requiredKeywords.add(keyword);

        JsonNode gates = row.path("gate");
        if (gates.isArray()) {
            for (JsonNode gate : gates) {
                if (gate == null || !gate.isObject()) continue;
                String type = text(gate, "type");
                JsonNode args = gate.path("args");
                if (!args.isObject()) args = MAPPER.createObjectNode();
                switch (type) {
                    case "locator_exists" -> {
                        String locator = text(args, "locator");
                        if (!locator.isEmpty()) requiredCitations.add(locator);
                    }
                    case "entity_exists" -> {
                        for (String entity : stringList(resolveRef(args.get("entities"), row))) {
                            requiredKeywords.add(entity);
                        }
                    }
                    case "sections_required" -> {
                        for (String section : stringList(resolveRef(args.get("sections"), row))) {
                            requiredKeywords.add(section);
                        }
                    }
                    case "forbidden_names" -> {
                        List<String> names = stringList(resolveRef(args.get("names"), row));
                        if (!names.isEmpty()) gateCompat.put("forbidden_names", names);
                    }
                    case "bib_entry_exists" -> {
                        JsonNode keys = args.has("keys") && !args.get("keys").isNull()
                                ? args.get("keys") : args.get("entries");
                        List<String> entries = stringList(resolveRef(keys, row));
                        if (!entries.isEmpty()) gateCompat.put("bib_entry_exists", entries);
                    }
                    case "number_fidelity" -> {
                        JsonNode numbers = resolveRef(args.get("numbers"), row);
                        if (numbers != null && numbers.isArray() && !numbers.isEmpty()) {
                            gateCompat.put("number_fidelity", MAPPER.convertValue(numbers, Object.class));
                        }
                    }
                    case "cost_arithmetic" -> {
                        if (args.has("items") && !args.get("items").isNull()
                                && args.has("expectedTotal") && !args.get("expectedTotal").isNull()) {
                            LinkedHashMap<String, Object> cost = new LinkedHashMap<>();
                            cost.put("items", MAPPER.convertValue(args.get("items"), Object.class));
                            cost.put("expectedTotal", MAPPER.convertValue(args.get("expectedTotal"), Object.class));
                            gateCompat.put("cost_arithmetic", cost);
                        } else {
                            exp.put("requiresHumanReview", true);
                        }
                    }
                    case "abstain_allowed", "evidence_anchored", "llm_judge" -> exp.put("requiresHumanReview", true);
                    default -> exp.put("requiresHumanReview", true);
                }
            }
        }
        JsonNode forbiddenNames = row.get("forbiddenNames");
        if (!gateCompat.containsKey("forbidden_names") && forbiddenNames != null && forbiddenNames.isArray()) {
            List<String> names = stringList(forbiddenNames);
            if (!names.isEmpty()) gateCompat.put("forbidden_names", names);
        }
        String expectedVerdict = text(row, "expectedVerdict");
        if ("abstain".equals(expectedVerdict) || "insufficient_evidence".equals(expectedVerdict)) {
            exp.put("refusalExpected", true);
        }
        JsonNode judgeRubric = row.get("judgeRubric");
        if (judgeRubric != null && judgeRubric.isArray() && !judgeRubric.isEmpty()) {
            exp.put("requiresHumanReview", true);
        }
        if (!requiredKeywords.isEmpty()) exp.put("requiredKeywords", new ArrayList<>(requiredKeywords));
        if (!requiredCitations.isEmpty()) exp.put("requiredCitations", new ArrayList<>(requiredCitations));
        if (!requiredCorpusPaths.isEmpty()) exp.put("requiredCorpusPaths", new ArrayList<>(requiredCorpusPaths));
        if (!forbiddenKeywords.isEmpty()) exp.put("forbiddenKeywords", new ArrayList<>(forbiddenKeywords));
        if (!gateCompat.isEmpty()) exp.put("gate", gateCompat);
        return exp;
    }

    private static String buildRubric(JsonNode row) {
        List<String> parts = new ArrayList<>();
        JsonNode judgeRubric = row.get("judgeRubric");
        if (judgeRubric != null && judgeRubric.isArray() && !judgeRubric.isEmpty()) {
            parts.add("人工复核维度（DEC-04 不启用 LLM 判分）：" + String.join(", ", stringList(judgeRubric)));
        }
        List<String> expectedPoints = stringList(row.get("expectedPoints"));
        if (!expectedPoints.isEmpty()) {
            parts.add("参考要点：\n- " + String.join("\n- ", expectedPoints));
        }
        return parts.isEmpty() ? DEFAULT_RUBRIC : String.join("\n\n", parts);
    }

    private static JsonNode resolveRef(JsonNode value, JsonNode row) {
        if (value == null || value.isNull()) return null;
        if (value.isTextual() && value.textValue().startsWith("$")) {
            return row.get(value.textValue().substring(1));
        }
        return value;
    }

    private static List<String> stringList(JsonNode node) {
        if (node == null || !node.isArray()) return List.of();
        List<String> out = new ArrayList<>();
        for (JsonNode item : node) {
            if (item.isTextual() && !item.textValue().isBlank()) out.add(item.textValue().trim());
        }
        return out;
    }

    private static String normalizeCorpusPath(String raw) {
        if (raw == null) return "";
        String value = raw.trim().replace('\\', '/');
        while (value.startsWith("/")) value = value.substring(1);
        if (value.startsWith("wiki/")) value = value.substring("wiki/".length());
        return value;
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        return value != null && value.isTextual() ? value.textValue().trim() : "";
    }

    private static String labelFor(String relative) {
        return switch (relative) {
            case "cases/C.jsonl" -> "C 引用 · static";
            case "cases/C-active.jsonl" -> "C 引用 · active";
            case "cases/W.jsonl" -> "W 写作 · static";
            case "cases/W-active.jsonl" -> "W 写作 · active";
            case "cases/I.jsonl" -> "I 诊断";
            case "it-cases-t1.jsonl" -> "I-T 时间外推 · T1";
            case "it-cases-t2-t6.jsonl" -> "I-T 时间外推 · T2–T6";
            default -> relative;
        };
    }

    public record SourceView(String source, String name, String label, int count) {}

    public record ConvertedCase(String caseKey, String title, String kind, String corpusRevisionId,
                                List<String> sourceIds, JsonNode sourceIdsNode, String input,
                                JsonNode expectation, String rubric) {}
}
