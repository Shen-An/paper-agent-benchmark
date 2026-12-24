package org.paperagent.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class CanonicalJsonTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Test
    void keyOrderAndNumericRepresentationAreCanonical() {
        Map<String, Object> a = new LinkedHashMap<>();
        a.put("b", 2.0);
        a.put("a", "中文\n\"quote\"");
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("a", "中文\n\"quote\"");
        b.put("b", 2);
        String ca = CanonicalJson.canonicalize(MAPPER.valueToTree(a));
        String cb = CanonicalJson.canonicalize(MAPPER.valueToTree(b));
        assertThat(ca).isEqualTo(cb);
        assertThat(CanonicalJson.sha256(ca)).hasSize(64).matches("[0-9a-f]{64}");
    }

    @Test
    void parseReturnsNodeAndRejectsInvalidJson() {
        assertThat(CanonicalJson.parse(MAPPER, "{\"x\":1}").get("x").intValue()).isEqualTo(1);
        assertThatThrownBy(() -> CanonicalJson.parse(MAPPER, "not json"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
