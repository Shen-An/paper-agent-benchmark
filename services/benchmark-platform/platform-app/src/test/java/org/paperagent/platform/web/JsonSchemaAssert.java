package org.paperagent.platform.web;

import java.util.ArrayList;
import java.util.List;
import tools.jackson.databind.JsonNode;

/** Minimal JSON Schema (draft-2020-12 subset) validator for test contract verification. */
public final class JsonSchemaAssert {
    private JsonSchemaAssert() {}

    public static void validate(JsonNode data, JsonNode schema, String path, List<String> errors) {
        validateAgainst(data, schema, schema, path, errors);
    }

    private static void validateAgainst(JsonNode data, JsonNode schema, JsonNode root, String path, List<String> errors) {
        if (schema == null || schema.isNull() || schema.isBoolean()) {
            if (schema != null && schema.isBoolean() && !schema.asBoolean()) errors.add(path + ": false schema");
            return;
        }
        if (schema.has("$ref")) {
            String ref = schema.path("$ref").asText();
            if (ref.startsWith("#")) {
                JsonNode target = root.at(ref.substring(1));
                validateAgainst(data, target, root, path, errors);
                return;
            }
        }
        if (schema.has("type")) {
            String type = schema.path("type").isTextual() ? schema.path("type").asText() : null;
            boolean typeOk = type == null || matchesType(data, type);
            if (schema.path("type").isArray()) {
                typeOk = false;
                for (JsonNode t : schema.path("type")) {
                    if (matchesType(data, t.asText())) { typeOk = true; break; }
                }
            }
            if (!typeOk) {
                errors.add(path + ": expected type " + schema.path("type") + " but got " + data.getNodeType());
                return;
            }
        }
        if (schema.has("const") && !schema.path("const").equals(data)) {
            errors.add(path + ": expected const " + schema.path("const") + " got " + data);
        }
        if (schema.has("enum") && !containsNode(schema.path("enum"), data)) {
            errors.add(path + ": value " + data + " not in enum " + schema.path("enum"));
        }
        if (data.isTextual()) {
            String s = data.asText();
            if (schema.has("minLength") && s.length() < schema.path("minLength").asInt()) {
                errors.add(path + ": shorter than minLength");
            }
            if (schema.has("maxLength") && s.length() > schema.path("maxLength").asInt()) {
                errors.add(path + ": longer than maxLength");
            }
            if (schema.has("pattern") && !s.matches(schema.path("pattern").asText())) {
                errors.add(path + ": pattern mismatch " + s + " !~ " + schema.path("pattern").asText());
            }
        }
        if (data.isNumber()) {
            if (schema.has("minimum") && data.asDouble() < schema.path("minimum").asDouble()) {
                errors.add(path + ": below minimum");
            }
            if (schema.has("maximum") && data.asDouble() > schema.path("maximum").asDouble()) {
                errors.add(path + ": above maximum");
            }
        }
        if (data.isObject()) {
            List<String> missing = new ArrayList<>();
            for (JsonNode req : schema.path("required")) {
                String key = req.asText();
                if (!data.has(key) || data.get(key) == null || data.get(key).isNull()) {
                    if (!data.has(key)) missing.add(key);
                }
            }
            if (!missing.isEmpty()) errors.add(path + ": missing required keys " + missing);
            JsonNode addProps = schema.get("additionalProperties");
            if (addProps != null && addProps.isBoolean() && !addProps.asBoolean()) {
                for (String field : data.propertyNames()) {
                    if (!schema.path("properties").has(field)) {
                        errors.add(path + ": additional property not allowed: " + field);
                    }
                }
            }
            for (String field : data.propertyNames()) {
                if (schema.path("properties").has(field)) {
                    validateAgainst(data.get(field), schema.path("properties").get(field), root, path + "." + field, errors);
                }
            }
        }
        if (data.isArray()) {
            if (schema.has("minItems") && data.size() < schema.path("minItems").asInt()) {
                errors.add(path + ": fewer than minItems");
            }
            if (schema.path("uniqueItems").asBoolean(false)) {
                List<String> seen = new ArrayList<>();
                for (JsonNode item : data) {
                    String repr = item.toString();
                    if (seen.contains(repr)) { errors.add(path + ": non-unique item " + repr); break; }
                    seen.add(repr);
                }
            }
            if (schema.has("items")) {
                JsonNode itemSchema = schema.get("items");
                for (int i = 0; i < data.size(); i++) {
                    validateAgainst(data.get(i), itemSchema, root, path + "[" + i + "]", errors);
                }
            }
        }
        if (schema.has("oneOf")) {
            int matches = 0;
            List<List<String>> branches = new ArrayList<>();
            for (JsonNode sub : schema.path("oneOf")) {
                List<String> subErrors = new ArrayList<>();
                validateAgainst(data, sub, root, path, subErrors);
                if (subErrors.isEmpty()) matches++;
                branches.add(subErrors);
            }
            if (matches != 1) errors.add(path + ": oneOf matched " + matches + " times, expected exactly 1 (" + branches + ")");
        }
        if (schema.has("anyOf")) {
            boolean any = false;
            for (JsonNode sub : schema.path("anyOf")) {
                List<String> subErrors = new ArrayList<>();
                validateAgainst(data, sub, root, path, subErrors);
                if (subErrors.isEmpty()) { any = true; break; }
            }
            if (!any) errors.add(path + ": no anyOf branch matched");
        }
        if (schema.has("allOf")) {
            for (JsonNode sub : schema.path("allOf")) validateAgainst(data, sub, root, path, errors);
        }
        if (schema.has("not")) {
            List<String> subErrors = new ArrayList<>();
            validateAgainst(data, schema.path("not"), root, path, subErrors);
            if (subErrors.isEmpty()) errors.add(path + ": matched 'not' schema");
        }
        if (schema.has("if")) {
            List<String> subErrors = new ArrayList<>();
            validateAgainst(data, schema.path("if"), root, path, subErrors);
            if (subErrors.isEmpty() && schema.has("then")) validateAgainst(data, schema.path("then"), root, path, errors);
            if (!subErrors.isEmpty() && schema.has("else")) validateAgainst(data, schema.path("else"), root, path, errors);
        }
    }

    private static boolean matchesType(JsonNode data, String type) {
        return switch (type) {
            case "object" -> data.isObject();
            case "array" -> data.isArray();
            case "string" -> data.isTextual();
            case "boolean" -> data.isBoolean();
            case "integer" -> data.isInt() || data.isLong() || data.isIntegralNumber();
            case "number" -> data.isNumber();
            case "null" -> data.isNull();
            default -> true;
        };
    }

    private static boolean containsNode(JsonNode arr, JsonNode target) {
        for (JsonNode n : arr) if (n.equals(target)) return true;
        return false;
    }
}
