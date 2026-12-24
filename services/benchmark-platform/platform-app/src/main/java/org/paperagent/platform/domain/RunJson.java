package org.paperagent.platform.domain;

import java.time.Instant;
import java.time.temporal.ChronoUnit;

/** Small formatting helpers shared by run assemblers. */
public final class RunJson {
    private RunJson() {}

    public static String iso(Instant value) {
        if (value == null) return null;
        return value.truncatedTo(ChronoUnit.MICROS).toString();
    }
}
